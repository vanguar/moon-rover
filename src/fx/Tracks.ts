import * as THREE from 'three';
import { HASH2I_GLSL } from '../render/hash';
import { markRange } from '../render/upload';
import type { Rover } from '../rover/Rover';
import type { RoverSpec } from '../rover/specs';
import { hash2, type TerrainData } from '../terrain/TerrainData';
import { world } from '../world';
import { SUN_MASK_GLSL, sunMask } from '../render/sunMask';

const SEG_LEN = 0.25;
const QUADS = 12000;
/** The rut quad is wider than the wheel to hold the berms of displaced soil. */
const BERM = 1.45;

/**
 * Bekker pressure–sinkage parameters (n = 1): kc [N/m²], kφ [N/m³]. Typical
 * values for lunar regolith (Apollo soil mechanics) and for Martian soil
 * simulants; the local value varies along the path (loose sand, crust, pavement).
 */
const SOIL = {
  moon: { kc: 1400, kphi: 820000 },
  mars: { kc: 1400, kphi: 650000 },
};

/** Grouser imprint pattern along the rut (green channel: 1 = bar). */
function treadTexture(tread: RoverSpec['tread']): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const g = c.getContext('2d')!;
  g.fillStyle = '#000';
  g.fillRect(0, 0, 64, 64);
  g.strokeStyle = '#fff';
  g.lineWidth = tread === 'cleat' ? 10 : 7;
  g.lineCap = 'round';
  g.beginPath();
  if (tread === 'chevron') {
    for (const y of [8, 40]) {
      g.moveTo(2, y);
      g.lineTo(32, y + 18);
      g.lineTo(62, y);
    }
  } else {
    for (const y of [12, 44]) {
      g.moveTo(4, y);
      g.lineTo(60, y + (tread === 'grouser' ? 5 : 0));
    }
  }
  g.stroke();
  const t = new THREE.CanvasTexture(c);
  t.wrapS = THREE.ClampToEdgeWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  return t;
}

/**
 * Wheel ruts as relief, not decals.
 *
 * Depth: Bekker pressure–sinkage for a rigid wheel, W = (kc/b + kφ)·b·√(2r)·z^1.5,
 * from the actual normal load on each wheel (so the downhill wheels on a slope
 * and the outer wheels in a turn cut deeper), a soil that varies along the path,
 * and slip sinkage. Profile: a trough with berms of displaced soil on both
 * sides, grouser imprints at the bottom. The tread phase advances with the
 * wheel's rim travel, so slipping wheels smear and compress the pattern.
 *
 * Shading: the rut's slopes are lit by the real Sun — the wall facing the Sun
 * is bright, the opposite wall dark — and fresh (undusted, compacted) soil is a
 * little darker. The result is applied as a 2× multiplicative modulation of the
 * terrain already drawn underneath, so the ground's own albedo is preserved.
 */
export class Tracks {
  readonly mesh: THREE.Mesh;
  private pos: Float32Array;
  private uv: Float32Array;
  private side: Float32Array;
  private depth: Float32Array;
  private last: (THREE.Vector3 | null)[] = [];
  private lastL: THREE.Vector3[] = [];
  private lastR: THREE.Vector3[] = [];
  private lastD: number[] = [];
  private lastV: number[] = [];
  private lastSide: THREE.Vector3[] = [];
  private rim: number[] = [];
  /** The quads of all the ruts are one ring written downwards, so drawing from `head` on goes from the newest to the oldest. */
  private head = QUADS;
  private lastQ: number[] = [];
  private wheels: number[] = [];
  private halfW = 0.12;
  private segLen = SEG_LEN;
  private spec!: RoverSpec;
  private mat: THREE.ShaderMaterial;

