import * as THREE from 'three';
import { shadowMix } from '../render/ShadowBaker';
import type { QualitySettings } from '../config';
import { makeLunar, NOISE_GLSL } from '../render/lunar';
import { GROUND_TILE_GLSL } from '../render/groundTile';
import { MARS_SOIL_GLSL } from '../render/marsSoil';
import { chunkIndex } from './chunkIndex';
import { PAVE_BURY, PAVE_MIN, PAVE_N, PAVE_RANGE, PAVE_SIZE } from './Pavement';
import type { TerrainData } from './TerrainData';
import type { BuildResult } from './terrainWorker';

const CHUNK = 250;

interface Chunk {
  key: string;
  ix: number;
  iz: number;
  level: number;
  pending: number; // level being built, -1 if none
  mesh: THREE.Mesh | null;
}

/**
 * Streams terrain chunks around the camera. Each chunk picks a LOD level from its
 * distance; geometry is built in web workers; skirts hide cracks between levels.
 */
export class TerrainRenderer {
  readonly group = new THREE.Group();
  /** The ground material in use (one per quality variant, see setQuality). */
  material: THREE.MeshLambertMaterial;
  /** Shader variants by key (ground level, crater shadows). */
  private variants = new Map<string, THREE.MeshLambertMaterial>();
  readonly uniforms: {
    uRover: { value: THREE.Vector2 };
    uRtRange: { value: number };
    uLodD: { value: THREE.Vector4 };
    /** Direction to the Sun (world), for sub-pixel cast shadows of pebbles and craterlets. */
    uSun: { value: THREE.Vector3 };
    uSunShadow: { value: THREE.Vector3 };
    uBaked: { value: THREE.Texture };
    uFarShadow: { value: THREE.Texture };
    /** 0.6 m/px centre orthophoto and its rect (x0, z0, size, on); see setOrthoHi. */
    uOrthoHi: { value: THREE.Texture };
    uHi: { value: THREE.Vector4 };
    uOne: { value: number };
    /** Mars: share of diffuse light (1 − direct transmission); fades photographed shading. */
    uDiffuse: { value: number };
    /** Mars weather on the ground: (storm 0..1, settled dust 0..1, time s) and the wind (m/s, x/z). */
    uStorm: { value: THREE.Vector3 };
    uWind: { value: THREE.Vector2 };
    uDet: { value: THREE.Texture | null };
    uDetRect: { value: THREE.Vector4 };
    uDetSlots: { value: Float32Array };
    uDetFade: { value: Float32Array };
    uDetRes: { value: number };
    uDetSlopes: { value: number };
    /** A skylight opening: (x, z, rim height, radius); w = 0 none. Ground below the rim inside it is not drawn. */
    uHole: { value: THREE.Vector4 };
    uOrange: { value: THREE.Vector4 };
    /** Marks of the Mars 2020 landing on the ground: centre x, z, radius, kind (0 = none). */
    uMarks: { value: THREE.Vector4[] };
    /** Mars: relief of the loose ground close up (src/render/groundTile.ts). */
    uGround: { value: THREE.Texture | null };
    /** Direction of flight of the crashed descent stage. */
    uMarkDir: { value: THREE.Vector2 };
    uFresh: { value: Float32Array };
  };
  private chunks = new Map<string, Chunk>();
  private workers: Worker[] = [];
  private busy: number[] = [];
  private jobs = new Map<number, { chunk: Chunk; level: number; worker: number }>();
  private nextId = 1;
  private q: QualitySettings;
  private mars: boolean;
  private orthoHiRect?: { x: number; z: number; size: number };

