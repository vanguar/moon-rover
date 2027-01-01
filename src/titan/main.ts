import { TOUCH } from '../venus/device';
import * as THREE from 'three';
import { ITCH } from '../platform';
import { loadTelegram, setupWebApp } from '../telegram';
import { Splash } from './splash';
import { Pace } from '../venus/pace';
import { setupPaywall } from '../venus/paywall';
import { setupExit } from '../venus/exit';
import { stick } from '../venus/stick';
import { Craft, HARD, HOLDS, WARMTHS } from './craft';
import { Ground } from './ground';
import { type Aim, Mission } from './mission';
import { current, EDGE, flood, halfWidth, liquidY, PLACES, riverX, SEA, START } from './plan';
import { Puffs } from './puffs';
import { Ripples } from './ripples';
import { BLOBS, groundMaterial, rainMaterial, shared, skyMaterial } from './shaders';
import { Saturn } from './saturn';
import { TitanSound } from './sound';
import { Station } from './station';
import { Stones } from './stones';
import { type Key, T } from './texts';
import { KIND, Tracks } from './tracks';
import { nearness, Water } from './water';
import { RAIN, Weather } from './weather';

/** Titan (titan.html): the Huygens landing site, a machine that walks, leaps, glides and floats, and a storm. */
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.outputColorSpace = THREE.LinearSRGBColorSpace; // the shaders write display values
renderer.toneMapping = THREE.NoToneMapping;
document.body.prepend(renderer.domElement);
const canvas = renderer.domElement, el = (id: string) => document.getElementById(id)!;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(62, 1, 0.08, 20000);

const ground = new Ground();

// Nested square grids round the camera, each twice as coarse as the one inside it; the rims slide onto the coarser one.
const HALF = TOUCH ? 40 : 56, CELL0 = 0.14, LEVELS = 12;
const grid = new THREE.BufferGeometry(), frameGrid = new THREE.BufferGeometry();
{
  const n = HALF * 2 + 1, pos = new Float32Array(n * n * 3), idx: number[] = [], outer: number[] = [], hole = HALF / 2 - 2;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) pos.set([i - HALF, 0, j - HALF], (j * n + i) * 3);
  const inside = (i: number) => i - HALF >= -hole && i + 1 - HALF <= hole;
  for (let j = 0; j < n - 1; j++)
    for (let i = 0; i < n - 1; i++) {
      const a = j * n + i, quad = [a, a + n, a + 1, a + 1, a + n, a + n + 1];
      idx.push(...quad);
      if (!inside(i) || !inside(j)) outer.push(...quad);
    }
  grid.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  grid.setIndex(idx);
  frameGrid.setAttribute('position', grid.getAttribute('position'));
  frameGrid.setIndex(outer);
}
const rings = Array.from({ length: LEVELS }, (_, l) => {
  const m = new THREE.Mesh(l ? frameGrid : grid, groundMaterial());
  m.frustumCulled = false;
  const u = (m.material as THREE.ShaderMaterial).uniforms;
  u.uCell.value = CELL0 * 2 ** l;
  u.uHalf.value = HALF * CELL0 * 2 ** l;
  scene.add(m);
  return u;
});
function placeRings(x: number, z: number): void {
  let cx0 = 0, cz0 = 0, half0 = 0;
  for (const u of rings) {
    const s = u.uCell.value * 2, cx = Math.round(x / s) * s, cz = Math.round(z / s) * s;
    u.uCtr.value.set(cx, cz);
    u.uInner.value.set(cx0, cz0, half0, 0);
    cx0 = cx;
    cz0 = cz;
    half0 = u.uHalf.value;
  }
}

const ripples = new Ripples(), splash = new Splash(liquidY, (x, z) => ground.height(x, z), ripples), water = new Water(), saturn = new Saturn(), tracks = new Tracks((x, z) => ground.height(x, z));
scene.add(water.mesh, splash.group);
const sky = new THREE.Mesh(new THREE.SphereGeometry(10, 32, 16), skyMaterial());
sky.frustumCulled = false;
sky.renderOrder = 1;
scene.add(sky);

const stones = new Stones(ground), craft = new Craft(ground, stones), station = new Station(ground), weather = new Weather(), puffs = new Puffs();
scene.add(stones.group, craft.group, station.mesh, station.rope, puffs.points);
const rain = (() => {
  const n = TOUCH ? 2600 : 6500, d = new Float32Array(n * 4).map(() => Math.random()), g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  g.setAttribute('aDrop', new THREE.BufferAttribute(d, 4));
  const p = new THREE.Points(g, rainMaterial());
  p.frustumCulled = false;
  p.renderOrder = 6;
  scene.add(p);
  return p;
})();

