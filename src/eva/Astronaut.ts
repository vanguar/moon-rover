import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { disposeGeometry } from '../render/modelDetail';
import { flagTexture } from './flag';
import { aboveMarks } from '../render/soilMark';
import { sunMask } from '../render/sunMask';
import type { TerrainData } from '../terrain/TerrainData';
import { FINGERS, HELMET, J, KIND, THUMB, VISOR, mir, suitArrays, suitFromArrays, type SuitArrays, type V3 } from './suit';

/**
 * An Apollo astronaut on foot (EVA) in the A7L-B suit.
 *
 * All of its cloth is one skinned surface (suit.ts): garment, LEVA hood, covers of the PLSS
 * and the OPS, gloves, overshoes. Only what really is hard is separate meshes on the bones:
 * the gold visor, RCU switches, camera, connectors, hoses, wrist rings, the cuff checklist.
 *
 * Physics (mass ≈ 170 kg: ~80 kg crewman + ~90 kg suit and PLSS; weight on the Moon
 * 275 N). Ground friction μ ≈ 0.6 limits every horizontal force to μ·m·g, so
 *  - speed changes stay below μ·g ≈ 1 m/s² (0.65 up, 0.8 down: 2–3 steps to stop);
 *  - turns are limited by v²/r ≤ μ·g: angular rate ≤ μ·g / v (wide arcs when running);
 *  - to accelerate without toppling the body leans by atan(a/g): ~22° on the Moon for
 *    0.65 m/s² (4° on Earth) - why the astronauts leaned so far into a start and back to
 *    stop. The whole body leans: the feet stay behind it, the trunk pitches the rest.
 * Gaits, after the Apollo Lunar Surface Journal and video analyses of the EVAs: a
 * flat-footed waddle when slow (~0.4 m steps, a foot always down, the weight rocking over
 * the standing leg) and the lope - a run with alternating feet - up to ~1.5 m/s with steps
 * of ~1.4 m. More than half of a lope step T = L/v is a ballistic float: the body leaves the
 * ground at g·t/2 and rises g·t²/8 (5-6 cm), and the standing leg gives just so much that the
 * speed of the body runs on without a break: sinking g·t/2, stopped, thrown up again. The
 * arms and the pack are not driven but hang on springs: they lag, swing and settle. The
 * two-footed kangaroo jump (Space) leaves at 1.3 m/s: 0.52 m up, 1.6 s aloft.
 *
 * Ground: terrain or a rock top, whichever is higher; rocks up to 0.3 m are stepped
 * onto, a higher face stops the body, an edge is a free fall; terrain over ~25° refuses.
 */
const G = 1.62;
const MU = 0.6;
const VMAX = 1.5;
const VBACK = 0.4;
const ACCEL = 0.65;
const DECEL = 0.8;
const MAX_SLOPE = Math.tan(THREE.MathUtils.degToRad(25));
const STEP = 0.3;
const BODY_R = 0.32;
/** Ways to try against an obstacle, rad off the course. */
const SLIDE = [0, 0.3, -0.3, 0.6, -0.6, 0.9, -0.9, 1.2, -1.2];
const LOPE_V = 0.6;
/** Half the width between the feet, m. */
const STANCE = 0.165;
/** Share of a lope step spent in the air. */
const FLIGHT = 0.55;

export interface EvaInput {
  fwd: number;
  turn: number;
  jump: boolean;
}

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
  /** Pitch of the sole at lift-off. */
  off: number;
  /** While swinging: where the foot is relative to the body at lift-off and where it is
   *  to be at touchdown, in the body's frame (x ahead, z to the left). The swing runs
   *  between them in that frame, so it never trails behind or reaches ahead of the
   *  step's ends, and in a turn the landing spot turns with the body. */
  relFrom: THREE.Vector3;
  relTo: THREE.Vector3;
}

let suitGeometry: THREE.BufferGeometry | null = null;

/** One seamless suit surface (built once per page), skinned to the bone segments. */
function buildSuitGeometry(): THREE.BufferGeometry {
  if (suitGeometry) return suitGeometry;
  suitGeometry = suitFromArrays(suitArrays());
  return suitGeometry;
}

