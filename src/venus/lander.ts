import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { stoneMaterial } from './shaders';
import type { Ground } from './ground';
import { painted } from './walkermodel';

/**
 * Venera 13 on the surface, simplified: toothed landing ring, struts, pressure sphere,
 * aerobrake disc, helical antenna mast, colour test strip and the dropped camera cover.
 * Proportions by eye from photographs of the lander; not a measured model.
 */
export function buildLander(g: Ground): THREE.Group {
  const root = new THREE.Group();
  const mat = stoneMaterial();
  const y0 = g.height(0, 0);
  // What stands on the soil shades it through the stones' height map; the rest hangs above it.
  const low: THREE.BufferGeometry[] = [], high: THREE.BufferGeometry[] = [];
  const add = (geo: THREE.BufferGeometry, color: number, kind: 1 | 2, m?: THREE.Matrix4) => {
    const p = painted(geo, color, kind, m);
    p.computeBoundingBox();
    (p.boundingBox!.max.y < 0.3 ? low : high).push(p);
  };
  const at = (x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) =>
    new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')).setPosition(x, y, z);
  const rod = (a: THREE.Vector3, b: THREE.Vector3, r: number, color: number) => {
    const d = b.clone().sub(a);
    const turn = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.clone().normalize());
    add(new THREE.CylinderGeometry(r, r, d.length(), 10), color, 1, new THREE.Matrix4().compose(a.clone().add(b).multiplyScalar(0.5), turn, new THREE.Vector3(1, 1, 1)));
  };
  const STEEL = 0x9c958a, WHITE = 0xd8d2c6;
  // Crushable ring, a little sunk in the soil.
  add(new THREE.TorusGeometry(0.62, 0.085, 18, 96), STEEL, 1, at(0, 0.05, 0, Math.PI / 2));
  add(new THREE.CylinderGeometry(0.715, 0.715, 0.018, 96, 1, true), STEEL, 1, at(0, 0.11, 0));
  const tooth = new THREE.Shape([new THREE.Vector2(-0.024, 0), new THREE.Vector2(0.024, 0), new THREE.Vector2(0, 0.075)]);
  const N = 84;
  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI * 2;
    add(new THREE.ExtrudeGeometry(tooth, { depth: 0.003, bevelEnabled: false }), 0xc9c0b0, 1, at(Math.sin(a) * 0.71, 0.112, Math.cos(a) * 0.71, 0.95, a, 0));
  }
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2, b = a + (i % 2 ? 0.22 : -0.22);
    rod(new THREE.Vector3(Math.sin(a) * 0.6, 0.1, Math.cos(a) * 0.6), new THREE.Vector3(Math.sin(b) * 0.4, 0.62, Math.cos(b) * 0.4), 0.014, STEEL);
  }
  add(new THREE.SphereGeometry(0.46, 64, 40), WHITE, 2, at(0, 0.86, 0));
  add(new THREE.TorusGeometry(0.465, 0.016, 10, 72), STEEL, 1, at(0, 0.86, 0, Math.PI / 2));
  // Aerobrake disc with its rolled edge, and the mast.
  add(new THREE.CylinderGeometry(1.03, 1.03, 0.012, 96), 0xb5ada0, 1, at(0, 1.4, 0));
  add(new THREE.TorusGeometry(1.03, 0.02, 10, 128), STEEL, 1, at(0, 1.4, 0, Math.PI / 2));
  add(new THREE.CylinderGeometry(0.33, 0.4, 0.26, 48), WHITE, 2, at(0, 1.28, 0));
  add(new THREE.CylinderGeometry(0.4, 0.4, 0.42, 48), WHITE, 2, at(0, 1.62, 0));
  add(new THREE.CylinderGeometry(0.045, 0.06, 0.5, 20), WHITE, 2, at(0, 2.05, 0));
  const helix = new THREE.CatmullRomCurve3(Array.from({ length: 81 }, (_, i) => new THREE.Vector3(Math.cos(i * 0.6) * 0.1, 1.84 + i * 0.0056, Math.sin(i * 0.6) * 0.1)));
  add(new THREE.TubeGeometry(helix, 400, 0.005, 6), STEEL, 1);
  // Camera drums on two sides, windows at ~0.9 m.
  for (const s of [1, -1]) {
    add(new THREE.CylinderGeometry(0.075, 0.075, 0.3, 28), STEEL, 1, at(0, 0.95, s * 0.47, s * 0.7));
    add(new THREE.CylinderGeometry(0.05, 0.05, 0.02, 24), 0x120d0a, 2, at(0, 0.9, s * 0.57, s * 1.45));
  }
  // The cover blown off the camera: half a drum lying on its side.
  const capY = g.height(-0.12, 1.24) - y0;
  add(new THREE.CylinderGeometry(0.095, 0.095, 0.11, 40, 1, true, 0, Math.PI * 1.15), 0xe2dccd, 1, at(-0.12, capY + 0.055, 1.24, 0.1, 0.6, 0.08));
  add(new THREE.CircleGeometry(0.095, 40, 0, Math.PI), 0xe2dccd, 1, at(-0.12, capY + 0.02, 1.24, -Math.PI / 2, 0.2, 0.05));
  // Colour strip hinged down to the soil: grey steps, red, white.
  const from = new THREE.Vector3(0.44, 0.17, 0.62), to = new THREE.Vector3(0.78, g.height(0.78, 1.12) - y0 + 0.03, 1.12);
  const dir = to.clone().sub(from), len = dir.length();
  const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(to, from, new THREE.Vector3(0, 1, 0)));
  [0xd9d4c8, 0x8d867a, 0xe0dbd0, 0xb4401e, 0xe0dbd0, 0x8d867a].forEach((c, i) => {
    const m = new THREE.Matrix4().compose(from.clone().addScaledVector(dir, (i + 0.5) / 6), q, new THREE.Vector3(1, 1, 1));
    add(new THREE.BoxGeometry(0.075, 0.014, len / 6), c, 2, m);
  });
  [low, high].forEach((list, layer) => {
    const mesh = new THREE.Mesh(mergeGeometries(list), mat);
    mesh.position.y = y0;
    mesh.layers.set(layer);
    root.add(mesh);
  });
  return root;
}
