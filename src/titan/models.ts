import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { rng } from '../venus/noise';
import { solidMaterial } from './shaders';

type RGB = [number, number, number];
type Mat = [rough: number, metal: number, kind: number];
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
    this.add(new THREE.CylinderGeometry(r2, r, d.length(), 10), c, k, new THREE.Matrix4().compose(p.add(q).multiplyScalar(0.5), new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()), new THREE.Vector3(1, 1, 1)));
  }
  mesh(mat = solidMaterial()): THREE.Mesh {
    return new THREE.Mesh(mergeGeometries(this.list), mat);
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

/** The "water strider": insulated hull, head with cameras, a warm generator behind. All of it invented. */
export function hull(): THREE.Mesh {
  const p = new Parts();
  const turn = at(0, 0, 0, Math.PI / 2);
  p.add(crumple(lathe([[0, -0.74], [0.16, -0.70], [0.29, -0.52], [0.345, -0.2], [0.35, 0.12], [0.31, 0.42], [0.20, 0.62], [0, 0.69]], 56, 40), 0.0035, 1), FOIL, CRINKLED, new THREE.Matrix4().makeScale(1, 0.86, 1).multiply(turn));
  // Keel and back plate of painted composite, bands round the foil.
  p.add(new THREE.SphereGeometry(1, 40, 14, 0, 6.2832, 0, 0.95), WHITE, PAINT, at(0, 0.055, 0.02).multiply(new THREE.Matrix4().makeScale(0.345, 0.275, 0.66)));
  for (const z of [-0.46, 0, 0.46]) p.add(new THREE.TorusGeometry(1, 0.045, 8, 56), STEEL, METAL, at(0, 0, z).multiply(new THREE.Matrix4().makeScale(z ? 0.305 : 0.357, z ? 0.262 : 0.306, 0.35)));
  HIPS.forEach((h) => {
    p.add(new THREE.CylinderGeometry(0.072, 0.072, 0.11, 22), STEEL, METAL, at(h.x, h.y, h.z));
    p.add(new THREE.SphereGeometry(0.066, 18, 12), DARK, MATTE, at(h.x, h.y - 0.055, h.z));
  });
  // Head: two eyes, a lamp on either side, a boom with a small camera.
  p.add(new THREE.CapsuleGeometry(0.105, 0.17, 8, 24), WHITE, PAINT, at(0, 0.15, 0.71, 0, 0, Math.PI / 2));
  for (const s of [-1, 1]) {
    p.add(new THREE.CylinderGeometry(0.066, 0.072, 0.07, 26), DARK, MATTE, at(s * 0.105, 0.16, 0.805, Math.PI / 2));
    p.add(new THREE.SphereGeometry(0.056, 24, 14), GLASS, SHINY, at(s * 0.105, 0.16, 0.822));
    p.add(new THREE.CylinderGeometry(0.026, 0.03, 0.03, 18), [0.95, 0.88, 0.70], [0.1, 0, 0], at(s * 0.215, 0.13, 0.735, Math.PI / 2));
    // Shoulders of the wings.
    p.add(new THREE.CylinderGeometry(0.045, 0.055, 0.12, 20), STEEL, METAL, at(s * SHOULDER.x, SHOULDER.y - 0.04, SHOULDER.z));
  }
  p.rod([0.10, 0.24, 0.40], [0.17, 0.72, 0.36], 0.011, STEEL, METAL, 0.007);
  p.add(new THREE.BoxGeometry(0.075, 0.05, 0.06), WHITE, PAINT, at(0.17, 0.74, 0.365));
  p.add(new THREE.CylinderGeometry(0.016, 0.016, 0.02, 14), GLASS, SHINY, at(0.17, 0.74, 0.402, Math.PI / 2));
  // Dish to the orbiter.
  p.add(lathe([[0, 0], [0.09, 0.012], [0.16, 0.05], [0.19, 0.085]], 40, 12), WHITE, PAINT, at(-0.05, 0.40, -0.24, -0.35, 0.3));
  p.add(lathe([[0.186, 0.083], [0.156, 0.046], [0.088, 0.008], [0, -0.006]], 40, 12), WHITE, PAINT, at(-0.05, 0.40, -0.24, -0.35, 0.3));
  p.rod([-0.05, 0.27, -0.22], [-0.05, 0.40, -0.24], 0.018, STEEL, METAL);
  p.rod([-0.05, 0.40, -0.24], [-0.085, 0.535, -0.275], 0.005, STEEL, METAL);
  // The generator: a finned drum that glows faintly when it feeds the drives. (Kind 3: lit by itself.)
  p.add(new THREE.CylinderGeometry(0.125, 0.125, 0.40, 30), [0.30, 0.29, 0.28], [0.6, 0.7, 0], at(0, 0.05, -0.93, Math.PI / 2 - 0.12));
  p.add(new THREE.CylinderGeometry(0.128, 0.128, 0.05, 30), [1, 0.4, 0.1], [0.7, 0, 3], at(0, 0.026, -0.735, Math.PI / 2 - 0.12));
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    p.add(new THREE.BoxGeometry(0.012, 0.36, 0.085), [0.24, 0.23, 0.22], [0.7, 0.5, 0], at(0, 0.05, -0.93, Math.PI / 2 - 0.12).multiply(at(Math.sin(a) * 0.16, 0, Math.cos(a) * 0.16, 0, a)));
  }
  // Looms along the flank.
  for (const s of [-1, 1]) {
    const c = new THREE.CatmullRomCurve3([[0.26, 0.16, 0.5], [0.33, 0.12, 0.22], [0.35, 0.085, -0.1], [0.31, 0.10, -0.42], [0.14, 0.09, -0.74]].map(([x, y, z]) => new THREE.Vector3(x * s, y, z)));
    p.add(new THREE.TubeGeometry(c, 40, 0.012, 7), DARK, MATTE);
  }
  return p.mesh();
}

