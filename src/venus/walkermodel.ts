import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/** Sizes of a leg, m: hip, thigh, shin. */
export const COXA = 0.16, FEMUR = 0.86, TIBIA = 1.18;

const SKIN = 0x9d968a, LIMB = 0x877f74, TI = 0x6f6a63, DARK = 0x3a3632, PALE = 0xcfc6b4, GOLD = 0x7a5426, GLASS = 0x0c0a09, RED = 0x9c3416;

/** Colour and kind (1 metal, 2 paint) as the attributes of the stone material. */
export function painted(geo: THREE.BufferGeometry, color: number, kind: 1 | 2, m?: THREE.Matrix4): THREE.BufferGeometry {
  if (m) geo.applyMatrix4(m);
  const g = geo.index ? geo.toNonIndexed() : geo;
  g.deleteAttribute('uv');
  const n = g.getAttribute('position').count, c = new THREE.Color(color);
  const info = new Float32Array(n * 3), col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    info.set([1, 0.5, kind], i * 3);
    col.set([c.r, c.g, c.b], i * 3);
  }
  g.setAttribute('aInfo', new THREE.BufferAttribute(info, 3));
  g.setAttribute('aTint', new THREE.BufferAttribute(col, 3));
  return g;
}

const at = (x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) =>
  new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')).setPosition(x, y, z);

/** The hull in the pieces a hard fall may part it into, all in its own frame. */
export type HullParts = Record<'core' | 'cap' | 'cooler' | 'drill', THREE.BufferGeometry>;
export function hullParts(): HullParts {
  const lists = { core: [], cap: [], cooler: [], drill: [] } as Record<keyof HullParts, THREE.BufferGeometry[]>;
  let into: keyof HullParts = 'core';
  const add = (g: THREE.BufferGeometry, c: number, k: 1 | 2, m?: THREE.Matrix4) => lists[into].push(painted(g, c, k, m));
  const oval = new THREE.Matrix4().makeScale(1, 1, 1.18), lathe = (prof: number[][], n: number) => new THREE.LatheGeometry(new THREE.SplineCurve(prof.map(([x, y]) => new THREE.Vector2(x, y))).getPoints(n), 72);
  // Titanium pressure vessel: a sphere is the shape that bears 90 atmospheres.
  add(lathe([[0, -0.31], [0.16, -0.295], [0.3, -0.24], [0.4, -0.15], [0.445, -0.05], [0.45, 0.03], [0.43, 0.095], [0.405, 0.14]], 30), SKIN, 1, oval);
  // Under the cowl: its crown wrapped in foil, boxes of electronics, pipes and looms.
  add(lathe([[0.405, 0.14], [0.375, 0.158], [0.3, 0.21], [0.17, 0.252], [0, 0.262]], 18), GOLD, 1, oval);
  for (const [x, z, w, d, r] of [[0.17, 0.2, 0.13, 0.09, 0.4], [-0.16, 0.22, 0.09, 0.12, -0.3], [0.2, -0.02, 0.08, 0.14, 0.1], [-0.21, 0.02, 0.1, 0.1, 0.7]]) add(new THREE.BoxGeometry(w, 0.05, d), DARK, 1, at(x, 0.243 - 0.25 * (x * x + z * z), z, 0, r));
  for (let i = 0; i < 6; i++) {
    const a = i * 1.05 + 0.3, p = [0.36, 0.26, 0.15, 0.04].map((r, k) => new THREE.Vector3(Math.sin(a + 0.35 * k * (i % 2 ? 1 : -1)) * r, 0.268 - 0.85 * r * r + 0.004 * (i % 3), Math.cos(a + 0.35 * k * (i % 2 ? 1 : -1)) * r * 1.16));
    add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(p), 20, i % 2 ? 0.007 : 0.011, 7), i % 3 ? DARK : RED, 2);
  }
  // Belt that carries the legs, with bolts.
  add(new THREE.TorusGeometry(0.465, 0.042, 14, 80), TI, 1, at(0, 0.0, 0, Math.PI / 2).multiply(new THREE.Matrix4().makeScale(1, 1.17, 1)));
  for (let i = 0; i < 40; i++) {
    const a = (i / 40) * Math.PI * 2;
    add(new THREE.CylinderGeometry(0.009, 0.009, 0.016, 6), DARK, 1, at(Math.sin(a) * 0.462, 0.045, Math.cos(a) * 0.545));
  }
  into = 'cooler';
  // Heat exchanger of the cooling machine on the back: fins in the wind.
  add(new THREE.BoxGeometry(0.3, 0.24, 0.34), TI, 1, at(0, 0.2, -0.28));
  for (let i = 0; i < 17; i++) add(new THREE.BoxGeometry(0.42 - 0.012 * Math.abs(i - 8), 0.17, 0.006), DARK, 1, at(0, 0.36, -0.5 + i * 0.024));
  add(new THREE.CylinderGeometry(0.022, 0.022, 0.4, 14), GOLD, 1, at(-0.17, 0.42, -0.31, Math.PI / 2));
  add(new THREE.CylinderGeometry(0.022, 0.022, 0.4, 14), GOLD, 1, at(0.17, 0.42, -0.31, Math.PI / 2));
  into = 'core';
  // Eyes: a cluster of quartz windows of different size in front, as a spider's.
  for (const [x, y, r] of [[0.075, 0.135, 0.05], [-0.075, 0.135, 0.05], [0.19, 0.12, 0.03], [-0.19, 0.12, 0.03], [0.135, 0.205, 0.022], [-0.135, 0.205, 0.022]]) {
    const z = 0.5 - Math.abs(x) * 0.32 - (y - 0.1) * 0.75, ry = x * 1.4;
    add(new THREE.CylinderGeometry(r * 1.3, r * 1.4, 0.09, 28), TI, 1, at(x, y, z, Math.PI / 2 - 0.12, ry));
    add(new THREE.SphereGeometry(r, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), GLASS, 1, at(x + Math.sin(ry) * 0.045, y + 0.004, z + 0.042, Math.PI / 2 - 0.12, ry));
  }
  into = 'drill';
  // Drill and sampler under the nose, antenna on top.
  add(new THREE.CylinderGeometry(0.035, 0.035, 0.26, 18), TI, 1, at(0, -0.22, 0.42, 0.25));
  add(new THREE.ConeGeometry(0.022, 0.1, 12), DARK, 1, at(0, -0.39, 0.375, Math.PI + 0.25));
  into = 'cap';
  // The cowl: a thin shell that keeps the heat out.
  add(lathe([[0.412, 0.148], [0.41, 0.15], [0.365, 0.205], [0.31, 0.25], [0.17, 0.31], [0, 0.325]], 26), SKIN, 1, oval);
  add(new THREE.CylinderGeometry(0.03, 0.045, 0.07, 18), TI, 1, at(0, 0.35, 0.06));
  const helix = new THREE.CatmullRomCurve3(Array.from({ length: 61 }, (_, i) => new THREE.Vector3(Math.cos(i * 0.6) * 0.045, 0.39 + i * 0.0042, 0.06 + Math.sin(i * 0.6) * 0.045)));
  add(new THREE.TubeGeometry(helix, 240, 0.0035, 6), GOLD, 1);
  add(new THREE.CylinderGeometry(0.006, 0.006, 0.27, 8), PALE, 2, at(0, 0.51, 0.06));
  // Marking stripe.
  add(new THREE.TorusGeometry(0.418, 0.006, 8, 72), RED, 2, at(0, 0.145, 0, Math.PI / 2).multiply(new THREE.Matrix4().makeScale(1, 1.18, 1)));
  return { core: mergeGeometries(lists.core), cap: mergeGeometries(lists.cap), cooler: mergeGeometries(lists.cooler), drill: mergeGeometries(lists.drill) };
}

