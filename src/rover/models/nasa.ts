import * as THREE from 'three';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { mulberry32 } from '../../terrain/mulberry32';
import { dataUrl } from '../../version';
import { realisticLmMaterials } from './lmMaterials';
import { bakeByMaterial, type RoverAnimState, type RoverModel, type WheelVisual } from './kit';

/**
 * Official NASA 3D models (NASA 3D Resources, github.com/nasa/NASA-3D-Resources,
 * free for any use): the Apollo Lunar Module, Perseverance and Ingenuity. They are
 * loaded once (Draco-compressed glTF) and cloned; rover wheels are split out of the
 * merged wheel mesh so each one spins and steers with the physics.
 */
const BASE = import.meta.env.BASE_URL;
const cache = new Map<string, Promise<GLTF>>();
const ready = new Map<string, GLTF>();
let loader: GLTFLoader | null = null;

export type NasaModel = 'lm' | 'perseverance' | 'ingenuity';

export function loadNasaModel(name: NasaModel): Promise<GLTF> {
  let p = cache.get(name);
  if (!p) {
    if (!loader) {
      const draco = new DRACOLoader();
      draco.setDecoderPath(`${BASE}draco/`);
      loader = new GLTFLoader();
      loader.setDRACOLoader(draco);
    }
    // A dropped connection (Wi-Fi hiccup, the site being redeployed) is retried, as the
    // terrain data are; a final failure is forgotten so a later call tries again.
    const url = dataUrl(`${BASE}models/${name}.glb`);
    const l = loader;
    p = (async () => {
      for (let attempt = 1; ; attempt++) {
        try {
          const g = await l.loadAsync(url);
          ready.set(name, g);
          return g;
        } catch (e) {
          if (attempt >= 4) {
            cache.delete(name);
            throw e;
          }
          await new Promise((r) => setTimeout(r, 800 * attempt));
        }
      }
    })();
    cache.set(name, p);
  }
  return p;
}

export function nasaModel(name: NasaModel): GLTF | undefined {
  return ready.get(name);
}

function prepare(o: THREE.Object3D): void {
  o.traverse((m) => {
    const mesh = m as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const mat of mats) {
      const s = mat as THREE.MeshStandardMaterial;
      // Vacuum / thin air: reflections come from the environment map (sunlit ground, black sky).
      if (s.isMeshStandardMaterial) s.envMapIntensity = 1;
      // Lens glass: one transmissive material in view makes three.js draw the whole opaque
      // scene a second time into a multisampled buffer. The panes are a few cm wide: plain
      // alpha-blended glass with the same reflections looks the same.
      const glass = mat as THREE.MeshPhysicalMaterial;
      if (glass.isMeshPhysicalMaterial && glass.transmission > 0) {
        glass.transmission = 0;
        glass.transparent = true;
        glass.opacity = 0.35;
        glass.depthWrite = false;
      }
    }
  });
}

/** Apollo LM (both stages, as at the end of the EVAs), real size: 7.0 m tall, 9.4 m across the footpads. */
export function buildLunarModule(): THREE.Object3D | null {
  const g = nasaModel('lm');
  if (!g) return null;
  const o = g.scene.clone(true);
  o.scale.setScalar(1.42);
  // 134 separate parts → one mesh per material (12 draw calls instead of ~270 with shadows).
  const holder = new THREE.Group();
  holder.add(o);
  bakeByMaterial(holder, new Set());
  prepare(holder);
  realisticLmMaterials(holder);
  return holder;
}

/**
 * Perseverance wheel centres in the chassis frame (x left, z forward), measured on
 * the NASA model (clusters of the merged wheel mesh); used by the physics spec.
 */
export const PERSE_GLB_WHEELS: [number, number][] = [
  [1.15, 1.07], [-1.15, 1.07], [1.15, 0.04], [-1.15, 0.04], [1.15, -1.13], [-1.15, -1.13],
];
export const PERSE_GLB_AXLE = -0.4;
const PERSE_WHEEL_Y = 0.2625; // wheel centre above the model's ground plane
/** Pivots of its suspension (left side, chassis frame), measured on the model: the rocker's big hub and the bogie's pin. */
export const PERSE_GLB_LINKAGE = { rocker: [0.8, 0.23, 0.21] as [number, number, number], bogie: [0.8, 0.0, -0.54] as [number, number, number] };

