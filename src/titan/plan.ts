import { len, noise2, smooth } from '../venus/noise';

/**
 * Lie of the land around the Huygens landing site. Real: a dark, damp-looking plain strewn with rounded pebbles of
 * water ice, bright hills cut by branching channels to the north. The shapes, sizes and places here are invented:
 * nothing has measured Titan at this scale. Metres; x east, z south; the river runs toward +z.
 */
export const HUYGENS = { x: 0, z: 0 };
export const HILL = { x: -84, z: -78, h: 31, r: 64 };
export const DUNES = { x: 128, z: 48 };
/** High ground on the bank, out of the river's reach: where the station may be dragged. */
export const TERRACE = { x: 45, z: 16 };
/** From here down the bed opens into a basin, and the liquid lies level. */
export const LAKE_Z = 178;
/** Fall of the land along the river. */
const SLOPE = 0.007;
/** The built ground ends here. */
export const EDGE = 238;

const HILLS = [
  [HILL.x, HILL.z, HILL.h, HILL.r], [-176, -150, 58, 90], [-84, -222, 40, 60], [128, -170, 44, 88], [208, -92, 30, 62], [-205, 20, 26, 70],
  [-430, -380, 120, 230], [60, -520, 150, 260], [470, -420, 130, 250], [-700, 150, 110, 280], [820, 260, 90, 300],
];

/** Middle of the river bed. */
const bend = (z: number) => 25 * Math.sin(z / 56) + 9 * Math.sin(z / 23.5 + 1) - 7.57;
export const riverX = (z: number): number => bend(z) * (Math.abs(z) < 300 ? 1 : 1 + 0.6 * Math.sin((Math.abs(z) - 300) / 260));
const HUY_BAR = 0.34;
/** Level of the bed's lowest thread. */
export const bedY = (z: number): number => -3.7 - SLOPE * Math.max(-2500, Math.min(z, LAKE_Z)) - 0.9 * smooth(LAKE_Z - 20, LAKE_Z + 40, z);
/** Half the width of the bed. */
export const halfWidth = (z: number): number => 14 + 5 * (noise2(z / 38, 3.3, 301) - 0.5) + 58 * smooth(LAKE_Z - 14, LAKE_Z + 48, z) * (1 - smooth(LAKE_Z + 90, LAKE_Z + 150, z));

export interface Spot {
  h: number;
  /** Pebbles and cobbles of the bed, 0..1. */
  bed: number;
  dune: number;
  /** Bright, icy upland. */
  ice: number;
}

const OCT: [number, number][] = [[2900, 46], [980, 13], [330, 2.6], [121, 0.8], [47, 0.42], [17, 0.17], [6.1, 0.055], [2.3, 0.022]];
const COS = OCT.map((_, i) => Math.cos(i * 1.3 + 0.7)), SIN = OCT.map((_, i) => Math.sin(i * 1.3 + 0.7));
function octaves(x: number, z: number, from: number, to: number): number {
  let h = 0;
  for (let i = from; i < to; i++) {
    const [w, a] = OCT[i];
    h += (noise2((COS[i] * x + SIN[i] * z) / w + 13.7, (COS[i] * z - SIN[i] * x) / w + 5.1, 210 + i) * 2 - 1) * a;
  }
  return h;
}

