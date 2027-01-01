import * as THREE from 'three';

/**
 * The loose ground of Mars close up, as relief: sand strewn with broken stones from 2 mm to
 * 5 cm, each with its own facets, height and tone (Jezero floor: PIA24547, PIA24836; the
 * ground under Ingenuity). Baked once on the GPU into a tile GROUND_TILE metres square that
 * repeats without a seam; the terrain shader lays it in turned pieces, so no repeat is seen.
 *
 * Three layers: 0 drifted sand with few stones, 1 the usual ground, 2 a gravel lag.
 * RG = slope / 2 (dh/dx, dh/dz), B = height / GROUND_TOP, A = tone (0.5 = the sand's own).
 */
export const GROUND_TILE = 2;
export const GROUND_TOP = 0.04;

const HEIGHT = /* glsl */ `
precision highp float;
precision highp int;
uniform float uLayer;
varying vec2 vUv;
uvec3 pcg(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
vec3 rnd(vec2 c, float s) { return vec3(pcg(uvec3(uint(c.x), uint(c.y), uint(s)))) * (1.0 / 4294967295.0); }
float noise(vec2 uv, float n, float s) {
  vec2 p = uv * n, i = floor(p), f = p - i;
  f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 j = mod(i + 1.0, n);
  return mix(mix(rnd(i, s).x, rnd(vec2(j.x, i.y), s).x, f.x), mix(rnd(vec2(i.x, j.y), s).x, rnd(j, s).x, f.x), f.y) - 0.5;
}
float smin(float a, float b, float k) { float h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }
void main() {
  vec2 uv = vUv;
  // Sand: soft swells, crumbs, grains.
  float h = 0.004 + 0.0050 * noise(uv, 9.0, 1.0) + 0.0030 * noise(uv, 23.0, 2.0) + 0.0016 * noise(uv, 61.0, 3.0)
    + 0.0010 * noise(uv, 151.0, 4.0) + 0.0007 * noise(uv, 331.0, 5.0);
  float tone = 0.5 + 0.10 * noise(uv, 331.0, 6.0) + 0.07 * noise(uv, 67.0, 7.0) + 0.05 * noise(uv, 13.0, 8.0);
  float sand = h;
  for (int k = 0; k < 6; k++) {
    float n = k == 0 ? 17.0 : k == 1 ? 31.0 : k == 2 ? 59.0 : k == 3 ? 109.0 : k == 4 ? 197.0 : 353.0;
    float cell = ${GROUND_TILE.toFixed(1)} / n, sd = 20.0 + float(k) * 7.0;
    // Share of the cells that hold a stone: the finer, the more of them.
    float fill = uLayer < 0.5 ? (k < 2 ? 0.03 : k == 2 ? 0.07 : k == 3 ? 0.14 : 0.3)
               : uLayer < 1.5 ? (k == 0 ? 0.08 : k == 1 ? 0.16 : k == 2 ? 0.28 : k == 3 ? 0.4 : 0.5)
                              : (k == 0 ? 0.26 : k == 1 ? 0.42 : k == 2 ? 0.55 : 0.66);
    vec2 p = uv * n, c = floor(p);
    for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
      vec2 g = c + vec2(float(i), float(j)), id = mod(g, n);
      vec3 a = rnd(id, sd);
      // (They gather: the chance changes over a hand's breadth.)
      if (a.x > fill * (0.45 + 1.1 * (noise((id + 0.5) / n, 7.0, 40.0) + 0.5))) continue;
      vec3 b = rnd(id, sd + 1.0), e3 = rnd(id, sd + 2.0);
      float R = cell * (0.17 + 0.28 * b.x * b.x);
      vec2 d = (p - g - 0.2 - 0.6 * a.yz) * cell / R;
      if (dot(d, d) > 1.9) continue;
      float an = b.y * 6.2832, cs = cos(an), sn = sin(an);
      d = mat2(cs, sn, -sn, cs) * d;
      d.y *= 1.0 + 0.55 * b.z;
      // A broken stone: a tilted top cut by six or seven fracture faces, no two alike.
      float top = 0.5 + 0.35 * e3.x + dot(d, e3.yz - 0.5) * 0.7, s = top;
      for (int f = 0; f < 7; f++) {
        vec3 q = rnd(id, sd * 31.0 + float(f));
        float w = (float(f) + q.x * 0.9) * 0.8976;
        s = smin(s, (0.62 + 0.36 * q.y - dot(d, vec2(cos(w), sin(w)))) * (0.9 + 2.2 * q.z), 0.12);
      }
      s += 0.09 * (rnd(floor(mod(uv * 700.0, 700.0)), 60.0).x - 0.5) * 0.35;
      // Sunk a little: the sand closes round its foot.
      float hs = sand + (s - 0.14) * R * 0.85;
      if (hs > h) {
        h = hs;
        vec3 t = rnd(id, sd + 3.0);
        // Dark basalt, rock of the sand's own brightness, pale dusty chips.
        float base = t.x < 0.46 ? mix(0.24, 0.36, t.y) : t.x < 0.8 ? mix(0.40, 0.54, t.y) : mix(0.60, 0.80, t.y);
        tone = base * (1.0 + 0.18 * noise(uv, 331.0, 9.0) + 0.12 * noise(uv, 151.0, 10.0));
      }
    }
  }
  float v = clamp(h / ${GROUND_TOP.toFixed(3)}, 0.0, 0.9999) * 255.0;
  gl_FragColor = vec4(floor(v) / 255.0, fract(v), tone, 1.0);
}`;

