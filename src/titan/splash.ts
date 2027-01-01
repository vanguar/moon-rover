import * as THREE from 'three';
import { TOUCH } from '../venus/device';
import type { Ripples } from './ripples';
import { COMMON, PLANET, shared } from './shaders';

const N = TOUCH ? 800 : 3200, SHEETS = TOUCH ? 6 : 14, G = 1.352;
/** The fastest a drop falls through this air, m/s: 1.6 at a radius of 4.7 mm (Lorenz 1993), and as the root of the size. */
const sinks = (r: number) => Math.min(1.8, 1.6 * Math.sqrt(r / 0.0047));

/**
 * What a foot does to liquid methane. Where the pad strikes, a thin sheet is thrown up round it, tears into threads and the
 * threads into drops, none larger than holds together (some 9.5 mm across once they fall). Gravity is a seventh of the Earth's, so
 * the same kick throws them seven times higher; but air four times as dense as ours catches them, and they come down
 * no faster than 1.6 m/s. Where they fall they set off waves of their own (ripples.ts). Clods of damp soil fly by the same law.
 */
export class Splash {
  readonly group = new THREE.Group();
  private geo = new THREE.InstancedBufferGeometry();
  private pos = new THREE.InstancedBufferAttribute(new Float32Array(N * 4), 4);
  private vel = new THREE.InstancedBufferAttribute(new Float32Array(N * 4), 4);
  /** x, y, z, radius; speed; level it came from; age; 0 liquid, 1 soil. */
  private p = new Float32Array(N * 10);
  private next = 0;
  private live = 0;
  private sheet = new THREE.InstancedBufferGeometry();
  private sheetAt = new THREE.InstancedBufferAttribute(new Float32Array(SHEETS * 4).fill(-99), 4);
  private sheetHow = new THREE.InstancedBufferAttribute(new Float32Array(SHEETS * 4), 4);
  private sheets = 0;
  private sheetTill = 0;
  private sheetMesh: THREE.Mesh;
  private drops: THREE.Mesh;

