import { len, noise2, smooth } from './noise';

/**
 * A dry river that once ran into the lake: its mouth, a stretch of canyon to walk through, and the valley winding
 * away to the horizon, cut into land that rises toward its source.
 *
 * Imagined. What Venus does have is channels thousands of kilometres long (Baltis Vallis, ~6800 km), thought to be the
 * work of lava. Forms after limestone gorges in dry country (the Todgha in Morocco): a flat floor of gravel that meets
 * the walls at a corner, walls split by upright joints into towers, boulders rounded by floods, caves dissolved right
 * through the spurs. Plan only, no meshes: the relief needs it.
 */
type P = [number, number, number];
// x, z, half the width of the floor. From the lake up the river.
const COURSE: P[] = [
  [52, -130, 21], [36, -131, 17], [18, -134, 14.5], [-4, -141, 11.5], [-24, -150, 9.5], [-44, -158, 8.6], [-62, -157, 8.2], [-73, -146, 7.6], [-76, -133, 7.4], [-86, -123, 7.8], [-100, -123, 7.6],
  [-109, -134, 7.6], [-115, -149, 8.4], [-129, -159, 9.4], [-147, -156, 8.8], [-163, -144, 8.6], [-180, -137, 9.4], [-199, -143, 11], [-222, -160, 15], [-262, -172, 22],
];
/** Passages through the rock: axis with half width and height of the vault, ends in the open. `kind` 0 tall cleft in limestone, 1 lava tube, 2 dripstone hall, 3 gypsum maze. */
export interface Cave { line: P[]; high: number; kind: number; hole?: [number, number, number]; end?: number; seed: number }
export const CAVES: Cave[] = [
  // Across the neck of the loop: the water once took the short way.
  { line: [[-70, -141, 3.6], [-79, -141.5, 3.3], [-86, -138.5, 2.9], [-94, -140, 3.1], [-101, -143, 2.9], [-108, -141, 3.3], [-116, -142, 3.6]], high: 6.4, kind: 0, seed: 3 },
  // From the canyon up to the plain, with a place where the roof has come down.
  { line: [[-32, -147, 3.6], [-35, -140, 2.9], [-31, -133, 2.7], [-33, -126, 3.3], [-41, -119, 3.4], [-44, -111, 2.8], [-40, -103, 2.9], [-43, -95, 3.1], [-40, -86, 3.3], [-37, -78, 4.6], [-34, -70, 7]], high: 3.6, kind: 1, hole: [-37.6, -122, 2.1], seed: 11 },
  // Behind the south wall and out again.
  { line: [[-34, -157, 4.2], [-36.5, -166, 3.8], [-40, -175, 3.3], [-49, -181, 4.4], [-59, -181.5, 4.8], [-68, -176, 3.4], [-70, -167, 3.6], [-68, -158, 4.2]], high: 4.3, kind: 2, seed: 23 },
  // A maze: passages that follow two sets of cracks, as in the gypsum of Podolia (Optymistychna). Two mouths in the canyon, one on the plain.
  ...([
    [[-140, -155, 4], [-142, -146, 3.3], [-141, -139, 3.1], [-139, -130, 3.1], [-142, -119, 3.1], [-138, -108, 3.1], [-141, -97, 3.3], [-139, -87, 4.6], [-138, -78, 7]],
    [[-141, -140, 3.1], [-135, -140.5, 3], [-129, -139, 3.1], [-121, -140.5, 3.2], [-112, -141.5, 4]],
    [[-139, -130, 3.1], [-133, -128.5, 3], [-127, -129, 3.1], [-128, -134, 3], [-129, -139, 3.1]],
    [[-139, -130, 3.1], [-146, -132, 3], [-152, -131.5, 3.1], [-154, -121, 3.1], [-148, -118.5, 3], [-142, -119, 3.1]],
    [[-127, -129, 3.1], [-125, -119, 3], [-133, -117.5, 3], [-142, -119, 3.1]],
    [[-152, -131.5, 3.1], [-158, -129.5, 3.1], [-164, -126.5, 4.3], [-165, -125.5, 4.3]],
  ] as P[][]).map((line) => ({ line, high: 4.2, kind: 3, seed: 37 })),
];
/** The blind chamber at the end of the maze. */
export const CHAMBER: [number, number] = [-164, -126.5];
/** Where daylight comes into the maze. */
const MOUTHS = [[-141, -148], [-117, -141], [-141, -98]];

