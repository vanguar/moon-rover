import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { noise2, rng } from './noise';
import { stoneMaterial } from './shaders';
import { chip, type Block } from './stones';
import { painted } from './walkermodel';

/**
 * What is left of the lost probe and of its way down. All invented: no such probe is known.
 * (Real fabric would hardly outlast decades at 460 C; a glass cloth, perhaps.)
 */
const STEEL = 0x8d867b, WHITE = 0xb9b0a0, SOOT = 0x2b2521, CLOTH = 0xa58d6c;
const at = (x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) =>
  new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')).setPosition(x, y, z);
type Height = (x: number, z: number) => number;
const mesh = (list: THREE.BufferGeometry[], layer: number) => {
  const m = new THREE.Mesh(mergeGeometries(list), stoneMaterial());
  m.layers.set(layer);
  return m;
};
/** Both faces of a sheet (not indexed). */
function sheet(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry[] {
  if (!geo.getAttribute('normal')) geo.computeVertexNormals();
  const a = painted(geo, color, 2), b = a.clone();
  for (const name of ['position', 'normal']) {
    const q = b.getAttribute(name).array as Float32Array;
    for (let i = 0; i < q.length; i += 9) for (let k = 0; k < 3; k++) [q[i + k], q[i + 3 + k]] = [q[i + 3 + k], q[i + k]];
    if (name === 'normal') for (let i = 0; i < q.length; i++) q[i] = -q[i];
  }
  return [a, b];
}

/** A scrap of the parachute: wrinkled, its edge torn, lying over the ground at x, z. */
export function scrap(h: Height, x: number, z: number, turn: number): THREE.Object3D {
  const NX = 72, NZ = 48, W = 3.3, D = 2.2, pos: number[] = [], idx: number[] = [], out: boolean[] = [], c = Math.cos(turn), s = Math.sin(turn);
  for (let j = 0; j <= NZ; j++)
    for (let i = 0; i <= NX; i++) {
      const u = i / NX - 0.5, v = j / NZ - 0.5, edge = 0.5 - Math.hypot(u * 1.02, v * 1.06) + 0.24 * (noise2(u * 5 + 9, v * 5, 71) - 0.5) + 0.1 * (noise2(u * 19, v * 19 + 5, 72) - 0.5);
      // Gathered into folds that run together at one corner, where the lines were.
      const lx = u * W * (0.72 + 0.4 * (u + 0.5)), lz = v * D * (0.45 + 0.75 * (u + 0.5)), ray = Math.atan2(v, u + 0.72);
      const fold = Math.abs(noise2(ray * 9, u * 2.2, 73) - 0.5) * 2, fine = noise2(ray * 27, u * 5, 74);
      const X = x + lx * c + lz * s, Z = z - lx * s + lz * c;
      out.push(edge < 0.03);
      pos.push(X, h(X, Z) + 0.012 + (0.2 * (1 - fold) ** 3 + 0.045 * fine) * Math.min(1, Math.max(0, edge) * 7) * (1.15 - u), Z);
    }
  const tri = (...q: number[]) => { if (!q.some((k) => out[k])) idx.push(...q); };
  for (let j = 0; j < NZ; j++)
    for (let i = 0; i < NX; i++) {
      const a = j * (NX + 1) + i, b = a + NX + 1;
      tri(a, b, a + 1);
      tri(a + 1, b, b + 1);
    }
  const cloth = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  cloth.setIndex(idx);
  const list = sheet(cloth, CLOTH);
  // The lines, slack on the ground.
  const r = rng(3, 5, 771), kx = x - 1.1 * c, kz = z + 1.1 * s;
  for (let k = 0; k < 6; k++) {
    const l = 1 + 1.6 * r(), pts: THREE.Vector3[] = [];
    let px = kx, pz = kz, b = turn + Math.PI + (r() - 0.5) * 1.5;
    for (let q = 0; q < 9; q++) {
      pts.push(new THREE.Vector3(px, h(px, pz) + 0.015, pz));
      b += (r() - 0.5) * 0.9;
      px += (Math.cos(b) * l) / 8;
      pz -= (Math.sin(b) * l) / 8;
    }
    list.push(painted(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 40, 0.007, 5), 0x6d5c47, 2));
  }
  return mesh(list, 0);
}

