import * as THREE from 'three';
import { len, noise2, smooth } from './noise';
import { shade } from './cliffplan';
import { LAKE, lakeR, lakeShade } from './lakeplan';
import { carve, ENDS, farRiver, riverShade } from './riverplan';
import { horizon, zone, type Zone } from './places';
import { folds } from './relief';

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

// Every octave turned by its own angle: no common grid direction.
const COS = [0, 1, 2, 3, 4].map((i) => Math.cos(i * 1.3 + 0.4)), SIN = [0, 1, 2, 3, 4].map((i) => Math.sin(i * 1.3 + 0.4));

function octaves(x: number, z: number, list: [number, number][], seed: number): number {
  let h = 0;
  for (let i = 0; i < list.length; i++) {
    const w = list[i][0], a = list[i][1], c = COS[i], s = SIN[i];
    h += (noise2((c * x + s * z) / w + 13.7, (c * z - s * x) / w + 5.1, seed + i) * 2 - 1) * a;
  }
  return h;
}

function bedrock(x: number, z: number, o: Zone): number {
  const wx = x + 9 * (noise2(x / 13, z / 13, 71) - 0.5), wz = z + 9 * (noise2(x / 13, z / 13, 72) - 0.5);
  const n = 0.55 * noise2(wx / 47, wz / 47, 61) + 0.45 * noise2(wx / 17, wz / 17, 62);
  return Math.max(smooth(0.42, 0.66, n), o.ledge) * (1 - o.dune) * (1 - smooth(0.15, 0.5, o.lake));
}

export class Ground {
  readonly nearTex: THREE.DataTexture;
  readonly farTex: THREE.DataTexture;
  /** 512 m at 1 m: R sand, G broken blocks, B sky hidden by the cliff, the arch or the pillars, A dried-up lake. */
  readonly zoneTex: THREE.DataTexture;
  private near = new Float32Array(NEAR_N * NEAR_N * 2);

  constructor() {
    const zones = new Uint8Array(NEAR_N * NEAR_N); // (half the cells each way, 4 bytes)
    // Sediment settles level: the bed lies below the lowest point of the shore.
    let level = 1e9;
    for (let a = 0; a < 6.28; a += 0.2) {
      const x = LAKE.x + 1.2 * LAKE.rx * Math.cos(a), z = LAKE.z + 1.2 * LAKE.rz * Math.sin(a);
      level = Math.min(level, octaves(x, z, BIG, 11) + horizon(x, z));
    }
    level -= 1.5;
    // Where a passage of the canyon comes out on the plain, its floor meets the ground.
    ENDS.tube = octaves(-34, -70, BIG, 11) + zone(-34, -70).h - 0.3;
    ENDS.maze = octaves(-138, -80, BIG, 11) + zone(-138, -80).h + 2.6; // (the land lies higher there than its largest waves say)
    const farther = farRiver((-FAR_N / 2) * FAR_CELL, (-FAR_N / 2) * FAR_CELL, FAR_CELL, FAR_N);
    const fill = (d: Float32Array, n: number, cell: number, fine: boolean) => {
      for (let j = 0, k = 0; j < n; j++)
        for (let i = 0; i < n; i++, k += 2) {
          const x = (i - n / 2) * cell, z = (j - n / 2) * cell;
          // The landing spot itself is level.
          const flat = 0.25 + 0.75 * smooth(4, 60, len(x, z));
          const o = zone(x, z);
          d[k] = octaves(x, z, BIG, 11) + horizon(x, z) + (fine ? o.h : 0) + (fine ? octaves(x, z, FINE, 31) * flat : folds(x, z));
          if (fine && o.lake > 0) {
            // Down to the bed over steps cut by the waves each time the water stood still.
            const q = (1.28 - lakeR(x, z)) / 0.055, t = q - Math.floor(q), step = Math.floor(q) + smooth(0.35, 1, t);
            const k1 = smooth(0, 1, (0.5 * q + 0.5 * step) / 7.4), bed = level + o.h + 0.1 * (noise2(x / 9, z / 9, 841) - 0.5) + 0.03 * (noise2(x / 1.7, z / 1.7, 842) - 0.5);
            d[k] += (bed - d[k]) * k1;
          }
          d[k] = fine ? carve(x, z, d[k], level) : farther(k >> 1, d[k], level);
          d[k + 1] = bedrock(x, z, o);
          if (fine && !(i & 1) && !(j & 1)) zones.set([o.dune * 255, o.talus * 255, Math.max(shade(x, z), lakeR(x, z) < 1.8 ? lakeShade(x, z) : 0) * 255, o.lake * 255], ((j >> 1) * (n >> 1) + (i >> 1)) * 4);
        }
    };
    fill(this.near, NEAR_N, NEAR_CELL, true);
    for (let j = 0, k = 2; j < NEAR_N / 2; j++) for (let i = 0; i < NEAR_N / 2; i++, k += 4) zones[k] = Math.max(zones[k], riverShade(i - NEAR_N / 4, j - NEAR_N / 4) * 255);
    const far = new Float32Array(FAR_N * FAR_N * 2);
    fill(far, FAR_N, FAR_CELL, false);
    const tex = (d: Float32Array, n: number) => {
      const t = new THREE.DataTexture(d as Float32Array<ArrayBuffer>, n, n, THREE.RGFormat, THREE.FloatType);
      t.needsUpdate = true;
      return t;
    };
    this.nearTex = tex(this.near, NEAR_N);
    this.farTex = tex(far, FAR_N);
    this.zoneTex = new THREE.DataTexture(zones, NEAR_N / 2, NEAR_N / 2);
    this.zoneTex.minFilter = this.zoneTex.magFilter = THREE.LinearFilter;
    this.zoneTex.needsUpdate = true;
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
    return bedrock(x, z, zone(x, z));
  }
}

function bs(t: number): [number, number, number, number] {
  const t2 = t * t, t3 = t2 * t;
  return [(1 - 3 * t + 3 * t2 - t3) / 6, (4 - 6 * t2 + 3 * t3) / 6, (1 + 3 * t + 3 * t2 - 3 * t3) / 6, t3 / 6];
}
