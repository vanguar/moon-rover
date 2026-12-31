import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { TOUCH } from '../venus/device';
import { noise2, rng } from '../venus/noise';
import type { Ground } from './ground';
import { solidMaterial } from './shaders';

/**
 * Pebbles, cobbles and boulders of water ice, rounded by the river as in the Huygens picture (there up to some 15 cm;
 * the larger ones here are invented). They stand in cells that are always sown alike; only those near the camera exist.
 */
const KINDS = 6;
interface Stone { x: number; y: number; z: number; s: number; top: number; kind: number; m: THREE.Matrix4 }
interface Layer { cell: number; reach: number; fine: number; cells: Map<string, Stone[]>; small: boolean }
const CAP = TOUCH ? 1500 : 3000;

function body(kind: number, detail: number): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(1, detail);
  g.deleteAttribute('uv');
  g.deleteAttribute('normal');
  const q = mergeVertices(g, 1e-4), p = q.getAttribute('position'), v = new THREE.Vector3(), r = rng(kind, 5, 811);
  const flat = [0, 1, 2, 3, 4].map(() => ({ n: new THREE.Vector3(r() - 0.5, r() - 0.5, r() - 0.5).normalize(), d: 0.62 + 0.3 * r() }));
  const sx = 0.85 + 0.45 * r(), sy = 0.5 + 0.25 * r(), sz = 0.75 + 0.3 * r();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i).normalize();
    // Lumps, then blunt facets where it once broke, long since ground round.
    const n = noise2(v.x * 1.1 + 7 * kind + 3, v.y * 1.1 + v.z * 0.7 + 9, 821) - 0.5, n2 = noise2(v.x * 2.6 + v.y + 40, v.z * 2.6 + 7 * kind, 822) - 0.5;
    v.multiplyScalar(1 + 0.36 * n + 0.13 * n2);
    for (const f of flat) {
      const over = v.dot(f.n) - f.d;
      if (over > 0) v.addScaledVector(f.n, -over * 0.72);
    }
    p.setXYZ(i, v.x * sx, v.y * sy, v.z * sz);
  }
  q.computeVertexNormals();
  const c = p.count;
  q.setAttribute('aCol', new THREE.BufferAttribute(new Float32Array(c * 3).fill(0.3), 3));
  q.setAttribute('aMat', new THREE.BufferAttribute(new Float32Array(c * 3), 3));
  return q;
}

export class Stones {
  readonly group = new THREE.Group();
  private layers: Layer[] = [
    { cell: 3, reach: TOUCH ? 15 : 24, fine: 6, cells: new Map(), small: true },
    { cell: 9, reach: TOUCH ? 70 : 115, fine: 20, cells: new Map(), small: false },
  ];
  private meshes: { mesh: THREE.InstancedMesh; seeds: THREE.InstancedBufferAttribute; n: number }[] = [];
  private at = new THREE.Vector2(1e9, 0);
  private look = 9;

  constructor(private ground: Ground) {
    const mat = solidMaterial(true);
    for (const detail of [TOUCH ? 3 : 4, 1])
      for (let k = 0; k < KINDS; k++) {
        const g = body(k, detail), seeds = new THREE.InstancedBufferAttribute(new Float32Array(CAP * 4), 4);
        g.setAttribute('aSeed', seeds);
        const mesh = new THREE.InstancedMesh(g, mat, CAP);
        mesh.frustumCulled = false;
        mesh.count = 0;
        this.meshes.push({ mesh, seeds, n: 0 });
        this.group.add(mesh);
      }
  }

