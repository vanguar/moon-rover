import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { MarchingCubes } from 'three/addons/objects/MarchingCubes.js';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { disposeGeometry } from '../render/modelDetail';
import type { TerrainData } from '../terrain/TerrainData';

/**
 * An Apollo astronaut on foot (EVA) in the A7L-B suit.
 *
 * The suit is one seamless skinned surface, as the real garment is one piece of
 * cloth: the body is a signed-distance field (smooth unions of tapered capsules and
 * ellipsoids, with the convolute bellows of shoulders, elbows and knees as ripples of
 * the same surface), polygonised once by marching cubes and skinned to a skeleton,
 * so the cloth bends smoothly at the joints. Only the parts that really are separate
 * hard pieces are separate meshes on the bones: helmet and LEVA, PLSS and OPS, RCU and
 * camera, connectors, gloves, overshoe soles.
 *
 * Physics (mass ≈ 170 kg: ~80 kg crewman + ~90 kg suit and PLSS; weight on the Moon
 * 275 N). Ground friction μ ≈ 0.6 limits every horizontal force to μ·m·g, so
 *  - speed changes stay below μ·g ≈ 1 m/s² (0.75 up, 0.9 down: 2–3 steps to stop);
 *  - turns are limited by v²/r ≤ μ·g: angular rate ≤ μ·g / v (wide arcs when running);
 *  - to accelerate without toppling the body leans by atan(a/g): ~25° on the Moon for
 *    0.75 m/s² (4° on Earth) - why the astronauts leaned so far into a start and back
 *    to stop.
 * Gaits, after the Apollo Lunar Surface Journal and video analyses of the EVAs: a
 * flat-footed walk when slow (~0.4 m steps, a foot always down) and the lope - a run
 * with alternating feet - up to ~1.5 m/s with ~1-1.3 m steps; each lope step ends in a
 * ballistic float of ~40 % of the step period T = L/v: take-off speed g·t/2, height
 * g·t²/8 - a few centimetres. The two-footed kangaroo jump (Space) leaves at 1.3 m/s:
 * 0.52 m up, 1.6 s aloft.
 *
 * Ground: terrain or a rock top, whichever is higher; rocks up to 0.3 m are stepped
 * onto, a higher face stops the body, an edge is a free fall; terrain over ~25° refuses.
 */
const G = 1.62;
const MU = 0.6;
const VMAX = 1.5;
const VBACK = 0.4;
const ACCEL = 0.75;
const DECEL = 0.9;
const MAX_SLOPE = Math.tan(THREE.MathUtils.degToRad(25));
const STEP = 0.3;
const BODY_R = 0.32;
const LOPE_V = 0.6;
/** Share of a lope step spent in the air. */
const FLIGHT = 0.4;

export interface EvaInput {
  fwd: number;
  turn: number;
  jump: boolean;
}

// ------------------------------------------------------------------ rest pose
// Joint positions (metres, feet at the origin, +z forward). The arms hang out from
// the body (A-pose): a pressurised suit does not let them rest against the sides.
const J = {
  pelvis: [0, 0.97, 0], spine: [0, 1.09, 0], head: [0, 1.7, 0.02],
  shoulder: [0.34, 1.6, 0], elbow: [0.42, 1.27, 0.01], wrist: [0.47, 0.98, 0.03],
  hip: [0.14, 0.94, 0], knee: [0.14, 0.5, 0.01], ankle: [0.14, 0.1, 0],
} as const;
type V3 = readonly [number, number, number];
const mir = (p: V3): V3 => [-p[0], p[1], p[2]];
/** Palm centre from the wrist joint (rest pose), and straight down. */
const GRIP = new THREE.Vector3(0, -0.115, 0.004);
const DOWN = new THREE.Vector3(0, -1, 0);
/** a - b wrapped to (-pi, pi]. */
const angleDiff = (a: number, b: number) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

interface Foot {
  side: number;
  at: THREE.Vector3;
  yaw: number;
  from: THREE.Vector3;
  to: THREE.Vector3;
  fromYaw: number;
  toYaw: number;
  s: number;
  swing: boolean;
  react: boolean;
  init: boolean;
  /** While swinging: where the foot is relative to the body at lift-off and where it is
   *  to be at touchdown, in the body's frame (x ahead, z to the left). The swing runs
   *  between them in that frame, so it never trails behind or reaches ahead of the
   *  step's ends, and in a turn the landing spot turns with the body. */
  relFrom: THREE.Vector3;
  relTo: THREE.Vector3;
}

// ------------------------------------------------------------------ suit surface (SDF)
function smin(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}
/** Tapered capsule a→b (radii ra, rb) with bellows ripples within `rip` metres of each flagged end. */
/**
 * Slack-cloth folds on a limb (AS11-40-5903, AS15-92-12424): rings round the limb a hand's
 * width apart, tilted and warped as they go round, uneven in depth - broad sagging crests,
 * narrow creases. bunch: extra folds toward the far end (the trouser leg gathering above
 * the overshoe, the sleeve over the glove). Returns the radius change (m).
 */
interface Fold { seed: number; amp: number; lambda: number; bunch: number }
function slack(f: Fold, s: number, L: number, ang: number): number {
  const u = s / L;
  const lam = f.lambda * (1 - 0.35 * f.bunch * u);
  const ph = (s / lam) * Math.PI * 2 + 1.6 * Math.sin(ang + f.seed) + 0.7 * Math.sin(2 * ang + f.seed * 2.3) + 0.9 * Math.sin(s * 9 + f.seed * 1.7);
  const prof = Math.cos(ph) + 0.3 * Math.cos(2 * ph);
  // Depth wanders round and along the limb; fades at the ends (into the joints' bellows).
  const depth = 0.55 + 0.45 * Math.sin(ang * 1.3 + s * 6 + f.seed * 3.1);
  const ends = Math.min(1, u / 0.12, (1 - u) / 0.06);
  return f.amp * (1 + f.bunch * u * u) * prof * depth * Math.max(0, ends);
}
function limb(p: V3, a: V3, b: V3, ra: number, rb: number, ripA: boolean, ripB: boolean, fold?: Fold): number {
  const bx = b[0] - a[0], by = b[1] - a[1], bz = b[2] - a[2];
  const px = p[0] - a[0], py = p[1] - a[1], pz = p[2] - a[2];
  const L2 = bx * bx + by * by + bz * bz, L = Math.sqrt(L2);
  const t = Math.min(1, Math.max(0, (px * bx + py * by + pz * bz) / L2));
  const dx = px - bx * t, dy = py - by * t, dz = pz - bz * t;
  let r = ra + (rb - ra) * t + 0.012 * Math.sin(Math.PI * t); // pressurised: a slight bulge
  const s = t * L;
  const ripple = (dist: number) => (dist < 0.09 ? 0.007 * Math.cos((dist / 0.034) * Math.PI * 2) * (1 - dist / 0.09) : 0);
  if (ripA) r += ripple(s);
  if (ripB) r += ripple(L - s);
  if (fold) {
    // Angle round the limb axis (reference: the axis crossed with +z, or +x for a z axis).
    const ax = bx / L, ay = by / L, az = bz / L;
    let ux = ay, uy = -ax, uz = 0;
    let ul = Math.hypot(ux, uy, uz);
    if (ul < 0.2) { ux = 0; uy = az; uz = -ay; ul = Math.hypot(ux, uy, uz); }
    ux /= ul; uy /= ul; uz /= ul;
    const vx = ay * uz - az * uy, vy = az * ux - ax * uz, vz = ax * uy - ay * ux;
    const ang = Math.atan2(dx * vx + dy * vy + dz * vz, dx * ux + dy * uy + dz * uz);
    r += slack(fold, s, L, ang);
  }
  return Math.sqrt(dx * dx + dy * dy + dz * dz) - r;
}
function ellipsoid(p: V3, c: V3, r: V3): number {
  const x = (p[0] - c[0]) / r[0], y = (p[1] - c[1]) / r[1], z = (p[2] - c[2]) / r[2];
  const k = Math.sqrt(x * x + y * y + z * z);
  return (k - 1) * Math.min(r[0], r[1], r[2]);
}
function roundBox(p: V3, c: V3, h: V3, rad: number): number {
  const qx = Math.abs(p[0] - c[0]) - h[0] + rad, qy = Math.abs(p[1] - c[1]) - h[1] + rad, qz = Math.abs(p[2] - c[2]) - h[2] + rad;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0) - rad;
}
/** Signed distance to the suit's cloth (negative inside). */
function suitSdf(p: V3): number {
  let body = smin(ellipsoid(p, [0, 1.42, 0.01], [0.31, 0.35, 0.21]), ellipsoid(p, [0, 1.01, 0], [0.26, 0.18, 0.19]), 0.12);
  // Horizontal sags across the belly and waist (the cloth bunches over the waist ring),
  // front and sides only - the back is held flat by the PLSS.
  if (p[1] > 0.95 && p[1] < 1.32 && p[2] > -0.08) {
    const a = Math.atan2(p[0], p[2]);
    const ph = (p[1] / 0.075) * Math.PI * 2 + 1.4 * Math.sin(a * 1.5 + 0.7) + 0.6 * Math.sin(p[0] * 21);
    const w = Math.sin(((p[1] - 0.95) / 0.37) * Math.PI) * Math.min(1, (p[2] + 0.08) / 0.12);
    body -= 0.009 * (Math.cos(ph) + 0.3 * Math.cos(2 * ph)) * w;
  }
  // Flat back where the PLSS is strapped on (the suit's back plate under the harness).
  body = smin(body, roundBox(p, [0, 1.47, -0.1], [0.24, 0.3, 0.11], 0.06), 0.06);
  body = smin(body, limb(p, [0, 1.64, 0], [0, 1.73, 0.01], 0.17, 0.16, false, false), 0.05); // neck to the helmet ring
  let arms = Infinity, legs = Infinity;
  for (const m of [false, true]) {
    const f = (v: V3) => (m ? mir(v) : v);
    const sh = f(J.shoulder), el = f(J.elbow), wr = f(J.wrist), hip = f(J.hip), kn = f(J.knee), an = f(J.ankle);
    body = smin(body, ellipsoid(p, sh, [0.13, 0.13, 0.13]), 0.07);
    const sd = m ? 11 : 0;
    const arm = smin(limb(p, sh, el, 0.105, 0.092, true, true, { seed: 1.3 + sd, amp: 0.009, lambda: 0.075, bunch: 0 }),
      limb(p, el, wr, 0.09, 0.078, true, false, { seed: 4.1 + sd, amp: 0.008, lambda: 0.06, bunch: 0.8 }), 0.03);
    arms = Math.min(arms, smin(arm, ellipsoid(p, sh, [0.13, 0.13, 0.13]), 0.05));
    const leg = smin(limb(p, [hip[0], hip[1] + 0.05, hip[2]], kn, 0.125, 0.113, false, true, { seed: 2.7 + sd, amp: 0.011, lambda: 0.09, bunch: 0 }),
      limb(p, kn, an, 0.11, 0.097, true, false, { seed: 7.9 + sd, amp: 0.01, lambda: 0.075, bunch: 1.2 }), 0.03);
    // Lunar overshoe around the foot.
    const shoe = roundBox(p, [an[0], 0.065, 0.045], [0.076, 0.065, 0.168], 0.045);
    legs = Math.min(legs, smin(leg, shoe, 0.04));
  }
  // Arms and legs join the trunk smoothly at shoulders and hips, but not each other.
  return Math.min(smin(body, legs, 0.06), arms);
}

/** Grid of the polygonisation: a cube of 2.1 m around the body. */
// 1.94 cm cells: fine enough for the cloth's folds (~1 cm deep, 6-9 cm apart).
const MC_RES = 108, MC_HALF = 1.05, MC_CY = 0.95, MC_CZ = -0.03;
let suitGeometry: THREE.BufferGeometry | null = null;

