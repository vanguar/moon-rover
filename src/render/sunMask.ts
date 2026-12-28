import * as THREE from 'three';
import { shadowMix } from './ShadowBaker';

/**
 * Shadows of the relief on everything that stands on it. The ground reads the baked masks
 * itself (TerrainRenderer); rocks, the rover, the crew, wheel ruts read them here. Without
 * it slabs glowed in the shadow of a hill, and the rover stood in it sunlit.
 */
export const sunMask = {
  uSunMask: { value: null as THREE.Texture | null },
  uSunMaskFar: { value: null as THREE.Texture | null },
  /** Half sizes of the two masks, m (far 0 = none). */
  uSunMaskHalf: { value: new THREE.Vector3(1, 1, 0) },
  /** 1: on; 0 while a lander is high above the ground. */
  uSunMaskOn: { value: 0 },
  uShadowMix: shadowMix,
};

export const SUN_MASK_GLSL = /* glsl */ `
uniform sampler2D uSunMask;
uniform sampler2D uSunMaskFar;
uniform vec3 uSunMaskHalf;
uniform float uSunMaskOn;
uniform float uShadowMix;
float sunMaskAt(vec2 p) {
  if (uSunMaskOn < 0.5) return 1.0;
  vec2 m = vec2(1.0);
  if (all(lessThan(abs(p), uSunMaskHalf.xy))) m = texture2D(uSunMask, p / (2.0 * uSunMaskHalf.xy) + 0.5).rg;
  else if (max(abs(p.x), abs(p.y)) < uSunMaskHalf.z) m = texture2D(uSunMaskFar, p / (2.0 * uSunMaskHalf.z) + 0.5).rg;
  return smoothstep(0.02, 0.98, mix(m.r, m.g, uShadowMix));
}`;

/** Teach every lit material to read the mask (once, before the first one is compiled). */
function installSunMask(): void {
  const C = THREE.ShaderChunk, info = 'getDirectionalLightInfo( directionalLight, directLight );';
  if (C.lights_pars_begin.includes('SUN_MASK')) return;
  C.lights_pars_begin += `\n#ifdef SUN_MASK\n${SUN_MASK_GLSL}\n#endif\n`;
  // (Light 0 is the Sun: lights that cast shadows come first.)
  C.lights_fragment_begin = C.lights_fragment_begin.replace(info, `${info}
		#if defined( SUN_MASK ) && ( UNROLLED_LOOP_INDEX == 0 )
		directLight.color *= sunMaskAt( cameraPosition.xz + ( geometryPosition * mat3( viewMatrix ) ).xz );
		#endif`);
  type Hook = (this: THREE.Material, s: THREE.WebGLProgramParametersWithUniforms, r: THREE.WebGLRenderer) => void;
  const none: Hook = () => {}, own = new WeakMap<THREE.Material, Hook>();
  Object.defineProperty(THREE.Material.prototype, 'onBeforeCompile', {
    configurable: true,
    set(this: THREE.Material, f: Hook) {
      const hook: Hook = function (s, r) {
        f.call(this, s, r);
        addMask(s);
      };
      // (three.js keys its programs by the hook's text.)
      hook.toString = () => f.toString();
      own.set(this, hook);
    },
    get(this: THREE.Material) {
      return own.get(this) ?? plain;
    },
  });
  const plain: Hook = function (s, r) {
    none.call(this, s, r);
    addMask(s);
  };
}

function addMask(s: THREE.WebGLProgramParametersWithUniforms): void {
  // (Ground materials put their own mask in place of this chunk.)
  if (s.uniforms.uSunMask || !s.fragmentShader.includes('#include <lights_fragment_begin>') || !s.fragmentShader.includes('#include <lights_pars_begin>')) return;
  Object.assign(s.uniforms, sunMask);
  s.fragmentShader = `#define SUN_MASK\n${s.fragmentShader}`;
}

installSunMask();