/** The cover of the instrument bay: a dished lid, scorched, on its edge in the soil. */
export function lid(h: Height, x: number, z: number): THREE.Object3D {
  const dish = new THREE.SphereGeometry(0.62, 56, 14, 0, Math.PI * 2, 0, 0.78), p = dish.getAttribute('position');
  for (let i = 0; i < p.count; i++) p.setY(i, p.getY(i) - 0.44 - 0.09 * Math.max(0, 1 - Math.hypot(p.getX(i) - 0.2, p.getZ(i) - 0.13) / 0.2)); // (a dent)
  dish.computeVertexNormals();
  const all = [...sheet(dish, WHITE), painted(new THREE.TorusGeometry(0.437, 0.018, 10, 72), STEEL, 1, at(0, 0, 0, Math.PI / 2))];
  for (let k = 0; k < 9; k++) {
    const a = k * 0.698;
    if (k !== 4) all.push(painted(new THREE.CylinderGeometry(0.014, 0.014, 0.05, 8), SOOT, 1, at(Math.cos(a) * 0.437, 0.01, Math.sin(a) * 0.437)));
  }
  const m = mesh(all, 0);
  m.position.set(x, h(x, z) + 0.17, z);
  m.rotation.set(0.62, 0.8, 0.2);
  return m;
}

/** Many broken stones of a few shapes. */
function broken(per: THREE.Matrix4[][], seed: number, detail: number): THREE.Group {
  const g = new THREE.Group();
  per.forEach((l, k) => {
    if (!l.length) return;
    const m = new THREE.InstancedMesh(chip(seed + k, detail, 0.78, true), stoneMaterial(), l.length);
    l.forEach((e, i) => m.setMatrixAt(i, e));
    m.computeBoundingSphere();
    g.add(m);
  });
  return g;
}

/** Clods and splinters thrown up on both sides of the track the probe was dragged along. */
export function furrow(h: Height, line: [number, number][]): THREE.Object3D {
  const r = rng(8, 1, 772), V = 6, per: THREE.Matrix4[][] = Array.from({ length: V }, () => []), q = new THREE.Quaternion();
  for (let k = 0; k < line.length - 1; k++) {
    const [ax, az] = line[k], [bx, bz] = line[k + 1], l = Math.hypot(bx - ax, bz - az), nx = -(bz - az) / l, nz = (bx - ax) / l;
    for (let n = 0; n < l * 34; n++) {
      const t = r(), px = ax + (bx - ax) * t, pz = az + (bz - az) * t, wob = 0.7 * (noise2(px / 1.7, pz / 1.7, 773) - 0.5), gone = noise2(px / 1.1, pz / 1.1, 774);
      if (gone < 0.34) continue; // (in places the wind has levelled it)
      const side = r() < 0.55 ? 1 : -1, off = side * (0.34 + 0.13 * r() + 0.5 * r() ** 5) + wob, x = px + nx * off, z = pz + nz * off, s = 0.018 + 0.1 * r() ** 3.2 * (gone + 0.3);
      q.setFromEuler(new THREE.Euler(r() * 6, r() * 6, r() * 6));
      per[Math.floor(r() * V)].push(new THREE.Matrix4().compose(new THREE.Vector3(x, h(x, z) + s * 0.12, z), q, new THREE.Vector3(s, s, s)));
    }
  }
  return broken(per, 8300, 1);
}

/** A heap of broken roof; `free` metres in its middle stay clear. Returns what the feet may stand on, too. */
export function rubble(h: Height, x: number, z: number, wide: number, count: number, big: number, seed: number, free = 0): { mesh: THREE.Object3D; blocks: Block[] } {
  const r = rng(seed, 2, 775), V = 6, per: THREE.Matrix4[][] = Array.from({ length: V }, () => []), blocks: Block[] = [], q = new THREE.Quaternion();
  for (let n = 0; n < count; n++) {
    const a = r() * 6.283, d = wide * Math.sqrt(r()) * (0.75 + 0.5 * noise2(Math.cos(a) * 2 + 5, Math.sin(a) * 2, 776)), s = Math.max(0.03, big * (n < 7 ? 0.65 + 0.4 * r() : 0.07 + 0.6 * r() ** 3)), X = x + Math.cos(a) * d, Z = z + Math.sin(a) * d;
    if (d < free + s) continue;
    const y = h(X, Z) + s * 0.16 + big * 0.42 * Math.max(0, 1 - d / wide) * r();
    q.setFromEuler(new THREE.Euler((r() - 0.5) * 1.3, r() * 6.3, (r() - 0.5) * 1.3));
    per[n % V].push(new THREE.Matrix4().compose(new THREE.Vector3(X, y, Z), q, new THREE.Vector3(s, s * (0.55 + 0.5 * r()), s)));
    if (s > 0.12) blocks.push({ x: X, y, z: Z, s: s * 0.72 });
  }
  return { mesh: broken(per, 8400 + seed * 10, 2), blocks };
}

