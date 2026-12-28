import * as THREE from 'three';

/** Where loose pieces fly and fall. */
export interface Surroundings {
  /** Gravity, m/s2, and density of the gas, kg/m3 (0 in a vacuum). */
  g: number; air: number;
  /** Height of the ground under a point; rock overhead does not count. */
  ground(x: number, y: number, z: number): number;
  /** Inside a wall: how deep, and the way out; null outside. */
  wall?(p: { x: number; y: number; z: number }): { deep: number; nx: number; nz: number } | null;
  /** Inside the machine it came off: how deep, and the way out; null outside. */
  machine?(p: { x: number; y: number; z: number }): { deep: number; nx: number; ny: number; nz: number } | null;
}

interface Contact { x: number; y: number; z: number; r: number; qx: number; qy: number; qz: number; h: number; nx: number; ny: number; nz: number; ax: number; ay: number; az: number; push: number; tx: number; tz: number; aim: number; on: boolean; ux: number; uy: number; uz: number; out: boolean }

const M = new THREE.Matrix4(), E = new THREE.Matrix3(), F = new THREE.Matrix3(), A = new THREE.Vector3(), B = new THREE.Vector3(), Q = new THREE.Quaternion(), ONE = new THREE.Vector3(1, 1, 1);

/**
 * A piece broken off a machine: a rigid body of a few heavy points. It flies against the drag of the gas,
 * strikes the ground with friction, tumbles and comes to rest; a rope of wires may still hold it.
 */
export class Debris {
  readonly pos = new THREE.Vector3();
  readonly quat = new THREE.Quaternion();
  readonly vel = new THREE.Vector3();
  readonly spin = new THREE.Vector3();
  readonly matrix = new THREE.Matrix4();
  /** Wires that still hold it: from a place given in the world to one of its own. */
  rope: { from: () => THREE.Vector3; to: THREE.Vector3; length: number } | null = null;
  /** Lies still. */
  rest = false;
  onHit?: (p: THREE.Vector3, speed: number) => void;
  private quiet = 0;
  private age = 0;
  private hitIn = 0;
  private inverse = new THREE.Matrix3();
  private points: Contact[];

  /** points: x, y, z in the world, radius, share of the mass; area = what the gas pushes against, m2. */
  constructor(points: [number, number, number, number, number][], private mass: number, private area: number, private world: Surroundings) {
    const total = points.reduce((s, p) => s + p[4], 0);
    for (const p of points) this.pos.add(A.set(p[0], p[1], p[2]).multiplyScalar(p[4] / total));
    let xx = 0, yy = 0, zz = 0, xy = 0, xz = 0, yz = 0;
    this.points = points.map(([px, py, pz, r, part]) => {
      const x = px - this.pos.x, y = py - this.pos.y, z = pz - this.pos.z, m = (mass * part) / total, own = 0.5 * m * Math.max(r, 0.05) ** 2;
      xx += m * (y * y + z * z) + own; yy += m * (x * x + z * z) + own; zz += m * (x * x + y * y) + own;
      xy -= m * x * y; xz -= m * x * z; yz -= m * y * z;
      return { x, y, z, r, qx: 1e9, qy: 0, qz: 0, h: 0, nx: 0, ny: 1, nz: 0, ax: 0, ay: 0, az: 0, push: 0, tx: 0, tz: 0, aim: 0, on: false, ux: 0, uy: 1, uz: 0, out: false };
    });
    this.inverse.set(xx, xy, xz, xy, yy, yz, xz, yz, zz).invert();
    this.matrix.compose(this.pos, this.quat, ONE);
  }

  /** A place of the world in the piece's own frame. */
  own(p: THREE.Vector3): THREE.Vector3 {
    return p.clone().sub(this.pos).applyQuaternion(Q.copy(this.quat).invert());
  }

  private look(c: Contact, x: number, y: number, z: number): void {
    const w = this.world, e = 0.05;
    c.qx = x; c.qy = y; c.qz = z;
    const wall = w.wall?.({ x, y, z });
    if (wall) {
      // Out of the face, sideways: a plane through the way out.
      c.nx = wall.nx; c.ny = 0; c.nz = wall.nz;
      c.h = (x + wall.nx * wall.deep) * wall.nx + (z + wall.nz * wall.deep) * wall.nz;
      return;
    }
    const h = w.ground(x, y, z), cap = (v: number) => Math.max(-1.5, Math.min(1.5, v));
    const gx = cap((w.ground(x + e, y, z) - w.ground(x - e, y, z)) / (2 * e)), gz = cap((w.ground(x, y, z + e) - w.ground(x, y, z - e)) / (2 * e)), l = 1 / Math.hypot(1, gx, gz);
    c.nx = -gx * l; c.ny = l; c.nz = -gz * l;
    c.h = x * c.nx + h * c.ny + z * c.nz;
  }

  private kick(c: { ax: number; ay: number; az: number }, x: number, y: number, z: number): void {
    this.vel.x += x / this.mass; this.vel.y += y / this.mass; this.vel.z += z / this.mass;
    this.spin.add(A.set(c.ay * z - c.az * y, c.az * x - c.ax * z, c.ax * y - c.ay * x).applyMatrix3(E));
  }
  /** Speed gained along d by a unit impulse along it. */
  private give(c: { ax: number; ay: number; az: number }, x: number, y: number, z: number): number {
    const tx = c.ay * z - c.az * y, ty = c.az * x - c.ax * z, tz = c.ax * y - c.ay * x;
    A.set(tx, ty, tz).applyMatrix3(E);
    return 1 / this.mass + A.x * tx + A.y * ty + A.z * tz;
  }

