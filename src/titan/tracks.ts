import * as THREE from 'three';
import { TOUCH } from '../venus/device';
import { current, liquidY } from './plan';
import { COMMON, shared } from './shaders';

/**
 * Tracks. Huygens measured the ground: like damp sand or wet clay under a thin crust, darker and wetter below. A machine that
 * weighs here as 27 kg would on the Earth, on soles half a metre wide, hardly sinks: a centimetre at a walk, a few on the run or after
 * a leap, more in loose grains. What one sees is the broken crust, the damp dark soil pressed flat, a crumbled rim and the
 * pits of the claws. All prints are kept in a list and drawn into two pictures of the ground round the machine, one fine, one wide.
 */
const MOST = 3000;
export const KIND = { foot: 0, groove: 1 } as const;
interface Map { target: THREE.WebGLRenderTarget; n: number; cell: number; at: THREE.Vector2; all: boolean }

export const trackUniforms = {
  /** r height of the ground against what it was, dm; g crust broken, damp soil bared; b crumbs. */
  uTrackA: { value: null as THREE.Texture | null }, uTrackB: { value: null as THREE.Texture | null },
  /** Middle and width of each picture, m. */
  uTrackAt: { value: [new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, 1)] },
};
const SHAPE = TOUCH ? [[1024, 0.022], [512, 0.09]] : [[1536, 0.018], [1024, 0.07]];

export class Tracks {
  private p = new Float32Array(MOST * 8);
  private next = 0;
  private full = false;
  private fresh: number[] = [];
  private maps: Map[];
  private geo = new THREE.InstancedBufferGeometry();
  private a = new THREE.InstancedBufferAttribute(new Float32Array(MOST * 4), 4);
  private b = new THREE.InstancedBufferAttribute(new Float32Array(MOST * 4), 4);
  private scene = new THREE.Scene();
  private eye = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private mat: THREE.ShaderMaterial;
  private sweep = 0;
  private washed = 0;

