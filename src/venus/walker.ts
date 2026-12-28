import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { stoneMaterial } from './shaders';

/**
 * An eight-legged walker for Venus: our own design, no such machine exists.
 *
 * Physics: the hull is a free rigid body. Nothing moves it except the forces of the feet
 * that stand on the ground, gravity, buoyancy and the drag of the dense air. A balance
 * controller (as in real legged robots) works out the force and torque the hull needs and
 * shares them among the standing feet; a foot can only push, and only within its
 * friction cone - beyond that it slips. A leg swings when it has fallen too far behind
 * and its neighbours carry the load, so the gait comes out of the motion itself.
 * Simplification: the legs have no inertia of their own.
 */
const N = 8;
const MASS = 720, G = 8.87, AIR = 65, VOLUME = 0.42, DRAG_AREA = 1.1;
const INERTIA = [85, 120, 85];
const HIP_R = 0.5, COXA = 0.16, FEMUR = 0.86, TIBIA = 1.18, REACH = 1.42;
const STAND = 0.8;
const FOOT = 0.03; // pad sole below the ankle
const STEP = 1 / 240;
/** Largest vertical push of one leg, N. */
const PUSH_MAX = 5200;

/** Surface under a foot: height, and whether it is rock (slab) or soil. */
export interface Surface {
  surface(x: number, z: number): number;
  onRock: boolean;
}

interface Leg {
  /** Hip in the hull frame and its outward azimuth. */
  hx: number; hz: number; az: number;
  x: number; y: number; z: number;
  /** Share of load the leg may take, 0 (lifted) .. 1. */
  load: number;
  swing: boolean;
  t: number; dur: number;
  fx: number; fy: number; fz: number;
  tx: number; ty: number; tz: number;
  top: number;
  rock: boolean;
  sink: number;
  /** Force on the hull through this leg, N. */
  px: number; py: number; pz: number;
}

export class Walker {
  readonly group = new THREE.Group();
  readonly pos = new THREE.Vector3();
  readonly quat = new THREE.Quaternion();
  readonly vel = new THREE.Vector3();
  private omega = new THREE.Vector3();
  readonly legs: Leg[] = [];
  /** Wanted: forward and sideways speed (m/s, hull frame), turn rate (rad/s). */
  cmd = { fwd: 0, side: 0, turn: 0 };
  private want = { fwd: 0, side: 0, turn: 0 };
  private acc = 0;
  private hull: THREE.Mesh;
  private parts: THREE.InstancedMesh[];
  onStep?: (x: number, y: number, z: number, rock: boolean) => void;

  constructor(private ground: Surface, x: number, z: number, yaw: number) {
    for (let i = 0; i < N; i++) {
      const side = i < 4 ? 1 : -1;
      const az = side * THREE.MathUtils.degToRad([32, 70, 110, 148][i % 4]);
      this.legs.push({
        hx: Math.sin(az) * HIP_R, hz: Math.cos(az) * HIP_R * 1.15, az, x: 0, y: 0, z: 0, load: 1, swing: false, t: 0, dur: 0.4,
        fx: 0, fy: 0, fz: 0, tx: 0, ty: 0, tz: 0, top: 0, rock: false, sink: 0, px: 0, py: 0, pz: 0,
      });
    }
    const mat = stoneMaterial();
    this.hull = new THREE.Mesh(hullGeometry(), mat);
    this.parts = [coxaGeometry(), boneGeometry(FEMUR, 0.052, 0.04), tibiaGeometry()].map((g) => {
      const m = new THREE.InstancedMesh(g, mat, N);
      m.frustumCulled = false;
      return m;
    });
    this.group.add(this.hull, ...this.parts);
    this.group.traverse((o) => o.layers.set(1)); // not part of the stones' height map
    this.place(x, z, yaw);
  }

  place(x: number, z: number, yaw: number): void {
    this.quat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    this.vel.set(0, 0, 0);
    this.omega.set(0, 0, 0);
    let sum = 0;
    for (const l of this.legs) {
      const [hx, hz] = this.home(l, x, z);
      this.footTarget(l, hx, hz);
      l.x = l.tx; l.y = l.ty; l.z = l.tz;
      l.load = 1; l.swing = false; l.sink = 0;
      sum += l.y;
    }
    this.pos.set(x, sum / N + STAND, z);
    this.draw();
  }

