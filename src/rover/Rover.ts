import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d';
import type { ContactForce, Physics } from '../physics/Physics';
import type { TerrainData } from '../terrain/TerrainData';
import { world } from '../world';
import { applyWear, WEAR_HITS } from './models/wear';
import { RoverDamage } from './Damage';
import { disposeTree } from '../render/dispose';
import type { RoverModel } from './models/kit';
import { LRV_CHEVRONS } from './model';
import type { RoverSpec } from './specs';

export interface DriveInput {
  throttle: number; // 0..1
  brake: number; // 0..1 (reverse when stopped)
  steer: number; // -1 (left) .. 1 (right)
  handbrake: boolean; // held
}

/** A knock heard in the cab: wheel index (or -1 for chassis), strength 0..~2, hardness 0..1. */
export interface Knock {
  wheel: number;
  strength: number;
  hard: number;
}

const MOTOR_EFF = 0.75;
// Set so the rovers climb what the real ones did (~25-30°): the solver on the uneven
// heightfield delivers well under the nominal friction (with the old throttle-as-brake bug they slid at ~20°).
const MU_REGOLITH = 1.0;

// Collision groups: chassis and wheels don't collide with each other.
const G_CHASSIS = 0x0002, G_WHEEL = 0x0004;
const groups = (member: number, filter: number) => (member << 16) | filter;

interface WheelUnit {
  strut: RAPIER.RigidBody;
  knuckle: RAPIER.RigidBody;
  wheel: RAPIER.RigidBody;
  collider: RAPIER.Collider;
  susp: RAPIER.PrismaticImpulseJoint;
  steer: RAPIER.RevoluteImpulseJoint;
  axle: RAPIER.RevoluteImpulseJoint;
  /** Local offset of each body relative to the chassis at rest (for teleports). */
  offset: THREE.Vector3;
  /** What the strut slides on: the chassis, or a rocker or bogie; and where on it. */
  mount: RAPIER.RigidBody;
  at: THREE.Vector3;
}

/** One side of a rocker-bogie suspension. */
interface Side {
  rocker: RAPIER.RigidBody;
  bogie: RAPIER.RigidBody;
  pivot: RAPIER.RevoluteImpulseJoint;
  rockerAt: THREE.Vector3;
  bogieAt: THREE.Vector3;
}

export class Rover {
  readonly body: RAPIER.RigidBody;
  readonly model: RoverModel;
  readonly object = new THREE.Group();

  battery = 1;
  odometer = 0;
  power = 0;
  solar = 0;
  headlights = false;
  parkBrake = false;
  speed = 0;
  steerAngle = 0;
  motorTemp: [number, number] = [20, 20];
  battTemp = 22;
  volts = 36;
  readonly knocks: Knock[] = [];
  /**
   * Damage from hitting rocks, 0..1 per wheel (bent rim / torn wire mesh / drive
   * damage: less traction, more drag, at 1 the wheel is dead) and for the chassis
   * (bent frame, suspension: lower top speed). Stays until the mission restarts.
   */
  wheelDamage: number[] = [];
  bodyDamage = 0;
  /** Electronics damage 0..1 (lightning in a storm front): slower drive, less solar power. */
  electronics = 0;
  /** Seconds the drive stays dead after a discharge (controllers rebooting). */
  stall = 0;
  /** Index of the wheel that just took damage (for warnings), −1 none. */
  lastHit = -1;
  private hitAt: number[] = [];
  readonly n: number;
  readonly wheelRadius: number;
  readonly wheelContact: boolean[];
  readonly wheelSlip: number[];
  readonly wheelRimSpeed: number[];
  readonly wheelImpact: number[];
  /** Normal load on each wheel, N (from the suspension). */
  readonly wheelLoad: number[];
  readonly wheelWorld: THREE.Vector3[];
  readonly wheelNormal: THREE.Vector3[];
  /** Wheel centres in the chassis frame (drives the suspension-link visuals). */
  readonly wheelLocal: THREE.Vector3[];
  /** Fraction of the solar array covered by settled dust (Mars), 0..1. */
  panelDust = 0;
  /** Sandblasting by dust-devil grains 0..1 (Mars): accumulates, shown as matte wear. */
  readonly sandblast = { value: 0 };
  /** Places scraped in a roll-over (rover frame, radius), for the wear shader. */
  readonly wearHits = { value: Array.from({ length: WEAR_HITS }, () => new THREE.Vector4(0, 0, 0, 0)) };
  /** Parts bent, hanging or torn off in a roll-over. */
  readonly damage: RoverDamage;
  /** Top of a rock at (x, z), set by the game (-Infinity: none). */
  rockTop: (x: number, z: number) => number = () => -Infinity;
  /** Fraction of the solar disc visible from the panels (terrain shadow), 0..1. */
  sunLit = 1;
  /** Electronics box temperature, °C, and the survival heater state. */
  elecTemp = 20;
  heater = false;
  /** External charging (at the base), W. */
  chargeW = 0;
  /** Running energy use per distance, Wh/km (for the range forecast). */
  whPerKm = 60;
  /** Regolith thrown onto the vehicle by its own wheels, 0..1 (shown by the wear shader). */
  dustCoat = 0;
  private wearDust = { value: 0.3 };
  /** Dust already on the vehicle at the start (Mars: settled from the air). */
  private dustBase = 0.25;
  /** External horizontal force on the chassis (wind), N. */
  readonly windForce = new THREE.Vector3();
  /** Rock size for a collider (0 if not a rock), set by the game. */
  isRock: (c: RAPIER.Collider) => number = () => 0;

