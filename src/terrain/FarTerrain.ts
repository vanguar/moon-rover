import * as THREE from 'three';
import { shadowMix } from '../render/ShadowBaker';
import { makeLunar, NOISE_GLSL } from '../render/lunar';
import { MARS_SOIL_GLSL } from '../render/marsSoil';
import type { PanoramaSpec } from '../world';
import type { TerrainData } from './TerrainData';

/** Ring of the hills beyond the DTM: segments, radius (m; past the DTM's farthest corner). */
const RING = 256, RING_R = 26000;

/**
 * The real landscape beyond the near-terrain chunks: SLDEM2015 (LOLA + Kaguya)
 * heights on a 112 m grid over 56 × 56 km — Hadley Delta, Mons Hadley, the
 * Apennine front. One static mesh; fragments inside the near-chunk radius are
 * discarded. Lunar curvature is applied in the shared lunar vertex code.
 */
export class FarTerrain {
  readonly mesh: THREE.Mesh;
  /** Photo strip of the horizon (tools/prepare_pano.py) and the point it was taken from. */
  private pano = { uPano: { value: null as THREE.Texture | null }, uPanoAt: { value: new THREE.Vector3() }, uPanoOn: { value: 0 } };
  private uniforms = { uNearR: { value: 3000 }, uFarShadow: { value: null as THREE.Texture | null }, uFarK: { value: 1 } };

