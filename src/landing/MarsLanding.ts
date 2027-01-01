import * as THREE from 'three';
import type { TerrainData } from '../terrain/TerrainData';
import { mulberry32 } from '../terrain/mulberry32';
import { t } from '../i18n';
import { buildPerseveranceGlb } from '../rover/models/nasa';
import { canopyTexture } from './canopy';

/**
 * Watching Perseverance land in Jezero crater (18 February 2021), the last ~3 minutes of
 * entry, descent and landing, from parachute deployment to touchdown and the descent
 * stage's flyaway. Times are seconds from parachute deploy (E+~240 s, ~11 km up, Mach 1.7).
 *
 * As flown (NASA/JPL EDL timeline and the descent-stage camera videos):
 * - 21.5 m disk-gap-band parachute (its gores coded "Dare mighty things"); heat shield
 *   released ~20 s later (~9.6 km), falling away below;
 * - Terrain-Relative Navigation finds the position from the down-look camera (~4.2 km);
 * - backshell and parachute separate (~2.1 km, ~100 m/s); powered descent with eight
 *   throttled engines, a divert of several hundred metres to the safe spot TRN chose;
 * - sky crane at ~21 m: the rover lowered on three nylon bridles (7.6 m), wheels down at
 *   ~0.75 m/s, "Touchdown confirmed"; the bridles cut, the descent stage flies away to
 *   crash at a safe distance.
 * The JPL commentary lines are the real callouts (shown as text: the spacecraft's radio
 * reached Earth ~11 min later and carried no voice).
 */

const T_HS = 20, T_TRN = 100, T_BS = 135, T_PD = 137, T_SKY = 175, T_TD = 188, T_END = 205;
const BRIDLE = 7.6, COIL = 8.1;
// Height of the rover above the site (m): pchip through the published states.
const H_PTS: [number, number][] = [
  [0, 11000], [T_HS, 9600], [60, 6900], [T_TRN, 4200], [T_BS, 2100], [150, 1150], [162, 420], [170, 110], [T_SKY, 28.6], [T_SKY + 4, 25], [T_TD, 0], [T_END, 0],
];
const pchip = (() => {
  const x = H_PTS.map((p) => p[0]), y = H_PTS.map((p) => p[1]), n = x.length;
  const d: number[] = [], m: number[] = new Array(n).fill(0);
  for (let i = 0; i < n - 1; i++) d.push((y[i + 1] - y[i]) / (x[i + 1] - x[i]));
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (3 * (x[i + 1] - x[i - 1])) / ((2 * x[i + 1] - x[i] - x[i - 1]) / d[i - 1] + (x[i + 1] + x[i] - 2 * x[i - 1]) / d[i]);
  return (tt: number) => {
    const q = Math.min(Math.max(tt, x[0]), x[n - 1]);
    let i = 0;
    while (i < n - 2 && q > x[i + 1]) i++;
    const h = x[i + 1] - x[i], s = (q - x[i]) / h;
    return (2 * s ** 3 - 3 * s ** 2 + 1) * y[i] + (s ** 3 - 2 * s ** 2 + s) * h * m[i] + (-2 * s ** 3 + 3 * s ** 2) * y[i + 1] + (s ** 3 - s ** 2) * h * m[i + 1];
  };
})();

/** Ground offset from the site (m): drifting in from the north-east under the chute, then the divert. */
function offset(tt: number, out: THREE.Vector3): THREE.Vector3 {
  const k = Math.max(0, 1 - tt / T_BS);
  // Under the chute: ~70 m/s horizontal at deploy, falling off; the wind adds a drift.
  out.set(2600 * k * k + 180, 0, -1900 * k * k - 520);
  if (tt > T_BS) {
    const s = THREE.MathUtils.smoothstep(tt, T_BS, T_SKY - 2);
    out.lerp(new THREE.Vector3(0, 0, 0), s);
  }
  return out;
}

