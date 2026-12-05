import * as THREE from 'three';

/**
 * Materials of the NASA LM model (it came with one plastic-like shader for every part:
 * roughness 0.41, no metal). Matched to photographs (AS15-86-11603, AS17-134-20384,
 * the LM-2 at the NASM):
 *  - the descent stage and the legs' thermal wrap: aluminised Kapton, an amber-gold
 *    mirror crumpled into creases a few centimetres apart - bright specular glints that
 *    move with the view, dark where a crease faces away;
 *  - the ascent stage: anodised aluminium panels, grey-beige, satin, slightly uneven, with
 *    black-painted and silvered areas;
 *  - struts and fittings: bare aluminium; black parts: matte black paint / black Kapton.
 * The creases are a bump function of the model-space position (no UVs needed), faded
 * out below the pixel size so they never turn into moiré.
 */
const NOISE = /* glsl */ `
varying vec3 vLmP;
uniform float uCrAmp, uCrFreq, uCrRough;
uint lmHu(uvec3 v) { v = v * 1664525u + 1013904223u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> 16u; v.x += v.y * v.z; return v.x; }
float lmH(vec3 i) { return float(lmHu(uvec3(ivec3(i) + 32768))) * (1.0 / 4294967295.0); }
float lmVn(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(lmH(i), lmH(i + vec3(1, 0, 0)), f.x), mix(lmH(i + vec3(0, 1, 0)), lmH(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(lmH(i + vec3(0, 0, 1)), lmH(i + vec3(1, 0, 1)), f.x), mix(lmH(i + vec3(0, 1, 1)), lmH(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
// Crumpled foil: ridged noise (creases between smooth facets), two octaves, on rotated
// and warped coordinates - the noise lattice must never show as squares.
const mat3 LM_R1 = mat3(0.80, 0.36, -0.48, -0.60, 0.48, -0.64, 0.0, 0.80, 0.60);
const mat3 LM_R2 = mat3(0.36, -0.80, 0.48, 0.48, 0.60, 0.64, -0.80, 0.0, 0.60);
float lmCrease(vec3 p) {
  vec3 q = LM_R1 * p;
  q += 0.9 * vec3(lmVn(q * 0.45 + 3.1), lmVn(q * 0.45 + 7.7), lmVn(q * 0.45 + 12.9)) - 0.45;
  // Big, irregular creases a hand's width apart carry most of the relief (AS15-86-11603:
  // broad crumpled sheets catching the Sun in patches), the fine crinkle much weaker,
  // and the crumpling itself patchy - smoother stretches between crumpled ones.
  float big = 1.0 - abs(2.0 * lmVn(q * 0.42 + 5.0) - 1.0);
  float a = 1.0 - abs(2.0 * lmVn(q) - 1.0);
  float b = 1.0 - abs(2.0 * lmVn(LM_R2 * q * 2.17 + 17.0) - 1.0);
  float patchy = 0.35 + 0.65 * smoothstep(0.25, 0.7, lmVn(q * 0.15 + 9.0));
  return big * big * 1.0 + (a * a * 0.55 + b * b * 0.15) * patchy;
}`;

