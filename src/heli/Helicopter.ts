import * as THREE from 'three';
import type { TerrainData } from '../terrain/TerrainData';
import { buildIngenuity } from '../rover/models/nasa';
import { world } from '../world';
import { disposeTree } from '../render/dispose';
import { HeliDust } from './HeliDust';
import { RotorBlur } from './RotorBlur';

/**
 * Ingenuity Mars Helicopter (NASA/JPL, 2021).
 *
 * Real numbers (NASA/JPL Ingenuity press kit; Balaram et al. 2018, AIAA 2018-0023):
 * mass 1.8 kg; two coaxial counter-rotating rotors, 1.2 m across, ~2537 rpm, so the
 * blade-passage tone is ≈ 84 Hz (as recorded by Perseverance's microphone on
 * flight 4); six Li-ion cells (~35–40 Wh), ~350 W in hover, flights up to 169 s;
 * flew 72 times, up to 24 m high, 10 m/s, 17 km in total. All flights were autonomous:
 * the radio delay to Earth (5–20 min) rules out remote piloting.
 *
 * Flight model, in steps of 1/240 s: the rotors' thrust along the mast, the craft leaning to accelerate and to
 * hold against the wind; the attitude answers like a springy inner loop, the thrust with a short lag; ground
 * effect; four springy legs that stand on the real slope, bounce a little and slide. With the sticks let go the
 * autopilot holds height and place, and it climbs ahead of rising ground. Manual control is a game liberty;
 * T engages the autopilot that flies the real-style profile.
 */
const MASS = 1.8;
const HOVER_W = 350;
const BATTERY_WH = 38;
const RESERVE = 0.3; // the reserve kept for the night-time heaters
const RPM = 2537;
const MAX_TILT = THREE.MathUtils.degToRad(22);
const VMAX = 10;
const ALT_MAX = 30;
const STEP = 1 / 240;
/** Centre of mass over the footpads, m; moment of inertia about a level axis, kg m2 (estimates). */
const COM = 0.24;
const INERTIA = 0.045;
/** One leg: stiffness, N/m, and damping, N s/m; friction of the pads. */
const LEG_K = 1500;
const LEG_C = 18;
const GRIP = 0.7;
/** Attitude loop: natural frequency, rad/s, and damping. */
const ATT_W = 9;
const ATT_D = 0.72;
/** Speeds change no faster than this, m/s2 (along, up). */
const SLEW = 1.4;
const SLEW_UP = 2.2;
/** Pull of the air on the turning rotors, 1/s per m/s of airspeed. */
const AIR = 0.035;

type Phase = 'landed' | 'spinup' | 'manual' | 'auto' | 'crashed';

export class Helicopter {
  readonly object = new THREE.Group();
  readonly pos = new THREE.Vector3();
  readonly vel = new THREE.Vector3();
  yaw = 0;
  battery = 1;
  rpm = 0;
  phase: Phase = 'landed';
  /** Message for the HUD (autopilot steps, warnings). */
  status = '';
  readonly pad = new THREE.Vector3();
  /** Rotor-axis tilt (visual + thrust direction). */
  private tilt = new THREE.Vector2();
  private tiltRate = new THREE.Vector2();
  private yawRate = 0;
  /** Thrust now, N; the speeds the flight software asks for, and the push that balances the wind. */
  private thrust = 0;
  private goV = new THREE.Vector2();
  private goUp = 0;
  private trim = new THREE.Vector2();
  /** Height and place it holds with the sticks let go; metres it keeps over rising ground. */
  private holdY: number | null = null;
  private holdAt: THREE.Vector2 | null = null;
  private keep = 1.5;
  /** Smoothed ground height for the autopilot's altimeter. */
  private below: number | null = null;
  /** Footpads (body axes) and the ground under each. */
  private feet = [[0.23, 0.23], [0.23, -0.23], [-0.23, 0.23], [-0.23, -0.23]].map(([x, z]) => ({ x, z, g: 0 }));
  private touching = 0;
  private touchFor = 0;
  private quiet = 0;
  private rest = false;
  private acc = 0;
  private time = 0;
  /** Wrecked: how far it has toppled, 0..1. */
  private topple = 0;
  private rotors: RotorBlur[] = [];
  private route: THREE.Vector3[] = [];
  private wp = 0;
  private hold = 0;
  readonly dust = new HeliDust();
  private audio: { osc: OscillatorNode[]; gain: GainNode } | null = null;
  readonly camAnchor = new THREE.Object3D();
  flightTime = 0;
  flights = 0;

