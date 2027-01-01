import * as THREE from 'three';
import { TOUCH } from '../venus/device';
import { COMMON, PLANET, shared } from './shaders';

const N = TOUCH ? 260 : 700, G = 1.352;
export const RINGS = 16;

/**
 * What a foot does to liquid methane: a crown of drops that rises high and falls slowly (gravity is a seventh of the
 * Earth's), and rings that spread over the surface (drawn in water.ts).
 */
export class Splash {
  readonly points: THREE.Points;
  /** x, z, when, how strong. */
  readonly rings = Array.from({ length: RINGS }, () => new THREE.Vector4(0, 0, -99, 0));
  private pos = new THREE.BufferAttribute(new Float32Array(N * 3), 3);
  private size = new THREE.BufferAttribute(new Float32Array(N), 1);
  private p = Array.from({ length: N }, () => ({ x: 0, y: -99, z: 0, vx: 0, vy: 0, vz: 0, r: 0 }));
  private next = 0;
  private live = 0;

  /** level: height of the surface under a point (far below where there is none); land: of the ground. */
  constructor(private level: (x: number, z: number) => number, private land: (x: number, z: number) => number) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', this.pos);
    g.setAttribute('aSize', this.size);
    this.points = new THREE.Points(g, dropMaterial());
    this.points.frustumCulled = false;
    this.points.renderOrder = 4;
    this.points.visible = false;
  }

  /** small: only if a ring that has all but faded can be spared. */
  ring(x: number, z: number, strong: number, small = false): void {
    // (The newest first, so that the shader may stop at the first spent one.)
    const now = shared.uTime.value, old = this.rings[RINGS - 1];
    if (small && now - old.z < 3.5) return;
    this.rings.pop();
    this.rings.unshift(old.set(x, z, now, strong));
  }
  drop(x: number, y: number, z: number, vx: number, vy: number, vz: number, r: number): void {
    Object.assign(this.p[this.next], { x, y, z, vx, vy, vz, r });
    this.next = (this.next + 1) % N;
    this.live = Math.max(this.live, 1);
  }
  /** Something enters or leaves the liquid. power 0..; along: the way it moves, m/s. */
  crown(x: number, z: number, radius: number, power: number, along = { x: 0, z: 0 }): void {
    const y = this.level(x, z), n = Math.min(TOUCH ? 40 : 110, Math.round((TOUCH ? 12 : 34) * power ** 0.8)), at = Math.random() * 6.283;
    for (let i = 0; i < n; i++) {
      // Not evenly: the crown breaks up into a few jets, each with its drops strung out behind.
      const jet = Math.floor(Math.random() * 9), a = at + jet * 0.698 + 0.35 * Math.sin(jet * 5.1 + at) + 0.16 * (Math.random() - 0.5), s = 0.45 + 0.75 * Math.random(), up = (0.50 + 0.72 * Math.sqrt(power)) * s * (0.75 + 0.35 * Math.sin(jet * 2.3 + at)), out = (0.22 + 0.30 * Math.sqrt(power)) * s;
      this.drop(x + Math.sin(a) * radius, y + 0.02, z + Math.cos(a) * radius, Math.sin(a) * out + along.x * 0.45, up, Math.cos(a) * out + along.z * 0.45, (0.006 + 0.021 * Math.random() ** 3) * (1 + 0.2 * power));
    }
    this.ring(x, z, power);
  }

  update(dt: number): void {
    if (!this.live) return;
    this.live = 0;
    const k = Math.exp(-dt * 0.35);
    for (let i = 0; i < N; i++) {
      const q = this.p[i];
      if (q.r <= 0) {
        this.size.setX(i, 0);
        continue;
      }
      this.live++;
      q.vx *= k;
      q.vz *= k;
      q.vy = q.vy * k - G * dt;
      q.x += q.vx * dt;
      q.y += q.vy * dt;
      q.z += q.vz * dt;
      if (q.vy < 0) {
        const l = this.level(q.x, q.z);
        if (q.y < Math.max(l, this.land(q.x, q.z))) {
          if (l > q.y && q.r > 0.009) this.ring(q.x, q.z, 0.22, true);
          q.r = 0;
        }
      }
      this.pos.setXYZ(i, q.x, q.y, q.z);
      this.size.setX(i, q.r);
    }
    this.points.visible = this.live > 0;
    this.pos.needsUpdate = this.size.needsUpdate = true;
  }
}

/** Drops of a clear, slightly brown liquid: the sky upside down inside, a dark rim, a glint. */
const dropMaterial = () => new THREE.ShaderMaterial({
  uniforms: { ...shared, uScale: { value: 800 } },
  transparent: true,
  depthWrite: false,
  vertexShader: `uniform float uScale; attribute float aSize; varying float vA; varying vec3 vP;
  void main() { vP = position; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); float px = aSize * 2.0 * uScale / gl_Position.w; vA = min(1.0, px / 1.6); gl_PointSize = clamp(px, 1.6, 90.0); if (aSize <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }`,
  fragmentShader: /* glsl */ `${COMMON}${PLANET}
  varying float vA; varying vec3 vP;
  void main() {
    vec2 q = vec2(gl_PointCoord.x, 1.0 - gl_PointCoord.y) * 2.0 - 1.0; float r = dot(q, q); if (r >= 1.0) discard;
    vec3 ray = normalize(vP - cameraPosition), side = normalize(cross(ray, vec3(0.0, 1.0, 0.0))), up = cross(side, ray), n = side * q.x + up * q.y - ray * sqrt(1.0 - r);
    float f = 0.02 + 0.98 * pow(1.0 - sqrt(1.0 - r), 4.0); vec3 t = refract(ray, n, 0.775); t = refract(t, -normalize(n - 1.6 * dot(n, t) * t), 1.0);
    vec3 thro = t.y > 0.0 ? haze(t) : mix(vec3(0.075, 0.034, 0.013), haze(vec3(t.x, 0.02, t.z)), smoothstep(-0.30, 0.0, t.y));
    vec3 c = mix(thro * vec3(0.92, 0.84, 0.74), mirrored(reflect(ray, n), 0.1), f) + pow(max(0.0, dot(n, normalize(uSun - ray))), 90.0) * vec3(1.6, 0.85, 0.36) * (1.0 - uStorm.x);
    gl_FragColor = show(c, vA * smoothstep(1.0, 0.75, r));
  }`,
});
