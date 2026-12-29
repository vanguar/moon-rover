import * as THREE from 'three';
import type { Cliffs } from './cliffs';
import { TOUCH } from './device';
import type { Ground } from './ground';
import { len, noise2 } from './noise';
import { COMMON, shared, stoneMaterial } from './shaders';
import { chip, type Block } from './stones';
import { wind } from './wind';

/** Venus: 8.87 m/s2, less the buoyancy of rock in 65 kg/m3 of gas. */
const G = 8.87 * (1 - 65 / 2900);
/** Drag of that gas on a stone of radius r: a = DRAG / r * v^2 (Cd 0.8). A 2 cm chip falls at 5 m/s, no faster. */
const DRAG = (0.5 * 65 * 0.8) / ((2900 * 4) / 3);
const KINDS = 5, PER = TOUCH ? 26 : 44, PUFFS = TOUCH ? 36 : 70;

interface Stone {
  p: THREE.Vector3; v: THREE.Vector3; q: THREE.Quaternion; w: THREE.Vector3;
  r: number; flat: number; at: number; wait: number; live: boolean; lies: boolean; whole: boolean;
  /** Not off the cliff: it knows nothing of its face. */
  free: boolean;
}
interface Puff { x: number; y: number; z: number; vx: number; vy: number; vz: number; size: number; grow: number; age: number; life: number; dense: number; foot: number; seed: number }

export interface FallEvents {
  /** A stone strikes: 0..1 how hard. */
  hit(p: THREE.Vector3, hard: number): void;
  /** A slide begins. */
  slide(p: THREE.Vector3, size: number): void;
  tremor(strength: number): void;
  /** It struck the walker. */
  walker(hard: number): void;
}

/** Stones that come loose from the cliff, and the dust that hangs after them. */
export class Rockfall {
  readonly group = new THREE.Group();
  /** Pieces that have come to rest (for the feet). */
  readonly fallen: Block[] = [];
  /** Shaking of the ground now, 0..1. */
  shake = 0;
  /** Something has just come to rest: light and footing need a refresh. */
  settled = false;
  /** Seconds to the next slide while the walker is near; the story may set it. */
  nextIn = 14;
  /** A tremor instead of a plain slide every few times. */
  private count = 0;
  private stones: Stone[] = [];
  private next = 0;
  private meshes: THREE.InstancedMesh[];
  private puffs: Puff[] = [];
  private dust: THREE.InstancedMesh;
  private nextPuff = 0;
  private roof: { x: number; y: number; z: number; t: number; size: number } | null = null;
  private trickle: { i: number; y: number; t: number; size: number } | null = null;
  private m = new THREE.Matrix4();
  private s = new THREE.Vector3();
  private dq = new THREE.Quaternion();

