import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { rng } from '../venus/noise';
import { solidMaterial } from './shaders';

type RGB = [number, number, number];
type Mat = [rough: number, metal: number, kind: number];
const UP = new THREE.Vector3(0, 1, 0);
const at = (x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')).setPosition(x, y, z);

/** Colour and surface of a part as attributes, ready to be merged with others. */
function painted(geo: THREE.BufferGeometry, col: RGB, mat: Mat, m?: THREE.Matrix4): THREE.BufferGeometry {
  if (m) geo.applyMatrix4(m);
  const g = geo.index ? geo.toNonIndexed() : geo, n = g.getAttribute('position').count;
  g.deleteAttribute('uv');
  const c = new Float32Array(n * 3), k = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    c.set(col, i * 3);
    k.set(mat, i * 3);
  }
  g.setAttribute('aCol', new THREE.BufferAttribute(c, 3));
  g.setAttribute('aMat', new THREE.BufferAttribute(k, 3));
  return g;
}
const WHITE: RGB = [0.62, 0.58, 0.50], FOIL: RGB = [0.78, 0.50, 0.17], STEEL: RGB = [0.52, 0.50, 0.47], DARK: RGB = [0.055, 0.052, 0.05], GLASS: RGB = [0.012, 0.012, 0.016], ORANGE: RGB = [0.62, 0.20, 0.04];
const PAINT: Mat = [0.55, 0, 0], METAL: Mat = [0.34, 1, 0], MATTE: Mat = [0.85, 0, 0], CRINKLED: Mat = [0.30, 1, 0], SHINY: Mat = [0.06, 0, 0];

class Parts {
  readonly list: THREE.BufferGeometry[] = [];
  add(g: THREE.BufferGeometry, c: RGB, k: Mat, m?: THREE.Matrix4): void {
    this.list.push(painted(g, c, k, m));
  }
  rod(a: [number, number, number], b: [number, number, number], r: number, c: RGB, k: Mat, r2 = r): void {
    const p = new THREE.Vector3(...a), q = new THREE.Vector3(...b), d = q.clone().sub(p);
    this.add(new THREE.CylinderGeometry(r2, r, d.length(), r > 0.01 ? 20 : 10), c, k, new THREE.Matrix4().compose(p.add(q).multiplyScalar(0.5), new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()), new THREE.Vector3(1, 1, 1)));
  }
  /** All in one piece, with shared corners: a third of the work for the card. */
  whole(): THREE.BufferGeometry {
    return mergeVertices(mergeGeometries(this.list), 1e-5);
  }
  mesh(mat = solidMaterial()): THREE.Mesh {
    return new THREE.Mesh(this.whole(), mat);
  }
}
const lathe = (prof: [number, number][], n = 48, steps = 26) => new THREE.LatheGeometry(new THREE.SplineCurve(prof.map(([x, y]) => new THREE.Vector2(x, y))).getPoints(steps), n);
/** Foil never lies smooth. */
function crumple(g: THREE.BufferGeometry, by: number, seed: number): THREE.BufferGeometry {
  const p = g.getAttribute('position'), r = rng(seed, 3, 851), w = Array.from({ length: 7 }, () => [(r() - 0.5) * 60, (r() - 0.5) * 60, (r() - 0.5) * 60, r() * 6]);
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    let s = 0;
    for (const [a, b, c, d] of w) s += Math.abs(Math.sin((a * x + b * y + c * z) * 0.5 + d)) - 0.64;
    const k = 1 + by * s;
    p.setXYZ(i, x * k, y * k, z * k);
  }
  g.computeVertexNormals();
  return g;
}

/** Hips of the six legs in the hull's frame, front to back, left and right in turn; +z is forward. */
export const HIPS = [0.46, 0.46, 0, 0, -0.46, -0.46].map((z, i) => new THREE.Vector3((i % 2 ? -1 : 1) * 0.36, -0.08, z));
export const FEMUR = 0.92, TIBIA = 1.12, PAD = 0.27;
const SHOULDER = new THREE.Vector3(0.24, 0.30, 0.12);
const GRAPHITE: RGB = [0.115, 0.112, 0.108], CHROME: RGB = [0.80, 0.79, 0.77], COPPER: RGB = [0.62, 0.30, 0.15], AMBER: RGB = [0.95, 0.88, 0.70];
const SATIN: Mat = [0.46, 0.5, 0], POLISHED: Mat = [0.12, 1, 0], LIT: Mat = [0.1, 0, 0];

