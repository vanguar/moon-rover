import * as THREE from 'three';
import type { Ground } from './ground';
import { TOUCH } from './device';
import { hash2, noise2, rng, smooth } from './noise';
import { stoneMaterial } from './shaders';

type P2 = [number, number];
const CHUNK = 12;
/** Slabs are built out to here; beyond, the ground shader paints them. */
const REACH = TOUCH ? 80 : 125;
/** Nothing natural under the landing ring. */
const CLEAR = 1.0;

/** Keep the part of a convex polygon nearer to a than to b. */
function clip(poly: P2[], a: P2, b: P2): P2[] {
  const mx = (a[0] + b[0]) / 2, mz = (a[1] + b[1]) / 2, nx = b[0] - a[0], nz = b[1] - a[1];
  const side = (p: P2) => (p[0] - mx) * nx + (p[1] - mz) * nz;
  const out: P2[] = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length], sp = side(p), sq = side(q);
    if (sp <= 0) out.push(p);
    if (sp < 0 !== sq < 0) {
      const t = sp / (sp - sq);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
  }
  return out;
}

/** A slab as the feet find it: outline radius by angle, top plane. */
interface Flag { x: number; z: number; r: number; line: P2[]; turn: number; up: number; tx: number; tz: number; seed: number }

class Builder {
  flags: Flag[] = [];
  pos: number[] = [];
  info: number[] = [];
  col: number[] = [];
  idx: number[] = [];

  /**
   * One slab: an outline around (cx, cz), its broken edge and rough top.
   * up = height of the top above the soil, (tx, tz) = tilt.
   */
  slab(g: Ground, ox: number, oz: number, cx: number, cz: number, line: P2[], base: number, up: number, tx: number, tz: number, seed: number, tone: number, rings: number): void {
    const n = line.length;
    this.flags.push({ x: cx, z: cz, r: Math.sqrt(Math.max(...line.map((p) => p[0] * p[0] + p[1] * p[1]))), line, turn: Math.atan2(line[0][1], line[0][0]), up, tx, tz, seed });
    const sy = hash2(Math.round(cx * 100), Math.round(cz * 100), 5);
    const put = (x: number, z: number, h: number) => {
      this.pos.push(x - ox, g.height(x, z) + h, z - oz);
      this.info.push(h, sy, 0);
      this.col.push(tone, tone * 0.99, tone * 0.97);
    };
    const top = (x: number, z: number) => up + tx * (x - cx) + tz * (z - cz) + 0.022 * (noise2(x * 4.3, z * 4.3, seed) - 0.5) + 0.01 * (noise2(x * 13, z * 13, seed + 1) - 0.5);
    const ring = (k: number, h: (x: number, z: number) => number) => {
      for (const [dx, dz] of line) {
        const x = cx + dx * k, z = cz + dz * k;
        put(x, z, h(x, z));
      }
    };
    const join = (a: number, b: number) => {
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        this.idx.push(a + i, b + i, a + j, a + j, b + i, b + j);
      }
    };
    const size = Math.sqrt(line.reduce((s, p) => s + p[0] * p[0] + p[1] * p[1], 0) / n);
    const bev = 1 - Math.min(0.12, 0.012 / size);
    // Edge: undercut and stepped a little where a bed is softer.
    let s = this.pos.length / 3;
    const steps = rings > 3 ? [[1.0 + 0.02 / size, 0], [0.985 + 0.02 * sy, 0.45], [1.0, 0.62], [0.995, 0.88]] : [[1, 0], [1, 0.88]];
    for (const [k, f] of steps) ring(k, (x, z) => base + (top(x, z) - base) * f);
    for (let r = 0; r < steps.length - 1; r++) join(s + r * n, s + (r + 1) * n);
    // Top: its own vertices, so the edge stays crisp.
    s = this.pos.length / 3;
    ring(0.995, (x, z) => base + (top(x, z) - base) * 0.88);
    ring(bev, top);
    for (let r = 1; r < rings; r++) ring(bev * (1 - r / rings), top);
    for (let r = 0; r < rings; r++) join(s + r * n, s + (r + 1) * n);
    const c = this.pos.length / 3, last = s + rings * n;
    put(cx, cz, top(cx, cz));
    for (let i = 0; i < n; i++) this.idx.push(last + i, c, last + ((i + 1) % n));
  }

  geometry(): THREE.BufferGeometry {
    const b = new THREE.BufferGeometry();
    b.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    b.setAttribute('aInfo', new THREE.Float32BufferAttribute(this.info, 3));
    b.setAttribute('aTint', new THREE.Float32BufferAttribute(this.col, 3));
    b.setIndex(this.idx);
    b.computeVertexNormals();
    return b;
  }
}

