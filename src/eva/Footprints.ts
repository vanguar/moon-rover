import * as THREE from 'three';
import { newestOnTop, soilMark } from '../render/soilMark';
import type { TerrainData } from '../terrain/TerrainData';

/**
 * Bootprints of the lunar overshoes (A7L-B): 33.6 × 15.2 cm, eight transverse ribs
 * (NASM). Lunar regolith is cohesive and does not slump, so the prints keep sharp
 * walls and a crisp tread 1–2.5 cm deep (AS11-40-5878), and they never fade - no wind.
 * A hop lands both feet side by side; a fast one drags the toe and throws a smear
 * of soil forward.
 *
 * Drawn as quads lying on the ground with a height field evaluated in the shader (see
 * src/render/soilMark.ts): the sun-side wall throws its shadow on the floor, the far wall
 * is bright. Every print differs a little: depth, angle, smear, what has crumbled.
 */
const N = 900;
type Spot = { x: number; z: number };
const LEN = 0.336;
/** Quad size: the print plus room for the raised rim and the forward smear. */
const QL = 0.62, QW = 0.3;

export class Footprints {
  readonly mesh: THREE.InstancedMesh;
  private params: THREE.InstancedBufferAttribute;
  private head = 0;
  private used = 0;
  private m4 = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private up = new THREE.Vector3(0, 1, 0);
  private n = [0, 1, 0];

