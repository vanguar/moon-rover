import * as THREE from 'three';
import { TOUCH } from './device';
import { noise3, rock } from './lakeplan';
import { hash2, len, noise2, rng, smooth } from './noise';
import { AREA, BOULDERS, CAVES, caveDist, caveLight, type Cave, caveOf, floorAt, riverD, riverOut, rockD, topAt } from './riverplan';
import { Formations } from './formations';
import { cliffMaterial, FIGURES, stoneMaterial } from './shaders';
import { skinning, type V3 } from './skin';
import { chip, HEAVY, heavy, lay } from './stones';

/**
 * The rock of the dry river: walls of bedded limestone with a lid of lava, the passages through it, and boulders.
 * One solid given by its distance function (dist): the mesh, the feet, the hull and the camera all use it.
 * Built piece by piece while the player walks elsewhere.
 */

/** Beds from below: massive ones stand out, platy ones lie between, soft marl recedes. */
const BEDS = (() => {
  const out: { y: number; out: number; tint: V3 }[] = [];
  for (let k = 0, y = 40; y < 125; k++) {
    const q = hash2(k, 1, 941), kind = hash2(k, 2, 941), j = 0.9 + 0.2 * hash2(k, 4, 941);
    const [stand, tint, thick]: [number, V3, number] = kind < 0.42 ? [0.3, [1.0 * j, 0.98 * j, 0.92 * j], 1.1 + 2.2 * q] : kind < 0.68 ? [0.02, [0.84 * j, 0.8 * j, 0.74 * j], 0.35 + 0.6 * q] : kind < 0.86 ? [-0.34, [0.56 * j, 0.52 * j, 0.48 * j], 0.25 + 0.55 * q] : [-0.08, [0.8 * j, 0.66 * j, 0.54 * j], 0.4 + 0.9 * q];
    out.push({ y, out: stand + 0.2 * (hash2(k, 3, 941) - 0.5), tint });
    y += thick;
  }
  return out;
})();
const BED_AT = new Uint8Array(1700);
for (let i = 0, k = 0; i < BED_AT.length; i++) {
  while (k < BEDS.length - 2 && BEDS[k + 1].y < 40 + i * 0.05) k++;
  BED_AT[i] = k;
}
const bed = { out: 0, k: 0, f: 0 };
function bedAt(b: number): void {
  const k = BED_AT[Math.max(0, Math.min(BED_AT.length - 1, Math.floor((b - 40) / 0.05)))], h = BEDS[k + 1].y - BEDS[k].y;
  bed.k = k;
  bed.f = Math.min(1, Math.max(0, (b - BEDS[k].y) / h));
  const d = bed.f * h, m = smooth(0, 0.16, d);
  bed.out = (k ? BEDS[k - 1].out : 0) * (1 - m) + BEDS[k].out * m - 0.1 * (1 - smooth(0.02, 0.1, d)); // (a groove at the contact)
}
/** Height in the beds: they sag and swell. */
const bedOf = (x: number, y: number, z: number) => y + 0.035 * x - 0.02 * z + 1.5 * noise3(x / 13, y / 11, z / 13) + 0.35 * noise3(x / 3, y / 3, z / 3);
/** Flat planes at every angle, broken along joints. */
const broken = (x: number, y: number, z: number) => {
  const a = noise3(x, y * 0.7, z), b = noise3(x + 31, y * 0.7 + 7, z + 13);
  return Math.abs(a) - Math.abs(b);
};

/** The hidden side of the rock: beyond this depth the relief map carries the surface. */
const BACK = 5.4;

