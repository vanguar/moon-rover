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

/** One Apollo landing: the crew's callouts (feet) and the real air-to-ground recording. */
export interface LandingProfile {
  lm: string;
  /** Seconds from PDI to contact light. */
  tContact: number;
  /** High gate (P64). */
  tP64: number;
  /** Orbital speed at PDI, high-gate speed (m/s) and range (m). */
  v0: number;
  vHG: number;
  rHG: number;
  /** [s from PDI, feet] callouts. */
  pts: [number, number][];
  /** Data files (in the site's data folder) and the recording's start, s before PDI. */
  audio: string;
  script: string;
  audioOffset: number;
  /** GET of PDI (s). */
  get0: number;
  startKey: string;
}

export const A15: LandingProfile = {
  lm: 'FALCON', tContact: 737, tP64: 560, v0: 1695, vHG: 118, rHG: 4570, audio: 'a15_descent.mp3', script: 'a15_descent.json', audioOffset: 12,
  get0: 104 * 3600 + 30 * 60 + 12, startKey: 'landStart',
  // Irwin's callouts; PDI ~50 000 ft (nominal).
  pts: [
    [0, 50000], [379, 30000], [546, 8000], [560, 7000], [575, 5000], [584, 4000], [594, 3000], [609, 2000],
    [631, 1000], [635, 900], [637, 800], [641, 700], [646, 600], [650, 500], [656, 400], [663, 300], [670, 250],
    [676, 200], [679, 150], [684, 120], [688, 100], [694, 80], [699, 60], [702, 50], [706, 40], [710, 30],
    [713, 25], [720, 20], [722, 15], [730, 10], [735, 8],
  ],
};

export const A17: LandingProfile = {
  lm: 'CHALLENGER', tContact: 727, tP64: 568, v0: 1695, vHG: 120, rHG: 4600, audio: 'a17_descent.mp3', script: 'a17_descent.json', audioOffset: 55,
  get0: 112 * 3600 + 49 * 60 + 51, startKey: 'landStart17',
  // Schmitt's and Cernan's callouts (they came in high: ~51 500 ft at 2:39).
  pts: [
    [0, 56000], [159, 51500], [313, 36500], [337, 34000], [368, 31000], [432, 25000], [568, 7000], [583, 5000],
    [590, 4000], [596, 3500], [608, 2500], [613, 2000], [620, 1500], [641, 500], [646, 400], [651, 300],
    [664, 200], [684, 90], [690, 80], [712, 25], [716, 20], [722, 10],
  ],
};

/** Monotone cubic (Fritsch-Carlson) through the callouts, ending at contact and touchdown. */
function makeHeight(p: LandingProfile): (tt: number) => number {
  const P = [...p.pts, [p.tContact, 5.6], [p.tContact + 2, 0]].map(([s, f]) => [s, f / FT]);
  const x = P.map((q) => q[0]), y = P.map((q) => q[1]), n = x.length;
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
}