/** The hull's body of revolution: radius at a place along it; a little flattened from above. */
const PROFILE = new THREE.SplineCurve([[0, -0.74], [0.16, -0.70], [0.29, -0.52], [0.345, -0.2], [0.35, 0.12], [0.31, 0.42], [0.20, 0.62], [0, 0.69]].map(([x, y]) => new THREE.Vector2(x, y))).getPoints(160);
const FLAT = 0.86;
function girth(z: number): number {
  const i = PROFILE.findIndex((q) => q.y >= z), a = PROFILE[Math.max(0, i - 1)], b = PROFILE[Math.max(0, i)];
  return a.x + ((b.x - a.x) * (z - a.y)) / Math.max(1e-6, b.y - a.y);
}
/** A plate over the hull with turned-down edges and round corners: z from..to, angle from the top from..to, how far it stands off. */
function plate(z0: number, z1: number, a0: number, a1: number, off: number, round = 0.045): THREE.BufferGeometry {
  const U = 14, V = 11, pos: number[] = [], idx: number[] = [], W = U + 3, wide = girth((z0 + z1) / 2) * Math.abs(a1 - a0), long = z1 - z0;
  for (let i = -1; i <= U + 1; i++)
    for (let j = -1; j <= V + 1; j++) {
      let u = Math.min(1, Math.max(0, i / U)), v = Math.min(1, Math.max(0, j / V));
      const rim = i < 0 || j < 0 || i > U || j > V, x = (Math.abs(u - 0.5) * 2 * long) / 2, y = (Math.abs(v - 0.5) * 2 * wide) / 2;
      // The square's corners are drawn in onto an arc.
      const cx = long / 2 - round, cy = wide / 2 - round;
      if (x > cx && y > cy) {
        const dx = x - cx, dy = y - cy, k = Math.max(dx, dy) / Math.hypot(dx, dy);
        u = 0.5 + (Math.sign(u - 0.5) * (cx + dx * k)) / long;
        v = 0.5 + (Math.sign(v - 0.5) * (cy + dy * k)) / wide;
      }
      const z = z0 + long * u, a = a0 + (a1 - a0) * v, near = Math.min(1, Math.min(long / 2 - Math.abs(u - 0.5) * long, wide / 2 - Math.abs(v - 0.5) * wide) / 0.012), r = girth(z) + (rim ? -0.004 : off * (0.72 + 0.28 * Math.sqrt(Math.max(0, near))));
      pos.push(Math.sin(a) * r, Math.cos(a) * r * FLAT, z);
    }
  const H = V + 3;
  for (let i = 0; i < W - 1; i++)
    for (let j = 0; j < H - 1; j++) {
      const q = i * H + j;
      if (a1 > a0) idx.push(q, q + H, q + 1, q + 1, q + H, q + H + 1);
      else idx.push(q, q + 1, q + H, q + 1, q + H + 1, q + H);
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
/** A place on the hull and the way out of it there. */
function skin(z: number, a: number, off = 0): THREE.Matrix4 {
  const r = girth(z) + off, slope = (girth(z + 0.01) - girth(z - 0.01)) / 0.02, n = new THREE.Vector3(Math.sin(a), Math.cos(a) / FLAT, -slope).normalize();
  return new THREE.Matrix4().compose(new THREE.Vector3(Math.sin(a) * r, Math.cos(a) * r * FLAT, z), new THREE.Quaternion().setFromUnitVectors(UP, n), new THREE.Vector3(1, 1, 1));
}
const bolt = (r = 0.006) => new THREE.CylinderGeometry(r * 0.86, r, r * 0.8, 6);
const box = (x: number, y: number, z: number, b = 0.006) => new RoundedBoxGeometry(x, y, z, b < 0.01 ? 1 : 2, b);
/** A disc with bolts round it, its axis along y. */
function flange(p: Parts, m: THREE.Matrix4, r: number, h: number, n: number, c: RGB, k: Mat): void {
  p.add(lathe([[r, 0], [r, h * 0.45], [r * 0.94, h * 0.85], [r * 0.80, h], [0, h]], 22, 7), c, k, m);
  for (let i = 0; i < n; i++) p.add(bolt(r * 0.085), CHROME, METAL, m.clone().multiply(at(Math.sin((i / n) * 6.2832) * r * 0.72, h, Math.cos((i / n) * 6.2832) * r * 0.72)));
}

/** The "water strider": plates over an insulated hull, head with cameras, a warm generator behind. All of it invented. */
export function hull(): THREE.Mesh {
  const p = new Parts(), turn = at(0, 0, 0, Math.PI / 2);
  p.add(crumple(lathe([[0, -0.74], [0.16, -0.70], [0.29, -0.52], [0.345, -0.2], [0.35, 0.12], [0.31, 0.42], [0.20, 0.62], [0, 0.69]], 72, 46), 0.0028, 1), FOIL, CRINKLED, new THREE.Matrix4().makeScale(1, FLAT, 1).multiply(turn));
  // Plates of painted composite over the back, darker ones on the flanks, seams between them, a bolt in every corner.
  const rows: [number, number][] = [[-0.555, -0.245], [-0.225, 0.075], [0.095, 0.345], [0.365, 0.575]];
  rows.forEach(([a, b], k) => {
    for (const s of [-1, 1]) {
      p.add(plate(a, b, s * 0.03, s * 0.86, 0.016), WHITE, PAINT);
      p.add(plate(a + 0.012, b - 0.012, s * 0.90, s * 1.38, 0.011), GRAPHITE, SATIN);
      for (const [z, w] of [[a + 0.028, 0.115], [b - 0.028, 0.115], [a + 0.028, 0.79], [b - 0.028, 0.79]]) p.add(bolt(0.0055), CHROME, METAL, skin(z, s * w, 0.017));
      if (k === 1 || k === 2) for (let i = 0; i < 5; i++) p.add(box(0.072, 0.006, 0.010, 0.002), DARK, MATTE, skin((a + b) / 2 + (i - 2) * 0.022, s * 1.14, 0.0135).multiply(at(0, 0, 0, 0.35)));
    }
  });
  // A stripe and hatches, so that one sees which way it faces.
  for (const s of [-1, 1]) {
    p.add(plate(0.395, 0.545, s * 0.40, s * 0.56, 0.0185, 0.01), ORANGE, PAINT);
    p.add(plate(-0.50, -0.30, s * 0.30, s * 0.62, 0.0205, 0.03), [0.54, 0.51, 0.45], PAINT);
    p.add(box(0.05, 0.008, 0.012, 0.003), STEEL, METAL, skin(-0.33, s * 0.46, 0.026));
  }
  for (const z of [-0.60, 0.61]) p.add(new THREE.TorusGeometry(1, 0.05, 10, 72), STEEL, METAL, at(0, 0, z).multiply(new THREE.Matrix4().makeScale(girth(z) + 0.004, (girth(z) + 0.004) * FLAT, 0.30)));
  // Keel: a skid with ribs, instruments that look down.
  p.add(box(0.15, 0.035, 0.80, 0.014), GRAPHITE, SATIN, at(0, -0.312, -0.02));
  for (let i = 0; i < 7; i++) p.add(box(0.19, 0.022, 0.018, 0.004), STEEL, METAL, at(0, -0.302, -0.36 + i * 0.115));
  p.add(new THREE.CylinderGeometry(0.036, 0.042, 0.05, 26), DARK, MATTE, at(0, -0.345, 0.27));
  p.add(new THREE.SphereGeometry(0.029, 20, 12), GLASS, SHINY, at(0, -0.358, 0.27));
  // Hips: a motor on a bracket that is bolted to the hull, with its cable.
  HIPS.forEach((h) => {
    const s = Math.sign(h.x);
    p.add(box(0.11, 0.10, 0.155, 0.018), GRAPHITE, SATIN, at(h.x - s * 0.065, h.y + 0.015, h.z));
    p.add(new THREE.CylinderGeometry(0.066, 0.066, 0.125, 34), STEEL, SATIN, at(h.x, h.y, h.z));
    for (let i = 0; i < 4; i++) p.add(new THREE.TorusGeometry(0.067, 0.0035, 6, 34), DARK, MATTE, at(h.x, h.y - 0.036 + i * 0.024, h.z, Math.PI / 2));
    flange(p, at(h.x, h.y + 0.062, h.z), 0.060, 0.016, 6, CHROME, [0.28, 1, 0]);
    p.add(new THREE.SphereGeometry(0.060, 26, 16), DARK, MATTE, at(h.x, h.y - 0.060, h.z));
    const c = new THREE.CatmullRomCurve3([[h.x + s * 0.01, h.y + 0.07, h.z + 0.035], [h.x + s * 0.005, h.y + 0.135, h.z + 0.05], [h.x - s * 0.055, h.y + 0.15, h.z + 0.055], [h.x - s * 0.10, h.y + 0.10, h.z + 0.05]].map(([x, y, z]) => new THREE.Vector3(x, y, z)));
    p.add(new THREE.TubeGeometry(c, 20, 0.0085, 8), DARK, MATTE);
  });
  // Neck and head: two eyes in hoods with a ring of glass, a third small one between them, lamps, whiskers that feel the wind.
  p.add(new THREE.CylinderGeometry(0.075, 0.115, 0.13, 30), GRAPHITE, SATIN, at(0, 0.085, 0.645, 1.05));
  p.add(box(0.33, 0.135, 0.155, 0.05), WHITE, PAINT, at(0, 0.165, 0.725));
  p.add(box(0.255, 0.092, 0.03, 0.014), GRAPHITE, SATIN, at(0, 0.165, 0.798));
  for (const s of [-1, 1]) {
    const e = at(s * 0.082, 0.168, 0.80, Math.PI / 2);
    p.add(lathe([[0.034, 0.012], [0.043, 0.014], [0.050, 0.030], [0.052, 0.052], [0.046, 0.054], [0.041, 0.034]], 34, 26), DARK, SATIN, e);
    p.add(new THREE.TorusGeometry(0.0445, 0.0042, 10, 40), CHROME, POLISHED, at(s * 0.082, 0.168, 0.846));
    p.add(new THREE.SphereGeometry(0.043, 30, 14, 0, 6.2832, 0, 1.2), GLASS, SHINY, e.clone().multiply(at(0, -0.008, 0)));
    p.add(new THREE.TorusGeometry(0.021, 0.0022, 8, 30), [0.09, 0.05, 0.10], SHINY, at(s * 0.082, 0.168, 0.8345));
    p.add(box(0.098, 0.008, 0.055, 0.003), WHITE, PAINT, at(s * 0.082, 0.228, 0.825, -0.12));
    // Lamp: reflector, bulb, rim.
    p.add(lathe([[0.014, -0.022], [0.032, 0.004], [0.037, 0.038], [0.034, 0.038], [0.026, 0.012], [0.012, 0]], 26, 22), CHROME, POLISHED, at(s * 0.195, 0.125, 0.745, Math.PI / 2));
    p.add(new THREE.SphereGeometry(0.0145, 16, 10), AMBER, LIT, at(s * 0.195, 0.125, 0.757));
    p.rod([s * 0.150, 0.13, 0.72], [s * 0.195, 0.125, 0.735], 0.013, GRAPHITE, SATIN);
    p.rod([s * 0.13, 0.235, 0.70], [s * 0.205, 0.41, 0.80], 0.0035, DARK, MATTE, 0.0012);
    p.add(new THREE.SphereGeometry(0.0065, 10, 8), CHROME, POLISHED, at(s * 0.205, 0.41, 0.80));
    // Shoulders of the wings.
    p.add(new THREE.CylinderGeometry(0.042, 0.055, 0.10, 28), GRAPHITE, SATIN, at(s * SHOULDER.x, SHOULDER.y - 0.055, SHOULDER.z));
    flange(p, at(s * SHOULDER.x, SHOULDER.y - 0.005, SHOULDER.z), 0.046, 0.018, 5, STEEL, METAL);
    p.rod([s * 0.20, 0.235, 0.02], [s * SHOULDER.x, SHOULDER.y - 0.02, SHOULDER.z - 0.02], 0.012, CHROME, POLISHED, 0.009);
  }
  p.add(new THREE.CylinderGeometry(0.014, 0.016, 0.018, 18), DARK, MATTE, at(0, 0.183, 0.816, Math.PI / 2));
  p.add(new THREE.SphereGeometry(0.0115, 14, 10), GLASS, SHINY, at(0, 0.183, 0.822));
  p.add(new THREE.SphereGeometry(0.006, 10, 8), [1, 0.32, 0.08], [0.4, 0, 3], at(0, 0.150, 0.815));
  // Mast with a small camera and a wind gauge.
  p.add(new THREE.CylinderGeometry(0.018, 0.026, 0.05, 16), GRAPHITE, SATIN, at(0.10, 0.262, 0.40));
  p.rod([0.10, 0.27, 0.40], [0.155, 0.62, 0.37], 0.0095, WHITE, PAINT, 0.0065);
  p.add(box(0.072, 0.048, 0.058, 0.010), WHITE, PAINT, at(0.157, 0.640, 0.370));
  p.add(new THREE.CylinderGeometry(0.0155, 0.0155, 0.022, 20), DARK, MATTE, at(0.157, 0.640, 0.405, Math.PI / 2));
  p.add(new THREE.SphereGeometry(0.0125, 14, 10), GLASS, SHINY, at(0.157, 0.640, 0.412));
  p.rod([0.157, 0.66, 0.36], [0.160, 0.735, 0.355], 0.0035, STEEL, METAL);
  for (let i = 0; i < 3; i++) {
    const a = i * 2.094 + 0.4;
    p.rod([0.160, 0.735, 0.355], [0.160 + 0.036 * Math.sin(a), 0.735, 0.355 + 0.036 * Math.cos(a)], 0.0022, STEEL, METAL);
    p.add(new THREE.SphereGeometry(0.0105, 14, 8, 0, 6.2832, 0, 1.57), DARK, MATTE, at(0.160 + 0.040 * Math.sin(a), 0.735, 0.355 + 0.040 * Math.cos(a), Math.PI / 2, a));
  }
  // Dish to the orbiter on a two-axis mount: ribbed back, feed on three struts.
  const dish = at(-0.05, 0.425, -0.22, -0.35, 0.3), put = (x: number, y: number, z: number): [number, number, number] => new THREE.Vector3(x, y, z).applyMatrix4(dish).toArray() as [number, number, number];
  p.add(new THREE.CylinderGeometry(0.034, 0.046, 0.055, 26), GRAPHITE, SATIN, at(-0.05, 0.315, -0.20));
  p.add(box(0.052, 0.085, 0.040, 0.010), STEEL, SATIN, at(-0.05, 0.375, -0.205));
  p.add(lathe([[0.1935, 0.082], [0.1935, 0.0875], [0.19, 0.085], [0.16, 0.05], [0.09, 0.012], [0, 0]], 64, 26), WHITE, PAINT, dish);
  p.add(lathe([[0, -0.008], [0.088, 0.004], [0.159, 0.043], [0.1935, 0.082]], 64, 20), GRAPHITE, SATIN, dish);
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * 6.2832;
    p.rod(put(Math.sin(a) * 0.03, -0.010, Math.cos(a) * 0.03), put(Math.sin(a) * 0.178, 0.062, Math.cos(a) * 0.178), 0.0042, GRAPHITE, SATIN);
    if (i % 3 === 0 && i < 9) p.rod(put(Math.sin(a) * 0.115, 0.024, Math.cos(a) * 0.115), put(0, 0.142, 0), 0.0026, CHROME, METAL);
  }
  p.add(new THREE.CylinderGeometry(0.013, 0.020, 0.032, 18), DARK, SATIN, dish.clone().multiply(at(0, 0.145, 0)));
  // The generator: a drum with eight broad fins in a cage, held off the hull; a ring glows faintly when it feeds the drives. (Kind 3: lit by itself.)
  const drum = at(0, 0.05, -0.95, Math.PI / 2 - 0.12);
  p.add(lathe([[0, -0.205], [0.085, -0.203], [0.108, -0.188], [0.112, -0.15], [0.112, 0.15], [0.108, 0.188], [0.085, 0.203], [0, 0.205]], 40, 26), [0.33, 0.32, 0.30], [0.55, 0.7, 0], drum);
  p.add(new THREE.CylinderGeometry(0.114, 0.114, 0.018, 44), [1, 0.4, 0.1], [0.7, 0, 3], drum.clone().multiply(at(0, 0.168, 0)));
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + 0.39, m = drum.clone().multiply(at(0, 0, 0, 0, a));
    p.add(box(0.0075, 0.335, 0.092, 0.003), [0.20, 0.195, 0.185], [0.6, 0.5, 0], m.clone().multiply(at(0, -0.01, 0.155)));
    p.add(box(0.030, 0.335, 0.007, 0.003), [0.20, 0.195, 0.185], [0.6, 0.5, 0], m.clone().multiply(at(0, -0.01, 0.200)));
    p.add(bolt(0.006), CHROME, METAL, m.clone().multiply(at(0, 0.204, 0.062)));
    if (i % 2) p.rod(new THREE.Vector3(0, 0.17, 0.10).applyMatrix4(m).toArray() as [number, number, number], new THREE.Vector3(0, 0.345, 0.13).applyMatrix4(m).toArray() as [number, number, number], 0.0085, CHROME, METAL);
  }
  p.add(new THREE.CylinderGeometry(0.030, 0.040, 0.03, 22), COPPER, METAL, drum.clone().multiply(at(0, -0.215, 0)));
  // Looms along the flank, held by clips, and a pipe of warm nitrogen from the generator.
  for (const s of [-1, 1]) {
    const way = (dy: number, r: number, c: RGB, k: Mat) => {
      const q = new THREE.CatmullRomCurve3([0.55, 0.30, 0.05, -0.20, -0.44, -0.62].map((z) => new THREE.Vector3().setFromMatrixPosition(skin(z, s * (1.43 + dy), 0.012 + r))).concat(new THREE.Vector3(s * 0.07, 0.03, -0.77)));
      p.add(new THREE.TubeGeometry(q, 48, r, 7), c, k);
    };
    way(0, 0.0095, DARK, MATTE);
    way(0.075, 0.0065, DARK, MATTE);
    way(0.15, 0.0085, COPPER, [0.3, 1, 0]);
    for (const z of [0.48, 0.24, -0.23, -0.52]) p.add(box(0.066, 0.012, 0.014, 0.003), STEEL, METAL, skin(z, s * 1.505, 0.022).multiply(at(0, 0, 0, 0, Math.PI / 2)));
  }
  return p.mesh();
}