  constructor(private height: (x: number, z: number) => number) {
    this.maps = SHAPE.map(([n, cell]) => ({
      n, cell, at: new THREE.Vector2(1e6, 0), all: true,
      target: new THREE.WebGLRenderTarget(n, n, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false, anisotropy: 4 }),
    }));
    trackUniforms.uTrackA.value = this.maps[0].target.texture;
    trackUniforms.uTrackB.value = this.maps[1].target.texture;
    const q = new THREE.PlaneGeometry(2, 2), g = this.geo;
    g.index = q.index;
    g.setAttribute('position', q.getAttribute('position'));
    g.setAttribute('aA', this.a);
    g.setAttribute('aB', this.b);
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uNoise: shared.uNoise, uAt: { value: new THREE.Vector3() } },
      transparent: true, depthTest: false, depthWrite: false,
      vertexShader: /* glsl */ `attribute vec4 aA, aB; uniform vec3 uAt; varying vec2 vQ, vP; varying vec4 vB;
      void main() {
        vec2 half_ = vec2(aA.w * 1.55, aA.w * (aB.w > 0.5 ? 1.9 : 1.55)), q = position.xy * half_; float s = sin(aA.z), c = cos(aA.z);
        vQ = q / aA.w; vB = aB; vP = aA.xy + vec2(q.x * c + q.y * s, -q.x * s + q.y * c); gl_Position = vec4((vP - uAt.xy) / (0.5 * uAt.z), 0.0, 1.0);
      }`,
      fragmentShader: /* glsl */ `${COMMON}
      varying vec2 vQ, vP; varying vec4 vB;
      void main() {
        // vQ: in radii of the sole, +y the way it went. vB: depth (dm), speed, seed, kind.
        float w1 = nz(vP * 1.9 + vB.z).b - 0.5, w2 = nz(vP * 6.1 - vB.z).b - 0.5, w3 = nz(vP * 13.0).b - 0.5, r, in_, rim, crumb; float h;
        if (vB.w > 0.5) {
          // Dragged: a trough with banks; its ends run into the next piece.
          r = abs(vQ.x) + 0.10 * w1 + 0.07 * w2; float ends = smoothstep(1.9, 1.1, abs(vQ.y)); in_ = smoothstep(1.02, 0.55, r) * ends; rim = smoothstep(0.80, 1.05, r) * smoothstep(1.5, 1.1, r) * ends;
          float lines = nz(vec2(vQ.x * 0.35 + vB.z * 0.01, 0.3)).b - 0.5; h = vB.x * (-in_ * (1.0 + 0.5 * lines) + rim * (0.45 + 1.1 * w2));
        } else {
          float a = atan(vQ.x, vQ.y), lobe = abs(sin(a * 5.0)), w0 = nz(vP * 0.8 + vB.z * 3.0).b - 0.5; r = length(vQ) + 0.14 * w1 + 0.06 * w2;
          // Ten gores pressed flat, soft ridges between them, soil shoved out and back at the push-off.
          // (Damp sand gives way unevenly: no clear-cut edge, here pressed firm, there hardly marked.)
          in_ = smoothstep(1.12, 0.62 - 0.06 * (1.0 - lobe), r) * clamp(0.62 + 1.5 * w0 + 0.8 * w1, 0.12, 1.0); float back = 0.55 - 0.45 * vQ.y / max(r, 0.3) * min(1.0, vB.y);
          rim = smoothstep(0.82, 1.08, r) * smoothstep(1.50, 1.06, r + 0.25 * w2) * (0.35 + back) * clamp(0.5 + 2.4 * w1 + 1.2 * w0, 0.0, 1.0);
          h = vB.x * (-in_ * (0.92 + 0.20 * smoothstep(0.3, 0.9, r) - 0.4 * (1.0 - smoothstep(0.0, 0.5, lobe)) * smoothstep(0.22, 0.5, r) * smoothstep(1.0, 0.8, r)) + rim * (0.42 + 1.2 * w2 + 0.8 * w3));
          // Claws: ten, but the sand falls in behind them: shallow scuffs, each of its own depth, some quite gone.
          float k = floor(a / 0.62832) + 0.5; vec2 own = hash(ivec2(int(k * 2.0) + 40, int(vB.z * 9973.0))), o2 = hash(ivec2(int(k * 2.0) + 90, int(vB.z * 7919.0))); float at = (k + 0.5 * (o2.x - 0.5)) * 0.62832;
          vec2 c = vQ - vec2(sin(at), cos(at)) * (0.90 + 0.14 * o2.y); c.y -= clamp(c.y, 0.0, (0.05 + 0.16 * vB.y) * own.y * 2.0); float claw = smoothstep(0.17, 0.02, length(c) + 0.10 * w2 + 0.06 * w3) * smoothstep(0.35, 1.0, own.x) * 0.7;
          h -= claw * (0.07 + 0.35 * vB.x); in_ = max(in_, 0.6 * claw);
        }
        crumb = rim * smoothstep(-0.05, 0.22, w2 + 0.5 * w3); float cover = clamp(max(in_, rim * 1.6), 0.0, 1.0);
        if (cover < 0.01) discard;
        gl_FragColor = vec4(h, clamp(in_ * (0.66 + 0.45 * w1 + 0.15 * w2) + 0.5 * rim * smoothstep(-0.1, 0.2, w1), 0.0, 1.0), crumb, cover);
      }`,
    });
    const m = new THREE.Mesh(g, this.mat);
    m.frustumCulled = false;
    this.scene.add(m);
  }

  /** depth in metres; yaw: the way it went; speed 0..1. */
  add(x: number, z: number, yaw: number, r: number, depth: number, speed: number, kind: 0 | 1 = KIND.foot): void {
    const i = this.next;
    this.p.set([x, z, yaw, r, depth * 10, speed, Math.random(), kind], i * 8);
    this.fresh.push(i);
    this.next = (i + 1) % MOST;
    if (!this.next) this.full = true;
  }
  clear(): void {
    this.next = 0;
    this.full = false;
    this.fresh.length = 0;
    for (const m of this.maps) m.all = true;
  }
  get count(): number {
    return this.full ? MOST : this.next;
  }

  /** x, z: the machine. Running liquid washes prints away, rain softens them. */
  update(renderer: THREE.WebGLRenderer, dt: number, x: number, z: number, rain: number): void {
    const p = this.p, count = this.count;
    for (let k = 0; k < Math.min(count, 12); k++) {
      const o = (this.sweep = (this.sweep + 1) % count) * 8;
      if (p[o + 4] <= 0.005) continue;
      const wet = liquidY(p[o], p[o + 1]) - this.height(p[o], p[o + 1]), [cx, cz] = wet > 0.02 ? current(p[o], p[o + 1]) : [0, 0], runs = Math.hypot(cx, cz);
      const lost = ((runs > 0.25 ? 0.3 * runs : 0) + 0.004 * rain) * Math.min(1, (dt * count) / 12);
      if (lost <= 0) continue;
      p[o + 4] = p[o + 4] * (1 - Math.min(1, lost));
      if (p[o + 4] < 0.03) p[o + 4] = 0;
      this.washed++;
    }
    const stale = this.washed > 40;
    if (stale) this.washed = 0;
    const target = renderer.getRenderTarget(), auto = renderer.autoClear;
    renderer.autoClear = false;
    for (const [i, m] of this.maps.entries()) {
      const wide = m.n * m.cell;
      if (Math.max(Math.abs(x - m.at.x), Math.abs(z - m.at.y)) > wide * 0.14) {
        m.at.set(Math.round(x / m.cell) * m.cell, Math.round(z / m.cell) * m.cell);
        m.all = true;
      }
      if (stale) m.all = true;
      trackUniforms.uTrackAt.value[i].set(m.at.x, m.at.y, wide);
      if (!m.all && !this.fresh.length) continue;
      let n = 0;
      const put = (k: number) => {
        const o = k * 8;
        if (p[o + 4] <= 0 || Math.max(Math.abs(p[o] - m.at.x), Math.abs(p[o + 1] - m.at.y)) > wide / 2 + 1.5) return;
        this.a.setXYZW(n, p[o], p[o + 1], p[o + 2], p[o + 3]);
        this.b.setXYZW(n++, p[o + 4], p[o + 5], p[o + 6], p[o + 7]);
      };
      // (Oldest first: the last step lies on top.)
      if (m.all) for (let k = 0; k < count; k++) put(this.full ? (this.next + k) % MOST : k);
      else this.fresh.forEach(put);
      renderer.setRenderTarget(m.target);
      if (m.all) {
        renderer.setClearColor(0x000000, 0);
        renderer.clear();
      }
      m.all = false;
      this.geo.instanceCount = n;
      this.a.needsUpdate = this.b.needsUpdate = true;
      this.mat.uniforms.uAt.value.set(m.at.x, m.at.y, wide);
      renderer.render(this.scene, this.eye);
    }
    this.fresh.length = 0;
    renderer.autoClear = auto;
    renderer.setRenderTarget(target);
  }
}