  get yaw(): number {
    const f = new THREE.Vector3(0, 0, 1).applyQuaternion(this.quat);
    return Math.atan2(f.x, f.z);
  }

  /** Where the foot rests when the hull stands at (x, z). */
  private home(l: Leg, x: number, z: number): [number, number] {
    const y = this.yaw, c = Math.cos(y), s = Math.sin(y);
    const r = 0.98, bx = l.hx + Math.sin(l.az) * r, bz = l.hz + Math.cos(l.az) * r;
    return [x + c * bx + s * bz, z - s * bx + c * bz];
  }

  /** Pick a firm, level spot near the wanted one: not a gap between slabs, not an edge. */
  private footTarget(l: Leg, x: number, z: number): void {
    let best = 1e9;
    for (let k = 0; k < 13; k++) {
      const r = k === 0 ? 0 : k < 6 ? 0.08 : 0.17, a = k * 2.39996;
      const px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
      const h = this.ground.surface(px, pz), rock = this.ground.onRock;
      let rough = 0;
      for (let q = 0; q < 4; q++) rough = Math.max(rough, Math.abs(this.ground.surface(px + [0.06, -0.06, 0, 0][q], pz + [0, 0, 0.06, -0.06][q]) - h));
      const score = r + rough * 5 - (rock ? 0.03 : 0);
      if (score < best) {
        best = score;
        l.tx = px; l.ty = h; l.tz = pz; l.rock = rock;
      }
      if (k === 0 && rough < 0.012) return;
    }
  }

  update(dt: number): void {
    this.acc = Math.min(this.acc + dt, 0.1);
    while (this.acc >= STEP) {
      this.acc -= STEP;
      this.step();
    }
    this.draw();
  }