/** One leg's parts, each along +y from its joint. */
export function limbs(): { femur: THREE.BufferGeometry; tibia: THREE.BufferGeometry; pad: THREE.BufferGeometry } {
  const f = new Parts(), t = new Parts(), d = new Parts();
  // Thigh: a tapering shell between two joints, a ram beside it, hoses along it.
  f.add(lathe([[0.030, 0.03], [0.047, 0.07], [0.052, 0.16], [0.047, 0.42], [0.038, 0.72], [0.033, FEMUR - 0.07]], 24, 14), WHITE, PAINT);
  for (const [y, r] of [[0.175, 0.0535], [0.70, 0.0405]]) f.add(new THREE.CylinderGeometry(r, r, 0.022, 28), GRAPHITE, SATIN, at(0, y, 0));
  f.add(new THREE.CylinderGeometry(0.0495, 0.0508, 0.05, 28), ORANGE, PAINT, at(0, 0.235, 0));
  f.add(new THREE.CylinderGeometry(0.057, 0.057, 0.10, 30), GRAPHITE, SATIN, at(0, 0.02, 0, 0, 0, Math.PI / 2));
  for (const s of [-1, 1]) flange(f, at(s * 0.050, 0.02, 0, 0, 0, -s * Math.PI / 2), 0.049, 0.012, 6, STEEL, METAL);
  f.rod([0, 0.13, -0.066], [0, 0.47, -0.060], 0.0185, GRAPHITE, SATIN);
  f.rod([0, 0.47, -0.060], [0, 0.76, -0.052], 0.0095, CHROME, POLISHED);
  f.add(new THREE.CylinderGeometry(0.0215, 0.0215, 0.022, 20), STEEL, METAL, at(0, 0.468, -0.060));
  f.add(box(0.030, 0.034, 0.050, 0.006), STEEL, SATIN, at(0, 0.125, -0.055));
  f.add(box(0.026, 0.030, 0.042, 0.006), STEEL, SATIN, at(0, 0.765, -0.042));
  const hose = (p: Parts, pts: number[][], r: number) => p.add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts.map(([x, y, z]) => new THREE.Vector3(x, y, z))), 40, r, 8), DARK, MATTE);
  hose(f, [[0.035, 0.04, 0.045], [0.030, 0.14, 0.060], [0.020, 0.40, 0.052], [0.015, 0.68, 0.045], [0.020, 0.85, 0.050], [0.024, FEMUR + 0.01, 0.045]], 0.0068);
  hose(f, [[0.018, 0.04, 0.052], [0.014, 0.14, 0.064], [0.004, 0.40, 0.056], [0.000, 0.68, 0.048], [0.004, 0.85, 0.054], [0.006, FEMUR + 0.01, 0.050]], 0.0050);
  for (const y of [0.30, 0.56]) f.add(box(0.046, 0.012, 0.018, 0.003), STEEL, METAL, at(0.011, y, 0.051));
  // Knee: a fork round a motor.
  f.add(new THREE.CylinderGeometry(0.045, 0.045, 0.062, 30), STEEL, SATIN, at(0, FEMUR, 0, 0, 0, Math.PI / 2));
  for (const s of [-1, 1]) {
    f.add(box(0.013, 0.13, 0.060, 0.005), GRAPHITE, SATIN, at(s * 0.040, FEMUR - 0.035, 0));
    flange(f, at(s * 0.046, FEMUR, 0, 0, 0, -s * Math.PI / 2), 0.041, 0.012, 5, CHROME, [0.28, 1, 0]);
  }
  // Shin: a thin tube of dark composite, a spring strut that takes the landing, ankle in rings.
  t.add(new THREE.CylinderGeometry(0.030, 0.034, 0.11, 24), GRAPHITE, SATIN, at(0, 0.060, 0));
  t.add(lathe([[0.027, 0.10], [0.0285, 0.16], [0.024, 0.55], [0.0185, TIBIA - 0.10], [0.0165, TIBIA - 0.02]], 22, 14), WHITE, PAINT);
  for (const [y, r] of [[0.155, 0.0305], [0.62, 0.0250], [0.64, 0.0248]]) t.add(new THREE.CylinderGeometry(r, r, 0.012, 24), GRAPHITE, SATIN, at(0, y, 0));
  t.add(new THREE.CylinderGeometry(0.0295, 0.0302, 0.038, 24), ORANGE, PAINT, at(0, 0.205, 0));
  t.rod([0, 0.10, -0.046], [0, 0.36, -0.040], 0.0135, GRAPHITE, SATIN);
  t.rod([0, 0.36, -0.040], [0, 0.60, -0.030], 0.0070, CHROME, POLISHED);
  {
    const coil = Array.from({ length: 90 }, (_, i) => new THREE.Vector3(0.0165 * Math.cos(i * 0.62), 0.37 + i * 0.00225, -0.0395 + (i / 90) * 0.0085 + 0.0165 * Math.sin(i * 0.62)));
    t.add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(coil), 130, 0.0028, 5), STEEL, METAL);
  }
  t.add(box(0.022, 0.026, 0.036, 0.005), STEEL, SATIN, at(0, 0.605, -0.018));
  hose(t, [[0.022, 0.0, 0.040], [0.012, 0.10, 0.046], [0.006, 0.30, 0.034], [0.004, 0.70, 0.028], [0.004, TIBIA - 0.10, 0.026], [0.012, TIBIA - 0.01, 0.030]], 0.0052);
  t.add(new THREE.CylinderGeometry(0.023, 0.020, 0.05, 22), GRAPHITE, SATIN, at(0, TIBIA - 0.045, 0));
  t.add(new THREE.SphereGeometry(0.0255, 22, 14), CHROME, METAL, at(0, TIBIA, 0));
  // Pad: a float in gores that carries the machine on the liquid, a rim of claws for slopes, a heated sole.
  const G = 10, pad = lathe([[0, -0.064], [0.17, -0.060], [PAD - 0.030, -0.040], [PAD - 0.012, 0.004], [0.232, 0.044], [0.17, 0.076], [0.09, 0.090], [0, 0.090]], 80, 18), q = pad.getAttribute('position');
  for (let i = 0; i < q.count; i++) {
    const x = q.getX(i), z = q.getZ(i), r = Math.hypot(x, z), a = Math.atan2(x, z), seam = Math.abs(Math.sin((a * G) / 2)), k = 1 - 0.055 * (1 - Math.min(1, seam / 0.28)) * Math.min(1, r / 0.10);
    q.setXYZ(i, x * k, q.getY(i) * (q.getY(i) > 0 ? k * k : 1), z * k);
  }
  pad.computeVertexNormals();
  d.add(pad, [0.40, 0.375, 0.33], [0.62, 0, 0]);
  d.add(new THREE.TorusGeometry(PAD - 0.018, 0.0125, 10, 64), DARK, MATTE, at(0, -0.018, 0, Math.PI / 2));
  for (let i = 0; i < G; i++) {
    const a = ((i + 0.5) / G) * Math.PI * 2, m = at(0, 0, 0, 0, a);
    d.add(box(0.016, 0.006, 0.120, 0.002), GRAPHITE, SATIN, m.clone().multiply(at(0, 0.090, 0.095, 0.16)));
    d.add(box(0.026, 0.020, 0.034, 0.005), STEEL, SATIN, m.clone().multiply(at(0, -0.010, PAD - 0.006)));
    d.add(new THREE.ConeGeometry(0.0075, 0.062, 8), CHROME, METAL, m.clone().multiply(at(0, -0.044, PAD + 0.004, Math.PI - 0.30)));
  }
  flange(d, at(0, 0.086, 0), 0.066, 0.018, 8, GRAPHITE, SATIN);
  d.add(new THREE.CylinderGeometry(0.024, 0.040, 0.034, 24), STEEL, METAL, at(0, 0.115, 0));
  d.add(new THREE.TorusGeometry(0.034, 0.005, 8, 30), CHROME, METAL, at(0, 0.130, 0, 0.3));
  return { femur: f.whole(), tibia: t.whole(), pad: d.whole() };
}

