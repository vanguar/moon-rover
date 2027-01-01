import { fetchBlob } from '../net';
import { dataUrl } from '../version';
import { decodeHeightmap } from './heightmap';
import { mulberry32 } from './mulberry32';
import { buildPavement, PAVE_BURY, paveHeight } from './Pavement';

export { mulberry32 };

/**
 * Height field of the playable area: real LROC NAC DTM (2 m/px) + procedural
 * small craters that are below the DTM resolution. Shared by the main thread
 * (physics, rocks, dust, HUD) and the terrain mesh worker.
 *
 * World frame: +x east, -z north, +y up, origin at the centre of the DTM window.
 * Heights are stored relative to the DTM minimum (meta.minHeight).
 * Outside the 4 x 4 km window the terrain continues with SLDEM2015 (LOLA +
 * Kaguya, resampled to 112 m), blended into the DTM over the window's edge.
 */
export interface TerrainMeta {
  body?: 'moon' | 'mars';
  source: string;
  width: number;
  height: number;
  pixelSize: number;
  sizeX: number;
  sizeZ: number;
  minHeight: number;
  maxHeight: number;
  /** Metres per heightmap unit (default: full 16-bit range between min and max). */
  heightStep?: number;
  sites?: Record<string, { lat: number; lon: number; x: number; z: number }>;
  /** Surveyed surface hardware (Apollo 17 ALSEP instruments), game x/z. */
  hardware?: { type: string; x: number; z: number }[];
  /** Rock abundance multiplier (default: Mars 5, Moon 1); low on dust-mantled Tharsis. */
  rockAbundance?: number;
  /** Largest crater radius the game adds (m); default 45 on the Moon. */
  craterRMax?: number;
  orthoSun?: { azimuth: number; incidence: number };
  projection?: { radius: number; standardParallel: number };
  /** Full-resolution orthophoto tiles streamed around the rover (DetailTiles). */
  detail?: { x0: number; z0: number; tile: number; res: number; tiles: string[]; slopes?: boolean };
  /** Surface material map (Mars): 255 = rocky pavement, 0 = sand. */
  material?: { file: string; n: number };
  /** Run-time roughness where the DTM is missing (SLDEM-filled edges): weight map + std, m. */
  synthRough?: { file: string; n: number; std: number };
  centerLat: number;
  centerLon: number;
  landing: { x: number; z: number };
  sun: { azimuth: number; elevation: number };
  earth?: { azimuth: number; elevation: number };
  orthoHi?: { x: number; z: number; size: number };
  epoch?: string;
  galaxy?: { pole: number[]; center: number[] };
  far?: { n: number; spacing: number; size: number; min: number; max: number; offset: number; source: string };
}

export interface FarGrid {
  n: number;
  spacing: number;
  half: number;
  heights: Float32Array;
}

