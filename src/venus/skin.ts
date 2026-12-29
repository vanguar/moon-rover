import * as THREE from 'three';
import { rock } from './lakeplan';

export type Solid = (x: number, y: number, z: number) => number;
export type V3 = [number, number, number];

/**
 * Surface of a solid given by its distance function, as a mesh ("surface nets"): one point in every cell the
 * surface passes, joined across the cells' shared edges. Works for any shape, holes and overhangs included.
 */
export function skin(f: Solid, lo: V3, hi: V3, cell: number, paint: Paint): THREE.BufferGeometry {
  const work = skinning(f, lo, hi, cell, paint);
  for (;;) {
    const s = work.next();
    if (s.done) return s.value!;
  }
}
/** Colour of a point; may also give its aInfo (else: height, height, openness). `open` = how open the place is, 0..1. */
export type Paint = (x: number, y: number, z: number, cap: number, open: number, ny: number) => V3 | { tint: V3; info: V3 };

/** The same in small steps, so that it can be spread over many frames. keep = which parts of the surface are wanted. */
export function* skinning(f: Solid, lo: V3, hi: V3, cell: number, paint: Paint, keep?: Solid): Generator<void, THREE.BufferGeometry | null> {
  const [nx, ny, nz] = [0, 1, 2].map((k) => Math.ceil((hi[k] - lo[k]) / cell) + 1);
  const v = new Float32Array(nx * ny * nz).fill(9), B = 6;
  const X = (i: number) => lo[0] + i * cell, Y = (j: number) => lo[1] + j * cell, Z = (k: number) => lo[2] + k * cell;
  // Blocks of cells far from the surface are skipped: one look in the middle tells.
  const far = B * cell * 1.4 + 0.5;
  for (let k = 0; k < nz; k += B)
    for (let j = 0; j < ny; j += B)
      for (let i = 0; i < nx; i += B) {
        if (i === 0) yield;
        const m = f(X(i + B / 2), Y(j + B / 2), Z(k + B / 2)), skip = Math.abs(m) > far;
        for (let c = k; c < Math.min(nz, k + B); c++)
          for (let b = j; b < Math.min(ny, j + B); b++)
            for (let a = i; a < Math.min(nx, i + B); a++) v[(c * ny + b) * nx + a] = skip ? m : f(X(a), Y(b), Z(c));
      }
  const id = new Int32Array(nx * ny * nz).fill(-1), pos: number[] = [], index: number[] = [];
  const step = [1, nx, nx * ny];
  for (let k = 0; k < nz - 1; k++)
    for (let j = 0; j < ny - 1; j++)
      for (let i = 0; i < nx - 1; i++) {
        const o = (k * ny + j) * nx + i;
        let neg = 0;
        for (let q = 0; q < 8; q++) if (v[o + (q & 1) + (q & 2 ? nx : 0) + (q & 4 ? nx * ny : 0)] < 0) neg++;
        if (!neg || neg === 8) continue;
        let sx = 0, sy = 0, sz = 0, c = 0;
        for (let a = 0; a < 3; a++)
          for (let q = 0; q < 8; q++) {
            if (q & (1 << a)) continue;
            const p = o + (q & 1) + (q & 2 ? nx : 0) + (q & 4 ? nx * ny : 0), d0 = v[p], d1 = v[p + step[a]];
            if (d0 < 0 === d1 < 0) continue;
            const t = d0 / (d0 - d1);
            sx += (q & 1) + (a === 0 ? t : 0);
            sy += ((q >> 1) & 1) + (a === 1 ? t : 0);
            sz += ((q >> 2) & 1) + (a === 2 ? t : 0);
            c++;
          }
        id[o] = pos.length / 3;
        pos.push(X(i + sx / c), Y(j + sy / c), Z(k + sz / c));
      }
  yield;
  for (let k = 1; k < nz - 1; k++)
    for (let j = 1; j < ny - 1; j++)
      for (let i = 1; i < nx - 1; i++) {
        const o = (k * ny + j) * nx + i;
        for (let a = 0; a < 3; a++) {
          if (v[o] < 0 === v[o + step[a]] < 0) continue;
          const s = step[(a + 1) % 3], t = step[(a + 2) % 3], q = [id[o], id[o - s], id[o - s - t], id[o - t]];
          if (Math.min(...q) < 0) continue;
          if (keep && !q.some((p) => keep(pos[p * 3], pos[p * 3 + 1], pos[p * 3 + 2]) > 0)) continue;
          if (v[o] > 0) q.reverse();
          index.push(q[0], q[1], q[2], q[0], q[2], q[3]);
        }
      }
  if (!index.length) return null;
  if (keep) {
    // Points of the parts left out go too.
    const to = new Int32Array(pos.length / 3).fill(-1);
    let n = 0;
    for (const p of index) if (to[p] < 0) to[p] = -2;
    for (let p = 0; p < to.length; p++) {
      if (to[p] !== -2) continue;
      for (let a = 0; a < 3; a++) pos[n * 3 + a] = pos[p * 3 + a];
      to[p] = n++;
    }
    pos.length = n * 3;
    for (let p = 0; p < index.length; p++) index[p] = to[index[p]];
  }
  const count = pos.length / 3, info = new Float32Array(count * 3), tint = new Float32Array(count * 3), normal = new Float32Array(count * 3), e = cell * 0.6;
  for (let p = 0; p < count; p++) {
    if (p % 60 === 0) yield;
    const x = pos[p * 3], y = pos[p * 3 + 1], z = pos[p * 3 + 2];
    let a = f(x + e, y, z) - f(x - e, y, z), b = f(x, y + e, z) - f(x, y - e, z), c = f(x, y, z + e) - f(x, y, z - e);
    const l = Math.hypot(a, b, c) || 1;
    a /= l;
    b /= l;
    c /= l;
    normal.set([a, b, c], p * 3);
    // How open the place is: hollows see less of the sky.
    let shut = 0;
    for (const [r, w] of [[0.25, 0.9], [0.7, 0.55], [1.8, 0.3]]) shut += w * Math.max(0, 1 - f(x + a * r, y + b * r, z + c * r) / (r * 0.8));
    f(x - a * 0.12, y - b * 0.12, z - c * 0.12);
    const open = Math.max(0.3, 1.04 - 0.4 * shut), c1 = paint(x, y, z, rock.cap, open, b);
    tint.set('tint' in c1 ? c1.tint : c1, p * 3);
    info.set('tint' in c1 ? c1.info : [y, y, open], p * 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  g.setAttribute('aInfo', new THREE.BufferAttribute(info, 3));
  g.setAttribute('aTint', new THREE.BufferAttribute(tint, 3));
  g.setIndex(index);
  return g;
}
