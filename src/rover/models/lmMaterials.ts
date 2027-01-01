import * as THREE from 'three';

/**
 * What the LM was dressed in, after AS11-40-5922, AS15-87-11839 and AS15-88-11866:
 *  - blanket: black-painted outer sheets, slate grey in the sun, creased like paper;
 *  - foil: amber aluminised Kapton, a mirror broken into sharp flat facets, copper in the folds;
 *  - gold: the crinkled Mylar round the legs, and tape; copper below the knee of a leg;
 *  - panel: thin anodised aluminium sheets, flat, cream to grey, riveted, with taped joins;
 *  - thruster, bell, metal, white, black, deflector: the hardware.
 * The creases come from one baked tile of folded facets laid on by position (no UVs); its
 * slopes carry their variance down the mip levels, so far foil is rough, not noisy.
 */
export type LmSkin = 'blanket' | 'foil' | 'copper' | 'gold' | 'pad' | 'panel' | 'thruster' | 'bell' | 'metal' | 'white' | 'black' | 'deflector' | 'quilt';

const hash = (i: number, j: number, k: number) => {
  let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ Math.imul(k, 1440670441);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = Math.imul(h ^ (h >>> 16), 1597334677);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
};
/**
 * Creased paper, 0..1: the lowest of tilted planes round scattered points - flat facets that
 * meet in straight folds. `wrap`: period in cells (0: none).
 */
export function facets(x: number, y: number, seed: number, wrap = 0): number {
  const i = Math.floor(x), j = Math.floor(y), s = Math.floor(seed * 7.13);
  let lo = 9;
  for (let b = j - 2; b <= j + 2; b++)
    for (let a = i - 2; a <= i + 2; a++) {
      const ca = wrap ? ((a % wrap) + wrap) % wrap : a, cb = wrap ? ((b % wrap) + wrap) % wrap : b;
      const dx = x - a - hash(ca, cb, s), dy = y - b - hash(ca, cb, s + 1);
      // (All with the same curvature, so that two of them meet along a straight line.)
      const d = 0.34 * (dx * dx + dy * dy) + (hash(ca, cb, s + 2) - 0.5) * 0.9 * dx + (hash(ca, cb, s + 3) - 0.5) * 0.9 * dy + hash(ca, cb, s + 4) * 0.42;
      if (d < lo) lo = d;
    }
  return Math.min(1, Math.max(0, lo * 1.5 + 0.35));
}

const N = 256;
let tile: THREE.DataTexture | null = null;
/** Slopes (rg), height (b) and the mean square of the slope (a) of one tile. */
function creaseTile(): THREE.DataTexture {
  if (tile) return tile;
  const H = new Float32Array(N * N);
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const u = x / N, v = y / N;
      // Ridges and valleys: one layer folds up, the next one down.
      H[y * N + x] = 0.3 * facets(u * 7, v * 7, 3, 7) - 0.3 * facets(u * 9 + 0.37, v * 9, 11, 9) + 0.14 * facets(u * 21, v * 21 + 0.2, 23, 21);
    }
  // The long folds of a crushed sheet: straight ridges and troughs with flat flanks, each
  // running out to nothing at its ends.
  for (let k = 0; k < 110; k++) {
    const cx = hash(k, 1, 5), cy = hash(k, 2, 5), an = hash(k, 3, 5) * Math.PI, ca = Math.cos(an), sa = Math.sin(an);
    const len = 0.07 + 0.3 * hash(k, 4, 5) ** 2, wide = 0.025 + 0.07 * hash(k, 5, 5), wide2 = wide * (0.5 + hash(k, 7, 5)), amp = (hash(k, 6, 5) - 0.5) * 7 * Math.min(wide, wide2);
    for (let y = 0; y < N; y++)
      for (let x = 0; x < N; x++) {
        let dx = x / N - cx, dy = y / N - cy;
        dx -= Math.round(dx);
        dy -= Math.round(dy);
        const t = Math.abs(dx * ca + dy * sa) / len;
        if (t >= 1) continue;
        const d = dy * ca - dx * sa, f = 1 - t - Math.abs(d) / (d > 0 ? wide : wide2);
        if (f > 0) H[y * N + x] += f * amp;
      }
  }
  const d = new Uint8Array(N * N * 4), at = (x: number, y: number) => H[((y + N) % N) * N + ((x + N) % N)];
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const gx = (at(x + 1, y) - at(x - 1, y)) * 9, gy = (at(x, y + 1) - at(x, y - 1)) * 9, k = (y * N + x) * 4;
      d[k] = Math.max(0, Math.min(255, gx * 63.75 + 127.5));
      d[k + 1] = Math.max(0, Math.min(255, gy * 63.75 + 127.5));
      d[k + 2] = Math.max(0, Math.min(255, (H[y * N + x] + 0.5) * 170));
      d[k + 3] = Math.min(255, (gx * gx + gy * gy) * 63.75);
    }
  tile = new THREE.DataTexture(d, N, N);
  tile.wrapS = tile.wrapT = THREE.RepeatWrapping;
  tile.magFilter = THREE.LinearFilter;
  tile.minFilter = THREE.LinearMipmapLinearFilter;
  tile.generateMipmaps = true;
  tile.anisotropy = 4;
  tile.needsUpdate = true;
  return tile;
}

