import type { WebGLRenderer } from 'three';

/**
 * Keep the pace: fewer pixels when frames come late, more again when there is room. Every change makes all the edges in
 * the picture jump and costs a long frame, so after the first seconds it is slow to act, and does not try twice what failed.
 */
export class Pace {
  fps = 60;
  /** (For the checks: the sharpness stays as set.) */
  lock = false;
  private t = 0;
  private n = 0;
  private good = 0;
  private late = 0;
  private age = 0;
  private raised = 1e9;
  private cap = 9;

  constructor(private renderer: WebGLRenderer, public ratio: number, private min: number, private max: number) {}

  /** null while still counting; then whether the sharpness has just changed. */
  update(dt: number): boolean | null {
    this.t += dt;
    this.n++;
    if (this.t < 0.8) return null;
    this.fps = this.n / this.t;
    this.t = this.n = 0;
    const max = Math.min(this.max, this.cap), settling = (this.age += 1) < 10;
    let r = this.ratio;
    this.late = this.fps < (settling ? 52 : 47) ? this.late + 1 : 0;
    this.good = this.fps > 57 ? this.good + 1 : 0;
    this.raised++;
    if (this.lock) return false;
    if (this.late >= (settling ? 1 : 4) && this.ratio > this.min) {
      if (this.raised < 60) this.cap = this.ratio / 1.1; // (it was the last step up that was too much)
      r = Math.max(this.min, this.ratio * Math.max(0.75, Math.min(0.92, Math.sqrt(this.fps / 60))));
      this.late = this.good = 0;
    } else if (this.good > (settling ? 3 : 24) && this.ratio * 1.05 < max) {
      r = Math.min(max, this.ratio * 1.12);
      this.good = this.raised = 0;
    }
    if (Math.abs(r - this.ratio) <= 0.01) return false;
    this.set(r);
    return true;
  }
  set(r: number): void {
    this.ratio = r;
    this.renderer.setPixelRatio(r);
  }
}