  private units: WheelUnit[] = [];
  /** Rocker-bogie: left and right (none: each wheel sprung on the chassis). */
  private sides: Side[] = [];
  /** Stiffness and damping of the differential. */
  private diffK = 0;
  private diffC = 0;
  /** Turning on the spot: 0 (wheels steer) .. 1 (corner wheels set across), and how long it has been asked for, s. */
  private pivot = 0;
  private pivotAsk = 0;
  /** Friction last set on each wheel. */
  private mu: number[] = [];
  private chassisColliders: RAPIER.Collider[] = [];
  private lastSusp: number[];
  // Tuning derived from the spec and the world's gravity.
  private maxSpeed: number;
  private stallTorque: number;
  private springK: number;
  private damperC: number;
  private brakeDamp: number;
  private steerK: number;
  private tyreK: number;
  private prevPos = new THREE.Vector3();
  private sunDir: THREE.Vector3;
  private motorLoad = 0;
  /** Sunlight reaching the panels relative to the vacuum value (atmosphere, dust storm). */
  solarScale = 1;
  private mechPower = 0;
  /** Pose of the chassis and wheels before the last physics step: [x y z qx qy qz qw] per body. */
  private prevPose: Float32Array;
  /** World → chassis matrix for the wear shader (dust on the lower body). */
  private wearInv = { value: new THREE.Matrix4() };
  private hasPrev = false;
  private tq = new THREE.Quaternion();
  private tv = new THREE.Vector3();
  private tv2 = new THREE.Vector3();

