import * as THREE from 'three';
import type { P2 } from './cliffplan';
import { curve, rockHeight } from './cliffplan';
import { TOUCH } from './device';
import { hash2, len, noise2, rng, smooth } from './noise';
import { stoneMaterial } from './shaders';
import { chip } from './stones';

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

/** Broken plates: the nearest of jittered points gives each its own depth and slant. */
function plates(u: number, v: number, seed: number): { depth: number; edge: number } {
  const iu = Math.floor(u), iv = Math.floor(v);
  let d1 = 9, d2 = 9, depth = 0;
  for (let j = iv - 1; j <= iv + 1; j++)
    for (let i = iu - 1; i <= iu + 1; i++) {
      const a = u - i - hash2(i, j, seed), b = v - j - hash2(i, j, seed + 1), d = len(a, b);
      if (d < d1) {
        d2 = d1;
        d1 = d;
        depth = hash2(i, j, seed + 2) - 0.5 + 1.1 * (hash2(i, j, seed + 3) - 0.5) * a + 1.3 * (hash2(i, j, seed + 4) - 0.42) * b;
      } else if (d < d2) d2 = d;
    }
  return { depth, edge: d2 - d1 };
}

interface Skin { o: number; tint: [number, number, number] }

/** How far the face stands out before the edge at arc length s, `y` above the beds' level, `up` above the foot. */
function relief(s: number, y: number, up: number, top: number): Skin {
  // Beds swell, sag and pinch out: no course runs level for long.
  const w = y + 1.7 * (noise2(s / 11, y / 9, 660) - 0.5) + 0.7 * (noise2(s / 2.9, y / 3, 661) - 0.5) + 0.2 * (noise2(s / 0.7, y, 662) - 0.5);
  let k = 0;
  while (k < BEDS.length - 2 && BEDS[k + 1].y < w) k++;
  const b = BEDS[k], h = BEDS[k + 1].y - b.y, f = (w - b.y) / h;
  // Large plates lean with the joints, small ones chip their edges.
  const slant = s + 0.35 * y + 1.6 * (noise2(s / 4, y / 4, 663) - 0.5);
  const big = plates(slant / 2.7, w / 1.9, 664), small = plates(slant / 0.85 + 7, w / 0.6, 670);
  const seam = noise2(s / 1.7, k * 3.1, 676), open = smooth(0.35, 0.75, seam);
  let o = 0.3 - 0.07 * up + 1.5 * (noise2(s / 6.5, y / 7, 677) - 0.5) + 0.95 * big.depth + 0.3 * small.depth + b.out * (0.4 + 0.8 * seam)
    + 0.09 * (noise2(s * 2.6, y * 2.6, 678) - 0.5)
    - 0.3 * open * (1 - smooth(0.06, 0.2, f * h)) - 0.25 * (1 - smooth(0.02, 0.1, big.edge)) * smooth(0.45, 0.7, noise2(s / 2, y / 2, 679))
    + 0.6 * (1 - smooth(0, 2.2, up));
  o = Math.max(-0.65, Math.min(up < 3 ? 1 : 1.4, o)) * smooth(0, 2.5, top);
  const t = (0.8 + 0.3 * noise2(s / 1.4, y / 5, 680) + 0.16 * (noise2(s * 1.3, y * 1.3, 681) - 0.5) + 0.12 * big.depth) * (1 - 0.3 * open * (1 - smooth(0.05, 0.25, f * h)));
  const c = BEDS[Math.max(0, k - 1)].tint, m = 0.5 + 0.5 * smooth(0, 0.25, f); // (beds bake one another at the contact)
  return { o, tint: [t * (c[0] + (b.tint[0] - c[0]) * m), t * (c[1] + (b.tint[1] - c[1]) * m), t * (c[2] + (b.tint[2] - c[2]) * m)] };
}

type Vert = [number, number, number, number, number, number, number]; // x y z, above foot, r g b

export class Cliffs {
  readonly group = new THREE.Group();
  /** The face itself: it hides the sky by the zone map, not by the small map around the camera. */
  readonly walls = new THREE.Group();
  /** The edge as points every `step` metres, with its outward direction, foot and height of the rock. */
  readonly line: { x: number; z: number; nx: number; nz: number; foot: number; top: number }[] = [];
  readonly step = TOUCH ? 0.27 : 0.17;
  /** Level the beds are counted from. */
  private base = 1e9;