  constructor(private terrain: TerrainData, sunDir: THREE.Vector3, private cap = N) {
    const geo = new THREE.PlaneGeometry(QL, QW);
    geo.rotateX(-Math.PI / 2); // local x: along the foot (toe +x), local z: across, y: up
    this.params = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    geo.setAttribute('aParam', this.params);
    const mat = soilMark('boot', { uSun: { value: sunDir } },
      /* glsl */ `
        attribute vec3 aParam;
        varying vec2 vQ;
        varying vec3 vP;
        varying mat3 vR;`,
      /* glsl */ `
          // Plane y became local -z (rotateX(-π/2)), so vQ = (local x, local z).
          vQ = (uv - 0.5) * vec2(${QL.toFixed(3)}, -${QW.toFixed(3)});
          vP = aParam;
          vR = mat3(instanceMatrix);
          vMarkW = (instanceMatrix * vec4(position, 1.0)).xyz;`,
      /* glsl */ `
        uniform vec3 uSun;
        varying vec2 vQ;
        varying vec3 vP; // depth (m), smear 0..1, seed
        varying mat3 vR;
        // The overshoe's outline: a round heel, a slight waist, the ball the widest; the print
        // sits 6 cm back in the quad (room for the smear ahead of the toe).
        float sole(vec2 q) {
          q.x += 0.06;
          float hw = 0.068 + 0.009 * smoothstep(-0.03, 0.06, q.x) * smoothstep(0.19, 0.1, q.x) - 0.004 * exp(-pow((q.x + 0.035) / 0.04, 2.0));
          float r = hw - 0.006;
          vec2 d = abs(q) - vec2(${(LEN / 2).toFixed(4)} - r, 0.006);
          return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - r;
        }
        // Of this spot: how far the wall has crumbled, how whole the bars are, clods outside; how
        // much of the relief a pixel can still show.
        float crumble, whole, clod, fine;
        // Height over the ground. The sole's ribs cut grooves; the soil between them stands as
        // broad flat-topped bars, clear of a smooth border all round (AS11-40-5878).
        float hgt(vec2 q) {
          float s = sole(q) + crumble;
          float inside = smoothstep(0.003, -0.007, s);
          float x = (q.x + 0.06) / ${LEN.toFixed(3)} + 0.5;
          float c = abs(fract(x * 9.0 + vP.z * 0.3 + q.y * (vP.z - 0.5) * 0.8) - 0.5) * 2.0;
          float bar = smoothstep(0.26, 0.5, c) * smoothstep(-0.008, -0.017, s);
          // (The heel and the toe go in the deepest.)
          float deep = 0.84 + 0.3 * smoothstep(0.35, 0.05, x) + 0.16 * smoothstep(0.72, 0.95, x);
          float h = (-vP.x * deep + 0.0075 * bar * whole * fine) * inside;
          float rim = exp(-pow((s - 0.013) / 0.014, 2.0)) * (1.0 - inside);
          h += rim * (0.0015 + 0.0075 * clod) * min(1.0, vP.x / 0.015);
          float ahead = smoothstep(0.0, 0.2, q.x - 0.1) * smoothstep(0.28, 0.12, q.x - 0.1) * smoothstep(0.08, 0.0, abs(q.y));
          return h + vP.y * 0.006 * ahead * clod;
        }`,
      /* glsl */ `
          float far = length(vMarkW - cameraPosition);
          vec2 o = vQ + floor(vP.z * 997.0);
          float n1 = vn2(o * 24.0), n2 = vn2(o * 90.0);
          // (Here the wall stands clean, there it has slumped.)
          crumble = ((n1 - 0.5) * 0.008 + (n2 - 0.5) * 0.009 * smoothstep(0.35, 0.7, n1)) * 1.1;
          whole = 0.25 + 0.75 * smoothstep(0.16, 0.38, vn2(o * 21.0 + 7.0));
          clod = smoothstep(0.35, 0.75, vn2(o * 62.0 + 3.0)) * smoothstep(0.25, 0.65, vn2(o * 17.0 + 11.0));
          float px = length(vec2(dFdx(vQ.x), dFdy(vQ.x)));
          fine = 1.0 - smoothstep(0.007, 0.016, px);
          vec3 V = (cameraPosition - vMarkW) * vR, L = uSun * vR; // (into the print's frame)
          vec2 q = vQ;
          // Down the line of sight to the relief.
          float deepest = vP.x * 1.15, nearV = 1.0 - smoothstep(5.0, 9.0, far);
          if (nearV > 0.0 && V.y > 0.0) {
            vec2 dir = -V.xz / max(V.y, 0.25 * length(V)) * nearV;
            float t0 = 0.0, t1 = 0.0, e0 = 0.0, e1 = -hgt(vQ);
            for (int i = 1; i <= 7; i++) {
              if (e1 <= t1) break;
              t0 = t1; e0 = e1;
              t1 = deepest * float(i) / 7.0;
              e1 = -hgt(vQ + dir * t1);
            }
            float a = e0 - t0, b = t1 - e1;
            q += dir * mix(t0, t1, clamp(a / max(a + b, 1e-5), 0.0, 1.0));
          }
          float edge = sole(q) + crumble, e = max(0.0025, px * 0.5);
          float h = hgt(q);
          vec2 g = vec2(hgt(q + vec2(e, 0.0)) - hgt(q - vec2(e, 0.0)), hgt(q + vec2(0.0, e)) - hgt(q - vec2(0.0, e))) / (2.0 * e);
          // Grains on the pressed floor, clods on the rim; cracks in the lifted crust.
          float inside = smoothstep(0.004, -0.005, edge), rim = exp(-pow((edge - 0.014) / 0.018, 2.0)) * (1.0 - inside);
          float gn = (1.0 - smoothstep(0.0015, 0.005, px));
          vec2 of = q + floor(vP.z * 997.0);
          vec2 f0 = vec2(vn2(of * 170.0), vn2(of * 60.0)), fx = vec2(vn2((of + vec2(0.002, 0.0)) * 170.0), vn2((of + vec2(0.002, 0.0)) * 60.0)), fz = vec2(vn2((of + vec2(0.0, 0.002)) * 170.0), vn2((of + vec2(0.0, 0.002)) * 60.0));
          vec2 amp = vec2(0.0006 + 0.0012 * rim, 0.0009 * inside + 0.007 * rim) * gn;
          g += vec2(dot(amp, fx - f0), dot(amp, fz - f0)) / 0.002;
          float crack = rim * smoothstep(0.07, 0.0, abs(vn2(of * 19.0 + 31.0) - 0.5)) * smoothstep(0.035, 0.012, edge) * gn;
          mN = normalize(vR * vec3(-g.x, 1.0, -g.y));
          // Shadows inside the print: toward the Sun, over the wall and the bars.
          float lh = length(L.xz), tanEl = max(L.y / max(lh, 1e-3), 0.06), dark = 0.0;
          vec2 sd = L.xz / max(lh, 1e-3);
          float reach = min((vP.x + 0.008) / tanEl, 0.24);
          for (int i = 1; i <= 8; i++) {
            float t = float(i) / 8.0;
            t *= t * reach;
            dark = max(dark, smoothstep(0.0, 0.0016, hgt(q + sd * t) - h - tanEl * t));
          }
          mSun = 1.0 - dark * (1.0 - smoothstep(0.02, 0.05, px) * 0.5);
          // Pressed soil is a little darker, freshly turned a little paler.
          mTone = mix(1.0, 0.93, inside) * (1.0 + 0.1 * rim * clod) * (1.0 - 0.7 * crack);
          float w = max(smoothstep(0.045, 0.012, edge + (n1 - 0.5) * 0.03), vP.y * 0.55 * smoothstep(0.1, 0.16, vQ.x) * smoothstep(0.1, 0.03, abs(vQ.y)) * smoothstep(0.3, 0.6, n1 * 0.6 + n2 * 0.4));
          vec2 m = vec2(${(QL / 2).toFixed(3)}, ${(QW / 2).toFixed(3)}) - abs(vQ);
          mA = w * smoothstep(0.0, 0.015, min(m.x, m.y)) * (1.0 - smoothstep(60.0, 110.0, far));`);
    newestOnTop(mat, 2);
    this.mesh = new THREE.InstancedMesh(geo, mat, cap);
    (this.mesh.instanceMatrix.array as Float32Array).fill(0); // not yet trodden: nothing to draw
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
    this.mesh.renderOrder = 1;
  }