/** Convex cell -> broken natural outline of n points around the origin. */
function outline(poly: P2[], cx: number, cz: number, n: number, gap: number, seed: number): P2[] {
  const out: P2[] = [];
  const turn = hash2(seed, 3, 9) * 6.28;
  for (let i = 0; i < n; i++) {
    const a = turn + (i / n) * Math.PI * 2, dx = Math.cos(a), dz = Math.sin(a);
    // Distance to the polygon edge along this ray (a soft minimum rounds the corners).
    let inv = 0;
    for (let k = 0; k < poly.length; k++) {
      const p = poly[k], q = poly[(k + 1) % poly.length];
      let nx = q[1] - p[1], nz = p[0] - q[0];
      const l = Math.hypot(nx, nz);
      if (l < 1e-6) continue;
      nx /= l; nz /= l;
      let d = (p[0] - cx) * nx + (p[1] - cz) * nz;
      if (d < 0) { d = -d; nx = -nx; nz = -nz; }
      const c = dx * nx + dz * nz;
      if (c > 1e-4) inv += (c / Math.max(d - gap, 0.015)) ** 14;
    }
    let r = 1 / inv ** (1 / 14);
    const x = cx + dx * r, z = cz + dz * r;
    // Broken, not sawn: chips of every size.
    r *= 1 + 0.2 * (noise2(x * 2.7, z * 2.7, seed) - 0.5);
    r += 0.07 * (noise2(x * 9, z * 9, seed + 1) - 0.5) + 0.03 * (noise2(x * 28, z * 28, seed + 2) - 0.5);
    r = Math.max(r, 0.02);
    out.push([dx * r, dz * r]);
  }
  return out;
}

/** An outcrop of bedded rock, split into flags that still nearly fit together. */
function outcrop(b: Builder, g: Ground, ix: number, iz: number, cell: number, ox: number, oz: number, lod: number): void {
  const r = rng(ix, iz, 101);
  const x0 = (ix + r()) * cell, z0 = (iz + r()) * cell;
  const keep = r();
  if (keep > 0.12 + 0.95 * g.bedrock(x0, z0)) return;
  const size = 0.5 + 1.0 * r() ** 1.6, R = 1.1 + 3.4 * r() ** 1.5;
  const turn = r() * 6.28, ca = Math.cos(turn), sa = Math.sin(turn), stretch = 1 + 0.7 * r();
  const m = Math.ceil(R / size) + 1;
  const sites: P2[] = [];
  for (let j = -m; j <= m; j++)
    for (let i = -m; i <= m; i++) {
      const u = (i + (r() - 0.5) * 1.15) * size * stretch, v = (j + (r() - 0.5) * 1.15) * size;
      sites.push([x0 + ca * u - sa * v, z0 + sa * u + ca * v]);
    }
  const dipX = (r() - 0.5) * 0.07, dipZ = (r() - 0.5) * 0.07, lift = 0.02 + 0.06 * r();
  const n = [46, 22, 10][lod], rings = [6, 2, 1][lod];
  const tone0 = 0.82 + 0.3 * r();
  for (let k = 0; k < sites.length; k++) {
    const q1 = r(), q2 = r(), q3 = r(), q4 = r(), q5 = r();
    const [sx, sz] = sites[k];
    const far = Math.hypot(sx - x0, sz - z0) / (R * (0.6 + 0.8 * noise2(sx * 0.6, sz * 0.6, 88)));
    if (far > 1 || q1 < 0.1 + 0.5 * far * far || Math.hypot(sx, sz) < CLEAR + size * 0.8) continue;
    let poly: P2[] = [[sx - 3, sz - 3], [sx + 3, sz - 3], [sx + 3, sz + 3], [sx - 3, sz + 3]];
    for (let o = 0; o < sites.length; o++) {
      if (o === k || Math.hypot(sites[o][0] - sx, sites[o][1] - sz) > size * 4.5) continue;
      poly = clip(poly, sites[k], sites[o]);
    }
    if (poly.length < 3) continue;
    let cx = 0, cz = 0;
    for (const p of poly) { cx += p[0] / poly.length; cz += p[1] / poly.length; }
    const seed = Math.floor(q2 * 60000);
    const up = lift + 0.045 * q3 - 0.03 * far;
    const tx = dipX + (q4 - 0.5) * 0.06, tz = dipZ + (q5 - 0.5) * 0.06;
    b.slab(g, ox, oz, cx, cz, outline(poly, cx, cz, n, 0.012 + 0.035 * q4, seed), -0.12, up, tx, tz, seed, tone0 * (0.9 + 0.2 * q5), rings);
    // Here and there the next bed is still in place on top.
    if (q2 > 0.72 && size > 0.6) {
      const f = 0.45 + 0.3 * q3;
      const mx = cx + (q4 - 0.5) * size * 0.35, mz = cz + (q5 - 0.5) * size * 0.35;
      const moved = poly.map(([x, z]) => [mx + (x - cx) * f, mz + (z - cz) * f] as P2);
      const low = up + tx * (mx - cx) + tz * (mz - cz);
      b.slab(g, ox, oz, mx, mz, outline(moved, mx, mz, n, 0.01, seed + 7), low - 0.03, low + 0.03 + 0.045 * q5, tx + (q3 - 0.8) * 0.05, tz, seed + 7, tone0 * (0.95 + 0.2 * q3), rings);
    }
  }
}

