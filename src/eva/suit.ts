import * as THREE from 'three';

/**
 * The cloth of the A7L-B suit as one surface: garment, LEVA hood, PLSS and OPS under their
 * thermal covers, RCU, EV gloves with separate fingers, lunar overshoes. Each part is a
 * signed-distance field (drawn after AS11-40-5903, AS11-40-5874, AS15-88-11866 and
 * AS17-134-20384) turned into a mesh by surface nets, with its skin weights and the cavities
 * of the cloth baked in. Runs in a worker (suitWorker.ts).
 */
export type V3 = readonly [number, number, number];

/** Joints of the rest pose, m: feet at the origin, +z ahead, +x to the left. */
export const J = {
  pelvis: [0, 0.97, 0], spine: [0, 1.09, 0], head: [0, 1.7, 0.02],
  shoulder: [0.245, 1.545, 0], elbow: [0.325, 1.26, -0.005], wrist: [0.365, 0.98, 0.03],
  hip: [0.125, 0.94, 0], knee: [0.145, 0.5, 0.01], ankle: [0.155, 0.1, 0],
} as const;
export const mir = (p: V3): V3 => [-p[0], p[1], p[2]];
/** Centre of the helmet, and of the gold visor in it. */
export const HELMET: V3 = [0, 1.815, 0.02];
export const VISOR = { at: [0, 1.818, 0.038] as V3, r: [0.152, 0.166, 0.166] as V3 };

/** Bones: the body, then ten finger bones of each hand (base and middle of four fingers, thumb). */
export const BONE = { pelvis: 0, spine: 1, head: 2, shoulderL: 3, elbowL: 4, wristL: 5, shoulderR: 6, elbowR: 7, wristR: 8, hipL: 9, kneeL: 10, ankleL: 11, hipR: 12, kneeR: 13, ankleR: 14, fingersL: 15, fingersR: 25 } as const;

/** What a piece of the surface is made of (first component of aSuit). */
export const KIND = { cloth: 0, hood: 1, pack: 2, rcu: 3, glove: 4, boot: 5, sleeve: 6 } as const;

/** Fingers relative to the wrist (left hand; z ahead): base, lengths of the two parts, radius. */
export const FINGERS = [
  { z: 0.041, y: -0.155, a: 0.046, b: 0.036, r: 0.0138 },
  { z: 0.0145, y: -0.161, a: 0.051, b: 0.04, r: 0.0142 },
  { z: -0.012, y: -0.159, a: 0.048, b: 0.038, r: 0.0138 },
  { z: -0.037, y: -0.152, a: 0.039, b: 0.032, r: 0.0128 },
] as const;
/** Thumb: root, direction (x toward the palm side), lengths, radius. */
export const THUMB = { at: [-0.016, -0.085, 0.043] as V3, dir: [-0.343, -0.8, 0.491] as V3, a: 0.046, b: 0.036, r: 0.0152 };

// ------------------------------------------------------------------ noise and shapes
function hash(x: number, y: number, z: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 1440670441);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = Math.imul(h ^ (h >>> 16), 1597334677);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}
function noise(x: number, y: number, z: number): number {
  const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z);
  let u = x - i, v = y - j, w = z - k;
  u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v); w = w * w * (3 - 2 * w);
  const mix = (a: number, b: number, t: number) => a + (b - a) * t;
  const at = (dz: number) => mix(mix(hash(i, j, k + dz), hash(i + 1, j, k + dz), u), mix(hash(i, j + 1, k + dz), hash(i + 1, j + 1, k + dz), u), v);
  return mix(at(0), at(1), w);
}
/** Slack cloth over an air bladder: full round crests between narrow creases; about 0 on average. */
const crease = (x: number, y: number, z: number) => {
  const n = noise(x, y, z) * 2 - 1;
  return Math.sqrt(n * n + 0.008) - 0.34;
};
const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
const step = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
function smin(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}
const smax = (a: number, b: number, k: number) => -smin(-a, -b, k);
/** Distance to a tapered capsule; `bulge` swells its middle. */
function limb(p: V3, a: V3, b: V3, ra: number, rb: number, bulge = 0): number {
  const bx = b[0] - a[0], by = b[1] - a[1], bz = b[2] - a[2];
  const px = p[0] - a[0], py = p[1] - a[1], pz = p[2] - a[2];
  const t = clamp01((px * bx + py * by + pz * bz) / (bx * bx + by * by + bz * bz));
  return Math.hypot(px - bx * t, py - by * t, pz - bz * t) - (ra + (rb - ra) * t + bulge * Math.sin(Math.PI * t));
}
function ellipsoid(p: V3, c: V3, r: V3): number {
  const x = p[0] - c[0], y = p[1] - c[1], z = p[2] - c[2];
  const k = Math.hypot(x / r[0], y / r[1], z / r[2]), g = Math.hypot(x / (r[0] * r[0]), y / (r[1] * r[1]), z / (r[2] * r[2]));
  return g < 1e-6 ? -Math.min(r[0], r[1], r[2]) : (k * (k - 1)) / g;
}
function box(p: V3, c: V3, h: V3, rad: number): number {
  const qx = Math.abs(p[0] - c[0]) - h[0] + rad, qy = Math.abs(p[1] - c[1]) - h[1] + rad, qz = Math.abs(p[2] - c[2]) - h[2] + rad;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0) - rad;
}
function path(p: V3, pts: V3[], r: number): number {
  let d = Infinity;
  for (let i = 1; i < pts.length; i++) d = Math.min(d, limb(p, pts[i - 1], pts[i], r, r));
  return d;
}

