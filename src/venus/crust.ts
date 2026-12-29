import * as THREE from 'three';
import { CRUST_GLSL, CRUST_REACH, crushed, SIZE } from './crustplan';
import { TOUCH } from './device';
import { POSTS } from './lakeplan';
import { hash2, len, noise2, smooth } from './noise';
import { zone } from './places';
import { COMMON, PETRA, shared } from './shaders';

/**
 * The crust of the dried-up lake: plates of silt that shrank, split, curled up at the edges, swelled or broke away.
 * After photographs of dry lake beds (Racetrack Playa, Death Valley; Black Rock Desert): level plates a centimetre or two
 * thick, parted by narrow cracks; in patches they are curled (Black Rock Creek, Wyoming). In the gaps a floor of finer flakes.
 * Near the camera every plate is a body of its own; farther off the ground shader draws the same plates (CRUST_GLSL:
 * the same points, so nothing jumps where one takes over from the other).
 */
/** Both numbers of the shaders' h22. */
function h22(ix: number, iz: number): [number, number] {
  let x = (Math.imul((ix + 1048576) | 0, 1664525) + 1013904223) | 0, y = (Math.imul((iz + 1048576) | 0, 1664525) + 1013904223) | 0;
  for (let k = 0; k < 2; k++) {
    x = (x + Math.imul(y, 1664525)) | 0;
    y = (y + Math.imul(x, 1664525)) | 0;
    x ^= x >>> 16;
    y ^= y >>> 16;
  }
  return [(x >>> 0) / 4294967296, (y >>> 0) / 4294967296];
}

interface Seed { x: number; z: number; rnd: [number, number]; ix: number; iz: number }
function seeds(ox: number, oz: number): Seed[] {
  const out: Seed[] = [];
  for (let k = 0; k < 2; k++) {
    if (k === 1 && h22(ox + 5, oz + 877)[0] > 0.5) continue;
    const h = h22(ox + 71 + 540 * k, oz + 233);
    out.push({ x: (ox + 0.04 + 0.92 * h[0]) * SIZE, z: (oz + 0.04 + 0.92 * h[1]) * SIZE, rnd: h22(ox * 2 + k + 1013, oz + 331), ix: ox * 2 + k, iz: oz });
  }
  return out;
}

/** Vertices of a patch in the making. */
interface Heap { pos: number[]; info: number[]; rnd: number[]; idx: number[] }
const heap = (): Heap => ({ pos: [], info: [], rnd: [], idx: [] });

/** A plate as built: its rings (distance from the middle and height above the floor, per direction), its vertices. */
interface Body { s: Seed; ang: number[]; rt: number[][]; rh: number[][]; h0: number; mean: number; wide: number; from: number; to: number; tired: number; patch: string }

/** Rubble on its way down. */
interface Falling { g: THREE.BufferGeometry; rest: Float32Array; off: Float32Array; wait: Float32Array; t: number }

const TURN = 2 * Math.PI, WHOLE = [0.42, 0.74, 0.92, 1];
const number = (s: Seed) => (s.iz & 127) * 256 + (s.ix & 255);

/** Cells of plates to a patch, points round a plate, patches made in one frame. */
const PATCH = 5, ROUND = TOUCH ? 18 : 34;

export class Crust {
  readonly group = new THREE.Group();
  private patches = new Map<string, THREE.Mesh | null>();
  private mat = crustMaterial();
  /** Plates near the camera by cell; where a foot went through those that are gone. */
  private cells = new Map<number, Body[]>();
  private holes = new Map<number, [number, number]>();
  private giving: { b: Body; x: number; z: number; in: number }[] = [];
  private falling: Falling[] = [];
  /** Something new lies there: the shade under it is to be looked up again. */
  changed = false;
  /** A plate went to pieces at (x, z); size = its width, m; within = was this point on it. */
  onCrush?: (x: number, z: number, size: number, within: (x: number, z: number) => boolean) => void;
  constructor(private height: (x: number, z: number) => number) {}