let volume = 0.8;
try {
  volume = (JSON.parse(localStorage.getItem('moon-rover-settings') ?? '{}') as { volume?: number }).volume ?? volume; // as set in the game
} catch {
  /* storage unavailable */
}
const sound = new TitanSound(volume);
const fact = el('fact');
let factFor = 0;
function say(text: string, seconds: number): void {
  fact.textContent = text;
  factFor = seconds;
}
/** A remark that waits for its turn and is not made again soon. */
const remarked = new Map<string, number>();
function remark(key: Key, every: number): void {
  const now = performance.now() / 1000;
  if (factFor > 0 || (remarked.get(key) ?? -1e9) + every > now) return;
  remarked.set(key, now);
  say(T(key), 6);
}

const rnd = () => Math.random() - 0.5;
const heading = () => (craft.speed > 0.15 ? Math.atan2(craft.vel.x, craft.vel.z) : craft.yaw);
craft.onStep = (p, liquid, depth) => {
  if (depth > 0) tracks.add(p.x, p.z, heading(), 0.265, depth, Math.min(1, craft.speed / 3));
  // Under the liquid it stirs up the mud of the bed.
  if (liquid) return ripples.hit(p.x, p.z, 0.34, 0, 0, 0.55 * (1 - ground.kind(p.x, p.z, 2)));
  if (depth > 0 && craft.speed > 1) splash.clods(p.x, p.y, p.z, Math.round(2 + 3 * craft.speed), 0.25 + 0.22 * craft.speed, { x: craft.vel.x * 0.3, z: craft.vel.z * 0.3 });
  sound.step(ground.kind(p.x, p.z, 1) > 0.5 ? 'sand' : ground.kind(p.x, p.z, 2) > 0.5 || ground.kind(p.x, p.z, 0) > 0.6 ? 'ice' : 'soil', Math.min(1, craft.speed / 3));
  if (weather.wet < 0.3 && Math.random() < 0.5) puffs.add(p.x, p.y + 0.04, p.z, rnd() * 0.2, 0.12, rnd() * 0.2, 0.10, 0.16, 1.8, true);
};
/** A foot out of the liquid pulls some of it up; then it drips. */
const wet = [0, 0, 0, 0, 0, 0];
craft.onSplash = (p, speed, along) => {
  if (speed < 0.15) return;
  // (In a film a few centimetres deep there is less to throw.)
  const deep = 0.35 + 0.65 * Math.min(1, craft.depth(p.x, p.z) / 0.12);
  splash.crown(p.x, p.z, 0.25 + 0.10 * craft.puff, speed * deep, along);
  sound.splash(Math.min(1, 0.06 + 0.17 * speed * deep));
};
craft.onLift = (p, speed, along) => splash.crown(p.x, p.z, 0.20, 0.10 + 0.24 * speed, along);
craft.onPush = (p) => {
  // The claws tear a little out with them.
  if (craft.speed > 0.9 && craft.depth(p.x, p.z) < 0.02 && ground.kind(p.x, p.z, 2) < 0.5) splash.clods(p.x, p.y, p.z, Math.round(1 + 2.5 * craft.speed), 0.35 + 0.25 * craft.speed, { x: craft.vel.x * 0.35, z: craft.vel.z * 0.35 });
};
craft.onLand = (hard, liquid) => {
  if (liquid) {
    sound.splash(Math.min(1, hard / 4));
    splash.crown(craft.pos.x, craft.pos.z, 0.42, 0.3 + 0.8 * hard, craft.vel);
  } else {
    sound.land(hard);
    for (const l of craft.legs) {
      const soft = 1 - 0.8 * ground.kind(l.p.x, l.p.z, 2);
      tracks.add(l.p.x, l.p.z, heading(), 0.28, (0.014 + 0.010 * hard) * soft, Math.min(1, craft.speed / 3));
      splash.clods(l.p.x, l.p.y, l.p.z, Math.round(5 * hard * soft), 0.3 + 0.3 * hard, { x: craft.vel.x * 0.3, z: craft.vel.z * 0.3 });
    }
  }
  for (let i = 0; i < 6 + 3 * hard; i++) {
    const a = Math.random() * 6.283, r = 0.7 + 0.5 * Math.random(), y = Math.max(liquidY(craft.pos.x, craft.pos.z), ground.height(craft.pos.x, craft.pos.z));
    puffs.add(craft.pos.x + Math.cos(a) * r, y + 0.06, craft.pos.z + Math.sin(a) * r, Math.cos(a) * hard * 0.3, 0.3 + 0.25 * hard, Math.sin(a) * hard * 0.3, 0.16, 0.30, 1.8, !liquid && weather.wet < 0.4, liquid ? 1.35 : 0);
  }
  if (hard > HARD) {
    craft.core = Math.max(0.02, craft.core - 0.025 * hard);
    if (!liquid) remark('hardLand', 20);
  }
};
craft.onLeap = (power) => sound.leap(power);
craft.onFlap = () => sound.flap();
craft.onCrack = () => {
  sound.crack();
  for (const l of craft.legs) puffs.add(l.p.x, l.p.y + 0.05, l.p.z, rnd(), 0.4, rnd(), 0.12, 0.35, 1.2);
};

