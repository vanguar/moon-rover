import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Kit, V } from './kit';
import { dustedPanel, lettering, pipe, ribbon, turned, type SovietMats } from './soviet';

/** Lid: radius, and the height it lies at when closed. */
export const LID_R = 1.07, LID_Y = 0.85;

/** The wall of the tub: radius and height. */
const WALL: [number, number][] = [[0.0, -0.03], [0.70, -0.03], [0.755, -0.01], [0.775, 0.05], [0.80, 0.14], [0.845, 0.27], [0.90, 0.43], [0.945, 0.58], [0.965, 0.665]];
const at = (y: number) => {
  for (let i = 3; i < WALL.length; i++) if (y <= WALL[i][1]) return THREE.MathUtils.mapLinear(y, WALL[i - 1][1], WALL[i][1], WALL[i - 1][0], WALL[i][0]);
  return 0.965;
};
/** A point of the wall at azimuth `a` (0 forward), `off` outside it. */
const on = (a: number, y: number, off = 0) => V(Math.sin(a) * (at(y) + off), y, Math.cos(a) * (at(y) + off));

/** The pressurised tub with its rim, rivets and radiator, the chassis frame under it, the cables. */
export function tub(k: Kit, S: SovietMats, wheels: [number, number][], axle: number): void {
  const E = S.enamel, root = k.parent;
  turned(k, V(0, 0, 0), V(0, 1, 0), WALL, E, root, 64);
  turned(k, V(0, 0, 0), V(0, 1, 0), [[0.95, 0.66], [0.985, 0.69], [1.065, 0.765], [1.078, 0.785], [1.06, 0.797]], E, root, 64);
  // The rim stands out on triangular brackets.
  const gus: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 44; i++) {
    const a = (i / 44) * Math.PI * 2, g = new THREE.BufferGeometry(), p: number[] = [];
    for (const s of [-0.0025, 0.0025]) for (const [r, y] of [[0.945, 0.60], [0.962, 0.685], [1.052, 0.768]]) p.push(Math.sin(a) * r + Math.cos(a) * s, y, Math.cos(a) * r - Math.sin(a) * s);
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    g.setIndex([0, 1, 2, 3, 5, 4]);
    gus.push(g.toNonIndexed());
  }
  const gg = mergeGeometries(gus)!;
  gg.computeVertexNormals();
  k.add(gg, E);
  // Seams of the wall's sheets, the bolted flange at the foot and its rivets.
  k.add(new THREE.TorusGeometry(0.784, 0.012, 6, 64), E, 0, 0.055, 0).rotation.x = Math.PI / 2;
  k.add(new THREE.TorusGeometry(0.772, 0.016, 6, 64), S.alu, 0, 0.0, 0).rotation.x = Math.PI / 2;
  for (const a of [0.66, 1.35, 2.2, 2.95, -0.62, -1.35, -2.2, -2.9]) k.add(ribbon([0.08, 0.25, 0.45, 0.64].map((y) => on(a, y, 0.0025)), 0.035, () => V(-Math.sin(a), 0, -Math.cos(a))), E);
  const rivets: THREE.BufferGeometry[] = [];
  const rivet = (p: THREE.Vector3, r: number) => rivets.push(new THREE.SphereGeometry(r, 5, 3).translate(p.x, p.y, p.z));
  for (let i = 0; i < 72; i++) rivet(on((i / 72) * Math.PI * 2, 0.075, 0.002), 0.005);
  for (let i = 0; i < 40; i++) rivet(on((i / 40) * Math.PI * 2 + 0.04, 0.645, 0.001), 0.004);
  k.add(mergeGeometries(rivets)!, E);

  // Radiator, a shallow dome under the lid.
  k.add(new THREE.LatheGeometry([[1.062, 0.796], [0.9, 0.81], [0.6, 0.825], [0.3, 0.832], [0.001, 0.834]].map(([r, y]) => new THREE.Vector2(r, y)), 48), dustedPanel('radiator', LID_R));

  // The frame under the tub, its front and rear beams with cable plugs, the wheels' arms.
  for (const s of [1, -1]) {
    k.box(1.06, 0.13, 0.05, E, 0, -0.085, s * 0.74);
    k.box(0.05, 0.12, 1.5, E, s * 0.52, -0.085, 0);
    for (const x of [-0.42, 0.42]) {
      k.add(new THREE.CircleGeometry(0.045, 20), S.inside, x, -0.085, s * 0.7705).rotation.y = s > 0 ? 0 : Math.PI;
      k.add(new THREE.TorusGeometry(0.046, 0.006, 6, 20), E, x, -0.085, s * 0.768);
    }
    for (let i = 0; i < 8; i++) {
      const x = (i - 3.5) * 0.072;
      turned(k, V(x, -0.085, s * 0.765), V(x, -0.085, s * 2), [[0.019, 0], [0.019, 0.012], [0.014, 0.014], [0.014, 0.045], [0.008, 0.052], [0, 0.052]], S.black, root, 9);
    }
  }
  k.add(new THREE.CylinderGeometry(0.66, 0.6, 0.1, 40), E, 0, -0.08, 0);
  for (const [x, z] of wheels) {
    const s = Math.sign(x);
    // Arm with the torsion bar: a flat curved plate down from the frame to the hub.
    const arm = new THREE.Shape();
    arm.moveTo(0, 0.07);
    arm.quadraticCurveTo(0.13, 0.05, 0.16, -0.17);
    arm.lineTo(0.09, -0.235);
    arm.quadraticCurveTo(0.06, -0.06, 0, -0.07);
    for (const dz of [-0.028, 0.02]) {
      const g = new THREE.ExtrudeGeometry(arm, { depth: 0.008, bevelEnabled: false, curveSegments: 8 });
      if (s < 0) g.rotateY(Math.PI).translate(0, 0, 0.008);
      k.add(g, E, s * 0.53, -0.1, z + dz);
    }
    k.tube(V(s * 0.53, -0.12, z), V(s * 0.53, -0.12, z + (z > 0 ? -0.2 : 0.2)), 0.02, S.alu);
    turned(k, V(s * 0.6, axle, z), V(s * 2, axle, z), [[0, 0], [0.04, 0], [0.04, 0.05], [0.055, 0.055], [0.055, 0.1]], E, root, 16);
    pipe(k, [V(s * 0.5, -0.13, z + 0.06), V(s * 0.57, -0.22, z + 0.07), V(s * 0.63, -0.26, z + 0.03)], 0.006, S.cable);
  }

  // Cables in bundles round the foot of the tub, clamps and plugs.
  for (const [y, off, a0, a1, r] of [[0.1, 0.014, -2.6, 2.5, 0.009], [0.122, 0.012, -1.7, 2.9, 0.006], [0.088, 0.02, 0.4, 2.7, 0.007]]) {
    const n = 34, pts = Array.from({ length: n }, (_, i) => on(a0 + ((a1 - a0) * i) / (n - 1), y + 0.008 * Math.sin(i * 1.9 + y * 90) + 0.006 * Math.sin(i * 0.7), off));
    pipe(k, pts, r, S.cable, root, 130, 5);
  }
  for (const a of [-2.47, -2.13, -1.94, -1.58, -1.3, -1.05, -0.71, -0.33, 0.12, 0.35, 0.77, 1.02, 1.3, 1.66, 1.88, 2.17, 2.4])
    k.add(new THREE.BoxGeometry(0.014, 0.05, 0.03).rotateY(a), S.alu, ...on(a, 0.1, 0.016).toArray());
  for (const [a, y] of [[0.5, 0.5], [-0.5, 0.5], [1.4, 0.3], [-1.45, 0.27], [2.6, 0.5], [-2.7, 0.35]]) {
    pipe(k, [on(a, 0.11, 0.014), on(a + 0.05, 0.2, 0.008), on(a - 0.02, (y + 0.15) / 2, 0.01), on(a, y, 0.03)], 0.006, S.cable);
    turned(k, on(a, y, -0.01), on(a, y, 1), [[0.026, 0], [0.026, 0.02], [0.018, 0.022], [0.018, 0.05], [0, 0.05]], S.black, root, 12);
  }
  for (const s of [1, -1]) for (let i = 0; i < 5; i++) turned(k, V(s * 0.545, -0.06, 0.5 - i * 0.055), V(s * 2, -0.14, 0.5 - i * 0.055), [[0.017, 0], [0.017, 0.03], [0.011, 0.034], [0.011, 0.055], [0, 0.055]], S.black, root, 9);
}

