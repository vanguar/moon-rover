import * as THREE from 'three';
import { Astronaut } from '../eva/Astronaut';
import type { TerrainData } from '../terrain/TerrainData';

/**
 * The LRV has gone over with the crew aboard. What two belted crewmen would do (the LRV
 * weighs ~210 kg empty: 340 N on the Moon, so two of them can lift a side - Scott and
 * Irwin lifted and turned the rover's rear by hand at the start of Apollo 15 EVA-1):
 *  1. tumble: they cry out and brace, belts holding them in the seats;
 *  2. stuck: the rover has come to rest; they check on each other, Houston asks after
 *     them ~2.6 s later (the Earth-Moon round trip);
 *  3. out: they unbuckle and climb out on the high side;
 *  4. walk: each goes round to the rover's underside, facing it;
 *  5. push: "on three" they heave the top edge over - the rover swings back onto its
 *     wheels over a few seconds, with grunts of effort;
 *  6. board: they walk back to their seats and climb in.
 * The player's driving is suspended meanwhile (the rover's own physics is paused only
 * while it is being lifted).
 */
type Phase = 'idle' | 'tumble' | 'stuck' | 'out' | 'walk' | 'push' | 'board';

export interface RolloverHost {
  terrain: TerrainData;
  scene: THREE.Scene;
  rover: {
    object: THREE.Object3D;
    body: { linvel(): { x: number; y: number; z: number }; angvel(): { x: number; y: number; z: number } };
    forwardVector(out: THREE.Vector3): THREE.Vector3;
    setPose(x: number, y: number, z: number, q: THREE.Quaternion): void;
    standing(x: number, z: number, yaw: number): { y: number; q: THREE.Quaternion };
  };
  crew: { a: Astronaut; holder: THREE.Group; cdr: boolean }[];
  ground(x: number, z: number): number;
  solid(x: number, z: number, r: number): boolean;
  /** A crewman speaks on the suit radio (subtitle and voice). */
  crewSay(cdr: boolean, key: string, effort: number): void;
  /** Houston replies after the round trip. */
  houston(key: string): void;
}

const PUSH_T = 4.5;

export class Rollover {
  phase: Phase = 'idle';
  private t = 0;
  /** Height of the rover once it stands. */
  private y1 = 0;
  private still = 0;
  private walkers: { a: Astronaut; cdr: boolean; target: THREE.Vector3 }[] = [];
  private q0 = new THREE.Quaternion();
  private q1 = new THREE.Quaternion();
  private p0 = new THREE.Vector3();
  private pushDir = new THREE.Vector3();
  private said = new Set<string>();
  private tmp = new THREE.Vector3();

  constructor(private h: RolloverHost) {}

  /** The player has no control of the rover while this runs. */
  get active(): boolean {
    return this.phase !== 'idle';
  }

  /** The seated crew are hidden (out on foot). */
  get crewOut(): boolean {
    return this.phase === 'out' || this.phase === 'walk' || this.phase === 'push' || this.phase === 'board';
  }

  private up(): THREE.Vector3 {
    return new THREE.Vector3(0, 1, 0).applyQuaternion(this.h.rover.object.quaternion);
  }

  private once(key: string, f: () => void): void {
    if (this.said.has(key)) return;
    this.said.add(key);
    f();
  }

