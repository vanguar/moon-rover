import * as THREE from 'three';
import type { TerrainData } from '../terrain/TerrainData';
import { t } from '../i18n';
import { dataUrl } from '../version';

/**
 * Watching Apollo 15's LM Falcon land at Hadley (30 July 1971), the whole powered
 * descent: from engine ignition (PDI, GET 104:30:12) ~510 km east over Mare Serenitatis
 * and ~15 km up, to contact at 104:42:29 - 12 min 17 s, with the real air-to-ground
 * recording and its transcript (Apollo Lunar Surface Journal).
 *
 * Height follows Irwin's callouts second by second (P63 "30 K" at 6:19, 8000 ft, P64 at
 * 7000 ft, then every call down to "8 feet"); the range from a braking phase decelerating
 * from orbital speed (1695 -> ~120 m/s) to high gate, then the steep 25-degree approach of
 * P64 and the near-vertical P66. The attitude is the thrust direction (deceleration plus
 * lunar gravity); the LM flies windows-down until "yawing to zero" at 3 min, then
 * windows-up, so the crew see the surface rush by, then only sky, until the pitchover at
 * P64 brings the Apennines and the site into the window.
 */

const G_MOON = 1.62;
const FT = 3.28084;
const TAN_APPROACH = Math.tan(THREE.MathUtils.degToRad(25));
/** Seconds from PDI: contact light (probes touch, ~1.7 m up), then touchdown. */
const T_CONTACT = 737;
export const LANDING_T = 739;
const T_P64 = 560;
const V0 = 1695, V_HG = 118, R_HG = 4570;
/** The recording starts at GET 104:30:00, 12 s before PDI. */
const AUDIO_OFFSET = 12;

// Irwin's callouts (s from PDI, feet); PDI ~50 000 ft (nominal).
const H_PTS: [number, number][] = ([
  [0, 50000], [379, 30000], [546, 8000], [560, 7000], [575, 5000], [584, 4000], [594, 3000], [609, 2000],
  [631, 1000], [635, 900], [637, 800], [641, 700], [646, 600], [650, 500], [656, 400], [663, 300], [670, 250],
  [676, 200], [679, 150], [684, 120], [688, 100], [694, 80], [699, 60], [702, 50], [706, 40], [710, 30],
  [713, 25], [720, 20], [722, 15], [730, 10], [735, 8], [T_CONTACT, 5.6], [LANDING_T, 0],
] as [number, number][]).map(([s, f]) => [s, f / FT]);

/** Monotone cubic (Fritsch-Carlson) through H_PTS. */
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
    const h00 = 2 * s ** 3 - 3 * s ** 2 + 1, h10 = s ** 3 - 2 * s ** 2 + s, h01 = -2 * s ** 3 + 3 * s ** 2, h11 = s ** 3 - s ** 2;
    return h00 * y[i] + h10 * h * m[i] + h01 * y[i + 1] + h11 * h * m[i + 1];
  };
})();

/** Range east of the site (m) at time tt. */
function range(tt: number): number {
  // Braking: speed falls linearly from orbital to high-gate speed.
  const brake = (q: number) => {
    const qq = Math.min(q, T_P64), a = (V0 - V_HG) / T_P64;
    return R_HG + (V0 * (T_P64 - qq) - 0.5 * a * (T_P64 * T_P64 - qq * qq));
  };
  // Approach: along the 25-degree line of sight, flattening out in P66.
  const appr = (q: number) => {
    const h = pchip(q);
    return h > 150 ? h / TAN_APPROACH : (150 / TAN_APPROACH) * Math.pow(Math.max(h, 0) / 150, 1.5);
  };
  if (tt <= T_P64 - 15) return brake(tt);
  if (tt >= T_P64 + 15) return appr(tt);
  const w = THREE.MathUtils.smoothstep(tt, T_P64 - 15, T_P64 + 15);
  return brake(tt) * (1 - w) + appr(tt) * w;
}