/** Split every mesh under `src` into per-wheel geometries (triangles nearest each centre). */
function splitWheels(src: THREE.Object3D, centres: THREE.Vector3[], radius: number): THREE.Group[] {
  const out = centres.map(() => new THREE.Group());
  src.updateMatrixWorld(true);
  const meshes: THREE.Mesh[] = [];
  src.traverse((m) => {
    if ((m as THREE.Mesh).isMesh) meshes.push(m as THREE.Mesh);
  });
  for (const mesh of meshes) {
    const geo = mesh.geometry.index ? mesh.geometry : mesh.geometry;
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const idx = geo.index;
    const triCount = idx ? idx.count / 3 : pos.count / 3;
    const mw = mesh.matrixWorld;
    const buckets: number[][] = centres.map(() => []);
    const keep: number[] = [];
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    for (let t = 0; t < triCount; t++) {
      const i0 = idx ? idx.getX(t * 3) : t * 3, i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1, i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
      a.fromBufferAttribute(pos, i0).applyMatrix4(mw);
      b.fromBufferAttribute(pos, i1).applyMatrix4(mw);
      c.fromBufferAttribute(pos, i2).applyMatrix4(mw);
      const cx = (a.x + b.x + c.x) / 3, cy = (a.y + b.y + c.y) / 3, cz = (a.z + b.z + c.z) / 3;
      let best = -1, bd = radius * radius;
      for (let k = 0; k < centres.length; k++) {
        const w = centres[k];
        const d = (cx - w.x) ** 2 + (cy - w.y) ** 2 + (cz - w.z) ** 2;
        if (d < bd) { bd = d; best = k; }
      }
      if (best >= 0) buckets[best].push(i0, i1, i2);
      else keep.push(i0, i1, i2);
    }
    const make = (list: number[], offset: THREE.Vector3) => {
      const g = new THREE.BufferGeometry();
      const p = new Float32Array(list.length * 3);
      const nrm = geo.getAttribute('normal') as THREE.BufferAttribute | undefined;
      const uv = geo.getAttribute('uv') as THREE.BufferAttribute | undefined;
      const n = nrm ? new Float32Array(list.length * 3) : null;
      const u = uv ? new Float32Array(list.length * 2) : null;
      const nm = new THREE.Matrix3().getNormalMatrix(mw);
      const v = new THREE.Vector3();
      list.forEach((vi, j) => {
        v.fromBufferAttribute(pos, vi).applyMatrix4(mw).sub(offset);
        p.set([v.x, v.y, v.z], j * 3);
        if (n && nrm) {
          v.fromBufferAttribute(nrm, vi).applyMatrix3(nm).normalize();
          n.set([v.x, v.y, v.z], j * 3);
        }
        if (u && uv) u.set([uv.getX(vi), uv.getY(vi)], j * 2);
      });
      g.setAttribute('position', new THREE.BufferAttribute(p, 3));
      if (n) g.setAttribute('normal', new THREE.BufferAttribute(n, 3));
      if (u) g.setAttribute('uv', new THREE.BufferAttribute(u, 2));
      return new THREE.Mesh(g, mesh.material);
    };
    buckets.forEach((list, k) => {
      if (list.length) out[k].add(make(list, centres[k]));
    });
    // The rest of this mesh (suspension parts that share it) stays on the chassis.
    if (keep.length) {
      const rest = make(keep, new THREE.Vector3());
      rest.name = `${mesh.name}-rest`;
      src.parent?.add(rest);
    }
    mesh.removeFromParent();
  }
  return out;
}

/** What a piece of the suspension moves with. */
type Limb = 'bar' | `${'rocker' | 'bogie' | 'front' | 'rear'}${'L' | 'R'}`;

