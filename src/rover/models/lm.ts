import * as THREE from 'three';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { flagTexture } from '../../eva/flag';
import { lmMaterial, facets, type LmSkin } from './lmMaterials';

/**
 * The Lunar Module dressed as it stood on the Moon (AS11-40-5922, AS15-87-11839,
 * AS15-88-11866). The NASA model gives the proportions and the hardware - struts, thrusters,
 * antennas, cabin; its descent stage was a gold-painted octagon and its panels were shaded
 * round. Here the panels are flat again, and the descent stage is hung with what it wore:
 * sheets of slate-grey blanket, creased and taped, over the bays and the outriggers, amber
 * foil in the hollows behind the legs, foil-wrapped footpads.
 * Metres, +y up, +z the hatch side; the legs on the axes.
 */
type Out = [number, number, number];
const fract = (x: number) => x - Math.floor(x);
const rnd = (a: number, b = 0) => fract(Math.sin(a * 127.1 + b * 311.7) * 43758.5453);
function soft(x: number, y: number, seed: number): number {
  const i = Math.floor(x), j = Math.floor(y);
  let u = x - i, v = y - j;
  u = u * u * (3 - 2 * u);
  v = v * v * (3 - 2 * v);
  const h = (a: number, b: number) => rnd(a + seed * 17.3, b);
  return (h(i, j) * (1 - u) + h(i + 1, j) * u) * (1 - v) + (h(i, j + 1) * (1 - u) + h(i + 1, j + 1) * u) * v;
}

interface SheetOpt { nu: number; nv: number; crumple?: number; pillow?: number; ragged?: number; lip?: number; seed: number; from?: Out }
/** A hung sheet: the surface `at(u, v)` creased, its edges uneven and turned in; it faces away from `from`. */
function sheet(at: (u: number, v: number) => Out, o: SheetOpt): THREE.BufferGeometry {
  const { nu, nv, crumple = 0.02, pillow = 0.02, ragged = 0.02, lip = 0.03, seed } = o;
  const pos: number[] = [], idx: number[] = [], e = 0.02;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3();
  const along = (f: (t: number) => Out) => {
    let L = 0;
    for (let i = 0; i < 24; i++) L += a.set(...f(i / 24)).distanceTo(b.set(...f((i + 1) / 24)));
    return L;
  };
  const size = along((t) => at(t, 0.6)), high = along((t) => at(0.5, t));
  const closed = a.set(...at(0, 0.6)).distanceTo(b.set(...at(1, 0.6))) < 1e-4; // round and back to itself
  const normal = (u: number, v: number) => {
    b.set(...at(Math.min(1, u + e), v)).sub(c.set(...at(Math.max(0, u - e), v)));
    n.set(...at(u, Math.min(1, v + e))).sub(c.set(...at(u, Math.max(0, v - e))));
    return n.cross(b).normalize();
  };
  let facing = 0;
  c.set(...(o.from ?? [0, 2.35, 0]));
  const from = c.clone();
  for (const [u, v] of [[0.5, 0.5], [0.3, 0.3], [0.7, 0.3], [0.3, 0.7], [0.7, 0.7]]) facing += normal(u, v).dot(a.set(...at(u, v)).sub(from));
  const out = facing < 0 ? -1 : 1;
  for (let j = 0; j <= nv; j++)
    for (let i = 0; i <= nu; i++) {
      let u = i / nu, v = j / nv;
      // The cut of the edge wanders.
      const ru = ragged / size, rv = ragged / high;
      u = u + (1 - u) ** 6 * ru * soft(v * high * 7, 1, seed) * 2 - u ** 6 * ru * soft(v * high * 7, 2, seed + 1) * 2;
      v = v + (1 - v) ** 6 * rv * soft(u * size * 7, 3, seed + 2) * 2 - v ** 6 * rv * soft(u * size * 7, 4, seed + 3) * 2;
      a.set(...at(u, v));
      normal(u, v).multiplyScalar(out);
      const x = u * size, y = v * high, rim = Math.min(i, nu - i, j, nv - j);
      const relief = (x: number) => (facets(x * 3.1 + seed * 3.7, y * 3.1, seed) - 0.5) * 2 * crumple + (facets(x * 8 + seed, y * 8 + 5.1, seed + 9) - 0.5) * crumple
        + (soft(x * 2.2, y * 2.2, seed + 5) - 0.5) * 2 * pillow + Math.sin(Math.PI * u) * Math.sin(Math.PI * v) * pillow;
      const w = closed ? Math.max(0, u - 0.9) * 10 : 0, d = w > 0 ? relief(x) * (1 - w) + relief(x - size) * w : relief(x);
      a.addScaledVector(n, rim === 0 && !closed ? -lip : d);
      pos.push(a.x, a.y, a.z);
    }
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++) {
      const k = j * (nu + 1) + i, q = [k, k + 1, k + nu + 1, k + nu + 2];
      // (The diagonal at random, or the creases all run one way.)
      if (rnd(i + seed, j) > 0.5) idx.push(q[0], q[1], q[3], q[0], q[3], q[2]);
      else idx.push(q[0], q[1], q[2], q[1], q[3], q[2]);
    }
  if (out > 0) for (let i = 0; i < idx.length; i += 3) [idx[i], idx[i + 1]] = [idx[i + 1], idx[i]];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