interface Line { t: number; who: string; text: string }

export class Landing {
  t = -6;
  done = false;
  view: 'cabin' | 'outside' = 'cabin';
  private site: THREE.Vector3;
  private east = new THREE.Vector3(1, 0, 0);
  private overlay: HTMLDivElement;
  private tele: HTMLDivElement;
  private caption: HTMLDivElement;
  private windowSvg: SVGSVGElement;
  private dust: THREE.Mesh;
  private dustU: { uTime: { value: number }; uAmt: { value: number }; uCenter: { value: THREE.Vector3 } };
  private lines: Line[] = [];
  private lineIdx = 0;
  private audio: HTMLAudioElement;
  private engine: { ctx: AudioContext; gain: GainNode; src: AudioBufferSourceNode } | null = null;
  private q = new THREE.Quaternion();
  private Tsm = new THREE.Vector3();
  private att = [0.002, -0.001, 0.0015];
  private attW = [0.0012, -0.0009, 0.001];
  private rcsKick = 0;
  private throttle = 0;
  private plume: THREE.Sprite;
  private shotT = 0;
  private shotCam = new THREE.Vector3();
  private shotFixed = false;
  private shakeT = 0;
  snap = true;
  onDone?: () => void;

  constructor(private terrain: TerrainData, private lm: THREE.Object3D, private scene: THREE.Scene, sun: THREE.DirectionalLight, base: string) {
    this.site = lm.position.clone();
    // From the cabin the LM's own hull is not drawn (the eye is inside it), but it still
    // casts its shadow: it goes on layer 1, which the shadow camera sees.
    lm.traverse((o) => o.layers.set(1));
    sun.shadow.camera.layers.enable(1);
    // The dust sheet: blown radially from under the engine at a grazing angle.
    this.dustU = { uTime: { value: 0 }, uAmt: { value: 0 }, uCenter: { value: new THREE.Vector3() } };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.dustU,
      transparent: true,
      depthWrite: false,
      vertexShader: 'varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
      fragmentShader: /* glsl */ `
        varying vec3 vW; uniform float uTime, uAmt; uniform vec3 uCenter;
        uint hu(uvec2 v) { v = v * 1664525u + 1013904223u; v.x += v.y * 1664525u; v.y += v.x * 1013904223u; v ^= v >> 16u; return v.x * 747796405u + v.y; }
        float hn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          #define H(o) (float(hu(uvec2(ivec2(i + o) + 4096))) * (1.0 / 4294967295.0))
          return mix(mix(H(vec2(0,0)), H(vec2(1,0)), f.x), mix(H(vec2(0,1)), H(vec2(1,1)), f.x), f.y); }
        void main() {
          vec2 d = vW.xz - uCenter.xz;
          float r = length(d), a = atan(d.y, d.x);
          // A thin translucent sheet streaming outward fast: soft, wandering streaks (the
          // flow is turbulent - they bend and break), over a general haze.
          float warp = 1.6 * (hn(vec2(r * 0.07, a * 3.0 + 1.0)) - 0.5) + 0.8 * (hn(vec2(r * 0.25, a * 9.0)) - 0.5);
          float u = a * 14.0 + warp * 4.0;
          float s = hn(vec2(u, r * 0.05 - uTime * 2.2)) * 0.55 + hn(vec2(u * 2.7 + 5.0, r * 0.14 - uTime * 4.5)) * 0.45;
          float streak = smoothstep(0.3, 0.9, s);
          float haze = 0.35 + 0.65 * hn(vec2(a * 5.0 + 9.0, r * 0.03 - uTime * 1.2));
          float dens = mix(haze, streak, 0.55) * smoothstep(1.5, 7.0, r) * (1.0 - smoothstep(12.0, 18.0 + 45.0 * uAmt, r));
          gl_FragColor = vec4(vec3(0.6, 0.58, 0.55), dens * uAmt * 0.5);
        }`,
    });
    this.dust = new THREE.Mesh(new THREE.CircleGeometry(160, 96).rotateX(-Math.PI / 2), mat);
    this.dust.frustumCulled = false;
    this.dust.renderOrder = 3;
    this.dust.visible = false;
    scene.add(this.dust);
    // Engine glow under the descent stage.
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g2 = c.getContext('2d')!;
    const grd = g2.createRadialGradient(32, 32, 0, 32, 32, 32);
    grd.addColorStop(0, 'rgba(255,235,210,1)');
    grd.addColorStop(0.3, 'rgba(255,200,150,0.35)');
    grd.addColorStop(1, 'rgba(255,180,120,0)');
    g2.fillStyle = grd;
    g2.fillRect(0, 0, 64, 64);
    this.plume = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), blending: THREE.AdditiveBlending, transparent: true, depthWrite: false }));
    this.plume.scale.set(2.2, 3.2, 1);
    this.plume.position.set(0, 0.2, 0);
    this.plume.layers.set(1);
    lm.add(this.plume);

    // The real air-to-ground loop (ALSJ, public domain), and its transcript.
    this.audio = new Audio(dataUrl(`${base}a15_descent.mp3`));
    this.audio.preload = 'auto';
    void fetch(dataUrl(`${base}a15_descent.json`)).then((r) => r.json()).then((a: [number, string, string][]) => {
      this.lines = a.map(([tt, who, text]) => ({ t: tt, who, text }));
      this.lineIdx = this.lines.findIndex((l) => l.t > this.t);
      if (this.lineIdx < 0) this.lineIdx = this.lines.length;
    }).catch(() => undefined);
    this.startEngineSound();

    // Overlays: the commander's window (frame and LPD reticle), telemetry, transcript.
    this.overlay = document.createElement('div');
    this.overlay.className = 'landing-ui';
    this.overlay.style.cssText = 'position:fixed;inset:0;z-index:40;pointer-events:none;font:600 15px/1.35 ui-monospace,Consolas,monospace;color:#d8f3d0';
    this.windowSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.windowSvg.setAttribute('viewBox', '0 0 1000 1000');
    this.windowSvg.setAttribute('preserveAspectRatio', 'none');
    this.windowSvg.style.cssText = 'position:absolute;inset:0;width:100%;height:100%';
    let marks = '';
    for (let k = 0; k <= 8; k++) {
      const y = 300 + k * 70;
      marks += `<line x1="520" y1="${y}" x2="${k % 2 ? 540 : 555}" y2="${y}" stroke="rgba(255,120,80,0.75)" stroke-width="2"/><text x="562" y="${y + 6}" fill="rgba(255,140,100,0.8)" font-size="18" font-family="monospace">${20 + k * 5}</text>`;
    }
    this.windowSvg.innerHTML = `
      <defs><mask id="lmwin"><rect width="1000" height="1000" fill="white"/>
        <path d="M120,120 L880,90 L930,560 L560,930 L90,800 Z" fill="black"/></mask>
        <linearGradient id="lmglass" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="rgba(160,190,255,0.06)"/><stop offset="1" stop-color="rgba(255,255,255,0)"/></linearGradient></defs>
      <rect width="1000" height="1000" fill="#0c0d10" mask="url(#lmwin)"/>
      <path d="M120,120 L880,90 L930,560 L560,930 L90,800 Z" fill="url(#lmglass)" stroke="#2a2c30" stroke-width="14"/>
      <line x1="520" y1="250" x2="520" y2="880" stroke="rgba(255,120,80,0.6)" stroke-width="2"/>
      <line x1="510" y1="250" x2="510" y2="880" stroke="rgba(255,120,80,0.25)" stroke-width="1.5"/>
      ${marks}`;
    this.tele = document.createElement('div');
    this.tele.style.cssText = 'position:absolute;right:24px;bottom:24px;background:rgba(8,10,8,0.82);padding:10px 14px;border-radius:8px;border:1px solid #2f3a2c;min-width:250px';
    this.caption = document.createElement('div');
    this.caption.style.cssText = 'position:absolute;left:50%;bottom:16%;transform:translateX(-50%);max-width:70%;text-align:center;background:rgba(0,0,0,0.62);padding:8px 14px;border-radius:8px;color:#fff;font:500 16px/1.4 system-ui,sans-serif;opacity:0;transition:opacity .3s';
    const hint = document.createElement('div');
    hint.style.cssText = 'position:absolute;left:24px;bottom:24px;background:rgba(0,0,0,0.55);padding:6px 10px;border-radius:8px;color:#ddd;font:500 13px system-ui,sans-serif';
    hint.textContent = t('landHint');
    // Buttons too (the keys can be taken by the browser or the game when focus moves).
    hint.style.pointerEvents = 'auto';
    const btn = (label: string, fn: () => void) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.style.cssText = 'margin-left:10px;padding:4px 10px;border-radius:6px;border:1px solid #556;background:#1c2128;color:#eee;font:600 13px system-ui;cursor:pointer';
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        fn();
      });
      hint.appendChild(b);
    };
    btn(t('landViewBtn'), () => this.toggleView());
    btn(t('landSkipBtn'), () => this.skip());
    this.overlay.append(this.windowSvg, this.tele, this.caption, hint);
    document.body.appendChild(this.overlay);
    this.showCaption(t('landStart'), 6);
  }

  /** The descent engine as heard in the cabin: a low rumble through the structure. */
  private startEngineSound(): void {
    try {
      const ctx = new AudioContext();
      const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
      const d = buf.getChannelData(0);
      let b = 0;
      for (let i = 0; i < d.length; i++) {
        b = 0.985 * b + 0.015 * (Math.random() * 2 - 1);
        d[i] = b * 6;
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 180;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      src.connect(lp).connect(gain).connect(ctx.destination);
      src.start();
      this.engine = { ctx, gain, src };
    } catch {
      this.engine = null;
    }
  }

  private capTimer = 0;
  private showCaption(text: string, secs: number): void {
    this.caption.innerHTML = text;
    this.caption.style.opacity = '1';
    this.capTimer = secs;
  }

  toggleView(): void {
    this.view = this.view === 'cabin' ? 'outside' : 'cabin';
    this.shotT = 0;
    this.shotFixed = false;
  }

  /** Position at time tt (world). */
  private posAt(tt: number, out = new THREE.Vector3()): THREE.Vector3 {
    out.copy(this.site).addScaledVector(this.east, range(tt));
    out.y = this.site.y + pchip(tt);
    return out;
  }

  /** Advance; places the LM and drives the sound. */
  update(dt: number): void {
    if (this.done) return;
    this.t += dt;
    // Keep the recording in step (it may start late on a slow load, or after a skip).
    if (this.t > -AUDIO_OFFSET + 0.5) {
      const want = this.t + AUDIO_OFFSET;
      if (this.audio.paused && (!this.audio.duration || want < this.audio.duration - 1)) void this.audio.play().catch(() => undefined);
      if (Math.abs(this.audio.currentTime - want) > 0.6 && this.audio.readyState >= 2) this.audio.currentTime = want;
    }
    const tt = Math.max(this.t, 0);
    const pos = this.posAt(tt);
    this.lm.position.copy(pos);
    // Thrust direction from the motion: acceleration (finite differences) plus gravity.
    const e = 0.5;
    const p0 = this.posAt(tt - e), p1 = this.posAt(tt + e);
    const acc = p1.clone().add(p0).addScaledVector(pos, -2).divideScalar(e * e);
    const firing = this.t >= 0 && this.t < T_CONTACT;
    // (The height is interpolated between callouts: keep the acceleration physical.)
    acc.y = THREE.MathUtils.clamp(acc.y, -1.0, 2.0);
    acc.x = THREE.MathUtils.clamp(acc.x, -0.5, 3.2);
    const thrust = acc.clone().add(new THREE.Vector3(0, G_MOON, 0));
    let Tt = thrust.lengthSq() > 1e-4 ? thrust.clone().normalize() : new THREE.Vector3(0, 1, 0);
    // From high gate the guidance pitches the LM up by its own programme (the approach is
    // flown for the view of the site): ~38 deg back at high gate, upright by low gate.
    if (this.t >= T_P64 - 5) {
      const pitch = THREE.MathUtils.degToRad(38) * (1 - THREE.MathUtils.smoothstep(this.t, T_P64, 652));
      Tt = new THREE.Vector3(Math.sin(pitch), Math.cos(pitch), 0);
    }
    // The LM turns at a few degrees per second: the attitude follows, it does not jump.
    if (this.Tsm.lengthSq() === 0 || this.snap) this.Tsm.copy(Tt);
    else this.Tsm.lerp(Tt, 1 - Math.exp(-dt * 0.8)).normalize();
    this.snap = false;
    const T = this.Tsm.clone();
    // Body axes: +Y along the thrust, +Z (the windows) in the plane of flight; windows down
    // for the first 3 min, then a 180-degree yaw about the thrust axis to windows up.
    // (The flight is in the x-y plane, westward: the side axis is z.)
    const side = new THREE.Vector3(0, 0, 1);
    const fwdUp = new THREE.Vector3().crossVectors(side, T).normalize();
    // Windows-up: the forward axis points west (the way it flies) and up.
    if (fwdUp.x > 0) fwdUp.negate();
    const yaw = Math.PI * (1 - THREE.MathUtils.smoothstep(this.t, 180, 205));
    const fwd = fwdUp.clone().applyAxisAngle(T, yaw);
    const X = new THREE.Vector3().crossVectors(T, fwd).normalize();
    this.q.setFromRotationMatrix(new THREE.Matrix4().makeBasis(X, T, fwd));
    // Attitude hold is not rigid: the autopilot lets the LM drift inside a deadband and
    // knocks it back with RCS pulses (a slow saw-tooth rocking of a fraction of a degree);
    // in P66 Scott flies the attitude by hand - larger, irregular corrections.
    const hNow = pchip(tt);
    const db = THREE.MathUtils.degToRad(hNow < 150 && firing ? 1.6 : 0.5);
    for (let k = 0; k < 3; k++) {
      this.att[k] += this.attW[k] * dt;
      if (Math.abs(this.att[k]) > db) {
        this.attW[k] = -Math.sign(this.att[k]) * THREE.MathUtils.degToRad(0.15 + Math.random() * 0.35) * (hNow < 150 ? 3 : 1);
        this.att[k] = Math.sign(this.att[k]) * db;
        this.rcsKick = 1;
      }
    }
    this.rcsKick *= Math.exp(-dt * 12);
    this.q.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(this.att[0], this.att[1] * 0.6, this.att[2])));
    this.lm.quaternion.copy(this.q);
    this.throttle = !firing ? 0 : this.t < 442 ? 1 : 0.5;
    // The engine's glow: faint (the DPS exhaust is nearly invisible in vacuum).
    this.plume.visible = firing && this.view === 'outside';
    (this.plume.material as THREE.SpriteMaterial).opacity = 0.18 + 0.12 * this.throttle;
    // Engine: full throttle in braking, 57 % after throttle-down (7:22), then hover throttle.
    if (this.engine) {
      const thr = !firing ? 0 : this.t < 442 ? 1 : 0.45 + 0.15 * Math.min(1, thrust.length() / 4);
      const k = this.view === 'cabin' ? 0.22 : 0;
      this.engine.gain.gain.value += (thr * k - this.engine.gain.gain.value) * Math.min(1, dt * 4);
    }
    // Dust: from ~60 ft down, thickening as the engine nears the ground; gone at cutoff
    // (no air: the grains fly ballistically and the sheet vanishes at once).
    const h = pchip(tt);
    const amt = firing ? THREE.MathUtils.clamp(1 - (h - 2) / 18, 0, 1) : 0;
    this.dustU.uAmt.value = amt;
    this.dustU.uTime.value += dt;
    this.dustU.uCenter.value.copy(this.site);
    this.dust.position.set(pos.x, this.terrain.height(pos.x, pos.z) + 0.35, pos.z);
    this.dust.visible = amt > 0.01;
    // Telemetry.
    const hdot = (pchip(tt + 0.5) - pchip(tt - 0.5)) * FT, vfwd = (range(tt - 0.5) - range(tt + 0.5)) * FT;
    const prog = this.t < T_P64 ? 'P63' : h > 150 ? 'P64' : this.t < LANDING_T ? 'P66' : 'P68';
    const get = 104 * 3600 + 30 * 60 + 12 + Math.floor(this.t);
    const getS = `${Math.floor(get / 3600)}:${String(Math.floor(get / 60) % 60).padStart(2, '0')}:${String(get % 60).padStart(2, '0')}`;
    this.tele.innerHTML = `<div style="color:#9fc;letter-spacing:.08em">FALCON · ${prog} · GET ${getS}</div>` +
      `ALT &nbsp;<b>${Math.round(h * FT).toString().padStart(6)}</b> ft<br>ALT RATE <b>${hdot.toFixed(0)}</b> ft/s<br>FWD VEL &nbsp;<b>${vfwd.toFixed(0)}</b> ft/s<br>` +
      `RANGE &nbsp;<b>${(range(tt) / 1852).toFixed(1)}</b> nmi`;
    // Transcript of the loop, as it is heard.
    while (this.lineIdx < this.lines.length && this.lines[this.lineIdx].t <= this.t) {
      const l = this.lines[this.lineIdx++];
      if (this.t - l.t < 3) this.showCaption(`<b style="color:#9fc">${l.who}:</b> ${l.text}`, 3.5 + l.text.length / 22);
    }
    if (this.t >= LANDING_T + 22) this.finish();
    this.capTimer -= dt;
    if (this.capTimer <= 0) this.caption.style.opacity = '0';
    this.windowSvg.style.display = this.view === 'cabin' ? '' : 'none';
  }

  /** Camera: the commander's eye at the left window, or a slow orbit outside. */
  camera(cam: THREE.PerspectiveCamera, dt: number): void {
    const lm = this.lm;
    lm.updateMatrixWorld(true);
    const alt = lm.position.y - this.site.y;
    if (this.view === 'cabin') {
      // Eye ~0.5 m left of the centre line behind the forward windows (~5.1 m up), looking
      // out through the lower window: forward and ~35 deg down in the LM's own frame.
      const eye = new THREE.Vector3(0.45, 5.1, 1.05).applyMatrix4(lm.matrixWorld);
      cam.position.copy(eye);
      const dir = new THREE.Vector3(0, -Math.sin(0.61), Math.cos(0.61)).applyQuaternion(lm.quaternion);
      const up = new THREE.Vector3(0, 1, 0).applyQuaternion(lm.quaternion);
      cam.up.copy(up);
      cam.lookAt(eye.clone().add(dir));
      // The crew stood in harnesses: the engine's buzz comes through the structure and the
      // floor (a fine, fast tremble), each RCS pulse a small knock.
      this.shakeT += dt;
      const a1 = THREE.MathUtils.degToRad(0.06) * this.throttle + THREE.MathUtils.degToRad(0.25) * this.rcsKick;
      const st = this.shakeT;
      cam.rotateX((Math.sin(st * 61) * 0.6 + Math.sin(st * 37.3 + 1) * 0.4) * a1);
      cam.rotateY((Math.sin(st * 53.1 + 2) * 0.6 + Math.sin(st * 29.7) * 0.4) * a1);
      cam.position.addScaledVector(up, Math.sin(st * 47) * 0.004 * this.throttle);
      cam.fov = 62;
      cam.layers.disable(1);
    } else {
      // Outside: a series of shots from fixed points along the path, as a camera on
      // another spacecraft or on the ground would see it - the LM comes in, passes, goes
      // on; the ground and the horizon stay put. In the last ~150 m: a camera on the plain.
      const p = lm.position;
      this.shotT -= dt;
      if (alt < 150) {
        if (!this.shotFixed) {
          this.shotFixed = true;
          const x = this.site.x + 55, z = this.site.z + 38;
          this.shotCam.set(x, this.terrain.height(x, z) + 1.7, z);
        }
      } else if (this.shotT <= 0 || cam.position.distanceTo(p) > 900) {
        this.shotFixed = false;
        this.shotT = 14;
        // A point ~8 s ahead on the path but at most ~600 m on, off to the side and a little
        // above (the ground in view below the LM), 40-260 m away.
        const tt0 = Math.max(this.t, 0);
        let k = 8;
        while (k > 0.5 && this.posAt(tt0 + k).distanceTo(p) > 600) k *= 0.8;
        const ahead = this.posAt(tt0 + k);
        const side = THREE.MathUtils.clamp(40 + alt * 0.015, 40, 260);
        const sgn = Math.random() < 0.5 ? -1 : 1;
        // (Above the LM's present height: looking down on it, with the ground behind.)
        this.shotCam.set(ahead.x, Math.max(ahead.y, p.y) + side * (0.2 + Math.random() * 0.35), ahead.z + sgn * side);
        const gy = this.terrain.height(this.shotCam.x, this.shotCam.z) + 2;
        if (this.shotCam.y < gy) this.shotCam.y = gy;
      }
      cam.position.copy(this.shotCam);
      cam.up.set(0, 1, 0);
      const dist = cam.position.distanceTo(p);
      // A long lens on a distant LM (it fills ~1/6 of the frame), wider close by; a hand-
      // held tremble on the tracking camera.
      cam.fov = THREE.MathUtils.clamp(2 * THREE.MathUtils.radToDeg(Math.atan(5 * 4 / Math.max(dist, 1))), 8, 55);
      cam.lookAt(p.x, p.y + 3, p.z);
      this.shakeT += dt;
      cam.rotateX(Math.sin(this.shakeT * 2.1) * 0.0015 + Math.sin(this.shakeT * 5.3) * 0.0007);
      cam.rotateY(Math.sin(this.shakeT * 1.7 + 1) * 0.0015);
      cam.layers.enable(1);
    }
    // Hundreds of km of ground in view from altitude: push the far plane out (and the
    // near one with it, for depth precision).
    cam.near = alt > 2000 ? 2 : 0.1;
    cam.far = alt > 2000 ? 900000 : 120000;
    cam.updateProjectionMatrix();
  }

  /** Skip ahead: to the pitchover (P64), then to the last seconds, then end. */
  skip(): void {
    if (this.t < T_P64 - 20) this.t = T_P64 - 20;
    else if (this.t < LANDING_T - 30) this.t = LANDING_T - 30;
    else this.finish();
    this.lineIdx = this.lines.findIndex((l) => l.t > this.t);
    if (this.lineIdx < 0) this.lineIdx = this.lines.length;
    this.snap = true;
  }

  finish(): void {
    if (this.done) return;
    this.done = true;
    this.audio.pause();
    if (this.engine) {
      this.engine.src.stop();
      void this.engine.ctx.close();
    }
    this.lm.position.copy(this.site);
    this.lm.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.PI / 2);
    this.lm.remove(this.plume);
    this.lm.traverse((o) => o.layers.set(0));
    this.scene.remove(this.dust);
    this.dust.geometry.dispose();
    this.overlay.remove();
    this.onDone?.();
  }
}
