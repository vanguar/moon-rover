import * as THREE from 'three';
import { HASH2I_GLSL } from './hash';
import { makeLunar } from './lunar';
import { SUN_MASK_GLSL, sunMask } from './sunMask';

/** The ground's own brightness, for what is printed into it (set by TerrainRenderer). */
export const soil = {
  uSoilMap: { value: null as THREE.Texture | null },
  uSoilSize: { value: new THREE.Vector2(1, 1) },
};

/**
 * A print in the lunar soil as a lit surface of its own. Pressed soil is smooth and close:
 * merely darkening the ground beneath let its clods and pits show through the print. Here
 * the pressed bed replaces them, lit, shadowed and coloured as the ground round it, its edge
 * blended in; seen aslant, its walls hide the floor (the relief is marched along the view).
 *
 * `frag` is GLSL that fills in mN (normal, world), mSun (share of sunlight reaching the
 * spot), mTone (brightness against the loose soil) and mA (opacity).
 */
export function soilMark(key: string, uniforms: Record<string, THREE.IUniform>, vertPars: string, vert: string, fragPars: string, frag: string): THREE.MeshLambertMaterial {
  const mat = makeLunar(new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }), `mark-${key}`, (shader) => {
    Object.assign(shader.uniforms, soil, sunMask, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vMarkW;\n${vertPars}`)
      .replace('#include <fog_vertex>', `#include <fog_vertex>\n{\n${vert}\n}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <lights_pars_begin>', `#include <lights_pars_begin>\n${SUN_MASK_GLSL}`)
      .replace('#include <common>', `#include <common>
varying vec3 vMarkW;
uniform sampler2D uSoilMap;
uniform vec2 uSoilSize;
${HASH2I_GLSL}
float vn2(vec2 p) {
  vec2 i = floor(p), f = p - i;
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash2i(i), hash2i(i + vec2(1.0, 0.0)), f.x), mix(hash2i(i + vec2(0.0, 1.0)), hash2i(i + 1.0), f.x), f.y);
}
${fragPars}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
vec3 mN = vec3(0.0, 1.0, 0.0);
float mSun = 1.0, mTone = 1.0, mA = 0.0;
{
${frag}
}
if (mA < 0.03) discard; // (leaves the stencil to the older prints beneath)
diffuseColor = vec4(vec3(1.0, 0.985, 0.965) * 1.35 * textureLod(uSoilMap, vMarkW.xz / uSoilSize + 0.5, 3.0).r * mTone, mA);`)
      .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal = normalize((viewMatrix * vec4(mN, 0.0)).xyz);')
      .replace('#include <lights_fragment_begin>', THREE.ShaderChunk.lights_fragment_begin.replace(
        'getDirectionalLightInfo( directionalLight, directLight );',
        'getDirectionalLightInfo( directionalLight, directLight );\n\t\tdirectLight.color *= mSun * sunMaskAt(vMarkW.xz);',
      ));
  });
  return mat;
}

/**
 * The newest print is drawn first, and the stencil keeps the older ones off it. Prints (2) go
 * over ruts (1); what stands on the ground (aboveMarks) is over both.
 */
export function newestOnTop(mat: THREE.Material, ref: number): void {
  Object.assign(mat, { stencilWrite: true, stencilRef: ref, stencilFunc: THREE.GreaterStencilFunc, stencilZPass: THREE.ReplaceStencilOp });
}

/**
 * Something standing in its own print: the marks are pulled toward the camera to lie over the
 * ground, and seen from behind they were drawn over the boot as well - it looked sunk.
 */
export function aboveMarks(mat: THREE.Material): void {
  Object.assign(mat, { stencilWrite: true, stencilRef: 255, stencilFunc: THREE.AlwaysStencilFunc, stencilZPass: THREE.ReplaceStencilOp });
}