  private step(): void {
    const w = this.want, c = this.cmd, p = this.pos, v = this.vel, o = this.omega;
    const ease = (a: number, b: number, rate: number) => a + Math.min(rate * STEP, Math.max(-rate * STEP, b - a));
    const yaw = this.yaw, sy = Math.sin(yaw), cy = Math.cos(yaw);

    // --- Legs: overstretched ones slow the hull down until they have stepped.
    let strain = 0;
    for (const l of this.legs) {
      if (l.swing) continue;
      const hx = p.x + cy * l.hx + sy * l.hz, hz = p.z - sy * l.hx + cy * l.hz;
      strain = Math.max(strain, Math.hypot(l.x - hx, l.z - hz) / REACH);
    }
    const slow = 1 - THREE.MathUtils.smoothstep(strain, 0.92, 1.1);
    w.fwd = ease(w.fwd, c.fwd * slow, 1.1);
    w.side = ease(w.side, c.side * slow, 1.1);
    w.turn = ease(w.turn, c.turn * slow, 1.6);
    const vx = sy * w.fwd + cy * w.side, vz = cy * w.fwd - sy * w.side;
    const speed = Math.hypot(vx, vz) + Math.abs(w.turn) * 1.1;

    const stanceT = 0.62 - 0.12 * Math.min(1, speed);
    let pick: Leg | null = null, urge = 0;
    for (let i = 0; i < N; i++) {
      const l = this.legs[i];
      const [hx, hz] = this.home(l, p.x, p.z);
      // Speed of the hull over this foot's place (turning included).
      const fx = vx + w.turn * (hz - p.z), fz = vz - w.turn * (hx - p.x);
      if (l.swing) {
        const left = l.dur * (1 - l.t);
        if (l.t < 0.55) this.aim(l, hx + fx * (left + stanceT * 0.5), hz + fz * (left + stanceT * 0.5));
        this.fly(l);
        continue;
      }
      l.load = Math.min(1, l.load + STEP / 0.09);
      const e = Math.hypot(l.x - hx - fx * stanceT * 0.5, l.z - hz - fz * stanceT * 0.5) / (speed < 0.03 ? 0.3 : 0.1 + 0.34 * Math.min(1.2, speed)); // (at rest it does not shuffle)
      if (e > 1 && e > urge && this.mayLift(i)) {
        urge = e;
        pick = l;
      }
    }
    if (pick) {
      pick.swing = true;
      pick.t = 0;
      pick.dur = 0.5 - 0.16 * Math.min(1, speed);
      pick.fx = pick.x; pick.fy = pick.y; pick.fz = pick.z;
      pick.top = -1e9;
      const [hx, hz] = this.home(pick, p.x, p.z);
      this.footTarget(pick, hx + vx * (pick.dur + stanceT / 2), hz + vz * (pick.dur + stanceT / 2));
      this.setTop(pick);
    }

    // --- What the hull needs: hold the height and lean of the ground under the feet, follow the wanted speed.
    let my = 0, mw = 0, sxx = 1e-3, szz = 1e-3, sxz = 0, sxh = 0, szh = 0;
    for (const l of this.legs) {
      const h = l.swing ? l.ty : l.y;
      my += h; mw++;
    }
    my /= mw;
    for (const l of this.legs) {
      const h = (l.swing ? l.ty : l.y) - my, x = l.x - p.x, z = l.z - p.z;
      sxx += x * x; szz += z * z; sxz += x * z; sxh += x * h; szh += z * h;
    }
    const det = sxx * szz - sxz * sxz, gx = (sxh * szz - szh * sxz) / det, gz = (szh * sxx - sxh * sxz) / det;
    // The hull leans with the slope, but less than the slope itself.
    const n = T1.set(-gx * 0.65, 1, -gz * 0.65).normalize();
    const up = T2.set(0, 1, 0).applyQuaternion(this.quat);
    const lean = T3.crossVectors(up, n);
    const weight = MASS * G - AIR * VOLUME * G;
    const rel = v.length();
    const drag = -0.5 * AIR * DRAG_AREA * rel;
    const W = WR;
    const cap = (a: number, m: number) => Math.min(m, Math.max(-m, a));
    W[0] = MASS * cap(7 * (vx - v.x), 3.2) - drag * v.x;
    W[1] = weight + MASS * cap(46 * (my + STAND - p.y) - 11 * v.y, 5) - drag * v.y;
    W[2] = MASS * cap(7 * (vz - v.z), 3.2) - drag * v.z;
    W[3] = INERTIA[0] * cap(75 * lean.x - 14 * o.x, 30);
    W[4] = INERTIA[1] * cap(9 * (w.turn - o.y), 12);
    W[5] = INERTIA[2] * cap(75 * lean.z - 14 * o.z, 30);
    this.share(W);

    // --- The hull moves by the forces it really gets.
    let Fx = drag * v.x, Fy = -weight + drag * v.y, Fz = drag * v.z, Tx = 0, Ty = 0, Tz = 0;
    for (const l of this.legs) {
      if (l.swing) continue;
      const rx = l.x - p.x, ry = l.y - p.y, rz = l.z - p.z;
      Fx += l.px; Fy += l.py; Fz += l.pz;
      Tx += ry * l.pz - rz * l.py; Ty += rz * l.px - rx * l.pz; Tz += rx * l.py - ry * l.px;
      // Soil gives under the pad (about a centimetre per kN), rock does not.
      const s = l.rock ? 0 : Math.min(0.035, Math.max(l.py, 0) * 1.3e-5);
      if (s > l.sink) l.sink += (s - l.sink) * STEP * 14;
    }
    // Belly on the ground: the last support.
    const belly = p.y - 0.42 - this.ground.surface(p.x, p.z);
    if (belly < 0) Fy += -belly * 60000 - Math.min(0, v.y) * 5000;
    v.x += (Fx / MASS) * STEP; v.y += (Fy / MASS) * STEP; v.z += (Fz / MASS) * STEP;
    p.addScaledVector(v, STEP);
    o.x += (Tx / INERTIA[0]) * STEP; o.y += (Ty / INERTIA[1]) * STEP; o.z += (Tz / INERTIA[2]) * STEP;
    const q = this.quat, h = STEP / 2, { x: ox, y: oy, z: oz } = o;
    q.set(q.x + h * (ox * q.w + oy * q.z - oz * q.y), q.y + h * (oy * q.w + oz * q.x - ox * q.z), q.z + h * (oz * q.w + ox * q.y - oy * q.x), q.w - h * (ox * q.x + oy * q.y + oz * q.z)).normalize();
  }

