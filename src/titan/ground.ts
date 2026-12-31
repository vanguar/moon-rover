import * as THREE from 'three';
import { spot, type Spot } from './plan';
import { shared } from './shaders';

/** Two maps of the same relief: 512 m at 0.5 m, and 16 km at 32 m around it. */
export const NEAR_N = 1024, NEAR_CELL = 0.5, FAR_N = 512, FAR_CELL = 32;

export class Ground {
  private near = new Float32Array(NEAR_N * NEAR_N);
  private kinds = new Uint8Array(NEAR_N * NEAR_N * 4);

  constructor() {
    const far = new Float32Array(FAR_N * FAR_N), o: Spot = { h: 0, bed: 0, dune: 0, ice: 0 };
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
      // How much of the sky a hollow sees: the height against the mean around it.
      const r = fine ? 5 : 2;
      for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++) {
          let s = 0;
          for (const [a, b] of [[r, 0], [-r, 0], [0, r], [0, -r], [r, r], [-r, r], [r, -r], [-r, -r]]) s += d[Math.min(n - 1, Math.max(0, j + b)) * n + Math.min(n - 1, Math.max(0, i + a))];
          kinds[(j * n + i) * 4 + 3] = 255 * Math.max(0.35, Math.min(1, 0.92 - (0.55 * (s / 8 - d[j * n + i])) / (r * cell)));
        }
    };
    fill(this.near, this.kinds, NEAR_N, NEAR_CELL, true);
    fill(far, farKinds, FAR_N, FAR_CELL, false);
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

  /** The surface as drawn: cubic B-spline of the 0.5 m map (the same in GLSL). */
  height(x: number, z: number): number {
    const lim = (v: number) => Math.min(NEAR_N - 4, Math.max(2, v / NEAR_CELL + NEAR_N / 2)), px = lim(x), pz = lim(z);
    const ix = Math.floor(px), iz = Math.floor(pz), wx = bs(px - ix), wz = bs(pz - iz), d = this.near;
    let h = 0;
    for (let j = 0; j < 4; j++) {
      const o = (iz + j - 1) * NEAR_N + ix - 1;
      h += wz[j] * (wx[0] * d[o] + wx[1] * d[o + 1] + wx[2] * d[o + 2] + wx[3] * d[o + 3]);
    }
    return h;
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

function bs(t: number): [number, number, number, number] {
  const t2 = t * t, t3 = t2 * t;
  return [(1 - 3 * t + 3 * t2 - t3) / 6, (4 - 6 * t2 + 3 * t3) / 6, (1 + 3 * t + 3 * t2 - 3 * t3) / 6, t3 / 6];
}
