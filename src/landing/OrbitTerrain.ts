import * as THREE from 'three';
import { makeLunar, NOISE_GLSL } from '../render/lunar';
import { decodePng16 } from '../terrain/png16';
import type { TerrainData } from '../terrain/TerrainData';
import { dataUrl } from '../version';

/**
 * The ground under the whole powered descent (tools/prepare_orbit_moon.py): LRO LOLA
 * heights on a 1 km grid and the LROC WAC mosaic, 800 x 360 km - Mare Serenitatis, the
 * Apennine front, Hadley - shown only while the landing is watched. Inside the far
 * terrain's square it is discarded (that one, and the near chunks, are finer). The lunar
 * curvature is applied in the shared vertex code.
 */
export class OrbitTerrain {
  readonly mesh: THREE.Mesh;
  /**
   * The "mineral Moon" view, 0 off .. 1 on: Clementine UVVIS colour ratios laid as a tint
   * over the albedo (titanium-rich basalt blue, low-Ti / iron-rich orange, highlands
   * red-brown) - enhanced false colour, as in the amateur "mineral Moon" photographs, not
   * what the eye sees. Off by default; eased in and out.
   */
  static mineral = { value: 0 };
  private constructor(mesh: THREE.Mesh) {
    this.mesh = mesh;
  }