  /** A leg may lift while its neighbours stand loaded and the rest still hold the hull. */
  private mayLift(i: number): boolean {
    const L = this.legs, k = i % 4, own = i - k, other = own ? 0 : 4;
    if (L[i].load < 1) return false;
    const firm = (l: Leg) => !l.swing && l.load > 0.6;
    if (k > 0 && !firm(L[own + k - 1])) return false;
    if (k < 3 && !firm(L[own + k + 1])) return false;
    if (!firm(L[other + k])) return false;
    // Centre of mass inside the support of the others, seen as angles between the feet.
    const a: number[] = [];
    for (let j = 0; j < N; j++) if (j !== i && !L[j].swing) a.push(Math.atan2(L[j].x - this.pos.x, L[j].z - this.pos.z));
    if (a.length < 4) return false;
    a.sort((x, y) => x - y);
    let gap = a[0] + Math.PI * 2 - a[a.length - 1];
    for (let j = 1; j < a.length; j++) gap = Math.max(gap, a[j] - a[j - 1]);
    return gap < 2.75;
  }

  private aim(l: Leg, x: number, z: number): void {
    if (Math.hypot(x - l.tx, z - l.tz) > 0.24) {
      this.footTarget(l, x, z);
      this.setTop(l);
    }
  }

  /** Clearance: over whatever lies between lift-off and landing. */
  private setTop(l: Leg): void {
    let m = Math.max(l.fy, l.ty);
    for (let k = 1; k < 5; k++) m = Math.max(m, this.ground.surface(l.fx + ((l.tx - l.fx) * k) / 5, l.fz + ((l.tz - l.fz) * k) / 5));
    l.top = Math.max(l.top, m + 0.13);
  }

  private fly(l: Leg): void {
    l.load = 0;
    l.sink = Math.max(0, l.sink - STEP * 0.2);
    l.t = Math.min(1, l.t + STEP / l.dur);
    const t = l.t;
    // Up first, across, then straight down: a quintic in time, no jerk at either end.
    const s = THREE.MathUtils.smootherstep(t, 0.12, 0.9);
    l.x += (l.fx + (l.tx - l.fx) * s - l.x) * 0.35;
    l.z += (l.fz + (l.tz - l.fz) * s - l.z) * 0.35;
    const rise = THREE.MathUtils.smootherstep(t, 0, 0.45), fall = THREE.MathUtils.smootherstep(t, 0.5, 1);
    l.y = t < 0.48 ? l.fy + (l.top - l.fy) * rise : l.top + (l.ty - l.top) * fall;
    if (t >= 1) {
      l.x = l.tx; l.y = l.ty; l.z = l.tz;
      l.swing = false;
      l.load = 0.05;
      l.sink = 0;
      this.onStep?.(l.x, l.y, l.z, l.rock);
    }
  }

  /** Share the wrench w (force, torque about the centre of mass) among the standing feet. */
  private share(w: Float64Array): void {
    const p = this.pos, r = RS;
    r.set(w);
    for (const l of this.legs) l.px = l.py = l.pz = 0;
    for (let it = 0; it < 3; it++) {
      M.fill(0);
      for (const l of this.legs) {
        if (l.swing) continue;
        const x = l.x - p.x, y = l.y - p.y, z = l.z - p.z, k = l.load;
        // A = [I; [r]x], M = sum k A At
        const c = [[0, -z, y], [z, 0, -x], [-y, x, 0]];
        for (let a = 0; a < 3; a++) {
          M[a * 6 + a] += k;
          for (let b = 0; b < 3; b++) {
            M[a * 6 + 3 + b] += k * c[b][a];
            M[(3 + b) * 6 + a] += k * c[b][a];
            M[(3 + a) * 6 + 3 + b] += k * (c[a][0] * c[b][0] + c[a][1] * c[b][1] + c[a][2] * c[b][2]);
          }
        }
      }
      for (let a = 0; a < 6; a++) M[a * 6 + a] += 0.02;
      if (!solve6(M, r, Y)) return;
      for (const l of this.legs) {
        if (l.swing) continue;
        const x = l.x - p.x, y = l.y - p.y, z = l.z - p.z;
        l.px += l.load * (Y[0] + Y[4] * z - Y[5] * y);
        l.py += l.load * (Y[1] + Y[5] * x - Y[3] * z);
        l.pz += l.load * (Y[2] + Y[3] * y - Y[4] * x);
        l.py = Math.min(PUSH_MAX, Math.max(0, l.py));
        const mu = l.rock ? 0.62 : 0.72, t = Math.hypot(l.px, l.pz), m = mu * l.py;
        if (t > m) {
          const k = m / Math.max(t, 1e-9);
          // Past the friction cone the pad slides the other way.
          if (it === 2 && l.load > 0.9) {
            const d = Math.min(0.6, (t - m) / 1500) * STEP;
            l.x -= (l.px / t) * d;
            l.z -= (l.pz / t) * d;
            l.y = this.ground.surface(l.x, l.z);
          }
          l.px *= k;
          l.pz *= k;
        }
      }
      if (it === 2) return;
      r.set(w);
      for (const l of this.legs) {
        if (l.swing) continue;
        const x = l.x - p.x, y = l.y - p.y, z = l.z - p.z;
        r[0] -= l.px; r[1] -= l.py; r[2] -= l.pz;
        r[3] -= y * l.pz - z * l.py; r[4] -= z * l.px - x * l.pz; r[5] -= x * l.py - y * l.px;
      }
    }
  }