  constructor(private cliffs: Cliffs, private ground: Ground, private on: FallEvents) {
    const mat = stoneMaterial();
    this.meshes = Array.from({ length: KINDS }, (_, k) => {
      const g = chip(8200 + k, 1, 0.72, true);
      (g.getAttribute('aTint') as THREE.BufferAttribute).array.fill(0.82 + 0.05 * k); // (fresh breaks: paler than the weathered face)
      const m = new THREE.InstancedMesh(g, mat, PER);
      for (let i = 0; i < PER; i++) m.setMatrixAt(i, this.m.makeScale(0, 0, 0));
      m.frustumCulled = false;
      this.group.add(m);
      return m;
    });
    for (let i = 0; i < KINDS * PER; i++)
      this.stones.push({ p: new THREE.Vector3(), v: new THREE.Vector3(), q: new THREE.Quaternion(), w: new THREE.Vector3(), r: 0, flat: 1, at: 0, wait: 0, live: false, lies: false, whole: false, free: false });
    const fog = new THREE.ShaderMaterial({
      uniforms: { ...shared },
      // The matrix carries: position, size [0], ground level [1], density [5], seed [10].
      vertexShader: /* glsl */ `
        varying vec2 vQ; varying vec3 vP; varying vec4 vK;
        void main() {
          vQ = position.xy;
          vK = vec4(instanceMatrix[0].y, instanceMatrix[1].y, instanceMatrix[2].z, instanceMatrix[0].x);
          vec3 c = instanceMatrix[3].xyz;
          vec3 r = vec3(viewMatrix[0].x, viewMatrix[1].x, viewMatrix[2].x), u = vec3(viewMatrix[0].y, viewMatrix[1].y, viewMatrix[2].y);
          vP = c + (r * vQ.x + u * vQ.y) * instanceMatrix[0].x;
          gl_Position = projectionMatrix * viewMatrix * vec4(vP, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        ${COMMON}
        varying vec2 vQ; varying vec3 vP; varying vec4 vK;
        void main() {
          // Ragged billows, never a disc.
          vec2 q = vQ * 1.6 + vK.z * 37.0;
          float n = nd(q * 1.1).x * 0.55 + nd(q * 2.7 + 5.0).x * 0.3 + nd(q * 6.1 + 11.0).x * 0.15;
          float a = (1.0 - smoothstep(0.1, 1.0, length(vQ) + 0.75 * (0.5 - n))) * (1.0 - smoothstep(0.7, 1.0, length(vQ))) * (0.45 + 0.9 * n) * vK.y;
          a *= smoothstep(0.0, 0.35 * vK.w, vP.y - vK.x) * smoothstep(0.3, 2.2, distance(vP, cameraPosition));
          if (!(a >= 0.004)) discard;
          vec3 c = (LIGHT * uDay.rgb + 0.8 * arc(vP, normalize(cameraPosition - vP))) * vec3(0.30, 0.235, 0.17) * (0.62 + 0.3 * vQ.y + 0.25 * n);
          gl_FragColor = vec4(finish(haze(c, vP - cameraPosition)).rgb, min(a, 0.9));
        }`,
      transparent: true, depthWrite: false,
    });
    this.dust = new THREE.InstancedMesh(new THREE.PlaneGeometry(2, 2), fog, PUFFS);
    this.dust.count = 0;
    this.dust.frustumCulled = false;
    this.dust.renderOrder = 20;
    this.dust.layers.set(1);
    this.group.add(this.dust);
  }

  /** Index on the cliff line nearest to a point. */
  nearest(x: number, z: number): { i: number; d: number } {
    let i = 0, d = 1e9;
    this.cliffs.line.forEach((p, k) => {
      const e = len(p.x - x, p.z - z);
      if (e < d) { d = e; i = k; }
    });
    return { i, d };
  }

  /** A part of the face at index i lets go: first a trickle, a second later the rest. size 0..1. */
  start(i: number, size: number): void {
    const n = this.cliffs.line.length;
    let k = Math.max(3, Math.min(n - 4, i));
    // (From the low ends of the scarp nothing falls: toward the middle, to where it is high enough.)
    while (this.cliffs.line[k].top < 4 && k !== n >> 1) k += k < n >> 1 ? 1 : -1;
    const p = this.cliffs.line[k], y = p.foot + p.top * (0.6 + 0.33 * Math.random());
    this.trickle = { i: k, y, t: 1.3, size };
    for (let q = 0; q < 6; q++) this.launch(k, y, 0.012 + 0.03 * Math.random() ** 2, Math.random() * 1.1, 0.8);
  }

  tremor(i: number, size: number): void {
    this.shake = 1;
    this.on.tremor(size);
    this.start(i, size);
  }

  /** The ground shakes, nothing more. */
  jolt(size: number): void {
    this.shake = Math.max(this.shake, size);
    this.on.tremor(size);
  }
  /** A piece of a roof gives way over x, z: grit first, a second later the rest. size 0..1. */
  drop(x: number, y: number, z: number, size: number): void {
    this.roof = { x, y, z, t: 1.4, size };
    for (let k = 0; k < 9; k++) this.shed(x, y, z, 0.01 + 0.025 * Math.random() ** 2, Math.random() * 1.1, 0.5);
    this.puff(x, y - 0.4, z, 0, -0.5, 0, 0.35, 0.3);
  }
  private shed(x: number, y: number, z: number, r: number, wait: number, wide: number): void {
    const s = this.stones[this.next], a = Math.random() * 6.28, d = wide * Math.sqrt(Math.random());
    this.launch(1, y, r, wait, 0);
    s.p.set(x + Math.cos(a) * d, y - 0.3 * Math.random(), z + Math.sin(a) * d);
    s.v.set((Math.random() - 0.5) * 0.4, 0, (Math.random() - 0.5) * 0.4);
    s.free = true;
  }