export function hash2(x: number, y: number, seed = 0): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(seed | 0, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth value noise on an integer lattice (C1, quintic fade). */
function vnoise(x: number, z: number, seed: number): number {
  const i = Math.floor(x), j = Math.floor(z);
  const fx = x - i, fz = z - j;
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10), v = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
  const a = hash2(i, j, seed), b = hash2(i + 1, j, seed), c = hash2(i, j + 1, seed), d = hash2(i + 1, j + 1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v - 0.5;
}

/** Roughness octaves 120 m … 4 m, amplitude ∝ λ^1.1 (the DTM's k^-2.2 power spectrum). */
const ROUGH_LAM: number[] = [];
for (let lam = 120; lam >= 4; lam *= 0.5) ROUGH_LAM.push(lam);
const ROUGH_AMP = ROUGH_LAM.map((lam) => Math.pow(lam, 1.1));

function roughRaw(x: number, z: number): number {
  let s = 0;
  for (let k = 0; k < ROUGH_LAM.length; k++) {
    const lam = ROUGH_LAM[k];
    s += vnoise(x / lam + k * 13.7, z / lam - k * 7.1, 900 + k) * ROUGH_AMP[k];
  }
  return s;
}

const CRATER_SEED = 1971; // Apollo 15 year
const CRATER_COUNT = 5500;
const CRATER_RMIN = 1.2;
const CRATER_RMAX = 30;
const HASH_CELL = 16;
/** Cells of the land map along each side. */
export const LAND_N = 384;
const smooth = (v: number, a: number, b: number) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export class TerrainData {
  readonly meta: TerrainMeta;
  /** Raw 16-bit heightmap; metres = value · hScale (half the memory of floats on 8 × 8 km). */
  readonly heights: Uint16Array;
  readonly hScale: number;
  readonly w: number;
  readonly h: number;
  readonly halfX: number;
  readonly halfZ: number;
  /** Crater params packed as [x, z, R, depth, rim] per crater. */
  readonly craters: Float32Array;
  /** Freshness 0..1 of each crater (Moon); fresh ones are sharp-rimmed and blocky. */
  readonly craterFresh: Float32Array;
  readonly far: FarGrid | null;
  private cellStart: Int32Array;
  private cellItems: Int32Array;
  private cellsX: number;

  /** Material map over the window (0 sand .. 255 pavement) and the pavement pattern. */
  readonly material: Uint8Array | null;
  /** DTM weight (0 = SLDEM fill .. 255 = measured DTM) for the run-time roughness. */
  readonly dtmW: Uint8Array | null;
  private roughK = 0;
  readonly pave: Uint8Array | null;

  constructor(meta: TerrainMeta, heights: Uint16Array, far: FarGrid | null = null, material: Uint8Array | null = null, pave: Uint8Array | null = null, dtmW: Uint8Array | null = null) {
    this.material = material;
    this.dtmW = dtmW;
    if (dtmW && meta.synthRough) {
      // Normalise the octave sum to the DTM's measured roughness (std over random points).
      let s2 = 0;
      const r = mulberry32(77);
      for (let i = 0; i < 4096; i++) {
        const v = roughRaw((r() - 0.5) * 8000, (r() - 0.5) * 8000);
        s2 += v * v;
      }
      this.roughK = meta.synthRough.std / Math.sqrt(s2 / 4096);
    }
    this.pave = material ? (pave ?? buildPavement()) : null;
    this.meta = meta;
    this.heights = heights;
    this.hScale = meta.heightStep ?? (meta.maxHeight - meta.minHeight) / 65535;
    this.far = far;
    this.w = meta.width;
    this.h = meta.height;
    this.halfX = meta.sizeX / 2;
    this.halfZ = meta.sizeZ / 2;

    const rnd = mulberry32(CRATER_SEED);
    const rndF = mulberry32(CRATER_SEED + 7);
    // Mars: wind has filled and planed most small craters; fewer and shallower, sand-filled bowls.
    const mars = meta.body === 'mars';
    // Crater density per km² is fixed (CRATER_COUNT per 4 × 4 km).
    const areaK = (meta.sizeX * meta.sizeZ) / 16e6;
    // Moon: the Apollo 15 mare is saturated with small and medium craters - 2.5x the
    // earlier density, radii up to 45 m.
    const count = Math.round(CRATER_COUNT * areaK * (mars ? 0.35 : 2.5));
    // A site whose DTM resolves every crater above a few metres (Apollo 17) caps the
    // added ones at that size: no invented duplicates of the real, mapped craters.
    const rMax = meta.craterRMax ?? (mars ? CRATER_RMAX : 45);
    const depthK = mars ? 0.45 : 1;
    const chains = mars ? [] : this.secondaries(rMax);
    const total = count + chains.length / 4;
    this.craters = new Float32Array(total * 5);
    this.craterFresh = new Float32Array(total);
    for (let i = 0; i < chains.length / 4; i++) {
      const [x, z, R, depth] = chains.slice(i * 4, i * 4 + 4);
      this.craters.set([x, z, R, depth, depth * 0.16], (count + i) * 5);
    }
    for (let i = 0; i < count; i++) {
      // Cumulative size-frequency N(>R) ~ R^-2 (Pareto, truncated).
      let R = CRATER_RMIN * Math.pow(1 - rnd(), -0.5);
      if (R > rMax) R = CRATER_RMIN + rnd() * Math.min(3, rMax - CRATER_RMIN);
      const age = rnd();
      let depth: number, rim: number;
      if (mars) {
        depth = 2 * R * (0.03 + 0.15 * age * age * age) * depthK;
        rim = depth * (0.1 + 0.25 * age);
      } else {
        // Moon: most small craters on an old mare surface are worn to shallow dimples
        // (d/D ~0.01-0.04) that read only as soft shading, a minority are middle-aged
        // bowls (~0.06-0.1), a few per cent fresh (~0.2, sharp rims, blocky ejecta) -
        // Basilevsky 1976, Fassett & Thomson 2014. (A second stream keeps the positions.)
        const fresh = Math.pow(rndF(), 7);
        this.craterFresh[i] = fresh;
        depth = 2 * R * (0.01 + 0.025 * age * age + 0.06 * Math.pow(age, 8) + 0.12 * fresh);
        rim = depth * (0.06 + 0.3 * Math.max(fresh, Math.pow(age, 8) * 0.5));
      }
      const o = i * 5;
      this.craters[o] = (rnd() - 0.5) * meta.sizeX;
      this.craters[o + 1] = (rnd() - 0.5) * meta.sizeZ;
      this.craters[o + 2] = R;
      this.craters[o + 3] = depth;
      this.craters[o + 4] = rim;
    }

    // CSR spatial hash: each crater is listed in every cell its 2R footprint touches.
    this.cellsX = Math.ceil(meta.sizeX / HASH_CELL) + 1;
    const nCells = this.cellsX * this.cellsX;
    const counts = new Int32Array(nCells + 1);
    const forCells = (i: number, fn: (c: number) => void) => {
      const o = i * 5;
      const r = this.craters[o + 2] * 2;
      const x0 = Math.max(0, Math.floor((this.craters[o] - r + this.halfX) / HASH_CELL));
      const x1 = Math.min(this.cellsX - 1, Math.floor((this.craters[o] + r + this.halfX) / HASH_CELL));
      const z0 = Math.max(0, Math.floor((this.craters[o + 1] - r + this.halfZ) / HASH_CELL));
      const z1 = Math.min(this.cellsX - 1, Math.floor((this.craters[o + 1] + r + this.halfZ) / HASH_CELL));
      for (let cz = z0; cz <= z1; cz++) for (let cx = x0; cx <= x1; cx++) fn(cz * this.cellsX + cx);
    };
    for (let i = 0; i < total; i++) forCells(i, (c) => counts[c + 1]++);
    for (let c = 0; c < nCells; c++) counts[c + 1] += counts[c];
    this.cellStart = counts;
    this.cellItems = new Int32Array(counts[nCells]);
    const fill = new Int32Array(nCells);
    for (let i = 0; i < total; i++) {
      forCells(i, (c) => {
        this.cellItems[counts[c] + fill[c]++] = i;
      });
    }
  }

  /**
   * Moon: 0..1, how much of the soil at (x, z) is ejecta thrown in from a far, large crater:
   * ragged streaks some hundred metres wide and a kilometre long, all pointing one way
   * (on the real sites: from Tycho at Taurus-Littrow, from Autolycus and Aristillus at Hadley).
   * Where these streaks lie is made up.
   */
  private rayAt(x: number, z: number): number {
    const a = this.rayDir, w = vnoise(x / 210, z / 210, 701) * 130 + vnoise(x / 47, z / 47, 702) * 34;
    const u = x * Math.sin(a) - z * Math.cos(a) + w, v = x * Math.cos(a) + z * Math.sin(a) + w * 0.8;
    const n = vnoise(u / 1050, v / 170, 703) + 0.35 * vnoise(u / 260, v / 60, 704);
    return smooth(n, 0.1, 0.3);
  }

  /** Bearing of the crater the ejecta came from, rad from north: Tycho, or Autolycus. */
  private get rayDir(): number {
    return this.meta.hardware ? 3.75 : 5.9;
  }

  /**
   * Secondary craters: what fell with that ejecta dug chains and clusters of shallow pits,
   * elongated along its flight. [x, z, R, depth] each; none at the sites themselves.
   */
  private secondaries(rMax: number): number[] {
    const { meta } = this, out: number[] = [], rnd = mulberry32(CRATER_SEED + 31);
    const keep = [meta.landing, ...Object.values(meta.sites ?? {}), ...(meta.hardware ?? [])];
    const tries = Math.round((meta.sizeX * meta.sizeZ) / 16000);
    for (let i = 0; i < tries; i++) {
      let x = (rnd() - 0.5) * meta.sizeX, z = (rnd() - 0.5) * meta.sizeZ;
      const n = 3 + Math.floor(rnd() * 7), a = this.rayDir + (rnd() - 0.5) * 0.9, big = 1.3 + 2.9 * rnd() * rnd(), deep = 0.05 + 0.05 * rnd();
      const on = this.rayAt(x, z) > 0.35 + 0.5 * rnd() && !keep.some((s) => Math.hypot(s.x - x, s.z - z) < 110);
      for (let k = 0; k < n; k++) {
        const R = Math.min(rMax, big * (0.55 + 0.75 * rnd())), go = R * (1.1 + 1.9 * rnd()), side = (rnd() - 0.5) * R * 2.2;
        x += Math.sin(a) * go + Math.cos(a) * side;
        z += -Math.cos(a) * go + Math.sin(a) * side;
        if (on) out.push(x, z, R, 2 * R * deep * (0.6 + 0.6 * rnd()));
      }
    }
    return out;
  }

  /**
   * Moon: the look of the land over the window, LAND_N x LAND_N pairs of bytes: how churned
   * the soil is (0 = old even mare, 255 = clods, dents, stones) and how much bright ejecta
   * lies on it. The ground's shader and the stones read the same map.
   */
  get land(): Uint8Array {
    if (this.landMap) return this.landMap;
    const n = LAND_N, map = (this.landMap = new Uint8Array(n * n * 2)), e = this.meta.sizeX / n;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const x = ((i + 0.5) / n - 0.5) * this.meta.sizeX, z = ((j + 0.5) / n - 0.5) * this.meta.sizeZ;
      const ray = this.rayAt(x, z), patch = smooth(vnoise(x / 330, z / 330, 711) + 0.6 * vnoise(x / 95, z / 95, 712), -0.3, 0.42);
      // Mountain slopes and the aprons at their feet: what rolled down lies there.
      const sx = (this.dtmHeight(x + e, z) - this.dtmHeight(x - e, z)) / (2 * e), sz = (this.dtmHeight(x, z + e) - this.dtmHeight(x, z - e)) / (2 * e);
      const foot = smooth(Math.hypot(sx, sz), 0.1, 0.3);
      map[(j * n + i) * 2] = 255 * Math.min(1, Math.max(patch, 0.85 * ray, 0.75 * foot));
      map[(j * n + i) * 2 + 1] = 255 * ray;
    }
    return map;
  }
  private landMap: Uint8Array | null = null;

  /** How churned the land is at (x, z), 0..1 (bilinear, as the texture is read). */
  churned(x: number, z: number): number {
    const n = LAND_N, m = this.land, u = (this.mirrorX(x) / this.meta.sizeX + 0.5) * n - 0.5, v = (this.mirrorZ(z) / this.meta.sizeZ + 0.5) * n - 0.5;
    const i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j;
    const at = (p: number, q: number) => m[(Math.min(n - 1, Math.max(0, q)) * n + Math.min(n - 1, Math.max(0, p))) * 2];
    return ((at(i, j) * (1 - a) + at(i + 1, j) * a) * (1 - b) + (at(i, j + 1) * (1 - a) + at(i + 1, j + 1) * a) * b) / 255;
  }

  /** Maps any world coordinate into the base window (mirror tiling). */
  mirrorX(x: number): number {
    const s = this.meta.sizeX;
    let m = (x + this.halfX) % (2 * s);
    if (m < 0) m += 2 * s;
    if (m > s) m = 2 * s - m;
    return m - this.halfX;
  }

  mirrorZ(z: number): number {
    const s = this.meta.sizeZ;
    let m = (z + this.halfZ) % (2 * s);
    if (m < 0) m += 2 * s;
    if (m > s) m = 2 * s - m;
    return m - this.halfZ;
  }

  inside(x: number, z: number): boolean {
    return Math.abs(x) <= this.halfX && Math.abs(z) <= this.halfZ;
  }

  private px(ix: number, iz: number): number {
    ix = ix < 0 ? 0 : ix >= this.w ? this.w - 1 : ix;
    iz = iz < 0 ? 0 : iz >= this.h ? this.h - 1 : iz;
    return this.heights[iz * this.w + ix] * this.hScale;
  }

  /** Raw DTM sample (metres above minHeight) at integer pixel coordinates. */
  sample(ix: number, iz: number): number {
    return this.px(ix, iz);
  }

  /** DTM height (Catmull-Rom bicubic) at base-window coordinates. */
  dtmHeight(x: number, z: number): number {
    const fx = (x + this.halfX) / this.meta.pixelSize;
    const fz = (z + this.halfZ) / this.meta.pixelSize;
    const ix = Math.floor(fx), iz = Math.floor(fz);
    const tx = fx - ix, tz = fz - iz;
    const wx0 = ((-0.5 * tx + 1) * tx - 0.5) * tx;
    const wx1 = (1.5 * tx - 2.5) * tx * tx + 1;
    const wx2 = ((-1.5 * tx + 2) * tx + 0.5) * tx;
    const wx3 = (0.5 * tx - 0.5) * tx * tx;
    let sum = 0;
    for (let j = -1; j <= 2; j++) {
      const row =
        wx0 * this.px(ix - 1, iz + j) + wx1 * this.px(ix, iz + j) + wx2 * this.px(ix + 1, iz + j) + wx3 * this.px(ix + 2, iz + j);
      const w =
        j === -1 ? ((-0.5 * tz + 1) * tz - 0.5) * tz
        : j === 0 ? (1.5 * tz - 2.5) * tz * tz + 1
        : j === 1 ? ((-1.5 * tz + 2) * tz + 0.5) * tz
        : (0.5 * tz - 0.5) * tz * tz;
      sum += w * row;
    }
    return sum;
  }

  /** Craters formed during play (meteoroid impacts): [x, z, R] each, fresh profile. */
  readonly newCraters: number[] = [];

  /** Fresh crater profile: bowl depth 0.2 D, sharp raised rim, ejecta apron. */
  private newCraterOffset(x: number, z: number): number {
    const c = this.newCraters;
    let off = 0;
    for (let k = 0; k < c.length; k += 3) {
      const dx = x - c[k], dz = z - c[k + 1], R = c[k + 2];
      const d2 = dx * dx + dz * dz;
      if (d2 > 9 * R * R) continue;
      const q = Math.sqrt(d2) / R;
      const depth = 0.4 * R, rim = 0.08 * R;
      if (q < 1) off += -depth * (1 - q * q) + rim * q * q * q * q;
      else off += rim * Math.pow(q, -3);
    }
    return off;
  }

  craterOffset(x: number, z: number): number {
    if (this.newCraters.length) return this.staticCraterOffset(x, z) + this.newCraterOffset(x, z);
    return this.staticCraterOffset(x, z);
  }

  private staticCraterOffset(x: number, z: number): number {
    const cx = Math.floor((x + this.halfX) / HASH_CELL);
    const cz = Math.floor((z + this.halfZ) / HASH_CELL);
    if (cx < 0 || cz < 0 || cx >= this.cellsX || cz >= this.cellsX) return 0;
    const c = cz * this.cellsX + cx;
    let off = 0;
    const cr = this.craters;
    for (let k = this.cellStart[c], e = this.cellStart[c + 1]; k < e; k++) {
      const o = this.cellItems[k] * 5;
      const dx = x - cr[o], dz = z - cr[o + 1];
      const R = cr[o + 2];
      const d2 = dx * dx + dz * dz;
      if (d2 >= 4 * R * R) continue;
      const q = Math.sqrt(d2) / R;
      const depth = cr[o + 3], rim = cr[o + 4];
      // Smooth (C1) profile: bowl -depth·(1-q²)² inside, Gaussian rim crest at q = 1,
      // so walls are rounded like degraded small craters, not sharp-edged pits.
      if (q < 1) {
        const b = 1 - q * q;
        off -= depth * b * b;
      }
      const e = (q - 1) / 0.38;
      off += rim * Math.exp(-e * e);
    }
    return off;
  }

  /**
   * Blocky ejecta of a fresh crater at (x, z), 0..1: a crater wider than ~12 m on the
   * Apollo 15 mare reaches through the ~5 m of regolith into the basalt and throws out
   * blocks - thickest on and just outside its rim, out to ~2 radii, a few on the floor
   * (AS15 pans: the blocky rims of Dune and Earthlight). Small or old craters: none.
   * out[0] = that crater's radius (the blocks grow with it).
   */
  blockyAt(x: number, z: number, out: number[]): number {
    const cx = Math.floor((x + this.halfX) / HASH_CELL);
    const cz = Math.floor((z + this.halfZ) / HASH_CELL);
    out[0] = 0;
    if (cx < 0 || cz < 0 || cx >= this.cellsX || cz >= this.cellsX) return 0;
    const c = cz * this.cellsX + cx;
    const cr = this.craters;
    let best = 0;
    for (let k = this.cellStart[c], e = this.cellStart[c + 1]; k < e; k++) {
      const i = this.cellItems[k];
      const R = cr[i * 5 + 2], f = this.craterFresh[i];
      if (R < 6 || f < 0.12) continue;
      const q = Math.hypot(x - cr[i * 5], z - cr[i * 5 + 1]) / R;
      if (q >= 2) continue;
      const prof = q < 0.75 ? 0.35 : q < 1.3 ? 1 : 1 - (q - 1.3) / 0.7;
      const w = Math.min(1, (f - 0.12) / 0.4) * prof;
      if (w > best) {
        best = w;
        out[0] = R;
      }
    }
    return best;
  }

  /** Final ground height at any world position. */
  /** SLDEM far-terrain height (bilinear), clamped at the grid edge. */
  farHeight(x: number, z: number): number {
    const f = this.far;
    if (!f) return this.dtmHeight(this.mirrorX(x), this.mirrorZ(z));
    let gx = (x + f.half) / f.spacing, gz = (z + f.half) / f.spacing;
    const m = f.n - 1;
    gx = gx < 0 ? 0 : gx > m ? m : gx;
    gz = gz < 0 ? 0 : gz > m ? m : gz;
    const ix = Math.min(m - 1, Math.floor(gx)), iz = Math.min(m - 1, Math.floor(gz));
    const tx = gx - ix, tz = gz - iz;
    const H = f.heights;
    const a = H[iz * f.n + ix], b = H[iz * f.n + ix + 1], c = H[(iz + 1) * f.n + ix], d = H[(iz + 1) * f.n + ix + 1];
    return a + (b - a) * tx + (c - a) * tz + (a - b - c + d) * tx * tz;
  }

  /** 0 outside the DTM window, 1 well inside (150 m blend at the edge). */
  dtmWeight(x: number, z: number): number {
    const e = Math.min(this.halfX - Math.abs(x), this.halfZ - Math.abs(z));
    if (e <= 0) return 0;
    if (e >= 150) return 1;
    const t = e / 150;
    return t * t * (3 - 2 * t);
  }

  /** Final ground height at any world position. */
  /** Pavement share at a point, 0 (sand) .. 1 (rocky pavement), bilinear. */
  materialAt(x: number, z: number): number {
    const m = this.material;
    if (!m) return 0;
    const n = this.meta.material!.n;
    const u = ((x + this.halfX) / this.meta.sizeX) * n - 0.5, v = ((z + this.halfZ) / this.meta.sizeZ) * n - 0.5;
    const i = Math.max(0, Math.min(n - 2, Math.floor(u))), j = Math.max(0, Math.min(n - 2, Math.floor(v)));
    const fu = Math.min(1, Math.max(0, u - i)), fv = Math.min(1, Math.max(0, v - j));
    const a = m[j * n + i], b = m[j * n + i + 1], c = m[(j + 1) * n + i], d = m[(j + 1) * n + i + 1];
    return (a + (b - a) * fu + (c - a) * fv + (a - b - c + d) * fu * fv) / 255;
  }

  /** Seeded DTM-like roughness (4–120 m) where the DTM is missing, weighted by 1 − DTM weight. */
  synthRough(x: number, z: number): number {
    const m = this.dtmW;
    if (!m || !this.roughK) return 0;
    const n = this.meta.synthRough!.n;
    const u = ((x + this.halfX) / this.meta.sizeX) * n - 0.5, v = ((z + this.halfZ) / this.meta.sizeZ) * n - 0.5;
    const i = Math.max(0, Math.min(n - 2, Math.floor(u))), j = Math.max(0, Math.min(n - 2, Math.floor(v)));
    const fu = Math.min(1, Math.max(0, u - i)), fv = Math.min(1, Math.max(0, v - j));
    const a = m[j * n + i], b = m[j * n + i + 1], c = m[(j + 1) * n + i], d = m[(j + 1) * n + i + 1];
    const w = (a + (b - a) * fu + (c - a) * fv + (a - b - c + d) * fu * fv) / 255;
    return w >= 0.999 ? 0 : (1 - w) * roughRaw(x, z) * this.roughK;
  }

  /** Centimetre relief of the low stones of the bed: the less rocky the ground, the deeper in sand. */
  microOffset(x: number, z: number): number {
    if (!this.pave) return 0;
    const m = this.materialAt(x, z);
    return Math.max(0, paveHeight(this.pave, x, z) - PAVE_BURY * (1 - m));
  }

  /** Bare rock underfoot (Mars): 0 loose sand .. 1 a plate that stands out of it. */
  bedrock(x: number, z: number): number {
    return Math.min(1, Math.max(0, (this.microOffset(x, z) - 0.004) / 0.012));
  }

  height(x: number, z: number): number {
    if (!this.far) {
      const mx = this.mirrorX(x), mz = this.mirrorZ(z);
      return this.dtmHeight(mx, mz) + this.craterOffset(mx, mz);
    }
    const w = this.dtmWeight(x, z);
    if (w <= 0) return this.farHeight(x, z);
    const near = this.dtmHeight(x, z) + this.craterOffset(x, z) + this.microOffset(x, z) + this.synthRough(x, z);
    return w >= 1 ? near : near * w + this.farHeight(x, z) * (1 - w);
  }

  /** Unit normal via central differences; writes into out [nx, ny, nz]. */
  normal(x: number, z: number, out: number[] | Float32Array, eps = 0.5): void {
    const hx = this.height(x + eps, z) - this.height(x - eps, z);
    const hz = this.height(x, z + eps) - this.height(x, z - eps);
    const nx = -hx, ny = 2 * eps, nz = -hz;
    const l = Math.hypot(nx, ny, nz);
    out[0] = nx / l;
    out[1] = ny / l;
    out[2] = nz / l;
  }
}