  /** Patches round the camera, at most `most` new ones; true when all are there. */
  update(x: number, z: number, most = 1): boolean {
    const w = PATCH * SIZE, n = Math.ceil(CRUST_REACH / w), cx = Math.floor(x / w), cz = Math.floor(z / w);
    if (zone(x, z).lake <= 0 && !this.group.children.length && !this.near(x, z)) return true;
    let made = 0, all = true;
    for (const [k, m] of this.patches) {
      const [i, j] = k.split(',').map(Number);
      if (Math.max(Math.abs(i - cx), Math.abs(j - cz)) <= n + 1) continue;
      for (let b = 0; b < PATCH; b++) for (let a = 0; a < PATCH; a++) this.cells.delete(cell(i * PATCH + a, j * PATCH + b));
      if (m) {
        this.group.remove(m);
        m.geometry.dispose();
        for (const c of m.children) (c as THREE.Mesh).geometry.dispose();
      }
      this.patches.delete(k);
    }
    for (let r = 0; r <= n; r++)
      for (let j = -r; j <= r; j++)
        for (let i = -r; i <= r; i++) {
          if (Math.max(Math.abs(i), Math.abs(j)) !== r) continue;
          const px = cx + i, pz = cz + j, k = `${px},${pz}`;
          if (this.patches.has(k) || len((px + 0.5) * w - x, (pz + 0.5) * w - z) > CRUST_REACH + w) continue;
          if (made >= most) {
            all = false;
            continue;
          }
          const g = this.patch(px, pz);
          const m = g && new THREE.Mesh(g, this.mat);
          this.patches.set(k, m);
          if (!m) continue;
          made++;
          m.renderOrder = -1;
          this.group.add(m);
          this.changed = true;
        }
    return all;
  }
  private near(x: number, z: number): boolean {
    for (let a = 0; a < 8; a++) if (zone(x + 16 * Math.cos(a * 0.785), z + 16 * Math.sin(a * 0.785)).lake > 0.4) return true;
    return false;
  }