saturn.onMeteor = () => begun && mission.state === 'off' && remark('meteorFact', 1e9);
const mission = new Mission(craft, ground, weather, station, camera, say);
craft.place(START.x, START.z, START.yaw);
for (const id of ['go', 'stroll']) el(id).addEventListener('click', () => tracks.clear());

// ---- controls ----
let begun = false;
for (const t of ['pointerdown', 'pointerup', 'keydown']) window.addEventListener(t, () => {
  begun = true;
  sound.start();
});
document.addEventListener('visibilitychange', () => (document.hidden ? sound.suspend() : begun && sound.start()));
const orbit = { yaw: 0, pitch: 0.16, dist: 5.6 };
let aligning = false, run = false, auto = false, lampWish: boolean | null = null, lampOn = false;
const button = (id: string, title: Key | null, act: () => void) => {
  const b = el(id) as HTMLButtonElement;
  if (title) {
    b.title = T(title);
    b.setAttribute('aria-label', T(title));
  }
  b.addEventListener('click', () => {
    act();
    b.blur();
  });
  return b;
};
const press = (b: HTMLElement, on: boolean) => {
  b.classList.toggle('on', on);
  b.setAttribute('aria-pressed', String(on));
};
setupExit();
const mute = button('mute', 'sound', () => mute.classList.toggle('off', (sound.muted = !sound.muted)));
const lampButton = button('lamp', 'lampButton', () => (lampWish = !lampOn));
const alignButton = button('align', 'alignButton', () => {
  aligning = true;
  orbit.yaw = Math.atan2(Math.sin(orbit.yaw), Math.cos(orbit.yaw));
});
const runButton = button('run', null, () => press(runButton, (run = !run)));
const autoButton = button('auto', 'autoButton', () => {
  if (!auto && !leadTo) return say(T('apNone'), 4);
  setAuto(!auto, auto ? 'apOff' : 'apOn');
});
function setAuto(on: boolean, why: Key): void {
  auto = on;
  aside = 0;
  press(autoButton, on);
  if (why !== 'apArrived' || factFor <= 0) say(T(why), 4);
}
const NAMES = { hull: ['heatHull', 'saidHull'], drives: ['heatDrives', 'saidDrives'], feet: ['heatFeet', 'saidFeet'] } as const;
const warmth = button('warmth', null, () => {
  craft.warmth = WARMTHS[(WARMTHS.indexOf(craft.warmth) + 1) % WARMTHS.length];
  say(T(NAMES[craft.warmth][1]), 5);
});
const leap = el('leap');
leap.addEventListener('pointerdown', (e) => {
  leap.setPointerCapture(e.pointerId);
  leap.classList.add('on');
  if (playing()) craft.press();
});
for (const t of ['pointerup', 'pointercancel']) leap.addEventListener(t, () => {
  leap.classList.remove('on');
  craft.release();
});
const keys = new Set<string>();
const TAPS: Record<string, HTMLElement> = { KeyM: mute, KeyL: lampButton, KeyG: autoButton, KeyV: alignButton, KeyT: warmth };
window.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && !(e.target instanceof HTMLButtonElement)) e.preventDefault();
  if (e.repeat) return;
  keys.add(e.code);
  TAPS[e.code]?.click();
  if (e.code === 'Space' && playing()) craft.press();
});
window.addEventListener('keyup', (e) => {
  keys.delete(e.code);
  if (e.code === 'Space') craft.release();
});
window.addEventListener('blur', () => {
  keys.clear();
  craft.release();
});
window.addEventListener('contextmenu', (e) => TOUCH && e.preventDefault());
// Drag to look, two fingers to come closer.
const fingers = new Map<number, { x: number; y: number }>();
const zoom = (d: number) => (orbit.dist = Math.max(2.4, Math.min(26, d)));
canvas.addEventListener('pointerdown', (e) => {
  fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  canvas.setPointerCapture(e.pointerId);
});
for (const t of ['pointerup', 'pointercancel'] as const) canvas.addEventListener(t, (e) => fingers.delete(e.pointerId));
canvas.addEventListener('pointermove', (e) => {
  const p = fingers.get(e.pointerId);
  if (!p) return;
  const other = [...fingers].find(([id]) => id !== e.pointerId)?.[1];
  if (other) zoom((orbit.dist * Math.max(20, Math.hypot(p.x - other.x, p.y - other.y))) / Math.max(20, Math.hypot(e.clientX - other.x, e.clientY - other.y)));
  else {
    aligning = false;
    orbit.yaw -= (e.clientX - p.x) * 0.005;
    orbit.pitch = Math.max(-0.42, Math.min(1.4, orbit.pitch + (e.clientY - p.y) * 0.004));
  }
  p.x = e.clientX;
  p.y = e.clientY;
});
window.addEventListener('wheel', (e) => void zoom(orbit.dist * (1 + e.deltaY * 0.001)), { passive: true });

