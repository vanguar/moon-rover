import * as THREE from 'three';
import { TOUCH } from './device';

/** The plates of the lake's crust for the shaders; src/venus/crust.ts builds the near ones from the same points. */
export const SIZE = 0.8;
export const CRUST_REACH = TOUCH ? 9 : 14;

/** Plates crushed under the walker, by their numbers: they are not drawn far off either. */
export const crushed = new THREE.DataTexture(new Uint8Array(256 * 128), 256, 128, THREE.RedFormat);
crushed.needsUpdate = true;

export const CRUST_GLSL = /* glsl */ `
uniform sampler2D uCrushed;
struct Plate { float edge; vec2 to; vec2 rnd; vec2 mid; float whole; };
// The plate at p (m): distance to its edge, the way there, two random numbers, its middle from here.
Plate plateAt(vec2 p) {
  p /= ${SIZE.toFixed(2)};
  ivec2 c = ivec2(floor(p)), id = ivec2(0);
  vec2 q[18]; float best = 9.0; vec2 a = vec2(0.0); int n = 0;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    ivec2 o = c + ivec2(i, j);
    for (int k = 0; k < 2; k++) {
      if (k == 1 && h21(o + ivec2(5, 877)) > 0.5) continue;
      vec2 s = vec2(o) + 0.04 + 0.92 * h22(o + ivec2(71 + 540 * k, 233)) - p;
      float d = dot(s, s);
      if (d < best) { best = d; a = s; id = ivec2(o.x * 2 + k, o.y); }
      q[n] = s; n++;
    }
  }
  float e = 9.0; vec2 to = vec2(1.0, 0.0);
  for (int i = 0; i < n; i++) {
    vec2 b = q[i] - a; float l = length(b);
    if (l < 1e-4) continue;
    float d = dot(0.5 * (a + q[i]), b / l);
    if (d < e) { e = d; to = b / l; }
  }
  return Plate(e * ${SIZE.toFixed(2)}, to, h22(id + ivec2(1013, 331)), a * ${SIZE.toFixed(2)}, 1.0 - step(0.5, texelFetch(uCrushed, id & ivec2(255, 127), 0).r));
}
// Share of the plates that are gone: some everywhere, most of them toward the shore.
float crustGone(float lake) { return 0.012 + 0.95 * (1.0 - smoothstep(0.62, 0.82, lake)); }
// The silt itself: its stains, salt and rust, in and out of the plates' middles; from the middle (0) to the rim (1).
vec3 crustColor(vec2 p, vec2 rnd, float rim, float fp) {
  vec3 n1 = fbm(p * 0.21, fp * 0.21, 4, 0.55), n2 = fbm(p * 1.7 + 60.0, fp * 1.7, 4, 0.6), f = fbm(p * 26.0 + rnd * 40.0, fp * 26.0, 4, 0.65);
  vec3 c = mix(mix(ROSE, CREAM, 0.62) * 0.74, CREAM * 1.12, smoothstep(0.40, 0.62, n1.x + 0.25 * (n2.x - 0.5)));
  c = mix(c, mix(BRICK, ROSE, 0.55), 0.55 * smoothstep(0.52, 0.72, nd(p * 0.13 + 77.0).x));
  c *= (0.80 + 0.40 * n2.x) * (0.70 + 0.60 * f.x) * (0.88 + 0.24 * rnd.x);
  c = mix(c, c * vec3(1.07, 0.92, 0.80), 0.8 * smoothstep(0.55, 0.95, fract(rnd.y * 13.7)));
  float spot = nd(p * 5.0 + rnd * 90.0).x + 0.35 * (f.x - 0.5);
  c = mix(c, OCHRE * 0.95, 0.55 * smoothstep(0.55, 0.75, spot) * step(0.55, rnd.y) * (1.0 - rim));
  c = mix(c, CREAM * 1.5, 0.5 * smoothstep(0.62, 0.78, nd(p * 7.0 + rnd * 50.0 + 9.0).x) * step(rnd.x, 0.3) * (1.0 - rim));
  return c * (1.0 + 0.16 * rim);
}
`;
