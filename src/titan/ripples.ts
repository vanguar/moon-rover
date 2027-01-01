import * as THREE from 'three';
import { TOUCH } from '../venus/device';
import { current, flood } from './plan';
import { COMMON, HEIGHT, shared } from './shaders';

/**
 * Waves that the machine makes, worked out and not drawn: the surface round it is a sheet of points, each pulled back as
 * gravity (1.35 m/s2) and surface tension (18 dyn/cm) pull liquid methane: frequency^2 = g k + (tension / density) k^3
 * (the numbers of Hayes et al. 2013, Icarus 225; density 450 kg/m3). So short and long waves run apart as they should: 21 cm/s
 * at a length of 20 cm, 29 cm/s at 40 cm, half as fast as on the Earth, and a walking machine outruns all it makes and draws a
 * wedge behind it. The pull is a convolution of 13 x 13 points fitted to that law (after Tessendorf's iWave): true within
 * 5 % for waves of 10 to 60 cm, too slow for those over a metre. The sheet drifts with the current.
 */
const CELL = 0.04, N = TOUCH ? 176 : 320, STEP = 1 / 60;
const PULL = [93.2222, -19.5567, -1.7151, 3.1696, -0.4625, -0.4110, -1.9605, -0.0128, -0.1032, 0.0061, 0.7374, -0.1436, -0.1649, -0.0449, -0.1401, -0.5665, 0.1045, -0.0736, 0.0723, -0.0291, 0.0527, 0.0306, -0.0832, -0.1571, -0.0620, -0.1666, -0.0226, -0.2532];
/** What stands in the liquid and moves; what strikes it in one step. */
export const BODIES = 7;
const HITS = 20;

export const rippleUniforms = {
  /** r height, m; g its speed; b bubbles; a mud stirred up. */
  uRipple: { value: null as THREE.Texture | null },
  /** World place of the sheet's corner, its width in metres; 0 when it is still. */
  uRipAt: { value: new THREE.Vector3() },
};

export class Ripples {
  /** x, z, radius, how deep it dips. Set every frame. */
  readonly bodies = Array.from({ length: BODIES }, () => new THREE.Vector4());
  private was = Array.from({ length: BODIES }, () => new THREE.Vector4());
  private hits: [number, number, number, number, number, number][] = [];
  private uHit = Array.from({ length: HITS }, () => new THREE.Vector4());
  private uHit2 = Array.from({ length: HITS }, () => new THREE.Vector2());
  private a: THREE.WebGLRenderTarget;
  private b: THREE.WebGLRenderTarget;
  private scene = new THREE.Scene();
  private eye = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private mat: THREE.ShaderMaterial;
  private cell = new THREE.Vector2();
  private drift = new THREE.Vector2();
  private left = 0;
  private fresh = true;