/**
 * The model's suspension is one fixed mesh: taken apart into its connected pieces, sorted by
 * where they are, and put together again as links that follow the wheels - the differential
 * bar on the deck, and on each side the rocker, the bogie and the forks of the two steered
 * wheels. One material for all (its greys go into the vertex colours): nine draw calls.
 */
class PerseSuspension {
  readonly group = new THREE.Group();
  private limbs = new Map<Limb, THREE.Group>();
  private v = new THREE.Vector3();
  private q = new THREE.Quaternion();
  private static readonly X = new THREE.Vector3(1, 0, 0);
  private static readonly Y = new THREE.Vector3(0, 1, 0);

  /** `src`: the mesh in its place on the model, whose root is at the origin (chassis frame). */
  constructor(src: THREE.Object3D) {
    const pieces = new Map<Limb, { p: number[]; n: number[]; c: number[] }>();
    const a = new THREE.Vector3(), nm = new THREE.Matrix3();
    src.updateWorldMatrix(true, true);
    src.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const pos = mesh.geometry.getAttribute('position'), nor = mesh.geometry.getAttribute('normal'), ix = mesh.geometry.index;
      const count = ix ? ix.count : pos.count, at = (i: number) => (ix ? ix.getX(i) : i);
      nm.getNormalMatrix(mesh.matrixWorld);
      // Connected pieces: vertices at the same place are one (union-find).
      const same = new Map<string, number>(), id = new Int32Array(pos.count), P: number[] = [];
      for (let i = 0; i < pos.count; i++) {
        a.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
        const key = `${Math.round(a.x * 2000)},${Math.round(a.y * 2000)},${Math.round(a.z * 2000)}`;
        let k = same.get(key);
        if (k === undefined) {
          same.set(key, (k = P.length / 3));
          P.push(a.x, a.y, a.z);
        }
        id[i] = k;
      }
      const up = Array.from({ length: P.length / 3 }, (_, i) => i);
      const find = (i: number) => {
        while (up[i] !== i) i = up[i] = up[up[i]];
        return i;
      };
      for (let t = 0; t < count; t += 3) {
        const r = find(id[at(t)]);
        up[find(id[at(t + 1)])] = r;
        up[find(id[at(t + 2)])] = r;
      }
      const boxes = new Map<number, THREE.Box3>();
      for (let i = 0; i < up.length; i++) {
        const r = find(i);
        if (!boxes.has(r)) boxes.set(r, new THREE.Box3());
        boxes.get(r)!.expandByPoint(a.set(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]));
      }
      const grey = (mesh.material as THREE.MeshStandardMaterial).color ?? new THREE.Color(0.3, 0.3, 0.3);
      for (let t = 0; t < count; t++) {
        const limb = PerseSuspension.limbOf(boxes.get(find(id[at(t - (t % 3))]))!);
        let out = pieces.get(limb);
        if (!out) pieces.set(limb, (out = { p: [], n: [], c: [] }));
        const k = id[at(t)] * 3;
        out.p.push(P[k], P[k + 1], P[k + 2]);
        a.fromBufferAttribute(nor, at(t)).applyMatrix3(nm).normalize();
        out.n.push(a.x, a.y, a.z);
        // (The differential bar is dark grey, not white: PIA24421, PIA24422.)
        const dim = limb === 'bar' ? 0.3 : 1;
        out.c.push(grey.r * dim, grey.g * dim, grey.b * dim);
      }
    });
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.75, roughness: 0.45 });
    for (const [limb, d] of pieces) {
      const origin = this.rest(limb), g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(d.p, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(d.n, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(d.c, 3));
      g.translate(-origin.x, -origin.y, -origin.z);
      const whole = mergeVertices(g, 1e-4), m = new THREE.Mesh(whole, mat), holder = new THREE.Group();
      g.dispose();
      m.castShadow = m.receiveShadow = true;
      holder.position.copy(origin);
      holder.add(m);
      this.group.add(holder);
      this.limbs.set(limb, holder);
    }
  }

  /** Sorted by the piece's box (chassis frame). */
  private static limbOf(b: THREE.Box3): Limb {
    const x = (b.min.x + b.max.x) / 2, z = (b.min.z + b.max.z) / 2, side = x > 0 ? 'L' : 'R', top = b.max.y;
    const out = Math.max(Math.abs(b.min.x), Math.abs(b.max.x));
    if (out < 0.68 && top > 0.24 && (Math.abs(x) < 0.55 || z < -0.08)) return 'bar';
    // Below the steering actuators the forks turn with the wheel.
    const fork = top < 0.0;
    if (z > 0.3) return fork && z > 0.9 ? `front${side}` : `rocker${side}`;
    if (z < -0.95 && fork) return `rear${side}`;
    return z > -0.62 && top > 0.085 ? `rocker${side}` : `bogie${side}`;
  }

  private rest(limb: Limb): THREE.Vector3 {
    const s = limb.endsWith('L') ? 1 : -1, { rocker, bogie } = PERSE_GLB_LINKAGE;
    if (limb === 'bar') return new THREE.Vector3(0, 0.5, -0.14);
    if (limb.startsWith('rocker')) return new THREE.Vector3(rocker[0] * s, rocker[1], rocker[2]);
    if (limb.startsWith('bogie')) return new THREE.Vector3(bogie[0] * s, bogie[1], bogie[2]);
    const [x, z] = PERSE_GLB_WHEELS[(limb.startsWith('front') ? 0 : 4) + (s > 0 ? 0 : 1)];
    return new THREE.Vector3(x, PERSE_GLB_AXLE, z);
  }

  /** From the wheels as they are now (chassis frame). */
  update(wheels: WheelVisual[], w: THREE.Vector3[]): void {
    const { rocker, bogie } = PERSE_GLB_LINKAGE, W = PERSE_GLB_WHEELS;
    const tilt: number[] = [];
    for (const k of [0, 1]) {
      const s = k ? 'R' : 'L';
      // Turned about x: from the line pivot - front wheel, and the line rear - middle wheel.
      const a = Math.atan2(w[k].z - rocker[2], w[k].y - rocker[1]) - Math.atan2(W[k][1] - rocker[2], PERSE_GLB_AXLE - rocker[1]);
      const th = Math.atan2(Math.sin(a), Math.cos(a));
      const be = -Math.atan2(w[k + 2].y - w[k + 4].y, w[k + 2].z - w[k + 4].z);
      tilt.push(th);
      const R = this.limbs.get(`rocker${s}`), B = this.limbs.get(`bogie${s}`);
      if (R) R.rotation.x = th;
      if (B) {
        const dy = bogie[1] - rocker[1], dz = bogie[2] - rocker[2], c = Math.cos(th), n = Math.sin(th);
        B.position.set(B.position.x, rocker[1] + dy * c - dz * n, rocker[2] + dy * n + dz * c);
        B.rotation.x = be;
      }
      for (const [limb, i, on] of [[`front${s}`, k, th], [`rear${s}`, k + 4, be]] as [Limb, number, number][]) {
        const f = this.limbs.get(limb);
        if (!f) continue;
        // The wheel's axle tells which way it is steered.
        const ax = this.v.set(1, 0, 0).applyQuaternion(wheels[i].steer.quaternion);
        f.position.copy(w[i]);
        f.quaternion.setFromAxisAngle(PerseSuspension.X, on).multiply(this.q.setFromAxisAngle(PerseSuspension.Y, Math.atan2(-ax.z, ax.x)));
      }
    }
    // The bar's ends are linked to the rockers ~0.28 m above their pivots, 0.64 m out.
    const bar = this.limbs.get('bar');
    if (bar) bar.rotation.y = (-(tilt[0] - tilt[1]) / 2) * (0.28 / 0.64);
  }
}

