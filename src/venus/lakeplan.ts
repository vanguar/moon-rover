import { hash2, len, noise2, smooth } from './noise';

/**
 * A lake that dried up long ago, with a natural arch on its shore and rock pillars out on its bed.
 *
 * Nothing like it has been seen on Venus: this is imagination, kept to what could be. Models of the early
 * climate allow water on the surface for a long time; a lake would have left level layered sediment, rings
 * of old shorelines and a cracked crust. Arch and pillars are shaped the way they are on Earth: a hard bed
 * on top sheds the wear, the soft rock under it gives way grain by grain, until the cap has nothing to
 * stand on and falls. Colours after the sandstone of Petra (Jordan), forms after the fairy chimneys of
 * Cappadocia (Turkey). Plan only, no meshes: the relief needs it.
 */
export const LAKE = { x: 80, z: -128, rx: 45, rz: 37 };

/** 0 in the middle, 1 at the last shoreline. */
export function lakeR(x: number, z: number): number {
  const dx = (x - LAKE.x) / LAKE.rx, dz = (z - LAKE.z) / LAKE.rz, d = len(dx, dz);
  if (d > 2) return d;
  // Bays and spits.
  return d + (0.42 * (noise2(x / 23, z / 23, 801) - 0.5) + 0.14 * (noise2(x / 7.5, z / 7.5, 802) - 0.5) + 0.04 * (noise2(x / 2.4, z / 2.4, 803) - 0.5)) * smooth(0.35, 0.9, d);
}

/** The arch: its middle, the direction it spans, half its length. */
export const ARCH = { x: 57, z: -91, ux: 0.86, uz: 0.51, half: 13 };

export interface Pillar { x: number; z: number; /** Radius and height, m. */ R: number; H: number; lx: number; lz: number; slab: boolean; seed: number }
const P = (dx: number, dz: number, R: number, H: number, lx: number, lz: number, slab: boolean, seed: number): Pillar => ({ x: LAKE.x + dx, z: LAKE.z + dz, R, H, lx, lz, slab, seed });
export const PILLARS: Pillar[] = [
  P(1.5, 2.0, 1.45, 12.4, 0.35, -0.2, false, 1), P(-5.2, -1.4, 1.2, 9.1, -0.3, 0.1, false, 2), P(-1.6, -7.2, 1.55, 7.4, 0.1, -0.4, true, 3),
  P(8.8, -3.4, 1.05, 10.2, 0.4, 0.25, false, 4), P(6.4, 9.6, 1.3, 6.3, -0.2, 0.4, true, 5), P(-12.6, 5.8, 1.0, 5.2, 0.2, 0.15, false, 6),
  P(15.8, 4.6, 1.35, 8.1, 0.15, -0.35, false, 7), P(-9.5, -13.0, 0.85, 4.3, -0.15, 0.1, true, 8), P(-3.4, 12.6, 0.95, 4.9, 0.25, 0.2, false, 9),
];

/** Round obstacles (x, z, radius): the pillars and the two feet of the arch. */
export const POSTS: { x: number; z: number; r: number; h: number }[] = [
  ...PILLARS.map((p) => ({ x: p.x, z: p.z, r: p.R * 1.35, h: p.H })),
  ...[-11.6, -9.2, -7.2, 7.0, 9.0, 11.4].map((u) => ({ x: ARCH.x + ARCH.ux * u, z: ARCH.z + ARCH.uz * u, r: 2.2, h: 8 })),
];

/** Debris heaped round the feet, 0..1. */
export function heap(x: number, z: number): number {
  let h = 0;
  for (const p of POSTS) {
    const d = len(x - p.x, z - p.z);
    if (d < p.r + 6) h = Math.max(h, 1 - smooth(p.r * 0.7, p.r + 1.6 + 3 * noise2(x / 2.6, z / 2.6, 811), d));
  }
  return h;
}
/** Share of the sky the pillars and the arch hide from a point of the ground. */
export function lakeShade(x: number, z: number): number {
  let open = 1;
  for (const p of POSTS) {
    const d = len(x - p.x, z - p.z);
    if (d > 26) continue;
    const q = Math.max(d, p.r), t = p.h / Math.max(0.4, q - p.r * 0.6);
    open *= 1 - (Math.asin(Math.min(1, p.r / q)) / Math.PI) * ((t * t) / (1 + t * t));
  }
  const dx = x - ARCH.x, dz = z - ARCH.z, u = dx * ARCH.ux + dz * ARCH.uz, w = dz * ARCH.ux - dx * ARCH.uz;
  open *= 1 - 0.3 * (1 - smooth(5, 9, Math.abs(u))) * (1 - smooth(1, 5.5, Math.abs(w))); // (the span overhead)
  return Math.min(0.75, 1 - open);
}