  constructor() {
    const o = { type: THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false };
    this.a = new THREE.WebGLRenderTarget(N, N, o);
    this.b = new THREE.WebGLRenderTarget(N, N, o);
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        ...shared, uOld: { value: null }, uShift: { value: new THREE.Vector2() }, uOrigin: { value: new THREE.Vector2() }, uPull: { value: PULL }, uClear: { value: 0 },
        uBody: { value: this.bodies }, uWas: { value: this.was }, uHit: { value: this.uHit }, uHit2: { value: this.uHit2 }, uHits: { value: 0 },
      },
      depthTest: false, depthWrite: false,
      vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: /* glsl */ `${COMMON}${HEIGHT}
      uniform sampler2D uOld; uniform vec2 uShift, uOrigin, uHit2[${HITS}]; uniform float uPull[28], uClear; uniform vec4 uBody[${BODIES}], uWas[${BODIES}], uHit[${HITS}]; uniform int uHits;
      vec4 at(ivec2 i) { return any(lessThan(i, ivec2(0))) || any(greaterThanEqual(i, ivec2(${N}))) ? vec4(0.0) : texelFetch(uOld, i, 0); }
      /** A smooth plug of a body: 1 inside, 0 outside. */
      float plug(vec2 p, vec4 b) { float d = length(p - b.xy); return b.w * (1.0 - smoothstep(b.z * 0.72, b.z * 1.12 + 0.02, d)); }
      void main() {
        ivec2 c = ivec2(gl_FragCoord.xy), i = c + ivec2(uShift); vec2 p = uOrigin + gl_FragCoord.xy * ${CELL};
        float depth = liquidLevel(p.y) - height(p);
        if (uClear > 0.5 || depth < -0.06) { gl_FragColor = vec4(0.0); return; }
        vec4 o = at(i); float pull = uPull[0] * o.r, around = 0.0; vec2 mist = vec2(0.0);
        for (int y = -6; y <= 6; y++) for (int x = -6; x <= 6; x++) {
          if (x == 0 && y == 0) continue;
          int m = max(abs(x), abs(y)), n = min(abs(x), abs(y)); vec4 q = at(i + ivec2(x, y)); pull += uPull[m * (m + 1) / 2 + n] * q.r;
          if (m == 1) { around += q.g; mist += q.ba; }
        }
        // In the shallows waves slow down and the bed takes their strength.
        float wet = smoothstep(0.0, 0.035, depth), shoal = exp(-max(depth, 0.0) * 14.0);
        vec2 rim = min(gl_FragCoord.xy, float(${N}) - gl_FragCoord.xy); float edge = smoothstep(0.0, 26.0, min(rim.x, rim.y));
        float v = o.g - ${STEP.toFixed(6)} * pull * tanh(max(depth, 0.0) * 11.0);
        v = mix(v, around / 8.0, 0.012 + 0.08 * (1.0 - edge)); v *= exp(-${STEP.toFixed(6)} * (0.24 + 2.6 * shoal + 7.0 * (1.0 - edge)));
        float h = (o.r + v * ${STEP.toFixed(6)}) * (1.0 - 0.0006 - 0.05 * (1.0 - edge));
        vec2 foam = mix(o.ba, mist / 8.0, vec2(0.018, 0.045)) * vec2(0.9800, 0.9982);
        // What moves in it pushes it aside and leaves a hollow that closes again.
        for (int k = 0; k < ${BODIES}; k++) {
          vec4 b = uBody[k], w = uWas[k]; if (b.w + w.w <= 0.0 || distance(p, b.xy) > b.z + 0.9) continue;
          float d = plug(p, w) - plug(p, b); h += 0.85 * d; foam.x += min(0.12, 0.9 * abs(d) * step(0.010, abs(d)));
        }
        for (int k = 0; k < ${HITS}; k++) {
          if (k >= uHits) break;
          vec4 t = uHit[k]; vec2 q = p - t.xy; float d = dot(q, q) / (t.z * t.z); if (d > 9.0) continue;
          h -= t.w * (1.0 - d) * exp(-d); float torn = 0.45 + 1.1 * nz(p * 2.7 + t.xy).a;
          foam += uHit2[k] * exp(-d * 0.8) * torn;
        }
        // (A sheet, not a spray: no steeper than such waves stand.)
        h = clamp(h, -0.16, 0.16) * wet; v = clamp(v, -1.2, 1.2) * wet;
        foam.x += 0.010 * smoothstep(0.35, 0.9, abs(v));
        gl_FragColor = vec4(h, v, min(foam, vec2(1.2)) * wet);
      }`,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat);
    quad.frustumCulled = false;
    this.scene.add(quad);
  }

  /** Builds the shader beforehand, or the picture would stop for a moment when the river comes. */
  warm(renderer: THREE.WebGLRenderer): void {
    renderer.compile(this.scene, this.eye);
  }

  /** Something strikes the surface: radius, depth of the pit, m; bubbles and mud 0..1. */
  hit(x: number, z: number, r: number, pit: number, foam = 0, mud = 0): void {
    if (this.hits.length < 160) this.hits.push([x, z, Math.max(r, CELL * 1.6), pit, foam, mud]);
  }

  /** x, z: what the sheet follows. */
  update(renderer: THREE.WebGLRenderer, dt: number, x: number, z: number, on: boolean): void {
    const at = rippleUniforms.uRipAt.value, u = this.mat.uniforms;
    if (!on || flood.depth < 0.03) {
      this.fresh = true;
      this.hits.length = 0;
      at.z = 0;
      return;
    }
    const { cell, drift } = this, target = renderer.getRenderTarget();
    this.left = Math.min(this.left + dt, STEP * 3.5);
    const steps = Math.floor(this.left / STEP), first = this.was.map((b) => b.clone());
    for (let s = 0; s < steps; s++) {
      this.left -= STEP;
      const [cx, cz] = current(x, z), ox = cell.x, oz = cell.y;
      drift.x += cx * STEP;
      drift.y += cz * STEP;
      cell.set(Math.round((x - drift.x) / CELL) - N / 2, Math.round((z - drift.y) / CELL) - N / 2);
      if (this.fresh) for (let i = 0; i < BODIES; i++) first[i].copy(this.bodies[i]);
      u.uClear.value = this.fresh || Math.abs(cell.x - ox) + Math.abs(cell.y - oz) > N ? 1 : 0;
      this.fresh = false;
      u.uShift.value.set(cell.x - ox, cell.y - oz);
      u.uOrigin.value.set(cell.x * CELL + drift.x, cell.y * CELL + drift.y);
      // The bodies' way through the frame, shared out among the steps.
      const now = this.bodies.map((b) => b.clone()), k0 = s / steps, k1 = (s + 1) / steps;
      u.uWas.value = first.map((b, i) => b.clone().lerp(now[i], k0));
      u.uBody.value = first.map((b, i) => b.clone().lerp(now[i], k1));
      const n = Math.min(HITS, this.hits.length);
      for (let i = 0; i < n; i++) {
        const q = this.hits[i];
        this.uHit[i].set(q[0], q[1], q[2], q[3]);
        this.uHit2[i].set(q[4], q[5]);
      }
      this.hits.splice(0, n);
      u.uHits.value = n;
      u.uOld.value = this.a.texture;
      renderer.setRenderTarget(this.b);
      renderer.render(this.scene, this.eye);
      [this.a, this.b] = [this.b, this.a];
    }
    if (steps) this.was.forEach((b, i) => b.copy(this.bodies[i]));
    renderer.setRenderTarget(target);
    rippleUniforms.uRipple.value = this.a.texture;
    at.set(cell.x * CELL + drift.x, cell.y * CELL + drift.y, N * CELL);
  }
}

