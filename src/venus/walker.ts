import * as THREE from 'three';
import { stoneMaterial } from './shaders';
import { boneGeometry, COXA, coxaGeometry, FEMUR, hullParts, TIBIA, tibiaGeometry } from './walkermodel';
import { Wreck, type Blow } from './wreck';

/**
 * An eight-legged walker for Venus: our own design, no such machine exists.
 *
 * Physics: the hull is a free rigid body. Nothing moves it except the forces of the feet
 * that stand on the ground, gravity, buoyancy and the drag of the dense air. A balance
 * controller (as in real legged robots) works out the force and torque the hull needs and
 * shares them among the standing feet; a foot pushes within its friction cone and slips
 * beyond it, and its claws hold only a little against a pull. A leg swings when it has fallen too far behind
 * and its neighbours carry the load, so the gait comes out of the motion itself.
 * Simplification: while it walks the legs have no inertia of their own.
 *
 * A pad set down on the slant or the edge of a stone may slide off it; the walker dips toward that
 * foot and catches itself. On ground that has let it down, or that is rough, it goes slower. A leading foot
 * touches the ground before it takes weight only where there is a reason to doubt it (doubt): at a brink, up
 * onto a rise or a big stone, where the kind of ground changes, right after a slip. Never twice at one place.
 *
 * It keeps its feet on anything short of a precipice. Over the brink, once the centre of mass has
 * left the feet that stand, it falls as an articulated body: the hull and the three joints of every
 * leg move by gravity, drag, contact with friction and joint motors of limited torque. It rights
 * itself with the same motors, as legged robots and tarantulas do: the legs of the higher side
 * lever the hull over the other side, then all gather under it, and it rises on its feet.
 */
const N = 8;
const UP = new THREE.Vector3(0, 1, 0), TURN = new THREE.Quaternion();
const MASS = 720, G = 8.87, AIR = 65, VOLUME = 0.42, DRAG_AREA = 1.1;
const INERTIA = [85, 120, 85];
const HIP_R = 0.5, REACH = 1.42;
const STAND = 0.8;
const FOOT = 0.03; // pad sole below the ankle
const STEP = 1 / 240;
/** Ground farther below the hull than this is out of the legs' reach, m. */
const DEEP = 1.72;
/** A drop below the hull deeper than this is a precipice, m; a shallower one is climbed down. */
const ABYSS = 2.1;
/** A harder blow than this breaks the machine, m/s (invented: a fall from about 2 m). */
const BREAKS = 5.5;
/** Joints of a leg (yaw, lift, bend): inertia seen by the motors, kg m2, and the largest torque, N m. */
const ROTOR = [9, 9, 7], TORQUE = 2400;
/** Seconds its own motors have to put it back on its feet; then it is raised (a liberty: a real one would be lost). */
export const PATIENCE = 10;
/** Reach of the joints, rad: yaw either way from its place, lift, bend of the knee. */
const YAW = 1.1, LIFT = [-1.55, 3], BEND = [0.16, 2.75];
/** Points of the hull that may touch the rock: belly, back, antenna, drill, cooler, and rings round it. */
const BODY: [number, number, number][] = [[0, -0.31, 0], [0, 0.33, 0.06], [0, 0.64, 0.06], [0, -0.42, 0.37], [0.2, 0.445, -0.48], [-0.2, 0.445, -0.48], [0.2, 0.445, -0.14], [-0.2, 0.445, -0.14]];
for (const [n, r, y] of [[7, 0.3, -0.24], [12, 0.5, -0.02], [7, 0.31, 0.25]]) for (let k = 0; k < n; k++) BODY.push([Math.sin((k / n) * 6.2832 + y) * r, y, Math.cos((k / n) * 6.2832 + y) * r * 1.17]);
/** Weight of the torque against the force when the feet cannot give both, 1/m2. */
const LEVEL = 2.5;
/** Largest vertical push of one leg, N. */
const PUSH_MAX = 5200;

/** Surface under a foot: height, and whether it is rock (slab) or soil. */
export interface Surface {
  surface(x: number, z: number): number;
  onRock: boolean;
  /** Kind of ground at the point last looked up: 0 soil, 1 slab, 2 sand, 3 scree. */
  kind?: (x: number, z: number) => number;
  /** Overhanging rock higher than this is a roof, not ground. */
  level?: number;
  /** Top of the cliff at a point, or null. */
  cap?: (x: number, z: number) => number | null;
}

/** A point of the machine that may touch the rock, with the rock's plane as last looked up. */
interface Point {
  /** Hull point (hull frame), or the leg and which part of it (0 foot, 1 knee, 2 shin, 3 thigh). */
  at: [number, number, number] | null; leg: number; part: number; r: number;
  /** Where it was looked up, and how far it may move before the next look. */
  qx: number; qy: number; qz: number; free: number;
  sx: number; sy: number; sz: number; nx: number; ny: number; nz: number; mu: number;
  /** This step: arm from the centre of mass, depth, directions the joints move it in, impulses. */
  x: number; y: number; z: number; deep: number; J: Float64Array; aim: number; push: number; tx: number; ty: number; tz: number; shift: number;
}
interface Fall {
  phase: 'fly' | 'roll' | 'gather' | 'lift';
  /** Seconds it has lain there. */
  down: number;
  /** Hardest blow, m/s; seconds at rest, in all, in this phase, to the next sound. */
  worst: number; rest: number; time: number; t: number; knock: number;
  /** Side whose legs push (+1: the first four), tries so far. */
  side: number; tries: number; told: number;
}

interface Leg {
  /** Joints: yaw, lift of the thigh, bend of the knee; their speeds and where the motors take them. */
  q: number[]; w: number[]; goal: number[]; touch: boolean;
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
  /** How far the place it stands on is beyond the leg's length, m. */
  over: number;
  /** Nothing to stand on within reach: it hangs. */
  hangs: boolean;
  sink: number;
  /** Sliding off a stone: seconds left, speed, m/s. */
  slip: number; sv: number;
  /** Careful step: touches still to make, time into the present one, spots tried. */
  taps: number; tap: number; tries: number;
  /** How long it has been trying to come down where there is no ground at that height, s. */
  late: number;
  /** Time since it was last lifted, s. */
  since: number;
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
  private fall: Fall | null = null;
  /** Broken for good. */
  wrecked = false;
  /** The rock of the cliff at a point: how deep inside its face, and the way out; null outside. */
  wall?: (p: { x: number; y: number; z: number }) => { deep: number; nx: number; nz: number } | null;
  /** A blow while it falls, m/s. */
  onKnock?: (p: THREE.Vector3, speed: number) => void;
  /** It lies still after a fall; worst = the hardest blow, m/s. */
  onFallen?: (worst: number, wrecked: boolean) => void;
  /** 0 stands, 1 has sunk to the ground. */
  crouch = 0;
  private want = { fwd: 0, side: 0, turn: 0 };
  /** Height and lean the hull is taken to: they never jump. */
  private refY = 0;
  private refUp = new THREE.Vector3(0, 1, 0);
  /** Highest ground right under the hull. */
  private under = -1e9;
  private tick = 0;
  /** How long it has been driven on at a brink, and without support, s. */
  private dare = 0;
  /** How long it has been driven on without getting anywhere, feet in the air, s. */
  private stuck = 0;
  private unheld = 0;
  /** How long all feet have stood while it is driven on, s. */
  private froze = 0;
  /** How carefully it goes, 0..1; what a slip has taught it (fades); time to the next possible slip, s. */
  care = 0;
  private shaken = 0;
  /** Share of each kind of ground (Surface.kind) in the last steps. */
  private footing = [0, 0, 0, 0];
  /** Where a foot last felt the ground; feet still to feel it after a slip. */
  private felt = { x: 1e9, z: 0 };
  private wary = 0;
  private calm = 0;
  private points: Point[] = [];
  private acc = 0;
  /** What the falls have done to it. */
  readonly wreck: Wreck;
  private blows: Blow[] = [];
  private before = new THREE.Vector3();
  private parts: THREE.InstancedMesh[];
  /** A pad touches down; weight 0..1 (a careful touch is light). */
  onStep?: (x: number, y: number, z: number, rock: boolean, weight: number) => void;
  /** A pad slides off a stone. */
  onSlip?: (x: number, y: number, z: number) => void;
  /** Chance of a slip where the pad stands badly; replaced by the checks. */
  luck = Math.random;