  constructor(
    terrain: TerrainData,
    ortho: THREE.Texture,
    baked: THREE.Texture,
    quality: QualitySettings,
    farShadow?: THREE.Texture,
    farAlbedo?: THREE.Texture,
    /** Compiles a material for the game's scene; resolves when its program is ready. */
    private compile: (m: THREE.Material) => Promise<void> = () => Promise.resolve(),
    groundTile?: THREE.Texture,
  ) {
    this.q = quality;
    const meta = terrain.meta;
    this.mars = meta.body === 'mars';
    this.orthoHiRect = meta.orthoHi;
    for (const t of [ortho, baked]) {
      t.wrapS = t.wrapT = THREE.MirroredRepeatWrapping;
      t.flipY = false;
      t.needsUpdate = true;
    }
    ortho.colorSpace = THREE.SRGBColorSpace;
    const dtmNormals = this.buildNormalTexture(terrain);
    ortho.anisotropy = 8;
    ortho.generateMipmaps = true;
    ortho.minFilter = THREE.LinearMipmapLinearFilter;

    this.uniforms = {
      uRover: { value: new THREE.Vector2() },
      uRtRange: { value: quality.shadowRange },
      uLodD: { value: new THREE.Vector4(...quality.lodDistances) },
      uSun: { value: new THREE.Vector3(0, 1, 0) },
      uSunShadow: { value: new THREE.Vector3(1, 0, 0) },
      uBaked: { value: baked },
      uFarShadow: { value: farShadow ?? baked },
      // Off (w = 0) until the centre orthophoto arrives (setOrthoHi).
      uOrthoHi: { value: ortho },
      uHi: { value: new THREE.Vector4(0, 0, 1, 0) },
      uOne: { value: 1 },
      uDiffuse: { value: 0 },
      uStorm: { value: new THREE.Vector3() },
      uWind: { value: new THREE.Vector2() },
      uDet: { value: null },
      uDetRect: { value: new THREE.Vector4(0, 0, 256, 0) },
      uDetSlots: { value: new Float32Array(9).fill(-1) },
      uDetFade: { value: new Float32Array(9) },
      uDetRes: { value: 512 },
      uDetSlopes: { value: 0 },
      uHole: { value: new THREE.Vector4(0, 0, 0, 0) },
      // Orange glass soil (Apollo 17, Shorty): centre x, z, along-strike angle, 0 = none.
      uOrange: { value: new THREE.Vector4(0, 0, 0, 0) },
      uFresh: { value: new Float32Array(36).fill(-1e6) },
      uMarks: { value: Array.from({ length: 4 }, () => new THREE.Vector4(0, 0, 1, 0)) },
      uMarkDir: { value: new THREE.Vector2(1, 0) },
      uGround: { value: groundTile ?? null },
    };
    const u = this.uniforms;
    // Mars: material map and fractured-pavement relief (the same data as the physics).
    let matTex: THREE.DataTexture | null = null, paveTex: THREE.DataTexture | null = null;
    if (terrain.material && terrain.pave && meta.material) {
      const n = meta.material.n;
      matTex = new THREE.DataTexture(terrain.material, n, n, THREE.RedFormat);
      matTex.magFilter = matTex.minFilter = THREE.LinearFilter;
      matTex.needsUpdate = true;
      paveTex = new THREE.DataTexture(terrain.pave, PAVE_N, PAVE_N, THREE.RedFormat);
      paveTex.wrapS = paveTex.wrapT = THREE.RepeatWrapping;
      paveTex.magFilter = THREE.LinearFilter;
      paveTex.minFilter = THREE.LinearMipmapLinearFilter;
      paveTex.generateMipmaps = true;
      paveTex.needsUpdate = true;
    }
    this.material = makeLunar(new THREE.MeshLambertMaterial({ color: 0xffffff }), 'terrain', (shader) => {
      // (GROUND and CRATER_SHADOWS come from the variant's material.defines.)
      shader.defines = { ...(shader.defines ?? {}), MARS: this.mars ? 1 : 0, PAVE: paveTex ? 1 : 0 };
      Object.assign(shader.uniforms, {
        uOrtho: { value: ortho },
        uBaked: u.uBaked,
        uMapSize: { value: new THREE.Vector2(meta.sizeX, meta.sizeZ) },
        uOrthoHi: u.uOrthoHi,
        uHi: u.uHi,
        uDtmN: { value: dtmNormals },
        uNearN: { value: Math.min(quality.lodDistances[1], 380) },
        uFarShadow: u.uFarShadow,
        uShadowMix: shadowMix,
        uFarHalf: { value: terrain.far ? terrain.far.half : 1e6 },
        uHasFar: { value: farShadow && terrain.far ? 1 : 0 },
        uFarAlb: { value: farAlbedo ?? ortho },
        uHasFarAlb: { value: farAlbedo ? 1 : 0 },
        uRover: u.uRover,
        uRtRange: u.uRtRange,
        uLodD: u.uLodD,
        uSunShadow: u.uSunShadow,
        uOne: u.uOne,
        uFive: { value: 5 },
        uDiffuse: u.uDiffuse,
        uStorm: u.uStorm,
        uWind: u.uWind,
        uDet: u.uDet,
        uDetRect: u.uDetRect,
        uDetSlots: u.uDetSlots,
        uDetFade: u.uDetFade,
        uDetRes: u.uDetRes,
        uDetSlopes: u.uDetSlopes,
        uHole: u.uHole,
        uOrange: u.uOrange,
        uFresh: u.uFresh,
        uMarks: u.uMarks,
        uMarkDir: u.uMarkDir,
        uGround: u.uGround,
        uMat: { value: matTex },
        uPave: { value: paveTex },
      });
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWorldP;\nvarying vec3 vNormalW;\nattribute vec2 aMorph;\nuniform vec4 uLodD;')
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
// Geomorphing: toward the far end of its LOD range a vertex slides onto the next
// coarser surface, so the switch to the coarser mesh is invisible (no popping).
{
  vec2 wxz = (modelMatrix * vec4(transformed, 1.0)).xz;
  float lodT = aMorph.y < 0.5 ? uLodD.x : aMorph.y < 1.5 ? uLodD.y : aMorph.y < 2.5 ? uLodD.z : uLodD.w;
  float dCam = length(wxz - cameraPosition.xz);
  transformed.y += aMorph.x * smoothstep(0.62 * lodT, 0.94 * lodT, dCam);
}`,
        )
        .replace(
          '#include <fog_vertex>',
          '#include <fog_vertex>\nvWorldP = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvNormalW = normalize(mat3(modelMatrix) * objectNormal);',
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
varying vec3 vWorldP;
varying vec3 vNormalW;
uniform sampler2D uOrtho;
uniform vec4 uHole;
uniform vec4 uOrange;
uniform vec4 uMarks[4];
uniform vec2 uMarkDir;
uniform sampler2D uBaked;
uniform vec2 uMapSize;
uniform vec2 uRover;
uniform float uRtRange;
uniform sampler2D uOrthoHi;
uniform vec4 uHi;
uniform sampler2D uDtmN;
uniform float uNearN;
uniform sampler2D uFarShadow;
uniform float uShadowMix;
uniform float uFarHalf;
uniform float uHasFar;
uniform sampler2D uFarAlb;
uniform float uHasFarAlb;
// Loop bounds come from uniforms (always 1 / 5): the D3D shader compiler (ANGLE on
// Windows) would otherwise unroll the nested loops into a huge program that takes
// seconds to compile at start-up.
uniform int uOne;
uniform int uFive;
uniform vec3 uSunShadow; // (horizontal direction to the Sun, cot(elevation))
uniform float uDiffuse;
uniform vec3 uStorm;
uniform vec2 uWind;
uniform sampler2D uDet;
uniform vec4 uDetRect;
uniform float uDetSlots[9];
uniform float uDetFade[9];
uniform float uDetRes;
uniform float uDetSlopes;
uniform vec3 uFresh[12];
uniform sampler2D uMat;
uniform sampler2D uPave;
const float PAVE_SIZE = ${PAVE_SIZE.toFixed(1)};
const float PAVE_MIN = ${PAVE_MIN.toFixed(4)};
const float PAVE_RANGE = ${PAVE_RANGE.toFixed(4)};
const vec2 PAVE_ROT = vec2(0.917060074385124, 0.398609327984423);
// Set by the photo-tile block, used for the normal: 1 m DTM slopes and their weight.
vec2 gDetSlope = vec2(0.0);
float gDetW = 0.0;
// 1 m DTM slope at a world point from the tile atlas (w = 0 if that tile is not loaded).
vec2 detSlopeAt(vec2 p, out float ok) {
  vec2 tp = (p - uDetRect.xy) / uDetRect.z;
  vec2 ij = floor(tp);
  vec2 sl = mod(ij, 3.0);
  int si = int(sl.x + sl.y * 3.0 + 0.5);
  ok = abs(uDetSlots[si] - (ij.x + ij.y * 4096.0)) < 0.5 ? 1.0 : 0.0;
  float h = 0.5 / uDetRes;
  vec2 sv = texture2D(uDet, sl / 3.0 + clamp(fract(tp), h, 1.0 - h) / 3.0).gb * 2.0 - 1.0;
  return sign(sv) * sv * sv * 2.0;
}
${NOISE_GLSL}
${MARS_SOIL_GLSL}
#if MARS > 0
${GROUND_TILE_GLSL}
#endif
// Weight of the photo tile (i, j): 0 if not in the atlas, fading in after it arrives.
float detFade(vec2 ij) {
  vec2 sl = mod(ij, 3.0);
  int si = int(sl.x + sl.y * 3.0 + 0.5);
  return abs(uDetSlots[si] - (ij.x + ij.y * 4096.0)) < 0.5 ? uDetFade[si] : 0.0;
}
#if MARS > 0
#define CRATER_P 0.32
#define CRATER_D 1.0
#else
// Apollo 15 mare: small craters in every stage of degradation almost everywhere.
#define CRATER_P 0.7
#define CRATER_D 1.5
#endif
// One sub-DTM crater per occupied cell, shared by the relief, its shadows and the ejecta
// so they always agree. Returns false for an empty cell. Sizes follow a steep power law;
// freshness is rare: most small craters are old and soft (micrometeorite gardening),
// a few per cent fresh - deep, sharp-rimmed, with bright blocky ejecta (LROC NAC frames
// of the Apollo sites; Basilevsky 1976 degradation classes).
// (reach: how many radii from its centre p may be and still be affected - tested
// before the costlier density noise.)
bool craterAt(vec2 p, float reach, vec2 c, vec2 ij, float cell, float seed, out vec2 ctr, out float R, out float depth, out float rim, out float fresh) {
  vec2 id = mod(c + ij, 4096.0);
  float occ = lhash12(id + seed);
  ctr = (c + ij + vec2(lhash12(id + seed + 17.3), lhash12(id + seed + 41.7))) * cell;
  R = cell * (0.1 + 0.35 * pow(lhash12(id + seed + 7.1), 1.6));
  vec2 dd = p - ctr;
  if (dot(dd, dd) > R * R * reach * reach) return false;
  // Not evenly sown: denser and sparser patches tens of metres across (secondary
  // clusters, older and younger surfaces), as in the LROC NAC frames.
  vec2 cw = (c + ij) * cell;
  if (occ > CRATER_P * (0.3 + 1.6 * lnoised(cw * 0.02 + seed).x * lnoised(cw * 0.006 + seed * 1.7).x * 1.7)) return false;
  fresh = pow(lhash12(id + seed + 3.3), 7.0);
  // depth/diameter: most are worn to dimples (~0.01-0.03) that show only as soft
  // shading; a minority middle-aged (~0.05-0.1) with shadowed up-Sun walls; the fresh
  // ones ~0.2 (Basilevsky 1976; Fassett & Thomson 2014 degradation of small craters).
  float age = lhash12(id + seed + 5.9);
  depth = 2.0 * R * (0.006 + 0.016 * age * age + 0.055 * pow(age, 10.0) + 0.12 * fresh) * CRATER_D;
  rim = depth * (0.05 + 0.35 * fresh);
  return true;
}
// Cast shadows of sub-metre craters (low Sun: the up-Sun inner wall is in shadow).
// Marches the bowl profile toward the Sun; returns 1 lit .. 0 shadowed.
float craterShadow(vec2 p, float cell, float seed, vec2 s2, float tanEl) {
  vec2 c = floor(p / cell);
  float lit = 1.0;
  for (int j = -uOne; j <= uOne; j++) {
    for (int i = -uOne; i <= uOne; i++) {
      vec2 ctr; float R, depth, rim, fresh;
      if (!craterAt(p, 1.0, c, vec2(float(i), float(j)), cell, seed, ctr, R, depth, rim, fresh)) continue;
      vec2 d = p - ctr;
      float q0 = length(d) / R, b0 = 1.0 - q0 * q0;
      float h0 = -depth * b0 * b0;
      for (int k = 1; k <= uFive; k++) {
        float sk = float(k) * 0.4 * R;
        float q = length(d + s2 * sk) / R;
        float b = max(1.0 - q * q, 0.0);
        float e = (q - 1.0) / mix(0.4, 0.22, fresh);
        float hk = -depth * b * b + rim * exp(-e * e);
        lit = min(lit, smoothstep(-0.004, 0.004, h0 + sk * tanEl - hk));
      }
    }
  }
  return lit;
}
// Lunar rock fragments lying on the regolith: one irregular clast per occupied cell.
// Returns (dh/dx, dh/dz, coverage, cast shadow on the soil: 1 lit .. 0); tone = clast albedo factor.
vec4 clastField(vec2 p, float cell, float seed, float density, vec2 s2, float cotEl, float fp, out float tone) {
  vec2 c = floor(p / cell);
  vec4 acc = vec4(0.0, 0.0, 0.0, 1.0);
  float best = 0.0;
  tone = 1.0;
  for (int j = -uOne; j <= uOne; j++) {
    for (int i = -uOne; i <= uOne; i++) {
      vec2 id = mod(c + vec2(float(i), float(j)), 4096.0);
      if (lhash12(id + seed) > density) continue;
      vec2 ctr = (c + vec2(float(i), float(j)) + vec2(lhash12(id + seed + 5.1), lhash12(id + seed + 9.7))) * cell;
      // Size-frequency: many small fragments, few large ones.
      float R = cell * (0.06 + 0.26 * pow(lhash12(id + seed + 2.3), 2.6));
      // A fragment smaller than about a pixel is not drawn, nor is its shadow: a shadow
      // without the stone that casts it reads as a black dash (pepper on the plain).
      float vis = smoothstep(0.4 * fp, 1.2 * fp, R);
      if (vis <= 0.0) continue;
      vec2 d = p - ctr;
      // Cheap reject: beyond the clast and its longest possible shadow.
      float reach = R * 1.4 + min(R * cotEl, 3.0 * cell);
      if (dot(d, d) > reach * reach) continue;
      float a = lhash12(id + seed + 7.7) * 6.2832;
      vec2 e = vec2(dot(d, vec2(cos(a), sin(a))), dot(d, vec2(-sin(a), cos(a)))) * vec2(1.0, 1.0 + 0.7 * lhash12(id + seed + 1.9));
      float ang = atan(e.y, e.x);
      // Angular outline (impact fragments are blocky, not round).
      float r = length(e) * (1.0 + 0.16 * sin(ang * 3.0 + lhash12(id + seed + 3.3) * 6.28) + 0.1 * sin(ang * 5.0 + seed) + 0.05 * sin(ang * 9.0));
      float H = R * (0.55 + 0.45 * lhash12(id + seed + 4.4));
      if (r < R) {
        float q = r / R;
        float k = sqrt(max(1.0 - q * q, 1e-3));
        float h = H * k;
        if (h * vis > best) {
          best = h * vis;
          // Rounded-blocky profile; faceted by a little noise so tops are not flat plates.
          float sl = clamp(-H / R * q / max(k, 0.12), -5.0, 5.0);
          vec3 fn = lnoised((p - ctr) / R * 2.3 + id);
          acc.xy = ((r > 1e-5 ? d / length(d) : vec2(0.0)) * sl + fn.yz * 0.35) * vis;
          acc.z = smoothstep(1.0, 0.86, q) * vis;
          // Breccias and anorthosite are brighter than the soil, basalts darker; dust-coated tops.
          // Basalt (darker) to breccia/anorthosite (brighter) than the soil; mottled grain.
          tone = (0.55 + 0.75 * lhash12(id + seed + 6.6)) * (0.8 + 0.4 * fn.x) * (0.85 + 0.3 * lnoised(p * 90.0 + id).x);
        }
      } else {
        // Shadow of the clast on the soil, swept down-Sun (length H·cot(elevation)).
        float L = min(H * cotEl, 3.0 * cell);
        float t = dot(d, -s2);
        float perp = length(d + s2 * t);
        float w = R * 0.85 * sqrt(max(1.0 - t / (L + 0.5 * R), 0.0));
        if (t > 0.0 && w > 1e-4) acc.w = min(acc.w, mix(1.0, smoothstep(w * 0.75, w, perp), vis)); // (smoothstep with equal edges is undefined)
      }
    }
  }
  return acc;
}
// Crumbly soil surface: rounded clods of random size at random spots, 3 sizes (cells of
// 7, 3 and 1.2 cm) - a jittered cell sow, no noise lattice, so no squares or mazes.
// Each clod also casts its shadow down-Sun (s2: toward the Sun, cotEl = cot elevation),
// all in one pass. Faded as it shrinks below a few pixels. Returns (height m, slope, lit).
vec4 crumb(vec2 p, float fp, vec2 s2, float cotEl) {
  vec3 acc = vec3(0.0);
  float shadowH = 0.0;
  // Four sizes: decimetre clods (seen out to ~15 m, as the lumpy ground of AS11-40-5880),
  // then 7, 3 and 1.3 cm cells.
  float cell = 0.17;
  for (int o = 0; o < 4; o++) {
    // A long fade: a crumb gives way to the soil around it as it shrinks from ~12 px to ~2 px.
    float wo = 1.0 - smoothstep(cell * 0.05, cell * 0.3, fp);
    if (wo > 0.0) {
      float seed = 41.0 + float(o) * 17.0;
      // The 3×3 search is centred half a cell toward the Sun: it sees every clod whose
      // body (≤ ½ cell) covers p and every one whose shadow (≤ 1 cell) reaches it.
      vec2 c = floor((p + s2 * cell * 0.5) / cell);
      vec3 oc = vec3(0.0);
      for (int j = -uOne; j <= uOne; j++) {
        for (int i = -uOne; i <= uOne; i++) {
          vec2 id = mod(c + vec2(float(i), float(j)), 4096.0);
          vec2 cw = (c + vec2(float(i), float(j))) * cell;
          // Not a pavement: most of the surface is fine powder; clods gather in patches
          // (kicked-up, compacted soil) and thin out to almost none elsewhere.
          // The smallest (granules) cover most of the ground: the soil is a loose, lumpy mass.
          float dens = o == 0 ? 0.04 + 0.22 * smoothstep(0.4, 0.8, lnoised(cw * 0.7 + seed).x)
                     : o == 1 ? 0.06 + 0.25 * smoothstep(0.4, 0.8, lnoised(cw * 1.6 + seed).x)
                     : o == 2 ? 0.15 + 0.45 * smoothstep(0.3, 0.8, lnoised(cw * 1.6 + seed).x)
                     : 0.4 + 0.45 * smoothstep(0.2, 0.7, lnoised(cw * 1.6 + seed).x);
          if (lhash12(id + seed + 0.6) > dens) continue;
          vec2 ctr = (c + vec2(float(i), float(j)) + vec2(lhash12(id + seed + 5.1), lhash12(id + seed + 9.7))) * cell;
          // Size-frequency: many small clods, few big.
          float R = cell * (0.14 + 0.36 * pow(lhash12(id + seed + 2.3), 2.0));
          vec2 d = p - ctr;
          // Rounded crumbs stand about half as high as they are wide (no flat flakes).
          float H = R * (0.3 + 0.35 * lhash12(id + seed + 4.4)) * wo;
          float L = min(H * cotEl, cell);
          if (dot(d, d) > (R + L) * (R + L)) continue;
          // A little elongated and turned at random.
          float an = lhash12(id + seed + 7.7) * 6.2832, ca = cos(an), sa = sin(an);
          float sy = 1.0 + 0.5 * lhash12(id + seed + 1.9);
          vec2 e = vec2(dot(d, vec2(ca, sa)), dot(d, vec2(-sa, ca))) * vec2(1.0, sy);
          // Ragged outline (crumbs break off), not a round blob.
          float ang = atan(e.y, e.x), ph = lhash12(id + seed + 3.3) * 6.28;
          float rag = 1.0 + 0.18 * sin(ang * 3.0 + ph) + 0.1 * sin(ang * 5.0 + ph * 2.0) + 0.06 * sin(ang * 8.0 + ph * 3.0);
          float Rr = R / rag;
          float q = dot(e, e) / (Rr * Rr);
          if (q < 1.0) {
            // Steep-sided, round-topped clod (h = H·√k): a crisp edge and a crisp shadow.
            float sk = sqrt(max(1.0 - q, 1e-3));
            if (H * sk > oc.x) {
              vec2 ge = -H / sk / (Rr * Rr) * e * vec2(1.0, sy);
              float gl = length(ge);
              ge *= min(gl, 4.0) / max(gl, 1e-5);
              oc = vec3(H * sk, ca * ge.x - sa * ge.y, sa * ge.x + ca * ge.y);
            }
          } else {
            // Its shadow on the soil: the ray from its top falls to the ground over L.
            float t = dot(d, -s2);
            float perp = length(d + s2 * t);
            float w = R * 0.9 * sqrt(max(1.0 - t / (L + 0.5 * R), 0.0));
            if (t > 0.0 && w > 1e-4) shadowH = max(shadowH, H * max(1.0 - t / max(L, 1e-4), 0.0) * (1.0 - smoothstep(w * 0.7, w, perp)));
          }
        }
      }
      acc += oc;
    }
    cell *= 0.42;
  }
  return vec4(acc, 1.0 - smoothstep(-0.0002, 0.0004, shadowH - acc.x));
}
// Sub-metre craters (below DTM and mesh resolution): one random crater per cell,
// parabolic bowl + raised rim; returns (height, d/dx, d/dz).
vec3 craterField(vec2 p, float cell, float seed, inout float ejecta) {
  vec2 c = floor(p / cell);
  vec3 acc = vec3(0.0);
  for (int j = -uOne; j <= uOne; j++) {
    for (int i = -uOne; i <= uOne; i++) {
      vec2 ctr; float R, depth, rim, fresh;
      if (!craterAt(p, 2.0, c, vec2(float(i), float(j)), cell, seed, ctr, R, depth, rim, fresh)) continue;
      vec2 d = p - ctr;
      float r = length(d);
      float q = r / R;
      float h = 0.0, dh = 0.0;
      if (q < 1.0) { float b = 1.0 - q * q; h -= depth * b * b; dh += 4.0 * depth * q * b; }
      // Fresh rims are sharp crests; worn ones broad swells.
      float rw = mix(0.4, 0.22, fresh);
      float e = (q - 1.0) / rw;
      float g = exp(-e * e);
      h += rim * g;
      dh += rim * g * (-2.0 * e / rw);
      acc += vec3(h, (r > 1e-4 ? d / r : vec2(0.0)) * dh / R);
      // Immature ejecta: brighter out to ~2 radii, broken into irregular rays, the bowl
      // walls bright too; fades as the crater ages (space weathering darkens it).
      if (fresh > 0.05) {
        float ang = atan(d.y, d.x), ph = lhash12(mod(c + vec2(float(i), float(j)), 4096.0) + seed + 8.8) * 6.28;
        float rays = 0.55 + 0.45 * sin(ang * 5.0 + ph) * sin(ang * 3.0 + ph * 1.7 + lnoised(d / R * 1.5 + ph).x * 2.0);
        float halo = q < 1.0 ? 0.7 : (1.0 - smoothstep(1.0, 2.0, q * (0.85 + 0.3 * rays)));
        ejecta = max(ejecta, fresh * halo);
      }
    }
  }
  return acc;
}
#if GROUND == 0
// The plain ground: one hardware-filtered tap instead of the 4 of the cubic filter.
#define texBicubic(t, uv) texture2D(t, uv)
#elif GROUND == 1
// The cubic filter below costs 4 anisotropic taps, most of the ground's price on a phone.
// Here it is used only where the texture is magnified (no anisotropy or mips to filter:
// plain bilinear taps give the same result), one ordinary tap farther out.
vec4 texBicubic(sampler2D t, vec2 uv) {
  vec2 sz = vec2(textureSize(t, 0));
  vec2 gx = dFdx(uv), gy = dFdy(uv);
  vec4 plain = textureGrad(t, uv, gx, gy);
  float tpp = max(length(gx * sz), length(gy * sz)); // texels per pixel
  if (tpp >= 1.0) return plain;
  vec2 st = uv * sz - 0.5;
  vec2 i = floor(st), f = st - i;
  vec2 f2 = f * f, f3 = f2 * f;
  vec2 w0 = (1.0 - 3.0 * f + 3.0 * f2 - f3) / 6.0;
  vec2 w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0;
  vec2 w3 = f3 / 6.0;
  vec2 g0 = w0 + w1, g1 = 1.0 - g0;
  vec2 h0 = (w1 / g0 - 0.5 + i) / sz, h1 = (w3 / g1 + 1.5 + i) / sz;
  vec4 cubic = g0.y * (g0.x * textureLod(t, h0, 0.0) + g1.x * textureLod(t, vec2(h1.x, h0.y), 0.0))
             + g1.y * (g0.x * textureLod(t, vec2(h0.x, h1.y), 0.0) + g1.x * textureLod(t, h1, 0.0));
  return mix(cubic, plain, smoothstep(0.6, 1.0, tpp));
}
#else
// Cubic B-spline texture filtering from 4 bilinear taps (Sigg & Hadwiger): smooth
// magnification without the diamond/stair pattern of plain bilinear filtering.
vec4 texBicubic(sampler2D t, vec2 uv) {
  vec2 sz = vec2(textureSize(t, 0));
  vec2 st = uv * sz - 0.5;
  vec2 i = floor(st), f = st - i;
  vec2 f2 = f * f, f3 = f2 * f;
  vec2 w0 = (1.0 - 3.0 * f + 3.0 * f2 - f3) / 6.0;
  vec2 w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0;
  vec2 w2 = (1.0 + 3.0 * f + 3.0 * f2 - 3.0 * f3) / 6.0;
  vec2 w3 = f3 / 6.0;
  vec2 g0 = w0 + w1, g1 = w2 + w3;
  vec2 h0 = (w1 / g0 - 1.0 + i + 0.5) / sz, h1 = (w3 / g1 + 1.0 + i + 0.5) / sz;
  // Mip selection from the smooth uv, not from the tap coordinates: those jump at
  // texel borders and would pick a blurry mip there (a grid of squares on the ground).
  vec2 gx = dFdx(uv), gy = dFdy(uv);
  return g0.y * (g0.x * textureGrad(t, vec2(h0.x, h0.y), gx, gy) + g1.x * textureGrad(t, vec2(h1.x, h0.y), gx, gy))
       + g1.y * (g0.x * textureGrad(t, vec2(h0.x, h1.y), gx, gy) + g1.x * textureGrad(t, vec2(h1.x, h1.y), gx, gy));
}
#endif`,
        )
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
// A skylight: below its rim the opening's throat belongs to the cave (src/terrain/Cave.ts).
if (uHole.w > 0.0 && vWorldP.y < uHole.z - 0.3 && length(vWorldP.xz - uHole.xy) < uHole.w) discard;
float microLit = 1.0;
vec2 mapUv = (vWorldP.xz + 0.5 * uMapSize) / uMapSize;
// Inside the DTM window: 1; outside (SLDEM terrain): 0, with a 150 m blend.
vec2 edgeD = 0.5 * uMapSize - abs(vWorldP.xz);
// (Wide and wandering: seen from altitude a straight 150 m seam read as a ruled line.)
float edgeW = min(edgeD.x, edgeD.y) + (lnoised(vWorldP.xz * 0.004 + 7.0).x - 0.5) * 260.0;
float wIn = uHasFar > 0.5 ? smoothstep(0.0, 450.0, edgeW) : 1.0;
// Orthophoto is a high-sun image: its brightness is mostly albedo.
// Outside the window use its mean (top mip) as a neutral mare albedo.
// (Moon: the photo's edge, blurred, relaxing to its mean - not a flat mean right at the edge.)
float outside = uHasFarAlb > 0.5 ? texture2D(uFarAlb, (vWorldP.xz + uFarHalf) / (2.0 * uFarHalf)).r
  : mix(textureLod(uOrtho, clamp(mapUv, 0.02, 0.98), 8.0).r, textureLod(uOrtho, vec2(0.5), 12.0).r, smoothstep(0.0, 1500.0, -min(edgeD.x, edgeD.y)));
float ortho = mix(outside, texBicubic(uOrtho, mapUv).r, wIn);
if (uHi.w > 0.5) {
  vec2 hu = (vWorldP.xz - uHi.xy) / uHi.z;
  vec2 e = smoothstep(vec2(0.0), vec2(0.03), hu) * smoothstep(vec2(0.0), vec2(0.03), 1.0 - hu);
  float wHi = e.x * e.y;
  if (wHi > 0.0) ortho = mix(ortho, texBicubic(uOrthoHi, clamp(hu, 0.0, 1.0)).r, wHi);
}
#if GROUND > 0
// Full-resolution photo tiles around the rover (HiRISE 25 cm / NAC 50 cm), where a
// screen pixel is small enough to show them. Brightness matched to the base photo
// by their local means (the base map has frame seams removed).
if (uDetRect.w > 0.5) {
  vec2 tp = (vWorldP.xz - uDetRect.xy) / uDetRect.z;
  vec2 ij = floor(tp);
  vec2 sl = mod(ij, 3.0);
  float texM = uDetRect.z / uDetRes;
  float fpD = length(fwidth(vWorldP.xz));
  float wD = detFade(ij) * (1.0 - smoothstep(texM * 2.0, texM * 6.0, fpD));
  if (wD > 0.0) {
    vec2 lc = fract(tp);
    // Toward a neighbour that is missing or still fading in, feather out over ~30 m;
    // the feather's width wanders (noise), so no straight edge shows. Across the border
    // the weight is the same from both sides (self · neighbour): no seam between tiles.
    float fw = 0.12 * (0.45 + 0.9 * lnoised(vWorldP.xz * 0.03 + 7.0).x);
    wD *= mix(detFade(ij + vec2(-1.0, 0.0)), 1.0, smoothstep(0.0, fw, lc.x));
    wD *= mix(detFade(ij + vec2(1.0, 0.0)), 1.0, smoothstep(0.0, fw, 1.0 - lc.x));
    wD *= mix(detFade(ij + vec2(0.0, -1.0)), 1.0, smoothstep(0.0, fw, lc.y));
    wD *= mix(detFade(ij + vec2(0.0, 1.0)), 1.0, smoothstep(0.0, fw, 1.0 - lc.y));
    float h = 0.5 / uDetRes;
    vec2 base = sl / 3.0;
    vec3 detT = texture2D(uDet, base + clamp(lc, h, 1.0 - h) / 3.0).rgb;
    // The atlas holds raw bytes: albedo is sRGB-encoded, slopes are square-root coded.
    float det = pow(detT.r, 2.2);
    if (uDetSlopes > 0.5) {
      vec2 sv = detT.gb * 2.0 - 1.0;
      gDetSlope = sign(sv) * sv * sv * 2.0;
      gDetW = wD;
      // Cast shadows of the metre-scale relief: integrate the height along the Sun
      // direction from the slopes (dh = slope · dir · ds) and compare with the ray.
      float tanEl = 1.0 / max(uSunShadow.z, 0.03);
      float rise = 0.0, lit = 1.0, ds = 1.0;
      // 6 steps of 1 m (the slope data is 1 m): ~2 ms on an integrated GPU, near the rover only.
      if (fpD < texM * 2.5) for (int k = 1; k <= uFive + uOne; k++) {
        float dist = float(k) * ds;
        float okS;
        vec2 sl2 = detSlopeAt(vWorldP.xz + uSunShadow.xy * dist, okS);
        rise += dot(sl2, uSunShadow.xy) * ds * okS;
        lit = min(lit, smoothstep(-0.03, 0.06, dist * tanEl - rise + 0.02));
      }
      microLit = min(microLit, mix(1.0, lit, wD));
    }
    float o = 6.0 / uDetRect.z / 3.0;
    float detLow = 0.25 * (pow(texture2D(uDet, base + clamp(lc + vec2(o * 3.0, 0.0), h, 1.0 - h) / 3.0).r, 2.2)
                        + pow(texture2D(uDet, base + clamp(lc - vec2(o * 3.0, 0.0), h, 1.0 - h) / 3.0).r, 2.2)
                        + pow(texture2D(uDet, base + clamp(lc + vec2(0.0, o * 3.0), h, 1.0 - h) / 3.0).r, 2.2)
                        + pow(texture2D(uDet, base + clamp(lc - vec2(0.0, o * 3.0), h, 1.0 - h) / 3.0).r, 2.2));
    float baseLow = textureLod(uOrtho, mapUv, 3.0).r;
    det *= clamp(baseLow / max(detLow, 0.01), 0.5, 2.0);
    ortho = mix(ortho, det, wD);
  }
}
#endif
// Regolith micro-relief: 5 octaves from 4 m down to ~5 cm, faded below pixel size.
float fp = max(length(fwidth(vWorldP.xz)), 1e-4);
vec2 grad = vec2(0.0);
float albedoVar = 0.0;
float freq = 0.3, amp = 0.16;
#if GROUND == 0
#define OCTAVES 4
#else
#define OCTAVES 6
#endif
for (int o = 0; o < OCTAVES; o++) {
  float w = clamp(1.6 - fp * freq * 2.5, 0.0, 1.0);
#if GROUND == 0
  if (w <= 0.0) break; // finer octaves are below a pixel too
#endif
  // Each octave in its own rotated frame: value noise on an axis-aligned lattice
  // otherwise shows up as squares.
  float ra = float(o) * 1.13 + 0.4;
  mat2 rot = mat2(cos(ra), sin(ra), -sin(ra), cos(ra));
  vec3 nd = lnoised(rot * vWorldP.xz * freq + float(o) * 17.13);
  nd.yz = nd.yz * rot;
#if MARS > 0
  // HiRISE DTM (1 m) already holds the metre-scale relief: only sub-metre octaves here,
  // or a low evening Sun turns them into fake "plasticine" waves.
  grad += nd.yz * amp * freq * w * (o < 3 ? 0.12 : 0.6);
#else
  grad += nd.yz * amp * freq * w;
#endif
  albedoVar += (nd.x - 0.5) * w * (o < 3 ? 0.10 : 0.05);
  freq *= 2.6; amp *= 0.33;
}
// Craterlets: 0.6 m and 2 m cells, faded when smaller than a pixel.
float ejecta = 0.0, ejDummy = 0.0;
#if MARS == 0
// Fade by screen footprint, gently, so craterlets do not vanish a few metres away.
float wc1 = clamp(1.6 - fp * 0.9, 0.0, 1.0);
// 2-6 m craters: below what the 2 m DTM resolves, above the 2.2 m field.
float wc0 = clamp(1.6 - fp * 1.2, 0.0, 1.0);
if (wc0 > 0.0) grad += craterField(vWorldP.xz + 31.0, 7.0, 53.0, ejecta).yz * wc0;
ejecta *= wc0;
if (wc1 > 0.0) grad += craterField(vWorldP.xz, 2.2, 11.0, ejecta).yz * wc1;
#endif
float slopeAlb = 1.0;
#if MARS == 0 && GROUND > 0
{
  // Massif slopes (Hadley Delta, Mons Hadley, the North and South Massifs): the 1-2 m
  // DTM there is smoothed by its stereo matching, while the Hasselblad frames show
  // them pocked with old, subdued craters of every size and hummocky. Only on slopes
  // (the mare plain has its own real craters), each size while bigger than ~2 px.
  float massif = 1.0 - smoothstep(0.93, 0.98, normalize(vNormalW).y);
  if (massif > 0.0) {
    float wm1 = clamp(1.6 - fp * 0.12, 0.0, 1.0), wm2 = clamp(1.6 - fp * 0.4, 0.0, 1.0), wm3 = clamp(1.6 - fp * 1.2, 0.0, 1.0);
    if (wm1 > 0.0) grad += craterField(vWorldP.xz, 40.0, 71.0, ejDummy).yz * wm1 * massif * 0.7;
    if (wm2 > 0.0) grad += craterField(vWorldP.xz + 13.0, 12.0, 83.0, ejDummy).yz * wm2 * massif * 0.8;
    if (wm3 > 0.0) grad += craterField(vWorldP.xz + 7.0, 4.0, 97.0, ejDummy).yz * wm3 * massif * 0.8;
    vec3 hm = lnoised(vWorldP.xz * 0.07 + 5.5);
    grad += hm.yz * 0.07 * 1.2 * massif * clamp(1.6 - fp * 0.3, 0.0, 1.0);
    // The slope's frame from the smoothed DTM normal (the mesh normal jumps triangle to
    // triangle): a down-slope and an along-contour axis.
    vec2 dsl = (texBicubic(uDtmN, mapUv).rg - 0.5) * 2.0;
    dsl = sign(dsl) * dsl * dsl * 5.0 * (1.0 - 2.0 * mod(floor(mapUv), 2.0));
    float dl = length(dsl);
    if (dl > 0.05) {
      vec2 dn = dsl / dl, ct = vec2(-dn.y, dn.x);
      float a = dot(vWorldP.xz, dn), b = dot(vWorldP.xz, ct);
      // "Elephant hide" (LROC NAC, every steep lunar slope): a net of low ridges and
      // troughs a few metres apart, drawn out along the contours, from regolith creeping
      // down-slope. Two crossing sets of stretched ridged noise; ~10 cm relief.
      // Patchy: strong in places, gone in others (no even carpet of ridges).
      float wE = massif * smoothstep(0.08, 0.25, dl) * clamp(1.6 - fp * 1.6, 0.0, 1.0) * smoothstep(0.3, 0.7, lnoised(vWorldP.xz * 0.025 + 31.0).x);
      if (wE > 0.0) {
        for (int k = 0; k < 2; k++) {
          float sk = k == 0 ? 1.0 : -1.0;
          // Each set turned ±25° off the contour; frequencies 0.45 / 0.12 per metre.
          vec2 ax = normalize(dn + ct * sk * 0.47), bx = vec2(-ax.y, ax.x);
          vec2 q = vec2(dot(vWorldP.xz, ax) * 0.35, dot(vWorldP.xz, bx) * 0.18) + float(k) * 19.3;
          // Strong 2-D warp: crests wander, fork and end instead of running in ruled rows.
          vec2 wq = vec2(lnoised(q * 0.27 + 4.0).x, lnoised(q * 0.27 + 11.0).x) - 0.5;
          vec3 nE = lnoised(q + wq * 3.0 + (lnoised(q * 0.8 + 2.0).x - 0.5) * 0.8);
          float sE = nE.x * 2.0 - 1.0;
          // Ridged: sharp crests, broad troughs; slope = d|s| in world axes.
          vec2 gq = -sign(sE) * 2.0 * nE.yz * vec2(0.35, 0.18);
          grad += (ax * gq.x + bx * gq.y) * 0.07 * wE * (0.6 + 0.4 * float(1 - k));
        }
      }
      // Down-slope streaks: brighter fresh material and darker mature lanes, drawn out
      // down the slope by mass wasting (Hadley Delta, the North Massif's flanks).
      float wS = massif * smoothstep(0.1, 0.3, dl);
      // Warped and broken: each streak wanders, starts and stops, its contrast patchy.
      float wb = (lnoised(vec2(a, b) * 0.02 + 17.0).x - 0.5) * 40.0;
      float st = (lnoised(vec2((b + wb) * 0.05, a * 0.012) + 3.0).x - 0.5) * 0.7 + (lnoised(vec2((b + wb * 0.5) * 0.2, a * 0.04) + 9.0).x - 0.5) * 0.3;
      st *= smoothstep(0.25, 0.65, lnoised(vWorldP.xz * 0.006 + 7.0).x);
      slopeAlb = 1.0 + st * 0.3 * wS;
    }
  }
}
#endif
#if GROUND > 1 && MARS == 0
float wc2 = clamp(1.6 - fp * 3.0, 0.0, 1.0);
if (wc2 > 0.0) grad += craterField(vWorldP.xz, 0.7, 29.0, ejecta).yz * wc2;
#endif
#if MARS > 0
// HiRISE photographed the floor with the Sun ~35° high: the transverse ripples
// (TARs, 1–2 m high, below the DTM resolution) are baked into the image as dark
// shadow stripes 1–25 m across. Seen from the ground they read as shadows lying on
// flat sand. Brightness variation at those scales is therefore removed from the
// albedo (the game's own Sun and the 1 m slopes light the relief); the material
// contrast of larger patches and the sub-metre grain stay.
{
  float aLow = textureLod(uOrtho, mapUv, 4.0).r;
  float r = ortho / max(aLow, 0.01);
  ortho = aLow * (1.0 + (r - 1.0) * 0.18);
}
// In a dust storm the light is diffuse: shading still left in the HiRISE photograph
// (ripples below the DTM resolution) must not read as shadows — fade it to the local mean.
ortho = mix(ortho, textureLod(uOrthoHi, clamp((vWorldP.xz - uHi.xy) / uHi.z, 0.0, 1.0), 4.0).r, uDiffuse * 0.75 * step(0.5, uHi.w));
// Mars: dark basaltic sand and rock vs. bright ferric dust (HiRISE RED is a panchromatic albedo).
// The broad noise octaves are muted here: the HiRISE albedo already carries the large-scale pattern.
float alb = clamp(ortho * 0.9 + albedoVar * 0.08, 0.02, 1.0);
// (linear) Stretch the contrast around the scene mean; Mars is about twice as bright as the lunar mare.
// Seen from the ground the plain is evener than in the orbital image (the albedo
// contrast of dust vs. sand is compressed by the low view angle and forward scattering).
alb = clamp(0.135 + (alb - 0.135) * 0.8, 0.015, 1.0);
// Two materials, not light and shadow: dark basaltic sand is nearly neutral grey
// (slightly cool), bright ferric dust is a warm butterscotch. The fraction follows the
// albedo relative to its surroundings, so every dark patch also changes hue.
float aLocal = textureLod(uOrtho, mapUv, 5.0).r * 0.9;
// Dust vs. sand from patches of ~25 m against ~100 m (not from the ripple shading).
float dustF = smoothstep(0.9, 1.1, textureLod(uOrtho, mapUv, 4.0).r / max(textureLod(uOrtho, mapUv, 6.0).r, 0.01));
#if PAVE > 0
// Stones of the local bed, worn low and half drowned in sand (the same relief as the
// physics): pale with dust, grey where the wind keeps them bare.
float matW = texture2D(uMat, mapUv).r, stone = 0.0, stoneH = 0.0, seam = 0.0;
dustF *= 0.5 + 0.5 * matW;
{
  vec2 pq = vec2(dot(vWorldP.xz, vec2(PAVE_ROT.x, -PAVE_ROT.y)), dot(vWorldP.xz, PAVE_ROT.yx)) / PAVE_SIZE;
  float bury = ${PAVE_BURY.toFixed(4)} * (1.0 - matW);
  // How much of the ground they take, for the distance where single stones are lost.
  float share = 0.05 + 0.2 * matW, wP = clamp(1.5 - fp * 5.0, 0.0, 1.0);
  if (wP > 0.0) {
    float e = 1.0 / float(textureSize(uPave, 0).x);
    float hp = PAVE_MIN + texBicubic(uPave, pq).r * PAVE_RANGE;
    vec2 gq = vec2(texture2D(uPave, pq + vec2(e, 0.0)).r - texture2D(uPave, pq - vec2(e, 0.0)).r, texture2D(uPave, pq + vec2(0.0, e)).r - texture2D(uPave, pq - vec2(0.0, e)).r) * PAVE_RANGE / (2.0 * e * PAVE_SIZE);
    vec2 gw = vec2(gq.x * PAVE_ROT.x + gq.y * PAVE_ROT.y, -gq.x * PAVE_ROT.y + gq.y * PAVE_ROT.x);
    // (The line where sand meets stone is ragged down to a finger's breadth.)
    float rag = (lnoised(vWorldP.xz * 5.3 + 3.0).x - 0.5) * 0.006;
#if GROUND > 0
    rag += (lnoised(mat2(0.8, 0.6, -0.6, 0.8) * vWorldP.xz * 17.0).x - 0.5) * 0.004 + (lnoised(vWorldP.xz * 51.0 + 9.0).x - 0.5) * 0.003;
#endif
    stoneH = hp - bury;
    stone = smoothstep(0.002, 0.009 + fp * 0.03, stoneH + rag) * wP;
    grad += gw * stone * 1.4;
#if GROUND > 0
    // Its shadow on the sand, and a darker seam where the sand closes round it.
    float sh = 0.0;
    vec2 toS = vec2(dot(uSunShadow.xy, vec2(PAVE_ROT.x, -PAVE_ROT.y)), dot(uSunShadow.xy, PAVE_ROT.yx)) / PAVE_SIZE;
    for (int k = 1; k <= 3; k++) {
      float d = float(k) * 0.03 * clamp(uSunShadow.z, 0.5, 4.0);
      sh = max(sh, PAVE_MIN + texture2D(uPave, pq + toS * d).r * PAVE_RANGE - bury - max(stoneH, 0.0) - d / max(uSunShadow.z, 0.2));
    }
    microLit = min(microLit, 1.0 - smoothstep(0.0, 0.012, sh) * wP);
    seam = (1.0 - stone) * smoothstep(-0.007, 0.002, stoneH + rag) * wP;
#endif
  }
  stone = max(stone, share * 0.8 * (1.0 - wP));
}
#endif
vec3 darkSoil = MARS_SAND, brightDust = MARS_DUST;
// Brightness difference kept smaller than in the orbital photo; the hue carries it.
float albM = mix(aLocal, alb, 0.75);
// Dust settled by storms: a bright ochre veil, thickest in sheltered and flat spots,
// that stays after the storm until the wind (or a devil) sweeps it off.
float veil = uStorm.y * (0.55 + 0.45 * lnoised(vWorldP.xz * 0.07 + 5.0).x);
dustF = mix(dustF, 1.0, veil * 0.8);
albM = mix(albM, max(albM, aLocal * 1.12), veil);
diffuseColor.rgb = albM * mix(darkSoil, brightDust, dustF) * 1.7;
diffuseColor.rgb *= mix(vec3(1.0), marsSoil(vWorldP.xz, fp), 1.0 - 0.7 * veil);
// Funnel of a skylight (Pavonis): loose dust at its angle of repose. Rills run down to the
// throat, and dust avalanches leave dark streaks that start at a point and spread downhill,
// as on every steep dusty slope of Tharsis (HiRISE). Noise on the direction from the centre:
// the marks follow the slope and no seam closes the circle.
if (uHole.w > 0.0) {
  vec2 hv = vWorldP.xz - uHole.xy;
  float hr = length(hv);
  float cone = 1.0 - smoothstep(78.0, 104.0, hr + 14.0 * (lnoised(vWorldP.xz * 0.05).x - 0.5));
  if (cone > 0.0) {
    vec2 mu = hv / max(hr, 1.0);
    float bend = (lnoised(vWorldP.xz * 0.04 + 7.0).x - 0.5) * 0.16;
    vec2 mb = mu + vec2(-mu.y, mu.x) * bend;
    float tone = 0.0;
    for (int k = 0; k < 3; k++) {
      float fr = k == 0 ? 8.0 : k == 1 ? 23.0 : 61.0;
      float wk = clamp(1.5 - fp * fr / hr * 2.5, 0.0, 1.0);
      vec3 nr = lnoised(mb * fr + float(k) * 19.0 + hr * 0.02);
      tone += (nr.x - 0.5) * wk * (k == 0 ? 0.16 : 0.2);
      // Relief of the rills, 0.5 m down to 5 cm: only across the slope.
      grad += (nr.yz - mu * dot(mu, nr.yz)) * fr / hr * wk * (k == 0 ? 0.5 : k == 1 ? 0.28 : 0.09) * cone;
    }
    float id = lnoised(mu * 9.0 + 51.0).x, top = 38.0 + 62.0 * lnoised(mu * 5.0 + 71.0).x;
    float spread = 0.6 + 0.09 * smoothstep(top - 45.0, top, hr);
    float streakD = smoothstep(spread, spread + 0.07, id + 0.07 * (lnoised(vWorldP.xz * 0.6).x - 0.5) + 0.05 * (lnoised(vWorldP.xz * 2.1).x - 0.5)) * (1.0 - smoothstep(top - 3.0, top, hr));
    diffuseColor.rgb *= 1.0 + tone * cone;
    diffuseColor.rgb *= mix(vec3(1.0), vec3(0.74, 0.7, 0.68), streakD * cone * 0.65);
    // Round the throat the dust has run off: broken basalt shows through.
    float bare = 1.0 - smoothstep(uHole.w + 1.0, uHole.w + 13.0, hr + 9.0 * (lnoised(vWorldP.xz * 0.35 + 3.0).x - 0.5));
    diffuseColor.rgb *= mix(vec3(1.0), vec3(0.5, 0.53, 0.57), bare * (0.55 + 0.45 * lnoised(vWorldP.xz * 1.3).x));
  }
}
// Storm: sand in saltation streams across the ground along the wind - bright and
// dark streaks a few metres long that race downwind and flicker; ripple crests smoke.
if (uStorm.x > 0.02) {
  float ws = length(uWind) + 1e-3;
  vec2 wd = uWind / ws;
  vec2 wn = vec2(-wd.y, wd.x);
  float along = dot(vWorldP.xz, wd), across = dot(vWorldP.xz, wn);
  // Bounded domain warp (metres): the streams bend and braid instead of running as
  // straight ruled lines; broad, blurry streaks plus gusts that come and go.
  // Snaking, braided streamers: warped on 30 m, 8 m and 3 m scales.
  vec2 wq = vWorldP.xz * 0.03;
  float warp = (lnoised(wq).x - 0.5) * 14.0 + (lnoised(wq * 4.0 + 9.0).x - 0.5) * 6.0 + (lnoised(wq * 11.0 + 21.0).x - 0.5) * 2.5;
  across += warp;
  along += warp * 0.6;
  float t = uStorm.z;
  // Streamers only ~2x longer than wide (a few metres): patches of moving sand, not rays.
  float s1 = lnoised(vec2(along * 0.55 - t * ws * 0.55, across * 1.1)).x;
  float s2 = lnoised(vec2(along * 1.3 - t * ws * 1.3 + 17.0, across * 2.4)).x;
  float gustP = lnoised(vec2(along * 0.02 - t * ws * 0.02, across * 0.03 + 5.0)).x;
  float streak = ((s1 - 0.5) * 0.65 + (s2 - 0.5) * 0.35) * (0.4 + 1.2 * gustP);
  // Streams a few metres long are seen only near by; farther out the stretched noise
  // would merge into long ruled lines running to the horizon.
  float wS = uStorm.x * (1.0 - smoothstep(0.06, 0.35, fp));
  diffuseColor.rgb *= 1.0 + streak * 0.4 * wS;
  // Moving sand blurs the fine ripple relief.
  grad *= 1.0 - 0.6 * uStorm.x;
}
#if PAVE > 0
diffuseColor.rgb *= 1.0 - 0.25 * seam;
if (stone > 0.0) {
  // Pale tan under the dust; blue-grey on the crown of some, where it is blown clean.
  vec3 pale = diffuseColor.rgb * vec3(1.26, 1.3, 1.3);
  float n1 = lnoised(vWorldP.xz * 1.1 + 19.0).x, n2 = lnoised(vWorldP.xz * 7.3 + 4.0).x;
  float bare = smoothstep(0.5, 0.85, n1 * 0.6 + n2 * 0.4) * smoothstep(0.012, 0.04, stoneH) * clamp(1.5 - fp * 5.0, 0.0, 1.0);
  vec3 grey = vec3(dot(diffuseColor.rgb, vec3(0.3, 0.5, 0.2))) * vec3(1.02, 1.04, 1.0);
  vec3 rk = mix(pale, grey, bare * 0.6);
#if GROUND > 0
  vec3 pt = lnoised(mat2(0.6, 0.8, -0.8, 0.6) * vWorldP.xz * 29.0), pt2 = lnoised(vWorldP.xz * 83.0 + 5.0);
  float wp = clamp(1.5 - fp * 20.0, 0.0, 1.0);
  rk *= 1.0 + ((pt.x - 0.5) * 0.3 + (pt2.x - 0.5) * 0.2) * wp;
  grad += (mat2(0.6, -0.8, 0.8, 0.6) * pt.yz * 29.0 * 0.009 + pt2.yz * 83.0 * 0.0026) * stone * wp;
#endif
  diffuseColor.rgb = mix(diffuseColor.rgb, rk, stone);
}
#endif
// Steep faces, after Kodiak (PIA24802), the delta scarp (PIA24813) and the buttes of Mount Sharp: for the
// most part a smooth apron of sand and rubble; out of it, mostly high up and where it is steepest, stand
// ragged ledges of darker rock, bed on bed, each with a sharp shadow under its lip.
// The face is mapped from the side, from the north and from the east, the two blended: a coordinate
// "along the slope" turned with every bump and wound the beds into wedges and squares.
float cliff = 0.0;
{
  vec3 nF = normalize(vNormalW);
  cliff = smoothstep(0.9, 0.8, nF.y) * clamp(1.6 - fp * 0.45, 0.0, 1.0);
  if (uHole.w > 0.0) cliff *= smoothstep(0.78, 0.66, nF.y); // the funnel of a skylight is loose dust
  if (cliff > 0.0) {
    vec2 dn = nF.xz / max(length(nF.xz), 1e-3), tn = vec2(-dn.y, dn.x);
    float wz = smoothstep(0.3, 0.7, dn.y * dn.y), yb = vWorldP.y;
    #define FACE(fh, fv, o) mix(lnoised(vec2(vWorldP.z * (fh) + (o), yb * (fv))), lnoised(vec2(vWorldP.x * (fh) + (o) + 31.7, yb * (fv))), wz)
    // (The fine grain lies askew: squared up with the beds its lattice showed as a mosaic.)
    #define ASKEW(c, f, o) lnoised(vec2(0.8 * (c) - 0.6 * yb, 0.6 * (c) + 0.8 * yb) * (f) + (o))
    vec3 r1 = FACE(0.5, 0.6, 5.0), r2 = mix(ASKEW(vWorldP.z, 2.4, 2.0), ASKEW(vWorldP.x, 2.4, 33.0), wz), r3 = mix(ASKEW(vWorldP.z, 7.9, 8.0), ASKEW(vWorldP.x, 7.9, 39.0), wz);
    r2.yz = vec2(0.8 * r2.y + 0.6 * r2.z, -0.6 * r2.y + 0.8 * r2.z);
    r3.yz = vec2(0.8 * r3.y + 0.6 * r3.z, -0.6 * r3.y + 0.8 * r3.z);
    float n1 = clamp(1.5 - fp * 1.2, 0.0, 1.0), n2 = clamp(1.5 - fp * 4.0, 0.0, 1.0), n3 = clamp(1.5 - fp * 13.0, 0.0, 1.0);
    // Where the rock comes out: lenses drawn out along the beds, their edges bitten.
    float lens = FACE(0.016, 0.075, 3.0).x * 0.55 + FACE(0.06, 0.24, 11.0).x * 0.3 + FACE(0.24, 0.5, 17.0).x * 0.15;
    lens += smoothstep(0.86, 0.66, nF.y) * 0.2 + (r1.x - 0.5) * 0.1 * n1 + (r2.x - 0.5) * 0.07 * n2;
    // Chutes of fallen sand cut through them.
    lens -= smoothstep(0.56, 0.74, FACE(0.085, 0.022, 61.0).x + (r1.x - 0.5) * 0.12) * 0.13;
    float rock = smoothstep(0.585, 0.625, lens) * cliff;
    // The apron: rubble of all sizes lying on the sand.
    float st = (r2.x - 0.5) * 0.12 * n2 + smoothstep(0.6, 0.95, r3.x) * 0.4 * r1.x * n3;
    diffuseColor.rgb *= 1.0 - st * (1.0 - rock) * cliff * 0.6;
    grad += tn * (r2.y * 0.1 * n2 + r3.y * 0.1 * n3) * (1.0 - rock) * cliff;
    if (rock > 0.0) {
      // Bed heights: a gentle dip, a slow swell, a lip that crumbles.
      float h = yb + dot(vWorldP.xz, vec2(0.05, -0.03)) + (lnoised(vWorldP.xz * 0.02).x - 0.5) * 3.0 + (r1.x - 0.5) * 0.5 + (r2.x - 0.5) * 0.14 * n2;
      // Beds of uneven thickness, about a metre, and packets of them, some four metres.
      float A = h * 0.27 + lnoised(vec2(h * 0.13, 4.0)).x * 1.4, B = h * 1.05 + lnoised(vec2(h * 0.45, 9.0)).x * 1.6, C = h * 4.2 + lnoised(vec2(h * 1.7, 15.0)).x * 1.5;
      float eA = fwidth(h) * 0.35, eB = fwidth(h) * 1.35, eC = fwidth(h) * 5.4;
      float fA = fract(A), fB = fract(B), fC = fract(C);
      // Under the lip of the bed above (upper end of each period) it is dark; the lip itself catches the light.
      #define LIP(f, e) (smoothstep(0.55, 0.93, f) * (1.0 - smoothstep(0.985 - min(e, 0.2), 1.0, f)))
      float sA = LIP(fA, eA) * clamp(1.5 - eA * 3.0, 0.0, 1.0);
      float sB = LIP(fB, eB) * clamp(1.5 - eB * 3.0, 0.0, 1.0) * smoothstep(0.25, 0.6, FACE(0.13, 0.8, 23.0).x);
      float sC = LIP(fC, eC) * clamp(1.5 - eC * 3.0, 0.0, 1.0) * smoothstep(0.35, 0.65, FACE(0.4, 2.5, 27.0).x);
      float dark = 1.0 - (1.0 - 0.55 * sA) * (1.0 - 0.6 * sB) * (1.0 - 0.4 * sC);
      // Joints: here and there an upright crack through a bed or two.
      vec3 jt = FACE(0.55, 0.45, 41.0);
      jt.x += (r2.x - 0.5) * 0.1;
      float crack = (1.0 - smoothstep(0.02, 0.06 + fp * 0.3, abs(jt.x - 0.5))) * clamp(1.5 - fp * 4.0, 0.0, 1.0) * smoothstep(0.55, 0.75, FACE(0.3, 0.9, 51.0).x);
      float tone = 0.76 + 0.16 * lnoised(vec2(floor(B) * 7.3, 2.0)).x + (r2.x - 0.5) * 0.25 * n2 + (r3.x - 0.5) * 0.25 * n3;
      diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.95, 0.97, 1.0) * tone * (1.0 - dark) * (1.0 - 0.35 * crack), rock);
      grad += (tn * (r1.y * 0.3 * n1 + r2.y * 0.24 * n2 + r3.y * 0.2 * n3) - dn * (r2.z * 0.2 * n2 + r3.z * 0.16 * n3)) * rock;
      // A bed's top sheds its light forward: brighter just above each shadow line.
      diffuseColor.rgb *= 1.0 + rock * 0.16 * ((1.0 - smoothstep(0.0, 0.25, fB)) * clamp(1.5 - eB * 3.0, 0.0, 1.0) + (1.0 - smoothstep(0.0, 0.2, fA)) * clamp(1.5 - eA * 3.0, 0.0, 1.0) - 0.25);
    }
  }
}
// The landing of Mars 2020 (HiRISE PIA24333, Ingenuity PIA25217-19): dust blown and
// thrown about in ragged rays - bright round the backshell, a dark wedge where the descent
// stage crashed, swept gravel in two lobes where the engines set the rover down.
for (int k = 0; k < 4; k++) {
  if (uMarks[k].w < 0.5) continue;
  vec2 md = (vWorldP.xz - uMarks[k].xy) / uMarks[k].z;
  float ml = length(md);
  if (ml > 1.0) continue;
  vec2 mu = md / max(ml, 1e-3);
  // (Noise on the direction vector: no seam round the circle.)
  float ray = lnoised(mu * 3.4 + float(k) * 7.0 + ml * 0.8).x * 0.6 + lnoised(mu * 9.0 + 3.0 + ml * 1.7).x * 0.4;
  float spot = lnoised(vWorldP.xz * 0.8 + 11.0).x;
  float reach = 1.0 - smoothstep(0.15 + 0.75 * ray, 0.4 + 0.75 * ray, ml);
  if (uMarks[k].w < 1.5) diffuseColor.rgb *= mix(vec3(1.0), vec3(1.42, 1.3, 1.16), reach * smoothstep(0.4, 0.62, ray + 0.12 * spot) * (1.0 - 0.5 * ml));
  else if (uMarks[k].w < 2.5) {
    float al = dot(mu, uMarkDir), ac = abs(uMarkDir.x * mu.y - uMarkDir.y * mu.x);
    float lobes = smoothstep(0.05, 0.75, al) * (0.45 + 0.55 * smoothstep(0.12, 0.5, ac));
    float pit = 1.0 - smoothstep(0.03, 0.09, ml + 0.03 * (spot - 0.5));
    diffuseColor.rgb *= mix(vec3(1.0), vec3(0.5, 0.5, 0.53), clamp(max(lobes * reach * (0.55 + 0.45 * spot), pit), 0.0, 1.0));
  } else {
    float blown = clamp(uMarks[k].w * 2.0 - 5.0, 0.0, 1.0);
    float two = exp(-pow((length(md - vec2(0.28, 0.12)) - 0.02) * 4.0, 2.0)) + exp(-pow((length(md + vec2(0.28, 0.12)) - 0.02) * 4.0, 2.0));
    diffuseColor.rgb *= mix(vec3(1.0), vec3(0.74, 0.75, 0.78), clamp(two * (0.6 + 0.5 * spot), 0.0, 1.0) * blown);
    // Under each pair of engines the jets combed the sand outwards: fine bent furrows, crests of
    // bright dust between, lost in the calm strip where the two flows met (PIA24546, under the rover).
    vec2 cA = vec2(0.28, 0.12), cd = dot(md, cA) > 0.0 ? md - cA : md + cA;
    float cl = length(cd);
    vec2 cu = cd / max(cl, 1e-3);
    float bend = (lnoised(vWorldP.xz * 0.35 + 5.0).x - 0.5) * 0.3 + (lnoised(vWorldP.xz * 1.9).x - 0.5) * 0.035;
    cu = vec2(cu.x - cu.y * bend, cu.y + cu.x * bend);
    vec3 c1 = lnoised(cu * 19.0 + cl * 1.9), c2 = lnoised(cu * 52.0 + cl * 4.3 + 9.0);
    float comb = blown * smoothstep(0.07, 0.2, cl) * (1.0 - smoothstep(0.25 + 0.4 * ray, 0.6 + 0.4 * ray, cl)) * smoothstep(0.02, 0.16, abs(dot(md, cA)) / 0.305 + 0.1 * (spot - 0.5)) * clamp(1.5 - fp * 6.0, 0.0, 1.0);
    vec2 cn = vec2(-cu.y, cu.x);
    diffuseColor.rgb *= 1.0 + comb * ((c1.x - 0.45) * 0.5 + (c2.x - 0.5) * 0.35) * vec3(1.0, 0.95, 0.9);
    grad += cn * (dot(c1.yz, cn) * 0.16 + dot(c2.yz, cn) * 0.11) * comb;
  }
}
// Wind ripples (~12 cm wavelength) across the sand, faded with distance; they lie on the dark sand.
// Sand covers the dark (low-albedo) areas; dust and pavement the bright ones.
float sandy = 1.0 - dustF;
// Gone before a pixel spans half a wavelength: drawn further out the 12 cm sine aliases
// into broad, regular moire bands running to the horizon.
float wr = (1.0 - smoothstep(0.025, 0.06, fp)) * sandy;
float crestW = 0.0;
if (wr > 0.0 && GROUND > 0) {
  // Asymmetric wind ripples (gentle stoss, steep lee), wavelength ~12 cm, crests wander.
  // Not one ruled pattern: the trend turns from place to place (local winds, the lee of
  // rocks), two trains cross and merge where it turns, crests bend and break, and over
  // whole patches the ripples fade out (armoured flats, wind-scoured sand).
  // (Each train has a fixed direction: turning one direction in space twists its phase
  // into whorls far from the origin.)
  float sel = lnoised(vWorldP.xz * 0.06 + 3.0).x * 0.75 + lnoised(vWorldP.xz * 0.23 + 8.0).x * 0.25;
  float w1 = 1.0 - smoothstep(0.3, 0.5, sel), w3 = smoothstep(0.5, 0.7, sel), w2 = max(0.0, 1.0 - w1 - w3);
  vec2 rd = vec2(0.94, 0.34), rd2 = vec2(0.62, 0.78), rd3 = vec2(0.99, -0.12);
  float wav = 52.0;
  vec2 q = vWorldP.xz;
  float ph = dot(q, rd) * wav + lnoised(q * 0.9).x * 9.0 + lnoised(q * 3.1 + 4.0).x * 3.0;
  float ph2 = dot(q, rd2) * wav * 0.9 + lnoised(q * 1.1 + 6.0).x * 9.0 + lnoised(q * 2.7 + 1.0).x * 3.0;
  float ph3 = dot(q, rd3) * wav * 1.1 + lnoised(q * 0.8 + 12.0).x * 9.0 + lnoised(q * 3.3 + 7.0).x * 3.0;
  // Skewed sine: h = sin(φ + 0.55·sin φ) — gentle stoss, steeper lee, continuous slope (no steps).
  float sk = ph + 0.55 * sin(ph), sk2 = ph2 + 0.55 * sin(ph2), sk3 = ph3 + 0.55 * sin(ph3);
  float amp = smoothstep(0.25, 0.6, lnoised(q * 0.07 + 41.0).x) * (0.55 + 0.45 * lnoised(q * 1.7 + 9.0).x);
  vec2 gr = rd * cos(sk) * (1.0 + 0.55 * cos(ph)) * w1 + rd2 * cos(sk2) * (1.0 + 0.55 * cos(ph2)) * 0.9 * w2 + rd3 * cos(sk3) * (1.0 + 0.55 * cos(ph3)) * 1.1 * w3;
  grad += gr * 0.065 * wr * amp;
  float crest = sin(sk) * w1 + sin(sk2) * w2 + sin(sk3) * w3;
  diffuseColor.rgb *= 1.0 + 0.03 * wr * amp * crest;
  crestW = smoothstep(0.35, 0.95, crest) * wr * amp;
}
// Stones, chips, crumbs and grains as real relief (src/render/groundTile.ts). They gather in
// lags with clean sand between, and lie thin on the bare stones.
float wT = clamp(1.5 - fp * 9.0, 0.0, 1.0);
if (wT > 0.0) {
  float lag = lnoised(vWorldP.xz * 0.13 + 27.0).x * 0.55 + lnoised(vWorldP.xz * 0.47 + 5.0).x * 0.45;
  lag = smoothstep(0.22, 0.72, lag) * (1.0 - 0.6 * veil) * (1.0 - 0.9 * crestW);
#if PAVE > 0
  lag = mix(lag, 0.0, smoothstep(0.3, 0.9, stone));
#endif
  float tl = groundTile(vWorldP.xz, lag, fp, uSunShadow.xy, max(uSunShadow.z, 0.2));
  // (Laid on from above: on a steep face the stones would be drawn out into streaks.)
  float thin = wT * (1.0 - smoothstep(0.1, 0.6, cliff)) * smoothstep(0.66, 0.84, normalize(vNormalW).y);
#if PAVE > 0
  thin *= 1.0 - 0.75 * stone;
#endif
  microLit = min(microLit, mix(1.0, tl, thin));
  grad += gTile.xy * thin;
  float rel = gTile.w * 2.0;
  // Dark ones are cool grey basalt, pale ones dusty tan.
  vec3 hue = rel < 1.0 ? mix(vec3(0.80, 1.02, 1.28), vec3(1.0), smoothstep(0.55, 0.95, rel)) : mix(vec3(1.0), vec3(1.0, 1.06, 1.12), smoothstep(1.1, 1.5, rel));
  // Hollows between the stones see less of the sky.
  float ao = 0.84 + 0.16 * smoothstep(0.002, 0.009, gTile.z);
  diffuseColor.rgb *= mix(vec3(1.0), rel * hue * ao, thin);
}
#else
// Lunar regolith: a nearly neutral, faintly warm grey (reflectance rises slowly toward the red).
// Calibrated on Apollo 15 Hasselblad frames (docs/REALISM.md): ground/massif brightness ratio ≈ 1 : 1.6.
vec3 regolith = vec3(1.0, 0.985, 0.965) * 1.5;
// The NAC orthophoto carries the shading of hummocks and small craters below the
// 2 m DTM (it was taken with the Sun ~50° from zenith). On the ground those read as
// shadows with nothing casting them. Variation at 1–25 m is compressed out of the
// albedo; the relief itself comes from the craterlets below, lit by the game's Sun.
{
  float aLow = textureLod(uOrtho, mapUv, 4.0).r;
  ortho = aLow * (1.0 + (ortho / max(aLow, 0.01) - 1.0) * 0.3);
}
// Albedo variation is relative (±~18 %), not added: in dark areas an additive term
// dominated the photo and drew the noise lattice.
float alb = clamp(ortho * 0.9 * (1.0 + albedoVar * 1.2), 0.005, 1.0);
// Soft shoulder above ~1.35× the local mean: the brightest photo patches (fresh ejecta,
// the LM's blast zone) are only 10–40 % brighter in true albedo than the mature soil.
float aMean = textureLod(uOrtho, mapUv, 7.0).r * 0.9;
float aRel = alb / max(aMean, 0.01);
alb = aMean * (aRel < 1.35 ? aRel : 1.35 + (aRel - 1.35) * 0.35);
diffuseColor.rgb = regolith * alb * slopeAlb;
// Shorty's orange soil (74220): volcanic glass beads, a band a metre or two wide and some
// metres long on the rim where Schmitt trenched it - ragged edges, brightest in its core.
if (uOrange.w > 0.0) {
  vec2 od = vWorldP.xz - uOrange.xy;
  vec2 oa = vec2(cos(uOrange.z), sin(uOrange.z));
  vec2 ol = vec2(dot(od, oa), dot(od, vec2(-oa.y, oa.x)));
  float wob = (lnoised(vWorldP.xz * 0.9 + 3.1).x - 0.5) * 1.6 + (lnoised(vWorldP.xz * 4.0 + 7.7).x - 0.5) * 0.5;
  float band = 1.0 - smoothstep(0.45, 0.6, abs(ol.y + wob * 0.25) / (0.8 + 0.6 * lnoised(vec2(ol.x * 0.4, 1.7)).x));
  band *= 1.0 - smoothstep(2.0, 2.8, abs(ol.x + wob * 0.5));
  // Muted orange-brown (as in AS17-137-20990), at the grey soil's brightness.
  float lum0 = dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11));
  vec3 orangeSoil = vec3(1.45, 0.86, 0.48) * lum0 * (0.85 + 0.3 * lnoised(vWorldP.xz * 9.0).x);
  diffuseColor.rgb = mix(diffuseColor.rgb, orangeSoil, band * 0.9);
}
// Fresh craters from impacts during play: bright, immature ejecta out to ~3 radii,
// broken into rays; the bowl floor bright too (fresh material is ~1.5-2x brighter).
for (int k = 0; k < 12; k++) {
  vec3 fc = uFresh[k];
  vec2 dv = vWorldP.xz - fc.xy;
  float q = length(dv) / max(fc.z, 0.1);
  if (q > 4.0) continue;
  float ang = atan(dv.y, dv.x);
  float rays = 0.55 + 0.45 * pow(abs(sin(ang * 7.0 + fc.x) * sin(ang * 3.0 + fc.y)), 0.5);
  float halo = q < 1.0 ? 0.8 : exp(-(q - 1.0) * 1.3) * rays;
  diffuseColor.rgb *= 1.0 + 0.9 * halo;
}
// Sun geometry for sub-pixel cast shadows.
vec2 s2 = uSunShadow.xy;
float cotEl = uSunShadow.z;
microLit = 1.0;
// Cast shadows inside craterlets (9 cells × 5 march steps): 2 m field from Medium up,
// the 0.7 m field on Ultra.
#if GROUND > 0 && CRATER_SHADOWS > 0
// Shadows only near: farther the relief shading alone reads.
float wc0s = wc0 * (1.0 - smoothstep(0.12, 0.3, fp));
if (wc0s > 0.0) microLit = min(microLit, mix(1.0, craterShadow(vWorldP.xz + 31.0, 7.0, 53.0, s2, 1.0 / cotEl), wc0s));
if (wc1 > 0.0) microLit = min(microLit, mix(1.0, craterShadow(vWorldP.xz, 2.2, 11.0, s2, 1.0 / cotEl), wc1));
#endif
#if GROUND > 2
if (wc2 > 0.0) microLit = min(microLit, mix(1.0, craterShadow(vWorldP.xz, 0.7, 29.0, s2, 1.0 / cotEl), wc2));
#endif
// Rock fragments and clods: more on bright (fresh, blocky) ejecta, as on every Apollo
// surface photograph; brighter than the soil, with hard shadows down-Sun.
float fresh = smoothstep(0.9, 1.6, ortho / max(textureLod(uOrtho, mapUv, 6.0).r, 0.02));
// Fresh small craters: immature, brighter ejecta strewn with blocks.
diffuseColor.rgb *= 1.0 + 0.45 * ejecta;
fresh = max(fresh, ejecta);
float wl1 = clamp(1.6 - fp * 2.2, 0.0, 1.0);
float wl2 = clamp(1.6 - fp * 7.0, 0.0, 1.0);
float clastMask = 0.0, clastTone = 1.0, tn;
if (wl1 > 0.0) {
  vec4 cl = clastField(vWorldP.xz, 0.55, 61.0, mix(0.07, 0.3, fresh), s2, cotEl, fp, tn);
  grad += cl.xy * wl1;
  clastMask = cl.z * wl1;
  clastTone = tn;
  microLit = min(microLit, mix(1.0, cl.w, wl1));
}
#if GROUND < 2
wl2 = 0.0; // fine gravel only on High and Ultra
#endif
if (wl2 > 0.0) {
  vec4 cg = clastField(vWorldP.xz, 0.14, 83.0, mix(0.22, 0.45, fresh), s2, cotEl, fp, tn);
  grad += cg.xy * wl2 * 0.8;
  if (cg.z * wl2 > clastMask) { clastMask = cg.z * wl2 * 0.9; clastTone = tn; }
  microLit = min(microLit, mix(1.0, cg.w, wl2 * 0.9));
}
#if GROUND > 1
// Close up (a pixel under ~5 mm) the soil is no smooth powder: a crumbly mat of
// centimetre clods (agglutinates, soil aggregates), granules and chips, each with a
// tiny shadow in the low Sun - as in the Apollo close-up stereo frames (AS11-45-6699,
// AS12-57-8448) and around every bootprint.
// (Ultra out to ~15 m; High only to ~8 m - the decimetre clods cost a few ms a frame.)
#if GROUND > 2
float wl3 = 1.0 - smoothstep(0.03, 0.06, fp);
#else
float wl3 = 1.0 - smoothstep(0.016, 0.032, fp);
#endif
if (wl3 > 0.0) {
  // Clods and chips, 3-15 mm, close to the soil's own tone.
  float wl3c = 1.0 - smoothstep(0.002, 0.009, fp);
  vec4 cc = clastField(vWorldP.xz + 3.7, 0.05, 97.0, 0.5, s2, cotEl, fp, tn);
  grad += cc.xy * wl3c * 0.6;
  if (cc.z * wl3c > clastMask) { clastMask = cc.z * wl3c * 0.8; clastTone = mix(1.0, tn, 0.3) / 1.15; }
  microLit = min(microLit, mix(1.0, cc.w, wl3c * 0.85));
  // Crumbly relief between them, 3.5 cm to 2 mm clods, each with its shadow.
  vec4 cr = crumb(vWorldP.xz, fp, s2, cotEl);
  grad += cr.yz;
  float litC = cr.w;
  // Powder between the clods: millimetre roughness (rotated value noise, Nyquist-faded).
  float wpw = 1.0 - smoothstep(0.0015, 0.004, fp);
  if (wpw > 0.0) {
    mat2 Rp = mat2(0.28, 0.96, -0.96, 0.28);
    vec3 pw = lnoised(Rp * vWorldP.xz * 160.0 + 3.0);
    grad += (pw.yz * Rp) * 160.0 * 0.0007 * wpw;
  }
  microLit = min(microLit, mix(1.0, litC, wl3 * 0.8));
  // Hollows between the lumps a little darker (shadowed multiple scattering).
  diffuseColor.rgb *= 1.0 + (min(cr.x * 120.0, 0.6) - 0.1) * 0.25 * wl3;
  // Millimetre grains: a stipple only where a pixel is under ~1.5 mm.
  float wg = clamp(1.5 - fp * 700.0, 0.0, 1.0);
  if (wg > 0.0) diffuseColor.rgb *= 1.0 + (smoothstep(0.6, 0.8, lnoised(mat2(0.6, 0.8, -0.8, 0.6) * vWorldP.xz * 380.0 + 9.0).x) * 0.3 - 0.06) * wg;
}
#endif
diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * clastTone * 1.15, clastMask);
// Granular speckle of the soil itself (cm-sized aggregates).
float wsp = clamp(1.5 - fp * 25.0, 0.0, 1.0);
if (wsp > 0.0) {
  vec3 gn = lnoised(vWorldP.xz * 38.0);
  grad += gn.yz * 0.012 * wsp;
  diffuseColor.rgb *= 1.0 + (lnoised(mat2(0.8, 0.6, -0.6, 0.8) * vWorldP.xz * 70.0).x - 0.5) * 0.16 * wsp;
}
#endif
// Baked far-field cast shadow of the DTM; faded out where the real-time shadow map is valid.
vec2 baked2 = texBicubic(uBaked, mapUv).rg;
float baked = mix(baked2.r, baked2.g, uShadowMix);
// Near the rover only large-scale DTM shadows come from the bake (soft, 2 m);
// fine shadows come from the real-time map.
float rtW = 1.0 - smoothstep(uRtRange * 0.5, uRtRange * 0.8, length(vWorldP.xz - uRover));
// The mask already carries the physical penumbra of the solar disc.
float bakedSun = smoothstep(0.02, 0.98, baked);
rtW *= 0.0; // the same mask everywhere: no edge where the real-time shadow map ends
if (wIn < 1.0) {
  vec2 far2 = texture2D(uFarShadow, (vWorldP.xz + uFarHalf) / (2.0 * uFarHalf)).rg;
  float farS = smoothstep(0.02, 0.98, mix(far2.r, far2.g, uShadowMix));
  bakedSun = mix(farS, bakedSun, wIn);
}
bakedSun *= microLit;`,
        )
        .replace(
          '#include <normal_fragment_begin>',
          `#include <normal_fragment_begin>