const APOTHEM = 2.14, HALF = 0.886, BOTTOM = 1.5, TOP = 3.2;
/** A point on the side of the octagon that looks toward `deg` (0 = +z, 90 = +x). */
const side = (deg: number, s: number, y: number, r: number): Out => {
  const a = (deg * Math.PI) / 180, S = Math.sin(a), C = Math.cos(a);
  return [S * r + C * s, y, C * r - S * s];
};

/** What each part of the NASA model is made of; null: replaced by the parts below. */
function skinOf(name: string, hex: string): LmSkin | null {
  if (/^(pCylinder1|group31_19|group31_20|pPlane\d)$/.test(name)) return null;
  if (/^(polySurfac002(_1)?|pCylinde(r9|10)|pCube2_[12])$/.test(name)) return 'panel';
  if (/^group13_pC/.test(name)) return 'bell';
  if (/^group13_p2$/.test(name)) return 'blanket';
  if (/^group13/.test(name) || /^pCylinder[45]$/.test(name)) return 'thruster';
  if (/^group75/.test(name)) return hex === '3d3d3d' ? 'deflector' : 'white';
  if (/^(group7[34]|pCylinder[678])/.test(name)) return 'white';
  if (/^group32|^pCube2[78]/.test(name)) return 'black';
  if (hex === 'e3c045') return 'gold';
  if (hex === 'd19926') return 'foil';
  if (hex === '3d3d3d') return 'blanket';
  return 'metal';
}