// ------------------------------------------------------------------ the parts
/** The left half serves for both (x ≥ 0); the folds are drawn from the true position. */
const left = (p: V3): V3 => (p[0] < 0 ? [-p[0], p[1], p[2]] : p);

function trunk(p: V3): number {
  let d = smin(ellipsoid(p, [0, 1.41, 0.005], [0.212, 0.29, 0.165]), ellipsoid(p, [0, 1.17, 0.014], [0.214, 0.21, 0.172]), 0.1);
  d = smin(d, ellipsoid(p, [0, 1.0, -0.004], [0.238, 0.175, 0.186]), 0.09);
  d = smin(d, box(p, [0, 1.45, -0.075], [0.19, 0.26, 0.08], 0.05), 0.05); // held flat by the PLSS
  d = smin(d, limb(p, [0.19, 1.55, 0], [-0.19, 1.55, 0], 0.108, 0.108), 0.07);
  return smin(d, limb(p, [0, 1.58, 0], [0, 1.7, 0.005], 0.15, 0.135), 0.07);
}
const CUFF: V3 = [0.351, 1.078, 0.018];
function arm(q: V3): number {
  const up = smin(limb(q, J.shoulder, J.elbow, 0.114, 0.097, 0.008), ellipsoid(q, [0.236, 1.55, 0], [0.118, 0.116, 0.118]), 0.05);
  // The forearm is as wide as the upper arm and is only drawn in under the gauntlet.
  return smin(smin(up, limb(q, J.elbow, CUFF, 0.097, 0.087, 0.006), 0.035), limb(q, CUFF, J.wrist, 0.087, 0.06), 0.02);
}
function leg(q: V3): number {
  // The trousers hang straight, as wide at the shin as at the knee (AS16-113-18339: about a
  // quarter of a metre), bag over the knee and are caught only at the overshoe.
  let d = smin(limb(q, [J.hip[0], J.hip[1] + 0.02, -0.004], J.knee, 0.142, 0.117, 0.008), limb(q, J.knee, [0.152, 0.27, -0.008], 0.115, 0.12, 0.006), 0.04);
  d = smin(d, limb(q, [0.152, 0.27, -0.008], [J.ankle[0], 0.19, -0.006], 0.12, 0.092), 0.03);
  d = smin(d, ellipsoid(q, [0.145, 0.545, 0.028], [0.118, 0.085, 0.112]), 0.04);
  // The strap-on pocket on the thigh: a flat bag with a flap.
  const bag = box(q, [0.247, 0.735, 0.03], [0.034, 0.1, 0.078], 0.018);
  return smin(d, bag, 0.012);
}
/** Folds of the slack outer layers, m: across the limbs and aslant, a hand apart and finer. */
function folds(p: V3, limbs: number): number {
  const wx = (noise(p[0] * 8, p[1] * 8, p[2] * 8 + 5) - 0.5) * 0.07, wy = (noise(p[0] * 8 + 9, p[1] * 8, p[2] * 8) - 0.5) * 0.07;
  const x = p[0] + wx, y = p[1] + wy + Math.max(-0.3, Math.min(0.35, p[0] * 3)) * p[2], z = p[2];
  const big = crease(x * 6 + 3, y * 12, z * 6);
  const cross = crease((x * 0.8 + y * 0.6) * 8 + 20, (y * 0.8 - x * 0.6) * 17, z * 8 + 4);
  const fine = crease(x * 13 + 40, y * 31, z * 13 + 9);
  const where = 0.45 + 0.9 * noise(p[0] * 5 + 31, p[1] * 5, p[2] * 5);
  return (big * 0.021 + cross * 0.017) * where * limbs + fine * 0.011 * where * limbs;
}
/**
 * Trunk and trousers. The sleeves are parts of their own, set into the shoulders: in one net
 * with the trunk the cloth under the arms was drawn out between them like a web.
 */
