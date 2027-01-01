import * as THREE from 'three';
import { HASH2I_GLSL } from '../render/hash';
import type { TerrainData } from '../terrain/TerrainData';

/**
 * Bootprints of the lunar overshoes (A7L-B): 33.6 × 15.2 cm, eight transverse ribs
 * (NASM). Lunar regolith is cohesive and does not slump, so the prints keep sharp
 * walls and a crisp tread 1–2.5 cm deep (AS11-40-5878), and they never fade - no wind.
 * A hop lands both feet side by side; a fast one drags the toe and throws a smear
 * of soil forward.
 *
 * Drawn as quads lying on the ground with a height field evaluated in the shader:
 * the print is lit by the real Sun - its sun-side wall in shadow, the far wall bright -
 * and multiplied onto the terrain (like the dust-devil tracks), so it takes the
 * soil's own colour. Every print differs a little: depth, angle, smear.
 */
const N = 900;
type Spot = { x: number; z: number };
const LEN = 0.336, WID = 0.152;
/** Quad size: the print plus room for the raised rim and the forward smear. */
const QL = 0.62, QW = 0.26;

export class Footprints {
  readonly mesh: THREE.InstancedMesh;
  private params: THREE.InstancedBufferAttribute;
  private head = 0;
  private used = 0;
  private m4 = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private up = new THREE.Vector3(0, 1, 0);
  private n = [0, 1, 0];

