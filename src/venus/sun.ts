import * as THREE from 'three';
import { shared } from './shaders';
import { smooth } from './noise';

/**
 * Day and night. The Sun itself is never seen: 1 % of its light comes through the clouds, from all sides, orange.
 * A day on Venus, noon to noon, takes 117 of ours; here two hours, or nobody would ever see an evening (a liberty).
 * It grows dark slowly and evenly: the deep gas goes on glowing long after sunset, and redder, for the red light
 * comes farthest through it. No stars, no Moon.
 */
export const PERIOD = 7200;
/** Share of the cycle between sunrise and sunset: the night passes faster. */
const LIT = 0.65;
const START = 0.16;
const DUSK = [0.46, 0.27, 0.13], NIGHT = [0.020, 0.0115, 0.0065];
const NAMES: Record<string, number> = { day: START, evening: 0.615, dusk: 0.655, night: 0.82, dawn: 0.995 };

export const sun = {
  /** Place in the cycle: 0 sunrise, LIT sunset, 1 sunrise again. */
  phase: NAMES[new URLSearchParams(location.search).get('time') ?? ''] ?? START,
  /** Daylight on the open ground, 1 at noon. */
  level: 1,
};
const ONE = [1, 1, 1];
/** noon: the light of the landing (for the scanner's picture), whatever the hour. */
export function shineOn(dt: number, noon: boolean): void {
  sun.phase = (sun.phase + dt / PERIOD) % 1;
  const p = noon ? START : sun.phase, a = p < LIT ? (Math.PI * p) / LIT : Math.PI * (1 + (p - LIT) / (1 - LIT)), h = Math.sin(a);
  const day = smooth(0.02, 0.62, h), late = smooth(-0.45, 0.08, h), u = shared.uDay.value as THREE.Vector4;
  const c = [0, 1, 2].map((k) => NIGHT[k] + (DUSK[k] - NIGHT[k]) * late ** 1.5 + (ONE[k] - DUSK[k]) * day);
  // (w: how much brighter the sky is on the Sun's side; most of all when it stands low.)
  u.set(c[0], c[1], c[2], 0.16 + 0.44 * late * (1 - day));
  sun.level = c[0];
  // From one side of the sky to the other; high up it has no side.
  const x = Math.cos(a), k = Math.max(-1, Math.min(1, 1.38 * x));
  shared.uSunAz.value.set(0.8 * k + 0.05, -0.6 * k + 0.07);
}