/** The mast in the model's own deployment animation, s: raised and turned forward. */
const MAST_UP = 2.5;

/**
 * The model comes as it landed, its camera mast folded down on the deck. On the surface it
 * stands (raised on sol 2, the first thing done): the pose is taken from NASA's animation.
 */
function raiseMast(gltf: GLTF, scene: THREE.Object3D, when: number): void {
  // (A clone's skinned mesh still hangs on the bones of the original: both are posed.)
  for (const root of [gltf.scene, scene]) {
    for (const clip of gltf.animations) {
      for (const track of clip.tracks) {
        const [name, prop] = track.name.split('.');
        if (!/^(Cylinder|bottom|top|Bone\d*)$/.test(name)) continue;
        const o = root.getObjectByName(name);
        if (!o) continue;
        const t = track.times, v = track.values, n = track.getValueSize(), at = Math.min(when, clip.duration);
        let k = 0;
        while (k < t.length - 1 && t[k + 1] <= at) k++;
        (o[prop as 'position'] as unknown as { fromArray(a: ArrayLike<number>, i: number): void }).fromArray(v, k * n);
      }
    }
    root.updateMatrixWorld(true);
  }
  // The cable at the mast's foot bends no more: a plain mesh in its place.
  const old: THREE.Object3D[] = [];
  gltf.scene.traverse((o) => {
    const s = o as THREE.SkinnedMesh;
    if (!s.isSkinnedMesh) return;
    const g = s.geometry.clone(), p = g.getAttribute('position') as THREE.BufferAttribute, v = new THREE.Vector3();
    s.skeleton.update();
    const q = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) s.applyBoneTransform(i, v.fromBufferAttribute(p, i)).applyMatrix4(s.matrixWorld).toArray(q, i * 3);
    g.setAttribute('position', new THREE.BufferAttribute(q, 3));
    g.deleteAttribute('skinIndex');
    g.deleteAttribute('skinWeight');
    g.computeVertexNormals();
    scene.add(new THREE.Mesh(g, s.material));
  });
  scene.traverse((o) => (o as THREE.SkinnedMesh).isSkinnedMesh && old.push(o));
  for (const o of old) o.removeFromParent();
}

