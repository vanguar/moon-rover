import { noise2, smooth } from '../venus/noise';
import { flood, SEA } from './plan';
import { shared } from './shaders';

/**
 * One storm, told by one clock. The largest drops fall at some 1.6 m/s (Lorenz 1993), so rain that leaves a cloud
 * kilometres up takes about an hour to arrive: its lower edge can be watched coming down. That a storm stands here at
 * this hour, how fast the river answers and how deep it gets are invented.
 */
/** Minutes of the story: rain lets go of the cloud at 0, reaches the ground at RAIN. */
export const RAIN = 36;
/** Metres a second the head of the flood runs. */
const HEAD = 3.1;

export class Weather {
  clock = 0;
  /** 0..1 */
  rain = 0;
  wet = 0;
  /** Sky clears again (the last scene). */
  clearing = 0;
  wind = { x: 0, z: 0, gust: 0 };
  /** Seconds since the river was let go, below 0: not yet. */
  river = -1;
  private time = 0;

  reset(): void {
    this.clock = this.rain = this.wet = this.clearing = 0;
    this.river = -1;
    this.show();
  }
  /** The flood sets out from the upper edge of the map. */
  release(): void {
    if (this.river < 0) this.river = 0;
  }

  /** pace: minutes of the story per second. */
  update(dt: number, pace: number): void {
    this.time += dt;
    this.clock += dt * pace;
    this.rain += (smooth(RAIN - 1, RAIN + 8, this.clock) * (1 - this.clearing) - this.rain) * (1 - Math.exp(-dt * 0.8));
    // (Methane dries again within minutes only here, for the walk to go round.)
    this.wet = Math.max(0, Math.min(1, this.wet + (dt * this.rain) / 55 - (dt * this.clearing) / 160));
    if (this.river >= 0) this.river += dt;
    // Air 4 times as dense as ours: calm most of the time, the storm breathes out along the river.
    const g = smooth(0.35, 0.8, 0.6 * noise2(this.time / 9, 3, 871) + 0.4 * noise2(this.time / 3.1, 5, 872)), storm = smooth(18, 46, this.clock) * (1 - this.clearing), v = 0.25 + 0.3 * g + storm * (0.7 + 1.5 * g);
    this.wind = { x: 0.22 * v, z: 0.97 * v, gust: Math.min(1, (0.25 + 0.75 * storm) * (0.3 + 0.7 * g)) };
    const w = shared.uWind.value;
    w.set(this.wind.x, this.wind.z, w.z + this.wind.x * 0.8 * dt, w.w + this.wind.z * 0.8 * dt);
    this.show();
  }

  private show(): void {
    const cover = (0.13 + 0.87 * smooth(4, 46, this.clock)) * (1 - 0.93 * this.clearing);
    shared.uStorm.value.set(cover, 0.27 * Math.max(0, 1 - this.clock / RAIN), this.rain, this.wet);
    if (SEA) return void shared.uFlood.value.set(flood.front, flood.depth);
    const t = this.river, fall = smooth(0.5, 1, this.clearing);
    flood.front = t < 0 ? -400 : -262 + HEAD * t;
    flood.depth = t < 0 ? 0 : (0.75 + 1.65 * smooth(20, 150, t)) * (1 - 0.35 * fall);
    shared.uFlood.value.set(flood.front, flood.depth);
  }
}
