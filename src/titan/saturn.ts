import * as THREE from 'three';
import { TOUCH } from '../venus/device';
import { COMMON, MOONS, shared } from './shaders';

/**
 * Saturn, painted anew every frame or two into a picture of its own; the sky, the river and the pools take it from there.
 * Real: the flattening, the radii of the rings and their gaps, the shadows of globe and rings on each other, the
 * hexagon round the pole, a great white storm with its tail (as in 2010-2011), spokes on ring B, the radii and
 * periods of the moons. Invented: all of it runs 240 times faster, the moons are drawn four times larger, the storm,
 * spokes and hexagon are clearer than they would be (docs/TITAN.md).
 */
/** A day of Saturn (10.7 h) in seconds of ours. */
const DAY = 160, HOUR = DAY / 10.7;
/** Its half extents in the picture, in radii of the globe: the same in PLANET (shaders.ts). */
const W = 2.45, H = 1.05, TILT = 0.30, COS = Math.sqrt(1 - TILT * TILT);
/** Titan is 20.3 radii away: what comes nearer looks larger. */
const AWAY = 20.3;
/** Mimas, Enceladus, Tethys, Dione, Rhea: radius of the orbit and of the body (in radii of Saturn), period in hours, where it starts. */
const BODIES = [[3.08, 0.0033, 22.6, 0.9], [3.95, 0.0042, 32.9, 2.7], [4.89, 0.0088, 45.3, 5.9], [6.26, 0.0093, 65.7, 3.6], [8.74, 0.0127, 108.4, 0.55]];

