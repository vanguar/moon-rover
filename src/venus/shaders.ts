import * as THREE from 'three';
import { FAR_CELL, FAR_N, NEAR_CELL, NEAR_N } from './ground';
import { CRUST_GLSL, CRUST_REACH, crushed } from './crustplan';
import { TOUCH } from './device';
import { hash2 } from './noise';

/**
 * Light and air of the Venusian surface.
 *
 * - The Sun is never seen: ~65 kg/m³ of CO2 and the clouds above turn its light into an
 *   even glow, only a little stronger on the Sun's side. So there is no directional light
 *   and no shadow map: each point is lit by the part of the sky it can see, measured in a
 *   height map of the stones around the camera (uOcc).
 * - Blue is scattered and absorbed on the way down: the light is orange.
 * - Haze is Rayleigh scattering in CO2: ~1.0e-3 /m at 550 nm. Pure wavelength^-4 (red 5.1e-4,
 *   blue 2.2e-3) turned the distance green against the orange sky; the spread is mostly removed
 *   here: an artistic choice.
 */
export const BLOBS = 10;
export const shared = {
  uNear: { value: null as THREE.Texture | null },
  uFar: { value: null as THREE.Texture | null },
  uOcc: { value: null as THREE.Texture | null },
  uZone: { value: null as THREE.Texture | null },
  /** Centre x, z, half size (m) and reference height of the occlusion map. */
  uOccR: { value: new THREE.Vector4(0, 0, 1, 0) },
  /** Azimuth of the Sun's side of the sky (unit, x/z). */
  uSunAz: { value: new THREE.Vector2(0.8, -0.6) },
  /** Seconds since the start, for the drift of the clouds. */
  uTime: { value: 0 },
  /** Daylight now against noon, by colour; w: how much brighter the Sun's side of the sky is (sun.ts). */
  uDay: { value: new THREE.Vector4(1, 1, 1, 0.16) },
  /** Wind: its direction x, z, gust 0..1, way of the sand so far, m (wind.ts). */
  uWind: { value: new THREE.Vector4(0.86, 0.51, 0, 0) },
  /** An electric arc: place and strength of its light. */
  uArc: { value: new THREE.Vector4(0, 0, 0, 0) },
  /** The walker's lamp: place, brightness 0..1; the way it looks. */
  uLamp: { value: new THREE.Vector4(0, 0, 0, 0) },
  uLampDir: { value: new THREE.Vector3(0, 0, 1) },
  /** Colour gain: 1 = the light as it is; its inverse = "white lamp" view. */
  uWB: { value: new THREE.Vector3(1, 1, 1) },
  uExposure: { value: 1 },
  uNoise: { value: noiseTexture() },
  /** Hue of the land, half its gain, 0.5 m a texel (bakeGrit). */
  uLand: { value: null as THREE.Texture | null },
  uCrushed: { value: crushed },
  /** Big things that hide a part of the sky: centre and radius (lander, walker's hull and feet). */
  uBlob: { value: Array.from({ length: BLOBS }, () => new THREE.Vector4(0, -1e4, 0, 0)) },
};