  constructor(private height: (x: number, z: number) => number) {
    const pts: P2[] = curve(this.step), mat = stoneMaterial();
    const wide = Math.round(0.9 / this.step);
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], a = pts[Math.max(0, i - wide)], b = pts[Math.min(pts.length - 1, i + wide)], l = len(b[0] - a[0], b[1] - a[1]);
      const nx = (b[1] - a[1]) / l, nz = -(b[0] - a[0]) / l, s = i * this.step;
      const top = rockHeight(p[0], p[1]), notch = plates(s / 2.1, 0.5, 690).depth * 1.1 + plates(s / 0.8, 0.5, 695).depth * 0.35;
      this.line.push({ x: p[0], z: p[1], nx, nz, foot: Math.min(height(p[0] + nx * 1.1, p[1] + nz * 1.1), height(p[0], p[1])), top: Math.max(0, top + 0.5 * notch * smooth(1, 4, top)) });
    }
    for (const p of this.line) this.base = Math.min(this.base, p.foot);
    const part = Math.round(9 / this.step);
    for (let i0 = 0; i0 < this.line.length - 1; i0 += part) {
      const g = this.part(i0, Math.min(this.line.length - 1, i0 + part));
      if (g) this.walls.add(new THREE.Mesh(g, mat));
    }
    this.group.add(this.walls);
    this.rubble(mat);
  }

  /** Point of the face at arc index i, height y of the map. */
  face(i: number, y: number): THREE.Vector3 {
    const p = this.line[i], { o } = relief(i * this.step, y - this.base, y - p.foot, p.top);
    return new THREE.Vector3(p.x + p.nx * o, y, p.z + p.nz * o);
  }

  private part(i0: number, i1: number): THREE.BufferGeometry | null {
    const pos: number[] = [], info: number[] = [], tint: number[] = [], rows = Math.ceil(12.5 / this.step);
    // Columns of points from under the soil to the rim and on over the edge.
    const column = (i: number): Vert[] => {
      const p = this.line[i], s = i * this.step, out: Vert[] = [];
      for (let r = 0; r <= rows; r++) {
        const up = -0.5 + (p.top + 0.5) * (r / rows), y = p.foot + up, q = relief(s, y - this.base, up, p.top);
        out.push([p.x + p.nx * q.o, y, p.z + p.nz * q.o, Math.max(0, up), ...q.tint]);
      }
      for (const [back, down] of [[0.75, 0], [1.3, 0], [2, 0], [2.8, 0.05], [3.6, 0.5]]) {
        const x = p.x - p.nx * back, z = p.z - p.nz * back, g = this.height(x, z), top = p.foot + p.top;
        const y = back < 2.4 ? Math.max(top + 0.3 * (noise2(x * 1.3, z * 1.3, 653) - 0.5), g + 0.03) : g - down + 0.02;
        out.push([x, y, z, 5, 0.7, 0.69, 0.67]);
      }
      return out;
    };
    // (Two columns more on either side: light in the hollows and normals carry on across the joint.)
    const cols: Vert[][] = [], first = i0 - 2, at = (i: number) => cols[Math.max(0, Math.min(cols.length - 1, i - first))];
    for (let i = first; i <= i1 + 2; i++) cols.push(column(Math.max(0, Math.min(this.line.length - 1, i))));
    const out = (i: number, r: number) => {
      const p = this.line[Math.max(0, Math.min(this.line.length - 1, i))], v = at(i)[Math.max(0, Math.min(rows, r))];
      return (v[0] - p.x) * p.nx + (v[2] - p.z) * p.nz;
    };
    // Hollows are darker and dustier, edges worn paler.
    const hollow = (i: number, r: number) => {
      if (r > rows) return 1;
      let sum = 0;
      for (const [a, b] of [[-2, 0], [2, 0], [-1, 1], [1, 1], [0, 1], [0, 2], [0, 3], [-1, -1], [1, -1], [0, -2]]) sum += out(i + a, r + b);
      return 1 + Math.max(-0.55, Math.min(0.16, 1.5 * (out(i, r) - sum / 10)));
    };
    const soft = (i: number, r: number) => {
      const a = at(i - 1)[r], b = at(i + 1)[r], c = at(i)[Math.max(0, r - 1)], d = at(i)[Math.min(at(i).length - 1, r + 1)];
      return new THREE.Vector3(d[0] - c[0], d[1] - c[1], d[2] - c[2]).cross(new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2])).normalize();
    };
    const smoothN: number[] = [];
    const shades = new Map<number, number>(), normals = new Map<number, THREE.Vector3>();
    for (let i = i0; i < i1; i++) {
      if (Math.max(this.line[i].top, this.line[i + 1].top) <= 0.2) continue;
      const a = at(i), b = at(i + 1);
      for (let r = 0; r < a.length - 1; r++) {
        // (The shorter diagonal: creases follow the rock.)
        const d1 = (a[r][0] - b[r + 1][0]) ** 2 + (a[r][2] - b[r + 1][2]) ** 2, d2 = (a[r + 1][0] - b[r][0]) ** 2 + (a[r + 1][2] - b[r][2]) ** 2;
        for (const [u, w] of d1 < d2 ? [[0, 0], [0, 1], [1, 1], [0, 0], [1, 1], [1, 0]] : [[0, 0], [0, 1], [1, 0], [1, 0], [0, 1], [1, 1]]) {
          const c = i + u, q = r + w, key = c * 1000 + q, v = at(c)[q];
          let k = shades.get(key), n = normals.get(key);
          if (k === undefined || !n) {
            shades.set(key, (k = hollow(c, q)));
            normals.set(key, (n = soft(c, q)));
          }
          pos.push(v[0], v[1], v[2]);
          info.push(v[3], 0.5, 0);
          tint.push(v[4] * k, v[5] * k, v[6] * k);
          smoothN.push(n.x, n.y, n.z);
        }
      }
    }
    if (!pos.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('aInfo', new THREE.Float32BufferAttribute(info, 3));
    g.setAttribute('aTint', new THREE.Float32BufferAttribute(tint, 3));
    g.computeVertexNormals();
    // Between a facet's own normal and the rounded one: broken rock, but weathered, not folded paper.
    const n = g.getAttribute('normal'), v = new THREE.Vector3();
    for (let i = 0; i < n.count; i++) {
      v.fromBufferAttribute(n, i);
      const x = smoothN[i * 3], y = smoothN[i * 3 + 1], z = smoothN[i * 3 + 2], k = v.x * x + v.y * y + v.z * z < 0 ? -1 : 1;
      v.set(v.x + 1.1 * k * x, v.y + 1.1 * k * y, v.z + 1.1 * k * z).normalize();
      n.setXYZ(i, v.x, v.y, v.z);
    }
    return g;
  }

  /** What has come down already: a heap along the foot, large pieces close in, small ones farther out. */
  private rubble(mat: THREE.Material): void {
    const KINDS = 7, r = rng(5, 5, 700), lists: THREE.Matrix4[][] = Array.from({ length: KINDS * 2 }, () => []);
    const q = new THREE.Quaternion(), e = new THREE.Euler(), length = this.line.length * this.step;
    for (let n = Math.round(length * (TOUCH ? 16 : 30)); n > 0; n--) {
      const i = Math.floor(r() * this.line.length), p = this.line[i], a = r(), b = r(), kind = Math.floor(r() * KINDS);
      e.set(r() * 6.28, r() * 6.28, r() * 6.28);
      // Heaps under the places that shed most.
      const heap = smooth(0.3, 0.75, noise2((i * this.step) / 5, 1, 701));
      if (r() > (0.2 + 0.8 * heap) * smooth(0.5, 4, p.top)) continue;
      const out = 0.55 - Math.log(1 - 0.96 * a) * (0.35 + 0.5 * heap);
      const s = Math.min(0.62, 0.05 * (1 - b * 0.99) ** -0.6) * (out > 1.25 ? 0.45 : 1);
      const x = p.x + p.nx * out, z = p.z + p.nz * out;
      q.setFromEuler(e);
      const y = this.height(x, z) + s * 0.2 + 0.5 * heap * Math.max(0, 1 - out / 1.5) * r();
      lists[kind + (s < 0.16 ? KINDS : 0)].push(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(s, s * (0.7 + 0.5 * r()), s)));
    }
    lists.forEach((l, k) => {
      const m = new THREE.InstancedMesh(chip(7100 + k, k < KINDS ? 1 : 0, 0.7, true), mat, l.length);
      l.forEach((t, i) => m.setMatrixAt(i, t));
      this.group.add(m);
    });
  }
}
