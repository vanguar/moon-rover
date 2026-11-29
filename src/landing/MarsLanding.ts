import * as THREE from 'three';
import type { TerrainData } from '../terrain/TerrainData';
import { t } from '../i18n';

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
const BRIDLE = 7.6;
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

function canopyTexture(): THREE.CanvasTexture {
  // Gores in white and international orange; the binary pattern of the real canopy (three
  // inner rings: "DARE MIGHTY THINGS", the outer ring the coordinates of JPL), drawn here as
  // a fixed pseudo-binary sequence of the same layout.
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = '#f2efe8';
  g.fillRect(0, 0, 1024, 256);
  const rings = [[0, 70], [80, 140], [150, 200], [214, 256]];
  let st = 2021;
  const bit = () => ((st = (st * 1103515245 + 12345) & 0x7fffffff) >> 16) & 1;
  for (const [y0, y1] of rings) {
    const n = 80;
    for (let k = 0; k < n; k++) {
      if (bit()) {
        g.fillStyle = '#d9541e';
        g.fillRect((k / n) * 1024, y0, 1024 / n + 0.5, y1 - y0);
      }
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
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
  private plumes: THREE.Sprite[] = [];
  private dust: THREE.Mesh;
  private dustU = { uTime: { value: 0 }, uAmt: { value: 0 } };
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
    this.rover = roverModel.clone(true);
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
    const frame = new THREE.Mesh(new THREE.BoxGeometry(2.9, 0.35, 3.1), metal);
    this.stage.add(frame);
    for (const [x, z] of [[0.75, 0.6], [-0.75, 0.6], [0, -0.85]] as const) {
      const tank = new THREE.Mesh(new THREE.SphereGeometry(0.48, 20, 14), gold);
      tank.position.set(x, 0.45, z);
      this.stage.add(tank);
    }
    for (const [x, z] of [[1.35, 1.45], [-1.35, 1.45], [1.35, -1.45], [-1.35, -1.45]] as const) {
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
    const canopy = new THREE.Mesh(new THREE.SphereGeometry(10.75, 80, 16, 0, Math.PI * 2, 0, Math.PI * 0.42), new THREE.MeshStandardMaterial({ map: canopyTexture(), roughness: 0.9, side: THREE.DoubleSide }));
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
    this.scene.add(this.bridles);
    this.scene.add(this.group);
    // Dust blown by the engines over the last ~25 m (much more than on the Moon: Mars has
    // air to carry it, it billows and drifts).
    const mat = new THREE.ShaderMaterial({
      uniforms: this.dustU,
      transparent: true,
      depthWrite: false,
      vertexShader: 'varying vec3 vL; void main(){ vL = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: /* glsl */ `
        varying vec3 vL; uniform float uTime, uAmt;
        uint hu(uvec2 v) { v = v * 1664525u + 1013904223u; v.x += v.y * 1664525u; v.y += v.x * 1013904223u; v ^= v >> 16u; return v.x * 747796405u + v.y; }
        float hn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          #define H(o) (float(hu(uvec2(ivec2(i + o) + 4096))) * (1.0 / 4294967295.0))
          return mix(mix(H(vec2(0,0)), H(vec2(1,0)), f.x), mix(H(vec2(0,1)), H(vec2(1,1)), f.x), f.y); }
        void main() {
          float r = length(vL.xz), a = atan(vL.z, vL.x);
          float bill = hn(vec2(a * 5.0, r * 0.12 - uTime * 0.9)) * 0.6 + hn(vec2(a * 11.0 + 3.0, r * 0.3 - uTime * 1.7)) * 0.4;
          float dens = smoothstep(0.25, 0.8, bill) * smoothstep(2.0, 8.0, r) * (1.0 - smoothstep(18.0, 40.0 * uAmt + 10.0, r));
          gl_FragColor = vec4(vec3(0.55, 0.42, 0.3), dens * uAmt * 0.7);
        }`,
    });
    this.dust = new THREE.Mesh(new THREE.CircleGeometry(60, 64).rotateX(-Math.PI / 2), mat);
    this.dust.position.copy(this.site).add(new THREE.Vector3(0, 0.6, 0));
    this.dust.visible = false;
    this.scene.add(this.dust);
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
    const stageY = tt < T_SKY ? rp.y + 1.6 : Math.max(rp.y + 1.6 + cable, this.site.y + this.ride + 21.2);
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
    // Engines: on from powered descent to the flyaway.
    const firing = tt > T_PD && tt < T_TD + 8;
    const thr = !firing ? 0 : tt < T_SKY - 4 ? 0.85 : tt < T_TD ? 0.45 : 1;
    for (const p of this.plumes) (p.material as THREE.SpriteMaterial).opacity = thr * (0.3 + 0.1 * Math.random());
    // Dust under the engines (sky crane: ~21 m up).
    const amt = firing ? THREE.MathUtils.clamp(1 - (sp.y - this.site.y - 15) / 25, 0, 1) : Math.max(0, this.dustU.uAmt.value - dt * 0.12);
    this.dustU.uAmt.value = amt;
    this.dustU.uTime.value += dt;
    this.dust.visible = amt > 0.01;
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
    for (const o of [this.group, this.backshell, this.heatShield, this.bridles, this.dust]) this.scene.remove(o);
    this.overlay.remove();
    this.onDone?.();
  }
}
