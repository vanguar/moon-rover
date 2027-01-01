/**
 * Colour of loose ground on Mars, relative to the orbital albedo (mean ~1). Needs NOISE_GLSL.
 *
 * Three things lie side by side on every rover panorama: dark, slightly bluish basalt sand,
 * ochre dust, and paler crust where cemented soil shows through. HiRISE's red channel gives
 * their brightness only, and over dust mantles (Tharsis) almost nothing at all. Patches of
 * 170 m down to 3 m plus streaks along the prevailing wind; each size only while it is
 * larger than a few pixels. The near ground and the far relief share it: no edge between.
 */
export const MARS_SOIL_GLSL = /* glsl */ `
// The two ends of the loose ground, measured on natural-colour frames (PIA24836, PIA24746,
// PIA25681 at Jezero; PIA17944, PIA23240 at Gale): sand is a dark red-brown, R/G 1.7-2.0 and
// G/B 1.6-2.0 in linear light, dust the same hue and brighter. (PIA24802, used before, is
// white-balanced for the eye of a geologist: its ground is grey.)
const vec3 MARS_SAND = vec3(0.775, 0.53, 0.38), MARS_DUST = vec3(1.17, 0.79, 0.55);
vec3 marsSoil(vec2 p, float px) {
  vec2 w = vec2(lnoised(p * 0.011 + 3.0).x, lnoised(p * 0.011 + 23.0).x) - 0.5;
  vec2 q = p + w * 60.0;
  float s = (lnoised(q * 0.006 + 9.0).x - 0.5) * 0.9;
  s += (lnoised(mat2(0.8, 0.6, -0.6, 0.8) * q * 0.022 + 5.0).x - 0.5) * 0.75 * clamp(1.5 - px * 0.05, 0.0, 1.0);
  s += (lnoised(mat2(0.3, 0.95, -0.95, 0.3) * q * 0.08 + 1.0).x - 0.5) * 0.55 * clamp(1.5 - px * 0.2, 0.0, 1.0);
  s += (lnoised(mat2(0.6, -0.8, 0.8, 0.6) * q * 0.31).x - 0.5) * 0.45 * clamp(1.5 - px * 0.8, 0.0, 1.0);
  // Wind streaks: sand and dust drawn out downwind, wavering and broken off - no rulers.
  q += (vec2(lnoised(p * 0.031 + 61.0).x, lnoised(p * 0.031 + 83.0).x) - 0.5) * 34.0;
  vec2 a = vec2(dot(q, vec2(0.91, 0.41)), dot(q, vec2(-0.41, 0.91)));
  s += (lnoised(a * vec2(0.022, 0.075) + 13.0).x - 0.5) * 0.9 * smoothstep(0.3, 0.75, lnoised(p * 0.019 + 7.0).x) * clamp(1.5 - px * 0.2, 0.0, 1.0);
  vec3 c = mix(vec3(0.84, 0.88, 0.93), vec3(1.14, 1.03, 0.92), smoothstep(-0.42, 0.42, s));
  // Crust and low pale slabs just proud of the sand (the foreground of PIA24802): ragged
  // patches from a few metres down to a hand's breadth, crowded in some areas, absent in others.
  // Broken by sand at every size, never a flat blot: the finest octaves decide the edge.
  float f3 = clamp(1.5 - px * 5.0, 0.0, 1.0), f4 = clamp(1.5 - px * 16.0, 0.0, 1.0);
  float cr = (lnoised(q * 0.23 + 41.0).x - 0.5) * 0.6 + (lnoised(q * 0.95 + 17.0).x - 0.5) * 0.6
    + (lnoised(mat2(0.8, 0.6, -0.6, 0.8) * p * 3.1).x - 0.5) * 0.7 * f3 + (lnoised(mat2(0.5, -0.87, 0.87, 0.5) * p * 9.7).x - 0.5) * 0.6 * f4;
  float cw = smoothstep(0.05, 0.62, cr) * smoothstep(0.35, 0.65, lnoised(q * 0.017 + 31.0).x) * clamp(1.5 - px * 1.2, 0.0, 1.0);
  return mix(c, vec3(1.40, 1.30, 1.20), cw * 0.6);
}
`;