/** Folding wings of amber film on five ribs a side. */
export class Wings {
  readonly group = new THREE.Group();
  private geo = new THREE.BufferGeometry();
  private ribs: THREE.InstancedMesh;
  private static STEPS = 4;
  private static RAD = 8;
  private static ANGLE = [0.36, 0.02, -0.36, -0.78, -1.26];
  private static LONG = [2.7, 3.15, 2.95, 2.45, 1.75];
  private was = [-1, 9, 9];
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private a = new THREE.Vector3();
  private b = new THREE.Vector3();

  constructor() {
    const { STEPS: S, RAD: R } = Wings, cols = 4 * S + 1, n = cols * (R + 1) * 2, idx: number[] = [];
    this.geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage));
    const c = new Float32Array(n * 3), k = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      c.set([0.50, 0.245, 0.062], i * 3);
      k.set([0.32, 0, 2], i * 3);
    }
    this.geo.setAttribute('aCol', new THREE.BufferAttribute(c, 3));
    this.geo.setAttribute('aMat', new THREE.BufferAttribute(k, 3));
    for (let s = 0; s < 2; s++)
      for (let i = 0; i < cols - 1; i++)
        for (let r = 0; r < R; r++) {
          const o = s * cols * (R + 1) + i * (R + 1) + r, e = o + R + 1;
          if (s) idx.push(o, e, o + 1, o + 1, e, e + 1);
          else idx.push(o, o + 1, e, o + 1, e + 1, e);
        }
    this.geo.setIndex(idx);
    const film = new THREE.Mesh(this.geo, solidMaterial(false, true));
    film.frustumCulled = false;
    const rib = new Parts();
    rib.rod([0, 0, 0], [0, 1, 0], 0.017, DARK, [0.5, 0.2, 0], 0.006);
    this.ribs = new THREE.InstancedMesh(mergeGeometries(rib.list), ribMaterial(), 30);
    this.ribs.frustumCulled = false;
    this.group.add(film, this.ribs);
  }

  /** open 0 folded along the back .. 1; lift: angle of the stroke; load: how the air fills the film. */
  shape(open: number, lift: number, load: number): void {
    if (Math.abs(open - this.was[0]) + Math.abs(lift - this.was[1]) + Math.abs(load - this.was[2]) < 0.002) return;
    this.was = [open, lift, load];
    const { STEPS: S, RAD: R, ANGLE, LONG } = Wings, pos = this.geo.getAttribute('position') as THREE.BufferAttribute, e = open * open * (3 - 2 * open);
    let v = 0, ribN = 0;
    for (const side of [1, -1]) {
      const point = (t: number, r: number, out: THREE.Vector3) => {
        const i = Math.min(3, Math.floor(t)), f = t - i, folded = -1.50 - 0.03 * t;
        const ang = folded + (ANGLE[i] + (ANGLE[i + 1] - ANGLE[i]) * f - folded) * e, long = (LONG[i] + (LONG[i + 1] - LONG[i]) * f) * (1 - 0.11 * e * Math.sin(Math.PI * f)) * (0.40 + 0.60 * e);
        const d = long * r, x = Math.cos(ang) * d, phi = lift * e + 0.10 * e, bend = load * 0.055 * x * x * e;
        // Between ribs the film bellies upward under load; folded it lies in pleats.
        const belly = Math.sin(Math.PI * f) * (0.16 * load * e * r * (1.15 - r) * 2 + (1 - e) * 0.05 * (0.4 + r));
        out.set(side * (SHOULDER.x + x * Math.cos(phi) - bend * Math.sin(phi) * 0.5), SHOULDER.y + 0.03 + x * Math.sin(phi) + bend + belly + (1 - e) * 0.02 * t, SHOULDER.z + Math.sin(ang) * d);
      };
      for (let i = 0; i <= 4 * S; i++)
        for (let r = 0; r <= R; r++) {
          point(i / S, r / R, this.a);
          pos.setXYZ(v++, this.a.x, this.a.y, this.a.z);
        }
      for (let i = 0; i < 5; i++)
        for (let k = 0; k < 3; k++) {
          point(i, k / 3, this.a);
          point(i, (k + 1) / 3, this.b);
          this.b.sub(this.a);
          const l = this.b.length(), w = 1 - k * 0.27;
          this.m.compose(this.a, this.q.setFromUnitVectors(UP, this.b.divideScalar(l)), this.b.set(w, l, w));
          this.ribs.setMatrixAt(ribN++, this.m);
        }
    }
    pos.needsUpdate = true;
    this.geo.computeVertexNormals();
    this.ribs.instanceMatrix.needsUpdate = true;
  }
}
/** The stones' instancing without the stones' look: plain dark ribs. */
function ribMaterial(): THREE.ShaderMaterial {
  const m = solidMaterial();
  m.vertexShader = m.vertexShader.replace('vec4 p = vec4(position, 1.0); vec3 n = normal;', 'vec4 p = instanceMatrix * vec4(position, 1.0); vec3 n = mat3(instanceMatrix) * normal;');
  return m;
}

