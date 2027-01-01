import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { bakeByMaterial, Kit, V } from './kit';
import { lmMaterial } from './lmMaterials';
import { pipe, ribbon, sovietMaterials, turned } from './soviet';

/** Height of the deck the rover stood on, half the distance between the ramps, where they hang. */
export const DECK_Y = 1.72, RAMP_X = 0.8, RAMP_Z = 1.22;

/**
 * The landing stage of Luna 17 and Luna 21 (KT; its twin under Luna 16 stands in Kaluga): four
 * spherical tanks joined by cylinders in a square, the engine in the middle, four legs with
 * honeycomb shock struts, and two pairs of ramps let down fore and aft, so that the rover could
 * leave by whichever was clear. Origin on the ground under the middle, ramps along z.
 * `ground`: height of the soil at a place of the stage's own frame, relative to the origin.
 */
export function buildLuna21(ground: (x: number, z: number) => number): { root: THREE.Group; ramps: { a: THREE.Vector3; b: THREE.Vector3 }[]; pads: THREE.Vector3[] } {
  const root = new THREE.Group(), k = new Kit(root), S = sovietMaterials(), E = S.enamel, Q = lmMaterial('quilt');
  const C = 0.8, Y = 1.03, R = 0.45;

  // ---- Tanks, their weld seams and clamps, the cylinders between them.
  for (const sx of [1, -1])
    for (const sz of [1, -1]) {
      k.add(new THREE.SphereGeometry(R, 40, 28), Q, sx * C, Y, sz * C);
      k.add(new THREE.TorusGeometry(R + 0.002, 0.008, 6, 44), E, sx * C, Y, sz * C).rotation.x = Math.PI / 2;
      turned(k, V(sx * C, Y + R - 0.03, sz * C), V(sx * C, 9, sz * C), [[0.13, 0], [0.13, 0.04], [0.1, 0.045], [0.1, 0.06], [0, 0.06]], E, root, 20);
      for (let i = 0; i < 8; i++) k.add(new THREE.CylinderGeometry(0.008, 0.008, 0.02, 6), S.alu, sx * C + Math.cos(i * 0.785) * 0.115, Y + R + 0.018, sz * C + Math.sin(i * 0.785) * 0.115);
    }
  for (const s of [1, -1]) {
    const seam: [number, number][] = [[0.3, 0], [0.4, 0.03], [0.4, 0.16], [0.412, 0.165], [0.412, 0.19], [0.4, 0.195], [0.4, 0.7], [0.412, 0.705], [0.412, 0.73], [0.4, 0.735], [0.4, 0.87], [0.3, 0.9]];
    turned(k, V(-0.45, Y, s * C), V(1, Y, s * C), seam, Q, root, 36);
    turned(k, V(s * C, Y, -0.45), V(s * C, Y, 1), seam, Q, root, 36);
  }

  // ---- The engine: chamber, the main bell and two small ones of the soft touchdown, its plumbing.
  turned(k, V(0, 1.25, 0), V(0, 0, 0), [[0, 0], [0.3, 0], [0.32, 0.1], [0.32, 0.38], [0.16, 0.46], [0.1, 0.5]], S.alu, root, 30);
  turned(k, V(0, 0.79, 0), V(0, 0, 0), [[0.07, 0], [0.06, 0.04], [0.1, 0.12], [0.16, 0.24], [0.205, 0.38]], S.nozzle, root, 32);
  for (const s of [1, -1]) {
    turned(k, V(s * 0.36, 0.84, 0.1 * s), V(s * 0.36, 0, 0.1 * s), [[0.05, 0], [0.05, 0.08], [0.03, 0.1], [0.05, 0.16], [0.085, 0.27]], S.nozzle, root, 20);
    pipe(k, [V(s * 0.36, 0.86, 0.1 * s), V(s * 0.3, 1.0, 0.16 * s), V(s * 0.12, 0.95, 0.3 * s), V(0, 0.82, 0.16 * s)], 0.016, S.bright);
  }
  k.box(0.9, 0.05, 0.9, S.steel, 0, 0.9, 0);
  // Pressure bottles, polished titanium, in pairs on the sides.
  for (const s of [1, -1])
    for (const z of [-0.21, 0.23]) {
      const p = V(s * 1.33, Y + (z > 0 ? 0.2 : 0.05), z);
      k.add(new THREE.SphereGeometry(0.19, 28, 18), S.bright, p.x, p.y, p.z);
      k.add(new THREE.TorusGeometry(0.19, 0.0075, 8, 44), S.alu, p.x, p.y, p.z).rotation.y = 0.3;
      turned(k, V(p.x, p.y + 0.18, p.z), V(p.x, 9, p.z), [[0.03, 0], [0.03, 0.03], [0.016, 0.034], [0.016, 0.07], [0, 0.07]], S.alu, root, 10);
      k.tube(V(p.x - s * 0.1, p.y - 0.12, p.z), V(s * 1.05, Y - 0.28, p.z * 0.9), 0.012, S.alu);
      k.tube(V(p.x, p.y - 0.15, p.z), V(s * 1.05, Y - 0.1, p.z * 2.2), 0.012, S.alu);
      pipe(k, [V(p.x, p.y + 0.25, p.z), V(p.x - s * 0.06, p.y + 0.34, p.z * 0.7), V(s * 1.05, Y + 0.42, p.z * 0.5), V(s * 0.72, Y + 0.45, 0.05), V(s * 0.5, Y + 0.3, 0)], 0.008, S.bright, root, 26);
    }

  // ---- Boxes of the control system with their rows of plugs, harness and pipes on the tanks.
  for (const s of [1, -1]) {
    k.box(0.3, 0.3, 0.14, S.alu, s * 0.22, Y + 0.02, s * 1.27);
    k.box(0.32, 0.02, 0.16, E, s * 0.22, Y + 0.18, s * 1.27);
    for (const dx of [-0.11, 0.11]) k.tube(V(s * 0.22 + dx, Y - 0.1, s * 1.22), V(s * 0.22 + dx, Y - 0.24, s * 1.12), 0.011, S.alu);
    for (const [row, y] of [[0, Y + 0.26], [1, Y - 0.24]]) {
      k.box(0.4, 0.075, 0.04, E, -s * 0.24, y, s * (row ? 1.14 : 1.13));
      for (let i = 0; i < 6; i++) turned(k, V(-s * 0.24 + (i - 2.5) * 0.062, y, s * 1.15), V(-s * 0.24 + (i - 2.5) * 0.062, y, s * 9), [[0.024, 0], [0.024, 0.02], [0.019, 0.022], [0.019, 0.05], [0, 0.05]], S.black, root, 10);
    }
    for (let i = 0; i < 5; i++) {
      const x = -s * (0.1 + i * 0.07);
      pipe(k, [V(x, Y + 0.24, s * 1.2), V(x + s * 0.03, Y + 0.12, s * 1.25), V(x - s * 0.02 * i, Y - 0.05, s * 1.225), V(x, Y - 0.22, s * 1.2)], 0.007, S.cable, root, 18, 5);
    }
    // Control nozzles on bent pipes under the tanks.
    for (const x of [-0.95, 0.9]) {
      const z = s * 1.22;
      pipe(k, [V(x * 0.6, 0.66, s * 0.9), V(x * 0.8, 0.54, s * 1.02), V(x, 0.56, z), V(x, 0.5, z)], 0.017, S.bright, root, 24, 8);
      turned(k, V(x, 0.51, z), V(x, -9, z), [[0.028, 0], [0.028, 0.04], [0.02, 0.05], [0.045, 0.13]], S.nozzle, root, 16);
    }
  }
  // Landing radar: a shallow dish and its box under one side.
  k.box(0.26, 0.1, 0.2, S.black, 1.16, 0.62, 0.35).rotation.z = 0.5;
  turned(k, V(1.3, 0.56, 0.4), V(1.55, 0.2, 0.5), [[0, 0], [0.06, 0.004], [0.2, 0.03], [0.24, 0.05], [0.235, 0.054], [0.19, 0.036], [0, 0.01]], S.alu, root, 32);

  // ---- Legs: a shock strut in two stages down from the tank, two struts from under it, the pad.
  const pads: THREE.Vector3[] = [];
  for (const sx of [1, -1])
    for (const sz of [1, -1]) {
      const px = sx * 1.52, pz = sz * 1.52, g = Math.max(...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => ground(px + Math.cos(i * 0.785) * 0.25, pz + Math.sin(i * 0.785) * 0.25)), ground(px, pz)) - 0.008, top = V(sx * 1.06, Y + 0.32, sz * 1.06), foot = V(px, g + 0.11, pz);
      pads.push(V(px, g, pz));
      const mid = top.clone().lerp(foot, 0.5), dir = foot.clone().sub(top).normalize(), len = top.distanceTo(foot);
      turned(k, top, foot, [[0, -0.05], [0.04, -0.05], [0.055, 0], [0.055, len * 0.5], [0.062, len * 0.5 + 0.005], [0.062, len * 0.5 + 0.05], [0.04, len * 0.5 + 0.055], [0.04, len]], S.bright, root, 20);
      pipe(k, [top.clone().add(V(0, -0.06, sz * 0.055)), mid.clone().add(V(0, 0, sz * 0.062))], 0.006, S.cable);
      k.tube(top, V(sx * 0.98, Y + 0.3, sz * 0.9), 0.022, E);
      k.tube(top, V(sx * 0.9, Y + 0.3, sz * 0.98), 0.022, E);
      for (const [x, z] of [[0.42, 1.08], [1.08, 0.42]]) k.tube(V(sx * x, 0.66, sz * z), foot.clone().addScaledVector(dir, -0.12), 0.034, S.bright, root, 12);
      turned(k, foot.clone().addScaledVector(dir, -0.16), foot, [[0.05, 0], [0.075, 0.03], [0.075, 0.1], [0.05, 0.15], [0, 0.15]], S.alu, root, 16);
      // A dished plate with a turned-up rim, open holes round its middle.
      turned(k, V(px, g, pz), V(px, 9, pz), [[0.06, 0.02], [0.2, 0.012], [0.25, 0.03], [0.27, 0.05], [0.277, 0.048], [0.256, 0.02], [0.2, 0.0], [0.06, 0.0]], S.alu, root, 36);
      turned(k, V(px, g + 0.01, pz), V(px, 9, pz), [[0.09, 0], [0.08, 0.04], [0.045, 0.1], [0, 0.11]], S.alu, root, 18);
      for (let i = 0; i < 6; i++) k.add(new THREE.CircleGeometry(0.032, 14).rotateX(-Math.PI / 2), S.inside, px + Math.cos(i * 1.047) * 0.155, g + 0.0185, pz + Math.sin(i * 1.047) * 0.155);
    }

  // ---- The deck: box beams on posts, cross bracing, the plated runways of the wheels, hold-downs.
  for (const s of [1, -1]) {
    k.box(0.07, 0.09, 2 * RAMP_Z, E, s * 0.62, DECK_Y - 0.07, 0);
    k.box(0.06, 0.07, 2 * RAMP_Z, S.alu, s * 0.98, DECK_Y - 0.06, 0);
    k.box(2.02, 0.08, 0.06, E, 0, DECK_Y - 0.07, s * 1.0);
    k.box(2.02, 0.06, 0.05, S.alu, 0, DECK_Y - 0.06, s * 0.36);
    for (const x of [-C, C]) {
      for (const d of [-0.16, 0.16]) k.tube(V(x + d, Y + 0.34, s * (C - 0.1)), V(x - d * 0.4, DECK_Y - 0.1, s * 0.98), 0.02, S.alu);
    }
    k.tube(V(s * 0.6, DECK_Y - 0.08, 0.98), V(-s * 0.6, DECK_Y - 0.08, 0.38), 0.014, S.alu);
    k.tube(V(s * 0.6, DECK_Y - 0.08, -0.98), V(-s * 0.6, DECK_Y - 0.08, -0.38), 0.014, S.alu);
    k.add(ribbon([V(s * RAMP_X, DECK_Y, -RAMP_Z), V(s * RAMP_X, DECK_Y, RAMP_Z)], 0.27, () => V(0, -1, 0), 0.13), S.ramp);
    // The bolts that held the rover, cut by their charges.
    for (const z of [-0.5, 0.5]) {
      turned(k, V(s * 0.5, DECK_Y - 0.03, z), V(s * 0.5, 9, z), [[0.05, 0], [0.05, 0.05], [0.03, 0.06], [0.03, 0.12], [0.022, 0.125], [0, 0.12]], S.steel, root, 14);
    }
  }
  for (const [a, b, c, d] of [[-0.5, 0.3, 0.1, 0.9], [0.45, -0.35, -0.2, -0.9], [0.55, 0.2, 0.2, -0.2]])
    pipe(k, [V(a, DECK_Y - 0.12, b), V((a + c) / 2, DECK_Y - 0.2, (b + d) / 2), V(c, DECK_Y - 0.1, d), V(c * 0.3, DECK_Y - 0.3, d * 0.7)], 0.012, S.cable, root, 24);

  // ---- Ramps: channels of two hinged lengths with ridges for the lugs to grip, stayed by thin rods.
  const ramps: { a: THREE.Vector3; b: THREE.Vector3 }[] = [], ridges: THREE.BufferGeometry[] = [];
  for (const sz of [1, -1])
    for (const sx of [1, -1]) {
      const x = sx * RAMP_X, z1 = sz * (RAMP_Z + 3.5), a = V(x, DECK_Y, sz * RAMP_Z), b = V(x, ground(x, z1) + 0.012, z1);
      ramps.push({ a, b });
      const d = b.clone().sub(a), len = d.length();
      d.normalize();
      const n = V(0, 1, 0).addScaledVector(d, -d.y).normalize(), side = V(1, 0, 0), p = (t: number, lift = 0, off = 0) => a.clone().addScaledVector(d, t).addScaledVector(n, lift).addScaledVector(side, off);
      const half = len * 0.5;
      for (const [t0, t1, w, lift] of [[0.02, half + 0.05, 0.27, 0.0], [half - 0.05, len, 0.25, 0.012]]) {
        k.add(ribbon([p(t0, lift), p(t1, lift)], w, () => n.clone().negate(), 0.13), S.ramp);
        for (const o of [1, -1]) {
          const y = (t: number) => p(t, lift + 0.005, (o * w) / 2);
          k.add(ribbon([y(t0), y(t1)], 0.05, () => side, 9), S.grey);
          k.add(ribbon([p(t0, lift - 0.02, (o * (w - 0.025)) / 2), p(t1, lift - 0.02, (o * (w - 0.025)) / 2)], 0.025, () => n, 9), S.grey);
        }
        for (let t = t0 + 0.07; t < t1 - 0.03; t += 0.13) {
          const q = p(t, lift + 0.006), m = new THREE.Matrix4().makeBasis(side, n, side.clone().cross(n)).setPosition(q);
          ridges.push(new THREE.BoxGeometry(w - 0.02, 0.012, 0.012).applyMatrix4(m));
        }
      }
      // Hinge pins at the deck and in the middle; the stay from the deck beam.
      k.tube(p(0, -0.01, -0.16), p(0, -0.01, 0.16), 0.018, S.steel);
      k.tube(p(half, -0.02, -0.15), p(half, -0.02, 0.15), 0.014, S.steel);
      for (const o of [1, -1]) k.tube(V(x + o * 0.12, DECK_Y - 0.55, sz * 1.02), p(half * 0.8, -0.03, o * 0.11), 0.011, S.alu);
    }
  k.add(mergeGeometries(ridges)!, S.grey);

  bakeByMaterial(root, new Set());
  return { root, ramps, pads };
}
