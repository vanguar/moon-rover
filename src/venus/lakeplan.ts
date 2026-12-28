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

/**
 * What the wear has left of a pillar. shape = radii from the foot to the top, in units of R; flat = how much it is
 * drawn out along `turn`; cut = slant of a broken top; cap = what remains of the hard bed on it, 0..1;
 * lie = a piece that has come down, on its side.
 */
export interface Pillar { x: number; z: number; /** Radius and height, m. */ R: number; H: number; lx: number; lz: number; turn: number; flat: number; cut: number; cap: number; lie: boolean; shape: number[]; seed: number }
const P = (dx: number, dz: number, R: number, H: number, lx: number, lz: number, shape: number[], o: Partial<Pillar>, seed: number): Pillar => ({ x: LAKE.x + dx, z: LAKE.z + dz, R, H, lx, lz, turn: seed * 2.4, flat: 0.15, cut: 0.25, cap: 0, lie: false, shape, seed, ...o });
const DOWN = [0.4, 0.95, 1, 0.75, 0.2];
export const PILLARS: Pillar[] = [
  P(1.5, 2.0, 1.45, 10.4, 1.1, -0.5, [1.9, 1.25, 0.98, 0.8, 0.86, 0.66, 0.8, 0.5, 0.2], { cap: 0.35 }, 1), // tall, leaning, the cap all but gone
  P(-6.4, -0.6, 1.5, 5.6, -0.3, 0.2, [1.75, 1.3, 1.02, 1.2, 0.84, 1.08, 0.98, 0.45], { flat: 0.3 }, 2), // slumped, swollen where the beds are harder
  P(-1.0, -8.4, 1.75, 3.3, 0.1, -0.2, [1.75, 1.4, 1.2, 1.12, 1.0], { cut: 0.75 }, 3), // broken off
  P(10.2, -4.4, 1.05, 7.7, 0.9, 0.5, [2.5, 1.5, 1.0, 0.82, 0.6, 0.64, 0.46, 0.38], { cut: 0.3 }, 4), // a thin needle
  P(6.8, 11.3, 1.45, 4.5, -0.2, 0.3, [1.8, 1.35, 1.12, 1.18, 0.95, 0.5], { flat: 0.95, turn: 0.55, cut: 0.35 }, 5), // a fin
  P(-14.8, 5.0, 1.8, 1.9, 0.1, 0.1, [1.7, 1.45, 1.1, 0.55], { flat: 0.4 }, 6), // a mound
  P(17.4, 6.4, 1.25, 7.0, -0.5, -0.4, [2.1, 1.35, 0.95, 0.78, 0.74, 0.86, 0.9], { cap: 1, cut: 0.1 }, 7), // its cap still on
  P(-10.4, -14.6, 1.2, 2.6, -0.4, 0.2, [2.0, 1.3, 0.9, 1.05, 0.7], { cut: 0.6, flat: 0.35 }, 8),
  P(-4.6, 14.4, 1.2, 4.2, 0.6, 0.5, [1.9, 1.15, 1.2, 0.7, 0.85, 0.4], { flat: 0.55 }, 9),
  // Lengths of the third one and of the eighth, and a cap that slid off the fin.
  P(2.7, -9.7, 1.25, 1.55, 0, 0, DOWN, { lie: true, flat: 0.45, turn: 0.4 }, 10), P(5.4, -9.4, 0.85, 1.05, 0, 0, DOWN, { lie: true, flat: 0.25 }, 11),
  P(-8.0, -16.2, 0.8, 0.95, 0, 0, DOWN, { lie: true, flat: 0.5 }, 12), P(9.8, 12.4, 1.1, 0.95, 0, 0, DOWN, { lie: true, flat: 0.3, cap: 1 }, 13),
];

