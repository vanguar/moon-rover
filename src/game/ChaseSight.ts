import * as THREE from 'three';

/**
 * Keeps the ground out of the way of a chase camera. When a ridge, the rim of a crater or a boulder comes
 * between the camera and what it follows, the camera climbs over it through the open air, as a small drone
 * would; it never cuts through the rock. The relief has no overhangs, so there is always a way over the top.
 */
export class ChaseSight {
  /** Added to the player's pitch, rad. */
  private lift = 0;

  /** ground: height of the relief with its large boulders; size: scale of the vehicle (1 = the LRV). */
  constructor(private ground: (x: number, z: number) => number) {}

  reset(): void {
    this.lift = 0;
  }

  /** Lowest pitch from which `aim` is seen from `dist` away; (ux, uz) = horizontal direction to the camera. */
  need(aim: THREE.Vector3, ux: number, uz: number, dist: number, size: number): number {
    const n = Math.max(6, Math.min(28, Math.ceil(dist / (0.35 * size))));
    let steep = -1.5;
    for (let i = 1; i <= n; i++) {
      const s = 0.8 * size + (dist - 0.8 * size) * (i / n);
      if (s <= 0) continue;
      steep = Math.max(steep, Math.atan2(this.ground(aim.x + ux * s, aim.z + uz * s) + 0.3 * size - aim.y, s));
    }
    return Math.min(1.42, steep);
  }

  /** The pitch to use this frame. Climbs at once, comes back down slowly: small bumps do not rock the view. */
  pitch(dt: number, aim: THREE.Vector3, yaw: number, pitch: number, dist: number, size: number): number {
    const want = Math.max(0, this.need(aim, -Math.sin(yaw), -Math.cos(yaw), dist, size) - pitch);
    this.lift = dt > 0 ? this.lift + (want - this.lift) * (1 - Math.exp(-dt * (want > this.lift ? 7 : 1.1))) : want;
    return pitch + this.lift;
  }
}
