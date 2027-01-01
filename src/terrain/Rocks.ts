import { relicClear } from '../game/relicPath';
import * as THREE from 'three';
import { harborSealGeometry, pittedRockGeometry } from './landmarkRocks';
import { ConvexGeometry } from 'three/addons/geometries/ConvexGeometry.js';
import { mergeGeometries, mergeVertices, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import type RAPIER from '@dimforge/rapier3d';
import type { QualitySettings } from '../config';
import type { Physics } from '../physics/Physics';
import { makeLunar, NOISE_GLSL } from '../render/lunar';
import { markRange } from '../render/upload';
import { hash2, mulberry32, type TerrainData } from './TerrainData';
import { site as currentSite } from '../world';

const CELL = 32;
const VARIANTS = 6;
/** Rocks bigger than this get colliders within COLLIDER_RADIUS. */
const COLLIDER_BIG = 0.25;
const COLLIDER_RADIUS = 70;
/** Cobbles 10–25 cm get colliders only in the rover's own and adjacent cells. */
const COLLIDER_SMALL = 0.1;
/** Mars: shapes of the pale, worn stones of the local bed, half drowned in sand (after the VARIANTS). */
const PAVERS = 6;
const BOULDER_GRID = 8;
const BOULDER_CELL = 64;
const BOULDER_VARIANTS = 4;
const OUTCROP_VARIANTS_MARS = 4;
/** Boulder probability per BOULDER_GRID cell: base + steep slopes + rocky pavement (each weight ≤ 1). */
const BOULDER_P0 = 0.004;
const BOULDER_P_SLOPE = 0.12;
const BOULDER_P_PAVE = 0.05;
const BOULDER_P_MAX = BOULDER_P0 + BOULDER_P_SLOPE + BOULDER_P_PAVE;
/** Gravel layer (5–30 cm) in the 3 × 3 cells around the rover, per m² (Mars: the most it may come to). */
const GRAVEL = { moon: 0.7, mars: 1.1 };
/** The Moon: stones at Taurus-Littrow against Hadley's mare, which is poor in them (AS17-145 and AS15-82 pans). */
const MOON_SITE: Record<string, number> = { apollo17: 2.6, apollo15: 1.4 };
const GRAVEL_CAP = Math.ceil((9 * CELL * CELL * GRAVEL.mars * 1.2) / VARIANTS) + 32;
/** Mars: diameters of the gravel layer and of the cobbles drawn everywhere, m. */
const MARS_D = { gravel: [0.1, 0.25], cobble: [0.25, 2.2] } as const;

interface Rock {
  x: number; y: number; z: number;
  r: number; sx: number; sy: number; sz: number;
  q: THREE.Quaternion;
  v: number;
  albedo: number;
  outcrop?: boolean;
}

/** The stones of one cell, laid out once: their instance matrices and colours ready to copy. */
interface Stones {
  rocks: Rock[];
  mat: Float32Array;
  col: Float32Array;
}
interface Cell {
  cobbles: Stones;
  /** Sown only close to the rover. */
  gravel?: Stones;
}
/** A stone this small on screen (radius / distance, ~7 px) is drawn with the coarse shape. */
const COARSE = 0.008;
/** Mars, where far more of them lie about: a little nearer. */
const COARSE_MARS = 0.014;
/** Mars: a stone under about two pixels across is left out. */
const MIN_ANGLE_MARS = 0.0018;
/** The instances are chosen anew every so many metres. */
const REGATHER = 6;
const cellId = (x: number, z: number) => (x + 32768) * 65536 + z + 32768;

/** Seeded 3D value noise + fbm (for rock shapes). */
function noise3(seed: number): (x: number, y: number, z: number) => number {
  const h = (i: number, j: number, k: number) => hash2(i * 73856093 + k * 19349663, j * 83492791 + seed, seed);
  const sm = (t: number) => t * t * (3 - 2 * t);
  return (x, y, z) => {
    const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z);
    const fx = sm(x - i), fy = sm(y - j), fz = sm(z - k);
    const l = (a: number, b: number, t: number) => a + (b - a) * t;
    return l(
      l(l(h(i, j, k), h(i + 1, j, k), fx), l(h(i, j + 1, k), h(i + 1, j + 1, k), fx), fy),
      l(l(h(i, j, k + 1), h(i + 1, j, k + 1), fx), l(h(i, j + 1, k + 1), h(i + 1, j + 1, k + 1), fx), fy),
      fz,
    ) * 2 - 1;
  };
}

function fbm(n: (x: number, y: number, z: number) => number, v: THREE.Vector3, f: number, oct: number): number {
  let s = 0, a = 0.5;
  for (let o = 0; o < oct; o++) {
    s += a * n(v.x * f + o * 7.1, v.y * f + o * 3.3, v.z * f + o * 5.7);
    f *= 2.1;
    a *= 0.5;
  }
  return s;
}

export type RockTint = { base: THREE.Color; dust: THREE.Color | null };

/**
 * Rock shape: an irregular, lumpy body (multi-octave noise on an ellipsoid)
 * with a few softly bevelled fracture faces — subangular to subrounded, as
 * real blocks are after impact fragmentation and erosion. Smooth normals; the
 * vertex colour carries mineral mottling and (on Mars) dust settled on top.
 */
function rockGeometry(seed: number, detail: number, tint: RockTint, blocky = false): THREE.BufferGeometry {
  let g: THREE.BufferGeometry = new THREE.IcosahedronGeometry(1, detail);
  g.deleteAttribute('uv');
  g.deleteAttribute('normal');
  g = mergeVertices(g);
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  const rnd = mulberry32(seed);
  const n = noise3(seed);
  // 0 = weathered and rounded, 1 = fresh and blocky. Lunar blocks ("blocky"): many
  // fracture planes like an impact fragment, but every edge softened - micrometeorite
  // bombardment rounds lunar rocks over millions of years (cf. the station 6 boulder).
  const angular = blocky ? 0.75 + 0.25 * rnd() : rnd();
  const nCuts = blocky ? 5 + Math.floor(rnd() * 4) : 2 + Math.floor(rnd() * 3);
  const cuts = Array.from({ length: nCuts }, () => ({
    d: new THREE.Vector3(rnd() - 0.5, rnd() - 0.6, rnd() - 0.5).normalize(),
    c: blocky ? 0.55 + rnd() * 0.25 : 0.62 + rnd() * 0.25,
  }));
  const elong = new THREE.Vector3(0.85 + rnd() * 0.45, 0.6 + rnd() * 0.35, 0.8 + rnd() * 0.4);
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i).normalize();
    let s = 1 + 0.3 * fbm(n, v, 1.1, 2) + 0.07 * fbm(n, v, 4.3, 2) + 0.025 * fbm(n, v, 11, 2);
    // Fracture faces: pull the surface onto the plane with a rounded edge (no hard box corners).
    for (const cut of cuts) {
      const d = v.dot(cut.d) * s;
      if (d > cut.c - 0.15) {
        const t = THREE.MathUtils.smoothstep(d, cut.c - 0.15, cut.c + 0.2) * (0.35 + 0.5 * angular);
        s *= 1 - t * (1 - cut.c / Math.max(d, cut.c));
      }
    }
    // Flatter underside: the rock rests on the regolith.
    if (v.y < -0.3) s *= 1 - (-v.y - 0.3) * 0.35;
    v.multiplyScalar(s).multiply(elong);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return colorize(g, n, tint);
}

/**
 * One piece of the station 6 split boulder (unit-body space): the lumpy breccia mass cut
 * between two fracture planes. Built by ray-casting from the slab's centre to whichever
 * comes first - the boulder's rough surface or a fracture plane (blended over a few cm,
 * a broken edge rounded by 100 Myr of micrometeorites) - so the split faces are exactly
 * flat and the outer surface stays lumpy and pitted; no folded triangles.
 */
function splitPieceGeometry(seed: number, a: { n: THREE.Vector3; d: number } | null, b: { n: THREE.Vector3; d: number } | null, tint: RockTint): THREE.BufferGeometry {
  const n = noise3(seed);
  const rnd = mulberry32(seed + 77);
  const tmp = new THREE.Vector3();
  // Rough body: radius along a direction; lumps of every size, a few big bulges.
  // Plus old fracture facets, worn round: a blocky mass, not an egg.
  const facets = Array.from({ length: 9 }, () => ({ n: new THREE.Vector3(rnd() - 0.5, (rnd() - 0.4) * 1.2, rnd() - 0.5).normalize(), d: 0.72 + rnd() * 0.22 }));
  const bodyR = (u: THREE.Vector3) => {
    // (The pits and knobs of the breccia down to ~5 cm.)
    let r = 1 + 0.26 * fbm(n, u, 1.1, 2) + 0.1 * fbm(n, u, 3.3, 2) + 0.05 * fbm(n, u, 8, 2) + 0.03 * fbm(n, u, 20, 1) + 0.014 * fbm(n, u, 47, 1);
    for (const f of facets) {
      const k = u.dot(f.n);
      if (k > 0.05) r = Math.min(r, r + (f.d / k - r) * 0.85 * Math.min(1, (k - 0.05) / 0.25));
    }
    return r;
  };
  const inside = (p: THREE.Vector3) => {
    const l = p.length();
    return l < 1e-4 || l < bodyR(tmp.copy(p).divideScalar(l));
  };
  // Slab centre: midway between the planes along the axis.
  const da = a ? a.d : -1.2, db = b ? b.d : 1.2;
  const c = new THREE.Vector3((Math.max(da, -0.95) + Math.min(db, 0.95)) / 2, -0.05, 0);
  let g: THREE.BufferGeometry = new THREE.IcosahedronGeometry(1, 6);
  g.deleteAttribute('uv');
  g.deleteAttribute('normal');
  g = mergeVertices(g);
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  const d = new THREE.Vector3(), q = new THREE.Vector3();
  const smin = (x: number, y: number, k: number) => {
    const h = Math.max(k - Math.abs(x - y), 0) / k;
    return Math.min(x, y) - h * h * k * 0.25;
  };
  for (let i = 0; i < p.count; i++) {
    d.fromBufferAttribute(p, i).normalize();
    // March out to the body surface, then bisect.
    let t0 = 0, t1 = 0.05;
    while (t1 < 3 && inside(q.copy(c).addScaledVector(d, t1))) { t0 = t1; t1 += 0.05; }
    for (let k = 0; k < 10; k++) {
      const tm = (t0 + t1) / 2;
      if (inside(q.copy(c).addScaledVector(d, tm))) t0 = tm; else t1 = tm;
    }
    let t = t0;
    // Fracture planes: the slab is n·x > a.d and n·x < b.d.
    for (const [pl, sign] of [[a, -1], [b, 1]] as const) {
      if (!pl) continue;
      const nd = pl.n.dot(d) * sign;
      if (nd > 1e-4) t = smin(t, (sign * (pl.d - pl.n.dot(c))) / nd, 0.05);
    }
    q.copy(c).addScaledVector(d, t);
    // Split faces are rough too, but only a little (fresh breccia).
    q.addScaledVector(d, fbm(n, q, 14, 2) * 0.008 - 0.004 * rnd());
    p.setXYZ(i, q.x, q.y, q.z);
  }
  g.computeVertexNormals();
  return colorize(g, n, tint);
}

/**
 * Lunar block as photographed at Apollo 17 station 6 and by every Apollo pan
 * (AS17-140-21497): an impact fragment of breccia or basalt - a few large flat fracture
 * faces meeting at edges that micrometeorites have rounded a little, a spalled corner or
 * two, a broad base sunk in the regolith. Flat faces come from projecting the surface
 * onto fracture planes; the edge rounding from a soft clamp near each plane.
 */
function lunarBlockGeometry(seed: number, tint: RockTint, detail: number): THREE.BufferGeometry {
  let g: THREE.BufferGeometry = new THREE.IcosahedronGeometry(1, detail);
  g.deleteAttribute('uv');
  g.deleteAttribute('normal');
  g = mergeVertices(g);
  const rnd = mulberry32(seed);
  const n = noise3(seed);
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  // Resting face and 5-8 fracture planes, biased to the sides and top (a block, not a
  // pebble): some deep (big faces), some shallow (chipped corners).
  const planes: [THREE.Vector3, number][] = [[new THREE.Vector3((rnd() - 0.5) * 0.3, -1, (rnd() - 0.5) * 0.3).normalize(), 0.35 + rnd() * 0.2]];
  const nP = 5 + Math.floor(rnd() * 4);
  for (let k = 0; k < nP; k++) {
    const a = (k / nP) * Math.PI * 2 + rnd() * 0.9;
    const up = k === 0 ? 0.8 + rnd() * 0.4 : (rnd() * 2 - 0.6) * 0.8;
    planes.push([new THREE.Vector3(Math.cos(a), up, Math.sin(a)).normalize(), 0.45 + rnd() * 0.4]);
  }
  const el = new THREE.Vector3(0.9 + rnd() * 0.45, 0.6 + rnd() * 0.35, 0.75 + rnd() * 0.4);
  const v = new THREE.Vector3();
  const R = 0.06; // edge rounding (in unit-body terms)
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    v.multiplyScalar(1 + fbm(n, v, 1.3, 2) * 0.16);
    for (const [nn, d] of planes) {
      const k = v.dot(nn);
      // Soft clamp: past d - R the surface eases onto the plane (rounded edge, flat face).
      if (k > d - R) {
        const e = k - (d - R);
        const target = d - R + R * (1 - Math.exp(-e / R));
        v.addScaledVector(nn, target - k);
      }
    }
    // A broken face is no plane: steps where a flake came off, hollows, worn corners, pits.
    const a = n(v.x * 2.1 + 5, v.y * 2.1, v.z * 2.1);
    v.multiplyScalar(1 - 0.07 * THREE.MathUtils.smoothstep(a, 0.0, 0.16) - 0.06 * THREE.MathUtils.smoothstep(a, 0.34, 0.46) + 0.16 * fbm(n, v, 2.9, 2) + fbm(n, v, 7.0, 2) * 0.06 + fbm(n, v, 17.0, 1) * 0.016);
    v.multiply(el);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return colorize(g, n, tint);
}

/**
 * Angular rock: a fresh fragment from weathering and rockfall - the convex hull of
 * points on an irregular, elongated body, so it has flat fracture faces and sharp
 * edges (flat shading), plus a few spalled-off corners.
 */