  /** level: height of the surface under a point (far below where there is none); land: of the ground. */
  constructor(private level: (x: number, z: number) => number, private land: (x: number, z: number) => number, private ripples: Ripples) {
    const g = this.geo, q = new THREE.PlaneGeometry(2, 2);
    g.index = q.index;
    g.setAttribute('position', q.getAttribute('position'));
    g.setAttribute('aPos', this.pos.setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aVel', this.vel.setUsage(THREE.DynamicDrawUsage));
    g.instanceCount = 0;
    this.drops = new THREE.Mesh(g, dropMaterial());
    this.drops.renderOrder = 4;
    const ROUND = 72, UP = 9, s = this.sheet, at: number[] = [], idx: number[] = [];
    for (let j = 0; j <= UP; j++)
      for (let i = 0; i <= ROUND; i++) {
        at.push(i / ROUND, j / UP, 0);
        if (i < ROUND && j < UP) idx.push(j * (ROUND + 1) + i, j * (ROUND + 1) + i + 1, (j + 1) * (ROUND + 1) + i, j * (ROUND + 1) + i + 1, (j + 1) * (ROUND + 1) + i + 1, (j + 1) * (ROUND + 1) + i);
      }
    s.setAttribute('position', new THREE.Float32BufferAttribute(at, 3));
    s.setIndex(idx);
    s.setAttribute('aAt', this.sheetAt);
    s.setAttribute('aHow', this.sheetHow);
    s.instanceCount = SHEETS;
    this.sheetMesh = new THREE.Mesh(s, sheetMaterial());
    this.sheetMesh.renderOrder = 3;
    for (const m of [this.drops, this.sheetMesh]) {
      m.frustumCulled = false;
      m.visible = false;
      this.group.add(m);
    }
  }
  /** Pixels per metre at a metre's distance. */
  set scale(s: number) {
    (this.drops.material as THREE.ShaderMaterial).uniforms.uScale.value = s;
  }

  drop(x: number, y: number, z: number, vx: number, vy: number, vz: number, r: number, soil = 0, from = y): void {
    const p = this.p, o = this.next * 10;
    p[o] = x; p[o + 1] = y; p[o + 2] = z; p[o + 3] = r; p[o + 4] = vx; p[o + 5] = vy; p[o + 6] = vz; p[o + 7] = from; p[o + 8] = 0; p[o + 9] = soil;
    this.next = (this.next + 1) % N;
    this.live = Math.max(this.live, 1);
  }

  /** A body of this radius strikes the surface at so many m/s, moving along over it. */
  crown(x: number, z: number, radius: number, speed: number, along = { x: 0, z: 0 }): void {
    if (speed < 0.12) return;
    const y = this.level(x, z), hard = Math.min(4, speed), at = Math.random() * 6.283, run = Math.hypot(along.x, along.z);
    // What is thrown leaves somewhat faster than what struck; a foot that comes in on the run throws most of it ahead.
    const up = 0.34 + 0.72 * hard, out = 0.16 + 0.34 * hard, jets = 11 + Math.floor(Math.random() * 7);
    const n = Math.min(TOUCH ? 46 : 190, Math.round((TOUCH ? 18 : 78) * hard ** 1.2));
    for (let i = 0; i < n; i++) {
      // Not evenly: the rim gathers into threads, and each breaks into a string of drops, the last and slowest at its foot.
      const jet = Math.floor(Math.random() * jets), own = Math.sin(jet * 37.7 + at * 9), a = at + ((jet + 0.42 * own) / jets) * 6.283 + 0.07 * (Math.random() - 0.5);
      const ahead = run > 0.1 ? (Math.sin(a) * along.x + Math.cos(a) * along.z) / run : 0, lot = (1 + 0.55 * ahead * Math.min(1, run)) * (0.72 + 0.40 * Math.sin(jet * 2.3 + at)), s = lot * (0.30 + 0.70 * Math.random() ** 0.7);
      const r = Math.min(0.0062, 0.0013 + 0.0052 * Math.random() ** 2.6) * (Math.random() < 0.06 ? 1.5 : 1);
      this.drop(x + Math.sin(a) * radius, y + 0.02, z + Math.cos(a) * radius, Math.sin(a) * out * s + along.x * 0.42, up * s * (0.86 + 0.28 * Math.random()), Math.cos(a) * out * s + along.z * 0.42, r, 0, y);
    }
    if (hard > 0.45) {
      const k = this.sheets++ % SHEETS, now = shared.uTime.value;
      this.sheetAt.setXYZW(k, x, y, z, now);
      this.sheetHow.setXYZW(k, radius, hard, along.x * 0.42, along.z * 0.42);
      this.sheetAt.needsUpdate = this.sheetHow.needsUpdate = true;
      this.sheetTill = now + 1.2;
    }
    this.ripples.hit(x, z, radius * 0.95, Math.min(0.09, 0.030 * hard), Math.min(0.7, 0.22 * hard));
  }

  /** Crumbs of damp soil a foot kicks up. */
  clods(x: number, y: number, z: number, n: number, speed: number, along = { x: 0, z: 0 }): void {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 6.283, s = speed * (0.25 + 0.75 * Math.random());
      this.drop(x + 0.22 * Math.sin(a), y + 0.015, z + 0.22 * Math.cos(a), Math.sin(a) * s * 0.6 + along.x * Math.random(), s * (0.5 + 0.7 * Math.random()), Math.cos(a) * s * 0.6 + along.z * Math.random(), 0.0025 + 0.011 * Math.random() ** 3, 1, y);
    }
  }

  update(dt: number, wind: { x: number; z: number }): void {
    const now = shared.uTime.value, p = this.p;
    this.sheetMesh.visible = now < this.sheetTill;
    if (!this.live) return;
    this.live = 0;
    for (let o = 0; o < N * 10; o += 10) {
      const r = p[o + 3];
      if (r <= 0) continue;
      const soil = p[o + 9], top = soil ? 3.2 * Math.sqrt(r / 0.005) : sinks(r), ax = p[o + 4] - wind.x * 0.7, az = p[o + 6] - wind.z * 0.7, v = Math.sqrt(ax * ax + p[o + 5] ** 2 + az * az), k = 1 / (1 + (G * v * dt) / (top * top));
      p[o + 4] = ax * k + wind.x * 0.7;
      p[o + 5] = (p[o + 5] - G * dt) * k;
      p[o + 6] = az * k + wind.z * 0.7;
      const x = (p[o] += p[o + 4] * dt), y = (p[o + 1] += p[o + 5] * dt), z = (p[o + 2] += p[o + 6] * dt);
      p[o + 8] += dt;
      // (What lies below is looked up only where it may be near.)
      if (p[o + 5] < 0 && y < p[o + 7] + 1.2) {
        const l = this.level(x, z);
        if (y < l || y < this.land(x, z)) {
          if (l >= y && Math.random() < (TOUCH ? 0.25 : 0.5)) this.ripples.hit(x, z, 0.07, Math.min(0.006, 90 * r * r * -p[o + 5]), 4 * r);
          p[o + 3] = 0;
          continue;
        }
      }
      if (y < p[o + 7] - 60) {
        p[o + 3] = 0;
        continue;
      }
      // Threads at first, drops soon after.
      const thread = soil ? 0 : Math.max(0, 1 - p[o + 8] / (0.16 + 30 * r)), i = this.live++;
      this.pos.setXYZW(i, x, y, z, r);
      this.vel.setXYZW(i, p[o + 4], p[o + 5], p[o + 6], soil ? -1 - ((o * 0.0137) % 1) : thread);
    }
    this.geo.instanceCount = this.live;
    this.drops.visible = this.live > 0;
    for (const a of [this.pos, this.vel]) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, this.live * 4);
      a.needsUpdate = true;
    }
  }
}

