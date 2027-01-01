import * as THREE from 'three';
import type { Ground } from './ground';
import { FEMUR, HIPS, hull, limbs, TIBIA, Wings } from './models';
import { current, liquidY } from './plan';
import { solidMaterial } from './shaders';
import type { Stones } from './stones';

/**
 * The "water strider": six legs, folding wings, pads that float. Real: 1.35 m/s2 and air of 5.3 kg/m3, in which a
 * machine of 200 kg weighs as 27 kg would here and glides on a few square metres at a run. Everything about the
 * machine itself is invented, but it obeys the place. It weighs 270 N, so its claws can push it on, stop it or turn it no
 * faster than some 1.5 m/s2: it takes three quarters of a metre to stop from a walk and three from a run. Methane is light (450 kg/m3):
 * to float it must displace 0.44 m3, six pads blown up to half as wide again and a little of the hull; on them it heaves once in
 * three seconds. The hull is one body with a heading and a tilt; the legs find their own footing.
 */
export const G = 1.352, AIR = 5.3, MASS = 200;
const STANCE = 0.80, WING = 5.33, BARE = 0.233, FLOAT = 0.5;
/** Afloat: height of the hull over the surface; stiffness of its heave, 1/s2 (buoyancy over the mass with the liquid it takes along). */
const RIDE = 0.36, HEAVE = 4.6;
/** The steepest slope its claws hold on (a tangent). */
export const HOLDS = 1.2;
/** A landing that hurts, m/s: harder than after its own highest leap. */
export const HARD = 5.3;
type Warmth = 'hull' | 'drives' | 'feet';
export const WARMTHS: Warmth[] = ['hull', 'drives', 'feet'];

interface Leg { p: THREE.Vector3; from: THREE.Vector3; to: THREE.Vector3; t: number; time: number; down: boolean; sunk: number; wet: boolean; was: THREE.Vector3; femur: THREE.Mesh; tibia: THREE.Mesh; pad: THREE.Mesh }
const REST = HIPS.map((h) => new THREE.Vector3(Math.sign(h.x) * 1.16, 0, h.z * 2.05));
const v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), v3 = new THREE.Vector3(), q1 = new THREE.Quaternion(), UP = new THREE.Vector3(0, 1, 0);

export class Craft {
  readonly group = new THREE.Group();
  readonly pos = new THREE.Vector3();
  readonly vel = new THREE.Vector3();
  readonly quat = new THREE.Quaternion();
  yaw = 0;
  pitch = 0;
  roll = 0;
  mode: 'ground' | 'air' | 'liquid' = 'ground';
  /** 1 warm .. 0 frozen stiff. */
  core = 1;
  /** Strength of the drives, from their warmth: legs' leap, strokes of the wings. */
  drives = 0.6;
  warmth: Warmth = 'hull';
  /** Wanted: forward -1..1 of the pace, turn -1..1 (left +). */
  cmd = { fwd: 0, turn: 0, pace: 1.4 };
  /** A load on the rope: slows it, keeps it on the ground. */
  towing = false;
  dead = false;
  wings = 0;
  crouch = 0;
  /** Pads frozen to the ground, 0..1; sunk into what they have melted, m. */
  stuck = 0;
  sink = 0;
  readonly legs: Leg[];
  /** A foot is set on the ground, under the liquid or not: how deep it presses in, m. */
  onStep: (p: THREE.Vector3, liquid: boolean, depth: number) => void = () => {};
  /** A foot leaves the ground. */
  onPush: (p: THREE.Vector3) => void = () => {};
  /** A pad strikes the surface of the liquid, or comes up out of it: at how many m/s, moving how along it. */
  onSplash: (p: THREE.Vector3, speed: number, along: { x: number; z: number }) => void = () => {};
  onLift: (p: THREE.Vector3, speed: number, along: { x: number; z: number }) => void = () => {};
  onLand: (hard: number, liquid: boolean) => void = () => {};
  onLeap: (power: number) => void = () => {};
  onFlap: () => void = () => {};
  onCrack: () => void = () => {};
  private hold = 0;
  /** The button went down with the feet on the ground, or all but. */
  private charging = false;
  private held = false;
  private spread = false;
  private stroke = 0;
  private wrench = 0;
  private stun = 0;
  private still = 0;
  private swingY = 0;
  private body: THREE.Mesh;
  private film = new Wings();
  private phase = 0;
  private turnRate = 0;
  private pitchV = 0;
  private rollV = 0;
  /** Push along the heading, m/s2, as the hull leans to it. */
  private push = 0;
  /** How far the pads are blown up to float. */
  puff = 0;
  /** Damp of the ground, 0..1: softer and more slippery. */
  damp = 0;

