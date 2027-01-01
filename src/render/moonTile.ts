import * as THREE from 'three';

/**
 * The regolith of the Moon as relief, after the Apollo frames (AS11-40-5903, AS11-40-5878,
 * AS15-88-11866, AS16-113-18339): no smooth powder but a churned, pocked, lumpy surface all
 * the way to the horizon. Baked on the GPU into tiles that repeat without a seam, at three
 * scales; the terrain shader lays each in shifted pieces, so no repeat is seen.
 *
 * The tiles are never turned, so the shadows are baked in as well, for the Sun of the moment
 * (MoonTiles.setSun): a mip level then holds the right share of shade, and the ground stays
 * rough into the distance, where anything computed per pixel has to be faded out.
 *
 * Layers: two (even, rough) for each scale. RG = slope (dh/dx, dh/dz) / range, B = light
 * that reaches the point, A = tone (0.5 = the soil's own).
 */
const SIZES = [2.2, 17, 90];
const TOPS = [0.16, 1.2, 3.2];
const RANGES = [1.1, 0.8, 0.5];
const LAYERS = SIZES.length * 2;

const f = (v: number) => v.toFixed(4);
const pick = (a: number[]) => `(uScale == 0 ? ${f(a[0])} : uScale == 1 ? ${f(a[1])} : ${f(a[2])})`;