const SLOPE = /* glsl */ `
precision highp float;
uniform sampler2D uH;
uniform float uN;
float at(ivec2 p) { int n = int(uN); vec2 t = texelFetch(uH, ivec2((p.x + n) % n, (p.y + n) % n), 0).rg; return t.r + t.g / 255.0; }
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float k = ${GROUND_TOP.toFixed(3)} * uN / ${GROUND_TILE.toFixed(1)} * 0.5;
  vec2 s = vec2(at(p + ivec2(1, 0)) - at(p - ivec2(1, 0)), at(p + ivec2(0, 1)) - at(p - ivec2(0, 1))) * k;
  gl_FragColor = vec4(clamp(s * 0.25 + 0.5, 0.0, 1.0), at(p), texelFetch(uH, p, 0).b);
}`;

export function bakeGroundTile(renderer: THREE.WebGLRenderer, n: number): THREE.WebGLArrayRenderTarget {
  const vs = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
  const make = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>) =>
    new THREE.ShaderMaterial({ vertexShader: vs, fragmentShader, uniforms, depthTest: false, depthWrite: false, toneMapped: false, blending: THREE.NoBlending });
  const tmp = new THREE.WebGLRenderTarget(n, n, { depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  const out = new THREE.WebGLArrayRenderTarget(n, n, 3, {
    depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
    wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, anisotropy: Math.min(8, renderer.capabilities.getMaxAnisotropy()),
  });
  const layer = { value: 0 };
  const height = make(HEIGHT, { uLayer: layer }), slope = make(SLOPE, { uH: { value: tmp.texture }, uN: { value: n } });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), height);
  quad.frustumCulled = false;
  const scene = new THREE.Scene(), cam = new THREE.Camera();
  scene.add(quad);
  const old = renderer.getRenderTarget(), auto = renderer.autoClear, shadows = renderer.shadowMap.autoUpdate;
  renderer.autoClear = true;
  renderer.shadowMap.autoUpdate = false;
  for (let l = 0; l < 3; l++) {
    layer.value = l;
    quad.material = height;
    renderer.setRenderTarget(tmp);
    renderer.render(scene, cam);
    quad.material = slope;
    renderer.setRenderTarget(out, l);
    renderer.render(scene, cam);
  }
  renderer.setRenderTarget(old);
  renderer.autoClear = auto;
  renderer.shadowMap.autoUpdate = shadows;
  quad.geometry.dispose();
  height.dispose();
  slope.dispose();
  tmp.dispose();
  return out;
}