  constructor(private ground: Ground, private stones: Stones) {
    this.body = hull();
    this.body.add(this.film.group);
    const parts = limbs(), mat = solidMaterial();
    this.legs = HIPS.map(() => {
      const [femur, tibia, pad] = [parts.femur, parts.tibia, parts.pad].map((g) => new THREE.Mesh(g, mat));
      this.group.add(femur, tibia, pad);
      return { p: new THREE.Vector3(), from: new THREE.Vector3(), to: new THREE.Vector3(), t: 1, time: 0.4, down: true, sunk: 0, wet: false, was: new THREE.Vector3(), femur, tibia, pad };
    });
    this.group.add(this.body);
    this.group.traverse((o) => (o.frustumCulled = false));
  }

  place(x: number, z: number, yaw: number): void {
    this.yaw = yaw;
    this.pitch = this.roll = this.crouch = this.stuck = this.sink = this.wings = this.stroke = this.stun = this.still = this.wrench = this.pitchV = this.rollV = this.push = this.turnRate = 0;
    this.vel.set(0, 0, 0);
    this.pos.set(x, this.stones.surface(x, z) + STANCE, z);
    this.mode = 'ground';
    this.core = 1;
    this.drives = 0.6;
    this.dead = this.towing = this.spread = this.held = false;
    this.pose();
    for (const [i, l] of this.legs.entries()) {
      this.home(i, l.p);
      l.p.y = this.stones.surface(l.p.x, l.p.z);
      l.down = true;
      l.t = 1;
      l.sunk = 0;
      l.was.copy(l.p);
      l.wet = liquidY(l.p.x, l.p.z) > l.p.y + 0.02;
    }
  }

  /** How deep a foot presses in, m; hard: 0 set down, 1 run, more after a leap. */
  private gives(x: number, z: number, hard: number): number {
    const g = this.ground;
    if (this.stones.surface(x, z) > g.height(x, z) + 0.03) return 0;
    const dune = g.kind(x, z, 1), ice = g.kind(x, z, 2), bed = g.kind(x, z, 0);
    return (0.013 + 0.019 * dune - 0.010 * ice - 0.003 * bed) * (1 + 0.8 * hard) * (1 + 0.7 * this.damp * (1 - ice));
  }

  /** Metres of liquid over the ground here. */
  depth(x = this.pos.x, z = this.pos.z): number {
    return liquidY(x, z) - this.ground.height(x, z);
  }
  get speed(): number {
    return Math.hypot(this.vel.x, this.vel.z);
  }
  get height(): number {
    return this.pos.y - STANCE - Math.max(this.ground.height(this.pos.x, this.pos.z), liquidY(this.pos.x, this.pos.z));
  }