/**
 * What the Navcam's pictures of the deck show and the model lacks (PIA24422): the tan cable
 * harness that winds across it, and the grit the landing engines threw on top.
 */
function deckDetails(scene: THREE.Object3D, landed: boolean): void {
  const hull = scene.getObjectByName('Body');
  if (!hull) return;
  const ray = new THREE.Raycaster(), down = new THREE.Vector3(0, -1, 0), from = new THREE.Vector3(), rnd = mulberry32(2021);
  const deck = (x: number, z: number) => {
    ray.set(from.set(x, 3, z), down);
    const h = ray.intersectObject(hull, true)[0];
    return h && h.point.y < 1.2 && h.point.y > 1.05 ? h.point.y : 0;
  };
  const level = deck(0.3, 0.45) || deck(0.3, 0.3) || deck(0, 0.3);
  if (!level) return;
  const tape = new THREE.MeshStandardMaterial({ color: 0x7a4f30, roughness: 0.6, metalness: 0.1 });
  const clip = new THREE.MeshStandardMaterial({ color: 0xa8a49a, roughness: 0.5, metalness: 0.5 });
  for (const [r, pts] of [
    [0.009, [[0.53, 0.27], [0.43, 0.3], [0.33, 0.25], [0.2, 0.27], [0.08, 0.24], [-0.05, 0.28], [-0.18, 0.25], [-0.31, 0.29], [-0.42, 0.37], [-0.47, 0.5]]],
    [0.006, [[0.2, 0.27], [0.215, 0.37], [0.19, 0.47], [0.24, 0.55], [0.33, 0.57]]],
  ] as [number, number[][]][]) {
    const path = new THREE.CatmullRomCurve3(pts.map(([x, z]) => new THREE.Vector3(x + (rnd() - 0.5) * 0.02, level + r * 0.9, z)));
    scene.add(new THREE.Mesh(new THREE.TubeGeometry(path, pts.length * 9, r, 7), tape));
    for (let k = 1; k < pts.length; k++) {
      const u = (k - 0.3 + 0.3 * rnd()) / pts.length, c = new THREE.Mesh(new THREE.BoxGeometry(r * 3.4, r * 2.3, 0.008), clip);
      const d = path.getTangent(u);
      c.position.copy(path.getPoint(u));
      c.rotation.y = Math.atan2(d.x, d.z);
      scene.add(c);
    }
  }
  if (!landed) return;
  const grit: THREE.BufferGeometry[] = [], m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
  for (let k = 0; k < 420; k++) {
    const x = (rnd() - 0.5) * 1.25, z = -0.9 + rnd() * 1.75, y = deck(x, z);
    if (!y) continue;
    const s = 0.0018 + 0.0065 * rnd() ** 4, g = new THREE.TetrahedronGeometry(1, 0);
    g.applyMatrix4(m.compose(from.set(x, y + s * 0.3, z), q.setFromEuler(e.set(rnd() * 6, rnd() * 6, rnd() * 6)), new THREE.Vector3(s, s * 0.7, s * (0.7 + 0.6 * rnd()))));
    grit.push(g);
  }
  const all = grit.length ? mergeGeometries(grit, false) : null;
  for (const g of grit) g.dispose();
  if (all) scene.add(new THREE.Mesh(all, new THREE.MeshStandardMaterial({ color: 0x3d2a1e, roughness: 0.95 })));
}