/** Distance to the rock, m (negative inside). rock.cap: 1 where the surface is the wall of a passage. */
function solid(x: number, y: number, z: number): number {
  const floor = floorAt(x, z), top = topAt(x, z), up = y - floor, tall = top - floor, dR = riverD(x, z);
  rock.cap = 0;
  let d = 9;
  if (tall > 0.6) {
    const b = bedOf(x, y, z);
    bedAt(b);
    // Upright joints split the wall into towers; the higher the wall, the farther back its rim.
    const joint = noise3(x / 4.3, y / 26, z / 4.3), split = Math.abs(noise3(x / 5.5 + 9, y / 40, z / 5.5));
    let off = 0.11 * up + 2.2 * joint * smooth(1.5, 5, tall) - bed.out * 1.15 - 1.0 * broken(x / 2.4, y / 2.4, z / 2.4) - 0.36 * broken(x / 0.85, y / 0.85, z / 0.85) - 0.16 * noise3(x * 2.4, y * 2.4, z * 2.4);
    off += 1.15 * (1 - smooth(0.02, 0.09, split)) * smooth(0.5, 2.5, up);
    // Scree against the foot in places; elsewhere the floods have cut under it.
    const scree = noise2(x / 8, z / 8, 951);
    off += -1.5 * smooth(0.5, 0.75, scree) * Math.exp(-Math.max(-0.4, up) / 0.8) + 0.75 * smooth(0.55, 0.3, scree) * Math.exp(-(((up - 0.7) / 0.6) ** 2));
    const crest = top + 0.35 * noise3(x / 2.2, 4, z / 2.2) + 0.12 * noise3(x * 1.4, 9, z * 1.4) - 1.0 * smooth(3.9, BACK, rockD(x, z));
    d = Math.max((off - dR) * 0.62, (y - crest) * 0.8);
    const c = caveDist(x, z);
    if (c < 5) {
      const o = -hollow(x, y, z, up, c);
      if (o > d) {
        d = o;
        rock.cap = 1;
      }
    }
  }
  for (const [bx, bz, l, h, turn] of BOULDERS) {
    const dx = x - bx, dz = z - bz;
    if (dx * dx + dz * dz > 30) continue;
    // Rounded by the water, flat sides still showing.
    const c = Math.cos(turn), s = Math.sin(turn), u = (c * dx + s * dz) / l, w = (c * dz - s * dx) / (l * 0.72), v = (y - floorAt(bx, bz) - h * 0.42) / (h * 0.95);
    const q = (Math.abs(u) ** 2.7 + Math.abs(v) ** 2.7 + Math.abs(w) ** 2.7) ** (1 / 2.7) - 1 + 0.5 * noise3(x / 1.5, y / 1.5, z / 1.5) + 0.28 * broken(x / 1.1, y / 1.1, z / 1.1) + 0.06 * noise3(x * 3, y * 3, z * 3);
    if (q * h * 0.7 < d) {
      d = q * h * 0.7;
      rock.cap = 0;
    }
  }
  return d;
}