  /** The one button: held on the ground it crouches for a leap; in the air it opens the wings, then beats them. */
  press(): void {
    if (this.dead || this.held) return;
    this.held = true;
    this.hold = 0;
    this.charging = this.mode !== 'air' || (this.height < 0.7 && this.wings < 0.2);
    if (this.charging) return;
    if (!this.spread) {
      this.spread = true;
      return;
    }
    if (this.drives > 0.1 && this.stroke <= 0) {
      this.stroke = 0.55;
      this.drives -= 0.085;
      this.onFlap();
    }
  }
  release(): void {
    if (!this.held) return;
    this.held = false;
    if (!this.charging || this.dead || this.stun > 0 || this.towing || (this.mode === 'air' && this.height > 1.2)) return;
    if (this.stuck > 0.6) {
      this.wrench = Math.max(this.wrench, 0.9);
      return;
    }
    const charge = Math.min(1, this.hold / 0.75);
    if (this.hold < 0.02) return;
    const up = (1.7 + 2.9 * charge) * (0.72 + 0.48 * this.drives) * (this.mode === 'liquid' ? 0.62 : 1), fwd = 0.62 * up * this.cmd.fwd;
    this.vel.y = Math.max(0, this.vel.y) + up;
    this.vel.x += Math.sin(this.yaw) * fwd;
    this.vel.z += Math.cos(this.yaw) * fwd;
    this.drives = Math.max(0, this.drives - 0.05 - 0.05 * charge);
    this.mode = 'air';
    this.spread = false;
    this.pos.y += 0.02;
    this.onLeap(charge);
  }

  /** wind: m/s; wet: rain on it 0..1. */
  update(dt: number, wind: { x: number; z: number }, wet: number): void {
    this.warm(dt, wet);
    for (let left = Math.min(dt, 0.1); left > 1e-5; left -= 1 / 120) this.step(Math.min(left, 1 / 120), wind);
    this.pose();
    this.walk(dt);
    this.wade(dt);
    this.draw();
  }

  private warm(dt: number, wet: number): void {
    const moving = Math.min(1, this.speed / 1.5) * (this.mode === 'ground' ? 1 : 0.4), w = this.warmth, soaked = Math.max(wet * 0.8, this.mode === 'liquid' ? 1 : 0);
    // The generator gives all it has all the time: the player only says where to.
    this.core += dt * ((w === 'hull' ? 1 / 170 : 0) + moving / 1500 - 1 / 420 - soaked / 330);
    this.core = Math.max(0, Math.min(1, this.core));
    const rest = 0.28 + 0.30 * moving + (w === 'drives' ? 0.62 : 0) - 0.12 * soaked;
    this.drives += (Math.min(1, rest) - this.drives) * (1 - Math.exp(-dt / (w === 'drives' ? 9 : 24)));
    // Standing: cold pads freeze on, warm ones melt their way in.
    this.still = this.mode === 'ground' && this.speed < 0.12 && !this.dead ? this.still + dt : 0;
    if (this.still > 0) {
      if (w === 'feet') {
        this.stuck = Math.max(0, this.stuck - dt * 0.5);
        if (this.still > 2) this.sink = Math.min(0.24, this.sink + dt * 0.018);
      } else if (this.still > 7) this.stuck = Math.min(1, this.stuck + dt / 14);
    } else {
      this.stuck = Math.max(0, this.stuck - dt * 2);
      this.sink = Math.max(0, this.sink - dt * 0.35);
    }
  }

