import * as THREE from 'three';
import type { TerrainData } from '../terrain/TerrainData';
import { mulberry32 } from '../terrain/TerrainData';
import { DITHER_GLSL } from '../render/haze';
import { world } from '../world';
import { DevilDust } from './DevilDust';
import { SandSpray } from './SandSpray';
import { StormFront } from './StormFront';

export type WeatherMode = 'auto' | 'calm' | 'devils' | 'storm';

interface Devil {
  id: number;
  x: number;
  z: number;
  vx: number;
  vz: number;
  r: number;
  h: number;
  life: number;
  age: number;
  seed: number;
  spin: number;
  /** Downwind bend of the column top (wind shear). */
  bend: number;
  /** Own course off the ambient wind, rad: devils are steered by local convection too. */
  course: number;
  /** Envelope 0..1 (forms, lives, decays). */
  s: number;
}

const MAX_DEVILS = 8;
/** Ground heights under a devil: PATCH x PATCH samples over its bounding square. */
const PATCH = 16;
/** Storm front: first seen this far out, m; speed, m/s; the storm sets in over its last metres. */
const FRONT_START = 4500;
const FRONT_SPEED = 22;
const FRONT_ARRIVE = 500;
const BLOW_N = 2600;
const SHEETS = 14;

/**
 * Martian weather around the rover.
 *
 * Dust devils: convective vortices of the afternoon, metres to tens of metres
 * wide and up to hundreds of metres tall (Perseverance filmed many crossing the
 * Jezero floor at 5–10 m/s). Each is drawn by ray-marching a swirling dust
 * column inside a bounding cylinder: density peaks in the vortex wall and in the
 * debris skirt at the base, lit with forward scattering.
 *
 * Dust storms: the optical depth climbs from ~0.6 to 3–5, winds rise to
 * 15–25 m/s, saltating sand and suspended dust stream past, the sky darkens and
 * the light turns diffuse. Thin air means even storm winds push a rover with
 * only a few tens of newtons — the real hazard is the loss of solar power.
 */
export class MarsWeather {
  readonly group = new THREE.Group();
  mode: WeatherMode = 'auto';
  /** Optical depth τ of the dust. */
  tau = 0.62;
  /** Surface wind, m/s (x east, z south). */
  readonly wind = new THREE.Vector3(3, 0, -1.5);
  /** 0..1 storm strength (drives particles, sound). */
  storm = 0;
  /** Dust settled on the ground by storms, 0..1 (fades slowly in calm wind). */
  settled = 0;
  /** Nearest dust devil influence at the rover 0..1. */
  devilNear = 0;
  /** Distance to the nearest active devil, m. */
  devilDist = Infinity;
  private devils: Devil[] = [];
  private devilId = 0;
  /** Particles at the devils' feet and their dark tracks. */
  readonly feet: DevilDust;
  /** Sand grains flying in a devil around the rover. */
  readonly sand: SandSpray;
  private devilMesh: THREE.InstancedMesh;
  private devilParams: THREE.InstancedBufferAttribute;
  private devilU: Record<string, THREE.IUniform>;
  /** Relief under each devil: heights above its centre (texture rows of MAX_DEVILS patches). */
  private devilGround: THREE.DataTexture;
  /** x, z the patch was taken at, how far the ground falls below the centre, centre height. */
  private devilPatch: THREE.InstancedBufferAttribute;
  private patchOf: number[] = new Array(MAX_DEVILS).fill(-1);
  private patchNext = 0;
  private blow: THREE.InstancedMesh;
  private blowPos: Float32Array;
  private blowSeed: Float32Array;
  private blowU: Record<string, THREE.IUniform>;
  private sheets: THREE.InstancedMesh;
  private sheetU: Record<string, THREE.IUniform>;
  private sheetPos: Float32Array;
  private rnd = mulberry32(2021);
  private time = 0;
  private stormTimer = 240 + Math.random() * 240;
  private stormPhase: 'calm' | 'approach' | 'peak' | 'fading' = 'calm';
  /** The storm's leading edge: a wall of dust coming in from the side. */
  readonly front: StormFront;
  /** Front distance from the rover, m, and the world angle it comes from. */
  private frontDist = 0;
  private frontAng = 0;
  /** Camera heading (world angle of the view direction), for where the storm appears. */
  private camAng = 0;
  private strikeTimer = 3;
  /** Lightning struck the ground at (x, z), dist metres from the rover. */
  onStrike?: (x: number, z: number, dist: number) => void;
  private stormT = 0;
  private spawnTimer = 3;
  private gustPh = Math.random() * 100;
  private baseWind = new THREE.Vector3(3, 0, -1.5);