  private patch(px: number, pz: number): THREE.BufferGeometry | null {
    const w = PATCH * SIZE;
    if (zone((px + 0.5) * w, (pz + 0.5) * w).lake < 0.3) return null;
    const near = new Map<string, Seed[]>();
    const at = (i: number, j: number) => {
      const k = `${i},${j}`;
      let s = near.get(k);
      if (!s) near.set(k, (s = seeds(i, j)));
      return s;
    };
    const to = heap();
    for (let j = 0; j < PATCH; j++)
      for (let i = 0; i < PATCH; i++) {
        const ox = px * PATCH + i, oz = pz * PATCH + j;
        for (const s of at(ox, oz)) {
          const lake = zone(s.x, s.z).lake;
          if (lake < 0.6 || s.rnd[1] < 0.012 + 0.95 * (1 - smooth(0.62, 0.82, lake))) continue;
          if (POSTS.some((p) => len(p.x - s.x, p.z - s.z) < p.r)) continue;
          const others: Seed[] = [];
          for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) for (const o of at(ox + a, oz + b)) if (o !== s) others.push(o);
          const hole = this.holes.get(number(s)), b = this.plate(s, others, smooth(0.6, 0.86, lake), hole ? heap() : to);
          b.patch = `${px},${pz}`;
          if (hole) this.rubble(b, ...hole, to);
          else {
            const c = cell(ox, oz), l = this.cells.get(c);
            if (l) l.push(b);
            else this.cells.set(c, [b]);
          }
        }
      }
    return to.idx.length ? shape(to) : null;
  }

  /** The plate at a point. */
  private at(x: number, z: number): Body | null {
    if (!this.cells.size) return null;
    const ox = Math.floor(x / SIZE), oz = Math.floor(z / SIZE);
    for (let j = -1; j <= 1; j++)
      for (let i = -1; i <= 1; i++) {
        const l = this.cells.get(cell(ox + i, oz + j));
        if (l) for (const b of l) if (topOf(b, x, z) > 0) return b;
      }
    return null;
  }

  /** How high the crust stands above the floor here, m; 0 in a gap or where there is none. */
  top(x: number, z: number): number {
    const b = this.at(x, z);
    return b ? topOf(b, x, z) : 0;
  }

  /** A pad takes weight here. True if it stands on a plate; one that is hollow under the pad may give a moment later. */
  press(x: number, z: number): boolean {
    const b = this.at(x, z);
    if (!b) return false;
    if (this.giving.some((g) => g.b === b)) return true;
    // Soft silt: what bridges a hollow breaks, what lies flat holds; each load leaves it weaker.
    const hollow = smooth(0.022, 0.06, topOf(b, x, z)), weak = 0.03 + 0.6 * hollow + 0.10 * b.tired++;
    if (hash2(b.s.ix, b.s.iz, 811) < weak) this.giving.push({ b, x, z, in: 0.03 + 0.14 * Math.random() });
    return true;
  }

  /** Plates that give way, rubble that falls. */
  tick(dt: number): void {
    for (const g of this.giving) if ((g.in -= dt) <= 0) this.crush(g.b, g.x, g.z);
    if (this.giving.length) this.giving = this.giving.filter((g) => g.in > 0);
    for (const f of this.falling) {
      f.t += dt;
      const p = f.g.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < f.rest.length; i++) p.setY(i, f.rest[i] + Math.max(0, f.off[i] - 4.4 * Math.max(0, f.t - f.wait[i]) ** 2));
      p.needsUpdate = true;
    }
    const moving = this.falling.length;
    if (moving) this.falling = this.falling.filter((f) => f.t < 0.6);
    if (this.falling.length < moving) this.changed = true;
  }

  private crush(b: Body, x: number, z: number): void {
    const m = this.patches.get(b.patch);
    if (!m) return;
    for (const l of this.cells.values()) if (l.includes(b)) l.splice(l.indexOf(b), 1);
    this.holes.set(number(b.s), [x, z]);
    (crushed.image.data as Uint8Array)[number(b.s)] = 255;
    crushed.needsUpdate = true;
    // The whole plate goes from the patch, its pieces start where it was.
    const p = m.geometry.getAttribute('position') as THREE.BufferAttribute;
    for (let i = b.from; i < b.to; i++) p.setXYZ(i, b.s.x, this.height(b.s.x, b.s.z) - 1, b.s.z);
    p.needsUpdate = true;
    const to = heap(), falls = this.rubble(b, x, z, to), g = shape(to), n = falls.length;
    const rest = new Float32Array(n), off = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      rest[i] = to.pos[i * 3 + 1];
      off[i] = falls[i][1];
    }
    const r = new THREE.Mesh(g, this.mat);
    r.renderOrder = -1;
    m.add(r);
    this.changed = true;
    this.falling.push({ g, rest, off, wait: Float32Array.from(falls, (f) => f[0]), t: 0 });
    this.onCrush?.(x, z, 2 * b.mean, (u, v) => topOf(b, u, v) > 0);
  }

  /** What is left of a plate: pieces, small ones where the pad came down, and crumbs. Returns for each vertex when it starts to fall and how far. */
  private rubble(b: Body, x: number, z: number, to: Heap): [number, number][] {
    const r = (k: number) => hash2(b.s.ix, b.s.iz, 900 + k), bits: Seed[] = [], falls: [number, number][] = [], many = TOUCH ? 9 : 13;
    const bit = (k: number, u: number, v: number): Seed => ({ x: u, z: v, rnd: [Math.min(0.99, Math.max(0, b.s.rnd[0] + 0.25 * (r(k + 300) - 0.5))), b.s.rnd[1]], ix: b.s.ix * 41 + k, iz: b.s.iz * 23 + 5003 });
    for (let k = 0; k < many * 2 && bits.length < many; k++) {
      // Half of them crowd about the pad.
      const a = r(k * 2) * TURN, near = k % 2 === 0, d = near ? 0.03 + 0.17 * r(k * 2 + 1) : b.wide * Math.sqrt(r(k * 2 + 1));
      const u = (near ? x : b.s.x) + Math.cos(a) * d, v = (near ? z : b.s.z) + Math.sin(a) * d;
      if (topOf(b, u, v) > 0 && !bits.some((o) => len(o.x - u, o.z - v) < 0.035)) bits.push(bit(k, u, v));
    }
    const add = (s: Seed, others: Seed[], cap: number) => {
      const n = to.pos.length / 3, late = 0.02 + 0.25 * Math.min(1, len(s.x - x, s.z - z)) * (0.5 + r((s.ix & 31) + 200));
      const from = Math.max(0, topOf(b, s.x, s.z) - 0.02);
      this.plate(s, others, 0.4, to, b, cap);
      for (let i = to.pos.length / 3 - n; i > 0; i--) falls.push([late, from]);
    };
    // (Some of it is dust now.)
    bits.forEach((s, k) => r(k + 100) > 0.14 && add(s, bits.filter((o) => o !== s), 1.2));
    for (let k = 0; k < (TOUCH ? 8 : 18); k++) {
      const a = r(k + 400) * TURN, d = 0.03 + (0.1 + b.wide * 0.8) * r(k + 440) ** 1.4;
      add(bit(k + 60, x + Math.cos(a) * d, z + Math.sin(a) * d), [], 0.007 + 0.022 * r(k + 480) ** 2);
    }
    return falls;
  }

  /** One shell: the top in rings from its middle to the rim, the broken edge, the hollow under it. A piece of another plate stays within it. */
  private plate(s: Seed, others: Seed[], full: number, { pos, info, rnd, idx }: Heap, whole?: Body, cap = 1.2): Body {
    const r = (k: number) => hash2(s.ix, s.iz, 700 + k);
    // Outline: how far the crack is in each direction, less half the gap; ragged, corners rubbed off.
    const gap = 0.003 + 0.004 * r(1) * r(1) + 0.006 * noise2(s.x / 3, s.z / 3, 711), dir: [number, number][] = [], far: number[] = [], ang: number[] = [];
    const count = !whole ? ROUND : cap < 0.1 ? 6 : 10, RINGS = whole ? [0.6, 1] : WHOLE, from = pos.length / 3;
    let mean = 0;
    for (let k = 0; k < count; k++) {
      const a = ((k + 0.6 * r(20 + k)) / count) * TURN, c = Math.cos(a), d = Math.sin(a);
      let t = cap;
      // (A crack wanders; the plates on both its sides follow it alike, so it stays narrow.)
      for (let turn = 0, wx = 0, wz = 0; turn < (whole ? 1 : 4); turn++) {
        if (turn) {
          const x = s.x + c * t, z = s.z + d * t;
          wx = 0.13 * (noise2(x * 3.1, z * 3.1, 721) - 0.5) + 0.045 * (noise2(x * 11, z * 11, 723) - 0.5);
          wz = 0.13 * (noise2(x * 3.1, z * 3.1, 722) - 0.5) + 0.045 * (noise2(x * 11, z * 11, 724) - 0.5);
        }
        let far1 = cap;
        for (const o of others) {
          const bx = o.x - s.x, bz = o.z - s.z, l = len(bx, bz), k1 = (c * bx + d * bz) / l;
          if (k1 > 1e-3) far1 = Math.min(far1, (l / 2 - gap - (wx * bx + wz * bz) / l) / k1);
        }
        t = turn ? 0.4 * t + 0.6 * far1 : far1;
      }
      const x = s.x + c * t, z = s.z + d * t;
      if (whole && cap > 0.1) for (let g = 0.02; g < t; g += 0.02) if (topOf(whole, s.x + c * g, s.z + d * g) <= 0) t = g;
      if (whole) t *= 0.72 + 0.28 * r(60 + k);
      t = Math.max(whole ? 0.006 : 0.03, t * (1 - 0.02 * noise2(x * 13, z * 13, 712) - 0.10 * smooth(0.72, 0.95, noise2(x * 4.3, z * 4.3, 713))));
      dir.push([c, d]);
      ang.push(a);
      far.push(t);
      mean += t / count;
    }
    // (Corners rubbed off.)
    const raw = far.slice();
    if (!whole) for (let k = 0; k < count; k++) far[k] = Math.min(raw[k], 0.94 * raw[k] + 0.03 * (raw[(k + 1) % count] + raw[(k + count - 1) % count]));
    // The bed is level: thin plates side by side, their rims hardly raised. Only here and there, in patches where it dried
    // fastest, are they dished and curled.
    const curly = whole ? 0.3 : smooth(0.66, 0.88, noise2(s.x / 6.5, s.z / 6.5, 716)), wild = r(2), up = full * Math.min(0.05, mean * (0.014 + 0.025 * wild + curly * (0.04 + 0.09 * wild * wild))), side = r(4) * 6.28, only = 0.25 + 0.6 * r(5);
    const swell = full * (r(6) < 0.3 ? mean * 0.05 * r(7) : 0), lean = (0.022 + 0.035 * curly) * full, tx = (r(8) - 0.5) * lean, tz = (r(9) - 0.5) * lean, thick = Math.min(0.008 + 0.008 * r(10), mean * 0.8);
    const v = (x: number, z: number, h: number, ao: number, rim: number) => {
      pos.push(x, this.height(x, z) + h, z);
      info.push(h, ao, rim);
      rnd.push(...s.rnd);
      return pos.length / 3 - 1;
    };
    const lift = (k: number, q: number) => {
      const [c, d] = dir[k], a = Math.atan2(d, c), one = Math.max(0, Math.cos(a - side)) ** 1.5;
      const curl = up * ((1 - only) + only * 1.7 * one) * (0.55 + 0.9 * noise2(c * 1.7 + s.x * 9, d * 1.7 + s.z * 9, 714));
      const t = far[k] * q;
      return { curl, h: 0.004 + thick * 0.8 + curl * q ** 2.6 + swell * (1 - q * q) + Math.abs(tx) * mean + Math.abs(tz) * mean + (c * tx + d * tz) * t + 0.008 * full * (noise2((s.x + c * t) * 7, (s.z + d * t) * 7, 715) - 0.5) };
    };
    const h0 = lift(0, 0).h, rt = RINGS.map(() => [] as number[]), rh = RINGS.map(() => [] as number[]);
    const mid = v(s.x, s.z, h0, 1, 0), ring = RINGS.map((q, i) => dir.map(([c, d], k) => {
      const { curl, h } = lift(k, q), t = far[k] * q - Math.min(0.45 * far[k], curl * 0.55) * q ** 3; // (a rolled rim is drawn in)
      rt[i].push(t);
      rh[i].push(h);
      return v(s.x + c * t, s.z + d * t, h, 1 - 0.18 * Math.min(1, curl / 0.08) * (1 - q), q ** 6);
    }));
    const outer = ring[RINGS.length - 1];
    // The broken edge has points of its own (a sharp corner), then the underside back to where it rests on the floor.
    const band = (from: number[], q: number, down: number, ao: number, rim: number) => from.map((i) => {
      const x = s.x + (pos[i * 3] - s.x) * q, z = s.z + (pos[i * 3 + 2] - s.z) * q;
      return v(x, z, Math.max(-0.03, info[i * 3] - down), ao, rim);
    });
    const e0 = band(outer, 1, 0, 0.95, 1), e1 = band(outer, 0.985, thick, 0.6, 1);
    const under = [band(outer, 0.985, thick, 0.4, 0.4)];
    if (!whole) under.push(band(ring[2], 1, thick * 1.25, 0.26, 0.1), band(ring[1], 1, thick * 1.6, 0.14, 0));
    under.push(band(ring[0], 1, whole ? thick * 1.7 : 1, 0.05, 0));
    for (let k = 0; k < count; k++) {
      const n = (k + 1) % count;
      idx.push(mid, ring[0][n], ring[0][k]);
      const join = (a: number[], b: number[]) => idx.push(a[k], a[n], b[k], a[n], b[n], b[k]);
      for (let q = 1; q < RINGS.length; q++) join(ring[q - 1], ring[q]);
      join(e0, e1);
      for (let q = 1; q < under.length; q++) join(under[q - 1], under[q]);
    }
    return { s, ang, rt, rh, h0, mean, wide: Math.max(...rt[rt.length - 1]), from, to: pos.length / 3, tired: 0, patch: '' };
  }
}