export function dressLunarModule(model: THREE.Object3D): THREE.Group {
  const out = new THREE.Group();
  const add = (g: THREE.BufferGeometry, skin: LmSkin) => out.add(new THREE.Mesh(g, lmMaterial(skin)));
  model.updateMatrixWorld(true);
  model.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const skin = skinOf(m.name, (m.material as THREE.MeshStandardMaterial).color.getHexString());
    if (!skin) return;
    let g = m.geometry.clone().applyMatrix4(m.matrixWorld);
    // Flat sheets with sharp edges: the model's normals ran on round every corner.
    if (skin === 'panel' || skin === 'deflector' || skin === 'black') g = toCreasedNormals(g, 0.3);
    add(g, skin);
  });

  // ---------------------------------------------------------------- the descent stage
  // Behind each leg a hollow lined with amber foil, hung in long folds.
  for (const [k, deg] of [0, 90, 180, 270].entries()) {
    add(sheet((u, v) => {
      const s = (u * 2 - 1) * (HALF + 0.02), edge = Math.abs(u * 2 - 1);
      const fold = 0.035 * Math.abs(soft(s * 6 + v * 1.3, 0.5 + v * 0.7, k + 40) * 2 - 1);
      return side(deg, s, BOTTOM + (TOP - BOTTOM) * v, 1.9 + 0.22 * edge ** 3 + fold);
    }, { nu: 40, nv: 36, crumple: 0.035, pillow: 0.03, lip: 0, ragged: 0, seed: k + 1 }), k === 1 ? 'copper' : 'foil');
    // The blanket over the outrigger: from the deck's edge to the head of the leg, drooping.
    add(sheet((u, v) => {
      const w = u * 2 - 1, r = 1.98 + 0.95 * v, wide = 0.84 * (1 - v) ** 1.4 + 0.15;
      return side(deg, w * wide, TOP + 0.06 - 0.1 * v - (0.16 + 0.1 * (1 - v)) * Math.abs(w) ** 3, r);
    }, { nu: 26, nv: 22, crumple: 0.045, pillow: 0.012, ragged: 0.05, lip: 0.02, seed: k + 11 }), 'blanket');
    // ... and its skirt down the hollow.
    add(sheet((u, v) => {
      const s = (u * 2 - 1) * (HALF - 0.01), cut = 0.3 + 0.3 * soft(u * 5, 0.3, k + 21) + 0.16 * Math.abs(u * 2 - 1);
      return side(deg, s, TOP + 0.02 - cut * v, 2.13 - 0.02 * v);
    }, { nu: 26, nv: 12, crumple: 0.032, pillow: 0.01, ragged: 0.05, seed: k + 31 }), 'blanket');
  }
  // The four bays between the legs: blankets in overlapping pieces, no two bays alike.
  // [from s, to s, from y, to y, off the structure, skin]
  const bays: [number, number, number, number, number, LmSkin][][] = [
    [[-0.9, 0.9, 2.3, 3.2, 0.02, 'blanket'], [-0.9, 0.05, 1.5, 2.34, 0.035, 'blanket'], [0.0, 0.9, 1.5, 2.36, 0.03, 'black']],
    [[-0.9, 0.9, 1.5, 2.75, 0.015, 'blanket'], [-0.9, 0.9, 2.62, 3.22, 0.04, 'blanket'], [0.38, 0.86, 1.62, 2.1, 0.045, 'foil']],
    [[-0.9, -0.1, 1.5, 3.2, 0.015, 'foil'], [-0.16, 0.9, 1.5, 3.05, 0.035, 'blanket'], [-0.9, 0.9, 2.86, 3.24, 0.05, 'blanket']],
    [[-0.9, 0.9, 1.5, 3.2, 0.01, 'black'], [-0.9, -0.42, 1.5, 2.9, 0.035, 'blanket'], [-0.9, 0.9, 2.95, 3.24, 0.045, 'blanket']],
  ];
  const tapes: THREE.BufferGeometry[] = [];
  const tape = (deg: number, s: number, y: number, w: number, h: number, r: number, seed: number) =>
    tapes.push(sheet((u, v) => side(deg, s + (u - 0.5) * w, y + (v - 0.5) * h, r), { nu: w > h ? 8 : 2, nv: w > h ? 2 : Math.max(2, Math.round(h * 14)), crumple: 0.006, pillow: 0.004, ragged: 0.006, lip: 0, seed }));
  for (const [b, pieces] of bays.entries()) {
    const deg = 45 + b * 90;
    for (const [i, [s0, s1, y0, y1, off, skin]] of pieces.entries()) {
      const seed = 50 + b * 9 + i;
      add(sheet((u, v) => side(deg, s0 + (s1 - s0) * u, y0 + (y1 - y0) * v, APOTHEM + off), {
        nu: Math.round((s1 - s0) * 24), nv: Math.round((y1 - y0) * 24), crumple: skin === 'foil' ? 0.024 : 0.019, pillow: 0.007, ragged: 0.022, lip: 0.018, seed,
      }), skin);
      // Gold tape over the joins, in pieces, and dabs of it where a tear was patched.
      for (let y = y0 + 0.08; y < y1 - 0.1; y += 0.16 + 0.35 * rnd(seed, y * 9)) if (rnd(seed + 2, y * 7) > 0.35) tape(deg, (rnd(seed, y) > 0.5 ? s0 + 0.03 : s1 - 0.03), y, 0.035, 0.07 + 0.18 * rnd(seed + 3, y), APOTHEM + off + 0.03, seed + y);
      for (let k = 0; k < 2.6 * (s1 - s0) * (y1 - y0); k++) {
        const s = s0 + 0.1 + (s1 - s0 - 0.2) * rnd(seed + k, 3), y = y0 + 0.08 + (y1 - y0 - 0.16) * rnd(seed + k, 5), l = 0.05 + 0.07 * rnd(k, seed), w = 0.022 + 0.014 * rnd(k, seed + 1);
        // (Along, across, or a corner of two.)
        const kind = rnd(seed + k, 9);
        if (kind < 0.7) tape(deg, s, y, l, w, APOTHEM + off + 0.03, seed + k * 3);
        if (kind > 0.45) tape(deg, s + l / 2, y - l / 2, w, l, APOTHEM + off + 0.032, seed + k * 3 + 1);
      }
    }
  }
  for (const g of tapes) add(g, 'gold');
  // An equipment bay standing out of the side (AS15-87-11839), wrapped like the rest.
  for (const [deg, s0, s1, y0, y1, dr] of [[45, -0.78, 0.34, 1.34, 2.16, 0.3], [225, 0.02, 0.8, 1.42, 2.05, 0.22]] as const) {
    const box = (u: number, v: number): Out => {
      // Round the outline of the box: left side, front, right side; its lid slopes back.
      const L = [dr, s1 - s0, dr], T = L[0] + L[1] + L[2], d = u * T, lid = Math.max(0, v - 0.86) / 0.14;
      const s = d < dr ? s0 : d > T - dr ? s1 : s0 + d - dr, r = d < dr ? d : d > T - dr ? T - d : dr;
      return side(deg, s, y0 + (y1 - y0) * Math.min(1, v / 0.86), APOTHEM + 0.02 + r * (1 - lid));
    };
    add(sheet(box, { nu: 44, nv: 22, crumple: 0.01, pillow: 0.01, ragged: 0, lip: 0, seed: deg }), 'blanket');
    for (const y of [y0 + (y1 - y0) * 0.42, y1 - 0.02]) tape(deg, (s0 + s1) / 2, y, s1 - s0, 0.022, APOTHEM + dr + 0.035, y + deg);
    for (const s of [s0 + 0.02, s0 + (s1 - s0) * 0.32, s1 - 0.02]) add(sheet((u, v) => side(deg, s + (u - 0.5) * 0.026, y0 + 0.03 + (y1 - y0 - 0.06) * v, APOTHEM + dr + 0.034), { nu: 2, nv: 14, crumple: 0.006, pillow: 0.004, ragged: 0.006, lip: 0, seed: s + deg }), 'gold');
  }
  // The deck and the underside.
  const deck = (y: number, k: number) => (u: number, v: number): Out => {
    const a = u * Math.PI * 2, t = ((a + Math.PI / 8) % (Math.PI / 4)) - Math.PI / 8, r = (v * APOTHEM) / Math.cos(t);
    return [Math.sin(a) * r, y + k * (1 - v * v), Math.cos(a) * r];
  };
  add(sheet(deck(TOP + 0.02, 0.03), { nu: 96, nv: 20, crumple: 0.014, pillow: 0.016, ragged: 0, lip: 0, seed: 91 }), 'blanket');
  add(sheet(deck(BOTTOM + 0.02, -0.03), { nu: 64, nv: 12, crumple: 0.014, pillow: 0.012, ragged: 0, lip: 0, seed: 92 }), 'black');

  // ---------------------------------------------------------------- legs
  for (const [k, deg] of [0, 90, 180, 270].entries()) {
    // Footpad: an aluminium dish 0.94 m across in crinkled foil, pressed in on landing.
    const prof: [number, number][] = [[0, 0.02], [0.24, 0.02], [0.33, 0.05], [0.43, 0.13], [0.468, 0.17], [0.47, 0.19], [0.44, 0.19], [0.36, 0.145], [0.16, 0.135], [0, 0.14]];
    const at = (u: number, v: number): Out => {
      const f = v * (prof.length - 1), i = Math.min(prof.length - 2, Math.floor(f)), t = f - i;
      const r = prof[i][0] + (prof[i + 1][0] - prof[i][0]) * t, y = prof[i][1] + (prof[i + 1][1] - prof[i][1]) * t, a = u * Math.PI * 2;
      const c = side(deg, 0, 0, 4.09);
      return [c[0] + Math.sin(a) * r, 0.15 + y, c[2] + Math.cos(a) * r];
    };
    add(sheet(at, { nu: 56, nv: 27, crumple: 0.009, pillow: 0.006, ragged: 0, lip: 0, seed: 100 + k, from: side(deg, 0, 0.24, 4.09) }), 'pad');
  }
  for (const c of out.children) {
    const m = c as THREE.Mesh;
    m.castShadow = m.receiveShadow = true;
  }
  return out;
}