/** The open space of a passage: distance to its wall, negative inside. c = distance to its side in plan. */
function hollow(x: number, y: number, z: number, up: number, c: number): number {
  const { n } = caveOf(x, z), C = CAVES[n], s = C.seed, u = Math.max(-0.5, up), v = u / C.high;
  let e: number;
  if (C.kind === 0) {
    // A tall cleft: widest near the floor, closing upward, shelves where the water stood.
    e = Math.max(c + 0.5 + 1.9 * v * v + 0.3 * Math.sin(u * 2.1 + s), (u - C.high * (0.85 + 0.4 * noise3(x / 4, s, z / 4))) * 0.8);
  } else if (C.kind === 1) {
    // A lava tube: an even vault, benches along the sides where the last flows stood.
    const w = Math.max(0, 3 + c);
    e = (Math.sqrt((w / 3) ** 2 + (Math.max(0, u - 1.1) / (C.high - 1.1)) ** 2) - 1) * 2.4 + 0.15 + 0.28 * smooth(1.05, 0.85, u) + 0.12 * Math.exp(-(((u - 1.7) / 0.14) ** 2));
    return finishHollow(e + 0.5 * noise3(x / 3.4 + s, y / 3.2, z / 3.4) + 0.12 * noise3(x / 0.8, y / 0.5 + s, z / 0.8), C, x, y, z, up);
  } else if (C.kind === 3) {
    // Dissolved along a crack in the gypsum: straight sides, notched where the water stood, narrowing to a slot above.
    e = Math.max(c + 0.1 + 0.16 * Math.max(0, u - 1.7) ** 2 - 0.22 * Math.exp(-(((u - 0.9) / 0.3) ** 2)), (u - C.high * (0.9 + 0.4 * noise3(x / 4, s, z / 4))) * 0.8);
    return finishHollow(e + 0.55 * noise3(x / 2.4 + s, y / 2.4, z / 2.4) + 0.2 * noise3(x / 0.8, y / 0.8 + s, z / 0.8) + 0.1 * noise3(x / 0.35, y / 0.35, z / 0.35), C, x, y, z, up);
  } else {
    // Low and wide under a flat bed; the sides taper to a crack.
    e = Math.max(c - 0.5 * smooth(1.6, 0.4, Math.abs(u - 1.3)) - 0.1, (u - C.high * (0.92 + 0.3 * noise3(x / 5, s, z / 5)) + 0.12 * Math.max(0, c + 1) ** 2) * 0.9);
  }
  bedAt(bedOf(x, y, z));
  e += 0.75 * noise3(x / 2.7 + s, y / 2.2, z / 2.7) + 0.3 * noise3(x / 0.95, y / 0.95 + s, z / 0.95) + 0.4 * bed.out + 0.1 * noise3(x * 2.8, y * 2.8, z * 2.8) + (C.kind === 2 ? 0.12 : 0.32) * broken(x / 1.2, y / 1.2, z / 1.2);
  return finishHollow(e, C, x, y, z, up);
}
function finishHollow(e: number, C: Cave, x: number, y: number, z: number, up: number): number {
  if (C.hole && up > 1.6) {
    const [hx, hz, r] = C.hole;
    e = Math.min(e, (len(x - hx, z - hz) - r * (0.8 + 0.16 * (up - 2)) + 0.9 * noise3(x / 1.4, y / 1.4, z / 1.4)) * 0.8);
  }
  return e * 0.75;
}

const CELL = TOUCH ? 0.42 : 0.32, SPAN = 44;
const TOPS = 0.2;

interface Piece { x: number; y0: number; y1: number; z: number }

export class Canyon {
  readonly group = new THREE.Group();
  private todo: Piece[] = [];
  private work: { p: Piece; steps: Generator<void, THREE.BufferGeometry | null> } | null = null;
  private mat = cliffMaterial(false, true);
  readonly formations: Formations;
  /** Tops of the rock from above, for the feet. */
  private tnx = Math.ceil(AREA.nx / TOPS);
  private tnz = Math.ceil(AREA.nz / TOPS);
  private tops = new Float32Array(this.tnx * this.tnz).fill(-1e9);

  constructor(private height: (x: number, z: number) => number) {
    // Cubes that the surface may pass, on one common grid.
    const size = SPAN * CELL;
    for (let z = -196; z < -70; z += size)
      for (let x = -198; x < 56; x += size) {
        let lo = 1e9, hi = -1e9;
        for (let b = -1; b <= size + 1; b += 1)
          for (let a = -1; a <= size + 1; a += 1) {
            const px = x + a, pz = z + b, D = rockD(px, pz), t = topAt(px, pz), f = floorAt(px, pz);
            if (D < -2.5 || D > BACK + 0.3 || t - f < 1 || caveDist(px, pz) > 30 && px > 40) continue;
            lo = Math.min(lo, f);
            hi = Math.max(hi, t);
          }
        for (const [bx, bz, l, h] of BOULDERS)
          if (bx > x - l - 1 && bx < x + size + l + 1 && bz > z - l - 1 && bz < z + size + l + 1) {
            lo = Math.min(lo, floorAt(bx, bz));
            hi = Math.max(hi, floorAt(bx, bz) + 2 * h);
          }
        if (hi > lo) this.todo.push({ x, z, y0: Math.floor((lo - 0.9) / CELL) * CELL, y1: hi + 0.9 }) // (one grid for all: the pieces meet);
      }
    this.gravel();
    this.formations = new Formations(solid);
    this.group.add(this.formations.group);
    this.figures();
    this.group.traverse((o) => (o.renderOrder = -1));
  }

  get built(): boolean {
    return !this.todo.length && !this.work;
  }