function angularGeometry(seed: number, tint: RockTint, tabular = false, detail = 3, chips = 0): THREE.BufferGeometry {
  // A broken fragment: a lumpy body cut by fracture planes - flat faces, sharp-ish edges,
  // corners and re-entrant spalls (the method that made the Pavonis roof blocks read as
  // broken basalt). Tabular: two near-parallel faces, as the slabs on the Jezero floor.
  let g: THREE.BufferGeometry = new THREE.IcosahedronGeometry(1, detail);
  g.deleteAttribute('uv');
  g.deleteAttribute('normal');
  g = mergeVertices(g);
  const rnd = mulberry32(seed);
  const n = noise3(seed);
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  const planes: [THREE.Vector3, number][] = [];
  if (tabular) {
    const up = new THREE.Vector3(rnd() * 0.2 - 0.1, 1, rnd() * 0.2 - 0.1).normalize();
    planes.push([up, 0.22 + rnd() * 0.15], [up.clone().negate(), 0.22 + rnd() * 0.12]);
  } else planes.push([new THREE.Vector3(0, -1, 0), 0.4 + rnd() * 0.2]); // resting face
  for (let k = 0; k < 7 + Math.floor(rnd() * 5); k++) {
    const nn = new THREE.Vector3(rnd() * 2 - 1, (rnd() * 2 - 1) * 0.7, rnd() * 2 - 1).normalize();
    planes.push([nn, 0.5 + rnd() * 0.38]);
  }
  const el = new THREE.Vector3(0.85 + rnd() * 0.4, tabular ? 1 : 0.65 + rnd() * 0.35, 0.7 + rnd() * 0.4);
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    v.multiplyScalar(1 + (fbm(n, v, 1.6, 2) - 0.0) * 0.18 + fbm(n, v, 5.5, 2) * 0.05);
    for (const [nn, d] of planes) {
      const k = v.dot(nn);
      if (k > d) v.addScaledVector(nn, (d - k) * (0.94 + 0.06 * n(v.x * 9, v.y * 9, v.z * 9)));
    }
    if (chips) {
      // A boulder is seen from a step away: its faces are broken, not sawn - hollows, steps, chipped edges.
      const a = n(v.x * 2.1 + 5, v.y * 2.1, v.z * 2.1), st = THREE.MathUtils.smoothstep(a, 0.05, 0.14) * 0.06 + THREE.MathUtils.smoothstep(a, 0.35, 0.42) * 0.05;
      v.multiplyScalar(1 - chips * (st + 0.09 * fbm(n, v, 3.2, 2) + 0.03 * n(v.x * 9, v.y * 9, v.z * 9)));
    }
    v.multiply(el);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  // Creased: flat faces meeting at edges, not a water-worn pebble.
  g = toCreasedNormals(g, 0.5);
  return colorize(g, n, tint);
}

/** Height of the sand round a paver, in its own unit frame (the shader banks dust up to it). */
const PAVER_SAND = 0.12;
/**
 * A stone of the Jezero floor's own bed, as they lie on every frame from the landing site: a low
 * hump worn smooth by the sand-laden wind, flat or ridged on top, cut by a few old joints whose
 * edges are long gone; its foot buried, pale with dust low down, blue-grey where the wind keeps
 * it clean (Mastcam-Z, sols 2-50). Unit size; only the part that can be seen is kept.
 */
function paverGeometry(seed: number, detail: number): THREE.BufferGeometry {
  let g: THREE.BufferGeometry = new THREE.IcosahedronGeometry(1, detail);
  g.deleteAttribute('uv');
  g.deleteAttribute('normal');
  g = mergeVertices(g);
  const rnd = mulberry32(seed), n = noise3(seed);
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  const el = new THREE.Vector3(0.95 + 0.25 * rnd(), 1, 0.6 + 0.3 * rnd());
  const cuts = Array.from({ length: 5 + Math.floor(rnd() * 3) }, (_, k) => {
    const a = rnd() * Math.PI * 2;
    // (One or two cut the top: a tilted crown, a ridge.)
    return { d: new THREE.Vector3(Math.cos(a), k < 2 ? 1.1 + rnd() : 0.05 + 0.4 * rnd(), Math.sin(a)).normalize(), c: 0.55 + 0.35 * rnd() };
  });
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i).normalize();
    let r = 1 + 0.42 * fbm(n, v, 1.5, 2) + 0.16 * fbm(n, v, 4.1, 2);
    // Soft minimum with the joint planes: worn edges.
    let e = Math.exp(-r * 11);
    for (const c of cuts) {
      const k = v.dot(c.d);
      if (k > 0.08) e += Math.exp((-c.c / k) * 11);
    }
    r = -Math.log(e) / 11 + 0.05 * fbm(n, v, 9, 2);
    v.multiplyScalar(r).multiply(el);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  const keep: number[] = [], ix = g.index!.array;
  for (let i = 0; i < ix.length; i += 3) if (Math.max(p.getY(ix[i]), p.getY(ix[i + 1]), p.getY(ix[i + 2])) > -0.3) keep.push(ix[i], ix[i + 1], ix[i + 2]);
  g.computeVertexNormals();
  g.setIndex(keep);
  const nr = g.getAttribute('normal') as THREE.BufferAttribute, col = new Float32Array(p.count * 3), low = new Float32Array(p.count).fill(PAVER_SAND);
  const clean = -0.35 + 0.95 * rnd(), pale = new THREE.Color(0.34, 0.232, 0.155), grey = new THREE.Color(0.215, 0.205, 0.18), c = new THREE.Color();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const t = fbm(n, v, 2.1, 3) * 1.1 + (v.y - 0.4) * 1.3 + clean - 0.5 + 0.25 * (1 - nr.getY(i));
    c.copy(pale).lerp(grey, THREE.MathUtils.smoothstep(t, -0.1, 0.3)).multiplyScalar(0.92 + 0.3 * fbm(n, v, 7, 2));
    col.set([c.r, c.g, c.b], i * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aLow', new THREE.BufferAttribute(low, 1));
  return g;
}

/** Share of the ground at (x, z) covered by rocks, relative to the site's mean: 0.1 .. 3. */
const strewn = (x: number, z: number) => {
  // Fields of stones and bare sand between them, tens of metres across, ragged at metres.
  const w = vnoise2(x * 0.021, z * 0.021, 611), u = vnoise2(x * 0.07 + 5, z * 0.07, 612), t = vnoise2(x * 0.24, z * 0.24 + 9, 613);
  return 0.1 + 2.9 * THREE.MathUtils.smoothstep(0.5 * w + 0.3 * u + 0.2 * t, 0.36, 0.72);
};
function vnoise2(x: number, z: number, seed: number): number {
  const i = Math.floor(x), j = Math.floor(z), a = x - i, b = z - j, u = a * a * (3 - 2 * a), v = b * b * (3 - 2 * b);
  const p = hash2(i, j, seed), q = hash2(i + 1, j, seed), r = hash2(i, j + 1, seed), s = hash2(i + 1, j + 1, seed);
  return p + (q - p) * u + (r - p) * v + (p - q - r + s) * u * v;
}

/**
 * Rock sizes on Mars (Golombek & Rapp 1997; used for every landing since, Golombek et al.
 * 2021 for Jezero): rocks of diameter D and more cover the share F = k exp(-q D) of the
 * ground, q = 1.79 + 0.152 / k, k the rock abundance. So their number per m2 and metre of D
 * is (4 k q / pi) exp(-q D) / D^2.
 */
class MarsSizes {
  readonly q: number;
  /** Rocks per m2 with D in lo..hi. */
  readonly n: number;
  constructor(k: number, private lo: number, private hi: number) {
    this.q = 1.79 + 0.152 / k;
    let s = 0;
    const N = 400;
    for (let i = 0; i < N; i++) {
      const D = lo * Math.pow(hi / lo, (i + 0.5) / N);
      s += (Math.exp(-this.q * D) / D) * (Math.log(hi / lo) / N);
    }
    this.n = ((4 * k * this.q) / Math.PI) * s;
  }
  /** A radius: D^-2 drawn directly, the exponential by rejection. */
  draw(rnd: () => number): number {
    const a = 1 / this.lo, b = 1 / this.hi;
    for (let i = 0; i < 40; i++) {
      const D = 1 / (a - rnd() * (a - b));
      if (rnd() < Math.exp(-this.q * (D - this.lo))) return D / 2;
    }
    return this.lo / 2;
  }
}

/**
 * Layered sedimentary block (cf. 'Bettys Rock', Perseverance Navcam PIA25658, and
 * Curiosity's flaky streambed rocks PIA25368): 7-13 thin laminae, each its own outline -
 * some stand out, some are eaten back by the wind - so the edges are stepped and flaky,
 * thin dark partings between them, the whole stack dipping a little.
 */
function layeredGeometry(seed: number, tint: RockTint, coarse = false, fine = false): THREE.BufferGeometry {
  const rnd = mulberry32(seed), n = noise3(seed);
  const S = coarse ? 11 : fine ? 52 : 24, K = coarse ? 2 : fine ? 7 : 3, L = (coarse ? 3 : 5) + Math.floor(rnd() * (coarse ? 2 : 4)), H = 1.15;
  // Beds of uneven thickness, each worn back by its own amount.
  const ths = Array.from({ length: L }, () => 0.35 + rnd() * rnd() * 1.6), sum = ths.reduce((a, b) => a + b, 0);
  const ero = ths.map(() => 0.8 + 0.24 * rnd());
  const dipX = (rnd() - 0.5) * 0.45, dipZ = (rnd() - 0.5) * 0.45, taper = 0.12 + 0.3 * rnd(), lean = (rnd() - 0.5) * 0.3, elong = 0.6 + 0.3 * rnd();
  // Joints: vertical fractures through the whole stack.
  const joints = Array.from({ length: 4 + Math.floor(rnd() * 3) }, () => ({ a: rnd() * Math.PI * 2, d: 0.55 + rnd() * 0.35 }));
  const rim = (az: number, t: number, l: number) => {
    const c = Math.cos(az), z = Math.sin(az);
    let R = 1.02;
    for (const k of joints) {
      const q = Math.cos(az - k.a);
      if (q > 0.05) R = -Math.log(Math.exp(-R * 20) + Math.exp((-k.d / q) * 20)) / 20;
    }
    // Hollows through several beds, flakes off one bed, chips.
    R *= 1 + 0.16 * n(c * 1.9, t * 2.2, z * 1.9) + 0.1 * n(c * 4.5, l * 3.7, z * 4.5) + (coarse ? 0 : 0.045 * n(c * 12, l * 5.1, z * 12));
    return R * ero[l] * (1 - taper * t);
  };
  const pos: number[] = [0, -H / 2, 0], ix: number[] = [];
  const put = (x: number, y: number, z: number, t: number) => pos.push(x + lean * t, y + dipX * x + dipZ * z, z * elong);
  // The top: pieces of the last bed flaked off in steps, the rest pitted and uneven.
  const crown = (x: number, z: number, e: number) => {
    const a = n(x * 1.7 + 4, 2, z * 1.7), b = ths[L - 1] / sum;
    return H / 2 + 0.045 * n(x * 2.6, 6, z * 2.6) + (fine ? 0.025 * n(x * 9, 8, z * 9) : 0) - Math.min(0.1, b * 0.6) * THREE.MathUtils.smoothstep(a, 0.0, 0.16) - 0.05 * Math.pow(e, 4);
  };
  let y = -H / 2, rings = 0;
  for (let l = 0; l < L; l++) {
    const th = (ths[l] / sum) * H, t0 = (y + H / 2) / H, t1 = t0 + th / H;
    for (const [t, out] of [[t0 + 0.1 * (t1 - t0), 0.985], [t0 + 0.88 * (t1 - t0), 1]] as const) {
      for (let i = 0; i < S; i++) {
        const az = (i / S) * Math.PI * 2, R = rim(az, t, l) * out;
        const x = Math.cos(az) * R, z = Math.sin(az) * R, h = -H / 2 + t * H + 0.03 * n(Math.cos(az) * 3, l * 2.3, Math.sin(az) * 3);
        // (No bed stands above the top where that has flaked off.)
        put(x, l < L - 1 ? Math.min(h, crown(x, z, 1) - 0.03 * (L - l)) : out < 1 ? Math.min(h, crown(x, z, 1) - 0.02) : crown(x, z, 1), z, t);
      }
      rings++;
    }
    y += th;
  }
  for (let k = 1; k < K; k++) {
    const e = 1 - k / K;
    for (let i = 0; i < S; i++) {
      const az = (i / S) * Math.PI * 2, R = rim(az, 1, L - 1) * e, x = Math.cos(az) * R, z = Math.sin(az) * R;
      put(x, crown(x, z, e), z, 1);
    }
    rings++;
  }
  const last = pos.length / 3;
  put(0, crown(0, 0, 0), 0, 1);
  for (let i = 0; i < S; i++) {
    const i1 = (i + 1) % S;
    ix.push(0, 1 + i, 1 + i1);
    for (let k = 0; k < rings - 1; k++) {
      const a = 1 + k * S + i, b = 1 + k * S + i1, c = a + S, d = b + S;
      ix.push(a, c, b, b, c, d);
    }
    const a = 1 + (rings - 1) * S;
    ix.push(a + i, last, a + i1);
  }
  let g: THREE.BufferGeometry = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(ix);
  g = toCreasedNormals(g, 0.7);
  // Sedimentary: lighter, buff-tan sandstone/mudstone, not the dark basalt.
  const sed: RockTint = { base: new THREE.Color(0.215, 0.15, 0.108), dust: tint.dust };
  return colorize(g, n, sed, 0.6);
}

/**
 * Bedded slabs: a ledge of 3-5 stacked plates with broken, irregular outlines,
 * each slightly offset and tilted - layered lava flows / sediments breaking up
 * along their bedding planes.
 */
function slabGeometry(seed: number, tint: RockTint): THREE.BufferGeometry {
  const rnd = mulberry32(seed);
  const n = noise3(seed);
  const parts: THREE.BufferGeometry[] = [];
  const layers = 2 + Math.floor(rnd() * 3);
  let y = -0.5;
  for (let l = 0; l < layers; l++) {
    // Plates as thick as a third of their width: blocky ledges, not sheets.
    const th = 0.26 + rnd() * 0.18;
    const shrink = 1 - l * (0.15 + rnd() * 0.12);
    const ox = (rnd() - 0.5) * 0.35, oz = (rnd() - 0.5) * 0.3;
    const pts: THREE.Vector3[] = [];
    // Broken outline: many points with jagged radius (spalled edges, re-entrant bites
    // smoothed by the hull into irregular facets), thickness varying around the rim.
    const sides = 14 + Math.floor(rnd() * 8);
    const bite = rnd() * Math.PI * 2;
    for (let k = 0; k < sides; k++) {
      const a = (k / sides) * Math.PI * 2 + (rnd() - 0.5) * 0.35;
      let r = shrink * (0.55 + 0.45 * rnd());
      // One side snapped off: a straight-ish fracture face.
      if (Math.cos(a - bite) > 0.6) r *= 0.7 + 0.1 * rnd();
      const x = Math.cos(a) * r * 1.1 + ox, z = Math.sin(a) * r * (0.6 + 0.3 * rnd()) + oz;
      const tk = th * (0.55 + 0.5 * rnd());
      pts.push(new THREE.Vector3(x, y + th * 0.25 * rnd(), z), new THREE.Vector3(x * (0.85 + 0.12 * rnd()), y + tk, z * (0.85 + 0.12 * rnd())));
    }
    // Inner points: the top and bottom of the plate are not planes (spalls, a hump, a dip).
    for (let k = 0; k < 10; k++) {
      const a = rnd() * Math.PI * 2, r = Math.sqrt(rnd()) * shrink * 0.7;
      const x = Math.cos(a) * r + ox, z = Math.sin(a) * r * 0.75 + oz;
      pts.push(new THREE.Vector3(x, y + th * (0.95 + 0.35 * rnd()), z), new THREE.Vector3(x, y - th * 0.2 * rnd(), z));
    }
    let g: THREE.BufferGeometry = new ConvexGeometry(pts);
    g.rotateZ((rnd() - 0.5) * 0.3);
    g.rotateX((rnd() - 0.5) * 0.25);
    g = g.index ? g.toNonIndexed() : g;
    g.deleteAttribute('uv');
    g.computeVertexNormals();
    parts.push(g);
    y += th * (0.8 + 0.1 * rnd());
  }
  const g = mergeGeometries(parts)!;
  return colorize(g, n, tint);
}