interface Look { color: [number, number, number]; metal: number; rough: number; crease: number; size: number; code: string }
const LOOKS: Record<LmSkin, Look> = {
  blanket: { color: [0.046, 0.047, 0.056], metal: 0.12, rough: 0.5, crease: 1.15, size: 1.3, code: 'c *= 0.72 + 0.6 * big + 0.35 * (h - 0.5); rough += 0.12 * (big - 0.5);' },
  foil: { color: [0.93, 0.5, 0.13], metal: 0.82, rough: 0.19, crease: 1.25, size: 1.15, code: 'c = mix(c, vec3(0.62, 0.17, 0.035), smoothstep(0.5, 0.2, h) * 0.75 + 0.3 * smoothstep(0.55, 0.8, big));' },
  copper: { color: [0.74, 0.25, 0.085], metal: 0.82, rough: 0.19, crease: 1.25, size: 1.15, code: 'c = mix(c, vec3(0.42, 0.07, 0.025), smoothstep(0.5, 0.2, h) * 0.8);' },
  gold: { color: [0.93, 0.66, 0.24], metal: 0.85, rough: 0.24, crease: 0.7, size: 0.3, code: 'c = mix(c, vec3(0.6, 0.2, 0.06), 0.9 * smoothstep(1.35, 1.2, vLmP.y + 0.1 * (big - 0.5))); c *= 0.75 + 0.5 * h;' },
  pad: { color: [0.72, 0.46, 0.15], metal: 0.78, rough: 0.28, crease: 1.1, size: 0.42, code: 'c *= 0.7 + 0.5 * h; float du = smoothstep(0.25, 0.8, big + 0.45 * vLmN.y + 0.4 * (h - 0.5)); c = mix(c * 0.8, vec3(0.1, 0.096, 0.09), du * 0.93); metal *= 1.0 - 0.8 * du; rough = mix(rough, 0.9, du);' },
  panel: { color: [0.43, 0.405, 0.325], metal: 0.3, rough: 0.42, crease: 0.085, size: 2.1, code: 'PANEL' },
  thruster: { color: [0.17, 0.17, 0.18], metal: 0.8, rough: 0.36, crease: 0.03, size: 0.5, code: '' },
  bell: { color: [0.085, 0.08, 0.075], metal: 0.5, rough: 0.5, crease: 0.03, size: 1, code: 'c *= 0.8 + 0.4 * big;' },
  metal: { color: [0.55, 0.555, 0.56], metal: 0.85, rough: 0.36, crease: 0.03, size: 0.6, code: '' },
  white: { color: [0.5, 0.49, 0.46], metal: 0, rough: 0.55, crease: 0, size: 1, code: 'c *= 0.9 + 0.2 * big;' },
  black: { color: [0.02, 0.02, 0.022], metal: 0.1, rough: 0.42, crease: 0.2, size: 1.1, code: '' },
  deflector: { color: [0.05, 0.051, 0.06], metal: 0.15, rough: 0.45, crease: 0.5, size: 0.6, code: 'c *= 0.75 + 0.5 * big;' },
  // The stage of Luna 21: glass cloth over many layers of film, sewn round its tanks, greyed by dust.
  quilt: { color: [0.47, 0.45, 0.39], metal: 0.06, rough: 0.5, crease: 0.75, size: 0.55, code: 'vec2 sq = abs(vLmP.xz) - 0.8; float sb = length(vec3(sq, vLmP.y - 1.03)) < 0.47 && max(-sq.x, -sq.y) < 0.36 ? 1.0 : 0.0; float sc = abs(vLmP.x) < abs(vLmP.z) ? vLmP.x : vLmP.z; float sd = sb > 0.5 ? abs(fract(atan(sq.x, sq.y) / 0.7854 + 0.37) - 0.5) * 0.7854 * length(sq) : abs(abs(sc) - 0.17); float sp = fwidth(sd) + 0.0015; float seam = 1.0 - smoothstep(0.003, 0.003 + sp, sd), hem = 1.0 - smoothstep(0.01, 0.05, sd); lmG.xyz *= 1.0 + 1.4 * hem; c *= 1.0 - 0.12 * hem; c *= 1.0 - 0.6 * seam * min(1.0, 0.006 / sp); c *= 0.78 + 0.3 * big + 0.22 * (h - 0.5); float du = smoothstep(0.35, 0.95, big * 0.7 + 0.5 * max(vLmN.y, 0.0) + 0.45 * smoothstep(1.0, 0.55, vLmP.y)); c = mix(c, vec3(0.105, 0.101, 0.095), du * 0.8); rough = mix(rough, 0.92, du);' },
};