const pace = new Pace(renderer, TOUCH ? Math.min(devicePixelRatio, 1.3) : 1.1, TOUCH ? 0.7 : 0.6, TOUCH ? Math.min(devicePixelRatio, 2) : Math.max(1.5, Math.min(devicePixelRatio, 1.75)));
/** Pixels per metre at a metre's distance, for the round points. */
function points(): void {
  const s = canvas.height / (2 * Math.tan((camera.fov * Math.PI) / 360));
  for (const p of [rain, puffs.points]) (p.material as THREE.ShaderMaterial).uniforms.uScale.value = s;
  splash.scale = s;
}
function resize(): void {
  renderer.setPixelRatio(pace.ratio);
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.fov = camera.aspect >= 1 ? 62 : Math.min(88, 62 / Math.sqrt(camera.aspect));
  camera.updateProjectionMatrix();
  points();
}
window.addEventListener('resize', resize);
resize();
el('info').innerHTML = `<b>${T(SEA ? 'ligeiaTitle' : 'title')}</b> · ${T('note')}<br>${T('keys')}<br>${T('keys2')}<br><span id="num"></span>`;
el('core-name').textContent = T('core');
el('drives-name').textContent = T('drives');
warmth.querySelector('span')!.textContent = T('heat');

let pay: { readonly open: boolean } = { open: false };
const playing = () => mission.alive && !pay.open && !craft.dead;