/** One leg's parts, each along +y from its joint. */
export function limbs(): { femur: THREE.BufferGeometry; tibia: THREE.BufferGeometry; pad: THREE.BufferGeometry } {
  const f = new Parts(), t = new Parts(), d = new Parts();
  f.rod([0, 0, 0], [0, FEMUR, 0], 0.044, WHITE, PAINT, 0.034);
  f.add(new THREE.SphereGeometry(0.052, 18, 12), STEEL, METAL, at(0, FEMUR, 0));
  f.add(new THREE.CylinderGeometry(0.053, 0.053, 0.10, 18), DARK, MATTE, at(0, 0.12, 0));
  f.rod([0.036, 0.16, 0], [0.034, FEMUR - 0.06, 0], 0.008, DARK, MATTE);
  t.rod([0, 0, 0], [0, TIBIA, 0], 0.030, WHITE, PAINT, 0.019);
  t.rod([0, 0.1, -0.034], [0, 0.55, -0.026], 0.012, STEEL, METAL);
  t.add(new THREE.CylinderGeometry(0.034, 0.034, 0.05, 16), ORANGE, PAINT, at(0, 0.18, 0));
  // Pad: a cushion that carries the machine on the liquid, with a rough sole.
  d.add(lathe([[0, 0.115], [0.10, 0.112], [0.20, 0.085], [PAD, 0.02], [PAD - 0.025, -0.045], [0.16, -0.065], [0, -0.068]], 34, 22), [0.50, 0.44, 0.35], [0.72, 0, 0]);
  d.add(new THREE.TorusGeometry(PAD - 0.012, 0.017, 8, 40), DARK, MATTE, at(0, 0.0, 0, Math.PI / 2));
  d.add(new THREE.CylinderGeometry(0.035, 0.05, 0.07, 18), STEEL, METAL, at(0, 0.13, 0));
  return { femur: mergeGeometries(f.list), tibia: mergeGeometries(t.list), pad: mergeGeometries(d.list) };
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
const UP = new THREE.Vector3(0, 1, 0);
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