  /** Ground under a point (terrain, or the floor of a cave the helicopter is in). */
  groundAt: (x: number, z: number, y: number) => number = (x, z) => this.terrain.height(x, z);

  constructor(private terrain: TerrainData, padX: number, padZ: number, private wind: () => THREE.Vector3) {
    this.pad.set(padX, terrain.height(padX, padZ), padZ);
    this.pos.copy(this.pad);
    const m = buildIngenuity();
    if (m) {
      this.object.add(m.root);
      this.rotors = [new RotorBlur(m.rotors[0], m.root, 1), new RotorBlur(m.rotors[1], m.root, -1)];
    } else {
      const b = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.15, 0.2), new THREE.MeshStandardMaterial({ color: 0x888888 }));
      b.position.y = 0.2;
      this.object.add(b);
    }
    // Colour return-to-Earth camera: under the fuselage, looking forward and down (~22°).
    this.camAnchor.position.set(0, 0.06, 0.12);
    this.camAnchor.rotation.set(-0.38, Math.PI, 0);
    this.object.add(this.camAnchor);
    this.settle();
    this.pose();
  }

  get dustObject(): THREE.Object3D {
    return this.dust.mesh;
  }

  get agl(): number {
    return Math.max(0, this.pos.y - this.groundAt(this.pos.x, this.pos.z, this.pos.y));
  }

  /** Remaining flight time to the reserve, s. */
  get endurance(): number {
    return Math.max(0, ((this.battery - RESERVE) * BATTERY_WH * 3600) / HOVER_W);
  }

  attachAudio(out: { ctx: AudioContext; dest: AudioNode } | null): void {
    if (!out || this.audio) return;
    const { ctx, dest } = out;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 900;
    gain.connect(lp).connect(dest);
    // Blade-passage tone and harmonics (thin air carries little of it).
    const osc = [84.6, 169.2, 253.8].map((f, i) => {
      const o = ctx.createOscillator();
      o.type = i === 0 ? 'sawtooth' : 'sine';
      o.frequency.value = f;
      const g = ctx.createGain();
      g.gain.value = [0.5, 0.25, 0.12][i];
      o.connect(g).connect(gain);
      o.start();
      return o;
    });
    this.audio = { osc, gain };
  }

  /** Stop the rotor sound and free the audio nodes (vehicle switched). */
  dispose(): void {
    disposeTree(this.object);
    this.dust.dispose();
    for (const r of this.rotors) r.dispose();
    if (!this.audio) return;
    for (const o of this.audio.osc) {
      try {
        o.stop();
      } catch {
        /* already stopped */
      }
      o.disconnect();
    }
    this.audio.gain.disconnect();
    this.audio = null;
  }

  /** Start the autonomous flight: take off, fly a loop like flights 3–4, return, land. */
  startAuto(): void {
    if (this.phase === 'crashed') return;
    if (this.endurance < 40) {
      this.status = this.phase === 'landed' ? 'heliNeedSun' : 'heliLowBatt';
      return;
    }
    // Waypoints: x, z and the height above the ground (y), held with the laser altimeter.
    const p = this.pad, h = 5;
    const f = new THREE.Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    const r = new THREE.Vector3(f.z, 0, -f.x);
    this.route = [
      new THREE.Vector3(p.x, h, p.z),
      p.clone().addScaledVector(f, 40).setY(h),
      p.clone().addScaledVector(f, 40).addScaledVector(r, 25).setY(h),
      p.clone().addScaledVector(r, 25).setY(h),
      new THREE.Vector3(p.x, h, p.z),
      new THREE.Vector3(p.x, 0, p.z),
    ];
    this.wp = 0;
    this.hold = 0;
    this.phase = this.rpm < RPM * 0.95 ? 'spinup' : 'auto';
    this.status = 'heliAuto';
    if (this.agl < 0.3) this.flights++;
  }

  /** Any command on the ground: spin up and climb to 3 m, then hover and wait. */
  takeOff(): void {
    if (this.phase !== 'landed') return;
    if (this.endurance < 15) {
      // Down to the reserve (kept for the night-time heaters): no take-off until it is charged.
      this.status = 'heliNeedSun';
      return;
    }
    this.flights++;
    this.route = [new THREE.Vector3(this.pos.x, 3, this.pos.z)];
    this.wp = 0;
    this.hold = 0;
    this.phase = 'spinup';
    this.status = 'heliTakeoff';
  }

  /** Straight down onto the ground below; any command takes over again. */
  land(): void {
    if (this.phase !== 'manual' && this.phase !== 'auto') return;
    this.route = [new THREE.Vector3(this.pos.x, 0, this.pos.z)];
    this.wp = 0;
    this.hold = 0;
    this.phase = 'auto';
    this.status = 'heliLanding';
  }

  /** Back on the pad beside the rover, which charges the battery there (a liberty: the real one had only its panel). */
  reset(): void {
    this.battery = 1;
    this.route = [];
    this.pos.copy(this.pad);
    this.phase = 'landed';
    this.rpm = 0;
    this.topple = 0;
    this.settle();
    this.pose();
    this.status = 'heliReset';
  }

  /** In a cave or its shaft. */
  enclosed = false;

  /** Sunlight on the solar panel (0..1, set by the game): no charging in shadow or in a cave. */
  sunlight = 1;

  /** A collision: the blades break, the rotor stops, it falls (status for the HUD). */
  crash(status: string): void {
    this.phase = 'crashed';
    this.status = status;
    this.route = [];
  }

  /** Standing still on its legs, as the ground under them lies. */
  private settle(): void {
    const s = Math.sin(this.yaw), c = Math.cos(this.yaw);
    let sum = 0, tx = 0, tz = 0, n = 0;
    for (const f of this.feet) {
      const x = c * f.x + s * f.z, z = -s * f.x + c * f.z;
      f.g = this.groundAt(this.pos.x + x, this.pos.z + z, this.pos.y + 0.3);
      sum += f.g;
      tx -= f.g * x;
      tz -= f.g * z;
      n += (x * x + z * z) / 2;
    }
    this.tilt.set(Math.atan(tx / n), Math.atan(tz / n));
    this.pos.y = sum / 4 - (MASS * world().gravity) / 4 / LEG_K;
    this.vel.set(0, 0, 0);
    for (const a of [this.tiltRate, this.trim, this.goV]) a.set(0, 0);
    this.goUp = this.thrust = this.yawRate = 0;
    this.holdY = this.below = null;
    this.holdAt = null;
    this.rest = true;
  }

  update(dt: number, cmd: { fwd: number; yaw: number; lift: number }, active: boolean): void {
    const ground = this.groundAt(this.pos.x, this.pos.z, this.pos.y);
    // The ground it is about to reach: it must not fly into a rising slope.
    let ahead = ground;
    // (Where it is steeper than it can climb at this speed it slows down in time.)
    let ease = 1;
    for (const s of [0.8, 1.6, 2.6, 4, 6]) {
      const y = this.groundAt(this.pos.x + this.vel.x * s, this.pos.z + this.vel.z * s, this.pos.y);
      if (this.enclosed && y > this.pos.y) continue; // (rock beside it, not a rise of the ground)
      if (s < 4.5) ahead = Math.max(ahead, y);
      ease = Math.min(ease, (1.7 * s) / Math.max(1e-3, y + this.keep - this.pos.y));
    }
    this.below = this.below === null || Math.abs(ground - this.below) > 4 ? ground : this.below + (ahead - this.below) * (1 - Math.exp(-dt * 2.5));
    const manualInput = active && (Math.abs(cmd.fwd) > 0.05 || Math.abs(cmd.lift) > 0.05 || Math.abs(cmd.yaw) > 0.05);
    const mayTake = this.route.length > 1 || this.status === 'heliLanding';
    if (manualInput && this.phase === 'auto' && mayTake) {
      this.status = 'heliManual';
      this.phase = 'manual';
      this.route = [];
    }
    if (manualInput && cmd.lift >= -0.05) this.takeOff();

    // Rotor spin-up / spin-down (~10 s, as before each real flight).
    const flying = this.phase === 'manual' || this.phase === 'auto' || this.phase === 'spinup';
    this.rpm = THREE.MathUtils.clamp(this.rpm + (flying ? RPM / 5 : -RPM / 10) * dt, 0, RPM);
    if (this.phase === 'spinup' && this.rpm >= RPM * 0.99) this.phase = this.route.length ? 'auto' : 'manual';

    // Commands → targets (vertical speed, horizontal velocity, yaw rate).
    let vzT = 0;
    const vT = new THREE.Vector2();
    let yawRate = 0;
    if (this.phase === 'manual') {
      vzT = cmd.lift * 2.5;
      // Like the flight software: below 2 m the descent is limited to ~0.7 m/s, so
      // holding "down" always ends in a soft touch-down, never a fall.
      const aglNow = this.pos.y - ground;
      if (vzT < 0) vzT = Math.max(vzT, -THREE.MathUtils.lerp(0.7, 2.5, THREE.MathUtils.clamp((aglNow - 2) / 4, 0, 1)));
      const f = new THREE.Vector2(Math.sin(this.yaw), Math.cos(this.yaw));
      vT.copy(f).multiplyScalar(cmd.fwd * VMAX * Math.max(0.12, Math.min(1, ease)));
      yawRate = -cmd.yaw * 1.2;
      if (this.pos.y - ground > ALT_MAX && vzT > 0) vzT = 0;
      // Sticks let go: it stays where it is, at the height it has.
      if (Math.abs(cmd.lift) > 0.05) this.holdY = null;
      else {
        if (this.holdY === null) {
          this.holdY = this.pos.y + this.vel.y * 0.35;
          this.keep = THREE.MathUtils.clamp(aglNow, 0.5, 2);
        }
        this.holdY = Math.max(this.holdY, ahead + this.keep);
        vzT = THREE.MathUtils.clamp((this.holdY - this.pos.y) * 1.2, -1, 2.5);
      }
      if (Math.abs(cmd.fwd) > 0.05) this.holdAt = null;
      else if (!this.holdAt && Math.hypot(this.vel.x, this.vel.z) < 0.35) this.holdAt = new THREE.Vector2(this.pos.x, this.pos.z);
      if (this.holdAt) vT.set(this.holdAt.x - this.pos.x, this.holdAt.y - this.pos.z).multiplyScalar(0.7).clampLength(0, 1);
    } else if (this.phase === 'auto') {
      const w = this.route[this.wp];
      const target = new THREE.Vector3(w.x, (w.y > 0 ? this.below : ground) + w.y, w.z);
      const d = new THREE.Vector3().subVectors(target, this.pos);
      const dh = Math.hypot(d.x, d.z);
      vzT = THREE.MathUtils.clamp(d.y * 0.8, -1, 1);
      const speed = Math.min(3.5, dh * 0.6);
      if (dh > 0.05) vT.set(d.x / dh, d.z / dh).multiplyScalar(speed);
      if (dh > 2) {
        const want = Math.atan2(d.x, d.z);
        yawRate = THREE.MathUtils.clamp(THREE.MathUtils.euclideanModulo(want - this.yaw + Math.PI, Math.PI * 2) - Math.PI, -1, 1) * 1.2;
      }
      if (w.y > 0 && dh < 0.6 && Math.abs(d.y) < 0.4) { // (the last point is reached by standing on it)
        this.hold += dt;
        if (this.hold > (this.wp === 0 && this.route.length > 1 ? 4 : 1.0)) {
          this.wp++;
          this.hold = 0;
          if (this.wp >= this.route.length) {
            const wasLoop = this.route.length > 1;
            this.route = [];
            this.phase = 'manual';
            this.status = wasLoop ? 'heliDone' : 'heliHover';
          }
        }
      }
      // Final descent at ~0.6 m/s down to touch (also for the reserve landing, whose single
      // waypoint made the rate fade to zero just above the ground: it hovered there).
      if (this.wp === this.route.length - 1 && w.y === 0) vzT = Math.max(-0.8, Math.min(vzT, -0.5));
    }
    if (this.phase !== 'manual') {
      this.holdY = null;
      this.holdAt = null;
    }
    const ends = this.phase === 'auto' && this.route.length > 0 && this.route[this.route.length - 1].y === 0 && this.wp >= this.route.length - 1;
    this.fly(dt, vT, vzT, yawRate, ends || (this.phase === 'manual' && cmd.lift < -0.05));

    const spin = this.rpm / RPM, load = this.thrust / (MASS * world().gravity);
    // Battery: ~350 W in hover, more in a climb and at speed, less with the blades flat on the ground.
    const power = flying ? HOVER_W * (0.35 + 0.65 * Math.max(0, load) ** 1.5 + 0.12 * Math.max(0, this.vel.y) + 0.01 * this.vel.lengthSq()) * spin ** 3 : 0;
    this.battery -= (power * dt) / 3600 / BATTERY_WH;
    // Charging from the solar panel (accelerated in the game: in reality about a sol per flight).
    if (this.phase === 'landed') this.battery = Math.min(1, this.battery + dt * 0.02 * this.sunlight);
    if (flying && this.battery <= RESERVE && this.phase === 'manual') {
      // Out of the flight budget: the onboard software lands where it is.
      this.route = [new THREE.Vector3(this.pos.x, 0, this.pos.z)];
      this.wp = 0;
      this.phase = 'auto';
      this.status = 'heliLowBatt';
    }
    if (flying) this.flightTime += dt;

    if (this.phase === 'crashed' && this.pos.y - ground < 0.3) this.topple = Math.min(1, this.topple + dt * (0.4 + 3 * this.topple));
    this.pose();
    for (const r of this.rotors) r.update(this.rpm, dt);
    this.dust.update(dt, this.pos, this.pos.y - ground, spin * Math.sqrt(Math.max(0.12, Math.min(1.2, load))), this.wind(), this.groundAt);
    if (this.audio) {
      // (Under load the blades slap louder.)
      this.audio.gain.gain.value = 0.08 * spin * (0.55 + 0.45 * Math.min(1.4, load));
      for (const [i, o] of this.audio.osc.entries()) o.frequency.value = (84.6 * (i + 1) * this.rpm) / RPM + 1;
    }
  }

  /** The flight itself: forces and moments in short steps. */
  private fly(dt: number, vT: THREE.Vector2, vzT: number, yawT: number, landing: boolean): void {
    if (this.rest && (this.phase === 'landed' || this.phase === 'spinup')) return;
    this.rest = false;
    const g = world().gravity, W = MASS * g, wind = this.wind(), p = this.pos, v = this.vel, t = this.tilt, o = this.tiltRate;
    this.acc = Math.min(this.acc + dt, 0.1);
    const near = p.y - this.groundAt(p.x, p.z, p.y) < 1.5, lim = g * Math.tan(MAX_TILT), windy = Math.hypot(wind.x, wind.z);
    const ease = (a: number, b: number, d: number) => a + Math.max(-d, Math.min(d, b - a));
    for (let k = 0; this.acc >= STEP; this.acc -= STEP, k++) {
      this.time += STEP;
      const now = this.time, s = Math.sin(this.yaw), c = Math.cos(this.yaw), rotor = this.phase === 'manual' || this.phase === 'auto';
      if (near && k % 4 === 0) for (const f of this.feet) f.g = this.groundAt(p.x + c * f.x + s * f.z, p.z - s * f.x + c * f.z, p.y + 0.3);
      const floor = near ? (this.feet[0].g + this.feet[1].g + this.feet[2].g + this.feet[3].g) / 4 : -1e9, h = p.y - floor;

      // --- What the software asks for: speeds that change smoothly, then a lean and a thrust.
      const dx = vT.x - this.goV.x, dz = vT.y - this.goV.y, dl = Math.hypot(dx, dz), q = dl > SLEW * STEP ? (SLEW * STEP) / dl : 1;
      this.goV.x += dx * q;
      this.goV.y += dz * q;
      this.goUp = ease(this.goUp, vzT, SLEW_UP * STEP);
      const ex = this.goV.x - v.x, ez = this.goV.y - v.z;
      if (rotor && !this.touching) {
        this.trim.x = THREE.MathUtils.clamp(this.trim.x + ex * 0.6 * STEP, -0.8, 0.8);
        this.trim.y = THREE.MathUtils.clamp(this.trim.y + ez * 0.6 * STEP, -0.8, 0.8);
      }
      let ax = ex * 1.7 + this.trim.x, az = ez * 1.7 + this.trim.y;
      const al = Math.hypot(ax, az);
      if (al > lim) {
        ax *= lim / al;
        az *= lim / al;
      }
      const lean = Math.cos(Math.min(1.2, t.length()));
      const ask = rotor ? Math.min(1.45 * W, Math.max(0.35 * W, (MASS * (g + (this.goUp - v.y) * 4)) / lean)) : 0;
      this.thrust += (ask * (this.rpm / RPM) ** 2 - this.thrust) * Math.min(1, STEP / 0.07);

      // --- The air: the wind with its gusts, the craft's own churned-up outflow near the ground.
      const churn = near ? 0.5 * Math.max(0, 1 - h / 1.5) * (this.thrust / W) : 0, rough = 0.07 * windy + churn;
      const n1 = Math.sin(now * 1.9) + Math.sin(now * 4.7 + 1.3) + Math.sin(now * 11.3 + 0.7), n2 = Math.sin(now * 2.3 + 2.1) + Math.sin(now * 5.3) + Math.sin(now * 9.7 + 4);
      const rx = v.x - wind.x - rough * n1, rz = v.z - wind.z - rough * n2, ry = v.y - 0.3 * rough * (n1 - n2);
      const air = MASS * AIR + 0.5 * world().airDensity * Math.hypot(rx, ry, rz) * 0.12;
      const push = this.thrust * (1 + 0.12 * Math.max(0, 1 - h / 0.6));
      let Fx = push * Math.sin(t.x) - air * rx, Fy = push * lean - W - air * ry, Fz = push * Math.sin(t.y) - air * rz;

      // --- Lean: the loop holds it as far as there is thrust to work with.
      const hold = Math.min(1, this.thrust / W), shake = hold * (0.15 + 0.6 * rough);
      let mx = hold * (ATT_W * ATT_W * (Math.atan(ax / g) - t.x) - 2 * ATT_W * ATT_D * o.x) + shake * n2;
      let mz = hold * (ATT_W * ATT_W * (Math.atan(az / g) - t.y) - 2 * ATT_W * ATT_D * o.y) + shake * n1;

      // --- The legs.
      let on = 0;
      if (h < 0.4)
        for (const f of this.feet) {
          const x = c * f.x + s * f.z, z = -s * f.x + c * f.z, deep = f.g - (p.y - Math.sin(t.x) * x - Math.sin(t.y) * z);
          if (deep <= 0) continue;
          const vy = v.y - o.x * x - o.y * z;
          if (!on && !this.touching && this.phase !== 'crashed' && (vy < -3 || Math.hypot(v.x, v.z) > 5)) this.crash('heliCrash');
          on++;
          const N = Math.max(0, LEG_K * deep - LEG_C * vy), sx = v.x - o.x * COM, sz = v.z - o.y * COM, sl = Math.hypot(sx, sz), grip = (N * GRIP * Math.min(1, sl / 0.08)) / (sl || 1);
          Fy += N;
          Fx -= grip * sx;
          Fz -= grip * sz;
          mx += (COM * grip * sx - N * (x - COM * Math.sin(t.x))) / INERTIA;
          mz += (COM * grip * sz - N * (z - COM * Math.sin(t.y))) / INERTIA;
        }
      this.touching = on;
      o.x += mx * STEP;
      o.y += mz * STEP;
      t.x += o.x * STEP;
      t.y += o.y * STEP;
      v.x += (Fx / MASS) * STEP;
      v.y += (Fy / MASS) * STEP;
      v.z += (Fz / MASS) * STEP;
      p.addScaledVector(v, STEP);
      this.yawRate = ease(this.yawRate, on ? 0 : yawT, 4 * STEP);
      if (!on) this.yaw += this.yawRate * STEP;

      if (this.phase === 'crashed') {
        // (It is laid on its side by pose.)
        o.multiplyScalar(0.98);
        t.clampLength(0, 0.7);
        if (p.y < floor - 0.05) {
          p.y = floor - 0.05;
          v.set(0, 0, 0);
        }
      } else if (on && t.length() > 0.9) this.crash('heliCrash');
      // Down: at least two feet have stood for a moment, and it is told to land.
      this.touchFor = on > 1 ? this.touchFor + STEP : 0;
      if (rotor && landing && this.phase !== 'crashed' && this.touchFor > 0.12 && Math.abs(v.y) < 0.4) {
        this.phase = 'landed';
        this.route = [];
        this.status = 'heliLanded';
      }
      if (this.phase !== 'landed') continue;
      this.quiet = v.length() < 0.03 && o.length() < 0.05 && on > 2 && this.thrust < 0.05 * W ? this.quiet + STEP : 0;
      if (this.quiet < 0.3) continue;
      this.quiet = this.thrust = this.goUp = 0;
      this.rest = true;
      v.set(0, 0, 0);
      for (const a of [o, this.trim, this.goV]) a.set(0, 0);
      break;
    }
    // A blade that touches the ground breaks.
    if (near && (this.phase === 'manual' || this.phase === 'auto'))
      for (let i = 0; i < 6; i++) {
        const a = (i * Math.PI) / 3, x = Math.sin(a) * 0.6, z = Math.cos(a) * 0.6;
        if (p.y + 0.31 - Math.sin(t.x) * x - Math.sin(t.y) * z > this.groundAt(p.x + x, p.z + z, p.y + 0.3)) continue;
        this.crash('heliCrash');
        break;
      }
  }

  /** Put the model where the craft is. */
  private pose(): void {
    this.object.position.copy(this.pos);
    // The tilt vector is in world axes: express it as pitch about the body's lateral
    // axis and roll about its longitudinal axis (heading = yaw, nose along +z).
    const sy = Math.sin(this.yaw), cy = Math.cos(this.yaw);
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(this.tilt.x * sy + this.tilt.y * cy, this.yaw, -(this.tilt.x * cy - this.tilt.y * sy), 'YXZ'));
    if (this.topple > 0) {
      // Toppled on its side: lying on two legs and the rotor tips, body clear of the ground.
      const k = THREE.MathUtils.smoothstep(this.topple, 0, 1);
      q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 1.1 * k));
      this.object.position.y += 0.28 * k;
    }
    this.object.quaternion.copy(q);
    this.object.updateMatrixWorld();
  }

  /** Audibility falls with distance from the listener (thin air: −20 dB at ~30 m). */
  setListener(dist: number): void {
    if (this.audio) this.audio.gain.gain.value *= 1 / (1 + (dist / 8) ** 2);
  }
}