/** Angular fragment, unit size, flattened; its lower part sits in the soil. */
function chip(seed: number, detail: number, flat: number): THREE.BufferGeometry {
  const r = rng(seed, 7, 303);
  const src = new THREE.IcosahedronGeometry(1, detail);
  const cuts = Array.from({ length: 9 }, () => {
    const n = new THREE.Vector3(r() * 2 - 1, r() * 2 - 1, r() * 2 - 1).normalize();
    return { n, d: 0.5 + 0.38 * r() };
  });
  const p = src.getAttribute('position');
  const v = new THREE.Vector3();
  const sx = 0.75 + 0.5 * r(), sz = 0.6 + 0.5 * r();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    for (const c of cuts) {
      const e = v.dot(c.n) - c.d;
      if (e > 0) v.addScaledVector(c.n, -e);
    }
    p.setXYZ(i, v.x * sx, v.y * flat, v.z * sz);
  }
  src.computeVertexNormals(); // (not indexed: every facet keeps its own normal)
  const n = p.count, info = new Float32Array(n * 3), col = new Float32Array(n * 3).fill(0.6 + 0.65 * r());
  src.setAttribute('aInfo', new THREE.BufferAttribute(info, 3));
  src.setAttribute('aTint', new THREE.BufferAttribute(col, 3));
  return src;
}

/** Loose stones of one size class around the camera, sown cell by cell. */
const KINDS = 8;
class Scatter {
  readonly group = new THREE.Group();
  private meshes: THREE.InstancedMesh[] = [];
  private cells = new Map<string, Float32Array[]>();
  private at = '';

  constructor(
    private g: Ground, /** Slab top above the soil at a point, 0 = none. */ private slabAt: (x: number, z: number) => number, private seed: number, private cell: number, private reach: number,
    private perM2: number, private rMin: number, private rMax: number,
    /** Finer shapes nearer than this, m. */
    private split: number, detail: number, max: number,
  ) {
    const mat = stoneMaterial(reach);
    for (let i = 0; i < (split ? 2 : 1) * KINDS; i++) {
      const k = i % KINDS;
      const m = new THREE.InstancedMesh(chip(seed * 100 + k, i < KINDS ? detail : 0, 0.42 + 0.05 * (k % 5)), mat, max);
      m.count = 0;
      m.frustumCulled = false;
      this.meshes.push(m);
      this.group.add(m);
    }
  }

