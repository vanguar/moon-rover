import * as THREE from 'three';

type Spot = { x: number; z: number };

/** The ramps of the Luna 21 stage point this way (+z of its frame). */
export const STAGE_YAW = 2.3;
/** Lunokhod 2 stands with its front toward the morning Sun, a little aside of it. */
export const RELIC_YAW = 1.17;
/** The foot of the ramps, from the middle of the stage. */
const RAMP_FOOT = 4.82;

/** The way Lunokhod 2 went: down the ramp facing away, then a wide turn round on to the Sun. */
export function relicPath(stage: Spot, rover: Spot): THREE.CubicBezierCurve3 {
  const s = Math.sin(STAGE_YAW), c = Math.cos(STAGE_YAW), x0 = stage.x - s * RAMP_FOOT, z0 = stage.z - c * RAMP_FOOT;
  const span = Math.hypot(rover.x - x0, rover.z - z0);
  return new THREE.CubicBezierCurve3(
    new THREE.Vector3(x0, 0, z0), new THREE.Vector3(x0 - s * span * 0.85, 0, z0 - c * span * 0.85),
    new THREE.Vector3(rover.x - Math.sin(RELIC_YAW) * span * 0.75, 0, rover.z - Math.cos(RELIC_YAW) * span * 0.75), new THREE.Vector3(rover.x, 0, rover.z),
  );
}

/** Where no stones may lie: under the stage, its ramps, the rover and along its wheels. */
export function relicClear(stage: Spot, rover: Spot): { x: number; z: number; r: number }[] {
  const out = [{ ...stage, r: 2.4 }, { ...rover, r: 1.5 }], path = relicPath(stage, rover), n = Math.ceil(path.getLength() / 0.9);
  for (const t of [2.6, 3.3, 4, 4.7]) for (const k of [1, -1]) out.push({ x: stage.x + Math.sin(STAGE_YAW) * t * k, z: stage.z + Math.cos(STAGE_YAW) * t * k, r: 1.05 });
  for (let i = 0; i <= n; i++) {
    const p = path.getPointAt(i / n), d = path.getTangentAt(i / n);
    for (const k of [0.8, -0.8]) out.push({ x: p.x + d.z * k, z: p.z - d.x * k, r: 0.5 });
  }
  return out;
}