  constructor(private terrain: TerrainData, sunDir: THREE.Vector3, quality: number) {
    // ---- Dust devils.
    const cyl = new THREE.CylinderGeometry(1, 1, 1, 28, 1, false);
    cyl.translate(0, 0.5, 0);
    this.devilU = {
      uSun: { value: sunDir },
      uTime: { value: 0 },
      uLight: { value: new THREE.Color(1, 0.8, 0.6) },
      uAmb: { value: new THREE.Color(0.4, 0.28, 0.2) },
      uFogColor: { value: new THREE.Color() },
      uFogDensity: { value: 0 },
      uWindDir: { value: new THREE.Vector2(1, 0) },
      uSteps: { value: 30 },
      uGround: { value: null },
      uCurvK: { value: 0.5 / world().radius },
    };
    this.devilGround = new THREE.DataTexture(new Float32Array(PATCH * PATCH * MAX_DEVILS), PATCH, PATCH * MAX_DEVILS, THREE.RedFormat, THREE.FloatType);
    this.devilU.uGround.value = this.devilGround;
    const devilMat = new THREE.ShaderMaterial({
      uniforms: this.devilU,
      defines: { PATCH },
      vertexShader: /* glsl */ `
        attribute vec4 aP; // strength, seed, spin, wall
        attribute vec4 aG; // relief patch: centre x, z, fall of the ground below the devil's centre, the patch's own zero
        uniform float uCurvK;
        varying vec3 vW;
        varying vec3 vC;
        varying vec3 vS; // r, h
        varying vec4 vP;
        flat varying vec4 vG;
        flat varying float vI;
        void main() {
          vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0);
          vC = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
          // The volume reaches down to the lowest ground under it, and sinks with the planet's
          // curvature like the terrain does.
          w.y -= (1.0 - position.y) * aG.z;
          vec2 dc = vC.xz - cameraPosition.xz;
          float drop = dot(dc, dc) * uCurvK;
          w.y -= drop;
          vC.y -= drop;
          vW = w.xyz;
          vG = aG;
          vI = float(gl_InstanceID);
          vS = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), 0.0);
          vP = aP;
          gl_Position = projectionMatrix * viewMatrix * w;
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vW;
        varying vec3 vC;
        varying vec3 vS;
        varying vec4 vP;
        flat varying vec4 vG;
        flat varying float vI;
        uniform mat4 projectionMatrix;
        uniform highp sampler2D uGround;
        uniform vec3 uSun;
        uniform float uTime;
        uniform vec3 uLight;
        uniform vec3 uAmb;
        uniform vec3 uFogColor;
        uniform float uFogDensity;
        uniform vec2 uWindDir;
        uniform int uSteps;
        // Exact integer hash (PCG-style) of a lattice point: a float sin/fract hash loses
        // precision at large coordinates and draws regular stripes.
        float h3(vec3 p) { uvec3 v = uvec3(ivec3(floor(p)) + 1048576); v = v * 1664525u + 1013904223u;
          v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> 16u; v.x += v.y * v.z;
          return float(v.x) * (1.0 / 4294967295.0); }
        float n3(vec3 x) {
          vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(mix(h3(i), h3(i + vec3(1,0,0)), f.x), mix(h3(i + vec3(0,1,0)), h3(i + vec3(1,1,0)), f.x), f.y),
                     mix(mix(h3(i + vec3(0,0,1)), h3(i + vec3(1,0,1)), f.x), mix(h3(i + vec3(0,1,1)), h3(i + vec3(1,1,1)), f.x), f.y), f.z);
        }
        float hg(float g, float c) { return (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * c, 1.5); }
        // Height of the ground at p, above the devil's centre.
        float groundAt(vec2 p, float R) {
          vec2 st = clamp((p - vG.xy) / (2.0 * R) + 0.5, 0.0, 1.0) * float(PATCH - 1);
          ivec2 i = min(ivec2(st), ivec2(PATCH - 2));
          vec2 f = st - vec2(i);
          i.y += int(vI + 0.5) * PATCH;
          return mix(mix(texelFetch(uGround, i, 0).r, texelFetch(uGround, i + ivec2(1, 0), 0).r, f.x),
                     mix(texelFetch(uGround, i + ivec2(0, 1), 0).r, texelFetch(uGround, i + ivec2(1, 1), 0).r, f.x), f.y) + vG.w;
        }
        // Column radius as a fraction of the bounding radius, by height fraction.
        float radiusAt(float y) {
          // Debris skirt at the foot (the inflow layer), a narrow waist, then a column
          // widening upward as it entrains air.
          return mix(0.38, 0.8, smoothstep(0.05, 1.0, y)) + 0.45 * exp(-y * 28.0);
        }
        // The axis: wind shear bends the top downwind, and it meanders and sways with height.
        vec2 axisAt(float y, float rc) {
          return uWindDir * vP.w * y * y * rc * 2.6
            + vec2(sin(uTime * 0.37 + y * 4.0 + vP.y * 20.0), cos(uTime * 0.29 + y * 3.1 + vP.y * 11.0)) * rc * 0.55 * y
            // Kinks that travel up it, of uneven size.
            + vec2(sin(y * 13.0 - uTime * 0.9 + vP.y * 31.0), sin(y * 9.7 - uTime * 0.7 + vP.y * 43.0)) * rc * 0.2 * smoothstep(0.0, 0.2, y) * (0.5 + 0.5 * sin(y * 5.3 + vP.y * 17.0 - uTime * 0.23));
        }
        // The dust carried round by the vortex: near the axis the air turns fast, outside it lags (Rankine),
        // so every puff is drawn out into a trailing curl. Wound up for ever that would end in fine
        // hatching: two copies are each wound for a few seconds only, one fading in as the other fades out.
        // n0: a turbulent shift of the sampling point - ragged curls, not clean rings.
        float eddies(vec2 q, float r, float h, float rc, float n0, float fine, float w0) {
          float shear = w0 * (1.0 / (0.45 + 0.9 * r * r) - 0.9), T = 7.0 / max(w0, 0.3), sum = 0.0;
          // Rising about as fast as a third of the spin; the trailing tilt of the curls.
          float lift = h / rc - uTime * w0 * 0.3;
          for (int k = 0; k < 2; k++) {
            float ph = uTime / T + 0.5 * float(k) + vP.y, cyc = floor(ph), f = ph - cyc;
            float w = 1.0 - abs(2.0 * f - 1.0);
            float an = -vP.z * (w0 * 0.9 * uTime + shear * (f - 0.5) * T - 0.55 * h / rc);
            float ca = cos(an), sa = sin(an);
            vec2 e = mat2(ca, sa, -sa, ca) * q / rc;
            vec3 P = vec3(e * 2.5, lift * 1.15) + vec3(n0, -n0, n0 * 0.7) * 1.1 + vec3(cyc * 7.31 + float(k) * 3.7, vP.y * 23.0, cyc * 2.17);
            float v = n3(P) * 0.56;
            v += fine > 0.0 ? mix(0.5, n3(P * 2.37 + 5.1), fine) * 0.44 : 0.22;
            sum += v * w;
          }
          return sum;
        }
        void main() {
          // Bounding cylinder radius R = 3.6 × the column radius rc (room for the bent, swaying axis).
          float R = vS.x, H = vS.y, rc = R / 3.6;
          vec3 ro = cameraPosition, rd = normalize(vW - cameraPosition);
          // Ray vs. vertical cylinder (centre vC, radius R).
          vec2 oc = ro.xz - vC.xz;
          float a = dot(rd.xz, rd.xz), b = dot(oc, rd.xz), c = dot(oc, oc) - R * R;
          float disc = b * b - a * c;
          if (disc <= 0.0 || a < 1e-6) discard;
          float sq = sqrt(disc);
          float t0 = max((-b - sq) / a, 0.0), t1 = (-b + sq) / a;
          // Clip to the slab from the lowest ground to the top.
          if (abs(rd.y) > 1e-5) {
            float ya = (vC.y - vG.z - ro.y) / rd.y, yb = (vC.y + H - ro.y) / rd.y;
            t0 = max(t0, min(ya, yb));
            t1 = min(t1, max(ya, yb));
          }
          if (t1 <= t0) discard;
          // March only where the dust can be: a tube round the bent axis, not the whole
          // bounding cylinder. The same steps are then ~4x finer and the column is smooth
          // without per-frame noise (which made it a swarm of grains from afar).
          {
            vec3 pa = ro + rd * t0, pb = ro + rd * t1;
            float y0 = clamp((pa.y - vC.y) / H, 0.0, 1.0), y1 = clamp((pb.y - vC.y) / H, 0.0, 1.0), ym = 0.5 * (y0 + y1);
            vec2 am = axisAt(ym, rc);
            float sway = max(length(axisAt(y0, rc) - am), length(axisAt(y1, rc) - am));
            float R2 = (1.5 + 0.4 * (1.0 - smoothstep(0.1, 0.25, min(y0, y1)))) * rc + sway;
            vec2 o2 = ro.xz - vC.xz - am;
            float b2 = dot(o2, rd.xz), d2 = b2 * b2 - a * (dot(o2, o2) - R2 * R2);
            if (d2 <= 0.0) discard;
            float s2 = sqrt(d2);
            t0 = max(t0, (-b2 - s2) / a);
            t1 = min(t1, (-b2 + s2) / a);
            if (t1 <= t0) discard;
          }
          // The ray ends where it meets the ground - a little below it, as the distant ground
          // is drawn coarser than the heights used here.
          {
            float skin = 0.15 + 0.0015 * t0, tp = t0, fp = 1.0;
            for (int i = 0; i <= 10; i++) {
              float t = mix(t0, t1, float(i) / 10.0);
              vec3 p = ro + rd * t;
              float f = p.y + skin - vC.y - groundAt(p.xz, R);
              if (f < 0.0) { if (i == 0) discard; t1 = mix(tp, t, fp / (fp - f)); break; }
              tp = t; fp = f;
            }
          }
          // Up to 30 steps; fewer when the load watchdog asks for relief.
          const int N = 30;
          float dt = (t1 - t0) / float(uSteps);
          // Where in its step each ray samples: an even, fixed screen pattern (interleaved
          // gradient). With steps this fine it only smooths what would be faint bands.
          float jit = 0.2 + 0.6 * fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715))));
          float trans = 1.0;
          vec3 col = vec3(0.0);
          float depthSum = 0.0, depthW = 0.0;
          float phase = 0.7 * hg(0.6, dot(rd, uSun)) + 0.3;
          vec2 sunH = normalize(uSun.xz + 1e-4);
          // Turning rate of the core, rad/s: 10-20 m/s at the wall, so a wide devil turns slowly.
          float w0 = min((10.0 + 0.3 * rc) / rc, 2.2);
          for (int i = 0; i < N; i++) {
            if (i >= uSteps) break;
            float t = t0 + (float(i) + jit) * dt;
            vec3 p = ro + rd * t;
            // Heights count from the ground below the point near the foot (the skirt lies on
            // the slope), from the devil's centre higher up (the column stands upright).
            float y = (p.y - vC.y) / H;
            float hg0 = max(p.y - vC.y - groundAt(p.xz, R) * (1.0 - smoothstep(0.02, 0.3, y)), 0.0);
            y = hg0 / H;
            vec2 q = p.xz - vC.xz - axisAt(y, rc);
            float r = length(q) / rc;
            // Billows: the outline swells and pinches as eddies roll up along the wall.
            vec3 bp = vec3(q / rc * 0.55, hg0 / rc * 0.45 - uTime * 0.35) + vP.y * 17.0;
            float n0 = 0.75 * (n3(bp) - 0.5) + 0.35 * (n3(bp * 2.3 + 4.0) - 0.5);
            r *= 1.0 + n0 * smoothstep(0.0, 0.1, y);
            // No vortex is round: a slow lobe runs about the wall.
            float la = vP.z * (uTime * w0 * 0.35 - y * 7.0) + vP.y * 9.0;
            r *= 1.0 + 0.16 * ((q.x * q.x - q.y * q.y) * cos(2.0 * la) + 2.0 * q.x * q.y * sin(2.0 * la)) / (dot(q, q) + 1e-3);
            float rr = radiusAt(y);
            float wall = exp(-pow((r - rr * 0.8) / (rr * 0.35 + 0.05), 2.0));
            float core = smoothstep(rr * 1.05, rr * 0.2, r) * 0.35;
            // The foot: a low, ragged apron of raised sand, thinning outward and upward.
            float rag = n3(vec3(q / rc * 1.1, uTime * 0.35 + vP.y * 9.0));
            float hs = (0.02 + 0.075 * rag) * (1.25 - 0.55 * min(r, 1.7));
            float skirt = exp(-y / max(hs, 0.004)) * smoothstep(1.25 + 0.45 * rag, 0.25, r) * 0.95;
            float top = (1.0 - smoothstep(0.55, 1.0, y)) * (0.35 + 0.65 * (1.0 - y));
            // Cheap envelope first: where there is no dust to speak of (between the wall
            // and the eye, outside the column) skip all the noise - most of a ray's steps.
            float env = (wall + core) * top + skirt;
            if (env * vP.x < 0.02) continue;
            // (An eddy finer than a few pixels, or than the march step, would only sparkle.)
            float fine = 1.0 - max(smoothstep(0.03, 0.09, 0.0012 * t / rc), smoothstep(0.25, 0.6, dt / rc));
            float ed = eddies(q, r, hg0, rc, n0, fine, w0), fil = smoothstep(0.34, 0.62, ed);
            // Dust never quite gives out between the curls; at the foot the gusts tear it more.
            float nz = mix(0.1, 1.75, fil) * mix(0.75 + 0.5 * rag, 1.0, smoothstep(0.05, 0.25, y));
            // Close by, the sand at the foot shows its own small bursts.
            float near = (1.0 - smoothstep(60.0, 180.0, t)) * (1.0 - smoothstep(0.08, 0.22, y)) * (1.0 - smoothstep(0.7, 1.3, dt));
            if (near > 0.0) { float an = -vP.z * w0 * uTime; vec2 e = mat2(cos(an), sin(an), -sin(an), cos(an)) * q; nz *= mix(1.0, 0.2 + 1.6 * smoothstep(0.25, 0.75, n3(vec3(e, hg0 - uTime * 2.5) * 0.75 + n0 * 2.0)), near); }
            float dens = (wall + core) * nz * top;
            // Dense debris skirt hugging the ground, wider than the column.
            dens += skirt * nz;
            dens *= vP.x * 1.35 / max(rc * 0.3, 0.6);
            // (The thick of a curl shades what is behind it; the wall toward the Sun is bright.)
            float lit = (0.55 + 0.45 * dot(normalize(q + 1e-4), sunH)) * (1.2 - 0.5 * fil) + 0.25 * n0;
            lit = max(lit, 0.06);
            // Martian dust: single-scattering albedo ~0.9 in red, lower in blue.
            // (The same dust as the sky's: a column is about as bright as the haze behind it.)
            vec3 c = (uLight * phase * lit + uAmb) * vec3(1.3, 0.98, 0.7);
            float a1 = 1.0 - exp(-dens * dt * 0.6);
            col += trans * a1 * c;
            depthSum += trans * a1 * t; depthW += trans * a1;
            trans *= 1.0 - a1;
            if (trans < 0.03) break;
          }
          float alpha = 1.0 - trans;
          if (alpha < 0.004) discard;
          col /= max(alpha, 1e-3);
          // Hidden by what stands before the middle of the dust. (The far wall of the volume,
          // drawn here, is mostly under the ground: by its own depth the foot was cut off
          // wherever the ground lay behind it, and the devil hung in the air.)
          vec4 dp = projectionMatrix * viewMatrix * vec4(ro + rd * (depthSum / max(depthW, 1e-5)), 1.0);
          gl_FragDepth = clamp(dp.z / dp.w * 0.5 + 0.5, 0.0, 1.0);
          float dist = length(vC - cameraPosition);
          float fog = 1.0 - exp(-uFogDensity * dist);
          col = mix(col, uFogColor, fog);
          gl_FragColor = vec4(col, alpha * (1.0 - fog * 0.6));
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
          ${DITHER_GLSL}
        }`,
      transparent: true,
      depthWrite: false,
      side: THREE.BackSide,
    });
    this.devilMesh = new THREE.InstancedMesh(cyl, devilMat, MAX_DEVILS);
    this.devilParams = new THREE.InstancedBufferAttribute(new Float32Array(MAX_DEVILS * 4), 4);
    this.devilMesh.geometry.setAttribute('aP', this.devilParams);
    this.devilPatch = new THREE.InstancedBufferAttribute(new Float32Array(MAX_DEVILS * 4), 4);
    this.devilMesh.geometry.setAttribute('aG', this.devilPatch);
    this.devilMesh.count = 0;
    this.devilMesh.frustumCulled = false;
    this.devilMesh.renderOrder = 3;
    this.group.add(this.devilMesh);
    this.feet = new DevilDust(terrain);
    this.sand = new SandSpray(terrain);
    this.group.add(this.sand.lines);
    this.group.add(this.feet.points, this.feet.track);

    // ---- Blowing sand and dust: streaks in a box around the camera, advected by the wind.
    const n = Math.round(BLOW_N * quality);
    this.blowPos = new Float32Array(n * 3);
    this.blowSeed = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      this.blowPos[i * 3] = (this.rnd() - 0.5) * 80;
      this.blowPos[i * 3 + 1] = Math.pow(this.rnd(), 2.2) * 14;
      this.blowPos[i * 3 + 2] = (this.rnd() - 0.5) * 80;
      this.blowSeed[i] = this.rnd();
    }
    this.blowU = {
      uWind: { value: new THREE.Vector3() },
      uAmount: { value: 0 },
      uLight: this.devilU.uLight,
      uAmb: this.devilU.uAmb,
      uSun: this.devilU.uSun,
    };
    const blowMat = new THREE.ShaderMaterial({
      uniforms: this.blowU,
      vertexShader: /* glsl */ `
        attribute float aSeed;
        uniform vec3 uWind;
        uniform float uAmount;
        uniform vec3 uSun;
        varying float vA;
        varying vec2 vUv;
        varying float vPh;
        void main() {
          vUv = uv;
          vec3 c = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
          vec3 v = uWind * (0.6 + 0.8 * aSeed);
          float spd = length(v) + 0.01;
          vec3 dir = v / spd;
          vec3 toCam = normalize(cameraPosition - c);
          vec3 side = normalize(cross(dir, toCam) + 1e-4);
          // Size spectrum: most grains are tiny specks, a few coarse sand grains and
          // larger dust clumps (power law in the seed).
          float sz = 0.002 + 0.03 * pow(aSeed, 4.0);
          float len = sz + spd * (0.01 + 0.03 * aSeed);
          float wid = sz;
          vec3 p = c + dir * position.x * len + side * position.y * wid;
          float d = length(cameraPosition - c);
          vA = uAmount * smoothstep(40.0, 10.0, d) * smoothstep(0.3, 1.5, d) * (0.5 + 0.5 * aSeed);
          vPh = 0.7 * pow(max(dot(-toCam, uSun), 0.0), 4.0);
          gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        varying float vA;
        varying vec2 vUv;
        varying float vPh;
        uniform vec3 uLight;
        uniform vec3 uAmb;
        void main() {
          vec2 q = vUv - 0.5;
          float a = exp(-dot(q * vec2(2.0, 5.0), q * vec2(2.0, 5.0)) * 4.0) * vA;
          if (a < 0.003) discard;
          gl_FragColor = vec4(uLight * (0.35 + vPh) + uAmb, a);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      transparent: true,
      depthWrite: false,
    });
    const quad = new THREE.PlaneGeometry(1, 1);
    this.blow = new THREE.InstancedMesh(quad, blowMat, n);
    quad.setAttribute('aSeed', new THREE.InstancedBufferAttribute(this.blowSeed, 1));
    this.blow.frustumCulled = false;
    this.blow.renderOrder = 4;
    this.group.add(this.blow);

    // ---- Dust sheets: large soft billboards drifting with the wind (visible fronts of the storm).
    this.sheetPos = new Float32Array(SHEETS * 3);
    for (let i = 0; i < SHEETS; i++) {
      const a = this.rnd() * Math.PI * 2, d = 60 + this.rnd() * 500;
      this.sheetPos.set([Math.cos(a) * d, 0, Math.sin(a) * d], i * 3);
    }
    this.sheetU = {
      uTime: { value: 0 },
      uAmount: { value: 0 },
      uColor: { value: new THREE.Color() },
      uFogColor: this.devilU.uFogColor,
    };
    const sheetMat = new THREE.ShaderMaterial({
      uniforms: this.sheetU,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying float vSeed;
        varying float vD;
        void main() {
          vUv = uv;
          vec3 c = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
          float sx = length(instanceMatrix[0].xyz), sy = length(instanceMatrix[1].xyz);
          vSeed = fract(c.x * 0.013 + c.z * 0.007);
          vec3 toCam = cameraPosition - c;
          toCam.y = 0.0;
          vec3 f = normalize(toCam + 1e-4);
          vec3 r = vec3(f.z, 0.0, -f.x);
          vec3 p = c + r * position.x * sx + vec3(0.0, 1.0, 0.0) * (position.y + 0.5) * sy;
          vD = length(cameraPosition - c);
          gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        varying float vSeed;
        varying float vD;
        uniform float uTime;
        uniform float uAmount;
        uniform vec3 uColor;
        float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float n2(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(h2(i), h2(i + vec2(1, 0)), f.x), mix(h2(i + vec2(0, 1)), h2(i + vec2(1, 1)), f.x), f.y); }
        void main() {
          vec2 p = vUv * vec2(3.0, 2.0) + vec2(-uTime * 0.05, -uTime * 0.02) + vSeed * 10.0;
          // Rotated octaves (no grid-aligned blobs).
          mat2 R = mat2(0.8, 0.6, -0.6, 0.8);
          float n = n2(p) * 0.5 + n2(R * p * 2.1 + 3.1) * 0.3 + n2(R * R * p * 4.3 + 7.7) * 0.2;
          // Soft on every side; the base fades out well above where the sheet meets the
          // ground, so no hard line where it cuts the terrain.
          float edge = smoothstep(0.0, 0.35, vUv.x) * smoothstep(1.0, 0.65, vUv.x)
                     * smoothstep(1.0, 0.3, vUv.y) * smoothstep(0.0, 0.35, vUv.y);
          float a = smoothstep(0.3, 0.85, n) * edge * uAmount * smoothstep(25.0, 90.0, vD);
          if (a < 0.003) discard;
          gl_FragColor = vec4(uColor, a * 0.55);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.front = new StormFront({
      uLight: this.devilU.uLight, uAmb: this.devilU.uAmb, uSun: this.devilU.uSun,
      uFogColor: this.devilU.uFogColor, uFogDensity: this.devilU.uFogDensity,
    });
    this.group.add(this.front.group);
    this.sheets = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), sheetMat, SHEETS);
    this.sheets.frustumCulled = false;
    this.sheets.renderOrder = 3;
    this.group.add(this.sheets);
  }

  setMode(m: WeatherMode): void {
    this.mode = m;
    if (m === 'storm' && this.stormPhase !== 'approach' && this.stormPhase !== 'peak') this.startFront();
    if (m === 'calm' || m === 'devils') { if (this.stormPhase !== 'calm') { this.stormPhase = 'fading'; this.stormT = 0; } }
  }

  /** Cycle the weather from the toolbar / B key. */
  cycle(): WeatherMode {
    const order: WeatherMode[] = ['auto', 'calm', 'devils', 'storm'];
    this.setMode(order[(order.indexOf(this.mode) + 1) % order.length]);
    return this.mode;
  }

  /** Light colours for the dust (sun-lit and sky-lit parts), linear. */
  /** Colour of dust raised near the ground, lit as it is now. */
  readonly dustLight = new THREE.Color(0.5, 0.4, 0.3);
  setLighting(sun: THREE.Color, amb: THREE.Color, fog: THREE.Color, fogDensity: number): void {
    (this.devilU.uLight.value as THREE.Color).copy(sun);
    this.dustLight.setRGB(1.12, 0.9, 0.7).multiply(sun.clone().multiplyScalar(0.55).add(amb));
    this.feet.setLight(new THREE.Color(0.92, 0.66, 0.46).multiply(sun.clone().multiplyScalar(0.55).add(amb)));
    // Basaltic sand is darker than the dust.
    // Sunlit grains catch the light: a little brighter than the shaded ground between them.
    this.sand.setLight(new THREE.Color(0.78, 0.58, 0.42).multiply(sun.clone().multiplyScalar(0.9).add(amb)));
    (this.devilU.uAmb.value as THREE.Color).copy(amb);
    (this.devilU.uFogColor.value as THREE.Color).copy(fog);
    this.devilU.uFogDensity.value = fogDensity;
    (this.sheetU.uColor.value as THREE.Color).copy(fog).multiplyScalar(1.05);
  }

  private updateStorm(dt: number): void {
    // Automatic weather: an occasional regional storm every several minutes of driving.
    if (this.mode === 'auto' && this.stormPhase === 'calm') {
      this.stormTimer -= dt;
      if (this.stormTimer <= 0) this.startFront();
    }
    this.stormT += dt;
    if (this.stormPhase === 'approach') {
      // The front rolls in at ~22 m/s; the storm proper begins as its edge reaches the rover.
      this.frontDist -= FRONT_SPEED * dt;
      this.storm = THREE.MathUtils.smoothstep(-this.frontDist, -FRONT_ARRIVE, 150);
      if (this.frontDist < -150) { this.stormPhase = 'peak'; this.stormT = 0; this.storm = 1; }
    } else if (this.stormPhase === 'peak') {
      this.storm = 1;
      if (this.mode === 'auto' && this.stormT > 120 + this.rnd() * 90) { this.stormPhase = 'fading'; this.stormT = 0; }
    } else if (this.stormPhase === 'fading') {
      this.storm = Math.max(0, 1 - this.stormT / 60);
      if (this.storm <= 0) { this.stormPhase = 'calm'; this.stormTimer = 300 + this.rnd() * 300; }
    }
    if (this.mode === 'storm' && this.stormPhase === 'calm') this.startFront();
    const s = this.storm * this.storm * (3 - 2 * this.storm);
    this.tau = 0.62 + s * 3.6;
    // Fallout builds over a few minutes of storm, then is slowly blown off again.
    this.settled = Math.min(1, Math.max(0, this.settled + (s > 0.4 ? s * dt / 90 : -dt / 600)));
    // Wind: light afternoon breeze, gusting; storm winds 15–25 m/s.
    this.gustPh += dt;
    const gust = 1 + 0.35 * Math.sin(this.gustPh * 0.31) + 0.2 * Math.sin(this.gustPh * 1.13 + 2) + 0.12 * Math.sin(this.gustPh * 2.9);
    const speed = (5 + s * 16) * gust;
    // In a storm the wind veers unpredictably (turbulent gusts on several time scales).
    const veer = s * (0.5 * Math.sin(this.gustPh * 0.23 + 1) + 0.3 * Math.sin(this.gustPh * 0.61) + 0.18 * Math.sin(this.gustPh * 1.7 + 4));
    const dir = Math.atan2(this.baseWind.z, this.baseWind.x) + Math.sin(this.gustPh * 0.05) * 0.3 + veer;
    this.wind.set(Math.cos(dir) * speed, 0, Math.sin(dir) * speed);
  }

  /**
   * A storm is born out on the plain, off to one side of where the camera looks (so it
   * can be watched coming), FRONT_START metres away; the wind turns to blow from it.
   */
  private startFront(from = FRONT_START): void {
    this.stormPhase = 'approach';
    this.stormT = 0;
    const side = this.rnd() < 0.5 ? -1 : 1;
    this.frontAng = this.camAng + side * (0.45 + this.rnd() * 0.5);
    this.frontDist = from;
    const ws = Math.hypot(this.baseWind.x, this.baseWind.z) || 3;
    this.baseWind.set(-Math.cos(this.frontAng) * ws, 0, -Math.sin(this.frontAng) * ws);
  }

  /** A front close by, already rolling in (the story's storm); false if the player chose calm weather. */
  summonFront(from: number): boolean {
    if (this.mode === 'calm' || this.stormPhase !== 'calm') return false;
    this.startFront(from);
    return true;
  }

  /** The devil whose flow reaches (x, z) (within ~3 core radii + 30 m), or null. */
  nearestDevil(x: number, z: number): { x: number; z: number; r: number; s: number; spin: number; vx: number; vz: number } | null {
    let best: Devil | null = null, bd = Infinity;
    for (const d of this.devils) {
      const dist = Math.hypot(d.x - x, d.z - z) - d.r * 3;
      if (d.s > 0.05 && dist < 30 && dist < bd) {
        bd = dist;
        best = d;
      }
    }
    return best ? { x: best.x, z: best.z, r: best.r, s: best.s, spin: best.spin, vx: best.vx, vz: best.vz } : null;
  }

  /** Load relief 0..3 from the watchdog: thinner particles, fewer ray-march steps. */
  setRelief(relief: number, budget: number): void {
    this.devilU.uSteps.value = [30, 24, 18, 12][relief];
    this.feet.budget = budget;
    this.sand.budget = budget;
  }

  private spawnDevil(cx: number, cz: number): void {
    // Mostly upwind (they drift toward the rover), 150–1200 m out; now and then close.
    const wl = Math.hypot(this.wind.x, this.wind.z) || 1;
    const up = Math.atan2(-this.wind.z / wl, -this.wind.x / wl);
    const a = up + (this.rnd() - 0.5) * 2.4;
    const d = this.rnd() < 0.25 ? 60 + this.rnd() * 120 : 150 + this.rnd() * 1050;
    const r = 3 + Math.pow(this.rnd(), 2) * 30;
    const drift = 0.5 + this.rnd();
    this.devils.push({
      id: this.devilId++,
      x: cx + Math.cos(a) * d, z: cz + Math.sin(a) * d,
      vx: this.wind.x * drift, vz: this.wind.z * drift,
      r, h: r * (8 + this.rnd() * 14), life: 50 + this.rnd() * 160, age: 0,
      seed: this.rnd(), spin: this.rnd() < 0.5 ? 1 : -1, s: 0, bend: 0.25 + this.rnd() * 0.6,
      course: (this.rnd() - 0.5) * 2.8,
    });
  }

  /**
   * Convection 0..1 (set from the Sun's height): dust devils need ground heated by the
   * Sun - rover counts peak around 11-15 h local time and there are none at night.
   */
  convection = 1;

  update(dt: number, camera: THREE.Camera, rover: THREE.Vector3): void {
    this.time += dt;
    this.updateStorm(dt);
    const devilsOn = this.mode === 'devils' || (this.mode === 'auto' && this.storm < 0.3);
    // Dust devils: steady population while it is calm and convective.
    this.spawnTimer -= dt;
    const want = devilsOn ? Math.round((this.mode === 'devils' ? 7 : 4) * this.convection) : 0;
    if (this.spawnTimer <= 0 && this.devils.length < want) {
      this.spawnDevil(rover.x, rover.z);
      this.spawnTimer = this.mode === 'devils' ? 3 + this.rnd() * 5 : 8 + this.rnd() * 14;
    }
    this.devilNear = 0;
    this.devilDist = Infinity;
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), sc = new THREE.Vector3();
    let n = 0;
    for (let i = this.devils.length - 1; i >= 0; i--) {
      const d = this.devils[i];
      d.age += dt;
      // No heating, no convection: a devil dies down within ~15 s.
      if (this.convection < 0.15) d.life = Math.min(d.life, d.age + 15);
      const fadeIn = Math.min(1, d.age / 12), fadeOut = Math.min(1, (d.life - d.age) / 15);
      d.s = Math.max(0, Math.min(fadeIn, fadeOut)) * (devilsOn ? 1 : Math.max(0, 1 - this.storm * 3));
      // Devils travel roughly with the ambient wind (Perseverance saw 3–10 m/s) but each on
      // its own course, wandering on several time scales: their tracks curve and cross
      // instead of running in parallel (cf. HiRISE images of devil tracks).
      // Near the ground the convective wind keeps veering: the paths meander on several
      // time scales and now and then curl into a loop.
      const wander = d.course + 1.0 * Math.sin(this.time * 0.09 + d.seed * 40) + 0.6 * Math.sin(this.time * 0.29 + d.seed * 71)
        + 0.35 * Math.sin(this.time * 0.83 + d.seed * 13) + 1.6 * Math.max(0, Math.sin(this.time * 0.05 + d.seed * 97) - 0.75) * 4;
      const cw = Math.cos(wander), sw = Math.sin(wander);
      const tx = (this.wind.x * cw - this.wind.z * sw) * 1.3, tz = (this.wind.x * sw + this.wind.z * cw) * 1.3;
      d.vx += (tx - d.vx) * dt * 0.3 + Math.sin(this.time * 0.9 + d.seed * 20) * dt * 1.5;
      d.vz += (tz - d.vz) * dt * 0.3 + Math.cos(this.time * 0.7 + d.seed * 30) * dt * 1.5;
      d.x += d.vx * dt;
      d.z += d.vz * dt;
      // Over a skylight's funnel (~100 m) the inflow along the ground is cut and the devil dies
      // out: drawn there, its flat foot was sliced by the steep slope.
      const cave = (this.terrain.meta as { cave?: { x: number; z: number } }).cave;
      if (cave) d.s *= THREE.MathUtils.smoothstep(Math.hypot(d.x - cave.x, d.z - cave.z), 105 + 2 * d.r, 165 + 3 * d.r);
      const dist = Math.hypot(d.x - rover.x, d.z - rover.z);
      if (d.age > d.life || dist > 4000) {
        this.devils.splice(i, 1);
        continue;
      }
      if (dist < this.devilDist && d.s > 0.2) this.devilDist = dist - d.r * 0.5;
      // Eases in from 4 radii to the core (the arguments were swapped before: it switched on at once).
      this.devilNear = Math.max(this.devilNear, d.s * (1 - THREE.MathUtils.smoothstep(dist, d.r * 0.5, d.r * 4)));
      if (n < MAX_DEVILS) {
        const y = this.terrain.height(d.x, d.z);
        // The relief underneath: at once for a devil new in this slot, then one slot a frame.
        if (this.patchOf[n] !== d.id || this.patchNext === n) this.takePatch(n, d);
        const lift = this.patchY[n] - y;
        this.devilPatch.setXYZW(n, this.patchX[n], this.patchZ[n], Math.max(0.5, 1 - this.patchLow[n] - lift), lift);
        m4.compose(p.set(d.x, y, d.z), q, sc.set(d.r * 3.6, d.h, d.r * 3.6));
        this.devilMesh.setMatrixAt(n, m4);
        this.devilParams.setXYZW(n, d.s, d.seed, d.spin, d.bend);
        n++;
      }
    }
    this.patchNext = n ? (this.patchNext + 1) % n : 0;
    this.devilPatch.needsUpdate = true;
    this.devilMesh.count = n;
    this.devilMesh.instanceMatrix.needsUpdate = true;
    this.devilParams.needsUpdate = true;
    this.feet.update(dt, this.devils, camera.position);
    this.devilU.uTime.value = this.time;
    const wl = Math.hypot(this.wind.x, this.wind.z) || 1;
    (this.devilU.uWindDir.value as THREE.Vector2).set(this.wind.x / wl, this.wind.z / wl);

    // Blowing dust around the camera: wraps in an 80 m box.
    const cam = camera.position;
    const fwd = camera.getWorldDirection(p);
    this.camAng = Math.atan2(fwd.z, fwd.x);
    // The front: fades in far out, fades as it passes over (inside, the storm haze takes over).
    const approaching = this.stormPhase === 'approach';
    const wallAmt = approaching ? (1 - THREE.MathUtils.smoothstep(this.frontDist, FRONT_START - 600, FRONT_START)) * THREE.MathUtils.smoothstep(this.frontDist, -100, 250) * Math.min(1, this.stormT / 15) : 0;
    this.front.update(dt, cam, (x, z) => this.terrain.height(x, z), Math.max(this.frontDist, 1), this.frontAng, wallAmt, this.rnd);
    // Inside the front zone (its leading 350 m and the first ~40 s of the storm) lightning
    // strikes the ground around the rover - now and then the rover itself.
    const inFront = (approaching && Math.abs(this.frontDist) < 350) || (this.stormPhase === 'peak' && this.stormT < 40);
    if (inFront) {
      this.strikeTimer -= dt;
      if (this.strikeTimer <= 0) {
        this.strikeTimer = 3 + this.rnd() * 9;
        // Distance: mostly tens to hundreds of metres; ~1 in 6 close enough to hit the rover.
        const d = this.rnd() < 0.17 ? this.rnd() * 10 : 15 + Math.pow(this.rnd(), 1.5) * 260;
        const a = this.rnd() * Math.PI * 2;
        const x = rover.x + Math.cos(a) * d, z = rover.z + Math.sin(a) * d;
        this.front.strike(x, z, this.terrain.height(x, z), cam, this.rnd);
        this.onStrike?.(x, z, d);
      }
    } else this.strikeTimer = 2 + this.rnd() * 4;
    const amt = Math.min(1, 0.06 + this.storm * 1.1 + this.devilNear * 0.8);
    this.blowU.uAmount.value = amt;
    (this.blowU.uWind.value as THREE.Vector3).copy(this.wind);
    const nb = this.blowSeed.length;
    const B = 80;
    for (let i = 0; i < nb; i++) {
      const k = i * 3, s = this.blowSeed[i];
      const sp = 0.6 + 0.8 * s;
      // Turbulent swirl, much stronger in a storm: grains do not all fly the same way.
      const sw = 0.6 + this.storm * 4;
      this.blowPos[k] += this.wind.x * sp * dt + (Math.sin(this.time * 3 + i) + Math.sin(this.time * 0.8 + i * 0.37)) * dt * sw;
      this.blowPos[k + 2] += this.wind.z * sp * dt + (Math.cos(this.time * 2.7 + i) + Math.cos(this.time * 0.9 + i * 0.53)) * dt * sw;
      this.blowPos[k + 1] += Math.sin(this.time * 1.9 + i * 1.3) * dt * 0.4;
      let x = this.blowPos[k] - cam.x, z = this.blowPos[k + 2] - cam.z;
      if (x > B / 2) x -= B; else if (x < -B / 2) x += B;
      if (z > B / 2) z -= B; else if (z < -B / 2) z += B;
      this.blowPos[k] = cam.x + x;
      this.blowPos[k + 2] = cam.z + z;
    }
    if (amt > 0.01) {
      for (let i = 0; i < nb; i++) {
        const k = i * 3;
        const gy = this.terrain.height(this.blowPos[k], this.blowPos[k + 2]);
        m4.makeTranslation(this.blowPos[k], gy + 0.05 + this.blowPos[k + 1] * (0.3 + this.storm), this.blowPos[k + 2]);
        this.blow.setMatrixAt(i, m4);
      }
      this.blow.count = nb;
      this.blow.instanceMatrix.needsUpdate = true;
    } else this.blow.count = 0;

    // Storm sheets: drift with the wind, respawn upwind of the camera.
    this.sheetU.uTime.value = this.time;
    this.sheetU.uAmount.value = this.storm;
    if (this.storm > 0.01) {
      const wl = Math.hypot(this.wind.x, this.wind.z) || 1;
      for (let i = 0; i < SHEETS; i++) {
        const k = i * 3;
        this.sheetPos[k] += this.wind.x * dt;
        this.sheetPos[k + 2] += this.wind.z * dt;
        const dx = this.sheetPos[k] - cam.x, dz = this.sheetPos[k + 2] - cam.z;
        if (Math.hypot(dx, dz) > 650) {
          const a = this.rnd() * 1.6 - 0.8;
          const ux = -this.wind.x / wl, uz = -this.wind.z / wl;
          const d = 300 + this.rnd() * 300;
          this.sheetPos[k] = cam.x + (ux * Math.cos(a) - uz * Math.sin(a)) * d;
          this.sheetPos[k + 2] = cam.z + (ux * Math.sin(a) + uz * Math.cos(a)) * d;
        }
        const w = 120 + (i % 5) * 60, h = 40 + (i % 3) * 35;
        const gy = this.terrain.height(this.sheetPos[k], this.sheetPos[k + 2]) - 2;
        m4.compose(p.set(this.sheetPos[k], gy, this.sheetPos[k + 2]), q, sc.set(w, h, 1));
        this.sheets.setMatrixAt(i, m4);
      }
      this.sheets.count = SHEETS;
      this.sheets.instanceMatrix.needsUpdate = true;
    } else this.sheets.count = 0;
  }

  private patchX = new Float64Array(MAX_DEVILS);
  private patchZ = new Float64Array(MAX_DEVILS);
  private patchY = new Float64Array(MAX_DEVILS);
  private patchLow = new Float64Array(MAX_DEVILS);

  /** Sample the ground under devil d into slot k (heights above the ground at its centre). */
  private takePatch(k: number, d: Devil): void {
    const out = this.devilGround.image.data as unknown as Float32Array, R = d.r * 3.6, y0 = this.terrain.height(d.x, d.z);
    let low = 0;
    for (let j = 0, o = k * PATCH * PATCH; j < PATCH; j++) {
      for (let i = 0; i < PATCH; i++, o++) {
        const h = this.terrain.height(d.x + ((i / (PATCH - 1)) * 2 - 1) * R, d.z + ((j / (PATCH - 1)) * 2 - 1) * R) - y0;
        out[o] = h;
        if (h < low) low = h;
      }
    }
    this.patchOf[k] = d.id;
    this.patchX[k] = d.x;
    this.patchZ[k] = d.z;
    this.patchY[k] = y0;
    this.patchLow[k] = low;
    this.devilGround.needsUpdate = true;
  }

  /** Devil positions for the minimap. */
  devilList(): { x: number; z: number; r: number; s: number }[] {
    return this.devils.map((d) => ({ x: d.x, z: d.z, r: d.r, s: d.s }));
  }
}