export class MarsLanding {
  t = -3;
  done = false;
  view: 'down' | 'up' | 'outside' = 'outside';
  private site: THREE.Vector3;
  private group = new THREE.Group();
  private stage = new THREE.Group();
  private rover: THREE.Object3D;
  private backshell = new THREE.Group();
  private chute = new THREE.Group();
  private heatShield: THREE.Mesh;
  private bridles: THREE.LineSegments;
  private umbilical: THREE.Mesh;
  private plumes: THREE.Sprite[] = [];
  private dust = new THREE.Group();
  private dustU = { uTime: { value: 0 }, uAmt: { value: 0 }, uPx: { value: 400 }, uCol: { value: new THREE.Color(0.43, 0.285, 0.175) } };
  /** The sand combed by the jets so far, 0..1: the ground's own mark grows with it. */
  private combed = 0;
  onJet?: (k: number) => void;
  private overlay: HTMLDivElement;
  private tele: HTMLDivElement;
  private caption: HTMLDivElement;
  private said = new Set<number>();
  private hsPos = new THREE.Vector3();
  private hsVel = new THREE.Vector3();
  private bsPos = new THREE.Vector3();
  private bsVel = new THREE.Vector3();
  private stageFly = new THREE.Vector3();
  private shotT = 0;
  private shotCam = new THREE.Vector3();
  private shakeT = 0;
  private ride = 1;
  private sound: { ctx: AudioContext; wind: GainNode; eng: GainNode; src: AudioBufferSourceNode[] } | null = null;
  onDone?: () => void;
  /** What the view is about (the terrain is built round it). */
  get focus(): THREE.Vector3 {
    return this.rover.position;
  }