/** Perseverance from the NASA model; null until the model is loaded. `stowed`: as it landed, the mast folded. */
export function buildPerseveranceGlb(stowed = false): RoverModel | null {
  const g = nasaModel('perseverance');
  if (!g) return null;
  const root = new THREE.Group();
  const body = new THREE.Group();
  const scene = g.scene.clone(true);
  // Give the clone its own geometries so the wheel split never touches the cached model.
  scene.traverse((m) => {
    const mesh = m as THREE.Mesh;
    if (mesh.isMesh) mesh.geometry = mesh.geometry.clone();
  });
  raiseMast(g, scene, stowed ? 0 : MAST_UP);
  deckDetails(scene, !stowed);
  scene.traverse((m) => {
    // The wheels are black hard-anodised: bare metal in the model mirrored the ground as bronze.
    const s = (m as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
    if (s?.name?.startsWith('aluminum_black')) {
      s.color.setRGB(0.05, 0.05, 0.052);
      s.metalness = 0.3;
      s.roughness = 0.42;
    }
  });
  body.add(scene);
  // (Its parts are the rover's own, not one moving unit: see RoverDamage.)
  body.userData.hull = true;
  // Model ground plane → chassis frame: wheel centres at the physics axle height.
  body.position.y = PERSE_GLB_AXLE - PERSE_WHEEL_Y;
  root.add(body);
  prepare(scene);
  scene.updateMatrixWorld(true);

  const centres = PERSE_GLB_WHEELS.map(([x, z]) => new THREE.Vector3(x, PERSE_WHEEL_Y, z));
  const wheelNode = scene.getObjectByName('Wheels_objs');
  const parts = wheelNode ? splitWheels(wheelNode, centres, 0.5) : centres.map(() => new THREE.Group());
  // The centres above are approximate; a wheel spinning about a point off its own
  // axis wobbles. Re-centre each wheel's geometry on its real hub (bounding-box centre
  // in the axle-normal plane) so it turns true about the physics wheel's axle.
  for (const part of parts) {
    const bb = new THREE.Box3().setFromObject(part);
    if (bb.isEmpty()) continue;
    const c = bb.getCenter(new THREE.Vector3());
    part.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(part.matrixWorld).invert();
    c.applyMatrix4(inv);
    part.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.translate(0, -c.y, -c.z);
    });
  }
  const fixed = scene.getObjectByName('suspension');
  const links = fixed ? new PerseSuspension(fixed) : null;
  if (fixed && links) {
    fixed.removeFromParent();
    root.add(links.group);
  }
  const wheels: WheelVisual[] = PERSE_GLB_WHEELS.map(([x, z], i) => {
    const steer = new THREE.Group();
    steer.position.set(x, PERSE_GLB_AXLE, z);
    const spin = new THREE.Group();
    spin.add(parts[i]);
    steer.add(spin);
    root.add(steer);
    return { steer, spin };
  });

  // Driver's eye: the Mastcam-Z / Navcam head on the Remote Sensing Mast, placed from
  // the head's actual bounds (the model's node hierarchy is left untouched).
  root.updateMatrixWorld(true);
  const head = scene.getObjectByName('Mastcam_Z_cams') ?? scene.getObjectByName('head');
  const cockpitAnchor = new THREE.Object3D();
  if (head) {
    const hb = new THREE.Box3().setFromObject(head);
    const c = hb.getCenter(new THREE.Vector3());
    root.worldToLocal(c);
    // (Navcams: ~2.0 m above the ground.)
    cockpitAnchor.position.set(c.x, PERSE_GLB_AXLE - PERSE_WHEEL_Y + 2.0, hb.max.z + 0.12);
  } else {
    cockpitAnchor.position.set(0.05, PERSE_GLB_AXLE - PERSE_WHEEL_Y + 2.0, 0.45);
  }
  root.add(cockpitAnchor);
  // ~250 separate parts → one mesh per material on the chassis and on each wheel (each part
  // was a draw call, and another one in the shadow pass). The skinned one keeps its skeleton.
  const skinned = new Set<THREE.Object3D>();
  scene.traverse((o) => {
    if ((o as THREE.SkinnedMesh).isSkinnedMesh) skinned.add(o);
  });
  bakeByMaterial(body, skinned);
  for (const w of wheels) bakeByMaterial(w.spin, new Set());
  const work = workLights(root, cockpitAnchor.position);
  return {
    root,
    wheels,
    cockpitAnchor,
    lights: work.lights,
    setHeadlights: work.set,
    setSteering: () => undefined,
    animate(s: RoverAnimState) {
      if (s.preview) {
        for (const w of wheels) w.spin.rotation.x += s.dt * 0.8;
      }
      links?.update(wheels, s.wheelLocal);
    },
  };
}