/** The probe itself, thrown on its side; `core` is the block with its memory. */
export function probe(): { group: THREE.Group; core: THREE.Object3D; lamp: THREE.Mesh } {
  const group = new THREE.Group(), body = new THREE.SphereGeometry(0.44, 72, 48), p = body.getAttribute('position'), v = new THREE.Vector3(), o = new THREE.Vector3();
  // Two dents where it struck.
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    for (const [x, y, z, R, deep] of [[0.7, 0.45, 0.55, 0.3, 0.075], [-0.5, 0.75, -0.4, 0.22, 0.045]]) {
      const d = v.distanceTo(o.set(x, y, z).normalize().multiplyScalar(0.44));
      if (d < R) v.multiplyScalar(1 - (deep / 0.44) * (0.5 + 0.5 * Math.cos((Math.PI * d) / R)));
    }
    p.setXYZ(i, v.x, v.y, v.z);
  }
  body.computeVertexNormals();
  const l = [painted(body, WHITE, 2), painted(new THREE.TorusGeometry(0.45, 0.02, 10, 80), STEEL, 1, at(0, 0, 0, Math.PI / 2))];
  for (let k = 0; k < 18; k++) l.push(painted(new THREE.CylinderGeometry(0.012, 0.012, 0.065, 8), SOOT, 1, at(Math.cos(k * 0.349) * 0.462, 0, Math.sin(k * 0.349) * 0.462)));
  const rod = (a: THREE.Vector3, b: THREE.Vector3, r: number) => {
    const d = b.clone().sub(a), turn = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.clone().normalize());
    l.push(painted(new THREE.CylinderGeometry(r, r, d.length(), 9), STEEL, 1, new THREE.Matrix4().compose(a.clone().add(b).multiplyScalar(0.5), turn, new THREE.Vector3(1, 1, 1))));
  };
  // The landing ring, bent and broken open, on what struts are left.
  const ring = new THREE.TorusGeometry(0.5, 0.05, 14, 90, 5.1), rp = ring.getAttribute('position');
  for (let i = 0; i < rp.count; i++) rp.setZ(i, rp.getZ(i) + 0.07 * Math.sin(Math.atan2(rp.getY(i), rp.getX(i)) * 2));
  ring.computeVertexNormals();
  l.push(painted(ring, STEEL, 1, at(0, -0.62, 0, Math.PI / 2)));
  for (const a of [0.3, 1.2, 2.3, 3.2, 4.2]) rod(new THREE.Vector3(Math.cos(a) * 0.38, -0.2, Math.sin(a) * 0.38), new THREE.Vector3(Math.cos(a + 0.2) * 0.49, -0.6, Math.sin(a + 0.2) * 0.49), 0.014);
  // The mast with its spiral antenna still stands, leaning.
  l.push(painted(new THREE.CylinderGeometry(0.2, 0.26, 0.2, 40), WHITE, 2, at(0, 0.47, 0)));
  rod(new THREE.Vector3(0, 0.5, 0), new THREE.Vector3(0.09, 1.02, 0.03), 0.028);
  const helix = Array.from({ length: 61 }, (_, i) => new THREE.Vector3(0.05 + i * 0.0011 + Math.cos(i * 0.63) * 0.085, 0.62 + i * 0.0068, 0.02 + Math.sin(i * 0.63) * 0.085));
  l.push(painted(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(helix), 320, 0.0055, 6), 0xa8794a, 1));
  // The bay whose lid is gone: dark inside, the block sits in it.
  l.push(painted(new THREE.CylinderGeometry(0.15, 0.15, 0.03, 40), SOOT, 2, at(0, 0.02, 0.44, Math.PI / 2)), painted(new THREE.TorusGeometry(0.155, 0.014, 8, 48), STEEL, 1, at(0, 0.02, 0.452)));
  const core = mesh([painted(new THREE.CylinderGeometry(0.075, 0.075, 0.12, 28), 0xb06a2a, 1, at(0, 0.02, 0.47, Math.PI / 2)), painted(new THREE.TorusGeometry(0.05, 0.008, 8, 28), STEEL, 1, at(0, 0.02, 0.535))], 1);
  const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.02, 14, 10), new THREE.MeshBasicMaterial({ color: 0 }));
  lamp.position.set(0.12, 0.6, 0.17);
  lamp.layers.set(1);
  group.add(mesh(l, 1), core, lamp);
  return { group, core, lamp };
}