/** For the ground's shader. */
export const TRACKS = /* glsl */ `
uniform sampler2D uTrackA, uTrackB; uniform vec3 uTrackAt[2];
/** The trodden ground at a point: x height, m, y damp soil bared, z crumbs; slope: of the prints. */
vec3 trodden(vec2 p, out vec2 slope, out float over) {
  slope = vec2(0.0); over = 0.0; vec2 a = (p - uTrackAt[0].xy) / uTrackAt[0].z, b = (p - uTrackAt[1].xy) / uTrackAt[1].z; float ka = smoothstep(0.495, 0.46, max(abs(a.x), abs(a.y))), kb = smoothstep(0.495, 0.44, max(abs(b.x), abs(b.y)));
  if (kb <= 0.0 && ka <= 0.0) return vec3(0.0);
  vec2 ga = dFdx(a), gb = dFdy(a); vec3 o = vec3(0.0);
  if (ka < 1.0) o = kb * textureGrad(uTrackB, b + 0.5, dFdx(b), dFdy(b)).rgb;
  if (ka > 0.0) {
    vec3 t = textureGrad(uTrackA, a + 0.5, ga, gb).rgb; float e = 1.0 / float(textureSize(uTrackA, 0).x);
    if (t.y + t.z + abs(t.x) > 0.002) slope = ka * 0.1 * vec2(textureGrad(uTrackA, a + 0.5 + vec2(e, 0.0), ga, gb).r - textureGrad(uTrackA, a + 0.5 - vec2(e, 0.0), ga, gb).r, textureGrad(uTrackA, a + 0.5 + vec2(0.0, e), ga, gb).r - textureGrad(uTrackA, a + 0.5 - vec2(0.0, e), ga, gb).r) / (2.0 * e * uTrackAt[0].z);
    // (How it stands over the ground a hand's breadth round it: hollows see less of the sky.)
    over = ka * 0.1 * (t.x - 0.5 * (textureGrad(uTrackA, a + 0.5, ga * 4.0 + vec2(5.0 * e, 0.0), gb * 4.0 + vec2(0.0, 5.0 * e)).r + textureGrad(uTrackA, a + 0.5, ga * 6.0 + vec2(12.0 * e, 0.0), gb * 6.0 + vec2(0.0, 12.0 * e)).r));
    o = mix(o, t, ka);
  }
  return o * vec3(0.1, 1.0, 1.0);
}
`;