const HEIGHT = /* glsl */ `
precision highp float;
precision highp int;
// (Loop bounds from uniforms: the D3D compiler would unroll everything and take a minute.)
uniform int uOne;
uniform int uSeven;
uniform float uRough;
uniform float uTop;
varying vec2 vUv;
uvec3 pcg(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
vec3 rnd(vec2 c, float s) { return vec3(pcg(uvec3(uint(c.x), uint(c.y), uint(s) + uint(SCALE) * 977u + uint(uRough) * 5501u))) * (1.0 / 4294967295.0); }
// (mod(n, n) is not always 0 on a GPU, which left a ridge along the tile's edge.)
vec2 wrap(vec2 c, float n) { int m = int(n); return vec2((ivec2(c) + m) % m); }
float noise(vec2 uv, float n, float s) {
  vec2 p = fract(uv) * n, i = floor(p), g = p - i;
  i = wrap(i, n);
  g = g * g * g * (g * (g * 6.0 - 15.0) + 10.0);
  vec2 j = wrap(i + 1.0, n);
  return mix(mix(rnd(i, s).x, rnd(vec2(j.x, i.y), s).x, g.x), mix(rnd(vec2(i.x, j.y), s).x, rnd(j, s).x, g.x), g.y) - 0.5;
}
float smin(float a, float b, float k) { float h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }
// Pits: old impacts of every size, worn to different degrees, none of them round.
float pits(vec2 uv, float n, float s, float fill, float size, float deep, inout float tone) {
  // (The warp bends the outline; it grows with the pits.)
  vec2 wv = uv + vec2(noise(uv, n * 2.0, s + 1.0), noise(uv, n * 2.0, s + 2.0)) * 0.3 / n
               + vec2(noise(uv, n * 5.0, s + 3.0), noise(uv, n * 5.0, s + 4.0)) * 0.16 / n;
  vec2 p = wv * n, c = floor(p);
  float h = 0.0;
  for (int j = -uOne; j <= uOne; j++) for (int i = -uOne; i <= uOne; i++) {
    vec2 g = c + vec2(float(i), float(j)), id = wrap(g, n);
    vec3 a = rnd(id, s + 5.0);
    if (a.x > fill) continue;
    vec3 b = rnd(id, s + 6.0), e = rnd(id, s + 7.0);
    float R = 0.16 + 0.32 * b.x * b.x;
    vec2 d = p - g - 0.25 - 0.5 * a.yz;
    float an = e.x * 6.2832;
    d = vec2(d.x * cos(an) + d.y * sin(an), -d.x * sin(an) + d.y * cos(an)) * vec2(1.0, 1.0 + 0.35 * e.y);
    float q = length(d) / R;
    if (q > 2.0) continue;
    // Most are worn to dimples; a few are young and sharp, with a pale rim of fresh soil.
    float age = b.y, young = pow(age, 12.0);
    float D = R / n * size * deep * (0.14 + 0.4 * age * age + 0.4 * young);
    float k = max(1.0 - q * q, 0.0);
    float w = mix(0.55, 0.3, young), r = (q - 1.0) / w;
    h += -D * mix(k * k, k, young * 0.7) + D * (0.1 + 0.16 * young) * exp(-r * r) * (0.5 + 1.2 * (noise(uv, n * 5.0, s + 9.0) + 0.5));
    tone += young * 0.11 * (q < 1.0 ? 0.6 : max(0.0, 2.0 - q)) * (0.6 + 0.8 * (noise(uv, n * 5.0, s + 8.0) + 0.5));
  }
  return h;
}
// Shapeless hollows where the soil has settled or been kicked out: no rim, no outline to speak of.
float hollow(vec2 uv, float n, float s) {
  uv += vec2(noise(uv, n * 3.0, s + 1.0), noise(uv, n * 3.0, s + 2.0)) * 0.35 / n;
  return -smoothstep(0.1, 0.4, noise(uv, n, s) + 0.35 * noise(uv, n * 2.0, s + 3.0));
}
// Lumps: clods of soil (rounded, the soil's own tone) and, rarer, broken stones, all sunk a little.
void lumps(vec2 uv, float n, float s, float fill, float size, float stones, float bed, inout float h, inout float tone) {
  vec2 p = uv * n, c = floor(p);
  for (int j = -uOne; j <= uOne; j++) for (int i = -uOne; i <= uOne; i++) {
    vec2 g = c + vec2(float(i), float(j)), id = wrap(g, n);
    vec3 a = rnd(id, s);
    // (They gather: more in one place, almost none in the next.)
    float crowd = noise((id + 0.5) / n, 5.0, 40.0) + 0.6 * noise((id + 0.5) / n, 11.0, 41.0);
    if (a.x > fill * clamp(0.75 + 2.6 * crowd, 0.05, 2.2)) continue;
    vec3 b = rnd(id, s + 1.0), e = rnd(id, s + 2.0), t = rnd(id, s + 3.0);
    float R = size / n * (0.1 + 0.32 * b.x * b.x * b.x);
    vec2 d = (p - g - 0.2 - 0.6 * a.yz) * size / n / R;
    if (dot(d, d) > 1.9) continue;
    float an = b.y * 6.2832, cs = cos(an), sn = sin(an);
    d = mat2(cs, sn, -sn, cs) * d;
    d.y *= 1.0 + 0.6 * b.z;
    bool stone = t.x < stones;
    float top = 0.45 + 0.4 * e.x + dot(d, e.yz - 0.5) * 0.7, v = top;
    for (int k = 0; k < uSeven; k++) {
      vec3 q = rnd(id, s * 31.0 + float(k));
      float w = (float(k) + q.x * 0.9) * 0.8976;
      v = smin(v, (0.58 + 0.4 * q.y - dot(d, vec2(cos(w), sin(w)))) * (stone ? 0.9 + 2.0 * q.z : 0.7 + 0.8 * q.z), stone ? 0.1 : 0.45);
    }
    v += (noise(uv, 331.0, 9.0) * 0.16 + noise(uv, 151.0, 10.0) * 0.2) * (stone ? 0.5 : 1.0);
    float hs = bed + (v - 0.2) * R * (stone ? 0.9 : 0.75);
    if (hs > h) {
      h = hs;
      // Most fragments are breccia near the soil's tone under their dust, some dark basalt, a few pale.
      if (stone) tone = (t.y < 0.3 ? 0.4 : t.y < 0.85 ? 0.58 : 0.74) + 0.08 * (t.z - 0.5) + 0.08 * noise(uv, 331.0, 11.0);
    }
  }
}
void main() {
  vec2 uv = vUv;
  float h = 0.0, tone = 0.5, r = uRough;
#if SCALE == 0
    // 2.2 m: crust, crumbs, granules, finger-wide pits.
    float K = 0.6 + 0.5 * r;
    h = K * (0.022 * noise(uv, 5.0, 1.0) + 0.014 * noise(uv, 11.0, 2.0) + 0.009 * noise(uv, 23.0, 3.0) + 0.0050 * noise(uv, 47.0, 4.0)
      + 0.0032 * noise(uv, 97.0, 5.0) + 0.0020 * noise(uv, 197.0, 6.0) + 0.0011 * noise(uv, 401.0, 7.0)
      + 0.010 * hollow(uv, 9.0, 60.0) + 0.0055 * hollow(uv, 21.0, 64.0) + 0.0032 * hollow(uv, 53.0, 68.0) + 0.0016 * hollow(uv, 113.0, 72.0));
    h += pits(uv, 7.0, 100.0, 0.25, 2.2, 0.45, tone) + pits(uv, 19.0, 120.0, 0.2, 2.2, 0.6, tone) + pits(uv, 47.0, 140.0, 0.15, 2.2, 0.7, tone);
    float bed = h;
    lumps(uv, 13.0, 20.0, 0.14 + 0.22 * r, 2.2, 0.12, bed, h, tone);
    lumps(uv, 29.0, 27.0, 0.24 + 0.26 * r, 2.2, 0.18, bed, h, tone);
    lumps(uv, 61.0, 34.0, 0.36 + 0.24 * r, 2.2, 0.16, bed, h, tone);
    lumps(uv, 127.0, 48.0, 0.5 + 0.2 * r, 2.2, 0.14, bed, h, tone);
    tone += 0.07 * noise(uv, 401.0, 8.0) + 0.05 * noise(uv, 47.0, 12.0) + 0.05 * noise(uv, 9.0, 13.0);
    h += 0.075;
#elif SCALE == 1
    // 17 m: dents and bumps from a fist to a couple of metres.
    float K = 0.48 + 0.55 * r;
    h = K * (0.070 * noise(uv, 7.0, 1.0) + 0.050 * noise(uv, 15.0, 2.0) + 0.034 * noise(uv, 31.0, 3.0) + 0.021 * noise(uv, 61.0, 4.0)
      + 0.012 * noise(uv, 113.0, 5.0) + 0.0065 * noise(uv, 211.0, 6.0) + 0.003 * noise(uv, 397.0, 7.0)
      + 0.045 * hollow(uv, 11.0, 60.0) + 0.028 * hollow(uv, 27.0, 64.0) + 0.017 * hollow(uv, 59.0, 68.0) + 0.009 * hollow(uv, 131.0, 72.0));
    h += pits(uv, 7.0, 100.0, 0.4, 17.0, 0.24, tone) + pits(uv, 15.0, 120.0, 0.3 + 0.2 * r, 17.0, 0.32, tone)
       + pits(uv, 33.0, 140.0, 0.25 + 0.2 * r, 17.0, 0.42, tone) + pits(uv, 71.0, 160.0, 0.2, 17.0, 0.5, tone);
    float bed = h;
    lumps(uv, 41.0, 20.0, 0.05 + 0.1 * r, 17.0, 0.3, bed, h, tone);
    lumps(uv, 83.0, 27.0, 0.1 + 0.18 * r, 17.0, 0.3, bed, h, tone);
    lumps(uv, 167.0, 34.0, 0.2 + 0.2 * r, 17.0, 0.25, bed, h, tone);
    tone += 0.06 * noise(uv, 13.0, 12.0) + 0.05 * noise(uv, 43.0, 13.0) + 0.05 * noise(uv, 211.0, 8.0);
    h += 0.6;
#else
    // 90 m: worn craters 1-8 m wide, swells between them.
    float K = 0.6 + 0.6 * r;
    h = K * (0.20 * noise(uv, 7.0, 1.0) + 0.14 * noise(uv, 17.0, 2.0) + 0.085 * noise(uv, 37.0, 3.0) + 0.04 * noise(uv, 79.0, 4.0) + 0.016 * noise(uv, 163.0, 5.0));
    h += pits(uv, 11.0, 100.0, 0.5, 90.0, 0.17, tone) + pits(uv, 23.0, 120.0, 0.45 + 0.2 * r, 90.0, 0.2, tone) + pits(uv, 47.0, 140.0, 0.4 + 0.2 * r, 90.0, 0.24, tone);
    tone += 0.06 * noise(uv, 9.0, 12.0) + 0.05 * noise(uv, 29.0, 13.0) + 0.04 * noise(uv, 97.0, 8.0);
    h += 1.6;
#endif
  float v = clamp(h / uTop, 0.0, 0.9999) * 255.0;
  gl_FragColor = vec4(floor(v) / 255.0, fract(v), clamp(tone, 0.0, 1.0), 1.0);
}`;