/** Tile of value noise with its derivatives, 4 texels per cell: one fetch instead of four hashes. */
function noiseTexture(): THREE.DataTexture {
  const n = 1024, per = 256, d = new Uint16Array(n * n * 4), h = THREE.DataUtils.toHalfFloat, one = h(1);
  const lat = new Float32Array(per * per);
  for (let k = 0; k < lat.length; k++) lat[k] = hash2(k % per, Math.floor(k / per), 77);
  for (let j = 0, o = 0; j < n; j++) {
    const z = (j + 0.5) / 4, iz = Math.floor(z), fz = z - iz, z1 = (iz + 1) % per;
    const v = fz * fz * fz * (fz * (fz * 6 - 15) + 10), dv = 30 * fz * fz * (fz * (fz - 2) + 1);
    for (let i = 0; i < n; i++, o += 4) {
      const x = (i + 0.5) / 4, ix = Math.floor(x), fx = x - ix, x1 = (ix + 1) % per;
      const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10), du = 30 * fx * fx * (fx * (fx - 2) + 1);
      const a = lat[iz * per + ix], b = lat[iz * per + x1], c = lat[z1 * per + ix], e = lat[z1 * per + x1];
      const k1 = b - a, k2 = c - a, k4 = a - b - c + e;
      d[o] = h(a + k1 * u + k2 * v + k4 * u * v);
      d[o + 1] = h(du * (k1 + k4 * v));
      d[o + 2] = h(dv * (k2 + k4 * u));
      d[o + 3] = one;
    }
  }
  const t = new THREE.DataTexture(d, n, n, THREE.RGBAFormat, THREE.HalfFloatType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

export const LIGHT = new THREE.Vector3(1.0, 0.57, 0.22);

export const COMMON = /* glsl */ `
precision highp float;
precision highp int;
uniform vec4 uOccR;
uniform vec4 uWind;
uniform vec4 uDay;
uniform sampler2D uOcc;
uniform vec2 uSunAz;
uniform vec3 uWB;
uniform float uExposure;
uniform vec4 uArc;
uniform vec4 uLamp;
uniform vec3 uLampDir;
uniform highp sampler2D uNoise;
uniform vec4 uBlob[${BLOBS}];
uniform sampler2D uZone;
uniform sampler2D uLand;
const vec3 LIGHT = vec3(${LIGHT.toArray().map((v) => v.toFixed(3)).join(', ')});
const vec3 BETA = vec3(8.6e-4, 1.0e-3, 1.12e-3);

uvec2 pcg(ivec2 p) {
  uvec2 v = uvec2(p + 1048576);
  v = v * 1664525u + 1013904223u;
  v.x += v.y * 1664525u; v.y += v.x * 1664525u;
  v ^= v >> 16u;
  v.x += v.y * 1664525u; v.y += v.x * 1664525u;
  v ^= v >> 16u;
  return v;
}
vec2 h22(ivec2 p) { return vec2(pcg(p)) * (1.0 / 4294967296.0); }
float h21(ivec2 p) { return h22(p).x; }
// Value noise with derivatives (value, d/dx, d/dy), from a 256-cell tile (noiseTexture).
vec3 nd(vec2 x) { return textureLod(uNoise, x * (1.0 / 256.0), 0.0).xyz; }
// Sum of turned octaves; those finer than a pixel (fp, in units of x) fade to their mean.
vec3 fbm(vec2 x, float fp, int n, float gain) {
  vec3 s = vec3(0.0);
  float a = 1.0, f = 1.0, tot = 0.0;
  mat2 r = mat2(1.0, 0.0, 0.0, 1.0);
  const mat2 R = mat2(0.7986, 0.6018, -0.6018, 0.7986);
  for (int i = 0; i < n; i++) {
    float k = 1.0 - smoothstep(0.25, 0.8, fp * f);
    vec3 v = vec3(0.5, 0.0, 0.0);
    if (k > 0.0) v = mix(v, nd(r * x * f + float(i) * 17.3), k);
    s.x += a * v.x;
    s.yz += a * f * (v.yz * r);
    tot += a; a *= gain; f *= 2.13; r = R * r;
  }
  return s / tot;
}
vec3 sky(vec3 d) {
  float up = clamp(d.y, 0.0, 1.0);
  float side = dot(normalize(d.xz + 1e-5), uSunAz) * (1.0 - up * up);
  // Brightest overhead (least gas in the way), redder and dimmer toward the horizon.
  vec3 c = mix(vec3(0.84, 0.41, 0.115), vec3(1.0, 0.57, 0.20), pow(up, 0.55));
  return c * uDay.rgb * (1.0 + uDay.w * side) * 0.62;
}
vec3 haze(vec3 col, vec3 toP) {
  float dist = length(toP);
  vec3 T = exp(-BETA * dist);
  vec3 d = toP / max(dist, 1e-3);
  return col * T + sky(normalize(vec3(d.x, 0.0, d.z))) * (1.0 - T);
}
// Share of the sky seen from p over the stones around it: x = even part, y = the Sun's side.
vec2 skyView(vec3 p) {
  vec2 q = (p.xz - uOccR.xy) / uOccR.z;
  float w = 1.0 - smoothstep(0.8, 0.97, max(abs(q.x), abs(q.y)));
  if (w <= 0.0) return vec2(1.0);
  vec2 acc = vec2(0.0), tot = vec2(0.0);
  for (int k = 0; k < 6; k++) {
    float a = float(k) * 1.047198 + 0.31;
    vec2 dir = vec2(cos(a), sin(a));
    float t = 0.0, r = 0.045;
    for (int s = 0; s < 3; s++) {
      float h = textureLod(uOcc, (q + dir * r / uOccR.z) * 0.5 + 0.5, 0.0).r + uOccR.w;
      t = max(t, (h - p.y - 0.007) / r);
      r *= 2.8;
    }
    float v = 1.0 / (1.0 + t * t);
    float ws = max(dot(dir, uSunAz), 0.0);
    acc += vec2(v, v * ws);
    tot += vec2(1.0, ws);
  }
  return mix(vec2(1.0), acc / tot, w);
}
// Sky hidden by the big things above the ground (soft, as there is no sharp light).
float blobs(vec3 p, vec3 n) {
  float k = 1.0;
  vec2 a = p.xz - uBlob[0].xz, b = p.xz - uBlob[1].xz;
  if (dot(a, a) > 40.0 && dot(b, b) > 25.0) return k;
  for (int i = 0; i < ${BLOBS}; i++) {
    vec3 d = uBlob[i].xyz - p;
    float q = dot(d, d) + 1e-4, r2 = uBlob[i].w * uBlob[i].w;
    if (q > r2 * 60.0) continue;
    k *= 1.0 - 0.9 * clamp(r2 / q, 0.0, 1.0) * clamp(dot(n, d) / sqrt(q) * 0.85 + 0.15, 0.0, 1.0);
  }
  return k;
}
// Diffuse light on a surface of normal n that sees vis of the sky.
vec3 lit(vec3 n, vec2 vis) {
  float even = (0.62 + 0.38 * n.y) * vis.x;
  float s = max(dot(n, normalize(vec3(uSunAz.x, 0.75, uSunAz.y))), 0.0) * vis.y;
  // Light bounced off the ground fills what the sky does not reach.
  return LIGHT * uDay.rgb * (0.55 * even + 0.75 * s + vec3(1.0, 0.8, 0.65) * 0.045);
}
// The walker's lamp: a wide warm beam with a brighter middle, and what the hot dusty gas spreads around it.
vec3 lampLight(vec3 p, vec3 n) {
  vec3 d = p - uLamp.xyz;
  float q = dot(d, d) + 0.05, l = sqrt(q), c = dot(d, uLampDir) / l;
  float beam = 0.35 * smoothstep(0.35, 0.8, c) + 0.65 * smoothstep(0.78, 0.97, c);
  return vec3(1.0, 0.80, 0.55) * uLamp.w * (beam * 13.0 / (3.0 + q) + 0.09 / (0.6 + q)) * (0.12 + max(-dot(n, d) / l, 0.0));
}
// Light of an electric arc, white and blue; with it, that of the lamp.
vec3 arc(vec3 p, vec3 n) {
  vec3 lamp = uLamp.w > 0.0 ? lampLight(p, n) : vec3(0.0);
  if (uArc.w <= 0.0) return lamp;
  vec3 d = uArc.xyz - p;
  float q = dot(d, d);
  return lamp + vec3(0.72, 0.86, 1.0) * uArc.w * (0.1 + max(dot(n, d) / sqrt(q + 1e-5), 0.0)) / (0.03 + q);
}
vec4 finish(vec3 c) {
  c *= uWB * uExposure;
  // A shoulder that keeps the hue of the bright sky (no burnt white).
  float m = max(c.r, max(c.g, c.b));
  c = mix(c / (1.0 + c * 0.7), c / (1.0 + m * 0.7), 0.6);
  c = pow(max(c, 0.0), vec3(1.0 / 2.2));
  return vec4(c + (h21(ivec2(gl_FragCoord.xy)) - 0.5) / 255.0, 1.0);
}
`;

const GROUND_HEIGHT = /* glsl */ `
uniform highp sampler2D uNear;
uniform highp sampler2D uFar;
// Cubic B-spline: (height, slope x, slope z, bedrock).
vec4 spline(highp sampler2D t, vec2 p, float cell, float n) {
  p = clamp(p / cell + n * 0.5, vec2(2.0), vec2(n - 4.0));
  ivec2 i = ivec2(floor(p));
  vec2 f = p - vec2(i), f2 = f * f, f3 = f2 * f;
  vec2 w[4]; vec2 g[4];
  w[0] = (1.0 - 3.0 * f + 3.0 * f2 - f3) / 6.0; g[0] = (-1.0 + 2.0 * f - f2) / 2.0;
  w[1] = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0;     g[1] = (-4.0 * f + 3.0 * f2) / 2.0;
  w[2] = (1.0 + 3.0 * f + 3.0 * f2 - 3.0 * f3) / 6.0; g[2] = (1.0 + 2.0 * f - 3.0 * f2) / 2.0;
  w[3] = f3 / 6.0; g[3] = f2 / 2.0;
  vec4 s = vec4(0.0);
  for (int b = 0; b < 4; b++) for (int a = 0; a < 4; a++) {
    vec2 v = texelFetch(t, i + ivec2(a - 1, b - 1), 0).rg;
    s += vec4(v.r * w[a].x * w[b].y, v.r * g[a].x * w[b].y / cell, v.r * w[a].x * g[b].y / cell, v.g * w[a].x * w[b].y);
  }
  return s;
}
vec4 groundAt(vec2 p) {
  float m = max(abs(p.x), abs(p.y));
  float w = 1.0 - smoothstep(190.0, 245.0, m);
  vec4 s = vec4(0.0);
  if (w > 0.0) s += w * spline(uNear, p, ${NEAR_CELL.toFixed(2)}, ${NEAR_N}.0);
  if (w < 1.0) s += (1.0 - w) * spline(uFar, p, ${FAR_CELL.toFixed(1)}, ${FAR_N}.0);
  return s;
}
`;

/** Colours (linear albedo) read off the Venera 13 panorama, relative to each other. */
const MATTER = /* glsl */ `
const vec3 SOIL = vec3(0.070, 0.055, 0.044);
const vec3 SLAB = vec3(0.235, 0.200, 0.158);
const vec3 DRIFT = SOIL * 2.3; // (fine sand in the air, lit from all sides)
// Low streams of sand: they wind over the ground in the gusts, a hand high at most, and thin out again.
float streams(vec2 p, float dist, float fp) {
  if (uWind.z < 0.05 || dist > 70.0) return 0.0;
  vec2 W = vec2(dot(p, uWind.xy), dot(p, vec2(-uWind.y, uWind.x)));
  W.y += 1.5 * (nd(vec2(W.x * 0.21 - uWind.w * 0.12, W.y * 0.16)).x - 0.5) + 0.35 * (nd(vec2((W.x - uWind.w) * 0.8, W.y * 0.7 + 40.0)).x - 0.5);
  float torn = nd(vec2((W.x - uWind.w * 1.1) * 0.55 + 90.0, W.y * 0.6)).x; // (they break off and begin anew)
  W.x -= uWind.w;
  float band = smoothstep(0.30, 0.62, nd(vec2(W.x * 0.09, W.y * 0.15 + 7.0)).x);
  if (band <= 0.0) return 0.0;
  // (Drawn out along the wind: threads within strands.)
  float thread = 0.55 * nd(vec2(W.x * 0.42, W.y * 1.9)).x + 0.30 * mix(0.5, nd(vec2(W.x * 0.9 + 31.0, W.y * 5.3)).x, 1.0 - smoothstep(0.06, 0.2, fp)) + 0.15 * mix(0.5, nd(vec2(W.x * 2.1 + 77.0, W.y * 13.0)).x, 1.0 - smoothstep(0.02, 0.07, fp));
  return band * smoothstep(0.44, 0.74, thread + 0.34 * (torn - 0.5)) * smoothstep(0.05, 0.7, uWind.z) * (1.0 - smoothstep(35.0, 70.0, dist));
}
// The land changes its hue over tens of metres: iron-red, pale ash, nearly black sand, a greenish grey. At the landing spot
// it is as the station saw it. (Which hue lies where is invented; all stay close to those of the panorama.)
vec3 landTint(vec2 p) { return texture2D(uLand, p / 1024.0 + 0.5).rgb * 2.0; }
#ifdef BAKE
vec3 landHue(vec2 p) {
  float on = smoothstep(26.0, 60.0, length(p));
  if (on <= 0.0) return vec3(1.0);
  vec2 q = p + 9.0 * (vec2(nd(p * 0.11).x, nd(p * 0.11 + 40.0).x) - 0.5) + 2.0 * (vec2(nd(p * 0.6).x, nd(p * 0.6 + 21.0).x) - 0.5);
  float a = nd(q * 0.019 + 3.0).x * 0.7 + nd(q * 0.061 + 50.0).x * 0.3, b = nd(q * 0.016 + 90.0).x * 0.7 + nd(q * 0.055 + 130.0).x * 0.3;
  vec3 c = mix(vec3(1.0), vec3(1.22, 0.92, 0.72), smoothstep(0.50, 0.66, a));
  c = mix(c, vec3(0.62, 0.64, 0.72), (1.0 - smoothstep(0.36, 0.50, a)) * 0.85);
  c = mix(c, vec3(1.45, 1.40, 1.28), smoothstep(0.56, 0.70, b) * 0.8);
  c = mix(c, vec3(0.96, 1.04, 0.90), (1.0 - smoothstep(0.32, 0.44, b)) * 0.7);
  return mix(vec3(1.0), c, on);
}
#endif
// Angular pieces: distance to the nearest edge (in cells), direction toward it, a random number of the piece.
vec4 shards(vec2 p) {
  ivec2 c = ivec2(floor(p));
  float d1 = 9.0, d2 = 9.0; vec2 a = vec2(0.0), b = vec2(0.0); float id = 0.0;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    ivec2 o = c + ivec2(i, j); vec2 h = h22(o + ivec2(17, 401)), q = vec2(o) + h - p; float d = dot(q, q);
    if (d < d1) { d2 = d1; b = a; d1 = d; a = q; id = fract(h.x * 7.3 + h.y * 3.1); } else if (d < d2) { d2 = d; b = q; }
  }
  vec2 e = b - a; float l = max(length(e), 1e-3);
  return vec4((d2 - d1) / (2.0 * l), e / l, id);
}
vec3 soilColor(vec2 p, float fp) {
  float a = fbm(p * 0.35, fp * 0.35, 4, 0.55).x, b = fbm(p * 9.0 + 40.0, fp * 9.0, 4, 0.7).x;
  return SOIL * (0.62 + 0.76 * a) * (0.62 + 0.76 * b);
}
`;

/** The five rocks of the loose stones (ROCKS in stones.ts), read in the frame of the stone itself. */
const ROCK = /* glsl */ `
// One plane of the stone: height of its relief 0..1, slope along the plane, and colour.
void rockPlane(vec2 p, int kind, float rnd, float fp, out vec3 h, out vec3 c, out float cav) {
  vec3 big = fbm(p * 4.3, fp * 4.3, 3, 0.55), mid = fbm(p * 21.0 + 9.0, fp * 21.0, 4, 0.72);
  // Folded noise: broken planes that meet in sharp arrises and in sharp dark grooves.
  float kb = big.x > 0.5 ? -1.0 : 1.0, km = mid.x > 0.5 ? -1.0 : 1.0, groove = 1.0 - min(1.0, 7.0 * abs(mid.x - 0.44)), arris = 1.0 - min(1.0, 9.0 * abs(mid.x - 0.56));
  vec2 g = big.yz * 4.3 * 0.030 * kb + mid.yz * 21.0 * (0.004 + 0.012 * km);
  float speck = fbm(p * 210.0, fp * 210.0, 2, 0.8).x;
  float sharp = 1.0 - smoothstep(0.006, 0.03, fp);
  cav = mix(0.62, 1.08, smoothstep(0.30, 0.56, mid.x)) * (1.0 - 0.42 * groove * sharp) + 0.16 * arris * sharp;
  if (kind == 0) {
    // Platy, pale: thin beds standing out and falling back.
    vec3 l1 = nd(vec2(p.x * 2.1, p.y * 34.0 + 2.2 * big.x)), l2 = nd(vec2(p.x * 5.0 + 9.0, p.y * 105.0 + 5.0 * big.x));
    float k1 = 1.0 - smoothstep(0.007, 0.022, fp), k2 = 1.0 - smoothstep(0.002, 0.007, fp);
    g.y += l1.z * 34.0 * 0.0055 * k1 + l2.z * 105.0 * 0.0010 * k2;
    cav *= mix(1.0, 0.62 + 0.6 * l1.x, k1) * mix(1.0, 0.78 + 0.4 * l2.x, k2);
    c = mix(vec3(0.235, 0.195, 0.150), vec3(0.165, 0.128, 0.094), smoothstep(0.4, 0.66, l1.x * k1 + 0.5 * (1.0 - k1)));
    c = mix(c, vec3(0.185, 0.108, 0.064), 0.7 * smoothstep(0.54, 0.7, big.x));
  } else if (kind == 1) {
    // Dark lava: gas bubbles of two sizes, some of them filled; rusty where it has lain longest.
    vec3 a = nd(p * 46.0 + 3.0 * big.x), b = nd(p * 121.0 + 40.0);
    float k1 = 1.0 - smoothstep(0.005, 0.018, fp), k2 = 1.0 - smoothstep(0.002, 0.007, fp), many = smoothstep(0.30, 0.60, nd(p * 3.0 + 60.0).x);
    float p1 = smoothstep(0.60, 0.72, a.x) * k1 * many, p2 = smoothstep(0.62, 0.74, b.x) * k2 * (0.4 + 0.6 * many);
    g -= a.yz * 46.0 * 0.0060 * smoothstep(0.54, 0.66, a.x) * (1.0 - smoothstep(0.74, 0.84, a.x)) * k1 * many + b.yz * 121.0 * 0.0016 * smoothstep(0.56, 0.68, b.x) * k2;
    cav *= (1.0 - 0.68 * p1) * (1.0 - 0.55 * p2);
    c = mix(vec3(0.082, 0.077, 0.078), vec3(0.128, 0.113, 0.103), big.x);
    c = mix(c, vec3(0.150, 0.080, 0.046), 0.75 * smoothstep(0.50, 0.68, nd(p * 2.3 + 21.0).x));
    c = mix(c, vec3(0.30, 0.28, 0.24), 0.8 * p2 * step(0.72, nd(p * 11.0 + 5.0).x));
  } else if (kind == 2) {
    // Rubble grown together: angular pieces of other rocks in a dark ground mass.
    float f1 = 1.0 - smoothstep(0.012, 0.035, fp);
    c = vec3(0.128, 0.098, 0.073);
    if (f1 > 0.0) {
      vec4 q = shards(p * 15.0 + 0.8 * (big.yz * 0.1 + vec2(mid.x, speck) - 0.5));
      float body = smoothstep(0.05, 0.13, q.x - 0.42 * fract(q.w * 5.7) * fract(q.w * 5.7)), pick = fract(q.w * 13.1);
      vec3 of = pick < 0.3 ? vec3(0.235, 0.205, 0.160) : pick < 0.55 ? vec3(0.090, 0.084, 0.084) : pick < 0.8 ? vec3(0.170, 0.096, 0.060) : vec3(0.168, 0.165, 0.128);
      c = mix(c, mix(c, of, body), f1);
      g -= q.yz * 0.55 * exp(-abs(q.x - 0.13) * 13.0) * f1;
      cav *= mix(1.0, 0.58 + 0.48 * body, f1);
    }
  } else if (kind == 3) {
    // Worn by blown sand: flutes along the wind, a thin dark skin broken through in patches.
    vec3 l = nd(vec2(p.x * 7.0, p.y * 29.0 + 3.0 * big.x)); float k = 1.0 - smoothstep(0.008, 0.026, fp);
    g += vec2(l.y * 7.0, l.z * 29.0) * 0.0070 * k;
    cav *= mix(1.0, 0.68 + 0.52 * l.x, k);
    float skin = smoothstep(0.40, 0.52, big.x * 0.6 + mid.x * 0.4);
    c = mix(vec3(0.255, 0.200, 0.140), vec3(0.128, 0.084, 0.058), skin);
    cav *= mix(1.06, 1.0, skin);
  } else {
    // Grey-green, split: pale veins, some along the cracks.
    float v1 = abs(fbm(p * vec2(3.1, 5.3) + 11.0, fp * 5.3, 3, 0.45).x - 0.5), v2 = abs(fbm(p * vec2(9.0, 5.0) + 47.0, fp * 9.0, 3, 0.45).x - 0.5), wd = 0.011 + 2.0 * fp;
    float vein = (1.0 - smoothstep(wd * 0.5, wd, v1)) * min(1.0, 0.022 / wd) * smoothstep(0.35, 0.6, nd(p * 2.0 + 33.0).x), crack = (1.0 - smoothstep(0.004, 0.010 + 3.0 * fp, v2)) * min(1.0, 0.012 / (0.008 + 3.0 * fp));
    c = mix(vec3(0.150, 0.146, 0.112), vec3(0.108, 0.106, 0.092), smoothstep(0.35, 0.65, big.x));
    c = mix(c, vec3(0.37, 0.335, 0.275), 0.85 * vein);
    cav *= 1.0 - 0.6 * crack;
  }
  c *= (0.62 + 0.76 * mid.x) * (0.66 + 0.68 * speck);
  h = vec3(g, 0.0);
}
// The stone at q (m, its own frame), face normal m: colour; rough = what the relief adds to the normal.
vec3 rockFace(vec3 q, vec3 m, int kind, float rnd, float fp, out vec3 rough, out float cav) {
  vec3 w = abs(m); w = w * w * w; w *= w; w /= w.x + w.y + w.z;
  w = max(w - 0.24, 0.0); w /= w.x + w.y + w.z; // (mostly one plane is read, two near an arris)
  vec3 c = vec3(0.0), h, k; float v; rough = vec3(0.0); cav = 0.0;
  if (w.x > 0.0) { rockPlane(q.zy, kind, rnd, fp, h, k, v); c += w.x * k; cav += w.x * v; rough -= w.x * vec3(0.0, h.y, h.x); }
  if (w.y > 0.0) { rockPlane(q.xz + 31.0, kind == 0 ? 3 : kind, rnd, fp, h, k, v); c += w.y * k; cav += w.y * v; rough -= w.y * vec3(h.x, 0.0, h.y); }
  if (w.z > 0.0) { rockPlane(q.xy + 57.0, kind, rnd, fp, h, k, v); c += w.z * k; cav += w.z * v; rough -= w.z * vec3(h.x, h.y, 0.0); }
  rough *= 1.35;
  return c * (0.86 + 0.28 * rnd);
}
`;

/** Rock and sediment of the dried-up lake: hues of Petra (measured on photographs), greyed and darkened toward the slabs and soil of the plain. */
export const PETRA = /* glsl */ `
const vec3 CREAM = vec3(0.250, 0.200, 0.148), ROSE = vec3(0.185, 0.128, 0.092), BRICK = vec3(0.142, 0.085, 0.060), WINE = vec3(0.094, 0.062, 0.049), OCHRE = vec3(0.200, 0.148, 0.092);
// Colour of the bed at height b (m, bent by the noise around); red = how much iron it holds, 0..1.
vec3 petra(float b, float along, float red, float fp) {
  float a1 = nd(vec2(b * 0.55 + 3.0, along * 0.035)).x, a2 = nd(vec2(b * 2.3 + 40.0, along * 0.06)).x, a3 = nd(vec2(b * 9.0 + 80.0, along * 0.16)).x;
  a2 = mix(a2, 0.5, smoothstep(0.1, 0.3, fp)); a3 = mix(a3, 0.5, smoothstep(0.025, 0.08, fp));
  float k = a1 * 0.5 + a2 * 0.34 + a3 * 0.16 + (red - 0.5) * 0.52;
  vec3 c = mix(CREAM, ROSE, smoothstep(0.36, 0.50, k));
  c = mix(c, BRICK, smoothstep(0.52, 0.64, k));
  c = mix(c, WINE, 0.8 * smoothstep(0.70, 0.80, k));
  c = mix(c, OCHRE, 0.75 * smoothstep(0.60, 0.72, nd(vec2(b * 1.3 + 90.0, along * 0.05)).x) * (1.0 - smoothstep(0.55, 0.7, k)));
  // Thin rims where the iron came out of solution.
  float r = nd(vec2(b * 5.2 + 13.0, along * 0.1)).x, w = 0.02 + fp * 4.0;
  return c * (1.0 - 0.42 * (1.0 - smoothstep(w * 0.5, w * 1.5, abs(r - 0.5))) * min(1.0, 0.035 / w));
}
// Polygons of a dried crust: distance to the nearest crack (in cells), direction toward it, a random number of the plate.
vec4 plates(vec2 p) {
  ivec2 c = ivec2(floor(p));
  float d1 = 9.0, d2 = 9.0; vec2 a = vec2(0.0), b = vec2(0.0); float id = 0.0;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    ivec2 o = c + ivec2(i, j); vec2 h = h22(o + ivec2(71, 233)), q = vec2(o) + 0.08 + 0.84 * h - p; float d = dot(q, q);
    if (d < d1) { d2 = d1; b = a; d1 = d; a = q; id = fract(h.x * 7.3 + h.y * 3.1); } else if (d < d2) { d2 = d; b = q; }
  }
  vec2 e = b - a; float l = max(length(e), 1e-3);
  return vec4((d2 - d1) / (2.0 * l), e / l, id);
}
`;

export const GRIT_CELLS = 128;
export const gritMaps = { uGritA: { value: null as THREE.Texture | null }, uGritB: { value: null as THREE.Texture | null } };

/** Angular grit drawn once into a seamless tile of 128 x 128 cells; mipmaps then keep it calm at any distance. */
export function bakeGrit(renderer: THREE.WebGLRenderer): void {
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  quad.frustumCulled = false;
  const sc = new THREE.Scene().add(quad), cam = new THREE.Camera();
  {
    // (Beyond half a kilometre the map is mirrored: nobody gets there to see it.)
    const mat = new THREE.ShaderMaterial({
      defines: { BAKE: 1 },
      uniforms: { ...shared },
      vertexShader: 'varying vec2 vU; void main(){ vU = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: `${COMMON} ${MATTER} varying vec2 vU; void main() { gl_FragColor = vec4(landHue((vU - 0.5) * 1024.0) * 0.5, 1.0); }`,
      depthTest: false, blending: THREE.NoBlending,
    });
    const rt = new THREE.WebGLRenderTarget(2048, 2048, { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, wrapS: THREE.MirroredRepeatWrapping, wrapT: THREE.MirroredRepeatWrapping, depthBuffer: false });
    quad.material = mat;
    renderer.setRenderTarget(rt);
    renderer.render(sc, cam);
    renderer.setRenderTarget(null);
    shared.uLand.value = rt.texture;
    mat.dispose();
  }
  for (const part of [0, 1]) {
    const mat = new THREE.ShaderMaterial({
      uniforms: { ...shared },
      vertexShader: 'varying vec2 vU; void main(){ vU = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: `${COMMON}
        varying vec2 vU;
        void main() {
          vec2 p = vU * ${GRIT_CELLS}.0;
          ivec2 c = ivec2(floor(p));
          float top = 0.0, shade = 1.0, rnd = 1.0, srnd = 1.0, tone = 0.0;
          vec2 sl = vec2(0.0);
          for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
            ivec2 o = c + ivec2(i, j), id = o & ${GRIT_CELLS - 1};
            vec2 a = h22(id + ivec2(3, 9)), b = h22(id + ivec2(415, 91)), r = h22(id + ivec2(37, 721));
            vec2 d = p - vec2(o) - a;
            float R = 0.13 + 0.32 * b.x * b.x, an = b.y * 6.2832, e = 0.0;
            vec2 g = vec2(0.0);
            // Outline cut by five planes at irregular angles.
            for (int q = 0; q < 5; q++) {
              float t = an + (float(q) + 0.7 * h21(id + ivec2(q * 131, 511))) * 1.2566;
              vec2 n = vec2(cos(t), sin(t));
              float v = dot(d, n) * (0.85 + 0.6 * h21(id + ivec2(977, q * 173)));
              if (v > e) { e = v; g = n; }
            }
            if (e >= R) {
              // Dark line where a chip meets the soil: no sky is seen from there.
              float s = 0.40 + 0.60 * smoothstep(1.0, 1.6, e / R);
              if (s < shade) { shade = s; srnd = r.x; }
              continue;
            }
            float q = e / R, h = R * smoothstep(1.0, 0.45, q);
            if (h >= top) { top = h; rnd = r.x; tone = 0.45 + 1.3 * r.y * r.y; sl = -g * 1.5 * smoothstep(0.35, 0.75, q); }
          }
          float c1 = top > 0.0 ? 1.0 : 0.0;
          gl_FragColor = ${part ? 'vec4(c1 > 0.0 ? 1.0 : shade, c1 > 0.0 ? rnd : srnd, 0.0, 1.0)' : 'vec4(sl * c1 / 3.2 + 0.5, tone * c1 * 0.5, c1)'};
        }`,
      depthTest: false,
      blending: THREE.NoBlending,
    });
    const rt = new THREE.WebGLRenderTarget(2048, 2048, { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, anisotropy: part ? 1 : 4, depthBuffer: false });
    quad.material = mat;
    renderer.setRenderTarget(rt);
    renderer.render(sc, cam);
    renderer.setRenderTarget(null);
    (part ? gritMaps.uGritB : gritMaps.uGritA).value = rt.texture;
    mat.dispose();
  }
}

/** Gravel on whatever is level: the soil, and the tops of the rock. */
const GRIT = /* glsl */ `
      uniform sampler2D uGritA; uniform sampler2D uGritB;
      // Baked grit (bakeGrit), one layer: slope x, slope z, tone (each times the cover), cover; shade = sky lost beside chips.
      vec4 grit(vec2 p, float cell, float turn, float dens, out float shade) {
        float c = cos(turn), s = sin(turn);
        vec2 u = vec2(c * p.x + s * p.y, c * p.y - s * p.x) / (cell * ${GRIT_CELLS}.0);
        vec4 a = texture2D(uGritA, u), b = texture2D(uGritB, u);
        float on = smoothstep(-0.03, 0.03, dens - b.y) * step(0.002, dens);
        shade = mix(1.0, b.x, on);
        a.xy = (a.xy - 0.5) * 3.2;
        a.z *= 2.0;
        return vec4(c * a.x - s * a.y, s * a.x + c * a.y, a.z, a.w) * on;
      }
`;
export const groundMaterial = (): THREE.ShaderMaterial =>
  new THREE.ShaderMaterial({
    uniforms: { ...shared, ...gritMaps, uCell: { value: 1 }, uCtr: { value: new THREE.Vector2() }, uHalf: { value: 1 }, uInner: { value: new THREE.Vector4(0, 0, 0, 0) } },
    vertexShader: /* glsl */ `
      ${GROUND_HEIGHT}
      uniform float uCell; uniform float uHalf; uniform vec2 uCtr;
      varying vec3 vP; varying vec4 vG;
      void main() {
        vec2 g = position.xz;
        vec2 p = uCtr + g * uCell;
        // Toward its edge each ring slides onto the grid of the next, coarser one: no cracks.
        vec2 e = abs(g) * uCell / uHalf;
        float m = smoothstep(0.68, 0.935, max(e.x, e.y));
        p -= mod(g, 2.0) * uCell * m;
        vG = groundAt(p);
        vP = vec3(p.x, vG.x, p.y);
        gl_Position = projectionMatrix * viewMatrix * vec4(vP, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      ${COMMON}
      ${MATTER}
      ${PETRA}
      ${CRUST_GLSL}
      uniform vec4 uInner;
      varying vec3 vP; varying vec4 vG;
      ${GRIT}
      void main() {
        if (max(abs(vP.x - uInner.x), abs(vP.z - uInner.y)) < uInner.z) discard;
        vec3 toP = vP - cameraPosition;
        float dist = length(toP);
        vec2 p = vP.xz;
        float fp = length(fwidth(p)) * 0.7;
        vec2 sl = vG.yz;
        vec3 lump = fbm(p * 2.6, fp * 2.6, 5, 0.62);
        sl += lump.yz * 2.6 * 0.035;
        vec3 fine = fbm(p * 70.0, fp * 70.0, 3, 0.7);
        sl += fine.yz * 0.10;
        vec3 land = landTint(p), alb = soilColor(p, fp) * land;
        vec4 zone = texture2D(uZone, p / 512.0 + 0.5);
        // Sand: paler, combed by the slow heavy wind into ripples a hand wide that fork and fade.
        float sand = zone.x;
        if (sand > 0.0) {
          vec3 w1 = nd(p * 0.42), w2 = nd(p * 1.6 + 9.0);
          float ph = dot(p, uWind.xy) * 4.6 + 3.4 * w1.x + 0.9 * w2.x;
          float on = sand * (1.0 - smoothstep(0.15, 0.45, fp * 5.0)) * smoothstep(0.2, 0.6, nd(p * 0.31 + 30.0).x);
          sl += uWind.xy * (cos(6.28318 * ph) + 0.3 * cos(12.5664 * ph + 0.8)) * 0.17 * on;
          alb *= 1.0 + sand * (0.32 + 0.10 * on * sin(6.28318 * ph));
        }
        alb *= 1.0 - 0.18 * zone.y;
        // The dried-up lake: rings of old shorelines, then a pale crust split into plates.
        float lake = zone.w, plain = 1.0, gap = 1.0, over = 0.0;
        if (lake > 0.004) {
          vec3 n1 = fbm(p * 0.21, fp * 0.21, 4, 0.55), n2 = fbm(p * 1.7 + 60.0, fp * 1.7, 4, 0.6);
          float ring = lake * 7.5 + 0.9 * (n1.x - 0.5) + 0.22 * (n2.x - 0.5);
          vec3 shore = petra(ring, 3.0 + p.x * 0.4, 0.62 - 0.35 * lake, fp * 0.2);
          float bed = smoothstep(0.66, 0.84, lake + 0.10 * (n1.x - 0.5) + 0.05 * (n2.x - 0.5));
          // Salt and pale silt dried last, in the lowest hollows; blown dust stains the rest.
          vec3 crust = mix(mix(ROSE, CREAM, 0.62) * 0.74, CREAM * 1.12, smoothstep(0.40, 0.62, n1.x + 0.25 * (n2.x - 0.5)));
          crust = mix(crust, mix(BRICK, ROSE, 0.55), 0.55 * smoothstep(0.52, 0.72, nd(p * 0.13 + 77.0).x));
          vec3 c = mix(shore * 0.8, crust, bed) * (0.80 + 0.40 * n2.x) * (0.72 + 0.56 * fine.x);
          // (It comes out from under the soil of the plain little by little, in patches.)
          float cover = smoothstep(0.0, 1.0, clamp(lake * 1.25 + 0.9 * lake * (1.0 - lake) * (2.0 * n1.x + n2.x - 1.5) * 2.0, 0.0, 1.0));
          c = mix(c, alb * 1.35, 0.42 * (1.0 - bed));
          float on = smoothstep(0.55, 0.8, lake + 0.12 * (n2.x - 0.5));
          if (on > 0.0) {
            // Curled plates (crust.ts): near the camera they are bodies, and here is only the floor under them; farther off
            // they are drawn: tilted, dished, with a lit rim and a gap in shadow.
            Plate P = plateAt(p + 0.13 * (vec2(nd(p * 3.1).x, nd(p * 3.1 + 47.0).x) - 0.5) + 0.045 * (vec2(nd(p * 11.0).x, nd(p * 11.0 + 47.0).x) - 0.5));
            float body = 1.0 - smoothstep(${(0.74 * CRUST_REACH).toFixed(1)}, ${(0.9 * CRUST_REACH).toFixed(1)}, dist), f2 = fp * 1.2;
            float there = step(crustGone(lake), P.rnd.y) * P.whole * on, wide = 0.005 + 0.006 * P.rnd.x;
            float cut = (1.0 - smoothstep(wide, wide * 1.4 + f2, P.edge)) * min(1.0, wide * 2.2 / (f2 + 1e-4));
            float shown = there * (1.0 - body), seen = 1.0 - smoothstep(0.03, 0.14, fp);
            // The floor: finer flakes of the layer below, darker, dusty.
            vec4 B = plates(p / 0.13 + 19.0 + 0.5 * vec2(nd(p * 9.0).x, nd(p * 9.0 + 31.0).x));
            float fineB = 1.0 - smoothstep(0.004, 0.02, fp), dB = B.x * 0.13, cB = (1.0 - smoothstep(0.003, 0.006 + f2, dB)) * min(1.0, 0.008 / (f2 + 1e-4));
            // (Dust has drifted over a good part of it.)
            float bare = smoothstep(0.42, 0.62, nd(p * 1.3 + 51.0).x * 0.7 + nd(p * 4.7 + 13.0).x * 0.3);
            cB *= bare; fineB *= 0.25 + 0.75 * bare;
            vec3 below = c * (0.62 + 0.30 * (B.w - 0.5) * fineB) * (1.0 - 0.55 * cB);
            vec2 slB = (B.yz * 0.35 * exp(-dB / 0.015) + (vec2(B.w, fract(B.w * 7.7)) - 0.5) * 0.35) * fineB;
            float rim = exp(-max(P.edge - wide, 0.0) / 0.045);
            vec2 tilt = (vec2(P.rnd.x, fract(P.rnd.y * 17.3)) - 0.5) * 0.10;
            vec3 top = crustColor(p, P.rnd, rim * seen, fp);
            over = 0.24 * (1.0 - body) * on; // (this is their top: they do not shade it)
            sl *= 1.0 - 0.55 * on;
            sl += mix(slB * on, tilt * seen + P.to * (0.14 * rim * (0.4 + P.rnd.x) + 0.03) * seen, shown);
            // (Under the bodies little light comes in.)
            c = mix(c, mix(below, top, shown), on);
            gap = (1.0 - 0.78 * cut * shown) * (1.0 - 0.40 * there * body * smoothstep(0.0, 0.10, P.edge)) * mix(1.0, 0.86, on * (1.0 - shown));
          }
          alb = mix(alb, c, cover);
          plain = 1.0 - 0.94 * smoothstep(0.25, 0.75, lake);
        }
        // Sand that settled in the lee of the stones: tails drawn out along the wind.
        float tail = 0.0;
        vec2 oq = (p - uOccR.xy) / uOccR.z;
        float oin = (1.0 - smoothstep(0.75, 0.92, max(abs(oq.x), abs(oq.y)))) * plain;
        if (oin > 0.0 && dist < 14.0) {
          vec2 wob = 0.05 * (vec2(nd(p * 6.0).x, nd(p * 6.0 + 17.0).x) - 0.5);
          for (int k = 0; k < 5; k++) {
            float r = 0.05 + 0.055 * float(k * (k + 2));
            float h = textureLod(uOcc, (oq + (wob - uWind.xy * r) / uOccR.z) * 0.5 + 0.5, 0.0).r + uOccR.w - vP.y;
            tail = max(tail, smoothstep(0.012, 0.05 + 0.10 * r, h - 0.17 * r + 0.03 * (fine.x - 0.5)) * step(h, 1.2) * (1.0 - r / 2.2));
          }
          tail *= oin * (1.0 - zone.z) * (1.0 - smoothstep(9.0, 14.0, dist));
          alb = mix(alb, SOIL * land * (1.65 + 0.5 * fine.x), 0.62 * tail);
        }
        // Grit in patches, denser around the outcrops.
        float dens = 0.34 + 0.45 * smoothstep(0.35, 0.7, nd(p * 0.9 + 3.0).x) + 0.2 * vG.w;
        dens = dens * (1.0 - 0.85 * sand) * (1.0 - 0.8 * tail) * plain + 0.25 * zone.y;
        float farK = smoothstep(7.0, 10.0, dist); // (nearer, real pebbles lie here)
        float ao = 1.0, sh;
        vec4 g = grit(p, 0.024, 0.5, dens, sh); ao *= sh;
        vec4 g2 = grit(p + 7.0, 0.052, 1.9, dens * 0.8, sh); ao *= sh;
        g = mix(g, g2, g2.w);
        if (farK > 0.0) {
          g2 = grit(p + 19.0, 0.13, 2.7, dens * 0.85 * farK, sh); ao *= sh; g = mix(g, g2, g2.w);
          g2 = grit(p + 31.0, 0.37, 4.1, dens * 0.55 * smoothstep(32.0, 42.0, dist), sh); ao *= sh; g = mix(g, g2, g2.w);
        }
        float cov = clamp(g.w, 0.0, 1.0);
        sl = sl * (1.0 - 0.6 * cov) + g.xy;
        alb = mix(alb, mix(alb, SLAB * 0.62 * land, 0.38) * g.z / max(cov, 0.05), cov);
        ao = mix(ao, 1.0, cov) * gap;
        // Bedrock too far away to be built of slabs: pale broken patches.
        float slabFar = smoothstep(${TOUCH ? '58.0, 80.0' : '95.0, 125.0'}, dist) * (1.0 - smoothstep(0.1, 0.4, lake));
        if (slabFar > 0.0) {
          vec3 n1 = fbm(p * 0.7, fp * 0.35, 5, 0.85);
          float wd = 0.06 + 0.25 * smoothstep(0.3, 4.0, fp);
          float s = smoothstep(0.66 - wd, 0.66 + wd, n1.x * 0.75 + vG.w * 0.36) * slabFar;
          alb = mix(alb, SLAB * land * (0.6 + 0.5 * n1.x), s * 0.6);
        }
        float stream = streams(p, dist, fp) * (1.0 - smoothstep(0.1, 0.5, zone.z)) * (1.0 - 0.5 * sand);
        alb = mix(alb, DRIFT, 0.62 * stream);
        sl *= 1.0 - 0.6 * stream; ao = mix(ao, 1.0, 0.6 * stream);
        vec3 n = normalize(vec3(-sl.x, 1.0, -sl.y));
        vec2 vis = skyView(vP + vec3(0.0, 0.006 * cov + over, 0.0)) * ao * blobs(vP, vec3(0.0, 1.0, 0.0)) * (1.0 - zone.z);
        gl_FragColor = finish(haze(alb * (lit(n, vis) + arc(vP, n)), toP));
      }`,
  });

/** Slabs, stones and hardware. aInfo: x = height above the soil (m), y = random of the stone, z = kind (0 rock, 1 metal, 2 paint). */
/** own: instanced boulders that carry the grain of their kind (ROCKS in stones.ts); a program apart, the rest need not pay for it. */
export const stoneMaterial = (fadeR = 0, own = false): THREE.ShaderMaterial =>
  new THREE.ShaderMaterial({
    defines: own ? { OWN: 1 } : {},
    uniforms: { ...shared, uFade: { value: fadeR } },
    vertexShader: /* glsl */ `
      attribute vec3 aInfo;
      attribute vec3 aTint;
      uniform float uFade;
      #ifdef OWN
        flat varying mat3 vRot; flat varying float vKind; varying vec3 vM;
      #endif
      varying vec3 vP; varying vec3 vN; varying vec3 vI; varying vec3 vC; varying vec3 vL;
      void main() {
        vec3 q = position; vec3 n = normal;
        vI = aInfo; vC = aTint;
        #ifdef USE_INSTANCING
          vec3 o = instanceMatrix[3].xyz;
          float k = 1.0;
          if (uFade > 0.0) k = 1.0 - smoothstep(0.82 * uFade, 0.98 * uFade, distance(o.xz, cameraPosition.xz));
          vec3 rel = mat3(instanceMatrix) * q;
          vI.x = (rel.y / length(instanceMatrix[0].xyz) + 0.32) * 0.06; // (soil only around its foot)
          vI.y = fract(o.x * 7.31 + o.z * 3.77);
          #ifdef OWN
          // (A stone of a kind of its own carries its grain with it, whichever way it lies.)
          vKind = aInfo.y;
          vec3 size = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
          vRot = mat3(instanceMatrix[0].xyz / size.x, instanceMatrix[1].xyz / size.y, instanceMatrix[2].xyz / size.z);
          vec3 own = position * size + floor(vI.y * 89.0) * vec3(1.37, 2.11, 0.73); vM = normal / size;
          #endif
          q = o + rel * k;
          vec3 s2 = vec3(dot(instanceMatrix[0].xyz, instanceMatrix[0].xyz), dot(instanceMatrix[1].xyz, instanceMatrix[1].xyz), dot(instanceMatrix[2].xyz, instanceMatrix[2].xyz));
          n = mat3(instanceMatrix) * (n / s2);
        #endif
        #ifdef OWN
          vL = own;
        #else
          vL = aInfo.z > 0.5 ? position : q;
        #endif
        vec4 w = modelMatrix * vec4(q, 1.0);
        vP = w.xyz; vN = normalize(mat3(modelMatrix) * n);
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */ `
      ${COMMON}
      ${MATTER}
      ${ROCK}
      #ifdef OWN
        flat varying mat3 vRot; flat varying float vKind; varying vec3 vM;
      #endif
      varying vec3 vP; varying vec3 vN; varying vec3 vI; varying vec3 vC; varying vec3 vL;
      uniform highp sampler2D uNear;
      // 0 for what stands on the roof of a passage: the map knows only the floor below, and the dark there.
      float below(vec3 p) { return 1.0 - smoothstep(2.4, 3.2, p.y - texelFetch(uNear, ivec2(p.xz / ${NEAR_CELL.toFixed(2)}) + ${NEAR_N / 2}, 0).r); }
      void main() {
        vec3 toP = vP - cameraPosition;
        vec3 n = normalize(vN);
        #ifndef OWN
        if (vI.z > 0.5) {
          if (!gl_FrontFacing) n = -n;
          vec2 vis = vec2(1.0);
          if (vP.y - uOccR.w < 0.35) vis = skyView(vP + n * 0.02);
          vis *= 1.0 - 0.85 * texture2D(uZone, vP.xz / 512.0 + 0.5).b * below(vP);
          vec3 v = normalize(toP), r = reflect(v, n);
          vec3 refl = r.y > 0.0 ? sky(r) : LIGHT * uDay.rgb * SOIL * 1.4;
          float fr = pow(1.0 - clamp(dot(-v, n), 0.0, 1.0), 4.0);
          float m = vI.z > 1.5 ? 0.02 : 0.30;
          // Metal dulled by the descent and hot dust, no mirror finish.
          float d1 = fbm(vL.xz * 9.0 + vL.y * 5.0, 0.0, 4, 0.6).x;
          vec3 alb = vC * (0.62 + 0.6 * d1);
          float d2 = fbm(vL.zy * 3.1 + vL.x * 4.0 + 20.0, 0.0, 3, 0.6).x;
          alb *= mix(vec3(1.0), mix(vec3(1.05, 0.82, 0.55), vec3(0.72, 0.74, 0.86), d1), 0.75 * smoothstep(0.35, 0.65, d2));
          alb = mix(alb, SOIL * 1.7, 0.6 * smoothstep(0.45, 0.62, d2 * 0.6 + d1 * 0.5) * clamp(0.35 + n.y, 0.0, 1.0));
          // Scraped by a fall (kind between metal and paint): bright bare streaks and grey bruises.
          float worn = vI.z < 1.45 ? clamp((vI.z - 1.0) / 0.4, 0.0, 1.0) : 0.0;
          if (worn > 0.01) {
            // Straight scores in a few directions, each only where the skin lies along it; short, thin, in clusters.
            vec3 face = normalize(cross(dFdx(vL), dFdy(vL)));
            float fp = length(fwidth(vL)), cut = 0.0, patchy = fbm(vL.xz * 13.0 + vL.y * 9.0, 0.0, 3, 0.6).x;
            for (int k = 0; k < 3; k++) {
              float t = 0.5 + (k == 0 ? 0.0 : k == 1 ? 0.31 : -0.74) + 0.9 * (nd(vL.xz * 3.0 + 9.0 * float(k)).x - 0.5);
              vec3 a = vec3(cos(t), 0.2 * float(k) - 0.25, sin(t)); a = normalize(a);
              vec3 b = normalize(cross(face, a));
              float flat1 = 1.0 - smoothstep(0.35, 0.7, abs(dot(face, a)));
              float line = nd(vec2(dot(vL, a) * 190.0 + 37.0 * float(k), dot(vL, b) * 7.0 + 11.0 * float(k))).x;
              float here = smoothstep(0.55, 0.72, nd(vL.xz * 8.0 + vL.y * 6.0 + 23.0 * float(k)).x + 0.25 * worn - 0.1);
              cut += smoothstep(0.80, 0.93, line) * here * flat1;
            }
            cut = min(cut, 1.0) * (1.0 - smoothstep(0.004, 0.012, fp));
            alb = mix(alb, vec3(0.10, 0.09, 0.08), 0.55 * worn * smoothstep(0.45, 0.66, patchy));
            alb = mix(alb, vec3(0.52, 0.50, 0.47), 0.6 * cut * smoothstep(0.05, 0.5, worn));
          }
          vec3 c = alb * (lit(n, vis) + arc(vP, n)) + refl * (m + 0.25 * fr) * vis.x * (0.5 + 0.8 * d1) * (vI.z > 1.5 ? vec3(1.0) : vC * 1.6);
          // The two large eyes are the lamp's windows: they glow while it burns.
          if (uLamp.w > 0.0) {
            vec3 e = vP - uLamp.xyz; float along = dot(e, uLampDir);
            float aside = abs(dot(e, normalize(vec3(uLampDir.z, 0.0, -uLampDir.x)))) - 0.075, high = length(e - uLampDir * along); high = sqrt(max(high * high - (aside + 0.075) * (aside + 0.075), 0.0));
            c += vec3(1.0, 0.82, 0.58) * uLamp.w * 1.6 * (1.0 - smoothstep(0.042, 0.052, length(vec2(aside, high)))) * smoothstep(-0.12, -0.02, along) * smoothstep(-0.1, 0.3, dot(n, uLampDir));
          }
          gl_FragColor = finish(haze(c, toP));
          return;
        }
        #endif
        #ifdef OWN
        {
          vec3 m = normalize(vM), rough = vec3(0.0), alb; float cav = 1.0, fp = length(fwidth(vL)) * 0.6;
          alb = rockFace(vL, m, int(vKind + 0.5) - 1, vI.y, fp, rough, cav) * vC;
          alb *= mix(vec3(1.0), landTint(vP.xz), 0.45);
          n = normalize(n + vRot * rough);
          // Dust on what looks up, soil about the foot.
          float up = smoothstep(0.55, 0.95, n.y + 0.35 * (cav - 0.7)), foot = 1.0 - smoothstep(0.0, 0.016, vI.x - 0.012 * cav);
          alb = mix(alb, soilColor(vP.xz, fp) * 1.25 * landTint(vP.xz), clamp(max(0.34 * up, 0.85 * foot), 0.0, 0.9));
          vec2 vis = skyView(vP + vec3(n.x * 0.035, 0.013, n.z * 0.035)) * blobs(vP, n);
          vis *= mix(0.40, 1.0, smoothstep(-0.6, 0.6, n.y)) * cav * (1.0 - texture2D(uZone, vP.xz / 512.0 + 0.5).b);
          gl_FragColor = finish(haze(alb * (lit(n, vis) + arc(vP, n)), toP));
        }
        #else
        // Rock texture on the plane the face looks along.
        vec3 an = abs(n);
        vec2 p = an.y > 0.6 ? vP.xz : (an.x > an.z ? vP.zy : vP.xy);
        float fp = length(fwidth(p)) * 0.7;
        p += floor(vI.y * 97.0) * 1.37;
        vec3 big = fbm(p * 3.1, fp * 3.1, 4, 0.6), mid = fbm(p * 23.0 + 9.0, fp * 23.0, 4, 0.75);
        vec2 g = big.yz * 0.07 + mid.yz * 0.16;
        float tone = (0.80 + 0.4 * big.x) * (0.30 + 1.4 * mid.x);
        tone *= 0.72 + 0.56 * fbm(p * 140.0, fp * 140.0, 2, 0.7).x;
        // Pits and dark grains of the rough top.
        float pit = smoothstep(0.62, 0.74, fbm(p * 61.0, fp * 61.0, 2, 0.6).x);
        tone *= 1.0 - 0.35 * pit;
        if (an.y > 0.6) {
          // Thin laminae flaked off the top: an irregular step along a noise contour.
          float l = big.x + 0.25 * (mid.x - 0.5);
          float w = max(fwidth(l), 0.004);
          float e1 = (1.0 - smoothstep(0.0, w * 1.5 + 0.010, abs(l - 0.47 - 0.05 * vI.y))) * smoothstep(0.4, 0.62, nd(p * 6.0 + 50.0).x);
          tone *= 1.0 - 0.3 * e1 * (1.0 - smoothstep(0.004, 0.02, fp));
          tone *= l > 0.47 + 0.05 * vI.y ? 1.08 : 0.93;
          n = normalize(n + vec3(-g.x, 0.0, -g.y));
        } else {
          // Bedding seen on the broken edge.
          float y = vP.y * 120.0 + 5.0 * nd(p * 7.0).x;
          float k = 1.0 - smoothstep(0.003, 0.012, fp);
          tone *= 1.0 - 0.4 * k * smoothstep(0.55, 0.9, nd(vec2(y, vI.y * 50.0)).x);
          n = normalize(n + 0.35 * vec3(g.x, g.y, g.x));
        }
        vec3 land = landTint(vP.xz);
        vec3 alb = SLAB * vC * tone * (0.8 + 0.4 * vI.y) * mix(vec3(1.0), land, 0.85);
        // Stains of iron, and thin pale veins that run from slab to slab.
        alb *= mix(vec3(1.0), vec3(1.02, 0.74, 0.52), 0.55 * smoothstep(0.52, 0.70, nd(vP.xz * 0.9 + 12.0).x * 0.65 + 0.35 * big.x));
        float veined = fp < 0.02 ? smoothstep(0.5, 0.65, nd(vP.xz * 0.23 + 5.0).x) : 0.0;
        if (veined > 0.0) {
        float vein = abs(nd(vP.xz * 0.8 + 0.35 * (mid.x - 0.5) + 70.0).x - 0.5), vw = 0.006 + 1.2 * fp;
        alb = mix(alb, vec3(0.34, 0.31, 0.26), 0.5 * (1.0 - smoothstep(vw * 0.4, vw, vein)) * min(1.0, 0.012 / vw) * veined);
        }
        // Soil in the hollows and drifted against the edges.
        float drift = (1.0 - smoothstep(0.0, 0.02, vI.x - 0.02 * big.x)) * 0.9 + (1.0 - smoothstep(0.30, 0.50, big.x * 0.7 + mid.x * 0.3)) * 0.55 * step(0.6, an.y);
        alb = mix(alb, soilColor(vP.xz, fp) * land, clamp(drift, 0.0, 0.9));
        // (The streams run on over the flat slabs.)
        if (an.y > 0.6 && vI.x < 0.3) alb = mix(alb, DRIFT, 0.42 * streams(vP.xz, length(toP), fp) * (1.0 - texture2D(uZone, vP.xz / 512.0 + 0.5).b));
        vec2 vis = skyView(vP + vec3(n.x * 0.035, 0.013, n.z * 0.035)) * blobs(vP, n);
        // The broken edge faces the ground as much as the sky.
        vis *= mix(0.62, 1.0, smoothstep(0.1, 0.7, an.y));
        // Walls of the cliff hide the sky, less so toward their top.
        vis *= 1.0 - texture2D(uZone, vP.xz / 512.0 + 0.5).b * (1.0 - smoothstep(0.0, 9.0, vI.x)) * below(vP);
        gl_FragColor = finish(haze(alb * (lit(n, vis) + arc(vP, n)), toP));
        #endif
      }`,
    side: THREE.DoubleSide,
  });

/**
 * Shapes the eye may find in the stains of a wall: soft blots, four in one picture. Never drawn as such, they only
 * make the stains and hollows that are there anyway a little more frequent (cliffMaterial).
 */
function blots(): THREE.DataTexture {
  const n = 128, d = new Uint8Array(4 * n * n);
  type S = [number, number, number, number, number]; // capsule: from, to, radius
  const shapes: S[][] = [
    // a heavy beast
    [[-0.42, 0.02, 0.3, 0.1, 0.23], [0.26, 0.24, 0.3, 0.2, 0.2], [0.58, 0.02, 0.66, -0.08, 0.12], [0.62, 0.12, 0.78, 0.28, 0.035], [-0.46, -0.1, -0.5, -0.62, 0.065], [-0.3, -0.1, -0.26, -0.6, 0.06], [0.2, -0.05, 0.16, -0.62, 0.065], [0.34, -0.05, 0.42, -0.58, 0.06], [-0.62, 0.1, -0.76, -0.22, 0.03]],
    // someone standing, arms up, someone smaller beside
    [[-0.18, -0.05, -0.2, 0.3, 0.11], [-0.2, 0.52, -0.2, 0.54, 0.1], [-0.18, -0.1, -0.3, -0.72, 0.06], [-0.14, -0.1, -0.02, -0.7, 0.06], [-0.24, 0.28, -0.52, 0.56, 0.045], [-0.14, 0.28, 0.12, 0.6, 0.045], [0.44, -0.3, 0.44, 0.0, 0.085], [0.45, 0.17, 0.45, 0.18, 0.08], [0.42, -0.32, 0.36, -0.72, 0.05], [0.47, -0.32, 0.55, -0.72, 0.05]],
    // a file of long-legged animals
    [[-0.72, 0.1, -0.44, 0.16, 0.1], [-0.4, 0.2, -0.3, 0.46, 0.04], [-0.7, 0.05, -0.8, -0.4, 0.03], [-0.48, 0.08, -0.42, -0.4, 0.03], [-0.12, 0.02, 0.2, 0.1, 0.12], [0.22, 0.14, 0.34, 0.46, 0.045], [0.34, 0.46, 0.22, 0.72, 0.025], [0.35, 0.46, 0.5, 0.7, 0.025], [-0.1, -0.04, -0.18, -0.6, 0.035], [0.16, 0.0, 0.26, -0.6, 0.035], [0.58, 0.06, 0.78, 0.1, 0.08], [0.6, 0.02, 0.56, -0.34, 0.028], [0.78, 0.04, 0.84, -0.34, 0.028]],
    // many legs
    [[-0.05, 0.1, 0.08, 0.12, 0.2], ...[-1, 1].flatMap((s): S[] => [[0.1 * s, 0.14, 0.42 * s, 0.5, 0.032], [0.42 * s, 0.5, 0.62 * s, -0.3, 0.028], [0.12 * s, 0.1, 0.5 * s, 0.32, 0.032], [0.5 * s, 0.32, 0.84 * s, -0.42, 0.028], [0.1 * s, 0.05, 0.3 * s, 0.2, 0.03], [0.3 * s, 0.2, 0.36 * s, -0.48, 0.026]])],
  ];
  shapes.forEach((list, k) => {
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        const x = (i / n) * 2 - 1, y = (j / n) * 2 - 1;
        let v = 9;
        for (const [ax, ay, bx, by, r] of list) {
          const dx = bx - ax, dy = by - ay, t = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
          v = Math.min(v, Math.hypot(x - ax - dx * t, y - ay - dy * t) - r);
        }
        d[(j + (k >> 1) * n) * 2 * n + i + (k & 1) * n] = 255 * Math.min(1, Math.max(0, 0.5 - (v - 0.025) / 0.14));
      }
  });
  const t = new THREE.DataTexture(d, 2 * n, 2 * n, THREE.RedFormat);
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}
export const FIGURES = {
  uFig: { value: blots() },
  uFigAt: { value: Array.from({ length: 4 }, () => new THREE.Vector4(0, -1e4, 0, 1)) },
  uFigX: { value: Array.from({ length: 4 }, () => new THREE.Vector3(1, 0, 0)) },
};

/** Dripstone, or (crystal) blades of gypsum. Instanced. */
export const formationMaterial = (crystal: boolean): THREE.ShaderMaterial =>
  new THREE.ShaderMaterial({
    defines: crystal ? { CRYSTAL: 1 } : {},
    uniforms: { ...shared },
    vertexShader: /* glsl */ `
      varying vec3 vP; varying vec3 vN; varying vec3 vL; varying float vR;
      void main() {
        vec3 a = instanceMatrix[0].xyz, b = instanceMatrix[1].xyz, c = instanceMatrix[2].xyz;
        vL = position * vec3(length(a), length(b), length(c));
        vR = fract(instanceMatrix[3].x * 7.31 + instanceMatrix[3].z * 3.77 + instanceMatrix[3].y * 1.9);
        vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0);
        vP = w.xyz;
        vN = normalize(mat3(instanceMatrix) * (normal / vec3(dot(a, a), dot(b, b), dot(c, c))));
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */ `
      ${COMMON}
      varying vec3 vP; varying vec3 vN; varying vec3 vL; varying float vR;
      void main() {
        vec3 toP = vP - cameraPosition, v = normalize(toP), n = normalize(vN);
        if (dot(n, v) > 0.0) n = -n;
        float fp = length(fwidth(vP)) * 0.6, day = 1.0 - texture2D(uZone, vP.xz / 512.0 + 0.5).b;
        vec3 fromLamp = normalize(vP - uLamp.xyz), r = reflect(v, n);
        float back = max(dot(r, -fromLamp), 0.0), near = uLamp.w * smoothstep(0.3, 0.9, dot(fromLamp, uLampDir)) / (1.0 + 0.09 * dot(vP - uLamp.xyz, vP - uLamp.xyz));
        #ifdef CRYSTAL
          // Clear gypsum: veils and cleavage inside, faces that catch the lamp one by one.
          float veil = fbm(vec2(vL.y * 9.0, dot(vL.xz, vec2(40.0, 23.0))) + vR * 40.0, fp * 20.0, 3, 0.6).x;
          float deep = pow(1.0 - min(abs(dot(n, v)), 1.0), 2.0);
          vec3 alb = mix(vec3(0.21, 0.185, 0.15), vec3(0.46, 0.43, 0.38), smoothstep(0.35, 0.7, veil)) * (0.75 + 0.4 * vR);
          alb = mix(alb, vec3(0.30, 0.20, 0.11), 0.5 * smoothstep(0.05, 0.0, vL.y)); // (stained at the root)
          vec3 c = alb * (lit(n, vec2(day)) + arc(vP, n) + 0.55 * arc(vP, -n));
          c += (sky(vec3(r.x, abs(r.y), r.z)) * day * 0.5 + vec3(1.0, 0.82, 0.58) * near * (1.3 * pow(back, 40.0) + 0.10 * pow(back, 4.0))) * (0.12 + 0.88 * deep + 0.35 * pow(back, 40.0));
        #else
          // Calcite laid down film by film: rings of growth, rusty runs, a dull sheen.
          vec2 q = vec2(vP.x * 0.8 + vP.z * 0.6, vP.y) + vR * 30.0;
          q += 0.16 * (vec2(nd(q * 2.7).x, nd(q * 2.7 + 19.0).x) - 0.5) + 0.05 * (vec2(nd(q * 8.0 + 3.0).x, nd(q * 8.0 + 29.0).x) - 0.5);
          float ring = fbm(vec2(q.y * 11.0, q.x * 1.6), fp * 11.0, 3, 0.6).x, run = fbm(q * vec2(4.1, 0.55), fp * 2.0, 3, 0.6).x, grain = fbm(q * 23.0, fp * 23.0, 3, 0.7).x;
          vec3 alb = mix(vec3(0.225, 0.165, 0.112), vec3(0.345, 0.295, 0.222), smoothstep(0.3, 0.65, 0.55 * run + 0.45 * vR)) * (0.72 + 0.4 * ring) * (0.78 + 0.44 * grain);
          alb = mix(alb, vec3(0.19, 0.10, 0.055), 0.45 * smoothstep(0.58, 0.75, run));
          n = normalize(n + vec3(0.0, 0.22 * (ring - 0.5), 0.0) + 0.16 * (grain - 0.5));
          vec3 c = alb * (lit(n, vec2(day)) + arc(vP, n) + 0.16 * arc(vP, -n)) + vec3(1.0, 0.82, 0.58) * near * 0.09 * pow(back, 14.0);
        #endif
        gl_FragColor = finish(haze(c, toP));
      }`,
    side: THREE.DoubleSide,
  });

/** The face of the cliff: thin-bedded lava, cracked, varnished, dust on its ledges. aInfo = height above the foot, height in the beds, openness. */
/** petra: the arch and the pillars of the lake instead; aTint = hard cap 0..1, iron 0..1, a random number of the rock. */
export const cliffMaterial = (petra = false, figures = false): THREE.ShaderMaterial =>
  new THREE.ShaderMaterial({
    defines: { ...(petra ? { PETRA: 1 } : {}), ...(figures ? { FIGURES: 1 } : {}) },
    uniforms: { ...shared, ...gritMaps, ...(figures ? FIGURES : {}) },
    vertexShader: /* glsl */ `
      attribute vec3 aInfo; attribute vec3 aTint;
      varying vec3 vP; varying vec3 vN; varying vec3 vI; varying vec3 vC;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vP = w.xyz; vN = normalize(mat3(modelMatrix) * normal); vI = aInfo; vC = aTint;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */ `
      ${COMMON}
      ${MATTER}
      ${PETRA}
      #define OCT ${TOUCH ? 3 : 4}
      #ifndef PETRA
        ${GRIT}
      #endif
      #ifdef FIGURES
        uniform sampler2D uFig; uniform vec4 uFigAt[4]; uniform vec3 uFigX[4];
        // A shallow hollow in the wall: its depth 0..1 and slope along the wall and up (blots).
        vec3 omen(vec3 p, float dist) {
          for (int i = 0; i < 4; i++) {
            vec3 d = p - uFigAt[i].xyz;
            vec2 q = vec2(dot(d, uFigX[i]), d.y) / uFigAt[i].w;
            if (max(abs(q.x), abs(q.y)) > 0.98 || dot(d, d) > 3.0 * uFigAt[i].w * uFigAt[i].w) continue;
            q += 0.16 * (vec2(nd(q * 2.6 + 7.0).x, nd(q * 2.6 + 31.0).x) - 0.5) + 0.05 * (vec2(nd(q * 9.0).x, nd(q * 9.0 + 13.0).x) - 0.5);
            vec2 o = vec2(float(i & 1), float(i >> 1));
            #define FIG(e) texture2D(uFig, (clamp(q + e, -0.98, 0.98) * 0.5 + 0.5 + o) * 0.5).r
            float v = FIG(vec2(0.0)), e = 0.03, u = FIG(vec2(e, 0.0)) - FIG(vec2(-e, 0.0)), t = FIG(vec2(0.0, e)) - FIG(vec2(0.0, -e));
            // (Weathered through in places; from close by the grain of the rock outweighs it.)
            return vec3(v, (uFigX[i].x + uFigX[i].z) * u, t) * mix(0.20, 1.0, smoothstep(4.0, 11.0, dist)) * mix(0.25, 1.0, smoothstep(0.25, 0.45, nd(q * 3.1 + 50.0).x));
          }
          return vec3(0.0);
        }
      #endif
      varying vec3 vP; varying vec3 vN; varying vec3 vI; varying vec3 vC;
      vec3 grad; vec2 tex; // slope of the fine relief (m/m) and its two levels of height
      void side(vec2 p, vec3 u, vec3 v, float w, float fp) {
        if (w <= 0.0) return;
        const vec2 S = vec2(1.5, 2.6); // (blocks lie flat)
        vec3 a = fbm(p * S, fp * 2.6, OCT, 0.60), b = fbm(p * 15.0 + 7.0, fp * 15.0, OCT, 0.74);
        // Folded noise: sharp arrises between broken planes, not soft swells.
        float ka = a.x > 0.5 ? -1.0 : 1.0, kb = b.x > 0.52 ? -1.0 : 1.0;
        vec2 g = a.yz * S * (0.06 + 0.15 * ka) + b.yz * 15.0 * (0.005 + 0.011 * kb);
        a.x = 0.2 + 0.72 * (1.0 - 2.0 * abs(a.x - 0.5)) - 0.2 * step(0.5, a.x) * (a.x - 0.5);
        b.x = 0.12 + 0.5 * (1.0 - 2.0 * abs(b.x - 0.52)) + 0.25 * (b.x - 0.5);
        grad += w * (u * g.x + v * g.y);
        tex += w * vec2(a.x, b.x);
      }
      void main() {
        vec3 toP = vP - cameraPosition, N = normalize(vN);
        float fp = length(fwidth(vP)) * 0.6;
        vec3 w = abs(N); w = w * w * w * w; w /= w.x + w.y + w.z;
        w = max(w - 0.14, 0.0); w /= w.x + w.y + w.z; // (mostly one or two of the three are read)
        grad = vec3(0.0); tex = vec2(0.0);
        const vec3 X = vec3(1.0, 0.0, 0.0), Y = vec3(0.0, 1.0, 0.0), Z = vec3(0.0, 0.0, 1.0);
        side(vP.zy, Z, Y, w.x, fp);
        side(vP.xy + 31.0, X, Y, w.z, fp);
        side(vP.xz + 57.0, X, Z, w.y, fp);
        vec2 q = abs(N.x) > abs(N.z) ? vP.zy : vP.xy + 31.0;
        #ifdef PETRA
          q = vec2(vP.x * 0.8 + vP.z * 0.6, vP.y); // (round shapes: no seam where the face turns)
        #endif
        float steep = 1.0 - smoothstep(0.55, 0.85, abs(N.y));

        // Laminae: thin beds that weather in and out, broken along their length.
        float bed = vI.y + 0.10 * (tex.x - 0.5), along = q.x;
        vec3 l1 = nd(vec2(bed * 4.7, along * 0.33)), l2 = nd(vec2(bed * 15.0 + 40.0, along * 0.8)), l3 = nd(vec2(bed * 47.0 + 90.0, along * 1.7));
        float k1 = 1.0 - smoothstep(0.05, 0.16, fp), k2 = 1.0 - smoothstep(0.016, 0.05, fp), k3 = 1.0 - smoothstep(0.005, 0.016, fp);
        float bold = smoothstep(0.3, 0.7, nd(vec2(bed * 0.9, along * 0.12 + 9.0)).x); // (massive beds show few)
        grad.y += steep * bold * (l1.y * 4.7 * 0.030 * k1 + l2.y * 15.0 * 0.011 * k2 + l3.y * 47.0 * 0.0022 * k3);
        float lam = mix(1.0, (0.74 + 0.52 * mix(0.5, l1.x, k1)) * (0.82 + 0.36 * mix(0.5, l2.x, k2)) * (0.88 + 0.24 * mix(0.5, l3.x, k3)), (0.35 + 0.65 * bold) * steep);

        // Joints: thin dark cracks that wander, mostly upright, and a finer net here and there.
        vec3 c1 = fbm(q * vec2(0.62, 0.23) + 3.0, fp * 0.6, 4, 0.5), c2 = fbm(q * vec2(1.9, 1.3) + 71.0, fp * 1.9, 3, 0.5);
        float e1 = abs(c1.x - 0.5) / max(length(c1.yz * vec2(0.62, 0.23)), 0.05), e2 = abs(c2.x - 0.5) / max(length(c2.yz * vec2(1.9, 1.3)), 0.12);
        float run = smoothstep(0.42, 0.68, nd(q * 0.55 + 23.0).x), wide = 0.0015 + 0.011 * run * l2.x; // (they open and close, and end)
        float crack = (1.0 - smoothstep(wide * 0.4, wide + fp * 1.5, e1)) * min(1.0, wide / (fp * 0.8 + 1e-4)) * run;
        crack = max(crack, 0.55 * (1.0 - smoothstep(0.001, 0.004 + fp * 1.5, e2)) * min(1.0, 0.004 / (fp + 1e-4)) * smoothstep(0.5, 0.7, nd(q * 0.7 + 13.0).x));
        crack *= steep;
        #ifdef PETRA
          crack *= 0.35; // (soft rock: worn over)
        #endif
        vec2 far2 = q;
        float upright = 1.0;
        #ifdef FIGURES
          far2 = vec2(vP.x * 0.8 + vP.z * 0.6, vP.y + 0.35 * (vP.x * 0.6 - vP.z * 0.8)); // (vaults and corners: large stains without a seam)
          upright = 1.0 - smoothstep(0.35, 0.8, abs(N.y));
          vec3 sign1 = omen(vP, length(toP));
          grad.y += 2.2 * sign1.z * steep; tex.x -= 0.16 * sign1.x * steep;
        #endif

        vec3 n = normalize(N - (grad - N * dot(N, grad)));

        bool close = fp < 0.012;
        float grain = close ? fbm(q * 120.0, fp * 120.0, 2, 0.7).x : 0.5;
        float tone = (0.50 + 0.72 * tex.x) * (0.55 + 0.90 * tex.y) * (0.76 + 0.48 * grain) * lam;
        // Pits left by gas bubbles in some of the beds.
        float gas = smoothstep(0.56, 0.7, nd(vec2(bed * 1.3 + 60.0, along * 0.1)).x);
        if (close && gas > 0.0) tone *= 1.0 - 0.5 * gas * smoothstep(0.62, 0.72, fbm(q * 46.0, fp * 46.0, 2, 0.6).x) * (1.0 - smoothstep(0.004, 0.02, fp));
        #ifdef PETRA
          // Bands bent and folded like the grain of wood, washed by streaks that run down the face.
          float cap = smoothstep(0.35, 0.65, vC.x + 0.25 * (tex.x - 0.5));
          float bend = vI.y + 0.75 * (0.5 * (nd(vP.xz * 0.37 + vC.z * 31.0).x + nd(vec2(vP.x * 0.8 + vP.z * 0.6, vP.y * 1.4) * 0.45).x) - 0.5) + 0.2 * (fbm(vec2(vP.x * 0.75 - vP.z * 0.66, vP.y) * 1.7 + 9.0, fp * 1.7, 3, 0.55).x - 0.5);
          // (Nothing here may depend on which way the face looks: a seam would show.)
          vec3 soft = petra(bend + vC.z * 50.0, vP.x * 0.8 + vP.z * 0.6, vC.y, fp) * mix(1.0, tone * 1.5, 0.62);
          float wash = fbm(vP.xz * 1.15 + 0.10 * vP.y + 5.0, fp * 1.2, 3, 0.62).x;
          soft = mix(soft, CREAM * 0.75, 0.5 * steep * smoothstep(0.55, 0.75, wash));
          soft *= 1.0 - 0.28 * steep * (1.0 - smoothstep(0.26, 0.52, wash));
          vec3 alb = mix(soft, mix(vec3(0.090, 0.068, 0.055), vec3(0.165, 0.125, 0.095), tex.x) * tone * 1.5, cap);
        #else
        vec3 alb = SLAB * vC * tone * 1.12;
        #endif
        // Varnish of long exposure, running down from the ledges; paler scars where rock has come away.
        float old = fbm(far2 * vec2(0.55, 0.21) + 17.0, fp * 0.5, 3, 0.6).x, scar = fbm(far2 * vec2(0.42, 0.5) + 91.0, fp * 0.5, 3, 0.55).x;
        #ifdef PETRA
          old *= 0.35 + 0.4 * cap;
        #endif
        alb *= mix(vec3(1.0), vec3(0.60, 0.54, 0.50), 0.8 * upright * smoothstep(0.42, 0.62, old));
        #ifdef PETRA
          scar = 0.0;
        #endif
        alb *= 1.0 + 0.42 * upright * smoothstep(0.575, 0.625, scar) * (1.0 - smoothstep(0.5, 0.6, old));
        alb *= 1.0 - 0.7 * crack;
        #ifdef FIGURES
          alb *= 1.0 - 0.47 * sign1.x * steep; // (less light gets into it; no paint)
        #endif
        // Dust lies on every ledge and against the foot.
        float dust = smoothstep(0.42, 0.72, n.y + 0.30 * (tex.x - 0.5)) + (1.0 - smoothstep(0.02, 0.35, vI.x - 0.5 * (tex.x - 0.4))) * 0.8;
        #ifdef PETRA
          alb = mix(alb, mix(ROSE, CREAM, 0.45) * 0.55 * (0.7 + 0.6 * tex.y), clamp(dust * 0.75, 0.0, 0.8));
        #else
        // The top of the rock goes over into the soil behind it: the same soil, the same gravel, bare rock only in patches.
        float roof = smoothstep(2.2, 4.2, vI.x) * smoothstep(0.58, 0.86, N.y + 0.22 * (nd(vP.xz * 0.8 + 5.0).x - 0.5) + 0.12 * (tex.x - 0.5));
        vec3 land = landTint(vP.xz), soil = soilColor(vP.xz, fp) * land;
        if (roof > 0.01) {
          float dens = 0.34 + 0.45 * smoothstep(0.35, 0.7, nd(vP.xz * 0.9 + 3.0).x), sh, ao = 1.0, farK = smoothstep(7.0, 10.0, length(toP));
          vec4 g = grit(vP.xz, 0.024, 0.5, dens, sh); ao *= sh;
          vec4 g2 = grit(vP.xz + 7.0, 0.052, 1.9, dens * 0.8, sh); ao *= sh; g = mix(g, g2, g2.w);
          g2 = grit(vP.xz + 19.0, 0.13, 2.7, dens * 0.85 * farK, sh); ao *= sh; g = mix(g, g2, g2.w);
          float cov = clamp(g.w, 0.0, 1.0);
          soil = mix(soil, mix(soil, SLAB * 0.62 * land, 0.38) * g.z / max(cov, 0.05), cov) * mix(ao, 1.0, cov);
          n = normalize(mix(n, normalize(N - 0.8 * vec3(g.x, 0.0, g.y)), 0.85 * roof));
        }
        alb = mix(alb, soil * mix(1.1, 1.0, roof), clamp(max(dust, roof), 0.0, mix(0.88, 1.0, roof)));
        #endif

        vec2 vis = vI.x < 1.2 ? mix(skyView(vP + N * 0.05), vec2(1.0), smoothstep(0.7, 1.2, vI.x)) : vec2(1.0); // (stones lie at the foot only)
        vis *= blobs(vP, N);
        vis *= mix(0.42, 1.0, smoothstep(-0.7, 0.55, n.y));
        vis *= 1.0 - texture2D(uZone, vP.xz / 512.0 + 0.5).b * (1.0 - smoothstep(0.0, 9.0, vI.x)) * 0.9;
        // Hollows large (mesh) and small (texture).
        float deep = vI.z * vI.z * mix(0.62, 1.08, smoothstep(0.35, 0.75, tex.x)) * mix(0.8, 1.05, smoothstep(0.32, 0.55, tex.y));
        gl_FragColor = finish(haze(alb * (lit(n, vis * deep) + arc(vP, n)), toP));
      }`,
    side: THREE.DoubleSide,
  });

/**
 * The sky with its ceiling: the clouds begin 48 km up and never part. No lander saw their pattern from the
 * ground, the gas below blurs it; the soft folds drawn here are an artistic licence, as is their drift, three times
 * faster than the wind at that height (~60 m/s) would carry them.
 */
export const skyMaterial = (): THREE.ShaderMaterial =>
  new THREE.ShaderMaterial({
    uniforms: { ...shared },
    vertexShader: 'varying vec3 vD; void main(){ vD = position; vec4 p = projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position, 1.0); gl_Position = p.xyww; }',
    fragmentShader: /* glsl */ `
      ${COMMON}
      varying vec3 vD;
      uniform float uTime;
      void main() {
        vec3 d = normalize(vD), c = sky(d);
        if (d.y > 0.0) {
          // Where the ray meets the ceiling, in units of its height; the planet's curve keeps the horizon finite.
          vec2 p = d.xz / (d.y + 0.10) + vec2(0.0038, 0.0009) * uTime;
          vec2 w = fbm(p * 0.8 + 3.0, 0.0, 3, 0.5).yz * 0.42;
          vec2 q = mat2(0.93, 0.36, -0.36, 0.93) * (p + w) * vec2(1.25, 2.2); // (drawn out along the wind)
          float fp = length(fwidth(p)) * 1.6;
          float big = fbm(q + 11.0, fp, 4, 0.52).x, fold = 1.0 - abs(2.0 * fbm(q * 1.7 + 31.0 + 0.0011 * uTime, fp * 1.7, 4, 0.5).x - 1.0);
          float k = (big - 0.5) * 1.5 + (fold - 0.78) * 0.55;
          k = clamp(k, -0.6, 0.6) * smoothstep(0.0, 0.24, d.y);
          c *= 1.0 + k * vec3(0.30, 0.36, 0.46);
        }
        gl_FragColor = finish(c);
      }`,
    side: THREE.DoubleSide,
    depthWrite: false,
  });

/** Height of whatever stands on the soil, seen from above (relative to uOccR.w). */
export const occluderMaterial = (): THREE.ShaderMaterial =>
  new THREE.ShaderMaterial({
    uniforms: { uOccR: shared.uOccR },
    vertexShader: /* glsl */ `
      varying float vY;
      void main() {
        vec4 q = vec4(position, 1.0);
        #ifdef USE_INSTANCING
          q = instanceMatrix * q;
        #endif
        q = modelMatrix * q; vY = q.y;
        gl_Position = projectionMatrix * viewMatrix * q;
      }`,
    fragmentShader: 'uniform vec4 uOccR; varying float vY; void main(){ gl_FragColor = vec4(vY - uOccR.w, 0.0, 0.0, 1.0); }',
    side: THREE.DoubleSide,
  });