  constructor(private ground: Surface, x: number, z: number, yaw: number) {
    for (let i = 0; i < N; i++) {
      const side = i < 4 ? 1 : -1;
      const az = side * THREE.MathUtils.degToRad([32, 70, 110, 148][i % 4]);
      this.legs.push({
        hx: Math.sin(az) * HIP_R, hz: Math.cos(az) * HIP_R * 1.15, az, x: 0, y: 0, z: 0, load: 1, swing: false, t: 0, dur: 0.4,
        fx: 0, fy: 0, fz: 0, tx: 0, ty: 0, tz: 0, top: 0, q: [az, 0.7, 1.5], w: [0, 0, 0], goal: [az, 0.7, 1.5], touch: false, rock: false, over: 0, hangs: false, sink: 0, slip: 0, sv: 0, taps: 0, tap: -1, tries: 0, late: 0, since: 9, px: 0, py: 0, pz: 0,
      });
    }
    const point = (at: Point['at'], leg: number, part: number, r: number): Point => ({ at, leg, part, r, qx: 1e9, qy: 0, qz: 0, free: 0, sx: 0, sy: 0, sz: 0, nx: 0, ny: 1, nz: 0, mu: 0.6, x: 0, y: 0, z: 0, deep: 0, J: new Float64Array(9), aim: 0, push: 0, tx: 0, ty: 0, tz: 0, shift: 0 });
    for (const b of BODY) this.points.push(point(b, -1, 0, 0));
    for (let i = 0; i < N; i++) [0.06, 0.062, 0.045, 0.05].forEach((r, part) => this.points.push(point(null, i, part, r)));
    const mat = stoneMaterial();
    this.parts = [coxaGeometry(), boneGeometry(FEMUR, 0.052, 0.04), tibiaGeometry()].map((g) => {
      const m = new THREE.InstancedMesh(g, mat, N);
      m.frustumCulled = false;
      return m;
    });
    const level = (x: number, y: number, z: number) => {
      const g = this.ground, keep = g.level;
      if (keep !== undefined) g.level = y + 0.4;
      const h = g.surface(x, z);
      if (keep !== undefined) g.level = keep;
      return h;
    };
    this.wreck = new Wreck({ pos: this.pos, quat: this.quat, vel: this.vel, spin: this.omega, members: this.parts, joints: (i) => this.places(i) }, { g: G, air: AIR, ground: level, wall: (p) => this.wall?.(p) ?? null, machine: (p) => {
      // The hull as an oval, 0.43 x 0.3 x 0.51 m.
      const q = OWN.set(p.x, p.y, p.z).sub(this.pos);
      if (q.lengthSq() > 0.27) return null;
      q.applyQuaternion(Q1.copy(this.quat).invert());
      const k = Math.sqrt((q.x / 0.43) ** 2 + (q.y / 0.3) ** 2 + (q.z / 0.51) ** 2);
      if (k >= 1 || k < 1e-3) return null;
      const deep = q.length() * (1 / k - 1), n = q.set(q.x / 0.185, q.y / 0.09, q.z / 0.26).normalize().applyQuaternion(this.quat);
      return { deep, nx: n.x, ny: n.y, nz: n.z };
    } }, hullParts(), mat);
    this.group.add(...this.parts, this.wreck.group);
    this.group.traverse((o) => o.layers.set(1)); // not part of the stones' height map
    this.place(x, z, yaw);
  }

