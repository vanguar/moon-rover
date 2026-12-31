import * as THREE from 'three';
import { TOUCH } from '../venus/device';
import { puffMaterial } from './shaders';

const N = TOUCH ? 90 : 200;

/** Vapour from under warm feet, spray, a little dust: soft points that swell and fade. */
export class Puffs {
  readonly points: THREE.Points;
  private pos = new THREE.BufferAttribute(new Float32Array(N * 3), 3);
  /** size, opacity, look (its half-integer part tells vapour from dust) */
  private look = new THREE.BufferAttribute(new Float32Array(N * 4), 4);
  private p = Array.from({ length: N }, () => ({ vx: 0, vy: 0, vz: 0, age: 9, life: 1, size: 0.1, grow: 0, a: 0, fall: 0 }));
  private next = 0;

  constructor() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', this.pos);
    g.setAttribute('aPuff', this.look);
    this.points = new THREE.Points(g, puffMaterial());
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
  }
  /** fall: 0 vapour that rises and drifts, over 0 drops or dust that come down, m/s2. */
  add(x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, a: number, life: number, dust = false, fall = 0): void {
    const i = this.next, q = this.p[i];
    this.next = (i + 1) % N;
    Object.assign(q, { vx, vy, vz, age: 0, life, size, grow: fall ? size * 0.3 : size * 1.3, a, fall });
    this.pos.setXYZ(i, x, y, z);
    this.look.setXYZW(i, size, 0, 2 * Math.floor(Math.random() * 40) + (dust ? 1.02 : 0.02) + Math.random() * 0.9, 0);
  }
  update(dt: number, wind: { x: number; z: number }): void {
    for (let i = 0; i < N; i++) {
      const q = this.p[i];
      if (q.age >= q.life) {
        this.look.setY(i, 0);
        continue;
      }
      q.age += dt;
      const t = Math.min(1, q.age / q.life), k = Math.exp(-dt * (q.fall ? 0.6 : 1.8)), drift = q.fall ? 0 : 1 - k;
      q.vx = q.vx * k + wind.x * 0.7 * drift;
      q.vz = q.vz * k + wind.z * 0.7 * drift;
      q.vy = (q.vy - q.fall * dt) * k + 0.12 * drift;
      this.pos.setXYZ(i, this.pos.getX(i) + q.vx * dt, this.pos.getY(i) + q.vy * dt, this.pos.getZ(i) + q.vz * dt);
      this.look.setX(i, q.size + q.grow * t);
      this.look.setY(i, q.a * Math.min(1, t * 8) * (1 - t));
    }
    this.pos.needsUpdate = this.look.needsUpdate = true;
  }
}
