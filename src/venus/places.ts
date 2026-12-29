import { cliffDist, rise } from './cliffplan';
import { ARCH, heap, LAKE, lakeR } from './lakeplan';
import { caveDist, riverD, rockD } from './riverplan';
import { len, noise2, smooth } from './noise';
import { relief } from './relief';

/**
 * Landforms of the trial patch, each of a kind known on Venus from the Venera pictures or the
 * Magellan radar; their exact shapes are invented. All stay clear of the landing spot, so the
 * view of the Venera 13 panorama does not change. (No small impact craters: that air stops
 * everything that would dig a crater under a kilometre or so.)
 */
/** r: near enough to have seen it; into: the autopilot goes on until this close (right under the arch, into the cave). */
export const PLACES = [
  { id: 'hill', x: 40, z: 88, r: 26 },
  { id: 'dunes', x: -80, z: 50, r: 30 },
  { id: 'blocks', x: -76, z: -16, r: 24 },
  { id: 'channel', x: 8, z: -62, r: 14 },
  { id: 'pits', x: 94, z: 8, r: 14 },
  { id: 'cliffs', x: -35, z: 103, r: 15 },
  { id: 'arch', x: ARCH.x, z: ARCH.z, r: 13, into: 1.6 },
  { id: 'lake', x: LAKE.x, z: LAKE.z, r: 27, into: 5 },
  { id: 'river', x: 6, z: -137, r: 14 },
  { id: 'cave', x: -80, z: -141, r: 9, into: 1.6 },
  { id: 'cave2', x: -41, z: -93, r: 9, into: 1.6 },
  { id: 'drip', x: -54, z: -181, r: 8, into: 1.6 },
  { id: 'maze', x: -139, z: -130, r: 9, into: 1.6 },
] as const;
const [HILL, DUNES, BLOCKS] = PLACES;
/** Collapse pits over a lava tube: centre, radius, depth. */
const PITS = [[94, 8, 12, 2.6], [112, -17, 8.5, 1.8], [83, 33, 7, 1.4]];

const n = (x: number, z: number, w: number, s: number) => noise2(x / w, z / w, s) - 0.5;

export interface Zone {
  /** Height added to the plain, m. */
  h: number;
  dune: number;
  talus: number;
  /** Beds broken off at a step. */
  ledge: number;
  /** In or right at the cliff: nothing loose is sown here. */
  wall: boolean;
  /** Inside a passage through the rock: no blocks in the way. */
  cave: boolean;
  /** Dried-up lake: 1 on its bed, fading out over the old shorelines. */
  lake: number;
}