function finish(m: THREE.MeshStandardMaterial, crAmp: number, crFreq: number, crRough: number): void {
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uCrAmp = { value: crAmp };
    sh.uniforms.uCrFreq = { value: crFreq };
    sh.uniforms.uCrRough = { value: crRough };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vLmP;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLmP = position;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\n' + NOISE)
      .replace(
        '#include <roughnessmap_fragment>',
        /* glsl */ `#include <roughnessmap_fragment>
        vec3 lmQ = vLmP * uCrFreq;
        // Fade the creases where they are smaller than a pixel (no shimmer, no moiré).
        float lmFade = 1.0 - smoothstep(0.2, 0.5, length(fwidth(lmQ)));
        float lmC = lmCrease(lmQ);
        roughnessFactor = clamp(roughnessFactor * (1.0 + uCrRough * (0.5 - lmC) * lmFade), 0.04, 1.0);`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        /* glsl */ `#include <normal_fragment_maps>
        if (uCrAmp > 0.0 && lmFade > 0.0) {
          // Bump from the crease height. Its change across a pixel is computed by evaluating
          // the height one pixel over (dFdx of the height itself is constant per 2x2 quad:
          // a blocky, pixelated sparkle).
          vec3 sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition);
          vec3 r1 = cross(sy, normal), r2 = cross(normal, sx);
          float det = dot(sx, r1);
          float lmK = uCrAmp * lmFade;
          vec2 dh = vec2(lmCrease(lmQ + dFdx(lmQ)) - lmC, lmCrease(lmQ + dFdy(lmQ)) - lmC) * lmK;
          vec3 grad = sign(det) * (dh.x * r1 + dh.y * r2);
          normal = normalize(abs(det) * normal - grad);
        }`,
      );
  };
  m.customProgramCacheKey = () => `lm${crAmp}_${crFreq}_${crRough}`;
  m.needsUpdate = true;
}

/** Replace the LM's materials in place (by the colour each part came with). */
export function realisticLmMaterials(root: THREE.Object3D): void {
  const done = new Map<THREE.Material, THREE.Material>();
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const old = mesh.material as THREE.MeshStandardMaterial;
    let m = done.get(old) as THREE.MeshStandardMaterial | undefined;
    if (!m) {
      const hex = old.color?.getHexString() ?? '';
      m = new THREE.MeshStandardMaterial({ map: old.map, name: old.name, side: old.side, transparent: old.transparent, opacity: old.opacity });
      if (old.map) {
        // Decals (flag, "UNITED STATES"): painted, matte.
        m.color.copy(old.color);
        m.roughness = 0.7;
        m.metalness = 0;
      } else if (hex === 'e3c045') {
        // Descent stage and leg wraps: amber-gold aluminised Kapton, crumpled.
        m.color.setRGB(0.95, 0.7, 0.33, THREE.SRGBColorSpace);
        m.metalness = 1;
        m.roughness = 0.32;
        finish(m, 0.009, 11, 1.2);
      } else if (hex === 'd19926') {
        // The darker amber foil (outer layer, sun-faded in places).
        m.color.setRGB(0.68, 0.45, 0.16, THREE.SRGBColorSpace);
        m.metalness = 1;
        m.roughness = 0.3;
        finish(m, 0.008, 13, 1.0);
      } else if (hex === 'f8f8c5') {
        // Silvered / pale-gold foil on the ascent stage.
        m.color.setRGB(0.8, 0.77, 0.66, THREE.SRGBColorSpace);
        m.metalness = 1;
        m.roughness = 0.3;
        finish(m, 0.002, 12, 0.3);
      } else if (hex === '3d3d3d') {
        // Black paint and black Kapton.
        m.color.setRGB(0.045, 0.045, 0.05, THREE.SRGBColorSpace);
        m.metalness = 0;
        m.roughness = 0.55;
        finish(m, 0.004, 10, 0.4);
      } else if (hex === '8d8d8d') {
        // Struts, fittings: bare aluminium.
        m.color.setRGB(0.62, 0.63, 0.64, THREE.SRGBColorSpace);
        m.metalness = 0.85;
        m.roughness = 0.38;
        finish(m, 0, 4, 0.5);
      } else {
        // Ascent-stage panels: anodised aluminium, grey-beige, satin; each panel a shade
        // apart (low-frequency unevenness).
        const k = hex === 'e0e0e0' ? 0.7 : hex === 'd7d7d7' ? 0.64 : 0.68;
        m.color.setRGB(k, k * 0.985, k * 0.94, THREE.SRGBColorSpace);
        m.metalness = 0.55;
        m.roughness = 0.48;
        finish(m, 0, 1.5, 0);
      }
      m.envMapIntensity = 1;
      done.set(old, m);
    }
    mesh.material = m;
  });
}
