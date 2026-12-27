import * as THREE from 'three';
import { noise2, smooth } from './noise';

/**
 * Relief of the trial patch. No instrument has measured Venus at this scale (Magellan
 * altimetry: ~10-20 km), so this is a reconstruction: the gently rolling stony plain of
 * the Venera 13 panoramas, with low swells toward the horizon.
 *
 * Two maps share one height function: 512 m at 0.5 m, and 16 km at 16 m around it.
 * R = height (m), G = how much bedrock shows (0..1).
 */
export const NEAR_N = 1024, NEAR_CELL = 0.5, FAR_N = 1024, FAR_CELL = 16;

// [wavelength m, amplitude m]
const BIG: [number, number][] = [[4200, 120], [1500, 42], [520, 11], [190, 3.2], [75, 0.9]];
const FINE: [number, number][] = [[27, 0.34], [11, 0.12], [4.3, 0.045], [2.2, 0.02]];

function octaves(x: number, z: number, list: [number, number][], seed: number): number {
  let h = 0;
  for (let i = 0; i < list.length; i++) {
    const [w, a] = list[i];
    // Every octave turned by its own angle: no common grid direction.
    const c = Math.cos(i * 1.3 + 0.4), s = Math.sin(i * 1.3 + 0.4);
    h += (noise2((c * x + s * z) / w + 13.7, (c * z - s * x) / w + 5.1, seed + i) * 2 - 1) * a;
  }
  return h;
}

function bedrock(x: number, z: number): number {
  const wx = x + 9 * (noise2(x / 13, z / 13, 71) - 0.5), wz = z + 9 * (noise2(x / 13, z / 13, 72) - 0.5);
  const n = 0.55 * noise2(wx / 47, wz / 47, 61) + 0.45 * noise2(wx / 17, wz / 17, 62);
  return smooth(0.42, 0.66, n);
}

export class Ground {
  readonly nearTex: THREE.DataTexture;
  readonly farTex: THREE.DataTexture;
  private near = new Float32Array(NEAR_N * NEAR_N * 2);

  constructor() {
    const fill = (d: Float32Array, n: number, cell: number, fine: boolean) => {
      for (let j = 0, k = 0; j < n; j++)
        for (let i = 0; i < n; i++, k += 2) {
          const x = (i - n / 2) * cell, z = (j - n / 2) * cell;
          // The landing spot itself is level.
          const flat = 0.25 + 0.75 * smooth(4, 60, Math.hypot(x, z));
          d[k] = octaves(x, z, BIG, 11) + (fine ? octaves(x, z, FINE, 31) * flat : 0);
          d[k + 1] = bedrock(x, z);
        }
    };
    fill(this.near, NEAR_N, NEAR_CELL, true);
    const far = new Float32Array(FAR_N * FAR_N * 2);
    fill(far, FAR_N, FAR_CELL, false);
    const tex = (d: Float32Array, n: number) => {
      const t = new THREE.DataTexture(d as Float32Array<ArrayBuffer>, n, n, THREE.RGFormat, THREE.FloatType);
      t.needsUpdate = true;
      return t;
    };
    this.nearTex = tex(this.near, NEAR_N);
    this.farTex = tex(far, FAR_N);
  }

  /** The surface as drawn: cubic B-spline of the 0.5 m map (same formula as in GLSL). */
  height(x: number, z: number): number {
    const lim = (v: number) => Math.min(NEAR_N - 4, Math.max(2, v / NEAR_CELL + NEAR_N / 2));
    const px = lim(x), pz = lim(z);
    const ix = Math.floor(px), iz = Math.floor(pz);
    const wx = bs(px - ix), wz = bs(pz - iz);
    let h = 0;
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) h += wx[i] * wz[j] * this.near[((iz + j - 1) * NEAR_N + ix + i - 1) * 2];
    return h;
  }

  bedrock(x: number, z: number): number {
    return bedrock(x, z);
  }
}

function bs(t: number): [number, number, number, number] {
  const t2 = t * t, t3 = t2 * t;
  return [(1 - 3 * t + 3 * t2 - t3) / 6, (4 - 6 * t2 + 3 * t3) / 6, (1 + 3 * t + 3 * t2 - 3 * t3) / 6, t3 / 6];
}
