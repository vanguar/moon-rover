import * as THREE from 'three';
import { hash2 } from '../venus/noise';
import { SEA } from './plan';
import { TRACKS, trackUniforms } from './tracks';

/**
 * Light of Titan: dusk under a deep orange haze that is nearly without features, brighter overhead than at the horizon
 * (as Huygens measured, the other way round than on Earth); the Sun is a small dim spot in it, shadows are faint stains
 * under things, and near the ground the air is clear for kilometres. Saturn in the sky is the author's wish: from this side of Titan it is never seen, and
 * the haze would hide it (docs/TITAN.md).
 */
export const BLOBS = 9;
export const MOONS = 5;
const v3 = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const SUN = v3(-0.62, 0.55, 0.42).normalize();
/** Toward Saturn: low over the lower river. */
const SATURN = v3(0.27, 0.36, 1).normalize();

export const shared = {
  uTime: { value: 0 },
  uNear: { value: null as THREE.Texture | null }, uFar: { value: null as THREE.Texture | null },
  uNearS: { value: null as THREE.Texture | null }, uFarS: { value: null as THREE.Texture | null },
  uNearK: { value: null as THREE.Texture | null }, uFarK: { value: null as THREE.Texture | null },
  uNoise: { value: noiseTexture() },
  uSun: { value: SUN }, uSaturn: { value: SATURN },
  /** Storm: x how far it has come over the sky 0..1, y tangent of the height of the falling curtain's lower edge, z rain here 0..1, w wetness of the ground 0..1. */
  uStorm: { value: new THREE.Vector4(0, 2, 0, 0) },
  /** Flood: x where its head is (z), y depth behind it. */
  uFlood: { value: new THREE.Vector2(-400, 0) },
  /** Wind near the ground, m/s, and the way it has blown so far, m. */
  uWind: { value: new THREE.Vector4(0, 0, 0, 0) },
  /** What shades the ground softly: centre and radius. */
  uBlob: { value: Array.from({ length: BLOBS }, () => new THREE.Vector4(0, -1e4, 0, 0.1)) },
  /** Lamp: place, strength; direction. */
  uLamp: { value: new THREE.Vector4(0, 0, 0, 0) }, uLampDir: { value: v3(0, 0, 1) },
  /** Saturn's picture (saturn.ts); its moons: place in radii of the globe across the sky, radius, how far this side of the globe. */
  uPlanet: { value: null as THREE.Texture | null }, uMoon: { value: Array.from({ length: MOONS }, () => new THREE.Vector4(0, 0, 0.01, 1)) },
  /** A meteor: direction of its head and brightness; where its trail begins and how bright that is. */
  uMeteor: { value: new THREE.Vector4(0, 1, 0, 0) }, uTrail: { value: new THREE.Vector4(0, 1, 0, 0) },
  uExposure: { value: 1.12 },
  /** Only what lies on this side of a plane is drawn (the mirrored picture in water.ts). */
  uClip: { value: new THREE.Vector4(0, 0, 0, 1) },
};