/** Lid: a shallow dome stiffened by perforated ribs, the cells inside; its frame is where it lies closed. */
export function lidParts(k: Kit, S: SovietMats, lid: THREE.Object3D, hinge: THREE.Object3D): void {
  const E = S.enamel, rise = (r: number) => 0.012 + 0.085 * (1 - (r / LID_R) ** 2);
  k.add(new THREE.LatheGeometry([1, 0.95, 0.85, 0.7, 0.5, 0.25, 0.001].map((f) => new THREE.Vector2(f * LID_R, rise(f * LID_R))), 64), E, 0, 0, 0, lid);
  k.add(new THREE.TorusGeometry(LID_R - 0.008, 0.013, 8, 72), E, 0, 0, 0, lid).rotation.x = Math.PI / 2;
  const cells = new THREE.CircleGeometry(LID_R - 0.015, 72);
  cells.rotateX(Math.PI / 2);
  k.add(cells, dustedPanel('cells', LID_R), 0, -0.004, 0, lid);
  const rib = (pts: THREE.Vector3[], n: (i: number) => THREE.Vector3) => {
    k.add(ribbon(pts, 0.062, n, 0.062), S.holed, 0, 0, 0, lid);
  };
  for (const c of [-0.36, 0.36]) {
    const half = Math.sqrt(0.95 ** 2 - c * c), run = Array.from({ length: 15 }, (_, i) => (i / 7 - 1) * half);
    rib(run.map((u) => V(u, rise(Math.hypot(u, c)) + 0.03, c)), () => V(0, 0, 1));
    rib(run.map((u) => V(c, rise(Math.hypot(u, c)) + 0.03, u)), () => V(1, 0, 0));
  }
  const ring = Array.from({ length: 61 }, (_, i) => (i / 60) * Math.PI * 2);
  rib(ring.map((a) => V(Math.sin(a) * 0.96, rise(0.96) + 0.03, Math.cos(a) * 0.96)), (i) => V(Math.sin(ring[i]), 0, Math.cos(ring[i])));
  const root = k.parent;
  for (const x of [-0.24, 0.24]) {
    k.box(0.045, 0.07, 0.16, E, x, 0.01, 0.05, hinge);
    k.box(0.02, 0.14, 0.12, E, x + 0.04, 0.78, -1.04);
  }
  // The drive that turns it, and the struts of the rear.
  turned(k, V(-0.2, 0.84, -1.09), V(1, 0.84, -1.09), [[0, 0], [0.05, 0], [0.05, 0.02], [0.04, 0.025], [0.04, 0.16], [0.055, 0.165], [0.055, 0.2], [0.04, 0.205], [0.04, 0.36], [0.05, 0.365], [0.05, 0.4], [0, 0.4]], E, root, 18);
  turned(k, V(0.02, 0.63, -1.06), V(0.02, 2, -1.06), [[0, 0], [0.03, 0], [0.03, 0.05], [0.045, 0.06], [0.045, 0.16], [0, 0.16]], E, root, 16);
  for (const s of [1, -1]) k.tube(V(s * 0.52, 0.72, -0.9), V(s * 0.44, 0.0, -0.78), 0.014, S.alu);
}

