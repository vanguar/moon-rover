import * as THREE from 'three';
import { mergeVertices, toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Ground } from './ground';
import { TOUCH } from './device';
import { hash2, len, noise2, rng, smooth } from './noise';
import { noise3 } from './lakeplan';
import { cliffDist } from './cliffplan';
import { zone } from './places';
import { rockD } from './riverplan';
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
      const l = len(nx, nz);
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
  const o = zone(x0, z0);
  if (cliffDist(x0, z0) > -1.5 && cliffDist(x0, z0) < 6) return; // (an outcrop is up to 4.5 m wide)
  if (rockD(x0, z0) > -4.5 && rockD(x0, z0) < 11) return;
  if (o.lake > 0.45 || keep > 0.12 * (1 - o.dune) + 0.95 * g.bedrock(x0, z0)) return;
  if (Math.abs(g.height(x0 + 1, z0) - g.height(x0 - 1, z0)) + Math.abs(g.height(x0, z0 + 1) - g.height(x0, z0 - 1)) > 1.1) return; // (no flags hang on a steep bank)
  const size = 0.5 + 1.0 * r() ** 1.6, R = 1.1 + 3.4 * r() ** 1.5;
  const turn = r() * 6.28, ca = Math.cos(turn), sa = Math.sin(turn), stretch = 1 + 0.7 * r();
  const m = Math.ceil(R / size) + 1;
  const sites: P2[] = [];
  for (let j = -m; j <= m; j++)
    for (let i = -m; i <= m; i++) {
      const u = (i + (r() - 0.5) * 1.15) * size * stretch, v = (j + (r() - 0.5) * 1.15) * size;
      sites.push([x0 + ca * u - sa * v, z0 + sa * u + ca * v]);
    }
  const dipX = (r() - 0.5) * 0.07, dipZ = (r() - 0.5) * 0.07, lift = 0.02 + 0.06 * r() + 0.16 * o.ledge * hash2(ix, iz, 102); // (thick beds at a step)
  const n = [46, 22, 10, 6][lod], rings = [6, 2, 1, 1][lod];
  const tone0 = 0.82 + 0.3 * r();
  for (let k = 0; k < sites.length; k++) {
    const q1 = r(), q2 = r(), q3 = r(), q4 = r(), q5 = r();
    const [sx, sz] = sites[k];
    const far = Math.hypot(sx - x0, sz - z0) / (R * (0.6 + 0.8 * noise2(sx * 0.6, sz * 0.6, 88)));
    if (far > 1 || q1 < 0.1 + 0.5 * far * far || Math.hypot(sx, sz) < CLEAR + size * 0.8) continue;
    let poly: P2[] = [[sx - 3, sz - 3], [sx + 3, sz - 3], [sx + 3, sz + 3], [sx - 3, sz + 3]];
    for (let q = 0; q < sites.length; q++) {
      if (q === k || len(sites[q][0] - sx, sites[q][1] - sz) > size * 4.5) continue;
      poly = clip(poly, sites[k], sites[q]);
    }
    if (poly.length < 3) continue;
    let cx = 0, cz = 0;
    for (const p of poly) { cx += p[0] / poly.length; cz += p[1] / poly.length; }
    // (Nor does a flag of an outcrop that reaches out over a bank.)
    if (x0 * x0 + z0 * z0 > 1024 && Math.abs(g.height(cx + 0.6, cz) - g.height(cx - 0.6, cz)) + Math.abs(g.height(cx, cz + 0.6) - g.height(cx, cz - 0.6)) > 0.8) continue;
    const seed = Math.floor(q2 * 60000);
    const up = lift + 0.045 * q3 - 0.03 * far;
    const tx = dipX + (q4 - 0.5) * 0.06, tz = dipZ + (q5 - 0.5) * 0.06;
    b.slab(g, ox, oz, cx, cz, outline(poly, cx, cz, n, 0.012 + 0.035 * q4, seed), lod > 1 ? -0.3 : -0.12, up, tx, tz, seed, tone0 * (0.9 + 0.2 * q5), rings);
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
export function chip(seed: number, detail: number, flat: number, sharp = false): THREE.BufferGeometry {
  const r = rng(seed, 7, 303);
  const src = new THREE.IcosahedronGeometry(1, detail);
  const cuts = Array.from({ length: sharp ? 17 : 9 }, () => {
    const n = new THREE.Vector3(r() * 2 - 1, r() * 2 - 1, r() * 2 - 1).normalize();
    return { n, d: sharp ? 0.4 + 0.36 * r() : 0.5 + 0.38 * r() };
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

const UP = new THREE.Vector3(0, 1, 0), LIE = new THREE.Vector3(), TILT = new THREE.Quaternion();
/**
 * How a stone of size s comes to lie at (x, z): its turn q leans with the slope, and it goes down until no side of it
 * stands clear of the ground. Returns how far down, m.
 */
export function lay(height: (x: number, z: number) => number, x: number, z: number, s: number, q: THREE.Quaternion): number {
  const d = 0.8 * s, h = height(x, z), gx = (height(x + d, z) - height(x - d, z)) / (2 * d), gz = (height(x, z + d) - height(x, z - d)) / (2 * d);
  const steep = len(gx, gz), k = Math.min(1, 0.95 / (steep || 1));
  q.premultiply(TILT.setFromUnitVectors(UP, LIE.set(-gx * k, 1, -gz * k).normalize()));
  let sink = 0;
  for (let a = 0, all = s > 0.25 ? 8 : 4; a < all; a++) {
    const dx = 0.85 * s * Math.sin((a / all) * 6.2832), dz = 0.85 * s * Math.cos((a / all) * 6.2832);
    sink = Math.max(sink, h + k * (gx * dx + gz * dz) - height(x + dx, z + dz));
  }
  return Math.min(0.75 * s, sink + 0.1 * s * Math.min(1, 2 * steep));
}
/** Larger than this, m, a piece of debris is a boulder, not a chip of a few planes. */
export const HEAVY = 0.24;
/** A boulder for the heaps under cliffs: the colour of the wall it came from, none of its own. */
export function heavy(seed: number, flat: number): THREE.BufferGeometry {
  const g = boulder(seed, TOUCH ? 4 : 6, flat, [0, 4, 2, 0, 4, 2, 0][seed % 7]), i = g.getAttribute('aInfo') as THREE.BufferAttribute;
  for (let k = 0; k < i.count; k++) i.setY(k, 0);
  return g;
}

/**
 * Rocks of five kinds, in the order the shader draws them (rockFace in shaders.ts): 0 platy, 1 lava full of gas bubbles,
 * 2 rubble grown together, 3 worn by blown sand, 4 split along veins. Shape follows the kind.
 */
export const ROCKS = [0, 1, 2, 3, 4, 1, 3, 0];
/** A boulder of unit size: planes of breakage first, then what time has done to them. */
export function boulder(seed: number, detail: number, flat: number, kind: number): THREE.BufferGeometry {
  const r = rng(seed, 11, 307);
  const src = new THREE.IcosahedronGeometry(1, detail);
  const cuts = Array.from({ length: [15, 16, 16, 15, 18][kind] }, () => ({ n: new THREE.Vector3(r() * 2 - 1, (r() * 2 - 1) * (kind === 0 ? 0.35 : 1), r() * 2 - 1).normalize(), d: [0.46, 0.52, 0.52, 0.5, 0.4][kind] + 0.36 * r() }));
  const round = [0.012, 0.025, 0.028, 0.032, 0.010][kind], sx = 0.8 + 0.45 * r(), sz = 0.65 + 0.45 * r(), o = 60 * r(), tilt = 0.35 * (r() - 0.5), bed = 0.13 + 0.08 * r();
  const p = src.getAttribute('position'), v = new THREE.Vector3(), d = new THREE.Vector3(), n3 = (f: number, s: number) => noise3(d.x * f + o + s, d.y * f + s, d.z * f - o);
  for (let i = 0; i < p.count; i++) {
    d.fromBufferAttribute(p, i).normalize();
    // Distance to the nearest plane along this direction; a soft minimum wears the arrises down.
    let sum = Math.exp(-1.22 / round); // (hardly anything of the ball is left)
    for (const c of cuts) {
      const e = d.dot(c.n);
      if (e > 0.05) sum += Math.exp(-Math.min(3, (c.d + 0.07 * n3(2.1, 3)) / e) / round);
    }
    let R = -round * Math.log(sum);
    v.copy(d).multiplyScalar(R);
    const grain = n3(3.1, 7), fine = n3(7.7, 19), chips = Math.abs(n3(4.6, 31)) - Math.abs(n3(4.6, 47));
    if (kind === 0 || kind === 4) {
      // Beds of unequal hardness: the soft ones recede, whole plates are gone here and there.
      const b = (v.y + tilt * v.x + 0.05 * grain) / bed, k = Math.floor(b), t = b - k, hard = hash2(k + 50, seed, 311);
      const in1 = (kind === 0 ? 0.10 : 0.05) * hard + 0.022 * (1 - smooth(0, 0.16, Math.min(t, 1 - t)));
      const side = 1 - Math.abs(d.y) ** 3;
      v.x *= 1 - in1 * side;
      v.z *= 1 - in1 * side;
      R = 1 + 0.05 * grain + 0.10 * chips + 0.03 * fine;
    } else if (kind === 1) R = 1 + 0.08 * grain + 0.09 * chips - 0.07 * smooth(0.12, 0.4, n3(5.2, 71)) + 0.03 * fine;
    else if (kind === 2) R = 1 + 0.08 * grain + 0.08 * chips + 0.045 * smooth(-0.1, 0.3, n3(4.2, 83)) + 0.03 * fine;
    // Hollows drawn out along the wind, sharp rims between them.
    else R = 1 + 0.07 * grain + 0.09 * chips - 0.10 * smooth(0.0, 0.42, noise3(d.x * 1.9 + o, d.y * 4.6, d.z * 4.6 + o)) + 0.015 * fine;
    v.multiplyScalar(R);
    p.setXYZ(i, v.x * sx, v.y * flat, v.z * sz);
  }
  const g = toCreasedNormals(src, 0.5), n = g.getAttribute('position').count, info = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) info[i * 3 + 1] = kind + 1; // (0: no kind of its own)
  g.setAttribute('aInfo', new THREE.BufferAttribute(info, 3));
  g.setAttribute('aTint', new THREE.BufferAttribute(new Float32Array(n * 3).fill(0.85 + 0.3 * r()), 3));
  g.deleteAttribute('uv');
  return mergeVertices(g, 1e-5); // (shared corners are worked out once: half the cost)
}

export interface Block {
  x: number; y: number; z: number; /** Size (half width), m. */ s: number;
  /** Its top as drawn: heights on a grid of TOPS x TOPS over 2.8 s, -1e9 beside it. */
  top?: Float32Array;
}
const TOPS = 22, SPAN = 1.4;
/** What is seen of a stone from above, drawn into a small height map. */
function topOf(g: THREE.BufferGeometry, m: Float32Array, k: number, s: number): Float32Array {
  const out = new Float32Array(TOPS * TOPS).fill(-1e9), a = g.getAttribute('position').array, idx = g.index!.array, n = a.length / 3, q = new Float32Array(n * 3), f = (TOPS - 1) / (2 * SPAN * s);
  for (let i = 0; i < n; i++) {
    const x = a[i * 3], y = a[i * 3 + 1], z = a[i * 3 + 2];
    q[i * 3] = (m[k] * x + m[k + 4] * y + m[k + 8] * z + SPAN * s) * f;
    q[i * 3 + 1] = m[k + 1] * x + m[k + 5] * y + m[k + 9] * z + m[k + 13];
    q[i * 3 + 2] = (m[k + 2] * x + m[k + 6] * y + m[k + 10] * z + SPAN * s) * f;
  }
  for (let t = 0; t < idx.length; t += 3) {
    const A = idx[t] * 3, B = idx[t + 1] * 3, C = idx[t + 2] * 3, bx = q[B] - q[A], bz = q[B + 2] - q[A + 2], cx = q[C] - q[A], cz = q[C + 2] - q[A + 2], area = bx * cz - bz * cx;
    if (area > -1e-6) continue; // (faces down)
    for (let j = Math.max(0, Math.ceil(Math.min(q[A + 2], q[B + 2], q[C + 2]))); j <= Math.min(TOPS - 1, Math.max(q[A + 2], q[B + 2], q[C + 2])); j++)
      for (let i = Math.max(0, Math.ceil(Math.min(q[A], q[B], q[C]))); i <= Math.min(TOPS - 1, Math.max(q[A], q[B], q[C])); i++) {
        const u = ((i - q[A]) * cz - (j - q[A + 2]) * cx) / area, v = (bx * (j - q[A + 2]) - bz * (i - q[A])) / area;
        if (u < -1e-4 || v < -1e-4 || u + v > 1.0001) continue;
        const o = j * TOPS + i;
        out[o] = Math.max(out[o], q[A + 1] + u * (q[B + 1] - q[A + 1]) + v * (q[C + 1] - q[A + 1]));
      }
  }
  return out;
}
/** Height of a stone at a point, or -Infinity. */
function onTop(b: Block, x: number, z: number): number {
  const f = (TOPS - 1) / (2 * SPAN * b.s), u = (x - b.x + SPAN * b.s) * f, v = (z - b.z + SPAN * b.s) * f, i = Math.floor(u), j = Math.floor(v);
  if (i < 0 || j < 0 || i >= TOPS - 1 || j >= TOPS - 1) return -Infinity;
  const t = b.top!, o = j * TOPS + i, p = u - i, q = v - j, a = t[o], c = t[o + 1], d = t[o + TOPS], e = t[o + TOPS + 1];
  if (a < -1e8 || c < -1e8 || d < -1e8 || e < -1e8) return t[Math.round(v) * TOPS + Math.round(u)] > -1e8 ? t[Math.round(v) * TOPS + Math.round(u)] : -Infinity;
  return (a * (1 - p) + c * p) * (1 - q) + (d * (1 - p) + e * p) * q;
}

/** Which way the camera looks: only stones in sight are drawn. half = half the width of the view, rad; 9 = all round. */
export interface Sight { yaw: number; half: number }
const turned = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
/** Nearer than this, m, every stone stays, seen or not: the map of light needs it (of the pebbles only the nearest). */
const ALWAYS = 15, PEBBLES = 4.5;

/** Loose stones of one size class around the camera, sown cell by cell. */
const KINDS = 8;
class Scatter {
  readonly group = new THREE.Group();
  private meshes: THREE.InstancedMesh[] = [];
  private cells = new Map<string, Float32Array[]>();
  /** Blocks whose tops have been worked out. */
  private known = new Map<string, Block>();
  private at = '';
  private seen: Sight = { yaw: 0, half: 9 };

  constructor(
    private g: Ground, /** Slab top above the soil at a point, 0 = none. */ private slabAt: (x: number, z: number) => number, private seed: number, private cell: number, private reach: number,
    private perM2: number, private rMin: number, private rMax: number,
    /** Up to these distances, m, a finer shape; how fine each is, the last one beyond them all. */
    private split: number[], detail: number[], max: number,
    /** Blocks: only where rock has broken down, and chunkier. */
    private blocks = false,
  ) {
    const mat = stoneMaterial(reach, perM2 < 5);
    for (let i = 0; i < detail.length * KINDS; i++) {
      const k = i % KINDS;
      const m = new THREE.InstancedMesh(perM2 < 5 ? boulder(seed * 100 + k, detail[Math.floor(i / KINDS)], (blocks ? 0.68 : 0.56) + 0.05 * (k % 5), ROCKS[k]) : chip(seed * 100 + k, detail[Math.floor(i / KINDS)], 0.42 + 0.05 * (k % 5)), mat, max);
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
      const keep = r(), s0 = r(), yaw = r() * 6.28, a = r(), b = r(), c = r(), any = r();
      // Mostly the rock of the neighbourhood, with strays.
      const v = Math.floor(KINDS * (c > 0.45 ? Math.min(0.999, Math.max(0, 1.7 * noise2(x / 34, z / 34, 403) - 0.35 + 0.2 * (any - 0.5))) : any));
      const patch = smooth(0.25, 0.72, 0.6 * noise2(x / 1.7, z / 1.7, 401) + 0.4 * noise2(x / 6, z / 6, 402));
      const o = zone(x, z);
      if (o.wall || (o.cave && this.blocks)) continue;
      if (keep > (this.blocks ? (x * x + z * z < 1400 ? -1 : 0.015 * (1 - o.lake)) + o.talus * (0.35 + 0.75 * patch) : (0.12 + 0.6 * patch + 0.28 * this.g.bedrock(x, z)) * (1 - 0.88 * o.dune) * (1 - 0.93 * smooth(0.3, 0.75, o.lake)) + 0.3 * o.talus) || len(x, z) < CLEAR) continue;
      // Many small, few large.
      const s = Math.min(this.rMax, this.rMin * (1 - s0 * 0.995) ** -0.62);
      if (this.blocks && s > 0.36 && cliffDist(x, z) > -4.2) continue; // (the way along the foot and through the cleft stays open)
      e.set((a - 0.5) * 0.7, yaw, (b - 0.5) * 0.7);
      q.setFromEuler(e);
      // Where a slab lies the stone is on it, or (mostly) not there at all.
      const slab = this.slabAt(x, z);
      if (slab > 0 && b > (this.blocks ? 0.7 : 0.3)) continue;
      // On a slope it lies the way the slope goes, and deeper on a crest: else its lower side hangs in the air.
      // (Not round the landing spot: that ground is as the photographs have it.)
      let sink = this.blocks && s > 0.25 ? 0.55 * Math.min(0.7 * s, Math.abs(this.g.height(x + s, z) - this.g.height(x - s, z)) / 2 + Math.abs(this.g.height(x, z + s) - this.g.height(x, z - s)) / 2) : 0;
      if (s > 0.1 && !slab && x * x + z * z > 1024) {
        sink = lay((x, z) => this.g.height(x, z), x, z, s, q);
      }
      const y = this.g.height(x, z) + slab + s * (this.blocks ? 0.22 * c - 0.1 : slab > 0 ? 0.16 : 0.02 + 0.2 * c) // (blocks sit deep: no overhang, on a slope deeper still)
        - sink;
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

  /** Stones larger than `min` within r of (x, z). */
  around(x: number, z: number, r: number, min: number): Block[] {
    const out: Block[] = [], n = Math.ceil(r / this.cell), cx = Math.floor(x / this.cell), cz = Math.floor(z / this.cell);
    for (let j = -n; j <= n; j++)
      for (let i = -n; i <= n; i++)
        (this.cells.get(`${cx + i},${cz + j}`) ?? []).forEach((a, w) => {
          for (let k = 0; k < a.length; k += 16) {
            const s = Math.hypot(a[k], a[k + 1], a[k + 2]);
            if (s <= min || Math.hypot(a[k + 12] - x, a[k + 14] - z) >= r + s) continue;
            const id = `${a[k + 12]},${a[k + 14]}`;
            let b = this.known.get(id);
            if (!b) this.known.set(id, (b = { x: a[k + 12], y: a[k + 13], z: a[k + 14], s, top: topOf(this.meshes[w + KINDS].geometry, a, k, s) }));
            out.push(b);
          }
        });
    if (this.known.size > 400) this.known.clear();
    return out;
  }

  /** 0 nothing to do, 1 only the view has turned, 2 other stones. */
  update(x: number, z: number, sight: Sight): number {
    const cx = Math.floor(x / this.cell), cz = Math.floor(z / this.cell), key = `${cx},${cz}`;
    const same = key === this.at;
    if (same && sight.half === this.seen.half && turned(sight.yaw, this.seen.yaw) < 0.2) return 0;
    this.at = key;
    this.seen = { ...sight };
    const n = Math.ceil(this.reach / this.cell);
    const count = this.meshes.map(() => 0), used = new Set<string>();
    for (let j = -n; j <= n; j++)
      for (let i = -n; i <= n; i++) {
        if (Math.hypot(Math.max(Math.abs(i) - 1, 0), Math.max(Math.abs(j) - 1, 0)) * this.cell > this.reach) continue;
        const k = `${cx + i},${cz + j}`;
        used.add(k);
        let c = this.cells.get(k);
        if (!c) this.cells.set(k, (c = this.sow(cx + i, cz + j)));
        const d = Math.hypot(i, j) * this.cell;
        if (d > (this.reach < ALWAYS ? PEBBLES : ALWAYS + this.cell) && sight.half < 3 && turned(Math.atan2(i, j), sight.yaw) > sight.half + 0.22 + (1.5 * this.cell) / d) continue;
        const far = this.split.filter((s) => d > s).length * KINDS;
        c.forEach((a, w) => {
          const v = w + far, m = this.meshes[v], take = Math.min(m.instanceMatrix.count - count[v], a.length / 16);
          (m.instanceMatrix.array as Float32Array).set(a.subarray(0, take * 16), count[v] * 16);
          count[v] += take;
        });
      }
    for (const k of this.cells.keys()) if (!used.has(k)) this.cells.delete(k);
    this.meshes.forEach((m, v) => {
      m.count = count[v];
      m.instanceMatrix.clearUpdateRanges();
      m.instanceMatrix.addUpdateRange(0, Math.max(1, count[v]) * 16);
      m.instanceMatrix.needsUpdate = true;
    });
    return same ? 1 : 2;
  }
}

const drop = (g: THREE.Group) => g.children.forEach((m) => (m as THREE.Mesh).geometry.dispose());

export class Stones {
  readonly group = new THREE.Group();
  private chunks = new Map<string, { mesh: THREE.Group; lod: number; flags: Flag[]; box: number[] }>();
  /** Whether the last surface() found rock. */
  onRock = false;
  private mat = stoneMaterial();
  private scatters: Scatter[];

  constructor(private g: Ground) {
    this.scatters = [
      new Scatter(g, (x, z) => this.slabTop(x, z), 501, 2, TOUCH ? 6.5 : 9.5, TOUCH ? 32 : 44, 0.008, 0.035, [1.8], [1, 0], 2600),
      new Scatter(g, (x, z) => this.slabTop(x, z), 502, 4, TOUCH ? 32 : 44, TOUCH ? 1.1 : 1.5, 0.03, 0.2, TOUCH ? [4] : [3.5, 9], TOUCH ? [2, 0] : [3, 1, 0], 2200),
      new Scatter(g, (x, z) => this.slabTop(x, z), 503, 8, TOUCH ? 56 : 90, 0.16, 0.17, 1.5, TOUCH ? [7, 18] : [9, 24], TOUCH ? [7, 5, 2] : [10, 6, 3], 500, true),
    ];
    for (const s of this.scatters) this.group.add(s.group);
  }

  /** Blocks near the walker. */
  blocks: Block[] = [];
  private blocksAt = [1e9, 0];
  /** Height of the cliff's rim where it is not the relief map's (cliffs.ts). */
  cap: (x: number, z: number) => number | null = () => null;
  /** How high the lake's crust stands above its floor (crust.ts). */
  crust: (x: number, z: number) => number = () => 0;
  /** A rim higher than this is a roof overhead, not ground. */
  level = 1e9;
  /** Fallen from the cliff since (rockfall.ts). */
  extra: Block[] = [];
  refocus(): void {
    this.blocksAt[0] = 1e9;
  }
  private settled = false;
  /** Everything around `at` is built. */
  private full = false;
  private at = [1e9, 0];
  /** The chunk being built. */
  private part: { k: string; lod: number; n: number; b: Builder; flags: Flag[]; mesh: THREE.Group } | null = null;
  focus(x: number, z: number): void {
    if (Math.hypot(x - this.blocksAt[0], z - this.blocksAt[1]) < 1.5) return;
    this.blocksAt = [x, z];
    this.blocks = [...this.scatters[2].around(x, z, 5, 0.1), ...this.extra.filter((b) => len(b.x - x, b.z - z) < 5)];
  }

  /** Height of what a foot would stand on: soil, slab or stone (built within REACH). */
  surface(x: number, z: number): number {
    const h = this.slabTop(x, z), rim = this.cap(x, z);
    let y = this.g.height(x, z) + h;
    const plate = h > 0 ? 0 : this.crust(x, z);
    y += plate;
    if (rim !== null && rim > y && rim < this.level) {
      y = rim;
      this.onRock = true;
    }
    const stone = this.scatters[1].top(x, z);
    if (stone > y) {
      y = stone;
      this.onRock = true;
    }
    for (const b of this.blocks) {
      const q = ((x - b.x) ** 2 + (z - b.z) ** 2) / (b.s * b.s);
      if (q > (b.top ? 2 * SPAN * SPAN : 0.7)) continue;
      const top = b.top ? onTop(b, x, z) : b.y + 0.5 * b.s * Math.sqrt(1 - q);
      if (top > y) {
        y = top;
        this.onRock = true;
      }
    }
    return y;
  }

  /** Kind of ground a foot finds here: 0 soil, 1 slab, 2 sand, 3 scree. */
  kind(x: number, z: number): number {
    const o = zone(x, z);
    if (o.dune > 0.5) return 2;
    if (o.talus > 0.3) return 3;
    return this.slabTop(x, z) > 0 ? 1 : 0;
  }

  private slabTop(x: number, z: number): number {
    let h = 0;
    this.onRock = false;
    const cx = Math.floor(x / CHUNK), cz = Math.floor(z / CHUNK);
    for (let j = cz - 1; j <= cz + 1; j++)
      for (let i = cx - 1; i <= cx + 1; i++) {
        const c = this.chunks.get(`${i},${j}`);
        if (!c || x < c.box[0] || x > c.box[1] || z < c.box[2] || z > c.box[3]) continue;
        for (const f of c.flags) {
          const dx = x - f.x, dz = z - f.z, d2 = dx * dx + dz * dz;
          if (d2 > f.r * f.r) continue;
          const n = f.line.length, a = (((Math.atan2(dz, dx) - f.turn) / (Math.PI * 2) + 2) % 1) * n;
          const p = f.line[Math.floor(a) % n], q = f.line[(Math.floor(a) + 1) % n], t = a - Math.floor(a);
          if (Math.sqrt(d2) > len(p[0], p[1]) * (1 - t) + len(q[0], q[1]) * t) continue;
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
  update(x: number, z: number, budget: number, sight: Sight = { yaw: 0, half: 9 }): { changed: boolean; done: boolean } {
    let changed = false;
    const t0 = performance.now();
    // (Nothing to look for until the camera has moved a little.)
    if (this.full && Math.abs(x - this.at[0]) + Math.abs(z - this.at[1]) < 0.4) {
      for (const s of this.scatters) s.update(this.at[0], this.at[1], sight);
      return { changed, done: true };
    }
    this.full = false;
    this.at = [x, z];
    const cx = Math.floor(x / CHUNK), cz = Math.floor(z / CHUNK), n = Math.ceil(REACH / CHUNK);
    const want: { k: string; i: number; j: number; d: number; lod: number }[] = [];
    for (let j = cz - n; j <= cz + n; j++)
      for (let i = cx - n; i <= cx + n; i++) {
        const dx = Math.max(i * CHUNK - x, x - (i + 1) * CHUNK, 0), dz = Math.max(j * CHUNK - z, z - (j + 1) * CHUNK, 0), d = Math.hypot(dx, dz);
        if (d > REACH) continue;
        const k = `${i},${j}`, c = this.chunks.get(k);
        let lod = d < (TOUCH ? 2.5 : 5) ? 0 : d < (TOUCH ? 16 : 26) ? 1 : d < (TOUCH ? 40 : 60) ? 2 : 3;
        if (c && c.lod < lod && d < [0, TOUCH ? 5 : 9, TOUCH ? 21 : 32, TOUCH ? 48 : 70][lod]) lod = c.lod; // no flicker at a border
        if (!c || c.lod !== lod) want.push({ k, i, j, d, lod });
      }
    want.sort((a, b) => a.d - b.d);
    for (const w of want) {
      const cell = 6, per = CHUNK / cell; // (an outcrop may reach into the next chunk)
      // Outcrop by outcrop, so that a rich chunk near the camera takes several frames, not one long one.
      if (!this.part || this.part.k !== w.k || this.part.lod !== w.lod) this.part = { k: w.k, lod: w.lod, n: 0, b: new Builder(), flags: [], mesh: new THREE.Group() };
      const part = this.part;
      while (part.n < per * per) {
        outcrop(part.b, this.g, w.i * per + (part.n % per), w.j * per + Math.floor(part.n / per), cell, w.i * CHUNK, w.j * CHUNK, w.lod);
        part.n++;
        // (Up close an outcrop is heavy enough to be a mesh of its own.)
        if ((w.lod === 0 || part.n === per * per) && part.b.idx.length) {
          const m = new THREE.Mesh(part.b.geometry(), this.mat);
          m.renderOrder = -1; // before the ground it hides
          part.mesh.add(m);
          part.flags.push(...part.b.flags);
          part.b = new Builder();
        }
        if (part.n < per * per && performance.now() - t0 > budget) return { changed, done: false };
      }
      this.part = null;
      const old = this.chunks.get(w.k);
      if (old) {
        this.group.remove(old.mesh);
        drop(old.mesh);
      }
      const mesh = part.mesh;
      mesh.position.set(w.i * CHUNK, 0, w.j * CHUNK);
      this.group.add(mesh);
      this.chunks.set(w.k, { mesh, lod: w.lod, flags: part.flags, box: part.flags.reduce((q, f) => [Math.min(q[0], f.x - f.r), Math.max(q[1], f.x + f.r), Math.min(q[2], f.z - f.r), Math.max(q[3], f.z + f.r)], [1e9, -1e9, 1e9, -1e9]) });
      if (w.d < 14) changed = true;
      if (performance.now() - t0 > budget) return { changed, done: false };
    }
    for (const [k, c] of this.chunks) {
      const [i, j] = k.split(',').map(Number);
      if (Math.hypot((i + 0.5) * CHUNK - x, (j + 0.5) * CHUNK - z) < REACH + CHUNK * 1.5) continue;
      this.group.remove(c.mesh);
      drop(c.mesh);
      this.chunks.delete(k);
    }
    // (Loose stones after the slabs they may lie on.)
    for (const s of this.scatters)
      if (s.update(x, z, sight) === 2) {
        changed = true;
        this.blocksAt[0] = 1e9;
        if (this.settled) return { changed, done: true }; // (the next kind in the next frame: no hitch)
      }
    this.settled = this.full = true;
    return { changed, done: true };
  }
}