  constructor(private terrain: TerrainData, spec: RoverSpec, sunDir: THREE.Vector3) {
    const quads = QUADS;
    this.pos = new Float32Array(quads * 4 * 3);
    this.uv = new Float32Array(quads * 4 * 2);
    this.side = new Float32Array(quads * 4 * 3);
    this.depth = new Float32Array(quads * 4);
    const idx = new Uint32Array(quads * 6);
    for (let q = 0; q < quads; q++) {
      const v = q * 4;
      idx.set([v, v + 2, v + 1, v + 1, v + 2, v + 3], q * 6);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('uv', new THREE.BufferAttribute(this.uv, 2).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aSide', new THREE.BufferAttribute(this.side, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aDepth', new THREE.BufferAttribute(this.depth, 1).setUsage(THREE.DynamicDrawUsage));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        uTread: { value: treadTexture(spec.tread) },
        uSun: { value: sunDir }, // shared: follows the moving Sun
        uAmb: { value: world().atmosphere ? 0.55 : 0.06 },
        uHalfW: { value: 0.12 },
        uPitch: { value: 0.29 },
        // Compacted soil in the rut is darker than the fluffy surface (both worlds).
        // (Mars: under the bright dust the soil is darker and browner.)
        uFresh: { value: world().atmosphere ? new THREE.Vector3(0.84, 0.8, 0.78) : new THREE.Vector3(0.86, 0.86, 0.86) },
        uCleats: { value: 0 },
        uZig: { value: 0 },
        uCurvK: { value: 0.5 / world().radius },
        ...sunMask,
      },
      vertexShader: /* glsl */ `
        attribute vec3 aSide;
        attribute float aDepth;
        uniform float uCurvK;
        varying vec2 vUv;
        varying vec3 vSide;
        varying float vDepth;
        varying vec3 vW;
        void main() {
          vUv = uv;
          vSide = aSide;
          vDepth = aDepth;
          vec4 w = modelMatrix * vec4(position, 1.0);
          vW = w.xyz;
          vec2 dc = w.xz - cameraPosition.xz;
          w.y -= dot(dc, dc) * uCurvK;
          gl_Position = projectionMatrix * viewMatrix * w;
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D uTread;
        uniform vec3 uSun;
        uniform float uAmb;
        uniform float uHalfW;
        uniform float uPitch;
        uniform vec3 uFresh;
        uniform float uCleats; // Mars: bars on the wheel's rim (v counts them), 0 = the Moon's ruts
        uniform float uZig;
        varying vec2 vUv;
        varying vec3 vSide;
        varying float vDepth;
        varying vec3 vW;
        ${HASH2I_GLSL}
        ${SUN_MASK_GLSL}
        float hsh(vec2 p) { return hash2i(p); }
        float vn(float x) { float i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f); return mix(hsh(vec2(i, 3.0)), hsh(vec2(i + 1.0, 3.0)), f); }
        // Cross profile (in units of the local sinkage) at across-coordinate u (|u| = 1 at the wheel edge).
        float profile(float u, float v) {
          // Crumbly, wandering walls: two octaves of jitter (dry regolith collapses
          // into the rut unevenly, as on the Apollo photographs).
          float a = abs(u + (vn(v * 0.9) - 0.5) * 0.16 + (vn(v * 4.3 + 11.0) - 0.5) * 0.08);
          float edge = 1.0 + (vn(v * 2.7 + 7.0) - 0.5) * 0.3 + (vn(v * 9.1 + 3.0) - 0.5) * 0.12;
          float trough = 1.0 - smoothstep(edge - 0.12, edge + 0.16, a);
          float berm = exp(-pow((a - edge - 0.15) / (0.13 + 0.06 * vn(v * 1.3)), 2.0)) * (0.2 + 0.25 * vn(v * 0.7 + 2.0));
          // Shallow chevron imprints, partly crumbled away (gaps along the track).
          float keep = smoothstep(0.25, 0.6, vn(v * 0.6 + 5.0));
          float imprint = texture2D(uTread, vec2(clamp(u * 0.5 / ${BERM.toFixed(2)} + 0.5, 0.0, 1.0), v)).g * trough * keep;
          imprint *= 0.5 + 0.5 * vn(v * 5.0 + u * 3.0);
          return -trough - 0.14 * imprint + berm;
        }
        float vn2(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(hsh(i), hsh(i + vec2(1.0, 0.0)), f.x), mix(hsh(i + vec2(0.0, 1.0)), hsh(i + vec2(1.0, 1.0)), f.x), f.y); }
        // One set of grooves, n cleats apart; each bar lands a little differently and crumbles here and there.
        float bars(float u, float v, float bow, float n) {
          float q = (v + bow) / n, k = floor(q);
          float c = abs(fract(q + (vn(u * 6.0 + k * 3.7) - 0.5) * 0.12) - 0.5) * 2.0;
          return smoothstep(0.34, 0.74, c);
        }
        // Mars: the rim presses a flat bed into the fine dust and every cleat cuts its own clean
        // groove (Navcam and Hazcam frames): metres, x = height, y = how deep in a groove.
        // lod: too far to tell neighbouring grooves apart, every second, then every fourth is drawn.
        vec2 press(float u, float v, float d, float lod, float near) {
          float s = v * uPitch, x = u * uHalfW;
          // (The rim of the print crumbles: hand-wide slumps, then single crumbs.)
          float a = abs(u) + (vn2(vec2(s * 7.0, x * 7.0)) - 0.5) * 0.16 + (vn2(vec2(s * 38.0, x * 38.0)) - 0.5) * 0.13 * near;
          float bed = 1.0 - smoothstep(0.9, 1.04, a);
          float berm = exp(-pow((a - 1.08) / 0.1, 2.0)) * (0.15 + 0.75 * vn2(vec2(s * 11.0, u * 2.0)) * mix(0.6, vn2(vec2(s * 60.0, x * 60.0)) * 1.3, near));
          // Perseverance: bars bowed a little; Curiosity: a zigzag across the rim.
          float bow = mix(0.45 * u * u, 0.9 * abs(fract(u * 1.5 + 0.25) * 2.0 - 1.0), uZig);
          float l = clamp(lod, 0.0, 2.0), l0 = min(floor(l), 1.0), n = exp2(l0);
          float g = mix(bars(u, v, bow, n), bars(u, v, bow, n * 2.0), smoothstep(0.0, 1.0, l - l0)) * (1.0 - smoothstep(2.0, 3.0, lod));
          // Firm patches take a faint print, loose ones slump back into the groove.
          float keep = 0.45 + 0.55 * smoothstep(0.22, 0.55, vn2(vec2(s * 4.0 + 20.0, x * 5.0)));
          g *= bed * keep * (0.8 + 0.2 * vn2(vec2(s * 50.0, x * 50.0)));
          float crumb = (vn2(vec2(s * 85.0, x * 85.0)) - 0.5) * 0.0022 * near * (1.0 - smoothstep(1.1, 1.3, a));
          return vec2(-bed * d * 0.8 + berm * d + crumb - g * min(0.011, d * 1.5), g);
        }
        // Clods pushed out onto the berms: small bright/dark specks.
        float clods(float u, float v) {
          float b = smoothstep(0.95, 1.15, abs(u)) * (1.0 - smoothstep(1.25, ${BERM.toFixed(2)}, abs(u)));
          float h = hsh(floor(vec2(u * 18.0, v * 9.0)));
          return b * (h > 0.86 ? (h - 0.86) * 4.0 : 0.0);
        }
        void main() {
          float u = (vUv.x * 2.0 - 1.0) * ${BERM.toFixed(2)};
          float v = vUv.y;
          float d = vDepth;
          if (d <= 0.0) discard;
          vec3 side = normalize(vSide);
          vec3 fwd = normalize(cross(side, vec3(0.0, 1.0, 0.0)));
          float L0 = max(uSun.y, 0.02);
          float fade = (1.0 - smoothstep(80.0, 160.0, length(vW - cameraPosition))) * (1.0 - smoothstep(1.3, ${BERM.toFixed(2)}, abs(u)));
          if (uCleats > 0.0) {
            // (A ragged outline: a straight one reads as a ribbon laid on the ground.)
            float s = v * uPitch, out0 = abs(u) + (vn2(vec2(s * 9.0 + 5.0, u * 2.0)) - 0.5) * 0.3 + (vn2(vec2(s * 45.0, u * 6.0)) - 0.5) * 0.14;
            if (out0 > 1.2) discard;
            // Pixels per cleat: from half a period on the next coarser set takes over (Nyquist).
            float px = max(length(vec2(dFdx(v), dFdy(v))), 1e-4), lod = log2(px / 0.24), near = 1.0 - smoothstep(0.004, 0.012, px * uPitch);
            float ev = max(0.06, px * 0.5), eu = max(0.02, fwidth(u) * 0.5);
            vec2 c0 = press(u, v, d, lod, near);
            float gA = (press(u + eu, v, d, lod, near).x - press(u - eu, v, d, lod, near).x) / (2.0 * eu * uHalfW);
            float gF = (press(u, v + ev, d, lod, near).x - press(u, v - ev, d, lod, near).x) / (2.0 * ev * uPitch);
            vec3 nm = normalize(vec3(0.0, 1.0, 0.0) - side * gA - fwd * gF);
            float sm = sunMaskAt(vW.xz);
            float fm = (uAmb + max(dot(nm, uSun), 0.0) * sm) / (uAmb + L0 * sm);
            float on = smoothstep(0.0, 0.004, d), in0 = (1.0 - smoothstep(0.88, 1.06, out0)) * on;
            // (Too far to tell the grooves apart: their mean shade.)
            float far = smoothstep(2.0, 3.0, lod);
            float ao = 1.0 - 0.34 * mix(c0.y, 0.42 * in0, far);
            // The ridges between the cleats keep the pale dust, the grooves open the dark soil; not evenly.
            float soil = in0 * mix(0.35 + 0.65 * c0.y, 0.62, far) * (0.7 + 0.5 * vn2(vec2(s * 1.7, 4.0 + u)));
            vec3 mm = mix(1.0, mix(1.0, clamp(fm, 0.35, 1.8), 0.85) * ao, on) * mix(vec3(1.0), uFresh, soil);
            gl_FragColor = vec4(clamp(mix(vec3(1.0), mm, fade) * 0.5, 0.0, 1.0), 1.0);
            return;
          }
          float h0 = profile(u, v);
          float e = 0.03;
          // Slopes across (per metre) and along the rut (tread pitch = 4 half-widths).
          float sA = (profile(u + e, v) - profile(u - e, v)) / (2.0 * e) * d / uHalfW;
          float sF = (profile(u, v + e) - profile(u, v - e)) / (2.0 * e) * d / uPitch;
          vec3 n = normalize(vec3(0.0, 1.0, 0.0) - side * sA - fwd * sF);
          float L = max(dot(n, uSun), 0.0);
          // The rut is shallow (~1-2 cm): soften its relief shading toward the flat ground.
          L = mix(L0, L, 0.6);
          // Self-shadowing of the trough when the Sun is low: the near wall hides the floor.
          float wallShade = 1.0 - smoothstep(0.0, 1.0, -h0) * smoothstep(0.35, 0.05, uSun.y) * 0.15;
          float sun = sunMaskAt(vW.xz);
          float f = (uAmb + L * wallShade * sun) / (uAmb + L0 * sun);
          // Freshly turned, compacted soil is darker than the dusted surface.
          vec3 fresh = mix(vec3(1.0), uFresh, clamp(-h0, 0.0, 1.0) * smoothstep(0.0, 0.007, d));
          vec3 m = f * fresh * (1.0 + 0.35 * clods(u, v) * smoothstep(0.0, 0.007, d));
          // Fade the far end of the rut set and the outer berm margin.
          m = mix(vec3(1.0), m, fade);
          gl_FragColor = vec4(clamp(m * 0.5, 0.0, 1.0), 1.0);
        }`,
      transparent: true,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.DstColorFactor,
      blendDst: THREE.SrcColorFactor,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
      toneMapped: false,
    });
    g.addGroup(0, QUADS * 6, 0);
    g.addGroup(0, 0, 0);
    if (world().atmosphere) {
      // The last wheel to pass leaves its own print, it does not darken the one before: the newest
      // quad is drawn first and the stencil keeps the older ones off it.
      Object.assign(this.mat, { stencilWrite: true, stencilRef: 1, stencilFunc: THREE.NotEqualStencilFunc, stencilZPass: THREE.ReplaceStencilOp });
    }
    this.mesh = new THREE.Mesh(g, [this.mat]);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    this.setRover(spec);
  }

  /** Light balance: sky/ambient irradiance relative to the direct Sun. */
  setAmbient(ratio: number): void {
    this.mat.uniforms.uAmb.value = ratio;
  }

  /** New rover: new rut width and tread; old ruts stay on the ground. */
  setRover(spec: RoverSpec): void {
    this.spec = spec;
    this.wheels = spec.trackWheels.slice(0, 4);
    this.halfW = (spec.wheelWidth / 2) * BERM;
    this.mat.uniforms.uHalfW.value = spec.wheelWidth / 2;
    this.mat.uniforms.uPitch.value = this.treadPitch();
    this.mat.uniforms.uCleats.value = this.cleats();
    this.mat.uniforms.uZig.value = spec.tread === 'chevron' ? 1 : 0;
    this.segLen = Math.min(SEG_LEN, spec.wheelRadius * 0.6);
    this.last = this.wheels.map(() => null);
    this.lastL = this.wheels.map(() => new THREE.Vector3());
    this.lastR = this.wheels.map(() => new THREE.Vector3());
    this.lastSide = this.wheels.map(() => new THREE.Vector3(1, 0, 0));
    this.lastD = this.wheels.map(() => 0);
    this.run = this.wheels.map(() => 0);
    this.lastV = this.wheels.map(() => 0);
    this.rim = this.wheels.map(() => 0);
    const old = this.mat.uniforms.uTread.value as THREE.Texture;
    old.dispose();
    this.mat.uniforms.uTread.value = treadTexture(spec.tread);
  }

  /** Mars: cleats round the wheel (Perseverance 48, Curiosity 24), one per unit of v; the Moon 0. */
  private cleats(): number {
    return !world().atmosphere ? 0 : this.spec.tread === 'grouser' ? 48 : 24;
  }

  /** Rut length covered by one repeat of the tread texture (two grousers / chevrons). */
  private treadPitch(): number {
    const s = this.spec;
    if (this.cleats()) return (2 * Math.PI * s.wheelRadius) / this.cleats();
    const n = s.tread === 'chevron' ? 18 : s.tread === 'grouser' ? 24 : 14; // LRV: 18 titanium chevrons
    return ((2 * Math.PI * s.wheelRadius) / n) * 2;
  }

  /** Bekker sinkage of a rigid wheel (n = 1) for load W [N], with local soil variability and slip. */
  private sinkage(load: number, x: number, z: number, slip: number): number {
    const s = this.spec;
    const soil = world().atmosphere ? SOIL.mars : SOIL.moon;
    // Soil strength varies along the path: loose drifts, crusted patches, pavement.
    const v = 0.5 * hash2(Math.floor(x / 3), Math.floor(z / 3), 17) + 0.5 * hash2(Math.floor(x / 0.9), Math.floor(z / 0.9), 29);
    const soft = 0.45 + 1.3 * v;
    const k = (soil.kc / s.wheelWidth + soil.kphi) / soft;
    const zs = Math.pow(Math.max(load, 0) / (k * s.wheelWidth * Math.sqrt(2 * s.wheelRadius)), 2 / 3);
    // Slip sinkage: a spinning wheel digs itself in.
    return THREE.MathUtils.clamp(zs * (1 + 1.6 * Math.min(1, Math.abs(slip))), 0.001, 0.09);
  }

  /** Length of the present rut under each wheel, m. */
  private run: number[] = [];

  update(rover: Rover, dt = 1 / 60): void {
    const fwd = rover.forwardVector(new THREE.Vector3());
    for (let t = 0; t < this.wheels.length; t++) {
      const w = this.wheels[t];
      // Tread phase follows the rim, not the ground: slip compresses/smears the imprint.
      this.rim[t] += Math.abs(rover.wheelRimSpeed[w]) * dt;
      if (!rover.wheelContact[w]) {
        // (Off the ground: the rut runs out, it is not cut off.)
        if (this.last[t] && this.lastD[t] > 1e-4) {
          const q = this.lastQ[t];
          this.depth[q * 4 + 2] = this.depth[q * 4 + 3] = 1e-5;
          markRange(this.mesh.geometry.getAttribute('aDepth') as THREE.BufferAttribute, q * 4, 4);
        }
        this.last[t] = null;
        continue;
      }
      const c = rover.wheelWorld[w];
      const p = new THREE.Vector3(c.x, 0, c.z);
      const prev = this.last[t];
      const speed = Math.abs(rover.speed) + 1e-3;
      const slip = (Math.abs(rover.wheelRimSpeed[w]) - Math.abs(rover.speed)) / Math.max(speed, Math.abs(rover.wheelRimSpeed[w]), 0.05);
      // (A rut begins and ends shallow, not with a straight cut across.)
      const d = this.sinkage(rover.wheelLoad[w], c.x, c.z, slip) * Math.min(1, this.run[t] / 2.2) * (1 - (this.cleats() ? 0.97 : 0.8) * this.terrain.bedrock(c.x, c.z));
      const pitch = this.treadPitch();
      if (!prev) {
        this.last[t] = p;
        this.edges(p, fwd, this.lastL[t], this.lastR[t], this.lastSide[t]);
        this.run[t] = 0;
        this.lastD[t] = 1e-5;
        this.lastV[t] = this.rim[t] / pitch;
        continue;
      }
      const dist = Math.hypot(p.x - prev.x, p.z - prev.z);
      if (dist < this.segLen) continue;
      this.run[t] += dist;
      if (dist > 3) {
        this.last[t] = p;
        this.edges(p, fwd, this.lastL[t], this.lastR[t], this.lastSide[t]);
        this.lastV[t] = this.rim[t] / pitch;
        continue;
      }
      const dir = new THREE.Vector3(p.x - prev.x, 0, p.z - prev.z).normalize();
      const L = new THREE.Vector3(), R = new THREE.Vector3(), S = new THREE.Vector3();
      this.edges(p, dir, L, R, S);
      // A new rut, or a wheel that has turned aside (on the spot the corner wheels roll
      // across): it starts square to the way the wheel goes, or the quad would be twisted.
      if (this.lastD[t] < 1e-4 || S.dot(this.lastSide[t]) < 0.75) {
        this.edges(prev, dir, this.lastL[t], this.lastR[t], this.lastSide[t]);
        this.lastD[t] = 1e-5;
      }
      const q = (this.head = (this.head + QUADS - 1) % QUADS);
      this.lastQ[t] = q;
      const gr = this.mesh.geometry.groups;
      gr[0].start = q * 6;
      gr[0].count = (QUADS - q) * 6;
      gr[1].count = q * 6;
      // (Counted from a multiple of 4096: after kilometres a float has no fractions left.)
      const whole = Math.floor(this.lastV[t] / 4096) * 4096;
      const v0 = this.lastV[t] - whole, v1 = this.rim[t] / pitch - whole;
      const verts = [this.lastL[t], this.lastR[t], L, R];
      const sides = [this.lastSide[t], this.lastSide[t], S, S];
      const depths = [this.lastD[t], this.lastD[t], d, d];
      const uvs = [0, v0, 1, v0, 0, v1, 1, v1];
      for (let k = 0; k < 4; k++) {
        this.pos.set([verts[k].x, verts[k].y, verts[k].z], (q * 4 + k) * 3);
        this.side.set([sides[k].x, sides[k].y, sides[k].z], (q * 4 + k) * 3);
        this.depth[q * 4 + k] = depths[k];
      }
      this.uv.set(uvs, q * 8);
      this.lastL[t].copy(L);
      this.lastR[t].copy(R);
      this.lastSide[t].copy(S);
      this.lastD[t] = d;
      this.lastV[t] = v1 + whole;
      this.last[t] = p;
      // Only this quad goes to the GPU (the whole set is 1.7 MB).
      const g = this.mesh.geometry;
      for (const n of ['position', 'uv', 'aSide', 'aDepth']) {
        const a = g.getAttribute(n) as THREE.BufferAttribute;
        markRange(a, q * 4 * a.itemSize, 4 * a.itemSize);
      }
    }
  }

  private edges(p: THREE.Vector3, dir: THREE.Vector3, L: THREE.Vector3, R: THREE.Vector3, side: THREE.Vector3): void {
    side.set(-dir.z, 0, dir.x);
    const sx = side.x * this.halfW, sz = side.z * this.halfW;
    L.set(p.x + sx, 0, p.z + sz);
    R.set(p.x - sx, 0, p.z - sz);
    L.y = this.terrain.height(L.x, L.z) + 0.012;
    R.y = this.terrain.height(R.x, R.z) + 0.012;
  }
}