/** Television camera: a flanged barrel ending in a square hood, black inside. */
function tv(k: Kit, S: SovietMats, p: THREE.Vector3, dir: THREE.Vector3, w: number, back: number): void {
  const E = S.enamel, g = k.group(p.x, p.y, p.z), h = w * 0.74, d = w * 0.55;
  g.quaternion.setFromUnitVectors(V(0, 0, 1), dir.clone().normalize());
  for (const s of [1, -1]) {
    k.add(new THREE.BoxGeometry(w, 0.008, d), E, 0, (s * h) / 2, d / 2, g);
    k.add(new THREE.BoxGeometry(0.008, h, d), E, (s * w) / 2, 0, d / 2, g);
    k.add(new THREE.BoxGeometry(w - 0.01, 0.004, d - 0.006), S.inside, 0, s * (h / 2 - 0.007), d / 2 - 0.002, g);
    k.add(new THREE.BoxGeometry(0.004, h - 0.01, d - 0.006), S.inside, s * (w / 2 - 0.007), 0, d / 2 - 0.002, g);
  }
  k.add(new THREE.BoxGeometry(w, h, 0.006), S.inside, 0, 0, 0.002, g);
  turned(k, V(0, 0, 0.005), V(0, 0, 1), [[0.05, 0], [0.05, 0.016], [0.036, 0.018]], S.black, g, 20);
  k.add(new THREE.SphereGeometry(0.06, 16, 6, 0, Math.PI * 2, 0, 0.66).rotateX(Math.PI / 2), S.lens, 0, 0, -0.026, g);
  turned(k, V(0, 0, 0.0), V(0, 0, -1), [[0.055, 0], [0.085, 0.02], [0.098, 0.022], [0.098, 0.04], [0.075, 0.042], [0.075, back], [0.09, back + 0.002], [0.09, back + 0.02], [0, back + 0.02]], E, g, 24);
  for (let i = 0; i < 10; i++) k.add(new THREE.SphereGeometry(0.005, 5, 3), S.alu, Math.cos(i * 0.628) * 0.088, Math.sin(i * 0.628) * 0.088, -0.018, g);
}

