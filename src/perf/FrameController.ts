/**
 * Automatic quality: decides from the frame times what a device can hold. Pure logic
 * (no renderer), driven by Game.adaptQuality and checked by tools/quality.mjs.
 *
 * Every half second the usual frame time is judged against a fixed goal (~40 fps on
 * phones, ~45 on computers) - never against the device's own pace, or a slow device would
 * pass for a normal one. Two remedies, picked by what is short of time:
 *  - a little slow, or uneven, and the GPU is the bottleneck: fewer pixels, 10-20 % at a
 *    time, back up by 5 % after calm seconds;
 *  - much too slow, the CPU is the bottleneck (pixels would not help), or the resolution
 *    is at its floor: a lower quality level - fewer triangles, draw calls, shadows, a
 *    plainer ground shader; two levels at once when frames take several times too long.
 *
 * A display capped at 30 Hz (a phone's power saving) looks like a slow device: steady
 * 33 ms frames. Told apart by an experiment: if far fewer pixels do not shorten the
 * frames, that cadence is taken as the display's.
 */
export interface Decision {
  /** New internal resolution scale. */
  scale?: number;
  /** Quality levels to go down. */
  levelsDown?: number;
  /** A minute of full resolution with time to spare: a higher level is worth a try next session. */
  headroom?: boolean;
  /** Calibration over: the current level is the one this device holds. */
  settled?: boolean;
}

export interface Limits {
  /** Lowest resolution scale allowed at the current level. */
  minScale: number;
  /** Automatic quality is on and a lower level exists. */
  canStepDown: boolean;
}

/** A cadence slower than this is never accepted as the display's own, s. */
const SLOWEST_DISPLAY = 0.0355;
const CALIBRATION = 25;
/** Judge anyway after holding this long: such long frames are the device's own, s. */
const MAX_HOLD = 10;

export class FrameController {
  scale = 1;
  /** Frame period the late frames are counted against, s. */
  period: number;
  private readonly basePeriod: number;
  private readonly goal: number;
  private frames: number[] = [];
  private elapsed = 0;
  private cpu = 0;
  /** Not judging yet: loading, or a level change still taking effect. */
  private hold = 1.5;
  /** How long it has been holding, s. */
  private held = 0;
  /** Usual frame time in the last judged window, s. */
  private usual = 0;
  private played = 0;
  private slow = 0;
  private calm = 0;
  private easy = 0;
  private sinceDown = 1e9;
  private probe: { mean: number; scale: number } | null = null;
  private probed = false;
  private saidHeadroom = false;
  private saidSettled = false;

  constructor(mobile: boolean) {
    this.basePeriod = this.period = mobile ? 1 / 45 : 1 / 58;
    this.goal = mobile ? 1 / 38 : 1 / 45;
  }

  /** The longest usual frame time that is still fine, s. */
  get limit(): number {
    return Math.max(this.goal, this.period * 1.2);
  }

  /** The quality level changed: let it take effect before judging again. */
  levelChanged(): void {
    this.scale = 1;
    this.hold = 2;
    this.held = 0;
    this.sinceDown = 0;
    this.slow = this.calm = this.easy = 0;
    this.probe = null;
    this.probed = false;
    this.clearWindow();
  }

  /** @param dt frame time, s @param cpu our own code's share of it, s */
  update(dt: number, cpu: number, lim: Limits): Decision | null {
    this.sinceDown += dt;
    // Far longer than usual: a shader compiling, the tab hidden - not the load of the
    // scene. Wait until it is over (a stall read as slowness would cost a level).
    const stall = dt > Math.max(0.25, this.usual * 3);
    if (stall && this.held < MAX_HOLD && (this.hold > 0 || dt > 0.6)) {
      this.hold = Math.max(this.hold, 1.5);
      this.clearWindow();
    }
    if (this.hold > 0) {
      this.hold -= Math.min(dt, 0.1);
      this.held += dt;
      if (this.held >= MAX_HOLD) this.hold = 0;
      return null;
    }
    this.frames.push(dt);
    this.cpu += cpu;
    this.elapsed += dt;
    if (this.elapsed < 0.5 || this.frames.length < 5) return null;
    this.played += this.elapsed;
    this.held = 0;
    const d = this.judge(lim);
    if (d.scale !== undefined) this.scale = d.scale;
    if (!this.saidSettled && this.played >= CALIBRATION && !d.levelsDown) d.settled = this.saidSettled = true;
    this.clearWindow();
    return d;
  }

  private clearWindow(): void {
    this.frames.length = 0;
    this.elapsed = this.cpu = 0;
  }

  private judge(lim: Limits): Decision {
    const span = this.elapsed;
    const cpu = this.cpu / this.frames.length;
    // One long frame is a hitch (a shader, garbage collection), not the usual pace.
    const f = this.frames.sort((a, b) => a - b).slice(0, -1);
    const mean = f.reduce((a, b) => a + b, 0) / f.length;
    const p10 = f[Math.floor(f.length * 0.1)], p90 = f[Math.floor(f.length * 0.9)];
    this.usual = mean;
    if (this.period > this.basePeriod && p10 < this.period * 0.8) this.period = this.basePeriod; // the cap is gone
    const late = f.filter((x) => x > this.period * 1.25).length / f.length;
    const cpuBound = cpu > mean * 0.75 || cpu > this.limit;
    const canScale = this.scale > lim.minScale + 1e-3 && !cpuBound;
    const steady = p90 <= p10 * 1.15 && mean <= SLOWEST_DISPLAY && cpu < mean * 0.6;

    if (this.probe) {
      const { mean: before, scale } = this.probe;
      this.probe = null;
      if (steady && mean > before * 0.93) {
        this.period = mean;
        return { scale };
      }
    }
    if (mean > this.limit) {
      this.calm = this.easy = 0;
      if (steady && !this.probed) {
        this.probed = true;
        this.probe = { mean, scale: this.scale };
        return { scale: lim.minScale };
      }
      this.slow++;
      const calibrating = this.played < CALIBRATION;
      const over = mean / this.limit;
      if (lim.canStepDown && this.sinceDown > (calibrating ? 3 : 8) && this.slow >= (calibrating ? 2 : 4) && (over > 1.6 || !canScale)) {
        return { levelsDown: over > 2.5 ? 2 : 1 };
      }
      return canScale ? { scale: this.lower(late > 0.5 ? 0.2 : 0.1, lim) } : {};
    }
    this.slow = 0;
    if (late > 0.12) {
      this.calm = this.easy = 0;
      return canScale ? { scale: this.lower(late > 0.5 ? 0.2 : 0.1, lim) } : {};
    }
    if (late >= 0.02) {
      this.easy = 0;
      return {};
    }
    const out: Decision = {};
    this.calm += span;
    if (this.scale < 1) {
      if (this.calm >= 3) {
        this.calm = 0;
        out.scale = Math.min(1, this.scale + 0.05);
      }
    } else if (this.period === this.basePeriod) {
      this.easy += span;
      if (this.easy >= 60 && !this.saidHeadroom) out.headroom = this.saidHeadroom = true;
    }
    return out;
  }

  private lower(by: number, lim: Limits): number {
    return Math.max(lim.minScale, this.scale - by);
  }
}
