import * as THREE from 'three';
import type { TerrainData } from '../terrain/TerrainData';
import { bakeByMaterial } from '../rover/models/kit';
import { applyWear, dentGeometry } from '../rover/models/wear';
import type { Solid } from './Hardware';

/**
 * What the landing of Mars 2020 left in Jezero (18 February 2021), at the places HiRISE
 * found it (PIA24333, registered to the game's orthophoto by tools/find_edl.py):
 *  - the backshell, crushed base-down at ~126 km/h, as Ingenuity photographed it on
 *    19 April 2022 (PIA25217-25219): the skirt split into petals, dark composite inside, the
 *    parachute can on top full of tangled bridle, fragments all round;
 *  - the descent stage, which flew off and crashed at full tilt; no close picture of it
 *    exists, so the wreck is a reconstruction from its known parts (docs/REALISM.md);
 *  - the sample tubes laid out at Three Forks (sols 653-690; PIA25340).
 */
type Rnd = () => number;
const rng = (seed: number): Rnd => {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x9e3779b9) >>> 0;
    let x = s;
    x = Math.imul(x ^ (x >>> 16), 0x21f0aaad);
    x = Math.imul(x ^ (x >>> 15), 0x735a2d97);
    return ((x ^ (x >>> 15)) >>> 0) / 4294967296;
  };
};
/** Smooth 1-D noise -1..1 from a few incommensurate sines. */
const ragged = (x: number, s: number) => (Math.sin(x * 1.7 + s) + 0.7 * Math.sin(x * 4.1 + s * 2.3) + 0.5 * Math.sin(x * 9.7 + s * 3.1) + 0.35 * Math.sin(x * 21.3 + s * 5.7)) / 2.55;

const std = (p: THREE.MeshStandardMaterialParameters) => new THREE.MeshStandardMaterial(p);
function materials() {
  return {
    /** Cork-like SLA-561V ablator under its white coating, dulled by entry and dust. */
    tps: std({ color: 0xb9a78f, roughness: 0.9 }),
    /** Graphite-epoxy face sheet of the inside. */
    carbon: std({ color: 0x25272b, roughness: 0.62, side: THREE.DoubleSide }),
    /** Broken edge: aluminium honeycomb and torn cork. */
    core: std({ color: 0x8b7357, roughness: 0.95, side: THREE.DoubleSide }),
    alu: std({ color: 0x8f9193, metalness: 0.85, roughness: 0.45 }),
    ti: std({ color: 0x86827c, metalness: 0.9, roughness: 0.38, side: THREE.DoubleSide }),
    black: std({ color: 0x141516, roughness: 0.7, side: THREE.DoubleSide }),
    soot: std({ color: 0x1d1916, roughness: 0.96, side: THREE.DoubleSide }),
    mli: std({ color: 0xc79a4c, metalness: 0.9, roughness: 0.34, side: THREE.DoubleSide }),
    rope: std({ color: 0x9c8d60, roughness: 0.9 }),
    white: std({ color: 0xd2cdc2, roughness: 0.6 }),
    tin: std({ color: 0xc9a14a, metalness: 0.95, roughness: 0.3 }),
  };
}
type Mats = ReturnType<typeof materials>;