// ---- where to go ----
const seen = new Set<string>();
let leadTo: Aim | null = null, borderTold = 0, guideIn = 0;
const v = new THREE.Vector3(), look = new THREE.Vector3();
function bearing(dx: number, dz: number): number {
  camera.getWorldDirection(look);
  const e = camera.matrixWorld.elements;
  return Math.atan2(dx * e[0] + dz * e[2], (look.x * dx + look.z * dz) / (Math.hypot(look.x, look.z) || 1));
}
const navArrow = el('navarrow'), navFar = navArrow.querySelector('span')!, mark = el('mark');
function guide(dt: number): void {
  factFor -= dt;
  borderTold -= dt;
  fact.classList.toggle('on', factFor > 0);
  const p = craft.pos;
  if ((guideIn -= dt) <= 0) {
    guideIn = 0.25;
    leadTo = mission.target;
    if (mission.state === 'off') {
      let bd = 1e9;
      for (const q of PLACES) {
        const d = Math.hypot(q.x - p.x, q.z - p.z);
        if (seen.has(q.id)) continue;
        if (d < q.r) {
          if (factFor > 0) continue;
          seen.add(q.id);
          say(T(`${q.id}Fact`), 9);
        } else if (d < bd) {
          bd = d;
          leadTo = { x: q.x, z: q.z, r: Math.min(5, q.r), name: T(q.id) };
        }
      }
    }
    if (leadTo) navFar.textContent = `${Math.round(Math.hypot(leadTo.x - p.x, leadTo.z - p.z))} ${T('m')}`;
  }
  const to = leadTo, dx = to ? to.x - p.x : 0, dz = to ? to.z - p.z : 0, far = Math.hypot(dx, dz), on = !!to && begun && mission.alive && far > to.r;
  navArrow.classList.toggle('on', on && !mission.subject);
  mark.classList.toggle('on', on);
  if (!to || !on) return;
  navArrow.style.setProperty('--rot', `${bearing(dx, dz)}rad`);
  v.set(to.x, Math.max(ground.height(to.x, to.z), liquidY(to.x, to.z)) + 1.6, to.z).project(camera);
  const shown = v.z < 1 && Math.abs(v.x) < 0.95 && Math.abs(v.y) < 0.9;
  mark.style.transform = shown ? `translate(${((v.x + 1) / 2) * innerWidth}px, ${((1 - v.y) / 2) * innerHeight}px)` : 'translate(-99px, -99px)';
}
/** Which way the autopilot turns off now, radians: kept a while, so as not to waver. */
let aside = 0;
/** What stands in the way along a heading: slopes too steep to climb, the station. */
function hindrance(yaw: number, far: number): number {
  const s = Math.sin(yaw), c = Math.cos(yaw), p = craft.pos, reach = Math.min(18, far);
  const block = !station.tied && !!leadTo && Math.hypot(leadTo.x - station.pos.x, leadTo.z - station.pos.z) > 4;
  let bad = 0, before = ground.height(p.x, p.z);
  for (let d = 1.5; d <= reach; d += 1.5) {
    const x = p.x + s * d, z = p.z + c * d, h = ground.height(x, z), climb = (h - before) / 1.5;
    bad += Math.max(0, climb - 0.8 * HOLDS) * 5 * (1 - d / 26);
    if (block && Math.hypot(x - station.pos.x, z - station.pos.z) < 2.6) bad += 2;
    before = h;
  }
  return bad;
}
/** The autopilot: at the arrow, round whatever is in the way. */
function steer(f: number, s: number): void {
  if (Math.abs(f) + Math.abs(s) > 0.15 || craft.dead) return setAuto(false, 'apOff');
  if (!leadTo) return setAuto(false, 'apNone');
  const dx = leadTo.x - craft.pos.x, dz = leadTo.z - craft.pos.z, far = Math.hypot(dx, dz);
  if (far < leadTo.r * 0.8) return setAuto(false, 'apArrived');
  let way = Math.atan2(dx, dz);
  let best = 1e9, pick = 0;
  for (let k = -5; k <= 5; k++) {
    const off = k * 0.3, cost = hindrance(way + off, far) + 0.55 * Math.abs(off) + 0.35 * Math.abs(off - aside);
    if (cost < best) {
      best = cost;
      pick = off;
    }
  }
  aside = pick;
  way += aside;
  const turn = Math.atan2(Math.sin(way - craft.yaw), Math.cos(way - craft.yaw));
  craft.cmd.turn = Math.max(-1, Math.min(1, turn * 2));
  craft.cmd.fwd = Math.abs(turn) > 1 ? 0.15 : Math.min(1, 0.3 + far / 5);
}
function command(dt: number): void {
  const f = Math.max(-1, Math.min(1, Number(keys.has('KeyW') || keys.has('ArrowUp')) - Number(keys.has('KeyS') || keys.has('ArrowDown')) + stick.y));
  const s = Math.max(-1, Math.min(1, Number(keys.has('KeyD') || keys.has('ArrowRight')) - Number(keys.has('KeyA') || keys.has('ArrowLeft')) + stick.x)), c = craft.cmd;
  c.pace = run || keys.has('ShiftLeft') || keys.has('ShiftRight') || (auto && mission.state === 'run') ? 3 : 1.5;
  c.fwd = playing() ? (craft.mode === 'air' ? f : f < 0 ? f * 0.6 : f) : 0;
  c.turn = playing() ? -s : 0;
  if (auto && playing()) steer(f, s);
  // The edge of the map turns it back; the station cannot be walked through.
  const p = craft.pos;
  for (const k of ['x', 'z'] as const) {
    if (Math.abs(p[k]) < EDGE) continue;
    craft.vel[k] -= Math.sign(p[k]) * (Math.abs(p[k]) - EDGE + 1) * 3 * dt;
    if (borderTold <= 0) {
      borderTold = 15;
      say(T('border'), 6);
    }
  }
  const dx = p.x - station.pos.x, dz = p.z - station.pos.z, d = Math.hypot(dx, dz) || 1, low = p.y - station.pos.y < 1.5;
  if (low && d < 1.75) {
    p.x += (dx / d) * (1.75 - d) * Math.min(1, dt * 12);
    p.z += (dz / d) * (1.75 - d) * Math.min(1, dt * 12);
  }
}