const PANEL = /* glsl */ `
  // Each flat face is a sheet of its own: a shade apart, a few much darker.
  vec3 fn = normalize(cross(dFdx(vLmP), dFdy(vLmP)));
  vec3 kf = floor(fn * sign(dot(fn, vLmN)) * 6.0 + 0.5);
  float id = lmH(kf + 50.0), id2 = lmH(kf + 90.0);
  c *= 0.66 + 0.5 * id;
  c = mix(c, vec3(0.2, 0.2, 0.205), 0.75 * step(0.72, id2));
  // Joins down the face at uneven distances, rivets along them, bits of yellow tape over them.
  vec3 an = abs(vLmN);
  vec2 q = an.x > max(an.y, an.z) ? vLmP.zy : an.y > an.z ? vLmP.xz : vLmP.xy;
  float pw = max(fwidth(q.x), fwidth(q.y)), cell = floor(q.x / 0.46), off = (lmH(vec3(cell, kf.xy + 7.0)) - 0.5) * 0.2;
  float dx = q.x - (cell + 0.5) * 0.46 - off, cy = floor(q.y / 0.62), dy = q.y - (cy + 0.5) * 0.62 - (lmH(vec3(cy, kf.yz + 3.0)) - 0.5) * 0.3;
  float lineW = 0.005, seam = (1.0 - smoothstep(lineW * 0.5, lineW * 0.5 + pw, abs(dx))) * min(1.0, lineW / pw);
  float seamY = (1.0 - smoothstep(lineW * 0.5, lineW * 0.5 + pw, abs(dy))) * min(1.0, lineW / pw) * step(0.6, lmH(vec3(cy, cell + step(0.0, dx), 5.0)));
  seam = max(seam, seamY);
  float riv = 0.0, rf = 1.0 - smoothstep(0.003, 0.008, pw);
  if (rf > 0.0) { vec2 r = vec2(abs(dx) - 0.014, (fract(q.y / 0.055) - 0.5) * 0.055); riv = (1.0 - smoothstep(0.0035, 0.0035 + pw, length(r))) * rf; }
  float ty = floor(q.y / 0.21), th = lmH(vec3(ty, cell, kf.x + 31.0));
  float tp = step(0.6, th) * step(abs(dx), 0.026) * step(abs(q.y - (ty + 0.3 + 0.4 * lmH(vec3(cell, ty, 77.0))) * 0.21), 0.011) * (1.0 - smoothstep(0.01, 0.03, pw));
  c *= 1.0 - 0.7 * seam; c *= 1.0 - 0.6 * riv;
  c = mix(c, vec3(0.62, 0.33, 0.05), tp);
  c *= 0.9 + 0.2 * big; rough += 0.14 * (big - 0.5);
  // Thermal paint: the front is black on the right-hand side of who looks at it, and the
  // belly is lined with copper-red foil (AS15-88-11866, AS15-87-11839).
  float blk = step(0.15, vLmN.z) * step(0.9, vLmP.z) * step(0.06, vLmP.x);
  c = mix(c, vec3(0.02, 0.02, 0.022) + 0.05 * tp, blk);
  float belly = step(vLmN.y, -0.35) * step(vLmP.y, 4.7);
  c = mix(c, mix(vec3(0.5, 0.16, 0.06), vec3(0.2, 0.04, 0.02), smoothstep(0.55, 0.3, h)), belly);
  metal = mix(metal, 0.8, belly); rough = mix(rough, 0.3, belly); lmG.xyz *= 1.0 + 9.0 * belly;`;