/**
 * Work lights for the night (a game concession: the real rover does not drive at night):
 * two wide lamps on the front of the hull and two long-throw ones (unseen) at the mast's head - the ground is lit far ahead and the rover is seen from afar by its glow.
 */
function workLights(root: THREE.Object3D, mastHead: THREE.Vector3): { lights: THREE.SpotLight[]; set: (on: boolean) => void } {
  // The front of the hull, beside the Hazcams (chassis frame).
  const front = 0.915, deck = 0.12;
  const lamps: THREE.Mesh[] = [];
  const lights: THREE.SpotLight[] = [];
  const glowTex = (() => {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d')!;
    const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grd.addColorStop(0, 'rgba(255,245,225,1)');
    grd.addColorStop(0.25, 'rgba(255,235,200,0.45)');
    grd.addColorStop(1, 'rgba(255,230,190,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(c);
  })();
  const glows: THREE.Sprite[] = [];
  const mk = (x: number, y: number, z: number, angle: number, dist: number, power: number, aimY: number, glow: boolean) => {
    const lamp = new THREE.Mesh(new THREE.CircleGeometry(0.035, 14), new THREE.MeshBasicMaterial({ color: 0x333333 }));
    lamp.position.set(x, y, z);
    if (glow) {
      root.add(lamp);
      lamps.push(lamp);
    }
    const s = new THREE.SpotLight(0xfff0d6, 0, dist, angle, 0.45, 2);
    s.position.set(x, y, z + 0.02);
    s.target.position.set(x * 1.3, aimY, z + 20);
    s.castShadow = false;
    root.add(s, s.target);
    s.userData.power = power;
    lights.push(s);
    const gl = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xffffff, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    gl.position.set(x, y, z + 0.04);
    gl.scale.setScalar(0.3);
    gl.visible = false;
    if (glow) {
      root.add(gl);
      glows.push(gl);
    }
  };
  for (const sx of [0.42, -0.42]) mk(sx, deck, front, 0.7, 60, 40, deck - 2.2, true);
  // (No glow sprite on the mast lamps: they sit next to the camera.)
  for (const sx of [0.16, -0.16]) mk(mastHead.x + sx, mastHead.y - 0.15, mastHead.z + 0.15, 0.3, 140, 260, -1.5, false);
  return {
    lights,
    set(on: boolean) {
      for (const l of lights) l.intensity = on ? l.userData.power : 0;
      for (const m of lamps) (m.material as THREE.MeshBasicMaterial).color.setHex(on ? 0xfff6e8 : 0x333333);
      for (const g of glows) g.visible = on;
    },
  };
}

/**
 * As it stands in the photos from Mars: near-black blades (the model's carbon weave is far too coarse), a dull
 * foil box, and fine tan dust on everything that faces up.
 */
function weathered(o: THREE.Object3D): void {
  o.traverse((m) => {
    const s = (m as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
    if (!s?.isMeshStandardMaterial || s.userData.dusty) return;
    s.userData.dusty = true;
    if (s.name === 'blades') {
      s.map = null;
      s.color.set(0x171513);
      s.roughness = 0.62;
    }
    const k = s.name === 'blades' ? 0.05 : s.name === 'chopper_sp' ? 0.22 : 0.42;
    s.onBeforeCompile = (c) => {
      c.vertexShader = c.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vOwn;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvOwn = position;');
      c.fragmentShader = c.fragmentShader
        .replace('#include <common>', `#include <common>
          varying vec3 vOwn;
          float grain(vec3 p) { return fract(sin(dot(p, vec3(12.99, 78.23, 37.72))) * 43758.5); }
          float speck(vec3 p) {
            vec3 i = floor(p), f = fract(p), e = vec3(1.0, 0.0, 0.0);
            f = f * f * (3.0 - 2.0 * f);
            return mix(mix(mix(grain(i), grain(i + e.xyy), f.x), mix(grain(i + e.yxy), grain(i + e.xxy), f.x), f.y),
              mix(mix(grain(i + e.yyx), grain(i + e.xyx), f.x), mix(grain(i + e.yxx), grain(i + e.xxx), f.x), f.y), f.z);
          }`)
        .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>
          float up = inverseTransformDirection(normalize(vNormal), viewMatrix).y * (gl_FrontFacing ? 1.0 : -1.0);
          float film = ${k.toFixed(2)} * smoothstep(-0.5, 0.9, up) * (0.45 + 0.8 * speck(vOwn * 90.0) * (0.5 + speck(vOwn * 23.0)));
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.44, 0.30, 0.20), film);
          roughnessFactor = mix(roughnessFactor, 0.95, film);
          metalnessFactor *= 1.0 - film;`);
    };
    s.customProgramCacheKey = () => `ingenuity-${k}`;
    s.needsUpdate = true;
  });
}

/** Ingenuity: the two coaxial rotors are separate nodes and spin in opposite directions. */
export function buildIngenuity(): { root: THREE.Object3D; rotors: [THREE.Object3D, THREE.Object3D] } | null {
  const g = nasaModel('ingenuity');
  if (!g) return null;
  const root = g.scene.clone(true);
  prepare(root);
  weathered(root);
  // The rotor nodes carry their own tilted local frames: spin each one inside a pivot
  // aligned with the mast (the model's vertical axis through x = z = 0).
  root.updateMatrixWorld(true);
  const pivot = (name: string) => {
    const node = root.getObjectByName(name)!;
    const p = new THREE.Group();
    root.add(p);
    p.updateMatrixWorld(true);
    p.attach(node);
    return p;
  };
  return { root, rotors: [pivot('rotors_01'), pivot('rotors_02')] };
}

/** Ingenuity as a garage model (preview: the rotors turn slowly). */
export function buildIngenuityModel(): RoverModel {
  const root = new THREE.Group();
  const m = buildIngenuity();
  if (m) root.add(m.root);
  const anchor = new THREE.Object3D();
  anchor.position.set(0, 0.15, 0.1);
  root.add(anchor);
  return {
    root,
    wheels: [],
    cockpitAnchor: anchor,
    lights: [],
    setHeadlights: () => undefined,
    setSteering: () => undefined,
    animate(s: RoverAnimState) {
      if (m) {
        m.rotors[0].rotation.y += s.dt * 1.5;
        m.rotors[1].rotation.y -= s.dt * 1.5;
      }
    },
  };
}