/** Needs NOISE_GLSL. Sets gTile (slope x, slope z, height m, tone) and returns the light that reaches the point. */
export const GROUND_TILE_GLSL = /* glsl */ `
uniform highp sampler2DArray uGround;
vec4 gTile;
vec3 tileHash(vec2 c) {
  uvec3 v = uvec3(uvec2(ivec2(c) + 1048576), 7u) * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return vec3(v) * (1.0 / 4294967295.0);
}
// The tile in turned, shifted pieces on a triangular net. Where two meet, the higher stone
// wins: no cross-fade, no ghost stones. lag: 0 clean sand .. 1 gravel, chosen piece by piece.
float groundTile(vec2 p, float lag, float fp, vec2 toSun, float cotEl) {
  vec2 q = p / 0.85;
  vec2 sk = vec2(q.x - q.y * 0.57735, q.y * 1.1547);
  vec2 b = floor(sk), f = sk - b;
  float up = step(1.0, f.x + f.y);
  vec3 w = up < 0.5 ? vec3(1.0 - f.x - f.y, f.x, f.y) : vec3(f.x + f.y - 1.0, 1.0 - f.y, 1.0 - f.x);
  vec2 gx = dFdx(p), gy = dFdy(p);
  vec4 t[3];
  vec3 sc, lay, an;
  vec2 off[3];
  for (int i = 0; i < 3; i++) {
    vec2 o = up < 0.5 ? (i == 0 ? vec2(0.0) : i == 1 ? vec2(1.0, 0.0) : vec2(0.0, 1.0)) : (i == 0 ? vec2(1.0) : i == 1 ? vec2(1.0, 0.0) : vec2(0.0, 1.0));
    vec3 h = tileHash(b + o);
    float a = h.x * 6.2831853, cs = cos(a), sn = sin(a);
    mat2 r = mat2(cs, sn, -sn, cs) / ${GROUND_TILE.toFixed(1)};
    an[i] = a; off[i] = h.yz; lay[i] = clamp(floor(lag * 3.0 + (h.y - 0.5) * 0.9), 0.0, 2.0);
    t[i] = textureGrad(uGround, vec3(r * p + h.yz, lay[i]), r * gx, r * gy);
    vec2 s = (t[i].xy - 0.5) * 4.0;
    t[i].xy = vec2(cs * s.x + sn * s.y, -sn * s.x + cs * s.y);
    sc[i] = w[i] * 3.0 + t[i].z;
  }
  float m = max(sc.x, max(sc.y, sc.z));
  // (Far off there are no stones left to cut: a wide, soft blend.)
  float soft = mix(0.05, 1.2, smoothstep(0.004, 0.03, fp));
  vec3 k = max(sc - m + soft, 0.0);
  k /= k.x + k.y + k.z;
  gTile = t[0] * k.x + t[1] * k.y + t[2] * k.z;
  float lit = 1.0;
#if GROUND > 0
  float ws = 1.0 - smoothstep(0.006, 0.016, fp);
  if (ws > 0.0) {
    // The stones' shadows: the height along the way to the Sun against the ray.
    int i = k.x >= k.y && k.x >= k.z ? 0 : k.y >= k.z ? 1 : 2;
    float cs = cos(an[i]), sn = sin(an[i]), h0 = t[i].z;
    mat2 r = mat2(cs, sn, -sn, cs) / ${GROUND_TILE.toFixed(1)};
    vec2 uv = r * p + off[i], du = r * toSun;
    gx = r * gx; gy = r * gy;
    float reach = 0.022 * min(cotEl, 4.0);
    for (int s = 1; s <= 5; s++) {
      float d = reach * float(s) * float(s) / 25.0;
      float hs = textureGrad(uGround, vec3(uv + du * d, lay[i]), gx, gy).b;
      lit = min(lit, 1.0 - smoothstep(0.0, 0.035, hs - h0 - d / (cotEl * ${GROUND_TOP.toFixed(3)}) - 0.012));
    }
    lit = mix(1.0, lit, ws);
  }
#endif
  gTile.z *= ${GROUND_TOP.toFixed(3)};
  return lit;
}
`;