const LIGHT = /* glsl */ `
precision highp float;
precision highp int;
uniform highp sampler2D uH;
uniform int uScale;
uniform float uN;
uniform vec3 uToSun; // (horizontal direction to the Sun, cot(elevation))
float at(ivec2 p) { int n = int(uN); vec2 t = texelFetch(uH, ivec2((p.x + 4 * n) % n, (p.y + 4 * n) % n), 0).rg; return t.r + t.g / 255.0; }
float lerpAt(vec2 p) {
  ivec2 i = ivec2(floor(p)); vec2 g = p - floor(p);
  return mix(mix(at(i), at(i + ivec2(1, 0)), g.x), mix(at(i + ivec2(0, 1)), at(i + ivec2(1, 1)), g.x), g.y);
}
float white(vec2 p, uint s) {
  uvec3 v = uvec3(uint(p.x), uint(p.y), s) * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> 16u; v.x += v.y * v.z;
  return float(v.x) * (1.0 / 4294967295.0) - 0.5;
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float top = ${pick(TOPS)}, size = ${pick(SIZES)}, range = ${pick(RANGES)};
  float perTexel = top * uN / size; // slope per unit of stored height per texel
  vec2 s = vec2(at(p + ivec2(1, 0)) - at(p - ivec2(1, 0)), at(p + ivec2(0, 1)) - at(p - ivec2(0, 1))) * perTexel * 0.5;
  float h0 = at(p), fall = 1.0 / (max(uToSun.z, 0.05) * perTexel), lit = 1.0;
  // To where the ray has climbed over the highest lump this tile can hold.
  float reach = min((uScale == 0 ? 0.5 : uScale == 1 ? 0.28 : 0.2) / fall, 0.45 * uN);
  for (int k = 1; k <= 36; k++) {
    float d = 1.0 + reach * pow(float(k) / 36.0, 1.7);
    float over = lerpAt(vec2(p) + uToSun.xy * d) - h0 - d * fall;
    // (The Sun is half a degree wide: the edge softens with the distance to what casts it.)
    lit = min(lit, 1.0 - smoothstep(-0.25 * fall, 0.35 * fall + d * 0.009 / perTexel, over));
  }
  // A little noise under the last bit, or the gentle slopes would show their 8-bit steps.
  vec2 dz = vec2(white(gl_FragCoord.xy, 3u), white(gl_FragCoord.xy, 4u)) / 255.0;
  gl_FragColor = vec4(clamp(s / range * 0.5 + 0.5 + dz, 0.0, 1.0), lit, texelFetch(uH, p, 0).b);
}`;