const cell = (i: number, j: number) => (j + 32768) * 65536 + i + 32768;

/** Height of a plate's top above the floor, 0 off the plate. */
function topOf(b: Body, x: number, z: number): number {
  const dx = x - b.s.x, dz = z - b.s.z, d = len(dx, dz);
  if (d > b.wide) return 0;
  const n = b.ang.length, a = (Math.atan2(dz, dx) + TURN) % TURN;
  let k = Math.min(n - 1, Math.floor((a / TURN) * n));
  if (a < b.ang[k]) k--;
  const i = (k + n) % n, j = (k + 1) % n, a0 = b.ang[i] - (k < 0 ? TURN : 0), a1 = b.ang[j] + (k === n - 1 ? TURN : 0), f = (a - a0) / (a1 - a0);
  let t0 = 0, h0 = b.h0;
  for (let q = 0; q < b.rt.length; q++) {
    const t = b.rt[q][i] * (1 - f) + b.rt[q][j] * f, h = b.rh[q][i] * (1 - f) + b.rh[q][j] * f;
    if (d <= t) return Math.max(1e-3, h0 + ((h - h0) * (d - t0)) / (t - t0 || 1));
    t0 = t;
    h0 = h;
  }
  return 0;
}

function shape({ pos, info, rnd, idx }: Heap): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('aInfo', new THREE.BufferAttribute(new Float32Array(info), 3));
  g.setAttribute('aRnd', new THREE.BufferAttribute(new Float32Array(rnd), 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

function crustMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...shared },
    vertexShader: /* glsl */ `
      attribute vec3 aInfo; attribute vec2 aRnd;
      varying vec3 vP; varying vec3 vN; varying vec3 vI; varying vec2 vR;
      void main() {
        vec3 q = position;
        // Far off they settle into the ground, which shows the same plates by then.
        float k = 1.0 - smoothstep(${(0.72 * CRUST_REACH).toFixed(1)}, ${(0.96 * CRUST_REACH).toFixed(1)}, distance(q, cameraPosition));
        q.y -= aInfo.x * (1.0 - k) + 0.03 * smoothstep(0.35, 0.0, k);
        vI = aInfo; vR = aRnd; vP = q; vN = normal;
        gl_Position = projectionMatrix * viewMatrix * vec4(q, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      ${COMMON}
      ${PETRA}
      ${CRUST_GLSL}
      varying vec3 vP; varying vec3 vN; varying vec3 vI; varying vec2 vR;
      void main() {
        vec3 toP = vP - cameraPosition;
        vec2 p = vP.xz;
        float fp = length(toP) * 0.0016, rim = vI.z;
        vec3 n = normalize(vN);
        // Silt dries with a skin: soft dimples, fine grain, hair cracks that do not run right through.
        vec3 d1 = fbm(p * 14.0 + vR * 30.0, fp * 14.0, 4, 0.6);
        vec3 d0 = fbm(p * 5.0 + vR * 70.0, fp * 5.0, 3, 0.5);
        vec2 sl = d1.yz * 0.20 + d0.yz * 0.30;
        vec2 w = p + 0.05 * vec2(nd(p * 8.0).x, nd(p * 8.0 + 31.0).x);
        vec4 h = plates(w / 0.17 + vR * 60.0);
        float hair = h.x * 0.17, wide = 0.0022 * smoothstep(0.45, 0.8, nd(p * 3.0 + vR * 20.0).x) * step(0.45, fract(vR.x * 9.1));
        float crack = (1.0 - smoothstep(wide, wide + fp * 1.2 + 0.0012, hair)) * min(1.0, wide / (fp * 0.7 + 2e-4));
        vec3 alb = crustColor(p, vR, rim, fp);
        // The broken edge shows its layers.
        float edge = 1.0 - smoothstep(0.35, 0.75, n.y);
        alb *= 1.0 + 0.30 * edge * (nd(vec2(vI.x * 420.0 + vR.x * 60.0, dot(p, vec2(3.0, 2.0)))).x - 0.35);
        n = normalize(n - vec3(sl.x, 0.0, sl.y) * max(n.y, 0.0));
        float ao = vI.y * (1.0 - 0.75 * crack);
        vec2 vis = skyView(vP + n * 0.02) * ao * blobs(vP, n) * (1.0 - texture2D(uZone, p / 512.0 + 0.5).z);
        gl_FragColor = finish(haze(alb * (lit(n, vis) + arc(vP, n)), toP));
      }`,
    side: THREE.DoubleSide,
  });
}