  private step(dt: number, wind: { x: number; z: number }): void {
    const p = this.pos, v = this.vel, sy = Math.sin(this.yaw), cy = Math.cos(this.yaw);
    this.stun = Math.max(0, this.stun - dt);
    if (this.held && this.charging) this.hold += dt;
    const bow = this.held && this.mode !== 'air' ? Math.min(1, this.hold / 0.75) : this.dead ? 1.25 : this.stun > 0 ? 0.8 : 0;
    this.crouch += (bow - this.crouch) * (1 - Math.exp(-dt * (this.stun > 0 ? 14 : 8)));
    const free = !this.dead && this.stun <= 0, fwd = free ? this.cmd.fwd : 0, turn = free ? this.cmd.turn : 0;
    const flat = this.surface(), wet = liquidY(p.x, p.z), depth = wet - this.ground.height(p.x, p.z);

    if (this.mode === 'air') this.fly(dt, wind, fwd, turn);
    else {
      this.wings = Math.max(0, this.wings - dt * 1.6);
      this.spread = false;
      this.mode = depth > FLOAT ? 'liquid' : 'ground';
      const floats = this.mode === 'liquid', dip = floats ? 1 : Math.max(0, Math.min(1, depth / FLOAT)), g = this.ground, ice = g.kind(p.x, p.z, 2), dune = g.kind(p.x, p.z, 1);
      // What the claws hold by: the weight, less where it half floats, on loose grains and on wet ice.
      const grip = floats ? 0 : G * (1.15 - 0.32 * dune - ice * (0.12 + 0.28 * this.damp)) * (1 - 0.62 * dip * dip) * (this.towing ? 1.3 : 1), vx = v.x, vz = v.z;
      let pace = this.cmd.pace * (this.towing ? 0.55 : 1) * (0.72 + 0.28 * Math.min(1, this.core * 4)) * (1 - 0.15 * dip);
      if (this.stuck > 0.6 && (Math.abs(fwd) > 0.1 || Math.abs(turn) > 0.1)) this.wrench += dt;
      if (this.wrench > 0) {
        // Frozen on: it tugs, then the ice lets go.
        if ((this.wrench += dt * 0.6) > 1.3) {
          this.wrench = 0;
          this.stuck = 0;
          this.onCrack();
        }
        pace = 0;
      }
      if (this.held) pace *= 0.45;
      // Slopes: slower uphill, sliding where nothing holds.
      const [gx, gz] = floats ? [0, 0] : this.ground.slope(p.x, p.z, 0.9), up = gx * sy + gz * cy, steep = Math.hypot(gx, gz);
      pace *= 1 - 0.42 * Math.max(0, Math.min(1, up * Math.sign(fwd)));
      if (floats) {
        // Strokes of the pads, half a newton to the kilogram.
        const pull = 0.62 * fwd * (pace > 2 ? 1.5 : 1) * (this.core > 0.02 ? 1 : 0) * dt;
        v.x += sy * pull;
        v.z += cy * pull;
      } else {
        const ax = sy * fwd * pace - v.x, az = cy * fwd * pace - v.z, a = Math.hypot(ax, az), most = grip * dt, k = a > most ? most / a : 1;
        v.x += ax * k;
        v.z += az * k;
      }
      if (dip > 0.05) {
        // The liquid drags at what is in it, with the square of the speed past it: legs in the shallows, pads and hull afloat.
        const [cx, cz] = current(p.x, p.z), rx = v.x - cx, rz = v.z - cz, drag = Math.min(0.5, (floats ? 0.10 + 0.36 * Math.hypot(rx, rz) : 0.26 * dip * Math.hypot(rx, rz)) * dt);
        v.x -= rx * drag;
        v.z -= rz * drag;
      }
      this.push += (((v.x - vx) * sy + (v.z - vz) * cy) / dt - this.push) * (1 - Math.exp(-dt * 6));
      if (steep > HOLDS) {
        const s = (Math.min(steep, HOLDS + 0.7) - HOLDS) * 5 * dt;
        v.x -= (gx / steep) * s;
        v.z -= (gz / steep) * s;
      }
      // (At speed it can turn no sharper than the claws hold: 1.5 m/s2 at 3 m/s is half a radian a second.)
      const fast = Math.hypot(v.x, v.z), sharp = floats ? 0.75 : Math.min(this.towing ? 0.6 : 1.15, (1.25 * grip) / Math.max(0.5, fast));
      this.turnRate += (turn * sharp * (this.wrench > 0 ? 0 : 1) - this.turnRate) * (1 - Math.exp(-dt * (floats ? 2.2 : 6)));
      this.yaw += this.turnRate * dt;
      p.x += v.x * dt;
      p.z += v.z * dt;
      // Height over the footing: a spring that can push but hardly pull, so a crest at a run throws it into the air. (The claws hold on to a slope.)
      // Nothing but its weight brings it down, and at a walk the claws of the standing feet: at a run it lopes.
      const want = floats ? wet + RIDE - 0.20 * this.crouch : flat + STANCE - 0.40 * this.crouch - this.sink, gap = want - p.y, held = 1 - Math.max(0, Math.min(1, (fast - 1.7) / 0.9));
      v.y += (floats ? HEAVE * gap - v.y * (0.9 + 2.2 * Math.abs(v.y)) : Math.max(-G - 2.05 * held, Math.min(26, gap * 70 - v.y * 13))) * dt;
      p.y += v.y * dt;
      if (p.y < want - 0.55) { p.y = want - 0.55; v.y = Math.max(0, v.y); }
      if (this.mode === 'ground' && gap < -0.5 && !this.towing) this.mode = 'air';
      const kt = 1 - Math.exp(-dt * 5), side = gx * cy - gz * sy, lean = -Math.max(-0.16, Math.min(0.16, (fast * this.turnRate) / G * 0.11));
      if (floats) {
        // On its cushions it rocks: a stroke, a landing, a swell tips it, and it swings to rest in a few slow rolls.
        const swell = 0.018 + 0.05 * Math.min(1, Math.hypot(wind.x, wind.z) / 2);
        this.pitchV += (-5.4 * (this.pitch - swell * Math.sin(this.phase * 0.9) + 0.05 * this.push) - 0.95 * this.pitchV + 0.34 * Math.sin(this.phase * 6.8) * Math.abs(fwd)) * dt;
        this.rollV += (-4.6 * (this.roll - swell * Math.sin(this.phase * 0.7 + 1) - lean) - 0.85 * this.rollV + 0.22 * Math.sin(this.phase * 3.4) * Math.abs(fwd)) * dt;
        this.pitch += this.pitchV * dt;
        this.roll += this.rollV * dt;
      } else {
        this.pitch += (-Math.atan(up) * 0.85 + 0.10 * this.crouch - 0.055 * this.push - this.pitch) * kt;
        this.roll += (Math.atan(side) * 0.8 + lean - this.roll) * kt;
        this.pitchV = this.rollV = 0;
      }
      this.puff += ((floats ? 1 : 0) - this.puff) * (1 - Math.exp(-dt * 2.2));
      if (this.wrench > 0) this.roll += 0.025 * Math.sin(this.wrench * 46);
    }
    const lim = 243;
    if (Math.abs(p.x) > lim) { p.x = Math.sign(p.x) * lim; v.x = 0; }
    if (Math.abs(p.z) > lim) { p.z = Math.sign(p.z) * lim; v.z = 0; }
    this.phase += dt;
  }