  /** Goes on building, `budget` ms at most, what is nearest first. True when something new has appeared. */
  build(x: number, z: number, budget: number): boolean {
    const t0 = performance.now();
    let fresh = false;
    while (performance.now() - t0 < budget) {
      if (!this.work) {
        if (!this.todo.length) break;
        const m = (SPAN * CELL) / 2, d = (p: Piece) => len(p.x + m - x, p.z + m - z);
        let k = 0;
        this.todo.forEach((p, i) => { if (d(p) < d(this.todo[k])) k = i; });
        const p = this.todo.splice(k, 1)[0], s = (SPAN + 1) * CELL;
        this.work = { p, steps: skinning(solid, [p.x, p.y0, p.z], [p.x + s, p.y1, p.z + s], CELL, paint, wanted) };
      }
      const r = this.work.steps.next();
      if (!r.done) continue;
      this.work = null;
      if (!r.value) continue;
      const m = new THREE.Mesh(r.value, this.mat);
      m.renderOrder = -1;
      this.stamp(r.value);
      this.group.add(m);
      fresh = true;
    }
    return fresh;
  }

  /** The triangles that look up, into the map of tops. */
  private stamp(g: THREE.BufferGeometry): void {
    const pos = g.getAttribute('position').array, index = g.getIndex()!.array;
    for (let k = 0; k < index.length; k += 3) {
      const a = index[k] * 3, b = index[k + 1] * 3, c = index[k + 2] * 3;
      const ax = (pos[a] - AREA.x0) / TOPS, az = (pos[a + 2] - AREA.z0) / TOPS, bx = (pos[b] - AREA.x0) / TOPS, bz = (pos[b + 2] - AREA.z0) / TOPS, cx = (pos[c] - AREA.x0) / TOPS, cz = (pos[c + 2] - AREA.z0) / TOPS;
      const D = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
      if (Math.abs(D) < 1e-6) continue;
      for (let j = Math.max(0, Math.ceil(Math.min(az, bz, cz))); j <= Math.min(this.tnz - 1, Math.max(az, bz, cz)); j++)
        for (let i = Math.max(0, Math.ceil(Math.min(ax, bx, cx))); i <= Math.min(this.tnx - 1, Math.max(ax, bx, cx)); i++) {
          const u = ((bz - cz) * (i - cx) + (cx - bx) * (j - cz)) / D, v = ((cz - az) * (i - cx) + (ax - cx) * (j - cz)) / D;
          if (u < -1e-6 || v < -1e-6 || u + v > 1 + 1e-6) continue;
          const h = u * pos[a + 1] + v * pos[b + 1] + (1 - u - v) * pos[c + 1], q = j * this.tnx + i;
          if (h > this.tops[q]) this.tops[q] = h;
        }
    }
  }

  /** Highest rock over a point, null where there is none. */
  cap(x: number, z: number): number | null {
    const u = (x - AREA.x0) / TOPS, v = (z - AREA.z0) / TOPS, i = Math.floor(u), j = Math.floor(v);
    if (i < 0 || j < 0 || i >= this.tnx - 1 || j >= this.tnz - 1) return null;
    let sum = 0, w = 0, most = -1e9;
    for (let b = 0; b < 2; b++) for (let a = 0; a < 2; a++) most = Math.max(most, this.tops[(j + b) * this.tnx + i + a]);
    if (most < -1e8) return null;
    for (let b = 0; b < 2; b++)
      for (let a = 0; a < 2; a++) {
        const h = this.tops[(j + b) * this.tnx + i + a], k = (a ? u - i : 1 - u + i) * (b ? v - j : 1 - v + j);
        if (h > most - 1) { sum += h * k; w += k; } // (not a mean of the rim and the ledge far below it)
      }
    return w > 0.25 ? sum / w : null;
  }