function suit(p: V3): number {
  const t = trunk(p), l = leg(left(p));
  let d = smin(t, l, 0.05);
  if (d > 0.05) return d;
  // The belly sags over the waist; the trousers gather above the boots.
  const on = p[1] < 0.9 ? 1.0 + 0.3 * step(0.45, 0.25, p[1]) : 0.6 + 0.35 * step(1.35, 1.1, p[1]);
  const back = p[2] < -0.08 && p[1] > 1.15 ? 0.25 : 1;
  d -= folds(p, on * back) * (0.4 + 0.6 * back);
  // The thighs touch but are not grown together.
  return p[1] < 0.86 ? smax(d, 0.009 * step(0.86, 0.83, p[1]) - Math.abs(p[0]), 0.008) : d;
}
/** Left sleeve: its round head sits in the shoulder of the trunk. */
function sleeve(p: V3): number {
  const a = arm(p);
  return a > 0.05 ? a : a - folds(p, 1);
}

function hood(p: V3): number {
  let d = ellipsoid(p, HELMET, [0.178, 0.203, 0.19]);
  // A cape of cloth runs from the shell down over the neck ring to the shoulders.
  const s: V3 = [p[0] * 0.93, p[1], (p[2] + 0.005) * 1.06];
  const cape = limb(s, [0, 1.74, 0], [0, 1.625, -0.01], 0.148, 0.172);
  d = smin(d, cape, 0.07);
  d -= (crease(p[0] * 9 + 2, p[1] * 17, p[2] * 9) * 0.014 + crease(p[0] * 20, p[1] * 30, p[2] * 20 + 7) * 0.006) * step(1.73, 1.66, p[1]);
  // The side eyeshades' hinges.
  d = smin(d, ellipsoid(left(p), [0.176, 1.838, 0.045], [0.014, 0.03, 0.034]), 0.01);
  // The opening, its edge rolled.
  const cut = ellipsoid(p, [0, 1.818, 0.215], [0.156, 0.15, 0.165]);
  d = smax(d, -cut, 0.014);
  return smax(d, 1.585 - p[1], 0.02);
}

const PACK_AT: V3 = [0, 1.425, -0.288];
function pack(p: V3): number {
  // Thin covers over hard boxes: nearly flat faces, soft corners, a few pulls from the lacing.
  const puff = crease(p[0] * 7 + 50, p[1] * 7, p[2] * 9) * 0.009 + crease(p[0] * 17, p[1] * 13 + 8, p[2] * 17) * 0.006;
  const plss = box(p, PACK_AT, [0.236, 0.33, 0.125], 0.042) - puff;
  const ops = box(p, [0, 1.862, -0.272], [0.212, 0.093, 0.088], 0.034) - puff;
  let d = Math.min(plss, ops);
  if (p[2] > -0.19) {
    // Harness: over the shoulders to the RCU, round the waist to the front.
    const q = left(p);
    d = Math.min(d, path(q, [[0.15, 1.72, -0.17], [0.155, 1.69, -0.02], [0.14, 1.63, 0.105], [0.105, 1.575, 0.175]], 0.014),
      path(q, [[0.215, 1.14, -0.17], [0.238, 1.15, 0.0], [0.19, 1.19, 0.13], [0.12, 1.24, 0.182]], 0.011));
  }
  return d;
}