// ---- camera ----
const aim = new THREE.Vector3(), eye = new THREE.Vector3();
let camYaw = craft.yaw, reach = orbit.dist;
function chase(dt: number): void {
  if (aligning) {
    const k = 1 - Math.exp(-dt * 5);
    orbit.yaw -= orbit.yaw * k;
    orbit.pitch += (0.16 - orbit.pitch) * k;
    if (Math.abs(orbit.yaw) + Math.abs(orbit.pitch - 0.16) < 0.01) aligning = false;
  }
  camYaw += Math.atan2(Math.sin(craft.yaw - camYaw), Math.cos(craft.yaw - camYaw)) * (1 - Math.exp(-dt * 3));
  // (With the wings open it draws back to show them.)
  const want = orbit.dist * (1 + 0.55 * craft.wings);
  reach += (want - reach) * (1 - Math.exp(-dt * 2.5));
  v.set(craft.pos.x, craft.pos.y + 0.35, craft.pos.z);
  if (aim.distanceToSquared(v) > 400) aim.copy(v);
  aim.x = v.x;
  aim.z = v.z;
  aim.y += (v.y - aim.y) * (1 - Math.exp(-dt * 9));
  const a = camYaw + Math.PI + orbit.yaw, cp = Math.cos(orbit.pitch);
  // Closer rather than into a hillside.
  let r = reach;
  const at = (d: number) => eye.set(aim.x + Math.sin(a) * cp * d, aim.y + 0.25 + Math.sin(orbit.pitch) * d, aim.z + Math.cos(a) * cp * d);
  const over = () => eye.y - Math.max(ground.height(eye.x, eye.z), liquidY(eye.x, eye.z)) - 0.32;
  for (let d = 1.4; d < reach; d += 0.6) {
    at(d);
    if (over() < -1.1) {
      r = Math.max(1.4, d - 0.6);
      break;
    }
  }
  at(r);
  eye.y -= Math.min(0, over());
  camera.position.copy(eye);
  // Low down the view goes past the machine, up into the sky.
  camera.lookAt(v.copy(aim).setY(aim.y + 0.35 + Math.max(0, 0.16 - orbit.pitch) * r * 1.2));
}