/** Range east of the site (m) at time tt. */
function makeRange(p: LandingProfile, pchip: (t: number) => number): (tt: number) => number {
  const T = p.tP64;
  // Braking: speed falls linearly from orbital to high-gate speed.
  const brake = (q: number) => {
    const qq = Math.min(q, T), a = (p.v0 - p.vHG) / T;
    return p.rHG + (p.v0 * (T - qq) - 0.5 * a * (T * T - qq * qq));
  };
  // Approach: along the 25-degree line of sight, flattening out in P66.
  const appr = (q: number) => {
    const h = pchip(q);
    return h > 150 ? h / TAN_APPROACH : (150 / TAN_APPROACH) * Math.pow(Math.max(h, 0) / 150, 1.5);
  };
  return (tt: number) => {
    if (tt <= T - 15) return brake(tt);
    if (tt >= T + 15) return appr(tt);
    const w = THREE.MathUtils.smoothstep(tt, T - 15, T + 15);
    return brake(tt) * (1 - w) + appr(tt) * w;
  };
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
  private chaseA = 0.4;
  private camRel = new THREE.Vector3();
  private chasing = false;
  snap = true;
  onDone?: () => void;
  /** What the view is about (the terrain is built round it). */
  get focus(): THREE.Vector3 {
    return this.lm.position;
  }
  private pchip: (t: number) => number;
  private range: (t: number) => number;
  private T_CONTACT: number;
  private LANDING_T: number;
  private T_P64: number;

  constructor(private terrain: TerrainData, private lm: THREE.Object3D, private scene: THREE.Scene, sun: THREE.DirectionalLight, base: string, private prof: LandingProfile = A15) {
    this.pchip = makeHeight(prof);
    this.range = makeRange(prof, this.pchip);
    this.T_CONTACT = prof.tContact;
    this.LANDING_T = prof.tContact + 2;
    this.T_P64 = prof.tP64;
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
      // Sunlit dust only adds light (a grey alpha veil darkened the ground).
      blending: THREE.AdditiveBlending,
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
          float u = a * 9.0 + warp * 5.0;
          float s = hn(vec2(u, r * 0.05 - uTime * 2.2)) * 0.55 + hn(vec2(u * 2.7 + 5.0, r * 0.14 - uTime * 4.5)) * 0.45;
          float streak = s * s;
          float haze = 0.35 + 0.65 * hn(vec2(a * 5.0 + 9.0, r * 0.03 - uTime * 1.2));
          // Ragged outer edge (jets reach out unevenly), the haze thin between the jets.
          float reach = (14.0 + 34.0 * uAmt) * (0.6 + 0.8 * hn(vec2(a * 2.5 + 4.0, uTime * 0.2)));
          float dens = mix(haze * 0.4, streak, 0.7) * smoothstep(1.5, 7.0, r) * (1.0 - smoothstep(reach * 0.4, reach, r));
          // Sunlit fine grains, forward-scattering: lighter than the soil, never a dark veil.
          gl_FragColor = vec4(vec3(1.0, 0.98, 0.94) * dens * uAmt * 0.03, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.dust = new THREE.Mesh(new THREE.CircleGeometry(160, 96).rotateX(-Math.PI / 2), mat);
    this.dust.frustumCulled = false;
    this.dust.renderOrder = 3;
    this.dust.visible = false;
    scene.add(this.dust);
    // Two thinner sheets above: the sheet is a layer a metre or two thick, seen edge-on
    // from the side it must still read.
    for (const [y, k] of [[0.8, 0.6], [1.7, 0.35]] as const) {
      const m2 = (this.dust.material as THREE.ShaderMaterial).clone();
      m2.uniforms = { ...this.dustU, uK: { value: k } } as never;
      m2.fragmentShader = m2.fragmentShader.replace('uniform vec3 uCenter;', 'uniform vec3 uCenter; uniform float uK;').replace('dens * uAmt * 0.8', 'dens * uAmt * 0.8 * uK');
      const l = new THREE.Mesh(this.dust.geometry, m2);
      l.position.y = y;
      l.renderOrder = 3;
      l.frustumCulled = false;
      this.dust.add(l);
    }
    // Seen from the side: a low skirt of blown dust round the base - a flat cone from the
    // nozzle's footprint out to ~35 m, under 3 m high, streaky, thinning outward and up.
    // (From -1.5 m: from afar the ground is drawn at a coarser level of detail, up to
    // a metre or two above its true height - the skirt must still rise out of it.)
    const skirt = new THREE.CylinderGeometry(35, 3, 4.6, 96, 6, true);
    skirt.translate(0, 0.8, 0);
    const skirtMat = new THREE.ShaderMaterial({
      uniforms: this.dustU,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      vertexShader: 'varying vec3 vL; void main(){ vL = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: /* glsl */ `
        varying vec3 vL; uniform float uTime, uAmt;
        uint hu(uvec2 v) { v = v * 1664525u + 1013904223u; v.x += v.y * 1664525u; v.y += v.x * 1013904223u; v ^= v >> 16u; return v.x * 747796405u + v.y; }
        float hn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          #define H(o) (float(hu(uvec2(ivec2(i + o) + 4096))) * (1.0 / 4294967295.0))
          return mix(mix(H(vec2(0,0)), H(vec2(1,0)), f.x), mix(H(vec2(0,1)), H(vec2(1,1)), f.x), f.y); }
        void main() {
          float a = atan(vL.z, vL.x), r = length(vL.xz);
          // Turbulent: the jets bend and break, a haze between them - not a ruled sunburst.
          float warp = (hn(vec2(r * 0.09, a * 3.0 + uTime * 0.3)) - 0.5) * 2.2 + (hn(vec2(r * 0.3 + 5.0, a * 7.0)) - 0.5) * 0.8;
          float aa = a + warp * 0.12;
          float streak = hn(vec2(aa * 9.0, r * 0.06 - uTime * 2.5)) * 0.55 + hn(vec2(aa * 23.0 + 3.0, r * 0.15 - uTime * 4.0)) * 0.45;
          float haze = hn(vec2(a * 4.0 + 11.0, r * 0.05 - uTime * 1.3));
          float d = mix(0.35 * haze, streak * streak, 0.6) * (1.0 - smoothstep(0.3, 1.0, (vL.y + 1.5) / 4.6)) * smoothstep(3.0, 7.0, r) * (1.0 - smoothstep(8.0, 16.0 + 10.0 * uAmt + 4.0 * (hn(vec2(a * 3.0, 2.0)) - 0.5), r));
          // Fine grains in full sunlight, forward-scattering: brighter than the soil.
          gl_FragColor = vec4(vec3(1.0, 0.98, 0.94) * clamp(d * uAmt * 0.06, 0.0, 0.06), 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    // The sheet hugs ground that the coarse distant terrain mesh can cover: drawn last,
    // over it (it is the nearest thing between the LM and the camera at its base anyway).
    // Depth-tested (the LM in front hides it), pulled toward the camera by a polygon
    // offset so the coarse distant ground mesh does not swallow it.
    skirtMat.polygonOffset = true;
    skirtMat.polygonOffsetFactor = -2;
    skirtMat.polygonOffsetUnits = -60;
    const sk = new THREE.Mesh(skirt, skirtMat);
    sk.renderOrder = 4;
    sk.frustumCulled = false;
    this.dust.add(sk);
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
    this.audio = new Audio(dataUrl(`${base}${prof.audio}`));
    this.audio.preload = 'auto';
    void fetch(dataUrl(`${base}${prof.script}`)).then((r) => r.json()).then((a: [number, string, string][]) => {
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
    this.showCaption(t(prof.startKey), 6);
    // In place from the first frame (not parked at the site until the first update).
    this.update(0);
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
    this.camRel.set(0, 0, 0);
    this.shotT = 0;
    this.shotFixed = false;
  }

  /** Position at time tt (world). */
  private posAt(tt: number, out = new THREE.Vector3()): THREE.Vector3 {
    out.copy(this.site).addScaledVector(this.east, this.range(tt));
    out.y = this.site.y + this.pchip(tt);
    return out;
  }

  /** Advance; places the LM and drives the sound. */
  update(dt: number): void {
    if (this.done) return;
    this.t += dt;
    // Keep the recording in step (it may start late on a slow load, or after a skip).
    if (this.t > -this.prof.audioOffset + 0.5) {
      const want = this.t + this.prof.audioOffset;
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
    const firing = this.t >= 0 && this.t < this.T_CONTACT;
    // (The height is interpolated between callouts: keep the acceleration physical.)
    acc.y = THREE.MathUtils.clamp(acc.y, -1.0, 2.0);
    acc.x = THREE.MathUtils.clamp(acc.x, -0.5, 3.2);
    const thrust = acc.clone().add(new THREE.Vector3(0, G_MOON, 0));
    let Tt = thrust.lengthSq() > 1e-4 ? thrust.clone().normalize() : new THREE.Vector3(0, 1, 0);
    // From high gate the guidance pitches the LM up by its own programme (the approach is
    // flown for the view of the site): ~38 deg back at high gate, upright by low gate.
    if (this.t >= this.T_P64 - 5) {
      const pitch = THREE.MathUtils.degToRad(38) * (1 - THREE.MathUtils.smoothstep(this.t, this.T_P64, 652));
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
    const hNow = this.pchip(tt);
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
    // (Only the hot nozzle and the base of the flow glow, faintly; the exhaust itself is
    // invisible in vacuum - no Apollo film shows a flame.)
    (this.plume.material as THREE.SpriteMaterial).opacity = 0.35 + 0.25 * this.throttle;
    // Engine: full throttle in braking, 57 % after throttle-down (7:22), then hover throttle.
    if (this.engine) {
      const thr = !firing ? 0 : this.t < 442 ? 1 : 0.45 + 0.15 * Math.min(1, thrust.length() / 4);
      const k = this.view === 'cabin' ? 0.22 : 0;
      this.engine.gain.gain.value += (thr * k - this.engine.gain.gain.value) * Math.min(1, dt * 4);
    }
    // Dust: from ~60 ft down, thickening as the engine nears the ground; gone at cutoff
    // (no air: the grains fly ballistically and the sheet vanishes at once).
    const h = this.pchip(tt);
    const amt = firing ? THREE.MathUtils.clamp(1 - (h - 2) / 18, 0, 1) : 0;
    this.dustU.uAmt.value = amt;
    this.dustU.uTime.value += dt;
    this.dustU.uCenter.value.copy(this.site);
    this.dust.position.set(pos.x, this.terrain.height(pos.x, pos.z) + 0.35, pos.z);
    this.dust.visible = amt > 0.01;
    // Telemetry.
    const hdot = (this.pchip(tt + 0.5) - this.pchip(tt - 0.5)) * FT, vfwd = (this.range(tt - 0.5) - this.range(tt + 0.5)) * FT;
    const prog = this.t < this.T_P64 ? 'P63' : h > 150 ? 'P64' : this.t < this.LANDING_T ? 'P66' : 'P68';
    const get = this.prof.get0 + Math.floor(this.t);
    const getS = `${Math.floor(get / 3600)}:${String(Math.floor(get / 60) % 60).padStart(2, '0')}:${String(get % 60).padStart(2, '0')}`;
    this.tele.innerHTML = `<div style="color:#9fc;letter-spacing:.08em">${this.prof.lm} · ${prog} · GET ${getS}</div>` +
      `ALT &nbsp;<b>${Math.round(h * FT).toString().padStart(6)}</b> ft<br>ALT RATE <b>${hdot.toFixed(0)}</b> ft/s<br>FWD VEL &nbsp;<b>${vfwd.toFixed(0)}</b> ft/s<br>` +
      `RANGE &nbsp;<b>${(this.range(tt) / 1852).toFixed(1)}</b> nmi`;
    // Transcript of the loop, as it is heard.
    while (this.lineIdx < this.lines.length && this.lines[this.lineIdx].t <= this.t) {
      const l = this.lines[this.lineIdx++];
      if (this.t - l.t < 3) this.showCaption(`<b style="color:#9fc">${l.who}:</b> ${l.text}`, 3.5 + l.text.length / 22);
    }
    if (this.t >= this.LANDING_T + 22) this.finish();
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
      if (alt < 25) {
        if (!this.shotFixed) {
          this.shotFixed = true;
          // East of the site, the low morning Sun at the camera's back: the LM and the
          // massifs beyond lit, not black against the light.
          // ~300 m off and a little up: the LM low over the plain, the massifs behind it.
          const x = this.site.x + 280, z = this.site.z + 110;
          this.shotCam.set(x, this.terrain.height(x, z) + 9, z);
        }
      } else if (this.shotT <= 0 || cam.position.distanceTo(p) > 900) {
        this.shotFixed = false;
        this.shotT = 14;
        // A point ~8 s ahead on the path but at most ~600 m on, off to the side and a little
        // above (the ground in view below the LM), 40-260 m away.
        const tt0 = Math.max(this.t, 0);
        let k = 8;
        while (k > 0.5 && this.posAt(Math.max(0, tt0 - k * 0.6)).distanceTo(p) > 400) k *= 0.8;
        // Behind it (to the east, toward the Sun): the LM moves away into the lit landscape.
        const ahead = this.posAt(Math.max(0, tt0 - k * 0.6));
        const side = THREE.MathUtils.clamp(40 + alt * 0.015, 40, 260);
        const sgn = Math.random() < 0.5 ? -1 : 1;
        // (Above the LM's present height: looking down on it, with the ground behind.)
        this.shotCam.set(ahead.x, Math.max(ahead.y, p.y) + side * (0.2 + Math.random() * 0.35), ahead.z + sgn * side);
        // Above the ground there (massifs outside the DTM window too), and with a clear line
        // to the LM: raised until no ridge stands in between.
        const ground = (x: number, z: number) => Math.max(this.terrain.height(x, z), this.terrain.far ? this.terrain.farHeight(x, z) : -1e9);
        if (this.shotCam.y < ground(this.shotCam.x, this.shotCam.z) + 20) this.shotCam.y = ground(this.shotCam.x, this.shotCam.z) + 20;
        for (let tries = 0; tries < 30; tries++) {
          let blocked = false;
          for (let k = 1; k < 24; k++) {
            const q = this.shotCam.clone().lerp(p, k / 24);
            if (q.y < ground(q.x, q.z) + 5) { blocked = true; break; }
          }
          if (!blocked) break;
          this.shotCam.y += 60;
        }
      }
      // Fast (in the braking phase, up to 1.7 km/s): no fixed point can keep it in view -
      // a camera flying alongside, like a chase plane, its angle drifting slowly; the ground
      // streams by below. Slower: the fixed shots above.
      const tq = Math.max(this.t, 0);
      const speed = this.posAt(tq + 0.5).distanceTo(this.posAt(tq - 0.5));
      // Hysteresis: in at 70 m/s, out at 50 (it flickered between the two at the edge).
      if (this.chasing && (speed < 50 || alt < 25)) {
        this.chasing = false;
        // Leave the chase where the camera is: it becomes the first fixed shot.
        this.shotCam.copy(p).add(this.camRel);
        this.shotT = 10;
      } else if (!this.chasing && speed > 70 && alt >= 25) this.chasing = true;
      const chase = this.chasing;
      if (chase) {
        this.chaseA += dt * 0.025;
        const r = 70 + Math.min(80, alt * 0.004);
        const off = new THREE.Vector3(Math.cos(this.chaseA) * 0.8 + 0.6, 0.35 + 0.15 * Math.sin(this.chaseA * 0.7), Math.sin(this.chaseA) * 1.0).normalize().multiplyScalar(r);
        this.shotCam.copy(p).add(off);
        this.shotT = 0;
      }
      // A new shot is reached by a quick, smooth move of the camera (~1.5 s), not a cut.
      // The camera's offset from the LM eases toward the shot's (~1 s): a new shot comes
      // in by a quick move, not a cut. In the chase the offset itself drifts slowly.
      const rel = this.shotCam.clone().sub(p);
      // (Snap only for the very first frame; the chase keeps a fixed offset that drifts
      // slowly, so easing there costs nothing and covers the hand-over to fixed shots.)
      const k = this.camRel.lengthSq() === 0 ? 1 : 1 - Math.exp(-dt * (chase ? 6 : 2.5));
      this.camRel.lerp(rel, k);
      cam.position.copy(p).add(this.camRel);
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
    if (this.t < this.T_P64 - 20) this.t = this.T_P64 - 20;
    else if (this.t < this.LANDING_T - 30) this.t = this.LANDING_T - 30;
    else this.finish();
    this.lineIdx = this.lines.findIndex((l) => l.t > this.t);
    if (this.lineIdx < 0) this.lineIdx = this.lines.length;
    this.snap = true;
    this.camRel.set(0, 0, 0);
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