/** A sheet with thickness: outer face, inner face and the torn rim between them. */
function shell(parent: THREE.Object3D, fn: (u: number, v: number, out: THREE.Vector3) => void, nu: number, nv: number, thick: number, outer: THREE.Material, inner: THREE.Material, edge: THREE.Material, closed = false): void {
  const P: THREE.Vector3[] = [], N: THREE.Vector3[] = [];
  const du = new THREE.Vector3(), dv = new THREE.Vector3(), e = 1e-3;
  for (let j = 0; j <= nv; j++)
    for (let i = 0; i <= nu; i++) {
      const u = i / nu, v = j / nv, p = new THREE.Vector3(), q = new THREE.Vector3();
      fn(u, v, p);
      fn(Math.min(1, u + e), v, du);
      fn(Math.max(0, u - e), v, q);
      du.sub(q);
      fn(u, Math.min(1, v + e), dv);
      fn(u, Math.max(0, v - e), q);
      dv.sub(q);
      P.push(p);
      N.push(new THREE.Vector3().crossVectors(dv, du).normalize());
    }
  const face = (sign: number, off: number) => {
    const pos: number[] = [], nor: number[] = [], idx: number[] = [];
    for (let k = 0; k < P.length; k++) {
      pos.push(P[k].x - N[k].x * off, P[k].y - N[k].y * off, P[k].z - N[k].z * off);
      nor.push(N[k].x * sign, N[k].y * sign, N[k].z * sign);
    }
    for (let j = 0; j < nv; j++)
      for (let i = 0; i < nu; i++) {
        const a = j * (nu + 1) + i, b = a + 1, c = a + nu + 1, d = c + 1;
        if (sign < 0) idx.push(a, b, c, b, d, c);
        else idx.push(a, c, b, b, c, d);
      }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setIndex(idx);
    return g;
  };
  const rim: number[] = [];
  const loop: number[] = [];
  for (let i = 0; i <= nu; i++) loop.push(i);
  if (!closed) for (let j = 1; j <= nv; j++) loop.push(j * (nu + 1) + nu);
  const back: number[] = [];
  for (let i = nu - (closed ? 0 : 1); i >= 0; i--) back.push(nv * (nu + 1) + i);
  if (!closed) for (let j = nv - 1; j >= 0; j--) back.push(j * (nu + 1));
  const quad = (a: number, b: number) => {
    const A = P[a], B = P[b], A2 = A.clone().addScaledVector(N[a], -thick), B2 = B.clone().addScaledVector(N[b], -thick);
    for (const p of [A, A2, B, B, A2, B2]) rim.push(p.x, p.y, p.z);
  };
  const chain = closed ? [loop, back] : [[...loop, ...back]];
  for (const c of chain) for (let i = 1; i < c.length; i++) quad(c[i - 1], c[i]);
  const eg = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(rim, 3));
  eg.computeVertexNormals();
  for (const [g, m] of [[face(1, 0), outer], [face(-1, thick), inner], [eg, edge]] as const) parent.add(new THREE.Mesh(g, m));
}

function tube(parent: THREE.Object3D, pts: THREE.Vector3[], r: number, mat: THREE.Material, seg: number, side = 6): void {
  parent.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), seg, r, side), mat));
}

/** A torn piece of the shell, lying hollow side up or down. */
function fragment(m: Mats, rnd: Rnd, size: number): THREE.Object3D {
  const g = new THREE.Group();
  const w = size * (0.35 + rnd() * 0.6), l = size, bow = 0.12 + rnd() * 0.22, s = rnd() * 50;
  shell(g, (u, v, o) => {
    const e1 = 1 + 0.22 * ragged(v * 5, s), e2 = 1 + 0.22 * ragged(u * 5, s + 9);
    const x = (u - 0.5) * w * e1, z = (v - 0.5) * l * e2;
    o.set(x, bow * (0.25 - (z / l) ** 2) * l + 0.04 * size * ragged(u * 2 + v * 3, s + 3), -z);
  }, 9, 9, Math.min(0.045, size * 0.07), m.tps, m.carbon, m.core);
  if (rnd() < 0.55) g.rotation.x = Math.PI + (rnd() - 0.5) * 0.4;
  else g.rotation.x = (rnd() - 0.5) * 0.5;
  g.rotation.z = (rnd() - 0.5) * 0.5;
  const y = new THREE.Group();
  y.add(g);
  y.rotation.y = rnd() * 6.28;
  return y;
}