  /** Close enough to matter. */
  near(x: number, z: number): boolean {
    if (rockD(x, z) > -14 && rockD(x, z) < 14) return true;
    return BOULDERS.some((b) => Math.abs(b[0] - x) < 9 && Math.abs(b[1] - z) < 9);
  }
  dist(x: number, y: number, z: number): number {
    return rockD(x, z) > BACK - 0.4 ? 9 : solid(x, y, z);
  }
  /** Inside the rock: how deep, and the way out sideways; null outside it. */
  inside(p: { x: number; y: number; z: number }): { deep: number; nx: number; nz: number } | null {
    if (!this.near(p.x, p.z)) return null;
    const d = this.dist(p.x, p.y, p.z);
    if (d >= 0) return null;
    const e = 0.2, gx = this.dist(p.x + e, p.y, p.z) - this.dist(p.x - e, p.y, p.z), gz = this.dist(p.x, p.y, p.z + e) - this.dist(p.x, p.y, p.z - e), l = len(gx, gz);
    const [nx, nz] = l > 0.1 ? [gx / l, gz / l] : riverOut(p.x, p.z);
    return { deep: -d * 1.4, nx, nz };
  }

  /** Daylight at the walker: 1 in the open, little in the depth of a passage. */
  light(x: number, y: number, z: number): number {
    const c = caveDist(x, z);
    if (c > 0.5 || y > floorAt(x, z) + 5 || riverD(x, z) < -1.5) return 1;
    return Math.min(1, caveLight(x, z) / 0.62);
  }

  /**
   * Places where the stains and the relief of a wall happen to look like something from afar. Each is a spot on
   * the rock seen from the river (or from inside a passage), with the way along the wall.
   */
  private figures(): void {
    // from x, z, height above the floor; looking toward x, z; size (half height), m
    const spots = [[-157.5, -142.5, 5.5, -167.5, -159.8, 1.6], [-72.5, -142.5, 3.6, -89.8, -152.5, 1.2], [-105, -125, 4.3, -95, -107.7, 1.5], [-27.5, -155, 2.6, -17.5, -172.3, 1.25]]; // (smooth stretches of the wall)
    spots.forEach(([x, z, up, tx, tz, size], k) => {
      const l = len(tx - x, tz - z), dx = (tx - x) / l, dz = (tz - z) / l, y = floorAt(x, z) + up;
      for (let t = 0; t < 22; ) {
        const d = solid(x + dx * t, y, z + dz * t);
        if (d < 0.05) {
          const e = 1.2, nx = solid(x + dx * t + e, y, z + dz * t) - solid(x + dx * t - e, y, z + dz * t), nz = solid(x + dx * t, y, z + dz * t + e) - solid(x + dx * t, y, z + dz * t - e), n = len(nx, nz) || 1;
          FIGURES.uFigAt.value[k].set(x + dx * t, y, z + dz * t, size);
          FIGURES.uFigX.value[k].set(nz / n, 0, -nx / n);
          this.spots.push([x + dx * t, y, z + dz * t, nx / n, nz / n]);
          return;
        }
        t += Math.max(0.08, d * 0.6);
      }
    });
  }
  /** (For the checks.) */
  readonly spots: number[][] = [];

  /** Gravel and broken rock along the walls and on the floor of the passages. */
  private gravel(): void {
    const KINDS = 6, r = rng(21, 4, 960), lists: THREE.Matrix4[][] = Array.from({ length: KINDS * 3 }, () => []), q = new THREE.Quaternion(), e = new THREE.Euler();
    for (let n = TOUCH ? 9000 : 20000; n > 0; n--) {
      const x = -190 + 220 * r(), z = -188 + 104 * r(), a = r(), b = r(), kind = Math.floor(r() * KINDS), tall = topAt(x, z) - floorAt(x, z), d = riverD(x, z), c = caveDist(x, z);
      if (tall < 1.5) continue;
      const side = Math.min(-d, c < 0 ? -c : 99) < 0 ? -Math.max(d, c) : c < 0 && d > 0 ? -c : -d; // (distance from the wall)
      if (side < -0.3 || Math.min(d, c) > 0.3) continue;
      const heap = smooth(0.35, 0.7, noise2(x / 6, z / 6, 961));
      if (a > (0.12 + 0.9 * heap) * Math.exp(-Math.max(0, side) / (1 + 1.2 * heap)) + 0.03) continue;
      const s = Math.min(c < 0 ? 0.26 : 0.55, 0.055 * (1 - b * 0.99) ** -0.58) * (side > 2 ? 0.55 : 1);
      e.set((r() - 0.5) * 1.1, r() * 6.28, (r() - 0.5) * 1.1);
      q.setFromEuler(e);
      const sink = lay(this.height, x, z, s, q);
      lists[kind + (s < 0.16 ? KINDS : s > HEAVY ? KINDS * 2 : 0)].push(new THREE.Matrix4().compose(new THREE.Vector3(x, this.height(x, z) - sink + s * (0.2 * r() - 0.1), z), q, new THREE.Vector3(s, s * (0.65 + 0.4 * r()), s)));
    }
    const mat = stoneMaterial();
    lists.forEach((l, k) => {
      if (!l.length) return;
      const m = new THREE.InstancedMesh(k >= KINDS * 2 ? heavy(9100 + k, 0.75) : chip(9100 + k, k < KINDS ? 1 : 0, 0.75, k % 3 > 0), mat, l.length);
      l.forEach((t, i) => m.setMatrixAt(i, t));
      this.group.add(m);
    });
  }
}