  constructor(private terrain: TerrainData, sunDir: THREE.Vector3, curvK: number, private cap = N) {
    const geo = new THREE.PlaneGeometry(QL, QW);
    geo.rotateX(-Math.PI / 2); // local x: along the foot (toe +x), local z: across, y: up
    this.params = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    geo.setAttribute('aParam', this.params);
    const mat = new THREE.ShaderMaterial({
      uniforms: { uSun: { value: sunDir }, uCurvK: { value: curvK } },
      vertexShader: /* glsl */ `
        attribute vec3 aParam;
        uniform vec3 uSun;
        uniform float uCurvK;
        varying vec2 vQ;
        varying vec3 vSunL;
        varying vec3 vP;
        void main() {
          // Plane y became local -z (rotateX(-π/2)), so vQ = (local x, local z).
          vQ = (uv - 0.5) * vec2(${QL.toFixed(3)}, -${QW.toFixed(3)});
          vP = aParam;
          mat3 R = mat3(instanceMatrix);
          vSunL = normalize(transpose(R) * uSun);
          vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0);
          vec2 dc = w.xz - cameraPosition.xz;
          w.y -= dot(dc, dc) * uCurvK; // the terrain's own curvature drop
          gl_Position = projectionMatrix * viewMatrix * w;
        }`,
      fragmentShader: /* glsl */ `
        varying vec2 vQ;
        varying vec3 vSunL;
        varying vec3 vP; // depth (m), smear 0..1, seed
        float sole(vec2 q) {
          // Rounded sole outline, a little narrower at the heel; the print sits 6 cm back
          // in the quad (room for the smear ahead of the toe).
          q.x += 0.06;
          float hw = ${(WID / 2).toFixed(4)} - 0.012 * smoothstep(0.05, -0.16, q.x);
          vec2 d = abs(q) - vec2(${(LEN / 2).toFixed(4)} - 0.05, hw - 0.05);
          return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - 0.05;
        }
        ${HASH2I_GLSL}
        float vn(vec2 p) {
          vec2 i = floor(p), f = p - i;
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash2i(i), hash2i(i + vec2(1.0, 0.0)), f.x), mix(hash2i(i + vec2(0.0, 1.0)), hash2i(i + 1.0), f.x), f.y);
        }
        // Of this spot: how far the wall has crumbled, how whole the ribs are.
        float crumble, whole;
        float hgt(vec2 q) {
          float s = sole(q) + crumble;
          float inside = smoothstep(0.003, -0.004, s);
          // The sole's ribs stand in the soil as bars between deep grooves, clear of the
          // edge (AS11-40-5878); here and there one has broken down.
          float x = (q.x + 0.06) / ${LEN.toFixed(3)} + 0.5;
          float bar = smoothstep(0.3, 0.6, abs(fract(x * 9.0 + vP.z * 0.3) - 0.5) * 2.0) * smoothstep(-0.006, -0.014, s);
          float h = -vP.x * (0.85 + 0.3 * smoothstep(0.7, 0.1, x)) * inside + 0.0085 * bar * whole * inside;
          // Soil pushed up around the edge, and flung forward by a dragging toe.
          h += 0.004 * exp(-pow(s / 0.012, 2.0)) * (1.0 - inside);
          float ahead = smoothstep(0.0, 0.2, q.x - 0.1) * smoothstep(0.28, 0.12, q.x - 0.1) * smoothstep(0.08, 0.0, abs(q.y));
          h += vP.y * 0.006 * ahead;
          return h;
        }
        void main() {
          vec2 o = vQ + floor(vP.z * 997.0);
          crumble = (vn(o * 28.0) - 0.5) * 0.012 + (vn(o * 95.0) - 0.5) * 0.007;
          whole = 0.35 + 0.65 * smoothstep(0.2, 0.45, vn(o * 24.0 + 7.0));
          float edge = sole(vQ) + crumble;
          float e = 0.003;
          float h = hgt(vQ);
          vec2 g = vec2(hgt(vQ + vec2(e, 0.0)) - h, hgt(vQ + vec2(0.0, e)) - h) / e;
          // Clods on the rim, grains on the floor.
          float c = vn(o * 70.0), amp = 0.0035 * exp(-pow((edge - 0.008) / 0.016, 2.0)) + 0.0008;
          g += amp * vec2(vn((o + vec2(e, 0.0)) * 70.0) - c, vn((o + vec2(0.0, e)) * 70.0) - c) / e;
          // Local frame: x along the foot, z across (vQ = (x, z)).
          vec3 n = normalize(vec3(-g.x, 1.0, -g.y));
          float flatLit = max(vSunL.y, 0.05);
          float lit = pow(max(dot(n, vSunL), 0.0) / flatLit, 0.8);
          // Cast shadows inside the print: toward the Sun, over the wall and the bars.
          vec2 sh = vec2(vSunL.x, vSunL.z);
          float lh = length(sh), tanEl = max(vSunL.y / max(lh, 1e-3), 0.06);
          float reach = min((vP.x + 0.006) / tanEl, 0.2), dark = 0.0;
          for (int i = 1; i <= 6; i++) {
            float t = float(i) / 6.0;
            t *= t * reach;
            dark = max(dark, smoothstep(0.0, 0.0025, hgt(vQ + sh / max(lh, 1e-3) * t) - h - tanEl * t));
          }
          lit *= 1.0 - 0.93 * dark;
          // From afar the relief is finer than a pixel: what is left is soil a little darker.
          float px = length(fwidth(vQ));
          float inside = smoothstep(0.004, -0.004, edge);
          lit = mix(clamp(lit, 0.07, 1.7), 0.72, smoothstep(0.008, 0.03, px)) * (1.0 - 0.08 * inside);
          // Out of the picture before the quad's own edge.
          vec2 m = vec2(${(QL / 2).toFixed(3)}, ${(QW / 2).toFixed(3)}) - abs(vQ);
          float w = max(smoothstep(0.03, 0.008, edge), vP.y * 0.5 * step(0.1, vQ.x)) * smoothstep(0.0, 0.015, min(m.x, m.y));
          if (w < 0.03) discard; // leaves the stencil to the prints beneath
          gl_FragColor = vec4(vec3(mix(1.0, lit, w) * 0.5), 1.0);
        }`,
      transparent: true,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.DstColorFactor,
      blendDst: THREE.SrcColorFactor,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
      // A new print wipes out the one beneath: the newest is drawn first, and the stencil
      // keeps the older ones off it.
      stencilWrite: true,
      stencilRef: 2,
      stencilFunc: THREE.NotEqualStencilFunc,
      stencilZPass: THREE.ReplaceStencilOp,
    });
    this.mesh = new THREE.InstancedMesh(geo, mat, cap);
    (this.mesh.instanceMatrix.array as Float32Array).fill(0); // not yet trodden: nothing to draw
    this.mesh.frustumCulled = false;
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