/** Bent section of a truss or stringer. */
function strut(m: Mats, rnd: Rnd, len: number, r: number, mat: THREE.Material): THREE.Object3D {
  const g = new THREE.Group(), kink = 0.3 + rnd() * 0.4, a = (rnd() - 0.5) * len * 0.5;
  const pts = [new THREE.Vector3(-len / 2, 0, 0), new THREE.Vector3(-len * kink * 0.3, 0.02 * len, a * 0.4), new THREE.Vector3(len * 0.1, 0.05 * len, a), new THREE.Vector3(len / 2, 0.06 * len * rnd(), a * 0.3)];
  tube(g, pts, r, mat, 14, 8);
  for (const p of [pts[0], pts[3]]) {
    const f = new THREE.Mesh(new THREE.CylinderGeometry(r * 1.7, r * 1.5, r * 2.2, 10), m.alu);
    f.position.copy(p);
    f.rotation.z = Math.PI / 2;
    g.add(f);
  }
  return g;
}

function finish(g: THREE.Group, t: TerrainData, cx: number, cz: number, dust: number): THREE.Group {
  bakeByMaterial(g, new Set());
  const y = t.height(cx, cz);
  g.position.set(cx, y, cz);
  applyWear(g, { dust: { value: dust }, dustColor: new THREE.Color(0.42, 0.27, 0.17), lowY: 0.1, rootInv: { value: new THREE.Matrix4().makeTranslation(-cx, -y, -cz) }, blast: { value: 0.5 } });
  return g;
}