interface Dot { x: number; z: number; w: number; s: number }
/** Points along a course every `step` metres (Catmull-Rom). */
function trace(p: P[], step: number, s0 = 0): Dot[] {
  const out: Dot[] = [];
  let s = s0;
  for (let i = 0; i < p.length - 1; i++) {
    const a = p[Math.max(0, i - 1)], b = p[i], c = p[i + 1], d = p[Math.min(p.length - 1, i + 2)], l = len(c[0] - b[0], c[1] - b[1]), n = Math.max(1, Math.round(l / step));
    for (let k = 0; k < n; k++) {
      const t = k / n, f = (q: 0 | 1 | 2) => 0.5 * (2 * b[q] + (c[q] - a[q]) * t + (2 * a[q] - 5 * b[q] + 4 * c[q] - d[q]) * t * t + (3 * b[q] - a[q] - 3 * c[q] + d[q]) * t * t * t);
      out.push({ x: f(0), z: f(1), w: f(2), s: s + l * t });
    }
    s += l;
  }
  return out;
}
const NEAR = trace(COURSE, 2);
/** Beyond the detailed relief: on toward the source, bend after bend, for as far as the map goes. */
const FAR: Dot[] = [];
{
  let [x, z] = COURSE[COURSE.length - 1], s = NEAR[NEAR.length - 1].s;
  for (let k = 0; x > -8300; k++) {
    const t = Math.min(1, k / 14), a = Math.PI * 0.98 + Math.min(1, k / 3) * (1.1 * Math.sin(k / 4.1 + 0.3) + 0.6 * Math.sin(k / 1.9 + 1) + 1.1 * (noise2(k / 3, 3, 901) - 0.5));
    FAR.push({ x, z, w: 22 + 34 * t + 16 * (noise2(k / 4, 1, 902) - 0.5) * t, s });
    x += 45 * Math.cos(a);
    z += 45 * Math.sin(a) + 2.5 * t;
    s += 45;
  }
}

/** Distance to the banks (negative on the floor) and way up the river, drawn into a grid segment by segment. */
class Chart {
  readonly d: Float32Array;
  readonly s: Float32Array;
  constructor(readonly x0: number, readonly z0: number, readonly cell: number, readonly nx: number, readonly nz: number, dots: Dot[], reach: number) {
    this.d = new Float32Array(nx * nz).fill(1e3);
    this.s = new Float32Array(nx * nz);
    for (let k = 0; k < dots.length - 1; k++) {
      const a = dots[k], b = dots[k + 1], dx = b.x - a.x, dz = b.z - a.z, q = dx * dx + dz * dz || 1;
      const lo = (v: number, o: number) => Math.max(0, Math.floor((v - reach - o) / cell)), hi = (v: number, o: number, n: number) => Math.min(n - 1, Math.ceil((v + reach - o) / cell));
      for (let j = lo(Math.min(a.z, b.z), z0); j <= hi(Math.max(a.z, b.z), z0, nz); j++)
        for (let i = lo(Math.min(a.x, b.x), x0); i <= hi(Math.max(a.x, b.x), x0, nx); i++) {
          const x = x0 + i * cell - a.x, z = z0 + j * cell - a.z, t = Math.min(1, Math.max(0, (x * dx + z * dz) / q)), d = len(x - dx * t, z - dz * t) - a.w - (b.w - a.w) * t, o = j * nx + i;
          if (d < this.d[o]) {
            this.d[o] = d;
            this.s[o] = a.s + (b.s - a.s) * t;
          }
        }
    }
  }
}
/** Bilinear look into a grid; `out` beyond it. */
function look(m: Float32Array, c: { x0: number; z0: number; cell: number; nx: number; nz: number }, x: number, z: number, out: number): number {
  const u = (x - c.x0) / c.cell, v = (z - c.z0) / c.cell, i = Math.floor(u), j = Math.floor(v);
  if (i < 0 || j < 0 || i >= c.nx - 1 || j >= c.nz - 1) return out;
  const f = u - i, g = v - j, k = j * c.nx + i;
  return (m[k] * (1 - f) + m[k + 1] * f) * (1 - g) + (m[k + c.nx] * (1 - f) + m[k + c.nx + 1] * f) * g;
}
export const AREA = { x0: -256, z0: -256, cell: 1, nx: 330, nz: 200 };
const chart = new Chart(AREA.x0, AREA.z0, AREA.cell, AREA.nx, AREA.nz, [...NEAR, ...FAR.slice(0, 6)], 110);
// Broken banks: bays and noses of every size.
for (let j = 0, k = 0; j < AREA.nz; j++)
  for (let i = 0; i < AREA.nx; i++, k++) {
    const x = AREA.x0 + i, z = AREA.z0 + j;
    if (chart.d[k] < 1e3) chart.d[k] += 5 * (noise2(x / 13, z / 13, 911) - 0.5) + 2.6 * (noise2(x / 5, z / 5, 912) - 0.5);
  }
