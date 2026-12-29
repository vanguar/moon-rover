import * as THREE from 'three';
import type { P2 } from './cliffplan';
import { cliffDist, curve, rockHeight } from './cliffplan';
import { TOUCH } from './device';
import { hash2, len, noise2, rng, smooth } from './noise';
import { cliffMaterial, stoneMaterial } from './shaders';
import { chip, HEAVY, heavy, lay } from './stones';

/** Beds from the bottom up: where each begins, how far it stands out, its tint. */
const BEDS = (() => {
  const out: { y: number; out: number; tint: [number, number, number] }[] = [];
  for (let k = 0, y = -4; y < 26; k++) {
    const q = hash2(k, 1, 631), kind = hash2(k, 2, 631);
    // Grey-brown basalt mostly; paler platy beds; a few dark glassy ones and slightly rusty ones.
    const tint: [number, number, number] = kind < 0.52 ? [0.6, 0.595, 0.59] : kind < 0.74 ? [0.76, 0.745, 0.72] : kind < 0.87 ? [0.42, 0.425, 0.44] : [0.66, 0.6, 0.55];
    out.push({ y, out: 0.5 * (hash2(k, 3, 631) - 0.5), tint });
    y += 0.35 + 2.3 * q * q;
  }
  return out;
})();

/** Broken plates: the nearest of jittered points gives each its own depth and slant; `ramp` = width of the step between two. */
function plates(u: number, v: number, seed: number, ramp: number): { depth: number; edge: number } {
  const iu = Math.floor(u), iv = Math.floor(v);
  let d1 = 9, d2 = 9, i1 = 0, j1 = 0, i2 = 0, j2 = 0;
  for (let j = iv - 1; j <= iv + 1; j++)
    for (let i = iu - 1; i <= iu + 1; i++) {
      const d = len(u - i - hash2(i, j, seed), v - j - hash2(i, j, seed + 1));
      if (d < d1) { d2 = d1; i2 = i1; j2 = j1; d1 = d; i1 = i; j1 = j; }
      else if (d < d2) { d2 = d; i2 = i; j2 = j; }
    }
  const of = (i: number, j: number) => hash2(i, j, seed + 2) - 0.5 + 1.1 * (hash2(i, j, seed + 3) - 0.5) * (u - i - hash2(i, j, seed)) + 1.3 * (hash2(i, j, seed + 4) - 0.42) * (v - j - hash2(i, j, seed + 1));
  const a = of(i1, j1), k = 0.5 + 0.5 * smooth(0, ramp, d2 - d1);
  return { depth: k < 1 ? a * k + of(i2, j2) * (1 - k) : a, edge: d2 - d1 };
}

interface Skin { o: number; /** Height in the warped pile of beds, m. */ bed: number; tint: [number, number, number] }