  /** Both feet of a landing at (x, z), body heading yaw, horizontal speed v (m/s). */
  land(x: number, z: number, yaw: number, v: number, rnd: () => number = Math.random): void {
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    for (const side of [-1, 1]) {
      const px = x - fz * side * 0.14 + fx * (rnd() - 0.5) * 0.08, pz = z + fx * side * 0.14 + fz * (rnd() - 0.5) * 0.08;
      this.add(px, pz, yaw + (rnd() - 0.5) * 0.2 + side * 0.06, 0.012 + rnd() * 0.013 + 0.004 * Math.min(1, v / 2), Math.min(1, v / 2) * (0.4 + 0.6 * rnd()), rnd());
    }
  }

  /** One boot coming down at (x, z) in a walk or a lope. */
  step(x: number, z: number, yaw: number, v: number, rnd: () => number = Math.random): void {
    this.add(x, z, yaw + (rnd() - 0.5) * 0.15, 0.011 + rnd() * 0.01 + 0.005 * Math.min(1, v / 1.5), Math.min(1, v / 1.5) * (0.3 + 0.7 * rnd()), rnd());
  }

  /**
   * What the crew left behind before the player came: the soil trodden over round the
   * lander, the flag and the instruments, and the trails between them (every photograph
   * of those places shows it). Where each foot stood is not known: laid out by chance,
   * the same way every time.
   */
  trample(lm: Spot, spots: (Spot & { n: number; r: number })[], blocked: (x: number, z: number) => boolean): void {
    let seed = 20171;
    const rnd = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 8) / 16777216;
    };
    const room = () => this.used < this.cap;
    // One man's way from a to b: it bends, the steps are uneven; now and then a hop.
    const walk = (a: Spot, b: Spot, bend: number) => {
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      let x = a.x, z = a.z, side = 1;
      for (let i = 0; i < len * 4 && room(); i++) {
        const left = Math.hypot(b.x - x, b.z - z);
        if (left < 0.4) return;
        const yaw = Math.atan2(b.x - x, b.z - z) + bend * (left / len) + (rnd() - 0.5) * 0.3, go = 0.42 + 0.3 * rnd();
        x += Math.sin(yaw) * go;
        z += Math.cos(yaw) * go;
        side = -side;
        const px = x - Math.cos(yaw) * side * 0.13, pz = z + Math.sin(yaw) * side * 0.13;
        if (!blocked(px, pz)) this.add(px, pz, yaw + (rnd() - 0.5) * 0.35, 0.01 + rnd() * 0.012, rnd() * rnd() * 0.8, rnd());
      }
    };
    const near = (s: Spot, r: number): Spot => {
      const a = rnd() * 6.2832, d = r * (0.25 + 0.75 * rnd());
      return { x: s.x + Math.sin(a) * d, z: s.z + Math.cos(a) * d };
    };
    for (const s of spots) {
      const until = Math.min(this.cap, this.used + s.n);
      // To it and back, each time by a way of its own; then about it, to and fro.
      if (s !== lm && Math.hypot(s.x - lm.x, s.z - lm.z) < 30) for (let i = 0; i < 3; i++) walk(near(lm, 6), near(s, 1.5), (rnd() - 0.5) * 0.9);
      for (let p = near(s, s.r), guard = 0; this.used < until && guard < 400; guard++) {
        const q = near(s, s.r * (0.5 + 0.5 * rnd()));
        walk(p, q, (rnd() - 0.5) * 1.4);
        p = q;
      }
    }
  }

  private add(x: number, z: number, yaw: number, depth: number, smear: number, seed: number): void {
    const t = this.terrain;
    t.normal(x, z, this.n, 0.3);
    // The print lies on the ground: tilt to the slope, then turn to the heading
    // (local +x is the toe: heading yaw means forward = (sin yaw, cos yaw)).
    this.q.setFromUnitVectors(this.up, new THREE.Vector3(this.n[0], this.n[1], this.n[2]))
      .multiply(new THREE.Quaternion().setFromAxisAngle(this.up, yaw - Math.PI / 2));
    this.m4.compose(new THREE.Vector3(x, t.height(x, z) + 0.005, z), this.q, new THREE.Vector3(1, 1, 1));
    const i = (this.head = (this.head + this.cap - 1) % this.cap); // from the end back
    this.used = Math.min(this.cap, this.used + 1);
    this.mesh.setMatrixAt(i, this.m4);
    this.params.setXYZ(i, depth, smear, seed);
    this.mesh.instanceMatrix.needsUpdate = true;
    this.params.needsUpdate = true;
  }
}