/** Ground at a point; fine: with the waves shorter than the far map can hold. */
export function spot(x: number, z: number, fine = true, o: Spot = { h: 0, bed: 0, dune: 0, ice: 0 }): Spot {
  const far = smooth(260, 1100, len(x, z));
  let h = -SLOPE * Math.max(-2500, Math.min(z, 400)) + octaves(x, z, 0, 2) * far + octaves(x, z, 2, 4) * (0.35 + 0.65 * far);
  let ice = 0;
  // Hills, gnawed by gullies that branch downhill.
  const wx = x + 15 * (noise2(x / 31, z / 31, 311) - 0.5), wz = z + 15 * (noise2(x / 31, z / 31, 312) - 0.5);
  for (const [cx, cz, top, r] of HILLS) {
    const dx = wx - cx, dz = wz - cz, d2 = dx * dx + dz * dz;
    if (d2 > r * r * 1.7) continue;
    const d = Math.sqrt(d2) / r, k = 1 - smooth(0.1, 1.27, d);
    if (k <= 0) continue;
    const g = Math.abs(noise2(wx / (r * 0.27), wz / (r * 0.27), 321) * 2 - 1), g2 = Math.abs(noise2(wx / (r * 0.1), wz / (r * 0.1), 322) * 2 - 1);
    const cut = (1 - smooth(0, 0.34, g)) * 0.17 + (1 - smooth(0, 0.4, g2)) * 0.045;
    h += top * (k - cut * smooth(0.02, 0.3, k) * (1 - smooth(0.72, 0.97, k)));
    ice = Math.max(ice, smooth(0.05, 0.4, k));
  }
  // Dunes of dark organic grains, long and wandering, crests roughly east to west.
  const dd = len((x - DUNES.x) / 96, (z - DUNES.z) / 74) + 0.35 * (noise2(x / 44, z / 44, 331) - 0.5), dune = 1 - smooth(0.7, 1.08, dd);
  if (dune > 0) {
    const p = (z + 0.16 * x + 13 * (noise2(x / 52, z / 90, 332) - 0.5) + 4 * (noise2(x / 15, z / 40, 333) - 0.5)) / 31, f = p - Math.floor(p);
    const crest = f < 0.64 ? smooth(0, 0.64, f) : 1 - smooth(0.64, 1, f), tall = 3.1 + 3 * noise2(x / 60, Math.floor(p) * 3.1, 334);
    h += dune * tall * crest;
  }
  if (fine) h += octaves(x, z, 4, OCT.length) * (1 - 0.6 * dune);
  // The bed: threads and bars of pebbles between banks, here gentle, there undercut.
  const off = x - riverX(z), side = off < 0 ? 5 : 0, w = halfWidth(z), rough = 3.2 * (noise2(x / 11, z / 11, 341 + side) - 0.5) + 1.1 * (noise2(x / 3.4, z / 3.4, 342) - 0.5);
  const d = Math.abs(off) + rough, steep = smooth(0.45, 0.72, noise2(z / 33, 7.7 + side, 343)), high = Math.max(0, h - bedY(z) - 4.5);
  // (Where a hill stands at the river its foot is a slope, not a wall.)
  const bank = (15 - 10.5 * steep) * (1 + 1.5 * smooth(LAKE_Z - 14, LAKE_Z + 40, z)) + 1.7 * Math.min(high, 14);
  // (Far off the bed is finer than the far map.)
  let bed = (1 - smooth(w, w + bank, d)) * (1 - smooth(420, 900, Math.abs(z)));
  if (bed > 0) {
    let y = bedY(z);
    if (fine) {
      const q = noise2(x / 7.5, z / 24, 344), deep = 1 - smooth(LAKE_Z, LAKE_Z + 40, z);
      y += (0.85 * smooth(0.36, 0.72, q) + 0.22 * (noise2(x / 3.1, z / 6.3, 345) - 0.4) + 0.05 * (noise2(x / 0.9, z / 1.1, 346) - 0.5)) * deep;
      const near = 1 - smooth(2.5, 9, len(x, z));
      y += (bedY(0) + HUY_BAR + 0.05 * (noise2(x / 0.9, z / 1.1, 346) - 0.5) - y) * near;
    }
    h += (y - h) * bed;
  }
  bed = smooth(0.25, 0.8, bed);
  o.h = h;
  o.bed = bed;
  o.dune = dune * (1 - bed);
  o.ice = ice * (1 - bed);
  return o;
}

/** State of the flood: how far down the river its head has come, and how deep it is behind it. */
export const flood = { front: -400, depth: 0 };
/** Level of a flood so deep, far behind its head (the same in GLSL: COMMON). */
export const liquidLevel = (z: number, depth: number): number => bedY(z) + depth + 0.9 * smooth(LAKE_Z - 20, LAKE_Z + 40, z);
/** Level of the liquid's surface over the bed, or far below it where there is none (the same in GLSL: COMMON). */
export function liquidY(x: number, z: number): number {
  if (flood.depth <= 0.01) return -1e3;
  const q = flood.front - z + 5 * (noise2(x / 7, z / 7, 351) - 0.5);
  if (q <= 0) return -1e3;
  const off = Math.abs(x - riverX(z));
  if (off > halfWidth(z) + 34) return -1e3;
  return bedY(z) + (liquidLevel(z, flood.depth) - bedY(z)) * (1 - Math.exp(-q / 11));
}
/** Current at the surface, m/s. */
export function current(x: number, z: number): [number, number] {
  const k = Math.max(0, 1 - ((x - riverX(z)) / (halfWidth(z) + 9)) ** 2), v = (0.5 + 0.75 * flood.depth) * k * (1 - 0.72 * smooth(LAKE_Z, LAKE_Z + 40, z));
  const t = riverX(z + 2) - riverX(z - 2), l = len(t, 4);
  return [(v * t) / l, (v * 4) / l];
}

export const PLACES = [
  { id: 'huygens', ...HUYGENS, r: 9 },
  { id: 'hill', x: HILL.x, z: HILL.z, r: 13 },
  { id: 'dunes', x: 112, z: 42, r: 24 },
  { id: 'stones', x: riverX(-72), z: -72, r: 12 },
  { id: 'gully', x: -52, z: -40, r: 9 },
  { id: 'basin', x: riverX(205), z: 205, r: 26 },
] as const;
