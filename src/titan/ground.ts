import * as THREE from 'three';
import { erode } from './erode';
import { HILL, highland, spot, type Spot } from './plan';
import { len, noise2, smooth } from '../venus/noise';
import { shared } from './shaders';

/** Two maps of the same relief: 512 m at 0.5 m, and 8 km at 16 m around it. */
export const NEAR_N = 1024, NEAR_CELL = 0.5, FAR_N = 512, FAR_CELL = 16;

export class Ground {
  private near = new Float32Array(NEAR_N * NEAR_N);
  private far = new Float32Array(FAR_N * FAR_N);
  private kinds = new Uint8Array(NEAR_N * NEAR_N * 4);

  constructor() {
    const far = this.far, o: Spot = { h: 0, bed: 0, dune: 0, ice: 0 };
    const farKinds = new Uint8Array(FAR_N * FAR_N * 4);
    const fill = (d: Float32Array, kinds: Uint8Array, n: number, cell: number, fine: boolean) => {
      for (let j = 0, k = 0; j < n; j++)
        for (let i = 0; i < n; i++, k++) {
          spot((i - n / 2) * cell, (j - n / 2) * cell, fine, o);
          d[k] = o.h;
          kinds[k * 4] = o.bed * 255;
          kinds[k * 4 + 1] = o.dune * 255;
          kinds[k * 4 + 2] = o.ice * 255;
        }
    };
    const open = (d: Float32Array, kinds: Uint8Array, n: number, cell: number, r: number) => {
      // How much of the sky a hollow sees: the height against the mean around it.
      for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++) {
          let s = 0, wide = 0;
          for (const [a, b] of [[r, 0], [-r, 0], [0, r], [0, -r], [r, r], [-r, r], [r, -r], [-r, -r]]) s += d[Math.min(n - 1, Math.max(0, j + b)) * n + Math.min(n - 1, Math.max(0, i + a))];
          for (const [a, b] of [[r, 0], [-r, 0], [0, r], [0, -r], [r, r], [-r, r], [r, -r], [-r, -r]]) wide += d[Math.min(n - 1, Math.max(0, j + b * 5)) * n + Math.min(n - 1, Math.max(0, i + a * 5))];
          const o = d[j * n + i];
          kinds[(j * n + i) * 4 + 3] = 255 * Math.max(0.22, Math.min(1, 0.94 - (0.75 * (s / 8 - o)) / (r * cell) - (0.9 * Math.max(0, wide / 8 - o)) / (r * 5 * cell)));
        }
    };
    fill(this.near, this.kinds, NEAR_N, NEAR_CELL, true);
    fill(far, farKinds, FAR_N, FAR_CELL, false);
    this.carveHills();
    carveHighland(far, farKinds);
    open(this.near, this.kinds, NEAR_N, NEAR_CELL, 5);
    open(far, farKinds, FAR_N, FAR_CELL, 2);
    const heights = (d: Float32Array, n: number) => {
      const t = new THREE.DataTexture(d as Float32Array<ArrayBuffer>, n, n, THREE.RedFormat, THREE.FloatType);
      t.needsUpdate = true;
      return t;
    };
    // Slopes apart from the heights: half floats, which every phone can blend.
    const slopes = (d: Float32Array, n: number, cell: number) => {
      const s = new Uint16Array(n * n * 2), half = THREE.DataUtils.toHalfFloat;
      for (let j = 0, k = 0; j < n; j++)
        for (let i = 0; i < n; i++, k += 2) {
          const at = (a: number, b: number) => d[Math.min(n - 1, Math.max(0, b)) * n + Math.min(n - 1, Math.max(0, a))];
          s[k] = half((at(i + 1, j) - at(i - 1, j)) / (2 * cell));
          s[k + 1] = half((at(i, j + 1) - at(i, j - 1)) / (2 * cell));
        }
      const t = new THREE.DataTexture(s, n, n, THREE.RGFormat, THREE.HalfFloatType);
      t.minFilter = t.magFilter = THREE.LinearFilter;
      t.needsUpdate = true;
      return t;
    };
    const kindTex = (d: Uint8Array, n: number) => {
      const t = new THREE.DataTexture(d as Uint8Array<ArrayBuffer>, n, n);
      t.minFilter = t.magFilter = THREE.LinearFilter;
      t.needsUpdate = true;
      return t;
    };
    shared.uNear.value = heights(this.near, NEAR_N);
    shared.uFar.value = heights(far, FAR_N);
    shared.uNearS.value = slopes(this.near, NEAR_N, NEAR_CELL);
    shared.uFarS.value = slopes(far, FAR_N, FAR_CELL);
    shared.uNearK.value = kindTex(this.kinds, NEAR_N);
    shared.uFarK.value = kindTex(farKinds, FAR_N);
  }

  /** The hills in reach: rain has cut gullies into them. Worked out at 1 m, laid over the finer map. */
  private carveHills(): void {
    const { near, kinds } = this, none = (n: number) => new Float32Array(n * n);
    /** The hills' heights and how soft they are, n x n points. */
    const field = (n: number) => {
      const h = none(n), soft = none(n), c = NEAR_N / n;
      for (let j = 0, i = 0; j < n; j++)
        for (let x = 0; x < n; x++, i++) {
          const o = (j * NEAR_N + x) * c, wx = ((x - n / 2) * c) / 2, wz = ((j - n / 2) * c) / 2, rim = Math.max(Math.abs(wx), Math.abs(wz));
          h[i] = near[o];
          soft[i] = smooth(0.06, 0.4, kinds[o * 4 + 2] / 255) * (1 - smooth(222, 246, rim)) * (0.03 + 0.97 * smooth(7, 34, len(wx - HILL.x, wz - HILL.z))) * (0.25 + 1.5 * noise2(wx / 37, wz / 37, 371));
        }
      return { h, soft };
    };
    // (Uneven before the rains, or every gully would run straight down.) Ravines at 2 m first, then runnels at 1 m.
    const m = NEAR_N / 4, a = field(m);
    for (let i = 0; i < m * m; i++) {
      const wx = ((i % m) - m / 2) * 2, wz = (((i / m) | 0) - m / 2) * 2;
      a.h[i] += Math.min(1, a.soft[i]) * (15 * (noise2(wx / 47, wz / 47, 370) - 0.5) + 9 * (noise2(wx / 21, wz / 21, 372) - 0.5) + 3 * (noise2(wx / 9, wz / 9, 373) - 0.5));
    }
    const from = field(m).h;
    erode(a.h, a.soft, none(m), m, 2, { steps: 30, cut: 0.075, grow: 0.5, talus: 0.78 });
    const n = NEAR_N / 2, N = n * n, { h, soft } = field(n), was = h.slice();
    for (let i = 0; i < N; i++) {
      if (soft[i] <= 0) continue;
      const fx = Math.min(m - 1.001, (i % n) / 2), fz = Math.min(m - 1.001, ((i / n) | 0) / 2), x = fx | 0, z = fz | 0, u = fx - x, v = fz - z, q = z * m + x, at = (k: number) => a.h[k] - from[k];
      h[i] += (at(q) * (1 - u) + at(q + 1) * u) * (1 - v) + (at(q + m) * (1 - u) + at(q + m + 1) * u) * v + Math.min(1, soft[i]) * (1.3 * (noise2((i % n) / 5.3, ((i / n) | 0) / 5.3, 374) - 0.5) + 0.4 * (noise2((i % n) / 2.1, ((i / n) | 0) / 2.1, 376) - 0.5));
    }
    const area = erode(h, soft, none(n), n, 1, { steps: 9, cut: 0.05, grow: 0.5, talus: 0.95 });
    for (let j = 0; j < NEAR_N; j++)
      for (let i = 0; i < NEAR_N; i++) {
        const fx = Math.min(n - 1.001, i / 2), fz = Math.min(n - 1.001, j / 2), x = fx | 0, z = fz | 0, u = fx - x, v = fz - z, q = z * n + x, k = j * NEAR_N + i;
        if (soft[q] + soft[q + 1] + soft[q + n] + soft[q + n + 1] <= 0) continue;
        const at = (d: (i: number) => number) => (d(q) * (1 - u) + d(q + 1) * u) * (1 - v) + (d(q + n) * (1 - u) + d(q + n + 1) * u) * v;
        near[k] += at((i) => h[i] - was[i]);
        // Gully floors hold dark grains and pebbles.
        const wet = at((i) => smooth(2.6, 5.4, Math.log(area[i])) * Math.min(1, soft[i] * 2));
        kinds[k * 4 + 2] *= 1 - 0.75 * wet;
        kinds[k * 4] = Math.max(kinds[k * 4], 150 * wet);
      }
  }

  /** The surface as drawn (height() in GLSL, shaders.ts): the 0.5 m map, toward its edge going over into the 16 m one. Both must
   * stay alike, or stones hang in the air there and feet go through the ground. */
  height(x: number, z: number): number {
    const k = 1 - smooth(222, 250, Math.max(Math.abs(x), Math.abs(z)));
    return (k > 0 ? k * spline(this.near, NEAR_N, NEAR_CELL, x, z) : 0) + (k < 1 ? (1 - k) * spline(this.far, FAR_N, FAR_CELL, x, z) : 0);
  }
  /** Uphill slope: dh/dx, dh/dz over a metre or so. */
  slope(x: number, z: number, r = 0.6): [number, number] {
    return [(this.height(x + r, z) - this.height(x - r, z)) / (2 * r), (this.height(x, z + r) - this.height(x, z - r)) / (2 * r)];
  }
  /** 0 pebbles of the bed, 1 dune, 2 bright ice; 0..1. */
  kind(x: number, z: number, which: 0 | 1 | 2): number {
    const lim = (v: number) => Math.min(NEAR_N - 1, Math.max(0, Math.round(v / NEAR_CELL + NEAR_N / 2)));
    return this.kinds[(lim(z) * NEAR_N + lim(x)) * 4 + which] / 255;
  }
}