const caveD = new Float32Array(AREA.nx * AREA.nz).fill(1e3), caveS = new Float32Array(AREA.nx * AREA.nz), caveN = new Uint8Array(AREA.nx * AREA.nz);
/** Points of each passage. */
export const LINES = CAVES.map((c) => trace(c.line, 1));
LINES.forEach((l, n) => {
  const c = new Chart(AREA.x0, AREA.z0, 1, AREA.nx, AREA.nz, l, 14);
  c.d.forEach((d, k) => {
    if (d >= caveD[k]) return;
    caveD[k] = d;
    caveS[k] = c.s[k] / l[l.length - 1].s;
    caveN[k] = n;
  });
});

/** Distance to the river's bank: negative on its floor, 1e3 far away. */
export const riverD = (x: number, z: number): number => look(chart.d, AREA, x, z, 1e3);
/** Distance to the side of the nearest passage, in plan. */
export const caveDist = (x: number, z: number): number => look(caveD, AREA, x, z, 1e3);
export const caveOf = (x: number, z: number): { n: number; t: number } => {
  const k = Math.round(Math.min(AREA.nz - 1, Math.max(0, z - AREA.z0))) * AREA.nx + Math.round(Math.min(AREA.nx - 1, Math.max(0, x - AREA.x0)));
  return { n: caveN[k], t: caveS[k] };
};
/** Distance into the rock from the nearest open space, in plan. */
export const rockD = (x: number, z: number): number => Math.min(riverD(x, z), caveDist(x, z));

/** Floor and top of the rock as the relief was made of them (filled by Ground). */
const floorG = new Float32Array(AREA.nx * AREA.nz), topG = new Float32Array(AREA.nx * AREA.nz);
export const floorAt = (x: number, z: number): number => look(floorG, AREA, x, z, 0);
export const topAt = (x: number, z: number): number => look(topG, AREA, x, z, -1e3);
/** Where the relief map climbs from the floor to the top, out of sight inside the rock. */
export const RISE = [3.0, 4.6];

const START = 34; // (way up the river where the banks begin to stand out of the lake's shore)
/** Height of the floor above the lake's bed, and of the walls above the floor. */
const slope = (s: number) => 0.011 * Math.max(0, s - START);
const wallHeight = (s: number) => 5.2 * smooth(START - 10, START + 34, s) + 5.8 * smooth(START + 24, START + 84, s) + 2.6 * smooth(150, 290, s);

/** The relief with the river cut into it: h = the ground before it, bed = level of the lake's bed. */
export function carve(x: number, z: number, h: number, bed: number): number {
  const i = Math.floor(x - AREA.x0), j = Math.floor(z - AREA.z0);
  if (i < 0 || j < 0 || i >= AREA.nx - 1 || j >= AREA.nz - 1) return h;
  const d = riverD(x, z);
  if (d > 100) return h;
  const s = look(chart.s, AREA, x, z, 0), c = caveDist(x, z), W = wallHeight(s);
  const river = bed + slope(s) + 0.5 * (noise2(x / 9, z / 6, 921) - 0.5) * smooth(START, START + 40, s) + 0.55 * smooth(-3.4, 0.3, d) * smooth(0.3, 0.7, noise2(x / 6, z / 6, 922)) - 0.35 * smooth(-3, -6.5, d);
  // The land the river comes from stands higher; to the plain in the north it falls off, to the south it goes on.
  const south = smooth(-20, 20, -150 - z + 0.04 * x), fall = (1 - smooth(19, 64 + 60 * south, d + 16 * (noise2(x / 24, z / 24, 923) - 0.5))) * smooth(-58, -68 + 6 * noise2(x / 9, 3, 927), z); // (nothing left of it where this map ends)
  const top = h + fall * Math.max(0, river + W * (0.86 + 0.42 * (noise2(x / 21, z / 21, 924) - 0.5)) + 0.9 * (noise2(x / 7, z / 7, 925) - 0.5) * smooth(3, 8, W) - h);
  let floor = river;
  if (c < 7) {
    // The floor of a passage leads from the canyon's to wherever it comes out.
    const { n, t } = caveOf(x, z), end = CAVES[n].kind === 3 ? ENDS.maze : n === 1 ? ENDS.tube : null;
    const way = end === null ? river : river + (end - river) * (n === 1 ? smooth(0.12, 0.95, t) : smooth(-124, -92, z));
    floor = river + (way - river) * smooth(-2.5, 1.5, d);
    floor += 0.5 * (noise2(x / 3.1, z / 3.1, 926) - 0.5) * smooth(-1, 3, d);
  }
  const tall = Math.max(0, top - floor), k = smooth(1.3, 3.2, tall), D = Math.min(d, c), lo = -2 + (RISE[0] + 2) * k, hi = 3.6 + (RISE[1] - 3.6) * k;
  if (Number.isInteger(x) && Number.isInteger(z)) {
    floorG[j * AREA.nx + i] = floor;
    topG[j * AREA.nx + i] = top;
  }
  if (h < floor && W < 1) return h;
  return floor + (top - floor) * smooth(lo, hi, D);
}
/** Levels where passages come out on the plain (set before the relief is made). */
export const ENDS = { tube: 0, maze: 0 };