  static async load(base: string, terrain: TerrainData): Promise<OrbitTerrain | null> {
    try {
      const info = await (await fetch(dataUrl(`${base}orbit.json`))).json();
      const png = await decodePng16(await (await fetch(dataUrl(`${base}orbit_height.png`))).arrayBuffer());
      const tex = await new THREE.TextureLoader().loadAsync(dataUrl(`${base}orbit_albedo.jpg`));
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 8;
      const track = await new THREE.TextureLoader().loadAsync(dataUrl(`${base}orbit_track.jpg`));
      track.colorSpace = THREE.SRGBColorSpace;
      track.anisotropy = 16;
      track.flipY = false;
      const tb = info.track as number[];
      // Slopes from LOLA at ~120 m along the track, ~360 m elsewhere (normal maps, RG).
      const ld = (f: string) => new THREE.TextureLoader().loadAsync(dataUrl(`${base}${f}`)).then((x) => {
        x.flipY = false;
        x.colorSpace = THREE.NoColorSpace;
        x.anisotropy = 8;
        return x;
      });
      const [trackN, areaN] = await Promise.all([ld('orbit_track_n.png'), ld('orbit_n.png')]);
      // Optional: the colour-ratio map (a grey 1 x 1 until it arrives or if it is missing).
      const mineralTex = { value: new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1) as THREE.Texture };
      mineralTex.value.needsUpdate = true;
      void ld('orbit_mineral.jpg').then((m) => (mineralTex.value = m)).catch(() => undefined);
      const nx = png.width, nz = png.height, st = info.step as number;
      const hs = (info.hmax - info.hmin) / 65535;
      const H = new Float32Array(nx * nz);
      for (let i = 0; i < H.length; i++) H[i] = info.hmin + png.data[i] * hs;
      // Vertical datum: matched to the far terrain over their overlap.
      let off = 0;
      if (terrain.far) {
        let sum = 0, n = 0;
        const half = terrain.far.half - 2000;
        for (let z = -half; z <= half; z += 2000) {
          for (let x = -half; x <= half; x += 2000) {
            const i = Math.round((x - info.xmin) / st), j = Math.round((z - info.zmin) / st);
            sum += terrain.farHeight(x, z) - H[j * nx + i];
            n++;
          }
        }
        off = sum / n;
      }
      const pos = new Float32Array(nx * nz * 3), uv = new Float32Array(nx * nz * 2);
      for (let j = 0; j < nz; j++) {
        for (let i = 0; i < nx; i++) {
          const k = j * nx + i;
          pos[k * 3] = info.xmin + i * st;
          pos[k * 3 + 1] = H[k] + off;
          pos[k * 3 + 2] = info.zmin + j * st;
          uv[k * 2] = i / (nx - 1);
          uv[k * 2 + 1] = j / (nz - 1);
        }
      }
      const idx = new Uint32Array((nx - 1) * (nz - 1) * 6);
      let o = 0;
      for (let j = 0; j < nz - 1; j++) {
        for (let i = 0; i < nx - 1; i++) {
          const a = j * nx + i, b = a + nx;
          idx[o++] = a; idx[o++] = b; idx[o++] = a + 1;
          idx[o++] = a + 1; idx[o++] = b; idx[o++] = b + 1;
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      g.setIndex(new THREE.BufferAttribute(idx, 1));
      g.computeVertexNormals();
      tex.flipY = false;
      const farHalf = terrain.far ? terrain.far.half - 400 : 0;
      const mat = makeLunar(new THREE.MeshLambertMaterial({ map: tex, color: 0xffffff }), 'orbit', (shader) => {
        shader.uniforms.uFarHalf = { value: farHalf };
        shader.uniforms.uTrack = { value: track };
        shader.uniforms.uTrackBox = { value: new THREE.Vector4(tb[0], tb[1], tb[2], tb[3]) };
        shader.uniforms.uTrackN = { value: trackN };
        shader.uniforms.uAreaN = { value: areaN };
        shader.uniforms.uAreaBox = { value: new THREE.Vector4(info.xmin, info.xmax, info.zmin, info.zmax) };
        shader.uniforms.uMineral = mineralTex;
        shader.uniforms.uMineralK = OrbitTerrain.mineral;
        shader.vertexShader = shader.vertexShader
          // The local vertical tilts with the curvature (16 deg 480 km east): the Sun stands
          // higher there than over the site. Tilt the normals the same way.
          .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nobjectNormal = normalize(objectNormal + vec3(position.x, 0.0, position.z) / 1737400.0);')
          .replace('#include <common>', '#include <common>\nvarying vec3 vOW;')
          .replace('#include <fog_vertex>', '#include <fog_vertex>\nvOW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', `#include <common>
varying vec3 vOW;
uniform float uFarHalf;
uniform sampler2D uTrack;
uniform vec4 uTrackBox;
uniform sampler2D uTrackN, uAreaN;
uniform vec4 uAreaBox;
uniform sampler2D uMineral;
uniform float uMineralK;
${NOISE_GLSL}
vec2 slopeAt(sampler2D t, vec2 uv) { return (texture2D(t, uv).rg - 0.5) * 2.0; }
// Small degraded craters below the DTM's resolution (soft bowls, irregular, sparse).
vec2 oCraters(vec2 p, float cell, float px) {
  vec2 c = floor(p / cell), g = vec2(0.0);
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 id = c + vec2(float(i), float(j));
    uvec2 v = uvec2(ivec2(id) + 1048576) * uvec2(1664525u, 1013904223u);
    v.x += v.y * 1664525u; v.y += v.x * 1013904223u; v ^= v >> 16u;
    vec3 h = vec3(vec2(v), float(v.x * 747796405u + v.y)) * (1.0 / 4294967295.0);
    if (h.z > 0.3) continue;
    vec2 d = p - (id + 0.15 + 0.7 * h.xy) * cell;
    float R = cell * (0.12 + 0.33 * fract(h.x * 7.31 + h.z));
    float r = length(d) / R;
    if (r > 1.6) continue;
    float dh = r < 1.0 ? 0.6 * sin(r * 3.14159) * (0.4 + 0.8 * h.y) : -0.2 * exp(-(r - 1.0) * 3.0);
    g += d / max(length(d), 1e-4) * dh * (1.0 - smoothstep(0.25, 0.6, px / R));
  }
  return g;
}`)
          .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
if (max(abs(vOW.x), abs(vOW.z)) < uFarHalf) discard;`)
          .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
{
  vec2 auv = (vOW.xz - uAreaBox.xz) / (uAreaBox.yw - uAreaBox.xz);
  vec2 tuv2 = (vOW.xz - uTrackBox.xz) / (uTrackBox.yw - uTrackBox.xz);
  float inT2 = smoothstep(0.0, 0.04, min(tuv2.y, 1.0 - tuv2.y)) * step(0.0, tuv2.x) * step(tuv2.x, 1.0);
  vec2 sl = mix(slopeAt(uAreaN, auv), slopeAt(uTrackN, clamp(tuv2, 0.0, 1.0)), inT2);
  float px = length(fwidth(vOW.xz));
  sl += oCraters(vOW.xz, 900.0, px) * 0.7 + oCraters(vOW.xz + 331.0, 260.0, px) * 0.6 + oCraters(vOW.xz + 77.0, 80.0, px) * 0.5;
  // The local vertical tilts with the curvature.
  vec3 nW = normalize(vec3(-sl.x, 1.0, -sl.y) + vec3(vOW.x, 0.0, vOW.z) / 1737400.0);
  normal = normalize((viewMatrix * vec4(nW, 0.0)).xyz);
}`)
          // The WAC mosaic is photographed at mid incidence: its shading is a little
          // baked in; take its brightness as albedo.
          .replace('#include <map_fragment>', `#include <map_fragment>
// The 100 m strip along the ground track (what passes under the windows).
vec2 tuv = (vOW.xz - uTrackBox.xz) / (uTrackBox.yw - uTrackBox.xz);
float inT = smoothstep(0.0, 0.04, min(tuv.y, 1.0 - tuv.y)) * step(0.0, tuv.x) * step(tuv.x, 1.0);
if (inT > 0.0) diffuseColor.rgb = mix(diffuseColor.rgb, texture2D(uTrack, clamp(tuv, 0.0, 1.0)).rgb, inT);
// Finer than the mosaic: a mottle of small craters and ejecta, fading with distance.
float opx = length(fwidth(vOW.xz));
vec3 m1 = lnoised(vOW.xz * 0.012 + 3.0), m2 = lnoised(vOW.xz * 0.05 + 7.0);
diffuseColor.rgb *= 1.0 + (m1.x - 0.5) * 0.18 * (1.0 - smoothstep(30.0, 90.0, opx)) + (m2.x - 0.5) * 0.14 * (1.0 - smoothstep(8.0, 25.0, opx));
// Brightness matched to the ground at the site (the WAC mosaic's scale is darker).
diffuseColor.rgb = vec3(1.0, 0.985, 0.965) * diffuseColor.rgb * 2.1;
if (uMineralK > 0.0) {
  vec3 mc = texture2D(uMineral, (vOW.xz - uAreaBox.xz) / (uAreaBox.yw - uAreaBox.xz)).rgb;
  // 0.5 = neutral grey; the deviation saturates the colour, brightness kept.
  // (The mafic band reads green in the raw ratio composite; the mineral-Moon look is
  // blue / orange / brown, so it is muted.)
  vec3 tint = max(vec3(0.0), 1.0 + (mc - 0.5) * vec3(1.7, 0.8, 1.7));
  tint /= dot(tint, vec3(0.3, 0.59, 0.11));
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * tint, uMineralK);
}`);
      });
      const mesh = new THREE.Mesh(g, mat);
      mesh.frustumCulled = false;
      mesh.renderOrder = -1;
      mesh.receiveShadow = false;
      mesh.castShadow = false;
      return new OrbitTerrain(mesh);
    } catch (e) {
      console.warn('orbit terrain', e);
      return null;
    }
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    const m = this.mesh.material as THREE.MeshLambertMaterial;
    m.map?.dispose();
    m.dispose();
  }
}
