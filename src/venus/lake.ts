import * as THREE from 'three';
import { TOUCH } from './device';
import { ARCH, archDist, lakeR, noise3, type Pillar, pillarDist, PILLARS, rock } from './lakeplan';
import { len, rng, smooth } from './noise';
import { cliffMaterial, stoneMaterial } from './shaders';
import { chip } from './stones';

type Solid = (x: number, y: number, z: number) => number;
type V3 = [number, number, number];

/**
 * Surface of a solid given by its distance function, as a mesh ("surface nets"): one point in every cell the
 * surface passes, joined across the cells' shared edges. Works for any shape, holes and overhangs included.
 */
function skin(f: Solid, lo: V3, hi: V3, cell: number, paint: (x: number, y: number, z: number, cap: number) => V3): THREE.BufferGeometry {
  const [nx, ny, nz] = [0, 1, 2].map((k) => Math.ceil((hi[k] - lo[k]) / cell) + 1);
  const v = new Float32Array(nx * ny * nz).fill(9), B = 6;
  const X = (i: number) => lo[0] + i * cell, Y = (j: number) => lo[1] + j * cell, Z = (k: number) => lo[2] + k * cell;
  // Blocks of cells far from the surface are skipped: one look in the middle tells.
  const far = B * cell * 1.4 + 0.5;
  for (let k = 0; k < nz; k += B)
    for (let j = 0; j < ny; j += B)
      for (let i = 0; i < nx; i += B) {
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
  for (let k = 1; k < nz - 1; k++)
    for (let j = 1; j < ny - 1; j++)
      for (let i = 1; i < nx - 1; i++) {
        const o = (k * ny + j) * nx + i;
        for (let a = 0; a < 3; a++) {
          if (v[o] < 0 === v[o + step[a]] < 0) continue;
          const s = step[(a + 1) % 3], t = step[(a + 2) % 3], q = [id[o], id[o - s], id[o - s - t], id[o - t]];
          if (Math.min(...q) < 0) continue;
          if (v[o] > 0) q.reverse();
          index.push(q[0], q[1], q[2], q[0], q[2], q[3]);
        }
      }
  const count = pos.length / 3, info = new Float32Array(count * 3), tint = new Float32Array(count * 3), normal = new Float32Array(count * 3), e = cell * 0.6;
  for (let p = 0; p < count; p++) {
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
    tint.set(paint(x, y, z, rock.cap), p * 3);
    info.set([y, y, Math.max(0.3, 1.04 - 0.4 * shut)], p * 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  g.setAttribute('aInfo', new THREE.BufferAttribute(info, 3));
  g.setAttribute('aTint', new THREE.BufferAttribute(tint, 3));
  g.setIndex(index);
  return g;
}

interface Crumb { p: THREE.Vector3; v: THREE.Vector3; q: THREE.Quaternion; w: THREE.Vector3; r: number; live: boolean; foot: number }
const CRUMBS = 72;

export class Lake {
  readonly group = new THREE.Group();
  /** The large shapes: they hide the sky by the zone map, not by the small map around the camera. */
  readonly rocks = new THREE.Group();
  private feet: number[];
  private archFoot: number;
  private loose: Crumb[] = [];
  private mesh: THREE.InstancedMesh;
  private next = 0;
  private wait = 4;
  onFall?: (p: THREE.Vector3, hard: number) => void;
  onDust?: (p: THREE.Vector3, size: number) => void;

  constructor(private height: (x: number, z: number) => number) {
    const mat = cliffMaterial(true), cell = TOUCH ? 0.24 : 0.155;
    this.feet = PILLARS.map((p) => height(p.x, p.z));
    this.archFoot = Math.min(...[-10, 0, 10].map((u) => height(ARCH.x + ARCH.ux * u, ARCH.z + ARCH.uz * u)));
    PILLARS.forEach((p, k) => {
      const R = this.spread(p);
      const iron = (x: number, y: number, z: number) => 0.32 + 0.45 * smooth(-0.1, 0.35, noise3(p.seed, y / 2.6, 40)) - 0.2 * (y / p.H) + 0.2 * noise3(x / 2, y / 2, z / 2);
      const m = new THREE.Mesh(skin((x, y, z) => pillarDist(p, x, y, z), [-R, -1.2, -R], [R, p.H + 1.2, R], cell, (x, y, z, cap) => [cap, iron(x, y, z), p.seed / 10]), mat);
      m.position.set(p.x, this.feet[k], p.z);
      this.rocks.add(m);
    });
    // (More iron low down: a pale span on red feet.)
    const iron = (x: number, y: number, z: number) => 0.22 + 0.7 * (1 - smooth(0.5, 5.5, y + 2.4 * noise3(x / 4, y / 4, z / 4))) + 0.2 * noise3(x / 1.5, y / 1.5, z / 1.5);
    const arch = new THREE.Mesh(skin(archDist, [-15.5, -2, -5.5], [15, 12, 5.5], cell, (x, y, z, cap) => [cap, iron(x, y, z), 0.95]), mat);
    arch.position.set(ARCH.x, this.archFoot, ARCH.z);
    arch.rotation.y = -Math.atan2(ARCH.uz, ARCH.ux);
    this.rocks.add(arch);
    this.group.add(this.rocks);
    this.debris();
    const crumb = chip(8200, 1, 0.7, true), t = crumb.getAttribute('aTint');
    for (let i = 0; i < t.count; i++) t.setXYZ(i, 0.6, 0.49, 0.42);
    this.mesh = new THREE.InstancedMesh(crumb, stoneMaterial(), CRUMBS);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.group.add(this.mesh);
    this.group.traverse((o) => (o.renderOrder = -1));
  }

  /** Half width of the box a pillar fits in. */
  private spread(p: Pillar): number {
    return p.R * (p.shape[0] + p.flat) + Math.max(Math.abs(p.lx), Math.abs(p.lz)) * 0.6 + 1.1;
  }

  /** What the caps have shed: large angular blocks close in, small ones farther out. */
  private debris(): void {
    const r = rng(9, 9, 830), KINDS = 6, lists: THREE.Matrix4[][] = Array.from({ length: KINDS * 2 }, () => []);
    const e = new THREE.Euler(), q = new THREE.Quaternion();
    const put = (x: number, z: number, s: number) => {
      e.set(r() * 6.28, r() * 6.28, r() * 6.28);
      q.setFromEuler(e);
      const kind = Math.floor(r() * KINDS) + (r() < 0.36 ? KINDS : 0);
      lists[kind].push(new THREE.Matrix4().compose(new THREE.Vector3(x, this.height(x, z) + s * (0.32 * r() - 0.12), z), q, new THREE.Vector3(s, s * (0.6 + 0.5 * r()), s * (0.8 + 0.4 * r()))));
    };
    for (const p of PILLARS)
      for (let n = Math.round((3 + p.H) * (TOUCH ? 8 : 15)); n > 0; n--) {
        // Each sheds to one side more than to the others.
        const a = p.seed * 2.1 + (r() + r() + r() - 1.5) * 2.6, d = p.R * (p.lie ? 0.9 : 1.35) - Math.log(1 - 0.95 * r()) * 0.95;
        put(p.x + Math.cos(a) * d, p.z + Math.sin(a) * d, Math.min(0.55, 0.06 * (1 - 0.99 * r()) ** -0.62) * (d > p.R * 2.2 ? 0.55 : 1));
      }
    for (let n = TOUCH ? 420 : 900; n > 0; n--) {
      const u = (r() * 2 - 1) * 14.5, side = r() < 0.62 ? 1 : -1, w = side * (2.2 - Math.log(1 - 0.95 * r()) * 1.15), way = Math.abs(u + 0.5) < 4.6;
      // (The way through stays open: only small stuff there.)
      put(ARCH.x + ARCH.ux * u - ARCH.uz * w, ARCH.z + ARCH.uz * u + ARCH.ux * w, Math.min(way ? 0.16 : 0.8, 0.065 * (1 - 0.99 * r()) ** -0.64) * (Math.abs(w) > 4.5 ? 0.5 : 1));
    }
    const mat = stoneMaterial();
    lists.forEach((l, k) => {
      const g = chip(8100 + k, 1, 0.75, true), t = g.getAttribute('aTint'), a = 0.8 + 0.35 * r();
      const [cr, cg, cb] = k >= KINDS ? [0.95, 0.82, 0.72] : [0.55, 0.45, 0.4];
      for (let i = 0; i < t.count; i++) t.setXYZ(i, cr * a, cg * a, cb * a);
      const m = new THREE.InstancedMesh(g, mat, l.length);
      l.forEach((x, i) => m.setMatrixAt(i, x));
      this.group.add(m);
    });
  }

  /** Distance to the nearest of the large shapes, m (negative inside); far away only a lower bound. */
  dist(x: number, y: number, z: number): number {
    let d = 99;
    PILLARS.forEach((p, k) => {
      const dx = x - p.x, dz = z - p.z, l = len(dx, dz) - this.spread(p), up = y - this.feet[k] - p.H;
      d = Math.min(d, l > 1 ? l : up > 2 ? up : pillarDist(p, dx, y - this.feet[k], dz));
    });
    const dx = x - ARCH.x, dz = z - ARCH.z, u = dx * ARCH.ux + dz * ARCH.uz, w = dz * ARCH.ux - dx * ARCH.uz, out = Math.max(Math.abs(u) - 15.5, Math.abs(w) - 5.5);
    return Math.min(d, out > 1 ? out : archDist(u, y - this.archFoot, w));
  }
  near(x: number, z: number): boolean {
    return lakeR(x, z) < 1.75;
  }

  /** Inside the rock: how deep, and the way out; null outside it. */
  inside(p: { x: number; y: number; z: number }): { deep: number; nx: number; nz: number } | null {
    if (!this.near(p.x, p.z)) return null;
    const d = this.dist(p.x, p.y, p.z);
    if (d >= 0) return null;
    const e = 0.15, gx = this.dist(p.x + e, p.y, p.z) - this.dist(p.x - e, p.y, p.z), gz = this.dist(p.x, p.y, p.z + e) - this.dist(p.x, p.y, p.z - e), l = len(gx, gz) || 1;
    return { deep: -d, nx: gx / l, nz: gz / l };
  }

  /** Metres of open air from a toward b. */
  clearLength(a: THREE.Vector3, b: THREE.Vector3, gap: number): number {
    const l = a.distanceTo(b);
    for (let s = 0.3; s < l; ) {
      const t = s / l, d = this.dist(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t) - gap;
      if (d < 0.02) return s;
      s += Math.max(0.08, d * 0.7);
    }
    return l;
  }

  private m = new THREE.Matrix4();
  private s = new THREE.Vector3();
  private dq = new THREE.Quaternion();
  /** The caps keep crumbling: now and then a few pieces come loose from an edge and fall. */
  update(dt: number, at: THREE.Vector3): void {
    if ((this.wait -= dt) < 0 && this.near(at.x, at.z)) {
      this.wait = 5 + 14 * Math.random();
      this.shed(len(at.x - ARCH.x, at.z - ARCH.z) < 30 && Math.random() < 0.7 ? -1 : Math.floor(Math.random() * 9));
    }
    let moved = false;
    this.loose.forEach((c, i) => {
      if (!c.live) return;
      moved = true;
      const steps = Math.max(1, Math.ceil(dt / 0.012));
      for (let k = 0; k < steps && c.live; k++) this.fall(c, dt / steps);
      const w = c.w.length();
      if (w > 1e-3) c.q.premultiply(this.dq.setFromAxisAngle(this.s.copy(c.w).divideScalar(w), w * dt));
      this.mesh.setMatrixAt(i, this.m.compose(c.p, c.q, this.s.set(c.r, c.r * 0.8, c.r)));
    });
    if (moved) this.mesh.instanceMatrix.needsUpdate = true;
  }

  private fall(c: Crumb, h: number): void {
    // Gravity less the lift of the dense gas, and its drag (65 kg/m3): a pebble soon falls at a steady pace.
    c.v.multiplyScalar(1 / (1 + (h * 0.375 * 0.9 * 65 * c.v.length()) / (2600 * c.r)));
    c.v.y -= 8.87 * (1 - 65 / 2600) * h;
    c.p.addScaledVector(c.v, h);
    const { x, y, z } = c.p, wall = y - c.foot > 0.4 ? this.dist(x, y, z) - c.r * 0.7 : 1;
    if (wall < 0) {
      const e = 0.1, n = this.s.set(this.dist(x + e, y, z) - this.dist(x - e, y, z), this.dist(x, y + e, z) - this.dist(x, y - e, z), this.dist(x, y, z + e) - this.dist(x, y, z - e)).normalize(), vn = c.v.dot(n);
      c.p.addScaledVector(n, -wall);
      if (vn < 0) {
        c.v.addScaledVector(n, -1.3 * vn).multiplyScalar(0.8);
        if (vn < -1.5) this.onDust?.(c.p, 0.12 + c.r);
      }
    }
    const g = this.height(c.p.x, c.p.z) + c.r * 0.35;
    if (c.p.y >= g) return;
    c.p.y = g;
    const hard = -c.v.y;
    if (hard > 1.2) {
      this.onFall?.(c.p, Math.min(1, hard * c.r));
      this.onDust?.(c.p, 0.15 + 1.6 * c.r);
    }
    c.v.set(c.v.x * 0.55, hard * 0.22, c.v.z * 0.55);
    c.w.multiplyScalar(0.5);
    if (hard < 0.35) c.live = false;
  }

  /** Pieces off the edge of a cap: pillar k, or the arch for -1. */
  shed(k: number): void {
    const p = new THREE.Vector3(), out = new THREE.Vector3();
    if (k < 0) {
      const u = -8 + 15 * Math.random(), side = Math.random() < 0.6 ? 1 : -1;
      out.set(-ARCH.uz * side, 0, ARCH.ux * side);
      p.set(ARCH.x + ARCH.ux * u, this.archFoot + 8.7 - 0.013 * (u + 1.5) ** 2, ARCH.z + ARCH.uz * u);
    } else {
      const q = PILLARS[k], a = Math.random() * 6.28;
      out.set(Math.cos(a), 0, Math.sin(a));
      p.set(q.x + q.lx * 0.9, this.feet[k] + q.H * (0.6 + 0.35 * Math.random()), q.z + q.lz * 0.9);
    }
    // Out to the surface.
    for (let i = 0; i < 60 && this.dist(p.x, p.y, p.z) < 0.12; i++) p.addScaledVector(out, 0.12);
    this.onDust?.(p, 0.35);
    for (let n = 2 + Math.floor(Math.random() * 6); n > 0; n--) {
      const r = Math.min(0.17, 0.025 * (1 - 0.97 * Math.random()) ** -0.6), i = this.next;
      this.next = (this.next + 1) % CRUMBS;
      const at = p.clone().add(new THREE.Vector3((Math.random() - 0.5) * 0.7, (Math.random() - 0.3) * 0.5, (Math.random() - 0.5) * 0.7)).addScaledVector(out, r);
      const w = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(9);
      this.loose[i] = { p: at, v: out.clone().multiplyScalar(0.25 + 0.5 * Math.random()), q: new THREE.Quaternion().random(), w, r, live: true, foot: this.height(p.x, p.z) };
      this.mesh.count = Math.max(this.mesh.count, i + 1);
    }
  }
}
