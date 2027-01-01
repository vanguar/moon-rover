import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { TOUCH } from '../venus/device';
import { noise2, rng, smooth } from '../venus/noise';
import type { Ground } from './ground';
import { shadeMaterial, solidMaterial } from './shaders';

/**
 * Pebbles, cobbles and boulders of water ice, rounded by the river as in the Huygens picture: mostly 5 to 15 cm, in drifts with
 * bare ground between (blocks that fell from the hills are larger and sharper; those are invented). They stand in cells that are always sown alike; only those near the camera exist.
 */
const KINDS = 6;
interface Stone { x: number; y: number; z: number; s: number; top: number; kind: number; m: THREE.Matrix4; shade: THREE.Matrix4 }
interface Layer { cell: number; reach: number; fine: number; cells: Map<string, Stone[]>; small: boolean }
const CAP = TOUCH ? 1500 : 3000;
/** How finely the near, middling and far ones are built. */
const DETAIL = TOUCH ? [3, 2, 1] : [5, 3, 2];

const UP = new THREE.Vector3(0, 1, 0);

function body(kind: number, detail: number): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(1, detail);
  g.deleteAttribute('uv');
  g.deleteAttribute('normal');
  const q = mergeVertices(g, 1e-4), p = q.getAttribute('position'), v = new THREE.Vector3(), r = rng(kind, 5, 811);
  const flat = [0, 1, 2, 3, 4].map(() => ({ n: new THREE.Vector3(r() - 0.5, r() - 0.5, r() - 0.5).normalize(), d: (kind > 3 ? 0.50 : 0.66) + 0.26 * r() }));
  const sx = 0.85 + 0.45 * r(), sy = 0.5 + 0.25 * r(), sz = 0.75 + 0.3 * r();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i).normalize();
    // Lumps, then blunt facets where it once broke, long since ground round.
    const n = noise2(v.x * 1.1 + 7 * kind + 3, v.y * 1.1 + v.z * 0.7 + 9, 821) - 0.5, n2 = noise2(v.x * 2.6 + v.y + 40, v.z * 2.6 + 7 * kind, 822) - 0.5;
    const n3 = noise2(v.x * 6.1 + v.y * 3 + 50, v.z * 6.1 - v.y * 2 + 9 * kind, 823) - 0.5;
    v.multiplyScalar(1 + 0.36 * n + 0.14 * n2 + (kind > 3 ? 0.07 : 0.035) * n3);
    for (const f of flat) {
      const over = v.dot(f.n) - f.d;
      if (over > 0) v.addScaledVector(f.n, -over * (kind > 3 ? 0.90 : 0.66));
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
  private shade: { mesh: THREE.InstancedMesh; seeds: THREE.InstancedBufferAttribute; n: number };
  private meshes: { mesh: THREE.InstancedMesh; seeds: THREE.InstancedBufferAttribute; n: number }[] = [];
  private at = new THREE.Vector2(1e9, 0);
  private look = 9;

  constructor(private ground: Ground) {
    const disc = new THREE.CircleGeometry(1, 14).rotateX(-Math.PI / 2), marks = new THREE.InstancedBufferAttribute(new Float32Array(CAP * 4), 4), shades = new THREE.InstancedMesh(disc, shadeMaterial(), CAP);
    disc.setAttribute('aSeed', marks);
    shades.frustumCulled = false;
    (shades.material as THREE.ShaderMaterial).uniforms.uReach.value.set(this.layers[0].reach, this.layers[1].reach);
    this.shade = { mesh: shades, seeds: marks, n: 0 };
    this.group.add(shades);
    const mat = solidMaterial(true);
    mat.uniforms.uReach.value.set(this.layers[0].reach, this.layers[1].reach);
    for (const detail of DETAIL)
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
      const bed = g.kind(cx, cz, 0), dune = g.kind(cx, cz, 1), ice = g.kind(cx, cz, 2), patch = smooth(0.34, 0.66, 0.65 * noise2(cx / 9, cz / 15, 833) + 0.35 * noise2(cx / 3.7, cz / 5.1, 834)), [sx, sz] = g.slope(cx, cz, 2);
      const many = (l.small ? 1.1 + 17 * bed * patch + 4 * ice * patch : 0.8 + 21 * bed * patch + 5 * ice * Math.min(1, Math.hypot(sx, sz) * 2) * patch) * (1 - dune);
      const count = Math.floor(many + r());
      for (let k = 0; k < count; k++) {
        const x = (i + r()) * l.cell, z = (j + r()) * l.cell, u = r();
        // (s: about half their width.)
        let s = l.small ? 0.026 + 0.058 * u * u : 0.09 + (ice > 0.3 || (bed > 0.5 && z < -45) ? 0.55 * u ** 5 + 0.04 * u : 0.075 * u ** 2.4);
        const turn = r() * 6.283, tip = (r() - 0.5) * 0.5, tip2 = (r() - 0.5) * 0.5, kind = l.small || s < 0.2 ? Math.floor(r() * 4) : 4 + Math.floor(r() * (KINDS - 4)), sunk = 0.16 + 0.36 * r();
        // (The station stands clear, as in its own picture; the nearest stones lie before its camera.)
        const d = Math.hypot(x, z);
        if (d < 1.15) continue;
        if (d < 5) s = Math.min(s, 0.10);
        const y = g.height(x, z) + s * (0.45 - sunk);
        const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(tip, turn, tip2)), new THREE.Vector3(s, s, s));
        const [gx, gz] = g.slope(x, z, 0.3), lie = new THREE.Quaternion().setFromUnitVectors(UP, new THREE.Vector3(-gx, 1, -gz).normalize());
        const shade = new THREE.Matrix4().compose(new THREE.Vector3(x + s * 0.12, g.height(x, z) + 0.006, z - s * 0.10), lie, new THREE.Vector3(s * 2.0, 1, s * 2.0));
        out.push({ x, y, z, s, top: y + s * 0.55, kind, m, shade });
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
    const shade = this.shade;
    for (const m of [...this.meshes, shade]) m.n = 0;
    const fx = Math.sin(yaw), fz = Math.cos(yaw), side = Math.cos(Math.min(3.1, half + 0.32));
    for (const l of this.layers) {
      const n = Math.ceil(l.reach / l.cell), ci = Math.floor(x / l.cell), cj = Math.floor(z / l.cell);
      for (let j = cj - n; j <= cj + n; j++)
        for (let i = ci - n; i <= ci + n; i++) {
          const dx = (i + 0.5) * l.cell - x, dz = (j + 0.5) * l.cell - z, d = Math.hypot(dx, dz);
          if (d > l.reach || (d > l.cell * 1.6 && dx * fx + dz * fz < d * side)) continue;
          for (const q of this.sow(l, i, j)) {
            const far = Math.hypot(q.x - x, q.z - z);
            // (They shrink to nothing there: the vertex shader of solidMaterial.)
            if (far > (l.small ? l.reach : Math.min(l.reach, q.s * 420)) + 1.3) continue;
            const t = this.meshes[q.kind + (far < 3 + 26 * q.s ? 0 : far < 7 + 60 * q.s ? KINDS : 2 * KINDS)];
            if (far < 30 && shade.n < CAP) {
              shade.mesh.setMatrixAt(shade.n, q.shade);
              shade.seeds.setXYZW(shade.n++, 0, 0, 0, q.s);
            }
            if (t.n >= CAP) continue;
            t.mesh.setMatrixAt(t.n, q.m);
            t.seeds.setXYZW(t.n++, (q.x * 3.7) % 11, q.y - q.s * 0.35, (q.z * 2.9) % 13, q.s);
          }
        }
    }
    for (const t of [...this.meshes, shade]) {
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