  private sow(ix: number, iz: number): Float32Array[] {
    const r = rng(ix, iz, this.seed), out: number[][] = Array.from({ length: KINDS }, () => []);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
    const n = Math.round(this.perM2 * this.cell * this.cell * 1.6);
    for (let k = 0; k < n; k++) {
      const x = (ix + r()) * this.cell, z = (iz + r()) * this.cell;
      const keep = r(), s0 = r(), yaw = r() * 6.28, a = r(), b = r(), c = r(), v = Math.floor(r() * KINDS);
      const patch = smooth(0.25, 0.72, 0.6 * noise2(x / 1.7, z / 1.7, 401) + 0.4 * noise2(x / 6, z / 6, 402));
      if (keep > 0.12 + 0.6 * patch + 0.28 * this.g.bedrock(x, z) || Math.hypot(x, z) < CLEAR) continue;
      // Many small, few large.
      const s = Math.min(this.rMax, this.rMin * (1 - s0 * 0.995) ** -0.62);
      e.set((a - 0.5) * 0.7, yaw, (b - 0.5) * 0.7);
      q.setFromEuler(e);
      // Where a slab lies the stone is on it, or (mostly) not there at all.
      const slab = this.slabAt(x, z);
      if (slab > 0 && b > 0.3) continue;
      const y = this.g.height(x, z) + slab + s * (slab > 0 ? 0.16 : 0.02 + 0.2 * c);
      m.compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(s, s * (0.75 + 0.5 * a), s));
      out[v].push(...m.elements);
    }
    return out.map((l) => new Float32Array(l));
  }

  /** Top of a stone lying at (x, z), or -Infinity. */
  top(x: number, z: number): number {
    const c = this.cells.get(`${Math.floor(x / this.cell)},${Math.floor(z / this.cell)}`);
    let h = -Infinity;
    if (c)
      for (const a of c)
        for (let k = 0; k < a.length; k += 16) {
          const dx = a[k + 12] - x, dz = a[k + 14] - z, s = Math.hypot(a[k], a[k + 1], a[k + 2]);
          if (s > 0.05 && dx * dx + dz * dz < s * s * 0.6) h = Math.max(h, a[k + 13] + s * 0.35);
        }
    return h;
  }

  update(x: number, z: number): boolean {
    const cx = Math.floor(x / this.cell), cz = Math.floor(z / this.cell), key = `${cx},${cz}`;
    if (key === this.at) return false;
    this.at = key;
    const n = Math.ceil(this.reach / this.cell);
    const count = this.meshes.map(() => 0), used = new Set<string>();
    for (let j = -n; j <= n; j++)
      for (let i = -n; i <= n; i++) {
        if (Math.hypot(Math.max(Math.abs(i) - 1, 0), Math.max(Math.abs(j) - 1, 0)) * this.cell > this.reach) continue;
        const k = `${cx + i},${cz + j}`;
        used.add(k);
        let c = this.cells.get(k);
        if (!c) this.cells.set(k, (c = this.sow(cx + i, cz + j)));
        const far = this.split && Math.hypot(i, j) * this.cell > this.split ? KINDS : 0;
        c.forEach((a, w) => {
          const v = w + far, m = this.meshes[v], take = Math.min(m.instanceMatrix.count - count[v], a.length / 16);
          (m.instanceMatrix.array as Float32Array).set(a.subarray(0, take * 16), count[v] * 16);
          count[v] += take;
        });
      }
    for (const k of this.cells.keys()) if (!used.has(k)) this.cells.delete(k);
    this.meshes.forEach((m, v) => {
      m.count = count[v];
      m.instanceMatrix.needsUpdate = true;
    });
    return true;
  }
}

export class Stones {
  readonly group = new THREE.Group();
  private chunks = new Map<string, { mesh: THREE.Mesh; lod: number; flags: Flag[] }>();
  /** Whether the last surface() found rock. */
  onRock = false;
  private mat = stoneMaterial();
  private scatters: Scatter[];

  constructor(private g: Ground) {
    this.scatters = [
      new Scatter(g, (x, z) => this.slabTop(x, z), 501, 2, TOUCH ? 6.5 : 9.5, TOUCH ? 32 : 44, 0.008, 0.035, 3.2, 1, 2600),
      new Scatter(g, (x, z) => this.slabTop(x, z), 502, 4, TOUCH ? 32 : 44, TOUCH ? 1.1 : 1.5, 0.03, 0.2, 9, 2, 2200),
    ];
    for (const s of this.scatters) this.group.add(s.group);
  }