/** The backshell; `toward` = the parachute, where its bridle leads. */
export function buildBackshell(t: TerrainData, cx: number, cz: number, toward: { x: number; z: number }): THREE.Group {
  const g = new THREE.Group(), m = materials(), rnd = rng(24333), y0 = t.height(cx, cz);
  const ground = (x: number, z: number) => t.height(cx + x, cz + z) - y0;
  const body = new THREE.Group();
  // It lies a little askew, sunk where it dug in.
  body.rotation.set(0.05, 0, -0.07);
  body.position.y = -0.05;
  g.add(body);
  // Crown: the cone that held, down to where the skirt tore away.
  const crown: [number, number][] = [[0.6, 1.36], [0.66, 1.33], [0.97, 1.17], [1.0, 1.19], [1.05, 1.17], [1.09, 1.12], [1.34, 0.95], [1.6, 0.755]];
  const along = (v: number, o: { r: number; y: number }) => {
    const f = v * (crown.length - 1), i = Math.min(crown.length - 2, Math.floor(f)), k = f - i;
    o.r = crown[i][0] + (crown[i + 1][0] - crown[i][0]) * k;
    o.y = crown[i][1] + (crown[i + 1][1] - crown[i][1]) * k;
  };
  const ry = { r: 0, y: 0 };
  const dent = (a: number, r: number) => 0.035 * Math.exp(-(((a - 2.1) * 1.4) ** 2) - ((r - 1.3) * 3) ** 2) + 0.05 * Math.exp(-(((a - 4.6) * 1.8) ** 2) - ((r - 1.45) * 4) ** 2);
  shell(body, (u, v, o) => {
    const a = u * Math.PI * 2;
    along(v, ry);
    // (v = 1: the crease the skirt broke along.)
    const r = ry.r + (v > 0.99 ? 0.012 * ragged(Math.sin(a) * 4 + Math.cos(a) * 3, 3) : 0);
    o.set(Math.cos(a) * r, ry.y - dent(a, r), -Math.sin(a) * r);
  }, 120, 14, 0.05, m.tps, m.carbon, m.core, true);
  // Skirt: petals split along the stringers, bent out and flattened on the ground.
  const P = 17;
  let a0 = 0.2;
  const widths = Array.from({ length: P }, () => 0.45 + rnd() * 1.3), sum = widths.reduce((s, w) => s + w, 0);
  for (let k = 0; k < P; k++) {
    const w = (widths[k] / sum) * Math.PI * 2, a1 = a0 + w, s = rnd() * 40;
    const len = rnd() < 0.2 ? 0.2 + rnd() * 0.2 : 0.55 + rnd() * 0.35;
    const bend = 0.05 + rnd() ** 1.5 * 0.75, twist = (rnd() - 0.5) * 0.45, gap = rnd() < 0.35 ? 0.002 : 0.006 + rnd() * 0.03;
    const start = a0;
    shell(body, (u, v, o) => {
      const crack = gap * (0.2 + 1.8 * v) + 0.02 * v * ragged(v * 6, s + (u < 0.5 ? 0 : 7));
      const a = start + crack + (a1 - start - 2 * crack) * u;
      const L = len * (1 + (v > 0 ? 0.3 * ragged(u * 4, s) * v : 0)) * v;
      // The slope of the cone (0.75 rad) eases toward the ground as the petal bends out.
      const ang = 0.75 - bend * v + twist * (u - 0.5) * v;
      const r = 1.596 + L * Math.cos(ang);
      const y = Math.max(0.05 + 0.03 * ragged(u * 3 + v * 2, s + 5), 0.757 - L * Math.sin(ang) * 1.12);
      o.set(Math.cos(a) * r, y - dent(a, r), -Math.sin(a) * r);
    }, 10, 8, 0.045, m.tps, m.carbon, m.core);
    a0 = a1;
  }
  // Reaction-control ports: four pairs, black-ringed, a scarfed nozzle in each.
  const surf = (a: number, r: number, h: number) => {
    let i = 0;
    while (i < crown.length - 2 && crown[i + 1][0] < r) i++;
    const [r0, y1] = crown[i], [r1, y2] = crown[i + 1], k = (r - r0) / (r1 - r0);
    const n = new THREE.Vector3(y1 - y2, r1 - r0, 0).normalize();
    const p = new THREE.Vector3(r + n.x * h, y1 + (y2 - y1) * k + n.y * h, 0), Y = new THREE.Vector3(0, 1, 0);
    return { p: p.applyAxisAngle(Y, a), q: new THREE.Quaternion().setFromUnitVectors(Y, n.applyAxisAngle(Y, a)) };
  };
  const on = (geo: THREE.BufferGeometry, mat: THREE.Material, a: number, r: number, h: number) => {
    const s = surf(a, r, h), o = new THREE.Mesh(geo, mat);
    o.position.copy(s.p);
    o.quaternion.copy(s.q);
    body.add(o);
    return o;
  };
  for (let k = 0; k < 4; k++)
    for (const d of [-0.13, 0.13]) {
      const a = 0.5 + (k * Math.PI) / 2 + d * 1.6;
      on(new THREE.TorusGeometry(0.085, 0.022, 10, 28).rotateX(Math.PI / 2), m.black, a, 1.3, 0.012);
      on(new THREE.CircleGeometry(0.085, 28).rotateX(-Math.PI / 2), m.soot, a, 1.3, 0.006);
      on(new THREE.CylinderGeometry(0.05, 0.028, 0.05, 20, 1, true), m.ti, a, 1.3, 0.0);
    }
  // The bolted ring at the shoulder, vents, access covers, lifting points.
  for (let k = 0; k < 64; k++) on(new THREE.CylinderGeometry(0.011, 0.013, 0.014, 8), m.alu, (k / 64) * Math.PI * 2, 1.025, 0.008);
  for (let k = 0; k < 36; k++) on(new THREE.CylinderGeometry(0.009, 0.01, 0.012, 8), m.alu, (k / 36) * Math.PI * 2 + 0.05, 0.7, 0.006);
  for (const [a, r, w, h] of [[1.1, 1.22, 0.2, 0.13], [2.75, 1.2, 0.14, 0.2], [4.2, 1.25, 0.24, 0.12], [5.6, 1.2, 0.12, 0.12], [0.2, 0.84, 0.1, 0.08], [3.4, 0.83, 0.12, 0.08]]) {
    on(new THREE.BoxGeometry(h, 0.012, w), m.tps, a, r, 0.006);
    for (const [i, j] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const b = on(new THREE.CylinderGeometry(0.006, 0.006, 0.008, 6), m.alu, a, r, 0.015);
      b.position.add(new THREE.Vector3((i * h) / 2.5, 0, (j * w) / 2.5).applyQuaternion(b.quaternion));
    }
  }
  // Parachute can: open since the mortar fired, its lip bent.
  shell(body, (u, v, o) => {
    const a = u * Math.PI * 2, r = 0.5 - 0.05 * v + (v < 0.01 ? 0.02 : 0);
    o.set(Math.cos(a) * r, 1.33 + 0.46 * (1 - v) - (v < 0.2 ? 0.07 * Math.max(0, Math.sin(a * 1 + 0.6)) ** 3 : 0), -Math.sin(a) * r);
  }, 72, 6, 0.025, m.tps, m.black, m.alu, true);
  body.add(new THREE.Mesh(new THREE.TorusGeometry(0.61, 0.025, 10, 72).rotateX(Math.PI / 2).translate(0, 1.355, 0), m.alu));
  body.add(new THREE.Mesh(new THREE.CircleGeometry(0.62, 48).rotateX(-Math.PI / 2).translate(0, 1.34, 0), m.black));
  // The bridle: a heap of webbing in the can, looping over its lip.
  const heap: THREE.Vector3[] = [];
  let ha = 0;
  for (let i = 0; i < 90; i++) {
    ha += 0.9 + rnd() * 1.5;
    const r = 0.1 + 0.33 * Math.sqrt(rnd());
    heap.push(new THREE.Vector3(Math.cos(ha) * r, 1.42 + 0.44 * rnd() * (1.25 - r * 1.6) + 0.12 * (i / 90), Math.sin(ha) * r));
  }
  tube(body, heap, 0.013, m.rope, 900, 7);
  // Out of the can, over the shell and away to the parachute: three legs and the riser.
  const dir = new THREE.Vector2(toward.x - cx, toward.z - cz).normalize(), sd = new THREE.Vector2(-dir.y, dir.x);
  for (let k = 0; k < 3; k++) {
    const o = (k - 1) * 0.3, pts: THREE.Vector3[] = [];
    for (const [d, y] of [[0.1, 1.72], [0.42, 1.9], [0.62, 1.72], [0.85, 1.29], [1.2, 1.09], [1.62, 0.8], [2.05, 0.5], [2.45, 0.16], [2.8, -1], [3.25, -1]]) {
      const w = (o + 0.09 * Math.sin(d * 5 + k * 2)) * Math.min(1, d / 1.2) * (d > 2.7 ? (3.4 - d) * 1.2 : 1);
      const x = dir.x * d + sd.x * w, z = dir.y * d + sd.y * w;
      pts.push(new THREE.Vector3(x, y < 0 ? ground(x, z) + 0.02 : y, z));
    }
    tube(g, pts, 0.012, m.rope, 90, 7);
  }
  // Wreckage thrown round: mostly near, a few pieces far; long composite strips among it.
  for (let k = 0; k < 58; k++) {
    const d = 2.3 + 13 * rnd() ** 1.9, a = rnd() * Math.PI * 2 + 0.5 * Math.sin(k), x = Math.cos(a) * d, z = Math.sin(a) * d;
    const size = Math.min(1.0, 0.09 * (1 - rnd() * 0.97) ** (-1 / 1.5));
    let o: THREE.Object3D;
    if (rnd() < 0.72) o = fragment(m, rnd, size);
    else if (rnd() < 0.5) {
      o = strut(m, rnd, 0.35 + rnd() * 0.7, 0.012 + rnd() * 0.012, rnd() < 0.5 ? m.carbon : m.alu);
      o.rotation.y = rnd() * 6.28;
    } else {
      o = new THREE.Group();
      const s = rnd() * 30, L = 0.5 + rnd() * 0.8;
      shell(o, (u, v, q) => q.set((u - 0.5) * 0.14 * (1 + 0.2 * ragged(v * 4, s)), 0.1 * Math.sin(v * Math.PI) * L, -(v - 0.5) * L), 4, 16, 0.012, m.carbon, m.carbon, m.core);
      o.rotation.y = rnd() * 6.28;
    }
    o.position.set(x, ground(x, z) + 0.015 + size * 0.04, z);
    g.add(o);
  }
  const solids: Solid[] = [{ x: 0, z: 0, r: 1.62, h: 1.25 }, { x: 0, z: 0, r: 2.15, h: 0.3 }];
  g.userData.solids = solids;
  return finish(g, t, cx, cz, 0.95);
}