/** What is seen through a clear body of liquid: the land and sky behind it, upside down. */
const THROUGH = /* glsl */ `
vec3 through(vec3 t) { return t.y > 0.0 ? haze(t) * 0.94 : mix(vec3(0.075, 0.034, 0.013) * daylight(), haze(vec3(t.x, 0.02, t.z)), smoothstep(-0.30, 0.0, t.y)); }`;

/** Drops of a clear liquid: the sky upside down inside, a dark rim, a glint; drawn out along their way while they are threads. */
const dropMaterial = () => new THREE.ShaderMaterial({
  uniforms: { ...shared, uScale: { value: 800 } },
  transparent: true,
  depthWrite: false,
  side: THREE.DoubleSide,
  vertexShader: /* glsl */ `uniform float uScale; attribute vec4 aPos, aVel; varying float vA, vLong, vSoil; varying vec2 vQ; varying vec3 vP, vSide, vUp;
  void main() {
    vec3 c = aPos.xyz, ray = normalize(c - cameraPosition), v = aVel.xyz - dot(aVel.xyz, ray) * ray; float fast = length(v), w = dot(c - cameraPosition, vec3(-viewMatrix[0][2], -viewMatrix[1][2], -viewMatrix[2][2]));
    vec3 up = fast > 0.02 ? v / fast : normalize(cross(vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]), ray)), side = normalize(cross(ray, up));
    // (Never thinner than a pixel or so: paler instead. A thread is as long as it travels in a few hundredths of a second, and the thinner for it.)
    float px = aPos.w * uScale / max(w, 0.05), wide = max(1.0, 0.85 / px), pull = max(0.0, aVel.w); vSoil = aVel.w < 0.0 ? 1.0 - fract(-aVel.w) * 0.6 : 0.0;
    float r = aPos.w * wide, more = pull * fast * 0.075; vLong = 1.0 + more / r; r *= mix(1.0, 0.62, pull * min(1.0, more / r));
    vA = min(1.0, 1.25 / wide); vQ = position.xy; vSide = side; vUp = up;
    vP = c + side * position.x * r + up * position.y * (r + more);
    gl_Position = projectionMatrix * viewMatrix * vec4(vP, 1.0);
  }`,
  fragmentShader: /* glsl */ `${COMMON}${PLANET}${THROUGH}
  varying float vA, vLong, vSoil; varying vec2 vQ; varying vec3 vP, vSide, vUp;
  void main() {
    // A capsule with a neck or two in it.
    float y = vQ.y * vLong, end = max(0.0, abs(y) - (vLong - 1.0)), neck = vLong > 1.6 ? 0.72 + 0.28 * sin(y * 1.9 + vLong * 7.0) : 1.0; vec2 q = vec2(vQ.x / neck, end * sign(y)); float r = dot(q, q); if (r >= 1.0) discard;
    vec3 ray = normalize(vP - cameraPosition), n = normalize(vSide * q.x + vUp * q.y - ray * sqrt(1.0 - r));
    if (vSoil > 0.0) { gl_FragColor = show(vec3(0.105, 0.070, 0.043) * vSoil * (skyLight(n) + sunLight(n)) + lampLight(vP, n) * 0.1, vA * smoothstep(1.0, 0.8, r)); return; }
    float f = 0.02 + 0.98 * pow(1.0 - sqrt(1.0 - r), 4.0); vec3 t = refract(ray, n, 0.775); t = refract(t, -normalize(n - 1.6 * dot(n, t) * t), 1.0);
    vec3 c = mix(through(t) * vec3(0.96, 0.92, 0.88), mirrored(reflect(ray, n), 0.1), f) + pow(max(0.0, dot(n, normalize(uSun - ray))), 90.0) * vec3(1.6, 0.85, 0.36) * (1.0 - uStorm.x) + lampLight(vP, n) * 0.05;
    gl_FragColor = show(c, vA * smoothstep(1.0, 0.75, r));
  }`,
});