interface SuitArrays { pos: Float32Array; nor: Float32Array; si: Uint16Array; sw: Float32Array }

/** One seamless suit surface (built once per page), skinned to the bone segments. */
function buildSuitGeometry(): THREE.BufferGeometry {
  if (suitGeometry) return suitGeometry;
  suitGeometry = suitFromArrays(suitArrays());
  return suitGeometry;
}

function suitFromArrays(a: SuitArrays): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(a.pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(a.nor, 3));
  g.setAttribute('skinIndex', new THREE.BufferAttribute(a.si, 4));
  g.setAttribute('skinWeight', new THREE.BufferAttribute(a.sw, 4));
  return g;
}

/**
 * Build the suit surface in a worker (marching cubes take seconds): the game runs on
 * meanwhile. Resolves when the geometry is ready (at once if it already is).
 */
let suitPromise: Promise<void> | null = null;
export function prepareSuit(): Promise<void> {
  if (suitGeometry) return Promise.resolve();
  suitPromise ??= new Promise<void>((resolve) => {
    try {
      const w = new Worker(new URL('./suitWorker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (e: MessageEvent<SuitArrays>) => {
        if (!suitGeometry) suitGeometry = suitFromArrays(e.data);
        w.terminate();
        resolve();
      };
      w.onerror = () => {
        w.terminate();
        buildSuitGeometry();
        resolve();
      };
    } catch {
      buildSuitGeometry();
      resolve();
    }
  });
  return suitPromise;
}

/** The suit surface's arrays (marching cubes + skin weights). */
export function suitArrays(): SuitArrays {
  const mc = new MarchingCubes(MC_RES, new THREE.MeshBasicMaterial(), false, false, 260000);
  mc.isolation = 0;
  const n = MC_RES, f = mc.field;
  const p: [number, number, number] = [0, 0, 0];
  for (let z = 0; z < n; z++)
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++) {
        p[0] = ((x - n / 2) / (n / 2)) * MC_HALF;
        p[1] = ((y - n / 2) / (n / 2)) * MC_HALF + MC_CY;
        p[2] = ((z - n / 2) / (n / 2)) * MC_HALF + MC_CZ;
        // Far outside the body bounds: no need for the full field.
        const out = Math.abs(p[0]) > 0.7 || p[1] < -0.05 || p[1] > 1.85 || p[2] > 0.45 || p[2] < -0.45;
        f[z * n * n + y * n + x] = out ? -1 : -suitSdf(p);
      }
  mc.update();
  const count = mc.count;
  const pos = new Float32Array(count * 3), nor = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    pos[i * 3] = mc.positionArray[i * 3] * MC_HALF;
    pos[i * 3 + 1] = mc.positionArray[i * 3 + 1] * MC_HALF + MC_CY;
    pos[i * 3 + 2] = mc.positionArray[i * 3 + 2] * MC_HALF + MC_CZ;
    nor.set([mc.normalArray[i * 3], mc.normalArray[i * 3 + 1], mc.normalArray[i * 3 + 2]], i * 3);
  }
  mc.geometry.dispose();
  // Skin weights: inverse distance to each bone's segment (the 4 nearest), so the
  // cloth blends across a joint instead of folding at a seam.
  const segs: [number, V3, V3][] = [
    [BONE.pelvis, J.pelvis, J.spine], [BONE.spine, J.spine, [0, 1.65, 0]], [BONE.head, [0, 1.65, 0], J.head],
    [BONE.shoulderL, J.shoulder, J.elbow], [BONE.elbowL, J.elbow, J.wrist], [BONE.shoulderR, mir(J.shoulder), mir(J.elbow)], [BONE.elbowR, mir(J.elbow), mir(J.wrist)],
    [BONE.hipL, J.hip, J.knee], [BONE.kneeL, J.knee, J.ankle], [BONE.ankleL, J.ankle, [J.ankle[0], 0.05, 0.2]],
    [BONE.hipR, mir(J.hip), mir(J.knee)], [BONE.kneeR, mir(J.knee), mir(J.ankle)], [BONE.ankleR, mir(J.ankle), [-J.ankle[0], 0.05, 0.2]],
  ];
  const si = new Uint16Array(count * 4), sw = new Float32Array(count * 4);
  const d = new Float32Array(segs.length);
  for (let i = 0; i < count; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    for (let s = 0; s < segs.length; s++) {
      const [, a, b] = segs[s];
      const bx = b[0] - a[0], by = b[1] - a[1], bz = b[2] - a[2];
      const t = Math.min(1, Math.max(0, ((x - a[0]) * bx + (y - a[1]) * by + (z - a[2]) * bz) / (bx * bx + by * by + bz * bz)));
      d[s] = Math.hypot(x - a[0] - bx * t, y - a[1] - by * t, z - a[2] - bz * t);
    }
    const order = [...d.keys()].sort((a, b) => d[a] - d[b]).slice(0, 4);
    let sum = 0;
    const w = order.map((s) => {
      const v = 1 / Math.pow(d[s] + 0.02, 6);
      sum += v;
      return v;
    });
    order.forEach((s, k) => {
      si[i * 4 + k] = segs[s][0];
      sw[i * 4 + k] = w[k] / sum;
    });
    // The boot is stiff (a moulded lunar overshoe over the pressure boot): below the ankle
    // it moves with the foot alone, so it stays on its sole when the ankle turns.
    const boot = y < 0.2 ? Math.min(1, (0.2 - y) / 0.08) : 0;
    if (boot > 0) {
      const ankle = x > 0 ? BONE.ankleL : BONE.ankleR;
      let k0 = order.findIndex((s) => segs[s][0] === ankle);
      if (k0 < 0) {
        k0 = 3;
        si[i * 4 + 3] = ankle;
        sw[i * 4 + 3] = 0;
      }
      for (let k = 0; k < 4; k++) sw[i * 4 + k] *= 1 - boot;
      sw[i * 4 + k0] += boot;
    }
  }
  return { pos, nor, si, sw };
}

/** Bone indices in the skeleton. */
const BONE = { pelvis: 0, spine: 1, head: 2, shoulderL: 3, elbowL: 4, wristL: 5, shoulderR: 6, elbowR: 7, wristR: 8, hipL: 9, kneeL: 10, ankleL: 11, hipR: 12, kneeR: 13, ankleR: 14 } as const;

export class Astronaut {
  readonly object = new THREE.Group();
  readonly camAnchor = new THREE.Object3D();
  readonly pos = new THREE.Vector3();
  readonly vel = new THREE.Vector3();
  yaw = 0;
  onGround = true;
  speed = 0;
  /** A foot came down at (x, z): side −1 left, +1 right, 0 both (a jump landing). */
  onStep?: (x: number, z: number, yaw: number, v: number, side: number) => void;