/** The descent stage where it fell, wreckage thrown on along its flight, `heading` (x, z). */
export function buildDescentStage(t: TerrainData, cx: number, cz: number, heading: { x: number; z: number }): THREE.Group {
  const g = new THREE.Group(), m = materials(), rnd = rng(1462), y0 = t.height(cx, cz);
  const h = new THREE.Vector2(heading.x, heading.z).normalize(), s = new THREE.Vector2(-h.y, h.x);
  const solids: Solid[] = [];
  g.userData.solids = solids;
  /** On the ground `a` m on along the flight, `b` m across. */
  const put = (o: THREE.Object3D, a: number, b: number, y: number, solid?: { r: number; h: number }) => {
    const x = h.x * a + s.x * b, z = h.y * a + s.y * b;
    o.position.set(x, t.height(cx + x, cz + z) - y0 + y, z);
    g.add(o);
    if (solid) solids.push({ x, z, ...solid });
  };
  // The main frame, folded on impact: two bent ring beams and what is left of the truss.
  const frame = new THREE.Group();
  for (const [r, y, k] of [[1.25, 0.18, 1.9], [1.05, 0.72, 4.4]]) {
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= 16; i++) {
      const a = (i / 16) * 5.2 + k;
      pts.push(new THREE.Vector3(Math.cos(a) * r * (1 + 0.16 * ragged(a, k)), y + 0.22 * ragged(a * 1.3, k + 4), Math.sin(a) * r * (0.72 + 0.12 * ragged(a, k + 8))));
    }
    tube(frame, pts, 0.045, m.soot, 90, 10);
  }
  for (let k = 0; k < 11; k++) {
    const a = k * 0.6 + rnd() * 0.3, b = a + (rnd() - 0.5) * 1.2;
    tube(frame, [new THREE.Vector3(Math.cos(a) * 1.2, 0.12, Math.sin(a) * 0.85), new THREE.Vector3(Math.cos((a + b) / 2) * (0.9 + rnd() * 0.5), 0.45 + rnd() * 0.2, Math.sin((a + b) / 2) * 0.8), new THREE.Vector3(Math.cos(b) * 1.0, 0.75 + rnd() * 0.2, Math.sin(b) * 0.72)], 0.024, rnd() < 0.5 ? m.soot : m.ti, 16, 8);
  }
  const deck = new THREE.Group();
  shell(deck, (u, v, o) => o.set((u - 0.5) * 1.7 * (1 + 0.12 * ragged(v * 4, 2)), 0.16 * ragged(u * 2 + v, 6) + 0.25 * u * u, -(v - 0.5) * 1.2 * (1 + 0.12 * ragged(u * 4, 5))), 18, 14, 0.03, m.soot, m.soot, m.core);
  deck.position.y = 0.42;
  deck.rotation.set(0.2, 0.4, 0.25);
  frame.add(deck);
  frame.rotation.set(0.1, 0.7, -0.12);
  put(frame, 0, 0, -0.08, { r: 1.25, h: 0.8 });
  // Three hydrazine tanks (titanium, ~1 m): one burst open, two thrown on, dented.
  for (const [a, b, open] of [[3.4, -1.6, 1], [7.8, 2.3, 0], [12.6, -0.6, 0]]) {
    const o = new THREE.Group();
    shell(o, (u, v, q) => {
      const az = u * Math.PI * 2, end = open ? 1.75 + 0.35 * ragged(Math.cos(az) * 3 + Math.sin(az) * 2, 4) : Math.PI - 0.02, th = 0.02 + (end - 0.02) * v;
      const d = 0.49 * (1 - 0.16 * Math.exp(-((th - 1.1) ** 2) * 5 - ((az - 2) ** 2) * 1.5) - 0.1 * Math.exp(-((th - 1.9) ** 2) * 7 - ((az - 4.4) ** 2) * 2) + (open && v > 0.8 ? (v - 0.8) * 0.5 * (0.5 + 0.5 * ragged(az * 2, 8)) : 0));
      q.set(Math.sin(th) * Math.cos(az) * d, Math.cos(th) * d, -Math.sin(th) * Math.sin(az) * d);
    }, 48, 28, 0.008, m.ti, open ? m.soot : m.ti, m.ti, true);
    o.add(new THREE.Mesh(new THREE.TorusGeometry(0.492, 0.012, 8, 48).rotateX(Math.PI / 2), m.ti));
    const boss = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 0.08, 14), m.alu);
    boss.position.y = 0.5;
    o.add(boss);
    o.rotation.set(1.1 + a * 0.3, b, 0.7 + a);
    put(o, a, b, 0.36, { r: 0.45, h: 0.8 });
  }
  // Eight Mars Lander Engines: chamber, feed elbow and a crumpled bell.
  for (let k = 0; k < 8; k++) {
    const o = new THREE.Group();
    const bell = 0.16 + 0.04 * rnd(), sd = rnd() * 9;
    shell(o, (u, v, q) => {
      const az = u * Math.PI * 2, r = (0.055 + (bell - 0.055) * Math.sqrt(v)) * (1 + 0.14 * v * ragged(Math.cos(az) * 2 + Math.sin(az), sd));
      q.set(Math.cos(az) * r, -0.32 * v, -Math.sin(az) * r);
    }, 28, 10, 0.005, m.ti, m.soot, m.ti, true);
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, y: number) => {
      const p = new THREE.Mesh(geo, mat);
      p.position.y = y;
      o.add(p);
    };
    add(new THREE.CylinderGeometry(0.075, 0.06, 0.18, 18), m.ti, 0.09);
    add(new THREE.CylinderGeometry(0.095, 0.095, 0.02, 18), m.alu, 0.18);
    add(new THREE.CylinderGeometry(0.04, 0.05, 0.12, 12), m.alu, 0.25);
    tube(o, [new THREE.Vector3(0, 0.3, 0), new THREE.Vector3(0.05, 0.4, 0.02), new THREE.Vector3(0.18, 0.42, 0.1 * rnd()), new THREE.Vector3(0.3, 0.36 + 0.1 * rnd(), 0.12)], 0.012, m.ti, 14, 7);
    o.rotation.set(1.2 + rnd() * 0.7, rnd() * 6.28, rnd() * 0.8, 'YXZ');
    put(o, (rnd() - 0.2) * 17, (rnd() - 0.5) * 10, 0.12);
  }
  // Avionics and valve boxes torn off the frame: dented housings, cooling ribs, plugs.
  for (let k = 0; k < 6; k++) {
    const o = new THREE.Group(), w = 0.24 + rnd() * 0.2, hh = 0.12 + rnd() * 0.1, d = 0.2 + rnd() * 0.14, sk = (rnd() - 0.5) * 0.35;
    const box = dentGeometry(new THREE.BoxGeometry(w, hh, d, 14, 8, 12), 900 + k * 37, 5, 0.03, 0.12).applyMatrix4(new THREE.Matrix4().makeShear(sk, 0, 0, 0, 0, 0));
    box.computeVertexNormals();
    o.add(new THREE.Mesh(box, k % 2 ? m.alu : m.soot));
    for (let i = 0; i < 7; i++) o.add(new THREE.Mesh(new THREE.BoxGeometry(w * 0.9, 0.022, 0.005).translate(0, hh / 2 + 0.01, (i / 6 - 0.5) * d * 0.85), m.alu));
    for (let i = 0; i < 3; i++) o.add(new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.03, 12).rotateX(Math.PI / 2).translate((i - 1) * w * 0.27, 0, d / 2 + 0.012), m.ti));
    for (let i = 0; i < 4; i++) {
      const a = (i - 1.5) * w * 0.2, L = 0.25 + rnd() * 0.4;
      tube(o, [new THREE.Vector3(a, 0, d / 2), new THREE.Vector3(a * 1.3, -hh * 0.2, d / 2 + L * 0.3), new THREE.Vector3(a * 2 + (rnd() - 0.5) * 0.3, -hh * 0.42, d / 2 + L * 0.7), new THREE.Vector3(a * 2 + (rnd() - 0.5) * 0.4, -hh * 0.45, d / 2 + L)], 0.004, i % 2 ? m.mli : m.black, 14, 5);
    }
    o.rotation.set((rnd() - 0.5) * 0.4, rnd() * 6.28, (rnd() - 0.5) * 0.5, 'YXZ');
    put(o, -1 + rnd() * 12, (rnd() - 0.5) * 6, hh * 0.4);
  }
  // Struts, panels and torn insulation, strewn mostly onward in a widening fan.
  for (let k = 0; k < 90; k++) {
    const a = -3 + 34 * rnd() ** 1.7, b = (rnd() - 0.5) * (4 + a * 0.55), w = rnd();
    let o: THREE.Object3D, y = 0.03;
    if (w < 0.36) {
      o = strut(m, rnd, 0.3 + rnd() * 0.9, 0.012 + rnd() * 0.016, rnd() < 0.55 ? m.soot : m.ti);
      o.rotation.y = rnd() * 6.28;
    } else {
      o = new THREE.Group();
      const L = 0.1 + 0.55 * rnd() ** 2, sd = rnd() * 60, foil = w > 0.72, inner = new THREE.Group();
      const rough = foil ? 0.3 : 0.07;
      shell(inner, (u, v, q) => q.set((u - 0.5) * L * (1 + 0.3 * ragged(v * 5, sd)), rough * L * ragged(u * 3 + v * 2, sd + 2) + (foil ? 0.1 * L * ragged(u * 7 - v * 6, sd + 4) : 0), -(v - 0.5) * L * 0.75 * (1 + 0.3 * ragged(u * 5, sd + 1))), foil ? 14 : 8, foil ? 12 : 7, foil ? 0.002 : 0.014, foil ? m.mli : rnd() < 0.6 ? m.soot : m.alu, foil ? m.black : m.alu, foil ? m.mli : m.core);
      inner.rotation.set((rnd() - 0.5) * 0.5, 0, (rnd() - 0.5) * 0.5);
      o.add(inner);
      o.rotation.y = rnd() * 6.28;
      y = 0.02 + L * 0.12;
    }
    put(o, a, b, y);
  }
  return finish(g, t, cx, cz, 0.6);
}