/**
 * Build the suit surface in a worker (it takes a second or two): the game runs on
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
  /** A boot leaves the ground at (x, z), pushing back: soil flies off the toe. */
  onPush?: (x: number, z: number, yaw: number, v: number) => void;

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
  omega = 0;
  private idleT = 0;
  private time = 0;
  private footY = { value: 0 };
  private bands = { value: 1 };
  private flagTex?: THREE.CanvasTexture;
  /** Joint bend for the cloth folds: elbows L/R, knees L/R; hips L/R, waist. */
  private bend = { value: new THREE.Vector4() };
  private bend2 = { value: new THREE.Vector4() };
  private mesh: THREE.SkinnedMesh;
  private leanV = 0;
  /** Arms, left and right, on the springs of the suit: fore-aft swing, out to the side, elbow; rad and rad/s. */
  private arms = [1, -1].map((s) => ({ s, x: -0.2, xv: 0, z: 0.16, zv: 0, e: -0.7, ev: 0 }));
  /** The pelvis' height and its rate in the last frame (what shakes the arms and the pack). */
  private ride0 = { y: NaN, v: 0, a: 0 };
  /** Trunk against the pelvis, lagging: pitch, roll. */
  private pack = { p: 0, pv: 0, r: 0, rv: 0 };
  /** How far the pelvis is let down to a foot out of reach, m. */
  private drop = 0;
  /** The legs' last pose, and how much of it is still left in the present one (after a landing). */
  private legPose = Array.from({ length: 6 }, () => new THREE.Quaternion());
  private legHold = 0;
  /** The feet trail the body by this much while it leans into a change of speed, m. */
  private trail = 0;
  /** Pushing at something heavy: asked for in this frame, and how far he has leant into it (0..1). */
  private heaving = false;
  private heave = 0;
  private lope = 0;
  private stepLen = 0.4;
  private wasAir = false;
  /**
   * Feet: where each one stands (world, sole on the ground) and its yaw; while it swings,
   * from where to where. side +1 left, -1 right.
   */
  private feet: Foot[] = [1, -1].map((side) => ({
    side, at: new THREE.Vector3(), yaw: 0, from: new THREE.Vector3(), to: new THREE.Vector3(),
    fromYaw: 0, toYaw: 0, s: 1, swing: false, react: false, init: false, off: 0,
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
  /** Has the visor anything to mirror yet? (Black until the first shot.) */
  get mirrors(): boolean {
    return this.visorFrame > 0;
  }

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

  /**
   * The suit's outer cloth. Everything is fixed to the garment (rest-pose coordinates):
   * the weave, creases and seams, the red bands of the commander, the flag, the dust.
   */
  private fabric(): THREE.MeshStandardMaterial {
    const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.93, metalness: 0 });
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, sunMask, {
        uBend: this.bend, uBend2: this.bend2, uFoldCount: { value: 9 }, uBands: this.bands,
        uFlag: { value: (this.flagTex ??= flagTexture()) },
      });
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec2 aSuit;\nvarying vec2 vSuit;\nvarying vec3 vSuitO, vSuitON;\nvarying mat3 vRestToView;')
        // (Three times the usual offset along the normal: on rounded cloth the shadow map's texels
        // drew bars of false shadow.)
        .replace('#include <shadowmap_vertex>', THREE.ShaderChunk.shadowmap_vertex.replace(/directionalLightShadow\.normalBias|directionalLightShadows\[ i \]\.shadowNormalBias/g, '$& * 3.0'))
        .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
vSuitO = position;
vSuitON = normal;
vSuit = aSuit;
vRestToView = mat3(modelViewMatrix) * mat3(skinMatrix);`);
      sh.fragmentShader = `#define SUN_MASK\n${sh.fragmentShader}`
        .replace('#include <common>', SUIT_PARS)
        .replace('#include <color_fragment>', SUIT_COLOR)
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
{
  // The relief's slope tilts the normal, carried into view space through the skin.
  vec3 gv = vRestToView * suitG;
  normal = normalize(normal - (gv - dot(gv, normal) * normal));
}`)
        // (three.js turns its shadow samples by a noise of the pixel's place: on white cloth every
        // soft edge was a grid of dots. A fixed rosette of five bilinear samples is smooth.)
        .replace('#include <shadowmap_pars_fragment>', THREE.ShaderChunk.shadowmap_pars_fragment.split('interleavedGradientNoise( gl_FragCoord.xy ) * PI2').join('0.7'))
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = suitRough;')
        .replace('#include <lights_fragment_begin>', THREE.ShaderChunk.lights_fragment_begin.replace(
          'getDirectionalLightInfo( directionalLight, directLight );',
          // (At the terminator the shadow map is too coarse: bars of false shadow. The cloth goes
          // dark there by itself a little sooner.)
          `getDirectionalLightInfo( directionalLight, directLight );
		directLight.color *= smoothstep( 0.03, 0.24, dot( nonPerturbedNormal, directLight.direction ) ) * ( 0.45 + 0.55 * smoothstep( 0.15, 0.6, vSuit.y ) );`,
        ))
        // The sunlit soil all round lights the shaded side from below: no suit in the
        // photographs is black in its own shade.
        .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
{
  vec3 upV = normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz );
  #if NUM_DIR_LIGHTS > 0
  vec3 sunC = directionalLights[ 0 ].color * max( dot( upV, directionalLights[ 0 ].direction ), 0.0 );
  reflectedLight.indirectDiffuse += sunC * vec3( 0.125, 0.12, 0.112 ) * ( 0.62 - 0.38 * dot( normal, upV ) ) * vSuit.y * BRDF_Lambert( material.diffuseColor );
  #endif
}`);
    };
    m.customProgramCacheKey = () => 'suit-cloth';
    this.materials.push(m);
    return m;
  }

  private buildModel(): THREE.SkinnedMesh {
    const plain = (color: number, rough = 0.9, metal = 0) => {
      const m = new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal });
      this.materials.push(m);
      return m;
    };
    const red = plain(0x9c2a20, 0.45, 0.3), blue = plain(0x27509a, 0.45, 0.3), dark = plain(0x202226, 0.5), metal = plain(0xb4b8be, 0.34, 0.85);
    const hose = plain(0xb9b4a6, 0.85), paper = plain(0xd9d4c4, 0.85), glass = plain(0x0c0e10, 0.12);
    // LEVA gold visor: a vacuum-deposited gold film (bronze-gold, mirror-smooth) under a
    // clear protective coat that adds its own white glint of the Sun.
    const gold = new THREE.MeshPhysicalMaterial({
      color: 0xd9a548, metalness: 1, roughness: 0.05, clearcoat: 1, clearcoatRoughness: 0.02,
      envMap: this.visorRT.texture, envMapIntensity: 1.1,
    });
    this.materials.push(gold);

    // Skeleton: bones at the rest-pose joints (positions relative to the parent).
    const mk = (parent: THREE.Bone | null, at: V3, from: V3 = [0, 0, 0]) => {
      const b = new THREE.Bone();
      b.position.set(at[0] - from[0], at[1] - from[1], at[2] - from[2]);
      parent?.add(b);
      this.bones.push(b);
      return b;
    };
    const pelvis = mk(null, J.pelvis), spine = mk(pelvis, J.spine, J.pelvis);
    mk(spine, J.head, J.spine);
    const shL = mk(spine, J.shoulder, J.spine), elL = mk(shL, J.elbow, J.shoulder), wrL = mk(elL, J.wrist, J.elbow);
    const shR = mk(spine, mir(J.shoulder), J.spine), elR = mk(shR, mir(J.elbow), mir(J.shoulder)), wrR = mk(elR, mir(J.wrist), mir(J.elbow));
    const hipL = mk(pelvis, J.hip, J.pelvis), knL = mk(hipL, J.knee, J.hip);
    mk(knL, J.ankle, J.knee);
    const hipR = mk(pelvis, mir(J.hip), J.pelvis), knR = mk(hipR, mir(J.knee), mir(J.hip));
    mk(knR, mir(J.ankle), mir(J.knee));
    // The palm faces the body's midline in the rest pose; the fingers curl towards it.
    for (const [wr, s] of [[wrL, 1], [wrR, -1]] as const) {
      const j: THREE.Object3D[] = [];
      for (const f of FINGERS) {
        const base = mk(wr, [0, f.y, f.z]);
        j.push(base, mk(base, [0, -f.a, 0]));
      }
      const T = THUMB, base = mk(wr, [T.at[0] * s, T.at[1], T.at[2]]);
      j.push(base, mk(base, [T.dir[0] * s * T.a, T.dir[1] * T.a, T.dir[2] * T.a]));
      this.hands.push({ s, j });
    }
    const mesh = new THREE.SkinnedMesh(buildSuitGeometry(), this.fabric());
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.add(pelvis);
    mesh.updateMatrixWorld(true); // bind-pose inverses come from the bones' world matrices
    mesh.bind(new THREE.Skeleton(this.bones));
    mesh.frustumCulled = false;
    this.object.add(mesh);

    // Hard parts, attached to bones (positions in the rest pose).
    const add = (g: THREE.BufferGeometry, m: THREE.Material, bone: THREE.Bone, at: V3, boneAt: V3) => {
      const o = new THREE.Mesh(g, m);
      o.position.set(at[0] - boneAt[0], at[1] - boneAt[1], at[2] - boneAt[2]);
      o.castShadow = o.receiveShadow = true;
      bone.add(o);
      return o;
    };
    const X = new THREE.Vector3(0, 1, 0);
    const turned = (profile: [number, number][], seg = 28) => new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), seg);
    this.visor = add(new THREE.SphereGeometry(1, 56, 36, 0, Math.PI), gold, spine, VISOR.at, J.spine);
    this.visor.scale.set(...VISOR.r);
    // The PLSS antenna: a thin whip on the OPS.
    add(new THREE.CylinderGeometry(0.0022, 0.0035, 0.31, 6), metal, spine, [0.13, 2.1, -0.3], J.spine);
    add(new THREE.CylinderGeometry(0.009, 0.011, 0.025, 10), dark, spine, [0.13, 1.955, -0.3], J.spine);
    // RCU: the oxygen gauge and the warning flags on top, where he looks down at them, the fan,
    // pump and mode switches, the push-to-talk bar; its front carries the camera bracket.
    add(new RoundedBoxGeometry(0.07, 0.006, 0.05, 1, 0.002), glass, spine, [-0.045, 1.607, 0.215], J.spine);
    for (const [x, r] of [[0.025, 0.007], [0.055, 0.007], [0.088, 0.011]] as const) add(new THREE.CylinderGeometry(r, r * 1.15, 0.022, 12), metal, spine, [x, 1.598, 0.215], J.spine);
    add(new RoundedBoxGeometry(0.018, 0.05, 0.03, 1, 0.004), dark, spine, [0.146, 1.51, 0.232], J.spine);
    add(new RoundedBoxGeometry(0.06, 0.036, 0.014, 1, 0.003), metal, spine, [0, 1.442, 0.276], J.spine);
    add(new RoundedBoxGeometry(0.085, 0.03, 0.004, 1, 0.001), dark, spine, [0.03, 1.545, 0.279], J.spine);
    // The Hasselblad: silver body, black lens with its rings, the magazine behind.
    add(new RoundedBoxGeometry(0.082, 0.082, 0.062, 2, 0.006), metal, spine, [0, 1.386, 0.29], J.spine);
    add(new RoundedBoxGeometry(0.074, 0.078, 0.034, 2, 0.006), metal, spine, [0, 1.386, 0.246], J.spine);
    const lens = add(turned([[0, 0], [0.031, 0], [0.031, 0.012], [0.028, 0.014], [0.028, 0.03], [0.0305, 0.032], [0.0305, 0.046], [0.026, 0.048], [0.024, 0.04], [0, 0.038]]), dark, spine, [0, 1.388, 0.32], J.spine);
    lens.rotation.x = Math.PI / 2;
    add(new THREE.CylinderGeometry(0.007, 0.007, 0.05, 10), dark, spine, [0.02, 1.33, 0.288], J.spine);
    // Oxygen connectors (blue in, red out) and the water one, on the chest below the RCU; the
    // hoses in their cloth sleeves swing out and round to the PLSS (AS11-40-5903).
    const plugs: [number, number, THREE.Material, number][] = [[0.1, 1.345, blue, 0.018], [0.118, 1.262, red, 0.018], [-0.1, 1.345, blue, 0.018], [-0.118, 1.262, red, 0.018], [0.03, 1.262, metal, 0.011]];
    for (const [cx, cy, col, r] of plugs) {
      const sx = Math.sign(cx), side = Math.abs(cx), z = 0.17 - (side - 0.06) * 0.2;
      const out = new THREE.Vector3(sx * side * 1.6, -0.05, 1).normalize(), q = new THREE.Quaternion().setFromUnitVectors(X, out);
      const flange = add(turned([[r * 1.9, -0.02], [r * 1.9, 0.006], [r * 2.15, 0.012], [r * 2.1, 0.022], [0, 0.022]]), metal, spine, [cx, cy, z], J.spine);
      const collar = add(turned([[r * 1.25, 0.02], [r * 1.72, 0.022], [r * 1.72, 0.034], [r * 1.55, 0.036], [r * 1.55, 0.044], [r * 1.72, 0.046], [r * 1.72, 0.054], [r * 1.2, 0.058], [0, 0.058]]), col, spine, [cx, cy, z], J.spine);
      flange.quaternion.copy(q);
      collar.quaternion.copy(q);
      // (Kept above the waist: seated, the thighs come up to ~1.05 m.)
      const p0 = new THREE.Vector3(cx, cy, z).addScaledVector(out, 0.05), low = r < 0.015 ? 0.05 : cy < 1.3 ? 0.03 : 0;
      const pts = [p0, p0.clone().addScaledVector(out, 0.032).add(new THREE.Vector3(sx * 0.018, -0.012, 0)), new THREE.Vector3(sx * (side + 0.062), cy - 0.05, z + 0.022),
        new THREE.Vector3(sx * 0.228, 1.235 - low, 0.118), new THREE.Vector3(sx * 0.258, 1.205 - low, 0.0), new THREE.Vector3(sx * 0.24, 1.2 - low, -0.12), new THREE.Vector3(sx * 0.19, 1.2 - low, -0.2)];
      const curve = new THREE.CatmullRomCurve3(pts), tube = new THREE.TubeGeometry(curve, 72, r, 10);
      // The sleeve gathers: soft uneven rings along it.
      const P = tube.getAttribute('position') as THREE.BufferAttribute, N = tube.getAttribute('normal') as THREE.BufferAttribute;
      for (let i = 0; i < P.count; i++) {
        const row = Math.floor(i / 11), k = 0.0016 * Math.sin(row * 2.1 + Math.sin(row * 0.7) * 2 + cx * 50) + 0.001 * Math.sin(row * 0.9 + (i % 10));
        P.setXYZ(i, P.getX(i) + N.getX(i) * k, P.getY(i) + N.getY(i) * k, P.getZ(i) + N.getZ(i) * k);
      }
      tube.computeVertexNormals();
      add(tube, hose, spine, [0, 0, 0], J.spine);
    }
    // The cuff checklist on the left gauntlet: a small ring-bound book of stiff cards on a strap.
    {
      const fore = new THREE.Vector3(J.wrist[0] - J.elbow[0], J.wrist[1] - J.elbow[1], J.wrist[2] - J.elbow[2]).normalize();
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, -1, 0), fore);
      const c: V3 = [J.wrist[0] - fore.x * 0.07, J.wrist[1] - fore.y * 0.07, J.wrist[2] - fore.z * 0.07];
      const off = (v: V3): V3 => {
        const o = new THREE.Vector3(...v).applyQuaternion(q);
        return [c[0] + o.x, c[1] + o.y, c[2] + o.z];
      };
      for (let k = 0; k < 4; k++) {
        const card = add(new RoundedBoxGeometry(0.0022, 0.082, 0.1, 1, 0.001), paper, elL, off([0.097 + k * 0.0034, 0.002 * (k % 2), 0.0015 * k]), J.elbow);
        card.quaternion.copy(q).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), (k - 1) * 0.035));
      }
      for (let k = 0; k < 6; k++) {
        const ring = add(new THREE.TorusGeometry(0.0065, 0.0011, 5, 10), metal, elL, off([0.103, 0.043, -0.04 + k * 0.016]), J.elbow);
        ring.quaternion.copy(q);
      }
      const strap = add(new THREE.TorusGeometry(0.091, 0.006, 6, 28), dark, elL, off([0, 0.004, 0]), J.elbow);
      strap.quaternion.copy(q).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2));
      strap.scale.set(1, 1, 2.2);
    }
    this.materials.forEach(aboveMarks);
    this.curl(0.45, 0.45);
    // First-person eye point inside the helmet.
    this.camAnchor.position.set(HELMET[0], HELMET[1] - J.spine[1] + 0.01, 0.09);
    this.camAnchor.rotation.y = Math.PI; // (a camera looks along its -z)
    spine.add(this.camAnchor);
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
    let along = this.vel.x * Math.sin(this.yaw) + this.vel.z * Math.cos(this.yaw);
    if (this.onGround) {
      // Turning: v²/r ≤ μ·g → the angular rate is limited by traction when running.
      const vAbs = Math.abs(along);
      const omega = Math.min(2.2, (MU * G) / Math.max(vAbs, 0.25));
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
          for (const f of this.feet) this.onPush?.(f.at.x, f.at.z, this.yaw, 1.2);
        }
      }
    } else this.vel.y -= G * dt;

    const run = Math.hypot(this.vel.x, this.vel.z) * dt;
    if (this.solid(this.pos.x, this.pos.z, BODY_R)) this.stepClear(dt);
    else if (run > 1e-5) {
      // Against hardware, a rock or a steep wall: along it, whichever way bends the path less.
      const dir = Math.atan2(this.vel.x, this.vel.z);
      let went = -1;
      for (const off of SLIDE) {
        const c = Math.cos(off), x = this.pos.x + Math.sin(dir + off) * run * c, z = this.pos.z + Math.cos(dir + off) * run * c;
        if (this.blocked(x, z, Math.sin(dir + off), Math.cos(dir + off))) continue;
        this.pos.x = x;
        this.pos.z = z;
        went = c;
        break;
      }
      if (went < 0) {
        this.vel.x = 0;
        this.vel.z = 0;
        along = 0;
      } else if (went < 1) along = THREE.MathUtils.clamp(along, -VMAX * went, VMAX * went);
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

  /** Is there no way to (x, z), going in the direction (ux, uz)? */
  private blocked(x: number, z: number, ux: number, uz: number): boolean {
    const t = this.terrain, h = t.height(x, z), climb = (t.height(x + ux * 0.6, z + uz * 0.6) - h) / 0.6;
    // (Already on a slope too steep, the way down is open.)
    if (climb > MAX_SLOPE || (climb < -MAX_SLOPE && -climb > 1.05 * Math.abs(t.height(this.pos.x + ux * 0.6, this.pos.z + uz * 0.6) - t.height(this.pos.x, this.pos.z)) / 0.6)) return true;
    if (this.solid(x, z, BODY_R)) return true;
    const ax = x + ux * BODY_R, az = z + uz * BODY_R;
    const top = Math.max(this.ground(x, z), this.ground(ax, az)), terr = Math.max(h, t.height(ax, az));
    return top > terr + 0.01 && top - this.pos.y > (this.onGround ? STEP : 0.02);
  }

  /**
   * Inside something solid (a jump that came down against a strut, a shoulder turned into the
   * ladder): no step from there is free, so he is moved to the nearest free place.
   */
  private stepClear(dt: number): void {
    for (let r = 0.05; r < 3; r += r < 0.6 ? 0.05 : 0.15)
      for (let k = 0; k < 24; k++) {
        const a = this.yaw + Math.PI + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * (Math.PI / 12), x = Math.sin(a), z = Math.cos(a);
        if (this.solid(this.pos.x + x * (r + 0.02), this.pos.z + z * (r + 0.02), BODY_R)) continue;
        const go = Math.min(r + 0.02, dt);
        this.pos.x += x * go;
        this.pos.z += z * go;
        return;
      }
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
      out.set(this.pos.x + lx * side * STANCE + fx * (ahead - this.trail), 0, this.pos.z + lz * side * STANCE + fz * (ahead - this.trail));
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
      f.relTo.set(ahead - this.trail, 0, f.side * STANCE * (1 - 0.25 * this.lope));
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
      this.easeLegs(Math.exp(-dt * 9));
      this.clearSoles();
      for (const f of this.feet) {
        const a = (f.side > 0 ? anL : anR).getWorldPosition(f.to);
        nominal(f.side, f.at, 0.05);
        f.to.set(a.x + THREE.MathUtils.clamp(f.at.x - a.x, -0.05, 0.05), 0, a.z + THREE.MathUtils.clamp(f.at.z - a.z, -0.05, 0.05));
        f.toYaw = this.yaw;
        f.off = 0;
        f.swing = false;
      }
      this.drop = 0;
      this.wasAir = true;
      return;
    }
    if (this.wasAir) {
      this.wasAir = false;
      this.legHold = 1;
      for (const f of this.feet) plant(f, false, false);
    }
    const phaseMode = v > 0.12;
    const swingFrac = 0.4 + (0.1 + FLIGHT / 2) * this.lope;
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
          this.onPush?.(f.at.x + Math.sin(f.yaw) * 0.15, f.at.z + Math.cos(f.yaw) * 0.15, this.yaw, v);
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
    // Where each sole is now: the ankle (10 cm above the sole at rest) and the pitch (heel up +).
    const B = 0.12; // ball of the foot ahead of the ankle
    const onBall = (x: number, y: number, z: number, yaw: number, pitch: number) => {
      // Rolled over the ball, which stays where it is.
      const c = Math.cos(pitch), sn = Math.sin(pitch), a = B - B * c + 0.1 * sn;
      return new THREE.Vector3(x + Math.sin(yaw) * a, y + 0.1 * c + B * sn, z + Math.cos(yaw) * a);
    };
    const foot = this.feet.map((f) => {
      if (!f.swing) {
        // Push-off: the heel comes up as the hip passes ahead of the foot, the leg stretching.
        const behind = -((f.at.x - this.pos.x) * fx + (f.at.z - this.pos.z) * fz);
        const pitch = (0.3 + 0.25 * this.lope) * THREE.MathUtils.smoothstep(behind, 0.1, 0.36) * Math.min(1, v / 0.25);
        f.off = pitch;
        return { p: onBall(f.at.x, f.at.y, f.at.z, f.yaw, pitch), x: f.at.x, z: f.at.z, yaw: f.yaw, pitch };
      }
      const s = THREE.MathUtils.clamp(f.s, 0, 1), e = s * s * (3 - 2 * s);
      // In the body's frame: trailing a moment after the push, forward past the landing spot,
      // and back to meet the ground that runs up under it.
      const r = f.relFrom.clone().lerp(f.relTo, e);
      r.x += this.lope * (0.05 * Math.sin(Math.PI * Math.max(0, s * 2 - 1)) - 0.05 * Math.sin(Math.PI * Math.min(1, s * 2.5)));
      const p = toWorld(r, new THREE.Vector3()), pTo = toWorld(f.relTo, new THREE.Vector3());
      const gy = this.ground(p.x, p.z), gTo = this.ground(pTo.x, pTo.z);
      // Low over the ground: the pressurised legs barely lift the boots (ALSJ films).
      const lift = (0.045 + 0.04 * this.lope) * Math.pow(Math.sin(Math.PI * Math.pow(s, 0.8)), 1.2);
      const y = Math.max(THREE.MathUtils.lerp(f.from.y, gTo, e), gy) + lift;
      const yaw = f.fromYaw + angleDiff(f.toYaw, f.fromYaw) * e;
      // The toe hangs after the push, then the sole levels, the toe a little up to land.
      const pitch = f.off * (1 - THREE.MathUtils.smoothstep(s, 0.1, 0.55)) + 0.18 * this.lope * Math.sin(Math.PI * Math.min(1, s * 1.8)) * (s < 0.556 ? 1 : 0) - (0.06 + 0.08 * this.lope) * Math.sin(Math.PI * THREE.MathUtils.smoothstep(s, 0.55, 1));
      return { p: onBall(p.x, y, p.z, yaw, pitch), x: p.x, z: p.z, yaw, pitch };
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
      tp.copy(foot[k].p);
      drop = Math.max(drop, hp.distanceTo(tp) - 0.818);
    }
    this.drop += (Math.min(drop, 0.18) - this.drop) * Math.min(1, dt * 16);
    if (this.drop > 1e-4) {
      pelvis.position.y -= this.drop;
      this.object.updateMatrixWorld(true);
    }
    const fwdW = new THREE.Vector3(fx, 0, fz), leftW = new THREE.Vector3(lx, 0, lz), up = new THREE.Vector3(0, 1, 0);
    for (const [k, hip, knee, ankle] of [[0, hipL, knL, anL], [1, hipR, knR, anR]] as const) {
      const f = foot[k];
      // Knee forward and a little out.
      const pole = fwdW.clone().addScaledVector(leftW, (k ? -1 : 1) * 0.15);
      this.ik2(hip, knee, ankle, f.p, pole);
      // The sole: on the ground's slope when planted, turned to its own yaw.
      const n = this.feet[k].swing ? up : this.groundNormal(f.x, f.z);
      const want = new THREE.Quaternion().setFromUnitVectors(up, n)
        .multiply(new THREE.Quaternion().setFromAxisAngle(up, f.yaw))
        .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), f.pitch));
      ankle.quaternion.copy(knee.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(want));
      // The pressurised boot bends at the ankle only ~30°.
      const ang = 2 * Math.acos(Math.min(1, Math.abs(ankle.quaternion.w)));
      if (ang > 0.55) ankle.quaternion.slerp(new THREE.Quaternion(), 1 - 0.55 / ang);
      ankle.updateMatrixWorld(true);
    }
    this.legHold *= Math.exp(-dt * 14);
    this.easeLegs(this.legHold > 0.02 ? this.legHold : 0);
    this.clearSoles();
    // Cloth folds at the knees and hips follow the solved legs.
    const b = this.bend.value, b2 = this.bend2.value;
    b.z = THREE.MathUtils.clamp(this.flex(hipL, knL, anL) / 0.9, 0, 1);
    b.w = THREE.MathUtils.clamp(this.flex(hipR, knR, anR) / 0.9, 0, 1);
    b2.x = THREE.MathUtils.clamp(this.hipFlex(hipL, knL) / 0.7, 0, 1);
    b2.y = THREE.MathUtils.clamp(this.hipFlex(hipR, knR) / 0.7, 0, 1);
  }

  /** Mix the legs with their pose of the last frame (share `keep` of it): no jump into the air or out of it. */
  private easeLegs(keep: number): void {
    [9, 10, 11, 12, 13, 14].forEach((i, k) => {
      const q = this.bones[i].quaternion;
      if (keep > 0) q.slerp(this.legPose[k], keep);
      this.legPose[k].copy(q);
    });
    this.object.updateMatrixWorld(true);
  }

  /**
   * No boot goes deeper than the centimetre it presses in: on a slope, at a landing, while it
   * turns. Heel, ball and toe are measured against the ground; the knee gives the rest.
   */
  private clearSoles(): void {
    const at = new THREE.Vector3(), q = new THREE.Quaternion(), p = new THREE.Vector3();
    const pole = new THREE.Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    for (const i of [9, 12]) {
      const hip = this.bones[i], knee = this.bones[i + 1], ankle = this.bones[i + 2];
      ankle.getWorldPosition(at);
      ankle.getWorldQuaternion(q);
      const want = at.clone();
      // (Twice: a nearly stretched leg follows only part of the way.)
      for (let n = 0; n < 2; n++) {
        let deep = 0;
        for (const z of [-0.12, 0.04, 0.12, 0.205]) {
          p.set(0, -0.1, z).applyQuaternion(q).add(at);
          deep = Math.max(deep, this.ground(p.x, p.z) - p.y - 0.01);
        }
        if (deep < 0.002) break;
        want.y += deep;
        this.ik2(hip, knee, ankle, want, pole);
        ankle.quaternion.copy(knee.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(q));
        ankle.updateMatrixWorld(true);
        ankle.getWorldPosition(at);
      }
    }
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
    // (The leg never snaps straight: over the last few centimetres of its reach it gives less and less.)
    const L = l1 + l2, soft = 0.94 * L, far = D.length();
    const dist = THREE.MathUtils.clamp(far < soft ? far : soft + (L - soft) * (1 - Math.exp(-(far - soft) / (L - soft))), Math.abs(l1 - l2) + 1e-3, L - 1e-3);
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
   * Gait cycle (two steps) advancing with the distance covered: the left foot lands at 0, the
   * right at 0.5. Sets the trunk and the arms (legs() then solves the legs to the feet): the
   * body's rise and fall is its own free fall between the steps; weight rocks over the foot it
   * stands on; hips and shoulders turn against each other; the lean atan(a/g) to speed up or
   * stop, the bank atan(v·ω/g) into a turn; the knees are a damped spring that takes each
   * landing; at rest the body breathes, shifts its weight, looks round.
   */
  private animate(dt: number, along: number): void {
    this.time += dt;
    const { smoothstep, clamp, lerp } = THREE.MathUtils;
    const v = Math.abs(along);
    const lope = smoothstep(v, LOPE_V * 0.8, LOPE_V * 1.5);
    const stepLen = 0.42 + lope * (0.5 + 0.5 * Math.min(1, v / VMAX)); // 0.4 m walking .. ~1.4 m loping
    // Turning on the spot: small shuffling steps.
    const shuffle = this.onGround && v < 0.1 ? Math.min(1, Math.abs(this.omega) / 0.8) : 0;
    if (this.onGround && v > 0.03) this.gaitPhase += (v * dt) / (2 * stepLen);
    else if (shuffle > 0.05) this.gaitPhase += dt * 0.9 * shuffle;
    else this.gaitPhase += (Math.round(this.gaitPhase * 2) / 2 - this.gaitPhase) * Math.min(1, dt * 4);
    const turn = Math.PI * 2, ph = this.gaitPhase * turn;
    const amp = Math.max(Math.min(1, v / 0.35), shuffle * 0.35), air = !this.onGround;
    this.lope = lope;
    this.stepLen = stepLen;
    // Up and down. Loping: after the push the body flies free for tf = FLIGHT·L/v; standing,
    // it sinks and is thrown up with the same speed g·tf/2 at both ends. Walking: over the
    // straight standing leg as over a stilt.
    const stepT = (((this.gaitPhase * 2) % 1) + 1) % 1;
    let targetBob = 0;
    if (!air && v > 0.03) {
      const T = stepLen / Math.max(v, 0.3), tf = FLIGHT * T, ts = T - tf, u = (stepT - (1 - FLIGHT)) / FLIGHT;
      const fly = u > 0 ? (G * tf * tf * u * (1 - u)) / 2 : (-(G * tf) / 2) * (ts / Math.PI) * Math.sin((Math.PI * stepT) / (1 - FLIGHT));
      targetBob = fly * lope + 0.013 * amp * (1 - lope) * Math.cos(2 * turn * (this.gaitPhase - 0.3));
    }
    this.bob += (targetBob - this.bob) * Math.min(1, dt * 40);
    // Knee spring (ω ≈ 9 rad/s, damping ratio 0.55): crouch before a jump, give on landing.
    const squatTarget = this.jumpT > 0 ? 0.15 : 0;
    const k = 80, c = 2 * 0.55 * Math.sqrt(k);
    this.squatV += (k * (squatTarget - this.squat) - c * this.squatV) * dt;
    this.squat = clamp(this.squat + this.squatV * dt, -0.04, 0.24);
    // At rest: breathing (~15 a minute) and a slow, irregular shift of the weight.
    const still = this.onGround && v < 0.05 && shuffle < 0.05;
    this.idleT = still ? this.idleT + dt : 0;
    const rest = smoothstep(this.idleT, 0.5, 2), t = this.time;
    const breath = Math.sin(t * 1.6) * 0.006 * rest;
    const shift = (Math.sin(t * 0.37) * 0.6 + Math.sin(t * 0.61 + 1.3) * 0.4) * rest;
    const gaze = (Math.sin(t * 0.23 + 2) + Math.sin(t * 0.41) * 0.6) * 0.1 * rest;
    // Balance: leaning by atan(a/g), most of it by the whole body over its feet, plus a slight
    // stoop against the PLSS. A sprung balance (ω ~5.5 rad/s, damping ~0.6): it overshoots a
    // little and settles, as a body catching its balance does.
    this.heave += ((this.heaving ? 1 : 0) - this.heave) * Math.min(1, dt * 5);
    this.heaving = false;
    const need = Math.atan(clamp(this.acc, -1, 1) / G);
    const targetLean = 0.05 + 0.62 * need + (0.05 + 0.04 * lope) * Math.min(1, v / VMAX) + 0.9 * this.squat * (air ? 0 : 1) + 0.3 * this.heave;
    this.leanV += (30 * (targetLean - this.lean) - 2 * 0.6 * Math.sqrt(30) * this.leanV) * dt;
    this.lean += this.leanV * dt;
    this.trail += (0.34 * need + 0.14 * this.heave - this.trail) * Math.min(1, dt * 4);
    const targetBank = this.onGround ? Math.atan((v * this.omega) / G) * 0.8 : this.bank;
    this.bank += (clamp(targetBank, -0.35, 0.35) - this.bank) * Math.min(1, dt * 5);
    // Over the standing foot (+ left): half-way through its stance. A man in the suit waddles:
    // the hip joints hardly let the leg aside, so the whole trunk goes over.
    const over = Math.cos(ph - turn * lerp(0.3, 0.112, lope)) * amp * (air ? 0 : 1);
    const [pelvis, spine, , shL, elL, , shR, elR] = this.bones;
    const side = over * lerp(0.05, 0.03, lope) + shift * 0.022;
    const y = this.bob - this.squat + breath * 0.5 - 0.022 * amp - 0.03 * lope - 0.07 * this.heave;
    // (Moving, the knees stay bent: the suit springs the legs straight only against effort.)
    pelvis.position.set(side, J.pelvis[1] + y, 0);
    // The hip of the leg reaching ahead goes with it; the hips drop a little on the free side.
    const yaw = -0.13 * Math.cos(ph) * amp;
    pelvis.rotation.set(this.lean * 0.75, yaw, -this.bank - over * lerp(0.055, 0.03, lope) - shift * 0.02);
    // What shakes the trunk and the arms: the vertical speed and acceleration of the hips.
    const r0 = this.ride0, yAll = this.pos.y * (air || this.wasAir ? 1 : 0) + y;
    const vy = Number.isNaN(r0.y) || this.wasAir !== air ? r0.v : clamp((yAll - r0.y) / Math.max(dt, 1e-3), -2, 2);
    const ay = clamp((vy - r0.v) / Math.max(dt, 1e-3), -7, 7);
    r0.y = yAll; r0.v = vy; r0.a += (ay - r0.a) * Math.min(1, dt * 14);
    // The pack and the trunk (~100 kg above the hips) nod after every landing and sway late.
    const q = this.pack;
    q.pv += (-90 * q.p - 7 * q.pv + r0.a * 1.5) * dt;
    q.p = clamp(q.p + q.pv * dt, -0.12, 0.16);
    q.rv += (-60 * (q.r - over * lerp(0.05, 0.035, lope)) - 8 * q.rv) * dt;
    q.r = clamp(q.r + q.rv * dt, -0.15, 0.15);
    spine.rotation.set(this.lean * 0.25 + breath * 0.8 + q.p + 0.15 * this.heave, -yaw * 1.9 + clamp(this.omega * 0.12, -0.15, 0.15) + gaze, q.r * 0.6 + this.bank * 0.25 - shift * 0.02);
    if (air) {
      // In the air by the vertical speed: stretched after the push, the legs hanging slack and
      // a little drawn up at the top, reaching down and ahead to land, never quite alike.
      const u = clamp(this.vel.y / 1.3, -1, 1), top = 1 - u * u, down = Math.max(0, -u);
      for (const [i, m] of [[9, 1], [12, 0.72]] as const) {
        const hip = this.bones[i], knee = this.bones[i + 1], ankle = this.bones[i + 2];
        hip.rotation.set(-0.06 - 0.42 * top * m - 0.16 * down - this.lean * 0.75, 0, this.bank + (i === 9 ? 0.05 : -0.05) * (0.4 + top));
        knee.rotation.set(0.1 + 0.8 * top * m + 0.12 * down, 0, 0);
        ankle.rotation.set(0.42 * Math.max(0, u) + 0.12 * top - 0.05 * down, 0, 0);
      }
    }
    // Arms: the pressurised sleeves hold them out from the body and bent (NASA-STD-3000 neutral
    // posture), ~7 kg each on soft springs: they swing against the legs, lift as the body drops
    // from under them, sag on landing, and go on a little when he stops.
    const n = Math.max(1, Math.ceil(dt / 0.01)), h = dt / n;
    for (const a of this.arms) {
      const idle = (a.s > 0 ? Math.sin(t * 0.31) : Math.sin(t * 0.27 + 2)) * 0.06 * rest;
      const x0 = -0.08 - 0.02 * lope + (a.s > 0 ? 0.04 : -0.05) + lerp(0.2, 0.3, lope) * amp * Math.cos(ph) * a.s - (air ? 0.25 : 0) + idle - this.lean * 0.5;
      const z0 = 0.15 + 0.16 * lope + (air ? 0.3 : 0) + 0.05 * over * a.s;
      const e0 = -0.55 - 0.28 * lope + (a.s > 0 ? 0 : -0.16) - 0.16 * amp * Math.cos(ph) * a.s + idle * 0.8 - 0.4 * this.squat;
      for (let i = 0; i < n; i++) {
        a.xv += (-42 * (a.x - x0) - 6 * a.xv - this.acc * 1.6) * h; a.x += a.xv * h;
        a.zv += (-46 * (a.z - z0) - 5.5 * a.zv - r0.a * 2.4) * h; a.z += a.zv * h;
        a.ev += (-60 * (a.e - e0) - 7 * a.ev + r0.a * 2.6) * h; a.e += a.ev * h;
      }
      a.x = clamp(a.x, -1.1, 0.5); a.z = clamp(a.z, 0.06, 0.9); a.e = clamp(a.e, -1.5, -0.25);
      (a.s > 0 ? shL : shR).rotation.set(a.x, -0.3 * a.s, a.z * a.s);
      (a.s > 0 ? elL : elR).rotation.set(a.e, 0, 0);
    }
    // Cloth folds follow the joints (legs() sets those of the legs).
    const b = this.bend.value, b2 = this.bend2.value;
    b.x = clamp(-this.arms[0].e / 1.1, 0, 1);
    b.y = clamp(-this.arms[1].e / 1.1, 0, 1);
    if (air) b.z = b.w = b2.x = b2.y = 0.4;
    b2.z = clamp(0.2 + this.lean * 1.5, 0, 1);
  }

  /** The red bands told the commander from the other (from Apollo 13 on). */
  wearBands(on: boolean): void {
    this.bands.value = on ? 1 : 0;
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
    this.wearBands(commander);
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
    this.heaving = true; // (the trunk leans and the legs bend with the next update)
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

const SUIT_PARS = /* glsl */ `#include <common>
varying vec2 vSuit; // what it is (KIND), how open the spot is (0 deep in a crease .. 1)
varying vec3 vSuitO, vSuitON;
varying mat3 vRestToView;
uniform int uFoldCount;
uniform float uBands;
uniform sampler2D uFlag;
uniform vec4 uBend, uBend2;
float sh3(vec3 p) { uvec3 v = uvec3(ivec3(floor(p)) + 1048576); v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> 16u; v.x += v.y * v.z;
  return float(v.x) * (1.0 / 4294967295.0); }
float sn3(vec3 x) { vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(sh3(i), sh3(i + vec3(1,0,0)), f.x), mix(sh3(i + vec3(0,1,0)), sh3(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(sh3(i + vec3(0,0,1)), sh3(i + vec3(1,0,1)), f.x), mix(sh3(i + vec3(0,1,1)), sh3(i + vec3(1,1,1)), f.x), f.y), f.z); }
// Folds of the cloth around joint j (rest pose): ridges across the limb within 'width' of it,
// deepest in the crook and the more the joint is bent; their spacing and course wander.
// Returns the slope of the relief, per metre of 7 mm folds.
vec3 fold(vec3 p, vec3 j, vec3 ax, float crook, float bend, float width, float rmax, float per0, float seed, float px) {
  vec3 d = p - j; float s = dot(d, ax);
  vec3 rr = d - ax * s; float rl = length(rr);
  float w = exp(-s * s / (width * width)) * smoothstep(rmax, rmax * 0.55, rl);
  if (w < 1e-3) return vec3(0.0);
  float side = 0.2 + 0.8 * smoothstep(-0.5, 0.8, rr.z * crook / max(rl, 1e-4));
  float warp = (sn3(p * 17.0 + seed) - 0.5) * 4.0 + (sn3(p * 43.0 + seed * 1.7) - 0.5) * 1.8;
  float per = per0 * (0.75 + 0.6 * sn3(p * 7.0 + seed * 2.3));
  float aa = 1.0 - smoothstep(0.18, 0.4, px / per);
  float ph = s / per * 3.14159 + warp;
  return ax * (w * side * (0.05 + bend) * aa * (cos(ph) + 0.5 * cos(2.0 * ph)) * 3.14159 / per);
}
// Crease relief sqrt(s² + e), s = 2·noise − 1: narrow valleys where s crosses zero, full
// crests between. (height, gradient) by finite differences.
vec4 crease(vec3 q) {
  const float e = 0.07;
  float s0 = sn3(q) * 2.0 - 1.0;
  float sx = sn3(q + vec3(e, 0.0, 0.0)) * 2.0 - 1.0, sy = sn3(q + vec3(0.0, e, 0.0)) * 2.0 - 1.0, sz = sn3(q + vec3(0.0, 0.0, e)) * 2.0 - 1.0;
  float h0 = sqrt(s0 * s0 + 0.008);
  return vec4(h0, vec3(sqrt(sx * sx + 0.008), sqrt(sy * sy + 0.008), sqrt(sz * sz + 0.008)) - h0) / vec4(1.0, e, e, e);
}
// Elbows, knees, groin, waist, ankles. (A table and a loop with its length in a uniform: nine
// inlined copies of fold() took Direct3D over half a minute to compile.)
const vec3 FJ[9] = vec3[9](vec3(0.325, 1.26, 0.0), vec3(-0.325, 1.26, 0.0), vec3(0.145, 0.5, 0.01), vec3(-0.145, 0.5, 0.01),
  vec3(0.12, 0.87, 0.04), vec3(-0.12, 0.87, 0.04), vec3(0.0, 1.1, 0.02), vec3(0.152, 0.25, 0.0), vec3(-0.152, 0.25, 0.0));
const vec3 FA[9] = vec3[9](vec3(0.21, -0.976, 0.05), vec3(-0.21, -0.976, 0.05), vec3(0.0, -1.0, 0.0), vec3(0.0, -1.0, 0.0),
  vec3(0.15, -1.0, 0.0), vec3(-0.15, -1.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 1.0, 0.0));
// Side of the crook (z), width, reach, spacing.
const vec4 FW[9] = vec4[9](vec4(1.0, 0.07, 0.17, 0.036), vec4(1.0, 0.07, 0.17, 0.033), vec4(-1.0, 0.09, 0.19, 0.042), vec4(-1.0, 0.09, 0.19, 0.039),
  vec4(1.0, 0.07, 0.2, 0.04), vec4(1.0, 0.07, 0.2, 0.043), vec4(1.0, 0.07, 0.3, 0.045), vec4(1.0, 0.06, 0.19, 0.034), vec4(1.0, 0.06, 0.19, 0.037));
const float FS[9] = float[9](1.3, 5.9, 9.4, 14.2, 21.7, 27.1, 33.5, 41.0, 47.3);
vec3 folds(vec3 p, float px) {
  vec3 g = vec3(0.0);
  for (int i = 0; i < uFoldCount; i++) {
    float bend = i < 4 ? uBend[i] : i < 7 ? uBend2[i - 4] : 0.3;
    vec4 w = FW[i];
    g += fold(p, FJ[i], FA[i], w.x, bend, w.y, w.z, w.w, FS[i], px);
  }
  return g;
}
float gPx; // size of a pixel on the cloth
float line(float d, float w) { return (1.0 - smoothstep(w * 0.5, w * 0.5 + max(gPx * 0.8, 0.0006), abs(d))) * min(1.0, w / max(gPx * 0.6, 1e-5)); }`;

const SUIT_COLOR = /* glsl */ `#include <color_fragment>
vec3 suitG = vec3(0.0); // slope of the small relief, m per m
float suitRough = 0.93;
{
  int kind = int(vSuit.x + 0.5);
  vec3 p = vSuitO, pa = vec3(abs(p.x), p.yz);
  float px = length(fwidth(p)), open = vSuit.y;
  gPx = px;
  mat3 Rm = mat3(0.80, 0.36, -0.48, -0.60, 0.48, -0.64, 0.0, 0.80, 0.60);
  float patches = sn3(Rm * p * 4.0) * 0.65 + sn3(Rm * Rm * p * 13.0 + 3.1) * 0.35;
  // Beta cloth is a warm off-white in every colour frame of the landings, not paper white.
  vec3 c = vec3(0.56, 0.535, 0.475);
  float soft = 1.0, stitch = 0.0, dustK = 1.0;
  if (kind == ${KIND.cloth} || kind == ${KIND.sleeve}) {
    // The commander's red bands (from Apollo 13 on), sewn round the arms and legs.
    float along = dot(pa - vec3(0.245, 1.545, 0.0), vec3(0.27, -0.9626, -0.0169));
    bool arm = kind == ${KIND.sleeve};
    float band = arm ? along - 0.178 : p.y - 0.632, w = arm ? 0.046 : 0.05;
    if (uBands > 0.5 && (arm || p.y < 0.8)) {
      float wob = (sn3(p * 24.0) - 0.5) * 0.004;
      c = mix(c, vec3(0.34, 0.035, 0.028), line(band + wob, w));
      stitch = max(stitch, line(abs(band + wob) - w * 0.5 + 0.004, 0.0015) * 0.5);
    }
    // Seams down the limbs and round the yoke.
    float sm = arm ? p.z + 0.03 : p.y < 0.86 ? p.z + 0.012 + 0.01 * sin(p.y * 9.0) : p.y > 1.2 ? abs(p.y - 1.63 + 1.2 * pa.x * pa.x) : 1.0;
    float seam = line(sm, 0.0035) * step(0.35, arm || p.y < 0.86 ? abs(vSuitON.x) : 1.0);
    stitch = max(stitch, seam);
    // The pocket's flap.
    if (!arm && pa.x > 0.245 && p.y < 0.84) { stitch = max(stitch, line(p.y - 0.79, 0.004)); stitch = max(stitch, 0.6 * line(p.y - 0.768, 0.002)); }
    // The flag on the left upper arm, sewn on: it follows the sleeve. Canton to the front.
    vec3 fc = vec3(0.352, 1.502, 0.0), fup = normalize(vec3(-0.27, 0.9626, 0.0169)), fu = vec3(0.0, 0.0, -1.0), fd = p - fc;
    vec2 fuv = vec2(dot(fd, fu) / 0.096 + 0.5, dot(fd, fup) / 0.056 + 0.5);
    if (all(greaterThan(fuv, vec2(0.0))) && all(lessThan(fuv, vec2(1.0))) && vSuitON.x > 0.35) c = textureGrad(uFlag, fuv, dFdx(fuv), dFdy(fuv)).rgb * 0.9;
  } else if (kind == ${KIND.hood}) {
    c = vec3(0.6, 0.58, 0.525);
    soft = smoothstep(1.76, 1.68, p.y) * 0.8 + 0.2;
    if (uBands > 0.5 && p.y > 1.9) c = mix(c, vec3(0.34, 0.035, 0.028), line(p.x + (sn3(p * 24.0) - 0.5) * 0.003, 0.05));
    stitch = max(line(p.y - 1.715 - 0.25 * max(p.z, 0.0), 0.004), line(pa.x - 0.062 - 0.2 * max(1.9 - p.y, 0.0), 0.003) * step(p.z, 0.02) * step(1.72, p.y));
    dustK = 0.45;
  } else if (kind == ${KIND.pack}) {
    c = vec3(0.5, 0.48, 0.425) * (0.88 + 0.24 * patches);
    soft = 0.5;
    if (p.z < -0.17) {
      // Covers in panels: seams in from the edges, a flap with its snaps, the join below.
      vec2 q = vec2(pa.x, p.y);
      bool ops = p.y > 1.762;
      float back = smoothstep(0.6, 0.8, -vSuitON.z), flank = smoothstep(0.6, 0.8, abs(vSuitON.x));
      vec2 ed = ops ? vec2(0.188 - pa.x, 0.07 - abs(p.y - 1.862)) : vec2(0.208 - pa.x, 0.3 - abs(p.y - 1.425));
      stitch = back * line(min(ed.x, ed.y), 0.003);
      if (!ops) {
        stitch = max(stitch, back * max(line(p.y - 1.285, 0.005), line(p.y - 1.305, 0.0018) * 0.7));
        stitch = max(stitch, back * line(pa.x - 0.006, 0.003) * step(p.y, 1.285) * 0.8);
        float sx = abs(fract(p.x / 0.085) - 0.5) * 0.085;
        float snap = length(vec2(sx, p.y - 1.262));
        if (back > 0.5 && pa.x < 0.19) c = mix(c, vec3(0.36, 0.36, 0.37), 1.0 - smoothstep(0.0045, 0.0055, snap));
        stitch = max(stitch, flank * max(line(p.z + 0.29, 0.004), line(p.y - 1.2, 0.003)));
      }
    } else { c *= 0.9; stitch = line(fract(dot(p, vec3(0.0, 1.0, 1.0)) / 0.012) * 0.012 - 0.006, 0.0012) * 0.35; } // webbing
    dustK = 0.35;
  } else if (kind == ${KIND.rcu}) {
    c = vec3(0.56, 0.54, 0.485);
    soft = 0.3;
    if (vSuitON.z > 0.6) stitch = max(line(0.125 - pa.x, 0.003), line(0.07 - abs(p.y - 1.505), 0.003));
    dustK = 0.7;
  } else if (kind == ${KIND.glove}) {
    // Chromel-R, a grey metal weave, grimed from the work; blue silicone fingertips.
    float d = dot(pa - vec3(0.365, 0.98, 0.03), vec3(0.0, -1.0, 0.0));
    c = mix(vec3(0.46, 0.445, 0.41), vec3(0.235, 0.228, 0.21), smoothstep(-0.03, 0.0, d + (patches - 0.5) * 0.01));
    c = mix(c, vec3(0.1, 0.145, 0.22), smoothstep(0.0, 0.004, d - 0.218 + abs(p.z - 0.045) * 0.25));
    soft = 0.6;
    dustK = 0.5;
    suitRough = 0.8;
  } else {
    // Overshoe: the same weave, a strap, blue-grey silicone sole with its ribs.
    c = mix(vec3(0.2, 0.245, 0.285), vec3(0.4, 0.385, 0.35), smoothstep(0.027, 0.03, p.y));
    soft = 0.7 * smoothstep(0.03, 0.05, p.y);
    float st = abs(p.y - 0.118 + (p.z - 0.042) * 0.55);
    if (p.y > 0.035) { c = mix(c, vec3(0.5, 0.485, 0.44), 1.0 - smoothstep(0.012, 0.014, st)); stitch = line(st - 0.01, 0.0016); }
  }

  // Creases too fine for the mesh: crinkles of the outer layer, aslant, and the folds at the joints.
  float m = soft * (0.35 + 0.65 * smoothstep(0.25, 0.75, sn3(Rm * p * 4.5 + 7.0)));
  float aB = m * (1.0 - smoothstep(0.004, 0.012, px)), aC = m * (1.0 - smoothstep(0.0015, 0.005, px));
  float cav = 0.0;
  if (aB > 0.01) {
    vec3 SA = vec3(8.0, 36.0, 8.0), SB = vec3(12.0, 31.0, 12.0);
    vec3 w = p + vec3(0.0, 0.5 * p.z * clamp(p.x * 7.0, -1.0, 1.0) + 0.02 * sn3(p * 9.0), 0.0);
    vec4 cA = crease(w * SA + 3.0), cB = crease((Rm * p) * SB + 11.0);
    suitG += (SA * cA.yzw * 0.0125 + transpose(Rm) * (SB * cB.yzw) * 0.0115) * aB;
    cav += (0.5 * (1.0 - smoothstep(0.08, 0.24, cA.x)) + 0.4 * (1.0 - smoothstep(0.08, 0.24, cB.x))) * aB;
  }
  if (aC > 0.01) {
    vec3 SC = vec3(26.0, 66.0, 26.0);
    vec4 cC = crease((Rm * Rm * p) * SC + 5.0);
    suitG += transpose(Rm * Rm) * (SC * cC.yzw) * 0.0034 * aC;
    cav += 0.25 * (1.0 - smoothstep(0.08, 0.25, cC.x)) * aC;
  }
  if (kind == ${KIND.cloth} || kind == ${KIND.sleeve}) suitG += folds(p, px) * 0.006;
  // The weave itself, a hand away.
  float we = 1.0 - smoothstep(0.0003, 0.0009, px);
  if (we > 0.0) { vec3 t = p * 2600.0; suitG += vec3(cos(t.x + t.z), cos(t.y), cos(t.z - t.x)) * 0.14 * we; }

  // Moon dust ground into the cloth: grey from the boots up past the knees in streaks, darkest
  // on the shins and the knees knelt on, smudges above, held in every crease (AS17-145-22157).
  float streak = sn3(vec3(p.x * 9.0, p.y * 2.2, p.z * 9.0) + 11.0);
  float legs = smoothstep(0.86, 0.28, p.y + (patches - 0.5) * 0.4 + (streak - 0.5) * 0.25) * (0.62 + 0.4 * patches + 0.35 * streak);
  float knee = exp(-pow((p.y - 0.5) / 0.09, 2.0)) * smoothstep(-0.02, 0.08, p.z) * step(pa.x, 0.3) * (0.5 + 0.5 * patches);
  float seat = 0.25 * smoothstep(0.45, 0.75, patches) * smoothstep(1.3, 0.95, p.y);
  float crev = clamp(cav + 1.1 * (1.0 - smoothstep(0.25, 0.8, open)), 0.0, 1.0);
  float dust = clamp((legs + knee * 0.45 + seat + 0.1 * smoothstep(0.4, 0.8, patches) + 0.05) * dustK + crev * (0.12 + 0.4 * smoothstep(1.3, 0.3, p.y)), 0.0, 1.0);
  c *= 0.93 + 0.14 * sn3(Rm * p * 31.0);
  c = mix(c, vec3(0.095, 0.092, 0.088), pow(dust, 1.5) * 0.92);
  c *= 1.0 - 0.25 * crev;
  c *= 1.0 - 0.5 * stitch;
  diffuseColor.rgb = c;
}`;