const RCU_AT: V3 = [0, 1.505, 0.222];
function rcu(p: V3): number {
  const b = box(p, RCU_AT, [0.138, 0.084, 0.052], 0.016) - crease(p[0] * 14, p[1] * 14 + 3, p[2] * 14) * 0.004;
  // The camera bracket's pad below it, the gauge's hood on top.
  return Math.min(b, box(p, [-0.045, 1.592, 0.215], [0.045, 0.014, 0.036], 0.006), box(p, [0, 1.425, 0.228], [0.05, 0.022, 0.035], 0.008));
}

/** Left hand, from the wrist joint. */
function glove(p: V3): number {
  const w = J.wrist, e = J.elbow, x = p[0] - w[0], y = p[1] - w[1], z = p[2] - w[2], h: V3 = [x, y, z];
  const L = Math.hypot(e[0] - w[0], e[1] - w[1], e[2] - w[2]), up: V3 = [(e[0] - w[0]) / L, (e[1] - w[1]) / L, (e[2] - w[2]) / L];
  const at = (s: number): V3 => [up[0] * s, up[1] * s, up[2] * s];
  // The gauntlet: wide over the sleeve, its hem free; folds across the wrist.
  const s = x * up[0] + y * up[1] + z * up[2];
  let cuff = limb(h, at(-0.03), at(0.135), 0.052, 0.101);
  cuff = smax(cuff, s - 0.125, 0.008) - (crease(x * 22, s * 46, z * 22) * 0.011 + crease(x * 40, s * 50 + 9, z * 40) * 0.004) * step(0.14, 0.05, s);
  cuff = smin(cuff, -0.004 + Math.hypot(Math.hypot(x - up[0] * s, z - up[2] * s, y - up[1] * s) - 0.0965, s - 0.121), 0.006);
  // Palm and back of the hand, the padded knuckles.
  const palm = smin(box(h, [0, -0.113, 0.003], [0.027, 0.052, 0.052], 0.025), ellipsoid(h, [-0.01, -0.095, 0.026], [0.026, 0.038, 0.03]), 0.02);
  let d = smin(cuff, palm, 0.025);
  for (const f of FINGERS) {
    const top: V3 = [0, f.y + 0.02, f.z], mid: V3 = [0, f.y - f.a, f.z], end: V3 = [0, f.y - f.a - f.b + f.r, f.z];
    const fd = Math.min(limb(h, top, mid, f.r + 0.0012, f.r), limb(h, mid, end, f.r + 0.0012, f.r - 0.001));
    // Bellows at the joints of the pressurised finger.
    d = smin(d, fd - 0.001 * Math.sin((y - f.y) * 560) * step(0.02, 0.0, Math.abs(y - f.y + f.a) - 0.008), 0.005);
  }
  const T = THUMB, to = (k: number): V3 => [T.at[0] + T.dir[0] * k, T.at[1] + T.dir[1] * k, T.at[2] + T.dir[2] * k];
  d = smin(d, Math.min(limb(h, to(-0.012), to(T.a), T.r + 0.004, T.r), limb(h, to(T.a), to(T.a + T.b - T.r), T.r + 0.001, T.r - 0.001)), 0.012);
  return d - crease(x * 55, y * 60, z * 55) * 0.0022;
}

/** Left overshoe; the sole's outline is the one the footprints show (Footprints.ts). */
function boot(p: V3): number {
  const x = p[0] - J.ankle[0], y = p[1], z = p[2] - 0.042;
  const hw = 0.069 + 0.009 * step(-0.03, 0.06, z) * step(0.19, 0.1, z) - 0.004 * Math.exp(-(((z + 0.035) / 0.04) ** 2));
  const r = hw - 0.006, ax = Math.abs(x) - 0.006, az = Math.abs(z) - (0.168 - r);
  const plan = Math.hypot(Math.max(ax, 0), Math.max(az, 0)) + Math.min(Math.max(ax, az), 0) - r;
  // Ribs across the sole, showing at its edge.
  const rib = y < 0.016 ? 0.007 * step(0.3, 0.6, Math.abs((((z + 0.168) / 0.336) * 9 - Math.floor(((z + 0.168) / 0.336) * 9)) - 0.5) * 2) : 0;
  const sole = smax(smax(plan, y - 0.03, 0.008), -y + 0.007 - rib, 0.003);
  const foot = smin(limb([x, y * 1.08, z], [0, 0.06, -0.075], [0, 0.052, 0.088], 0.072, 0.066), ellipsoid([x, y, z], [0, 0.085, -0.05], [0.075, 0.09, 0.085]), 0.06);
  const shaft = limb([x, y, p[2]], [0, 0.1, -0.012], [0, 0.222, -0.006], 0.082, 0.094);
  let d = smin(smax(foot, plan + 0.004, 0.02), smax(shaft, y - 0.225, 0.012), 0.045);
  d = smin(d, Math.hypot(Math.hypot(x, p[2] + 0.006) - 0.0925, y - 0.22) - 0.0085, 0.008); // the hem
  d -= (crease(x * 15, y * 40 + 6, z * 15) * 0.011 + crease(x * 30 + 8, y * 44, z * 30) * 0.005) * step(0.045, 0.1, y);
  // The strap over the instep, its tongue on the outside.
  const sx = Math.hypot(y - 0.118 + z * 0.55, 0) - 0.013;
  d = Math.min(d, smax(d - 0.003, sx, 0.004));
  return Math.min(d, sole);
}