  private launch(i: number, y: number, r: number, wait: number, wide: number): void {
    const step = this.cliffs.step, at = Math.max(1, Math.min(this.cliffs.line.length - 2, i + Math.round(((Math.random() - 0.5) * 2 * wide) / step)));
    const s = this.stones[this.next];
    this.next = (this.next + 1) % this.stones.length;
    const k = this.fallen.findIndex((b) => b.x === s.p.x && b.z === s.p.z);
    if (k >= 0) this.fallen.splice(k, 1); // (the oldest makes room)
    const l = this.cliffs.line[at], h = Math.min(l.foot + l.top - 0.2, y + (Math.random() - 0.5) * wide * 1.6);
    s.p.copy(this.cliffs.face(at, h)).add(new THREE.Vector3(l.nx, 0, l.nz).multiplyScalar(r * 0.9));
    const push = 0.3 + 0.9 * Math.random(), side = (Math.random() - 0.5) * 0.7;
    s.v.set(l.nx * push - l.nz * side, 0, l.nz * push + l.nx * side);
    s.w.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(5);
    s.q.setFromAxisAngle(s.w.clone().normalize(), Math.random() * 6.28);
    Object.assign(s, { r, flat: 0.7 + 0.5 * Math.random(), at, wait, live: true, lies: false, whole: r > 0.24, free: false });
  }

  puff(x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, dense: number, life = 14 + 16 * Math.random()): void {
    const p: Puff = { x, y, z, vx, vy, vz, size, grow: size * (1.1 + Math.random()), age: 0, life, dense, foot: this.ground.height(x, z) - 0.05, seed: Math.random() };
    this.puffs[this.nextPuff] = p;
    this.nextPuff = (this.nextPuff + 1) % PUFFS;
  }

  /** hull: where the walker is; a stone that meets it bounces off and pushes it. */
  update(dt: number, hull: { pos: THREE.Vector3; vel: THREE.Vector3 }): void {
    this.shake *= Math.exp(-dt * 0.45);
    if (this.shake < 0.01) this.shake = 0;
    const near = this.nearest(hull.pos.x, hull.pos.z);
    if (near.d < 28 && (this.nextIn -= dt) < 0) {
      // Not right on top of the walker, but within sight of it.
      const off = (4.5 + 9 * Math.random()) * (Math.random() < 0.5 ? -1 : 1), i = near.i + Math.round(off / this.cliffs.step);
      this.nextIn = 26 + 40 * Math.random();
      if (++this.count % 4 === 0) this.tremor(i, 1);
      else this.start(i, 0.25 + 0.5 * Math.random());
    }
    const t = this.trickle;
    if (t && (t.t -= dt) < 0) {
      this.trickle = null;
      const wide = 0.7 + 1.5 * t.size, n = Math.round((TOUCH ? 14 : 24) * (0.5 + 1.2 * t.size));
      for (let k = 0; k < n; k++) this.launch(t.i, t.y, Math.min(0.22 + 0.4 * t.size, 0.05 * (1 - 0.99 * Math.random()) ** -0.62), Math.random() ** 2 * (0.6 + 1.8 * t.size), wide);
      const at = this.cliffs.face(t.i, t.y), l = this.cliffs.line[t.i];
      for (let k = 0; k < 4 + 7 * t.size; k++) this.puff(at.x + (Math.random() - 0.5) * wide, at.y - Math.random() * 1.5, at.z + (Math.random() - 0.5) * wide, l.nx * 0.8, -1.2, l.nz * 0.8, 0.8 + 0.7 * Math.random(), 0.45);
      this.on.slide(at, t.size);
    }
    const o = this.roof;
    if (o && (o.t -= dt) < 0) {
      this.roof = null;
      const n = Math.round((TOUCH ? 9 : 15) * (0.6 + o.size));
      for (let k = 0; k < n; k++) this.shed(o.x, o.y, o.z, k ? Math.min(0.1 + 0.2 * o.size, 0.035 * (1 - 0.99 * Math.random()) ** -0.6) : 0.12 + 0.2 * o.size, Math.random() ** 2 * 0.7, 0.9);
      for (let k = 0; k < 4; k++) this.puff(o.x + Math.random() - 0.5, o.y - Math.random(), o.z + Math.random() - 0.5, 0, -1, 0, 0.6, 0.4);
      this.on.slide(new THREE.Vector3(o.x, o.y, o.z), 0.35 * o.size);
    }
    // (Short steps: a stone at 12 m/s must not pass through a ledge.)
    const steps = Math.max(1, Math.ceil(dt / 0.012)), h = dt / steps;
    let moving = false;
    this.stones.forEach((s, k) => {
      if (!s.live) return;
      moving = true;
      for (let q = 0; q < steps && s.live; q++) this.move(s, h, hull);
      const m = this.meshes[k % KINDS], shown = s.wait > 0 ? 0 : s.r;
      m.setMatrixAt(Math.floor(k / KINDS), this.m.compose(s.p, s.q, this.s.set(shown, shown * s.flat, shown)));
      m.instanceMatrix.needsUpdate = true;
    });
    if (moving && !this.stones.some((s) => s.live)) this.settled = true;
    this.drift(dt);
  }

