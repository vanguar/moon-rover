import type { Astronaut, EvaInput } from './Astronaut';

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

export type EvaView = 'follow' | 'eyes' | 'outside';

/**
 * Where the player looks is where "forward" goes. The view has a heading of its own (`yaw`,
 * world, turned by the mouse or a finger); the keys and the joystick are directions on the
 * screen, and the astronaut turns into the one asked for and lopes off - back as well: he
 * turns round and comes toward the camera. Walking, the view comes round behind him by itself,
 * unless the player has just turned it.
 *  - follow: from behind or above;
 *  - eyes: through the visor - A/D turn the gaze, W goes where it points, S steps back;
 *  - outside: the partner's or the TV camera, whose place on the scene changes: A/D turn him.
 */
export class EvaControl {
  yaw = 0;
  private touched = 99; // s since the player turned the view

  start(yaw: number): void {
    this.yaw = yaw;
    this.touched = 99;
  }

  /** The view turned by hand, rad. */
  drag(d: number): void {
    this.yaw = wrap(this.yaw + d);
    this.touched = 0;
  }

  /** `right`, `ahead`: -1..1 on the screen. */
  steer(dt: number, a: Astronaut, view: EvaView, right: number, ahead: number, jump: boolean): EvaInput {
    this.touched += dt;
    if (view === 'outside') {
      this.yaw = a.yaw;
      return { fwd: ahead, turn: right, jump };
    }
    if (view === 'eyes') {
      this.yaw = wrap(this.yaw - right * 1.5 * dt);
      const e = wrap(this.yaw - a.yaw), move = Math.abs(ahead) > 0.05;
      // Standing, the head turns first; the body follows when the neck ring gives no more.
      const turn = move || Math.abs(e) > 0.6 || Math.abs(a.omega) > 0.25 ? clamp(-e * 3.5, -1, 1) : 0;
      return { fwd: ahead * clamp(1.5 - Math.abs(e), 0, 1), turn, jump };
    }
    const mag = Math.min(1, Math.hypot(right, ahead));
    if (mag < 0.05) return { fwd: 0, turn: 0, jump };
    const e = wrap(this.yaw + Math.atan2(-right, ahead) - a.yaw);
    // (Coming toward the camera the sine is nought: the view stays and he walks at it.)
    if (this.touched > 1.2) this.yaw = wrap(this.yaw + Math.sin(wrap(a.yaw - this.yaw)) * 1.1 * mag * dt);
    return { fwd: mag * clamp(1.35 - Math.abs(e) / 0.8, 0, 1), turn: clamp(-e * 4, -1, 1), jump };
  }

  /** The gaze against the body, for the view through the visor. */
  gaze(a: Astronaut): number {
    return clamp(wrap(this.yaw - a.yaw), -1.3, 1.3);
  }
}
