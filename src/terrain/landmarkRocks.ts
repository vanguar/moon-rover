import * as THREE from 'three';
import { mulberry32 } from './mulberry32';

/**
 * Two rocks Perseverance photographed near its landing place, modelled after the frames
 * themselves: "Harbor Seal Rock" (Mastcam-Z panorama of February 2021) and the smooth pitted
 * rock whose polished faces shine (Mastcam-Z, spring 2021). The side away from the camera
 * is not on the frames: it is made up in the same manner.
 */

type Field = (p: THREE.Vector3) => number;

function noise(seed: number): Field {
  const rnd = mulberry32(seed), N = 32, g = Float32Array.from({ length: N * N * N }, () => rnd() * 2 - 1);
  const at = (i: number, j: number, k: number) => g[((k & 31) * N + (j & 31)) * N + (i & 31)];
  const s = (t: number) => t * t * (3 - 2 * t), mix = (a: number, b: number, t: number) => a + (b - a) * t;
  return (p) => {
    const i = Math.floor(p.x), j = Math.floor(p.y), k = Math.floor(p.z), u = s(p.x - i), v = s(p.y - j), w = s(p.z - k);
    const f = (c: number) => mix(mix(at(i, j, c), at(i + 1, j, c), u), mix(at(i, j + 1, c), at(i + 1, j + 1, c), u), v);
    return mix(f(k), f(k + 1), w);
  };
}

/** The surface f = 0 (f < 0 inside) as a mesh of quads, one vertex per crossed cell (surface nets). */
function surface(f: Field, min: THREE.Vector3, max: THREE.Vector3, step: number): THREE.BufferGeometry {
  const nx = Math.ceil((max.x - min.x) / step) + 1, ny = Math.ceil((max.y - min.y) / step) + 1, nz = Math.ceil((max.z - min.z) / step) + 1;
  const v = new Float32Array(nx * ny * nz), id = new Int32Array(nx * ny * nz).fill(-1), p = new THREE.Vector3();
  const o = (i: number, j: number, k: number) => (k * ny + j) * nx + i;
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) v[o(i, j, k)] = f(p.set(min.x + i * step, min.y + j * step, min.z + k * step));
  const pos: number[] = [], ix: number[] = [];
  for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    let n = 0, x = 0, y = 0, z = 0;
    for (let a = 0; a < 8; a++) for (let b = 1; b < 8; b <<= 1) {
      if (a & b) continue;
      const c = a | b, va = v[o(i + (a & 1), j + ((a >> 1) & 1), k + (a >> 2))], vb = v[o(i + (c & 1), j + ((c >> 1) & 1), k + (c >> 2))];
      if (va < 0 === vb < 0) continue;
      const t = va / (va - vb);
      x += (a & 1) + (b === 1 ? t : 0);
      y += ((a >> 1) & 1) + (b === 2 ? t : 0);
      z += (a >> 2) + (b === 4 ? t : 0);
      n++;
    }
    if (!n) continue;
    id[o(i, j, k)] = pos.length / 3;
    pos.push(min.x + (i + x / n) * step, min.y + (j + y / n) * step, min.z + (k + z / n) * step);
  }
  const quad = (a: number, b: number, c: number, d: number, flip: boolean) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (flip) ix.push(a, c, b, a, d, c);
    else ix.push(a, b, c, a, c, d);
  };
  for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const s = v[o(i, j, k)] < 0;
    if (s !== v[o(i + 1, j, k)] < 0) quad(id[o(i, j - 1, k - 1)], id[o(i, j, k - 1)], id[o(i, j, k)], id[o(i, j - 1, k)], !s);
    if (s !== v[o(i, j + 1, k)] < 0) quad(id[o(i - 1, j, k - 1)], id[o(i - 1, j, k)], id[o(i, j, k)], id[o(i, j, k - 1)], !s);
    if (s !== v[o(i, j, k + 1)] < 0) quad(id[o(i - 1, j - 1, k)], id[o(i, j - 1, k)], id[o(i, j, k)], id[o(i - 1, j, k)], !s);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(ix);
  g.computeVertexNormals();
  return g;
}