/** Sample tubes where the rover dropped them (world x, z); the group sits at the first. */
export function buildTubes(t: TerrainData, at: { x: number; z: number }[]): THREE.Group {
  const g = new THREE.Group(), m = materials(), rnd = rng(653), c = at[0], y0 = t.height(c.x, c.z);
  // 18.6 cm: white-coated titanium in the middle, titanium-nitride gold ends, the seal.
  const parts: [number, number, number, keyof Mats][] = [
    [-0.093, 0.022, 0.0095, 'tin'], [-0.071, 0.005, 0.0118, 'ti'], [-0.066, 0.098, 0.0108, 'white'], [0.032, 0.006, 0.0125, 'tin'],
    [0.038, 0.022, 0.0112, 'white'], [0.06, 0.004, 0.0128, 'ti'], [0.064, 0.02, 0.0105, 'black'], [0.084, 0.009, 0.0085, 'ti'],
  ];
  at.forEach((p, i) => {
    const o = new THREE.Group();
    for (const [x, l, r, mat] of parts) o.add(new THREE.Mesh(new THREE.CylinderGeometry(r, r, l, 24).rotateZ(Math.PI / 2).translate(x + l / 2, 0, 0), m[mat]));
    // Flutes and the serial-number band of the shaft.
    for (let k = 0; k < 6; k++) o.add(new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.0006, 0.0016).translate(-0.03, 0.0109, 0).applyMatrix4(new THREE.Matrix4().makeRotationX((k * Math.PI) / 3)), m.ti));
    o.rotation.set(rnd() * 6, rnd() * 6.28, (rnd() - 0.5) * 0.12, 'YXZ');
    const x = p.x - c.x, z = p.z - c.z;
    o.position.set(x, t.height(p.x, p.z) - y0 + 0.011, z);
    g.add(o);
    void i;
  });
  g.userData.solids = [];
  return finish(g, t, c.x, c.z, 0.12);
}