// ------------------------------------------------------------------ surface nets
interface Part { pos: number[]; nor: number[]; ao: number[]; idx: number[] }

/** Mesh of f = 0 in the box lo..hi with cells of `h`: naive surface nets, normals from the field. */
function nets(f: (p: V3) => number, lo: V3, hi: V3, h: number): Part {
  const n = [0, 1, 2].map((k) => Math.ceil((hi[k] - lo[k]) / h) + 1), [nx, ny, nz] = n;
  const F = new Float32Array(nx * ny * nz), at = (i: number, j: number, k: number) => i + nx * (j + ny * k);
  const B = 4, far = h * B * 1.6 + 0.02;
  for (let k = 0; k < nz; k += B)
    for (let j = 0; j < ny; j += B)
      for (let i = 0; i < nx; i += B) {
        const c = f([lo[0] + (i + B / 2) * h, lo[1] + (j + B / 2) * h, lo[2] + (k + B / 2) * h]);
        for (let c2 = k; c2 < Math.min(nz, k + B); c2++)
          for (let b = j; b < Math.min(ny, j + B); b++)
            for (let a = i; a < Math.min(nx, i + B); a++)
              F[at(a, b, c2)] = Math.abs(c) > far ? c : f([lo[0] + a * h, lo[1] + b * h, lo[2] + c2 * h]);
      }
  const out: Part = { pos: [], nor: [], ao: [], idx: [] };
  const vert = new Int32Array(nx * ny * nz).fill(-1);
  const E = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  for (let k = 0; k < nz - 1; k++)
    for (let j = 0; j < ny - 1; j++)
      for (let i = 0; i < nx - 1; i++) {
        let mask = 0;
        const v: number[] = [];
        for (let c = 0; c < 8; c++) {
          const d = F[at(i + (c & 1), j + ((c >> 1) & 1), k + (c >> 2))];
          v.push(d);
          if (d < 0) mask |= 1 << c;
        }
        if (mask === 0 || mask === 255) continue;
        let x = 0, y = 0, z = 0, m = 0;
        for (const [a, b] of E) {
          if (v[a] < 0 === v[b] < 0) continue;
          const t = v[a] / (v[a] - v[b]);
          x += (a & 1) + t * ((b & 1) - (a & 1));
          y += ((a >> 1) & 1) + t * (((b >> 1) & 1) - ((a >> 1) & 1));
          z += (a >> 2) + t * ((b >> 2) - (a >> 2));
          m++;
        }
        const p: V3 = [lo[0] + (i + x / m) * h, lo[1] + (j + y / m) * h, lo[2] + (k + z / m) * h], e = h * 0.45;
        const g = [f([p[0] + e, p[1], p[2]]) - f([p[0] - e, p[1], p[2]]), f([p[0], p[1] + e, p[2]]) - f([p[0], p[1] - e, p[2]]), f([p[0], p[1], p[2] + e]) - f([p[0], p[1], p[2] - e])];
        const l = Math.hypot(g[0], g[1], g[2]) || 1, u: V3 = [g[0] / l, g[1] / l, g[2] / l];
        // How open the spot is: in a crease the field rises slower than the way out.
        let open = 0;
        for (const s of [0.012, 0.03, 0.07]) open += clamp01(f([p[0] + u[0] * s, p[1] + u[1] * s, p[2] + u[2] * s]) / s) / 3;
        vert[at(i, j, k)] = out.pos.length / 3;
        out.pos.push(...p);
        out.nor.push(...u);
        out.ao.push(open);
      }
  // A face for every grid edge that crosses the surface.
  const quad = (a: number, b: number, c: number, d: number, flip: boolean) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (flip) out.idx.push(a, c, b, a, d, c);
    else out.idx.push(a, b, c, a, c, d);
  };
  for (let k = 1; k < nz - 1; k++)
    for (let j = 1; j < ny - 1; j++)
      for (let i = 1; i < nx - 1; i++) {
        const s = F[at(i, j, k)] < 0;
        if (s !== F[at(i + 1, j, k)] < 0) quad(vert[at(i, j - 1, k - 1)], vert[at(i, j, k - 1)], vert[at(i, j, k)], vert[at(i, j - 1, k)], !s);
        if (s !== F[at(i, j + 1, k)] < 0) quad(vert[at(i - 1, j, k - 1)], vert[at(i - 1, j, k)], vert[at(i, j, k)], vert[at(i, j, k - 1)], !s);
        if (s !== F[at(i, j, k + 1)] < 0) quad(vert[at(i - 1, j - 1, k)], vert[at(i, j - 1, k)], vert[at(i, j, k)], vert[at(i - 1, j, k)], !s);
      }
  return out;
}