/** Round obstacles (x, z, radius): the pillars and the two feet of the arch. */
export const POSTS: { x: number; z: number; r: number; h: number }[] = [
  ...PILLARS.map((p) => ({ x: p.x, z: p.z, r: p.R * (p.lie ? 1 : 1.35), h: p.H })),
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
/** Of the last point looked at: 0 soft rock .. 1 the hard cap. */
export const rock = { cap: 0 };
/** Blocky breaks of the hard bed: angular steps, not swells. */
const blocky = (x: number, y: number, z: number, s: number) => {
  const a = noise3(x / s + 7, y / s, z / s), b = noise3(x / s, y / s + 31, z / s + 11);
  return Math.abs(a) - Math.abs(b) + 0.35 * Math.sign(noise3(x / s / 1.7, y / s / 1.7 + 5, z / s / 1.7)) * Math.min(1, 9 * Math.abs(noise3(x / s / 1.7, y / s / 1.7 + 5, z / s / 1.7)));
};

/** Smooth union: no crease where two shapes meet. */
const melt = (a: number, b: number, k: number) => {
  const h = Math.max(0, k - Math.abs(a - b)) / k;
  return Math.min(a, b) - h * h * k * 0.25;
};

/** Every one different, none of them turned on a lathe: outline, lean and wear come from the plan and the noise. */
export function pillarDist(p: Pillar, dx: number, y: number, dz: number): number {
  const s = p.seed * 13.7, t = Math.max(0, y) / p.H, R = p.R, up = p.lie ? 1 : smooth(-0.2, 1.3, y); // (up: 0 at the foot, bedded firmly in the ground)
  // The rock itself is warped: hollows and bulges, and an axis that wanders.
  const x0 = dx - p.lx * t * t + (p.lie ? 0 : 1.1 * noise3(s, y / 2.7, 1)) + (0.3 + 0.45 * up) * noise3(dx / 1.9 + s, y / 1.7, dz / 1.9), z0 = dz - p.lz * t * t + (p.lie ? 0 : 1.1 * noise3(s, y / 2.7, 9)) + (0.3 + 0.45 * up) * noise3(dx / 1.9, y / 1.7 + s, dz / 1.9);
  const c = Math.cos(p.turn), q = Math.sin(p.turn), x = (c * x0 + q * z0) / (1 + p.flat), z = (c * z0 - q * x0) * (1 + 0.45 * p.flat);
  const d = Math.sqrt(x * x + z * z) + 1e-4;
  // The top is broken on a slant and rounded off since.
  const top = p.H + p.cut * (c * x0 - q * z0) + (p.lie ? 0.35 : 1.0) * noise3(dx / 1.2 + s, 3, dz / 1.2) - 0.35 * R * Math.min(1.6, d / R) ** 2;
  const f = Math.min(0.9999, Math.max(0, y / p.H)) * (p.shape.length - 1), k = Math.floor(f), g = f - k, e = g * g * (3 - 2 * g);
  let r = R * (p.shape[k] * (1 - e) + p.shape[k + 1] * e);
  // Gullies down the sides, on some sides only.
  const run = noise3((x / d) * 1.6 + s, y * 0.17, (z / d) * 1.6);
  r += R * (0.42 * run - 0.2 * Math.max(0, 0.16 - Math.abs(noise3((x / d) * 2.6 + s, y * 0.25, (z / d) * 2.6))) * 6 * Math.max(0, run + 0.2));
  // Beds: the soft ones have receded, the edges between them are long gone.
  const lie = y + 0.12 * dx - 0.07 * dz + 0.5 * noise3(x0 * 0.5, s, z0 * 0.5);
  r += up * (0.44 * noise3(s, lie * 1.15, 3) + 0.24 * noise3(s, lie * 2.9, x0 * 0.4) + 0.05 * blocky(x0 + s, y * 1.3, z0, 0.9));
  if (!p.lie) r += 0.4 * Math.exp(-Math.max(-0.3, y) / 0.34); // rubble and sand washed against the foot
  // Hollows eaten into the lee side, and the sand's notch near the ground.
  r -= 0.55 * up * smooth(0.12, 0.4, noise3(x0 * 0.95 + s, y * 1.15, z0 * 0.95 + 5)) + (p.lie ? 0 : 0.2 * R * Math.exp(-(((y - 0.95) / 0.4) ** 2)) * smooth(-0.1, 0.25, noise3((x / d) * 0.9 + s, 0, (z / d) * 0.9)));
  r += 0.2 * noise3(x0 * 2.3, y * 3.0 + s, z0 * 2.3) + 0.1 * noise3(x0 * 5.5, y * 5.5, z0 * 5.5 + s);
  const body = Math.max((d - r) * 0.62, (y - top) * 0.75);
  if (p.lie || p.cap <= 0) {
    rock.cap = p.cap;
    return body;
  }
  // What remains of the hard bed: a lump, off the middle, worn round, bitten away on one side.
  const m = 1.35 * R * p.cap ** 0.4, v = (y - p.H - 0.1 * R - 0.2 * x0 + 0.12 * z0) / (0.62 * R * p.cap ** 0.5), ox = x0 - 0.3 * R, oz = z0 + 0.2 * R;
  const w = Math.sqrt((ox / m) ** 2 + (oz / (m * 0.8)) ** 2 + v * v);
  const cap = (w - 1 + 0.8 * noise3(x0 * 0.8 + s, y * 0.7, z0 * 0.8) + 0.25 * noise3(x0 * 2.2, y * 2.6 + s, z0 * 2.2)) * 0.45 * R + 0.06 * noise3(x0 * 5, y * 5, z0 * 5 + s);
  rock.cap = smooth(-0.35, 0.35, body - cap);
  return melt(body, cap, 0.5);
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