  /** Hull and the leg joints (inverse kinematics) to the scene. */
  private draw(): void {
    this.hull.position.copy(this.pos);
    this.hull.quaternion.copy(this.quat);
    const inv = Q1.copy(this.quat).invert();
    this.legs.forEach((l, i) => {
      // Ankle in the hull frame.
      const f = T1.set(l.x, l.y - l.sink + FOOT + 0.03, l.z).sub(this.pos).applyQuaternion(inv);
      const a = Math.atan2(f.x - l.hx, f.z - l.hz), dx = Math.sin(a), dz = Math.cos(a);
      const kx = l.hx + dx * COXA, kz = l.hz + dz * COXA, ky = 0.02;
      const out = Math.hypot(f.x - kx, f.z - kz), down = f.y - ky;
      const d = Math.min(FEMUR + TIBIA - 0.01, Math.hypot(out, down));
      const lift = Math.atan2(down, out) + Math.acos(Math.min(1, Math.max(-1, (FEMUR * FEMUR + d * d - TIBIA * TIBIA) / (2 * FEMUR * d))));
      const kneeX = kx + dx * Math.cos(lift) * FEMUR, kneeY = ky + Math.sin(lift) * FEMUR, kneeZ = kz + dz * Math.cos(lift) * FEMUR;
      this.bone(this.parts[0], i, l.hx, ky, l.hz, kx, ky, kz, a);
      this.bone(this.parts[1], i, kx, ky, kz, kneeX, kneeY, kneeZ, a);
      this.bone(this.parts[2], i, kneeX, kneeY, kneeZ, f.x, f.y, f.z, a);
    });
    for (const m of this.parts) m.instanceMatrix.needsUpdate = true;
  }

  /** Orient a part (built along +y from its joint) from a to b; its hinge axis stays level. */
  private bone(m: THREE.InstancedMesh, i: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, yaw: number): void {
    const y = B1.set(bx - ax, by - ay, bz - az).normalize();
    const x = B2.set(Math.cos(yaw), 0, -Math.sin(yaw));
    const z = B3.crossVectors(x, y).normalize();
    X1.makeBasis(x, y, z).setPosition(ax, ay, az);
    m.setMatrixAt(i, X2.compose(this.pos, this.quat, ONE).multiply(X1));
  }
}

const T1 = new THREE.Vector3(), T2 = new THREE.Vector3(), T3 = new THREE.Vector3(), ONE = new THREE.Vector3(1, 1, 1);
const B1 = new THREE.Vector3(), B2 = new THREE.Vector3(), B3 = new THREE.Vector3();
const Q1 = new THREE.Quaternion(), X1 = new THREE.Matrix4(), X2 = new THREE.Matrix4();
const M = new Float64Array(36), WR = new Float64Array(6), RS = new Float64Array(6), Y = new Float64Array(6), E = new Float64Array(42);

/** Solve the 6x6 system m y = r by elimination with pivoting. */
function solve6(m: Float64Array, r: Float64Array, y: Float64Array): boolean {
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < 6; j++) E[i * 7 + j] = m[i * 6 + j];
    E[i * 7 + 6] = r[i];
  }
  for (let c = 0; c < 6; c++) {
    let b = c;
    for (let i = c + 1; i < 6; i++) if (Math.abs(E[i * 7 + c]) > Math.abs(E[b * 7 + c])) b = i;
    if (Math.abs(E[b * 7 + c]) < 1e-9) return false;
    if (b !== c) for (let j = 0; j < 7; j++) [E[c * 7 + j], E[b * 7 + j]] = [E[b * 7 + j], E[c * 7 + j]];
    for (let i = c + 1; i < 6; i++) {
      const k = E[i * 7 + c] / E[c * 7 + c];
      for (let j = c; j < 7; j++) E[i * 7 + j] -= k * E[c * 7 + j];
    }
  }
  for (let i = 5; i >= 0; i--) {
    let s = E[i * 7 + 6];
    for (let j = i + 1; j < 6; j++) s -= E[i * 7 + j] * y[j];
    y[i] = s / E[i * 7 + i];
  }
  return true;
}