// ------------------------------------------------------------------ skinning
type Weights = [number, number][];
/** Garment: the trunk's two bones and the nearest leg's two; in the crotch both legs pull at it. */
function suitWeights(p: V3): Weights {
  const q = left(p), L = p[0] >= 0, l = step(-0.05, 0.05, trunk(p) - leg(q)) * step(1.02, 0.9, p[1]);
  const spine = step(1.0, 1.2, p[1]), shin = step(0.56, 0.44, p[1]);
  const own = p[1] > 0.7 ? 0.5 + 0.5 * step(0, 0.05 * step(0.82, 0.87, p[1]) + 1e-4, Math.abs(p[0])) : 1;
  const hips: Weights = [[L ? BONE.hipL : BONE.hipR, l * (1 - shin) * own], own < 1 ? [L ? BONE.hipR : BONE.hipL, l * (1 - own)] : [L ? BONE.kneeL : BONE.kneeR, l * shin]];
  return [[BONE.pelvis, (1 - l) * (1 - spine)], [BONE.spine, (1 - l) * spine], ...hips];
}
function sleeveWeights(p: V3, L: boolean): Weights {
  const q = left(p), e = J.elbow, w = J.wrist, d: V3 = [w[0] - e[0], w[1] - e[1], w[2] - e[2]];
  const fore = step(-0.06, 0.06, ((q[0] - e[0]) * d[0] + (q[1] - e[1]) * d[1] + (q[2] - e[2]) * d[2]) / Math.hypot(d[0], d[1], d[2]));
  return [[L ? BONE.shoulderL : BONE.shoulderR, 1 - fore], [L ? BONE.elbowL : BONE.elbowR, fore]];
}
function gloveWeights(p: V3, L: boolean): Weights {
  const q = left(p), x = q[0] - J.wrist[0], y = q[1] - J.wrist[1], z = q[2] - J.wrist[2];
  const wrist = L ? BONE.wristL : BONE.wristR, elbow = L ? BONE.elbowL : BONE.elbowR, first = L ? BONE.fingersL : BONE.fingersR;
  if (y > -0.05) {
    const e = step(-0.045, 0.02, y);
    return [[wrist, 1 - e], [elbow, e]];
  }
  const T = THUMB, k = (x - T.at[0]) * T.dir[0] + (y - T.at[1]) * T.dir[1] + (z - T.at[2]) * T.dir[2];
  const off = Math.hypot(x - T.at[0] - T.dir[0] * k, y - T.at[1] - T.dir[1] * k, z - T.at[2] - T.dir[2] * k);
  if (k > 0.004 && off < T.r + 0.007) {
    const b = step(0.004, 0.022, k), m = step(T.a - 0.008, T.a + 0.008, k);
    return [[wrist, 1 - b], [first + 8, b * (1 - m)], [first + 9, b * m]];
  }
  let f = 0;
  for (let i = 1; i < 4; i++) if (Math.abs(z - FINGERS[i].z) < Math.abs(z - FINGERS[f].z)) f = i;
  const F = FINGERS[f], b = step(F.y + 0.012, F.y - 0.01, y), m = step(F.y - F.a + 0.008, F.y - F.a - 0.008, y);
  return [[wrist, 1 - b], [first + f * 2, b * (1 - m)], [first + f * 2 + 1, b * m]];
}
function bootWeights(p: V3, L: boolean): Weights {
  const s = step(0.1, 0.21, p[1]) * 0.75;
  return [[L ? BONE.ankleL : BONE.ankleR, 1 - s], [L ? BONE.kneeL : BONE.kneeR, s]];
}