const PAINT = /* glsl */ `${COMMON}
varying vec2 vUv; uniform float uTexel; uniform vec4 uAt[${MOONS}]; uniform vec3 uImpact;
const float B = ${TILT}, C = ${COS.toFixed(5)}, Q = 0.902, TAU = 6.2831853;
vec4 no(vec2 p, float lod) { return textureLod(uNoise, p, lod); }
float gate(float a, float b, float R, float w) { return smoothstep(a - w, a + w, R) * (1.0 - smoothstep(b - w, b + w, R)); }
/** How much of the light the rings stop at a radius, 0..1: D, C, B, the Cassini division, A with the gaps of Encke and Keeler, F. */
float rings(float R, float w) {
  if (R < 1.08 || R > 2.36) return 0.0;
  float l1 = no(vec2(R * 1.7, 0.37), max(0.0, log2(w * 435.0))).b, l2 = no(vec2(R * 6.3, 0.71), max(0.0, log2(w * 1600.0))).r, l3 = no(vec2(R * 17.0, 0.13), max(0.0, log2(w * 4350.0))).r;
  float fine = (l1 - 0.5) * 0.9 + (l2 - 0.5) * 0.8 + (l3 - 0.5) * 0.5;
  float a = 0.03 * gate(1.11, 1.235, R, w);
  a += gate(1.235, 1.525, R, w) * clamp(0.13 + 0.12 * smoothstep(1.3, 1.52, R) + 0.16 * fine, 0.02, 0.5);
  a += gate(1.525, 1.95, R, w) * clamp(0.80 + 0.12 * smoothstep(1.62, 1.75, R) + 0.34 * fine, 0.35, 0.99);
  a += gate(1.95, 2.025, R, w) * clamp(0.10 + 0.20 * fine + 0.08 * gate(1.975, 2.01, R, w), 0.02, 0.3);
  a += gate(2.025, 2.27, R, w) * clamp(0.62 - 0.10 * smoothstep(2.03, 2.2, R) + 0.16 * fine, 0.3, 0.8) * (1.0 - 0.95 * gate(2.2115, 2.2170, R, w) * min(1.0, 0.0055 / w)) * (1.0 - 0.8 * gate(2.2640, 2.2655, R, w) * min(1.0, 0.0015 / w));
  return a + 0.30 * gate(2.322, 2.330, R, w) * min(1.0, 0.008 / w);
}
/** Cloud tops: latitude (radians), longitude that turns with the planet, texel in radians. */
vec3 clouds(float lat, float lon, float px, float mu) {
  float lod = log2(px * 256.0 * 0.6);
  // Winds: a broad jet along the equator, narrow ones beyond, each band carried at its own rate.
  float jet = 0.030 * exp(-lat * lat * 14.0) + 0.0065 * cos(lat * 21.0) * smoothstep(0.15, 0.4, abs(lat)), turb = 0.0, curl = 0.0, eddies = 0.0;
  for (int k = 0; k < 2; k++) {
    float t = fract(uTime / 46.0 + 0.5 * float(k)), w = 1.0 - abs(2.0 * t - 1.0), l = (lon - jet * (t - 0.5) * 46.0) / TAU + 0.37 * float(k);
    vec4 a = no(vec2(l * 3.0, lat * 1.1 + 0.2), max(0.0, lod - 1.0));
    float wave = (a.g - 0.5) * 0.050 + (a.b - 0.5) * 0.030;
    vec4 b = no(vec2(l * 5.0 + wave * 1.6, (lat + wave) * 4.2), max(0.0, lod + 1.2)), c = no(vec2(l * 13.0 + a.g * 0.12, (lat + wave * 0.7) * 8.0 + 0.6), max(0.0, lod + 2.2));
    turb += w * wave; curl += w * (0.65 * (b.g - 0.5) + 0.35 * (c.g - 0.5)); eddies += w * (c.b - 0.5);
  }
  float y = lat + turb * 0.75;
  // Zones and belts, unevenly wide.
  float b1 = no(vec2(0.23, y * 0.55 + 0.11), max(0.0, lod - 1.5)).g, b2 = no(vec2(0.61, y * 1.35 + 0.4), max(0.0, lod - 0.5)).g, b3 = no(vec2(0.87, y * 3.7), max(0.0, lod + 1.0)).g;
  float band = 0.5 + 1.15 * (b1 - 0.5) + 0.85 * (b2 - 0.5) + 0.42 * (b3 - 0.5) + 0.42 * curl;
  band += 0.34 * exp(-y * y * 55.0) - 0.26 * exp(-pow((y - 0.27) / 0.055, 2.0)) - 0.20 * exp(-pow((y + 0.24) / 0.05, 2.0)) - 0.16 * exp(-pow((y - 0.88) / 0.06, 2.0));
  vec3 c = mix(vec3(0.56, 0.375, 0.205), vec3(1.0, 0.845, 0.590), smoothstep(0.08, 0.95, band));
  c = mix(c, vec3(0.80, 0.55, 0.33), 0.30 * smoothstep(0.35, 0.65, b2) * smoothstep(0.75, 0.2, abs(y)));
  c *= 1.0 + 0.16 * eddies * smoothstep(0.1, 0.35, abs(lat));
  // The hexagon: a jet stream with six sides round the pole, a dark eye in the middle.
  float co = 1.5708 - lat, side = mod(lon, TAU / 6.0) - TAU / 12.0, hex = co * cos(side) + 0.004 * (eddies + curl);
  c = mix(c, vec3(0.50, 0.47, 0.37), 0.75 * smoothstep(0.42, 0.24, co)); c = mix(c, vec3(0.44, 0.35, 0.21) * (1.0 + 0.5 * curl), smoothstep(0.226 + px, 0.216 - px, hex));
  c *= 1.0 + 0.32 * smoothstep(0.016 + px, 0.0, abs(hex - 0.226)) - 0.45 * smoothstep(0.055, 0.02, co);
  // The great storm: a bright head that boils, and a tail drawn right round behind it.
  float s = mod(lon - 1.1 + uTime * 0.0042, TAU), o = s > 3.14159 ? s - TAU : s, yS = lat - 0.61;
  float boil = no(vec2(o * 0.75 - uTime * 0.002, yS * 1.6 + uTime * 0.0016), max(0.0, lod)).r, roll = no(vec2(o * 1.9 + 0.3, yS * 3.1 - uTime * 0.0021), max(0.0, lod + 1.0)).g;
  float head = smoothstep(1.0, 0.35, length(vec2(o / 0.15, yS / 0.075)) + 1.1 * (boil - 0.5));
  float tail = smoothstep(0.0, 0.12, s) * exp(-s * 0.62) * smoothstep(1.0, 0.2, abs(yS + 0.030 * sin(s * 7.0 + 5.0 * (roll - 0.5))) / (0.055 + 0.022 * s) + 0.9 * (boil - 0.35));
  c = mix(c, vec3(1.10, 1.02, 0.84) * (0.80 + 0.42 * (0.5 * boil + 0.5 * roll)), clamp(head + 0.85 * tail, 0.0, 1.0) * 0.92);
  // Lesser spots.
  for (int i = 0; i < 5; i++) {
    vec2 h = hash(ivec2(i, 77)); float la = (i < 3 ? 1.0 : -1.0) * (0.36 + 0.46 * h.x), dl = mod(lon - TAU * h.y + uTime * 0.004 * (h.x - 0.5) + 3.14159, TAU) - 3.14159;
    float r = length(vec2(dl * cos(la) / 1.7, lat - la)) / (0.018 + 0.016 * h.y); c = mix(c, (i % 2 == 0 ? vec3(1.08, 0.98, 0.78) : vec3(0.42, 0.29, 0.17)), 0.62 * smoothstep(1.0 + px * 20.0, 0.55, r)); c *= 1.0 - 0.14 * smoothstep(0.5, 0.0, abs(r - 1.25));
  }
  return c * mix(vec3(0.86, 0.80, 0.78), vec3(1.0), smoothstep(0.0, 0.5, mu));
}
void main() {
  vec2 p = (vUv * 2.0 - 1.0) * vec2(${W}, ${H}); float px = uTexel;
  vec3 l = normalize(vec3(-0.70, 0.08, 0.70)); vec3 L = vec3(l.x, l.y * C + l.z * B, -l.y * B + l.z * C), V = vec3(0.0, B, C); // (across, along the pole, in the plane of the rings toward us)
  vec4 o = vec4(0.0);
  // The globe: where the line of sight meets a flattened ball.
  float qa = C * C + B * B / (Q * Q), qb = p.y * B * C * (1.0 / (Q * Q) - 1.0), qc = p.y * p.y * (B * B + C * C / (Q * Q)) + p.x * p.x - 1.0, D = qb * qb - qa * qc;
  float globe = clamp(0.5 + D / (4.0 * px * length(p) + 1e-4), 0.0, 1.0);
  if (globe > 0.0) {
    float z = (-qb + sqrt(max(D, 0.0))) / qa; vec3 P = vec3(p.x, p.y * C + z * B, -p.y * B + z * C), n = normalize(vec3(P.x, P.y / (Q * Q), P.z));
    float mu = max(0.0, dot(n, V)), lit = dot(n, L), lat = asin(clamp(n.y, -1.0, 1.0)), lon = atan(P.x, P.z) - uTime * TAU / ${DAY.toFixed(1)};
    vec3 c = clouds(lat, lon, px / max(0.28, mu), mu);
    float sun = pow(smoothstep(-0.05, 1.0, lit), 0.80) * pow(max(mu, 0.02), 0.22);
    // The rings' shadow, line by line; the moons' small ones.
    if (P.y < 0.0 && L.y > 0.0) { vec3 S = P - L * P.y / L.y; sun *= 1.0 - 0.88 * rings(length(S.xz), max(0.006, px * 2.0)); }
    for (int i = 0; i < ${MOONS}; i++) { vec3 m = uAt[i].xyz - P; float a = dot(m, L); if (a > 0.0) sun *= 1.0 - 0.85 * smoothstep(1.15, 0.75, length(m - a * L) / max(uAt[i].w * 2.2, px)); }
    c = c * (0.012 + 1.16 * sun);
    // A thin bluish edge of high haze.
    c += vec3(0.20, 0.23, 0.25) * pow(1.0 - mu, 4.0) * smoothstep(-0.05, 0.5, lit) * 0.6;
    float hit = length(p - uImpact.xy); c += uImpact.z * (vec3(1.6, 1.35, 1.0) * exp(-hit * hit * 5200.0) + vec3(0.30, 0.22, 0.13) * exp(-hit * 26.0));
    o = vec4(c, 1.0) * globe;
  }
  vec2 r = vec2(p.x, -p.y / B); float R = length(r), w = px * length(vec2(r.x, r.y / B)) / max(R, 1e-3), a = rings(R, max(w, 1e-4));
  if (a > 0.0) {
    float hue = no(vec2(R * 1.1, 0.53), 0.0).b;
    vec3 c = mix(mix(vec3(0.60, 0.50, 0.40), vec3(0.98, 0.85, 0.66), smoothstep(1.45, 1.75, R)), vec3(0.86, 0.79, 0.68), smoothstep(1.95, 2.05, R)) * (0.86 + 0.26 * hue);
    // Spokes: smudges of fine dust that ride round with ring B.
    float turn = atan(r.x, r.y) / TAU - uTime / ${DAY.toFixed(1)} + 0.05 * (R - 1.7), sp = no(vec2(turn * 1.0, 0.31 + 0.05 * R), 0.0).g;
    c *= 1.0 - 0.34 * smoothstep(0.60, 0.80, sp) * smoothstep(1.58, 1.68, R) * smoothstep(1.92, 1.82, R);
    // The A ring is brighter on two sides (clumps in it lie slantwise).
    c *= 1.0 + 0.07 * sin(2.0 * TAU * (turn + uTime / ${DAY.toFixed(1)}) + 0.7) * smoothstep(2.0, 2.05, R);
    vec3 P = vec3(r.x, 0.0, r.y), M = normalize(vec3(L.x, L.y / Q, L.z)); float al = dot(P, M);
    if (al < 0.0) c *= 0.025 + 0.975 * smoothstep(0.985, 1.015, length(P - al * M));
    a *= 0.97; float hide = p.y < 0.0 ? 0.0 : globe;
    o = p.y < 0.0 ? vec4(c * a + o.rgb * (1.0 - a), a + o.a * (1.0 - a)) : o + vec4(c, 1.0) * a * (1.0 - hide);
  }
  gl_FragColor = vec4(sqrt(clamp(o.rgb * 0.7, 0.0, 1.0)), o.a);
}`;