/** The same river in the coarse map, wider and deeper: land raised on both sides, a valley with steep flanks through it. */
export function farRiver(x0: number, z0: number, cell: number, n: number): (k: number, h: number, bed: number) => number {
  const c = new Chart(x0, z0, cell, n, n, [...NEAR, ...FAR], 620);
  return (k, h, bed) => {
    const d = c.d[k];
    if (d > 600) return h;
    const x = x0 + (k % n) * cell, z = z0 + Math.floor(k / n) * cell, s = c.s[k], far = smooth(230, 620, s);
    const floor = bed + slope(Math.min(s, 400)) + 0.0035 * Math.max(0, s - 400) + far * 5 * (noise2(x / 55, z / 55, 935) - 0.4), W = wallHeight(s) + 34 * far * (0.7 + 0.6 * noise2(x / 300, z / 300, 931));
    const fall = 1 - smooth(20 + 60 * far, 90 + 480 * far, d + 60 * far * (noise2(x / 120, z / 120, 932) - 0.5));
    const top = Math.max(h, h + fall * (floor + W - h)), q = d + (44 * (noise2(x / 75, z / 75, 933) - 0.5) + 22 * (noise2(x / 34, z / 34, 934) - 0.5) - 4) * far;
    return Math.min(top, floor + (top - floor) * smooth(-6 * far, 4.6 + 26 * far, q));
  };
}

/** How much of the sky the walls hide from a point of the floor, and the rock over a passage. */
export function riverShade(x: number, z: number): number {
  const d = riverD(x, z), c = caveDist(x, z);
  if (d > 1.5 && c > 1.5) return 0;
  let open = 0;
  const here = floorAt(x, z);
  if (d < 1.5 && d > -60)
    for (let a = 0; a < 12; a++) {
      const u = Math.cos(a * 0.5236 + 0.2), v = Math.sin(a * 0.5236 + 0.2);
      let t = 0;
      for (const r of [1.5, 2.5, 4, 6.5, 10, 15, 22]) if (rockD(x + u * r, z + v * r) > 0.4) t = Math.max(t, (topAt(x + u * r, z + v * r) - here) / r);
      open += 1 / (1 + t * t) / 12;
    }
  if (d > -1.5 && c < 1.5) open = Math.max(open * (1 - smooth(-1.5, 1.5, d)), caveLight(x, z));
  return Math.min(0.97, 1 - open);
}
/** Daylight that finds its way into a passage: from its ends and from a hole in the roof. */
export function caveLight(x: number, z: number): number {
  const { n, t } = caveOf(x, z), c = CAVES[n], l = LINES[n][LINES[n].length - 1].s;
  let e = Math.max(0, Math.min(t, 1 - t) * l - 4.5);
  if (c.kind === 3) e = Math.max(0, Math.min(...MOUTHS.map(([a, b]) => len(x - a, z - b))) * 1.1 - 2);
  // (The roof ends where it meets the slope of the land.)
  if (topAt(x, z) - floorAt(x, z) < c.high + 0.6) return 0.75;
  if (c.hole) e = Math.min(e, Math.max(0, len(x - c.hole[0], z - c.hole[1]) - 1) * 1.15 + 1.5);
  return 0.62 * Math.exp(-e / 4.2);
}
/** Direction toward the open (unit). */
export function riverOut(x: number, z: number): [number, number] {
  const e = 0.8, a = rockD(x - e, z) - rockD(x + e, z), b = rockD(x, z - e) - rockD(x, z + e), l = len(a, b) || 1;
  return [a / l, b / l];
}
/** Boulders the floods have left: x, z, half length, half height, turn. */
export const BOULDERS: [number, number, number, number, number][] = [[-13, -140, 2.1, 1.35, 0.4], [-16.5, -143.5, 1.2, 0.8, 1.9], [-50, -160.5, 1.7, 1.25, 2.6], [-78, -128, 1.5, 1.0, 1.1], [-92, -119.5, 2.0, 1.5, 0.2], [-122, -147.5, 1.4, 0.9, 2.2], [-133, -163, 2.4, 1.6, 0.9], [-158, -148, 1.5, 1.2, 1.6], [15, -128, 1.6, 1.0, 0.7]];