  /** level = rock higher than this is a roof (to be put into a passage). */
  place(x: number, z: number, yaw: number, level = 1e9): void {
    this.fall = null;
    this.wreck.reset();
    this.wrecked = this.still = this.rising = false;
    this.loose = this.caught = 0;
    this.stuck = this.dare = this.unheld = this.care = this.shaken = this.wary = 0;
    this.footing.fill(0);
    this.felt.x = 1e9;
    for (const c of this.points) c.qx = 1e9;
    if (this.ground.level !== undefined) this.ground.level = level;
    this.quat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    this.vel.set(0, 0, 0);
    this.omega.set(0, 0, 0);
    this.pos.set(x, this.ground.surface(x, z) + STAND, z); // (the legs are placed from where the hull will be)
    let sum = 0;
    for (const l of this.legs) {
      const [hx, hz] = this.home(l, x, z);
      this.footTarget(l, hx, hz);
      l.x = l.tx; l.y = l.ty; l.z = l.tz;
      l.load = 1; l.swing = false; l.sink = 0; l.hangs = false; l.slip = 0; l.taps = 0; l.tap = -1;
      sum += l.y;
    }
    this.pos.set(x, sum / N + STAND, z);
    this.refY = this.pos.y;
    this.refUp.set(0, 1, 0);
    this.under = this.ground.surface(x, z);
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

  /** Ground that rises above a leg's reach (a steep bank) is not stepped into: from there back toward the hip to where a foot can stand. */
  private within(l: Leg, x: number, z: number): [number, number] {
    const c = Math.cos(this.yaw), s = Math.sin(this.yaw), dx = this.pos.x + c * l.hx + s * l.hz - x, dz = this.pos.z - s * l.hx + c * l.hz - z;
    for (let k = 0; k < 8; k++) if (this.ground.surface(x + dx * 0.1 * k, z + dz * 0.1 * k) - this.pos.y < 0.38) return [x + dx * 0.1 * k, z + dz * 0.1 * k];
    return [x + dx * 0.8, z + dz * 0.8];
  }

  /** Pick a firm, level spot near the wanted one: not a gap between slabs, not an edge. */
  private footTarget(l: Leg, x: number, z: number): void {
    let best = 1e9;
    [x, z] = this.within(l, x, z);
    for (let k = 0; k < 13; k++) {
      const r = k === 0 ? 0 : k < 6 ? 0.08 : 0.17, a = k * 2.39996;
      const px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
      const h = this.ground.surface(px, pz), rock = this.ground.onRock;
      let rough = 0;
      for (let q = 0; q < 4; q++) rough = Math.max(rough, Math.abs(this.ground.surface(px + [0.06, -0.06, 0, 0][q], pz + [0, 0, 0.06, -0.06][q]) - h));
      const score = r + rough * 5 - (rock ? 0.03 : 0) + 3 * Math.max(0, h - this.pos.y - 0.1);
      if (score < best) {
        best = score;
        l.tx = px; l.ty = h; l.tz = pz; l.rock = rock;
      }
      if (k === 0 && rough < 0.012) return;
    }
  }

  update(dt: number): void {
    if (this.still) return this.wreck.update(dt);
    this.acc = Math.min(this.acc + dt, 0.1);
    while (this.acc >= STEP) {
      this.acc -= STEP;
      this.step();
    }
    this.draw();
    this.wreck.update(dt);
  }

  private step(): void {
    if (this.ground.level !== undefined) this.ground.level = this.pos.y + 0.6;
    if (this.fall) {
      this.tumble(this.fall);
      return;
    }
    if (this.loses()) return;
    const w = this.want, c = this.cmd, p = this.pos, v = this.vel, o = this.omega;
    const ease = (a: number, b: number, rate: number) => a + Math.min(rate * STEP, Math.max(-rate * STEP, b - a));
    const yaw = this.yaw, sy = Math.sin(yaw), cy = Math.cos(yaw);

    // --- Legs: overstretched ones slow the hull down until they have stepped.
    let strain = 0;
    for (const l of this.legs) {
      if (l.swing || l.hangs) continue;
      const hx = p.x + cy * l.hx + sy * l.hz, hz = p.z - sy * l.hx + cy * l.hz;
      strain = Math.max(strain, Math.hypot(l.x - hx, l.z - hz) / REACH);
    }
    // At a brink it creeps, feeling for ground; only when driven on does it risk its balance.
    const brink = this.legs.some((l) => l.hangs);
    // (A step it can climb down is no brink: there it keeps its balance whatever it is told.)
    const go = Math.hypot(c.fwd, c.side), ax = (sy * c.fwd + cy * c.side) / (go || 1), az = (cy * c.fwd - sy * c.side) / (go || 1);
    // (But driven on and on it does not stand there feeling the air for ever: it goes down.)
    const along = ax * v.x + az * v.z;
    this.stuck = go > 0.2 && brink && along < 0.12 ? Math.min(4, this.stuck + STEP) : Math.max(0, this.stuck - STEP * (go > 0.2 ? 0.5 : 4));
    this.dare = go > 0.2 && this.stuck > 2 ? Math.max(1.2, this.dare + STEP) : brink && go > 0.2 && this.legs.some((l) => l.hangs && [0, 0.7, 1.4].some((k) => this.abyss(l.x + ax * k, l.z + az * k))) ? this.dare + STEP : Math.max(0, this.dare - STEP * 2);
    const slow = Math.max(this.dare > 1.1 ? 0.9 : 0, 1 - THREE.MathUtils.smoothstep(strain, 0.92, 1.1)) * (this.rising ? 0.15 : 1) * (brink ? 0.45 : 1) * (1 - 0.45 * this.care) * (this.dare > 1.1 ? 1 : 1 - 0.75 * THREE.MathUtils.smoothstep(go, 0.8, 1.2) * this.steep);
    w.fwd = ease(w.fwd, c.fwd * slow, 1.1 + 0.6 * Math.max(0, go - 1.3));
    w.side = ease(w.side, c.side * slow, 1.1);
    w.turn = ease(w.turn, c.turn * slow, 1.6);
    const safe = this.balance(sy * w.fwd + cy * w.side, cy * w.fwd - sy * w.side), vx = safe.x, vz = safe.y;
    const speed = Math.hypot(vx, vz) + Math.abs(w.turn) * 1.1;

    const fast = Math.min(1, Math.max(0, speed - 1.4) / 1.2), stanceT = 0.62 - 0.12 * Math.min(1, speed) - 0.16 * fast;
    this.calm -= STEP;
    let pick: Leg | null = null, urge = 0;
    for (let i = 0; i < N; i++) {
      const l = this.legs[i];
      l.since += STEP;
      const [hx, hz] = this.home(l, p.x, p.z);
      // Speed of the hull over this foot's place (turning included).
      const fx = vx + w.turn * (hz - p.z), fz = vz - w.turn * (hx - p.x);
      if (l.hangs) {
        this.dangle(l, hx + fx * 0.25, hz + fz * 0.25);
        continue;
      }
      if (l.swing) {
        const left = l.dur * (1 - l.t);
        if (l.t < 0.55) this.aim(l, hx + fx * (left + stanceT * 0.5), hz + fz * (left + stanceT * 0.5));
        this.fly(l);
        continue;
      }
      // Stretched past its length it comes off, whatever the others do.
      if (Math.hypot(l.x - p.x - cy * l.hx - sy * l.hz, l.y - p.y, l.z - p.z + sy * l.hx - cy * l.hz) > 2.12 || l.y - p.y > 0.6) {
        // (Lifted and set down again like any other step, not dragged after the hull.)
        this.lift(l, vx, vz, 0.3, stanceT);
        continue;
      }
      if (l.slip > 0) {
        this.slide(l);
        continue;
      }
      l.load = Math.min(1, l.load + STEP / (0.09 + 0.2 * this.care - 0.04 * fast));
      const e = Math.hypot(l.x - hx - fx * stanceT * 0.5, l.z - hz - fz * stanceT * 0.5) / (speed < 0.03 ? 0.3 : 0.1 + 0.34 * Math.min(1.2, speed)) + (l.over > 0.015 ? 1 + 30 * l.over : 0); // (at rest it does not shuffle; a foot out of reach steps closer first)
      if (e > 1 && e > urge && this.mayLift(i)) {
        urge = e;
        pick = l;
      }
    }
    // At a run the hull may get ahead of its feet, and then none of them may lift without the balance being lost: it would
    // stand like that for ever. So the one farthest from its place goes first, neighbours or not, then the next.
    this.froze = !pick && strain > 0.75 && (go > 0.1 || Math.abs(c.turn) > 0.1) && !this.legs.some((l) => l.swing || l.hangs || l.slip > 0) ? this.froze + STEP : 0;
    if (this.froze > 0.25) {
      let far = -1;
      for (const l of this.legs) {
        const [hx, hz] = this.home(l, p.x, p.z), d = Math.hypot(l.x - hx, l.z - hz) * Math.min(1, l.since / 6);
        if (d > far) { far = d; pick = l; }
      }
      this.froze = 0;
    }
    if (pick) {
      this.lift(pick, vx, vz, (0.5 - 0.16 * Math.min(1, speed) - 0.1 * fast) * (1 + 0.35 * this.care), stanceT);
    }

    // --- What the hull needs: hold the height and lean of the ground under the feet, follow the wanted speed.
    let my = 0, mw = 0, sxx = 1e-3, szz = 1e-3, sxz = 0, sxh = 0, szh = 0;
    for (const l of this.legs) {
      if (l.hangs) continue;
      const h = l.swing ? l.ty : l.y;
      my += h; mw++;
    }
    my /= Math.max(1, mw);
    for (const l of this.legs) {
      if (l.hangs) continue;
      const h = (l.swing ? l.ty : l.y) - my, x = l.x - p.x, z = l.z - p.z;
      sxx += x * x; szz += z * z; sxz += x * z; sxh += x * h; szh += z * h;
    }
    const det = sxx * szz - sxz * sxz, gx = (sxh * szz - szh * sxz) / det, gz = (szh * sxx - sxh * sxz) / det;
    if ((this.tick & 15) === 0) {
      // A steep way down ahead: it brakes before it, or its own weight would run away with it.
      let fallAway = 0;
      if (go > 0.2) for (const d of [0, 0.8, 1.6, 2.4]) fallAway = Math.max(fallAway, (this.ground.surface(p.x + ax * (d - 0.5), p.z + az * (d - 0.5)) - this.ground.surface(p.x + ax * (d + 0.5), p.z + az * (d + 0.5))));
      const s = THREE.MathUtils.smoothstep(fallAway, 0.3, 0.7);
      this.steep += (s - this.steep) * (s > this.steep ? 0.5 : 0.08);
      // Uneven footholds, a brink, a slip a moment ago: with care.
      let rough = 0;
      for (const l of this.legs) if (!l.hangs) rough += ((l.swing ? l.ty : l.y) - my - gx * (l.x - p.x) - gz * (l.z - p.z)) ** 2;
      const want = Math.max(this.shaken, 0.8 * THREE.MathUtils.smoothstep(Math.sqrt(rough / Math.max(1, mw)), 0.1, 0.24), brink ? 0.7 : 0);
      this.shaken = Math.max(0, this.shaken - (STEP * 16) / 7);
      this.care += Math.min(STEP * 16 * 1.6, Math.max(-STEP * 16 * 0.3, want - this.care));
    }
    // The hull leans with the slope, but less than the slope itself.
    const tilt = Math.hypot(gx, gz), held = tilt > 1e-6 ? Math.min(tilt * 0.65, 0.5) / tilt : 0;
    const n = this.refUp, turnBy = n.angleTo(T1.set(-gx * held, 1, -gz * held).normalize());
    if (turnBy > 1e-5) n.lerp(T1, Math.min(1, ((this.rising ? 0.45 : 0.9) * STEP) / turnBy)).normalize();
    // Belly clear of whatever is under it; lower when a foot finds no ground.
    if ((this.tick++ & 15) === 0) {
      this.under = -1e9;
      for (let k = 0; k < 7; k++) this.under = Math.max(this.under, this.ground.surface(p.x + vx * 0.25 + (k && 0.36 * Math.cos(k * 1.047)), p.z + vz * 0.25 + (k && 0.36 * Math.sin(k * 1.047))));
    }
    const high = Math.max(my + STAND - 0.42 * this.crouch - (brink ? 0.3 : 0), Math.min(this.under + 0.5 - 0.1 * this.crouch, my + 1.05));
    this.refY = ease(this.refY, high, this.rising ? 0.2 : 0.9);
    if (this.rising && Math.abs(high - this.refY) < 0.02) this.rising = false;
    const up = T2.set(0, 1, 0).applyQuaternion(this.quat);
    const lean = T3.crossVectors(up, n);
    const weight = MASS * G - AIR * VOLUME * G;
    const rel = v.length();
    const drag = -0.5 * AIR * DRAG_AREA * rel;
    const W = WR;
    const cap = (a: number, m: number) => Math.min(m, Math.max(-m, a));
    const pull = this.dare > 1.1 ? 6 : 3.2;
    W[0] = MASS * cap(7 * (vx - v.x), pull) - drag * v.x;
    W[1] = weight + MASS * cap(46 * (this.refY - p.y) - 11 * v.y, 5) - drag * v.y;
    W[2] = MASS * cap(7 * (vz - v.z), pull) - drag * v.z;
    W[3] = INERTIA[0] * cap(75 * lean.x - 14 * o.x, 30);
    W[4] = INERTIA[1] * cap(9 * (w.turn - o.y), 12);
    W[5] = INERTIA[2] * cap(75 * lean.z - 14 * o.z, 30);
    this.share(W);
    // --- The hull moves by the forces it really gets.
    let Fx = drag * v.x, Fy = -weight + drag * v.y, Fz = drag * v.z, Tx = 0, Ty = 0, Tz = 0;
    for (const l of this.legs) {
      if (l.swing || l.hangs) continue;
      const rx = l.x - p.x, ry = l.y - p.y, rz = l.z - p.z;
      Fx += l.px; Fy += l.py; Fz += l.pz;
      Tx += ry * l.pz - rz * l.py; Ty += rz * l.px - rx * l.pz; Tz += rx * l.py - ry * l.px;
      // Soil gives under the pad (about a centimetre per kN), rock does not.
      const s = l.rock ? 0 : Math.min(0.035, Math.max(l.py, 0) * 1.3e-5);
      if (s > l.sink) l.sink += (s - l.sink) * STEP * 14;
    }
    // A foot whose ground has come up (a slab built under it, a stone rolled there) goes up with it.
    const l0 = this.legs[(this.tick >> 1) % N];
    if (!(this.tick & 1) && !l0.swing && !l0.hangs && l0.slip <= 0) {
      const h = this.ground.surface(l0.x, l0.z), up = h - l0.y;
      if (up > 0.01 && h - p.y < 0.4) {
        l0.y += Math.min(up, 0.012);
        l0.rock = this.ground.onRock;
        l0.sink = Math.max(0, l0.sink - 0.004);
      }
    }
    v.x += (Fx / MASS) * STEP; v.y += (Fy / MASS) * STEP; v.z += (Fz / MASS) * STEP;
    o.x += (Tx / INERTIA[0]) * STEP; o.y += (Ty / INERTIA[1]) * STEP; o.z += (Tz / INERTIA[2]) * STEP;
    this.collide(BODY.length, null);
  }

  /** A leg begins a step to where it will be wanted while the hull goes on at (vx, vz). */
  private lift(l: Leg, vx: number, vz: number, dur: number, stanceT: number): void {
    l.swing = true;
    l.hangs = false;
    l.slip = 0;
    l.t = 0;
    l.dur = dur;
    l.tries = l.taps = l.late = l.since = 0;
    l.tap = -1;
    l.fx = l.x; l.fy = l.y; l.fz = l.z;
    l.top = -1e9;
    l.px = l.py = l.pz = 0;
    const [hx, hz] = this.home(l, this.pos.x, this.pos.z);
    this.footTarget(l, hx + vx * (dur + stanceT / 2), hz + vz * (dur + stanceT / 2));
    this.shallow(l);
    this.setTop(l);
  }

  /** Move the hull by its speeds. */
  private advance(vx: number, vy: number, vz: number, ox: number, oy: number, oz: number): void {
    this.pos.x += vx * STEP; this.pos.y += vy * STEP; this.pos.z += vz * STEP;
    const q = this.quat, h = STEP / 2;
    q.set(q.x + h * (ox * q.w + oy * q.z - oz * q.y), q.y + h * (oy * q.w + oz * q.x - ox * q.z), q.z + h * (oz * q.w + ox * q.y - oy * q.x), q.w - h * (ox * q.x + oy * q.y + oz * q.z)).normalize();
  }

  /**
   * The wanted speed as far as balance allows: toward an edge of the support (the polygon of standing
   * feet) no faster than the room left to it, and back inside when the centre of mass is beyond it.
   */
  private balance(x: number, z: number): THREE.Vector2 {
    const p = this.pos, out = HELD.set(x, z);
    if (this.dare > 1.1) return out.multiplyScalar(Math.min(1 + Math.min(3, (this.dare - 1.1) * 0.6), 0.8 / (out.length() || 1))); // (driven over: it creeps on, never with a rush)
    const a = this.legs.filter((l) => !l.swing && !l.hangs).map((l) => ({ x: l.x - p.x, z: l.z - p.z, a: Math.atan2(l.x - p.x, l.z - p.z) })).sort((u, v) => u.a - v.a);
    if (a.length < 3) return out.multiplyScalar(0.3);
    let gap = 0;
    a.forEach((u, i) => (gap = Math.max(gap, i ? u.a - a[i - 1].a : u.a + Math.PI * 2 - a[a.length - 1].a)));
    if (gap > 2.95) {
      let mx = 0, mz = 0;
      for (const u of a) { mx += u.x / a.length; mz += u.z / a.length; }
      const l = Math.hypot(mx, mz) || 1;
      return out.set((mx / l) * 0.5, (mz / l) * 0.5);
    }
    for (let i = 0; i < a.length; i++) {
      const u = a[i], v = a[(i + 1) % a.length], ex = v.x - u.x, ez = v.z - u.z, l = Math.hypot(ex, ez) || 1;
      let nx = ez / l, nz = -ex / l, room = u.x * nx + u.z * nz;
      if (room < 0) { nx = -nx; nz = -nz; room = -room; }
      const over = out.x * nx + out.y * nz - 4 * Math.max(0, room - 0.1);
      if (over > 0) out.set(out.x - nx * over, out.y - nz * over);
    }
    return out;
  }

  /** A leg may lift while its neighbours stand loaded and the rest still hold the hull. */
  private mayLift(i: number): boolean {
    const L = this.legs, k = i % 4, own = i - k, other = own ? 0 : 4;
    if (L[i].load < 1) return false;
    const firm = (l: Leg) => l.hangs || (!l.swing && l.load > 0.6);
    if (k > 0 && !firm(L[own + k - 1])) return false;
    if (k < 3 && !firm(L[own + k + 1])) return false;
    if (!firm(L[other + k])) return false;
    // Centre of mass inside the support of the others, seen as angles between the feet.
    const a: number[] = [];
    for (let j = 0; j < N; j++) if (j !== i && !L[j].swing && !L[j].hangs) a.push(Math.atan2(L[j].x - this.pos.x, L[j].z - this.pos.z));
    // (Driven over a brink it gropes on, and loses its balance once nothing is under it.)
    const over = this.dare > 1.1 && this.beyond(this.ground.surface(this.pos.x, this.pos.z));
    if (over) return a.length > 2;
    if (a.length < 4) return false;
    a.sort((x, y) => x - y);
    let gap = a[0] + Math.PI * 2 - a[a.length - 1];
    for (let j = 1; j < a.length; j++) gap = Math.max(gap, a[j] - a[j - 1]);
    return gap < 2.75;
  }

  /** Ground of this height is out of a leg's reach, far below the hull or above it. */
  private beyond(h: number): boolean {
    return this.pos.y - h > DEEP || h - this.pos.y > 0.4;
  }

  /** A precipice, not a slope, between the hull and this place. */
  private abyss(x: number, z: number): boolean {
    const drop = this.pos.y - this.ground.surface(x, z);
    return drop > ABYSS && drop - STAND > 1.3 * Math.hypot(x - this.pos.x, z - this.pos.z);
  }

  /** No foot reaches the bottom of a precipice: it stops at arm's length. */
  private shallow(l: Leg): void {
    if (this.beyond(l.ty)) l.ty = this.pos.y - STAND - 0.15;
  }

  /** Over the brink a leg hangs, feeling for ground; where it finds some it goes straight down on it. */
  private dangle(l: Leg, x: number, z: number): void {
    [x, z] = this.within(l, x, z);
    const k = 1 - Math.exp(-STEP * (this.ground.surface(l.x, l.z) > l.y + 0.05 ? 24 : 6)); // (out of a bank at once)
    l.load = 0;
    l.px = l.py = l.pz = 0;
    let h = this.ground.surface(l.x, l.z);
    if (this.beyond(h)) {
      l.x += (x - l.x) * k;
      l.z += (z - l.z) * k;
      h = this.ground.surface(l.x, l.z);
    }
    if (this.beyond(h)) {
      l.y += (this.pos.y - STAND * 0.9 - l.y) * k;
      return;
    }
    l.y += Math.min(3.5 * STEP, Math.max(-3.5 * STEP, h - l.y));
    if (Math.abs(l.y - h) > 0.02) return;
    l.hangs = false;
    l.rock = this.ground.onRock;
    l.y = h;
    l.load = 0.05;
  }

  /** It falls only when nothing holds it: its centre of mass beyond the standing feet and no ground within reach below. */
  private loses(): boolean {
    const p = this.pos;
    let held = this.upright > 0.5;
    if (held && this.legs.some((l) => l.hangs) && p.y - this.ground.surface(p.x, p.z) > DEEP) {
      // Widest gap between the feet as seen from the centre of mass: half a turn = the edge of support.
      const a = this.legs.filter((l) => !l.swing && !l.hangs).map((l) => Math.atan2(l.x - p.x, l.z - p.z)).sort((x, y) => x - y);
      let gap = a.length ? a[0] + Math.PI * 2 - a[a.length - 1] : 7;
      for (let j = 1; j < a.length; j++) gap = Math.max(gap, a[j] - a[j - 1]);
      held = gap < Math.PI;
    }
    this.unheld = held ? 0 : this.unheld + STEP;
    if (this.unheld < 0.05) return false;
    this.unheld = 0;
    this.joints();
    for (const l of this.legs) {
      l.goal = [...l.q];
      l.w.fill(0);
    }
    for (const c of this.points) c.qx = 1e9;
    this.fall = { phase: 'fly', worst: 0, rest: 0, time: 0, t: 0, knock: 0, side: 0, tries: 0, told: 0, down: 0 };
    this.rising = false;
    Object.assign(this.want, { fwd: 0, side: 0, turn: 0 });
    return true;
  }

  /** Lays it on its back where it stands (for the checks). */
  topple(): void {
    this.joints();
    for (const l of this.legs) { l.goal = [...l.q]; l.w.fill(0); }
    for (const c of this.points) c.qx = 1e9;
    this.quat.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 2.9));
    this.pos.y += 0.9;
    this.fall = { phase: 'fly', worst: 0, rest: 0, time: 0, t: 0, knock: 0, side: 0, tries: 0, told: 0, down: 0 };
  }

  /** Caught on an upright face, high above its foot: the way out (unit x, z); else null. */
  perch?: () => [number, number] | null;
  /** Seconds it still slides without a hold, and which way. */
  private loose = 0;
  private caught = 0;
  private away: [number, number] = [0, 0];

  private still = false;
  /** How steep the way down ahead is, 0 .. 1. */
  private steep = 0;
  private rising = false;
  /** How far the antenna on its back points up: 1 upright, -1 upside down. */
  get upright(): number {
    return 1 - 2 * (this.quat.x ** 2 + this.quat.z ** 2);
  }
  /** Seconds it has been lying there and trying to rise; 0 on its feet, or wrecked. */
  get down(): number {
    return this.wrecked ? 0 : this.fall?.down ?? 0;
  }
  /** Set on its feet without waiting any longer. */
  raise(): void {
    if (this.fall && !this.wrecked && this.fall.phase !== 'fly') this.fall.down = Math.max(this.fall.down, PATIENCE);
  }
  get falling(): boolean {
    return !!this.fall;
  }

  /** Falling, lying, rolling over: hull and joints under gravity, motors and the rock. */
  private tumble(f: Fall): void {
    const v = this.vel, o = this.omega;
    f.time += STEP;
    f.t += STEP;
    f.knock -= STEP;
    if (f.phase !== 'fly' && !this.wrecked) f.down += STEP;
    if (f.phase === 'lift') return this.hoist(f);
    if (f.down > PATIENCE && this.loose <= 0) {
      f.phase = 'lift';
      f.t = 0;
      return;
    }
    v.y -= (1 - (AIR * VOLUME) / MASS) * G * STEP;
    v.multiplyScalar(1 - Math.min(0.5, ((0.5 * AIR * DRAG_AREA * v.length()) / MASS) * STEP));
    o.multiplyScalar(1 - (0.25 + 0.25 * o.length()) * STEP);
    // Hooked on a ledge of the wall it does not hang there for ever: the legs give, it slides off and falls on.
    this.caught = v.lengthSq() < 0.2 ? this.caught + STEP : 0;
    this.loose -= STEP;
    if (this.caught > 1.4 && !this.wrecked) {
      const out = this.perch?.();
      this.caught = 0.9;
      if (out) {
        this.away = out;
        this.loose = 0.7;
        f.phase = 'fly';
        f.t = f.rest = f.tries = 0;
      }
    }
    if (this.loose > 0) {
      v.x += this.away[0] * 3.5 * STEP;
      v.z += this.away[1] * 3.5 * STEP;
    }
    this.steer(f);
    if (!this.fall) return; // (on its feet again)
    this.before.copy(v);
    this.blows.length = 0;
    this.collide(this.points.length, f);
    if (this.blows.length) {
      const fatal = this.wrecked || f.worst > BREAKS;
      if (fatal) this.draw(); // (what breaks off starts from where it is now)
      this.wreck.strike(this.blows, this.before, fatal);
    }
    for (const l of this.legs)
      for (let j = 0; j < 3; j++) {
        l.q[j] += l.w[j] * STEP;
        const lo = j === 0 ? l.az - YAW : j === 1 ? LIFT[0] : BEND[0], hi = j === 0 ? l.az + YAW : j === 1 ? LIFT[1] : BEND[1];
        if (l.q[j] >= lo && l.q[j] <= hi) continue;
        l.q[j] = Math.min(hi, Math.max(lo, l.q[j]));
        l.w[j] = 0;
      }
    if (this.wrecked) {
      f.rest = v.length() < 0.15 && o.length() < 0.25 ? f.rest + STEP : 0;
      if (f.rest > 0.5 || f.t > 7) {
        this.still = true;
        v.set(0, 0, 0);
        o.set(0, 0, 0);
        this.report(f);
      }
    } else if (f.worst > BREAKS) {
      this.wrecked = true;
      f.t = f.rest = 0;
    }
    this.feet();
  }

  /** Raised level and set on its feet, slowly, whatever it lies on. */
  private hoist(f: Fall): void {
    const p = this.pos, k = Math.min(1, f.t / 1.2);
    let top = -1e9;
    for (let a = 0; a < 7; a++) top = Math.max(top, this.ground.surface(p.x + (a && 0.45 * Math.cos(a * 1.047)), p.z + (a && 0.45 * Math.sin(a * 1.047))));
    this.vel.set(0, 0, 0);
    this.omega.set(0, 0, 0);
    p.y += Math.min(0.9 * STEP, Math.max(-0.9 * STEP, top + STAND - p.y)) * k;
    // (Which way it faces stays as it is, as far as it faces anywhere.)
    const up = T2.set(0, 1, 0).applyQuaternion(this.quat), turn = up.angleTo(UP), axis = T3.crossVectors(up, UP);
    if (axis.lengthSq() < 1e-4) axis.set(0, 0, 1).applyQuaternion(this.quat);
    if (turn > 1e-3) this.quat.premultiply(TURN.setFromAxisAngle(axis.normalize(), Math.min(turn, 1.6 * STEP * k))).normalize();
    for (const l of this.legs) {
      const want = [l.az, 0.72, 1.79];
      for (let j = 0; j < 3; j++) l.q[j] += Math.min(1.7 * STEP, Math.max(-1.7 * STEP, want[j] - l.q[j]));
      l.w.fill(0);
    }
    this.feet();
    if (turn < 0.02 && Math.abs(top + STAND - p.y) < 0.02 && f.t > 1.5) this.stand();
  }

  private report(f: Fall): void {
    // (It may lie still whole, slip farther and break only then: that is told as well, or the game never ends.)
    const news = this.wrecked ? 2 : 1;
    if (f.told < news) this.onFallen?.(f.worst, this.wrecked);
    f.told = Math.max(f.told, news);
  }

  /** Where the motors take the joints: brace, lever the hull over, gather the feet. */
  private steer(f: Fall): void {
    const v = this.vel, o = this.omega, p = this.pos, g = this.ground, e = 0.7;
    const to = (phase: Fall['phase']) => { f.phase = phase; f.t = f.rest = 0; };
    // Lean against the ground here, not against the plumb line.
    if ((this.tick++ & 15) === 0) {
      this.refUp.set(g.surface(p.x - e, p.z) - g.surface(p.x + e, p.z), 2 * e, g.surface(p.x, p.z - e) - g.surface(p.x, p.z + e)).normalize();
      if (this.refUp.y < 0.7) this.refUp.set(0, 1, 0);
    }
    const X = T1.set(1, 0, 0).applyQuaternion(this.quat), xy = X.y, hill = -(X.x * this.refUp.x + X.z * this.refUp.z);
    const up = T2.set(0, 1, 0).applyQuaternion(this.quat).dot(this.refUp);
    const quiet = this.points.some((c) => c.push > 0) && v.length() < 0.3 && o.length() < 0.45;
    let stiff = 1400, rate = 2.4;
    if (this.wrecked || this.loose > 0) stiff = 0;
    else if (f.phase === 'fly') {
      for (const l of this.legs) this.goal(l, l.az, 0.75, 1.6);
      f.rest = quiet ? f.rest + STEP : 0;
      if (f.rest > 0.55 || f.t > 9) {
        this.report(f);
        // The higher side pushes; flat on its back, the uphill one.
        f.side = Math.abs(xy) > 0.12 ? Math.sign(xy) : Math.abs(hill) > 0.06 ? Math.sign(hill) : Math.sin(p.x * 91) > 0 ? 1 : -1;
        to(up > 0.45 ? 'gather' : 'roll');
      }
    } else if (f.phase === 'roll') {
      stiff = 2600;
      rate = 1.15 + 0.25 * Math.min(3, f.tries);
      this.legs.forEach((l, i) => {
        // First the legs fold and take hold, then the pushing side sweeps over the back; the others lie
        // slack along the axis of the roll, out of its way.
        if ((i < 4 ? 1 : -1) !== f.side) {
          const n = i % 4, axis = Math.sign(l.az) * (Math.abs(l.az) < Math.PI / 2 ? 0.08 + 0.2 * n : Math.PI - 0.08 - 0.2 * (3 - n));
          // (Once it stands on its flank they reach out toward the back: nothing props the belly up any more.)
          this.goal(l, axis, up > -0.15 ? 1.5 : 0.05, up > -0.15 ? 0.3 : 0.7);
        }
        else if (f.t < 0.9) this.goal(l, l.az, Math.min(l.q[1], 0.5), 0.9);
        else this.goal(l, l.az + ((Math.sign(l.az) * Math.PI) / 2 - l.az) * 0.5, 3.7, 0.25); // (beyond its reach: full force to the end)
      });
      if (up > 0.35) to('gather'); // past the edge of its flank: let down on its feet
      else if (f.t > 4.5) {
        f.tries++;
        f.side = Math.abs(xy) > 0.45 && f.tries % 3 ? Math.sign(xy) : -f.side;
        to('roll');
      }
      // (Wedged between rocks a real machine would be lost; this one is helped, more with every try.)
      if (f.tries > 2) this.help(20 * (f.tries - 2));
    } else {
      stiff = f.t < 0.5 ? 1200 : 2600;
      rate = 1.7;
      // Feet out and under, then pressed down until the belly is off the rock.
      const press = THREE.MathUtils.smoothstep(f.t, 0.9, 2.2);
      for (const l of this.legs) this.goal(l, l.az, 0.78 - press * 0.06, 1.62 + press * 0.17);
      let down = 0;
      for (const l of this.legs) if (l.touch) down++;
      f.rest = quiet && up > 0.86 && (down > 4 || f.t > 2.4) ? f.rest + STEP : 0;
      if (f.rest > 0.3) return this.stand();
      if (up < -0.1 || f.t > 5) {
        f.tries++;
        f.side = Math.sign(xy) || 1;
        to(up < 0.5 ? 'roll' : 'gather');
      }
      if (f.tries > 2) this.help(12 * (f.tries - 2));
    }
    for (let i = 0; i < N; i++) {
      const l = this.legs[i], slack = f.phase === 'roll' && (i < 4 ? 1 : -1) !== f.side, k = slack ? 260 : stiff, c = this.wrecked ? 60 : slack ? 90 : 60 + stiff * 0.11;
      for (let j = 0; j < 3; j++) {
        l.goal[j] += Math.min(rate * STEP, Math.max(-rate * STEP, WANT[i * 3 + j] - l.goal[j]));
        // (The goal does not run far ahead of a leg that is held: the push stays bounded.)
        l.goal[j] = Math.min(l.q[j] + 0.85, Math.max(l.q[j] - 0.85, l.goal[j]));
        const h = STEP / ROTOR[j], w = (l.w[j] + h * k * (l.goal[j] - l.q[j])) / (1 + h * c + h * STEP * k);
        l.w[j] += Math.min(TORQUE * h, Math.max(-TORQUE * h, w - l.w[j]));
      }
    }
  }
  private goal(l: Leg, yaw: number, lift: number, bend: number): void {
    const i = this.legs.indexOf(l) * 3;
    WANT[i] = yaw; WANT[i + 1] = lift; WANT[i + 2] = bend;
  }
  /** Turn toward upright, rad/s2. */
  private help(a: number): void {
    const axis = T3.crossVectors(T2.set(0, 1, 0).applyQuaternion(this.quat), this.refUp);
    if (axis.lengthSq() < 0.02) axis.set(0, 0, 1).applyQuaternion(this.quat);
    this.omega.addScaledVector(axis.normalize(), Math.min(a, 60) * STEP);
    this.helped = true;
  }
  /** (For the checks: the motors alone did not do it.) */
  helped = false;

  /** On its feet again: the balance takes over from where the hull and the feet are. */
  private stand(): void {
    this.feet();
    this.fall = null;
    this.rising = true;
    this.refY = this.pos.y;
    this.refUp.set(0, 1, 0).applyQuaternion(this.quat);
    this.under = this.ground.surface(this.pos.x, this.pos.z);
    for (const l of this.legs) {
      l.load = 0.3;
      const h = this.ground.surface(l.x, l.z);
      l.rock = this.ground.onRock;
      if (Math.abs(l.y - h) < 0.05) {
        l.y = h;
        continue;
      }
      // In the air: it steps down.
      l.swing = true;
      l.t = l.load = 0;
      l.dur = 0.6;
      l.fx = l.x; l.fy = l.y; l.fz = l.z;
      l.top = -1e9;
      this.footTarget(l, ...this.home(l, this.pos.x, this.pos.z));
      this.shallow(l);
      this.setTop(l);
    }
  }

  /** Feet from the joint angles. */
  private feet(): void {
    for (const l of this.legs) {
      const c = COXA + Math.cos(l.q[1]) * FEMUR + Math.cos(l.q[1] - l.q[2]) * TIBIA;
      const a = T1.set(l.hx + Math.sin(l.q[0]) * c, 0.02 + Math.sin(l.q[1]) * FEMUR + Math.sin(l.q[1] - l.q[2]) * TIBIA, l.hz + Math.cos(l.q[0]) * c).applyQuaternion(this.quat).add(this.pos);
      l.x = a.x; l.y = a.y - FOOT - 0.03; l.z = a.z;
      l.sink = 0;
      l.swing = l.hangs = false;
    }
  }

  /** The plane of the rock nearest to a point (x, y, z). */
  private look(c: Point, x: number, y: number, z: number): void {
    const g = this.ground;
    c.qx = c.sx = x; c.qy = y; c.qz = c.sz = z;
    if (g.level !== undefined) g.level = y + 0.35;
    const w = this.wall?.({ x, y, z });
    if (w) {
      if (g.level !== undefined) g.level = 1e9;
      const rim = g.surface(x, z);
      if (rim - y > w.deep) {
        // Inside the face: out of it, sideways.
        c.sx = x + w.nx * w.deep; c.sy = y; c.sz = z + w.nz * w.deep;
        c.nx = w.nx; c.ny = 0; c.nz = w.nz; c.mu = 0.55;
        c.free = 0.03;
        return;
      }
      if (g.level !== undefined) g.level = rim + 0.01;
    }
    const h = g.surface(x, z), gap = y - h;
    c.mu = g.onRock ? 0.6 : 0.75;
    c.sy = h;
    if (gap > 0.5) {
      c.nx = c.nz = 0; c.ny = 1;
      c.free = this.nearCliff ? 0.05 : Math.min(0.5, (gap - 0.3) * 0.5);
      return;
    }
    const e = 0.06, a = g.surface(x + e, z) - h, b = h - g.surface(x - e, z), k = g.surface(x, z + e) - h, m = h - g.surface(x, z - e);
    // On top the gentler side counts, so that a step beside it does not push; deep inside a block, the way out does.
    const mix = (s: number, t: number) => (gap < -0.15 === Math.abs(s) > Math.abs(t) ? s : gap >= -0.15 && s * t <= 0 ? 0 : t) / e;
    const gx = Math.max(-2.5, Math.min(2.5, mix(a, b))), gz = Math.max(-2.5, Math.min(2.5, mix(k, m))), l = 1 / Math.sqrt(1 + gx * gx + gz * gz);
    c.nx = -gx * l; c.ny = l; c.nz = -gz * l;
    c.free = this.nearCliff ? 0.025 : Math.max(0.025, gap * 0.3);
  }
  private nearCliff = false;

  /**
   * Contact of the first `count` points with the rock, solved for impulses: nothing sinks in, nothing is
   * flung out. What has got inside is moved out slowly without gaining speed. f = falling (legs take part).
   */
  private collide(count: number, f: Fall | null): void {
    const v = this.vel, o = this.omega, p = this.pos, on = ON;
    if ((this.tick & 31) === 0) this.nearCliff = !!this.wall && [-2, 0, 2].some((a) => [-2, 0, 2].some((b) => (this.ground.cap?.(p.x + a, p.z + b) ?? null) !== null));
    const { x: qx, y: qy, z: qz, w: qw } = this.quat;
    const R0 = 1 - 2 * (qy * qy + qz * qz), R1 = 2 * (qx * qy - qz * qw), R2 = 2 * (qx * qz + qy * qw), R3 = 2 * (qx * qy + qz * qw), R4 = 1 - 2 * (qx * qx + qz * qz), R5 = 2 * (qy * qz - qx * qw), R6 = 2 * (qx * qz - qy * qw), R7 = 2 * (qy * qz + qx * qw), R8 = 1 - 2 * (qx * qx + qy * qy);
    // Inertia about the hull's own axis (R1 R4 R7), turned with it.
    const ia = 1 / INERTIA[0], ib = 1 / INERTIA[1] - ia;
    const V = SPEED, P = SHIFT;
    P.fill(0);
    V[0] = v.x; V[1] = v.y; V[2] = v.z; V[3] = o.x; V[4] = o.y; V[5] = o.z;
    if (f) this.legs.forEach((l, i) => { V.set(l.w, 6 + i * 3); l.touch = false; });
    on.length = 0;
    for (let j = 0; j < N * 3; j++) FREE[j] = 1 / ROTOR[j % 3];
    for (let n = 0; n < count; n++) {
      const c = this.points[n];
      let x = 0, y = 0, z = 0;
      c.push = 0;
      if (this.missing(c, n)) continue;
      if (c.at) { x = c.at[0]; y = c.at[1]; z = c.at[2]; }
      else {
        const l = this.legs[c.leg], s = Math.sin(l.q[0]), k = Math.cos(l.q[0]), t = l.q[1], u = t - l.q[2];
        const thigh = c.part === 3 ? 0.55 * FEMUR : FEMUR, shin = c.part === 0 ? TIBIA : c.part === 2 ? 0.5 * TIBIA : 0;
        const a1 = Math.cos(t) * thigh, b1 = Math.sin(t) * thigh, a2 = Math.cos(u) * shin, b2 = Math.sin(u) * shin, out = COXA + a1 + a2;
        x = l.hx + s * out; y = 0.02 + b1 + b2; z = l.hz + k * out;
        // Yaw, lift, bend: how the point moves with each.
        const J = c.J, lo = -(b1 + b2), lu = a1 + a2;
        const put = (i: number, jx: number, jy: number, jz: number) => { J[i] = R0 * jx + R1 * jy + R2 * jz; J[i + 1] = R3 * jx + R4 * jy + R5 * jz; J[i + 2] = R6 * jx + R7 * jy + R8 * jz; };
        put(0, k * out, 0, -s * out);
        put(3, s * lo, lu, k * lo);
        put(6, s * b2, -a2, k * b2);
      }
      c.x = R0 * x + R1 * y + R2 * z; c.y = R3 * x + R4 * y + R5 * z; c.z = R6 * x + R7 * y + R8 * z;
      const wx = p.x + c.x, wy = p.y + c.y, wz = p.z + c.z;
      if (Math.abs(wx - c.qx) + Math.abs(wy - c.qy) + Math.abs(wz - c.qz) > c.free) this.look(c, wx, wy, wz);
      c.deep = (c.sx - wx) * c.nx + (c.sy - wy) * c.ny + (c.sz - wz) * c.nz + c.r;
      if (c.deep < -0.06) continue;
      const vn = this.along(V, c, c.nx, c.ny, c.nz);
      // A gap may close within the step, no more; a hard blow springs back a little.
      c.aim = c.deep < 0 ? c.deep / STEP : vn < -1.2 ? -0.08 * vn : 0;
      if (c.deep < 0 && vn > c.aim) continue;
      // A joint at its stop does not yield: the push goes into the hull.
      if (c.leg >= 0)
        for (let j = 0; j < 3; j++) {
          const q = this.legs[c.leg].q[j], a = this.legs[c.leg].az, lo = j === 0 ? a - YAW : j === 1 ? LIFT[0] : BEND[0], hi = j === 0 ? a + YAW : j === 1 ? LIFT[1] : BEND[1];
          const s = c.J[j * 3] * c.nx + c.J[j * 3 + 1] * c.ny + c.J[j * 3 + 2] * c.nz;
          if ((q < lo + 0.01 && s < 0) || (q > hi - 0.01 && s > 0)) FREE[c.leg * 3 + j] = V[6 + c.leg * 3 + j] = 0;
        }
      c.tx = c.ty = c.tz = c.shift = 0;
      on.push(c);
      if (!f) continue;
      if (c.part === 0 && c.leg >= 0) this.legs[c.leg].touch = true;
      const blow = -(v.x * c.nx + v.y * c.ny + v.z * c.nz);
      if (blow > 2 && c.deep > -0.01) this.blows.push({ x: wx, y: wy, z: wz, nx: c.nx, ny: c.ny, nz: c.nz, speed: blow, leg: c.leg, part: c.part });
      f.worst = Math.max(f.worst, c.leg < 0 ? blow : blow * 0.72); // (legs give, and take a part of it)
      if (vn < -1.2 && f.knock <= 0) {
        f.knock = 0.14;
        this.onKnock?.(T3.set(wx, wy, wz), Math.max(blow, -0.5 * vn));
      }
    }
    // Response of the point to a unit impulse along d.
    const give = (c: Point, dx: number, dy: number, dz: number) => {
      const ax = c.y * dz - c.z * dy, ay = c.z * dx - c.x * dz, az = c.x * dy - c.y * dx, s = R1 * ax + R4 * ay + R7 * az;
      let k = 1 / MASS + ia * (ax * ax + ay * ay + az * az) + ib * s * s;
      if (c.leg >= 0) for (let j = 0; j < 3; j++) k += (c.J[j * 3] * dx + c.J[j * 3 + 1] * dy + c.J[j * 3 + 2] * dz) ** 2 * FREE[c.leg * 3 + j];
      return k;
    };
    const kick = (S: Float64Array, c: Point, dx: number, dy: number, dz: number) => {
      const ax = c.y * dz - c.z * dy, ay = c.z * dx - c.x * dz, az = c.x * dy - c.y * dx, s = ib * (R1 * ax + R4 * ay + R7 * az);
      S[0] += dx / MASS; S[1] += dy / MASS; S[2] += dz / MASS;
      S[3] += ia * ax + s * R1; S[4] += ia * ay + s * R4; S[5] += ia * az + s * R7;
      if (c.leg >= 0) for (let j = 0; j < 3; j++) S[6 + c.leg * 3 + j] += (c.J[j * 3] * dx + c.J[j * 3 + 1] * dy + c.J[j * 3 + 2] * dz) * FREE[c.leg * 3 + j];
    };
    for (let it = 0; it < 10 && on.length; it++)
      for (const c of on) {
        const d = Math.max(-c.push, (c.aim - this.along(V, c, c.nx, c.ny, c.nz)) / give(c, c.nx, c.ny, c.nz));
        c.push += d;
        kick(V, c, c.nx * d, c.ny * d, c.nz * d);
        // Friction against the sliding, within its cone.
        const vx = this.along(V, c, 1, 0, 0), vy = this.along(V, c, 0, 1, 0), vz = this.along(V, c, 0, 0, 1), vn = vx * c.nx + vy * c.ny + vz * c.nz;
        const sx = vx - vn * c.nx, sy = vy - vn * c.ny, sz = vz - vn * c.nz, s = Math.sqrt(sx * sx + sy * sy + sz * sz);
        if (s < 1e-5) continue;
        const m = 1 / give(c, sx / s, sy / s, sz / s);
        let tx = c.tx - sx * m, ty = c.ty - sy * m, tz = c.tz - sz * m;
        const t = Math.sqrt(tx * tx + ty * ty + tz * tz), most = c.mu * c.push * (this.loose > 0 && f ? 0.08 : 1);
        if (t > most) { const q = most / t; tx *= q; ty *= q; tz *= q; }
        kick(V, c, tx - c.tx, ty - c.ty, tz - c.tz);
        c.tx = tx; c.ty = ty; c.tz = tz;
      }
    for (let it = 0; it < 4; it++)
      for (const c of on) {
        if (c.deep < 0.003) continue;
        const d = Math.max(-c.shift, (Math.min(0.9, (0.18 * (c.deep - 0.003)) / STEP) - this.along(P, c, c.nx, c.ny, c.nz)) / give(c, c.nx, c.ny, c.nz));
        c.shift += d;
        kick(P, c, c.nx * d, c.ny * d, c.nz * d);
      }
    v.set(V[0], V[1], V[2]);
    o.set(V[3], V[4], V[5]);
    this.advance(V[0] + P[0], V[1] + P[1], V[2] + P[2], V[3] + P[3], V[4] + P[4], V[5] + P[5]);
    if (f) this.legs.forEach((l, i) => { for (let j = 0; j < 3; j++) { l.w[j] = V[6 + i * 3 + j]; l.q[j] += P[6 + i * 3 + j] * STEP; } });
  }

  /** Speed of a point along d. */
  private along(S: Float64Array, c: Point, dx: number, dy: number, dz: number): number {
    let s = (S[0] + S[4] * c.z - S[5] * c.y) * dx + (S[1] + S[5] * c.x - S[3] * c.z) * dy + (S[2] + S[3] * c.y - S[4] * c.x) * dz;
    if (c.leg >= 0) for (let j = 0; j < 3; j++) s += S[6 + c.leg * 3 + j] * (c.J[j * 3] * dx + c.J[j * 3 + 1] * dy + c.J[j * 3 + 2] * dz);
    return s;
  }

  private aim(l: Leg, x: number, z: number): void {
    if (Math.hypot(x - l.tx, z - l.tz) <= 0.24) return;
    [x, z] = this.within(l, x, z);
    if (Math.hypot(x - l.tx, z - l.tz) > 0.24) {
      this.footTarget(l, x, z);
      this.shallow(l);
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
    const s = THREE.MathUtils.smootherstep(t, 0.08, 0.78);
    l.x += (l.fx + (l.tx - l.fx) * s - l.x) * 0.35;
    l.z += (l.fz + (l.tz - l.fz) * s - l.z) * 0.35;
    const rise = THREE.MathUtils.smootherstep(t, 0, 0.45), fall = THREE.MathUtils.smootherstep(t, 0.56, 1);
    // (No faster than a leg moves, should the goal change under way.)
    const to = t < 0.5 ? l.fy + (l.top - l.fy) * rise : l.top + (l.ty - l.top) * fall, most = 6 * STEP;
    if (l.tap < 0) l.y += Math.min(most, Math.max(-most, to - l.y));
    if (l.tap < 0 && this.tick % 3 === 0) {
      // Never through what lies in the way.
      const h = this.ground.surface(l.x, l.z);
      if (h > l.y && h - this.pos.y < 0.4) l.y = Math.min(h, l.y + 3 * most);
    }
    // (The ground there is not what it was: another place.)
    if (t >= 1 && Math.abs(l.y - l.ty) >= 0.07 && (l.late += STEP) > 0.35) {
      const [hx, hz] = this.home(l, this.pos.x, this.pos.z);
      l.late = l.taps = 0;
      l.tap = -1;
      l.t = 0.1;
      l.fx = l.x; l.fy = l.y; l.fz = l.z;
      l.top = -1e9;
      this.footTarget(l, hx, hz);
      this.shallow(l);
      this.setTop(l);
      return;
    }
    if (t >= 1 && Math.abs(l.y - l.ty) < 0.07) {
      l.x = l.tx; l.y = l.ty; l.z = l.tz;
      const drop = this.beyond(this.ground.surface(l.x, l.z));
      if (l.tap < 0 && l.tries === 0 && !drop) l.taps = this.doubt(l);
      if (l.taps > 0 && !drop && this.feel(l)) return;
      l.tap = -1;
      l.swing = false;
      if (drop) {
        l.hangs = true;
        l.y = this.pos.y - STAND;
        return;
      }
      l.load = 0.05;
      l.sink = 0;
      this.onStep?.(l.x, l.y, l.z, l.rock, 1);
      // Set down badly on a stone, the pad may not hold (never where a fall would follow).
      const bad = this.unsure(l), hurry = 0.5 + 0.5 * Math.min(1.6, Math.hypot(this.vel.x, this.vel.z));
      if (bad > 0 && this.calm < 0 && !this.legs.some((q) => q.hangs || q.slip > 0) && this.luck() < 0.5 * bad * hurry * (1 - 0.75 * this.care)) {
        l.slip = 0.4;
        l.sv = 0.15;
        this.calm = 2.5;
        this.shaken = 1;
        this.wary = 2;
        // The weight it was to carry is not held: the hull dips to that side.
        this.omega.x += 0.3 * (l.z - this.pos.z);
        this.omega.z -= 0.3 * (l.x - this.pos.x);
        this.vel.y -= 0.12;
        this.onSlip?.(l.x, l.y, l.z);
      }
    }
  }

  /** Way down at a foot (into SLOPE), and how steep, as the pad feels it. */
  private slope(l: Leg): number {
    const e = 0.05, at = (x: number, z: number) => this.ground.surface(l.x + x, l.z + z), cap = (v: number) => Math.min(1.5, Math.max(-1.5, v));
    SLOPE.set(cap((at(-e, 0) - at(e, 0)) / (2 * e)), cap((at(0, -e) - at(0, e)) / (2 * e)));
    return SLOPE.length();
  }

  /** How badly a pad stands on a stone: 0 firmly .. 1 on a slant or an edge. */
  private unsure(l: Leg): number {
    const s = this.slope(l);
    return l.rock ? THREE.MathUtils.smoothstep(s, 0.28, 0.85) : 0;
  }

  /** Times to touch the ground here before the foot takes weight: 0 unless something about the place asks for it. */
  private doubt(l: Leg): number {
    const g = this.ground, kind = g.kind ? g.kind(l.tx, l.tz) : Number(l.rock), was = this.footing[kind], known = Math.max(...this.footing);
    for (let k = 0; k < 4; k++) this.footing[k] += (Number(k === kind) - this.footing[k]) / 36;
    // Only the feet that go first, and only while it goes somewhere.
    const go = Math.hypot(this.vel.x, this.vel.z), dx = this.vel.x / (go || 1), dz = this.vel.z / (go || 1);
    if (go < 0.1 || (l.x - this.pos.x) * dx + (l.z - this.pos.z) * dz < 0.55) return 0;
    const since = Math.hypot(l.x - this.felt.x, l.z - this.felt.z), at = (d: number) => g.surface(l.x + dx * d, l.z + dz * d);
    let n = 0;
    if (this.wary > 0) {
      n = 1;
      this.wary--;
    } else if (since > 1.6 && l.y - Math.min(at(0.3), at(0.6)) > 0.5) n = 2; // a brink
    else if (since > 2.8) {
      // A rise: this place stands above the ground behind it, more than the slope there would have it.
      const step = l.y - at(-0.35), slope = Math.max(0, at(-0.35) - at(-0.7));
      if (step - slope > 0.17) n = 1;
      else if (known > 0.75 && was < 0.08) n = 1; // other ground than it has walked on
    }
    if (n) {
      this.felt.x = l.x;
      this.felt.z = l.z;
    }
    return n;
  }

  /** A careful foot touches, lifts a little, touches again; from a bad spot it moves on. False: it may stand. */
  private feel(l: Leg): boolean {
    const T = 0.3;
    if (l.tap < 0) {
      l.tap = 0;
      this.onStep?.(l.x, l.y, l.z, l.rock, 0.15);
      if (l.tries < 2 && this.unsure(l) > 0.25) {
        // Not here: the pad gives. Another place a hand's breadth away.
        l.tries++;
        l.tap = -1;
        const a = Math.atan2(SLOPE.x, SLOPE.y) + (l.tries - 1.5) * 1.6;
        l.fx = l.x; l.fy = l.y; l.fz = l.z;
        l.t = 0.12;
        l.dur = 0.42;
        l.top = -1e9;
        this.footTarget(l, l.x + Math.sin(a) * 0.17, l.z + Math.cos(a) * 0.17);
        this.shallow(l);
        this.setTop(l);
        return true;
      }
    }
    l.tap += STEP;
    // (Pressed for a moment, then lifted some centimetres and put back.)
    const k = l.tap / T;
    if (k >= 1) {
      l.tap = 0;
      l.taps--;
      if (l.taps > 0) this.onStep?.(l.x, l.y, l.z, l.rock, 0.2);
      return l.taps > 0;
    }
    l.y = l.ty + 0.055 * Math.sin(Math.PI * THREE.MathUtils.smoothstep(k, 0.3, 1)) ** 2;
    return true;
  }

  /** The pad slides down the side of the stone until the ground stops it. */
  private slide(l: Leg): void {
    const s = this.slope(l), k = 1 / (s || 1);
    l.slip -= STEP;
    l.load = 0.12;
    l.sv = Math.min(1.3, Math.max(0, l.sv + (s > 0.3 ? 5 * Math.min(1, s) : -4) * STEP));
    l.x += SLOPE.x * k * l.sv * STEP;
    l.z += SLOPE.y * k * l.sv * STEP;
    let h = this.ground.surface(l.x, l.z);
    if (h > l.y + 0.08) {
      // (Against the next stone.)
      l.x -= SLOPE.x * k * l.sv * STEP;
      l.z -= SLOPE.y * k * l.sv * STEP;
      h = this.ground.surface(l.x, l.z);
      l.sv = l.slip = 0;
    }
    l.y = Math.min(Math.max(h, l.y - 2.2 * STEP), l.y + 0.02);
    if (l.y - h > 0.01 && !this.beyond(h)) l.slip = Math.max(l.slip, STEP); // (still coming down)
    else if (l.sv <= 0) l.slip = 0;
    if (l.slip > 0) return;
    l.slip = 0;
    l.rock = this.ground.onRock;
    l.load = 0.05;
    if (this.beyond(h)) l.hangs = true;
    else this.onStep?.(l.x, l.y, l.z, l.rock, 0.6);
  }

  /**
   * Share the wrench w (force, torque about the centre of mass) among the standing feet: the forces that come
   * nearest to it, each within what its leg can push, its pad can grip and its claws can hold. Where they cannot
   * give all of it, keeping level comes before keeping the height. Projected descent, foot by foot, from the
   * forces of the step before.
   */
  private share(w: Float64Array): void {
    const p = this.pos, r = RS, even = 0.03;
    r.set(w);
    for (const l of this.legs) {
      if (l.swing || l.hangs) l.px = l.py = l.pz = 0;
      else this.take(r, l.x - p.x, l.y - p.y, l.z - p.z, l.px, l.py, l.pz);
    }
    for (let it = 0; it < 16; it++)
      for (const l of this.legs) {
        if (l.swing || l.hangs) continue;
        const x = l.x - p.x, y = l.y - p.y, z = l.z - p.z, soft = even / Math.max(0.05, l.load), k = 1 / (1 + LEVEL * (x * x + y * y + z * z) + soft);
        let fx = l.px + k * (0.6 * r[0] + LEVEL * (r[4] * z - r[5] * y) - soft * l.px);
        let fy = l.py + k * (r[1] + LEVEL * (r[5] * x - r[3] * z) - soft * l.py);
        let fz = l.pz + k * (0.6 * r[2] + LEVEL * (r[3] * y - r[4] * x) - soft * l.pz);
        // (The claws hold a little against a pull, on rock more than in soil.)
        fy = Math.min(PUSH_MAX * l.load, Math.max((l.rock ? -700 : -250) * l.load, fy));
        const t = Math.hypot(fx, fz), m = (l.rock ? 0.75 : 0.72) * Math.max(0, fy) + (l.rock ? 250 : 90) * l.load;
        if (t > m) {
          // Past the friction cone the pad slides the other way.
          if (it === 15 && l.load > 0.9) {
            const d = Math.min(0.6, (t - m) / 1500) * STEP;
            const sx = l.x - (fx / t) * d, sz = l.z - (fz / t) * d, h = this.ground.surface(sx, sz);
            if (Math.abs(h - l.y) < 0.04) { l.x = sx; l.y = h; l.z = sz; } // (a step stops it)
          }
          fx *= m / t;
          fz *= m / t;
        }
        this.take(r, x, y, z, fx - l.px, fy - l.py, fz - l.pz);
        l.px = fx; l.py = fy; l.pz = fz;
      }
  }
  /** What is left of the wrench r once a force acts at an arm. */
  private take(r: Float64Array, x: number, y: number, z: number, fx: number, fy: number, fz: number): void {
    r[0] -= fx; r[1] -= fy; r[2] -= fz;
    r[3] -= y * fz - z * fy; r[4] -= z * fx - x * fz; r[5] -= x * fy - y * fx;
  }

  /** That part has been torn off. */
  private missing(c: Point, n: number): boolean {
    if (c.leg >= 0) return this.wreck.lost[c.leg] === 2 || (this.wreck.lost[c.leg] === 1 && (c.part === 0 || c.part === 2));
    return this.wrecked && ((n === 2 && this.wreck.gone('cap')) || (n === 3 && this.wreck.gone('drill')) || (n > 3 && n < 8 && this.wreck.gone('cooler')));
  }

  /** Hip end of the thigh, knee and foot of a leg in the world. */
  private places(i: number): [THREE.Vector3, THREE.Vector3, THREE.Vector3] {
    const l = this.legs[i], [a, lift, bend] = l.q, dx = Math.sin(a), dz = Math.cos(a), at = (c: number, y: number) => new THREE.Vector3(l.hx + dx * c, 0.02 + y, l.hz + dz * c).applyQuaternion(this.quat).add(this.pos);
    const k = COXA + Math.cos(lift) * FEMUR, ky = Math.sin(lift) * FEMUR;
    return [at(COXA, 0), at(k, ky), at(k + Math.cos(lift - bend) * TIBIA, ky + Math.sin(lift - bend) * TIBIA)];
  }

  /** Hull and the leg joints to the scene. */
  private draw(): void {
    if (!this.fall) this.joints();
    this.legs.forEach((l, i) => {
      const [a, lift, bend] = l.q, dx = Math.sin(a), dz = Math.cos(a), kx = l.hx + dx * COXA, kz = l.hz + dz * COXA, ky = 0.02;
      const kneeX = kx + dx * Math.cos(lift) * FEMUR, kneeY = ky + Math.sin(lift) * FEMUR, kneeZ = kz + dz * Math.cos(lift) * FEMUR;
      const f = T1.set(kneeX + dx * Math.cos(lift - bend) * TIBIA, kneeY + Math.sin(lift - bend) * TIBIA, kneeZ + dz * Math.cos(lift - bend) * TIBIA);
      this.bone(this.parts[0], i, l.hx, ky, l.hz, kx, ky, kz, a);
      this.bone(this.parts[1], i, kx, ky, kz, kneeX, kneeY, kneeZ, a);
      this.bone(this.parts[2], i, kneeX, kneeY, kneeZ, f.x, f.y, f.z, a);
    });
    for (const m of this.parts) m.instanceMatrix.needsUpdate = true;
  }

  /** Joint angles that put the feet where they stand (inverse kinematics). */
  private joints(): void {
    const inv = Q1.copy(this.quat).invert();
    const corner = (a: number, b: number, c: number) => Math.acos(Math.min(1, Math.max(-1, (a * a + b * b - c * c) / (2 * a * b))));
    for (const l of this.legs) {
      // Ankle in the hull frame.
      const f = T1.set(l.x, l.y - l.sink + FOOT + 0.03, l.z).sub(this.pos).applyQuaternion(inv);
      const out = Math.hypot(f.x - l.hx, f.z - l.hz) - COXA, down = f.y - 0.02, d = Math.min(FEMUR + TIBIA - 0.01, Math.max(TIBIA - FEMUR + 0.02, Math.hypot(out, down)));
      l.over = Math.max(0, Math.hypot(out, down) - (FEMUR + TIBIA - 0.01));
      // (Counted from the leg's own azimuth: no jump by a whole turn.)
      const a = Math.atan2(f.x - l.hx, f.z - l.hz) - l.az;
      l.q[0] = l.az + Math.atan2(Math.sin(a), Math.cos(a));
      l.q[1] = Math.atan2(down, out) + corner(FEMUR, d, TIBIA);
      l.q[2] = Math.PI - corner(FEMUR, TIBIA, d);
    }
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
const OWN = new THREE.Vector3();
const HELD = new THREE.Vector2(), SLOPE = new THREE.Vector2();
/** How freely each joint turns under a push: 1 / inertia, 0 at its stop. */
const FREE = new Float64Array(N * 3);
const WANT = new Float64Array(N * 3), SPEED = new Float64Array(6 + N * 3), SHIFT = new Float64Array(6 + N * 3), ON: Point[] = [];
const WR = new Float64Array(6), RS = new Float64Array(6);
