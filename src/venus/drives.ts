import { T } from './texts';

/**
 * Heat of the drives in the legs. It comes from speed and goes again at a walk, sooner at rest; the hull inside
 * only ever warms, and the faster the hotter the drives are (mission.ts, voice.ts). Drives that get too hot are
 * throttled until they have cooled. All figures are invented; the drives lie outside, so they never get cooler
 * than the air, 457 degrees.
 */
const AIR = 457, SPAN = 160;
/** Where a steady walk settles; seconds to cool while walking and at rest. */
const WALKING = 0.5, SLOW = 45, REST = 18;
/** The bar turns red; throttled at 1, until this again. */
const RED = 0.75, COOLED = 0.45;

class Drives {
  /** 0 as cool as the air .. 1 throttled. */
  warm = 0;
  throttled = false;
  private told = 0;
  private redraw = 0;
  private easing = false;
  private el = (id: string) => document.getElementById(id)!;

  reset(): void {
    this.warm = this.told = this.redraw = 0;
    this.throttled = this.easing = false;
  }
  /** How much faster than at a walk the hull inside warms. */
  get load(): number {
    return (this.warm / WALKING) ** 1.3;
  }
  /** Greatest speed the drives give now, m/s. */
  get limit(): number {
    return this.throttled ? 0.4 : 9;
  }
  /** The autopilot spares them: from red until cooled it walks. */
  get spare(): boolean {
    this.easing = this.warm > RED || (this.easing && this.warm > 0.5);
    return this.easing;
  }

  /** v: speed, m/s; say: tells the player, false if something else is being told. */
  update(dt: number, v: number, say: (text: string, urgent: boolean) => boolean): void {
    this.warm += dt * ((WALKING / SLOW) * (Math.min(v, 1.7) / 0.75) ** 2.2 - this.warm / (v < 0.16 ? REST : SLOW));
    this.told -= dt;
    if (this.warm >= 1) {
      this.warm = 1;
      if (!this.throttled) say(T('drivesHot'), true);
      this.throttled = true;
      this.told = 45;
    } else if (this.throttled && this.warm < COOLED) {
      this.throttled = false;
      say(T('drivesCool'), false);
    } else if (this.warm > RED && !this.throttled && this.told <= 0 && say(T('drivesWarm'), false)) this.told = 45;
    if ((this.redraw -= dt) > 0) return;
    this.redraw = 0.2;
    const bar = this.el('m-drives');
    bar.style.width = `${this.warm * 100}%`;
    bar.classList.toggle('hot', this.warm > RED || this.throttled);
    this.el('drives').classList.toggle('hot', this.warm > RED || this.throttled);
    this.el('drives-name').textContent = T(this.throttled ? 'drivesStop' : this.warm > RED ? 'drivesSlow' : 'drives');
    this.el('drives-temp').textContent = `${Math.round(AIR + SPAN * this.warm)} °C`;
  }
}
export const drives = new Drives();
