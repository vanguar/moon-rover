import * as THREE from 'three';
import type { TerrainData } from '../terrain/TerrainData';
import { t } from '../i18n';

/**
 * Watching the landing of Apollo 15's LM Falcon at Hadley (30 July 1971, 22:16 UT),
 * from the approach phase (P64, "high gate") to touchdown, as recorded in the Apollo
 * Lunar Surface Journal: a steep 25-degree approach from the east over the Apennines,
 * pitched back ~35-40 deg at high gate and coming upright by low gate, then the final
 * ~2.5 min mostly vertical descent (P66) with the dust sheet hiding the surface from
 * ~60 ft (18 m) down; contact light, engine stop.
 *
 * Trajectory: piecewise cubic Hermite segments in range (along the approach) and height,
 * matched to the published high-gate and low-gate states; the attitude is the thrust
 * direction (deceleration plus lunar gravity), so the pitch follows from the motion.
 * The crew callouts are read off this trajectory (in the ALSJ style: altitude in feet,
 * descent rate in ft/s); only the last two lines are the crew's own words.
 */

const G_MOON = 1.62;
const FT = 3.28084;

interface Seg { t0: number; t1: number; r0: number; r1: number; vr0: number; vr1: number; h0: number; h1: number; vh0: number; vh1: number }
// t s from high gate; range r m from the landing point (east of it); height h m above it.
const SEGS: Seg[] = [
  { t0: 0, t1: 95, r0: 4570, r1: 320, vr0: -118, vr1: -11, h0: 2130, h1: 150, vh0: -38, vh1: -4.5 },
  { t0: 95, t1: 150, r0: 320, r1: 14, vr0: -11, vr1: -1.6, h0: 150, h1: 22, vh0: -4.5, vh1: -1.3 },
  { t0: 150, t1: 172, r0: 14, r1: 0, vr0: -1.6, vr1: 0, h0: 22, h1: 0, vh0: -1.3, vh1: -0.7 },
];
export const LANDING_T = 172;

function herm(p0: number, p1: number, v0: number, v1: number, T: number, s: number): [number, number, number] {
  const s2 = s * s, s3 = s2 * s;
  const h00 = 2 * s3 - 3 * s2 + 1, h10 = s3 - 2 * s2 + s, h01 = -2 * s3 + 3 * s2, h11 = s3 - s2;
  const p = h00 * p0 + h10 * T * v0 + h01 * p1 + h11 * T * v1;
  const d = ((6 * s2 - 6 * s) * p0 + (3 * s2 - 4 * s + 1) * T * v0 + (-6 * s2 + 6 * s) * p1 + (3 * s2 - 2 * s) * T * v1) / T;
  const a = ((12 * s - 6) * p0 + (6 * s - 4) * T * v0 + (-12 * s + 6) * p1 + (6 * s - 2) * T * v1) / (T * T);
  return [p, d, a];
}

/** Range, height, their rates and accelerations at time tt. */
export function state(tt: number): { r: number; h: number; vr: number; vh: number; ar: number; ah: number } {
  const t1 = Math.min(Math.max(tt, 0), LANDING_T);
  const g = SEGS.find((q) => t1 <= q.t1) ?? SEGS[SEGS.length - 1];
  const T = g.t1 - g.t0, s = (t1 - g.t0) / T;
  const [r, vr, ar] = herm(g.r0, g.r1, g.vr0, g.vr1, T, s);
  const [h, vh, ah] = herm(g.h0, g.h1, g.vh0, g.vh1, T, s);
  return { r, h, vr, vh, ar, ah };
}

export class Landing {
  t = 0;
  done = false;
  view: 'cabin' | 'outside' = 'cabin';
  private site: THREE.Vector3;
  private east = new THREE.Vector3(1, 0, 0);
  private yawQ: THREE.Quaternion;
  private overlay: HTMLDivElement;
  private tele: HTMLDivElement;
  private caption: HTMLDivElement;
  private windowSvg: SVGSVGElement;
  private dust: THREE.Mesh;
  private dustU: { uTime: { value: number }; uAmt: { value: number }; uCenter: { value: THREE.Vector3 } };
  private said = new Set<number>();
  private orbit = 0;
  onDone?: () => void;