// ---- Solid shapes, as distance to the surface (negative inside). y counts from the ground at the foot.

const RND = new Float32Array(4096).map((_, i) => hash2(i, 17, 821));
const at = (x: number, y: number, z: number) => RND[(Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & 4095];
/** Smooth value noise in space, -0.5..0.5. */
export function noise3(x: number, y: number, z: number): number {
  const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z), fx = x - i, fy = y - j, fz = z - k;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy), w = fz * fz * (3 - 2 * fz);
  const a = at(i, j, k) * (1 - u) + at(i + 1, j, k) * u, b = at(i, j + 1, k) * (1 - u) + at(i + 1, j + 1, k) * u;
  const c = at(i, j, k + 1) * (1 - u) + at(i + 1, j, k + 1) * u, d = at(i, j + 1, k + 1) * (1 - u) + at(i + 1, j + 1, k + 1) * u;
  return (a * (1 - v) + b * v) * (1 - w) + (c * (1 - v) + d * v) * w - 0.5;
}
/** Of the last point looked at: 0 soft rock, 1 the hard cap. */
export const rock = { cap: 0 };
/** Blocky breaks of the hard bed: angular steps, not swells. */
const blocky = (x: number, y: number, z: number, s: number) => {
  const a = noise3(x / s + 7, y / s, z / s), b = noise3(x / s, y / s + 31, z / s + 11);
  return Math.abs(a) - Math.abs(b) + 0.35 * Math.sign(noise3(x / s / 1.7, y / s / 1.7 + 5, z / s / 1.7)) * Math.min(1, 9 * Math.abs(noise3(x / s / 1.7, y / s / 1.7 + 5, z / s / 1.7)));
};

export function pillarDist(p: Pillar, dx: number, y: number, dz: number): number {
  const Hb = p.H * (p.slab ? 0.87 : 0.7), t = Math.max(0, y) / p.H, s = p.seed * 13.7;
  const x = dx - p.lx * t * t * 1.6 - 0.35 * noise3(s, y / 3.1, 1), z = dz - p.lz * t * t * 1.6 - 0.35 * noise3(s, y / 3.1, 9);
  const d = Math.sqrt(x * x + z * z) + 1e-4;
  // The soft shaft: waisted under the cap, flared at the foot, gullied by what ran and blew down it.
  let r = p.R * (0.98 - 0.2 * smooth(0, Hb, y) + 0.75 * Math.exp(-Math.max(-0.5, y) / (0.95 * p.R)));
  const run = noise3((x / d) * 2.3 + s, y * 0.13, (z / d) * 2.3);
  r += p.R * (0.55 * run - 0.16 * Math.abs(noise3((x / d) * 5 + s, y * 0.2, (z / d) * 5)) + 0.22 * noise3(x * 0.8 + s, y * 0.55, z * 0.8));
  // Beds of slightly different hardness.
  r += 0.17 * noise3(s, y * 1.5 + 0.35 * noise3(x * 0.5, s, z * 0.5), 3) + 0.09 * noise3(x * 2.1, y * 3.4 + s, z * 2.1) + 0.05 * noise3(x * 5, y * 5, z * 5 + s);
  const body = Math.max((d - r) * 0.8, y - Hb - 0.4);
  // The cap.
  let cap: number;
  if (p.slab) {
    const a = 0.09 * Math.sin(s), b = 0.08 * Math.cos(s * 1.7), v = y - (Hb + 0.42 * p.R) - a * x - b * z, c = Math.cos(s), q = Math.sin(s);
    const lu = (c * x + q * z) / (1.75 * p.R), lw = (c * z - q * x) / (1.25 * p.R), lv = v / (0.62 * p.R);
    const m = (Math.abs(lu) ** 3 + Math.abs(lw) ** 3 + Math.abs(lv) ** 3) ** (1 / 3);
    cap = (m - 1 + 0.5 * noise3(x * 0.9 + s, 2, z * 0.9)) * 0.55 * p.R + 0.13 * p.R * blocky(x + s, y * 1.2, z, 1.1) + 0.05 * noise3(x * 4, y * 4, z * 4 + s);
  } else {
    const k = (y - Hb) / (p.H - Hb), rc = k >= 1 ? -(y - p.H) : p.R * 1.02 * (1 - Math.max(0, k)) ** 0.72;
    cap = Math.max((d - rc - p.R * 0.45 * noise3((x / d) * 1.7 + s, y * 0.35, (z / d) * 1.7)) * 0.75, (Hb - 0.12 - y + 0.7 * noise3(x * 0.8, s, z * 0.8)) * 0.8) + 0.2 * blocky(x + s, y, z, 0.8) * p.R * 0.5 + 0.05 * noise3(x * 4, y * 4, z * 4 + s);
  }
  rock.cap = cap < body ? 1 : 0;
  return Math.min(body, cap);
}