  /** Height of what a foot would stand on: soil, slab or stone (built within REACH). */
  surface(x: number, z: number): number {
    const h = this.slabTop(x, z);
    return Math.max(this.g.height(x, z) + h, this.scatters[1].top(x, z));
  }

  private slabTop(x: number, z: number): number {
    let h = 0;
    this.onRock = false;
    const cx = Math.floor(x / CHUNK), cz = Math.floor(z / CHUNK);
    for (let j = cz - 1; j <= cz + 1; j++)
      for (let i = cx - 1; i <= cx + 1; i++) {
        const c = this.chunks.get(`${i},${j}`);
        if (!c) continue;
        for (const f of c.flags) {
          const dx = x - f.x, dz = z - f.z, d2 = dx * dx + dz * dz;
          if (d2 > f.r * f.r) continue;
          const n = f.line.length, a = (((Math.atan2(dz, dx) - f.turn) / (Math.PI * 2) + 2) % 1) * n;
          const p = f.line[Math.floor(a) % n], q = f.line[(Math.floor(a) + 1) % n], t = a - Math.floor(a);
          if (Math.sqrt(d2) > Math.hypot(p[0], p[1]) * (1 - t) + Math.hypot(q[0], q[1]) * t) continue;
          const top = f.up + f.tx * dx + f.tz * dz + 0.022 * (noise2(x * 4.3, z * 4.3, f.seed) - 0.5);
          if (top > h) {
            h = top;
            this.onRock = true;
          }
        }
      }
    return h;
  }

  /** Build what is missing around (x, z), at most `budget` ms; changed = something new near the camera. */
  update(x: number, z: number, budget: number): { changed: boolean; done: boolean } {
    let changed = false;
    const t0 = performance.now();
    const cx = Math.floor(x / CHUNK), cz = Math.floor(z / CHUNK), n = Math.ceil(REACH / CHUNK);
    const want: { k: string; i: number; j: number; d: number; lod: number }[] = [];
    for (let j = cz - n; j <= cz + n; j++)
      for (let i = cx - n; i <= cx + n; i++) {
        const dx = Math.max(i * CHUNK - x, x - (i + 1) * CHUNK, 0), dz = Math.max(j * CHUNK - z, z - (j + 1) * CHUNK, 0), d = Math.hypot(dx, dz);
        if (d > REACH) continue;
        const k = `${i},${j}`, c = this.chunks.get(k);
        let lod = d < (TOUCH ? 2.5 : 5) ? 0 : d < (TOUCH ? 16 : 26) ? 1 : 2;
        if (c && c.lod < lod && d < [0, TOUCH ? 5 : 9, TOUCH ? 21 : 32][lod]) lod = c.lod; // no flicker at a border
        if (!c || c.lod !== lod) want.push({ k, i, j, d, lod });
      }
    want.sort((a, b) => a.d - b.d);
    for (const w of want) {
      const b = new Builder(), cell = 6, per = CHUNK / cell; // (an outcrop may reach into the next chunk)
      for (let j = 0; j < per; j++) for (let i = 0; i < per; i++) outcrop(b, this.g, w.i * per + i, w.j * per + j, cell, w.i * CHUNK, w.j * CHUNK, w.lod);
      const old = this.chunks.get(w.k);
      if (old) {
        this.group.remove(old.mesh);
        old.mesh.geometry.dispose();
      }
      const mesh = new THREE.Mesh(b.geometry(), this.mat);
      mesh.position.set(w.i * CHUNK, 0, w.j * CHUNK);
      this.group.add(mesh);
      this.chunks.set(w.k, { mesh, lod: w.lod, flags: b.flags });
      if (w.d < 14) changed = true;
      if (performance.now() - t0 > budget) return { changed, done: false };
    }
    for (const [k, c] of this.chunks) {
      const [i, j] = k.split(',').map(Number);
      if (Math.hypot((i + 0.5) * CHUNK - x, (j + 0.5) * CHUNK - z) < REACH + CHUNK * 1.5) continue;
      this.group.remove(c.mesh);
      c.mesh.geometry.dispose();
      this.chunks.delete(k);
    }
    // (Loose stones after the slabs they may lie on.)
    for (const s of this.scatters) changed = s.update(x, z) || changed;
    return { changed, done: true };
  }
}