  private bones: THREE.Bone[] = [];
  private gaitPhase = 0;
  private bob = 0;
  private lean = 0;
  private acc = 0;
  private prevAlong = 0;
  /** Knee-spring of the body (m, + down) and its rate: landings and jump crouch. */
  private squat = 0;
  private squatV = 0;
  /** Jump wind-up: seconds left of the crouch before take-off. */
  private jumpT = 0;
  /** Bank into a turn, rad (atan(v·ω/g)), and the turn rate. */
  private bank = 0;
  private omega = 0;
  private idleT = 0;
  private time = 0;
  private footY = { value: 0 };
  private flagTex?: THREE.CanvasTexture;
  /** Joint bend for the cloth folds: elbows L/R, knees L/R; hips L/R, waist. */
  private bend = { value: new THREE.Vector4() };
  private bend2 = { value: new THREE.Vector4() };
  private mesh: THREE.SkinnedMesh;
  private leanV = 0;
  private arm = 0;
  private armV = 0;
  private lope = 0;
  private stepLen = 0.4;
  private wasAir = false;
  /**
   * Feet: where each one stands (world, sole on the ground) and its yaw; while it swings,
   * from where to where. side +1 left, -1 right.
   */
  private feet: Foot[] = [1, -1].map((side) => ({
    side, at: new THREE.Vector3(), yaw: 0, from: new THREE.Vector3(), to: new THREE.Vector3(),
    fromYaw: 0, toYaw: 0, s: 1, swing: false, react: false, init: false,
    relFrom: new THREE.Vector3(), relTo: new THREE.Vector3(),
  }));
  /** Finger joints of each hand (base, middle × 4 fingers, then the thumb); s: +1 left. */
  private hands: { s: number; j: THREE.Object3D[] }[] = [];
  private materials: THREE.Material[] = [];
  /**
   * The gold visor mirrors the real surroundings (as in the famous visor reflections
   * of the Apollo photographs): a small cube camera at the helmet re-shoots the scene
   * every few frames while the astronaut is seen up close.
   */
  private visorRT = new THREE.WebGLCubeRenderTarget(96, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
  private visorCam = new THREE.CubeCamera(0.3, 60000, this.visorRT);
  private visor!: THREE.Mesh;
  private visorFrame = 0;

  /**
   * @param ground surface height under a point (terrain or rock top)
   * @param solid  hardware the body cannot pass through (LM, rovers): true if a body of
   *               radius r centred at (x, z) would overlap it
   */
  constructor(
    private terrain: TerrainData,
    private ground: (x: number, z: number) => number,
    x: number,
    z: number,
    yaw: number,
    private solid: (x: number, z: number, r: number) => boolean = () => false,
  ) {
    this.mesh = this.buildModel();
    this.yaw = yaw;
    this.pos.set(x, ground(x, z), z);
    this.sync();
  }

  // ---------------------------------------------------------------- model

  /** Beta cloth: soft creases fixed on the fabric, lunar dust thickening towards the boots. */
  private fabric(color: number, dustK = 1, rough = 0.92, metal = 0, folds = true): THREE.MeshStandardMaterial {
    const m = new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal });
    const footY = this.footY;
    m.onBeforeCompile = (sh) => {
      sh.uniforms.uFootY = footY;
      sh.uniforms.uDustK = { value: dustK };
      sh.uniforms.uBend = this.bend;
      sh.uniforms.uBend2 = this.bend2;
      sh.uniforms.uFoldCount = { value: 9 };
      sh.uniforms.uFlag = { value: (this.flagTex ??= flagTexture()) };
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\n#ifndef USE_SKINNING\nattribute vec3 aPart;\n#endif\nvarying vec3 vSuitW;\nvarying vec3 vSuitO;\nvarying vec3 vSuitON;\nvarying mat3 vRestToView;')
        .replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
vSuitW = (modelMatrix * vec4(transformed, 1.0)).xyz;
#ifdef USE_SKINNING
vSuitO = position;
#else
vSuitO = aPart; // hard parts: their own frame, kept when they are merged (mergeParts)
#endif
vSuitON = normal;
#ifdef USE_SKINNING
vRestToView = mat3(modelViewMatrix) * mat3(skinMatrix);
#else
vRestToView = mat3(modelViewMatrix);
#endif`,
        );
      sh.fragmentShader = sh.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
varying vec3 vSuitW;
varying vec3 vSuitO;
varying vec3 vSuitON;
varying mat3 vRestToView;
uniform float uFootY, uDustK;
uniform int uFoldCount;
uniform sampler2D uFlag;
uniform vec4 uBend, uBend2;
float sh3(vec3 p) { uvec3 v = uvec3(ivec3(floor(p)) + 1048576); v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> 16u; v.x += v.y * v.z;
  return float(v.x) * (1.0 / 4294967295.0); }
float sn3(vec3 x) { vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(sh3(i), sh3(i + vec3(1,0,0)), f.x), mix(sh3(i + vec3(0,1,0)), sh3(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(sh3(i + vec3(0,0,1)), sh3(i + vec3(1,0,1)), f.x), mix(sh3(i + vec3(0,1,1)), sh3(i + vec3(1,1,1)), f.x), f.y), f.z); }
// Folds of the pressurised cloth around joint j (rest pose): ridges across the limb axis
// within 'width' of the joint, deepest on the inner side of the bend ('crook') and the
// more the joint is bent. Spacing and course wander with noise - cloth never folds in
// ruled lines - and folds finer than ~3 px fade out (no moire at a distance).
// Returns the slope of the fold relief (rest-pose space), analytic: smooth per pixel.
#if SUIT_FOLDS
vec3 fold(vec3 p, vec3 j, vec3 ax, vec3 crook, float bend, float width, float rmax, float per0, float seed, float px) {
  vec3 d = p - j; float s = dot(d, ax);
  vec3 rr = d - ax * s; float rl = length(rr);
  float w = exp(-s * s / (width * width)) * smoothstep(rmax, rmax * 0.55, rl);
  if (w < 1e-3) return vec3(0.0); // most of the cloth is far from any one joint
  float side = 0.25 + 0.75 * smoothstep(-0.5, 0.8, dot(rr / max(rl, 1e-4), crook));
  float warp = (sn3(p * 17.0 + seed) - 0.5) * 3.4 + (sn3(p * 43.0 + seed * 1.7) - 0.5) * 1.3;
  float per = per0 * (0.75 + 0.6 * sn3(p * 7.0 + seed * 2.3));
  float aa = 1.0 - smoothstep(0.18, 0.4, px / per);
  float ph = s / per * 3.14159 + warp;
  // Profile sin φ + 0.25 sin 2φ: narrow valleys, broad crests, like cloth folds.
  return ax * (w * side * (0.25 + bend) * aa * (cos(ph) + 0.5 * cos(2.0 * ph)) * 3.14159 / per);
}
// Crease relief sqrt(s² + e), s = 2·noise − 1: sharp valleys where s crosses zero, round
// crests between - slack cloth. (height, gradient in q) by finite differences.
vec4 crease(vec3 q) {
  const float e = 0.07;
  float s0 = sn3(q) * 2.0 - 1.0;
  float sx = sn3(q + vec3(e, 0.0, 0.0)) * 2.0 - 1.0, sy = sn3(q + vec3(0.0, e, 0.0)) * 2.0 - 1.0, sz = sn3(q + vec3(0.0, 0.0, e)) * 2.0 - 1.0;
  float h0 = sqrt(s0 * s0 + 0.006);
  return vec4(h0, vec3(sqrt(sx * sx + 0.006), sqrt(sy * sy + 0.006), sqrt(sz * sz + 0.006)) - h0) / vec4(1.0, e, e, e);
}
// The joints: elbows, knees, groin, waist, ankles over the overshoes. (A table and a loop
// with its length in a uniform, so the compiler cannot unroll it: nine inlined copies of
// fold() took Direct3D over half a minute to compile, slowing the whole game meanwhile.)
const vec3 FJ[9] = vec3[9](vec3(0.42, 1.27, 0.01), vec3(-0.42, 1.27, 0.01), vec3(0.14, 0.5, 0.01), vec3(-0.14, 0.5, 0.01),
  vec3(0.13, 0.86, 0.05), vec3(-0.13, 0.86, 0.05), vec3(0.0, 1.1, 0.02), vec3(0.14, 0.24, 0.0), vec3(-0.14, 0.24, 0.0));
// (Limb axes; the last four as they are, not unit length.)
const vec3 FA[9] = vec3[9](vec3(0.204985, -0.977621, 0.047304), vec3(-0.204985, -0.977621, 0.047304), vec3(0.0, -1.0, 0.0), vec3(0.0, -1.0, 0.0),
  vec3(0.15, -1.0, 0.0), vec3(-0.15, -1.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 1.0, 0.0));
// Side of the crook (z), width, reach, spacing.
const vec4 FW[9] = vec4[9](vec4(1.0, 0.075, 0.15, 0.034), vec4(1.0, 0.075, 0.15, 0.031), vec4(-1.0, 0.085, 0.17, 0.038), vec4(-1.0, 0.085, 0.17, 0.035),
  vec4(1.0, 0.07, 0.2, 0.04), vec4(1.0, 0.07, 0.2, 0.043), vec4(1.0, 0.07, 0.34, 0.045), vec4(1.0, 0.05, 0.14, 0.026), vec4(1.0, 0.05, 0.14, 0.028));
const float FS[9] = float[9](1.3, 5.9, 9.4, 14.2, 21.7, 27.1, 33.5, 41.0, 47.3);
vec3 folds(vec3 p, float px) {
  vec3 g = vec3(0.0);
  for (int i = 0; i < uFoldCount; i++) {
    float bend = i < 4 ? uBend[i] : i < 7 ? uBend2[i - 4] : 0.35;
    vec4 w = FW[i];
    g += (i < 7 ? 1.0 : 0.7) * fold(p, FJ[i], FA[i], vec3(0.0, 0.0, w.x), bend, w.y, w.z, w.w, FS[i], px);
  }
  return g;
}
#endif`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
// Grey lunar dust: thick on the boots and lower legs, in patches above.
// Height on the garment above the soles (rest pose): dust is ground into the cloth and
// moves with it. (The skinned world position counted the body's own transform twice -
// hundreds of metres - so no dust ever showed on the legs.)
float hFeet = vSuitO.y;
// Patches from rotated octaves (no lattice-aligned blotches).
mat3 Rm = mat3(0.80, 0.36, -0.48, -0.60, 0.48, -0.64, 0.0, 0.80, 0.60);
float patches = sn3(Rm * vSuitO * 4.0) * 0.65 + sn3(Rm * Rm * vSuitO * 13.0 + 3.1) * 0.35;
// As on Aldrin's suit after two hours out (AS11-40-5903): grey from the boots up past
// the knees in streaks, darkest on the shins and the fronts of the knees (kneeling,
// kicked-up soil), smudges on the thighs and seat, a light grime everywhere else.
float streak = sn3(vec3(vSuitO.x * 9.0, vSuitO.y * 2.2, vSuitO.z * 9.0) + 11.0);
// The upper edge of the grey wanders up and down by a hand's width (no stocking line).
float legs = smoothstep(0.9, 0.15, hFeet + (patches - 0.5) * 0.35 + (streak - 0.5) * 0.2) * (0.55 + 0.3 * patches + 0.3 * streak);
float knee = exp(-pow((vSuitO.y - 0.5) / 0.09, 2.0)) * smoothstep(-0.02, 0.08, vSuitO.z) * step(abs(vSuitO.x), 0.3) * (0.5 + 0.5 * patches);
float shin = smoothstep(0.55, 0.2, vSuitO.y) * smoothstep(-0.03, 0.07, vSuitO.z) * 0.35;
float dust = clamp(legs + knee * 0.55 + shin + 0.1 * smoothstep(0.4, 0.8, patches) + 0.05, 0.0, 1.0) * uDustK;
// Slack Beta cloth creased all over, not only at the joints (AS11-40-5903, AS15-92-12424,
// AS17-134-20384): pressurised, the outer layers bag around the restraint layer. In the
// rest pose the limbs run near vertical, so creases squeezed along y ring the limbs;
// diagonal pulls cross them, fine crinkles between. Patchy, shallower on the torso, none
// on the moulded overshoes; each layer fades out before it is finer than ~2 px.
vec3 suitG = vec3(0.0);
float suitCav = 0.0;
#if SUIT_FOLDS
{
  vec3 p = vSuitO;
  float px = length(fwidth(p));
  float region = (abs(p.x) > 0.2 || p.y < 0.9 ? 1.0 : 0.55) * smoothstep(0.1, 0.2, p.y);
  float m = region * (0.35 + 0.65 * smoothstep(0.25, 0.75, sn3(Rm * p * 4.5 + 7.0)));
  vec3 SA = vec3(3.5, 21.0, 3.5);
  vec4 cA = crease(p * SA + 3.0);
  float aA = m * (1.0 - smoothstep(0.004, 0.012, px));
  suitG += SA * cA.yzw * 0.02 * aA;
  vec3 SB = vec3(3.0, 15.0, 3.0);
  vec4 cB = crease((Rm * p) * SB + 11.0);
  float aB = m * (1.0 - smoothstep(0.004, 0.012, px));
  suitG += transpose(Rm) * (SB * cB.yzw) * 0.014 * aB;
  vec3 SC = vec3(14.0, 60.0, 14.0);
  vec4 cC = crease((Rm * Rm * p) * SC + 5.0);
  float aC = m * (1.0 - smoothstep(0.0015, 0.004, px));
  suitG += transpose(Rm * Rm) * (SC * cC.yzw) * 0.002 * aC;
  // Crease valleys: darker (the cloth shades itself) and holding ground-in dust.
  suitCav = clamp((1.0 - smoothstep(0.12, 0.45, cA.x)) * aA + 0.7 * (1.0 - smoothstep(0.12, 0.4, cB.x)) * aB + 0.35 * (1.0 - smoothstep(0.12, 0.35, cC.x)) * aC, 0.0, 1.0);
  dust = clamp(dust + suitCav * (0.15 + 0.5 * smoothstep(1.3, 0.3, hFeet)) * uDustK, 0.0, 1.0);
}
#endif
// The flag patch on the left upper arm, printed on the cloth itself: it follows the
// sleeve's curve and folds (a flat plate there sank into the bulge and showed in two
// pieces). Canton toward the front, stripes across the arm; projected along the sleeve's
// outward normal, only on the outer face.
#if SUIT_FOLDS
{
  vec3 fc = vec3(0.45, 1.535, 0.0);
  vec3 fup = normalize(vec3(-0.236, 0.97, -0.03)), fu = vec3(0.0, 0.0, -1.0);
  vec3 fd = vSuitO - fc;
  vec2 fuv = vec2(dot(fd, fu) / 0.1 + 0.5, dot(fd, fup) / 0.065 + 0.5);
  float fin = step(0.0, fuv.x) * step(fuv.x, 1.0) * step(0.0, fuv.y) * step(fuv.y, 1.0) * smoothstep(0.3, 0.5, normalize(vSuitON).x) * step(abs(dot(fd, cross(fu, fup))), 0.07);
  if (fin > 0.0) diffuseColor.rgb = mix(diffuseColor.rgb, texture2D(uFlag, fuv).rgb, fin);
}
#endif
// Lunar soil itself: albedo ~0.1 (the cloth ~0.75) - a dusty shin is nearly as dark as the ground.
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.095, 0.092, 0.088), dust * dust * 0.95);
diffuseColor.rgb *= 1.0 - 0.5 * suitCav;`,
        )
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
// Folds of the Beta cloth, fixed on the garment (rest-pose coordinates), deepening as
// the joints bend: elbows, knees, the groin, the waist, the ankles over the overshoes.
#if SUIT_FOLDS
{
  vec3 p = vSuitO;
  float px = length(fwidth(p));
  vec3 g = vec3(0.0);
  g += folds(p, px);
  // Fine creases all over (rotated lattice: no grid-aligned marks), finite differences.
  mat3 Rc = mat3(0.80, 0.36, -0.48, -0.60, 0.48, -0.64, 0.0, 0.80, 0.60);
  vec3 q = Rc * p * 26.0;
  float n0 = sn3(q);
  vec3 gn = vec3(sn3(q + vec3(0.25, 0.0, 0.0)) - n0, sn3(q + vec3(0.0, 0.25, 0.0)) - n0, sn3(q + vec3(0.0, 0.0, 0.25)) - n0) * (26.0 / 0.25);
  g += 0.1 * (transpose(Rc) * gn) / 26.0 * 3.0 * (1.0 - smoothstep(0.004, 0.012, px));
  // The slack creases (metres of relief per metre, from the colour pass).
  g += suitG / 0.007;
  // Tilt the normal by the relief slope (fold depth ~7 mm), carried into view space
  // through the skin: follows the posed limb, no screen-space steps.
  vec3 gv = vRestToView * (g * 0.007);
  normal = normalize(normal - (gv - dot(gv, normal) * normal));
}
#endif`,
        );
    };
    m.defines = { ...m.defines, SUIT_FOLDS: folds ? 1 : 0 };
    m.customProgramCacheKey = () => 'suit-fabric';
    this.materials.push(m);
    return m;
  }

  private buildModel(): THREE.SkinnedMesh {
    const plain = (color: number, rough = 0.9, metal = 0) => {
      const m = new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal });
      this.materials.push(m);
      return m;
    };
    // Beta cloth is a warm off-white in every Apollo colour frame (AS11-40-5903), not paper white.
    const beta = this.fabric(0xcdc6b5), betaShade = this.fabric(0xd2cbbb, 0.5, 0.92, 0, false), pack = this.fabric(0xdfd9cb, 0.2, 0.92, 0, false);
    // EV gloves: grey Chromel-R over the hand, grimed with soil; muted blue silicone tips.
    const red = plain(0xa3291f, 0.75), sole = plain(0x7f97aa, 0.75), glove = this.fabric(0x8e8a80, 0.9, 0.85, 0, false);
    const tips = plain(0x4a5f80, 0.6), dark = plain(0x2b2d32, 0.55), metal = plain(0xbcc0c6, 0.3, 0.85);
    const hose = this.fabric(0xc9c4b6, 0.6, 0.8, 0, false), paper = plain(0xe8e4d8, 0.85);
    // LEVA gold visor: a vacuum-deposited gold film (bronze-gold, mirror-smooth) under a
    // clear protective coat that adds its own white glint of the Sun.
    const gold = new THREE.MeshPhysicalMaterial({
      color: 0xd9a548, metalness: 1, roughness: 0.05, clearcoat: 1, clearcoatRoughness: 0.02,
      envMap: this.visorRT.texture, envMapIntensity: 1.1,
    });
    this.materials.push(gold);
    const bubble = plain(0x9aa3ab, 0.05, 0.6), blue = plain(0x2c5ea8, 0.5);

    // Skeleton: bones at the rest-pose joints (positions relative to the parent).
    const mk = (parent: THREE.Bone | null, at: V3, from: V3 = [0, 0, 0]) => {
      const b = new THREE.Bone();
      b.position.set(at[0] - from[0], at[1] - from[1], at[2] - from[2]);
      parent?.add(b);
      this.bones.push(b);
      return b;
    };
    const pelvis = mk(null, J.pelvis), spine = mk(pelvis, J.spine, J.pelvis), head = mk(spine, J.head, J.spine);
    const shL = mk(spine, J.shoulder, J.spine), elL = mk(shL, J.elbow, J.shoulder), wrL = mk(elL, J.wrist, J.elbow);
    const shR = mk(spine, mir(J.shoulder), J.spine), elR = mk(shR, mir(J.elbow), mir(J.shoulder)), wrR = mk(elR, mir(J.wrist), mir(J.elbow));
    const hipL = mk(pelvis, J.hip, J.pelvis), knL = mk(hipL, J.knee, J.hip), anL = mk(knL, J.ankle, J.knee);
    const hipR = mk(pelvis, mir(J.hip), J.pelvis), knR = mk(hipR, mir(J.knee), mir(J.hip)), anR = mk(knR, mir(J.ankle), mir(J.knee));
    void head;
    const mesh = new THREE.SkinnedMesh(buildSuitGeometry(), beta);
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.add(pelvis);
    mesh.updateMatrixWorld(true); // bind-pose inverses come from the bones' world matrices
    mesh.bind(new THREE.Skeleton(this.bones));
    mesh.frustumCulled = false;
    this.object.add(mesh);

    // Hard parts, attached to bones (positions relative to the bone, rest pose).
    const add = (g: THREE.BufferGeometry, m: THREE.Material, bone: THREE.Bone, at: V3, boneAt: V3) => {
      const o = new THREE.Mesh(g, m);
      o.position.set(at[0] - boneAt[0], at[1] - boneAt[1], at[2] - boneAt[2]);
      o.castShadow = o.receiveShadow = true;
      bone.add(o);
      return o;
    };
    // Commander's red stripes (from Apollo 13): bands on the arms and legs.
    for (const [bone, at, rad, from] of [
      [shL, [0.39, 1.43, 0.005], 0.1, J.shoulder], [shR, [-0.39, 1.43, 0.005], 0.1, mir(J.shoulder)],
      [hipL, [0.14, 0.62, 0.007], 0.118, J.hip], [hipR, [-0.14, 0.62, 0.007], 0.118, mir(J.hip)],
    ] as const) {
      const ring = add(new THREE.TorusGeometry(rad, 0.022, 6, 22), red, bone, at, from);
      ring.rotation.x = Math.PI / 2;
      if (bone === shL || bone === shR) ring.rotation.y = (bone === shL ? -1 : 1) * 0.24;
    }
    // Neck ring and helmet: clear bubble, the LEVA shell, gold visor, eyeshade, red stripe.
    add(new THREE.CylinderGeometry(0.16, 0.175, 0.06, 24), metal, spine, [0, 1.7, 0.01], J.spine);
    const hc: V3 = [0, 1.83, 0.02];
    add(new THREE.SphereGeometry(0.2, 26, 18), bubble, spine, hc, J.spine);
    // LEVA (cf. AS17-134-20384): a white hard shell over the back and top, round-edged,
    // framing a big gold visor that runs from the brow nearly to the chin and wraps a
    // good way round the sides; the bubble shows only below the shell's rim.
    const shellM = this.fabric(0xe9e7e0, 0.4, 0.6, 0, false);
    add(new THREE.SphereGeometry(0.228, 36, 22, Math.PI * 0.9, Math.PI * 1.2, 0, Math.PI * 0.74), shellM, spine, hc, J.spine);
    add(new THREE.SphereGeometry(0.228, 30, 8, Math.PI * 0.1, Math.PI * 0.8, 0, Math.PI * 0.16), shellM, spine, hc, J.spine);
    // The shell's rolled edge round the visor opening.
    for (const [a0, a1, t0, t1] of [[0.1, 0.9, 0.16, 0.16], [0.1, 0.1, 0.16, 0.7], [0.9, 0.9, 0.16, 0.7]] as const) {
      const pts: THREE.Vector3[] = [];
      for (let k = 0; k <= 16; k++) {
        const ph = Math.PI * (a0 + (a1 - a0) * (k / 16)), th = Math.PI * (t0 + (t1 - t0) * (k / 16));
        pts.push(new THREE.Vector3(-Math.cos(ph) * Math.sin(th), Math.cos(th), Math.sin(ph) * Math.sin(th)).multiplyScalar(0.229));
      }
      add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, 0.011, 6), shellM, spine, hc, J.spine);
    }
    this.visor = add(new THREE.SphereGeometry(0.222, 48, 28, Math.PI * 0.1, Math.PI * 0.8, Math.PI * 0.16, Math.PI * 0.54), gold, spine, hc, J.spine);
    add(new THREE.TorusGeometry(0.231, 0.008, 6, 28, Math.PI * 0.75), red, spine, hc, J.spine).rotation.set(0, Math.PI / 2, Math.PI * 0.12);
    // PLSS with the OPS on top, harness straps, VHF antenna.
    // PLSS snug against the back plate (back of the suit at z ≈ -0.21), OPS on top.
    add(new RoundedBoxGeometry(0.5, 0.64, 0.25, 3, 0.05), pack, spine, [0, 1.46, -0.335], J.spine);
    add(new RoundedBoxGeometry(0.46, 0.19, 0.23, 3, 0.04), betaShade, spine, [0, 1.875, -0.325], J.spine);
    add(new THREE.CylinderGeometry(0.008, 0.008, 0.3), metal, spine, [0.19, 2.06, -0.36], J.spine);
    // RCU (Remote Control Unit) high on the chest, a deep box hung from the shoulder straps,
    // with the Hasselblad bracket under it; red and blue oxygen connectors lower down, their
    // umbilicals looping down past the waist and round to the PLSS (AS11-40-5903).
    add(new RoundedBoxGeometry(0.27, 0.17, 0.13, 3, 0.025), betaShade, spine, [0, 1.53, 0.235], J.spine);
    for (const sx of [-0.11, 0.11]) add(new THREE.BoxGeometry(0.03, 0.2, 0.012), betaShade, spine, [sx, 1.66, 0.2], J.spine).rotation.x = -0.35;
    for (const [cx, cy] of [[0.15, 1.4], [0.15, 1.32], [-0.15, 1.4], [-0.15, 1.32]] as const) {
      const sx = Math.sign(cx);
      // Short sag from the connector, then along the side of the torso, round to the
      // PLSS's lower corner - lying on the cloth, not standing off it.
      // (Kept above the waist: seated, the thighs come up to ~1.05 m and a lower loop ran
      // through them.)
      const lo = cy < 1.36 ? 0.04 : 0;
      const pts = [new THREE.Vector3(cx, cy, 0.215), new THREE.Vector3(cx + sx * 0.05, cy - 0.08, 0.21), new THREE.Vector3(sx * 0.24, 1.25 - lo, 0.15),
        new THREE.Vector3(sx * 0.285, 1.22 - lo, 0.03), new THREE.Vector3(sx * 0.26, 1.24 - lo, -0.17), new THREE.Vector3(sx * 0.2, 1.26 - lo, -0.22)];
      add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 28, 0.016, 8), hose, spine, [0, 0, 0], J.spine);
    }
    add(new THREE.BoxGeometry(0.23, 0.02, 0.08), dark, spine, [0, 1.6, 0.22], J.spine);
    for (const kx of [-0.07, 0, 0.07]) add(new THREE.CylinderGeometry(0.012, 0.012, 0.02, 8), metal, spine, [kx, 1.615, 0.23], J.spine);
    add(new RoundedBoxGeometry(0.1, 0.1, 0.075, 2, 0.01), metal, spine, [0, 1.4, 0.29], J.spine);
    add(new THREE.CylinderGeometry(0.03, 0.032, 0.05, 16), dark, spine, [0, 1.4, 0.34], J.spine).rotation.x = Math.PI / 2;
    for (const [cx, m, cy] of [[0.17, red, 1.4], [0.17, blue, 1.32], [-0.17, red, 1.4], [-0.17, blue, 1.32]] as const) {
      add(new THREE.CylinderGeometry(0.024, 0.024, 0.05, 12), m, spine, [cx, cy, 0.19], J.spine).rotation.x = Math.PI / 2;
    }
    // Gloves (A7L-B EV glove): wrist disconnect ring, gauntlet, a flat palm and pressurised
    // fingers in two segments with the blue silicone fingertips, the thumb apart. The
    // palm faces the body's midline in the rest pose; the fingers curl towards it.
    for (const [wr, at] of [[wrL, J.wrist], [wrR, mir(J.wrist)]] as const) {
      const s = Math.sign(at[0]);
      add(new THREE.CylinderGeometry(0.083, 0.083, 0.05, 18), metal, wr, [at[0], at[1] + 0.02, at[2]], at);
      add(new THREE.CylinderGeometry(0.08, 0.066, 0.08, 16), glove, wr, [at[0], at[1] - 0.04, at[2]], at);
      add(new THREE.SphereGeometry(1, 16, 12), glove, wr, [at[0], at[1] - 0.115, at[2] + 0.004], at).scale.set(0.03, 0.058, 0.05);
      const hand: THREE.Object3D[] = [];
      const seg = (r: number, len: number) => new THREE.CapsuleGeometry(r, len, 3, 8).translate(0, -len / 2 - r * 0.5, 0);
      for (const [k, fz] of [[0, 0.034], [1, 0.012], [2, -0.01], [3, -0.03]] as const) {
        const len = [0.04, 0.045, 0.042, 0.034][k];
        const base = new THREE.Object3D();
        base.position.set(0, -0.162 - (k === 0 || k === 3 ? -0.006 : 0), fz + 0.004);
        wr.add(base);
        const p1 = new THREE.Mesh(seg(0.0115, len), glove);
        const mid = new THREE.Object3D();
        mid.position.y = -len - 0.006;
        const p2 = new THREE.Mesh(seg(0.0108, len * 0.7), tips);
        base.add(p1, mid);
        mid.add(p2);
        // (No cast shadows: a finger is thinner than a shadow-map texel.)
        for (const m of [p1, p2]) m.receiveShadow = true;
        hand.push(base, mid);
      }
      // Thumb: from the heel of the palm, forward and towards the palm side.
      const tb = new THREE.Object3D();
      tb.position.set(-s * 0.014, -0.095, 0.045);
      tb.rotation.set(-0.55, 0, -s * 0.35);
      wr.add(tb);
      const t1 = new THREE.Mesh(seg(0.0125, 0.035), glove), tm = new THREE.Object3D(), t2 = new THREE.Mesh(seg(0.0115, 0.026), tips);
      tm.position.y = -0.042;
      tb.add(t1, tm);
      tm.add(t2);
      for (const m of [t1, t2]) m.receiveShadow = true;
      hand.push(tb, tm);
      this.hands.push({ s, j: hand });
    }
    this.curl(0.45, 0.45);
    // Cuff checklist on the left wrist: a spiral-bound booklet on the back of the forearm.
    {
      const fore = new THREE.Vector3(J.wrist[0] - J.elbow[0], J.wrist[1] - J.elbow[1], J.wrist[2] - J.elbow[2]).normalize();
      const at: V3 = [J.wrist[0] + 0.055, J.wrist[1] + 0.07, J.wrist[2] + 0.01];
      const book = add(new RoundedBoxGeometry(0.02, 0.12, 0.09, 2, 0.005), paper, elL, at, J.elbow);
      book.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), fore);
      const strap = add(new THREE.CylinderGeometry(0.075, 0.075, 0.025, 16, 1, true), dark, elL, [J.wrist[0], J.wrist[1] + 0.07, J.wrist[2]], J.elbow);
      strap.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), fore);
    }
    // Overshoe soles: blue-grey ribbed silicone under the boot, following its outline (a
    // rounded heel, a wider ball, a rounded toe) - no plank sticking out of the boot.
    const outline = new THREE.Shape();
    const pts: [number, number][] = [];
    for (let k = 0; k < 28; k++) {
      const a = (k / 28) * Math.PI * 2, c = Math.cos(a), sn = Math.sin(a);
      // Length along z (heel −0.12 .. toe +0.17), width wider toward the ball.
      const zz = 0.025 + 0.145 * sn, half = 0.058 + 0.012 * Math.max(0, sn);
      pts.push([c * half, zz]);
    }
    outline.setFromPoints(pts.map(([x, z]) => new THREE.Vector2(x, z)));
    const soleGeo = new THREE.ExtrudeGeometry(outline, { depth: 0.02, bevelEnabled: true, bevelThickness: 0.005, bevelSize: 0.005, bevelSegments: 2, curveSegments: 4 });
    soleGeo.rotateX(Math.PI / 2); // shape's y → +z, extrusion downward
    for (const [an, at] of [[anL, J.ankle], [anR, mir(J.ankle)]] as const) {
      add(soleGeo, sole, an, [at[0], 0.02, 0], at);
      for (let k = 0; k < 7; k++) add(new THREE.BoxGeometry(0.1, 0.006, 0.016), sole, an, [at[0], -0.003, -0.09 + k * 0.042], at);
    }
    // (The flag patch on the left upper arm is printed by the fabric shader.)
    // First-person eye point inside the helmet.
    this.camAnchor.position.set(0, 1.83 - J.spine[1], 0.1);
    spine.add(this.camAnchor);
    void [elL, elR, knL, knR];
    this.mergeParts();
    return mesh;
  }

  /**
   * One mesh per bone and material instead of ~75 separate hard parts (each was a draw
   * call, and another in the shadow pass - for two men on the rover more than the rest of
   * the scene). The visor stays apart: its reflections are updated through it.
   */
  private mergeParts(): void {
    this.object.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m !== this.mesh && !(m as THREE.SkinnedMesh).isSkinnedMesh) {
        const g = m.geometry.index ? m.geometry : mergeVertices(m.geometry);
        g.setAttribute('aPart', g.getAttribute('position').clone());
        m.geometry = g;
      }
    });
    for (const bone of this.bones) {
      const byMat = new Map<THREE.Material, THREE.Mesh[]>();
      for (const c of bone.children) {
        const m = c as THREE.Mesh;
        if (!m.isMesh || m === this.visor || !m.castShadow) continue;
        const list = byMat.get(m.material as THREE.Material) ?? [];
        byMat.set(m.material as THREE.Material, [...list, m]);
      }
      for (const [mat, parts] of byMat) {
        if (parts.length < 2) continue;
        const merged = mergeGeometries(parts.map((p) => {
          p.updateMatrix();
          return p.geometry.clone().applyMatrix4(p.matrix);
        }));
        if (!merged) continue;
        for (const p of parts) {
          p.removeFromParent();
          p.geometry.dispose();
        }
        const one = new THREE.Mesh(merged, mat);
        one.castShadow = one.receiveShadow = true;
        bone.add(one);
      }
    }
  }

  // ---------------------------------------------------------------- motion

  update(dt: number, input: EvaInput): void {
    dt = Math.min(dt, 0.05);
    const t = this.terrain;
    let along = this.vel.x * Math.sin(this.yaw) + this.vel.z * Math.cos(this.yaw);
    if (this.onGround) {
      // Turning: v²/r ≤ μ·g → the angular rate is limited by traction when running.
      const vAbs = Math.abs(along);
      const omega = Math.min(1.6, (MU * G) / Math.max(vAbs, 0.25));
      this.yaw -= input.turn * omega * dt;
      this.omega = -input.turn * omega;
      const target = input.fwd >= 0 ? input.fwd * VMAX : input.fwd * VBACK;
      const rate = Math.abs(target) > Math.abs(along) ? ACCEL : DECEL;
      along += THREE.MathUtils.clamp(target - along, -rate * dt, rate * dt);
      const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
      this.vel.set(fx * along, 0, fz * along);
      // Kangaroo jump: first a crouch (the legs load), then off at 1.3 m/s:
      // h = v²/2g ≈ 0.52 m, 1.6 s aloft.
      if (input.jump && this.jumpT <= 0) this.jumpT = 0.22;
      if (this.jumpT > 0) {
        this.jumpT -= dt;
        if (this.jumpT <= 0) {
          this.vel.y = 1.3;
          this.onGround = false;
          this.squatV = -0.9; // the legs extend
        }
      }
    } else this.vel.y -= G * dt;

    const nx = this.pos.x + this.vel.x * dt, nz = this.pos.z + this.vel.z * dt;
    const run = Math.hypot(nx - this.pos.x, nz - this.pos.z);
    if (run > 1e-5) {
      const ux = (nx - this.pos.x) / run, uz = (nz - this.pos.z) / run;
      const hNew = t.height(nx, nz);
      const steep = Math.abs(t.height(nx + ux * 0.6, nz + uz * 0.6) - hNew) / 0.6 > MAX_SLOPE;
      const ax = nx + ux * BODY_R, az = nz + uz * BODY_R;
      const top = Math.max(this.ground(nx, nz), this.ground(ax, az)), terr = Math.max(hNew, t.height(ax, az));
      const rise = top > terr + 0.01 ? top - this.pos.y : -Infinity;
      // Against hardware: slide along it if one axis is free, else stop.
      if (!steep && this.solid(nx, nz, BODY_R)) {
        if (!this.solid(nx, this.pos.z, BODY_R)) this.pos.x = nx;
        else if (!this.solid(this.pos.x, nz, BODY_R)) this.pos.z = nz;
        this.vel.x = 0;
        this.vel.z = 0;
        along = 0;
      } else if (steep || rise > (this.onGround ? STEP : 0.02)) {
        this.vel.x = 0;
        this.vel.z = 0;
        along = 0;
      } else {
        this.pos.x = nx;
        this.pos.z = nz;
      }
    }
    const g = this.ground(this.pos.x, this.pos.z);
    if (this.onGround) {
      if (g < this.pos.y - 0.08) {
        this.onGround = false; // off the edge of a rock: free fall
        this.vel.y = 0;
      } else this.pos.y = g;
    } else {
      this.pos.y += this.vel.y * dt;
      if (this.pos.y <= g && this.vel.y < 0) {
        this.pos.y = g;
        // The legs take the landing: the body sinks with the arrival speed and springs back.
        this.squatV += Math.min(1.6, -this.vel.y * 0.9);
        this.vel.y = 0;
        this.onGround = true;
        this.onStep?.(this.pos.x, this.pos.z, this.yaw, Math.hypot(this.vel.x, this.vel.z), 0);
      }
    }
    this.speed = Math.hypot(this.vel.x, this.vel.z);
    // Actual acceleration along the heading (smoothed) for the balance lean.
    this.acc += ((along - this.prevAlong) / dt - this.acc) * Math.min(1, dt * 6);
    this.prevAlong = along;
    this.animate(dt, along);
    this.sync();
    this.legs(dt, along);
  }

  /**
   * Legs: planted feet and inverse kinematics, as legged robots and game characters are
   * animated - a foot on the ground does not move; a swinging foot flies on an arc to the
   * place the step planner chose; hip-knee-ankle are solved to reach it.
   *  - Moving: the gait phase sets when each foot lifts and lands (stance 60 % of the cycle
   *    walking, 30 % loping - both feet are off the ground in the float). The landing spot
   *    is where the body will be at touchdown plus half the stance travel, 14 cm aside.
   *  - Standing, shuffling round, stopping: reactive steps - a foot steps when it is left
   *    more than ~15 cm from under its hip or twisted more than ~20° from the heading, one
   *    foot at a time (balance by stepping, as a robot steps to its capture point).
   * The pelvis drops when a foot is lower than the leg reaches; a planted sole lies on the
   * slope; footprints are left where the soles actually come down.
   */
  private legs(dt: number, along: number): void {
    const [pelvis, , , , , , , , , hipL, knL, anL, hipR, knR, anR] = this.bones;
    const v = Math.abs(along);
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
    const lx = Math.cos(this.yaw), lz = -Math.sin(this.yaw); // the body's +x (left) in the world
    const nominal = (side: number, out: THREE.Vector3, ahead = 0) =>
      out.set(this.pos.x + lx * side * 0.14 + fx * ahead, 0, this.pos.z + lz * side * 0.14 + fz * ahead);
    const plant = (f: Foot, emit: boolean, rel = true) => {
      // Down where the swing ends relative to the body now (no jump if the speed changed).
      if (rel) toWorld(f.relTo, f.to);
      f.at.copy(f.to);
      f.at.y = this.ground(f.at.x, f.at.z);
      f.yaw = f.toYaw;
      f.swing = false;
      f.react = false;
      f.s = 1;
      if (emit) this.onStep?.(f.at.x, f.at.z, f.yaw, Math.max(v, 0.2), f.side);
    };
    // Body frame (x ahead, z left) to the world, on the ground plane.
    const toWorld = (r: THREE.Vector3, out: THREE.Vector3) =>
      out.set(this.pos.x + fx * r.x + lx * r.z, 0, this.pos.z + fz * r.x + lz * r.z);
    // Lift a foot: to land `ahead` of the hip in the body's frame.
    const lift0 = (f: Foot, ahead: number) => {
      const dx = f.at.x - this.pos.x, dz = f.at.z - this.pos.z;
      f.relFrom.set(dx * fx + dz * fz, 0, dx * lx + dz * lz);
      f.relTo.set(ahead, 0, f.side * 0.14);
    };
    for (const f of this.feet) {
      if (!f.init) {
        nominal(f.side, f.at);
        f.at.y = this.ground(f.at.x, f.at.z);
        f.yaw = this.yaw;
        f.init = true;
      }
    }
    if (!this.onGround) {
      // In the air: the tucked legs of animate(); the feet go with the body and are set
      // down where they are at the landing.
      for (const f of this.feet) {
        nominal(f.side, f.to, 0.05);
        f.toYaw = this.yaw;
        f.swing = false;
      }
      this.wasAir = true;
      return;
    }
    if (this.wasAir) {
      this.wasAir = false;
      for (const f of this.feet) plant(f, false, false);
    }
    const phaseMode = v > 0.12;
    const swingFrac = 0.4 + 0.3 * this.lope;
    const cycleT = (2 * this.stepLen) / Math.max(v, 0.15);
    for (const f of this.feet) {
      if (phaseMode && !f.react) {
        // Left lands at phase 0, right half a cycle later.
        const u = (((this.gaitPhase + (f.side > 0 ? 0 : 0.5)) % 1) + 1) % 1;
        const inSwing = u >= 1 - swingFrac;
        if (inSwing && !f.swing) {
          f.swing = true;
          f.from.copy(f.at);
          f.fromYaw = f.yaw;
          const tLand = (1 - u) * cycleT, stanceT = (1 - swingFrac) * cycleT;
          nominal(f.side, f.to, along * (tLand + stanceT * 0.5));
          f.toYaw = this.yaw + this.omega * (tLand + stanceT * 0.5);
          lift0(f, along * stanceT * 0.5);
        }
        if (f.swing) {
          if (inSwing) f.s = (u - (1 - swingFrac)) / swingFrac;
          else plant(f, true);
        }
      }
      if (f.react) {
        f.s += dt / (phaseMode ? 0.26 : 0.42);
        if (f.s >= 1) plant(f, true);
      }
    }
    // Catch-up: a planted foot the body has left too far (after a landing, a sudden start,
    // a sharp turn) steps at once - a leg is never stretched into a split.
    if (!this.feet.some((f) => f.swing && f.react)) {
      // The stance foot normally leaves the hip by up to half the stance travel (±0.24 m
      // walking, ±0.39 m loping); a little past that it steps.
      const lim = 0.32 + 0.13 * this.lope;
      const nm = new THREE.Vector3();
      let worst: Foot | null = null, worstD = lim;
      for (const f of this.feet) {
        if (f.swing) continue;
        nominal(f.side, nm);
        const d = Math.hypot(f.at.x - nm.x, f.at.z - nm.z);
        if (d > worstD) {
          worstD = d;
          worst = f;
        }
      }
      if (worst) {
        worst.swing = true;
        worst.react = true;
        worst.s = 0;
        worst.from.copy(worst.at);
        worst.fromYaw = worst.yaw;
        nominal(worst.side, worst.to, along * 0.3);
        worst.toYaw = this.yaw;
        lift0(worst, along * 0.15);
      }
    }
    if (!phaseMode) {
      // A swing begun at walking pace ends as a reactive step; then step to rebalance.
      for (const f of this.feet) if (f.swing && !f.react) f.react = true;
      if (!this.feet.some((f) => f.swing)) {
        let worst: Foot | null = null, worstE = 0;
        const nm = new THREE.Vector3();
        for (const f of this.feet) {
          nominal(f.side, nm);
          const e = Math.hypot(f.at.x - nm.x, f.at.z - nm.z) / 0.15 + Math.abs(angleDiff(f.yaw, this.yaw)) / 0.35;
          if (e > worstE) {
            worstE = e;
            worst = f;
          }
        }
        if (worst && worstE > 1) {
          worst.swing = true;
          worst.react = true;
          worst.s = 0;
          worst.from.copy(worst.at);
          worst.fromYaw = worst.yaw;
          nominal(worst.side, worst.to);
          worst.toYaw = this.yaw;
          lift0(worst, 0);
        }
      }
    }
    // Where each sole is now.
    // Low over the ground: the pressurised legs barely lift the boots (ALSJ films).
    const lift = 0.035 + 0.04 * this.lope;
    const foot = this.feet.map((f) => {
      if (!f.swing) {
        // Toe-off: a planted foot the hip has passed rolls onto its toe (heel up a few cm)
        // instead of pulling the body down after it.
        const behind = -((f.at.x - this.pos.x) * fx + (f.at.z - this.pos.z) * fz);
        const toe = 0.07 * THREE.MathUtils.smoothstep(behind, 0.22, 0.45);
        return { p: f.at.clone().setY(f.at.y + toe), yaw: f.yaw, pitch: toe * 4 };
      }
      const s = THREE.MathUtils.clamp(f.s, 0, 1), e = s * s * (3 - 2 * s);
      // In the body's frame: from behind the hip forward to the landing spot ahead of it.
      const p = toWorld(f.relFrom.clone().lerp(f.relTo, e), new THREE.Vector3());
      const pTo = toWorld(f.relTo, new THREE.Vector3());
      const gy = this.ground(p.x, p.z), gTo = this.ground(pTo.x, pTo.z);
      p.y = Math.max(THREE.MathUtils.lerp(f.from.y, gTo, e), gy) + lift * Math.sin(Math.PI * s);
      // Toe off, then the sole levels out for the landing.
      // The stiff boot stays nearly flat: a slight heel-up after the push, level for the landing.
      return { p, yaw: f.fromYaw + angleDiff(f.toYaw, f.fromYaw) * e, pitch: 0.12 * Math.sin(Math.PI * Math.min(1, s * 2)) };
    });
    // Drop the pelvis when a foot is lower than the leg reaches (stepping down, a slope).
    // (A foot far out horizontally only straightens the leg; the body does not sink for it.)
    // Only as far as a leg cannot reach (the leg is 0.84 m hip to ankle): on a slope the
    // downhill knee simply straightens.
    this.object.updateMatrixWorld(true);
    let drop = 0;
    const hp = new THREE.Vector3(), tp = new THREE.Vector3();
    for (const [k, hip] of [[0, hipL], [1, hipR]] as const) {
      // Only for a foot bearing weight: a swinging foot out of reach is simply drawn up
      // (toe-off) - sinking the body for it would fold the other knee up into a split.
      if (this.feet[k].swing) continue;
      hip.getWorldPosition(hp);
      tp.copy(foot[k].p).setY(foot[k].p.y + 0.1);
      drop = Math.max(drop, hp.distanceTo(tp) - 0.83);
    }
    if (drop > 0) {
      pelvis.position.y -= Math.min(drop, 0.15);
      this.object.updateMatrixWorld(true);
    }
    const fwdW = new THREE.Vector3(fx, 0, fz), leftW = new THREE.Vector3(lx, 0, lz), up = new THREE.Vector3(0, 1, 0);
    for (const [k, hip, knee, ankle] of [[0, hipL, knL, anL], [1, hipR, knR, anR]] as const) {
      const f = foot[k];
      // Knee forward and a little out.
      const pole = fwdW.clone().addScaledVector(leftW, (k ? -1 : 1) * 0.15);
      this.ik2(hip, knee, ankle, f.p.clone().setY(f.p.y + 0.1), pole);
      // The sole: on the ground's slope when planted, turned to its own yaw.
      const n = this.feet[k].swing ? up : this.groundNormal(f.p.x, f.p.z);
      const want = new THREE.Quaternion().setFromUnitVectors(up, n)
        .multiply(new THREE.Quaternion().setFromAxisAngle(up, f.yaw))
        .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), f.pitch));
      ankle.quaternion.copy(knee.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(want));
      // The pressurised boot bends at the ankle only ~25°.
      const ang = 2 * Math.acos(Math.min(1, Math.abs(ankle.quaternion.w)));
      if (ang > 0.45) ankle.quaternion.slerp(new THREE.Quaternion(), 1 - 0.45 / ang);
      ankle.updateMatrixWorld(true);
    }
    // Cloth folds at the knees and hips follow the solved legs.
    const b = this.bend.value, b2 = this.bend2.value;
    b.z = THREE.MathUtils.clamp(this.flex(hipL, knL, anL) / 0.9, 0, 1);
    b.w = THREE.MathUtils.clamp(this.flex(hipR, knR, anR) / 0.9, 0, 1);
    b2.x = THREE.MathUtils.clamp(this.hipFlex(hipL, knL) / 0.7, 0, 1);
    b2.y = THREE.MathUtils.clamp(this.hipFlex(hipR, knR) / 0.7, 0, 1);
  }

  /** Bend at the middle joint of a chain, rad. */
  private flex(a: THREE.Bone, b: THREE.Bone, c: THREE.Bone): number {
    const pa = a.getWorldPosition(new THREE.Vector3()), pb = b.getWorldPosition(new THREE.Vector3()), pc = c.getWorldPosition(new THREE.Vector3());
    return pb.clone().sub(pa).angleTo(pc.sub(pb));
  }

  /** Thigh angle from the vertical, rad. */
  private hipFlex(hip: THREE.Bone, knee: THREE.Bone): number {
    const h = hip.getWorldPosition(new THREE.Vector3());
    return knee.getWorldPosition(new THREE.Vector3()).sub(h).angleTo(new THREE.Vector3(0, -1, 0));
  }

  private groundNormal(x: number, z: number): THREE.Vector3 {
    const e = 0.15;
    const dx = this.ground(x + e, z) - this.ground(x - e, z), dz = this.ground(x, z + e) - this.ground(x, z - e);
    const n = new THREE.Vector3(-dx / (2 * e), 1, -dz / (2 * e)).normalize();
    // A sole does not follow a pebble's edge: the tilt is limited to ~20°.
    if (n.y < 0.94) {
      const hz = Math.hypot(n.x, n.z), k = Math.sqrt(1 - 0.94 * 0.94) / hz;
      n.set(n.x * k, 0.94, n.z * k);
    }
    return n;
  }

  /** Two-bone IK (hip-knee-ankle): the end joint to `target`, the knee toward `pole` (world). */
  private ik2(a: THREE.Bone, b: THREE.Bone, c: THREE.Bone, target: THREE.Vector3, pole: THREE.Vector3): void {
    const d1 = b.position.clone(), d2 = c.position.clone();
    const l1 = d1.length(), l2 = d2.length();
    a.quaternion.identity();
    a.updateWorldMatrix(true, false);
    const S = a.getWorldPosition(new THREE.Vector3());
    const D = target.clone().sub(S);
    const dist = THREE.MathUtils.clamp(D.length(), Math.abs(l1 - l2) + 1e-3, l1 + l2 - 1e-3);
    const u = D.normalize();
    const pv = pole.clone().addScaledVector(u, -pole.dot(u));
    if (pv.lengthSq() < 1e-6) pv.set(0, 0, 1);
    pv.normalize();
    const ca = (l1 * l1 - l2 * l2 + dist * dist) / (2 * dist), h = Math.sqrt(Math.max(0, l1 * l1 - ca * ca));
    const E = S.clone().addScaledVector(u, ca).addScaledVector(pv, h), T = S.clone().addScaledVector(u, dist);
    const pq = a.parent!.getWorldQuaternion(new THREE.Quaternion()).invert();
    a.quaternion.setFromUnitVectors(d1.normalize(), E.clone().sub(S).normalize().applyQuaternion(pq));
    a.updateWorldMatrix(false, false);
    const aq = a.getWorldQuaternion(new THREE.Quaternion()).invert();
    b.quaternion.setFromUnitVectors(d2.normalize(), T.clone().sub(E).normalize().applyQuaternion(aq));
    b.updateWorldMatrix(false, true);
  }

  /**
   * Gait cycle (two steps) advancing with the distance covered. Walk below ~0.5 m/s;
   * the skip (a gallop, the same leg always leading: the crews of Apollo 16 and 17
   * found it the least tiring) around 0.6-1.1 m/s; the lope above. Physics on top:
   * the lean atan(a/g) to speed up or stop, the bank atan(v·ω/g) into a turn, the knees
   * as a damped spring that takes each landing; at rest the body breathes and sways.
   */
  private animate(dt: number, along: number): void {
    this.time += dt;
    const v = Math.abs(along);
    const lope = THREE.MathUtils.smoothstep(v, LOPE_V * 0.8, LOPE_V * 1.3);
    const skip = THREE.MathUtils.smoothstep(v, 0.55, 0.75) * (1 - THREE.MathUtils.smoothstep(v, 1.0, 1.2));
    const stepLen = 0.4 + lope * (0.6 + 0.3 * Math.min(1, v / VMAX)); // 0.4 m walking .. ~1.3 m loping
    // Turning on the spot: small shuffling steps.
    const shuffle = this.onGround && v < 0.1 ? Math.min(1, Math.abs(this.omega) / 0.8) : 0;
    if (this.onGround && v > 0.03) this.gaitPhase += (v * dt) / (2 * stepLen);
    else if (shuffle > 0.05) this.gaitPhase += dt * 0.9 * shuffle;
    else this.gaitPhase += (Math.round(this.gaitPhase * 2) / 2 - this.gaitPhase) * Math.min(1, dt * 4);
    const ph = this.gaitPhase * Math.PI * 2;
    const amp = Math.max(Math.min(1, v / 0.35), shuffle * 0.35);
    this.lope = lope;
    this.stepLen = stepLen;
    // Vertical motion of the body: a ballistic float at the end of each lope step,
    // t_f = FLIGHT·L/v, apex g·t_f²/8; the stance leg flexes under the weight.
    const stepT = (this.gaitPhase * 2) % 1;
    let targetBob = 0;
    if (this.onGround && v > 0.03) {
      const tf = (FLIGHT * stepLen) / Math.max(v, 0.3);
      const apex = (Math.max(lope, skip) * (G * tf * tf)) / 8;
      const u = (stepT - (1 - FLIGHT)) / FLIGHT;
      targetBob = u > 0 ? apex * 4 * u * (1 - u) : -0.022 * amp * Math.sin((Math.PI * stepT) / (1 - FLIGHT));
    }
    this.bob += (targetBob - this.bob) * Math.min(1, dt * 20);
    // Knee spring (ω ≈ 9 rad/s, damping ratio 0.55): crouch before a jump, give on landing.
    const squatTarget = this.jumpT > 0 ? 0.13 : 0;
    const k = 80, c = 2 * 0.55 * Math.sqrt(k);
    this.squatV += (k * (squatTarget - this.squat) - c * this.squatV) * dt;
    this.squat = THREE.MathUtils.clamp(this.squat + this.squatV * dt, -0.04, 0.22);
    // At rest: breathing (~15 a minute) and a slow, irregular sway of the weight.
    const still = this.onGround && v < 0.05 && shuffle < 0.05;
    this.idleT = still ? this.idleT + dt : 0;
    const rest = THREE.MathUtils.smoothstep(this.idleT, 0.5, 2);
    const breath = Math.sin(this.time * 1.6) * 0.006 * rest;
    const sway = (Math.sin(this.time * 0.37) * 0.6 + Math.sin(this.time * 0.61 + 1.3) * 0.4) * 0.025 * rest;
    // Balance: the body leans by atan(a/g) (forward to speed up, back to stop), plus a
    // slight standing stoop against the PLSS; it banks into a turn by atan(v·ω/g).
    const targetLean = 0.06 + Math.atan(THREE.MathUtils.clamp(this.acc, -1.2, 1.2) / G) + 0.06 * Math.min(1, v / VMAX) + 0.6 * this.squat;
    // A sprung balance (omega ~5.5 rad/s, damping ~0.6): it overshoots a little and settles,
    // as a body catching its balance does - not a smooth glide to the new angle.
    this.leanV += (30 * (targetLean - this.lean) - 2 * 0.6 * Math.sqrt(30) * this.leanV) * dt;
    this.lean += this.leanV * dt;
    const targetBank = this.onGround ? Math.atan((v * this.omega) / G) * 0.8 : this.bank;
    this.bank += (THREE.MathUtils.clamp(targetBank, -0.35, 0.35) - this.bank) * Math.min(1, dt * 5);
    const [pelvis, spine, , shL, elL, , shR, elR, , hipL, knL, anL, hipR, knR, anR] = this.bones;
    // Moving, the crew kept their knees bent (the suit springs the legs straight only
    // against effort): the body rides 4-9 cm lower than standing.
    pelvis.position.y = J.pelvis[1] + this.bob - this.squat + breath * 0.5 - 0.04 * amp - 0.05 * lope;
    pelvis.rotation.set(this.lean, 0, -this.bank + sway);
    // The shoulders counter-rotate against the hips each step and lead into a turn.
    spine.rotation.set(breath * 0.8, 0.05 * Math.sin(ph) * amp + THREE.MathUtils.clamp(this.omega * 0.12, -0.15, 0.15), -sway * 0.6);
    const air = !this.onGround;
    const hipA = (0.2 + 0.25 * lope) * amp, kneeA = (0.3 + 0.5 * lope) * amp;
    // The skip: the trailing leg follows ~0.35 of a cycle after the lead (not half).
    const offs = Math.PI * (1 - 0.35 * skip);
    const legs: [THREE.Bone, THREE.Bone, THREE.Bone, number][] = [[hipL, knL, anL, 0], [hipR, knR, anR, offs]];
    const sq = this.squat * 4.5; // knee flexion for the spring travel
    for (const [hip, knee, ankle, off] of legs) {
      const p = ph + off, sw = Math.sin(p);
      // The leg leans back with the body so the feet stay under the centre of mass;
      // it stays vertical under a banked or swaying pelvis.
      // In the air (by the vertical speed vy): legs extended just after the push-off, knees
      // drawn a little up through the apex, reaching down and slightly forward to land.
      const vy = this.vel.y, up = THREE.MathUtils.clamp(vy / 1.3, -1, 1), apex = 1 - Math.abs(up);
      hip.rotation.x = air ? -0.12 - 0.25 * apex - 0.12 * Math.max(0, -up) : -sw * hipA - 0.05 - this.lean * 0.9 - sq * 0.5;
      // (The leg IK leaves twists in y/z: cleared, the in-air pose is set by angles.)
      hip.rotation.y = 0;
      hip.rotation.z = this.bank - sway;
      knee.rotation.y = knee.rotation.z = ankle.rotation.y = ankle.rotation.z = 0;
      knee.rotation.x = air ? 0.12 + 0.35 * apex + 0.1 * Math.max(0, -up) : 0.1 + kneeA * Math.max(0, Math.cos(p - 0.6)) + 0.08 * amp + sq;
      ankle.rotation.x = air ? 0.25 * Math.max(0, up) - 0.1 * apex : -hip.rotation.x - knee.rotation.x - this.lean;
    }
    // Arms: held out and bent by the pressurised suit; running, the forearms come up and
    // forward for balance; a small counter-swing; raised a little in the air.
    const arms: [THREE.Bone, THREE.Bone, number][] = [[shL, elL, 0], [shR, elR, Math.PI]];
    // The arms (~7 kg each with the sleeve) lag behind the body's changes of speed and swing
    // on after a stop: a lightly damped pendulum on the shoulder.
    this.armV += (-25 * this.arm - 2 * 0.35 * 5 * this.armV - this.acc * 2.2) * dt;
    this.arm = THREE.MathUtils.clamp(this.arm + this.armV * dt, -0.5, 0.5);
    for (const [sh, el, off] of arms) {
      // The pressurised suit's neutral posture (NASA-STD-3000 neutral body posture, and
      // every Apollo frame): upper arms a little forward, elbows bent ~60°, hands held in
      // front of the waist - an A7L would not let the arms hang straight.
      sh.rotation.x = -0.12 * Math.sin(ph + off + Math.PI) * amp - 0.28 - 0.15 * lope - (air ? 0.3 * Math.max(0, this.vel.y / 1.3) + 0.1 : 0) + this.arm;
      el.rotation.x = -1.0 - 0.3 * lope - 0.15 * skip - 0.3 * this.squat;
    }
    // Cloth folds follow the joints.
    const b = this.bend.value, b2 = this.bend2.value;
    b.set(
      THREE.MathUtils.clamp(-elL.rotation.x / 1.1, 0, 1), THREE.MathUtils.clamp(-elR.rotation.x / 1.1, 0, 1),
      THREE.MathUtils.clamp(knL.rotation.x / 0.9, 0, 1), THREE.MathUtils.clamp(knR.rotation.x / 0.9, 0, 1),
    );
    b2.set(
      THREE.MathUtils.clamp(-hipL.rotation.x / 0.7, 0, 1), THREE.MathUtils.clamp(-hipR.rotation.x / 0.7, 0, 1),
      THREE.MathUtils.clamp(0.3 + this.lean * 1.5, 0, 1), 0,
    );
  }

  /**
   * Seated on the LRV (local to its seat): thighs forward on the seat webbing, shins down
   * to the footrest, leaning back a little against the backrest, the forearms resting on
   * the thighs with the hands palm-down near the knees, elbows out (the pressurised suit
   * keeps them from the body). The commander's right hand is put on the T-handle hand
   * controller each frame by `holdControl`. No gait update.
   */
  seat(commander: boolean): void {
    const [pelvis, spine, head, , , , , , , hipL, knL, anL, hipR, knR, anR] = this.bones;
    pelvis.position.y = J.pelvis[1];
    pelvis.rotation.set(-0.18, 0, 0);
    spine.rotation.set(0.1, 0, 0);
    head.rotation.set(0.12, commander ? 0 : -0.15, 0);
    for (const [hip, knee, ankle, k] of [[hipL, knL, anL, 0.04], [hipR, knR, anR, -0.04]] as const) {
      hip.rotation.set(-1.42, 0, k);
      knee.rotation.x = 1.05;
      ankle.rotation.x = 0.2;
    }
    this.object.position.set(0, 0, 0);
    this.object.rotation.set(0, 0, 0);
    this.seated = commander;
    this.placeHands();
    this.curl(0.4, 0.4);
    this.bend.value.z = this.bend.value.w = 1;
    this.bend2.value.set(1, 1, 0.3, 0);
    this.footY.value = -10;
  }

  /** Seated as commander (true) / LMP (false); null when on foot. */
  private seated: boolean | null = null;
  /** Ride state: torso pitch/roll relative to the seat (rad) and bounce (m), with rates. */
  private rd = { p: 0, pv: 0, r: 0, rv: 0, y: 0, yv: 0 };

  /** Hands on the thighs, a little past the middle, palm down (the commander's right is on the T-handle). */
  private placeHands(): void {
    const [, , , , , wrL, , , wrR, hipL, knL, , hipR, knR] = this.bones;
    const cdr = this.seated === true;
    this.object.updateWorldMatrix(true, true);
    for (const [side, hip, knee, f, dx] of [[0, hipL, knL, cdr ? 0.6 : 0.66, 0.0], [1, hipR, knR, cdr ? 0.62 : 0.56, -0.01]] as const) {
      if (side === 1 && cdr) continue;
      const h = hip.getWorldPosition(new THREE.Vector3()), k = knee.getWorldPosition(new THREE.Vector3());
      const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.object.getWorldQuaternion(new THREE.Quaternion()));
      const p = h.lerp(k, f).addScaledVector(up, 0.155);
      p.add(new THREE.Vector3(dx, 0, 0).applyQuaternion(this.object.getWorldQuaternion(new THREE.Quaternion())));
      this.reach(side, p, DOWN);
      (side ? wrR : wrL).rotation.set(0.12, 0, 0);
    }
  }

  /**
   * Riding the LRV: the body is not bolted to the seat. Each torso is an inverted pendulum
   * on the hips, held by the pressurised suit, the lap belt and the crewman's muscles (a
   * spring-damper, ~1.2 Hz, lightly damped), driven by what the chassis does under it:
   *  - the specific force f = a − g in the rover's frame (forward/back when the throttle or
   *    the brake bites, sideways in a turn, the slope's tilt) leans it by f/h;
   *  - the chassis' pitch and roll accelerations: the body lags behind them (inertia);
   *  - vertically the body rides the webbing seat (~1.6 Hz); when the chassis drops faster
   *    than 1/6 g allows, the crewman floats up off the seat until the belt holds him -
   *    the bouncing ride seen in the Apollo 15-17 rover films.
   * The hands stay where they hold on (thighs, the T-handle): arms re-solved by IK.
   *
   * f: specific force in the rover frame (m/s², +y up, +z forward); alpha: chassis angular
   * acceleration in the rover frame (rad/s²).
   */
  ride(dt: number, f: THREE.Vector3, alpha: THREE.Vector3): void {
    if (this.seated === null || dt <= 0) return;
    const d = this.rd, h = 0.42;
    const sub = Math.max(1, Math.ceil(dt / 0.008)), st = dt / sub;
    const w = 2 * Math.PI * 1.2, z = 0.3, wv = 2 * Math.PI * 1.6, zv = 0.25;
    const fy = Math.max(f.y, 0.2);
    for (let k = 0; k < sub; k++) {
      // Pitch (+ forward): lean back when accelerating, forward when braking; gravity tips
      // a leaning body further (fy/h·sin).
      const ap = -w * w * d.p - 2 * z * w * d.pv - f.z / h - alpha.x + (fy / h) * Math.sin(d.p) * 0.6;
      // Roll (+ toward the right, −x): thrown outward in a turn.
      const ar = -w * w * d.r - 2 * z * w * d.rv + f.x / h - alpha.z + (fy / h) * Math.sin(d.r) * 0.6;
      // Bounce: seat compression (−) or floating up against the belt (+).
      const ay = -wv * wv * d.y - 2 * zv * wv * d.yv - (f.y - G);
      d.pv += ap * st; d.p += d.pv * st;
      d.rv += ar * st; d.r += d.rv * st;
      d.yv += ay * st; d.y += d.yv * st;
      // The backrest stops a lean back; the belt and the knees limit the rest.
      if (d.p < -0.06) { d.p = -0.06; d.pv = Math.max(0, d.pv); }
      if (d.p > 0.35) { d.p = 0.35; d.pv = Math.min(0, d.pv); }
      if (Math.abs(d.r) > 0.25) { d.r = Math.sign(d.r) * 0.25; d.rv = 0; }
      if (d.y < -0.035) { d.y = -0.035; d.yv = Math.max(0, d.yv); }
      if (d.y > 0.07) { d.y = 0.07; d.yv = Math.min(0, d.yv) * 0.3; }
    }
    const [pelvis, spine] = this.bones;
    pelvis.position.y = J.pelvis[1] + d.y;
    // The pelvis rocks a little with the torso (belted), the spine takes the rest.
    pelvis.rotation.set(-0.18 + d.p * 0.25, 0, d.r * 0.3);
    spine.rotation.set(0.1 + d.p * 0.75, 0, d.r * 0.7);
    this.placeHands();
  }

  /**
   * The commander's right hand round the T-handle (world point of the grip, the rover's
   * up): palm on top of the handle, fingers closed round its front. Called every frame,
   * so the hand follows the stick as it is pushed over.
   */
  /**
   * Heaving at something (the overturned rover): both hands on it a shoulder-width apart,
   * palms forward, the body leaning into it and the knees bent. Call after update().
   */
  pushAt(target: THREE.Vector3): void {
    const [pelvis, spine] = this.bones;
    pelvis.position.y -= 0.12;
    pelvis.rotation.x += 0.25;
    spine.rotation.x += 0.2;
    this.object.updateMatrixWorld(true);
    const q = this.object.getWorldQuaternion(new THREE.Quaternion());
    const side = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
    const fwd = new THREE.Vector3(0, 0, 1);
    this.reach(0, target.clone().addScaledVector(side, 0.22), fwd, 0.1);
    this.reach(1, target.clone().addScaledVector(side, -0.22), fwd, 0.1);
    this.curl(1.0, 1.0);
  }

  holdControl(grip: THREE.Vector3, up: THREE.Vector3): void {
    this.object.updateWorldMatrix(true, false);
    const down = up.clone().negate().applyQuaternion(this.object.getWorldQuaternion(new THREE.Quaternion()).invert());
    // The forearm lies along the armrest: the elbow hangs low, under the shoulder.
    this.reach(1, grip, down, -4);
    this.bones[8].rotation.set(0.15, 0, 0);
    this.curl(this.curlL, 1.25);
  }

  private curlL = 0.45;

  /** Curl of the fingers (0 straight … ~1.3 a closed grip), left and right hands. */
  private curl(l: number, r: number): void {
    this.curlL = l;
    for (const h of this.hands) {
      const c = h.s > 0 ? l : r;
      for (let k = 0; k < 8; k += 2) {
        h.j[k].rotation.z = -h.s * c * (0.85 + k * 0.03);
        h.j[k + 1].rotation.z = -h.s * c * 1.05;
      }
      h.j[9].rotation.z = -h.s * c * 0.5;
    }
  }

  /**
   * Two-bone IK: the palm of arm `side` (0 left, 1 right) to the world point `target`,
   * the elbow out and back (as the suit holds it), the forearm turned so the palm faces
   * `palm` (a direction local to the astronaut).
   */
  private reach(side: number, target: THREE.Vector3, palm: THREE.Vector3, poleUp = -0.25): void {
    const sh = this.bones[side ? 6 : 3], el = this.bones[side ? 7 : 4], wr = this.bones[side ? 8 : 5];
    const s = side ? -1 : 1;
    wr.quaternion.identity();
    const q = this.object.getWorldQuaternion(new THREE.Quaternion());
    const d1 = el.position.clone(), g = wr.position.clone().add(GRIP);
    const l1 = d1.length(), l2 = g.length();
    sh.updateWorldMatrix(true, false);
    const S = sh.getWorldPosition(new THREE.Vector3());
    const D = target.clone().sub(S);
    const dist = THREE.MathUtils.clamp(D.length(), Math.abs(l1 - l2) + 1e-3, l1 + l2 - 1e-3);
    const u = D.normalize();
    const pole = new THREE.Vector3(s * 0.75, poleUp, -0.5).applyQuaternion(q);
    const v = pole.addScaledVector(u, -pole.dot(u)).normalize();
    const a = (l1 * l1 - l2 * l2 + dist * dist) / (2 * dist), h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
    const E = S.clone().addScaledVector(u, a).addScaledVector(v, h), T = S.clone().addScaledVector(u, dist);
    const pq = sh.parent!.getWorldQuaternion(new THREE.Quaternion()).invert();
    sh.quaternion.setFromUnitVectors(d1.normalize(), E.clone().sub(S).normalize().applyQuaternion(pq));
    sh.updateWorldMatrix(false, false);
    const sq = sh.getWorldQuaternion(new THREE.Quaternion()), sqi = sq.clone().invert();
    const ax = T.clone().sub(E).normalize();
    el.quaternion.setFromUnitVectors(g.normalize(), ax.clone().applyQuaternion(sqi));
    // Pronation: turn the forearm about its own axis until the palm faces `palm`.
    const n = new THREE.Vector3(-s, 0, 0).applyQuaternion(sq.clone().multiply(el.quaternion));
    const want = palm.clone().applyQuaternion(q);
    n.addScaledVector(ax, -n.dot(ax));
    want.addScaledVector(ax, -want.dot(ax));
    if (n.lengthSq() > 1e-8 && want.lengthSq() > 1e-8) {
      const ang = Math.atan2(n.clone().cross(want).dot(ax), n.dot(want));
      const tw = new THREE.Quaternion().setFromAxisAngle(ax, ang);
      el.quaternion.copy(sqi.multiply(tw).multiply(sq).multiply(el.quaternion));
    }
    el.updateWorldMatrix(false, true);
    // Cloth folds at the elbow follow its bend.
    const flex = E.clone().sub(S).normalize().angleTo(ax);
    this.bend.value.setComponent(side, THREE.MathUtils.clamp(flex / 1.1, 0, 1));
  }

  /** Seconds standing still (the camera may come round to the front). */
  get idleTime(): number {
    return this.idleT;
  }

  private sync(): void {
    this.object.position.copy(this.pos);
    this.object.rotation.set(0, this.yaw, 0);
    this.footY.value = this.pos.y;
    this.object.updateMatrixWorld(true);
  }

  get heading(): number {
    const h = (Math.atan2(Math.sin(this.yaw), -Math.cos(this.yaw)) * 180) / Math.PI;
    return h < 0 ? h + 360 : h;
  }

  /**
   * Re-shoot the visor reflection (every 3rd call). The astronaut is hidden meanwhile
   * (the visor must not mirror its own helmet from inside); `hide` lists other things
   * a cube face must not draw (screen-space effects such as the lens flare).
   */
  updateVisor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, hide: (on: boolean) => void): void {
    if (this.visorFrame++ % 3 !== 0) return;
    this.visor.getWorldPosition(this.visorCam.position);
    this.visorCam.updateMatrixWorld();
    const shadows = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false;
    this.object.visible = false;
    hide(true);
    this.visorCam.update(renderer, scene);
    hide(false);
    this.object.visible = true;
    renderer.shadowMap.autoUpdate = shadows;
  }

  /** Free the GPU resources (the suit surface itself is shared between EVAs). */
  dispose(): void {
    this.visorRT.dispose();
    this.object.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m !== this.mesh) disposeGeometry(m);
    });
    for (const m of this.materials) m.dispose();
  }
}

/** US flag patch (13 stripes, blue canton with stars as dots). */
function flagTexture(): THREE.CanvasTexture {
  // 1.9 : 1, 13 stripes, canton 7 stripes high and 0.76 of the hoist wide, 50 stars.
  const c = document.createElement('canvas');
  c.width = 228;
  c.height = 120;
  const g = c.getContext('2d')!;
  const sh = c.height / 13;
  for (let i = 0; i < 13; i++) {
    g.fillStyle = i % 2 ? '#f3f1ea' : '#b22234';
    g.fillRect(0, Math.floor(i * sh), c.width, Math.ceil(sh) + 1);
  }
  const cw = c.height * 0.76, ch = sh * 7;
  g.fillStyle = '#3c3b6e';
  g.fillRect(0, 0, cw, ch);
  g.fillStyle = '#f3f1ea';
  for (let r = 0; r < 9; r++)
    for (let k = 0; k < (r % 2 ? 5 : 6); k++) {
      g.beginPath();
      g.arc((cw / 12) * (1 + 2 * k + (r % 2)), (ch / 10) * (r + 1), 1.6, 0, Math.PI * 2);
      g.fill();
    }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