// ---- light, sound, dials ----
let shine = 0, steam = 0, drizzle = 0;
function effects(dt: number, time: number): void {
  shared.uTime.value = time;
  const blobs = shared.uBlob.value, p = craft.pos;
  blobs[0].set(p.x, p.y, p.z, 0.44);
  craft.legs.forEach((l, i) => blobs[1 + i].set(l.p.x, l.p.y + 0.10, l.p.z, 0.20));
  blobs[7].set(station.pos.x, station.pos.y + 0.26, station.pos.z, 0.56);
  blobs[8].set(p.x, p.y + 0.3, p.z, 0.02 + 1.35 * craft.wings);
  const dark = shared.uStorm.value.x > 0.8;
  const on = !craft.dead && (lampWish ?? dark);
  if (on !== lampOn) press(lampButton, (lampOn = on));
  shine += (Number(on) - shine) * (1 - Math.exp(-dt * 5));
  v.set(0, 0.13, 0.78).applyQuaternion(craft.quat).add(p);
  shared.uLamp.value.set(v.x, v.y, v.z, shine < 0.01 ? 0 : shine);
  shared.uLampDir.value.set(0, -0.16, 1).normalize().applyQuaternion(craft.quat);
  rain.visible = weather.rain > 0.01;
  // Warm feet on damp ground smoke; the generator smokes in the rain.
  const hot = craft.warmth === 'feet' && craft.mode !== 'air' ? 5 + 60 * craft.sink : 0;
  for (steam += dt * hot; steam > 1; steam--) {
    const l = craft.legs[Math.floor(Math.random() * 6)];
    puffs.add(l.p.x + rnd() * 0.4, l.p.y + 0.05, l.p.z + rnd() * 0.4, rnd() * 0.2, 0.35 + 1.5 * craft.sink, rnd() * 0.2, 0.12 + 0.3 * craft.sink, 0.22 + craft.sink, 2.4);
  }
  for (drizzle += dt * (weather.rain * 7 + (craft.mode === 'liquid' ? 9 : 0)) * 2 * Math.random(); drizzle > 1; drizzle--) {
    v.set(rnd() * 0.2, 0.16, -0.95 + rnd() * 0.2).applyQuaternion(craft.quat).add(p);
    puffs.add(v.x, v.y, v.z, rnd() * 0.25, 0.25 + 0.4 * Math.random(), rnd() * 0.25, 0.10 + 0.16 * Math.random(), 0.11, 1.6 + 2 * Math.random());
  }
  // Spray where the head of the river tumbles over the stones.
  if (flood.depth > 0.05 && flood.front < 262 && Math.abs(flood.front - camera.position.z) < 70 && Math.random() < dt * 26) {
    const z = flood.front - 1 - Math.random() * 5, x = riverX(z) + rnd() * 1.7 * halfWidth(z), y = liquidY(x, z), g = ground.height(x, z);
    if (y > g) puffs.add(x, y + 0.1, z, rnd(), 0.7 + Math.random(), 1.4, 0.35, 0.25, 1.6, false, 1.35);
  }
  craft.legs.forEach((l, i) => {
    const above = l.p.y - liquidY(l.p.x, l.p.z);
    if (above < 0.03) wet[i] = 1;
    else if (wet[i] > 0.05 && above < 40) {
      wet[i] *= Math.exp(-dt * 0.9);
      for (let n = dt * 46 * wet[i]; n > 0 && Math.random() < n; n--) {
        const a = Math.random() * 6.283;
        splash.drop(l.p.x + 0.25 * Math.sin(a), l.p.y - 0.02, l.p.z + 0.25 * Math.cos(a), craft.vel.x * 0.5, 0, craft.vel.z * 0.5, 0.0028 + 0.0026 * Math.random(), 0, l.p.y + 0.2);
      }
    }
  });
  if (!mission.paused) splash.update(Math.min(0.05, dt) * check.fast, weather.wind);
  // What of the machine is in the liquid, and how deep.
  craft.legs.forEach((l, i) => {
    const dip = liquidY(l.p.x, l.p.z) - l.p.y;
    ripples.bodies[i].set(l.p.x, l.p.z, 0.25 * (1 + 0.5 * craft.puff), dip > 0 && dip < 3 ? Math.min(0.10, dip) * (0.45 + 0.55 * Math.exp(-3 * Math.max(0, dip - 0.15))) : 0);
  });
  const belly = liquidY(p.x, p.z) - (p.y - 0.26);
  ripples.bodies[6].set(p.x, p.z, 0.44, belly > 0 && belly < 3 ? Math.min(0.09, belly) : 0);
  ripples.update(renderer, dt, p.x, p.z, Math.hypot(camera.position.x - p.x, camera.position.z - p.z) < 60);
  if (station.tied && Math.hypot(station.pos.x - groove.x, station.pos.z - groove.z) > 0.42) {
    tracks.add(station.pos.x, station.pos.z, Math.atan2(station.pos.x - groove.x, station.pos.z - groove.z), 0.44, 0.045, 0, KIND.groove);
    groove.x = station.pos.x;
    groove.z = station.pos.z;
  }
  craft.damp = weather.wet;
  tracks.update(renderer, dt, p.x, p.z, weather.rain);
  puffs.update(dt, weather.wind);
  let work = 0;
  for (const l of craft.legs) if (!l.down && craft.mode === 'ground') work += 0.4 * Math.sin(Math.PI * l.t);
  sound.update(weather.wind.gust, weather.rain, nearness(p.x, p.z), craft.mode === 'air' ? craft.vel.length() * (0.3 + 0.7 * craft.wings) : 0, Math.min(1, work));
}
const groove = { x: 0, z: 0 };
let dialsIn = 0;
function dials(dt: number): void {
  if ((dialsIn -= dt) > 0) return;
  dialsIn = 0.15;
  const core = el('m-heat');
  core.style.width = `${craft.core * 100}%`;
  core.classList.toggle('hot', craft.core < 0.3);
  el('m-temp').textContent = `${Math.round(-70 + 88 * craft.core)} °C`;
  el('m-drives').style.width = `${craft.drives * 100}%`;
  warmth.querySelector('b')!.textContent = T(NAMES[craft.warmth][0]);
  leap.textContent = T(craft.mode === 'air' ? (craft.wings > 0.4 ? 'beat' : 'open') : 'leap');
  const f = el('finder');
  f.classList.toggle('on', !!mission.subject);
  f.classList.toggle('good', !!mission.subject && mission.framed);
  if (craft.dead) return;
  if (craft.core < 0.3 && craft.warmth !== 'hull') remark('cold', 25);
  if (craft.stuck > 0.45) remark('stuckNow', 40);
  if (craft.sink > 0.12) remark('sinking', 30);
  if (mission.state === 'off') {
    if (weather.clock > RAIN + 1 && weather.clearing === 0) remark('rainFact', 1e9);
    if (!SEA && weather.river > 30) remark('floodFact', 1e9);
    if (weather.clock > 6 && weather.clock < 14) remark('moonsFact', 1e9);
  }
}

