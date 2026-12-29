import { TOUCH } from './device';
import * as THREE from 'three';
import { ITCH } from '../platform';
import { loadTelegram, setupWebApp } from '../telegram';
import { Ground } from './ground';
import { Crust } from './crust';
import { Lake } from './lake';
import { Canyon } from './canyon';
import { caveDist, floorAt, riverD, riverOut, rockD, topAt } from './riverplan';
import { cliffDist, outward, rockHeight } from './cliffplan';
import { Cliffs } from './cliffs';
import { buildLander } from './lander';
import { blow, wind } from './wind';
import { shineOn, sun } from './sun';
import { bakeGrit, COMMON, groundMaterial, LIGHT, occluderMaterial, shared, skyMaterial } from './shaders';
import { Footprints } from './footprints';
import { Stones } from './stones';
import { Mission } from './mission';
import { Voice } from './voice';
import { Autopilot } from './autopilot';
import { drives } from './drives';
import { setupPaywall } from './paywall';
import { PLACES, zone } from './places';
import { Rockfall } from './rockfall';
import { VenusSound } from './sound';
import { T } from './texts';
import { PATIENCE, Walker } from './walker';

/**
 * Trial patch of Venus (venus.html): soil, slabs, sky and light at the Venera 13 site,
 * to be judged against its panorama before anything goes into the game.
 */
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
renderer.outputColorSpace = THREE.LinearSRGBColorSpace; // the shaders write display values
renderer.toneMapping = THREE.NoToneMapping;
document.body.prepend(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(62, 1, 0.03, 20000);
camera.rotation.order = 'YXZ';

const ground = new Ground();
shared.uNear.value = ground.nearTex;
shared.uFar.value = ground.farTex;
shared.uZone.value = ground.zoneTex;
bakeGrit(renderer);

// Nested square grids around the camera, each twice as coarse as the one inside it.
const HALF = TOUCH ? 40 : 48, CELL0 = 0.12, LEVELS = 12;
const grid = new THREE.BufferGeometry(), frameGrid = new THREE.BufferGeometry();
{
  const n = HALF * 2 + 1, pos = new Float32Array(n * n * 3), idx: number[] = [], outer: number[] = [];
  // (The rings but the innermost have a hole where the finer one lies: drawn there, each would be worked out only to be thrown away.)
  const hole = HALF / 2 - 3, inside = (i: number) => Math.min(Math.abs(i - HALF), Math.abs(i + 1 - HALF)) < hole && Math.max(Math.abs(i - HALF), Math.abs(i + 1 - HALF)) <= hole;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) pos.set([i - HALF, 0, j - HALF], (j * n + i) * 3);
  for (let j = 0; j < n - 1; j++)
    for (let i = 0; i < n - 1; i++) {
      const a = j * n + i;
      idx.push(a, a + n, a + 1, a + 1, a + n, a + n + 1);
      if (!inside(i) || !inside(j)) outer.push(a, a + n, a + 1, a + 1, a + n, a + n + 1);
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
  let inner = new THREE.Vector4(0, 0, 0, 0);
  for (const u of rings) {
    const s = u.uCell.value * 2;
    const cx = Math.round(x / s) * s, cz = Math.round(z / s) * s;
    u.uCtr.value.set(cx, cz);
    u.uInner.value.copy(inner);
    inner = new THREE.Vector4(cx, cz, u.uHalf.value - u.uCell.value * 2.2, 0); // (they overlap where they are one and the same surface: less, and the sky showed through the joint in dots)
  }
}

const skyMesh = new THREE.Mesh(new THREE.SphereGeometry(10, 32, 16), skyMaterial());
skyMesh.frustumCulled = false;
skyMesh.renderOrder = 10;
scene.add(skyMesh);
const stones = new Stones(ground);
scene.add(stones.group, buildLander(ground));
const cliffs = new Cliffs((x, z) => ground.height(x, z));
scene.add(cliffs.group);
const lake = new Lake((x, z) => ground.height(x, z));
scene.add(lake.group);
const crust = new Crust((x, z) => ground.height(x, z));
scene.add(crust.group);
stones.crust = (x, z) => crust.top(x, z);
const canyon = new Canyon((x, z) => ground.height(x, z));
scene.add(canyon.group);
stones.cap = (x, z) => cliffs.cap(x, z) ?? canyon.cap(x, z);
/** The large solid shapes (arch, pillars, canyon) as one. */
const masses = {
  near: (x: number, z: number) => lake.near(x, z) || canyon.near(x, z),
  dist: (x: number, y: number, z: number) => Math.min(lake.near(x, z) ? lake.dist(x, y, z) : 99, canyon.near(x, z) ? canyon.dist(x, y, z) : 99),
  /** How far the rock stands, in the direction (dx, dz), above what the walker can climb from the foot height y: over 0 = a wall there. */
  wall(x: number, y: number, z: number, dx: number, dz: number, far = 2.4): number {
    let most = -9;
    for (let r = 0.4; r <= far; r += 0.2) most = Math.max(most, -this.dist(x + dx * r, y + 0.45 + 0.8 * r, z + dz * r));
    return most;
  },
  /** Metres to the nearest wall round a point of the ground, 9 where there is none; a slope of rock it can climb is no wall. */
  room(x: number, y: number, z: number): number {
    if (!this.near(x, z)) return 9;
    const d1 = this.dist(x, y + 1, z), d0 = this.dist(x, y + 0.6, z);
    if (d1 > 3.4) return 9;
    if (d0 < 0.2) return 0;
    let least = 9;
    // (No nearer than the rock is at all.)
    const from = 0.4 + 0.2 * Math.max(0, Math.floor((0.6 * d1 - 0.4) / 0.2));
    for (let a = 0; a < 16; a++) {
      const c = Math.cos(a * 0.3927), s = Math.sin(a * 0.3927);
      for (let r = from; r < Math.min(least, 2.5); r += 0.2) if (this.dist(x + c * r, y + 0.45 + 0.8 * r, z + s * r) < 0) least = r;
    }
    return least;
  },
  /** Metres of open air from a toward b. */
  clearLength(a: THREE.Vector3, b: THREE.Vector3, gap: number): number {
    const l = a.distanceTo(b);
    for (let s = 0.3; s < l; ) {
      const t = s / l, d = this.dist(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t) - gap;
      if (d < 0.02) return s;
      s += Math.max(0.08, d * 0.7);
    }
    return l;
  },
};
cliffs.group.traverse((o) => (o.renderOrder = -1));
stones.group.traverse((o) => (o.renderOrder = -1)); // before the ground they hide
camera.layers.enable(1);
while (!stones.update(3, 4, 1000).done);
const walker = new Walker(stones, 3.6, 5.2, 0.5);
const prints = new Footprints(ground);
let guideIn = 0, factFor = 0;
const fact = document.getElementById('fact')!;
let volume = 0.8;
try {
  volume = (JSON.parse(localStorage.getItem('moon-rover-settings') ?? '{}') as { volume?: number }).volume ?? volume; // as set in the game
} catch {
  /* storage unavailable */
}
const sound = new VenusSound(volume);
/** Screen-right part of a horizontal offset, m. */
const rightward = (dx: number, dz: number) => dx * camera.matrixWorld.elements[0] + dz * camera.matrixWorld.elements[2];
walker.onStep = (x, _y, z, rock, weight) => {
  // (On a plate of the crust no print is left; the plate may not hold.)
  if (!rock && weight > 0.5 && !crust.press(x, z)) prints.add(x, z);
  sound.step(rock ? 'slab' : zone(x, z).dune > 0.45 ? 'sand' : 'soil', rightward(x - walker.pos.x, z - walker.pos.z) * 0.45, Math.min(1, walker.vel.length()) * weight - (weight < 0.5 ? 0.6 : 0));
  // A little dust from under the foot; the wind takes it.
  if (!rock && weight > 0.5 && Math.random() < (TOUCH ? 0.3 : 0.6)) falls.puff(x, ground.height(x, z) + 0.03, z, wind.vx * 0.5, 0.1, wind.vz * 0.5, 0.07 + 0.05 * Math.random(), 0.10 + 0.10 * wind.gust, 2.5 + 2.5 * Math.random());
};
walker.onSlip = (x, y, z) => {
  sound.scrape(rightward(x - walker.pos.x, z - walker.pos.z) * 0.45, camera.position.distanceTo(walker.pos));
  falls.puff(x, y + 0.03, z, 0, 0.12, 0, 0.1, 0.22);
};
crust.onCrush = (x, z, size, within) => {
  const side = rightward(x - walker.pos.x, z - walker.pos.z) * 0.45, y = ground.height(x, z);
  sound.crumble(size, side, camera.position.distanceTo(walker.pos));
  for (let k = 0; k < 3; k++) falls.puff(x + (Math.random() - 0.5) * size * 0.6, y + 0.04, z + (Math.random() - 0.5) * size * 0.6, (Math.random() - 0.5) * 0.3, 0.12, (Math.random() - 0.5) * 0.3, 0.09 + 0.1 * size, 0.24);
  for (const l of walker.legs) {
    // The pads that stood on it go down with it; one on its way there comes to the floor.
    if (l.swing) {
      if (within(l.tx, l.tz)) l.ty = stones.surface(l.tx, l.tz);
    } else if (!l.hangs && l.slip <= 0 && within(l.x, l.z)) {
      l.slip = 0.05;
      l.sv = 0;
    }
  }
};
const heard = (p: THREE.Vector3): [number, number] => {
  const d = p.distanceTo(camera.position);
  return [rightward(p.x - camera.position.x, p.z - camera.position.z) / (d + 1), d];
};
const falls = new Rockfall(cliffs, ground, {
  hit: (p, hard) => sound.rock(hard, ...heard(p)),
  slide: (p, size) => sound.slide(size, ...heard(p)),
  tremor: (s) => sound.rumble(s),
  walker: (hard) => tale().struck(hard),
});
stones.extra = falls.fallen;
const mission: Mission = new Mission(walker, ground, falls, (text, seconds) => {
  fact.textContent = text;
  factFor = seconds;
});
const voice: Voice = new Voice(walker, ground, stones, falls, mission, (text, seconds) => {
  fact.textContent = text;
  factFor = seconds;
}, () => lampOn, (strength, dx, dz, second) => sound.ping(strength, rightward(dx, dz) / (Math.hypot(dx, dz) + 0.5), second));
/** The story under way. */
const tale = (): Mission | Voice => (voice.state === 'off' ? mission : voice);
scene.add(falls.group, mission.drill, voice.group);
walker.perch = () => {
  const { x, y, z } = walker.pos, d = rockD(x, z);
  if (Math.abs(d) > 6) return null;
  const [nx, nz] = riverOut(x, z);
  // (Still on the wall: under it, or a step outward, it goes down a long way, and the top is above it.)
  return y < topAt(x + nx * -2.5, z + nz * -2.5) + 0.3 && y - floorAt(x + nx * 1.5, z + nz * 1.5) > 1.9 && walker.falling ? [nx, nz] : null;
};
walker.wall = (p) => cliffs.inside(p) ?? lake.inside(p) ?? canyon.inside(p);
lake.onFall = (p, hard) => sound.rock(hard, ...heard(p));
lake.onDust = (p, size) => falls.puff(p.x, p.y, p.z, (Math.random() - 0.5) * 0.25, -0.15, (Math.random() - 0.5) * 0.25, size, 0.24);
walker.onKnock = (p, speed) => {
  sound.rock(Math.min(1, speed / 8), ...heard(p));
  for (let k = 0; k < Math.min(5, speed); k++) {
    const a = Math.random() * 6.28;
    falls.puff(p.x + Math.cos(a) * 0.3, p.y + 0.1, p.z + Math.sin(a) * 0.3, Math.cos(a) * speed * 0.2, 0.3, Math.sin(a) * speed * 0.2, 0.3 + 0.05 * speed, Math.min(0.6, 0.12 * speed));
  }
};
walker.wreck.onSpark = (p) => sound.arc(...heard(p));
walker.wreck.onHit = (p, speed) => {
  sound.rock(Math.min(0.7, speed / 9), ...heard(p));
  if (speed > 2) falls.puff(p.x, p.y + 0.06, p.z, 0, 0.15, 0, 0.12 + 0.03 * speed, Math.min(0.4, 0.07 * speed));
};
walker.wreck.onLeak = (p) => falls.puff(p.x, p.y, p.z, (Math.random() - 0.5) * 0.9, 0.7, (Math.random() - 0.5) * 0.9, 0.09, 0.3);
walker.onFallen = (worst, wrecked) => tale().fell(worst, wrecked);
/** The player has touched the controls: sound may start, the trial counts from here. */
let begun = false;
function begin(): void {
  begun = true;
  sound.start();
}
for (const t of ['pointerdown', 'pointerup', 'keydown']) window.addEventListener(t, begin);
document.addEventListener('visibilitychange', () => (document.hidden ? sound.suspend() : begun && sound.start()));
const mute = document.getElementById('mute')!;
mute.setAttribute('aria-label', T('sound'));
mute.addEventListener('click', () => mute.classList.toggle('off', (sound.muted = !sound.muted)));
scene.add(walker.group, prints.mesh);
shared.uBlob.value[0].set(0, ground.height(0, 0) + 1.15, 0, 0.75);

// Map of what stands on the soil around the camera, for the light (skyView).
const OCC = TOUCH ? 1024 : 2048, OCC_HALF = TOUCH ? 9 : 13;
const occTarget = new THREE.WebGLRenderTarget(OCC, OCC, { type: THREE.HalfFloatType, format: THREE.RedFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
const occCam = new THREE.OrthographicCamera(-OCC_HALF, OCC_HALF, OCC_HALF, -OCC_HALF, 1, 400);
const occMat = occluderMaterial();
shared.uOcc.value = occTarget.texture;
const occAt = new THREE.Vector2(1e9, 0);
function renderOcc(x: number, z: number): void {
  const t = (2 * OCC_HALF) / OCC;
  x = Math.round(x / t) * t;
  z = Math.round(z / t) * t;
  const y = ground.height(x, z);
  occAt.set(x, z);
  shared.uOccR.value.set(x, z, OCC_HALF, y);
  occCam.position.set(x, y + 100, z);
  occCam.up.set(0, 0, 1); // texture v grows with +z
  occCam.lookAt(x, y, z);
  // (Looking down with +z up mirrors x: undone in the projection.)
  occCam.updateProjectionMatrix();
  occCam.projectionMatrix.elements[0] *= -1;
  occCam.projectionMatrixInverse.copy(occCam.projectionMatrix).invert();
  const hidden = [...scene.children, cliffs.walls, lake.rocks].filter((c) => c === skyMesh || c === cliffs.walls || c === lake.rocks || c === canyon.group || (c as THREE.Mesh).geometry === grid || (c as THREE.Mesh).geometry === frameGrid);
  for (const c of hidden) c.visible = false;
  scene.overrideMaterial = occMat;
  renderer.setRenderTarget(occTarget);
  renderer.setClearColor(new THREE.Color(-50, 0, 0), 1);
  renderer.clear();
  renderer.render(scene, occCam);
  renderer.setRenderTarget(null);
  scene.overrideMaterial = null;
  for (const c of hidden) c.visible = true;
}

// The view as Venera's scanner took it: a mirror turning through 180° about an axis
// tilted 50° from the vertical, 37° across.
const cubeTarget = new THREE.WebGLCubeRenderTarget(TOUCH ? 1024 : 2048, { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
const cube = new THREE.CubeCamera(0.03, 20000, cubeTarget);
cube.layers.enable(1);
const panoScene = new THREE.Scene();
const panoMat = new THREE.ShaderMaterial({
  uniforms: { ...shared, uCube: { value: cubeTarget.texture }, uFwd: { value: new THREE.Vector2(0, 1) }, uAspect: { value: 1 } },
  vertexShader: 'varying vec2 vU; void main(){ vU = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
  fragmentShader: `${COMMON}
    uniform samplerCube uCube; uniform vec2 uFwd; uniform float uAspect; varying vec2 vU;
    void main() {
      float band = uAspect / (180.0 / 37.0);
      float y = (vU.y - 0.5) / band;
      if (abs(y) > 0.5) { gl_FragColor = vec4(0.03, 0.02, 0.015, 1.0); return; }
      float ph = (vU.x - 0.5) * 3.14159265, th = y * 37.0 * 0.01745329;
      const float T = 0.8726646;
      vec3 f = vec3(uFwd.x, 0.0, uFwd.y), s = vec3(-uFwd.y, 0.0, uFwd.x);
      vec3 A = vec3(0.0, cos(T), 0.0) + f * sin(T), C = f * cos(T) - vec3(0.0, sin(T), 0.0);
      vec3 d = cos(th) * (cos(ph) * C + sin(ph) * s) + sin(th) * A;
      gl_FragColor = vec4(textureCube(uCube, vec3(-d.x, d.yz)).rgb, 1.0);
    }`,
  depthTest: false,
});
const panoQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), panoMat);
panoQuad.frustumCulled = false;
panoScene.add(panoQuad);

const view = { x: 2.6, z: 3.4, h: 1.5, yaw: 0.65, pitch: -0.22 };
/** Chase view of the walker: angles around it and distance. */
const orbit = { yaw: 0, pitch: 0.3, dist: 4.6 };
/** The scanner's picture is still: drawn once, not every frame. */
let panoDrawn = false;
/** The station had a camera on either side. */
let panoSide = 1;
let pano = false, white = false, free = false;
const info = document.getElementById('info')!;
function label(): void {
  info.innerHTML = `<b>${T('title')}</b><span class="note"> · ${T('note')}<br></span>` + (TOUCH ? '' :
    `${pano ? T('scanner') : free ? `${T('free')} ${view.h.toFixed(1)}` : T('walker')} · ${T(white ? 'lamp' : 'real')}<br>${T(free ? 'fly' : 'walk')}, ${T('more')}<br>${T('keys')}<br>`) +
    '<span id="num"></span><br><span id="goal"></span>';
}
function setWhite(on: boolean): void {
  white = on;
  const g = LIGHT.x * 0.3 + LIGHT.y * 0.6 + LIGHT.z * 0.1;
  shared.uWB.value.set(on ? g / LIGHT.x : 1, on ? g / LIGHT.y : 1, on ? g / LIGHT.z : 1);
  label();
}
/** One side, the other, back to the walker. */
function nextPano(): void {
  if (pano && panoSide > 0) setPano(true, -1);
  else setPano(!pano);
}
function setPano(on: boolean, side = 1): void {
  pano = on;
  panoSide = side;
  panoMat.uniforms.uFwd.value.set(0, side);
  fact.textContent = on ? `${T('scanNote')} ${side > 0 ? 1 : 2} ${T('of')} 2.${camera.aspect < 1 ? ` ${T('rotate')}` : ''}` : '';
  fact.classList.toggle('on', on);
  document.getElementById('real')!.classList.toggle('on', on);
  document.body.classList.toggle('pano', on);
  keys.clear();
  factFor = 0;
  panoDrawn = false;
  label();
}
/** The nearest landform not yet seen, and a word about it on arrival (guide). */
const seen = new Set<string>();
const mark = document.getElementById('mark')!;
const keys = new Set<string>();
window.addEventListener('keydown', (e) => {
  keys.add(e.code);
  if (e.repeat) return;
  if (e.code === 'KeyC') setWhite(!white);
  if (e.code === 'KeyP') nextPano();
  if (e.code === 'KeyF') setFree(!free);
  if (e.code === 'KeyM') mute.click();
  if (e.code === 'KeyX') twice.click();
  if (e.code === 'KeyL') lampButton.click();
  if (e.code === 'KeyG') autoButton.click();
  if (e.code === 'KeyV') alignButton.click();
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener('blur', () => keys.clear());
// Drag to look, two fingers to come closer (own differences: movementX is unreliable for touch).
const fingers = new Map<number, { x: number; y: number }>();
const canvas = renderer.domElement;
canvas.addEventListener('pointerdown', (e) => {
  fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  canvas.setPointerCapture(e.pointerId);
});
for (const t of ['pointerup', 'pointercancel'] as const) canvas.addEventListener(t, (e) => fingers.delete(e.pointerId));
canvas.addEventListener('pointermove', (e) => {
  const p = fingers.get(e.pointerId);
  if (!p) return;
  const dx = e.clientX - p.x, dy = e.clientY - p.y;
  const other = [...fingers].find(([id]) => id !== e.pointerId)?.[1];
  if (other) {
    const was = Math.hypot(p.x - other.x, p.y - other.y), now = Math.hypot(e.clientX - other.x, e.clientY - other.y);
    orbit.dist = Math.max(1.6, Math.min(25, (orbit.dist * Math.max(was, 20)) / Math.max(now, 20)));
  } else if (!free) {
    aligning = false;
    orbit.yaw -= dx * 0.005;
    orbit.pitch = Math.max(-0.05, Math.min(1.4, orbit.pitch + dy * 0.004));
  } else {
    view.yaw -= dx * 0.003;
    view.pitch = Math.max(-1.5, Math.min(1.4, view.pitch - dy * 0.003));
  }
  p.x = e.clientX;
  p.y = e.clientY;
});

// Touch: a stick (forward / turn, as far as it is pushed) and buttons.
const stick = { x: 0, y: 0 };
let run = false;
/** Doubles whatever pace it goes at. */
let turbo = false;
const twice = document.getElementById('twice') as HTMLButtonElement;
twice.title = T('twice');
twice.setAttribute('aria-label', T('twice'));
twice.addEventListener('click', () => {
  turbo = !turbo;
  twice.classList.toggle('on', turbo);
  twice.setAttribute('aria-pressed', String(turbo));
  twice.blur();
});
// Behind the walker again, looking where it goes.
let aligning = false;
const alignButton = document.getElementById('align') as HTMLButtonElement;
alignButton.title = T('alignButton');
alignButton.setAttribute('aria-label', T('alignButton'));
alignButton.addEventListener('click', () => {
  if (free) setFree(false);
  aligning = true;
  orbit.yaw = Math.atan2(Math.sin(orbit.yaw), Math.cos(orbit.yaw)); // (the short way round)
  alignButton.blur();
});
// The autopilot: to wherever the arrow points; any hand on the controls takes over.
const autopilot = new Autopilot({
  // (Low rock is stood upon.)
  height: (x, z) => {
    const h = ground.height(x, z), rim = canyon.cap(x, z);
    return rim !== null && rim > h && rim < h + 1.2 ? rim : h;
  },
  room: (x, y, z) => masses.room(x, y, z),
  roof: (x, z) => {
    const h = ground.height(x, z), rim = canyon.cap(x, z);
    return rim !== null && rim > h + 1.2 ? rim : rockD(x, z) > 0 ? Math.max(h, rim ?? h) : null;
  },
  open: (x, y, z, X, Y, Z) => {
    if (!masses.near(x, z) && !masses.near(X, Z)) return true;
    for (const t of [0.25, 0.5, 0.75]) if (masses.dist(x + (X - x) * t, y + (Y - y) * t + 0.7, z + (Z - z) * t) < 0.15) return false;
    return true;
  },
  built: () => canyon.built,
});
const autoButton = document.getElementById('auto') as HTMLButtonElement;
autoButton.title = T('autoButton');
autoButton.setAttribute('aria-label', T('autoButton'));
function setAuto(on: boolean, why: 'apOn' | 'apOff' | 'apManual' | 'apArrived' | 'apStuck' | 'apNoTarget' | 'apNoWay'): void {
  autopilot.set(on);
  autoButton.classList.toggle('on', on);
  autoButton.setAttribute('aria-pressed', String(on));
  // (What the story has to say on arrival comes first.)
  if (why === 'apArrived' && factFor > 0) return;
  fact.textContent = T(why);
  factFor = 4;
}
autoButton.addEventListener('click', () => {
  autoButton.blur();
  if (free || pano || walker.wrecked) return;
  if (autopilot.on) setAuto(false, 'apOff');
  else if (leadTo) {
    aimed = leadTo;
    setAuto(true, 'apOn');
  }
  else setAuto(false, 'apNoTarget');
});
// Lying after a fall: what is going on, how long yet, and a way not to wait.
const lying = document.getElementById('lying')!, lyingText = lying.querySelector('span')!, raiseButton = lying.querySelector('button')!;
raiseButton.textContent = T('raise');
raiseButton.addEventListener('click', () => {
  walker.raise();
  raiseButton.blur();
});
let lyingSaid = '';
function tellLying(): void {
  const d = walker.down, on = d > 0 && !pano, left = Math.ceil(PATIENCE - d), say = !on ? '' : left > 0 ? `${T('lying')} ${left} ${T('sec')}` : T('lifting');
  if (say === lyingSaid) return;
  lyingSaid = say;
  lying.classList.toggle('on', on);
  if (on) lyingText.textContent = say;
  raiseButton.hidden = left <= 0;
}
// The lamp: by itself it comes on in the dark; the button overrules it until the light around changes.
const lampButton = document.getElementById('lamp') as HTMLButtonElement;
let lampOn = false, lampWish: boolean | null = null, lampDark = false;
lampButton.title = T('lampButton');
lampButton.setAttribute('aria-label', T('lampButton'));
lampButton.addEventListener('click', () => {
  lampWish = !lampOn;
  lampButton.blur();
});
{
  const base = document.getElementById('stick')!, knob = document.getElementById('knob')!;
  let id = -1;
  const move = (e: PointerEvent) => {
    if (e.pointerId !== id) return;
    const r = base.getBoundingClientRect(), R = r.width / 2;
    let x = (e.clientX - r.left - R) / R, y = (e.clientY - r.top - R) / R;
    const l = Math.max(1, Math.hypot(x, y));
    x /= l;
    y /= l;
    knob.style.transform = `translate(${x * 46}px, ${y * 46}px)`;
    // (A small dead zone, so that straight ahead stays straight.)
    const dead = (v: number) => Math.sign(v) * Math.max(0, Math.abs(v) - 0.14) / 0.86;
    stick.x = dead(x);
    stick.y = -dead(y);
  };
  const end = (e: PointerEvent) => {
    if (e.pointerId !== id) return;
    id = -1;
    stick.x = stick.y = 0;
    knob.style.transform = '';
  };
  base.addEventListener('pointerdown', (e) => {
    id = e.pointerId;
    base.setPointerCapture(id);
    move(e);
  });
  base.addEventListener('pointermove', move);
  base.addEventListener('pointerup', end);
  base.addEventListener('pointercancel', end);
  for (const b of document.querySelectorAll<HTMLButtonElement>('#keys button')) {
    const { hold, tap } = b.dataset;
    if (hold) {
      b.addEventListener('pointerdown', () => { keys.add(hold); b.classList.add('on'); });
      for (const t of ['pointerup', 'pointercancel', 'pointerleave']) b.addEventListener(t, () => { keys.delete(hold); b.classList.remove('on'); });
    } else
      b.addEventListener('click', () => {
        if (tap === 'run') run = !run;
        else if (tap === 'white') setWhite(!white);
        else nextPano();
        b.classList.toggle('on', tap === 'run' ? run : tap === 'white' ? white : pano);
      });
  }
  window.addEventListener('contextmenu', (e) => TOUCH && e.preventDefault());
}
window.addEventListener('wheel', (e) => { orbit.dist = Math.max(1.6, Math.min(25, orbit.dist * (1 + e.deltaY * 0.001))); }, { passive: true });
function setFree(on: boolean): void {
  if (on && !free) Object.assign(view, { x: camera.position.x, z: camera.position.z, h: Math.max(0.3, camera.position.y - ground.height(camera.position.x, camera.position.z)), yaw: camera.rotation.y, pitch: camera.rotation.x });
  free = on;
  label();
}
const RATIO_MIN = TOUCH ? 0.8 : 0.6, RATIO_MAX = Math.min(devicePixelRatio, TOUCH ? 2 : 1.5);
let ratio = Math.min(devicePixelRatio, TOUCH ? 1.3 : 1); // raised when there is room (keepPace)
function resize(): void {
  renderer.setPixelRatio(ratio);
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  // Upright phone: a taller view, or the walker would not fit across.
  camera.fov = camera.aspect >= 1 ? 62 : Math.min(88, 62 / Math.sqrt(camera.aspect));
  camera.updateProjectionMatrix();
  panoDrawn = false;
}
window.addEventListener('resize', resize);
resize();
shared.uExposure.value = 2.3;
label();

let last = performance.now(), ready = false, arriving = true;
const lastAt = new THREE.Vector2(1e9, 0);
/**
 * Keep the pace: fewer pixels when frames come late, more again when there is room. Every change makes all the edges in
 * the picture jump and costs a long frame, so after the first seconds it is slow to act, and does not try twice what failed.
 */
const pace = { t: 0, n: 0, fps: 60, good: 0, late: 0, age: 0, raised: 1e9, cap: 9 };
let lock = false;
function keepPace(dt: number): void {
  pace.t += dt;
  pace.n++;
  if (pace.t < 0.8) return;
  pace.fps = pace.n / pace.t;
  pace.t = pace.n = 0;
  const max = Math.min(RATIO_MAX, pace.cap), settling = (pace.age += 1) < 10;
  let r = ratio;
  pace.late = pace.fps < (settling ? 52 : 47) ? pace.late + 1 : 0;
  pace.good = pace.fps > 57 ? pace.good + 1 : 0;
  pace.raised++;
  if (lock) r = ratio;
  else if (pace.late >= (settling ? 1 : 4) && ratio > RATIO_MIN) {
    if (pace.raised < 60) pace.cap = ratio / 1.1; // (it was the last step up that was too much)
    r = Math.max(RATIO_MIN, ratio * Math.max(0.75, Math.min(0.92, Math.sqrt(pace.fps / 60))));
    pace.late = pace.good = 0;
  } else if (pace.good > (settling ? 3 : 24) && ratio * 1.05 < max) {
    r = Math.min(max, ratio * 1.12);
    pace.good = pace.raised = 0;
  }
  if (Math.abs(r - ratio) > 0.01) { ratio = r; renderer.setPixelRatio(r); panoDrawn = false; }
  const el = document.getElementById('num');
  if (el) el.textContent = `${walker.vel.length().toFixed(1)} ${T('speed')} ${walker.legs.filter((l, i) => !l.swing && !walker.wreck.lost[i]).length}/8 · ${pace.fps.toFixed(0)} ${T('fps')} ${(ratio * 100).toFixed(0)}%`;
}
/** The large arrow ahead: where it points now, and whether there is anywhere to go. */
const navArrow = document.getElementById('navarrow')!, navFar = navArrow.querySelector('span')!;
interface Aim { x: number; z: number; r: number; into?: number }
let leadTo: Aim | null = null;
/** Where the autopilot was sent: seen from afar counts as seen, but it still goes all the way (under the arch, into the cave). */
let aimed: Aim | null = null;
/** Angle to a place as seen by the camera: 0 ahead, to the right positive. */
function bearing(dx: number, dz: number): number {
  const v = camera.getWorldDirection(goal);
  return Math.atan2(rightward(dx, dz), (v.x * dx + v.z * dz) / (Math.hypot(v.x, v.z) || 1));
}
function pointArrow(): void {
  navArrow.classList.toggle('on', !!leadTo && begun && !walker.wrecked);
  if (leadTo) navArrow.style.setProperty('--rot', `${bearing(leadTo.x - walker.pos.x, leadTo.z - walker.pos.z)}rad`);
}
function guide(dt: number): void {
  factFor -= dt;
  fact.classList.toggle('on', factFor > 0);
  if ((guideIn -= dt) > 0) return;
  guideIn = 0.25;
  const p = walker.pos;
  let best: (typeof PLACES)[number] | null = null, bd = 1e9;
  for (const q of PLACES) {
    const d = Math.hypot(q.x - p.x, q.z - p.z);
    if (seen.has(q.id)) continue;
    if (d < q.r) {
      seen.add(q.id);
      if (factFor > 0) {
        seen.delete(q.id); // (the mission speaks first)
        continue;
      }
      fact.textContent = T(`${q.id}Fact`);
      factFor = 9;
    } else if (d < bd) {
      bd = d;
      best = q;
    }
  }
  if (autopilot.on) best = PLACES.find((q) => q === aimed) ?? best;
  const el = document.getElementById('goal');
  if (!el) return;
  const to = tale().target;
  mark.classList.toggle('on', !!to);
  if (tale().state !== 'off') best = null;
  const aim = (leadTo = to ?? best);
  if (!aim) {
    el.textContent = '';
    return;
  }
  bd = Math.hypot(aim.x - p.x, aim.z - p.z);
  const turn = bearing(aim.x - p.x, aim.z - p.z);
  navFar.textContent = `${Math.round(bd)} ${T('m')}`;
  el.textContent = `${'↑↗→↘↓↙←↖'[(Math.round(turn / (Math.PI / 4)) + 8) % 8]} ${to ? to.name : T(best!.id)}, ${to ? Math.round(bd) : Math.round(bd / 5) * 5} ${T('m')}`;
}
const LANDER = { x: 0, z: 0, s: 1.6 };
/** Blocks too high for the hull are walked around: the part of the command that leads into one is dropped. */
function avoid(): void {
  const c = walker.cmd, y = walker.yaw, sy = Math.sin(y), cy = Math.cos(y);
  let vx = sy * c.fwd + cy * c.side, vz = cy * c.fwd - sy * c.side, hit = false;
  for (const b of [LANDER, ...stones.blocks, ...canyon.formations.posts, ...(voice.state !== 'off' && walker.pos.y < floorAt(walker.pos.x, walker.pos.z) + 3 ? voice.posts : [])]) {
    if (b.s < 0.5) continue;
    const dx = b.x - walker.pos.x, dz = b.z - walker.pos.z, d = Math.hypot(dx, dz) || 1e-3, gap = d - b.s * 0.85 - 0.6;
    const into = (vx * dx + vz * dz) / d;
    if (gap > 0.6 || into <= 0) continue;
    const k = into * (1 - THREE.MathUtils.smoothstep(gap, 0.05, 0.6));
    vx -= (k * dx) / d;
    vz -= (k * dz) / d;
    // (Straight at it, it does not stand there but goes round, to the side it already leans to.)
    const past = (vx * dz - vz * dx) / d, aside = Math.max(0, 0.6 * k - Math.abs(past)) * (past < 0 ? -1 : 1);
    vx += (aside * dz) / d;
    vz -= (aside * dx) / d;
    hit = true;
  }
  // Room for the legs before a wall. (From above nothing holds it back from the brink.)
  const d = cliffDist(walker.pos.x, walker.pos.z);
  if (d > -3 && d < 0 && walker.pos.y < ground.height(walker.pos.x, walker.pos.z) + 1.6) {
    const [nx, nz] = outward(walker.pos.x, walker.pos.z), side = 1, gap = -d - 1.75;
    const into = -(vx * nx + vz * nz) * side, k = Math.max(0, into) * (1 - THREE.MathUtils.smoothstep(gap, 0, 0.5)) + 0.35 * THREE.MathUtils.smoothstep(-gap, 0, 0.5);
    if (k > 0) {
      vx += k * nx * side;
      vz += k * nz * side;
      hit = true;
    }
  }
  // The arch, the pillars, the canyon: by the rock itself, at the height of the feet and of the hull.
  const px = walker.pos.x, pz = walker.pos.z;
  // (On top of the canyon nothing holds it back from the brink either.)
  const above = walker.pos.y > (topAt(px, pz) + floorAt(px, pz)) / 2 && topAt(px, pz) - floorAt(px, pz) > 1.5, rocks = above ? lake : masses; // (the pillars of the lake still do)
  if (rocks.near(px, pz)) {
    const low = walker.pos.y - 0.42, near = (x: number, z: number) => Math.min(rocks.dist(x, low, z), rocks.dist(x, walker.pos.y + 0.2, z)), gap = near(px, pz) - 1.35;
    if (gap < 0.8) {
      const nx = near(px + 0.2, pz) - near(px - 0.2, pz), nz = near(px, pz + 0.2) - near(px, pz - 0.2), l = Math.hypot(nx, nz) || 1, steep = THREE.MathUtils.smoothstep(l, 0.08, 0.2) * THREE.MathUtils.smoothstep(masses.wall(px, walker.pos.y - 0.75, pz, -nx / l, -nz / l), -0.05, 0.1); // (rock underfoot is no wall, nor is a slope it can climb)
      const k = steep * (Math.max(0, -(vx * nx + vz * nz) / l) * (1 - THREE.MathUtils.smoothstep(gap, 0.05, 0.6)) + 0.3 * THREE.MathUtils.smoothstep(-gap, 0, 0.5));
      if (k > 0) {
        vx += (k * nx) / l;
        vz += (k * nz) / l;
        hit = true;
      }
    }
  }
  if (hit) walker.cmd = { fwd: sy * vx + cy * vz, side: cy * vx - sy * vz, turn: c.turn };
}
// Where the built ground ends it stops, and is told why; which way to turn is the player's business.
const EDGE = 196;
let borderTold = 0;
function border(dt: number): void {
  borderTold -= dt;
  const { x, z } = walker.pos, c = walker.cmd, sy = Math.sin(walker.yaw), cy = Math.cos(walker.yaw);
  let vx = sy * c.fwd + cy * c.side, vz = cy * c.fwd - sy * c.side;
  const out = (p: number, v: number) => (Math.abs(p) > EDGE - 2 && v * p > 0 ? v * Math.max(0, (EDGE - Math.abs(p)) / 2) : v), nx = out(x, vx), nz = out(z, vz);
  if (nx === vx && nz === vz) return;
  vx = nx; vz = nz;
  walker.cmd = { fwd: sy * vx + cy * vz, side: cy * vx - sy * vz, turn: c.turn };
  if (borderTold > 0) return;
  borderTold = 12;
  fact.textContent = T('border');
  factFor = 7;
}
let pay: { readonly open: boolean } = { open: false };
const eye = new THREE.Vector3(), aimAt = new THREE.Vector3();
let camYaw = walker.yaw, reach = orbit.dist, dodge = 0;
function chase(dt: number): void {
  const k = 1 - Math.exp(-dt * 3);
  // (While it tumbles the camera only follows, it does not whirl with the hull.)
  if (!walker.falling) camYaw += Math.atan2(Math.sin(walker.yaw - camYaw), Math.cos(walker.yaw - camYaw)) * k;
  const a = camYaw + Math.PI + orbit.yaw;
  aimAt.lerp(goal.set(walker.pos.x, walker.pos.y + 0.1, walker.pos.z), aimAt.lengthSq() ? 1 - Math.exp(-dt * 10) : 1);
  // The camera stays on this side of the rock: where a wall leaves it no room it swings round the walker.
  const cp = Math.cos(orbit.pitch), uy = Math.sin(orbit.pitch), atWall = cliffDist(aimAt.x, aimAt.z);
  let free1 = orbit.dist, turn = 0;
  if (atWall > -orbit.dist - 1.5 && atWall < 1 && aimAt.y < ground.height(aimAt.x, aimAt.z) + 2.5) {
    const foot = ground.height(aimAt.x, aimAt.z), want = Math.min(orbit.dist, 3.2);
    const room = (yaw: number) => {
      for (let r = 0.5; r < orbit.dist + 0.4; r += 0.3) {
        const x = aimAt.x + Math.sin(yaw) * cp * r, z = aimAt.z + Math.cos(yaw) * cp * r;
        if (cliffDist(x, z) > Math.min(-0.3, Math.max(-1.25, atWall + 0.15)) && aimAt.y + uy * r < foot + rockHeight(x, z) + 0.6) return r - 0.4;
      }
      return orbit.dist;
    };
    free1 = room(a);
    for (let k = 1; k <= 10 && free1 < want; k++)
      for (const side of dodge < 0 ? [-1, 1] : [1, -1]) {
        const q = room(a + side * k * 0.3);
        if (q > free1 + 0.2) {
          free1 = q;
          turn = side * k * 0.3;
        }
        if (free1 >= want) break;
      }
    free1 = Math.max(1.2, free1);
  }
  // The arch, the pillars, the canyon: the camera comes in closer rather than into the rock.
  if (masses.near(aimAt.x, aimAt.z)) {
    goal.set(aimAt.x + Math.sin(a + dodge) * cp * orbit.dist, aimAt.y + uy * orbit.dist, aimAt.z + Math.cos(a + dodge) * cp * orbit.dist);
    free1 = Math.max(1.2, Math.min(free1, masses.clearLength(aimAt, goal, 0.3)));
  }
  dodge += (turn - dodge) * (1 - Math.exp(-dt * 3.5));
  const ux = Math.sin(a + dodge) * cp, uz = Math.cos(a + dodge) * cp;
  reach += (free1 - reach) * (free1 < reach ? 1 - Math.exp(-dt * 14) : k * 0.7);
  if (Math.abs(free1 - orbit.dist) < 0.01 && reach > orbit.dist) reach = orbit.dist;
  eye.set(aimAt.x + ux * reach, aimAt.y + uy * reach, aimAt.z + uz * reach);
  const rim = cliffs.cap(eye.x, eye.z);
  eye.y = Math.max(eye.y, ground.height(eye.x, eye.z) + 0.25, rim !== null && rim < eye.y + 0.8 ? rim + 0.25 : -1e9); // (a rim far overhead is a roof)
  flight(dt, atWall > -99 ? atWall : rockD(aimAt.x, aimAt.z));
  camera.position.copy(eye);
  camera.lookAt(aimAt);
}
/** Rock or soil at a point (a rim overhead counts, as the map of tops sees it from above). */
function solid(x: number, y: number, z: number): boolean {
  if (y < ground.height(x, z) + 0.15 || (masses.near(x, z) && masses.dist(x, y, z) < 0.12)) return true;
  if (cliffDist(x, z) < -1.6) return false;
  const top = cliffs.cap(x, z);
  return top !== null && y < top + 0.15;
}
/** Nothing but air between two points (the first `skip` metres from a are not looked at). */
function clear(a: THREE.Vector3, b: THREE.Vector3, skip = 0): boolean {
  const d = a.distanceTo(b), n = Math.ceil(d / 0.2);
  for (let i = 0; i <= n; i++) {
    const t = i / Math.max(1, n);
    if (t * d >= skip && solid(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t)) return false;
  }
  return true;
}
/**
 * When rock comes between the camera and the walker - it has gone over the brink - the camera flies
 * after it like a small drone: out over the edge, down through the air, never through the cliff.
 */
const air = { on: false, pos: new THREE.Vector3(), vel: new THREE.Vector3(), yaw: 0, gap: new THREE.Vector3() };
const spot = new THREE.Vector3(), way = new THREE.Vector3();
function flight(dt: number, atWall: number): void {
  const seen = atWall < -14 || atWall > 14 || (!solid(eye.x, eye.y, eye.z) && clear(aimAt, eye, 0.9));
  if (!air.on) {
    // (A step of the camera itself through a corner of the rock counts too.)
    if (seen || !walker.pos.lengthSq() || camera.position.distanceTo(aimAt) > 40) {
      eye.add(air.gap.multiplyScalar(Math.exp(-dt * 3)));
      return;
    }
    air.on = true;
    air.pos.copy(camera.position);
    air.vel.set(0, 0, 0);
    air.yaw = Math.atan2(air.pos.x - aimAt.x, air.pos.z - aimAt.z);
  }
  const old = cliffDist(aimAt.x, aimAt.z) > -99, [nx, nz] = old ? outward(aimAt.x, aimAt.z) : riverOut(aimAt.x, aimAt.z);
  if (seen) spot.copy(eye);
  else {
    // A place in the open to watch from: the nearest way round, not too close.
    let best = -1e9;
    const far = Math.min(orbit.dist, 5), was = air.yaw;
    for (let i = 0; i < 24; i++) {
      const a = was + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 0.262;
      for (const p of [Math.max(0.15, orbit.pitch), 0.8]) {
        way.set(aimAt.x + Math.sin(a) * Math.cos(p) * far, aimAt.y + Math.sin(p) * far, aimAt.z + Math.cos(a) * Math.cos(p) * far);
        if (!clear(aimAt, way, 0.9)) continue;
        const score = 0.6 * (Math.sin(a) * nx + Math.cos(a) * nz) - 0.05 * i - (p > 0.7 ? 0.3 : 0);
        if (score > best) {
          best = score;
          spot.copy(way);
          air.yaw = a;
        }
      }
    }
    if (best < -1e8) spot.set(aimAt.x + nx * 3, aimAt.y + 2, aimAt.z + nz * 3);
  }
  if (!clear(air.pos, spot)) {
    // Over the edge first, then down.
    const ex = aimAt.x + nx * atWall, ez = aimAt.z + nz * atWall, top = Math.max(stones.cap(ex - nx, ez - nz) ?? -1e9, stones.cap(ex, ez) ?? -1e9, aimAt.y);
    way.set(ex + nx * 3, Math.max(top + 1.5, air.pos.y), ez + nz * 3);
    if (clear(air.pos, way)) spot.copy(way);
    else spot.copy(air.pos).setY(air.pos.y + 3);
  }
  const want = way.copy(spot).sub(air.pos).multiplyScalar(3.6).clampLength(0, 17);
  air.vel.lerp(want, 1 - Math.exp(-dt * 9));
  way.copy(air.pos);
  air.pos.addScaledVector(air.vel, dt);
  if (solid(air.pos.x, air.pos.y, air.pos.z)) {
    // (Along the rock, not into it.)
    air.vel.set(nx * 3, 4, nz * 3);
    air.pos.copy(way).addScaledVector(air.vel, dt);
  }
  for (let i = 0; i < 12 && solid(air.pos.x, air.pos.y, air.pos.z); i++) air.pos.set(air.pos.x + nx * 0.06, air.pos.y + 0.12, air.pos.z + nz * 0.06);
  if (seen && air.pos.distanceTo(eye) < 0.6) {
    air.on = false;
    air.gap.copy(air.pos).sub(eye);
  }
  eye.copy(air.pos);
}
const goal = new THREE.Vector3();
/** How bright the walker's lamp burns, 0..1. */
let shine = 0;
const cpu = { ms: 0 };
function frame(now: number): void {
  const t0 = performance.now();
  // (The first frame's time can be seconds before `last`: a negative step froze the walker as long.)
  const dt = Math.max(0, Math.min(0.1, (now - last) / 1000));
  last = now;
  if (!arriving && !pano) keepPace(dt);
  const v = free ? (keys.has('ShiftLeft') ? 9 : 2) * dt : 0;
  const f = Number(keys.has('KeyW')) - Number(keys.has('KeyS')) + stick.y, s = Number(keys.has('KeyD')) - Number(keys.has('KeyA')) + stick.x;
  view.x += (-Math.sin(view.yaw) * f + Math.cos(view.yaw) * s) * v;
  view.z += (-Math.cos(view.yaw) * f - Math.sin(view.yaw) * s) * v;
  // (The detailed relief reaches 190 m from the centre.)
  view.x = Math.max(-200, Math.min(200, view.x));
  view.z = Math.max(-200, Math.min(200, view.z));
  const dh = Number(keys.has('KeyE')) - Number(keys.has('KeyQ')), pace1 = (run || keys.has('ShiftLeft') ? 1.3 : 0.75) * (turbo ? 2 : 1);
  // (Hull frame: +x is the walker's left.)
  walker.cmd = free || pano || pay.open || !tale().alive || walker.falling ? { fwd: 0, side: 0, turn: 0 } : { fwd: f * pace1, side: -dh * 0.5, turn: -s * 0.55 };
  // (The autopilot's map, a little in every frame, once the rock is built.)
  if (begun && !pano && !arriving && canyon.built) autopilot.prepare(1.5);
  if (autopilot.on) {
    if (free || pano || walker.wrecked) setAuto(false, 'apOff');
    else if (Math.abs(f) + Math.abs(s) + Math.abs(dh) > 0.15) setAuto(false, 'apManual');
    else if (!leadTo) setAuto(false, 'apNoTarget');
    else if (!pay.open && begun && tale().alive && !walker.falling) {
      const go = autopilot.steer(dt, walker.pos, walker.yaw, leadTo);
      if (typeof go === 'string') setAuto(false, go === 'arrived' ? 'apArrived' : go === 'stuck' ? 'apStuck' : 'apNoWay');
      else walker.cmd = { fwd: go.fwd * Math.min(pace1, go.most ?? 9, tale().state === 'run' && drives.spare ? 0.75 : 9), side: 0, turn: go.turn * 0.55 };
    }
  }
  // Drives that are too hot give no more than a crawl.
  if (tale().state === 'run') walker.cmd.fwd = Math.max(-drives.limit, Math.min(drives.limit, walker.cmd.fwd));
  if (aligning) {
    const k = 1 - Math.exp(-dt * 5);
    orbit.yaw -= orbit.yaw * k;
    orbit.pitch += (0.3 - orbit.pitch) * k;
    if (Math.abs(orbit.yaw) + Math.abs(orbit.pitch - 0.3) < 0.01) aligning = false;
  }
  stones.focus(walker.pos.x, walker.pos.z);
  avoid();
  border(dt);
  walker.update(dt);
  tellLying();
  if (!pano && !pay.open && begun && tale().state === 'run')
    drives.update(dt, walker.falling ? 0 : Math.hypot(walker.vel.x, walker.vel.z), (text, urgent) => {
      if (factFor > 0 && !urgent) return false;
      fact.textContent = text;
      factFor = 7;
      return true;
    });
  if (!pano && !pay.open && begun) {
    falls.update(dt, walker);
    lake.update(dt, walker.pos);
    mission.update(dt);
    voice.update(dt, canyon.built);
    sound.power = walker.wrecked ? 0 : tale().alive ? 1 : Math.max(0, 1 - walker.crouch);
  }
  if (falls.settled) {
    falls.settled = false;
    stones.refocus();
    occAt.x = 1e9; // (their shade on the ground)
  }
  const work: [number, number] = [0, 0];
  for (const l of walker.legs) if (l.swing) work[rightward(l.x - walker.pos.x, l.z - walker.pos.z) < 0 ? 0 : 1] += 0.5 * Math.sin(Math.PI * l.t);
  sound.update([Math.min(1, work[0]), Math.min(1, work[1])], free ? camera.position.distanceTo(walker.pos) : orbit.dist);
  if (!free && !pano) {
    guide(dt);
    pointArrow();
  }
  const blob = shared.uBlob.value;
  blob[1].set(walker.pos.x, walker.pos.y, walker.pos.z, 0.46);
  walker.legs.forEach((l, i) => blob[2 + i].set(l.x, walker.wreck.lost[i] ? -1e4 : l.y + 0.05, l.z, 0.075));
  if (dh && free) {
    view.h = Math.max(0.15, Math.min(60, view.h * (1 + dh * dt)));
    label();
  }
  if (pano) camera.position.set(0, ground.height(0, 0.6 * panoSide) + 0.9, 0.6 * panoSide);
  else if (free) {
    camera.position.set(view.x, ground.height(view.x, view.z) + view.h, view.z);
    camera.rotation.set(view.pitch, view.yaw, 0);
  } else chase(dt);
  shared.uTime.value = now / 1000;
  const was = sun.phase;
  shineOn(begun && !pay.open ? dt : 0, pano);
  for (const [at, text] of [[0.60, 'duskFact'], [0.70, 'nightFact'], [0.985, 'dawnFact']] as const)
    if (was < at && sun.phase >= at && !pano && (voice.state === 'off' || factFor <= 0)) {
      fact.textContent = T(text);
      factFor = 9;
    }
  blow(dt, canyon.light(walker.pos.x, walker.pos.y, walker.pos.z));
  crust.update(camera.position.x, camera.position.z);
  crust.tick(dt);
  // Its lamp comes on where daylight does not reach.
  const day = canyon.light(walker.pos.x, walker.pos.y, walker.pos.z) * Math.min(1, 1.25 * sun.level), dark = lampDark ? day < 0.6 : day < 0.4;
  if (dark !== lampDark) {
    lampDark = dark;
    lampWish = null;
  }
  const on = !walker.wrecked && (lampWish ?? dark);
  if (on !== lampOn) {
    lampOn = on;
    lampButton.classList.toggle('on', on);
    lampButton.setAttribute('aria-pressed', String(on));
  }
  shine += (Number(on) - shine) * (1 - Math.exp(-dt * (lampWish === null ? 2.2 : 9)));
  const lamp = goal.set(0, 0.17, 0.56).applyQuaternion(walker.quat).add(walker.pos);
  shared.uLamp.value.set(lamp.x, lamp.y, lamp.z, shine < 0.01 ? 0 : shine);
  shared.uLampDir.value.set(0, -0.2, 1).normalize().applyQuaternion(walker.quat);
  if (falls.shake && !pano) {
    const [x, y, z] = falls.sway(now / 1000);
    camera.position.x += x;
    camera.position.y += y;
    camera.position.z += z;
    walker.vel.x += x * 6 * dt * 60 * 0.12;
    walker.vel.z += z * 6 * dt * 60 * 0.12;
  }
  const to = tale().target;
  if (to) {
    // The place to go, marked on the picture while it is in view.
    camera.updateMatrixWorld();
    goal.set(to.x, ground.height(to.x, to.z) + 1.6, to.z).project(camera);
    const seenNow = goal.z < 1 && Math.abs(goal.x) < 0.95 && Math.abs(goal.y) < 0.9 && !pano && !free && Math.hypot(to.x - walker.pos.x, to.z - walker.pos.z) > to.r;
    mark.style.transform = seenNow ? `translate(${((goal.x + 1) / 2) * innerWidth}px, ${((1 - goal.y) / 2) * innerHeight}px)` : 'translate(-99px, -99px)';
  }
  const px = camera.position.x, pz = camera.position.z;
  placeRings(px, pz);
  cliffs.detail(camera.position);
  // Long building steps only on arrival somewhere new; on the walk a little in every frame.
  if (Math.hypot(px - lastAt.x, pz - lastAt.y) > 15) arriving = true;
  lastAt.set(px, pz);
  // (From high up or looking steeply down the view takes in the ground all round.)
  const look = camera.getWorldDirection(goal), level = Math.hypot(look.x, look.z), all = pano || (free && view.h > 6) || level < 0.75;
  const st = stones.update(px, pz, arriving ? 40 : TOUCH ? 3 : 5, { yaw: Math.atan2(look.x, look.z), half: all ? 9 : Math.round(20 * Math.atan((Math.tan((camera.fov * Math.PI) / 360) * camera.aspect) / 0.75)) / 20 });
  // The canyon grows a little in every frame, wherever the player is; arriving beside it, faster.
  const by = canyon.near(px, pz);
  if (!canyon.built && canyon.build(px, pz, arriving && by ? 60 : TOUCH ? 3 : 5)) occAt.x = 1e9;
  ready = st.done && (canyon.built || !by || !lock);
  if (ready) arriving = false;
  if (st.changed || crust.changed || Math.hypot(px - occAt.x, pz - occAt.y) > 1.5) renderOcc(px, pz);
  crust.changed = false;
  if (pano) {
    if (!panoDrawn && ready) {
      cube.position.copy(camera.position);
      cube.update(renderer, scene);
      panoDrawn = true;
    }
    panoMat.uniforms.uAspect.value = camera.aspect;
    renderer.render(panoScene, camera);
  } else renderer.render(scene, camera);
  cpu.ms += (performance.now() - t0 - cpu.ms) * 0.1;
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// Opened from the bot (t.me/RegolithRoverBot/play?startapp=venus).
if (!ITCH) void loadTelegram().then((wa) => {
  if (!wa) return;
  setupWebApp(wa);
  document.body.style.setProperty('--top', '84px'); // under Telegram's own buttons
  pay = setupPaywall(wa, () => !arriving && begun);
});

// For tools/venus-shots.mjs.
Object.assign(window, { venus: { places: PLACES, avoid, lake, crust, canyon, masses, lampOn: () => lampOn, wind, sun, riverPlan: { rockD, riverD, caveDist, topAt, floorAt }, air, camera, aimAt, solid, clear, voice, autopilot, drives, renderFrame: () => renderer.render(scene, camera), mission, falls, cliffs, cliffDist, sound, ground, seen, scene, renderer, stones, setRatio: (r: number) => { ratio = r; renderer.setPixelRatio(r); lock = true; }, view, orbit, walker, pace, cpu, keys, ratio: () => ratio, setFree, setPano, setWhite, isReady: () => ready, info: renderer.info } });