/** Parts of the surface that can be seen: not the hidden back, not what lies under the floor. */
const wanted = (x: number, y: number, z: number): number => (rockD(x, z) < BACK - 0.25 && y > floorAt(x, z) - 0.5 ? 1 : -1);

function paint(x: number, y: number, z: number, cap: number, open: number, ny: number): { tint: V3; info: V3 } {
  const floor = floorAt(x, z), top = topAt(x, z), up = y - floor, b = bedOf(x, y, z);
  bedAt(b);
  const c0 = BEDS[Math.max(0, bed.k - 1)].tint, c1 = BEDS[bed.k].tint, m = smooth(0, 0.3, bed.f), t = 0.78 + 0.34 * noise2(x / 3 + y / 7, z / 3, 971) + 0.24 * noise3(x / 1.2, y / 1.2, z / 1.2);
  // The lid of lava on top, dark, with a ragged lower edge.
  const lid = cap > 0.5 ? 0 : smooth(1.7, 1.1, top - y + 1.4 * noise3(x / 3.5, 2, z / 3.5)) * smooth(4, 6.5, top - floor);
  const mix = (k: 0 | 1 | 2, l: number) => t * ((c0[k] * (1 - m) + c1[k] * m) * (1 - lid) + l * lid);
  const tint: V3 = [mix(0, 0.5), mix(1, 0.485), mix(2, 0.47)];
  let light = open, foot = up, layer = b - 60;
  if (cap > 0.5) {
    const kind = CAVES[caveOf(x, z).n].kind, v = t * (0.85 + 0.3 * noise2(x * 1.3, z * 1.3 + y, 972));
    // (Along a vault the beds run level with it: no hard edges between them there.)
    const flat = 0.75 * smooth(0.4, 0.85, Math.abs(ny));
    for (let k = 0; k < 3; k++) tint[k] += (t * [0.84, 0.81, 0.76][k] - tint[k]) * flat;
    // Basalt glaze, its flow lines level with the floor; pale calcite; paler gypsum with thin partings of clay.
    if (kind === 1) tint.splice(0, 3, 0.42 * v, 0.4 * v, 0.39 * v), layer = up * 1.5 + 0.2 * noise3(x / 2, y, z / 2);
    else if (kind === 2) tint.splice(0, 3, ...[1.12, 1.03, 0.88].map((k, i) => v * (0.45 * k + 0.55 * tint[i] / t)));
    else if (kind === 3) { const clay = 0.6 * smooth(0.12, 0.4, Math.abs(noise2(3, b * 1.1, 973) - 0.5)); tint.splice(0, 3, v * (1.22 - 0.62 * clay), v * (1.16 - 0.62 * clay), v * (1.04 - 0.56 * clay)); }
  }
  if (cap > 0.5) light = open * Math.sqrt(Math.min(1, 0.05 + caveLight(x, z) / 0.62)), foot = up + 9 * smooth(0.25, 1.3, up); // (its own darkness, not that of the map)
  else if (ny > 0.6 && up > 2) foot = 20;
  return { tint, info: [Math.max(0, foot), layer, light] };
}
