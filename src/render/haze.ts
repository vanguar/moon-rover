import * as THREE from 'three';

/**
 * One 8-bit step of noise (integer hash, fixed to the screen) added after the colour-space
 * conversion: the wide, slow gradients of the dusty sky no longer break into bands.
 */
export const DITHER_GLSL = /* glsl */ `{
  uvec2 dv = uvec2(gl_FragCoord.xy) * uvec2(1664525u, 1013904223u);
  dv.x += dv.y * 1664525u; dv.y += dv.x * 1013904223u; dv ^= dv >> 16u;
  gl_FragColor.rgb += (float(dv.x * 747796405u + dv.y) * (1.0 / 4294967295.0) - 0.5) / 255.0;
}`;

/**
 * Atmospheric haze of a dusty world: light is lost in proportion to the path, 1 - exp(-k d)
 * (Beer-Lambert). three.js's FogExp2 uses 1 - exp(-(k d)^2), which leaves the first
 * kilometres perfectly clear: hills stood out as hard, dark cut-outs. With the dust spread
 * over an ~11 km scale height, tau 0.62 gives k = 5.6e-5 / m: a hill 3 km away is ~15 %
 * sky, the crater rim at 10 km ~45 %, as on the Mastcam-Z panoramas (PIA24264, PIA25736).
 * Installed before the first material is compiled; the Moon has no fog and is untouched.
 */
export function installHaze(): void {
  const chunk = THREE.ShaderChunk.fog_fragment;
  const exp2 = '1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth )';
  if (!chunk.includes(exp2)) return; // already installed
  THREE.ShaderChunk.fog_fragment = `${chunk.replace(exp2, '1.0 - exp( - fogDensity * vFogDepth )')}
#ifdef USE_FOG
	${DITHER_GLSL}
#endif`;
}

/** Haze density (1/m) at optical depth tau. */
export function hazeDensity(tau: number): number {
  return 5.6e-5 * Math.pow(tau / 0.62, 1.6);
}