export function zone(x: number, z: number): Zone {
  const o: Zone = { h: 0, dune: 0, talus: 0, ledge: 0, wall: false, cave: false, lake: 0 };
  if (x * x + z * z < 1000) return o;

  // The plain itself: flow fronts, ridges, troughs, mounds.
  const base = relief(x, z);
  o.h = base.h;
  o.talus = base.talus;
  o.ledge = base.ledge;

  // A hill of bedded rock, worn into steps.
  let d = len(x - HILL.x, z - HILL.z);
  if (d < 85) {
    const f = 7.2 * (1 - smooth(4, 54, d * (1 + 0.55 * n(x, z, 21, 501)) + 9 * n(x, z, 9, 502)));
    if (f > 0) {
      const S = 1.2, q = f / S, k = Math.floor(q), t = q - k;
      o.h += S * (k + smooth(0.48, 1, t)) * smooth(0, 0.6, f);
      o.ledge = Math.max(o.ledge, Math.max(smooth(0.78, 0.95, t), k > 0 ? 1 - smooth(0.08, 0.3, t) : 0) * smooth(0.4, 1, f));
      o.talus = Math.max(o.talus, 0.45 * smooth(0.05, 0.5, f) * (1 - smooth(1.2, 3, f)));
    }
  }

  // A winding channel cut by lava, long dry.
  const mid = -62 + 13 * Math.sin(x / 38 + 0.6) + 26 * n(x, 7, 31, 511);
  d = Math.abs(z - mid) + 5 * n(x, z, 8, 512);
  if (d < 20) {
    o.h += -2.5 * (1 - smooth(3.5, 12.5, d)) + 0.35 * smooth(9, 13, d) * (1 - smooth(13, 20, d));
    o.ledge = Math.max(o.ledge, 0.9 * smooth(9, 11.5, d) * (1 - smooth(12.5, 15, d)));
    o.talus = Math.max(o.talus, 0.3 * smooth(3, 6, d) * (1 - smooth(8, 11, d)));
  }

  for (const [px, pz, r, deep] of PITS) {
    d = len(x - px, z - pz) / r;
    if (d > 1.9) continue;
    d *= 1 + 0.5 * n(x, z, 7, 521) + 0.16 * n(x, z, 2.6, 522);
    o.h -= deep * (1 - smooth(0.3, 1, d));
    o.ledge = Math.max(o.ledge, smooth(0.86, 1, d) * (1 - smooth(1.15, 1.4, d)));
    o.talus = Math.max(o.talus, 0.6 * (1 - smooth(0.35, 0.75, d)));
  }

  // Sand gathered into low waves, steeper on the lee side.
  d = len(x - DUNES.x, (z - DUNES.z) * 1.25) / 50;
  if (d < 1.5) {
    o.dune = 1 - smooth(0.62, 1, d + 0.7 * n(x, z, 17, 531));
    const p = (0.86 * x + 0.51 * z + 9 * n(x, z, 19, 532) + 2.6 * n(x, z, 6, 533)) / 6.2, t = p - Math.floor(p);
    const wave = t < 0.7 ? smooth(0, 0.7, t) : 1 - smooth(0.7, 1, t);
    o.h += o.dune * (0.12 + 0.36 * wave * (0.35 + 0.9 * noise2(x / 11, z / 11, 534)));
  }

  d = len((x - BLOCKS.x) * 1.2, z - BLOCKS.z) / 40;
  if (d < 1.5) o.talus = Math.max(o.talus, 1 - smooth(0.45, 1, d + 0.8 * n(x, z, 12, 541)));
  // The cliff, and what has come down from it.
  d = cliffDist(x, z);
  if (d > -14) {
    o.wall = d > -0.45 && d < 3;
    o.h += rise(x, z) + 0.5 * smooth(-3.2, -0.2, d) * (1 - smooth(0.2, 1, d)) * noise2(x / 2.2, z / 2.2, 551);
    if (d < 0) o.talus = Math.max(o.talus, 0.75 * smooth(-9, -2, d));
    else o.ledge = Math.max(o.ledge, 0.7 * smooth(3, 5, d));
  }
  d = lakeR(x, z);
  if (d < 1.9) {
    o.lake = Math.min(1, Math.max(0, (1.3 - d) / 0.55));
    const foot = heap(x, z);
    o.h += 0.42 * foot * foot;
    o.ledge *= 1 - o.lake;
    o.talus = Math.max(o.talus * (1 - o.lake), 0.35 * foot);
  }
  // The dry river: bars of sand down the middle, gravel and broken rock toward the walls.
  d = riverD(x, z);
  const c = caveDist(x, z);
  if (d < 60 || c < 8) {
    const D = rockD(x, z);
    if (d < 1) {
      const up = smooth(20, -10, x);
      o.dune = Math.max(o.dune, 0.95 * up * smooth(-2.5, -5, d) * smooth(0.45, 0.62, noise2(x / 12, z / 7, 571)));
      o.talus = Math.max(o.talus * (1 - 0.7 * up), up * (0.55 * smooth(-3.6, -0.6, d) + 0.22));
      o.ledge *= 1 - up;
      // Silt where the last pools stood, dried and cracked in the deepest of them.
      o.lake = Math.max(o.lake, up * smooth(-1.5, -4.5, d) * smooth(0.5, 0.78, noise2(x / 11 + 40, z / 8, 572)) * 0.95 * (1 - o.dune));
    }
    o.cave = c < 0.6 && d > -1;
    if (D > -0.5 && D < 6.2) o.wall = true;
    if (o.cave) o.talus = o.dune = 0;
  }
  o.talus *= 1 - o.dune;
  // (Fades in, so that nothing starts at a line around the landing spot.)
  const k = smooth(32, 42, len(x, z));
  o.h *= k; o.dune *= k; o.talus *= k; o.ledge *= k;
  return o;
}

/** On the horizon, out of reach: a shield volcano with a summit pit, and a belt of ridges. */
export function horizon(x: number, z: number): number {
  let h = 0;
  let d = len(x + 430, z - 760);
  if (d < 760) {
    d *= 1 + 0.22 * n(x, z, 210, 551) + 0.07 * n(x, z, 60, 552);
    const u = Math.min(1, d / 600);
    h += 125 * (1 - u * u) ** 2 - 26 * (1 - smooth(38, 85, d));
  }
  const u = 0.8 * x - 0.6 * z, v = 0.6 * x + 0.8 * z; // across and along the belt
  if (u > 380 && u < 1500) {
    const w = u + 150 * n(v, 3, 260, 561) + 40 * n(x, z, 70, 562);
    const on = smooth(400, 520, u) * (1 - smooth(500, 1100, Math.abs(v + 60)));
    for (const [at, high, wide, s] of [[600, 62, 62, 563], [770, 88, 80, 564], [990, 105, 105, 565]])
      h += on * high * (0.35 + 1.1 * noise2(v / 170, 5, s)) * Math.exp(-(((w - at) / wide) ** 2));
    // Spurs and gullies down the sides.
    h += Math.min(1, h / 40) * (30 * n(x, z, 85, 566) + 13 * n(x, z, 41, 567));
  }
  return h;
}