/**
 * Huygens as it stands since 2005: 1.3 m across, shallow bottom, foil and aluminium, spin vanes round the rim,
 * the camera head at the side. Proportions by eye from photographs; how it has weathered is invented.
 */
export function huygens(): THREE.Mesh {
  const p = new Parts();
  p.add(lathe([[0, 0], [0.26, 0.018], [0.46, 0.075], [0.585, 0.17], [0.63, 0.25]], 72, 30), STEEL, [0.42, 1, 0]);
  p.add(crumple(lathe([[0.63, 0.25], [0.635, 0.29], [0.632, 0.36], [0.60, 0.43]], 96, 14), 0.0022, 7), FOIL, CRINKLED);
  p.add(new THREE.TorusGeometry(0.645, 0.017, 10, 96), STEEL, METAL, at(0, 0.27, 0, Math.PI / 2));
  p.add(crumple(lathe([[0.60, 0.43], [0.45, 0.455], [0.2, 0.468], [0, 0.47]], 72, 24), 0.0018, 9), FOIL, CRINKLED);
  // 36 vanes that kept it turning on the way down.
  for (let i = 0; i < 36; i++) {
    const a = (i / 36) * Math.PI * 2;
    p.add(new THREE.BoxGeometry(0.004, 0.085, 0.075), STEEL, METAL, at(Math.sin(a) * 0.675, 0.215, Math.cos(a) * 0.675, 0, a + 0.05, 0.05));
  }
  // Separation fittings, antennas, the empty parachute box, the box of the mechanism.
  for (let i = 0; i < 3; i++) {
    const a = 0.5 + (i / 3) * Math.PI * 2;
    p.add(new THREE.BoxGeometry(0.10, 0.12, 0.07), STEEL, METAL, at(Math.sin(a) * 0.63, 0.40, Math.cos(a) * 0.63, 0, a));
  }
  p.add(new THREE.CylinderGeometry(0.135, 0.145, 0.19, 34, 1, true), WHITE, PAINT, at(-0.20, 0.555, -0.12));
  p.add(new THREE.CircleGeometry(0.13, 34), DARK, MATTE, at(-0.20, 0.50, -0.12, -Math.PI / 2));
  p.add(new THREE.CylinderGeometry(0.085, 0.085, 0.06, 28), WHITE, PAINT, at(0.24, 0.495, 0.14));
  p.add(new THREE.CylinderGeometry(0.02, 0.055, 0.15, 24), WHITE, PAINT, at(0.24, 0.595, 0.14));
  p.add(new THREE.CylinderGeometry(0.02, 0.055, 0.15, 24), WHITE, PAINT, at(0.12, 0.54, -0.34));
  p.add(new THREE.BoxGeometry(0.17, 0.09, 0.12), DARK, MATTE, at(-0.03, 0.51, 0.27, 0, 0.35));
  // The imager's head looks out at the side; this eye took the only picture of the surface.
  p.add(new THREE.BoxGeometry(0.13, 0.17, 0.12), WHITE, PAINT, at(0.06, 0.36, 0.67, 0, 0.06));
  p.add(new THREE.CylinderGeometry(0.04, 0.046, 0.07, 24), DARK, MATTE, at(0.065, 0.35, 0.75, Math.PI / 2 + 0.3));
  p.add(new THREE.SphereGeometry(0.031, 20, 12), GLASS, SHINY, at(0.066, 0.343, 0.776));
  // Cut lines of the parachute.
  const r = rng(4, 4, 861);
  for (let i = 0; i < 5; i++) {
    let x = -0.2 + 0.1 * (r() - 0.5), z = -0.12 + 0.1 * (r() - 0.5), y = 0.64;
    const pts = [new THREE.Vector3(x, y, z)];
    for (let k = 0; k < 8; k++) {
      x += (r() - 0.62) * 0.17; z += (r() - 0.62) * 0.17;
      y = Math.hypot(x, z) < 0.6 ? 0.475 : Math.max(0.10, y - 0.16);
      pts.push(new THREE.Vector3(x, y + 0.01 * r(), z));
    }
    p.add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 48, 0.004, 6), [0.45, 0.40, 0.31], MATTE);
  }
  return p.mesh();
}