/** What the rover and the boots pass over or never reach: the contact probes and the painted plates. */
export function lmExtras(): THREE.Group {
  const out = lmDecals();
  // The probes of three legs (none under the ladder), folded out flat at the touchdown.
  for (const [k, deg] of [90, 180, 270].entries()) {
    const bend = (rnd(k + 1, 8) - 0.5) * 1.1, pts = [side(deg, 0.08, 0.3, 4.4), side(deg, 0.1 + bend * 0.4, 0.2, 4.85), side(deg, 0.1 + bend, 0.17, 5.6)];
    const m = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p))), 14, 0.013, 6), lmMaterial('metal'));
    m.castShadow = m.receiveShadow = true;
    out.add(m);
  }
  out.traverse((o) => (o.userData.passable = true));
  return out;
}

/** The flag and UNITED STATES, painted on a plate each and fixed to the blanket (AS15-88-11866). */
function lmDecals(): THREE.Group {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = '#b9b7ae';
  g.fillRect(0, 0, 256, 128);
  g.fillStyle = '#23252b';
  g.font = '700 50px Arial, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('UNITED', 128, 36, 236);
  g.fillText('STATES', 128, 94, 236);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  const out = new THREE.Group();
  for (const [map, w, h, y] of [[flagTexture(), 0.57, 0.3, 2.62], [t, 0.57, 0.285, 2.31]] as const) {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h, 6, 4), new THREE.MeshStandardMaterial({ map, color: 0xb8b8b8, roughness: 0.75 }));
    const P = m.geometry.getAttribute('position');
    for (let i = 0; i < P.count; i++) P.setZ(i, (soft(P.getX(i) * 6, P.getY(i) * 6, 7) - 0.5) * 0.012);
    m.geometry.computeVertexNormals();
    m.position.set(...side(315, 0.2, y, APOTHEM + 0.062));
    m.rotation.y = (315 * Math.PI) / 180;
    m.receiveShadow = true;
    out.add(m);
  }
  return out;
}