/** How far the face stands out before the edge at arc length s, `y` above the beds' level, `up` above the foot. */
function relief(s: number, y: number, up: number, top: number): Skin {
  // Beds swell, sag and pinch out: no course runs level for long.
  const w = y + 1.7 * (noise2(s / 11, y / 9, 660) - 0.5) + 0.7 * (noise2(s / 2.9, y / 3, 661) - 0.5) + 0.2 * (noise2(s / 0.7, y, 662) - 0.5);
  let k = 0;
  while (k < BEDS.length - 2 && BEDS[k + 1].y < w) k++;
  const b = BEDS[k], h = BEDS[k + 1].y - b.y, f = (w - b.y) / h;
  // Large plates lean with the joints, small ones chip their edges.
  const slant = s + 0.35 * y + 1.6 * (noise2(s / 4, y / 4, 663) - 0.5);
  const big = plates(slant / 2.7, w / 1.9, 664, 0.08), small = plates(slant / 0.85 + 7, w / 0.6, 670, 0.2);
  const seam = noise2(s / 1.7, k * 3.1, 676), open = smooth(0.35, 0.75, seam);
  let o = 0.3 - 0.07 * up + 1.5 * (noise2(s / 6.5, y / 7, 677) - 0.5) + 0.95 * big.depth + 0.34 * small.depth + (BEDS[Math.max(0, k - 1)].out * (1 - smooth(0, 0.16, f * h)) + b.out * smooth(0, 0.16, f * h)) * (0.4 + 0.8 * seam)
    + 0.09 * (noise2(s * 2.6, y * 2.6, 678) - 0.5)
    - 0.3 * open * (1 - smooth(0.06, 0.2, f * h)) - 0.25 * (1 - smooth(0.02, 0.1, big.edge)) * smooth(0.45, 0.7, noise2(s / 2, y / 2, 679))
    + 0.6 * (1 - smooth(0, 2.2, up));
  o = Math.max(-0.65, Math.min(up < 3 ? 1 : 1.4, o)) * smooth(0, 2.5, top);
  const t = (0.8 + 0.3 * noise2(s / 1.4, y / 5, 680) + 0.16 * (noise2(s * 1.3, y * 1.3, 681) - 0.5) + 0.12 * big.depth) * (1 - 0.3 * open * (1 - smooth(0.05, 0.25, f * h)));
  const c = BEDS[Math.max(0, k - 1)].tint, m = 0.5 + 0.5 * smooth(0, 0.25, f); // (beds bake one another at the contact)
  return { o, bed: w, tint: [t * (c[0] + (b.tint[0] - c[0]) * m), t * (c[1] + (b.tint[1] - c[1]) * m), t * (c[2] + (b.tint[2] - c[2]) * m)] };
}

/** Map of the rock's top seen from above: cell, corner, size. */
const TOP = 0.12, TOP_X = -104, TOP_Z = 72, TOP_NX = 968, TOP_NZ = 926;

type Vert = [number, number, number, number, number, number, number, number]; // x y z, above foot, r g b, bed

export class Cliffs {
  readonly group = new THREE.Group();
  /** The face itself: it hides the sky by the zone map, not by the small map around the camera. */
  readonly walls = new THREE.Group();
  /** The edge as points every `step` metres, with its outward direction, foot and height of the rock. */
  readonly line: { x: number; z: number; nx: number; nz: number; foot: number; top: number }[] = [];
  readonly step = TOUCH ? 0.2 : 0.125;
  /** Level the beds are counted from. */
  private base = 1e9;