  update(dt: number, crewAboard: boolean): void {
    const r = this.h.rover;
    const up = this.up();
    const lv = r.body.linvel(), av = r.body.angvel();
    const spin = Math.hypot(av.x, av.y, av.z), vel = Math.hypot(lv.x, lv.y, lv.z);
    this.t += dt;
    switch (this.phase) {
      case 'idle':
        // Going over: tilted past ~65 deg and still rolling, or already on its side.
        if (crewAboard && (up.y < 0.42 || (up.y < 0.7 && spin > 1.2))) {
          this.phase = 'tumble';
          this.t = 0;
          this.said.clear();
          this.h.crewSay(true, 'rollHold', 1);
          this.h.crewSay(false, 'rollCry', 1);
        }
        break;
      case 'tumble':
        if (up.y > 0.8 && spin < 0.5) {
          // Came back down on its wheels by itself.
          this.phase = 'idle';
          this.h.crewSay(true, 'rollPhew', 0.5);
          break;
        }
        this.still = spin < 0.25 && vel < 0.25 ? this.still + dt : 0;
        if (this.t > 1.2 && this.t < 1.4) this.once('groan', () => this.h.crewSay(false, 'rollGroan', 0.8));
        if (this.still > 1.2) {
          this.phase = 'stuck';
          this.t = 0;
          this.h.crewSay(true, 'rollOk', 0.4);
        }
        break;
      case 'stuck':
        if (up.y > 0.8) {
          // Put back on its wheels by other means (the R key): back to the seats.
          this.finish();
          break;
        }
        if (this.t > 1.8) this.once('lmp', () => this.h.crewSay(false, 'rollOk2', 0.3));
        if (this.t > 0.2) this.once('hou', () => this.h.houston('rollHouston'));
        if (this.t > 7.5) this.once('out', () => this.h.crewSay(true, 'rollOut', 0.3));
        if (this.t > 9) this.climbOut();
        break;
      case 'out':
      case 'walk': {
        if (up.y > 0.8) {
          this.finish();
          break;
        }
        let ready = 0;
        for (const w of this.walkers) if (this.steer(w.a, w.target, dt)) ready++;
        if (this.phase === 'out' && this.t > 1.5) this.phase = 'walk';
        if (ready === this.walkers.length || this.t > 14) {
          this.phase = 'push';
          this.t = 0;
          this.q0.copy(r.object.quaternion);
          this.p0.copy(r.object.position);
          // Upright, keeping the heading the rover had.
          const f = r.forwardVector(this.tmp);
          f.y = 0;
          if (f.lengthSq() < 1e-4) f.set(0, 0, 1);
          const s = r.standing(this.p0.x, this.p0.z, Math.atan2(f.x, f.z));
          this.q1.copy(s.q);
          this.y1 = s.y;
          this.h.crewSay(true, 'rollThree', 0.6);
        }
        break;
      }
      case 'push': {
        // Heave: the first second the effort only builds, then the rover swings over.
        const k = THREE.MathUtils.smoothstep(this.t, 1.0, PUSH_T);
        const q = this.q0.clone().slerp(this.q1, k);
        const y = THREE.MathUtils.lerp(Math.max(this.p0.y, this.y1), this.y1, k) + 0.35 * Math.sin(Math.PI * k);
        r.setPose(this.p0.x, y, this.p0.z, q);
        if (this.t > 0.9) this.once('g1', () => this.h.crewSay(false, 'rollHeave', 1));
        if (this.t > 2.4) this.once('g2', () => this.h.crewSay(true, 'rollHeave2', 1));
        for (const w of this.walkers) {
          w.a.update(dt, { fwd: 0, turn: 0, jump: false });
          // Hands on the rover's high edge, following it as it swings.
          const edge = this.h.rover.object.position.clone().addScaledVector(this.pushDir, -0.55);
          edge.y = Math.max(edge.y + 0.35, w.a.pos.y + 0.9);
          w.a.pushAt(edge);
        }
        if (this.t > PUSH_T + 0.3) {
          this.phase = 'board';
          this.t = 0;
          this.h.crewSay(true, 'rollDone', 0.3);
          this.h.houston('rollHoustonOk');
          const f = r.forwardVector(this.tmp).setY(0).normalize();
          const left = new THREE.Vector3(f.z, 0, -f.x);
          for (const w of this.walkers) w.target.copy(r.object.position).addScaledVector(left, (w.cdr ? 1 : -1) * 1.5).setY(0);
        }
        break;
      }
      case 'board': {
        let ready = 0;
        for (const w of this.walkers) if (this.steer(w.a, w.target, dt)) ready++;
        if (ready === this.walkers.length || this.t > 12) this.finish();
        break;
      }
    }
  }

  /** Walk an astronaut toward a point; true once there. */
  private steer(a: Astronaut, target: THREE.Vector3, dt: number): boolean {
    const dx = target.x - a.pos.x, dz = target.z - a.pos.z, d = Math.hypot(dx, dz);
    if (d < 0.35) {
      // Turn to face the rover.
      const c = this.h.rover.object.position;
      const want = Math.atan2(c.x - a.pos.x, c.z - a.pos.z);
      const e = Math.atan2(Math.sin(want - a.yaw), Math.cos(want - a.yaw));
      a.update(dt, { fwd: 0, turn: THREE.MathUtils.clamp(-e * 2, -1, 1), jump: false });
      return Math.abs(e) < 0.25;
    }
    const want = Math.atan2(dx, dz);
    const e = Math.atan2(Math.sin(want - a.yaw), Math.cos(want - a.yaw));
    a.update(dt, { fwd: Math.abs(e) < 0.6 ? Math.min(0.55, d * 0.4) : 0, turn: THREE.MathUtils.clamp(-e * 2, -1, 1), jump: false });
    return false;
  }

  private climbOut(): void {
    const r = this.h.rover;
    const c = r.object.position;
    const up = this.up();
    // Push from the underside: stand where the chassis floor faces (its up vector, laid
    // flat); upside down, from the side.
    const hz = new THREE.Vector3(up.x, 0, up.z);
    if (hz.lengthSq() < 0.09) {
      const f = r.forwardVector(this.tmp);
      hz.set(f.z, 0, -f.x);
    }
    hz.normalize();
    this.pushDir.copy(hz);
    const along = new THREE.Vector3(-hz.z, 0, hz.x);
    this.walkers = [];
    for (const [cdr, s] of [[true, 1], [false, -1]] as const) {
      // Out on the high side first, a little apart, then round to the push spot.
      const out = c.clone().addScaledVector(hz, 1.9).addScaledVector(along, s * 1.1);
      const a = new Astronaut(this.h.terrain, (x, z) => this.h.ground(x, z), out.x, out.z, Math.atan2(-hz.x, -hz.z), (x, z, br) => this.h.solid(x, z, br));
      a.wearBands(cdr);
      a.object.traverse((o) => {
        o.castShadow = true;
        o.receiveShadow = true;
      });
      this.h.scene.add(a.object);
      const target = c.clone().addScaledVector(hz, 1.45).addScaledVector(along, s * 0.6).setY(0);
      this.walkers.push({ a, cdr, target });
    }
    this.phase = 'out';
    this.t = 0;
  }

  private finish(): void {
    for (const w of this.walkers) {
      this.h.scene.remove(w.a.object);
      w.a.dispose();
    }
    this.walkers = [];
    this.phase = 'idle';
    this.h.crewSay(false, 'rollBoard', 0.2);
  }

  /** Mission restart / rover swap mid-sequence. */
  cancel(): void {
    for (const w of this.walkers) {
      this.h.scene.remove(w.a.object);
      w.a.dispose();
    }
    this.walkers = [];
    this.phase = 'idle';
  }
}