// Far away the mesh is coarse: take the surface orientation from the 2 m DTM normal map.
vec2 sl = (texBicubic(uDtmN, mapUv).rg - 0.5) * 2.0;
sl = sign(sl) * sl * sl * 5.0;
// Mirrored tiles outside the DTM window flip the slope sign.
sl *= 1.0 - 2.0 * mod(floor(mapUv), 2.0);
vec3 nDtm = normalize(vec3(-sl.x, 1.0, -sl.y));
float farW = smoothstep(uNearN * 0.5, uNearN, length(vWorldP.xz - cameraPosition.xz));
vec3 nBase = normalize(mix(normalize(vNormalW), nDtm, farW * wIn));
// Near the rover on Mars: relief shading from the 1 m HiRISE DTM (the mesh is 2 m).
if (gDetW > 0.0) nBase = normalize(mix(nBase, normalize(vec3(-gDetSlope.x, 1.0, -gDetSlope.y)), gDetW * 0.85));
vec3 nW = normalize(nBase - vec3(grad.x, 0.0, grad.y));
normal = normalize((viewMatrix * vec4(nW, 0.0)).xyz);`,
        )
        .replace(
          '#include <lights_fragment_begin>',
          THREE.ShaderChunk.lights_fragment_begin.replace(
            'getDirectionalLightInfo( directionalLight, directLight );',
            'getDirectionalLightInfo( directionalLight, directLight );\n\t\tdirectLight.color *= bakedSun;',
          ),
        );
    });

    this.setupVariant(this.material, this.q);
    this.wantVariant = this.variantKey(this.q);
    this.variants.set(this.wantVariant, this.material);
    this.compiled.add(this.wantVariant);
    const nWorkers = Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 2) - 1));
    for (let i = 0; i < nWorkers; i++) {
      const w = new Worker(new URL('./terrainWorker.ts', import.meta.url), { type: 'module' });
      w.postMessage({ type: 'init', meta, heights: terrain.heights, far: terrain.far, material: terrain.material, pave: terrain.pave, dtmW: terrain.dtmW });
      w.onmessage = (e: MessageEvent<BuildResult>) => this.onBuilt(i, e.data);
      this.workers.push(w);
      this.busy.push(0);
    }
  }


  /** 2 m slope map of the DTM (RG8: dh/dx, dh/dz) for per-pixel normals at distance. */
  private buildNormalTexture(t: TerrainData): THREE.DataTexture {
    const w = t.w, h = t.h, px = t.meta.pixelSize;
    const data = new Uint8Array(w * h * 2);
    const H = t.heights, k = t.hScale;
    // Square-root encoding: fine steps near zero slope, where nearly all the ground
    // is (linear 8-bit steps of 0.02 drew contour-like banding at low Sun).
    const enc = (v: number) => Math.sign(v) * Math.sqrt(Math.min(Math.abs(v) / 5, 1));
    // The encoded byte depends only on the integer height difference and the span
    // (1 pixel at the edges, 2 inside): tabulate it instead of 2 sqrt per pixel.
    const OFF = 65535;
    const lut = (span: number): Uint8Array => {
      const tab = new Uint8Array(2 * OFF + 1);
      for (let d = -OFF; d <= OFF; d++) tab[d + OFF] = Math.max(0, Math.min(255, Math.round((enc((d * k) / (span * px)) * 0.5 + 0.5) * 255)));
      return tab;
    };
    const inner = lut(2), edge = lut(1);
    for (let j = 0; j < h; j++) {
      const j0 = Math.max(0, j - 1), j1 = Math.min(h - 1, j + 1);
      const tz = j1 - j0 === 2 ? inner : edge;
      for (let i = 0; i < w; i++) {
        const i0 = Math.max(0, i - 1), i1 = Math.min(w - 1, i + 1);
        const o = (j * w + i) * 2;
        data[o] = (i1 - i0 === 2 ? inner : edge)[H[j * w + i1] - H[j * w + i0] + OFF];
        data[o + 1] = tz[H[j1 * w + i] - H[j0 * w + i] + OFF];
      }
    }
    const tex = new THREE.DataTexture(data, w, h, THREE.RGFormat, THREE.UnsignedByteType);
    tex.wrapS = tex.wrapT = THREE.MirroredRepeatWrapping;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    tex.needsUpdate = true;
    return tex;
  }

  /** Where the hardware of Mars 2020 came down, for the marks on the ground. */
  setLandingMarks(meta: TerrainData['meta']): void {
    const { backshell: b, crane: c } = meta.sites ?? {}, L = meta.landing, m = this.uniforms.uMarks.value;
    if (b) m[0].set(b.x, b.z, 17, 1);
    if (c) {
      m[1].set(c.x, c.z, 95, 2);
      this.uniforms.uMarkDir.value.set(c.x - L.x, c.z - L.z).normalize();
    }
    m[2].set(L.x, L.z, 11, 3);
  }

  /** How far the landing engines have combed the sand under them, 0..1 (at rest 1). */
  setJetMark(k: number, x?: number, z?: number): void {
    const m = this.uniforms.uMarks.value[2];
    if (m.w === 0) return;
    m.w = 2.5 + 0.5 * k;
    if (x !== undefined && z !== undefined) m.set(x, z, m.z, m.w);
  }

  /** The high-resolution centre orthophoto (loaded after the title screen is up). */
  setOrthoHi(tex: THREE.Texture): void {
    const h = this.orthoHiRect;
    if (!h) return;
    tex.flipY = false;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;
    this.uniforms.uOrthoHi.value = tex;
    this.uniforms.uHi.value.set(h.x - h.size / 2, h.z - h.size / 2, h.size, 1);
  }

  /** Terrain cast-shadow masks recomputed for the current Sun (ShadowBaker). */
  setShadowMaps(near: THREE.Texture, far: THREE.Texture | null): void {
    this.uniforms.uBaked.value = near;
    if (far) this.uniforms.uFarShadow.value = far;
  }

  /** A new crater: tell the workers and rebuild the chunks it touches. */
  addCrater(x: number, z: number, r: number): void {
    for (const w of this.workers) w.postMessage({ type: 'crater', x, z, r });
    const reach = r * 3 + 2;
    for (const c of this.chunks.values()) {
      const cx = c.ix * CHUNK, cz = c.iz * CHUNK;
      if (Math.abs(x - cx) < CHUNK / 2 + reach && Math.abs(z - cz) < CHUNK / 2 + reach) c.level = -1;
    }
    // Bright immature ejecta around fresh craters (up to 12, newest last).
    const f = this.uniforms.uFresh.value;
    f.copyWithin(0, 3);
    f.set([x, z, r], f.length - 3);
  }

  /** Attach the streamed full-resolution photo tiles. */
  setDetail(tex: THREE.Texture, rect: THREE.Vector4, slots: Float32Array, res: number, slopes = false, fade?: Float32Array): void {
    const u = this.uniforms;
    if (fade) u.uDetFade.value = fade;
    u.uDetSlopes.value = slopes ? 1 : 0;
    u.uDet.value = tex;
    u.uDetRect.value = rect;
    u.uDetSlots.value = slots;
    u.uDetRes.value = res;
  }

  /** Sun direction (world, unit) for the sub-pixel cast shadows. */
  setSun(dir: THREE.Vector3): void {
    this.uniforms.uSun.value.copy(dir);
    const h = Math.hypot(dir.x, dir.z) || 1e-6;
    this.uniforms.uSunShadow.value.set(dir.x / h, dir.z / h, Math.min(30, h / Math.max(dir.y, 0.02)));
  }

  /** keepShader: change the ground shader later, at the next updateShader(). */
  setQuality(q: QualitySettings, keepShader = false): void {
    this.q = q;
    this.uniforms.uRtRange.value = q.shadowRange;
    this.uniforms.uLodD.value.set(...(q.lodDistances as [number, number, number, number]));
    for (const c of this.chunks.values()) c.level = -1; // force rebuild at new LOD
    if (!keepShader) this.updateShader();
  }

  /**
   * Switch to the ground shader of the current quality. It is large: a new variant compiles
   * in the background (no freeze where the driver can) while the ground is still drawn with
   * the old one. Variants already built are kept and reused.
   */
  updateShader(): void {
    const q = this.q;
    const key = this.variantKey(q);
    if (key === this.wantVariant) return;
    this.wantVariant = key;
    const old = this.variants.get(key);
    if (old) {
      if (this.compiled.has(key)) this.useVariant(key);
      return;
    }
    const m = this.material.clone();
    m.onBeforeCompile = this.material.onBeforeCompile;
    this.setupVariant(m, q);
    this.variants.set(key, m);
    this.variantReady = this.compile(m).then(() => {
      this.compiled.add(key);
      if (this.wantVariant === key) this.useVariant(key);
    });
  }

  /** Variants whose program is ready, and the one the current quality asks for. */
  private compiled = new Set<string>();
  private wantVariant = '';
  /** Resolves when the ground shader of the last chosen quality is in use. */
  variantReady: Promise<void> = Promise.resolve();

  /** (Mars has no craterlet fields: levels 1-3 are the same shader there.) */
  private variantKey(q: QualitySettings): string {
    return this.mars ? `${Math.min(q.ground, 1)}-0` : `${q.ground}-${q.craterShadows ? 1 : 0}`;
  }

  private setupVariant(m: THREE.MeshLambertMaterial, q: QualitySettings): void {
    const key = this.variantKey(q);
    const [ground, cs] = key.split('-').map(Number);
    m.defines = { ...(m.defines ?? {}), GROUND: ground, CRATER_SHADOWS: cs };
    m.customProgramCacheKey = () => `lunar-terrain-${key}`;
    m.needsUpdate = true;
  }

  private useVariant(key: string): void {
    const m = this.variants.get(key)!;
    if (m === this.material) return;
    this.material = m;
    for (const c of this.chunks.values()) if (c.mesh) c.mesh.material = m;
  }

  private levelFor(ix: number, iz: number, cam: THREE.Vector3): number {
    const x0 = ix * CHUNK - CHUNK / 2, z0 = iz * CHUNK - CHUNK / 2;
    const dx = Math.max(x0 - cam.x, 0, cam.x - (x0 + CHUNK));
    const dz = Math.max(z0 - cam.z, 0, cam.z - (z0 + CHUNK));
    const d = Math.hypot(dx, dz);
    const t = this.q.lodDistances;
    let l = 0;
    while (l < t.length && d > t[l]) l++;
    return l;
  }

  /** Is the full-detail ground ready under the given point? */
  readyAt(x: number, z: number): boolean {
    const ix = Math.round(x / CHUNK), iz = Math.round(z / CHUNK);
    const c = this.chunks.get(`${ix},${iz}`);
    return !!c && c.mesh !== null;
  }

  pendingCount(): number {
    return this.jobs.size;
  }

  update(cam: THREE.Vector3, rover: THREE.Vector3): void {
    this.uniforms.uRover.value.set(rover.x, rover.z);
    const R = this.q.drawDistance;
    const i0 = Math.floor((cam.x - R) / CHUNK + 0.5), i1 = Math.ceil((cam.x + R) / CHUNK - 0.5);
    const j0 = Math.floor((cam.z - R) / CHUNK + 0.5), j1 = Math.ceil((cam.z + R) / CHUNK - 0.5);
    const want: { c: Chunk; level: number; d: number }[] = [];
    const seen = new Set<string>();
    for (let iz = j0; iz <= j1; iz++) {
      for (let ix = i0; ix <= i1; ix++) {
        const d = Math.hypot(ix * CHUNK - cam.x, iz * CHUNK - cam.z);
        if (d > R + CHUNK * 0.71) continue;
        const key = `${ix},${iz}`;
        seen.add(key);
        let c = this.chunks.get(key);
        if (!c) {
          c = { key, ix, iz, level: -1, pending: -1, mesh: null };
          this.chunks.set(key, c);
        }
        const level = this.levelFor(ix, iz, cam);
        if (c.level !== level && c.pending !== level) want.push({ c, level, d });
      }
    }
    for (const [key, c] of this.chunks) {
      if (!seen.has(key)) this.dispose(c);
    }
    want.sort((a, b) => a.d - b.d);
    for (const w of want) {
      const wi = this.freeWorker();
      if (wi < 0) break;
      this.request(w.c, w.level, wi);
    }
  }

  private freeWorker(): number {
    let best = -1;
    for (let i = 0; i < this.workers.length; i++) {
      if (this.busy[i] < 2 && (best < 0 || this.busy[i] < this.busy[best])) best = i;
    }
    return best;
  }

  private request(c: Chunk, level: number, wi: number): void {
    const id = this.nextId++;
    const segs = this.q.lodSegments[Math.min(level, this.q.lodSegments.length - 1)];
    c.pending = level;
    this.jobs.set(id, { chunk: c, level, worker: wi });
    this.busy[wi]++;
    this.workers[wi].postMessage({
      type: 'build', id, cx: c.ix * CHUNK, cz: c.iz * CHUNK, size: CHUNK, segs,
      skirt: 2 + (CHUNK / segs) * 1.5,
      level, morph: level < this.q.lodSegments.length - 1 && level < this.q.lodDistances.length,
    });
  }

  private onBuilt(wi: number, r: BuildResult): void {
    this.busy[wi]--;
    const job = this.jobs.get(r.id);
    this.jobs.delete(r.id);
    if (!job) return;
    const c = job.chunk;
    if (this.chunks.get(c.key) !== c) return; // disposed meanwhile
    if (c.pending === job.level) c.pending = -1;
    const n = this.q.lodSegments[Math.min(job.level, this.q.lodSegments.length - 1)];
    if ((n + 1) * (n + 1) + 4 * n !== r.positions.length / 3) return; // quality changed meanwhile
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(r.positions, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(r.normals, 3, true));
    g.setAttribute('aMorph', new THREE.BufferAttribute(r.morph, 2));
    g.setIndex(chunkIndex(n));
    const half = CHUNK / 2;
    g.boundingBox = new THREE.Box3(new THREE.Vector3(-half, r.minY, -half), new THREE.Vector3(half, r.maxY, half));
    g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
    if (c.mesh) {
      c.mesh.geometry.dispose();
      c.mesh.geometry = g;
    } else {
      const m = new THREE.Mesh(g, this.material);
      m.position.set(c.ix * CHUNK, 0, c.iz * CHUNK);
      m.receiveShadow = true;
      m.matrixAutoUpdate = false;
      m.updateMatrix();
      c.mesh = m;
      this.group.add(m);
    }
    c.level = job.level;
    // Terrain shadows come from the GPU mask (2 m) and the shader's micro-shadows; the
    // real-time map holds only the rover, rocks and hardware, so its square edge never shows.
    c.mesh!.castShadow = false;
  }

  private dispose(c: Chunk): void {
    if (c.mesh) {
      this.group.remove(c.mesh);
      c.mesh.geometry.dispose();
    }
    this.chunks.delete(c.key);
  }
}