/** The arch in its own frame: u along the span, y up, w through it. A fin of rock with a hole worn through. */
export function archDist(u: number, y: number, w0: number): number {
  const w = w0 - 0.9 * Math.sin(u / 7) - 0.7 * noise3(u / 5, 3, y / 9);
  // Outline from the side: highest a little off the middle, one shoulder long, the other broken off.
  const top = 9.7 - 0.013 * (u + 1.5) ** 2 - 5.6 * smooth(7.2, 13.4, u + 1.6 * noise3(3, y / 2, 5)) - 7.6 * smooth(6.6, 14.5, -u + 1.3 * noise3(9, y / 1.7, 5)) + 1.3 * noise3(u / 2.6, 11, w / 3);
  const end = Math.max(u - 12.9, -u - 13.4) + 1.6 * noise3(y / 2.5, w / 2.5, u > 0 ? 3 : 8);
  // The hole, wider at its foot on one side; its roof is a true arch: only that shape carries itself.
  const hu = u + 0.5 + 0.7 * noise3(y / 2.8, 2, w / 3), hy = Math.max(0, y - 1.2 + 0.7 * noise3(u / 2.6, 6, w / 3));
  const hole = (1 - Math.sqrt((hu / (5.1 + 0.5 * noise3(u / 2, y / 2, 4))) ** 2 + (hy / 5.5) ** 2)) * 4.6 - 0.35 * noise3(u * 0.8, y * 0.8, w * 0.8);
  const thick = 1.55 + 0.95 * smooth(4, 9, Math.abs(u + 0.5)) + 1.1 * Math.exp(-Math.max(-1, y) / 1.5);
  // Beds: soft ones recede, hard ones stand out; the wear runs down in flutes; alcoves here and there.
  const bed = 0.62 * noise3(2, y * 0.85 + 0.4 * noise3(u / 4, 1, w / 4), 7) + 0.26 * noise3(5, y * 2.7 + 0.5 * noise3(u / 2.5, 4, w / 2.5), 2);
  const flute = 0.55 * noise3(u * 0.75, y * 0.13, w > 0 ? 3 : 19) - 0.25 * Math.abs(noise3(u * 1.7, y * 0.2, w > 0 ? 13 : 29));
  const small = 0.16 * noise3(u * 1.9, y * 2.2, w * 1.9) + 0.07 * noise3(u * 4.7, y * 4.7, w * 4.7);
  const side = Math.abs(w) - thick - bed - flute;
  // (A level bed, only a little tilted: where the shoulders are worn lower than that, none of it is left.)
  const capAt = 8.25 + 0.035 * u + 0.3 * noise3(u / 3.5, 9, w / 3);
  const soft = Math.max(side, y - capAt - 0.2, (y - top) * 0.75, end, hole) - small;
  // The hard bed on top stands out over the soft rock, broken along its joints; in places it is gone.
  const gone = smooth(0.1, 0.2, noise3(u / 2.7, 21, 4)) * 1.1 + 0.5 * noise3(u / 1.3, 8, w / 1.3);
  const cap = Math.max(Math.abs(w + 0.25) - thick - 0.42 - 0.8 * noise3(u / 1.9, 2, w > 0 ? 5 : 15), capAt - 0.1 - y, y - top + gone, end - 0.35, hole + 0.1) + 0.2 * blocky(u, y * 1.2, w, 1.15) - 0.05 * noise3(u * 4, y * 4, w * 4);
  rock.cap = cap < soft ? 1 : 0;
  return Math.min(soft, cap) * 0.8;
}