  constructor(
    private physics: Physics,
    private terrain: TerrainData,
    sunDir: THREE.Vector3,
    x: number,
    z: number,
    yaw: number,
    readonly spec: RoverSpec,
  ) {
    const R = physics.R;
    const w = physics.world;
    const g = world().gravity;
    const n = spec.wheels.length;
    this.n = n;
    this.wheelRadius = spec.wheelRadius;
    this.wheelContact = new Array(n).fill(false);
    this.wheelSlip = new Array(n).fill(0);
    this.wheelRimSpeed = new Array(n).fill(0);
    this.wheelImpact = new Array(n).fill(0);
    this.wheelLoad = new Array(n).fill(0);
    this.lastSusp = new Array(n).fill(0);
    this.prevPose = new Float32Array(7 * (n + 1));
    this.wheelWorld = Array.from({ length: n }, () => new THREE.Vector3());
    this.wheelNormal = Array.from({ length: n }, () => new THREE.Vector3(0, 1, 0));
    this.wheelLocal = spec.wheels.map(([wx, wz]) => new THREE.Vector3(wx, spec.axleY, wz));
    this.sunDir = sunDir; // shared with the game: follows the moving Sun
    const mass = spec.mass;
    const perWheel = (mass * g) / n;
    // Static sag ≈ 40 % of the travel; damping ≈ 0.42 of critical (LRV: k 2800 N/m, c 450 N·s/m).
    this.springK = perWheel / (0.4 * spec.travel);
    this.damperC = 2 * 0.42 * Math.sqrt((this.springK * mass) / n);
    this.maxSpeed = spec.maxSpeed;
    // Stall torque: enough for ~30° with the losses of sinkage in loose soil and the
    // torque-speed droop (0.62 left the LRV and Perseverance sliding back at ~20°; they
    // were built for 25° and 30°). Skid steering needs extra to scrub sideways.
    this.stallTorque = ((0.95 * (mass * g * spec.wheelRadius)) / n) * (spec.skid ? 1.9 : 1);
    const scale = (mass * g) / (620 * 1.62);
    this.brakeDamp = 60 * scale * (spec.wheelRadius / 0.41);
    this.steerK = 3000 * scale;
    // (LRV: the mesh flattens by 7.6 cm under 250 N.)
    this.tyreK = 3300 * scale;
    const wheelMass = Math.max(0.3, mass * 0.01);
    const linkMass = Math.max(0.15, mass * 0.005);

    const y = terrain.height(x, z) + Math.max(0.6, -spec.axleY + spec.wheelRadius + 0.3);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    this.body = w.createRigidBody(
      R.RigidBodyDesc.dynamic()
        .setTranslation(x, y, z)
        .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
        .setLinearDamping(0) // vacuum / thin air: aerodynamic drag is negligible
        .setAngularDamping(0)
        .setCanSleep(false)
        .setCcdEnabled(true),
    );
    const cg = groups(G_CHASSIS, 0xffff & ~G_WHEEL);
    const [bx, by, bz] = spec.body.half;
    const [ox, oy, oz] = spec.body.offset;
    const inertia = spec.body.inertia ?? [
      (mass / 3) * (by * by + bz * bz) * 1.1,
      (mass / 3) * (bx * bx + bz * bz) * 1.1,
      (mass / 3) * (bx * bx + by * by) * 1.1,
    ];
    const thresh = 400 * scale;
    // Centre of mass low in the chassis (batteries, electronics).
    const com = { x: -ox, y: -oy - 0.4 * by, z: -oz };
    this.chassisColliders.push(
      w.createCollider(
        R.ColliderDesc.cuboid(bx, by, bz)
          .setTranslation(ox, oy, oz)
          .setMassProperties(spec.bogie ? mass * 0.84 : mass, com, { x: inertia[0], y: inertia[1], z: inertia[2] }, { x: 0, y: 0, z: 0, w: 1 })
          .setFriction(0.6).setRestitution(0.1).setCollisionGroups(cg)
          .setActiveEvents(R.ActiveEvents.CONTACT_FORCE_EVENTS).setContactForceEventThreshold(thresh),
        this.body,
      ),
      // Massless upper volume (crew, mast, lid) so the rover rests on it when upside down.
      w.createCollider(
        R.ColliderDesc.cuboid(...spec.top.half).setTranslation(...spec.top.offset).setDensity(0).setFriction(0.6).setCollisionGroups(cg)
          .setActiveEvents(R.ActiveEvents.CONTACT_FORCE_EVENTS).setContactForceEventThreshold(thresh * 0.75),
        this.body,
      ),
    );

    const O = { x: 0, y: 0, z: 0 }, I = { x: 0, y: 0, z: 0, w: 1 }, tiny = { x: 0.02, y: 0.02, z: 0.02 };
    const axleRot = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2);
    const r = spec.wheelRadius, ww = spec.wheelWidth;
    const border = Math.min(0.08, r * 0.2, ww * 0.35);
    if (spec.bogie) this.buildSides(q, new THREE.Vector3(x, y, z));
    for (const [i, [wx, wz]] of spec.wheels.entries()) {
      const offset = new THREE.Vector3(wx, spec.axleY, wz);
      const side = this.sides[i % 2];
      const mount = !side ? this.body : i < 2 ? side.rocker : side.bogie;
      const at = !side ? offset.clone() : offset.clone().sub(i < 2 ? side.rockerAt : side.bogieAt);
      const p = offset.clone().applyQuaternion(q).add(new THREE.Vector3(x, y, z));
      const mk = (extra?: number) => {
        const d = R.RigidBodyDesc.dynamic().setTranslation(p.x, p.y, p.z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }).setCanSleep(false);
        if (extra) d.setAdditionalMassProperties(extra, O, tiny, I);
        return w.createRigidBody(d);
      };
      const strut = mk(linkMass);
      const knuckle = mk(linkMass);
      const wheel = mk();
      wheel.enableCcd(true);
      const collider = w.createCollider(
        R.ColliderDesc.roundCylinder(ww / 2 - border, r - border, border)
          .setRotation({ x: axleRot.x, y: axleRot.y, z: axleRot.z, w: axleRot.w })
          .setMass(wheelMass)
          .setFriction(MU_REGOLITH)
          .setFrictionCombineRule(R.CoefficientCombineRule.Min)
          .setRestitution(0.05)
          .setCollisionGroups(groups(G_WHEEL, 0xffff & ~(G_WHEEL | G_CHASSIS)))
          .setActiveEvents(R.ActiveEvents.CONTACT_FORCE_EVENTS)
          .setContactForceEventThreshold(450 * scale),
        wheel,
      );
      const susp = w.createImpulseJoint(R.JointData.prismatic({ x: at.x, y: at.y, z: at.z }, O, { x: 0, y: 1, z: 0 }), mount, strut, true) as RAPIER.PrismaticImpulseJoint;
      susp.setLimits(-spec.travel, spec.travel);
      susp.configureMotorModel(R.MotorModel.ForceBased);
      susp.configureMotorPosition(0, this.springK, this.damperC);
      susp.setContactsEnabled(false);
      const steer = w.createImpulseJoint(R.JointData.revolute(O, O, { x: 0, y: 1, z: 0 }), strut, knuckle, true) as RAPIER.RevoluteImpulseJoint;
      steer.configureMotorModel(R.MotorModel.ForceBased);
      steer.configureMotorPosition(0, this.steerK, this.steerK * 0.05);
      steer.setContactsEnabled(false);
      const axle = w.createImpulseJoint(R.JointData.revolute(O, O, { x: 1, y: 0, z: 0 }), knuckle, wheel, true) as RAPIER.RevoluteImpulseJoint;
      axle.configureMotorModel(R.MotorModel.ForceBased);
      axle.setContactsEnabled(false);
      this.units.push({ strut, knuckle, wheel, collider, susp, steer, axle, offset, mount, at });
    }

    this.model = spec.build();
    // Field wear: waviness, dents, scratches, regolith dust (more on Mars, ochre).
    const mars = world().id === 'mars';
    this.dustBase = mars ? 0.55 : 0.25;
    this.wearDust.value = this.dustBase;
    applyWear(this.model.root, {
      dust: this.wearDust,
      dustColor: mars ? new THREE.Color(0.32, 0.17, 0.09) : new THREE.Color(0.2, 0.195, 0.188),
      lowY: spec.axleY + spec.wheelRadius * 0.6,
      rootInv: this.wearInv,
      blast: this.sandblast,
      hits: this.wearHits,
    });
    this.damage = new RoverDamage(this, { g: world().gravity, air: mars ? 0.017 : 0, ground: (gx, _gy, gz) => Math.max(terrain.height(gx, gz), this.rockTop(gx, gz)) });
    this.object.add(this.model.root);
    this.prevPos.set(x, y, z);
  }

  /** Remove all bodies (switching rovers). */
  dispose(): void {
    const w = this.physics.world;
    for (const u of this.units) for (const b of [u.wheel, u.knuckle, u.strut]) w.removeRigidBody(b);
    for (const s of this.sides) for (const b of [s.bogie, s.rocker]) w.removeRigidBody(b);
    w.removeRigidBody(this.body);
    this.units = [];
    this.sides = [];
    this.damage.dispose();
    this.object.removeFromParent();
    disposeTree(this.object);
  }

  /** The rockers and bogies of both sides, hinged on the chassis. */
  private buildSides(q: THREE.Quaternion, at: THREE.Vector3): void {
    const { spec } = this, { R, world: w } = this.physics, b = spec.bogie!;
    const O = { x: 0, y: 0, z: 0 }, X = { x: 1, y: 0, z: 0 };
    const base = spec.wheels[0][1] - spec.wheels[4][1];
    const link = (p: THREE.Vector3, m: number, l: number) => {
      const c = p.clone().applyQuaternion(q).add(at);
      const I = (m * l * l) / 8;
      return w.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(c.x, c.y, c.z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }).setCanSleep(false)
        .setAdditionalMassProperties(m, O, { x: I, y: I, z: I * 0.3 }, { x: 0, y: 0, z: 0, w: 1 }));
    };
    for (const s of [1, -1]) {
      const rockerAt = new THREE.Vector3(b.rocker[0] * s, b.rocker[1], b.rocker[2]), bogieAt = new THREE.Vector3(b.bogie[0] * s, b.bogie[1], b.bogie[2]);
      const rocker = link(rockerAt, spec.mass * 0.05, base * 0.7), bogie = link(bogieAt, spec.mass * 0.03, base * 0.5);
      const pivot = w.createImpulseJoint(R.JointData.revolute(rockerAt, O, X), this.body, rocker, true) as RAPIER.RevoluteImpulseJoint;
      const hinge = w.createImpulseJoint(R.JointData.revolute(bogieAt.clone().sub(rockerAt), O, X), rocker, bogie, true) as RAPIER.RevoluteImpulseJoint;
      // Hard stops, and a little friction in the bogie's bearing.
      pivot.setLimits(-0.42, 0.42);
      hinge.setLimits(-0.6, 0.6);
      pivot.configureMotorModel(R.MotorModel.ForceBased);
      hinge.configureMotorModel(R.MotorModel.ForceBased);
      hinge.configureMotorVelocity(0, spec.mass * world().gravity * base * 0.006);
      pivot.setContactsEnabled(false);
      hinge.setContactsEnabled(false);
      this.sides.push({ rocker, bogie, pivot, rockerAt, bogieAt });
    }
    // The body's weight a quarter of the wheelbase off the pivots tips it by about half a degree.
    this.diffK = (spec.mass * world().gravity * base * 0.25) / 0.01;
    this.diffC = 1.2 * Math.sqrt(this.diffK * spec.mass) * base * 0.3;
  }

  /** Angle of a rocker on the chassis and its rate, rad and rad/s, about the chassis' x axis. */
  private rockerAngle(s: Side): [number, number] {
    const r = s.rocker.rotation(), a = s.rocker.angvel(), c = this.body.angvel(), q = this.chassisQuat(new THREE.Quaternion());
    const ax = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
    const d = q.invert().multiply(this.tq.set(r.x, r.y, r.z, r.w));
    return [2 * Math.atan2(d.w < 0 ? -d.x : d.x, Math.abs(d.w)), (a.x - c.x) * ax.x + (a.y - c.y) * ax.y + (a.z - c.z) * ax.z];
  }

  /**
   * The differential: the rockers may turn against each other freely, together only with the
   * body. Each is driven to half the difference of the two, so only their sum is resisted.
   */
  private differential(): void {
    if (this.sides.length < 2) return;
    const [a, va] = this.rockerAngle(this.sides[0]), [b, vb] = this.rockerAngle(this.sides[1]);
    this.sides[0].pivot.configureMotor((a - b) / 2, (va - vb) / 2, this.diffK, this.diffC);
    this.sides[1].pivot.configureMotor((b - a) / 2, (vb - va) / 2, this.diffK, this.diffC);
  }

  /**
   * Where a wheel points and how fast it rolls relative to the rover (1: as the middle of the
   * rover). Six-wheelers: every wheel square to the line to the common centre of the turn, the
   * outer ones faster; on the spot the corner wheels stand across and the sides run against each other.
   */
  private wheelAim(i: number): [angle: number, pace: number] {
    const { spec } = this, [x, z] = spec.wheels[i];
    if (!spec.bogie) return [this.steerAngle * spec.steer[i], 1];
    const zf = spec.wheels[0][1], t = Math.tan(this.steerAngle) / zf;
    let angle = spec.steer[i] ? Math.atan2(z * t, Math.max(0.15, 1 - x * t)) : 0;
    const pace = Math.hypot(1 - x * t, spec.steer[i] ? z * t : 0);
    if (spec.steer[i]) angle += (Math.atan2(x > 0 ? -z : z, Math.abs(x)) - angle) * this.pivot;
    return [angle, pace];
  }

  private chassisQuat(out: THREE.Quaternion): THREE.Quaternion {
    const r = this.body.rotation();
    return out.set(r.x, r.y, r.z, r.w);
  }

  /** Wheel spin rate relative to the chassis about its axle, rad/s (+ = rolling forward). */
  private wheelOmega(u: WheelUnit): number {
    const a = u.wheel.angvel(), c = this.body.angvel();
    const r = u.wheel.rotation();
    const axle = this.tv2.set(1, 0, 0).applyQuaternion(this.tq.set(r.x, r.y, r.z, r.w));
    return (a.x - c.x) * axle.x + (a.y - c.y) * axle.y + (a.z - c.z) * axle.z;
  }

  private capturePose(): void {
    const P = this.prevPose;
    const put = (k: number, b: RAPIER.RigidBody) => {
      const t = b.translation(), r = b.rotation();
      P[k] = t.x; P[k + 1] = t.y; P[k + 2] = t.z;
      P[k + 3] = r.x; P[k + 4] = r.y; P[k + 5] = r.z; P[k + 6] = r.w;
    };
    put(0, this.body);
    for (let i = 0; i < this.units.length; i++) put(7 * (i + 1), this.units[i].wheel);
    this.hasPrev = true;
  }

  /** Render pose of body k (0 = chassis, i + 1 = wheel i) between the last two physics states. */
  private lerpPose(k: number, b: RAPIER.RigidBody, alpha: number, outP: THREE.Vector3, outQ: THREE.Quaternion): void {
    const t = b.translation(), r = b.rotation();
    outP.set(t.x, t.y, t.z);
    outQ.set(r.x, r.y, r.z, r.w);
    if (!this.hasPrev || alpha >= 1) return;
    const P = this.prevPose, o = 7 * k;
    outP.set(P[o] + (t.x - P[o]) * alpha, P[o + 1] + (t.y - P[o + 1]) * alpha, P[o + 2] + (t.z - P[o + 2]) * alpha);
    this.tq.set(P[o + 3], P[o + 4], P[o + 5], P[o + 6]);
    outQ.copy(this.tq.slerp(outQ, alpha));
  }

  /** Called every fixed physics step. */
  /**
   * What a seated crewman feels, in the chassis frame: specific force a − g (m/s²) and the
   * chassis' angular acceleration (rad/s²), differentiated per physics step from the body's
   * own velocities and smoothed over ~30 ms (src/eva/Astronaut.ts ride()).
   */
  readonly rideF = new THREE.Vector3(0, 1.62, 0);
  readonly rideAlpha = new THREE.Vector3();
  private rideLv: THREE.Vector3 | null = null;
  private rideW = new THREE.Vector3();

  private rideStep(dt: number): void {
    const lv = this.body.linvel(), av = this.body.angvel();
    const v = new THREE.Vector3(lv.x, lv.y, lv.z), w = new THREE.Vector3(av.x, av.y, av.z);
    if (!this.rideLv || dt <= 0) {
      this.rideLv = v;
      this.rideW.copy(w);
      return;
    }
    const inv = this.chassisQuat(new THREE.Quaternion()).invert();
    const f = v.clone().sub(this.rideLv).divideScalar(dt).add(new THREE.Vector3(0, world().gravity, 0)).applyQuaternion(inv).clampLength(0, 30);
    const al = w.clone().sub(this.rideW).divideScalar(dt).applyQuaternion(inv).clampLength(0, 60);
    const k = 1 - Math.exp(-dt / 0.03);
    this.rideF.lerp(f, k);
    this.rideAlpha.lerp(al, k);
    this.rideLv.copy(v);
    this.rideW.copy(w);
  }

  step(dt: number, input: DriveInput): void {
    this.rideStep(dt);
    this.capturePose();
    const spec = this.spec;
    const n = this.n;
    const lv = this.body.linvel();
    const fwd = this.forwardVector(this.tv);
    const speed = lv.x * fwd.x + lv.y * fwd.y + lv.z * fwd.z;
    this.speed = speed;
    const vmax = this.maxSpeed * (1 - 0.45 * this.bodyDamage) * (1 - 0.5 * this.electronics);
    this.stall = Math.max(0, this.stall - dt);

    // Steering servos: rate-limited; front and rear axles steer opposite (double Ackermann).
    const steerLimit = spec.maxSteer * (1 - 0.55 * Math.min(1, Math.abs(speed) / vmax));
    const target = -input.steer * steerLimit;
    this.steerAngle += THREE.MathUtils.clamp(target - this.steerAngle, -1.6 * dt, 1.6 * dt);

    let drive = 0, brake = 0;
    if (this.stall > 0) {
      // Motor controllers rebooting: no drive, the brakes hold.
    } else if (input.throttle > 0.01) {
      // Throttle always drives forward: rolling back on a slope, the motors push against
      // it (it used to apply the brakes instead - the rover hung on the hill or slid).
      // Only a fast reverse is braked before the drive takes over.
      if (speed < -0.6 * vmax / 6 && !this.uphill()) brake = input.throttle;
      else drive = input.throttle;
    }
    if (input.brake > 0.01 && this.stall <= 0) {
      if (speed > 0.3 * vmax / 6) brake = Math.max(brake, input.brake);
      else drive = -input.brake * 0.6;
    }
    const parked = input.handbrake || this.parkBrake;
    if (this.parkBrake) drive = 0;
    this.outer = spec.bogie ? Math.max(...spec.wheels.map((_, i) => this.wheelAim(i)[1])) : 1;
    const powerAvail = this.battery > 0 ? 1 : 0.1;
    const derate = THREE.MathUtils.clamp(1 - (Math.max(...this.motorTemp) - 120) / 40, 0.3, 1);
    // Skid steering: the sides are driven differentially (and counter-rotate to pivot in place).
    const turn = spec.skid ? -input.steer : 0;

    // Turning on the spot, as the real ones do at every change of course (Curiosity and
    // Perseverance rarely drive an arc): steering without throttle while standing.
    const spot = !!spec.bogie && !parked && this.stall <= 0 && input.throttle <= 0.01 && input.brake <= 0.01 && Math.abs(input.steer) > 0.3 && Math.abs(speed) < 0.3;
    this.pivotAsk = spot ? this.pivotAsk + dt : 0;
    this.pivot = THREE.MathUtils.clamp(this.pivot + (this.pivotAsk > 0.25 ? 1.8 : -2.5) * dt, 0, 1);
    const spin = spot && this.pivot > 0.9 ? -input.steer : 0;
    this.differential();

    let mech = 0, load = 0;
    for (let i = 0; i < n; i++) {
      const u = this.units[i];
      const [aim, pace] = this.wheelAim(i);
      u.steer.configureMotorPosition(aim, this.steerK, this.steerK * 0.05);
      const left = spec.wheels[i][0] > 0;
      let d = spin !== 0 ? (left ? -spin : spin) * 0.7 : drive * (spec.bogie && this.pivot > 0.3 ? 0 : 1);
      if (spec.skid && turn !== 0) {
        // Turning left (turn > 0): the left side is the inner one. It slows, and reverses for a pivot turn.
        const inner = (left && turn > 0) || (!left && turn < 0);
        const k = Math.abs(turn);
        const pivot = Math.abs(drive) < 0.05 ? 0.45 * k : 0;
        d = inner ? drive * (1 - 1.6 * k) - pivot : drive + pivot;
        d = THREE.MathUtils.clamp(d, -1, 1);
      }
      // Hub motor: linear torque-speed characteristic, reaction on the chassis.
      const omega = this.wheelOmega(u);
      const rim = omega * this.wheelRadius;
      const dirRim = d >= 0 ? rim : -rim;
      const curve = Math.max(0, 1 - Math.max(0, dirRim) / (spin !== 0 ? vmax * 0.35 : vmax * Math.min(1, pace / this.outer)));
      const dmg = this.wheelDamage[i] ?? 0;
      // A damaged wheel delivers less torque; a dead one (dmg 1) none, and it drags.
      const tq = d * this.stallTorque * curve * powerAvail * derate * (1 - Math.min(1, dmg) * 0.85);
      const r = u.wheel.rotation();
      const axle = this.tv2.set(1, 0, 0).applyQuaternion(this.tq.set(r.x, r.y, r.z, r.w));
      u.wheel.resetTorques(true);
      u.wheel.addTorque({ x: axle.x * tq, y: axle.y * tq, z: axle.z * tq }, true);
      u.knuckle.resetTorques(true);
      u.knuckle.addTorque({ x: -axle.x * tq, y: -axle.y * tq, z: -axle.z * tq }, true);
      // Brakes act through the axle joint: viscous at speed, locking when parked.
      // Note: a factor of exactly 0 makes Rapier lock the joint; use a negligible value to free it.
      const damp = parked ? 4000 * (this.steerK / 3000) : brake * this.brakeDamp;
      // A wrecked wheel (jammed drive, bent rim) drags.
      const drag = Math.max(0, dmg - 0.6) * this.brakeDamp * 0.6 + this.soil(i, rim);
      u.axle.configureMotorVelocity(0, Math.max(damp + drag, 1e-6));
      mech += Math.abs(tq * omega);
      load += (Math.abs(d) * curve * powerAvail) / n;
    }
    this.motorLoad = load;
    this.mechPower = mech;

    // Wind (Mars): drag on the body, F = ½ρv²·Cd·A — real Martian winds barely push a rover.
    this.body.resetForces(true);
    if (this.windForce.lengthSq() > 0) this.body.addForce({ x: this.windForce.x, y: 0, z: this.windForce.z }, true);

    // Energy budget: panels work only in sunlight (terrain shadow test by the game).
    const up = this.upVector(this.tv);
    this.solar = spec.solarW * this.solarScale * (1 - this.panelDust) * (1 - 0.6 * this.electronics) * Math.max(0, up.dot(this.sunDir)) * this.sunLit;
    const copper = this.motorLoad * 150 * (spec.mass / 620);
    const motorW = mech / MOTOR_EFF + copper;
    // Electronics thermal balance (box ~15 kJ/K, 0.4 m² radiator, ε 0.85): heated by its own
    // dissipation and the Sun, cooled by radiation to space and to the ground.
    const sinkK = world().atmosphere ? 230 : this.sunLit > 0.5 ? 250 : 110;
    const absorbed = (world().atmosphere ? 25 : 60) * this.sunLit * Math.max(0, this.sunDir.y + 0.2);
    if (this.elecTemp < -10) this.heater = true;
    else if (this.elecTemp > 0) this.heater = false;
    const heaterW = this.heater ? 40 : 0;
    const Tk = this.elecTemp + 273;
    const qOut = 0.85 * 5.67e-8 * 0.4 * (Tk ** 4 - sinkK ** 4);
    this.elecTemp += ((spec.idleW * 0.6 + absorbed + heaterW - qOut) * dt) / 15000;
    // Over-temperature protection derates the drive.
    const hot = THREE.MathUtils.clamp((this.elecTemp - 85) / 15, 0, 0.7);
    this.power = spec.idleW + motorW * (1 - hot) + heaterW + (this.headlights ? spec.lightsW : 0) - this.solar - this.chargeW;
    const sp = Math.abs(this.speed);
    if (sp > 0.3) this.whPerKm += ((Math.max(0, this.power + this.chargeW) / (sp * 3.6)) - this.whPerKm) * Math.min(1, dt * 0.05);
    this.battery = THREE.MathUtils.clamp(this.battery - (this.power * dt) / 3600 / spec.batteryWh, 0, 1);
    const current = Math.max(0, this.power + this.solar) / 36;
    this.volts = 30 + 7 * this.battery - current * 0.04;
    // Motor heat leaves only by radiation in vacuum (slow); ~0.9 kJ/K hub mass.
    const heat = (mech * (1 - MOTOR_EFF)) / MOTOR_EFF / n + copper / n;
    for (let k = 0; k < 2; k++) {
      const T = this.motorTemp[k];
      const rad = 0.9 * 5.67e-8 * 0.06 * (Math.pow(T + 273, 4) - Math.pow(250, 4));
      this.motorTemp[k] = T + ((heat * (k === 0 ? 1.05 : 0.95) - rad) * dt) / 900;
    }
    this.battTemp += ((current * 0.15 - (this.battTemp - 22) * 0.6) * dt) / 3000;
  }

  /** Pace of the outermost wheel in the present turn: that one runs at the full speed, the rest slower. */
  private outer = 1;

  /**
   * The ground under a wheel on Mars. Loose sand yields: less grip than bedrock (friction
   * angle ~30 deg of the soil against the cleats on rock) and rolling resistance from the rut
   * it has to press (about a tenth of the load, a few hundredths on plates). Returns the
   * damping that stands for that resistance, N m s, and sets the wheel's friction.
   */
  private soil(i: number, rim: number): number {
    if (!this.spec.bogie) return 0;
    const p = this.wheelWorld[i], sand = 1 - this.terrain.bedrock(p.x, p.z);
    const mu = MU_REGOLITH * (1 - 0.14 * sand);
    if (Math.abs(mu - (this.mu[i] ?? MU_REGOLITH)) > 0.01) {
      this.mu[i] = mu;
      this.units[i].collider.setFriction(mu);
    }
    const resist = (0.03 + 0.07 * sand) * this.wheelLoad[i] * this.wheelRadius;
    return resist / Math.max(0.3, Math.abs(rim) / this.wheelRadius);
  }

  /** Contact force events from the physics step: knocks on rocks and the chassis. */
  onContacts(events: ContactForce[]): void {
    for (const e of events) {
      let wheel = -2;
      let other = e.c2;
      for (let i = 0; i < this.n; i++) {
        if (this.units[i].collider.handle === e.c1) { wheel = i; other = e.c2; }
        else if (this.units[i].collider.handle === e.c2) { wheel = i; other = e.c1; }
      }
      if (wheel === -2 && this.chassisColliders.some((c) => c.handle === e.c1 || c.handle === e.c2)) wheel = -1;
      if (wheel === -2) continue;
      const col = this.physics.world.getCollider(other);
      const rock = col ? this.isRock(col) : 0;
      // Static wheel load (LRV ~170 N); knocks are the excess, in units of the LRV's kN scale.
      const scale = this.steerK / 3000;
      const excess = (e.force / scale - (wheel >= 0 ? 450 : 0)) / 1000;
      if (excess <= 0.05) continue;
      // (Without springs the same blow makes a shorter, higher peak of force.)
      const strength = Math.min(2.5, excess * (rock ? 1.2 : 0.6) * (wheel >= 0 && this.spec.bogie ? 0.6 : 1));
      this.knocks.push({ wheel, strength, hard: rock ? 1 : wheel === -1 ? 0.8 : 0.3 });
      // Damage: only real blows on rock (a wheel hitting a block at speed, the belly
      // grounding on one); driving over regolith or bumps does nothing.
      const now = performance.now();
      const key = wheel + 1;
      // One blow per contact, not one per physics step while pressed against the rock.
      // Moon: woven steel-wire wheels (LRV, Lunokhod) flexed over rocks - three Apollo
      // crews drove ~90 km across blocks and craters without losing one; only a hard
      // blow on a large block at speed bends the mesh. Mars: rigid aluminium - Curiosity's
      // took punctures and tears over many kilometres and still drives, Perseverance's are
      // thicker: only a hard hit on a big rock tells, and it takes many to lose a wheel.
      const mesh = world().id === 'moon';
      const minRock = mesh ? 0.2 : 0.25, minHit = 1.4;
      if (rock > minRock && strength > minHit && now - (this.hitAt[key] ?? 0) > 400) {
        this.hitAt[key] = now;
        const blow = (strength - minHit) * Math.min(0.08, 0.02 + rock * 0.04);
        if (wheel >= 0) {
          this.wheelDamage[wheel] = Math.min(1, (this.wheelDamage[wheel] ?? 0) + blow);
          this.lastHit = wheel;
        } else this.bodyDamage = Math.min(1, this.bodyDamage + blow * 0.7);
      }
    }
  }

  /**
   * Called once per rendered frame after physics. `alpha` interpolates the drawn
   * pose between the last two fixed physics steps, so motion stays smooth at any
   * frame rate (60, 90, 144 Hz or uneven frames).
   */
  sync(dt: number, alpha = 1): void {
    const t = new THREE.Vector3();
    const cq = new THREE.Quaternion();
    this.lerpPose(0, this.body, alpha, t, cq);
    this.object.position.set(t.x, t.y, t.z);
    this.object.quaternion.copy(cq);
    this.object.updateMatrixWorld();
    this.wearInv.value.copy(this.object.matrixWorld).invert();
    this.wearDust.value = Math.min(1, this.dustBase + this.dustCoat * 0.75);

    const pos = this.object.position;
    const d = Math.hypot(pos.x - this.prevPos.x, pos.z - this.prevPos.z);
    if (d < 5) this.odometer += d;
    this.prevPos.copy(pos);

    const inv = cq.clone().invert();
    const down = this.upVector(new THREE.Vector3()).negate();
    const world = this.physics.world;
    for (let i = 0; i < this.n; i++) {
      const u = this.units[i];
      const wv = this.model.wheels[i];
      const wp = new THREE.Vector3(), wr = new THREE.Quaternion();
      this.lerpPose(i + 1, u.wheel, alpha, wp, wr);
      // Visual wheel = physical wheel body, expressed in the chassis frame.
      wv.steer.position.set(wp.x - t.x, wp.y - t.y, wp.z - t.z).applyQuaternion(inv);
      wv.steer.quaternion.copy(inv).multiply(wr);
      wv.spin.rotation.set(0, 0, 0);
      this.wheelWorld[i].set(wp.x, wp.y, wp.z);
      this.wheelLocal[i].copy(wv.steer.position);

      let contact = false;
      world.contactPairsWith(u.collider, (other) => {
        world.contactPair(u.collider, other, (m, flipped) => {
          if (m.numContacts() > 0) {
            contact = true;
            const n = m.normal();
            const s = flipped ? 1 : -1; // normal pointing out of the ground
            this.wheelNormal[i].set(n.x * s, n.y * s, n.z * s);
          }
        });
      });
      this.wheelContact[i] = contact;
      const rim = this.wheelOmega(u) * this.wheelRadius;
      this.wheelRimSpeed[i] = THREE.MathUtils.clamp(rim, -this.maxSpeed * 1.5, this.maxSpeed * 1.5);
      this.wheelSlip[i] = contact ? this.wheelRimSpeed[i] - this.speed : 0;
      // Suspension: strut displacement along the chassis Y.
      const sp = u.strut.translation(), bt = this.body.translation();
      const local = this.tv.set(sp.x - bt.x, sp.y - bt.y, sp.z - bt.z).applyQuaternion(this.chassisQuat(this.tq).invert());
      const lift = local.y - this.spec.axleY; // + = compressed
      this.wheelImpact[i] = dt > 0 ? (lift - this.lastSusp[i]) / dt : 0;
      this.lastSusp[i] = lift;
      // The load is read off the strut itself, on whatever carries it.
      let comp = lift;
      if (this.sides.length) {
        const m = u.mount.translation(), mr = u.mount.rotation();
        comp = this.tv.set(sp.x - m.x, sp.y - m.y, sp.z - m.z).applyQuaternion(this.tq.set(mr.x, mr.y, mr.z, mr.w).invert()).y - u.at.y;
      }
      this.wheelLoad[i] = contact ? Math.max(0, this.springK * comp) : 0;

      // Tyre flattening from the wheel load; motion blur of chevrons beyond ~1/3 pitch per frame (LRV wire-mesh tyre).
      if (wv.uniforms && wv.blurMat && wv.chevronMat) {
        wv.uniforms.uCenter.value.set(wp.x, wp.y, wp.z);
        wv.uniforms.uDown.value.copy(down);
        wv.uniforms.uDefl.value = contact ? THREE.MathUtils.clamp(this.wheelLoad[i] / this.tyreK, 0.008, 0.08) : 0;
        // Motion blur of the chevrons only when they really smear (> ~1/3 pitch per frame
        // at 60 Hz, i.e. above ~12 km/h), eased over time so it never flickers; the
        // chevrons themselves stay solid.
        const travel = Math.abs(this.wheelRimSpeed[i]) / 60 / ((2 * Math.PI * this.wheelRadius) / LRV_CHEVRONS);
        const target = THREE.MathUtils.smoothstep(travel, 0.3, 0.6) * 0.6;
        wv.blurMat.opacity += (target - wv.blurMat.opacity) * Math.min(1, dt * 3);
      }
    }
    this.model.setSteering(this.steerAngle);
  }

  upVector(out: THREE.Vector3): THREE.Vector3 {
    return out.set(0, 1, 0).applyQuaternion(this.chassisQuat(this.tq));
  }

  forwardVector(out: THREE.Vector3): THREE.Vector3 {
    return out.set(0, 0, 1).applyQuaternion(this.chassisQuat(this.tq));
  }

  /** Roll and pitch in degrees (positive roll = right side down, positive pitch = nose up). */
  attitude(): { roll: number; pitch: number; heading: number } {
    const q = this.chassisQuat(new THREE.Quaternion());
    const f = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
    const left = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
    const pitch = THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(f.y, -1, 1)));
    const roll = THREE.MathUtils.radToDeg(Math.atan2(left.y, up.y));
    let heading = THREE.MathUtils.radToDeg(Math.atan2(f.x, -f.z));
    if (heading < 0) heading += 360;
    return { roll, pitch, heading };
  }

  get motorLoadFactor(): number {
    return this.motorLoad;
  }

  get mechanicalPower(): number {
    return this.mechPower;
  }

  /** Move the whole articulated rover (chassis + suspension links + wheels). */
  private teleport(x: number, y: number, z: number, q: THREE.Quaternion): void {
    const rot = { x: q.x, y: q.y, z: q.z, w: q.w };
    const zero = { x: 0, y: 0, z: 0 };
    this.hasPrev = false;
    this.body.setTranslation({ x, y, z }, true);
    this.body.setRotation(rot, true);
    this.body.setLinvel(zero, true);
    this.body.setAngvel(zero, true);
    const put = (at: THREE.Vector3, bodies: RAPIER.RigidBody[]) => {
      const p = at.clone().applyQuaternion(q).add(new THREE.Vector3(x, y, z));
      for (const b of bodies) {
        b.setTranslation({ x: p.x, y: p.y, z: p.z }, true);
        b.setRotation(rot, true);
        b.setLinvel(zero, true);
        b.setAngvel(zero, true);
      }
    };
    for (const s of this.sides) {
      put(s.rockerAt, [s.rocker]);
      put(s.bogieAt, [s.bogie]);
    }
    for (const u of this.units) put(u.offset, [u.strut, u.knuckle, u.wheel]);
  }

  /** Set the whole rover's pose by hand (the crew heaving it back onto its wheels). */
  setPose(x: number, y: number, z: number, q: THREE.Quaternion): void {
    this.teleport(x, y, z, q);
  }

  /** Put the rover back on its wheels, keeping its heading. */
  reset(): void {
    const t = this.body.translation();
    const { heading } = this.attitude();
    const yaw = -THREE.MathUtils.degToRad(heading) + Math.PI;
    this.placeOn(t.x, t.z, yaw);
  }

  private placeOn(x: number, z: number, yaw: number): void {
    const { y, q } = this.standing(x, z, yaw);
    this.teleport(x, y, z, q);
  }

  /**
   * The pose on its wheels at (x, z), leaning as the ground there does, every wheel and the belly just
   * clear of ground and stones. (Set down level on a slope, the wheels of the uphill side were
   * under the surface, and the rover hung there on its belly for good.)
   */
  standing(x: number, z: number, yaw: number): { y: number; q: THREE.Quaternion } {
    const { spec, terrain } = this, turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    const ground = (p: THREE.Vector3) => terrain.height(x + p.x, z + p.z);
    // Slope between the outermost wheels, along and across.
    const half = (axis: 0 | 1) => Math.max(...spec.wheels.map((w) => Math.abs(w[axis])));
    const X = new THREE.Vector3(half(0), 0, 0).applyQuaternion(turn), Z = new THREE.Vector3(0, 0, half(1)).applyQuaternion(turn), m = new THREE.Vector3();
    const rise = (e: THREE.Vector3) => (ground(e) - ground(m.copy(e).negate())) / 2;
    X.y = rise(X);
    Z.y = rise(Z);
    const n = new THREE.Vector3().crossVectors(Z, X).normalize();
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), n).multiply(turn);
    let y = -Infinity;
    const clear = (at: THREE.Vector3, r: number) => {
      at.applyQuaternion(q);
      y = Math.max(y, Math.max(ground(at), this.rockTop(x + at.x, z + at.z)) + r / n.y - at.y);
    };
    for (const [wx, wz] of spec.wheels) for (const e of [-0.7, 0, 0.7]) clear(new THREE.Vector3(wx, spec.axleY, wz + e * this.wheelRadius), this.wheelRadius * Math.sqrt(1 - e * e));
    const { half: b, offset: o } = spec.body;
    for (const i of [-1, 0, 1]) for (const j of [-1, -0.5, 0, 0.5, 1]) clear(new THREE.Vector3(o[0] + i * b[0], o[1] - b[1], o[2] + j * b[2]), 0);
    return { y: y + 0.05, q };
  }

  /** New mission: a fresh rover. */
  repair(): void {
    this.damage.reset();
    this.wheelDamage = [];
    this.bodyDamage = 0;
    this.electronics = 0;
    this.stall = 0;
    this.lastHit = -1;
  }

  /** Between tasks: repaired, cooled, charged and brushed clean. True if it needed repairs. */
  service(): boolean {
    const hurt = this.wheelDamage.some((d) => d > 0.02) || this.bodyDamage > 0.02 || this.electronics > 0 || this.damage.state.scratches > 0;
    this.repair();
    this.battery = 1;
    this.panelDust = 0;
    this.motorTemp.fill(Math.min(...this.motorTemp, 20));
    return hurt;
  }

  placeAt(x: number, z: number, yaw: number): void {
    this.placeOn(x, z, yaw);
    this.prevPos.set(x, 0, z);
    this.odometer = 0;
  }

  /** Forecast range on the remaining charge at the recent consumption, km. */
  get rangeKm(): number {
    return (this.battery * this.spec.batteryWh) / Math.max(5, this.whPerKm);
  }

  /** Brush the dust off (as the Apollo crews did with a long-handled brush). */
  brushDust(): void {
    this.dustCoat *= 0.25;
    this.panelDust *= 0.3;
  }

  /** The nose points up a slope (more than ~6°). */
  private uphill(): boolean {
    return this.forwardVector(this.tv).y > 0.1;
  }

  setHeadlights(on: boolean): void {
    this.headlights = on;
    this.model.setHeadlights(on);
  }
}
