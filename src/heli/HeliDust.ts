import * as THREE from 'three';
import { markRange } from '../render/upload';

/**
 * Dust raised by Ingenuity's downwash. After Lemmon et al. 2022 (doi 10.1029/2022JE007605), who measured it
 * on Perseverance's videos: it rises while the rotors are lower than about 3 m, runs outward at 4-6 m/s in the
 * lowest centimetres, turns up and back over the edge of the outflow, then drifts away with the wind; thin
 * (optical depth of hundredths), and a spot soon has no more loose dust to give.
 */
const MAX = 240;

type Ground = (x: number, z: number, y: number) => number;

interface Puff {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  age: number; life: number; size: number; alpha: number; seed: number;
  /** Ground under it: height and slope; time to the next look at it. */
  g: number; sx: number; sz: number; look: number;
}

/** Tileable soft noise: the puffs are ragged, no two alike. */
function noiseTexture(): THREE.DataTexture {
  const N = 128, f = new Float32Array(N * N);
  let amp = 1, sum = 0;
  for (const cells of [4, 8, 16, 32]) {
    const g = Float32Array.from({ length: cells * cells }, () => Math.random());
    for (let y = 0; y < N; y++)
      for (let x = 0; x < N; x++) {
        const u = (x / N) * cells, v = (y / N) * cells, i = Math.floor(u), j = Math.floor(v);
        const s = (u - i) ** 2 * (3 - 2 * (u - i)), t = (v - j) ** 2 * (3 - 2 * (v - j)), i1 = (i + 1) % cells, j1 = (j + 1) % cells;
        f[y * N + x] += amp * ((g[j * cells + i] * (1 - s) + g[j * cells + i1] * s) * (1 - t) + (g[j1 * cells + i] * (1 - s) + g[j1 * cells + i1] * s) * t);
      }
    sum += amp;
    amp *= 0.55;
  }
  const px = new Uint8Array(N * N * 4);
  for (let i = 0; i < N * N; i++) px.fill(Math.round((255 * f[i]) / sum), i * 4, i * 4 + 4);
  const t = new THREE.DataTexture(px, N, N);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

export class HeliDust {
  readonly mesh: THREE.Mesh;
  private geo = new THREE.InstancedBufferGeometry();
  private mat: THREE.ShaderMaterial;
  private puffs: Puff[] = [];
  /** Loose dust left on this spot, 0..1, and where the spot is. */
  private loose = 1;
  private spot = new THREE.Vector2(1e9, 0);
  private due = 0;

  constructor() {
    this.geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    this.geo.setIndex([0, 1, 2, 0, 2, 3]);
    for (const n of ['aAt', 'aLook', 'aGround']) this.geo.setAttribute(n, new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4).setUsage(THREE.DynamicDrawUsage));
    this.geo.instanceCount = 0;
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uColor: { value: new THREE.Color(0.5, 0.4, 0.3) }, uLight: { value: 1 }, uNoise: { value: noiseTexture() } },
      vertexShader: `
        attribute vec4 aAt, aLook, aGround; // place, size | alpha, turn, seed, flatness | height, slope x, slope z of the ground
        varying vec2 vQ, vN; varying float vA, vUp, vSoft;
        void main() {
          vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
          vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
          vec3 p = aAt.xyz + aAt.w * (right * position.x + up * position.y * aLook.w);
          float c = cos(aLook.y), s = sin(aLook.y);
          vQ = position.xy;
          vN = mat2(c, s, -s, c) * position.xy * 0.17 + vec2(aLook.z, aLook.z * 7.3);
          vA = aLook.x * smoothstep(0.25, 1.1, distance(aAt.xyz, cameraPosition) - 0.5 * aAt.w); // (no picture right before the eye)
          // Height over the ground at this very point: a flat picture must not be cut by the ground in a straight line.
          vUp = p.y - aGround.x - dot(p.xz - aAt.xz, aGround.yz);
          vSoft = 0.10 + 0.45 * aAt.w * aLook.w;
          gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
        }`,
      fragmentShader: `
        uniform vec3 uColor; uniform float uLight; uniform sampler2D uNoise;
        varying vec2 vQ, vN; varying float vA, vUp, vSoft;
        void main() {
          float n = texture2D(uNoise, vN).r, m = texture2D(uNoise, vN * 2.7 + 0.31).r;
          float r = length(vQ);
          float body = (1.0 - smoothstep(0.15, 1.0, r + (n - 0.5) * 0.9)) * (1.0 - smoothstep(0.8, 1.0, r));
          float a = vA * body * (0.45 + 1.1 * m) * smoothstep(0.0, vSoft, vUp);
          // (Below one step of the 8-bit picture layers would show as bands.)
          a += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
          if (a < 0.002) discard;
          gl_FragColor = vec4(uColor * uLight * (0.85 + 0.3 * m), a);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      transparent: true,
      depthWrite: false,
    });
    this.mesh = new THREE.Mesh(this.geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 4;
  }

  /** Colour of lit dust, and how much of that light reaches it (a cave). */
  setLight(c: THREE.Color, k: number): void {
    (this.mat.uniforms.uColor.value as THREE.Color).copy(c);
    this.mat.uniforms.uLight.value = k;
  }

  dispose(): void {
    this.geo.dispose();
    (this.mat.uniforms.uNoise.value as THREE.Texture).dispose();
    this.mat.dispose();
  }

  /** wash: speed of the downwash against hover, 0..1; h: the craft's height over the ground. */
  update(dt: number, at: THREE.Vector3, h: number, wash: number, wind: THREE.Vector3, ground: Ground): void {
    if (dt <= 0) return;
    const S = THREE.MathUtils.smoothstep;
    // A new spot has fresh dust; the wind brings a little back to the old one.
    const moved = Math.hypot(at.x - this.spot.x, at.z - this.spot.y);
    this.spot.set(at.x, at.z);
    this.loose = Math.min(1, this.loose + moved * 0.5 + dt * 0.004);
    const pull = (1 - S(h, 0.8, 3.6)) * S(wash, 0.35, 0.95);
    if (pull > 0.01) {
      this.due += dt * 80 * pull * (0.12 + 0.88 * this.loose);
      this.loose = Math.max(0, this.loose - dt * 0.16 * pull);
    } else this.due = 0;
    for (; this.due >= 1; this.due--) {
      if (this.puffs.length >= MAX) continue;
      const a = Math.random() * Math.PI * 2, r = 0.45 + 0.5 * Math.random();
      const v = (3.2 + 2.4 * Math.random()) * (0.45 + 0.55 * pull);
      const p: Puff = {
        x: at.x + Math.sin(a) * r, y: 0, z: at.z + Math.cos(a) * r, vx: Math.sin(a) * v, vy: 0.05 + 0.1 * Math.random(), vz: Math.cos(a) * v,
        age: 0, life: 3 + 5 * Math.random() ** 2, size: 0.13 + 0.12 * Math.random(), alpha: 0.18 + 0.36 * Math.random(), seed: Math.random() * 50, g: 0, sx: 0, sz: 0, look: 0,
      };
      this.under(p, ground, at.y + 0.3);
      p.y = p.g + 0.05;
      this.puffs.push(p);
    }
    const [A, L, G] = ['aAt', 'aLook', 'aGround'].map((n) => this.geo.getAttribute(n) as THREE.BufferAttribute);
    let k = 0;
    for (let i = this.puffs.length - 1; i >= 0; i--) {
      const p = this.puffs[i];
      p.age += dt;
      if (p.age >= p.life) {
        this.puffs[i] = this.puffs[this.puffs.length - 1];
        this.puffs.pop();
        continue;
      }
      if ((p.look -= dt) <= 0) this.under(p, ground, p.y + 0.5);
      const up = p.y - p.g, dx = p.x - at.x, dz = p.z - at.z, d = Math.hypot(dx, dz) || 1;
      // The sheet along the ground slows as it spreads; there it rolls up, and the rotors draw the top of it back in.
      const w = 0.35 + 0.65 * S(up, 0, 1.6), slow = Math.min(1, dt * 1.7);
      p.vx += (wind.x * w - p.vx) * slow;
      p.vz += (wind.z * w - p.vz) * slow;
      const roll = pull * S(d, 1.0, 2.4) * (1 - S(d, 3.2, 5.5));
      p.vy += (roll * (0.9 - 0.45 * up) - p.vy * 1.3 - 0.012) * dt * 1.4;
      const back = pull * S(up, 0.5, 1.2) * (1 - S(d, 2, 5)) * 2.2 * dt;
      p.vx -= (dx / d) * back;
      p.vz -= (dz / d) * back;
      p.x += p.vx * dt;
      p.z += p.vz * dt;
      const climb = p.sx * p.vx + p.sz * p.vz;
      p.g += climb * dt;
      p.y = Math.max(p.g + 0.04, p.y + (p.vy + climb) * dt);
      const t = p.age / p.life, size = p.size + 1.5 * (1 - Math.exp(-p.age * 0.75));
      A.setXYZW(k, p.x, p.y + size * 0.12, p.z, size);
      L.setXYZW(k, (p.alpha * Math.min(1, p.age * 5) * (1 - t) ** 1.4) / (1 + 0.5 * size), p.seed + p.age * 0.12, p.seed, 0.32 + 0.4 * Math.min(1, up / 0.9));
      G.setXYZW(k, p.g, p.sx, p.sz, 0);
      k++;
    }
    for (const b of [A, L, G]) markRange(b, 0, k * 4);
    this.geo.instanceCount = k;
    this.mesh.visible = k > 0;
  }

  private under(p: Puff, ground: Ground, y: number): void {
    const e = 0.4, lim = (v: number) => Math.max(-0.7, Math.min(0.7, v));
    p.g = ground(p.x, p.z, y);
    p.sx = lim((ground(p.x + e, p.z, y) - ground(p.x - e, p.z, y)) / (2 * e));
    p.sz = lim((ground(p.x, p.z + e, y) - ground(p.x, p.z - e, y)) / (2 * e));
    p.look = 0.25;
  }
}