const PARS = /* glsl */ `
varying vec3 vLmP, vLmN;
uniform sampler2D uCrease;
uniform vec2 uCr; // strength of the creases, size of the tile (m)
uint lmHu(uvec3 v) { v = v * 1664525u + 1013904223u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> 16u; v.x += v.y * v.z; return v.x; }
float lmH(vec3 i) { return float(lmHu(uvec3(ivec3(floor(i)) + 32768))) * (1.0 / 4294967295.0); }
vec4 lmTile(vec2 q) { vec4 t = texture2D(uCrease, q); return vec4(t.rg * 4.0 - 2.0, t.b, t.a * 4.0); }
// Two sizes of creases on the plane (U, V), turned against each other so that the tile never
// shows: slope in space, height in w; the slope lost to the mip levels goes into 'lost'.
vec4 lmPlane(vec2 q, vec3 U, vec3 V, inout float lost, float w) {
  vec2 a = mat2(0.83, 0.56, -0.56, 0.83) * q / uCr.y, b = mat2(0.42, -0.91, 0.91, 0.42) * q / (uCr.y * 2.63) + 0.37;
  vec4 A = lmTile(a), B = lmTile(b);
  vec2 s = (A.xy * mat2(0.83, 0.56, -0.56, 0.83)) * 0.6 + (B.xy * mat2(0.42, -0.91, 0.91, 0.42)) * 0.8;
  lost += w * (max(0.0, A.w - dot(A.xy, A.xy)) * 0.36 + max(0.0, B.w - dot(B.xy, B.xy)) * 0.64);
  return vec4(U * s.x + V * s.y, A.z * 0.5 + B.z * 0.5) * w;
}`;

const made = new Map<LmSkin, THREE.MeshStandardMaterial>();
/** One material per skin, shared by every LM of the page. */
export function lmMaterial(skin: LmSkin): THREE.MeshStandardMaterial {
  let m = made.get(skin);
  if (m) return m;
  const L = LOOKS[skin];
  m = new THREE.MeshStandardMaterial({ name: `lm-${skin}`, metalness: L.metal, roughness: L.rough, side: THREE.DoubleSide });
  m.color.setRGB(...L.color);
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uCrease = { value: creaseTile() };
    sh.uniforms.uCr = { value: new THREE.Vector2(L.crease, L.size) };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vLmP, vLmN;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLmP = position; vLmN = normal;')
      // (A flat sheet at a grazing Sun: bars of false shadow at the usual offset.)
      .replace('#include <shadowmap_vertex>', THREE.ShaderChunk.shadowmap_vertex.replace(/directionalLightShadow\.normalBias|directionalLightShadows\[ i \]\.shadowNormalBias/g, '$& * 3.0'));
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\n${PARS}`)
      .replace('#include <color_fragment>', /* glsl */ `#include <color_fragment>
  vec3 lmN = normalize(vLmN), lmW = abs(lmN); lmW *= lmW; lmW *= lmW; lmW /= lmW.x + lmW.y + lmW.z;
  float lmLost = 0.0; vec4 lmG = vec4(0.0);
  if (lmW.x > 0.02) lmG += lmPlane(vLmP.zy, vec3(0, 0, 1), vec3(0, 1, 0), lmLost, lmW.x);
  if (lmW.y > 0.02) lmG += lmPlane(vLmP.xz + 3.1, vec3(1, 0, 0), vec3(0, 0, 1), lmLost, lmW.y);
  if (lmW.z > 0.02) lmG += lmPlane(vLmP.xy + 7.7, vec3(1, 0, 0), vec3(0, 1, 0), lmLost, lmW.z);
  float lmRough = ${L.rough.toFixed(3)}, lmMetal = ${L.metal.toFixed(3)};
  {
    vec3 c = diffuseColor.rgb; float h = lmG.w, big = texture2D(uCrease, (vLmP.xy + vLmP.zy * 0.7) * 0.11).b, rough = lmRough, metal = lmMetal;
    big = smoothstep(0.2, 0.8, big);
    ${L.code === 'PANEL' ? PANEL : L.code}
    diffuseColor.rgb = max(c, 0.0); lmRough = clamp(rough, 0.06, 1.0); lmMetal = metal;
  }`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = min(1.0, sqrt(lmRough * lmRough + 0.5 * uCr.x * uCr.x * lmLost));')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = lmMetal;')
      .replace('#include <normal_fragment_maps>', /* glsl */ `#include <normal_fragment_maps>
  {
    vec3 g = mat3(lmMV) * (lmG.xyz * uCr.x) * faceDirection;
    normal = normalize(normal - (g - dot(g, normal) * normal));
  }`)
      .replace('#include <shadowmap_pars_fragment>', THREE.ShaderChunk.shadowmap_pars_fragment.split('interleavedGradientNoise( gl_FragCoord.xy ) * PI2').join('0.7'))
      .replace('void main() {', 'varying mat3 lmMV;\nvoid main() {');
    sh.vertexShader = sh.vertexShader.replace('varying vec3 vLmP, vLmN;', 'varying vec3 vLmP, vLmN;\nvarying mat3 lmMV;').replace('vLmN = normal;', 'vLmN = normal; lmMV = mat3(modelViewMatrix);');
  };
  if (skin === 'quilt') m.userData.noWear = true;
  m.customProgramCacheKey = () => `lm-${skin}`;
  made.set(skin, m);
  return m;
}