// --- Model -----------------------------------------------------------------------------
const SKIN = 0x9d968a, LIMB = 0x877f74, TI = 0x6f6a63, DARK = 0x3a3632, PALE = 0xcfc6b4, GOLD = 0x7a5426, GLASS = 0x0c0a09, RED = 0x9c3416;

/** Colour and kind (1 metal, 2 paint) as the attributes of the stone material. */
export function painted(geo: THREE.BufferGeometry, color: number, kind: 1 | 2, m?: THREE.Matrix4): THREE.BufferGeometry {
  if (m) geo.applyMatrix4(m);
  const g = geo.index ? geo.toNonIndexed() : geo;
  g.deleteAttribute('uv');
  const n = g.getAttribute('position').count, c = new THREE.Color(color);
  const info = new Float32Array(n * 3), col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    info.set([1, 0.5, kind], i * 3);
    col.set([c.r, c.g, c.b], i * 3);
  }
  g.setAttribute('aInfo', new THREE.BufferAttribute(info, 3));
  g.setAttribute('aTint', new THREE.BufferAttribute(col, 3));
  return g;
}

const at = (x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) =>
  new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')).setPosition(x, y, z);

function hullGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  const add = (g: THREE.BufferGeometry, c: number, k: 1 | 2, m?: THREE.Matrix4) => p.push(painted(g, c, k, m));
  // Titanium pressure vessel: a sphere is the shape that bears 90 atmospheres.
  const prof = [[0, -0.31], [0.16, -0.295], [0.3, -0.24], [0.4, -0.15], [0.445, -0.05], [0.45, 0.03], [0.41, 0.15], [0.31, 0.25], [0.17, 0.31], [0, 0.325]].map(([x, y]) => new THREE.Vector2(x, y));
  add(new THREE.LatheGeometry(new THREE.SplineCurve(prof).getPoints(40), 72), SKIN, 1, new THREE.Matrix4().makeScale(1, 1, 1.18));
  // Belt that carries the legs, with bolts.
  add(new THREE.TorusGeometry(0.465, 0.042, 14, 80), TI, 1, at(0, 0.0, 0, Math.PI / 2).multiply(new THREE.Matrix4().makeScale(1, 1.17, 1)));
  for (let i = 0; i < 40; i++) {
    const a = (i / 40) * Math.PI * 2;
    add(new THREE.CylinderGeometry(0.009, 0.009, 0.016, 6), DARK, 1, at(Math.sin(a) * 0.462, 0.045, Math.cos(a) * 0.545));
  }
  // Heat exchanger of the cooling machine on the back: fins in the wind.
  add(new THREE.BoxGeometry(0.3, 0.24, 0.34), TI, 1, at(0, 0.2, -0.28));
  for (let i = 0; i < 17; i++) add(new THREE.BoxGeometry(0.42 - 0.012 * Math.abs(i - 8), 0.17, 0.006), DARK, 1, at(0, 0.36, -0.5 + i * 0.024));
  add(new THREE.CylinderGeometry(0.022, 0.022, 0.4, 14), GOLD, 1, at(-0.17, 0.42, -0.31, Math.PI / 2));
  add(new THREE.CylinderGeometry(0.022, 0.022, 0.4, 14), GOLD, 1, at(0.17, 0.42, -0.31, Math.PI / 2));
  // Eyes: a cluster of quartz windows of different size in front, as a spider's.
  for (const [x, y, r] of [[0.075, 0.135, 0.05], [-0.075, 0.135, 0.05], [0.19, 0.12, 0.03], [-0.19, 0.12, 0.03], [0.135, 0.205, 0.022], [-0.135, 0.205, 0.022]]) {
    const z = 0.5 - Math.abs(x) * 0.32 - (y - 0.1) * 0.75, ry = x * 1.4;
    add(new THREE.CylinderGeometry(r * 1.3, r * 1.4, 0.09, 28), TI, 1, at(x, y, z, Math.PI / 2 - 0.12, ry));
    add(new THREE.SphereGeometry(r, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), GLASS, 1, at(x + Math.sin(ry) * 0.045, y + 0.004, z + 0.042, Math.PI / 2 - 0.12, ry));
  }
  // Drill and sampler under the nose, antenna on top.
  add(new THREE.CylinderGeometry(0.035, 0.035, 0.26, 18), TI, 1, at(0, -0.22, 0.42, 0.25));
  add(new THREE.ConeGeometry(0.022, 0.1, 12), DARK, 1, at(0, -0.39, 0.375, Math.PI + 0.25));
  add(new THREE.CylinderGeometry(0.03, 0.045, 0.07, 18), TI, 1, at(0, 0.35, 0.06));
  const helix = new THREE.CatmullRomCurve3(Array.from({ length: 61 }, (_, i) => new THREE.Vector3(Math.cos(i * 0.6) * 0.045, 0.39 + i * 0.0042, 0.06 + Math.sin(i * 0.6) * 0.045)));
  add(new THREE.TubeGeometry(helix, 240, 0.0035, 6), GOLD, 1);
  add(new THREE.CylinderGeometry(0.006, 0.006, 0.27, 8), PALE, 2, at(0, 0.51, 0.06));
  // Marking stripe.
  add(new THREE.TorusGeometry(0.418, 0.006, 8, 72), RED, 2, at(0, 0.145, 0, Math.PI / 2).multiply(new THREE.Matrix4().makeScale(1, 1.18, 1)));
  return mergeGeometries(p);
}