  constructor(private height: (x: number, z: number) => number) {
    const pts: P2[] = curve(this.step), mat = stoneMaterial(), face = cliffMaterial();
    const wide = Math.round(0.9 / this.step);
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], a = pts[Math.max(0, i - wide)], b = pts[Math.min(pts.length - 1, i + wide)], l = len(b[0] - a[0], b[1] - a[1]);
      const nx = (b[1] - a[1]) / l, nz = -(b[0] - a[0]) / l, s = i * this.step;
      const top = rockHeight(p[0], p[1]), notch = plates(s / 2.1, 0.5, 690, 0.2).depth * 1.1 + plates(s / 0.8, 0.5, 695, 0.3).depth * 0.35;
      this.line.push({ x: p[0], z: p[1], nx, nz, foot: Math.min(height(p[0] + nx * 1.1, p[1] + nz * 1.1), height(p[0], p[1])), top: Math.max(0, top + 0.5 * notch * smooth(1, 4, top)) });
    }
    for (const p of this.line) this.base = Math.min(this.base, p.foot);
    const part = Math.round(9 / this.step);
    for (let i0 = 0; i0 < this.line.length - 1; i0 += part) {
      const g = this.part(i0, Math.min(this.line.length - 1, i0 + part));
      if (g) this.walls.add(new THREE.Mesh(g, face));
    }
    this.group.add(this.walls);
    this.rubble(mat);
  }

  /** Index of the edge point nearest to (x, z); found once per half metre, then refined. */
  private near = new Map<number, number>();
  nearest(x: number, z: number): number {
    const key = Math.round(x * 2) * 4096 + Math.round(z * 2), L = this.line;
    const d = (i: number) => (L[i].x - x) ** 2 + (L[i].z - z) ** 2;
    let i = this.near.get(key);
    if (i === undefined) {
      i = 0;
      for (let k = 1; k < L.length; k++) if (d(k) < d(i)) i = k;
      this.near.set(key, i);
    }
    const w = Math.ceil(0.8 / this.step);
    let best = i;
    for (let k = Math.max(0, i - w); k <= Math.min(L.length - 1, i + w); k++) if (d(k) < d(best)) best = k;
    return best;
  }

  /** Top of the rock as it is drawn, bulges and all, from above; null where there is none. */
  cap(x: number, z: number): number | null {
    const u = (x - TOP_X) / TOP, v = (z - TOP_Z) / TOP, i = Math.floor(u), j = Math.floor(v);
    if (i < 0 || j < 0 || i >= TOP_NX - 1 || j >= TOP_NZ - 1) return null;
    let sum = 0, w = 0;
    for (let b = 0; b < 2; b++)
      for (let a = 0; a < 2; a++) {
        const h = this.tops[(j + b) * TOP_NX + i + a], k = (a ? u - i : 1 - u + i) * (b ? v - j : 1 - v + j);
        if (h > -1e8) { sum += h * k; w += k; }
      }
    return w > 0.25 ? sum / w : null;
  }
  private tops = new Float32Array(TOP_NX * TOP_NZ).fill(-1e9);
  /** Draws the triangles of a part into the map of tops. */
  private stamp(pos: number[], index: number[]): void {
    for (let k = 0; k < index.length; k += 3) {
      const a = index[k] * 3, b = index[k + 1] * 3, c = index[k + 2] * 3;
      const ax = (pos[a] - TOP_X) / TOP, az = (pos[a + 2] - TOP_Z) / TOP, bx = (pos[b] - TOP_X) / TOP, bz = (pos[b + 2] - TOP_Z) / TOP, cx = (pos[c] - TOP_X) / TOP, cz = (pos[c + 2] - TOP_Z) / TOP;
      const D = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
      if (Math.abs(D) < 1e-9) continue;
      for (let j = Math.max(0, Math.ceil(Math.min(az, bz, cz))); j <= Math.min(TOP_NZ - 1, Math.max(az, bz, cz)); j++)
        for (let i = Math.max(0, Math.ceil(Math.min(ax, bx, cx))); i <= Math.min(TOP_NX - 1, Math.max(ax, bx, cx)); i++) {
          const u = ((bz - cz) * (i - cx) + (cx - bx) * (j - cz)) / D, v = ((cz - az) * (i - cx) + (ax - cx) * (j - cz)) / D;
          if (u < -1e-6 || v < -1e-6 || u + v > 1 + 1e-6) continue;
          const h = u * pos[a + 1] + v * pos[b + 1] + (1 - u - v) * pos[c + 1], q = j * TOP_NX + i;
          if (h > this.tops[q]) this.tops[q] = h;
        }
    }
  }

  /** Inside the rock of the face: how deep, and the way out; null outside it. */
  inside(p: { x: number; y: number; z: number }): { deep: number; nx: number; nz: number } | null {
    if (cliffDist(p.x, p.z) < -1.6) return null;
    const i = this.nearest(p.x, p.z), l = this.line[i];
    if (l.top < 0.25 || p.y > l.foot + l.top - 0.15) return null;
    const f = this.face(i, p.y), deep = (f.x - p.x) * l.nx + (f.z - p.z) * l.nz;
    return deep > 0 ? { deep, nx: l.nx, nz: l.nz } : null;
  }

  /** Point of the face at arc index i, height y of the map. */
  face(i: number, y: number): THREE.Vector3 {
    const p = this.line[i], { o } = relief(i * this.step, y - this.base, y - p.foot, p.top);
    return new THREE.Vector3(p.x + p.nx * o, y, p.z + p.nz * o);
  }

  private part(i0: number, i1: number): THREE.BufferGeometry | null {
    const pos: number[] = [], info: number[] = [], tint: number[] = [], normal: number[] = [], index: number[] = [], rows = Math.ceil(12.5 / this.step);
    // Columns of points from under the soil to the rim and on over the edge.
    const column = (i: number): Vert[] => {
      const p = this.line[i], s = i * this.step, out: Vert[] = [];
      for (let r = 0; r <= rows; r++) {
        const up = -0.5 + (p.top + 0.5) * (r / rows), y = p.foot + up, q = relief(s, y - this.base, up, p.top);
        out.push([p.x + p.nx * q.o, y, p.z + p.nz * q.o, Math.max(0, up), ...q.tint, q.bed]);
      }
      for (const [back, down] of [[0.75, 0], [1.3, 0], [2, 0], [2.8, 0.05], [3.6, 0.5]]) {
        const x = p.x - p.nx * back, z = p.z - p.nz * back, g = this.height(x, z), top = p.foot + p.top;
        const y = back < 2.4 ? Math.max(top + 0.3 * (noise2(x * 1.3, z * 1.3, 653) - 0.5), g + 0.03) : g - down + 0.02;
        out.push([x, y, z, 5, 0.7, 0.69, 0.67, p.top]);
      }
      return out;
    };
    // (A few columns more on either side: light in the hollows and normals carry on across the joint.)
    const cols: Vert[][] = [], side2 = Math.ceil(0.4 / this.step), first = i0 - side2, at = (i: number) => cols[Math.max(0, Math.min(cols.length - 1, i - first))];
    for (let i = first; i <= i1 + side2; i++) cols.push(column(Math.max(0, Math.min(this.line.length - 1, i))));
    const out = (i: number, r: number) => {
      const p = this.line[Math.max(0, Math.min(this.line.length - 1, i))], v = at(i)[Math.max(0, Math.min(rows, r))];
      return (v[0] - p.x) * p.nx + (v[2] - p.z) * p.nz;
    };
    // Hollows are darker and dustier, edges worn paler.
    const reach = Math.max(1, Math.round(0.2 / this.step));
    const hollow = (i: number, r: number) => {
      if (r > rows) return 1;
      let sum = 0;
      for (const [a, b] of [[-2, 0], [2, 0], [-1, 1], [1, 1], [0, 1], [0, 2], [0, 3], [-1, -1], [1, -1], [0, -2]]) sum += out(i + a * reach, r + b * reach);
      return 1 + Math.max(-0.62, Math.min(0.16, 1.35 * (out(i, r) - sum / 10)));
    };
    const n = cols[0].length, x = new THREE.Vector3(), y = new THREE.Vector3();
    for (let i = i0; i <= i1; i++) {
      const a = at(i - 1), b = at(i + 1), c = at(i);
      for (let r = 0; r < n; r++) {
        const v = c[r], d = c[Math.max(0, r - 1)], u = c[Math.min(n - 1, r + 1)];
        pos.push(v[0], v[1], v[2]);
        info.push(v[3], v[7], hollow(i, r));
        tint.push(v[4], v[5], v[6]);
        y.set(u[0] - d[0], u[1] - d[1], u[2] - d[2]).cross(x.set(b[r][0] - a[r][0], b[r][1] - a[r][1], b[r][2] - a[r][2])).normalize();
        // (Outward or up, whichever way the winding went.)
        const l = this.line[i], side = y.x * l.nx + y.z * l.nz + y.y * (r > rows ? 3 : 0.3) < 0 ? -1 : 1;
        normal.push(y.x * side, y.y * side, y.z * side);
      }
      if (i === i1 || Math.max(this.line[i].top, this.line[i + 1].top) <= 0.2) continue;
      const k = (i - i0) * n;
      for (let r = 0; r < n - 1; r++) {
        // (The shorter diagonal: creases follow the rock.)
        const d1 = (c[r][0] - b[r + 1][0]) ** 2 + (c[r][2] - b[r + 1][2]) ** 2, d2 = (c[r + 1][0] - b[r][0]) ** 2 + (c[r + 1][2] - b[r][2]) ** 2;
        const p = k + r, q = p + 1, u = p + n, w = u + 1;
        index.push(...(d1 < d2 ? [p, q, w, p, w, u] : [p, q, u, u, q, w]));
      }
    }
    if (!index.length) return null;
    this.stamp(pos, index);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
    g.setAttribute('aInfo', new THREE.Float32BufferAttribute(info, 3));
    g.setAttribute('aTint', new THREE.Float32BufferAttribute(tint, 3));
    g.setIndex(index);
    // From afar every third point of the same net will do.
    const m = i1 - i0 + 1, coarse: number[] = [], some = (last: number) => [...Array.from({ length: Math.ceil(last / 3) }, (_, k) => k * 3), last], I = some(m - 1), J = some(n - 1);
    for (let a = 0; a < I.length - 1; a++) {
      if (Math.max(this.line[i0 + I[a]].top, this.line[i0 + I[a + 1]].top) <= 0.2) continue;
      for (let b = 0; b < J.length - 1; b++) {
        const p = I[a] * n + J[b], q = I[a] * n + J[b + 1], u = I[a + 1] * n + J[b], w = I[a + 1] * n + J[b + 1];
        coarse.push(p, q, u, u, q, w);
      }
    }
    g.computeBoundingSphere();
    this.nets.push({ g, near: g.getIndex()!, far: new THREE.BufferAttribute(new Uint32Array(coarse), 1) });
    return g;
  }
  private nets: { g: THREE.BufferGeometry; near: THREE.BufferAttribute; far: THREE.BufferAttribute }[] = [];
  /** Parts far from the eye are drawn coarser. */
  detail(eye: THREE.Vector3): void {
    for (const q of this.nets) {
      const s = q.g.boundingSphere!, d = eye.distanceTo(s.center) - s.radius, coarse = q.g.getIndex() === q.far;
      if (coarse ? d < 50 : d > 58) q.g.setIndex(coarse ? q.near : q.far);
    }
  }

  /** What has come down already: a heap along the foot, large pieces close in, small ones farther out. */
  private rubble(mat: THREE.Material): void {
    const KINDS = 7, r = rng(5, 5, 700), lists: THREE.Matrix4[][] = Array.from({ length: KINDS * 3 }, () => []);
    const q = new THREE.Quaternion(), e = new THREE.Euler(), length = this.line.length * this.step;
    for (let n = Math.round(length * (TOUCH ? 16 : 30)); n > 0; n--) {
      const i = Math.floor(r() * this.line.length), p = this.line[i], a = r(), b = r(), kind = Math.floor(r() * KINDS);
      e.set((r() - 0.5) * 1.1, r() * 6.28, (r() - 0.5) * 1.1);
      // Heaps under the places that shed most.
      const heap = smooth(0.3, 0.75, noise2((i * this.step) / 5, 1, 701));
      if (r() > (0.2 + 0.8 * heap) * smooth(0.5, 4, p.top)) continue;
      const out = 0.55 - Math.log(1 - 0.96 * a) * (0.35 + 0.5 * heap);
      const s = Math.min(0.62, 0.05 * (1 - b * 0.99) ** -0.6) * (out > 1.25 ? 0.45 : 1);
      const x = p.x + p.nx * out, z = p.z + p.nz * out;
      q.setFromEuler(e);
      // (Small pieces lie on the heap, large ones on the ground.)
      const y = this.height(x, z) - lay(this.height, x, z, s, q) + s * 0.05 + (s > HEAVY ? 0 : 0.5) * heap * Math.max(0, 1 - out / 1.5) * r();
      lists[kind + (s < 0.16 ? KINDS : s > HEAVY ? KINDS * 2 : 0)].push(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(s, s * (0.7 + 0.5 * r()), s)));
    }
    lists.forEach((l, k) => {
      if (!l.length) return;
      const m = new THREE.InstancedMesh(k >= KINDS * 2 ? heavy(7100 + k, 0.7) : chip(7100 + k, k < KINDS ? 1 : 0, 0.7, true), mat, l.length);
      l.forEach((t, i) => m.setMatrixAt(i, t));
      this.group.add(m);
    });
  }
}