/** The colour of every vertex, and the mark for the rock shader (aLow < 0: wind-polished, shines). */
function paint(g: THREE.BufferGeometry, mark: number, colour: (p: THREE.Vector3, n: THREE.Vector3, c: THREE.Color) => void): THREE.BufferGeometry {
  const a = g.getAttribute('position'), b = g.getAttribute('normal'), col = new Float32Array(a.count * 3);
  const p = new THREE.Vector3(), n = new THREE.Vector3(), c = new THREE.Color();
  for (let i = 0; i < a.count; i++) {
    colour(p.fromBufferAttribute(a, i), n.fromBufferAttribute(b, i), c);
    col.set([c.r, c.g, c.b], i * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aLow', new THREE.BufferAttribute(new Float32Array(a.count).fill(mark), 1));
  return g;
}

const smin = (a: number, b: number, k: number) => {
  const h = Math.max(0, k - Math.abs(a - b)) / k;
  return Math.min(a, b) - h * h * k * 0.25;
};

/** Harbor Seal Rock: a lifted head on a neck drawn back, a low lump before it, two skirts running down into the sand. Unit: its height; y = 0 is the sand, seen on the frame along -z. */
export function harborSealGeometry(): THREE.BufferGeometry {
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const n = noise(1701), q = new THREE.Vector3(), d = new THREE.Vector3();
  // Tapered limbs: ends, radii, flattening across the frame.
  const limbs: [THREE.Vector3, THREE.Vector3, number, number][] = [
    [V(-0.12, 0.36, 0), V(0.3, 0.9, -0.05), 0.2, 0.1], // the neck
    [V(0.28, 0.9, -0.05), V(0.38, 0.97, -0.02), 0.1, 0.085], // the head
    [V(0.28, 0.8, -0.06), V(0.34, 0.2, -0.1), 0.1, 0.24], // the back
    [V(0.3, 0.3, -0.08), V(0.95, 0.02, -0.12), 0.24, 0.07], // the skirt to the right
    [V(-0.16, 0.34, 0), V(-0.42, 0.2, 0.06), 0.17, 0.15], // the lump on the left
    [V(-0.4, 0.14, 0.05), V(-0.85, -0.04, 0.02), 0.13, 0.07],
    [V(0.36, 0.22, 0.02), V(-0.02, -0.05, 0.55), 0.17, 0.12], // the foot towards the viewer
  ];
  const f: Field = (p) => {
    let m = 9;
    for (const [a, b, ra, rb] of limbs) {
      d.copy(b).sub(a);
      const t = THREE.MathUtils.clamp(q.copy(p).sub(a).dot(d) / d.lengthSq(), 0, 1);
      m = smin(m, q.copy(p).sub(a).addScaledVector(d, -t).length() - (ra + (rb - ra) * t), 0.13);
    }
    // Facets and flutes the wind has cut: ridged noise.
    const r1 = Math.abs(n(q.copy(p).multiplyScalar(4.6))), r2 = Math.abs(n(q.copy(p).multiplyScalar(11).addScalar(7)));
    return m + 0.07 * (r1 - 0.3) + 0.028 * (r2 - 0.3) + 0.012 * n(q.copy(p).multiplyScalar(26));
  };
  const g = surface(f, V(-1.05, -0.2, -0.5), V(1.15, 1.15, 0.8), 0.026);
  return paint(g, 0, (p, nr, c) => {
    const low = p.y + 0.16 * n(q.copy(p).multiplyScalar(5).addScalar(3));
    c.setRGB(0.19, 0.18, 0.165).lerp(new THREE.Color(0.34, 0.235, 0.155), THREE.MathUtils.clamp(1 - THREE.MathUtils.smoothstep(low, 0.06, 0.34) + 0.25 * Math.max(0, nr.y - 0.7), 0, 1));
    c.multiplyScalar(0.95 + 0.25 * n(q.copy(p).multiplyScalar(9)));
  });
}

/** The pitted rock: a grey-green wedge polished by sand, dimpled all over, small deep holes with ochre dust in them. Unit: half its length. */
export function pittedRockGeometry(): THREE.BufferGeometry {
  const rnd = mulberry32(916), n = noise(916), q = new THREE.Vector3();
  // The outline seen from above on the frame (x right, z to the viewer), in half-lengths.
  const planes: [THREE.Vector3, number][] = ([
    [-0.55, 0.15, -0.82, 0.5], [0.12, 0.2, -1, 0.5], [0.85, 0.15, -0.5, 0.86], [1, 0.05, 0.45, 0.93], [0.15, 0.1, 1, 0.5], [-0.35, 0.12, 1, 0.55], [-1, 0.2, 0.25, 0.94],
    [0, 1, 0.1, 0.4], [-0.35, 1, 0.25, 0.42], [0.4, 1, -0.15, 0.48], [0.1, 1, -0.7, 0.5], [0, -1, 0, 0.2],
  ] as number[][]).map(([x, y, z, c]) => [new THREE.Vector3(x, y, z).normalize(), c]);
  const body = (p: THREE.Vector3) => {
    let e = 0;
    for (const [d, c] of planes) e += Math.exp((p.dot(d) - c) * 26);
    return Math.log(e) / 26;
  };
  // Points on the skin for the dimples and the holes.
  const skin = () => {
    const d = new THREE.Vector3(rnd() * 2 - 1, rnd() * 1.1 - 0.1, rnd() * 2 - 1).normalize();
    let t = 0;
    for (let k = 0; k < 40; k++) t -= body(q.copy(d).multiplyScalar(t)) * 0.8;
    return d.multiplyScalar(t);
  };
  const dimples = Array.from({ length: 130 }, () => ({ p: skin(), r: 0.07 + 0.12 * rnd() }));
  const holes = Array.from({ length: 34 }, () => ({ p: skin(), r: 0.032 + 0.05 * rnd() * rnd(), s: new THREE.Vector3(0.7 + 0.6 * rnd(), 1, 0.7 + 0.6 * rnd()) }));
  const f: Field = (p) => {
    let m = body(p) + 0.05 * n(q.copy(p).multiplyScalar(2.3)) + 0.012 * n(q.copy(p).multiplyScalar(7));
    if (m < -0.25 || m > 0.15) return m;
    let cut = 0;
    for (const o of dimples) {
      const d2 = o.p.distanceToSquared(p) / (o.r * o.r);
      if (d2 < 1) cut = Math.max(cut, o.r * 0.32 * (1 - d2));
    }
    m += cut;
    for (const h of holes) m = -smin(-m, q.copy(p).sub(h.p).divide(h.s).length() - h.r, 0.018);
    return m;
  };
  const g = surface(f, new THREE.Vector3(-1.15, -0.35, -0.75), new THREE.Vector3(1.15, 0.65, 0.75), 0.0145);
  return paint(g, -1, (p, nr, c) => {
    c.setRGB(0.175, 0.175, 0.138).multiplyScalar(0.95 + 0.22 * n(q.copy(p).multiplyScalar(5)) + 0.1 * n(q.copy(p).multiplyScalar(17)));
    // Dust stays in the holes and in the deeper dimples that look up.
    let dust = 0, deep = 0;
    holes.forEach((h, k) => {
      const inside = 1 - THREE.MathUtils.smoothstep(q.copy(p).sub(h.p).divide(h.s).length() / h.r + 0.45 * n(q.copy(p).multiplyScalar(14)), 0.9, 1.15);
      dust = Math.max(dust, inside);
      if (k % 3) deep = Math.max(deep, inside);
    });
    for (let k = 0; k < dimples.length; k += 4) dust = Math.max(dust, 0.75 * (1 - THREE.MathUtils.smoothstep(dimples[k].p.distanceTo(p) / dimples[k].r, 0.2, 0.75)) * Math.max(0, nr.y));
    dust = Math.max(dust, 0.3 * THREE.MathUtils.smoothstep(n(q.copy(p).multiplyScalar(1.6).addScalar(5)), 0.2, 0.7));
    c.lerp(new THREE.Color(0.36, 0.21, 0.115), dust).multiplyScalar(1 - 0.72 * deep);
  });
}
