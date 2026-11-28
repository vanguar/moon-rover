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
${NOISE_GLSL}`)
          .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
if (max(abs(vOW.x), abs(vOW.z)) < uFarHalf) discard;`)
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
diffuseColor.rgb = vec3(1.0, 0.985, 0.965) * diffuseColor.rgb * 2.1;`);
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