  constructor(private terrain: TerrainData, roverModel: THREE.Object3D, private scene: THREE.Scene, site: THREE.Vector3) {
    this.site = site.clone();
    // The chassis origin rides above the wheels' contact: keep that height at touchdown.
    this.ride = roverModel.position.y - site.y;
    this.rover = buildPerseveranceGlb(true)?.root ?? roverModel.clone(true);
    this.rover.visible = true;
    this.group.add(this.rover);
    // Descent stage: a frame over the rover with three propellant tanks, four engine
    // clusters of two at the corners, angled outward (the plumes clear the rover).
    const metal = new THREE.MeshStandardMaterial({ color: 0x9a9690, metalness: 0.6, roughness: 0.45 });
    const gold = new THREE.MeshStandardMaterial({ color: 0xc8a04a, metalness: 0.8, roughness: 0.35 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x2a2826, metalness: 0.3, roughness: 0.6 });
    const c = document.createElement('canvas');
    c.width = 32;
    c.height = 64;
    const g = c.getContext('2d')!;
    const grd = g.createLinearGradient(0, 0, 0, 64);
    grd.addColorStop(0, 'rgba(255,240,220,0.9)');
    grd.addColorStop(1, 'rgba(255,200,150,0)');
    g.fillStyle = grd;
    g.beginPath();
    g.ellipse(16, 20, 9, 44, 0, 0, Math.PI * 2);
    g.fill();
    const plumeTex = new THREE.CanvasTexture(c);
    // An open truss of tubes round the tanks (the flight article's photographs, KSC 2020).
    const black = new THREE.MeshStandardMaterial({ color: 0x1b1b1d, metalness: 0.35, roughness: 0.5 });
    const foil = new THREE.MeshStandardMaterial({ color: 0xb9b4a8, metalness: 0.7, roughness: 0.38 });
    const Y = new THREE.Vector3(0, 1, 0);
    const beam = (a: number[], b: number[], r: number, m: THREE.Material) => {
      const A = new THREE.Vector3(...a), d = new THREE.Vector3(...b).sub(A), o = new THREE.Mesh(new THREE.CylinderGeometry(r, r, d.length(), 10), m);
      o.position.copy(A).addScaledVector(d, 0.5);
      o.quaternion.setFromUnitVectors(Y, d.normalize());
      this.stage.add(o);
    };
    const ring = [[1.3, 0.7], [0.75, 1.35], [-0.75, 1.35], [-1.3, 0.7], [-1.3, -0.7], [-0.75, -1.35], [0.75, -1.35], [1.3, -0.7]];
    ring.forEach(([x, z], k) => {
      const [u, w] = ring[(k + 1) % 8];
      beam([x, -0.12, z], [u, -0.12, w], 0.045, metal);
      beam([x * 0.86, 0.3, z * 0.86], [u * 0.86, 0.3, w * 0.86], 0.035, metal);
      beam([x, -0.12, z], [u * 0.86, 0.3, w * 0.86], 0.022, black);
      beam([x, -0.12, z], [x * 0.86, 0.3, z * 0.86], 0.03, metal);
      beam([x * 0.86, 0.3, z * 0.86], [x * 0.28, 0.36, z * 0.28], 0.028, metal);
    });
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.36, 0.34, 24), foil);
    hub.position.y = 0.02;
    this.stage.add(hub);
    // Avionics boxes and the landing radar's dishes looking down.
    for (const [x, y, z, a, b, d, m] of [[0.95, 0.14, -0.35, 0.34, 0.26, 0.5, foil], [-0.98, 0.14, -0.3, 0.3, 0.24, 0.42, black], [0, 0.5, 0.95, 0.5, 0.18, 0.3, foil]] as [number, number, number, number, number, number, THREE.Material][]) {
      const o = new THREE.Mesh(new THREE.BoxGeometry(a, b, d), m);
      o.position.set(x, y, z);
      this.stage.add(o);
    }
    for (let k = 0; k < 5; k++) {
      const o = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.05, 20), foil);
      o.position.set(-0.55 + k * 0.27, -0.24 - 0.03 * (k % 2), -1.42);
      o.rotation.x = 0.25 * ((k % 3) - 1);
      this.stage.add(o);
    }
    for (const [x, z] of [[0.68, 0.45], [-0.68, 0.45], [0, -0.78]] as const) {
      const tank = new THREE.Mesh(new THREE.SphereGeometry(0.46, 28, 18), gold);
      tank.position.set(x, 0.28, z);
      this.stage.add(tank);
      const band = new THREE.Mesh(new THREE.TorusGeometry(0.465, 0.014, 6, 36), black);
      band.position.copy(tank.position);
      band.rotation.x = Math.PI / 2;
      this.stage.add(band);
    }
    for (const sx of [1, -1]) {
      const he = new THREE.Mesh(new THREE.SphereGeometry(0.2, 18, 12), black);
      he.position.set(sx * 0.62, 0.42, -0.42);
      this.stage.add(he);
    }
    for (const [x, z] of [[1.35, 1.45], [-1.35, 1.45], [1.35, -1.45], [-1.35, -1.45]] as const) {
      beam([x * 0.72, 0.1, z * 0.78], [x, -0.1, z], 0.06, metal);
      beam([x, -0.1, z - 0.3], [x, -0.1, z + 0.3], 0.05, black);
      for (const o of [-0.22, 0.22]) {
        const noz = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.17, 0.42, 14, 1, true), dark);
        noz.material.side = THREE.DoubleSide;
        noz.position.set(x + (x > 0 ? 0.05 : -0.05), -0.35, z + o);
        noz.rotation.z = (x > 0 ? 1 : -1) * 0.38;
        this.stage.add(noz);
        const pl = new THREE.Sprite(new THREE.SpriteMaterial({ map: plumeTex, color: 0xfff0dd, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
        pl.position.set(x * 1.12, -0.85, z + o);
        pl.scale.set(0.35, 1.0, 1);
        this.stage.add(pl);
        this.plumes.push(pl);
      }
    }
    this.group.add(this.stage);
    // Backshell (white cone, 4.5 m across) with the heat shield under it; the parachute.
    const shell = new THREE.Mesh(new THREE.ConeGeometry(2.25, 2.4, 40, 1, true), new THREE.MeshStandardMaterial({ color: 0xe8e5de, roughness: 0.7, side: THREE.DoubleSide }));
    shell.position.y = 1.4;
    this.backshell.add(shell);
    this.heatShield = new THREE.Mesh(new THREE.SphereGeometry(2.25, 40, 10, 0, Math.PI * 2, Math.PI * 0.62, Math.PI * 0.38), new THREE.MeshStandardMaterial({ color: 0x3a2618, roughness: 0.9, side: THREE.DoubleSide }));
    this.heatShield.scale.y = 0.45;
    this.scene.add(this.heatShield);
    const canopy = new THREE.Mesh(new THREE.SphereGeometry(10.75, 80, 16, 0, Math.PI * 2, 0, Math.PI * 0.42), new THREE.MeshStandardMaterial({ map: canopyTexture(), roughness: 0.9, alphaTest: 0.5, side: THREE.DoubleSide }));
    canopy.scale.y = 0.55;
    canopy.position.y = 38;
    this.chute.add(canopy);
    const lp: number[] = [];
    for (let k = 0; k < 40; k++) {
      const a = (k / 40) * Math.PI * 2;
      lp.push(0, 2.6, 0, Math.cos(a) * 10.4, 38 + 2.6, Math.sin(a) * 10.4);
    }
    const lines = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(lp, 3)), new THREE.LineBasicMaterial({ color: 0xcfc8bb, transparent: true, opacity: 0.55 }));
    this.chute.add(lines);
    this.backshell.add(this.chute);
    this.scene.add(this.backshell);
    // Three bridles from the descent stage to the rover.
    this.bridles = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(18), 3)), new THREE.LineBasicMaterial({ color: 0xe0dcd2 }));
    this.bridles.frustumCulled = false;
    // And the umbilical: a loosely coiled white cable beside them (COIL m long, squeezed until it is paid out).
    const coil = new THREE.CatmullRomCurve3(Array.from({ length: 241 }, (_, i) => {
      const k = i / 240, a = k * Math.PI * 2 * 22, r = 0.045 + 0.02 * Math.sin(k * 23) * Math.sin(k * Math.PI), sag = 0.22 * Math.sin(k * Math.PI);
      return new THREE.Vector3(Math.cos(a) * r + sag, k * COIL, Math.sin(a) * r + sag * 0.5);
    }));
    this.umbilical = new THREE.Mesh(new THREE.TubeGeometry(coil, 900, 0.011, 5), new THREE.MeshStandardMaterial({ color: 0xded8ca, roughness: 0.8 }));
    this.umbilical.frustumCulled = false;
    this.scene.add(this.umbilical);
    this.scene.add(this.bridles);
    this.scene.add(this.group);
    this.buildDust();
    this.startSound();

    this.overlay = document.createElement('div');
    this.overlay.className = 'landing-ui';
    this.overlay.style.cssText = 'position:fixed;inset:0;z-index:40;pointer-events:none;font:600 15px/1.35 ui-monospace,Consolas,monospace;color:#ffd9b0';
    this.tele = document.createElement('div');
    this.tele.style.cssText = 'position:absolute;right:24px;bottom:24px;background:rgba(14,8,4,0.8);padding:10px 14px;border-radius:8px;border:1px solid #4a3020;min-width:240px';
    this.caption = document.createElement('div');
    this.caption.style.cssText = 'position:absolute;left:50%;bottom:16%;transform:translateX(-50%);max-width:70%;text-align:center;background:rgba(0,0,0,0.62);padding:8px 14px;border-radius:8px;color:#fff;font:500 16px/1.4 system-ui,sans-serif;opacity:0;transition:opacity .3s';
    const hint = document.createElement('div');
    hint.style.cssText = 'position:absolute;left:24px;bottom:24px;background:rgba(0,0,0,0.55);padding:6px 10px;border-radius:8px;color:#ddd;font:500 13px system-ui,sans-serif;pointer-events:auto';
    hint.textContent = t('mlandHint');
    const btn = (label: string, fn: () => void) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.style.cssText = 'margin-left:10px;padding:4px 10px;border-radius:6px;border:1px solid #655;background:#28201c;color:#eee;font:600 13px system-ui;cursor:pointer';
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        fn();
      });
      hint.appendChild(b);
    };
    btn(t('mlandViewBtn'), () => this.toggleView());
    btn(t('landSkipBtn'), () => this.skip());
    this.overlay.append(this.tele, this.caption, hint);
    document.body.appendChild(this.overlay);
    this.say(t('mlandStart'), 7);
  }

  /**
   * Dust under the engines, after the descent stage's own film (PIA24431, PIA24546): no cloud at
   * first but thin sheets that race out along the ground from under the two pairs of engines,
   * combed into bent streaks; where the two flows meet the dust is thrown up. Further out the
   * air brakes the sheets and they roll up into billows that drift off.
   */
  private buildDust(): void {
    const HASH = /* glsl */ `
      uint hu(uvec3 v) { v = v * 1664525u + 1013904223u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> 16u; v.x += v.y * v.z; v.y += v.z * v.x; return v.z + v.x * v.y; }
      float hh(ivec3 i) { return float(hu(uvec3(i + 65536)) >> 8u) * (1.0 / 16777216.0); }
      float hn(vec3 p) { ivec3 i = ivec3(floor(p)); vec3 f = fract(p); f = f * f * (3.0 - 2.0 * f);
        vec4 a = vec4(hh(i), hh(i + ivec3(1,0,0)), hh(i + ivec3(0,1,0)), hh(i + ivec3(1,1,0)));
        vec4 b = vec4(hh(i + ivec3(0,0,1)), hh(i + ivec3(1,0,1)), hh(i + ivec3(0,1,1)), hh(i + ivec3(1,1,1)));
        vec4 c = mix(a, b, f.z); return mix(mix(c.x, c.y, f.x), mix(c.z, c.w, f.x), f.y); }`;
    // The sheets lie on the ground itself.
    const g = new THREE.RingGeometry(0.2, 62, 96, 40);
    g.rotateX(-Math.PI / 2);
    const p = g.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      // (Rings closer together towards the middle.)
      const r = Math.hypot(p.getX(i), p.getZ(i)), k = (r / 62) ** 0.7;
      p.setXYZ(i, p.getX(i) * k, 0, p.getZ(i) * k);
      p.setY(i, this.terrain.height(this.site.x + p.getX(i), this.site.z + p.getZ(i)) - this.site.y + 0.16 + 0.012 * r);
    }
    const mat = new THREE.ShaderMaterial({
      uniforms: this.dustU,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      vertexShader: 'varying vec3 vL; void main(){ vL = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: /* glsl */ `
        varying vec3 vL; uniform float uTime, uAmt; uniform vec3 uCol;
        ${HASH}
        float sheet(vec2 d, float seed) {
          float l = length(d);
          vec2 u = d / max(l, 1e-3);
          // The streaks bend and waver as the engines are throttled.
          float bend = (hn(vec3(d * 0.16, uTime * 0.35 + seed)) - 0.5) * 0.5;
          u = vec2(u.x - u.y * bend, u.y + u.x * bend);
          float px = fwidth(l) / max(l, 0.3);
          float a = hn(vec3(u * 9.0 + seed, l * 0.16 - uTime * 2.6));
          float b = hn(vec3(u * 24.0 + seed, l * 0.3 - uTime * 4.4));
          float c = hn(vec3(u * 60.0 + seed, l * 0.5 - uTime * 6.0));
          float s = a * 0.45 + mix(b, 0.5, smoothstep(0.02, 0.05, px)) * 0.35 + mix(c, 0.5, smoothstep(0.008, 0.02, px)) * 0.2;
          float gust = 0.6 + 0.8 * hn(vec3(u * 1.6 + seed, l * 0.07 - uTime * 0.9));
          return smoothstep(0.32, 0.95, s) * gust * smoothstep(0.5, 3.0, l) * exp(-l / (7.0 + 15.0 * uAmt));
        }
        void main() {
          vec2 q = vL.xz, c = vec2(3.1, 1.3);
          float side = dot(q, c) / 3.36;
          float m = smoothstep(-0.7, 0.7, side + (hn(vec3(q * 0.5, uTime * 0.8)) - 0.5) * 1.6);
          float d = mix(sheet(q + c, 3.0), sheet(q - c, 11.0), m);
          // Where the flows meet the dust stands up as a ragged wall.
          float wall = exp(-side * side * 1.6) * smoothstep(0.35, 0.8, hn(vec3(q * 0.7, uTime * 2.2))) * exp(-length(q) / 14.0);
          float dens = (1.0 - exp(-(d * 1.35 + wall * 0.35 + 0.12 * exp(-length(q) / 16.0)) * uAmt)) * 0.8 * (1.0 - smoothstep(44.0, 61.0, length(q)));
          gl_FragColor = vec4(uCol, dens);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    const disc = new THREE.Mesh(g, mat);
    disc.renderOrder = 3;
    // Billows: soft puffs, each on its own way out and up.
    const N = 260, seed = new Float32Array(N * 4), b = new THREE.BufferGeometry(), rnd = mulberry32(218);
    for (let i = 0; i < N * 4; i++) seed[i] = rnd();
    b.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3));
    b.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));
    const puffs = new THREE.Points(b, new THREE.ShaderMaterial({
      uniforms: this.dustU,
      transparent: true,
      depthWrite: false,
      vertexShader: /* glsl */ `
        attribute vec4 aSeed; uniform float uTime, uAmt, uPx; varying float vA; varying vec2 vS;
        void main() {
          float life = 5.0 + 5.0 * aSeed.y, k = fract(uTime / life + aSeed.x), a = aSeed.z * 6.2831853;
          float born = floor(uTime / life + aSeed.x);
          a += born * 2.4;
          // Thrown out fast, braked by the air, then carried by the wind.
          float r = 4.0 + 34.0 * (1.0 - exp(-k * 2.2)) * (0.55 + 0.6 * aSeed.w);
          vec3 p = vec3(cos(a) * r, 0.4 + (0.6 + 6.5 * aSeed.w * aSeed.y) * k * k + 1.2 * k, sin(a) * r) + vec3(5.0, 0.0, 2.0) * k * k;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          float size = (1.6 + 7.5 * k) * (0.6 + 0.8 * aSeed.w);
          vA = uAmt * smoothstep(0.0, 0.12, k) * (1.0 - k) * (1.0 - k) * 0.34 * smoothstep(1.0, 9.0, -mv.z);
          vS = aSeed.xy * 37.0;
          gl_Position = projectionMatrix * mv;
          gl_PointSize = min(size * uPx * projectionMatrix[1][1] / max(-mv.z, 0.5), 900.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uCol; uniform float uTime; varying float vA; varying vec2 vS;
        ${HASH}
        void main() {
          vec2 q = gl_PointCoord * 2.0 - 1.0;
          float n = hn(vec3(q * 1.7 + vS, uTime * 0.25)) * 0.65 + hn(vec3(q * 4.1 + vS, uTime * 0.4)) * 0.35;
          float a = vA * smoothstep(1.0, 0.1, length(q) + (n - 0.5) * 0.9);
          if (a < 0.003) discard;
          gl_FragColor = vec4(uCol * (0.9 + 0.25 * n - 0.12 * q.y), a);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    }));
    puffs.frustumCulled = false;
    puffs.renderOrder = 4;
    this.dust.add(disc, puffs);
    this.dust.position.copy(this.site);
    this.dust.visible = false;
    this.scene.add(this.dust);
  }

  private startSound(): void {
    try {
      const ctx = new AudioContext();
      const mk = (len: number, k: number) => {
        const buf = ctx.createBuffer(1, ctx.sampleRate * len, ctx.sampleRate);
        const d = buf.getChannelData(0);
        let b = 0;
        for (let i = 0; i < d.length; i++) {
          b = (1 - k) * b + k * (Math.random() * 2 - 1);
          d[i] = b * (1 / Math.sqrt(k)) * 0.5;
        }
        const s = ctx.createBufferSource();
        s.buffer = buf;
        s.loop = true;
        return s;
      };
      const w = mk(3, 0.02), e = mk(2, 0.08);
      const wg = ctx.createGain(), eg = ctx.createGain();
      wg.gain.value = 0;
      eg.gain.value = 0;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 420;
      w.connect(wg).connect(ctx.destination);
      e.connect(lp).connect(eg).connect(ctx.destination);
      w.start();
      e.start();
      this.sound = { ctx, wind: wg, eng: eg, src: [w, e] };
    } catch {
      this.sound = null;
    }
  }

  private capTimer = 0;
  private say(text: string, secs = 5): void {
    this.caption.textContent = text;
    this.caption.style.opacity = '1';
    this.capTimer = secs;
  }

  toggleView(): void {
    this.view = this.view === 'outside' ? 'down' : this.view === 'down' ? 'up' : 'outside';
    this.shotT = 0;
  }

  skip(): void {
    if (this.t < T_BS - 8) this.t = T_BS - 8;
    else if (this.t < T_SKY - 6) this.t = T_SKY - 6;
    else this.finish();
  }

  /** Rover position (world) at tt. */
  private roverAt(tt: number, out = new THREE.Vector3()): THREE.Vector3 {
    offset(tt, out).add(this.site);
    out.y = this.site.y + this.ride + pchip(tt);
    return out;
  }

  update(dt: number): void {
    if (this.done) return;
    this.t += dt;
    const tt = Math.max(this.t, 0);
    const rp = this.roverAt(tt);
    // Sky crane: the stage stops at ~21 m above the rover's landing point and lowers it.
    const lower = THREE.MathUtils.clamp((tt - T_SKY) / 6, 0, 1);
    const cable = BRIDLE * lower;
    const sway = tt > T_SKY ? Math.sin(tt * 1.3) * 0.05 : 0;
    this.rover.position.copy(rp);
    this.rover.rotation.set(sway, -0.6, sway * 0.6);
    // Under the chute the whole stack swings (pendulum ~6 s), coning.
    const swing = tt < T_BS ? 0.08 * Math.sin(tt * 1.05) : 0;
    const stageY = rp.y + 1.6 + cable;
    let sp = new THREE.Vector3(rp.x, stageY, rp.z);
    // After touchdown: the bridles are cut and the stage flies off to crash ~650 m away.
    if (tt > T_TD + 1) {
      const f = tt - T_TD - 1;
      this.stageFly.set(f * f * 6, f * 7 + f * f * 1.2, -f * f * 4);
      sp = sp.add(this.stageFly);
    }
    this.stage.position.copy(sp);
    this.stage.rotation.set(swing, -0.6, swing * 0.7 + (tt > T_TD + 1 ? -0.5 * Math.min(1, (tt - T_TD - 1) / 2) : 0));
    this.stage.visible = tt < T_TD + 14;
    // Backshell and chute until separation, then they drift away on the chute.
    if (tt < T_BS) {
      this.bsPos.set(rp.x, rp.y + 2.6, rp.z);
      this.bsVel.set(0, (pchip(tt + 0.5) - pchip(tt - 0.5)), 0);
    } else {
      this.bsVel.y += (-14 - this.bsVel.y) * Math.min(1, dt * 0.3);
      this.bsVel.x = 8;
      this.bsPos.addScaledVector(this.bsVel, dt);
      const gy = this.terrain.height(this.bsPos.x, this.bsPos.z) + 1;
      if (this.bsPos.y < gy) this.bsPos.y = gy;
    }
    this.backshell.position.copy(this.bsPos);
    this.backshell.rotation.set(swing, 0, swing);
    // Heat shield: attached until T_HS, then it falls away (ballistic, faster than the chute).
    if (tt < T_HS) {
      this.hsPos.set(rp.x, rp.y + 0.1, rp.z);
      this.hsVel.set(0, pchip(tt + 0.5) - pchip(tt - 0.5), 0);
    } else {
      this.hsVel.y = Math.max(this.hsVel.y - 3.71 * dt * 0.6, -120);
      this.hsPos.addScaledVector(this.hsVel, dt);
    }
    this.heatShield.position.copy(this.hsPos);
    this.heatShield.visible = this.hsPos.y > this.terrain.height(this.hsPos.x, this.hsPos.z) + 0.5;
    // Bridles.
    const bp = this.bridles.geometry.getAttribute('position') as THREE.BufferAttribute;
    const on = tt > T_SKY - 0.5 && tt < T_TD + 1;
    for (let k = 0; k < 3; k++) {
      const a = (k / 3) * Math.PI * 2;
      bp.setXYZ(k * 2, sp.x + Math.cos(a) * 0.9, sp.y - 0.2, sp.z + Math.sin(a) * 0.9);
      bp.setXYZ(k * 2 + 1, rp.x + Math.cos(a) * 0.7, rp.y + 1.0, rp.z + Math.sin(a) * 0.7);
    }
    bp.needsUpdate = true;
    this.bridles.visible = on;
    this.umbilical.visible = on;
    this.umbilical.position.set(rp.x - 0.35, rp.y + 0.9, rp.z + 0.3);
    this.umbilical.scale.y = Math.max(0.05, (sp.y - 0.2 - rp.y - 0.9) / COIL);
    // Engines: on from powered descent to the flyaway.
    const firing = tt > T_PD && tt < T_TD + 8;
    const thr = !firing ? 0 : tt < T_SKY - 4 ? 0.85 : tt < T_TD ? 0.45 : 1;
    for (const p of this.plumes) (p.material as THREE.SpriteMaterial).opacity = this.view === 'down' ? 0 : thr * (0.3 + 0.1 * Math.random());
    // Dust under the engines (sky crane: ~21 m up).
    // (Once raised it settles slowly.)
    const amt = Math.max(firing ? THREE.MathUtils.clamp(1 - (sp.y - this.site.y - 15) / 25, 0, 1) : 0, this.dustU.uAmt.value - dt * 0.09);
    this.dustU.uAmt.value = amt;
    this.dustU.uTime.value += dt;
    this.dustU.uPx.value = window.innerHeight * Math.min(window.devicePixelRatio, 2) * 0.5;
    this.dust.visible = amt > 0.01;
    if (firing && amt > 0.3 && tt < T_TD + 3 && this.combed < 1) this.onJet?.((this.combed = Math.min(1, this.combed + (dt * amt) / 9)));
    // Sound: the wind on the chute (thin air: a muffled rush), then the engines.
    if (this.sound) {
      const wv = tt < T_BS ? 0.06 : 0.01;
      this.sound.wind.gain.value += (wv - this.sound.wind.gain.value) * Math.min(1, dt * 2);
      this.sound.eng.gain.value += (thr * 0.18 - this.sound.eng.gain.value) * Math.min(1, dt * 3);
    }
    // Telemetry and the JPL callouts.
    const h = rp.y - this.site.y - this.ride;
    const vv = (pchip(tt + 0.5) - pchip(tt - 0.5));
    const vh = offset(tt - 0.5, new THREE.Vector3()).distanceTo(offset(tt + 0.5, new THREE.Vector3()));
    const phase = tt < T_HS ? t('mlPhChute') : tt < T_BS ? t('mlPhChute2') : tt < T_SKY ? t('mlPhPowered') : tt < T_TD ? t('mlPhSky') : t('mlPhDone');
    this.tele.innerHTML = `<div style="color:#ffb070;letter-spacing:.06em">PERSEVERANCE · ${phase}</div>ALT &nbsp;<b>${Math.max(0, h).toFixed(0)}</b> m<br>V VERT <b>${vv.toFixed(1)}</b> m/s<br>V HOR &nbsp;<b>${vh.toFixed(1)}</b> m/s`;
    const calls: [number, string][] = [[0.5, 'ml1'], [T_HS, 'ml2'], [T_TRN, 'ml3'], [T_BS, 'ml4'], [T_PD + 1, 'ml5'], [T_SKY, 'ml6'], [T_TD, 'ml7'], [T_TD + 6, 'ml8']];
    for (const [ct, key] of calls) {
      if (tt >= ct && !this.said.has(ct)) {
        this.said.add(ct);
        this.say(t(key), key === 'ml7' ? 7 : 5);
      }
    }
    if (tt >= T_END) this.finish();
    this.capTimer -= dt;
    if (this.capTimer <= 0) this.caption.style.opacity = '0';
  }

  camera(cam: THREE.PerspectiveCamera, dt: number): void {
    const tt = Math.max(this.t, 0);
    const rp = this.rover.position;
    const h = rp.y - this.site.y - this.ride;
    this.shakeT += dt;
    if (this.view === 'down') {
      // The descent-stage down-look camera (as in the released video): straight down past
      // the rover, the ground coming up.
      // (On the stage's edge, 1.5 m out: the rover in the corner of the frame.)
      const p = tt < T_TD + 1 ? this.stage.position : rp;
      cam.position.set(p.x + 1.5, p.y + 0.2, p.z + 1.2);
      cam.up.set(0, 0, -1);
      cam.lookAt(p.x + 1.9, p.y - 100, p.z + 1.6);
      cam.fov = 60;
    } else if (this.view === 'up') {
      // The rover's up-look camera: the descent stage above, the backshell and chute
      // before separation.
      cam.position.set(rp.x, rp.y + 1.3, rp.z);
      cam.up.set(0, 0, -1);
      cam.lookAt(rp.x, rp.y + 100, rp.z);
      cam.fov = 70;
    } else {
      const p = rp;
      this.shotT -= dt;
      if (h < 60) {
        if (this.shotT > -1000) {
          // ~50 m off on a small rise above the ground (at 2 m a hummock hid the rover).
          const x = this.site.x + 42, z = this.site.z + 30;
          this.shotCam.set(x, Math.max(this.terrain.height(x, z), this.site.y) + 7, z);
          this.shotT = -2000;
        }
      } else if (this.shotT <= 0) {
        this.shotT = 12;
        const ahead = this.roverAt(tt + 4);
        const side = THREE.MathUtils.clamp(60 + h * 0.03, 60, 300);
        this.shotCam.set(ahead.x + side * 0.6, Math.max(ahead.y, p.y) + side * 0.3, ahead.z + side * (Math.random() < 0.5 ? -0.8 : 0.8));
      }
      cam.position.copy(this.shotCam);
      cam.up.set(0, 1, 0);
      const dist = cam.position.distanceTo(p);
      const size = tt < T_BS ? 30 : 6;
      cam.fov = THREE.MathUtils.clamp(2 * THREE.MathUtils.radToDeg(Math.atan(size * 1.4 / Math.max(dist, 1))), 8, 60);
      cam.lookAt(p.x, p.y + (tt < T_BS ? 14 : 2), p.z);
    }
    // A little shake: the buffeting under the chute, the engines.
    const a = (tt < T_BS ? 0.002 : 0) + (tt > T_PD && tt < T_TD + 6 ? 0.0015 : 0);
    cam.rotateX(Math.sin(this.shakeT * 23) * a + Math.sin(this.shakeT * 7.1) * a * 0.6);
    cam.rotateY(Math.sin(this.shakeT * 19.7 + 1) * a);
    cam.near = h > 1500 ? 1 : 0.1;
    cam.far = 120000;
    cam.updateProjectionMatrix();
  }

  finish(): void {
    if (this.done) return;
    this.done = true;
    if (this.sound) {
      for (const s of this.sound.src) s.stop();
      void this.sound.ctx.close();
    }
    for (const o of [this.group, this.backshell, this.heatShield, this.bridles, this.umbilical, this.dust]) this.scene.remove(o);
    this.overlay.remove();
    this.onDone?.();
  }
}