  constructor(terrain: TerrainData, farShadow: THREE.Texture | undefined, mobile: boolean, farAlbedo?: THREE.Texture, ortho?: THREE.Texture, panorama?: PanoramaSpec) {
    const R = terrain.meta.body === 'mars' ? 3389500 : 1737400;
    const [EL0, EL1] = panorama?.el ?? [0, 1], ring = !!panorama?.ring;
    const f = terrain.far!;
    // Grid lines: every sample of the data. On phones only round the middle (the hills on
    // the player's horizon), then ever sparser outward - a uniformly halved grid made the
    // near skyline a broken line that shifted with every metre driven.
    const lines: number[] = [];
    const mid = (f.n - 1) / 2, core = 6000 / f.spacing;
    for (let g = 0; g < mid; g += mobile && g > core ? Math.min(5, 1 + Math.floor((g - core) / 12)) : 1) lines.push(g);
    const ticks = [...lines.slice(1).map((g) => mid - g).reverse(), ...lines.map((g) => mid + g)];
    ticks.unshift(0);
    ticks.push(f.n - 1);
    const n = ticks.length;
    // Where a horizon photo exists: a ring beyond the DTM that carries the hills it does not cover.
    const lm = terrain.meta.landing, at = this.pano.uPanoAt.value, total = n * n + (ring ? (RING + 1) * 2 : 0);
    if (panorama) {
      const [x, z] = panorama.at ?? [lm.x, lm.z];
      at.set(x, terrain.height(x, z) + panorama.mast, z);
    }
    const pos = new Float32Array(total * 3);
    const nor = new Float32Array(total * 3);
    const uv = new Float32Array(total * 2);
    const half = (f.n - 1) * f.spacing / 2;
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const k = j * n + i;
        const x = -half + ticks[i] * f.spacing, z = -half + ticks[j] * f.spacing;
        pos[k * 3] = x;
        pos[k * 3 + 1] = terrain.farHeight(x, z);
        pos[k * 3 + 2] = z;
        const hx = terrain.farHeight(x + f.spacing, z) - terrain.farHeight(x - f.spacing, z);
        const hz = terrain.farHeight(x, z + f.spacing) - terrain.farHeight(x, z - f.spacing);
        const l = Math.hypot(hx, 2 * f.spacing, hz);
        nor[k * 3] = -hx / l;
        nor[k * 3 + 1] = (2 * f.spacing) / l;
        nor[k * 3 + 2] = -hz / l;
        uv[k * 2] = ticks[i] / (f.n - 1);
        uv[k * 2 + 1] = ticks[j] / (f.n - 1);
      }
    }
    const idx = new Uint32Array((n - 1) * (n - 1) * 6 + (ring ? RING * 6 : 0));
    let o = 0;
    for (let j = 0; j < n - 1; j++) {
      for (let i = 0; i < n - 1; i++) {
        const a = j * n + i, b = a + n, c = a + 1, d = b + 1;
        idx[o++] = a; idx[o++] = b; idx[o++] = c;
        idx[o++] = c; idx[o++] = b; idx[o++] = d;
      }
    }
    for (let i = 0; ring && i <= RING; i++) {
      const a = (i / RING) * Math.PI * 2, sx = Math.sin(a), sz = -Math.cos(a), v = n * n + i * 2;
      const x = at.x + sx * RING_R, z = at.z + sz * RING_R;
      for (let j = 0; j < 2; j++) {
        // (Lifted by the planet's curvature, which the vertex shader takes off again.)
        pos.set([x, at.y + RING_R * Math.tan((j ? EL0 : EL1) * Math.PI / 180) + (RING_R * RING_R) / (2 * R), z], (v + j) * 3);
        // A slope of ~25 degrees facing the middle of the crater.
        nor.set([-sx * 0.42, 0.907, -sz * 0.42], (v + j) * 3);
        uv.set([THREE.MathUtils.clamp(0.5 + x / (2 * half), 0, 1), THREE.MathUtils.clamp(0.5 + z / (2 * half), 0, 1)], (v + j) * 2);
      }
      if (i === RING) break;
      idx.set([v, v + 1, v + 2, v + 2, v + 1, v + 3], o);
      o += 6;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.computeBoundingSphere();

    if (farShadow) {
      farShadow.flipY = false;
      farShadow.wrapS = farShadow.wrapT = THREE.ClampToEdgeWrapping;
      farShadow.needsUpdate = true;
    }
    const u = this.uniforms;
    const mars = terrain.meta.body === 'mars';
    if (farAlbedo) {
      farAlbedo.flipY = false;
      farAlbedo.colorSpace = THREE.SRGBColorSpace;
      farAlbedo.wrapS = farAlbedo.wrapT = THREE.ClampToEdgeWrapping;
      farAlbedo.needsUpdate = true;
    }
    const mat = makeLunar(new THREE.MeshLambertMaterial({ color: mars ? 0xffffff : 0x989690, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 4 }), 'far', (shader) => {
      u.uFarShadow.value = u.uFarShadow.value ?? farShadow ?? null;
      Object.assign(shader.uniforms, this.pano, {
        uFarShadow: u.uFarShadow, uShadowMix: shadowMix, uNearR: u.uNearR, uHasShadow: { value: farShadow ? 1 : 0 }, uFarAlb: { value: farAlbedo ?? null },
        uOrtho: { value: ortho ?? null }, uMapSize: { value: new THREE.Vector2(terrain.meta.sizeX, terrain.meta.sizeZ) }, uFarK: u.uFarK,
      });
      shader.defines = { ...(shader.defines ?? {}), FAR_ALB: farAlbedo ? 1 : 0, ORTHO: ortho && !mars ? 1 : 0, PANO: ring ? 1 : panorama ? 2 : 0, FAR_DUST: mars && ortho && !farAlbedo ? 1 : 0 };
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWP;\nvarying vec2 vFarUv;\nvarying vec3 vWN;')
        .replace('#include <uv_vertex>', '#include <uv_vertex>\nvFarUv = uv;')
        .replace('#include <fog_vertex>', '#include <fog_vertex>\nvWP = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvWN = normalize(mat3(modelMatrix) * objectNormal);');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
varying vec3 vWP;
varying vec2 vFarUv;
varying vec3 vWN;
uniform sampler2D uFarShadow;
uniform float uShadowMix;
uniform sampler2D uFarAlb;
uniform float uFarK;
uniform float uHasShadow;
uniform float uNearR;
uniform sampler2D uOrtho;
uniform vec2 uMapSize;
#if PANO > 0
uniform sampler2D uPano;
uniform vec3 uPanoAt;
uniform float uPanoOn;
// The photo seen from its own point of view, laid onto the real relief: rgb = factor on the
// albedo; a = weight, or (on the ring) cover. Driving past, each slope keeps its picture.
vec4 panorama(vec3 p, bool onRing) {
  vec3 d = p - uPanoAt;
  float r = length(d.xz);
  float el = degrees(atan(d.y - r * r / ${(2 * R).toFixed(1)}, r));
  // (Two branches of the angle: the one without a jump here gives clean mip levels.)
  float az = atan(d.x, -d.z) / 6.2831853, az2 = fract(az);
  vec2 uv = vec2(fwidth(az) <= fwidth(az2) ? az : az2, (${EL1.toFixed(1)} - el) / ${(EL1 - EL0).toFixed(1)});
  vec4 t = texture2D(uPano, uv);
#if PANO == 2
  // Brightness and weight (soft at the frame's edges, at people and machines cut out of it).
  float cover = t.b;
  t.rgb = vec3(t.r);
#endif
  t.rgb *= 255.0 / 128.0;
  if (onRing) return vec4(t.rgb, smoothstep(0.6, 0.9, t.a));
  // Is this the surface the camera saw there, or one hidden behind a nearer ridge?
  float seen = 1000.0 * exp((textureLod(uPano, uv, 0.0).a * 255.0 - 1.0) / 127.0 * ${Math.log(panorama?.far ?? 25).toFixed(4)});
  float w = t.a > 0.004 && t.a < 0.52 ? 1.0 - smoothstep(0.08, 0.22, abs(log(r / seen))) : 0.0;
  // Seen from far aside the picture would be drawn out into streaks: it fades there.
  w *= smoothstep(0.55, 0.85, dot(normalize(p.xz - cameraPosition.xz), d.xz / r));
#if PANO == 2
  w *= cover;
#endif
  return vec4(t.rgb, w * smoothstep(0.0, 0.03, uv.y) * smoothstep(1.0, 0.97, uv.y));
}
#endif
${NOISE_GLSL}
${MARS_SOIL_GLSL}
// Exact integer cell hash (no float-hash stripes).
vec3 fh3(vec2 c) {
  uvec2 v = uvec2(ivec2(floor(c)) + 1048576) * uvec2(1664525u, 1013904223u);
  v.x += v.y * 1664525u; v.y += v.x * 1013904223u; v ^= v >> 16u; v.x += v.y * 1664525u; v.y += v.x * 1013904223u; v ^= v >> 16u;
  uint z = v.x * 747796405u + v.y;
  z ^= z >> 13u;
  return vec3(vec2(v), float(z)) * (1.0 / 4294967295.0);
}
// Old, subdued craters on the massif slopes (a few per cell, sizes ~0.15-0.45 cell):
// gradient of a soft bowl with a low rim. Faded below ~2 px per crater.
vec2 farCraters(vec2 p, float cell, float px, float keep) {
  vec2 c = floor(p / cell), g = vec2(0.0);
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 id = c + vec2(float(i), float(j));
    vec3 h = fh3(id + 37.0);
    if (h.z > keep) continue;
    vec2 ctr = (id + 0.15 + 0.7 * h.xy) * cell;
    float R = cell * (0.12 + 0.33 * fract(h.x * 7.31 + h.z));
    vec2 d = p - ctr;
    // Not perfect circles: the rim wanders (slumped walls), a little elongated.
    float ang = atan(d.y, d.x);
    float r = length(d * vec2(1.0, 1.0 + 0.25 * h.y)) / R * (1.0 + 0.12 * sin(ang * 3.0 + h.x * 6.28) + 0.06 * sin(ang * 5.0 + h.z * 9.0));
    if (r > 1.6) continue;
    // Profile: bowl to the rim (r = 1), rim falling off outside; slopes soft (degraded).
    // Soft bowl, no sharp rim: old craters smoothed by billions of years of impacts.
    float dh = r < 1.0 ? 0.5 * sin(r * 3.14159) : -0.18 * exp(-(r - 1.0) * 3.0);
    // Wall slopes ~10-25 deg (old, degraded), differing crater to crater.
    g += d / max(length(d), 1e-4) * dh * (0.5 + 0.7 * h.y) * smoothstep(1.6, 1.2, r) * (1.0 - smoothstep(0.25, 0.6, px / R));
  }
  return g;
}`)
        .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
if (length(vWP.xz - cameraPosition.xz) < uNearR) discard;
#if PANO > 0
#if PANO == 1
bool onRing = length(vWP.xz - uPanoAt.xz) > ${(RING_R * 0.97).toFixed(1)};
vec4 pan = panorama(vWP, onRing) * vec4(1.0, 1.0, 1.0, uPanoOn);
// A picture of a horizon holds near the ground only: gone when looking from high up.
if (onRing && pan.a * (1.0 - smoothstep(300.0, 700.0, cameraPosition.y - uPanoAt.y)) < 0.5) discard;
#else
vec4 pan = panorama(vWP, false) * vec4(1.0, 1.0, 1.0, uPanoOn);
#endif
#endif`)
        .replace('#include <map_fragment>', `// Highland vs mare albedo: brighter at altitude (anorthositic massifs), mottled.
vec3 nA = lnoised(vWP.xz * 0.0016);
vec3 nB = lnoised(vWP.xz * 0.011 + 5.0);
float alt = smoothstep(150.0, 1800.0, vWP.y);
#if FAR_ALB > 0
// Mars: CTX 6 m albedo mosaic, tinted like the near terrain.
// (uFarK: the CTX mosaic's brightness matched to the HiRISE photo over their overlap -
// from above, the window's edge showed as a light patch on darker ground.)
float fa = texture2D(uFarAlb, vFarUv).r * uFarK * (0.92 + 0.12 * nB.x);
#if PANO > 0
// (On the ring the mosaic has ended: its edge pixels would run down it as stripes.)
if (onRing) fa = textureLod(uFarAlb, vec2(0.5), 12.0).r * uFarK;
#endif
fa = clamp(fa, 0.015, 1.0);
// Same palette as the near ground (PIA24264-calibrated soil/dust mix): with its own
// orange ramp the far mosaic met the near photo at a visible light-on-dark edge.
float fDust = 0.15 + 0.35 * smoothstep(0.9, 1.15, fa / max(textureLod(uFarAlb, vFarUv, 6.0).r * uFarK, 0.01));
#if PANO > 0
if (onRing) fDust = 0.3;
#endif
diffuseColor.rgb = fa * 0.9 * mix(vec3(0.58, 0.585, 0.575), vec3(1.08, 0.86, 0.69), fDust) * 1.9;
#if PANO > 0
float pxF = length(fwidth(vWP.xz));
float soilW = onRing ? 0.0 : 1.0 - pan.a;
vec3 soilF = pan.rgb * vec3(1.06, 0.98, 0.9);
if (soilW > 0.0) soilF = mix(soilF, marsSoil(vWP.xz, pxF), soilW);
diffuseColor.rgb *= soilF;
#else
diffuseColor.rgb *= marsSoil(vWP.xz, length(fwidth(vWP.xz)));
#endif
#elif ORTHO > 0
// Same albedo as the near terrain (orthophoto inside the 8 km window, its mean outside),
// so the hand-over from the near chunks is seamless. Highland massifs (anorthositic)
// are ~1.5–1.8× brighter than the mare, the steepest slopes a little brighter still
// (fresher, less mature regolith).
vec2 mUv = (vWP.xz + 0.5 * uMapSize) / uMapSize;
vec2 eD = 0.5 * uMapSize - abs(vWP.xz);
float wWin = smoothstep(0.0, 150.0, min(eD.x, eD.y));
float oMean = textureLod(uOrtho, vec2(0.5), 12.0).r;
// Outside the window: continue the albedo at the window's edge (blurred), relaxing over
// ~3 km toward highland regolith, ~1.6× the mare (Hadley Delta, Mons Hadley).
float outD = max(-min(eD.x, eD.y), 0.0);
// (Not the clamped edge texel itself - it smears into stripes across the slope.)
float edgeA = textureLod(uOrtho, clamp(mUv, 0.02, 0.98), 9.0).r;
float farA = mix(edgeA, oMean * 1.6, smoothstep(0.0, 1500.0, outD));
float oA = mix(farA, texture2D(uOrtho, clamp(mUv, 0.0, 1.0)).r, wWin);
float var = (0.9 + 0.14 * nA.x + 0.1 * nB.x) * (1.0 + 0.12 * (1.0 - smoothstep(0.75, 0.95, normalize(vWN).y)));
#if PANO == 2
// The photo shows the slope's own craters, ledges and bright patches: they replace the made-up ones.
var = mix(var, 1.0, 0.8 * pan.a);
#endif
diffuseColor.rgb = vec3(1.0, 0.985, 0.965) * 1.5 * oA * mix(var, 1.0, wWin);
#if PANO == 2
diffuseColor.rgb *= mix(1.0, pan.r, pan.a);
#endif
#elif FAR_DUST > 0
// Mars without a far mosaic (Pavonis): the dust mantle simply goes on, at the mean albedo of
// the near photo. (The lunar grey used here before drew a white rim along the horizon.)
diffuseColor.rgb = textureLod(uOrtho, vec2(0.5), 12.0).r * 0.9 * (0.94 + 0.12 * nB.x) * mix(vec3(0.58, 0.585, 0.575), vec3(1.08, 0.86, 0.69), 0.5) * 1.9;
#if PANO == 2
// (Curiosity's panorama is coarse, 0.12 degrees a pixel: the fine grain of the soil stays, subdued.)
vec3 soilF = marsSoil(vWP.xz, length(fwidth(vWP.xz)));
diffuseColor.rgb *= mix(soilF, mix(vec3(1.0), soilF, 0.45) * pan.r, pan.a);
#else
diffuseColor.rgb *= marsSoil(vWP.xz, length(fwidth(vWP.xz)));
#endif
#else
diffuseColor.rgb *= (0.8 + 0.12 * alt) * (0.88 + 0.18 * nA.x + 0.1 * nB.x);
#endif
vec2 fgrad = nA.yz * 0.0016 * 120.0 + nB.yz * 0.011 * 25.0;
#if ORTHO > 0
{
  // Close detail on the massifs (what the 500 mm Hasselblad frames show and the 30 m
  // DTM cannot): old subdued craters of all sizes, hummocky regolith, and brighter
  // fresher patches where the slope is steep. Each scale only while bigger than a pixel.
  float px = length(fwidth(vWP.xz));
  // (fgrad is applied x0.25 below: these are 4x the slope they make.)
  fgrad += (farCraters(vWP.xz, 420.0, px, 0.3) * 0.7 + farCraters(vWP.xz + 977.0, 130.0, px, 0.22) * 0.8 + farCraters(vWP.xz + 331.0, 40.0, px, 0.18) * 0.6) * 2.4;
  vec3 h1 = lnoised(vWP.xz * 0.045 + 3.3), h2 = lnoised(vWP.xz * 0.16 + 9.1);
  fgrad += (h1.yz * 0.045 * 3.0 * (1.0 - smoothstep(4.0, 12.0, px)) + h2.yz * 0.16 * 0.8 * (1.0 - smoothstep(1.5, 4.0, px))) * 4.0;
  float steep = 1.0 - smoothstep(0.8, 0.93, normalize(vWN).y);
  vec3 fr = lnoised(vWP.xz * 0.006 + 17.0);
  float made = 1.0;
#if PANO == 2
  made = 1.0 - 0.85 * pan.a;
#endif
  fgrad *= made;
  diffuseColor.rgb *= 1.0 + made * (0.22 * steep * smoothstep(0.55, 0.8, fr.x) + 0.06 * (h1.x - 0.5));
}
#endif
float farSun = uHasShadow > 0.5 ? smoothstep(0.02, 0.98, mix(texture2D(uFarShadow, vFarUv).r, texture2D(uFarShadow, vFarUv).g, uShadowMix)) : 1.0;
#if PANO == 1
if (onRing) farSun = 1.0;
#endif`)
        .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
vec3 nWf = normalize(inverseTransformDirection(normal, viewMatrix) - vec3(fgrad.x, 0.0, fgrad.y) * 0.25);
normal = normalize((viewMatrix * vec4(nWf, 0.0)).xyz);`)
        .replace(
          '#include <lights_fragment_begin>',
          THREE.ShaderChunk.lights_fragment_begin.replace(
            'getDirectionalLightInfo( directionalLight, directLight );',
            'getDirectionalLightInfo( directionalLight, directLight );\n\t\tdirectLight.color *= farSun;',
          ),
        );
    });
    if (farAlbedo && ortho && mars) this.matchAlbedo(farAlbedo, ortho, terrain);
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.receiveShadow = false;
    this.mesh.castShadow = false;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -1;
  }

  /** Ratio of mean brightness, near photo / far mosaic, over the near window. */
  private matchAlbedo(far: THREE.Texture, ortho: THREE.Texture, terrain: TerrainData): void {
    try {
      const mean = (img: CanvasImageSource & { width: number; height: number }, x0: number, y0: number, w: number, h: number) => {
        const N = 64, c = new OffscreenCanvas(N, N), g = c.getContext('2d', { willReadFrequently: true })!;
        g.drawImage(img, x0 * img.width, y0 * img.height, w * img.width, h * img.height, 0, 0, N, N);
        const d = g.getImageData(0, 0, N, N).data;
        let s = 0;
        for (let i = 0; i < d.length; i += 4) s += d[i];
        return s / (N * N);
      };
      const f = terrain.far!;
      const fs = (f.n - 1) * f.spacing;
      const wx = terrain.meta.sizeX / fs, wz = terrain.meta.sizeZ / fs;
      const mf = mean(far.image as never, 0.5 - wx / 2, 0.5 - wz / 2, wx, wz);
      const mo = mean(ortho.image as never, 0, 0, 1, 1);
      // The near photo goes through its own tint (~x1.9 there too): compare raw means.
      if (mf > 1) this.uniforms.uFarK.value = THREE.MathUtils.clamp(mo / mf, 0.5, 2.5);
    } catch {
      /* image not readable: keep 1 */
    }
  }

  /** The horizon photo arrives late (the first frame does not wait for it). */
  setPanorama(t: THREE.Texture): void {
    t.wrapS = THREE.RepeatWrapping;
    t.anisotropy = 4;
    t.needsUpdate = true;
    this.pano.uPano.value = t;
    this.pano.uPanoOn.value = 1;
  }

  setShadowMap(t: THREE.Texture): void {
    this.uniforms.uFarShadow.value = t;
  }

  setNearRadius(r: number): void {
    this.uniforms.uNearR.value = r;
  }
}
