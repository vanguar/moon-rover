import * as THREE from 'three';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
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
        out.c.push(grey.r, grey.g, grey.b);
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

/** Perseverance from the NASA model; null until the model is loaded. */
export function buildPerseveranceGlb(): RoverModel | null {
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
    // Navcams of the real rover are ~2.0 m above the ground (the model's mast is shorter).
    cockpitAnchor.position.set(c.x, PERSE_GLB_AXLE - PERSE_WHEEL_Y + 2.0, c.z + 0.25);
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
 * two wide lamps low on the front of the deck and two long-throw ones on the mast, like
 * a light bar - the ground is lit far ahead and the rover is seen from afar by its glow.
 */
function workLights(root: THREE.Object3D, mastHead: THREE.Vector3): { lights: THREE.SpotLight[]; set: (on: boolean) => void } {
  root.updateMatrixWorld(true);
  const bb = new THREE.Box3().setFromObject(root);
  const front = bb.max.z - 0.1, deck = bb.min.y + (bb.max.y - bb.min.y) * 0.32;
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
    root.add(lamp);
    lamps.push(lamp);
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