  /** The wings as a flat plate with a little camber: it glides, stalls, and comes down flat like a parachute. */
  private fly(dt: number, wind: { x: number; z: number }, fwd: number, turn: number): void {
    const p = this.pos, v = this.vel;
    this.wings += ((this.spread && !this.dead ? 1 : 0) - this.wings) * (1 - Math.exp(-dt * 5.5));
    this.turnRate += (turn * (0.35 + 0.65 * this.wings) - this.turnRate) * (1 - Math.exp(-dt * 3));
    this.yaw += this.turnRate * dt;
    const sy = Math.sin(this.yaw), cy = Math.cos(this.yaw), low = this.height;
    // Forward is nose down, back is flare; near the ground it flares by itself.
    const nose = this.wings < 0.2 ? 0 : fwd > 0 ? 0.10 + 0.24 * fwd : fwd < 0 ? 0.40 * fwd : 0.07, flare = this.wings > 0.5 && v.y < -0.6 && low < 2.2 ? -0.30 * (1 - low / 2.2) : 0;
    this.pitch += (Math.max(-0.55, nose + flare) - this.pitch) * (1 - Math.exp(-dt * 2.6));
    this.roll += (-this.turnRate * 0.62 * this.wings - this.roll) * (1 - Math.exp(-dt * 3.5));
    const ax = v.x - wind.x, az = v.z - wind.z, ahead = ax * sy + az * cy, aside = ax * cy - az * sy;
    const V2 = ahead * ahead + v.y * v.y, V = Math.sqrt(V2) + 1e-4, a = -this.pitch - Math.atan2(v.y, ahead), S = BARE + WING * this.wings, q = (0.5 * AIR * S) / MASS;
    const cl = this.wings * (1.08 * Math.sin(2 * a) + 0.22 * Math.cos(a)), cd = 0.055 + 0.85 * (1 - this.wings) + 1.55 * this.wings * Math.sin(a) ** 2;
    // Along the heading and up: drag against the motion, lift across it.
    let fa = q * V * (-cd * ahead - cl * v.y), fy = q * V * (-cd * v.y + cl * ahead * Math.cos(this.roll)) - G;
    if (this.stroke > 0) {
      // (Its safety keeps it under some 70 m: higher up the wings beat in vain.)
      const beat = Math.min(dt, this.stroke) * Math.max(0, Math.min(1, (75 - low) / 25));
      fy += (3.6 * beat) / dt * Math.sin((Math.PI * (0.55 - this.stroke)) / 0.55) * 1.25;
      fa += (1.7 * beat) / dt;
      this.stroke -= dt;
    }
    v.y += Math.max(-12, Math.min(12, fy)) * dt;
    fa = Math.max(-12, Math.min(12, fa));
    // Sideways the hull and the wings' edges let it slip only a little.
    const fs = -aside * (0.12 + 1.5 * this.wings);
    v.x += (fa * sy + fs * cy) * dt;
    v.z += (fa * cy - fs * sy) * dt;
    p.addScaledVector(v, dt);
    const wet = liquidY(p.x, p.z), ground = this.surface(), depth = wet - this.ground.height(p.x, p.z), deep = depth > FLOAT, floor = deep ? wet + RIDE : ground + STANCE;
    // (It leaps from a crouch, below its usual height.)
    if (p.y > floor || (v.y > 0 && p.y > floor - 0.6)) return;
    const [gx, gz] = deep ? [0, 0] : this.ground.slope(p.x, p.z, 0.9), hard = Math.max(0, -(v.y - gx * v.x - gz * v.z));
    this.mode = deep ? 'liquid' : 'ground';
    p.y = Math.max(p.y, floor - 0.25);
    v.y *= deep ? 0.6 : 0.35;
    if (deep) {
      this.pitchV += 0.16 * hard * (Math.random() - 0.3);
      this.rollV += 0.20 * hard * (Math.random() - 0.5);
    }
    this.crouch = Math.min(1, hard * 0.28);
    if (hard > HARD) {
      this.stun = deep ? 0 : 0.9;
      v.multiplyScalar(deep ? 0.7 : 0.35);
    }
    this.onLand(hard, deep);
  }