/** First channel of an 8-bit map, scaled to n × n (native size when n is omitted); null on failure. */
async function loadGray(url: string, opts: ImageBitmapOptions | undefined, n?: number): Promise<Uint8Array | null> {
  try {
    const bmp = await createImageBitmap(await fetchBlob(dataUrl(url)), opts);
    const w = n ?? bmp.width, h = n ?? bmp.height;
    const c = new OffscreenCanvas(w, h);
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(bmp, 0, 0, w, h);
    const d = g.getImageData(0, 0, w, h).data;
    const out = new Uint8Array(w * h);
    for (let i = 0; i < out.length; i++) out[i] = d[i * 4];
    return out;
  } catch {
    return null;
  }
}

async function loadFar(base: string, far: NonNullable<TerrainMeta['far']>): Promise<FarGrid | null> {
  try {
    const fb = await fetchBlob(dataUrl(`${base}far_height.png`));
    const { decodePng16 } = await import('./png16');
    const fp = await decodePng16(await fb.arrayBuffer());
    const fs = (far.max - far.min) / 65535;
    const fh = new Float32Array(fp.data.length);
    for (let i = 0; i < fh.length; i++) fh[i] = far.min + fp.data[i] * fs;
    return { n: fp.width, spacing: far.spacing, half: ((fp.width - 1) * far.spacing) / 2, heights: fh };
  } catch {
    return null;
  }
}

