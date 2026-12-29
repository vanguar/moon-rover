import { len, noise2, rng, smooth } from './noise';
import { lakeR } from './lakeplan';
import { caveDist, riverD } from './riverplan';

/**
 * What breaks up the plain between the named places: fronts of old lava flows, wrinkle ridges, narrow
 * troughs over cracks, heaved and split mounds. Each kind is known on Venus from the Magellan radar, but
 * there kilometres long: these small ones, and their places, are invented. Nothing within 34 m of
 * the landing spot, none across the lake, the canyon, the cliff or the hill.
 */
const n = (x: number, z: number, w: number, s: number) => noise2(x / w, z / w, s) - 0.5;

/** Mounds: at most one in each cell. */
const CELL = 38;
interface Mound { x: number; z: number; r: number; h: number; turn: number; long: number }
const mounds = new Map<number, Mound | null>();
function mound(i: number, j: number): Mound | null {
  const k = i * 1024 + j;
  let m = mounds.get(k);
  if (m === undefined) {
    const r = rng(i, j, 607);
    m = r() < 0.62 ? { x: (i + 0.2 + 0.6 * r()) * CELL, z: (j + 0.2 + 0.6 * r()) * CELL, r: 5 + 7 * r(), h: 1.0 + 2.4 * r(), turn: r() * 3.14, long: 1 + 0.9 * r() } : null;
    mounds.set(k, m);
  }
  return m;
}

export interface Relief { h: number; talus: number; ledge: number }
const out: Relief = { h: 0, talus: 0, ledge: 0 };

/** How much of it there is here, 0..1. */
function room(x: number, z: number): number {
  let k = smooth(34, 58, len(x, z)) * smooth(56, 78, len(x - 40, z - 88)) * smooth(50, 72, len(x + 40, z - 118));
  if (k > 0) k *= smooth(1.75, 2.3, lakeR(x, z));
  if (k > 0 && z < 0) k *= smooth(14, 34, Math.min(riverD(x, z), caveDist(x, z) + 6)) * smooth(-66, -48, z - 40 * smooth(20, 60, x));
  return k;
}

