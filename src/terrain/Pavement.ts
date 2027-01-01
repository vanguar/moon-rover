import { mulberry32 } from './mulberry32';

/**
 * The low pale stones of the Jezero floor: the local bed broken up, worn round by the wind
 * and half drowned in sand ("paver stones", PIA24746, PIA24836; from the air, Ingenuity's
 * frames of the airfield). They lie in loose clusters with clean sand between, and those
 * of a hand's length to half a metre are made here (the larger ones are bodies of their own, Rocks.pave).
 *
 * A tile of heights PAVE_SIZE metres square that repeats without a seam, made the same way
 * every time, so the terrain mesh, the physics and the shader all see the very same stones.
 * Where the bed lies deeper (material map) the sand stands PAVE_BURY higher over them: the
 * low ones vanish and the tall ones show only their crowns.
 *
 * Bytes: height over the sand = (v / 255) * RANGE + MIN, metres.
 */
export const PAVE_N = 2048;
export const PAVE_SIZE = 64;
export const PAVE_MIN = 0;
export const PAVE_RANGE = 0.18;
export const PAVE_BURY = 0.045;
/** Pattern rotation, so the tile does not line up with the world axes. */
const ROT = 0.41;
export const PAVE_COS = Math.cos(ROT);
export const PAVE_SIN = Math.sin(ROT);

export function buildPavement(): Uint8Array {
  const N = PAVE_N, M = N - 1, px = PAVE_SIZE / N;
  const out = new Uint8Array(N * N);
  const rnd = mulberry32(4242);
  const gauss = () => (rnd() + rnd() + rnd() + rnd() - 2) * 0.87;
  // Wander of the outlines: two octaves of noise, 0.5 m and 0.17 m, shared by all the stones.
  const octave = (cells: number) => {
    const g = Float32Array.from({ length: cells * cells }, () => rnd() - 0.5);
    return (x: number, z: number) => {
      const u = (x / PAVE_SIZE) * cells, v = (z / PAVE_SIZE) * cells, i = Math.floor(u), j = Math.floor(v);
      let a = u - i, b = v - j;
      a = a * a * (3 - 2 * a);
      b = b * b * (3 - 2 * b);
      const w = (k: number) => ((k % cells) + cells) % cells;
      const p = g[w(j) * cells + w(i)], q = g[w(j) * cells + w(i + 1)], r = g[w(j + 1) * cells + w(i)], s = g[w(j + 1) * cells + w(i + 1)];
      return p + (q - p) * a + (r - p) * b + (p - q - r + s) * a * b;
    };
  };
  const n1 = octave(128), n2 = octave(377), n3 = octave(71), n4 = octave(831);

  const stone = (cx: number, cz: number, R: number) => {
    const turn = rnd() * Math.PI, cs = Math.cos(turn), sn = Math.sin(turn);
    const long = 1 + 0.9 * rnd() * rnd() + 0.15 * rnd();
    // Old joints cut the outline; the wind has worn their corners round.
    const faces = Array.from({ length: 4 + Math.floor(rnd() * 4) }, () => {
      const a = rnd() * Math.PI * 2;
      return [Math.cos(a), Math.sin(a), 0.5 + 0.45 * rnd()];
    });
    const H = Math.min(0.15, (0.03 + 0.1 * rnd() * rnd() + 0.05 * rnd()) * (0.5 + 0.8 * Math.min(1, R / 0.3)));
    const tiltX = gauss() * 0.5, tiltZ = gauss() * 0.5, flat = 1.5 + 1.2 * rnd();
    // Now and then a joint across the stone stands open.
    const ja = rnd() * Math.PI * 2, jc = Math.cos(ja), js = Math.sin(ja), jd = gauss() * 0.35, joint = R > 0.2 && rnd() < 0.3;
    const reach = R * long * 1.35, n = Math.ceil(reach / px), i0 = Math.round(cx / px), j0 = Math.round(cz / px);
    for (let j = j0 - n; j <= j0 + n; j++)
      for (let i = i0 - n; i <= i0 + n; i++) {
        const X = i * px, Z = j * px;
        const wx = n1(X, Z) * 0.2 + n2(X, Z) * 0.07, wz = n1(X + 17, Z + 31) * 0.2 + n2(X + 23, Z + 5) * 0.07;
        const k = Math.min(1, R / 0.4);
        const dx = X - cx + wx * k, dz = Z - cz + wz * k;
        const u = (dx * cs + dz * sn) / (R * long), v = (-dx * sn + dz * cs) / R;
        let q = Math.hypot(u, v);
        if (q > 1.3) continue;
        // Soft maximum with the joints: rounded corners.
        let e = Math.exp(q * 16);
        for (const f of faces) e += Math.exp(((u * f[0] + v * f[1]) / f[2]) * 16);
        q = Math.log(e) / 16;
        if (q >= 1) continue;
        let h = H * Math.pow(1 - Math.pow(q, flat), 0.75) * (1 + tiltX * u + tiltZ * v) * (1 + 0.55 * n2(X + 9, Z + 9) + 0.4 * n1(X + 40, Z + 3) + 0.5 * n4(X, Z));
        if (joint) {
          const d = Math.abs(u * jc + v * js - jd + n1(X + 7, Z + 50) * 0.35) * R;
          h *= Math.min(1, 0.25 + d / 0.045);
        }
        const b = Math.min(255, Math.round((h / PAVE_RANGE) * 255)), o = (j & M) * N + (i & M);
        if (b > out[o]) out[o] = b;
      }
  };
  // Many small, few large; the clusters strung out along the strike of the bed.
  const size = () => Math.min(0.3, 0.1 * Math.pow(1 - rnd() * 0.985, -1 / 1.9));
  for (let c = 0; c < 520; c++) {
    const x = rnd() * PAVE_SIZE, z = rnd() * PAVE_SIZE;
    const strike = 0.5 + n3(x, z) * 2.4, sx = Math.cos(strike), sz = Math.sin(strike), L = 0.7 + 2.6 * rnd(), W = 0.4 + 0.9 * rnd();
    const count = 4 + Math.floor(26 * rnd() * rnd());
    for (let k = 0; k < count; k++) {
      const a = gauss() * L * 1.6, b = gauss() * W * 1.6;
      stone(x + sx * a - sz * b, z + sz * a + sx * b, size());
    }
  }
  for (let k = 0; k < 900; k++) stone(rnd() * PAVE_SIZE, rnd() * PAVE_SIZE, size() * 0.8);
  return out;
}

/** Bilinear height of the stones over the sand (m) at a world point, the same lookup as the shader. */
export function paveHeight(p: Uint8Array, x: number, z: number): number {
  const u = ((x * PAVE_COS - z * PAVE_SIN) / PAVE_SIZE) * PAVE_N - 0.5;
  const v = ((x * PAVE_SIN + z * PAVE_COS) / PAVE_SIZE) * PAVE_N - 0.5;
  const i = Math.floor(u), j = Math.floor(v);
  const fu = u - i, fv = v - j;
  const N = PAVE_N, m = N - 1;
  const i0 = i & m, i1 = (i + 1) & m, j0 = j & m, j1 = (j + 1) & m;
  const a = p[j0 * N + i0], b = p[j0 * N + i1], c = p[j1 * N + i0], d = p[j1 * N + i1];
  const val = a + (b - a) * fu + (c - a) * fv + (a - b - c + d) * fu * fv;
  return PAVE_MIN + (val / 255) * PAVE_RANGE;
}