/** The highland beyond: it rises slowly while rivers cut it into ridges and branching valleys. */
function carveHighland(far: Float32Array, kinds: Uint8Array): void {
  const field = (n: number, cell: number) => {
    const soft = new Float32Array(n * n), rise = new Float32Array(n * n);
    for (let i = 0; i < n * n; i++) {
      rise[i] = highland(((i % n) - n / 2) * cell, (((i / n) | 0) - n / 2) * cell);
      soft[i] = Math.min(1, rise[i] * 12);
    }
    return { soft, rise };
  };
  // The big valleys on a coarse map, which is quick, then the small ones on the full one.
  const n = FAR_N, N = n * n, m = n / 2, a = field(m, FAR_CELL * 2), b = field(n, FAR_CELL), rough = new Float32Array(m * m), h = new Float32Array(N);
  for (let i = 0; i < m * m; i++) rough[i] = far[((i / m) | 0) * 2 * n + (i % m) * 2] + a.soft[i] * 5 * noise2((i % m) / 2.9, ((i / m) | 0) / 2.9, 375);
  const old = rough.slice();
  for (let i = 0; i < m * m; i++) a.rise[i] *= 6.4;
  erode(rough, a.soft, a.rise, m, FAR_CELL * 2, { steps: 38, cut: 0.42, grow: 0.5, talus: 0.55 });
  for (let i = 0; i < N; i++) {
    const x = Math.min(m - 1.001, (i % n) / 2), z = Math.min(m - 1.001, ((i / n) | 0) / 2), ix = x | 0, iz = z | 0, u = x - ix, v = z - iz, q = iz * m + ix;
    const at = (k: number) => rough[k] - old[k];
    h[i] = far[i] + (at(q) * (1 - u) + at(q + 1) * u) * (1 - v) + (at(q + m) * (1 - u) + at(q + m + 1) * u) * v + b.soft[i] * 5 * (noise2((i % n) / 2.7, ((i / n) | 0) / 2.7, 376) - 0.5);
    b.rise[i] *= 6.4;
  }
  const area = erode(h, b.soft, b.rise, n, FAR_CELL, { steps: 10, cut: 0.42, grow: 0.5, talus: 0.62 });
  for (let i = 0; i < N; i++) {
    if (b.soft[i] <= 0) continue;
    const up = h[i] - far[i], wet = smooth(7.6, 11.5, Math.log(area[i]));
    far[i] = h[i];
    kinds[i * 4 + 2] = Math.max(kinds[i * 4 + 2], 255 * smooth(1.5, 16, up) * (1 - 0.85 * wet));
    kinds[i * 4] = Math.max(kinds[i * 4], 120 * wet * smooth(1, 8, up));
  }
}

/** Cubic B-spline of a map n x n. */
function spline(d: Float32Array, n: number, cell: number, x: number, z: number): number {
  const px = Math.min(n - 4, Math.max(2, x / cell + n / 2)), pz = Math.min(n - 4, Math.max(2, z / cell + n / 2));
  const ix = Math.floor(px), iz = Math.floor(pz), wx = bs(px - ix), wz = bs(pz - iz);
  let h = 0;
  for (let j = 0; j < 4; j++) {
    const o = (iz + j - 1) * n + ix - 1;
    h += wz[j] * (wx[0] * d[o] + wx[1] * d[o + 1] + wx[2] * d[o + 2] + wx[3] * d[o + 3]);
  }
  return h;
}

function bs(t: number): [number, number, number, number] {
  const t2 = t * t, t3 = t2 * t;
  return [(1 - 3 * t + 3 * t2 - t3) / 6, (4 - 6 * t2 + 3 * t3) / 6, (1 + 3 * t + 3 * t2 - 3 * t3) / 6, t3 / 6];
}