function coxaGeometry(): THREE.BufferGeometry {
  return mergeGeometries([
    painted(new THREE.CylinderGeometry(0.062, 0.062, 0.13, 24), TI, 1, at(0, 0, 0, Math.PI / 2)),
    painted(new THREE.CylinderGeometry(0.045, 0.05, COXA, 20), DARK, 1, at(0, COXA / 2, 0)),
    painted(new THREE.CylinderGeometry(0.066, 0.066, 0.12, 26), TI, 1, at(0, COXA, 0, 0, 0, Math.PI / 2)),
  ]);
}

/** Hollow-looking tapered limb with a drive housing at its joint and a sinew rod. */
function boneGeometry(len: number, r0: number, r1: number): THREE.BufferGeometry {
  return mergeGeometries([
    painted(new THREE.CylinderGeometry(r1, r0, len * 0.86, 20), LIMB, 1, at(0, len * 0.5, 0)),
    painted(new THREE.CylinderGeometry(r0 * 1.16, r0 * 1.16, 0.035, 22), TI, 1, at(0, len * 0.12, 0)),
    painted(new THREE.CylinderGeometry(r1 * 1.2, r1 * 1.2, 0.035, 22), TI, 1, at(0, len * 0.88, 0)),
    painted(new THREE.CylinderGeometry(0.011, 0.011, len * 0.7, 10), DARK, 1, at(0, len * 0.5, -r0 - 0.018)),
    painted(new THREE.CylinderGeometry(0.02, 0.02, len * 0.3, 12), GOLD, 1, at(0, len * 0.32, -r0 - 0.018)),
    painted(new THREE.CylinderGeometry(0.057, 0.057, 0.115, 26), TI, 1, at(0, len, 0, 0, 0, Math.PI / 2)),
    painted(new THREE.CylinderGeometry(0.026, 0.026, 0.125, 6), DARK, 1, at(0, len, 0, 0, 0, Math.PI / 2)),
  ]);
}

function tibiaGeometry(): THREE.BufferGeometry {
  const parts = [boneGeometry(TIBIA * 0.8, 0.043, 0.026)];
  // Ankle spring, ball and a ribbed pad; three claws for the slabs.
  parts.push(
    painted(new THREE.CylinderGeometry(0.02, 0.022, TIBIA * 0.2, 14), DARK, 1, at(0, TIBIA * 0.9, 0)),
    painted(new THREE.SphereGeometry(0.036, 20, 14), TI, 1, at(0, TIBIA, 0)),
    painted(new THREE.CylinderGeometry(0.085, 0.045, 0.035, 26), TI, 1, at(0, TIBIA + 0.025, 0)),
  );
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + 0.5;
    parts.push(painted(new THREE.ConeGeometry(0.012, 0.07, 8), DARK, 1, at(Math.sin(a) * 0.082, TIBIA + 0.035, Math.cos(a) * 0.082, 0.7, a)));
  }
  return mergeGeometries(parts);
}
