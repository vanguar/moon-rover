import * as THREE from 'three';
import type { Craft } from './craft';
import type { Ground } from './ground';
import { huygens } from './models';
import { current, HUYGENS, LAKE_Z, liquidY, SEA } from './plan';

const ROPE = 3.1, UP = new THREE.Vector3(0, 1, 0);

/** Huygens as a thing that can be dragged, and that the river can carry off (some 200 kg in half a cubic metre). */
export class Station {
  readonly mesh = huygens();
  readonly rope = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 1, 6), this.mesh.material);
  readonly pos = new THREE.Vector3();
  tied = false;
  /** Lifted by the river. */
  afloat = false;
  private yaw = 0;
  private spin = 0;
  private time = 0;
  private tilt = new THREE.Quaternion();
  private a = new THREE.Vector3();
  private b = new THREE.Vector3();
  private q = new THREE.Quaternion();

  constructor(private ground: Ground) {
    const g = this.rope.geometry, n = g.getAttribute('position').count;
    g.setAttribute('aCol', new THREE.BufferAttribute(new Float32Array(n * 3).fill(0.42), 3));
    g.setAttribute('aMat', new THREE.BufferAttribute(new Float32Array(n * 3).map((_, i) => (i % 3 ? 0 : 0.8)), 3));
    this.rope.frustumCulled = false;
    this.reset();
  }
  reset(): void {
    this.tied = this.afloat = false;
    // The lens looks down the river, as the eye that took the picture of the pebbles.
    this.yaw = 0.35;
    this.spin = 0;
    this.pos.set(HUYGENS.x, 0, HUYGENS.z);
    this.settle(1);
    // (It stands 7000 km from that sea.)
    if (SEA) this.pos.set(0, -1e4, 9e3);
    this.draw(null);
  }
  /** On the ground, sunk a hand's breadth into it. */
  private settle(k: number): void {
    const { x, z } = this.pos, [gx, gz] = this.ground.slope(x, z, 0.7);
    this.pos.y += (this.ground.height(x, z) - 0.07 - this.pos.y) * k;
    this.tilt.slerp(this.q.setFromUnitVectors(UP, this.a.set(-gx - 0.045, 1, -gz + 0.03).normalize()), k);
  }

  update(dt: number, craft: Craft): void {
    if (SEA) return;
    this.time += dt;
    const p = this.pos, wet = liquidY(p.x, p.z), depth = wet - this.ground.height(p.x, p.z);
    this.afloat = depth > 0.42;
    if (this.afloat) {
      const [vx, vz] = current(p.x, p.z);
      p.x += vx * 0.85 * dt;
      p.z = Math.min(LAKE_Z + 55, p.z + vz * 0.85 * dt);
      this.spin += (0.18 - this.spin) * dt * 0.4;
      p.y += (wet - 0.30 + 0.03 * Math.sin(this.time * 1.2) - p.y) * (1 - Math.exp(-dt * 2));
      this.tilt.slerp(this.q.setFromUnitVectors(UP, this.a.set(0.10 * Math.sin(this.time * 0.9), 1, 0.12 * Math.sin(this.time * 0.7 + 1)).normalize()), dt * 1.5);
    } else {
      this.spin *= Math.exp(-dt * 3);
      if (this.tied) {
        const dx = craft.pos.x - p.x, dz = craft.pos.z - p.z, d = Math.hypot(dx, dz);
        if (d > ROPE) {
          p.x += (dx / d) * (d - ROPE);
          p.z += (dz / d) * (d - ROPE);
          this.yaw += Math.atan2(Math.sin(Math.atan2(dx, dz) - this.yaw), Math.cos(Math.atan2(dx, dz) - this.yaw)) * Math.min(1, dt * 0.6);
        }
      }
      this.settle(1 - Math.exp(-dt * 8));
    }
    this.yaw += this.spin * dt;
    this.draw(this.tied ? craft : null);
  }

  private draw(craft: Craft | null): void {
    this.mesh.position.copy(this.pos);
    this.mesh.quaternion.copy(this.tilt).multiply(this.q.setFromAxisAngle(UP, this.yaw));
    this.rope.visible = !!craft;
    if (!craft) return;
    this.a.copy(craft.pos).add(this.b.set(0, -0.05, -0.62).applyQuaternion(craft.quat));
    this.b.copy(this.a).sub(this.pos).setY(0).normalize().multiplyScalar(0.6).add(this.pos).setY(this.pos.y + 0.38);
    const l = this.a.distanceTo(this.b);
    this.rope.position.copy(this.a).add(this.b).multiplyScalar(0.5);
    this.rope.scale.set(1, l, 1);
    this.rope.quaternion.setFromUnitVectors(UP, this.b.sub(this.a).divideScalar(l));
  }
}