/** Four octaves apart in the channels, tiling, from the exact integer hash. */
function noiseTexture(): THREE.DataTexture {
  const N = 256, d = new Uint8Array(N * N * 4), cell = [4, 8, 16, 2];
  for (let c = 0; c < 4; c++) {
    const n = N / cell[c], at = (i: number, j: number) => hash2(((i % n) + n) % n, ((j % n) + n) % n, 700 + c);
    for (let j = 0; j < N; j++)
      for (let i = 0; i < N; i++) {
        const x = i / cell[c], z = j / cell[c], ix = Math.floor(x), iz = Math.floor(z), s = (t: number) => t * t * t * (t * (t * 6 - 15) + 10), u = s(x - ix), v = s(z - iz);
        d[(j * N + i) * 4 + c] = 255 * ((at(ix, iz) * (1 - u) + at(ix + 1, iz) * u) * (1 - v) + (at(ix, iz + 1) * (1 - u) + at(ix + 1, iz + 1) * u) * v);
      }
  }
  const t = new THREE.DataTexture(d, N, N);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

export const COMMON = /* glsl */ `
precision highp float;
precision highp sampler2D;
#define SEA ${SEA ? 1 : 0}
uniform float uTime, uExposure;
uniform sampler2D uNoise, uNear, uFar, uNearS, uFarS, uNearK, uFarK;
uniform vec3 uSun, uSaturn, uLampDir;
uniform vec4 uStorm, uWind, uLamp, uClip, uBlob[${BLOBS}];
uniform vec2 uFlood;
uvec2 pcg(uvec2 v) {
  v = v * 1664525u + 1013904223u; v.x += v.y * 1664525u; v.y += v.x * 1664525u;
  v ^= v >> 16u; v.x += v.y * 1664525u; v.y += v.x * 1664525u; v ^= v >> 16u; return v;
}
vec2 hash(ivec2 p) { return vec2(pcg(uvec2(p + 1048576))) / 4294967295.0; }
vec4 nz(vec2 p) { return texture2D(uNoise, p); }
/** Smooth noise of about one swell per unit, not repeating for a long way. */
float swell(vec2 p) { p += 0.45 * sin(p.yx * vec2(0.73, 0.61) + vec2(1.0, 4.0)); return 0.62 * nz(p / 32.0).g + 0.38 * nz(mat2(0.79, -0.61, 0.61, 0.79) * p / 27.0 + 0.37).g; }
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { s += a * nz(p / 32.0).g; p = mat2(1.62, -1.18, 1.18, 1.62) * p + 7.3; a *= 0.5; }
  return s / 0.9375;
}
/** Azimuth from the north, where the storm comes from: 0 there, 1 opposite. */
float awayFromStorm(vec3 d) { return acos(clamp(-d.z / max(1e-3, length(d.xz)), -1.0, 1.0)) / 3.14159; }
/** Glow of the haze without clouds in detail: also what things reflect. */
vec3 haze(vec3 d) {
  float up = clamp(d.y, 0.0, 1.0), s = max(0.0, dot(d, uSun));
  vec3 c = mix(vec3(0.215, 0.066, 0.0165), vec3(0.50, 0.166, 0.0400), smoothstep(-0.05, 0.95, sqrt(up)));
  c += vec3(0.42, 0.185, 0.052) * (0.30 * pow(s, 4.0) + 0.28 * pow(s, 60.0) + 1.1 * smoothstep(0.99990, 0.99998, s));
  // The storm takes the light, first in the north, at last overhead and behind.
  float dim = uStorm.x * smoothstep(1.35, 0.0, awayFromStorm(d) * (1.0 - 0.6 * up) + 0.9 - 1.25 * uStorm.x);
  c = mix(c, vec3(0.125, 0.056, 0.0200) * (1.0 + 0.6 * (1.0 - up)), 0.80 * dim);
  return c;
}
vec3 fogged(vec3 c, vec3 d, float dist) {
  float thick = dist / mix(9500.0, 1100.0, uStorm.z);
  vec3 h = haze(normalize(vec3(d.x, max(d.y, 0.0) * 0.5 + 0.015, d.z)));
  return mix(h, c, exp(-thick * vec3(0.90, 1.05, 1.30)));
}
/** How bright the open sky is over the ground now. */
float daylight() { return 1.0 - 0.52 * uStorm.x; }
vec3 skyLight(vec3 n) {
  float k = daylight();
  vec3 up = vec3(1.02, 0.465, 0.180), low = vec3(0.20, 0.074, 0.023);
  return k * mix(low, up, 0.5 + 0.5 * n.y);
}
vec3 sunLight(vec3 n) { float w = max(0.0, (dot(n, uSun) + 0.25) / 1.25); return vec3(0.46, 0.235, 0.085) * w * (1.0 - 0.93 * uStorm.x); }
/** Soft shade of the machine and the station on a point of the ground. */
float stains(vec3 p, vec3 n) {
  float k = 1.0;
  for (int i = 0; i < ${BLOBS}; i++) {
    vec3 q = uBlob[i].xyz - p; float d2 = dot(q, q), r = uBlob[i].w;
    if (d2 > 60.0 * r * r) continue;
    k *= 1.0 - clamp(1.15 * max(0.0, dot(n, q)) / sqrt(d2) * r * r / max(d2, r * r * 0.7), 0.0, 0.82);
  }
  return k;
}
vec3 lampLight(vec3 p, vec3 n) {
  if (uLamp.w <= 0.0) return vec3(0.0);
  vec3 q = p - uLamp.xyz; float l = length(q); q /= l;
  float cone = smoothstep(0.80, 0.97, dot(q, uLampDir));
  return vec3(1.0, 0.90, 0.72) * uLamp.w * cone * max(0.0, dot(n, -q) + 0.08) * 11.0 / (1.0 + l * l * 0.18);
}
vec4 shown(vec3 c, float a, vec2 at) {
  c = 1.0 - exp(-max(c, 0.0) * uExposure * 1.55);
  return vec4(pow(c, vec3(0.4545)) + (hash(ivec2(at)).x - 0.5) / 255.0, a);
}
#define show(c, a) shown(c, a, gl_FragCoord.xy)
/** Back from a picture to light. */
vec3 unshown(vec3 c) { return -log(max(vec3(0.004), 1.0 - pow(c, vec3(2.2)))) / (uExposure * 1.55); }
/** Level of the liquid far behind the head of the flood, and here. */
float liquidLevel(float z) {
#if SEA
  return 0.0;
#endif
  float still = -3.7 - 0.007 * min(z, 178.0) + uFlood.y, q = uFlood.x - z;
  return q <= 0.0 ? -1e3 : still - uFlood.y * exp(-q / 11.0);
}
`;

export const HEIGHT = /* glsl */ `
vec4 bs(float t) { float a = t * t, b = a * t; return vec4(1.0 - 3.0 * t + 3.0 * a - b, 4.0 - 6.0 * a + 3.0 * b, 1.0 + 3.0 * t + 3.0 * a - 3.0 * b, b) / 6.0; }
float spline(sampler2D m, vec2 p, int n) {
  p = clamp(p, 2.0, float(n) - 4.0);
  ivec2 i = ivec2(floor(p)); vec4 wx = bs(fract(p.x)), wz = bs(fract(p.y)); float h = 0.0;
  for (int j = 0; j < 4; j++) h += wz[j] * dot(wx, vec4(texelFetch(m, i + ivec2(-1, j - 1), 0).r, texelFetch(m, i + ivec2(0, j - 1), 0).r, texelFetch(m, i + ivec2(1, j - 1), 0).r, texelFetch(m, i + ivec2(2, j - 1), 0).r));
  return h;
}
float nearPart(vec2 p) { vec2 a = abs(p); return 1.0 - smoothstep(222.0, 250.0, max(a.x, a.y)); }
float height(vec2 p) {
  float k = nearPart(p), h = 0.0;
  if (k > 0.0) h += k * spline(uNear, p / 0.5 + 512.0, 1024);
  if (k < 1.0) h += (1.0 - k) * spline(uFar, p / 16.0 + 256.0, 512);
  return h;
}
`;

export const PLANET = /* glsl */ `
uniform sampler2D uPlanet; uniform vec4 uMeteor, uTrail;
/** Direction to the plane of Saturn's picture, in radii of the globe, turned as the planet leans. */
vec2 toward(vec3 d) {
  vec3 x = normalize(cross(vec3(0.0, 1.0, 0.0), uSaturn)), y = cross(uSaturn, x);
  return mat2(0.9131, 0.4078, -0.4078, 0.9131) * (vec2(-dot(d, x), dot(d, y)) / max(0.2, dot(d, uSaturn)) / 0.112);
}
/** Saturn with its rings: colour and how much of it covers the sky. soft: blur in radii of the globe. */
vec4 saturn(vec3 d, float soft) {
  if (dot(d, uSaturn) < 0.92) return vec4(0.0);
  vec2 uv = toward(d) / vec2(2.45, 1.05); if (max(abs(uv.x), abs(uv.y)) > 1.0) return vec4(0.0);
  vec4 t = textureLod(uPlanet, uv * 0.5 + 0.5, max(0.0, log2(soft * float(textureSize(uPlanet, 0).x) / 4.9) - 0.4));
  return vec4(t.rgb * t.rgb / 0.7 / max(t.a, 0.02), t.a);
}
/** Light of a meteor behind the haze: a thin streak in a wide glow. */
vec3 meteor(vec3 d) {
  if (uTrail.w <= 0.0) return vec3(0.0);
  vec3 a = uTrail.xyz, b = uMeteor.xyz - a; float t = clamp(dot(d - a, b) / max(1e-6, dot(b, b)), 0.0, 1.0), l = length(d - a - b * t), h = length(d - uMeteor.xyz);
  return (vec3(1.0, 0.80, 0.52) * uTrail.w * t * t * (0.55 * exp(-l * l * 160000.0 / (0.4 + t)) + 0.10 * exp(-l * 70.0)) + vec3(1.35, 1.12, 0.78) * uMeteor.w * (1.5 * exp(-h * h * 70000.0) + 0.30 * exp(-h * 42.0) + 0.05 * exp(-h * 8.0)))
    * (1.0 - smoothstep(0.35, 0.8, uStorm.x)) * smoothstep(0.03, 0.2, d.y);
}
/** How much of it the haze and the clouds let through. */
float unveiled(vec3 d) { return (0.84 * smoothstep(0.02, 0.32, d.y) + 0.10) * (1.0 - 0.92 * smoothstep(0.45, 0.85, uStorm.x)); }
vec3 besideSaturn(vec3 c, vec4 s, float k) { return mix(c, c * 0.22 + s.rgb * vec3(1.20, 0.86, 0.47), s.a * k); }
/** What a level sheet of liquid mirrors: the sky, the planet, the dark land along the horizon. */
vec3 mirrored(vec3 r, float soft) {
  r.y = abs(r.y); r = normalize(r);
  vec3 c = haze(r) * (1.0 - 0.30 * uStorm.x);
  c = besideSaturn(c, saturn(r, soft), unveiled(r)) + meteor(r);
  return mix(vec3(0.110, 0.043, 0.0130) * daylight(), c, smoothstep(0.015, 0.13, r.y));
}
`;

/** Rounded stones side by side, as a height field: x how much of the pixel they cover, yz the slope, w a number of its own. px: size of a pixel. */
const PEBBLES = /* glsl */ `
/** Darkness of the hollow the stream has scoured round each stone, and of its shade. */
float moat;
vec4 pebbles(vec2 p, float fill, float px) {
  // (No stone reaches farther than half a cell beyond its own: four cells are enough.)
  ivec2 c = ivec2(floor(p - 0.5)); vec4 best = vec4(0.0); float top = 0.0; moat = 0.0;
  for (int j = 0; j <= 1; j++) for (int i = 0; i <= 1; i++) {
    ivec2 k = c + ivec2(i, j); vec2 g = hash(k + 7919);
    if (g.y > fill) continue;
    vec2 h = hash(k), q = p - vec2(k) - 0.22 - 0.56 * h; float a = g.x * 6.2832, r = min(0.42, 0.15 + 0.27 * h.x * h.y + 0.11 * fract(g.x * 7.0));
    if (dot(q, q) > 3.6 * r * r) continue;
    mat2 m = mat2(cos(a), -sin(a), sin(a), cos(a)); vec2 s = vec2(1.0, 1.02 + 0.36 * h.y), u = (m * q) * s;
    u += 0.10 * r * sin(u.yx * 9.0 / r * 0.35 + h * 6.0);
    float d = dot(u, u) / (r * r), w = 0.75 * px / r; moat = max(moat, smoothstep(2.9, 0.9, d) * r * 2.6);
    if (d < (1.0 + w) * (1.0 + w)) { float y = r * 0.72 * sqrt(max(0.0, 1.0 - d)) + 1e-3; if (y > top) { top = y; best = vec4(clamp((1.0 + w - sqrt(d)) / (2.0 * w), 0.0, 1.0), -(u * s * 0.72 * 0.72 / max(y, r * (0.16 + 1.2 * w))) * m, h.y); } }
  }
  return best;
}
`;

/** Noise laid on a face from the side it looks to: from above alone it would run down steep slopes in streaks. */
const FACED = /* glsl */ `
vec4 faced(vec3 w, float s, float o) {
  const mat2 t = mat2(0.83, 0.56, -0.56, 0.83); vec4 r = w.y > 0.02 ? w.y * nz(t * vFace.xz * s + o) : vec4(0.0);
  if (w.x > 0.02) r += w.x * nz(t * vFace.zy * s + o + 0.31); if (w.z > 0.02) r += w.z * nz(t * vFace.xy * s + o + 0.67); return r / max(0.02, step(0.02, w.x) * w.x + step(0.02, w.y) * w.y + step(0.02, w.z) * w.z);
}
`;

const VERT_GROUND = /* glsl */ `${COMMON}${HEIGHT}
uniform float uCell, uHalf; uniform vec2 uCtr;
varying vec3 vP;
void main() {
  vec2 i = position.xz, p = uCtr + i * uCell;
  // Toward the rim every second row slides onto the coarser grid outside: no steps, no cracks.
  float k = smoothstep(0.80, 0.97, max(abs(i.x), abs(i.y)) * uCell / uHalf);
  vec2 q = uCtr + (i - mod(i, 2.0) * k) * uCell;
  vP = vec3(q.x, height(q), q.y);
  gl_Position = projectionMatrix * viewMatrix * vec4(vP, 1.0);
}`;

export const groundMaterial = (): THREE.ShaderMaterial => new THREE.ShaderMaterial({
  uniforms: { ...shared, ...trackUniforms, uCell: { value: 1 }, uHalf: { value: 1 }, uCtr: { value: new THREE.Vector2() }, uInner: { value: new THREE.Vector4() } },
  vertexShader: VERT_GROUND,
  fragmentShader: /* glsl */ `${COMMON}${HEIGHT}${PLANET}${PEBBLES}${TRACKS}
  uniform vec4 uInner; uniform float uCell; varying vec3 vP; vec3 vFace;${FACED}
  void main() {
    if (uInner.z > 0.0 && max(abs(vP.x - uInner.x), abs(vP.z - uInner.y)) < uInner.z - uCell * 0.12) discard;
    if (dot(uClip.xyz, vP) + uClip.w < 0.0) discard;
    vec3 ray = vP - cameraPosition; float dist = length(ray); ray /= dist;
    vec2 p = vP.xz; float fx = length(dFdx(vP)), fy = length(dFdy(vP)), fp = max(length(dFdx(p)), length(dFdy(p))) + 1e-4, k = nearPart(p);
    // (Seen aslant a pixel is long and narrow: what is filtered by the texture itself may go by its narrow side.)
    float fn = max(min(fx, fy), fp * 0.12), fm = max(fp * 0.55, fn);
    vec2 uvN = (p / 0.5 + 512.5) / 1024.0, uvF = (p / 16.0 + 256.5) / 512.0;
    vec2 s = mix(texture2D(uFarS, uvF).rg, texture2D(uNearS, uvN).rg, k);
    vec4 kind = mix(texture2D(uFarK, uvF), texture2D(uNearK, uvN), k);
    float bed = kind.r, dune = kind.g, ice = kind.b, open = kind.a;
    vFace = vP; vec3 face = normalize(vec3(-s.x, 1.0, -s.y)); face = pow(abs(face), vec3(5.0)); face /= face.x + face.y + face.z;
    // (The borders between kinds wander.)
    vec2 pw = p + vP.y * vec2(0.83, -0.56);
    float w1 = swell(pw * 1.7), w2 = swell(pw * 0.31 + 5.0);
    bed = smoothstep(0.30, 0.62, bed + 0.30 * (w1 - 0.5) + 0.22 * (w2 - 0.5));
    ice = smoothstep(0.28, 0.66, ice + 0.42 * (w1 - 0.5) + 0.40 * (w2 - 0.5));
    // Broad relief of the far land that its map is too coarse for.
    float rough = clamp(dist / 260.0, 0.0, 1.0) * (1.0 - dune);
    if (rough > 0.02 && fp < 3.0) s += rough * 0.20 * (vec2(fbm(p / 9.0), fbm(p / 9.0 + 31.0)) - 0.5) * smoothstep(3.0, 0.7, fp);
    // Weathered ice: crusts and pits.
    if (ice > 0.02) s += ice * 1.15 * (mix(faced(face, 0.030, 0.0).gb, faced(face, 0.071, 0.4).gb, 0.45) - 0.5) * smoothstep(1.1, 0.2, fp);
    vec3 sand = mix(vec3(0.080, 0.058, 0.036), vec3(0.150, 0.100, 0.062), smoothstep(0.30, 0.70, 0.35 * w2 + 0.65 * fbm(p * 0.045 + 17.0)));
    vec3 c = sand; if (ice > 0.01) {
    vec3 pale = mix(vec3(0.34, 0.255, 0.170), vec3(0.56, 0.47, 0.35), swell(pw * 0.9 + 3.0));
    // Gullies and steep faces show the ice, tops carry dark fallout.
    float steep = clamp(length(s) * 1.5, 0.0, 1.0);
    c = mix(sand, pale * (0.72 + 0.35 * steep), ice * (0.50 + 0.50 * smoothstep(0.35, 0.65, fbm(pw / 5.0) + 0.35 * steep)));
    }
    c = mix(c, vec3(0.052, 0.033, 0.021), dune);
    float cav = 1.0, stone = 0.0;
    // Something to see at every distance: spots a dozen pixels wide, near and far alike, one size passing into the next.
    { float l = log2(max(fn, 0.0022) * 7.0), i = floor(l), f = l - i; float s0 = exp2(-i - 4.0), s1 = s0 * 0.5;
      vec4 g = mix(faced(face, s0, i * 0.37), faced(face, s1, (i + 1.0) * 0.37), f), g2 = mix(faced(face, s0 * 0.31, i * 0.37), faced(face, s1 * 0.31, (i + 1.0) * 0.37), f); float far = smoothstep(0.0015, 0.010, fn);
      // Grains and clods, each with an edge; they gather and thin out.
      float grit = smoothstep(0.60, 0.74, g.b) * smoothstep(0.40, 0.66, g2.g), pit = smoothstep(0.42, 0.28, g.b) * smoothstep(0.62, 0.36, g2.g), k2 = far * (1.0 - 0.75 * dune);
      c *= 1.0 + k2 * (0.55 * (g.b - 0.5) + 0.42 * (g2.b - 0.5) - 0.17 * pit); c = mix(c, mix(vec3(0.27, 0.205, 0.140), vec3(0.52, 0.43, 0.32), ice), 0.34 * k2 * grit * (1.0 - dune));
      s += k2 * (0.30 + 0.5 * ice) * (g.rb - 0.5) + k2 * (0.20 + 0.45 * ice) * (g2.rb - 0.5); }
    // Layers of the ice, seen where a slope cuts them: seams of dark organics between pale beds, bent a little.
    if (ice > 0.02) {
      float y = vP.y + 0.10 * p.x + 7.0 * fbm(p / 67.0) + 0.7 * w1, bend = max(fp * length(s), 0.0), cut = ice * smoothstep(0.28, 0.75, length(s));
      float thick = nz(vec2(y / 71.0, 0.37)).g, thin = nz(vec2(y / 13.7, 0.71)).a;
      c = mix(c, vec3(0.135, 0.085, 0.052), cut * ((0.42 * smoothstep(0.52, 0.76, thick) * smoothstep(5.0, 1.0, bend) + 0.30 * smoothstep(0.60, 0.74, thin) * smoothstep(1.2, 0.25, bend)) * smoothstep(0.30, 0.66, fbm(pw / 23.0 + 5.0))));
      s += cut * 0.5 * normalize(s + 1e-4) * (thin - 0.5) * smoothstep(1.2, 0.25, bend);
    }
    // The dry bottom, with pale rims where the last pools dried.
    float flatland = (1.0 - dune) * (1.0 - ice) * smoothstep(0.35, 0.12, length(s));
    float salt = flatland * smoothstep(0.66, 0.78, swell(p * 0.13 + 41.0) + 0.10 * (w1 - 0.5)) * (0.4 + 0.6 * nz(p * 0.7).a);
    c = mix(c, vec3(0.33, 0.27, 0.20), 0.38 * salt);
#if SEA
    // Round the sea: what the liquid leaves when it draws back (around other lakes of Titan such pale rims are seen), and the dark sludge of its bed.
    { float y = vP.y + 0.16 * (w1 - 0.5) + 0.30 * (w2 - 0.5), rim = smoothstep(0.30, 0.42, y) * smoothstep(0.66, 0.46, y) + 0.8 * smoothstep(0.86, 1.00, y) * smoothstep(1.34, 1.08, y) + 0.45 * smoothstep(1.60, 1.75, y) * smoothstep(2.1, 1.8, y);
      c = mix(c, vec3(0.40, 0.33, 0.245) * (0.8 + 0.4 * w1), 0.62 * rim * (1.0 - ice) * smoothstep(0.34, 0.60, fbm(p / 11.0 + 9.0) + 0.25 * nz(p * 0.7).a) );
      c = mix(c, c * vec3(0.52, 0.48, 0.45), smoothstep(-0.05, -1.4, y)); }
#endif
    // Wind ripples on the dunes.
    if (dune > 0.01 && fp < 0.09) {
      float u = p.y * 1.0 + 0.16 * p.x + 0.9 * swell(p * 0.55), f = 1.0 - smoothstep(0.03, 0.09, fp);
      float r = u * 6.2832 / 0.42; s += dune * f * 0.16 * (0.5 + 0.8 * w1) * vec2(0.16, 1.0) * cos(r + 1.6 * sin(p.x * 0.7 + 3.0 * w2));
    }
    // Grain, clods.
    float g = 1.0 - smoothstep(0.012, 0.05, fp);
    if (g > 0.0) {
      vec4 a = nz(p * 0.9), b = nz(p * 0.9 + vec2(0.004, 0.0)), d = nz(p * 0.9 + vec2(0.0, 0.004));
      s += g * 0.30 * (1.0 - 0.5 * dune) * (vec2(b.r - a.r, d.r - a.r) + 0.6 * vec2(b.a - a.a, d.a - a.a));
      c *= 1.0 + g * 0.34 * (a.a - 0.5) + 0.24 * g * (a.r - 0.5);
    }
    // Pebbles of water ice, rounded by the river, in three sizes; the largest lie about as real bodies (stones.ts).
    float many = clamp(bed * 0.92 + (0.09 + 0.34 * smoothstep(0.52, 0.72, 0.6 * w2 + 0.4 * swell(p * 0.11 + 51.0))) * (1.0 - dune) * (1.0 - bed) * (1.0 - 0.6 * ice) + 0.30 * ice * clamp(length(s) * 1.5, 0.0, 1.0), 0.0, 1.0);
    vec3 icy = vec3(0.45, 0.375, 0.285);
    for (int n = 0; n < 3; n++) {
      float size = n == 0 ? 0.270 : n == 1 ? 0.128 : 0.046, f = 1.0 - smoothstep(size * 0.12, size * 0.34, fm);
      if (many < 0.02) continue;
      mat2 m = n == 0 ? mat2(0.92, 0.39, -0.39, 0.92) : n == 1 ? mat2(0.45, -0.89, 0.89, 0.45) : mat2(-0.71, 0.70, -0.70, -0.71);
      // (They lie in drifts with bare damp ground between; the finest are few, as in the picture from the surface.)
      float fill = many * (n == 0 ? 0.80 : n == 1 ? 0.72 : 0.36) * smoothstep(0.36, 0.64, swell(p * (n == 0 ? 0.42 : 0.7) + float(n) * 9.0) + 0.10 * many);
      // Too far to tell one from another: their mean.
      c = mix(c, icy * 0.72, (1.0 - f) * fill * 0.42); if (f <= 0.0 || fill < 0.01) continue;
      vec4 q = pebbles(m * p / size, fill, fm / size);
      if (q.x > 0.0) {
        float on = f * q.x; s = mix(s, s * 0.4 + clamp(q.yz * m, -2.2, 2.2) * 0.85, on);
        vec3 t = (q.w < 0.62 ? mix(icy, vec3(0.23, 0.165, 0.110), q.w * 1.3) : q.w < 0.86 ? vec3(0.17, 0.115, 0.074) : q.w < 0.93 ? vec3(0.070, 0.046, 0.032) : vec3(0.62, 0.55, 0.45)) * (0.78 + 0.4 * nz(p * 3.1 + q.w).r);
        c = mix(c, t, on * 0.92);
        cav *= mix(1.0, 0.80 + 0.20 / (1.0 + dot(q.yz, q.yz)), on); stone = max(stone, on);
        }
      if (q.x < 1.0) { float h = f * min(1.0, moat) * (1.0 - q.x); cav *= 1.0 - 0.52 * h; c *= 1.0 - 0.34 * h; }
    }
    c *= mix(1.0, 0.82, bed * (1.0 - stone));
    float lie = length(s * (1.0 - stone));
    // Where it has walked: the crust broken, the damp soil under it pressed flat, pits of the claws, crumbs round the rim.
    vec2 st; float over; vec3 trod = trodden(p, st, over); float pressed = clamp(-trod.x * 55.0, 0.0, 1.0);
    if (trod.y + trod.z > 0.004) {
      s = s * (1.0 - 0.55 * trod.y) + st * 1.6; stone *= 1.0 - 0.6 * trod.y;
      c = mix(c, c * mix(vec3(0.60, 0.56, 0.53), vec3(0.80, 0.78, 0.76), ice), 0.52 * trod.y * (1.0 - 0.4 * dune));
      c *= 1.0 + 0.55 * trod.z * (1.0 - trod.y); cav *= 1.0 - 0.15 * pressed; c *= clamp(1.0 + 26.0 * over, 0.66, 1.25);
    }
    vec3 n = normalize(vec3(-s.x, 1.0, -s.y));
    // Damp already (Huygens smelt methane); rain darkens it and fills the hollows.
    float low = smoothstep(0.47, 0.36, swell(p * 0.62 + 11.0)) * smoothstep(0.22, 0.05, length(s) * (1.0 - stone * 0.8)) * (1.0 - 0.75 * dune);
    float damp = clamp(0.25 * bed + uStorm.w * (1.0 - 0.45 * dune), 0.0, 1.0);
    if (uFlood.y > 0.02 && (SEA == 1 || kind.r > 0.01)) damp = max(damp, smoothstep(0.30, 0.04, vP.y - liquidLevel(p.y) + 0.12 * (w1 - 0.5)));
    damp = min(1.0, damp + 0.30 * trod.y * (1.0 - ice));
    float pool = max(low * smoothstep(0.35, 0.95, uStorm.w + 0.12 * (w1 - 0.5)), smoothstep(0.35, 0.75, uStorm.w) * smoothstep(0.008, 0.014, -trod.x) * smoothstep(0.16, 0.07, lie)) * (1.0 - stone);
    // The river leaves its bed dark and shining.
    c *= 1.0 - 0.52 * damp;
    if (pool > 0.0) {
      n = normalize(mix(n, vec3(0.0, 1.0, 0.0), 0.94 * pool)); c *= 1.0 - 0.45 * pool;
      // Rings of the drops.
      if (uStorm.z > 0.02 && fp < 0.03) for (int j = 0; j < 2; j++) {
        vec2 q = p * 3.1 + float(j) * 17.3; ivec2 id = ivec2(floor(q)); vec2 h = hash(id + j * 313); float t = fract(uTime * 0.34 + h.x), cyc = floor(uTime * 0.34 + h.x);
        vec2 o = fract(q) - 0.3 - 0.4 * hash(id + ivec2(cyc) * 31); float d = length(o), r = t * 0.42;
        n.xz += pool * step(h.y, uStorm.z) * (1.0 - t) * 0.5 * sin((d - r) * 60.0) * exp(-abs(d - r) * 26.0) * o / max(d, 0.02);
      }
      n = normalize(n);
    }
    float shade = stains(vP, vec3(0.0, 1.0, 0.0));
    vec3 light = skyLight(n) * open * cav * shade + sunLight(n) * mix(1.0, shade, 0.6) * mix(0.6, 1.0, cav) + lampLight(vP, n);
    vec3 col = c * light;
    float gloss = max(0.32 * damp * (0.4 + 0.6 * stone), pool), fr = 0.03 + 0.72 * pow(1.0 - max(0.0, dot(n, -ray)), 5.0);
    if (gloss > 0.01) { col += gloss * fr * mirrored(reflect(ray, n), 0.03) * shade * open; }
    gl_FragColor = show(fogged(col, ray, dist), 1.0);
  }`,
});

export const skyMaterial = (): THREE.ShaderMaterial => new THREE.ShaderMaterial({
  uniforms: shared,
  side: THREE.BackSide,
  depthWrite: false,
  vertexShader: `varying vec3 vD; void main() { vD = position; vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0); gl_Position = p.xyww; }`,
  fragmentShader: /* glsl */ `${COMMON}${PLANET}
  varying vec3 vD; uniform vec4 uMoon[${MOONS}];
  void main() {
    vec3 d = normalize(vD); vec3 c = haze(d);
    float up = max(d.y, 0.0);
    // Soft folds in the haze, drifting.
    vec2 q = d.xz / (up + 0.22) * 2.2 + uTime * 0.004; c *= 0.975 + 0.05 * fbm(q);
    float away = awayFromStorm(d), here = uStorm.x;
    float soft = length(fwidth(d)) / 0.112; vec4 s = saturn(d, soft * 0.7);
    // Clouds of methane: towers in the north that grow over the sky.
    vec2 g = vec2(d.x, d.z) / (up + 0.10);
    float turn = uTime * 0.006; vec2 h = d.xz / max(1e-3, length(d.xz));
    float puff = fbm(h * 5.2 + vec2(up * 3.0, up * 8.0 - turn * 2.0) + 1.4 * fbm(g * 1.3 + turn)), fine = fbm(g * 2.6 + turn * 3.0 + 4.0);
    float reach = mix(0.13, 1.25, smoothstep(0.15, 1.0, here)), high = mix(0.26, 1.7, smoothstep(0.0, 0.85, here));
    float edge = 1.0 - smoothstep(reach * 0.45, reach + 0.10, away + 0.34 * (puff - 0.5));
    float topY = high * (1.0 - 0.55 * smoothstep(0.0, reach + 0.02, away)) * (0.72 + 0.62 * puff);
    float cloud = edge * smoothstep(topY + 0.030, topY - 0.05, up) * smoothstep(0.02, 0.35, here + 0.10);
    float bulge = 0.55 * puff + 0.45 * fine, rim = smoothstep(0.16, 0.0, topY - up) * (1.0 - smoothstep(0.5, 0.95, here));
    vec3 cc = mix(vec3(0.095, 0.040, 0.0150), vec3(0.36, 0.158, 0.052), smoothstep(0.3, 0.72, bulge)) * (1.0 - 0.35 * here) + rim * vec3(0.24, 0.115, 0.036);
    // Under it hangs the rain, its lower edge sinking at a walking pace.
    float baseY = mix(0.035, 0.25, smoothstep(0.06, 0.5, here)) + 0.06 * puff, strand = fbm(h * 15.0 + up * 1.3), low = uStorm.y * (0.8 + 0.5 * strand);
    float curtain = smoothstep(0.10, 0.30, here) * edge * smoothstep(baseY + 0.05, baseY - 0.02, up) * smoothstep(low - 0.02, low + 0.03, up) * smoothstep(0.04, 0.12, here);
    float veil = edge * smoothstep(baseY + 0.02, baseY + 0.07, up);
    cloud *= mix(veil, 1.0, smoothstep(0.55, 0.9, here));
    // (Thicker haze low down eats the planet away toward the horizon.)
    float clear = unveiled(d);
    c = besideSaturn(c, s, clear);
    // The moons: small icy worlds, each with its own lit side.
    if (dot(d, uSaturn) > 0.25) {
      vec2 at = toward(d);
      for (int i = 0; i < ${MOONS}; i++) {
        vec4 m = uMoon[i]; vec2 o = (at - m.xy) / m.z; float r2 = dot(o, o), e = soft * 0.7 / m.z; if (r2 > (1.0 + e) * (1.0 + e) * 9.0) continue;
        vec3 n = vec3(o, sqrt(max(0.0, 1.0 - r2))); float lit = max(0.0, dot(n, normalize(vec3(-0.70, 0.08, 0.70))));
        float spots = nz(o * 0.045 + float(i) * 0.23).g; vec3 ice = vec3(1.02, 0.92, 0.76) * (0.62 + 0.62 * spots) * (0.02 + 1.25 * pow(lit, 0.7));
        float cover = (1.0 - smoothstep(1.0 - e, 1.0 + e, sqrt(r2))) * (m.w < 0.0 ? 1.0 - s.a : 1.0);
        c = besideSaturn(c, vec4(ice, cover), clear);
      }
    }
    c += meteor(d);
    c += exp(-34.0 * max(0.0, 1.0 - dot(d, uSaturn))) * vec3(0.10, 0.068, 0.032) * clear;
    c = mix(c, cc, 0.94 * cloud);
    c = mix(c, vec3(0.145, 0.060, 0.0205) * (0.72 + 0.6 * strand), 0.80 * curtain);
    c = mix(c, haze(normalize(vec3(d.x, 0.015, d.z))), exp(-up * 42.0) * 0.6);
    gl_FragColor = show(c, 1.0);
  }`,
});

/** Machines and stones. aCol: colour; aMat: x roughness, y metal, z 0 metal/paint, 1 ice stone, 2 membrane. */
export const solidMaterial = (instanced = false, twoSided = false): THREE.ShaderMaterial => new THREE.ShaderMaterial({
  uniforms: { ...shared, uGlow: { value: 0 }, uFrost: { value: 0 }, uReach: { value: new THREE.Vector2(24, 115) } },
  side: twoSided ? THREE.DoubleSide : THREE.FrontSide,
  vertexShader: /* glsl */ `
  attribute vec3 aCol, aMat; varying vec3 vP, vN, vC, vM, vO;
  ${instanced ? 'uniform vec2 uReach; attribute vec4 aSeed; varying vec4 vS;' : ''}
  void main() {
    vec4 p = vec4(position, 1.0); vec3 n = normal; vC = aCol; vM = aMat; vO = position;
    ${instanced ? 'vS = aSeed; vO = position + aSeed.xyz * 7.0; float s = aSeed.w, far = distance(instanceMatrix[3].xyz, cameraPosition), lim = s < 0.0875 ? uReach.x : min(uReach.y, s * 420.0); p.xyz *= 1.0 - smoothstep(lim * 0.72, lim * 0.97, far); p = instanceMatrix * p; mat3 m = mat3(instanceMatrix); n = m * (n / vec3(dot(m[0], m[0]), dot(m[1], m[1]), dot(m[2], m[2])));' : ''}
    p = modelMatrix * p; vP = p.xyz; vN = mat3(modelMatrix) * n;
    gl_Position = projectionMatrix * viewMatrix * p;
  }`,
  fragmentShader: /* glsl */ `${COMMON}
  uniform float uGlow, uFrost; varying vec3 vP, vN, vC, vM, vO;
  ${instanced ? 'varying vec4 vS;' : ''}
  /** Noise on a body from three sides. */
  vec4 body(vec3 p, vec3 n, float s) { vec3 w = abs(n); w = w * w * w; w /= w.x + w.y + w.z; return nz(p.yz * s) * w.x + nz(p.zx * s + 0.3) * w.y + nz(p.xy * s + 0.7) * w.z; }
  void main() {
    if (dot(uClip.xyz, vP) + uClip.w < 0.0) discard;
    vec3 ray = vP - cameraPosition; float dist = length(ray); ray /= dist;
    vec3 n = normalize(vN); if (!gl_FrontFacing) n = -n;
    vec3 c = vC; float rough = vM.x, metal = vM.y, fp = dist * 0.0012;
    vec3 e = vec3(0.0); float occ = 1.0;
    ${instanced ? /* glsl */ `
    // Water ice as hard as granite, rounded, stained by the fallout; darker and duller below.
    vec4 a = body(vO, n, 0.35), b = body(vO, n, 1.5);
    vec3 t = vec3(dFdx(a.g + 0.35 * b.g), dFdy(a.g + 0.35 * b.g), 0.0) * smoothstep(0.12, 0.02, length(fwidth(vO))); vec3 dx = dFdx(vP), dy = dFdy(vP);
    vec3 r1 = cross(dy, n), r2 = cross(n, dx); float det = dot(dx, r1);
    n = normalize(abs(det) * n - 0.055 * vS.w * sign(det) * (t.x * r1 + t.y * r2));
    // What it is made of: old ice stained by the fallout; clean pale ice; ice with bent dark seams; ice full of dark grains; hardened organics.
    float sort = fract(vS.x * 5.31 + vS.z * 3.17), tone = fract(vS.x * 13.0), stain = 0.55;
    vec3 pale = mix(vec3(0.47, 0.385, 0.285), vec3(0.30, 0.220, 0.150), smoothstep(0.25, 0.75, 0.6 * a.b + 0.4 * tone));
    if (sort < 0.40) c = pale;
    else if (sort < 0.58) { c = mix(vec3(0.66, 0.60, 0.50), vec3(0.50, 0.42, 0.32), a.b); stain = 0.32; e += 0.05 * c * max(0.0, dot(n, uSun) * 0.5 + 0.5) * vec3(1.0, 0.45, 0.14); }
    else if (sort < 0.78) { vec3 q = vO - vS.xyz * 7.0; float y = dot(q, normalize(vec3(tone - 0.5, 1.3, fract(tone * 7.0) - 0.5))) + 0.22 * (a.g - 0.5), band = sin(y * (9.0 + 9.0 * tone)) + 0.7 * sin(y * 27.0 + 2.0), w = fwidth(y) * 14.0; c = mix(pale * 1.12, vec3(0.115, 0.074, 0.046), 0.72 * smoothstep(0.35 - w, 0.75 + w, band)); stain = 0.35; }
    else if (sort < 0.92) { float g = smoothstep(0.02, 0.10, length(fwidth(vO))); c = mix(mix(pale * 1.05, vec3(0.075, 0.049, 0.033), smoothstep(0.58, 0.66, b.a)), pale * 0.8, g); }
    else { c = vec3(0.072, 0.047, 0.032) * (0.8 + 0.6 * a.b); stain = 0.15; }
    // Bruises where they knocked together, fine frost in the pits.
    c = mix(c, c * 1.35 + 0.03, 0.6 * smoothstep(0.60, 0.80, b.r)); c *= 0.78 + 0.40 * b.a;
    c = mix(c, vec3(0.110, 0.066, 0.038), stain * smoothstep(0.35, 0.9, n.y) * smoothstep(0.2, 0.7, a.r));
    float low = smoothstep(0.0, 0.55, vM.z + (vP.y - vS.y) / max(0.02, vS.w)); occ = mix(0.55, 1.0, low);
    c *= 1.0 - 0.42 * uStorm.w; rough = mix(0.72, 0.30, uStorm.w); metal = 0.0;` : /* glsl */ `
    // Dust of twenty years or of a walk; scuffs.
    vec4 a = body(vO, n, 0.6), b = body(vO, n, 3.3);
    float dirt = vM.z < 1.5 ? smoothstep(0.30, 1.05, 0.50 * a.g + 0.30 * b.r + 0.36 * n.y) * 0.75 + 0.12 * b.g : 0.0;
    c = mix(c, vec3(0.155, 0.098, 0.060), 0.60 * dirt); rough = mix(rough, 0.9, 0.7 * dirt); metal *= 1.0 - 0.8 * dirt;
    c *= 0.94 + 0.12 * b.a;
    c = mix(c, vec3(0.72, 0.62, 0.48), uFrost * smoothstep(0.72 - 0.5 * uFrost, 0.9 - 0.4 * uFrost, 0.5 * a.g + 0.5 * b.g + 0.12 * n.y));
    if (vM.z > 2.5) e = vec3(2.6, 0.62, 0.14) * uGlow * vC.r;`}
    vec3 light = skyLight(n) * occ + sunLight(n) * occ + lampLight(vP, n);
    // Under the hull it is dark.
    vec3 r = reflect(ray, n); vec3 env = haze(vec3(r.x, abs(r.y), r.z)) * (r.y < 0.0 ? mix(0.30, 1.0, smoothstep(-0.25, 0.0, r.y)) : 1.0);
    env = mix(env, skyLight(r) * 0.42, rough);
    float f = pow(1.0 - max(0.0, dot(n, -ray)), 5.0); vec3 f0 = mix(vec3(0.04), c, metal), F = f0 + (1.0 - f0) * f * (1.0 - 0.85 * rough);
    vec3 col = c * (1.0 - metal) * light + env * F * occ * (1.0 + metal);
    vec3 h = normalize(uSun - ray); float sh = mix(220.0, 6.0, sqrt(rough));
    col += (1.0 - uStorm.x) * F * pow(max(0.0, dot(n, h)), sh) * (sh * 0.02 + 0.25) * vec3(1.1, 0.72, 0.36);
    if (vM.z > 1.5 && vM.z < 2.5) col += c * 0.62 * (skyLight(-n) + sunLight(-n)); // light through the membrane
    gl_FragColor = show(fogged(col + e, ray, dist), 1.0);
  }`,
});

/** The scoured, shaded ground round a stone: darkens what lies under it. */
export const shadeMaterial = (): THREE.ShaderMaterial => new THREE.ShaderMaterial({
  uniforms: { ...shared, uReach: { value: new THREE.Vector2(24, 115) } },
  transparent: true, depthWrite: false, blending: THREE.MultiplyBlending, premultipliedAlpha: true,
  polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
  vertexShader: `uniform vec2 uReach; attribute vec4 aSeed; varying vec3 vP; varying vec3 vQ;
  void main() { float s = aSeed.w, far = distance(instanceMatrix[3].xyz, cameraPosition), lim = min(30.0, s < 0.0875 ? uReach.x : s * 420.0);
    vQ = vec3(position.xz, 1.0 - smoothstep(lim * 0.5, lim * 0.95, far)); vec4 p = instanceMatrix * vec4(position, 1.0); vP = p.xyz; gl_Position = projectionMatrix * viewMatrix * p; }`,
  fragmentShader: `precision highp float; uniform vec4 uClip; varying vec3 vP; varying vec3 vQ;
  void main() { if (dot(uClip.xyz, vP) + uClip.w < 0.0) discard; float r = length(vQ.xy); float k = vQ.z * 0.46 * smoothstep(1.0, 0.42, r); gl_FragColor = vec4(vec3(1.0 - k) * vec3(1.0, 1.0 - 0.10 * k, 1.0 - 0.16 * k), 1.0); }`,
});

/** Rain: large drops that sink no faster than snow does here, in a box that travels with the camera. */
export const rainMaterial = (): THREE.ShaderMaterial => new THREE.ShaderMaterial({
  uniforms: { ...shared, uBox: { value: new THREE.Vector3(16, 9, 16) }, uScale: { value: 800 } },
  transparent: true,
  depthWrite: false,
  vertexShader: /* glsl */ `${COMMON}${HEIGHT}
  uniform vec3 uBox; uniform float uScale; attribute vec4 aDrop; varying float vA; varying float vS;
  void main() {
    vec3 v = vec3(uWind.x * 0.8, -1.25 - 0.4 * aDrop.w, uWind.y * 0.8);
    vec3 p = aDrop.xyz * uBox + vec3(uWind.z, -(1.25 + 0.4 * aDrop.w) * uTime, uWind.w);
    p = mod(p - cameraPosition, uBox) - 0.5 * uBox; float l = length(p); vec3 w = p + cameraPosition;
    float size = 0.0045 + 0.0072 * aDrop.w; vA = step(fract(aDrop.w * 7.31 + aDrop.x), uStorm.z) * smoothstep(0.5 * uBox.x, 0.3 * uBox.x, l) * smoothstep(0.25, 0.8, l);
    gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0); vS = size;
    float d = size * 2.0 * uScale / gl_Position.w; vA *= min(1.0, d / 1.7); gl_PointSize = max(1.7, d * 1.15);
    if (vA < 0.01 || w.y < height(w.xz)) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  }`,
  fragmentShader: /* glsl */ `${COMMON}
  varying float vA; varying float vS;
  void main() {
    // Flattened from below by the thick air; the sky stands in it upside down.
    vec2 q = (gl_PointCoord - 0.5) * 2.0; q.y *= q.y > 0.0 ? 1.42 : 1.12; float r = dot(q, q); if (r > 1.0) discard;
    float up = q.y * 0.5 + 0.5; vec3 c = mix(vec3(0.14, 0.078, 0.032), vec3(0.95, 0.60, 0.26), smoothstep(0.35, 1.0, up)) * daylight();
    c += vec3(0.9, 0.68, 0.4) * smoothstep(0.10, 0.0, dot(q - vec2(-0.3, -0.42), q - vec2(-0.3, -0.42)));
    gl_FragColor = show(c, vA * 0.85 * (1.0 - smoothstep(0.72, 1.0, r)));
  }`,
});

/** Vapour, spray and dust: soft round puffs. */
export const puffMaterial = (): THREE.ShaderMaterial => new THREE.ShaderMaterial({
  uniforms: { ...shared, uScale: { value: 800 } },
  transparent: true,
  depthWrite: false,
  vertexShader: `uniform float uScale; attribute vec4 aPuff; varying vec2 vA; varying vec3 vP;
  void main() { vP = position; vA = aPuff.yz; vec4 p = viewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * p; gl_PointSize = min(420.0, aPuff.x * 2.0 * uScale / gl_Position.w); if (aPuff.y <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }`,
  fragmentShader: /* glsl */ `${COMMON}
  varying vec2 vA; varying vec3 vP;
  void main() {
    vec2 q = gl_PointCoord * 2.0 - 1.0; float r = dot(q, q); if (r >= 1.0) discard;
    float n = nz(gl_PointCoord * 0.35 + vA.y).g * 0.6 + nz(gl_PointCoord * 0.8 + vA.y * 1.7).r * 0.4;
    float a = vA.x * (1.0 - r) * (1.0 - r) * smoothstep(0.18, 0.72, n + 0.35 * (1.0 - r));
    vec3 c = mix(vec3(0.62, 0.43, 0.23), vec3(0.16, 0.10, 0.05), step(0.5, fract(vA.y * 0.5))) * daylight();
    gl_FragColor = show(c, a);
  }`,
});