export function coxaGeometry(): THREE.BufferGeometry {
  return mergeGeometries([
    painted(new THREE.CylinderGeometry(0.062, 0.062, 0.13, 24), TI, 1, at(0, 0, 0, Math.PI / 2)),
    painted(new THREE.CylinderGeometry(0.045, 0.05, COXA, 20), DARK, 1, at(0, COXA / 2, 0)),
    painted(new THREE.CylinderGeometry(0.066, 0.066, 0.12, 26), TI, 1, at(0, COXA, 0, 0, 0, Math.PI / 2)),
  ]);
}

/** Hollow-looking tapered limb with a drive housing at its joint and a sinew rod. */
export function boneGeometry(len: number, r0: number, r1: number): THREE.BufferGeometry {
  return mergeGeometries([
    painted(new THREE.CylinderGeometry(r1, r0, len * 0.86, 20), LIMB, 1, at(0, len * 0.5, 0)),
    painted(new THREE.CylinderGeometry(r0 * 1.16, r0 * 1.16, 0.035, 22), TI, 1, at(0, len * 0.12, 0)),
    painted(new THREE.CylinderGeometry(r1 * 1.2, r1 * 1.2, 0.035, 22), TI, 1, at(0, len * 0.88, 0)),
    painted(new THREE.CylinderGeometry(0.011, 0.011, len * 0.7, 10), DARK, 1, at(0, len * 0.5, -r0 - 0.018)),
    painted(new THREE.CylinderGeometry(0.02, 0.02, len * 0.3, 12), GOLD, 1, at(0, len * 0.32, -r0 - 0.018)),
    painted(new THREE.CylinderGeometry(0.057, 0.057, 0.115, 26), TI, 1, at(0, len, 0, 0, 0, Math.PI / 2)),
    painted(new THREE.CylinderGeometry(0.026, 0.026, 0.125, 6), DARK, 1, at(0, len, 0, 0, 0, Math.PI / 2)),
  ]);
}

export function tibiaGeometry(): THREE.BufferGeometry {
  const parts = [boneGeometry(TIBIA * 0.8, 0.043, 0.026)];
  // Ankle spring, ball and a ribbed pad; three claws for the slabs.
  parts.push(
    painted(new THREE.CylinderGeometry(0.02, 0.022, TIBIA * 0.2, 14), DARK, 1, at(0, TIBIA * 0.9, 0)),
    painted(new THREE.SphereGeometry(0.036, 20, 14), TI, 1, at(0, TIBIA, 0)),
    painted(new THREE.CylinderGeometry(0.085, 0.045, 0.035, 26), TI, 1, at(0, TIBIA + 0.025, 0)),
  );
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + 0.5;
    parts.push(painted(new THREE.ConeGeometry(0.012, 0.07, 8), DARK, 1, at(Math.sin(a) * 0.082, TIBIA + 0.035, Math.cos(a) * 0.082, 0.7, a)));
  }
  return mergeGeometries(parts);
}