/** What stands in front and along the sides. */
export function instruments(k: Kit, S: SovietMats, two: boolean): { antBase: THREE.Group; antYaw: THREE.Group; antTilt: THREE.Group } {
  const E = S.enamel, root = k.parent;
  if (two) {
    tv(k, S, V(0.0, 0.29, 1.08), V(0, -0.12, 1), 0.2, 0.2);
    tv(k, S, V(-0.42, 0.29, 1.02), V(-0.06, -0.12, 1), 0.2, 0.2);
    tv(k, S, V(0.05, 0.9, 1.2), V(0.02, -0.16, 1), 0.27, 0.34);
    // The raised camera's cable duct, bent like an elbow pipe, and its post.
    pipe(k, [V(0.03, 0.84, 0.98), V(0.0, 0.7, 1.06), V(-0.02, 0.57, 1.12), V(-0.16, 0.51, 1.14), V(-0.33, 0.51, 1.1), V(-0.4, 0.55, 1.0), V(-0.36, 0.56, 0.84)], 0.042, E, root, 40, 12);
    k.tube(V(0.02, 0.38, 0.98), V(0.03, 0.86, 1.0), 0.036, E, root, 14);
    // Photometer.
    turned(k, V(0.34, 0.64, 1.1), V(0.33, 2, 1.1), [[0, 0], [0.07, 0], [0.085, 0.14], [0.085, 0.17], [0.05, 0.175], [0.05, 0.33], [0.042, 0.33], [0.042, 0.2], [0, 0.2]], E, root, 20);
    k.box(0.17, 0.014, 0.17, E, 0.34, 0.8, 1.1);
    k.tube(V(0.34, 0.66, 1.08), V(0.26, 0.1, 0.78), 0.03, E, root, 12);
    k.tube(V(0.34, 0.62, 1.04), V(0.28, 0.56, 0.86), 0.02, E, root, 10);
    lettering(k, 'СССР', 0.155, at(0.155), 0.262, at(0.262), 0.68);
  } else {
    tv(k, S, V(0.2, 0.33, 1.06), V(0.04, -0.14, 1), 0.17, 0.18);
    tv(k, S, V(-0.2, 0.33, 1.06), V(-0.04, -0.14, 1), 0.17, 0.18);
  }

  // Laser reflector (France): fourteen corner prisms in a long six-sided tray, its dust cover hanging open.
  const rx = two ? -0.62 : -0.5, ry = two ? 0.9 : 0.72;
  const refl = k.group(rx, ry, 1.06);
  refl.rotation.set(-0.5, 0.12, 0);
  const hex = new THREE.Shape();
  hex.moveTo(-0.18, -0.125);
  for (const [x, y] of [[0.18, -0.125], [0.28, 0], [0.18, 0.125], [-0.18, 0.125], [-0.28, 0]]) hex.lineTo(x, y);
  k.add(new THREE.ExtrudeGeometry(hex, { depth: 0.085, bevelEnabled: false }).translate(0, 0, -0.085), S.green, 0, 0, 0, refl);
  for (let i = 0; i < 14; i++) {
    const row = i < 7 ? 1 : -1, c = (i % 7) - 3, up = Math.abs(c + (row > 0 ? 0 : 1)) % 2 === 0;
    const g = new THREE.ConeGeometry(0.062, 0.032, 3, 1, true);
    g.rotateX(-Math.PI / 2).rotateZ(up ? 0 : Math.PI).scale(1, 1, 0.3).translate(c * 0.06, row * 0.056 + (up ? -0.0165 : 0.0165), 0.006); // (Three mirrors to each: glints from one side or another.)
    k.add(g, S.prism, 0, 0, 0, refl);
  }
  const cover = k.group(0, -0.125, 0, refl);
  cover.rotation.x = 1.75;
  k.add(new THREE.ExtrudeGeometry(hex, { depth: 0.014, bevelEnabled: false }).translate(0, -0.13, -0.014), S.green, 0, 0, 0, cover);
  for (const x of [-0.09, 0.09]) k.box(0.01, 0.235, 0.01, S.green, x, -0.13, 0.004, cover);
  k.tube(V(rx + 0.02, ry - 0.08, 1.0), V(-0.52, 0.45, 0.72), 0.014, S.alu);
  k.tube(V(rx + 0.22, ry - 0.08, 1.02), V(-0.4, 0.5, 0.8), 0.012, S.alu);
  // The polished canisters under it (X-ray telescope).
  turned(k, V(-0.72, 0.42, 0.84), V(-0.72, 2, 0.84), [[0, 0], [0.05, 0], [0.05, 0.02], [0.065, 0.02], [0.065, 0.16], [0.08, 0.162], [0.08, 0.18], [0.045, 0.182], [0.05, 0.3], [0, 0.3]], S.bright, root, 20);
  turned(k, V(-0.79, 0.42, 0.75), V(-0.79, 2, 0.75), [[0, 0], [0.04, 0], [0.04, 0.17], [0.05, 0.172], [0.05, 0.185], [0, 0.185]], S.bright, root, 16);
  k.tube(V(-0.72, 0.44, 0.84), V(-0.55, 0.3, 0.64), 0.016, E);

  // Wide-beam antenna: a cone wound with black tape, on a bare strut.
  const cone = V(two ? -1.0 : -0.86, 1.0, 0.66), taper = (f: number) => 0.073 * (1 - f) + 0.012 * f;
  k.tube(V(-0.7, 0.62, 0.6), cone, 0.017, S.bright, root, 10);
  turned(k, cone, V(cone.x, 2, cone.z), [[0, 0], [0.08, 0], [0.08, 0.012], [taper(0), 0.014], [taper(1), 0.36], [0.018, 0.365], [0.014, 0.385], [0, 0.385]], E, root, 18);
  const wind = Array.from({ length: 90 }, (_, i) => {
    const f = i / 89, a = f * Math.PI * 2 * 5.2, r = taper(f) + 0.0015;
    return V(cone.x + Math.cos(a) * r, cone.y + 0.022 + f * 0.33, cone.z + Math.sin(a) * r);
  });
  k.add(ribbon(wind, 0.021, (i) => V(wind[i].x - cone.x, 0.02, wind[i].z - cone.z).normalize()), S.black);

  // Narrow-beam antenna: the drum on its bracket, neck, dish and the long rod of directors.
  const px = two ? 0.88 : 0.66, pz = two ? 0.86 : 0.84;
  for (const [x, y, z] of [[0.5, 0.05, 0.6], [0.72, 0.4, 0.45], [0.45, 0.45, 0.74]]) k.tube(V(px, 0.66, pz), V(x, y, z), 0.018, S.alu, root, 10);
  const up = (dx: number, y: number, dz: number, prof: [number, number][], m: THREE.Material, seg = 24) => turned(k, V(px + dx, y, pz + dz), V(px + dx, 9, pz + dz), prof, m, root, seg);
  k.box(0.18, 0.12, 0.16, E, px - 0.03, 0.64, pz);
  up(0, 0.72, 0, [[0, 0], [0.17, 0], [0.17, 0.012], [0.105, 0.014], [0.105, 0.03]], S.alu, 28);
  up(0, 0.745, 0, [[0.1, 0], [0.112, 0.004], [0.112, 0.075], [0.1, 0.08]], S.black);
  up(0, 0.82, 0, [[0.1, 0], [0.108, 0.005], [0.108, 0.03], [0.1, 0.035], [0.098, 0.16], [0.085, 0.175], [0, 0.175]], E);
  for (let i = 0; i < 3; i++) {
    const a = 0.35 + i * 0.55;
    up(Math.sin(a) * 0.14, 0.73, Math.cos(a) * 0.14, [[0, 0], [0.024, 0], [0.024, 0.1], [0, 0.1]], i === 1 ? S.bright : S.black, 12);
  }
  pipe(k, [V(px + 0.05, 0.74, pz + 0.12), V(px + 0.2, 0.66, pz + 0.14), V(px + 0.16, 0.45, pz + 0.1), V(px - 0.06, 0.38, pz + 0.02), V(px - 0.2, 0.42, pz - 0.14)], 0.007, S.cable, root, 30);
  const spring = Array.from({ length: 70 }, (_, i) => V(px + 0.1 + Math.cos(i * 0.7) * 0.016, 0.52 + i * 0.0026, pz + 0.05 + Math.sin(i * 0.7) * 0.016));
  k.add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(spring), 140, 0.003, 4), S.alu);
  const antBase = k.group(px, 0.99, pz), antYaw = k.group(0, 0, 0, antBase);
  turned(k, V(0, 0, 0), V(0, 1, 0), [[0.06, 0], [0.07, 0.01], [0.06, 0.03], [0.066, 0.05], [0.05, 0.09], [0.05, 0.12], [0, 0.12]], S.black, antYaw, 20);
  for (const s of [1, -1]) k.box(0.02, 0.14, 0.05, E, s * 0.065, 0.13, 0, antYaw);
  const antTilt = k.group(0, 0.16, 0, antYaw);
  turned(k, V(-0.1, 0, 0), V(1, 0, 0), [[0, 0], [0.03, 0], [0.03, 0.2], [0, 0.2]], E, antTilt, 14);
  k.add(new THREE.CylinderGeometry(0.15, 0.15, 0.006, 32), E, 0, 0.06, 0, antTilt);
  for (let f = 0; f < 4; f++) {
    const a = (f * Math.PI) / 2, n = V(Math.sin(a), 0, Math.cos(a));
    k.add(ribbon([0.06, 0.3, 0.54].map((y) => V(n.x * 0.05, y, n.z * 0.05)), 0.1, () => n, 0.07), S.holed, 0, 0, 0, antTilt);
  }
  k.add(new THREE.CylinderGeometry(0.007, 0.007, 1.1, 8), E, 0, 0.6, 0, antTilt);
  for (let i = 0; i < 8; i++) k.add(new THREE.CylinderGeometry(0.05 - i * 0.0012, 0.05 - i * 0.0012, 0.004, 24), i > 4 ? S.black : E, 0, 0.6 + i * 0.075, 0, antTilt);
  k.add(new THREE.CylinderGeometry(0.0078, 0.0078, 0.26, 8), S.black, 0, 1.02, 0, antTilt);

  // Along the sides: rod antennas, panoramic cameras, sensors in their pots.
  for (const [a, y, dx, dy, dz] of [[1.0, 0.42, 0.62, -0.5, 0.6], [-1.0, 0.42, -0.62, -0.5, 0.6], [2.2, 0.42, 0.7, -0.35, -0.6], [-2.2, 0.42, -0.7, -0.35, -0.6]]) {
    const d = V(dx, dy, dz).normalize(), q = on(a, y, 0.055);
    turned(k, on(a, y, -0.02), on(a, y, 1), [[0.05, 0], [0.05, 0.03], [0.02, 0.034], [0.02, 0.06]], S.alu, root, 14);
    k.add(new THREE.SphereGeometry(0.022, 10, 8), S.black, q.x, q.y, q.z);
    k.tube(q, q.clone().addScaledVector(d, 0.1), 0.012, S.black);
    k.tube(q.clone().addScaledVector(d, 0.1), q.clone().addScaledVector(d, 0.47), 0.0095, S.rod);
  }
  for (const s of [1, -1]) {
    const out = (x: number) => V(s * x, 0.62, 0.34 + (x - 0.9) * 0.146);
    turned(k, out(0.9), out(2), [[0.06, 0], [0.066, 0.12], [0.066, 0.14], [0.058, 0.142], [0.058, 0.24], [0.064, 0.242], [0.064, 0.262]], E, root, 20);
    turned(k, out(1.16), out(2), [[0.056, 0], [0.056, 0.05], [0.062, 0.052], [0.062, 0.1], [0.05, 0.104], [0, 0.104]], S.bright, root, 20);
    turned(k, out(1.215), out(2), [[0.0635, 0], [0.0635, 0.045], [0.04, 0.052], [0, 0.052]], S.black, root, 20);
    turned(k, V(s * 0.95, 0.26, 0.08), V(s * 0.98, 2, 0.08), [[0, 0], [0.045, 0.012], [0.072, 0.05], [0.08, 0.1], [0.08, 0.2], [0.05, 0.205]], E, root, 20);
    turned(k, V(s * 0.953, 0.46, 0.08), V(s * 0.98, 2, 0.08), [[0.05, 0], [0.05, 0.08], [0.058, 0.082], [0.058, 0.11], [0, 0.112]], S.bright, root, 18);
    k.add(new THREE.CylinderGeometry(0.0592, 0.0592, 0.014, 18), S.black, s * 0.956, 0.566, 0.08);
  }

  // Soil analyser (RIFMA) on its rod between the front wheels.
  k.tube(V(0.02, 0.2, 0.96), V(0.02, -0.16, 0.99), 0.008, S.alu);
  k.box(0.12, 0.09, 0.1, E, 0.02, -0.21, 0.99);
  for (const s of [1, -1]) {
    k.box(0.16, 0.006, 0.17, E, 0.02 + s * 0.19, -0.165, 0.99);
    k.tube(V(0.02 + s * 0.05, -0.16, 0.99), V(0.02 + s * 0.14, -0.155, 0.99), 0.006, S.alu);
    k.tube(V(0.02 + s * 0.05, -0.18, 0.95), V(s * 0.16, -0.1, 0.74), 0.008, S.alu);
  }

  // Heater: the black capsule of polonium-210 before a polished dish.
  const rear = (z: number) => V(0.05, 0.36, z);
  turned(k, rear(-0.93), rear(-2), [[0.05, 0], [0.12, 0.01], [0.16, 0.03], [0.245, 0.055], [0.29, 0.1], [0.3, 0.125], [0.292, 0.127], [0.28, 0.104], [0.235, 0.064], [0.15, 0.04], [0.08, 0.035]], S.bright, root, 40);
  turned(k, rear(-0.95), rear(-2), [[0.085, 0], [0.085, 0.07], [0.07, 0.075], [0.07, 0.25]], S.black, root, 24);
  turned(k, rear(-1.2), rear(-2), [[0.07, 0], [0.085, 0.004], [0.085, 0.065], [0.078, 0.072], [0, 0.072]], S.bright, root, 24);
  for (let i = 0; i < 4; i++) {
    const a = i * 1.57 + 0.6;
    k.tube(V(0.05 + Math.cos(a) * 0.27, 0.36 + Math.sin(a) * 0.27, -1.05), V(0.05 + Math.cos(a + 0.3) * 0.085, 0.36 + Math.sin(a + 0.3) * 0.085, -1.22), 0.006, S.alu);
  }
  return { antBase, antYaw, antTilt };
}