  private move(s: Stone, h: number, hull: { pos: THREE.Vector3; vel: THREE.Vector3 }): void {
    if (s.wait > 0) {
      s.wait -= h;
      return;
    }
    const { p, v, w } = s, speed = v.length();
    v.multiplyScalar(1 / (1 + (DRAG / s.r) * speed * h));
    v.y -= G * h;
    p.addScaledVector(v, h);
    const turn = w.length();
    if (turn > 0.01) s.q.premultiply(this.dq.setFromAxisAngle(this.s.copy(w).divideScalar(turn), turn * h));
    // The face: ledges throw it out.
    const line = this.cliffs.line;
    for (const k of [s.at - 1, s.at + 1]) if (line[k] && len(line[k].x - p.x, line[k].z - p.z) < len(line[s.at].x - p.x, line[s.at].z - p.z)) s.at = k;
    const l = line[s.at], out = (p.x - l.x) * l.nx + (p.z - l.z) * l.nz;
    if (!s.free && out < 1.9 + s.r && p.y < l.foot + l.top) {
      const f = this.cliffs.face(s.at, p.y), gap = out - ((f.x - l.x) * l.nx + (f.z - l.z) * l.nz) - s.r * 0.7;
      if (gap < 0) {
        p.x -= l.nx * gap;
        p.z -= l.nz * gap;
        const vn = v.x * l.nx + v.z * l.nz, up = Math.min(2.4, 0.25 * Math.abs(v.y)) * Math.random() + 0.25;
        if (vn < up) {
          v.x += l.nx * (up - vn);
          v.z += l.nz * (up - vn);
          v.y *= 0.72;
          this.spin(s);
          if (s.r > 0.09 && speed > 2.5) {
            this.on.hit(p, Math.min(1, s.r * speed * 0.16));
            if (Math.random() < 0.35) this.puff(p.x, p.y, p.z, l.nx * 0.5, -0.4, l.nz * 0.5, 0.25 + s.r * 1.4, 0.32);
          }
        }
      }
    }
    // The walker.
    const dx = p.x - hull.pos.x, dy = p.y - hull.pos.y, dz = p.z - hull.pos.z, d = Math.sqrt(dx * dx + dy * dy + dz * dz), rh = 0.5 + s.r * 0.8;
    if (d < rh && d > 1e-3) {
      const vn = (v.x * dx + v.y * dy + v.z * dz) / d;
      p.set(hull.pos.x + (dx / d) * rh, hull.pos.y + (dy / d) * rh, hull.pos.z + (dz / d) * rh);
      if (vn < 0) {
        const mass = 2900 * 2.6 * s.r ** 3, share = mass / (mass + 720), j = -1.3 * vn;
        v.addScaledVector(this.s.set(dx / d, dy / d, dz / d), j * (1 - share));
        hull.vel.addScaledVector(this.s, -Math.min(0.9, j * share));
        this.on.hit(p, Math.min(1, 0.3 + s.r * speed * 0.2));
        this.on.walker(Math.min(1, s.r * speed * 0.35));
      }
    }
    // The soil.
    const g = this.ground.height(p.x, p.z), low = p.y - s.r * 0.5 * s.flat;
    if (low > g) return;
    p.y += g - low;
    if (v.y < 0) {
      const hard = -v.y;
      if (hard > 1.2) {
        if (s.r > 0.05) this.on.hit(p, Math.min(1, s.r * hard * 0.26));
        const n = s.r > 0.16 ? 2 : Math.random() < 0.3 ? 1 : 0;
        for (let k = 0; k < n; k++) {
          const a = Math.random() * 6.28;
          this.puff(p.x + Math.cos(a) * s.r, g + 0.12, p.z + Math.sin(a) * s.r, Math.cos(a) * hard * 0.16, 0.25 + 0.03 * hard, Math.sin(a) * hard * 0.16, 0.3 + s.r * 2, Math.min(0.65, 0.28 + s.r));
        }
        if (s.whole && hard > 5) {
          // It breaks: smaller pieces fly off.
          s.whole = false;
          for (let k = 0; k < 3; k++) {
            const r = s.r * (0.2 + 0.25 * Math.random());
            this.launch(s.at, l.foot + 1, r, 0, 0.2);
            const c = this.stones[(this.next + this.stones.length - 1) % this.stones.length], a = Math.random() * 6.28;
            c.free = s.free;
            c.p.copy(p).add(this.s.set(Math.cos(a) * s.r, 0.1, Math.sin(a) * s.r));
            c.v.set(Math.cos(a) * 1.8 + l.nx, 1 + 1.4 * Math.random(), Math.sin(a) * 1.8 + l.nz);
          }
          s.r *= 0.82;
        }
      }
      v.y = hard > 1.2 ? hard * 0.22 : 0;
    }
    // It rolls on down the slope until the soil holds it.
    const e = 0.25, sx = (this.ground.height(p.x - e, p.z) - this.ground.height(p.x + e, p.z)) / (2 * e), sz = (this.ground.height(p.x, p.z - e) - this.ground.height(p.x, p.z + e)) / (2 * e);
    const hold = Math.exp(-h * (3.2 + 0.25 / s.r));
    v.x = (v.x + sx * G * h) * hold;
    v.z = (v.z + sz * G * h) * hold;
    w.set(v.z / s.r, w.y * hold, -v.x / s.r);
    if (len(v.x, v.z) < 0.16 && Math.abs(v.y) < 0.3) {
      p.y = g + s.r * 0.28 * s.flat;
      s.live = false;
      s.lies = true;
      if (s.r > 0.05) this.fallen.push({ x: p.x, y: p.y, z: p.z, s: s.r });
    }
  }