/** The picture asked for: this very frame, small and in the station's own amber greys. */
const print = el('print');
function expose(): void {
  const c = document.createElement('canvas'), W = (c.width = 360), H = (c.height = 240), g = c.getContext('2d', { willReadFrequently: true })!;
  const k = Math.min(canvas.width / W, canvas.height / H) * 0.86, w = W * k, h = H * k;
  g.drawImage(canvas, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h, 0, 0, W, H);
  const d = g.getImageData(0, 0, W, H);
  for (let i = 0; i < d.data.length; i += 4) {
    const x = (i / 4) % W, y = Math.floor(i / 4 / W), l = 0.45 * d.data[i] + 0.45 * d.data[i + 1] + 0.1 * d.data[i + 2];
    const e = Math.max(0, Math.min(255, (l - 62) * 1.55 + 14 * rnd())) * (1 - 0.35 * (((x - W / 2) / W) ** 2 + ((y - H / 2) / H) ** 2) * 2);
    d.data.set([e, e * 0.83, e * 0.60], i);
  }
  g.putImageData(d, 0, 0);
  const copy = document.createElement('canvas');
  copy.width = W;
  copy.height = H;
  copy.getContext('2d')!.drawImage(c, 0, 0);
  print.replaceChildren(copy);
  print.classList.add('on');
  setTimeout(() => print.classList.remove('on'), 4200);
  sound.shutter();
  mission.developed(mission.shutter, c);
}

let last = performance.now(), frames = 0;
const cpu = { ms: 0 };
/** (For the checks: the world runs so many times faster, stands still, or goes on for so many seconds and stands.) */
const check = { fast: 1, hold: false, step: 0 };
/** Seconds the world has run. */
let time = 0;
function live(dt: number): void {
  if (mission.paused || pay.open) return;
  // (Behind the opening panel the place lives, the clock stands.)
  const started = begun && !el('story').classList.contains('on');
  weather.update(dt, started ? mission.pace : 0);
  if (started && mission.state === 'off') {
    // On a stroll the storm comes, the river runs and dries again, over and over.
    if (SEA) {
      // By the sea a shower comes and goes.
      if (weather.clock > RAIN + 26) weather.clearing = Math.min(1, weather.clearing + dt / 70);
      if (weather.clearing >= 1 && weather.wet < 0.02) weather.reset();
    } else if (weather.clock > RAIN + 14) weather.release();
    if (weather.river > 260) weather.clearing = Math.min(1, weather.clearing + dt / 60);
    if (weather.river > 420) {
      weather.reset();
      station.reset();
    }
  }
  command(dt);
  craft.update(dt, weather.wind, weather.rain);
  if (!started) craft.core = 1;
  station.update(dt, craft);
  if (started) mission.update(dt);
}
function frame(now: number): void {
  const t0 = performance.now(), real = Math.max(0, Math.min(0.1, (now - last) / 1000)), dt = check.hold ? 0 : real;
  time += dt;
  if (check.step > 0 && (check.step -= dt) <= 0) check.hold = true;
  last = now;
  if (frames > 3) {
    const changed = pace.update(real);
    if (changed) points();
    const num = el('num');
    if (changed !== null && num) num.textContent = `${craft.speed.toFixed(1)} ${T('speed')} · ${T('up')} ${Math.max(0, craft.height).toFixed(1)} ${T('m')} · ${pace.fps.toFixed(0)} ${T('fps')} ${(pace.ratio * 100).toFixed(0)}%`;
  }
  for (let i = 0; i < check.fast; i++) live(dt);
  chase(dt);
  camera.updateMatrixWorld();
  guide(dt);
  effects(dt, time);
  dials(dt);
  placeRings(camera.position.x, camera.position.z);
  camera.getWorldDirection(look);
  const flat = Math.hypot(look.x, look.z);
  stones.update(camera.position.x, camera.position.z, Math.atan2(look.x, look.z), flat < 0.75 ? 3.2 : Math.atan((Math.tan((camera.fov * Math.PI) / 360) * camera.aspect) / flat));
  saturn.update(renderer, dt, time, look);
  water.reflect(renderer, scene, camera, [sky, rain, puffs.points, splash.group]);
  renderer.render(scene, camera);
  if (mission.shutter) expose();
  frames++;
  cpu.ms += (performance.now() - t0 - cpu.ms) * 0.1;
  requestAnimationFrame(frame);
}
ripples.warm(renderer);
renderer.compile(scene, camera);
requestAnimationFrame(frame);

// Opened from the bot (t.me/RegolithRoverBot/play?startapp=titan).
if (!ITCH) void loadTelegram().then((wa) => {
  if (!wa) return;
  setupWebApp(wa);
  document.body.style.setProperty('--top', '84px'); // under Telegram's own buttons
  pay = setupPaywall(wa, () => frames > 3 && begun);
});

// For tools/titan-*.mjs.
Object.assign(window, {
  titan: {
    craft, mission, weather, station, ground, stones, orbit, camera, pace, cpu, keys, sound, seen, flood, liquidY, current, riverX, BLOBS, info: renderer.info, check, saturn, shared, splash, tracks, ripples, start: START,
    setRatio: (r: number) => { pace.set(r); pace.lock = true; points(); }, isReady: () => frames > 5,
  },
});
