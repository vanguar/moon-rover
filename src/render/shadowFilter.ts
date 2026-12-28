import * as THREE from 'three';

/**
 * Stable PCF. three.js rotates its 5-tap Vogel disc per screen pixel with interleaved
 * gradient noise: a dotted, halftone penumbra (on the LM's foil, the suits' cloth) that
 * crawls whenever the object or the camera moves - it read as flicker. Here: a fixed 3×3
 * tent of hardware-filtered taps (each already a bilinear 2×2), the same pattern in every
 * pixel and frame - smooth, hard-edged enough for the lunar Sun, and still.
 */
export function installStableShadows(soft = false): void {
  const chunk = THREE.ShaderChunk.shadowmap_pars_fragment;
  const a = chunk.indexOf('// Use IGN to rotate sampling pattern per pixel');
  const b = chunk.indexOf(') * 0.2;', a);
  if (a < 0 || b < 0) return; // a three.js update changed the chunk: keep its own filter
  // Mars: a wide soft edge needs more taps, or it falls apart into steps: a 5×5 binomial
  // tent, corners left out, in the same reach.
  let wide = 'vec2 o = radius * 0.5;\n\t\t\t\tshadow = (';
  let sum = 0;
  for (let j = -2; j <= 2; j++) {
    for (let i = -2; i <= 2; i++) {
      if (Math.abs(i) + Math.abs(j) > 3) continue;
      const w = [6, 4, 1][Math.abs(i)] * [6, 4, 1][Math.abs(j)];
      wide += `${sum ? ' +' : ''}\n\t\t\t\t\t${w}.0 * texture( shadowMap, vec3( shadowCoord.xy + o * vec2( ${i}.0, ${j}.0 ), shadowCoord.z ) )`;
      sum += w;
    }
  }
  wide += ` ) / ${sum}.0;`;
  const tent = soft ? wide : /* glsl */ `vec2 o = radius * 0.67;
				shadow = (
					4.0 * texture( shadowMap, vec3( shadowCoord.xy, shadowCoord.z ) ) +
					2.0 * texture( shadowMap, vec3( shadowCoord.xy + vec2( o.x, 0.0 ), shadowCoord.z ) ) +
					2.0 * texture( shadowMap, vec3( shadowCoord.xy - vec2( o.x, 0.0 ), shadowCoord.z ) ) +
					2.0 * texture( shadowMap, vec3( shadowCoord.xy + vec2( 0.0, o.y ), shadowCoord.z ) ) +
					2.0 * texture( shadowMap, vec3( shadowCoord.xy - vec2( 0.0, o.y ), shadowCoord.z ) ) +
					texture( shadowMap, vec3( shadowCoord.xy + o, shadowCoord.z ) ) +
					texture( shadowMap, vec3( shadowCoord.xy - o, shadowCoord.z ) ) +
					texture( shadowMap, vec3( shadowCoord.xy + vec2( o.x, -o.y ), shadowCoord.z ) ) +
					texture( shadowMap, vec3( shadowCoord.xy + vec2( -o.x, o.y ), shadowCoord.z ) )
				) * ( 1.0 / 16.0 );`;
  THREE.ShaderChunk.shadowmap_pars_fragment = chunk.slice(0, a) + tent + chunk.slice(b + ') * 0.2;'.length);
}