  private spin(s: Stone): void {
    s.w.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(Math.min(14, 2 + 0.7 / s.r));
  }

  private drift(dt: number): void {
    let n = 0;
    const e = this.m.elements;
    for (const p of this.puffs) {
      if (!p || (p.age += dt) >= p.life) continue; // (aged first: past its life the density below is no number, and the whole square shows)
      // The dense gas stops a cloud within a second; then it only spreads and sinks slowly, carried by the wind.
      const stop = Math.exp(-dt * 1.8);
      const vx = wind.vx * (0.25 + 0.75 * wind.open), vz = wind.vz * (0.25 + 0.75 * wind.open);
      p.vx = vx + (p.vx - vx) * stop;
      p.vz = vz + (p.vz - vz) * stop;
      p.vy = -0.012 + (p.vy + 0.012) * stop;
      p.x += p.vx * dt;
      p.y = Math.max(p.foot + 0.1, p.y + p.vy * dt);
      p.z += p.vz * dt;
      const size = p.size + p.grow * (1 - Math.exp(-p.age * 0.7)) + 0.045 * p.age, f = p.age / p.life;
      this.m.identity();
      e[0] = size;
      e[1] = p.foot;
      e[5] = p.dense * Math.min(1, p.age * 5) * (1 - f) ** 1.6;
      e[10] = p.seed;
      e[12] = p.x;
      e[13] = p.y;
      e[14] = p.z;
      this.dust.setMatrixAt(n++, this.m);
    }
    this.dust.count = n;
    this.dust.instanceMatrix.needsUpdate = true;
  }

  /** How the ground moves the eye and the hull at time t, m. */
  sway(t: number): [number, number, number] {
    const a = 0.035 * this.shake;
    return [a * (noise2(t * 9, 1, 801) - 0.5), a * (noise2(t * 11, 2, 802) - 0.5), a * (noise2(t * 9, 3, 803) - 0.5)];
  }
}