export class MoonTiles {
  private readonly out: THREE.WebGLArrayRenderTarget;
  private readonly heights: THREE.WebGLRenderTarget[] = [];
  private readonly light: THREE.ShaderMaterial;
  private readonly quad: THREE.Mesh;
  private readonly scene = new THREE.Scene();
  private readonly cam = new THREE.Camera();
  private readonly toSun = new THREE.Vector3(1, 0, 3);
  private readonly baked = new THREE.Vector3(0, -1, 0);
  /** Layers still to be redone for the new Sun. */
  private queue: number[] = [];

  constructor(private readonly renderer: THREE.WebGLRenderer, n: number, anisotropy: number) {
    const vs = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
    const make = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>) =>
      new THREE.ShaderMaterial({ vertexShader: vs, fragmentShader, uniforms, depthTest: false, depthWrite: false, toneMapped: false, blending: THREE.NoBlending });
    this.out = new THREE.WebGLArrayRenderTarget(n, n, LAYERS, {
      depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
      wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, anisotropy: Math.min(anisotropy, renderer.capabilities.getMaxAnisotropy()),
    });
    const heights = SIZES.map((_, k) => {
      const m = make(HEIGHT, { uOne: { value: 1 }, uSeven: { value: 7 }, uRough: { value: 0 }, uTop: { value: TOPS[k] } });
      m.defines = { SCALE: k };
      return m;
    });
    this.light = make(LIGHT, { uH: { value: null }, uScale: { value: 0 }, uN: { value: n }, uToSun: { value: this.toSun } });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), heights[0]);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
    for (let l = 0; l < LAYERS; l++) {
      const t = new THREE.WebGLRenderTarget(n, n, { depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
      this.quad.material = heights[l >> 1];
      heights[l >> 1].uniforms.uRough.value = l & 1;
      this.draw(t);
      this.heights.push(t);
    }
    for (const m of heights) m.dispose();
    this.quad.material = this.light;
  }

  get texture(): THREE.Texture {
    return this.out.texture;
  }

  /** Shadows for this Sun: at once (now), or a layer a frame once it has moved by half a degree. */
  setSun(dir: THREE.Vector3, now = false): void {
    if (now || (this.queue.length === 0 && this.baked.angleTo(dir) > 0.0087)) {
      this.baked.copy(dir);
      const h = Math.hypot(dir.x, dir.z) || 1e-6;
      this.toSun.set(dir.x / h, dir.z / h, Math.min(30, h / Math.max(dir.y, 0.02)));
      this.queue = Array.from({ length: LAYERS }, (_, l) => l);
    }
    do {
      const l = this.queue.shift();
      if (l === undefined) return;
      this.light.uniforms.uH.value = this.heights[l].texture;
      this.light.uniforms.uScale.value = l >> 1;
      // (Mips are made for all layers at a time: once, after the last.)
      this.out.texture.generateMipmaps = this.queue.length === 0;
      this.draw(this.out, l);
    } while (now);
  }

  private draw(target: THREE.WebGLRenderTarget, layer = 0): void {
    const r = this.renderer, old = r.getRenderTarget(), auto = r.autoClear, shadows = r.shadowMap.autoUpdate;
    r.autoClear = true;
    r.shadowMap.autoUpdate = false;
    r.setRenderTarget(target, layer);
    r.render(this.scene, this.cam);
    r.setRenderTarget(old);
    r.autoClear = auto;
    r.shadowMap.autoUpdate = shadows;
  }

  dispose(): void {
    this.out.dispose();
    for (const t of this.heights) t.dispose();
    this.light.dispose();
    this.quad.geometry.dispose();
  }
}

