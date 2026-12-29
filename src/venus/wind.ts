import { noise2 } from './noise';
import { shared } from './shaders';

/**
 * Wind at the ground: 0.3-1 m/s, always from the same side, in slow gusts (Venera 13 and 14 heard 0.35-0.57 m/s,
 * Ksanfomaliti et al. 1982; Venera 9 and 10 measured mostly less than 0.5). In gas of 65 kg/m3 that is enough to roll
 * and carry sand: in a wind tunnel with such gas ripples 8-27 cm long grew at 0.6-1.5 m/s (Greeley et al. 1984).
 * One source for everything that shows it: streams of sand, dust, wires, sound.
 */
const [DX, DZ] = [0.86, 0.51];
export const wind = {
  /** m/s, a metre above the ground. */
  speed: 0.4,
  /** 0 calm .. 1 the strongest gust. */
  gust: 0.2,
  /** Its velocity where dust hangs. */
  vx: 0.2,
  vz: 0.1,
  time: 0,
  /** Open ground 1, deep in a passage 0. */
  open: 1,
  /** (For the checks: a gust held at this strength.) */
  held: null as number | null,
};
/** open: how far the walker stands in the open, 0..1. */
export function blow(dt: number, open: number): void {
  wind.time += dt;
  wind.open += (open - wind.open) * (1 - Math.exp(-dt * 0.8));
  const t = wind.time, g = 0.62 * noise2(t / 11, 3, 1201) + 0.38 * noise2(t / 3.7, 5, 1202);
  wind.gust = wind.held ?? Math.min(1, Math.max(0, (g - 0.28) / 0.46));
  wind.speed = 0.3 + 0.7 * wind.gust;
  wind.vx = 0.55 * wind.speed * DX;
  wind.vz = 0.55 * wind.speed * DZ;
  const u = shared.uWind.value;
  // (The sand goes slower than the gas; it covers its way without a jump when the wind changes.)
  u.set(DX, DZ, wind.gust, u.w + 0.6 * wind.speed * dt);
}