/** The sheet thrown up round a foot, before it is torn to drops. */
const sheetMaterial = () => new THREE.ShaderMaterial({
  uniforms: shared,
  transparent: true,
  depthWrite: false,
  side: THREE.DoubleSide,
  vertexShader: /* glsl */ `${COMMON}
  attribute vec4 aAt, aHow; varying vec3 vP; varying vec2 vS; varying float vT, vSeed;
  /** Place on the sheet: a round, s from the foot to the rim. */
  vec3 on(float a, float s, float t) {
    vec2 dir = vec2(sin(a), cos(a)); float seed = fract(aAt.w * 7.13), run = length(aHow.zw), ahead = run > 0.04 ? dot(dir, aHow.zw / run) : 0.0;
    float lot = (1.0 + 0.5 * ahead * min(1.0, run * 2.0)) * (0.66 + 0.62 * nz(vec2(seed + 0.11 * sin(a), 0.11 * cos(a) + seed * 3.0)).g + 0.30 * nz(vec2(seed + 0.5 + 0.34 * sin(a), 0.34 * cos(a))).b);
    // Each part of it was thrown up at its own moment and has been falling since.
    float hard = min(aHow.y, 4.0), age = t * s, up = (0.30 + 0.64 * hard) * lot * (0.62 + 0.38 * s), out_ = (0.16 + 0.32 * hard) * lot;
    float y = max(up * age - 0.676 * age * age * (1.0 + 0.4 * up), -0.03 + 0.03 * s), r = aHow.x * (1.02 + 0.10 * t) + out_ * age;
    return vec3(aAt.x + dir.x * r + aHow.z * t, aAt.y + y, aAt.z + dir.y * r + aHow.w * t);
  }
  void main() {
    float t = uTime - aAt.w, a = position.x * 6.28319; vT = t; vS = position.xy; vSeed = fract(aAt.w * 3.7);
    if (t < 0.0 || t > 0.40) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
    vP = on(a, position.y, t); gl_Position = projectionMatrix * viewMatrix * vec4(vP, 1.0);
  }`,
  fragmentShader: /* glsl */ `${COMMON}${PLANET}${THROUGH}
  varying vec3 vP; varying vec2 vS; varying float vT, vSeed;
  void main() {
    vec3 ray = normalize(vP - cameraPosition), n = normalize(cross(dFdx(vP), dFdy(vP))); if (dot(n, ray) > 0.0) n = -n;
    // Thin films tear from the rim down: holes that grow, threads between them.
    float a = vS.x * 6.28319; vec2 ring = vec2(sin(a), cos(a)); float web = 0.55 * nz(ring * 0.42 + vec2(vSeed, vS.y * (0.30 + 0.5 * vT))).b + 0.45 * nz(ring * 0.95 + vec2(vSeed * 5.0, vS.y * (0.55 + 0.8 * vT) + 0.3)).b, age = vT / 0.34;
    float torn = smoothstep(0.0, 0.10, web - (0.16 + 0.62 * age * (0.55 + 0.6 * vS.y) + 0.10 * vS.y)); if (torn < 0.02) discard;
    vec3 wob = vec3(nz(vP.xz * 1.7 + vP.y).r - 0.5, nz(vP.zy * 2.1).r - 0.5, nz(vP.xy * 1.9).b - 0.5); n = normalize(n + 0.55 * wob);
    float c = max(0.0, dot(n, -ray)), f = 0.03 + 0.97 * pow(1.0 - c, 4.0), rim = 1.0 - smoothstep(0.0, 0.45, torn); vec3 col = mix(through(refract(ray, n, 0.80)), mirrored(reflect(ray, n), 0.1), clamp(f * 1.4, 0.0, 1.0));
    col += pow(max(0.0, dot(n, normalize(uSun - ray))), 60.0) * vec3(1.3, 0.7, 0.3) * (1.0 - uStorm.x);
    gl_FragColor = show(col, torn * (0.20 + 0.60 * f + 0.38 * rim) * smoothstep(1.10, 0.35, age));
  }`,
});