/** Needs NOISE_GLSL. moonTile returns (slope x, slope z, light, tone - 0.5) of one scale at a point. */
export const MOON_TILE_GLSL = /* glsl */ `
uniform highp sampler2DArray uGround;
vec3 tileHash(vec2 c, uint s) {
  uvec3 v = uvec3(uvec2(ivec2(c) + 1048576), s) * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return vec3(v) * (1.0 / 4294967295.0);
}
// The tile in shifted pieces on a triangular net, their borders wandering and soft. rough: the
// chance (0..1) that a piece is of the rough kind. Mostly one piece covers a point: one fetch.
vec4 moonTile(vec2 p, vec2 gx, vec2 gy, int k, float rough) {
  float size = k == 0 ? ${f(SIZES[0])} : k == 1 ? ${f(SIZES[1])} : ${f(SIZES[2])};
  float range = k == 0 ? ${f(RANGES[0])} : k == 1 ? ${f(RANGES[1])} : ${f(RANGES[2])};
  vec2 q = p / (size * 0.62) + float(k) * 3.7;
  q += (vec2(lnoised(q * 2.3 + 5.0).x, lnoised(q * 2.3 + 71.0).x) - 0.5) * 0.45;
  vec2 sk = vec2(q.x - q.y * 0.57735, q.y * 1.1547);
  vec2 b = floor(sk), g = sk - b;
  float up = step(1.0, g.x + g.y);
  vec3 w = up < 0.5 ? vec3(1.0 - g.x - g.y, g.x, g.y) : vec3(g.x + g.y - 1.0, 1.0 - g.y, 1.0 - g.x);
  vec3 m = max(w - max(w.x, max(w.y, w.z)) + 0.16, 0.0);
  m *= m;
  m /= m.x + m.y + m.z;
  vec4 a = vec4(0.0);
  for (int i = 0; i < 3; i++) {
    if (m[i] <= 0.01) continue;
    vec2 o = up < 0.5 ? (i == 0 ? vec2(0.0) : i == 1 ? vec2(1.0, 0.0) : vec2(0.0, 1.0)) : (i == 0 ? vec2(1.0) : i == 1 ? vec2(1.0, 0.0) : vec2(0.0, 1.0));
    vec3 h = tileHash(b + o, uint(k) + 7u);
    a += m[i] * textureGrad(uGround, vec3(p / size + h.yz, float(k * 2) + (h.x < rough ? 1.0 : 0.0)), gx / size, gy / size);
  }
  return vec4((a.xy - 0.5) * 2.0 * range, a.z, a.w - 0.5);
}
`;
