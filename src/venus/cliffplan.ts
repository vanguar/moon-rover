import * as THREE from 'three';
import { len, noise2, smooth } from './noise';

/**
 * A scarp of bedded lava with a winding cleft one can walk into. Magellan's radar shows scarps,
 * troughs and landslides on Venus; this one is invented. The relief map rises behind the edge
 * (rise), and the broken face in front of it is a mesh of its own (cliffs.ts). Kept apart from the
 * mesh: the relief needs the plan, and the shaders need the relief.
 */
export type P2 = [number, number];

// Plan in the cliff's own frame: a along the scarp, b into the rock.
const CX = -36, CZ = 108, TX = 0.894, TZ = 0.447;
const world = ([a, b]: P2): P2 => [CX + a * TX - b * TZ, CZ + a * TZ + b * TX];
/** The edge, rock on the left hand: scarp, one wall of the cleft, its end, the other wall, scarp. */
const EDGE: P2[] = [
  [-38, 8], [-30, 3.5], [-22, 1.5], [-15, -1.5], [-9, -0.5], [-5, 1.5], [-3.3, 7], [-1.2, 13.5], [-1.7, 20], [-5.1, 26], [-7.9, 32], [-7.2, 38.5], [-2.2, 43],
  [2.6, 40.5], [2.3, 33], [2.4, 26], [5, 20], [5.6, 13.5], [4.2, 7], [5.6, 1.5], [10, -1.5], [17, 0.5], [25, 1], [31, 4.5], [38, 9],
];
const BACK: P2[] = [[46, 34], [22, 61], [-22, 61], [-48, 36]];

export function curve(step: number): P2[] {
  const v = EDGE.map(([x, y]) => new THREE.Vector2(x, y));
  const c = new THREE.SplineCurve(v), n = Math.round(c.getLength() / step);
  return c.getSpacedPoints(n).map((p, i) => {
    const s = i * step;
    // Broken, not drawn: bays and noses of every size.
    return world([p.x + 1.5 * (noise2(s / 6.5, 1, 611) - 0.5) + 0.5 * (noise2(s / 1.9, 1, 612) - 0.5), p.y + 1.7 * (noise2(s / 7.5, 2, 613) - 0.5) + 0.5 * (noise2(s / 2.1, 2, 614) - 0.5)]);
  });
}

function toSegment(x: number, z: number, p: P2, q: P2): number {
  const dx = q[0] - p[0], dz = q[1] - p[1], t = Math.min(1, Math.max(0, ((x - p[0]) * dx + (z - p[1]) * dz) / (dx * dx + dz * dz)));
  return len(x - p[0] - dx * t, z - p[1] - dz * t);
}

// Distance to the edge (positive inside the rock) and height of the rock, on a half-metre grid.
const X0 = -104, Z0 = 72, CELL = 0.5, NX = 232, NZ = 222;
const dist = new Float32Array(NX * NZ), high = new Float32Array(NX * NZ);
{
  const line = curve(1), back = BACK.map(world), ring = [...line, ...back];
  for (let j = 0, k = 0; j < NZ; j++)
    for (let i = 0; i < NX; i++, k++) {
      const x = X0 + i * CELL, z = Z0 + j * CELL;
      let d = 1e9, inside = false;
      for (let a = 0; a < ring.length; a++) {
        const p = ring[a], q = ring[(a + 1) % ring.length];
        if (p[1] > z !== q[1] > z && x < p[0] + ((z - p[1]) / (q[1] - p[1])) * (q[0] - p[0])) inside = !inside;
        if (a < line.length - 1) d = Math.min(d, toSegment(x, z, p, q));
      }
      let b = 1e9;
      const rear = [line[line.length - 1], ...back, line[0]];
      for (let a = 0; a < rear.length - 1; a++) b = Math.min(b, toSegment(x, z, rear[a], rear[a + 1]));
      dist[k] = inside ? d : -d;
      high[k] = (9.6 + 3.4 * (noise2(x / 13, z / 13, 621) - 0.5) + 1.2 * (noise2(x / 4, z / 4, 622) - 0.5)) * smooth(0, 23, b);
    }
}
function sample(m: Float32Array, x: number, z: number, out: number): number {
  const u = (x - X0) / CELL, v = (z - Z0) / CELL, i = Math.floor(u), j = Math.floor(v);
  if (i < 0 || j < 0 || i >= NX - 1 || j >= NZ - 1) return out;
  const f = u - i, g = v - j, k = j * NX + i;
  return (m[k] * (1 - f) + m[k + 1] * f) * (1 - g) + (m[k + NX] * (1 - f) + m[k + NX + 1] * f) * g;
}
/** Distance to the cliff's edge, m: positive in the rock, negative in front of it, -99 far away. */
export const cliffDist = (x: number, z: number): number => sample(dist, x, z, -99);
/** Height of the rock here above the ground before it, m. */
export const rockHeight = (x: number, z: number): number => sample(high, x, z, 0);
/** What the relief map gains: the plateau, rising out of sight behind the face. */
export function rise(x: number, z: number): number {
  const d = cliffDist(x, z);
  return d < 0.8 ? 0 : rockHeight(x, z) * smooth(0.85, 2.3, d);
}
/** Share of the sky taken by the walls from a point on the ground, 0..1. */
export function shade(x: number, z: number): number {
  const d0 = cliffDist(x, z);
  if (d0 < -26 || d0 > 1.5) return 0;
  let open = 0;
  for (let a = 0; a < 12; a++) {
    const c = Math.cos(a * 0.5236 + 0.2), s = Math.sin(a * 0.5236 + 0.2);
    let t = 0;
    for (const r of [1.2, 2, 3.2, 5, 8, 12.5, 19]) if (cliffDist(x + c * r, z + s * r) > 0.2) t = Math.max(t, rockHeight(x + c * r, z + s * r) / r);
    open += 1 / (1 + t * t) / 12;
  }
  return Math.min(0.86, 1 - open);
}
/** Direction out of the rock at a point (unit). */
export function outward(x: number, z: number): P2 {
  const e = 0.6, gx = cliffDist(x - e, z) - cliffDist(x + e, z), gz = cliffDist(x, z - e) - cliffDist(x, z + e), l = Math.sqrt(gx * gx + gz * gz) || 1;
  return [gx / l, gz / l];
}
/** A point of the cleft or the foot of the scarp given in the cliff's own frame. */
export const cliffPoint = (a: number, b: number): P2 => world([a, b]);
/** The other way round: a point of the map in the cliff's frame. */
export const cliffFrame = (x: number, z: number): P2 => [(x - CX) * TX + (z - CZ) * TZ, (z - CZ) * TX - (x - CX) * TZ];