  private sow(l: Layer, i: number, j: number): Stone[] {
    const key = `${i},${j}`, had = l.cells.get(key);
    if (had) return had;
    const out: Stone[] = [], g = this.ground, r = rng(i, j, l.small ? 831 : 832), cx = (i + 0.5) * l.cell, cz = (j + 0.5) * l.cell;
    if (Math.abs(cx) < 245 && Math.abs(cz) < 245) {
      const bed = g.kind(cx, cz, 0), dune = g.kind(cx, cz, 1), ice = g.kind(cx, cz, 2), patch = noise2(cx / 14, cz / 14, 833), [sx, sz] = g.slope(cx, cz, 2);
      const many = (l.small ? 1.6 + 17 * bed * patch * 1.5 + 5 * ice * patch : 0.35 + 5 * bed * patch + 3.2 * ice * Math.min(1, Math.hypot(sx, sz) * 2) * patch) * (1 - dune);
      const count = Math.floor(many + r());
      for (let k = 0; k < count; k++) {
        const x = (i + r()) * l.cell, z = (j + r()) * l.cell, u = r();
        let s = l.small ? 0.035 + 0.085 * u * u : 0.15 + 0.40 * u ** 3.2 + (ice > 0.4 ? 0.12 * r() : 0);
        const turn = r() * 6.283, tip = (r() - 0.5) * 0.5, tip2 = (r() - 0.5) * 0.5, kind = Math.floor(r() * KINDS), sunk = 0.12 + 0.33 * r();
        // (The station stands clear, as in its own picture; the nearest stones lie before its camera.)
        const d = Math.hypot(x, z);
        if (d < 1.15) continue;
        if (d < 5) s = Math.min(s, 0.13);
        const y = g.height(x, z) + s * (0.45 - sunk);
        const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(tip, turn, tip2)), new THREE.Vector3(s, s, s));
        out.push({ x, y, z, s, top: y + s * 0.55, kind, m });
      }
    }
    if (l.cells.size > 4000) l.cells.clear();
    l.cells.set(key, out);
    return out;
  }

  /** What a foot meets at a point: the ground or a stone on it. */
  surface(x: number, z: number): number {
    let h = this.ground.height(x, z);
    const l = this.layers[1], ci = Math.floor(x / l.cell), cj = Math.floor(z / l.cell);
    for (let j = cj - 1; j <= cj + 1; j++)
      for (let i = ci - 1; i <= ci + 1; i++)
        for (const q of this.sow(l, i, j)) {
          const d2 = ((q.x - x) ** 2 + (q.z - z) ** 2) / (q.s * q.s * 0.85);
          if (d2 < 1) h = Math.max(h, q.y + (q.top - q.y) * Math.sqrt(1 - d2));
        }
    return h;
  }

  /** x, z of the camera and where it looks; half: half its field across, radians. */
  update(x: number, z: number, yaw: number, half: number): void {
    const turned = Math.abs(Math.atan2(Math.sin(yaw - this.look), Math.cos(yaw - this.look)));
    if ((x - this.at.x) ** 2 + (z - this.at.y) ** 2 < 1.4 && turned < 0.17) return;
    this.at.set(x, z);
    this.look = yaw;
    for (const m of this.meshes) m.n = 0;
    const fx = Math.sin(yaw), fz = Math.cos(yaw), side = Math.cos(Math.min(3.1, half + 0.32));
    for (const l of this.layers) {
      const n = Math.ceil(l.reach / l.cell), ci = Math.floor(x / l.cell), cj = Math.floor(z / l.cell);
      for (let j = cj - n; j <= cj + n; j++)
        for (let i = ci - n; i <= ci + n; i++) {
          const dx = (i + 0.5) * l.cell - x, dz = (j + 0.5) * l.cell - z, d = Math.hypot(dx, dz);
          if (d > l.reach || (d > l.cell * 1.6 && dx * fx + dz * fz < d * side)) continue;
          for (const q of this.sow(l, i, j)) {
            const far = Math.hypot(q.x - x, q.z - z);
            if (far > l.reach * (0.55 + 0.45 * ((q.x * 7.3) % 1 + 1) % 1) && far > l.reach * 0.6 && q.s < far * 0.004) continue;
            const t = this.meshes[q.kind + (far < l.fine * (0.5 + 2 * q.s) ? 0 : KINDS)];
            if (t.n >= CAP) continue;
            t.mesh.setMatrixAt(t.n, q.m);
            t.seeds.setXYZW(t.n++, (q.x * 3.7) % 11, q.y - q.s * 0.35, (q.z * 2.9) % 13, q.s);
          }
        }
    }
    for (const t of this.meshes) {
      t.mesh.count = t.n;
      t.mesh.visible = t.n > 0;
      t.mesh.instanceMatrix.clearUpdateRanges();
      t.mesh.instanceMatrix.addUpdateRange(0, t.n * 16);
      t.mesh.instanceMatrix.needsUpdate = true;
      t.seeds.clearUpdateRanges();
      t.seeds.addUpdateRange(0, t.n * 4);
      t.seeds.needsUpdate = true;
    }
  }
}