export interface SuitArrays { pos: Float32Array; nor: Float32Array; si: Uint16Array; sw: Float32Array; suit: Float32Array; idx: Uint32Array }

/** The whole surface: built once per page. */
export function suitArrays(): SuitArrays {
  const pos: number[] = [], nor: number[] = [], si: number[] = [], sw: number[] = [], kinds: number[] = [], idx: number[] = [];
  const put = (m: Part, kind: number, weigh: (p: V3) => Weights, mirror = false) => {
    const base = pos.length / 3, s = mirror ? -1 : 1;
    for (let i = 0; i < m.ao.length; i++) {
      const p: V3 = [m.pos[i * 3] * s, m.pos[i * 3 + 1], m.pos[i * 3 + 2]];
      pos.push(...p);
      nor.push(m.nor[i * 3] * s, m.nor[i * 3 + 1], m.nor[i * 3 + 2]);
      kinds.push(kind, m.ao[i]);
      const w = weigh(p).filter((v) => v[1] > 1e-4).slice(0, 4), sum = w.reduce((a, v) => a + v[1], 0);
      for (let k = 0; k < 4; k++) {
        si.push(w[k]?.[0] ?? 0);
        sw.push(w[k] ? w[k][1] / sum : 0);
      }
    }
    for (let i = 0; i < m.idx.length; i += 3) idx.push(base + m.idx[i], base + m.idx[i + (mirror ? 2 : 1)], base + m.idx[i + (mirror ? 1 : 2)]);
  };
  const spine = (): Weights => [[BONE.spine, 1]];
  put(nets(suit, [-0.34, 0.06, -0.26], [0.34, 1.76, 0.26], 0.0125), KIND.cloth, suitWeights);
  put(nets(hood, [-0.24, 1.56, -0.24], [0.24, 2.05, 0.25], 0.0092), KIND.hood, spine);
  put(nets(pack, [-0.27, 1.07, -0.44], [0.27, 1.99, 0.22], 0.0135), KIND.pack, spine);
  put(nets(rcu, [-0.17, 1.38, 0.15], [0.17, 1.63, 0.3], 0.009), KIND.rcu, spine);
  const W = J.wrist, hand = nets(glove, [W[0] - 0.135, W[1] - 0.265, W[2] - 0.13], [W[0] + 0.11, W[1] + 0.15, W[2] + 0.13], 0.0052);
  const shoe = nets(boot, [J.ankle[0] - 0.12, -0.016, -0.16], [J.ankle[0] + 0.12, 0.25, 0.24], 0.0068);
  const tube = nets(sleeve, [0.08, 0.88, -0.18], [0.5, 1.72, 0.18], 0.0115);
  for (const m of [false, true]) {
    put(tube, KIND.sleeve, (p) => sleeveWeights(p, !m), m);
    put(hand, KIND.glove, (p) => gloveWeights(p, !m), m);
    put(shoe, KIND.boot, (p) => bootWeights(p, !m), m);
  }
  return { pos: Float32Array.from(pos), nor: Float32Array.from(nor), si: Uint16Array.from(si), sw: Float32Array.from(sw), suit: Float32Array.from(kinds), idx: Uint32Array.from(idx) };
}

export function suitFromArrays(a: SuitArrays): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(a.pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(a.nor, 3));
  g.setAttribute('skinIndex', new THREE.BufferAttribute(a.si, 4));
  g.setAttribute('skinWeight', new THREE.BufferAttribute(a.sw, 4));
  g.setAttribute('aSuit', new THREE.BufferAttribute(a.suit, 2));
  g.setIndex(new THREE.BufferAttribute(a.idx, 1));
  return g;
}