  constructor(private terrain: TerrainData, private lm: THREE.Object3D, private scene: THREE.Scene, sun: THREE.DirectionalLight) {
    this.site = lm.position.clone();
    // From the cabin the LM's own hull is not drawn (the eye is inside it), but it still
    // casts its shadow: it goes on layer 1, which the shadow camera sees.
    lm.traverse((o) => o.layers.set(1));
    sun.shadow.camera.layers.enable(1);
    this.yawQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), lm.rotation.y);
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

    // Overlays: the commander's window (frame and LPD reticle), telemetry, callouts.
    this.overlay = document.createElement('div');
    this.overlay.className = 'landing-ui';
    this.overlay.style.cssText = 'position:fixed;inset:0;z-index:40;pointer-events:none;font:600 15px/1.35 ui-monospace,Consolas,monospace;color:#d8f3d0';
    this.windowSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.windowSvg.setAttribute('viewBox', '0 0 1000 1000');
    this.windowSvg.setAttribute('preserveAspectRatio', 'none');
    this.windowSvg.style.cssText = 'position:absolute;inset:0;width:100%;height:100%';
    // The left (commander's) triangular window of the ascent stage, seen from the eye: a
    // dark panel all round, the glass a wide triangle-like trapezoid; the LPD scale is
    // two vertical scribe lines on the inner and outer panes with degree marks.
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
    this.tele.style.cssText = 'position:absolute;right:24px;bottom:24px;background:rgba(8,10,8,0.82);padding:10px 14px;border-radius:8px;border:1px solid #2f3a2c;min-width:230px';
    this.caption = document.createElement('div');
    this.caption.style.cssText = 'position:absolute;left:50%;top:8%;transform:translateX(-50%);max-width:70%;text-align:center;background:rgba(0,0,0,0.6);padding:8px 14px;border-radius:8px;color:#fff;font:500 16px/1.4 system-ui,sans-serif;opacity:0;transition:opacity .4s';
    const hint = document.createElement('div');
    hint.style.cssText = 'position:absolute;left:24px;bottom:24px;background:rgba(0,0,0,0.55);padding:6px 10px;border-radius:8px;color:#ddd;font:500 13px system-ui,sans-serif';
    hint.textContent = t('landHint');
    this.overlay.append(this.windowSvg, this.tele, this.caption, hint);
    document.body.appendChild(this.overlay);
    this.say(t('landStart'));
  }

  private capTimer = 0;
  private say(text: string): void {
    this.caption.textContent = text;
    this.caption.style.opacity = '1';
    this.capTimer = 4.5;
  }

  toggleView(): void {
    this.view = this.view === 'cabin' ? 'outside' : 'cabin';
  }

  /** Advance; places the LM. */
  update(dt: number): void {
    if (this.done) return;
    this.t += dt;
    const s = state(this.t);
    const pos = this.site.clone().addScaledVector(this.east, s.r);
    pos.y = this.site.y + s.h;
    this.lm.position.copy(pos);
    // Thrust direction: the acceleration plus gravity (body +Y along it).
    const acc = new THREE.Vector3(this.east.x * s.ar, s.ah + G_MOON, this.east.z * s.ar).normalize();
    const align = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), acc);
    this.lm.quaternion.copy(align).multiply(this.yawQ);
    // Dust: from ~60 ft down, thickening as the engine nears the ground; gone at cutoff
    // (no air: the grains fly ballistically and the sheet vanishes at once).
    const amt = this.t < LANDING_T ? THREE.MathUtils.clamp(1 - (s.h - 2) / 18, 0, 1) : 0;
    this.dustU.uAmt.value = amt;
    this.dustU.uTime.value += dt;
    this.dustU.uCenter.value.copy(this.site);
    this.dust.position.set(pos.x, this.terrain.height(pos.x, pos.z) + 0.35, pos.z);
    this.dust.visible = amt > 0.01;
    // Telemetry (the DSKY and tapes the LMP read out).
    const ft = Math.max(0, s.h * FT), rate = -s.vh * FT, fwd = -s.vr * FT;
    const fuel = Math.max(0, 9.5 - this.t * 0.032);
    this.tele.innerHTML = `<div style="color:#9fc;letter-spacing:.08em">FALCON · ${this.t < 95 ? 'P64' : this.t < LANDING_T ? 'P66' : 'P68'}</div>` +
      `ALT &nbsp;<b>${Math.round(ft).toString().padStart(5)}</b> ft<br>ALT RATE <b>${rate.toFixed(1)}</b> ft/s<br>FWD VEL &nbsp;<b>${fwd.toFixed(0)}</b> ft/s<br>DESC PROP <b>${fuel.toFixed(1)}</b> %`;
    // Callouts at altitudes.
    for (const a of [5000, 3000, 2000, 1000, 500, 300, 200, 100, 60, 30]) {
      if (ft <= a && !this.said.has(a)) {
        this.said.add(a);
        this.say(t('landCall').replace('{a}', String(a)).replace('{r}', rate.toFixed(0)).replace('{f}', fwd.toFixed(0)) + (a === 60 ? ` ${t('landDust')}` : ''));
      }
    }
    if (this.t >= LANDING_T - 1.2 && !this.said.has(-1)) {
      this.said.add(-1);
      this.say(t('landContact'));
    }
    if (this.t >= LANDING_T + 3 && !this.said.has(-2)) {
      this.said.add(-2);
      this.say(t('landFalcon'));
    }
    if (this.t >= LANDING_T + 9) this.finish();
    this.capTimer -= dt;
    if (this.capTimer <= 0) this.caption.style.opacity = '0';
    this.windowSvg.style.display = this.view === 'cabin' ? '' : 'none';
  }

  /** Camera: the commander's eye at the left window, or a slow orbit outside. */
  camera(cam: THREE.PerspectiveCamera, dt: number): void {
    const lm = this.lm;
    lm.updateMatrixWorld(true);
    if (this.view === 'cabin') {
      // Eye ~ 0.5 m left of the centre line, behind the forward windows (~5.1 m up).
      const eye = new THREE.Vector3(0.45, 5.1, 1.05).applyMatrix4(lm.matrixWorld);
      cam.position.copy(eye);
      // Looking where the LPD points: at the landing site, held in the lower window.
      const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(lm.quaternion).setY(0).normalize();
      const toSite = this.site.clone().sub(eye);
      const look = toSite.lengthSq() > 25 ? toSite.normalize() : fwd.clone().setY(-0.6).normalize();
      // Not straight at the site: a little above, as through the window over the LPD line.
      const dir = look.clone().lerp(fwd, 0.25).normalize();
      dir.y += 0.12;
      // The windows look forward and down, not straight down: at most ~40 deg below the
      // horizon (over the last metres the site is under the LM, out of sight).
      const h = Math.hypot(dir.x, dir.z) || 1e-3;
      const minY = -Math.tan(THREE.MathUtils.degToRad(40)) * h;
      if (dir.y < minY) dir.y = minY;
      cam.up.set(0, 1, 0);
      cam.lookAt(eye.clone().add(dir));
      cam.fov = 62;
      cam.layers.disable(1);
    } else {
      this.orbit += dt * 0.06;
      const p = lm.position;
      const d = 28 + Math.min(60, Math.max(0, (p.y - this.site.y) * 0.25));
      const a = -0.9 + Math.sin(this.orbit) * 0.5;
      cam.position.set(p.x + Math.sin(a) * d, p.y + 3 + Math.min(12, (p.y - this.site.y) * 0.1), p.z + Math.cos(a) * d);
      const gy = this.terrain.height(cam.position.x, cam.position.z) + 1.5;
      if (cam.position.y < gy) cam.position.y = gy;
      cam.up.set(0, 1, 0);
      cam.lookAt(p.x, p.y + 3.5, p.z);
      cam.fov = 50;
      cam.layers.enable(1);
    }
    cam.near = 0.1;
    cam.updateProjectionMatrix();
  }

  /** Skip to the touchdown. */
  skip(): void {
    if (this.t < LANDING_T - 3) this.t = LANDING_T - 3;
    else this.finish();
  }

  finish(): void {
    if (this.done) return;
    this.done = true;
    this.lm.position.copy(this.site);
    this.lm.quaternion.copy(this.yawQ);
    this.lm.traverse((o) => o.layers.set(0));
    this.scene.remove(this.dust);
    this.dust.geometry.dispose();
    this.overlay.remove();
    this.onDone?.();
  }
}