export class Saturn {
  private target: THREE.WebGLRenderTarget;
  private scene = new THREE.Scene();
  private camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private at = BODIES.map(() => new THREE.Vector4());
  private impact = new THREE.Vector3(0, 0, 0);
  private flash = 0;
  private flashIn = 70 + 60 * Math.random();
  private odd = 0;
  /** The meteor in Titan's own sky: from, to, age, how long it lasts; seconds until the next. */
  private from = new THREE.Vector3();
  private to = new THREE.Vector3();
  private age = 1e9;
  private lasts = 1;
  private strong = 1;
  meteorIn = 14 + 12 * Math.random();
  /** Called when a meteor lights up. */
  onMeteor = (): void => {};

  constructor() {
    const w = TOUCH ? 1024 : 1792;
    this.target = new THREE.WebGLRenderTarget(w, Math.round((w * H) / W), { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false });
    this.target.texture.anisotropy = 4;
    shared.uPlanet.value = this.target.texture;
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      uniforms: { ...shared, uTexel: { value: (2 * W) / w }, uAt: { value: this.at }, uImpact: { value: this.impact } },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: PAINT, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    }));
    quad.frustumCulled = false;
    this.scene.add(quad);
  }

  /** view: where the player looks; there the next meteor falls. */
  update(renderer: THREE.WebGLRenderer, dt: number, time: number, view: THREE.Vector3): void {
    BODIES.forEach(([orbit, body, hours, start], i) => {
      const a = start + (time * 2 * Math.PI) / (hours * HOUR), x = Math.sin(a) * orbit, near = Math.cos(a) * orbit;
      this.at[i].set(x, 0, near, body);
      const deep = near * COS, k = AWAY / (AWAY - deep);
      shared.uMoon.value[i].set(x * k, -near * TILT * k, body * 4 * k, near);
    });
    // Something falls into Saturn now and then: a point of light for two seconds.
    if ((this.flashIn -= dt) < 0) {
      this.flashIn = 100 + 120 * Math.random();
      this.flash = 1;
      const a = Math.random() * 6.283, r = 0.6 * Math.sqrt(Math.random());
      this.impact.set(-0.2 + r * Math.cos(a), 0.12 + r * Math.sin(a) * 0.8, 0);
    }
    this.flash = Math.max(0, this.flash - dt / 2.4);
    this.impact.z = this.flash > 0 ? Math.min(1, (1 - this.flash) * 8) * this.flash ** 1.5 * 1.5 : 0;
    this.meteor(dt, view);
    if (this.odd++ % 2) return;
    renderer.setRenderTarget(this.target);
    renderer.render(this.scene, this.camera);
    renderer.setRenderTarget(null);
  }

  private meteor(dt: number, view: THREE.Vector3): void {
    this.age += dt;
    const { uMeteor, uTrail } = shared;
    if ((this.meteorIn -= dt) < 0) {
      this.meteorIn = 18 + 34 * Math.random();
      if (shared.uStorm.value.x < 0.6) {
        const az = Math.atan2(view.x, view.z) + (Math.random() - 0.5) * 0.9, up = 0.42 + 0.35 * Math.random(), go = (Math.random() < 0.5 ? -1 : 1) * (0.12 + 0.28 * Math.random()), fall = 0.14 + 0.16 * Math.random();
        const dir = (v: THREE.Vector3, a: number, e: number) => v.set(Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e));
        dir(this.from, az, up);
        dir(this.to, az + go, Math.max(0.12, up - fall));
        this.strong = Math.random() < 0.25 ? 1.7 : 0.6 + 0.5 * Math.random();
        this.lasts = 1.6 + 1.6 * Math.random();
        this.age = 0;
        this.onMeteor();
      }
    }
    const t = this.age / this.lasts;
    if (t > 1.25) {
      uMeteor.value.w = uTrail.value.w = 0;
      return;
    }
    // It flares up, breaks in the end and is gone; its trail runs on after it and closes up within half a second
    // (left standing it looked as if the meteor had stopped in mid-sky).
    const s = Math.min(1, t), head = t < 1 ? Math.min(1, t * 5) * (0.55 + 0.45 * t + 1.1 * Math.exp(-(((t - 0.82) / 0.07) ** 2))) * (0.88 + 0.12 * Math.sin(this.age * 47)) * Math.min(1, (1 - t) * 12) : 0;
    const p = uMeteor.value, q = uTrail.value, back = Math.min(0.999, Math.max(0, t - 0.5) + Math.max(0, t - 0.75) ** 2 * 2), v = new THREE.Vector3();
    v.copy(this.from).lerp(this.to, s).normalize();
    p.set(v.x, v.y, v.z, this.strong * head);
    v.copy(this.from).lerp(this.to, back).normalize();
    q.set(v.x, v.y, v.z, this.strong * Math.min(1, t * 5) * (t < 0.85 ? 1 : ((1.25 - t) / 0.4) ** 2));
  }
}