/**
 * Mars bedrock plate (Máaz / Séítah outcrops, cf. the Rochette ridge, PIA24840): a low
 * slab barely proud of the sand, its top flat and gently wavy, its rim rounded by wind
 * abrasion, its outline an irregular polygon broken along a few joint planes. A pillow
 * shape (superellipsoid-like: flat faces, rounded edges) with smooth normals - no boxes.
 * Unit size: x, z within about ±1, y within ±0.5.
 */
function plateGeometry(seed: number, tint: RockTint, detail = 4): THREE.BufferGeometry {
  const near = detail > 2, S = detail > 3 ? 84 : near ? 44 : detail > 1 ? 28 : 16, K = detail > 3 ? 15 : near ? 8 : detail > 1 ? 5 : 2, D = detail > 3 ? 5 : near ? 3 : detail > 1 ? 2 : 1;
  const rnd = mulberry32(seed), n = noise3(seed), v = new THREE.Vector3();
  // Joints: fracture edges of the outline (direction, distance from the centre).
  const joints = Array.from({ length: 4 + Math.floor(rnd() * 3) }, () => ({ a: rnd() * Math.PI * 2, c: 0.5 + rnd() * 0.35 }));
  const elong = 0.6 + rnd() * 0.35;
  // One to three joints run through the plate: the wind has opened them, sand lies in them.
  const cracks = Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => ({ a: rnd() * Math.PI, o: (rnd() - 0.5) * 0.8, w: 0.02 + 0.035 * rnd(), d: 0.35 + 0.5 * rnd() }));
  const outline = (az: number) => {
    const c = Math.cos(az), z = Math.sin(az);
    let R = 1 + 0.2 * n(c * 1.7 + 3, z * 1.7, 0.5) + 0.07 * n(c * 5, z * 5, 2.5);
    for (const j of joints) {
      const k = Math.cos(az - j.a);
      if (k > 0.05) R = -Math.log(Math.exp(-R * 14) + Math.exp((-j.c / k) * 14)) / 14;
    }
    // (No fracture is straight: bitten out at a hand's width, chipped at a finger's.)
    return R * (1 + 0.1 * n(c * 4.2, z * 4.2, 7.5) + (near ? 0.05 * n(c * 11, z * 11, 4.5) + 0.03 * n(c * 27, z * 27, 8.5) : 0));
  };
  const top = (x: number, z: number, e: number) => {
    // A low hump, hollows scoured by the sand, ledges where a bed has flaked off.
    v.set(x, 0, z);
    let h = 0.3 + 0.24 * fbm(n, v, 1.5, 2) + 0.07 * n(x * 5.5, 3, z * 5.5);
    const led = n(x * 1.9 + 7, 1, z * 1.9);
    h -= 0.15 * THREE.MathUtils.smoothstep(led, 0.05, 0.17) + 0.1 * THREE.MathUtils.smoothstep(led, 0.4, 0.5);
    if (near) h += 0.03 * n(x * 13, 5, z * 13);
    for (const c of cracks) {
      const d = x * Math.cos(c.a) + z * Math.sin(c.a) - c.o + 0.12 * n(x * 2.3, 9, z * 2.3) + 0.04 * n(x * 7, 11, z * 7);
      h -= c.d * Math.exp(-((d / c.w) ** 2) * (near ? 1 : 0.5));
    }
    // The rim worn round.
    return h - 0.34 * Math.pow(e, 7);
  };
  const pos: number[] = [0, top(0, 0, 0), 0], ix: number[] = [];
  for (let k = 1; k <= K + D; k++)
    for (let i = 0; i < S; i++) {
      const az = (i / S) * Math.PI * 2, R = outline(az);
      if (k <= K) {
        const e = Math.pow(k / K, 0.8), x = Math.cos(az) * R * e, z = Math.sin(az) * R * e * elong;
        pos.push(x, top(x, z, e), z);
      } else {
        // The broken side: harder beds stand out, softer ones are eaten back.
        const t = (k - K) / D, x = Math.cos(az), z = Math.sin(az), y0 = top(x * R, z * R * elong, 1);
        const o = R * (1 + 0.05 * t + 0.045 * n(x * 3, t * 5, z * 3));
        pos.push(x * o, y0 + (-0.62 - y0) * t, z * o * elong);
      }
    }
  for (let i = 0; i < S; i++) {
    const i1 = (i + 1) % S;
    ix.push(0, 1 + i1, 1 + i);
    for (let k = 0; k < K + D - 1; k++) {
      const a = 1 + k * S + i, b = 1 + k * S + i1, c = a + S, d = b + S;
      ix.push(a, b, c, b, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(ix);
  g.computeVertexNormals();
  // Light-toned tops: the plates hold a thicker, brighter dust coat than loose rocks.
  colorize(g, n, { base: tint.base, dust: tint.dust ? tint.dust.clone().multiplyScalar(1.45) : null }, 0.85);
  // (Sand lies up the foot: see PAVER_SAND.)
  g.setAttribute('aLow', new THREE.BufferAttribute(new Float32Array(pos.length / 3).fill(0.01), 1));
  return g;
}

/** Vertex colours: mottled albedo; on Mars a coat of bright dust on upward faces (up to dustMax). */
function colorize(g: THREE.BufferGeometry, n: (x: number, y: number, z: number) => number, tint: RockTint, dustMax = 0.4): THREE.BufferGeometry {
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  const nr = g.getAttribute('normal') as THREE.BufferAttribute;
  const col = new Float32Array(p.count * 3);
  const v = new THREE.Vector3(), c = new THREE.Color();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const m = 0.85 + 0.2 * fbm(n, v, 6, 2) + 0.08 * n(v.x * 23, v.y * 23, v.z * 23);
    c.copy(tint.base).multiplyScalar(m);
    if (tint.dust) {
      // Dust settles only on the flatter upper faces, patchily; sides stay dark basalt.
      const up = THREE.MathUtils.smoothstep(nr.getY(i), 0.55, 0.95) * (0.35 + 0.55 * (fbm(n, v, 3, 2) * 0.5 + 0.5));
      c.lerp(tint.dust, THREE.MathUtils.clamp(up * (dustMax > 0.4 ? 1.1 : 0.7), 0, dustMax));
    }
    col.set([c.r, c.g, c.b], i * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

/**
 * Rocks: cobbles streamed around the rover (deterministic per 32 m cell) plus
 * metre-scale boulders and bedrock outcrops over the DTM window, placed by slope:
 * thin regolith on steep rille walls and crater rims exposes and sheds rock.
 */
export class Rocks {
  readonly group = new THREE.Group();
  private meshes: THREE.InstancedMesh[] = [];
  private boulderNear: THREE.InstancedMesh[] = [];
  private boulderFar: THREE.InstancedMesh[] = [];
  private outcropFar: THREE.InstancedMesh[] = [];
  /** Outcrop shapes: the Moon's bedded slab; on Mars several bedrock plates. */
  private outcropMeshes: THREE.InstancedMesh[] = [];
  private boulders: Rock[] = [];
  /** Matrix (16) and colour (3) of each boulder, filled at its first use. */
  private boulderData: (Float32Array | undefined)[] = [];
  private boulderGrid = new Map<number, number[]>();
  private cellKey = '';
  private boulderKey = '';
  private colliders = new Map<number, { small: boolean; list: RAPIER.Collider[] }>();
  private boulderColliders = new Map<number, RAPIER.Collider>();
  private rockSize = new Map<number, number>();
  private q: QualitySettings;
  private tmpN = [0, 0, 0];
  private abundance: number;
  private sizes: { gravel: MarsSizes; cobble: MarsSizes } | null = null;
  private clear: { x: number; z: number; r: number }[] = [];
  private mars: boolean;
  /** Shapes of cobbles; on Mars the pavers follow them. */
  private nv: number;
  private gravelMeshes: THREE.InstancedMesh[] = [];
  /** Cobbles and gravel too far off to show their shape: a quarter of the triangles. */
  private coarseMeshes: THREE.InstancedMesh[] = [];
  /** Where layered ledges crop out (for checks). */
  readonly ledgeSpots: { x: number; z: number }[] = [];
  /** A skylight (Pavonis): centre, radius with margin, rim height - no rocks hang over it. */
  private hole: { x: number; z: number; r: number; rimY: number } | null = null;

  constructor(private terrain: TerrainData, private physics: Physics, quality: QualitySettings, photo?: THREE.Texture) {
    this.q = quality;
    const cave = (terrain.meta as { cave?: { x: number; z: number; rimY: number; holeR: number[] } }).cave;
    if (cave) this.hole = { x: cave.x, z: cave.z, r: Math.max(...cave.holeR) + 3, rimY: cave.rimY };
    this.abundance = terrain.meta.rockAbundance ?? (terrain.meta.body === 'mars' ? 5 : MOON_SITE[currentSite().id] ?? 1);
    this.mars = terrain.meta.body === 'mars';
    this.nv = this.mars ? VARIANTS + PAVERS : VARIANTS;
    this.casters = new Array<number>(this.nv).fill(0);
    this.coarseCasters = new Array<number>(this.nv).fill(0);
    if (this.mars) {
      const k = this.abundance / 100;
      this.sizes = { gravel: new MarsSizes(k, ...MARS_D.gravel), cobble: new MarsSizes(k, ...MARS_D.cobble) };
      // What came down with the lander lies on open ground, and the rover starts on it.
      const s = terrain.meta.sites ?? {}, L = terrain.meta.landing;
      this.clear = [{ x: L.x, z: L.z, r: 5 }];
      if (s.seal) this.clear.push({ x: s.seal.x, z: s.seal.z, r: 0.75 });
      if (s.pitted) this.clear.push({ x: s.pitted.x, z: s.pitted.z, r: 0.4 });
      if (s.chute) this.clear.push({ x: s.chute.x, z: s.chute.z, r: 12 });
      if (s.backshell) this.clear.push({ x: s.backshell.x, z: s.backshell.z, r: 3.5 });
      for (const h of terrain.meta.hardware ?? []) this.clear.push({ x: h.x, z: h.z, r: 1.2 });
    }
    else {
      const s = terrain.meta.sites ?? {}, L = terrain.meta.landing;
      this.clear = [{ x: L.x, z: L.z, r: 5 }];
      if (s.luna21 && s.lunokhod2) this.clear.push(...relicClear(s.luna21, s.lunokhod2));
      for (const p of [s.lm, s.flag]) if (p) this.clear.push({ x: p.x, z: p.z, r: p === s.lm ? 7 : 1.5 });
      for (const h of terrain.meta.hardware ?? []) this.clear.push({ x: h.x, z: h.z, r: 1.2 });
    }
    // Moon: grey basalt/breccia; Mars: dark grey-brown basalt under a coat of ferric dust.
    const mars = terrain.meta.body === 'mars';
    const tint: RockTint = mars
      ? { base: new THREE.Color(0.2, 0.19, 0.172), dust: new THREE.Color(0.29, 0.195, 0.128) }
      : { base: new THREE.Color(0.15, 0.146, 0.14), dust: null }; // basalt / breccia, albedo ~0.1-0.15
    const mat = makeLunar(new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors: true }), 'rock', (shader) => {
      shader.defines = { ...(shader.defines ?? {}), ROCK_MARS: mars ? 1 : 0, ROCK_PHOTO: photo ? 1 : 0 };
      if (photo) shader.uniforms.uRockPhoto = { value: photo };
      // Limb brightening belongs to loose, porous soil; a rock's edge does not light up.
      shader.fragmentShader = shader.fragmentShader.replace('float mu = max( dot( N, V ), 0.0 );', 'float mu = max( dot( N, V ), 0.4 );');
      // Rock surface detail in the rock's own frame (it stays on the rock): chips and
      // vesicles as a bump map, mineral grains, darker pits, and (Moon) a fine dust
      // coat on the upper faces; (Mars) the ochre dust is handled by the vertex colour.
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vRockP;\nvarying vec3 vRockN;\nvarying float vRockSeed;\nvarying float vRockS;\nvarying float vRockY;\nattribute float aLow;\nvarying float vLow;')
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
float rScale = 1.0;
#ifdef USE_INSTANCING
rScale = length(instanceMatrix[0].xyz);
vRockN = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * objectNormal);
// Which photo tile and where in it: from the rock's own position (stable per rock).
vec3 iT = instanceMatrix[3].xyz;
vRockSeed = fract(sin(dot(iT.xz, vec2(12.9898, 78.233))) * 43758.5453);
#else
vRockN = normalize(mat3(modelMatrix) * objectNormal);
vRockSeed = 0.5;
#endif
#if ROCK_MARS > 0 && defined( USE_INSTANCING )
// (Each axis at its own scale: on a flat plate the beds and the grain were squeezed.)
vRockP = position * vec3(rScale, length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
#else
vRockP = position * rScale;
#endif
vRockY = position.y;
vLow = aLow;
vRockS = rScale;`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
varying vec3 vRockP;
varying vec3 vRockN;
varying float vRockSeed;
varying float vRockS;
varying float vRockY;
varying float vLow;
#if ROCK_PHOTO > 0
uniform sampler2D uRockPhoto;
// Real rover photographs of Martian rock (2 × 2 atlas), projected triplanarly. Stochastic
// tiling: each cell of a grid shows its own window of the photo, turned by its own angle,
// and the four cells round a point blend smoothly with the contrast kept (variance-
// preserving) - no repeat, no mirror axes, no seams (the photos are not tileable).
vec2 phash(vec2 c) {
  uvec2 v = uvec2(ivec2(floor(c)) + 1048576) * uvec2(1664525u, 1013904223u);
  v.x += v.y * 1664525u; v.y += v.x * 1013904223u; v ^= v >> 16u; v.x += v.y * 1664525u; v.y += v.x * 1013904223u; v ^= v >> 16u;
  return vec2(v) * (1.0 / 4294967295.0);
}
vec3 photoTap(vec2 p, vec2 tile, vec2 gx, vec2 gy) {
  // p in cells; a cell shows ~0.35 of a photo tile.
  vec2 i = floor(p), f = fract(p);
  vec3 acc = vec3(0.0);
  float wsum = 0.0, w2 = 0.0;
  for (int k = 0; k < 4; k++) {
    vec2 o = vec2(float(k & 1), float(k >> 1));
    vec2 h = phash(i + o);
    float an = h.x * 6.2831853;
    vec2 d = p - (i + o);
    mat2 R = mat2(cos(an), sin(an), -sin(an), cos(an)) * 0.35;
    vec2 lq = R * d + 0.5 + (h - 0.5) * 0.12;
    lq = clamp(lq, vec2(0.01), vec2(0.99));
    vec2 bw = mix(1.0 - f, f, o);
    float w = bw.x * bw.y;
    w = w * w * (3.0 - 2.0 * w);
    acc += textureGrad(uRockPhoto, (tile + lq) * 0.5, R * gx * 0.5, R * gy * 0.5).rgb * w;
    wsum += w; w2 += w * w;
  }
  vec3 mean = textureLod(uRockPhoto, (tile + 0.5) * 0.5, 9.0).rgb;
  // Blending lowers contrast: restore it around the photo's mean.
  return max(mean + (acc / wsum - mean) * wsum / sqrt(w2), vec3(0.0));
}
vec3 rockPhoto(vec3 p, vec3 w) {
  float s = vRockSeed;
  vec2 tile = vec2(floor(s * 2.0), floor(fract(s * 7.13) * 2.0));
#if ROCK_MARS > 0
  // Only tile (0, 0), an even rock face: the others hold whole flakes with their shadows, which came
  // out as crumpled paper and agate bands, and grains under a hand lens, a carpet on a boulder.
  tile = vec2(0.0);
#endif
  vec3 o = vec3(s * 17.0, s * 5.0, s * 11.0);
#if ROCK_MARS > 0
  // Mars bedrock plates are metres across: stretch the photo with the rock's size
  // instead of repeating a 0.6 m tile into a visible grid.
  float size = 0.21 * clamp(vRockS * 0.7, 1.0, 2.0);
#else
  float size = 0.21;
#endif
  vec3 gx = dFdx(p) / size, gy = dFdy(p) / size;
  p = p / size + o;
  vec3 c = vec3(0.0);
  float sum = 0.0;
  if (w.x > 0.03) { c += photoTap(p.yz, tile, gx.yz, gy.yz) * w.x; sum += w.x; }
  if (w.y > 0.03) { c += photoTap(p.xz, tile, gx.xz, gy.xz) * w.y; sum += w.y; }
  if (w.z > 0.03) { c += photoTap(p.xy, tile, gx.xy, gy.xy) * w.z; sum += w.z; }
  return c / sum;
}
#endif
// Worked out with the colour, used again by the relief.
vec3 gPhoto;
float gMicro;
${NOISE_GLSL}
// Triplanar value noise in rock-local metres.
float tri(vec3 p, vec3 w) {
  return lnoised(p.yz).x * w.x + lnoised(p.xz + 13.1).x * w.y + lnoised(p.xy + 27.7).x * w.z;
}
// The same with its gradient (yzw).
vec4 triG(vec3 p, vec3 w) {
  vec3 a = lnoised(p.yz), b = lnoised(p.xz + 13.1), c = lnoised(p.xy + 27.7);
  return vec4(a.x * w.x + b.x * w.y + c.x * w.z, vec3(0.0, a.yz) * w.x + vec3(b.y, 0.0, b.z) * w.y + vec3(c.yz, 0.0) * w.z);
}
// Slope sign of the ridged form |2v - 1|, its crease a little rounded.
#define RIDGE(v) clamp(((v) * 2.0 - 1.0) * 2.6, -1.0, 1.0)
#if ROCK_MARS > 0
// Calcium-sulfate veins (cf. Cheyava Falls, Perseverance 2024; the veins of Gale seen
// by Curiosity): water filled fractures with white sulfate. Fractures = level lines of
// a warped noise field, a coarse set (cm apart) and a fine one between: wandering,
// branching, of uneven width - no straight or parallel lines. Returns coverage 0..1,
// faded where the veins would be finer than ~2 px (no moire). Only some rocks.
// Small rocks only: on a metre-wide plate the fracture net reads as a grid of lines.
float veined() { return step(fract(vRockSeed * 13.7), 0.03) * step(vLow, 0.0) * (1.0 - smoothstep(0.2, 0.4, vRockS)); }
// Cell hash (exact integers): jittered fracture-network nodes.
vec2 vh2(vec2 c) {
  uvec2 v = uvec2(ivec2(c) + 1048576) * uvec2(1664525u, 1013904223u);
  v.x += v.y * 1664525u; v.y += v.x * 1013904223u; v ^= v >> 16u; v.x += v.y * 1664525u; v.y += v.x * 1013904223u; v ^= v >> 16u;
  return vec2(v) * (1.0 / 4294967295.0);
}
// Distance to the nearest fracture of a jittered cell network (F2 - F1): polygons of
// uneven size and shape, edges meeting at triple junctions. "keep": the share of
// fracture segments that were filled (each segment, between two given cells, decides
// on its own) - a few veins crossing and ending, not a net around every cell.
float fracture(vec2 p, float keep) {
  vec2 i = floor(p), f = fract(p);
  float d1 = 8.0, d2 = 8.0;
  vec2 c1 = vec2(0.0), c2 = vec2(0.0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(float(x), float(y));
    vec2 r = g + 0.15 + 0.7 * vh2(i + g) - f;
    float d = dot(r, r);
    if (d < d1) { d2 = d1; c2 = c1; d1 = d; c1 = i + g; } else if (d < d2) { d2 = d; c2 = i + g; }
  }
  float filled = step(vh2(c1 + c2 + 91.0).x, keep);
  return mix(9.0, sqrt(d2) - sqrt(d1), filled);
}
float veinNet(vec3 p, vec3 w, float fw) {
  if (veined() <= 0.0) return 0.0;
  vec3 q = p + vec3(vRockSeed * 31.0, vRockSeed * 7.0, vRockSeed * 19.0);
  // The plane facing the dominant normal (no ghost lines from blending three).
  vec2 p2 = w.x > w.y && w.x > w.z ? q.yz : w.y > w.z ? q.xz : q.xy;
  // A little warp: fractures kink and bow instead of running ruler-straight.
  vec2 wp = vec2(lnoised(p2 * 6.0).x, lnoised(p2 * 6.0 + 7.3).x) - 0.5;
  vec2 a2 = p2 * 4.5 + wp * 0.7;
  vec2 b2 = p2 * 14.0 + wp * 1.4 + 3.7;
  float ea = fracture(a2, 0.25), eb = fracture(b2, 0.12);
  // Width pinches and swells along each vein (2-7 mm, fine set 1-3 mm).
  float wa = 0.022 * (0.4 + 1.2 * lnoised(p2 * 11.0 + 2.0).x);
  float wb = 0.02 * (0.3 + 1.0 * lnoised(p2 * 27.0 + 6.0).x);
  // Edge softness from the pixel's size on the rock, not from fwidth(ea): that jumps where a
  // filled fracture meets an unfilled one and painted whole pixels white (glints on edges).
  // A vein thinner than the pixel gets its share of it, no more.
  float pa = fw * 4.5 + 1e-4, pb = fw * 14.0 + 1e-4;
  float va = (1.0 - smoothstep(wa, wa + pa, ea)) * min(1.0, 2.0 * wa / pa) * (1.0 - smoothstep(0.1, 0.22, pa));
  float vb = (1.0 - smoothstep(wb, wb + pb, eb)) * min(1.0, 2.0 * wb / pb) * (1.0 - smoothstep(0.1, 0.22, pb)) * 0.7;
  // Not every fracture was filled: the fine set comes and goes.
  float present = smoothstep(0.35, 0.6, lnoised(p2 * 2.5 + 17.0).x);
  return max(va, vb * present) * veined();
}
#endif
float rockH(vec3 p, vec3 w) {
  float h = tri(p * 9.0, w) * 0.5 + tri(p * 23.0, w) * 0.3 + tri(p * 61.0, w) * 0.15;
  // Vesicles / pits: sharp small dents.
  float pit = smoothstep(0.78, 0.92, tri(p * 38.0 + 5.0, w));
  return h - pit * 0.6;
}`,
        )
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
{
  vec3 wN = abs(normalize(vRockN));
  vec3 w = wN / (wN.x + wN.y + wN.z);
#if ROCK_MARS > 0
  w = pow(w, vec3(4.0)); w /= w.x + w.y + w.z;
#endif
  float fw = length(fwidth(vRockP));
  float detail = 1.0 - smoothstep(0.01, 0.05, fw);
  float H = detail > 0.0 ? rockH(vRockP, w) * 0.004 * detail : 0.0;
  vec3 relief = vec3(0.0); // gradient of the coarse relief, exact: screen differences of it came out in 2 x 2 blocks
#if ROCK_PHOTO > 0
  // Relief from the photograph's brightness: fractures, flakes and grains of real rock.
  H = dot(gPhoto, vec3(0.33)) * 0.006 * detail + H * 0.4;
#endif
#if ROCK_MARS == 0
  // Breccia: knobs and hollows from a hand down to a finger, sharp only where a flake has gone.
  float d2 = 1.0 - smoothstep(0.03, 0.14, fw), big = min(1.0, vRockS * 3.0);
  if (d2 * big > 0.0) {
    vec4 l1 = triG(vRockP * 3.1 + 2.0, w), l2 = triG(vRockP * 9.7 + 8.0, w);
    relief = (l1.yzw * -RIDGE(l1.x) * 0.04 * 6.2 + l2.yzw * 0.03 * 9.7) * d2 * big;
    if (detail > 0.0) relief += triG(vRockP * 31.0 + 1.0, w).yzw * 0.009 * 31.0 * detail;
  }
#endif
#if ROCK_MARS > 0
  // Sulfate is harder than the host rock: the veins stand out as low ridges.
  H += veinNet(vRockP, w, fw) * 0.0025;
  // Wind-scoured basalt is rugged at every scale: hollows a hand wide, flutes, chipped scarps.
  float d2 = 1.0 - smoothstep(0.03, 0.12, fw);
  float big = min(1.0, vRockS * 4.0) * step(0.0, vLow);
  if (d2 * big > 0.0) {
    vec4 l1 = triG(vRockP * 4.3 + 2.0, w), l2 = triG(vRockP * 12.0 + 8.0, w);
    relief = (l1.yzw * -RIDGE(l1.x) * 0.03 * 8.6 + l2.yzw * RIDGE(l2.x) * 0.014 * 24.0) * d2 * big;
    if (detail > 0.0) relief += triG(vRockP * 34.0 + 1.0, w).yzw * 0.0035 * 68.0 * detail * big;
  }
  H += gMicro;
  if (vLow < 0.0) H *= 0.12; // (polished)
#endif
  // Bump from screen-space derivatives (Mikkelsen).
  vec3 sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition);
  vec3 r1 = cross(sy, normal), r2 = cross(normal, sx);
  float det = dot(sx, r1);
  vec2 dH = vec2(dFdx(H) + dot(relief, dFdx(vRockP)), dFdy(H) + dot(relief, dFdy(vRockP)));
  vec3 grad = sign(det) * (dH.x * r1 + dH.y * r2);
  // No steeper than ~35 degrees: on an edge-on face or across a silhouette the differences
  // are meaningless, and a wild normal flashes in the sun like a mirror.
  float gl = length(grad), lim = 0.7 * abs(det);
  if (gl > lim) grad *= lim / gl;
  normal = normalize(abs(det) * normal - grad + normal * 1e-9);
}`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
{
  vec3 wN = abs(normalize(vRockN));
  vec3 w = wN / (wN.x + wN.y + wN.z);
#if ROCK_MARS > 0
  // (Sharp: three photographs laid over one another on a slanting face are a blur.)
  w = pow(w, vec3(4.0)); w /= w.x + w.y + w.z;
#endif
  float fw = length(fwidth(vRockP));
  float detail = 1.0 - smoothstep(0.01, 0.05, fw);
  gMicro = 0.0;
  // Mineral grains: bright plagioclase laths, dark pyroxene/ilmenite, 1–4 mm.
  float g1 = detail > 0.0 ? tri(vRockP * 260.0, w) : 0.5;
  float grains = (smoothstep(0.72, 0.85, g1) * 0.35 - smoothstep(0.3, 0.15, g1) * 0.3) * detail;
  // Breccia clasts and mottling at cm scale; dark pits (vesicles).
  float mott = (tri(vRockP * 14.0 + 3.0, w) - 0.5) * 0.35;
#if ROCK_PHOTO > 0
  gPhoto = rockPhoto(vRockP, w);
#else
  float pit = smoothstep(0.78, 0.92, tri(vRockP * 38.0 + 5.0, w));
#endif
#if ROCK_PHOTO > 0
  // Colour, grain, dust patches and fractures from the photographs (their mean is 1).
#if ROCK_MARS > 0
  // Mars: the photographs give the texture (grain, flakes, pits) by brightness only - the
  // colour is the rock's own: dusty light tops, darker grey-brown fresh sides.
  float pl = dot(gPhoto, vec3(0.3, 0.59, 0.11)) / 0.5;
  diffuseColor.rgb *= mix(1.0, pl, vLow < 0.0 ? 0.12 : 0.75) * (1.0 + 0.3 * mott);
  if (vLow >= 0.0) {
    // Beds show on the broken sides, each weathered its own way.
    float side = 1.0 - smoothstep(0.35, 0.75, abs(normalize(vRockN).y)), by = vRockP.y * 34.0;
    if (side * detail * (1.0 - step(0.001, vLow)) > 0.0) diffuseColor.rgb *= mix(1.0, 0.8 + 0.4 * lnoised(vec2(by + tri(vRockP * 5.0, w) * 2.0, vRockSeed * 90.0 + dot(vRockP.xz, vec2(1.3)))).x, side * detail * 0.75);
    // What is seen only from a metre or two: grains, sand-drilled pits and hairline cracks.
    float fine = 1.0 - smoothstep(0.0015, 0.006, fw);
    if (fine > 0.0) {
      float p9 = tri(vRockP * 95.0 + 3.0, w), hole = smoothstep(0.66, 0.84, p9) * smoothstep(0.35, 0.65, tri(vRockP * 7.0 + 40.0, w));
      diffuseColor.rgb *= 1.0 + fine * (grains * 0.8 + (p9 - 0.5) * 0.22 - 0.4 * hole);
      gMicro += fine * ((g1 - 0.5) * 0.0007 + (p9 - 0.5) * 0.0016 - 0.0022 * hole);
    }
    if (vRockS > 0.16 && detail > 0.0) {
      vec2 q = (w.x > w.y && w.x > w.z ? vRockP.yz : w.y > w.z ? vRockP.xz : vRockP.xy) + vRockSeed * 31.0;
      // Cracks: level lines of a warped field, in metres, pinching out and breaking off.
      vec2 wp = vec2(lnoised(q * 9.0).x, lnoised(q * 9.0 + 7.3).x) * 0.09;
      vec3 k1 = lnoised((q + wp) * 2.6);
      float wide = 0.0035 * smoothstep(0.38, 0.7, lnoised(q * 3.1 + 17.0).x), far = abs(k1.x - 0.5) / (length(k1.yz) * 2.6 + 0.3);
      float crack = (1.0 - smoothstep(wide * 0.5, wide * 0.5 + 0.002 + fw, far)) * min(1.0, wide / (0.001 + fw)) * detail;
      diffuseColor.rgb *= 1.0 - 0.6 * crack;
      gMicro -= 0.003 * crack;
    }
  }
#else
  diffuseColor.rgb *= mix(vec3(1.0), gPhoto / 0.5, 0.55) * (1.0 + 0.3 * mott);
#endif
#else
  diffuseColor.rgb *= (1.0 + grains + mott) * (1.0 - 0.55 * pit * detail);
#endif
#if ROCK_MARS > 0
  {
    float v = veinNet(vRockP, w, fw);
    if (v > 0.0) {
      // Host: reddish sedimentary rock (hematite), the vein cream-white sulfate, with
      // the ochre dust lying on it on the upper faces.
      diffuseColor.rgb *= mix(vec3(1.0), vec3(1.12, 0.94, 0.84), veined() * 0.6);
      float up = smoothstep(0.4, 0.95, normalize(vRockN).y);
      // Bright where fresh, a thin ochre dusting on the upper faces.
      vec3 sulfate = mix(vec3(0.78, 0.73, 0.64), vec3(0.6, 0.45, 0.33), up * 0.3);
      diffuseColor.rgb = mix(diffuseColor.rgb, sulfate, v);
    } else diffuseColor.rgb *= mix(vec3(1.0), vec3(1.12, 0.94, 0.84), veined() * 0.6);
  }
#endif
#if ROCK_MARS > 0
  // Sitting in the sand: darker toward the base (the soil shades it), and sand banked
  // against the lowest part by the wind - no hard line where rock meets ground.
  if (vLow < 0.0) { gSheen = 0.16 * (0.3 + 1.4 * tri(vRockP * 160.0, w)) * smoothstep(0.24, 0.17, diffuseColor.r); gPolish = 24.0; }
  else if (vLow > 0.0) {
    // A worn stone of the bed: sand and dust lie up its foot with a ragged edge.
    float foot = vRockY - vLow + (tri(vRockP * 9.0, w) - 0.5) * 0.3 + (tri(vRockP * 31.0, w) - 0.5) * 0.12;
    diffuseColor.rgb = mix(vec3(0.225, 0.15, 0.1), diffuseColor.rgb, smoothstep(0.0, 0.2, foot));
  } else {
  float base = smoothstep(-0.55, 0.05, vRockY);
  diffuseColor.rgb *= mix(0.6, 1.0, base);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.24, 0.155, 0.103), (1.0 - smoothstep(-0.5, -0.22, vRockY)) * 0.6);
  // Basalt polished by blown sand has a dull sheen on its clean, dark faces.
  gSheen = 0.03 * smoothstep(0.24, 0.12, dot(diffuseColor.rgb, vec3(0.333))) * smoothstep(1.45, 1.15, diffuseColor.r / max(diffuseColor.b, 0.01));
  }
#endif
#if ROCK_MARS == 0
  // Lunar rocks carry a thin coat of fine soil on their upper faces (zap pits, dust).
  float up = smoothstep(0.35, 0.9, normalize(vRockN).y) * (0.5 + 0.5 * tri(vRockP * 4.0, w));
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.15, 0.147, 0.143), up * 0.6);
  // Soil fillet: regolith banked against the foot of the block by impacts and creep -
  // the base takes the soil's tone, with a ragged edge (no line where rock meets ground).
  // (Some 10-30 cm high whatever the block's size: on a house-sized boulder only a skirt.)
  float bandW = 0.32 * min(1.0, 0.8 / max(vRockS, 0.01));
  float fil = 1.0 - smoothstep(-0.62, -0.62 + bandW, vRockY + (tri(vRockP * 6.0, w) - 0.5) * 0.18 * min(1.0, 0.8 / max(vRockS, 0.01)));
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.14, 0.138, 0.134), fil * 0.85);
#endif
}`,
        );
    });
    // The shadow is cast by the lit side: the far one, three.js's choice, is under the ground on a
    // stone sunk in it, and the stone threw no shadow at all.
    mat.shadowSide = THREE.FrontSide;
    for (let v = 0; v < this.nv; v++) {
      // Cobbles are small on screen: low-poly but smooth, lumpy shapes.
      // Mars: half the variants are rounded (delta cobbles, wind-worn), half angular
      // fresh fragments; the Moon gets angular ones too (impact fragments).
      // Moon: impact fragments - all blocky, with edges rounded by micrometeorites.
      // Mars (Navcam frames of the Jezero floor and Gale): angular fragments, tabular
      // slabs and small layered pieces - few rounded ones.
      const shape = (detail: number) =>
        v >= VARIANTS
          ? paverGeometry(900 + v * 31, Math.max(1, detail - 1))
          : this.mars
          ? v === VARIANTS - 1 ? layeredGeometry(100 + v * 7, tint, detail < 3) : angularGeometry(100 + v * 7, tint, v % 2 === 0, detail)
          : lunarBlockGeometry(100 + v * 7, tint, detail);
      this.cobbleShapes.push([shape(1), shape(2), shape(3)]);
      const m = new THREE.InstancedMesh(this.cobbleShapes[v][quality.rockDetail - 1], mat, this.capacity());
      this.prep(m);
      this.limitShadow(m, () => this.casters[v]);
      this.meshes.push(m);
      // Gravel: the same shapes (a few cm on screen), coarser on the lower levels.
      const gm = new THREE.InstancedMesh(this.gravelShape(v, quality), mat, GRAVEL_CAP);
      this.prep(gm);
      // (On Mars the near gravel makes the ground: without its shadows it floats.)
      gm.castShadow = quality.ground > 1;
      this.gravelMeshes.push(gm);
      this.coarseMeshes.push(this.coarseMesh(v, mat));
    }
    const weak = quality.rockDetail < 3; // phones: fewer triangles
    for (let v = 0; v < BOULDER_VARIANTS; v++) {
      // Two rounded and two angular boulder shapes.
      // Mars boulders: an angular block, a tabular slab, two layered blocks.
      const marsGeo = (coarse: boolean) => (v >= 2 ? layeredGeometry(311 + v * 13, tint, coarse, !coarse && !weak) : angularGeometry(311 + v * 13, tint, v === 1, coarse ? 2 : weak ? 5 : 8, 1));
      const near = this.mars ? marsGeo(false) : lunarBlockGeometry(311 + v * 13, tint, 5);
      this.boulderNear.push(new THREE.InstancedMesh(near, mat, 600));
      const far = new THREE.InstancedMesh(this.mars ? marsGeo(true) : lunarBlockGeometry(311 + v * 13, tint, 2), mat, 3000);
      // Far boulders are not drawn into the real-time shadow map (instanced meshes are not culled).
      this.boulderFar.push(far);
    }
    // Outcrops: bedded slabs (stacked plates breaking along bedding planes).
    // Far plates: a third of the triangles, no real-time shadow (like the far boulders).
    if (mars)
      for (let v = 0; v < OUTCROP_VARIANTS_MARS; v++) {
        this.outcropMeshes.push(new THREE.InstancedMesh(plateGeometry(41 + v * 17, tint, weak ? 3 : 4), mat, 500));
        this.outcropFar.push(new THREE.InstancedMesh(plateGeometry(41 + v * 17, tint, weak ? 1 : 2), mat, 500));
      }
    // Four lunar slab shapes (one shape everywhere was a visible repeat).
    else for (let v = 0; v < 4; v++) this.outcropMeshes.push(new THREE.InstancedMesh(slabGeometry(5 + v * 29, tint), mat, 400));
    for (const m of [...this.boulderNear, ...this.boulderFar, ...this.outcropMeshes, ...this.outcropFar]) this.prep(m);
    for (const m of [...this.boulderFar, ...this.outcropFar]) m.castShadow = false;
    this.placeBoulders();
    if (!mars) this.placeEjectaBlocks();
    if (this.mars && terrain.meta.sites?.rochette) this.placeArtuby(terrain.meta.sites.rochette.x, terrain.meta.sites.rochette.z);
    this.placeLandmarks(mat, tint);
  }

  /**
   * Real, photographed rocks at their stations:
   * - Apollo 17 station 6: the split boulder at the foot of the North Massif (AS17-140-
   *   21497 and the pan around it): a house-sized block of breccia that rolled down the
   *   massif and broke into five pieces, the cracks open by up to a metre or so.
   * - Apollo 15 station 7, Spur crater: the "Genesis Rock" (15415), a fist-sized piece of
   *   white anorthosite that Scott and Irwin found perched on top of a larger dusty rock.
   */
  private placeLandmarks(mat: THREE.Material, tint: RockTint): void {
    const id = currentSite().id, sites = this.terrain.meta.sites ?? {};
    const t = this.terrain;
    const add = (g: THREE.BufferGeometry, pos: THREE.Vector3, q: THREE.Quaternion, s: THREE.Vector3, albedo: number, collide = true) => {
      const m = new THREE.InstancedMesh(g, mat, 1);
      m.setMatrixAt(0, new THREE.Matrix4().compose(pos, q, s));
      m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array([albedo, albedo, albedo]), 3);
      m.castShadow = true;
      m.receiveShadow = true;
      m.frustumCulled = false;
      this.group.add(m);
      if (collide) {
        g.computeBoundingBox();
        const bb = g.boundingBox!, c = bb.getCenter(new THREE.Vector3()).multiply(s).applyQuaternion(q).add(pos);
        const e = bb.getSize(new THREE.Vector3()).multiply(s).multiplyScalar(0.5);
        this.makeCollider({ x: c.x, y: c.y, z: c.z, r: Math.max(e.x, e.z), sx: e.x / 0.82, sy: e.y / 0.82, sz: e.z / 0.82, q, v: 0, albedo });
      }
    };
    // Jezero: the two rocks near the landing that everyone remembers from the first frames.
    for (const [s, g, size, yaw, low] of [[sites.seal, harborSealGeometry, 0.5, 2.6, 0], [sites.pitted, pittedRockGeometry, 0.085, 0.4, 0.17]] as const) {
      if (!s) continue;
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, 0));
      add(g(), new THREE.Vector3(s.x, t.height(s.x, s.z) + low * size, s.z), q, new THREE.Vector3(size, size, size), 1, size > 0.2);
    }
    if (id === 'apollo17' && sites.st6) {
      const rnd = mulberry32(21497);
      // Along the slope (the boulder rolled down it): the long axis across the fall line.
      t.normal(sites.st6.x, sites.st6.z, this.tmpN, 8);
      const down = new THREE.Vector3(this.tmpN[0], 0, this.tmpN[2]).normalize();
      const yaw = Math.atan2(down.x, down.z) + Math.PI / 2;
      // ~11 x 6 x 7 m: a lumpy, rounded mass of breccia, as in AS17-140-21496.
      const S = new THREE.Vector3(5.5, 3.0, 3.6);
      // Four fracture planes roughly across the long axis, each tilted its own way.
      const cuts: { n: THREE.Vector3; d: number }[] = [];
      for (let k = 0; k < 4; k++) {
        const n = new THREE.Vector3(1, (rnd() - 0.5) * 0.5, (rnd() - 0.5) * 0.7).normalize();
        cuts.push({ n, d: -0.62 + k * 0.42 + (rnd() - 0.5) * 0.12 });
      }
      const cx = sites.st6.x - down.x * 6, cz = sites.st6.z - down.z * 6;
      for (let piece = 0; piece < 5; piece++) {
        const g = splitPieceGeometry(21497, piece > 0 ? cuts[piece - 1] : null, piece < 4 ? cuts[piece] : null, tint);
        // The pieces moved apart along the axis and settled a little down the slope.
        const along = (piece - 2) * (0.12 + rnd() * 0.14);
        const q = new THREE.Quaternion().setFromEuler(new THREE.Euler((rnd() - 0.5) * 0.08, yaw + (rnd() - 0.5) * 0.06, (rnd() - 0.5) * 0.1));
        const ax = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
        const pos = new THREE.Vector3(cx + ax.x * along * S.x + down.x * rnd() * 0.4, 0, cz + ax.z * along * S.x + down.z * rnd() * 0.4);
        // Resting on the slope, sunk only ~1 m (it rolled down and stopped).
        pos.y = t.height(cx, cz) + S.y * 0.62;
        add(g, pos, q, S, 0.95 + rnd() * 0.15);
      }
    }
    if (id === 'apollo15' && sites.spur && sites.lm) {
      // On the rim of Spur (~50 m from its centre), on the side facing the LM.
      const sx = sites.spur.x, sz = sites.spur.z;
      const dir = new THREE.Vector3(sites.lm.x - sx, 0, sites.lm.z - sz).normalize();
      const px = sx + dir.x * 52, pz = sz + dir.z * 52;
      const y0 = t.height(px, pz);
      const ped = rockGeometry(15415, 4, tint, true);
      const qp = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.15, 0.7, -0.1));
      const sp = new THREE.Vector3(0.45, 0.28, 0.38);
      add(ped, new THREE.Vector3(px, y0 + sp.y * 0.55, pz), qp, sp, 0.95);
      // The white anorthosite on top: a bright, clean, angular fragment ~ 10 x 6 cm.
      const gen = rockGeometry(15416, 3, { base: new THREE.Color(0.62, 0.62, 0.6), dust: null }, true);
      add(gen, new THREE.Vector3(px + 0.04, y0 + sp.y * 0.55 + sp.y * 0.85 + 0.03, pz - 0.03), new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, 1.9, 0.2)), new THREE.Vector3(0.055, 0.032, 0.04), 1.0, false);
    }
  }

  /** Cobble shapes per variant: coarse, medium, full (QualitySettings.rockDetail). */
  private cobbleShapes: THREE.BufferGeometry[][] = [];
  /** How many of each cobble mesh's instances (nearest first) cast real-time shadows. */
  private casters: number[] = [];
  private coarseCasters: number[] = [];

  /** Draw only the near instances into the shadow map (instanced meshes are not culled). */
  private limitShadow(m: THREE.InstancedMesh, casters: () => number): void {
    let all = 0;
    m.onBeforeShadow = () => {
      all = m.count;
      m.count = Math.min(all, casters());
    };
    m.onAfterShadow = () => {
      m.count = all;
    };
  }

  private coarseMesh(v: number, mat: THREE.Material | THREE.Material[]): THREE.InstancedMesh {
    const m = new THREE.InstancedMesh(this.cobbleShapes[v][0], mat, this.capacity() + GRAVEL_CAP);
    this.prep(m);
    this.limitShadow(m, () => this.coarseCasters[v]);
    return m;
  }

  private gravelShape(v: number, q: QualitySettings): THREE.BufferGeometry {
    return this.cobbleShapes[v][(this.mars ? Math.min(2, q.gravelDetail) : q.gravelDetail) - 1];
  }

  private capacity(): number {
    return Math.ceil(this.q.maxRocks / VARIANTS) + 64;
  }

  private prep(m: THREE.InstancedMesh): void {
    m.castShadow = true;
    m.receiveShadow = true;
    m.frustumCulled = false;
    m.count = 0;
    m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(m.instanceMatrix.count * 3).fill(1), 3);
    this.group.add(m);
  }

  setQuality(q: QualitySettings): void {
    this.q = q;
    this.cells.clear(); // cobble density depends on the quality
    for (let v = 0; v < this.nv; v++) {
      const old = this.meshes[v];
      const m = new THREE.InstancedMesh(this.cobbleShapes[v][q.rockDetail - 1], old.material, this.capacity());
      this.group.remove(old);
      old.dispose();
      this.prep(m);
      this.limitShadow(m, () => this.casters[v]);
      this.meshes[v] = m;
      const coarse = this.coarseMeshes[v];
      this.coarseMeshes[v] = this.coarseMesh(v, coarse.material);
      this.group.remove(coarse);
      coarse.dispose();
      this.gravelMeshes[v].geometry = this.gravelShape(v, q);
      this.gravelMeshes[v].castShadow = q.ground > 1;
    }
    this.cellKey = '';
    this.boulderKey = '';
  }

  private placeBoulders(): void {
    const t = this.terrain;
    // Apollo 15: where a deep depression's upper wall is steep - Hadley Rille, and the
    // walls of the larger mare craters - the layered mare basalt crops out in ledges
    // (Scott and Irwin at station 9a; AS15-89-12104...).
    const layered = currentSite().id === 'apollo15';
    // Upper wall of a deep depression: the rim within 150 m is 5-60 m above, and the
    // ground within 400 m drops more than 80 m below (the rille is ~300 m deep; small
    // craters on the plain are not).
    const upperWall = (x: number, z: number, h: number) => {
      let up = -Infinity, down = Infinity;
      for (let k = 0; k < 12; k++) {
        const c = Math.cos(k * 0.5236), sn = Math.sin(k * 0.5236);
        up = Math.max(up, t.height(x + c * 150, z + sn * 150));
        down = Math.min(down, t.height(x + c * 400, z + sn * 400));
      }
      return up - h > 5 && up - h < 60 && h - down > 80;
    };
    const nB = [0, 0, 0];
    const n = Math.floor(t.meta.sizeX / BOULDER_GRID);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const x = -t.halfX + (i + 0.5) * BOULDER_GRID, z = -t.halfZ + (j + 0.5) * BOULDER_GRID;
        const h = hash2(i, j, 991);
        // Above the highest possible p (steepest slope on pavement) the cell is empty
        // whatever the slope: skip the costly normal (4 height samples) for ~83 % of cells.
        if (h > BOULDER_P_MAX) continue;
        t.normal(x, z, this.tmpN, 3);
        const slopeDeg = (Math.acos(Math.min(1, this.tmpN[1])) * 180) / Math.PI;
        // Probability per 64 m² cell: sparse on the plains, dense on steep slopes.
        // Mars: the bedrock pavement (material map) is strewn with blocks and low ledges
        // of the Máaz lava flows; the sand between them has few.
        const mat = t.materialAt(x, z);
        let p = BOULDER_P0 + BOULDER_P_SLOPE * THREE.MathUtils.smoothstep(slopeDeg, 10, 30) + BOULDER_P_PAVE * mat;
        // Mars: talus - blocks that broke off a scarp and rolled out onto the flat at its foot
        // (the apron round Kodiak, PIA24802), thinning out over some 30 m.
        // (The Moon: the boulders at the feet of the massifs, Apollo 17's stations 6 and 7.)
        if (slopeDeg < 16 && h > p) {
          const y = t.height(x, z);
          let rise = 0;
          for (let k = 0; k < 6; k++) rise = Math.max(rise, t.height(x + Math.cos(k * 1.047) * 26, z + Math.sin(k * 1.047) * 26) - y);
          p += (BOULDER_P_MAX - p) * THREE.MathUtils.smoothstep(rise, 7, 14) * (this.mars ? 0.8 : 0.3);
        }
        if (h > p) continue;
        const rnd = mulberry32(Math.floor(hash2(i, j, 4242) * 4294967296));
        const px = x + (rnd() - 0.5) * BOULDER_GRID, pz = z + (rnd() - 0.5) * BOULDER_GRID;
        const outcrop = (slopeDeg > 24 && rnd() < 0.35) || (mat > 0.7 && rnd() < 0.45);
        if (layered && slopeDeg > 22 && rnd() < 0.65) {
          t.normal(px, pz, nB, 12);
          if (Math.acos(Math.min(1, nB[1])) > 0.42 && upperWall(px, pz, t.height(px, pz))) {
            this.ledgeSpots.push({ x: px, z: pz });
            // Ledges along the contour; often a second bed a few metres lower.
            const strike = Math.atan2(this.tmpN[0], -this.tmpN[2]);
            const dn = Math.hypot(this.tmpN[0], this.tmpN[2]) || 1;
            this.placePlateRow(px, pz, rnd, strike + (rnd() - 0.5) * 0.25, 0.55 + rnd() * 0.2, 1.9);
            if (rnd() < 0.6) this.placePlateRow(px + (this.tmpN[0] / dn) * 2.8, pz + (this.tmpN[2] / dn) * 2.8, rnd, strike + (rnd() - 0.5) * 0.25, 0.55 + rnd() * 0.2, 1.9);
            continue;
          }
        }
        // Mars, a steep face: the beds of the delta crop out in ledges along the contour, one
        // above another (Kodiak and the scarp, PIA24802, PIA24813).
        if (outcrop && this.mars && slopeDeg > 24) {
          t.normal(px, pz, nB, 8);
          const strike = Math.atan2(nB[0], -nB[2]), dn = Math.hypot(nB[0], nB[2]) || 1, beds = 1 + Math.floor(rnd() * 3);
          for (let k = 0; k < beds; k++) {
            const o = k * (2.2 + rnd() * 1.6);
            this.placePlateRow(px + (nB[0] / dn) * o, pz + (nB[2] / dn) * o, rnd, strike + (rnd() - 0.5) * 0.3, 0.72 + rnd() * 0.3, 0.8 + rnd() * 0.8);
          }
          continue;
        }
        // Mars bedrock on flat ground: a row of low plates along the strike (Rochette ridge).
        if (outcrop && this.mars && slopeDeg <= 24) {
          this.placePlateRow(px, pz, rnd);
          continue;
        }
        // (Outcrop albedo: weathered, dust-coated rock, close to the soil around it.)
        let r: number, sx: number, sy: number, sz: number;
        const q = new THREE.Quaternion();
        if (outcrop) {
          // Slab along the contour, dipping with the slope.
          r = slopeDeg > 24 ? 2 + rnd() * 4 : 1.2 + rnd() * 2.5;
          // On the flat pavement: low, wide ledges (layered flows), 20-60 cm proud.
          sx = r * (1.0 + 0.6 * rnd()); sy = slopeDeg > 24 ? r * (0.45 + rnd() * 0.3) : 0.5 + rnd() * 0.6; sz = r * (0.7 + rnd() * 0.4);
          const yaw = Math.atan2(this.tmpN[0], this.tmpN[2]) + Math.PI / 2;
          const up = new THREE.Vector3(this.tmpN[0], this.tmpN[1], this.tmpN[2]);
          q.setFromUnitVectors(new THREE.Vector3(0, 1, 0), up).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw));
        } else {
          r = 0.6 * Math.pow(1 - rnd() * 0.97, -1 / 2.2);
          if (r > 6) r = 6;
          sx = r * (0.8 + rnd() * 0.4); sy = r * (0.55 + rnd() * 0.4); sz = r * (0.8 + rnd() * 0.4);
          q.setFromEuler(new THREE.Euler((rnd() - 0.5) * 0.8, rnd() * 6.28, (rnd() - 0.5) * 0.8));
          // Mars: now and then a slab stands on edge, its beds steep (as at Rocky Top, PIA25658).
          if (this.mars && rnd() < 0.16) {
            q.setFromEuler(new THREE.Euler(0.7 + rnd() * 0.7, rnd() * 6.28, (rnd() - 0.5) * 0.4, 'YXZ'));
            sy *= 0.75;
          }
        }
        // Partially buried; large blocks sink deeper into the regolith.
        const y = t.height(px, pz) - sy * (outcrop ? 0.45 : 0.3);
        // (The bedded shapes, v 2-3, have beds a few centimetres thick: blown up past ~2 m they
        // are plain facets. The biggest blocks take the massive shapes.)
        let v = Math.floor(rnd() * BOULDER_VARIANTS);
        if (this.mars && r > 1.9) v %= 2;
        this.addBoulder({ x: px, y, z: pz, r, sx, sy, sz, q, v, albedo: outcrop ? (this.mars ? 0.75 : 0.5) + rnd() * 0.2 : 0.85 + rnd() * 0.4, outcrop });
      }
    }
  }

  /**
   * Blocks thrown out by the fresh craters that reached through the regolith into the
   * basalt (R ≥ 8 m on the Apollo 15 mare): ~0.15·R² of them per crater, most on and just
   * outside the rim, thinning out to ~2 radii, a few on the floor; sizes by a power law
   * up to ~0.08 R, in loose clumps (AS15 pans; LROC NAC boulder counts round fresh craters).
   */
  private placeEjectaBlocks(): void {
    const t = this.terrain, cr = t.craters;
    for (let i = 0; i < t.craterFresh.length; i++) {
      const R = cr[i * 5 + 2], f = t.craterFresh[i];
      if (R < 8 || f < 0.25) continue;
      const rnd = mulberry32(Math.floor(hash2(i, 5, 7331) * 4294967296));
      const n = Math.round(0.15 * R * R * Math.min(1, (f - 0.25) / 0.35));
      const cx = cr[i * 5], cz = cr[i * 5 + 1];
      // A few clumps (rays of the ejecta) the blocks gather toward.
      const rays = Array.from({ length: 5 }, () => rnd() * Math.PI * 2);
      for (let k = 0; k < n; k++) {
        const floor = rnd() < 0.1;
        const q = floor ? rnd() * 0.6 : 0.85 + 1.15 * rnd() * rnd();
        const a = rnd() < 0.6 ? rays[Math.floor(rnd() * rays.length)] + (rnd() - 0.5) * 0.5 : rnd() * Math.PI * 2;
        const x = cx + Math.cos(a) * q * R, z = cz + Math.sin(a) * q * R;
        if (!t.inside(x, z)) continue;
        const r = Math.min(0.08 * R, 0.25 * Math.pow(1 - rnd() * 0.999, -1 / 2.2));
        const sx = r * (0.8 + rnd() * 0.4), sy = r * (0.5 + rnd() * 0.4), sz = r * (0.8 + rnd() * 0.4);
        const y = t.height(x, z) - sy * 0.3;
        if (this.overHole(x, z, y)) continue;
        const q4 = new THREE.Quaternion().setFromEuler(new THREE.Euler((rnd() - 0.5) * 0.8, rnd() * 6.28, (rnd() - 0.5) * 0.8));
        // Fresh blocks: brighter than the mature soil (not yet space-weathered).
        this.addBoulder({ x, y, z, r, sx, sy, sz, q: q4, v: Math.floor(rnd() * BOULDER_VARIANTS), albedo: 0.9 + rnd() * 0.35 });
      }
    }
  }

  /**
   * The Artuby ridge at Rochette (the first cores, Sol 190, PIA24840): a long band of
   * light, dust-coated plates breaking out of the ground, with Rochette itself - a
   * ~1.5 m lumpy block of altered basalt, its faces cleaner and greyer - lying beside
   * it, and loose blocks shed from the ridge. Fixed seed: always the same scene.
   */
  private placeArtuby(cx: number, cz: number): void {
    const t = this.terrain;
    const rnd = mulberry32(190);
    const strike = THREE.MathUtils.degToRad(25);
    const dx = Math.cos(strike), dz = Math.sin(strike);
    for (let k = -6; k <= 6; k++) {
      const a = k * 4.5 + (rnd() - 0.5) * 2, side = (rnd() - 0.5) * 2.5 - 3;
      this.placePlateRow(cx + dx * a - dz * side, cz + dz * a + dx * side, rnd, strike + (rnd() - 0.5) * 0.3);
    }
    const Y = new THREE.Vector3(0, 1, 0);
    // v 2-3 on Mars are the faceted, freshly broken shapes (Rochette's look in PIA24840).
    const block = (x: number, z: number, r: number, albedo: number, v = Math.floor(rnd() * 2)) => {
      const sx = r * (1.3 + 0.3 * rnd()), sy = r * (0.6 + 0.15 * rnd()), sz = r * (0.75 + 0.2 * rnd());
      const q = new THREE.Quaternion().setFromAxisAngle(Y, strike + (rnd() - 0.5) * 1.2).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler((rnd() - 0.5) * 0.3, 0, (rnd() - 0.5) * 0.3)));
      this.addBoulder({ x, y: t.height(x, z) - sy * 0.3, z, r, sx, sy, sz, q, v, albedo, outcrop: false });
    };
    // Rochette, on the rover's side of the ridge.
    block(cx + dz * 1.5, cz - dx * 1.5, 0.75, 2.6, 2);
    for (let k = 0; k < 14; k++) {
      const a = (rnd() - 0.5) * 50, side = -1 - rnd() * 9;
      block(cx + dx * a - dz * side, cz + dz * a + dx * side, 0.15 + 0.4 * rnd() * rnd(), 0.9 + rnd() * 0.4);
    }
  }

  /**
   * Over the opening the ground is not drawn (TerrainRenderer discards it), but the
   * heightmap there still holds the DTM's sag: a rock placed on it would float in the
   * void. Nor does a rock sit on the lip just above the throat.
   */
  private overHole(x: number, z: number, y: number): boolean {
    const h = this.hole;
    return !!h && Math.hypot(x - h.x, z - h.z) < h.r && y < h.rimY + 1.5;
  }

  /**
   * A rock's colour. Mars: two rocks lie side by side (PIA24802, PIA24833, PIA25175) - dark,
   * neutral grey basalt washed or thrown in, and pale tan plates of the local bed; which
   * prevails changes over tens of metres, single strangers are found everywhere. The Moon:
   * one grey.
   */
  private colour(r: Rock, out: THREE.Color): THREE.Color {
    if (!this.mars || r.v >= VARIANTS) return out.setScalar(r.albedo);
    const ix = Math.round(r.x * 50), iz = Math.round(r.z * 50);
    const field = 0.5 + 0.28 * Math.sin(r.x * 0.031 + 1.3 * Math.sin(r.z * 0.017)) + 0.22 * Math.sin(r.z * 0.043 + 2.1 * Math.sin(r.x * 0.011 + 2));
    const pick = hash2(ix, iz, 5151) * 0.75 + field * 0.5 - (r.outcrop ? 0.25 : 0);
    const a = r.albedo;
    if (pick > 0.5) {
      const k = 0.72 + 0.25 * hash2(ix, iz, 77);
      return out.setRGB(a * k * 0.94, a * k, a * k * 1.09);
    }
    if (pick < 0.22) return out.setRGB(a * 1.12, a * 1.08, a * 1.02);
    return out.setScalar(a);
  }

  private addBoulder(b: Rock): void {
    if (this.overHole(b.x, b.z, b.y)) return;
    const key = cellId(Math.floor(b.x / BOULDER_CELL), Math.floor(b.z / BOULDER_CELL));
    if (!this.boulderGrid.has(key)) this.boulderGrid.set(key, []);
    this.boulderGrid.get(key)!.push(this.boulders.length);
    this.boulders.push(b);
  }

  /**
   * A broken-up bedrock exposure on Mars: 2-5 low plates (0.25-0.6 m thick, half
   * buried) strung along the strike with sand between them, each following the
   * ground's tilt, as along the Rochette ridge and across the Máaz pavement.
   */
  placePlateRow(x0: number, z0: number, rnd: () => number, strike = rnd() * Math.PI, albedoBase?: number, scale = 1): void {
    const t = this.terrain;
    const dx = Math.cos(strike), dz = Math.sin(strike);
    const count = 2 + Math.floor(rnd() * 4);
    const r0 = (0.7 + rnd() * 1.3) * scale;
    const albedo = albedoBase ?? 1.05 + rnd() * 0.25;
    // The bedding dips: the plates of one row lean the same way (tilted ledges).
    const dip = (rnd() - 0.5) * 0.35;
    let along = -r0 * count * 0.5, prev = 0;
    const up = new THREE.Vector3(), Y = new THREE.Vector3(0, 1, 0);
    for (let k = 0; k < count; k++) {
      const r = r0 * (0.55 + 0.6 * rnd());
      along += (prev + r) * (0.75 + 0.35 * rnd());
      prev = r;
      const side = (rnd() - 0.5) * 0.6 * r0;
      const x = x0 + dx * along - dz * side, z = z0 + dz * along + dx * side;
      if (!t.inside(x, z)) continue;
      t.normal(x, z, this.tmpN, 1.5);
      up.set(this.tmpN[0], this.tmpN[1], this.tmpN[2]);
      const q = new THREE.Quaternion()
        .setFromUnitVectors(Y, up)
        .multiply(new THREE.Quaternion().setFromAxisAngle(Y, -strike + (rnd() - 0.5) * 0.6))
        .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), dip + (rnd() - 0.5) * 0.15));
      const sx = r * (0.9 + 0.3 * rnd()), sz = r * (0.75 + 0.3 * rnd()), sy = (0.25 + rnd() * 0.35) * scale;
      this.addBoulder({ x, y: t.height(x, z) - sy * 0.45, z, r, sx, sy, sz, q, v: Math.floor(rnd() * (this.mars ? OUTCROP_VARIANTS_MARS : 4)), albedo: albedo + (rnd() - 0.5) * 0.08, outcrop: true });
    }
  }

  /**
   * Dense gravel near the rover: on the Jezero floor (Máaz) a few angular 5–40 cm
   * rocks per square metre are seen in every Navcam frame; drawing them everywhere
   * would be too costly, so this layer exists only in the cells around the rover
   * (the terrain shader's pebbles carry on beyond).
   */
  private cellGravel(cx: number, cz: number): Rock[] {
    const t = this.terrain;
    const rnd = mulberry32(Math.floor(hash2(cx, cz, 191) * 4294967296));
    const x0 = cx * CELL, z0 = cz * CELL;
    // (The weakest devices: as many as before the size law, the painted pebbles do the rest.)
    if (this.sizes) return this.sow(this.sizes.gravel, x0, z0, rnd, this.q.ground === 0 ? 0.35 : this.q.ground === 1 ? 0.6 : 0.85);
    // (Candidates at the densest, thinned to fields of stones with bare soil between them.)
    const most = Math.min(1, this.abundance / 2.6), n = Math.floor(CELL * CELL * GRAVEL.moon * 1.9 * [0.1, 0.18, 1, 1][Math.min(3, this.q.ground)]);
    const out: Rock[] = [];
    for (let i = 0; i < n; i++) {
      const x = x0 + rnd() * CELL, z = z0 + rnd() * CELL;
      const r = Math.min(0.25, 0.03 * Math.pow(1 - rnd() * 0.999, -1 / 1.8)), sown = rnd() * 1.9;
      if (sown > most * strewn(x, z) * (0.3 + 1.4 * t.churned(x, z)) + 3 * t.blockyAt(x, z, this.tmpB) || this.cleared(x, z, r)) continue;
      const sx = r * (0.8 + rnd() * 0.6), sy = r * (0.5 + rnd() * 0.5), sz = r * (0.8 + rnd() * 0.6);
      const y = t.height(x, z) + sy * (0.22 - 0.45 * rnd());
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler((rnd() - 0.5) * 0.8, rnd() * Math.PI * 2, (rnd() - 0.5) * 0.8));
      if (this.overHole(x, z, y)) continue;
      out.push({ x, y, z, r, sx, sy, sz, q, v: Math.floor(rnd() * VARIANTS), albedo: 0.7 + rnd() * 0.7 });
    }
    return out;
  }

  /** Ground kept open: under the lander, the flag, the instruments. */
  private cleared(x: number, z: number, r: number): boolean {
    return this.clear.some((c) => (x - c.x) ** 2 + (z - c.z) ** 2 < (c.r + r) ** 2);
  }

  /** The stones of one cell on Mars, by the size law above, gathered in fields. */
  private sow(law: MarsSizes, x0: number, z0: number, rnd: () => number, more: number): Rock[] {
    const t = this.terrain, out: Rock[] = [];
    // (Candidates at the densest, 3 x the mean, thinned by the field.)
    const n = Math.floor(CELL * CELL * law.n * more * this.q.rockDensity * 3);
    for (let i = 0; i < n; i++) {
      const x = x0 + rnd() * CELL, z = z0 + rnd() * CELL;
      if (rnd() * 3 > strewn(x, z)) continue;
      const r = law.draw(rnd);
      if (this.cleared(x, z, r)) continue;
      // Height about half the diameter (measured at every landing site), flags among them.
      const sx = r * (0.85 + rnd() * 0.5), sz = r * (0.75 + rnd() * 0.4), sy = r * (0.5 + rnd() * 0.5);
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler((rnd() - 0.5) * 0.7, rnd() * Math.PI * 2, (rnd() - 0.5) * 0.7));
      const y = t.height(x, z) - sy * (0.05 + 0.35 * rnd());
      if (this.overHole(x, z, y)) continue;
      out.push({ x, y, z, r, sx, sy, sz, q, v: Math.floor(rnd() * VARIANTS), albedo: 0.75 + rnd() * 0.5 });
    }
    return out;
  }

  /** The worn stones of the local bed in one cell: clusters strung along its strike, sand between. */
  private pave(x0: number, z0: number, slope: number): Rock[] {
    const t = this.terrain, out: Rock[] = [], rnd = mulberry32(Math.floor(hash2(x0, z0, 4711) * 4294967296));
    // (Pavonis is a dust mantle: no bed shows. On a steep slope the beds crop out as ledges.)
    if (this.abundance < 2 || slope > 0.12) return out;
    const gauss = () => (rnd() + rnd() + rnd() - 1.5) * 1.15, Y = new THREE.Vector3(0, 1, 0), up = new THREE.Vector3();
    for (let c = 0; c < 38; c++) {
      const cx = x0 + rnd() * CELL, cz = z0 + rnd() * CELL;
      const rocky = t.material ? 0.35 + 0.65 * t.materialAt(cx, cz) : 0.6;
      if (rnd() > rocky * (0.25 + 1.3 * THREE.MathUtils.smoothstep(vnoise2(cx * 0.03, cz * 0.03, 640), 0.3, 0.7))) continue;
      const strike = 0.5 + 2.2 * vnoise2(cx * 0.011, cz * 0.011, 641), sx = Math.cos(strike), sz = Math.sin(strike);
      const L = 1 + 3 * rnd(), W = 0.5 + 1.3 * rnd(), count = Math.round((3 + 30 * rnd() * rnd()) * (0.4 + 0.6 * this.q.rockDensity)), big = 0.6 + 0.9 * rnd();
      for (let k = 0; k < count; k++) {
        const a = gauss() * L * 1.5, b = gauss() * W * 1.5, x = cx + sx * a - sz * b, z = cz + sz * a + sx * b;
        // Many of a hand's length, a few a metre and more across.
        const r = Math.min(1.1, 0.13 * big * Math.pow(1 - rnd() * 0.985, -1 / 1.9));
        if (this.cleared(x, z, r)) continue;
        // (Their tops stand 3-25 cm out of the sand.)
        const h = Math.min(0.34, r * (0.3 + 0.45 * rnd())), s = PAVER_SAND + (rnd() - 0.35) * 0.3;
        t.normal(x, z, this.tmpN, 0.8);
        const q = new THREE.Quaternion().setFromUnitVectors(Y, up.set(this.tmpN[0], this.tmpN[1], this.tmpN[2]))
          .multiply(new THREE.Quaternion().setFromAxisAngle(Y, -strike + gauss() * 0.8 + (rnd() < 0.5 ? Math.PI : 0)));
        out.push({ x, y: t.height(x, z) - h * s, z, r, sx: r, sy: h, sz: r * (0.8 + 0.4 * rnd()), q, v: VARIANTS + Math.floor(rnd() * PAVERS), albedo: 0.85 + 0.3 * rnd() });
      }
    }
    return out;
  }

  private tmpB = [0];
  private rimCache = new Map<string, Float32Array>();
  /**
   * How much each point of a cell (5 × 5, 8 m apart) stands above the ground around it
   * (ring of 12 m): 0 on the plain, → 1 on a crater rim or crest raised ~1.2 m.
   */
  private rimGrid(cx: number, cz: number): Float32Array {
    const key = `${cx},${cz}`;
    let g = this.rimCache.get(key);
    if (g) return g;
    const t = this.terrain;
    g = new Float32Array(25);
    for (let j = 0; j < 5; j++)
      for (let i = 0; i < 5; i++) {
        const x = cx * CELL + i * 8, z = cz * CELL + j * 8;
        let ring = 0;
        for (let k = 0; k < 6; k++) ring += t.height(x + Math.cos(k * 1.047) * 12, z + Math.sin(k * 1.047) * 12);
        g[j * 5 + i] = Math.min(1, Math.max(0, (t.height(x, z) - ring / 6 - 0.15) / 1.2));
      }
    if (this.rimCache.size > 4000) this.rimCache.clear();
    this.rimCache.set(key, g);
    return g;
  }

  private cellRocks(cx: number, cz: number): Rock[] {
    const t = this.terrain;
    const rnd = mulberry32(Math.floor(hash2(cx, cz, 77) * 4294967296));
    const x0 = cx * CELL, z0 = cz * CELL;
    t.normal(x0 + CELL / 2, z0 + CELL / 2, this.tmpN, 6);
    const slope = 1 - this.tmpN[1];
    if (this.sizes) return [...this.sow(this.sizes.cobble, x0, z0, rnd, 1 + Math.min(2, slope * 18)), ...this.pave(x0, z0, slope)];
    const density = this.q.rockDensity * this.abundance * (22 + slope * 400);
    // Not strewn evenly. Rocks gather on crater rims and in the blocky ejecta of
    // fresh craters; the mature plain between keeps fewer (Apollo pans and LROC NAC
    // boulder maps). Candidates are thinned by that weight: ~half the old density on the
    // plain, up to ~1.6x and bigger blocks on rims and ejecta.
    const n = Math.floor(density * (0.5 + rnd()) * 2.4);
    const rimG = this.rimGrid(cx, cz);
    const out: Rock[] = [];
    for (let i = 0; i < n; i++) {
      const x = x0 + rnd() * CELL, z = z0 + rnd() * CELL;
      // Cumulative N(>D) ~ D^-2.1: lots of cobbles, rare large rocks.
      let r = 0.05 * Math.pow(1 - rnd() * 0.9999, -1 / 2.1);
      const keep = rnd();
      // Bilinear rim weight from the 5 × 5 grid of the cell (8 m apart).
      const gx = ((x - x0) / CELL) * 4, gz = ((z - z0) / CELL) * 4;
      const ix = Math.min(3, Math.floor(gx)), iz = Math.min(3, Math.floor(gz)), tx = gx - ix, tz = gz - iz;
      const rim = (rimG[iz * 5 + ix] * (1 - tx) + rimG[iz * 5 + ix + 1] * tx) * (1 - tz) + (rimG[iz * 5 + 5 + ix] * (1 - tx) + rimG[iz * 5 + 6 + ix] * tx) * tz;
      const blocky = this.terrain.blockyAt(x, z, this.tmpB);
      if (keep * 2.4 > 0.6 * strewn(x, z) * (0.2 + 1.6 * t.churned(x, z)) + 2.0 * rim + 3.0 * blocky || this.cleared(x, z, r)) continue;
      // Bigger where the ground was excavated: on a fresh crater's ejecta the blocks
      // follow their own size law, scaled with the crater (the largest ~0.08 R).
      r *= 1 + 1.2 * rim;
      const cR = this.tmpB[0];
      if (blocky > 0.05 && rnd() < blocky * 0.7) r = Math.max(r, Math.min(0.08 * cR, 0.006 * cR * Math.pow(1 - rnd() * 0.999, -1 / 2.0)));
      if (r > 1.5) r = 1.5;
      const sx = r * (0.8 + rnd() * 0.5), sy = r * (0.45 + rnd() * 0.45), sz = r * (0.8 + rnd() * 0.5);
      // Some lie on the soil, most have sunk or been banked up to the waist.
      const y = t.height(x, z) + sy * (0.2 - 0.5 * rnd());
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler((rnd() - 0.5) * 0.6, rnd() * Math.PI * 2, (rnd() - 0.5) * 0.6));
      // Fresh rock is brighter than space-weathered regolith; albedo varies by lithology.
      if (this.overHole(x, z, y)) continue;
      out.push({ x, y, z, r, sx, sy, sz, q, v: Math.floor(rnd() * VARIANTS), albedo: 0.68 + rnd() * 0.45 });
    }
    return out;
  }

  private cells = new Map<number, Cell>();
  /** Cells of the view, nearest first: x, z, squared distance in cells. */
  private order: [number, number, number][] = [];
  /** How many of `order` are ready (sown, with colliders where needed). */
  private ready = 0;
  private gatherAt = new THREE.Vector2(Infinity, Infinity);

  private lay(rocks: Rock[]): Stones {
    const mat = new Float32Array(rocks.length * 16), col = new Float32Array(rocks.length * 3);
    const m4 = new THREE.Matrix4(), p = new THREE.Vector3(), s = new THREE.Vector3(), c = new THREE.Color();
    rocks.forEach((r, i) => {
      m4.compose(p.set(r.x, r.y, r.z), r.q, s.set(r.sx, r.sy, r.sz)).toArray(mat, i * 16);
      this.colour(r, c).toArray(col, i * 3);
    });
    return { rocks, mat, col };
  }

  private cell(cx: number, cz: number): Cell {
    const k = cellId(cx, cz);
    let c = this.cells.get(k);
    if (!c) this.cells.set(k, (c = { cobbles: this.lay(this.cellRocks(cx, cz)) }));
    return c;
  }

  private gravelOf(cx: number, cz: number): Stones {
    const c = this.cell(cx, cz);
    return (c.gravel ??= this.lay(this.cellGravel(cx, cz)));
  }

  /** Colliders of a cell: near the rover the small cobbles too. */
  private collide(cx: number, cz: number, small: boolean): void {
    const k = cellId(cx, cz), old = this.colliders.get(k);
    if (old?.small === small) return;
    const min = small ? COLLIDER_SMALL : COLLIDER_BIG;
    // (The low pavers only under the wheels: thousands of them cost a phone 8 ms a frame.)
    this.colliders.set(k, { small, list: this.cell(cx, cz).cobbles.rocks.filter((r) => r.r >= (r.v >= VARIANTS ? (small ? 0.17 : 0.7) : min)).map((r) => this.makeCollider(r)) });
    old?.list.forEach((c) => this.removeCollider(c));
  }

  /**
   * Rocks around `pos`. The nine cells around it are complete on return; the rest are sown
   * nearest first for at most `budget` ms a call, one ring ahead of the view, so that
   * crossing into a new cell costs no more than any other frame.
   */
  update(pos: THREE.Vector3, budget = Infinity): void {
    this.updateBoulders(pos);
    const cx = Math.floor(pos.x / CELL), cz = Math.floor(pos.z / CELL);
    const key = `${cx},${cz}`;
    const rad = Math.ceil(this.q.rockRadius / CELL), cRad = Math.ceil(COLLIDER_RADIUS / CELL);
    let changed = key !== this.cellKey;
    if (changed) {
      this.cellKey = key;
      this.order = [];
      for (let dz = -rad - 1; dz <= rad + 1; dz++)
        for (let dx = -rad - 1; dx <= rad + 1; dx++) {
          const d2 = dx * dx + dz * dz;
          if (d2 <= (rad + 1) * (rad + 1)) this.order.push([cx + dx, cz + dz, d2]);
        }
      this.order.sort((a, b) => a[2] - b[2]);
      this.ready = 0;
      const keep = new Set(this.order.map(([x, z]) => cellId(x, z)));
      for (const k of this.cells.keys()) if (!keep.has(k)) this.cells.delete(k);
      for (const [k, c] of this.colliders) {
        const x = Math.floor(k / 65536) - 32768, z = (k % 65536) - 32768;
        if (Math.abs(x - cx) <= cRad && Math.abs(z - cz) <= cRad) continue;
        c.list.forEach((o) => this.removeCollider(o));
        this.colliders.delete(k);
      }
    }
    if (this.ready < this.order.length) {
      const t0 = performance.now();
      while (this.ready < this.order.length) {
        const [x, z] = this.order[this.ready], d = Math.max(Math.abs(x - cx), Math.abs(z - cz));
        if (d > 1 && performance.now() - t0 > budget) break;
        this.cell(x, z);
        if (d <= 2) this.gravelOf(x, z);
        if (d <= cRad) this.collide(x, z, d <= 1);
        this.ready++;
      }
      if (this.ready === this.order.length) changed = true;
    }
    if (changed || Math.hypot(pos.x - this.gatherAt.x, pos.z - this.gatherAt.y) > REGATHER) this.gather(pos, cx, cz, rad);
  }

  /** Fill the instance buffers from the cells that are ready. */
  private gather(pos: THREE.Vector3, cx: number, cz: number, rad: number): void {
    this.gatherAt.set(pos.x, pos.z);
    const fine = new Array<number>(this.nv).fill(0), coarse = new Array<number>(this.nv).fill(0), gravel = new Array<number>(this.nv).fill(0);
    this.casters.fill(0);
    this.coarseCasters.fill(0);
    const cap = this.capacity();
    const put = (m: THREE.InstancedMesh, at: number, s: Stones, i: number) => {
      const a = m.instanceMatrix.array, c = m.instanceColor!.array;
      for (let k = 0; k < 16; k++) a[at * 16 + k] = s.mat[i * 16 + k];
      for (let k = 0; k < 3; k++) c[at * 3 + k] = s.col[i * 3 + k];
    };
    const C = this.mars ? COARSE_MARS : COARSE;
    const small = (r: Rock) => {
      const dx = r.x - pos.x, dz = r.z - pos.z;
      return r.r * r.r < (dx * dx + dz * dz) * C * C;
    };
    for (const [x, z, d2] of this.order) {
      const s = this.cells.get(cellId(x, z))?.cobbles;
      if (!s || d2 > rad * rad) continue;
      const far = Math.sqrt(d2) * CELL, min = far * (this.mars ? Math.max(this.q.rockMinAngle * 1.3, MIN_ANGLE_MARS) : this.q.rockMinAngle), casts = far <= this.q.rockShadowRange && (!this.mars || far <= this.q.shadowRange * 1.3);
      for (let i = 0; i < s.rocks.length; i++) {
        const r = s.rocks[i], v = r.v;
        // (The pavers stand a hand out of the sand at most: seen edge-on they, and their shadows, are a third of a cobble's.)
        const flat = v >= VARIANTS;
        if (r.r < (flat ? min * (this.q.ground > 1 ? 1.5 : 2.2) : min) || fine[v] + coarse[v] >= cap) continue;
        if (small(r)) {
          put(this.coarseMeshes[v], coarse[v]++, s, i);
          if (casts && (!this.mars || far <= (flat ? (this.q.ground > 1 ? 32 : 0) : 64))) this.coarseCasters[v] = coarse[v];
        } else {
          put(this.meshes[v], fine[v]++, s, i);
          if (casts && (!flat || far <= 64)) this.casters[v] = fine[v];
        }
      }
    }
    // Gravel after the cobbles: it casts no shadow.
    for (const [x, z] of this.order) {
      if (Math.abs(x - cx) > 1 || Math.abs(z - cz) > 1) continue;
      const s = this.gravelOf(x, z);
      for (let i = 0; i < s.rocks.length; i++) {
        const r = s.rocks[i], v = r.v, far = small(r);
        if (this.mars && r.r < Math.hypot(r.x - pos.x, r.z - pos.z) * MIN_ANGLE_MARS) continue;
        const m = (far ? this.coarseMeshes : this.gravelMeshes)[v], n = far ? coarse : gravel;
        if (n[v] < m.instanceMatrix.count) put(m, n[v]++, s, i);
      }
    }
    for (let v = 0; v < this.nv; v++) {
      this.show(this.meshes[v], fine[v]);
      this.show(this.coarseMeshes[v], coarse[v]);
      this.show(this.gravelMeshes[v], gravel[v]);
    }
  }

  private show(m: THREE.InstancedMesh, n: number): void {
    m.count = n;
    m.visible = n > 0;
    markRange(m.instanceMatrix, 0, n * 16);
    markRange(m.instanceColor!, 0, n * 3);
  }

  private updateBoulders(pos: THREE.Vector3): void {
    const bx = Math.floor(pos.x / BOULDER_CELL), bz = Math.floor(pos.z / BOULDER_CELL);
    const key = `${bx},${bz}`;
    if (key === this.boulderKey) return;
    this.boulderKey = key;
    const range = Math.min(this.q.drawDistance, 2500);
    const rad = Math.ceil(range / BOULDER_CELL);
    const nNear = new Array(BOULDER_VARIANTS).fill(0), nFar = new Array(BOULDER_VARIANTS).fill(0);
    const nOut = new Array(this.outcropMeshes.length).fill(0), nOutFar = new Array(this.outcropFar.length).fill(0);
    const keepCol = new Set<number>();
    for (let dz = -rad; dz <= rad; dz++)
      for (let dx = -rad; dx <= rad; dx++) {
        const list = this.boulderGrid.get(cellId(bx + dx, bz + dz));
        if (!list) continue;
        for (const idx of list) {
          const b = this.boulders[idx];
          const d = Math.hypot(b.x - pos.x, b.z - pos.z);
          if (d > range || b.r < d * this.q.rockMinAngle) continue;
          let data = this.boulderData[idx];
          if (!data) {
            const one = this.lay([b]);
            this.boulderData[idx] = data = new Float32Array(19);
            data.set(one.mat);
            data.set(one.col, 16);
          }
          // A block several metres across shows its facets from farther than a small one.
          const lod = this.q.rockLod * Math.min(3, Math.max(1, b.r / 1.3));
          let m: THREE.InstancedMesh, n: number[], v = b.v;
          if (b.outcrop) {
            v = b.v % this.outcropMeshes.length;
            const far = this.outcropFar.length > 0 && d >= lod;
            m = (far ? this.outcropFar : this.outcropMeshes)[v];
            n = far ? nOutFar : nOut;
          } else {
            const near = d < lod && nNear[v] < this.boulderNear[v].instanceMatrix.count;
            m = (near ? this.boulderNear : this.boulderFar)[v];
            n = near ? nNear : nFar;
          }
          if (n[v] < m.instanceMatrix.count) {
            for (let k = 0; k < 16; k++) m.instanceMatrix.array[n[v] * 16 + k] = data[k];
            for (let k = 0; k < 3; k++) m.instanceColor!.array[n[v] * 3 + k] = data[16 + k];
            n[v]++;
          }
          if (d < COLLIDER_RADIUS + b.r * 2) {
            keepCol.add(idx);
            if (!this.boulderColliders.has(idx)) this.boulderColliders.set(idx, this.makeCollider(b));
          }
        }
      }
    const all: [THREE.InstancedMesh, number][] = this.outcropMeshes.map((m, o) => [m, nOut[o]]);
    this.outcropFar.forEach((m, o) => all.push([m, nOutFar[o]]));
    for (let v = 0; v < BOULDER_VARIANTS; v++) all.push([this.boulderNear[v], nNear[v]], [this.boulderFar[v], nFar[v]]);
    for (const [m, n] of all) this.show(m, n);
    for (const [idx, c] of this.boulderColliders) {
      if (!keepCol.has(idx)) {
        this.removeCollider(c);
        this.boulderColliders.delete(idx);
      }
    }
  }

  private makeCollider(r: Rock): RAPIER.Collider {
    const R = this.physics.R;
    // Rounded box fitted to the rock's scaled extents; rocks are fixed (embedded in regolith).
    // Fitted to the visible shape (was 0.68: wheels sank into rocks without touching them).
    const k = r.outcrop ? 0.48 : 0.82;
    const hx = r.sx * k, hy = r.sy * k, hz = r.sz * k;
    const br = Math.min(hx, hy, hz) * 0.45;
    const d = R.ColliderDesc.roundCuboid(hx - br, hy - br, hz - br, br)
      .setTranslation(r.x, r.y, r.z)
      .setRotation({ x: r.q.x, y: r.q.y, z: r.q.z, w: r.q.w })
      .setFriction(0.75)
      .setRestitution(0.15);
    const c = this.physics.world.createCollider(d);
    this.rockSize.set(c.handle, Math.min(r.r, 3));
    return c;
  }

  private removeCollider(c: RAPIER.Collider): void {
    this.rockSize.delete(c.handle);
    this.physics.world.removeCollider(c, false);
  }

  /** Rock size if the collider is a rock, else 0. */
  sizeOf(c: RAPIER.Collider): number {
    return this.rockSize.get(c.handle) ?? 0;
  }

  private tq = new THREE.Quaternion();
  private ta = new THREE.Vector3();
  private tb = new THREE.Vector3();

  /**
   * Top of the rock surface under (x, z), m (−Infinity where there is none): for
   * an astronaut on foot to stand on, step onto, or run into rocks. Each rock is
   * taken as the ellipsoid of its drawn shape (boulders and cobbles ~0.85 of their
   * scale across, 0.8 up; slabs and plates 0.9 across, 0.5 up).
   */
  surfaceAt(x: number, z: number, /** Only blocks at least this large, m. */ min = 0): number {
    let top = -Infinity;
    const test = (r: Rock) => {
      if (r.r < min) return;
      const reach = Math.max(r.sx, r.sz);
      const dx = x - r.x, dz = z - r.z;
      if (dx * dx + dz * dz > reach * reach) return;
      const kx = r.outcrop ? 0.9 : 0.85, ky = r.outcrop ? 0.5 : 0.8;
      // Vertical line through (x, z) in the rock's unit-sphere frame: |A + t·B| = 1.
      this.tq.copy(r.q).invert();
      const A = this.ta.set(dx, 0, dz).applyQuaternion(this.tq);
      const B = this.tb.set(0, 1, 0).applyQuaternion(this.tq);
      A.set(A.x / (r.sx * kx), A.y / (r.sy * ky), A.z / (r.sz * kx));
      B.set(B.x / (r.sx * kx), B.y / (r.sy * ky), B.z / (r.sz * kx));
      const bb = B.dot(B), ab = A.dot(B), disc = ab * ab - bb * (A.dot(A) - 1);
      if (disc <= 0) return;
      const y = r.y + (-ab + Math.sqrt(disc)) / bb;
      if (y > top) top = y;
    };
    const c0x = Math.floor((x - 3) / CELL), c1x = Math.floor((x + 3) / CELL);
    const c0z = Math.floor((z - 3) / CELL), c1z = Math.floor((z + 3) / CELL);
    if (!min) for (let cz = c0z; cz <= c1z; cz++) for (let cx = c0x; cx <= c1x; cx++) {
      this.cell(cx, cz).cobbles.rocks.forEach(test);
      this.gravelOf(cx, cz).rocks.forEach(test);
    }
    const b0x = Math.floor((x - 8) / BOULDER_CELL), b1x = Math.floor((x + 8) / BOULDER_CELL);
    const b0z = Math.floor((z - 8) / BOULDER_CELL), b1z = Math.floor((z + 8) / BOULDER_CELL);
    for (let bz = b0z; bz <= b1z; bz++)
      for (let bx = b0x; bx <= b1x; bx++) for (const i of this.boulderGrid.get(cellId(bx, bz)) ?? []) test(this.boulders[i]);
    return top;
  }

  /** The stoniest spot within `reach` of a point (for checks). */
  densest(x: number, z: number, reach: number): [number, number, number] {
    let best: [number, number, number] = [x, z, -1];
    for (let i = -reach; i <= reach; i += 8) for (let j = -reach; j <= reach; j += 8) {
      const s = strewn(x + i, z + j) + 3 * this.terrain.blockyAt(x + i, z + j, this.tmpB);
      if (s > best[2]) best = [x + i, z + j, s];
    }
    return best;
  }

  count(): number {
    const sum = (l: THREE.InstancedMesh[]) => l.reduce((a, m) => a + m.count, 0);
    return sum(this.meshes) + sum(this.coarseMeshes) + sum(this.boulderNear) + sum(this.boulderFar) + sum(this.outcropMeshes);
  }
}