async function loadHeights(base: string, onProgress?: (f: number) => void): Promise<Uint16Array> {
  const buf = await (await fetchBlob(dataUrl(`${base}heightmap.bin`), onProgress, 6e6)).arrayBuffer();
  const t0 = performance.now();
  const hm = await decodeHeightmap(buf);
  console.info(`[load] heightmap decode ${((performance.now() - t0) / 1000).toFixed(2)} s`);
  return hm.data;
}

export async function loadTerrainData(base: string, onProgress?: (f: number) => void): Promise<TerrainData> {
  // The heightmap does not depend on the metadata: both downloads start at once,
  // and all the smaller maps in parallel as soon as the metadata names them.
  const heightsP = loadHeights(base, onProgress);
  const meta: TerrainMeta = JSON.parse(await (await fetchBlob(dataUrl(`${base}terrain.json`))).text());
  const [heights, far, material, dtmW] = await Promise.all([
    heightsP,
    meta.far ? loadFar(base, meta.far) : null,
    meta.material ? loadGray(`${base}${meta.material.file}`, undefined, meta.material.n) : null,
    meta.synthRough ? loadGray(`${base}${meta.synthRough.file}`, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }, meta.synthRough.n) : null,
  ]);
  return new TerrainData(meta, heights, far, material, null, dtmW);
}