  /** Mean footing under the hull. */
  private surface(): number {
    const { x, z } = this.pos, g = this.ground, s = Math.sin(this.yaw) * 0.8, c = Math.cos(this.yaw) * 0.8;
    return (2 * g.height(x, z) + g.height(x + s, z + c) + g.height(x - s, z - c) + g.height(x + c, z - s) + g.height(x - c, z + s)) / 6;
  }

  private pose(): void {
    this.quat.setFromEuler(EULER.set(this.pitch, this.yaw, this.roll, 'YXZ'));
    this.body.position.copy(this.pos);
    this.body.quaternion.copy(this.quat);
  }
  /** Where foot i would like to stand (level frame of the hull). */
  private home(i: number, out: THREE.Vector3): THREE.Vector3 {
    const r = REST[i], s = Math.sin(this.yaw), c = Math.cos(this.yaw), wide = 1 + 0.10 * this.crouch + (this.mode === 'liquid' ? 0.12 : 0);
    return out.set(this.pos.x + (r.x * c + r.z * s) * wide, 0, this.pos.z + (-r.x * s + r.z * c) * wide);
  }

  private walk(dt: number): void {
    const v = this.speed, liquid = this.mode === 'liquid';
    if (this.mode !== 'ground') {
      for (const [i, l] of this.legs.entries()) {
        const r = REST[i], hang = Math.min(1, Math.max(0, this.height / 1.2));
        if (liquid) {
          // On its cushions, rowing by threes.
          // (The pads ride with the hull, deep in the liquid, for they are what bears it: as it rocks they dip and rise.)
          const beat = Math.min(1, Math.abs(this.cmd.fwd)) * (this.dead ? 0 : 1), s = this.phase * 3.4 + ((i + (i >> 1)) % 2) * Math.PI, back = Math.sign(this.cmd.fwd) || 1;
          v1.set(r.x * 1.12, -RIDE - 0.075, r.z * 1.12 + 0.40 * Math.cos(s) * beat * back).applyQuaternion(this.quat).add(this.pos);
          v1.y = Math.max(v1.y + (Math.sin(s) > 0 ? 0.26 : 0.05) * Math.sin(s) * beat, this.ground.height(v1.x, v1.z));
        } else {
          // Drawn in and trailing; reaching down again before the ground comes.
          v1.set(r.x * (1 - 0.30 * hang), -STANCE * (1 - 0.42 * hang) + 0.03, r.z * (1 - 0.1 * hang) - 0.45 * hang - 0.04 * v * hang).applyQuaternion(this.quat).add(this.pos);
          v1.y = Math.max(v1.y, this.ground.height(v1.x, v1.z));
        }
        l.p.lerp(v1, 1 - Math.exp(-dt * 11)).addScaledVector(this.vel, dt * Math.exp(-dt * 11));
        l.down = false;
        l.t = 1;
        l.to.copy(l.p);
      }
      return;
    }
    const lead = Math.min(0.30, 0.16 + 0.03 * v), time = Math.max(0.15, 0.36 - 0.06 * v), busy = [0, 0];
    for (const [i, l] of this.legs.entries()) if (!l.down) busy[(i + (i >> 1)) % 2]++;
    for (const [i, l] of this.legs.entries()) {
      const g = (i + (i >> 1)) % 2;
      this.home(i, v1);
      v1.x += this.vel.x * (lead + time * 0.5) + this.turnRate * (v1.z - this.pos.z) * 0.22;
      v1.z += this.vel.z * (lead + time * 0.5) - this.turnRate * (v1.x - this.pos.x) * 0.22;
      const off = Math.hypot(l.p.x - v1.x, l.p.z - v1.z);
      if (l.down) {
        const want = this.stones.surface(l.p.x, l.p.z) - this.sink - l.sunk, far = off > 1.25;
        l.p.y += (want - l.p.y) * (1 - Math.exp(-dt * 12));
        if ((off > 0.30 + 0.05 * v && !busy[1 - g] && this.wrench <= 0) || far) {
          l.down = false;
          l.t = 0;
          l.time = time;
          l.from.copy(l.p);
          busy[g]++;
          // A tripod pushes off: at a run that is a small leap each time.
          if (busy[g] === 1 && v > 1.7 && this.vel.y < 0.1) this.vel.y += 0.16 + 0.10 * (v - 1.7);
          this.onPush(l.p);
        }
      }
      if (!l.down) {
        // (The goal moves with the hull until it is nearly there.)
        if (l.t < 0.7 || l.to.distanceToSquared(l.p) > 2) l.to.set(v1.x, this.stones.surface(v1.x, v1.z), v1.z);
        l.t = Math.min(1, l.t + dt / l.time);
        const s = l.t * l.t * (3 - 2 * l.t);
        l.p.lerpVectors(l.from, l.to, s);
        // (In the shallows it is lifted clear of the liquid.)
        l.p.y += (0.17 + 0.05 * v + Math.min(0.42, Math.max(0, this.depth(l.p.x, l.p.z)))) * Math.sin(Math.PI * l.t) + Math.max(0, l.from.y - l.to.y) * 0.2 * Math.sin(Math.PI * l.t);
        if (l.t >= 1) {
          l.down = true;
          l.sunk = this.gives(l.p.x, l.p.z, Math.min(1.2, v / 3));
          this.onStep(l.p, this.depth(l.p.x, l.p.z) > 0.03, l.sunk);
        }
      }
    }
  }