  /** Pulled at its wires: it is not at rest any more, however long it has hung there. */
  wake(moved: boolean): void {
    this.age = 0;
    if (moved) this.rest = false;
  }

  step(h: number): void {
    if (this.rest) return;
    const v = this.vel, w = this.spin, p = this.pos, air = this.world.air;
    this.age += h;
    this.hitIn -= h;
    v.y -= this.world.g * (1 - air / 3000) * h;
    v.multiplyScalar(1 / (1 + ((0.5 * air * this.area * v.length()) / this.mass) * h));
    w.multiplyScalar(1 / (1 + (0.1 + (air ? 0.25 * w.length() : 0)) * h));
    // Inertia turned with the piece: R I^-1 R^T.
    M.makeRotationFromQuaternion(this.quat);
    F.setFromMatrix4(M);
    E.copy(F).multiply(this.inverse).multiply(F.transpose());
    let any = false;
    for (const c of this.points) {
      B.set(c.x, c.y, c.z).applyQuaternion(this.quat);
      c.ax = B.x; c.ay = B.y; c.az = B.z;
      const x = p.x + B.x, y = p.y + B.y, z = p.z + B.z;
      if (Math.abs(x - c.qx) + Math.abs(y - c.qy) + Math.abs(z - c.qz) > 0.03) this.look(c, x, y, z);
      let deep = c.h + c.r - (x * c.nx + y * c.ny + z * c.nz);
      c.ux = c.nx; c.uy = c.ny; c.uz = c.nz;
      // (What began inside the machine is free until it is out of it.)
      const m = this.world.machine?.({ x, y, z });
      if (!m) c.out = true;
      else if (c.out && m.deep > deep) { deep = m.deep; c.ux = m.nx; c.uy = m.ny; c.uz = m.nz; }
      c.push = c.tx = c.tz = 0;
      if (!(c.on = deep > -0.004)) continue;
      any = true;
      const vn = (v.x + w.y * c.az - w.z * c.ay) * c.ux + (v.y + w.z * c.ax - w.x * c.az) * c.uy + (v.z + w.x * c.ay - w.y * c.ax) * c.uz;
      if (vn < -1 && this.hitIn <= 0) {
        this.hitIn = 0.12;
        this.onHit?.(B.set(x, y, z), -vn);
      }
      c.aim = (vn < -0.8 ? -0.18 * vn : 0) + Math.min(0.8, Math.max(0, deep - 0.004) * 8);
    }
    for (let it = 0; it < 8 && any; it++)
      for (const c of this.points) {
        if (!c.on) continue;
        const sx = v.x + w.y * c.az - w.z * c.ay, sy = v.y + w.z * c.ax - w.x * c.az, sz = v.z + w.x * c.ay - w.y * c.ax, vn = sx * c.ux + sy * c.uy + sz * c.uz;
        const d = Math.max(-c.push, (c.aim - vn) / this.give(c, c.ux, c.uy, c.uz));
        c.push += d;
        // Friction against the slide along the ground.
        const tx = sx - vn * c.ux, ty = sy - vn * c.uy, tz = sz - vn * c.uz, t = Math.hypot(tx, ty, tz);
        let f = 0;
        if (t > 1e-4) f = -Math.min(0.6 * c.push, t / this.give(c, tx / t, ty / t, tz / t)) / t;
        this.kick(c, c.ux * d + tx * f, c.uy * d + ty * f, c.uz * d + tz * f);
      }
    const rope = this.rope;
    if (rope) {
      const from = rope.from();
      B.copy(rope.to).applyQuaternion(this.quat);
      const c = { ax: B.x, ay: B.y, az: B.z }, dx = p.x + B.x - from.x, dy = p.y + B.y - from.y, dz = p.z + B.z - from.z, l = Math.hypot(dx, dy, dz) || 1e-3;
      if (l > rope.length) {
        const nx = dx / l, ny = dy / l, nz = dz / l, out = (v.x + w.y * c.az - w.z * c.ay) * nx + (v.y + w.z * c.ax - w.x * c.az) * ny + (v.z + w.x * c.ay - w.y * c.ax) * nz;
        const d = Math.min(0, -(out + Math.min(2, (l - rope.length) * 12)) / this.give(c, nx, ny, nz));
        this.kick(c, nx * d, ny * d, nz * d);
        w.multiplyScalar(1 - 1.2 * h); // (wires rub)
      }
    }
    p.addScaledVector(v, h);
    const s = w.length();
    if (s > 1e-5) this.quat.premultiply(Q.setFromAxisAngle(A.copy(w).divideScalar(s), s * h)).normalize();
    this.quiet = (any || rope) && v.length() < 0.06 && s < 0.2 ? this.quiet + h : 0;
    if (this.quiet > 0.6 || this.age > 25) this.rest = true;
    this.matrix.compose(p, this.quat, ONE);
  }
}