/** For the water's shader: height and slope of those waves, bubbles, mud at a point. */
export const RIPPLES = /* glsl */ `
uniform sampler2D uRipple; uniform vec3 uRipAt;
struct Rip { float h; vec2 s; float foam, mud; };
Rip ripples(vec2 p) {
  Rip r = Rip(0.0, vec2(0.0), 0.0, 0.0); if (uRipAt.z <= 0.0) return r;
  vec2 q = (p - uRipAt.xy) / ${CELL} - 0.5; ivec2 i = ivec2(floor(q)); if (any(lessThan(i, ivec2(2))) || any(greaterThan(i, ivec2(${N - 4})))) return r;
  // Cubic, or one would see the squares in the mirror.
  vec2 f = fract(q), g = 1.0 - f; vec4 wx = bs(f.x), wz = bs(f.y);
  vec4 dx = vec4(-g.x * g.x, 3.0 * f.x * f.x - 4.0 * f.x, -3.0 * f.x * f.x + 2.0 * f.x + 1.0, f.x * f.x) * 0.5, dz = vec4(-g.y * g.y, 3.0 * f.y * f.y - 4.0 * f.y, -3.0 * f.y * f.y + 2.0 * f.y + 1.0, f.y * f.y) * 0.5;
  for (int y = 0; y < 4; y++) for (int x = 0; x < 4; x++) {
    vec4 t = texelFetch(uRipple, i + ivec2(x - 1, y - 1), 0); float w = wx[x] * wz[y];
    r.h += w * t.r; r.s += t.r * vec2(dx[x] * wz[y], wx[x] * dz[y]); r.foam += w * t.b; r.mud += w * t.a;
  }
  r.s /= ${CELL}; return r;
}
`;