  /** Pads that go through the surface of the liquid, either way. */
  private wade(dt: number): void {
    for (const l of this.legs) {
      const y = liquidY(l.p.x, l.p.z), vy = (l.p.y - l.was.y) / Math.max(dt, 1e-3), in_ = l.p.y < y - (l.wet ? -0.03 : 0.012) && y > this.ground.height(l.p.x, l.p.z) + 0.02;
      if (in_ !== l.wet) {
        const k = 1 / Math.max(dt, 1e-3), fast = Math.hypot(l.p.x - l.was.x, l.p.z - l.was.z) * k, cap = k * Math.min(1, 6 / Math.max(fast, 1e-3)), along = { x: (l.p.x - l.was.x) * cap, z: (l.p.z - l.was.z) * cap };
        if (in_) this.onSplash(l.p, Math.min(5, Math.max(0, -vy)), along);
        else this.onLift(l.p, Math.min(4, Math.max(0, vy)), along);
        l.wet = in_;
      }
      l.was.copy(l.p);
    }
  }

  private draw(): void {
    const most = FEMUR + TIBIA - 0.02;
    this.legs.forEach((l, i) => {
      const hip = v1.copy(HIPS[i]).applyQuaternion(this.quat).add(this.pos), foot = v2.copy(l.p);
      foot.y += 0.19; // ankle over the sole
      let d = foot.distanceTo(hip);
      if (d > most) {
        // Out of reach: the foot hangs where the leg ends.
        foot.sub(hip).multiplyScalar((most) / d).add(hip);
        d = most;
      }
      d = Math.max(d, 0.3);
      const along = v3.copy(foot).sub(hip).divideScalar(d), c = Math.max(-1, Math.min(1, (FEMUR * FEMUR + d * d - TIBIA * TIBIA) / (2 * FEMUR * d))), s = Math.sqrt(1 - c * c);
      // The knee stands up, square to the line from hip to foot and leaning outward.
      const out = KNEE.copy(HIPS[i]).setZ(0).normalize().applyQuaternion(this.quat).multiplyScalar(0.35).add(UP);
      out.addScaledVector(along, -out.dot(along)).normalize();
      out.multiplyScalar(FEMUR * s).addScaledVector(along, FEMUR * c).add(hip);
      set(l.femur, hip, out);
      set(l.tibia, out, foot);
      l.pad.position.set(foot.x, foot.y - 0.12, foot.z);
      l.pad.scale.set(1 + 0.5 * this.puff, 1 + 0.62 * this.puff, 1 + 0.5 * this.puff);
      const [gx, gz] = l.down ? this.ground.slope(foot.x, foot.z, 0.3) : [0, 0];
      q1.setFromUnitVectors(UP, KNEE.set(-gx, 1, -gz).normalize());
      if (this.mode === 'liquid') q1.copy(this.quat);
      l.pad.quaternion.slerp(q1, 0.3);
    });
    const beat = this.stroke > 0 ? Math.sin((2 * Math.PI * (0.55 - this.stroke)) / 0.55) : 0;
    this.swingY += ((beat * 0.62 + (this.mode === 'air' ? 0.05 * Math.sin(this.phase * 2.1) : 0)) - this.swingY) * 0.4;
    this.film.shape(this.wings, this.swingY, this.mode === 'air' ? Math.min(1.4, 0.25 + 0.16 * this.vel.length()) : 0.1);
    const u = (this.body.material as THREE.ShaderMaterial).uniforms;
    u.uGlow.value = this.dead ? 0 : this.warmth === 'drives' ? 0.75 : 0.22;
    u.uFrost.value = Math.max(0, 0.75 - this.core * 1.5);
  }
}
const EULER = new THREE.Euler(), KNEE = new THREE.Vector3();
function set(m: THREE.Mesh, a: THREE.Vector3, b: THREE.Vector3): void {
  m.position.copy(a);
  m.quaternion.setFromUnitVectors(UP, DIR.copy(b).sub(a).normalize());
}
const DIR = new THREE.Vector3();