/** (The result is one shared object: read it before the next call.) */
export function relief(x: number, z: number): Relief {
  out.h = out.talus = out.ledge = 0;
  const k = room(x, z);
  if (k <= 0) return out;

  // Flows one over another: each ends in a lobed front half a metre to two metres high, broken rock at its foot.
  const wx = x + 16 * n(x, z, 23, 611) + 5 * n(x, z, 7, 612), wz = z + 16 * n(x, z, 23, 613) + 5 * n(x, z, 7, 614);
  const flow = (0.7 * noise2(wx / 74, wz / 74, 615) + 0.3 * noise2(wx / 31, wz / 31, 616)) * 7, f = Math.floor(flow), t = flow - f;
  const high = 0.65 + 1.5 * noise2(x / 44, z / 44, 617), front = 1 - smooth(0.0, 0.17, t);
  out.h += k * high * (f - 3 + 1 - front + 0.22 * t);
  out.ledge = smooth(0.1, 0.17, t) * (1 - smooth(0.24, 0.42, t));
  out.talus = 0.75 * smooth(0.86, 0.98, t) + (t < 0.12 ? 0.75 : 0);

  // Wrinkle ridges: winding, one side steeper, now higher, now gone.
  const u = 0.44 * x + 0.9 * z, v = 0.9 * x - 0.44 * z, a = (u + 40 * n(v, u * 0.4, 58, 621) + 11 * n(x, z, 15, 622)) / 62 + 0.31, c = Math.floor(a), q = (a - c - 0.5) * 62;
  const tall = 4.2 * smooth(0.3, 0.75, noise2(v / 47, c * 3.7, 623));
  if (tall > 0 && Math.abs(q) < 15) {
    const side = q < 0 ? 1 - smooth(0, 6.5, -q) : 1 - smooth(0, 14, q);
    out.h += k * tall * side * (0.75 + 0.5 * noise2(x / 5, z / 5, 624));
    out.ledge = Math.max(out.ledge, 0.8 * smooth(0.72, 0.95, side) * smooth(0.6, 1.5, tall));
    out.talus = Math.max(out.talus, 0.4 * smooth(0.05, 0.3, side) * (1 - smooth(0.4, 0.7, side)) * smooth(0.6, 1.5, tall));
  }

  // Troughs where the ground has parted: straight on the whole, ragged at the rims.
  const e = 0.8 * x - 0.6 * z, g = 0.6 * x + 0.8 * z, b = (e + 13 * n(g, e * 0.3, 40, 631) + 3.4 * n(x, z, 6, 632)) / 83 + 0.12, d = Math.floor(b);
  const deep = 2.0 * smooth(0.42, 0.72, noise2(g / 39, d * 5.3, 633)), w = Math.abs((b - d - 0.5) * 83), half = 2.2 + 2.2 * noise2(g / 21, d, 634);
  if (deep > 0 && w < half + 3) {
    const dip = 1 - smooth(half * 0.3, half + 1.6, w);
    out.h -= k * deep * dip;
    out.ledge = Math.max(out.ledge * (1 - dip), smooth(0.03, 0.12, dip) * (1 - smooth(0.2, 0.45, dip)) * smooth(0.3, 0.9, deep));
    out.talus = Math.max(out.talus, 0.55 * dip * smooth(0.3, 0.9, deep));
  }

  // Heaved mounds, split along the crest.
  const ci = Math.floor(x / CELL), cj = Math.floor(z / CELL);
  for (let j = cj - 1; j <= cj + 1; j++)
    for (let i = ci - 1; i <= ci + 1; i++) {
      const m = mound(i, j);
      if (!m) continue;
      const dx = x - m.x, dz = z - m.z;
      if (dx * dx + dz * dz > (m.r * m.long * 1.7) ** 2) continue;
      const ca = Math.cos(m.turn), sa = Math.sin(m.turn), p = (ca * dx + sa * dz) / m.long, s = ca * dz - sa * dx;
      const o = len(p, s) / m.r * (1 + 0.9 * n(x, z, 7, 641) + 0.35 * n(x, z, 2.7, 642));
      if (o >= 1) continue;
      const body = 1 - smooth(0.12, 1, o), crack = (1 - smooth(0.25, 1.0, Math.abs(s + 2.4 * n(x, z, 4.5, 643)))) * (1 - smooth(0.45, 0.8, o));
      out.h += k * m.h * (body - 0.38 * crack);
      out.ledge = Math.max(out.ledge, 0.9 * smooth(0.25, 0.6, body) * (1 - crack));
      out.talus = Math.max(out.talus, 0.5 * smooth(0.02, 0.15, body) * (1 - smooth(0.2, 0.45, body)));
    }

  // Rough ground: small sharp swells here, smooth there.
  const rough = smooth(0.4, 0.7, noise2(x / 52, z / 52, 651));
  out.h += k * rough * (1.1 * (0.5 - Math.abs(2 * noise2(wx / 9, wz / 9, 652) - 1)) + 0.34 * (0.5 - Math.abs(2 * noise2(wx / 3.7, wz / 3.7, 653) - 1)));
  out.ledge *= k;
  out.talus *= k;
  return out;
}

/** Beyond the reach of the walker the hills are folded and gullied, not smooth swells. */
export function folds(x: number, z: number): number {
  const far = smooth(230, 520, len(x, z));
  if (far <= 0) return 0;
  const wx = x + 130 * n(x, z, 310, 661), wz = z + 130 * n(x, z, 310, 662), on = 0.25 + 0.75 * smooth(0.35, 0.7, noise2(x / 900, z / 900, 663));
  const r = (w: number, s: number) => 1 - Math.abs(2 * noise2(wx / w, wz / w, s) - 1);
  return far * on * (26 * (r(330, 664) - 0.6) + 11 * (r(140, 665) - 0.6) + 5 * (r(66, 666) - 0.6));
}
