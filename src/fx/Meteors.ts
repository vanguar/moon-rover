import * as THREE from 'three';
import { markRange } from '../render/upload';
import type { TerrainData } from '../terrain/TerrainData';

/**
 * Meteoroid impacts on the Moon.
 *
 * Physics: meteoroids arrive at 20–70 km/s with no atmosphere to slow, heat or
 * reveal them - there is no fiery streak. The impact releases a flash of light
 * (seen from Earth as lunar impact flashes) and throws out an ejecta curtain:
 * an inverted cone of regolith at ~45° whose grains fly clean ballistic arcs and
 * fall back - no dust cloud lingers. Ejection speeds near the rim are of order
 * √(g·D); the crater is ~10–20× the impactor size, depth ≈ 0.2 D, with a raised
 * rim and a bright, immature ejecta blanket that rays out to a few diameters.
 *
 * As in hypervelocity experiments (NASA Ames vertical gun) and fresh lunar craters:
 *  - impacts are oblique (most near 45°): more ejecta goes downrange, less uprange;
 *  - the curtain is not an even cone but breaks into jets - the rays, a random number
 *    in random directions, so no two craters are alike;
 *  - in the first instants a fan of incandescent melt droplets jets out low and
 *    downrange, cooling from white-yellow to dull red within about half a second;
 *  - large fragments leave slower and land closer, fine grains fly faster and farther.
 *
 * Rate: on the real Moon a crater ≥ 1 m forms somewhere in an 8 × 8 km area only
 * every few years; the game shows one every minute or two, always in view, often close
 * (20-250 m: sizes 0.3-8 m, power law - small ones far more often) - a game liberty
 * (docs/REALISM.md). The impactor itself is not seen: in vacuum it does not glow, and at
 * 20+ km/s it crosses the field of view in a few milliseconds. The first sign is the flash.
 */
const N = 14000;
/** Visible fall of the impactor before it strikes, s. */
const FALL_TIME = 0.05;

export interface FreshCrater {
  x: number;
  z: number;
  r: number;
  age: number;
}

export class Meteors {
  readonly points: THREE.Points;
  readonly fresh: FreshCrater[] = [];
  private pos = new Float32Array(N * 3);
  private vel = new Float32Array(N * 3);
  private life = new Float32Array(N);
  private size = new Float32Array(N);
  /** Incandescence of a melt droplet (1 = white hot, 0 = cold rock). */
  private heat = new Float32Array(N);
  private aHeat = new Float32Array(N);
  private geo: THREE.BufferGeometry;
  private aSize: Float32Array;
  private cursor = 0;
  private timer = 25 + Math.random() * 35;
  /** Impactors on their way down: start and end points, elapsed time, crater radius. */
  private falling: { from: THREE.Vector3; to: THREE.Vector3; t: number; r: number }[] = [];
  /** Streaks of the falling bodies: a fading tail and a bright head per body. */
  readonly streaks: THREE.LineSegments;
  private streakPos = new Float32Array(8 * 6);
  private streakCol = new Float32Array(8 * 6);
  /** Glowing heads of the falling bodies (a 1-pixel line alone is lost at a few hundred metres). */
  readonly heads: THREE.Points;
  private headPos = new Float32Array(8 * 3);
  private ndc = new THREE.Vector3();
  /** Called when a crater forms (terrain update, flash, sound, radio). */
  onImpact?: (x: number, z: number, r: number, dist: number) => void;

  constructor(private terrain: TerrainData) {
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.aSize = new Float32Array(N);
    this.geo.setAttribute('aSize', new THREE.BufferAttribute(this.aSize, 1).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('aHeat', new THREE.BufferAttribute(this.aHeat, 1).setUsage(THREE.DynamicDrawUsage));
    const mat = new THREE.ShaderMaterial({
      uniforms: { uColor: { value: new THREE.Color(0.5, 0.49, 0.47) }, uScale: { value: 700 } },
      vertexShader: `attribute float aSize; attribute float aHeat; uniform float uScale; varying float vHeat;
        void main() { vec4 mv = modelViewMatrix * vec4(position, 1.0); vHeat = aHeat;
          // A glowing droplet is seen by its light, not its size: at least 2.5 px while hot.
          gl_PointSize = clamp(aSize * uScale / max(-mv.z, 0.1), 2.0 + 1.5 * step(0.05, aHeat), 40.0); gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `uniform vec3 uColor; varying float vHeat;
        void main() { vec2 d = gl_PointCoord - 0.5; if (dot(d, d) > 0.25) discard;
          // Fresh, immature regolith is brighter; melt glows white-yellow, cooling to dull red.
          vec3 glow = mix(vec3(1.6, 0.35, 0.08), vec3(5.0, 4.2, 2.6), vHeat * vHeat) * vHeat;
          gl_FragColor = vec4(uColor * 1.3 * (1.0 - vHeat) + glow, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.points = new THREE.Points(this.geo, mat);
    this.points.frustumCulled = false;

    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(this.streakPos, 3).setUsage(THREE.DynamicDrawUsage));
    sg.setAttribute('color', new THREE.BufferAttribute(this.streakCol, 3).setUsage(THREE.DynamicDrawUsage));
    sg.setDrawRange(0, 0);
    this.streaks = new THREE.LineSegments(
      sg,
      new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }),
    );
    this.streaks.frustumCulled = false;

    const hg = new THREE.BufferGeometry();
    hg.setAttribute('position', new THREE.BufferAttribute(this.headPos, 3).setUsage(THREE.DynamicDrawUsage));
    hg.setDrawRange(0, 0);
    this.heads = new THREE.Points(
      hg,
      new THREE.ShaderMaterial({
        vertexShader: 'void main() { gl_PointSize = 9.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: `void main() { float r = length(gl_PointCoord - 0.5) * 2.0; float a = exp(-r * r * 4.0);
          gl_FragColor = vec4(vec3(1.0, 0.95, 0.85) * a * 1.6, a); }`,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    this.heads.frustumCulled = false;
  }

  readonly curtains = new THREE.Group();
  private curtainList: { m: THREE.Mesh; u: { uT: { value: number }; uR: { value: number }; uV: { value: number } }; t: number; T: number }[] = [];
  private light = new THREE.Color(0.5, 0.49, 0.47);

  private addCurtain(x: number, z: number, r: number, rays: { a: number; w: number; k: number }[], down: number, asym: number): void {
    const g = 1.62, v = Math.sqrt(g * r * 2) * 1.6;
    // Unit cone: y 0..1 (base -> rim), radius 1 + y; scaled in the vertex shader.
    const geo = new THREE.CylinderGeometry(2, 1, 1, 96, 6, true);
    geo.translate(0, 0.5, 0);
    const u = { uT: { value: 0 }, uR: { value: r }, uV: { value: v } };
    const rayA = new Float32Array(12), rayW = new Float32Array(12);
    rays.slice(0, 12).forEach((q, k) => { rayA[k] = q.a; rayW[k] = q.w * 2 + 0.05; });
    const mat = new THREE.ShaderMaterial({
      uniforms: { ...u, uLight: { value: this.light }, uRayA: { value: rayA }, uRayW: { value: rayW }, uNR: { value: Math.min(12, rays.length) }, uDown: { value: down }, uAsym: { value: asym } },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        uniform float uT, uR, uV; varying float vY; varying float vA; varying float vFace;
        void main() {
          // Base radius: the ejecta front; height: the curtain's top, rising then falling.
          float rb = uR + uV * 0.7 * uT;
          float H = max(0.0, uV * 0.7 * uT - 0.5 * 1.62 * uT * uT * 0.35);
          vec3 p = position;
          vY = p.y; vA = atan(p.z, p.x);
          float rad = mix(rb, rb + H, p.y);
          vec3 rdir = normalize(vec3(p.x, 0.0, p.z) + 1e-5);
          vec4 wp = modelMatrix * vec4(rdir * rad + vec3(0.0, p.y * H, 0.0), 1.0);
          // The sheet's normal (a 45-degree cone) against the view: seen edge-on it is thin.
          vec3 nrm = normalize(rdir - vec3(0.0, 1.0, 0.0));
          vFace = abs(dot(nrm, normalize(cameraPosition - wp.xyz)));
          gl_Position = projectionMatrix * viewMatrix * wp;
        }`,
      fragmentShader: /* glsl */ `
        uniform float uT, uR, uV; uniform vec3 uLight; uniform float uRayA[12]; uniform float uRayW[12]; uniform float uNR; uniform float uDown, uAsym;
        varying float vY; varying float vA; varying float vFace;
        void main() {
          // Thicker in the rays and downrange, ragged at the rim, thinning with time.
          float ray = 0.35;
          for (int k = 0; k < 12; k++) { if (float(k) >= uNR) break; float d = abs(mod(vA - uRayA[k] + 3.14159, 6.28318) - 3.14159); ray += exp(-d * d / (uRayW[k] * uRayW[k])) * 0.9; }
          ray *= 1.0 + uAsym * cos(vA - uDown);
          float T = 2.0 * uV * 0.7 / 1.62 * 1.4;
          float fade = 1.0 - smoothstep(0.15 * T, T, uT);
          // Streaky (grain jets along the curtain) and ragged at the top: the rim height
          // wanders with azimuth, the sheet thins upward.
          float q = vA * 9.549;
          float h1 = fract(sin(floor(q * 6.0) * 12.9898) * 43758.5453), h2 = fract(sin(floor(q * 6.0 + 1.0) * 12.9898) * 43758.5453);
          float streak = mix(h1, h2, smoothstep(0.0, 1.0, fract(q * 6.0)));
          float g1 = fract(sin(floor(q) * 78.233) * 43758.5453), g2 = fract(sin(floor(q + 1.0) * 78.233) * 43758.5453);
          float top = 0.35 + 0.55 * mix(g1, g2, smoothstep(0.0, 1.0, fract(q)));
          float a = ray * fade * smoothstep(0.0, 0.12, vY) * (1.0 - smoothstep(top * 0.5, top, vY)) * (0.35 + 0.9 * streak) * 0.45;
          a *= smoothstep(0.08, 0.35, vFace);
          gl_FragColor = vec4(uLight * 1.25, clamp(a, 0.0, 0.85));
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, this.terrain.height(x, z), z);
    m.frustumCulled = false;
    this.curtains.add(m);
    this.curtainList.push({ m, u: mat.uniforms as unknown as { uT: { value: number }; uR: { value: number }; uV: { value: number } }, t: 0, T: (2 * v * 0.7 / 1.62) * 1.4 });
  }

  private updateCurtains(dt: number): void {
    for (let i = this.curtainList.length - 1; i >= 0; i--) {
      const c = this.curtainList[i];
      c.t += dt;
      c.u.uT.value = c.t;
      if (c.t > c.T) {
        this.curtains.remove(c.m);
        c.m.geometry.dispose();
        (c.m.material as THREE.Material).dispose();
        this.curtainList.splice(i, 1);
      }
    }
  }

  setLight(c: THREE.Color): void {
    this.light.copy(c);
    ((this.points.material as THREE.ShaderMaterial).uniforms.uColor.value as THREE.Color).copy(c);
  }

  /**
   * Strike now at a point (also used for testing). `dirX, dirZ`: horizontal direction
   * of travel of the impactor, `angle`: its angle above the horizon (rad).
   */
  strike(x: number, z: number, r: number, fromX: number, fromZ: number, dirX = 1, dirZ = 0, angle = Math.PI / 4): void {
    const t = this.terrain;
    const g = 1.62;
    const down = Math.atan2(dirZ, dirX);
    // Downrange excess grows as the impact gets shallower (none for a vertical one).
    const asym = 0.9 * Math.max(0, 1 - angle / (Math.PI / 2));
    // Rays: 4-11 jets in random directions, of random strength and width.
    const nRays = 4 + Math.floor(Math.random() * 8);
    const rays: { a: number; w: number; k: number }[] = [];
    for (let k = 0; k < nRays; k++) rays.push({ a: Math.random() * Math.PI * 2, w: 0.03 + Math.random() * 0.08, k: 0.3 + Math.random() });
    const rayK = rays.reduce((m, q) => m + q.k, 0);
    const azimuth = (): number => {
      for (;;) {
        let a: number;
        if (Math.random() < 0.55) {
          // Into a ray, chosen by its strength.
          let u = Math.random() * rayK, q = rays[0];
          for (const ray of rays) if ((u -= ray.k) <= 0) { q = ray; break; }
          const gs = Math.sqrt(-2 * Math.log(Math.random() + 1e-9)) * Math.cos(2 * Math.PI * Math.random());
          a = q.a + gs * q.w;
        } else a = Math.random() * Math.PI * 2;
        if (Math.random() * (1 + asym) < 1 + asym * Math.cos(a - down)) return a;
      }
    };
    const n = Math.min(6000, Math.round(500 + r * r * 380));
    for (let k = 0; k < n; k++) {
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % N;
      const a = azimuth();
      const rr = r * (0.3 + 0.7 * Math.sqrt(Math.random()));
      const px = x + Math.cos(a) * rr, pz = z + Math.sin(a) * rr;
      // Grain size: mostly fine, a few large fragments (they leave slower).
      const sz = 0.02 + 0.14 * Math.pow(Math.random(), 4) * Math.min(1, r / 4);
      const slow = 1 / (1 + sz * 6);
      // Curtain at ~45°: speed ∝ √(g·R) · (R/r)^~1.2 (faster from deeper inside).
      const v = Math.sqrt(g * r * 2) * Math.pow(r / Math.max(rr, 0.2 * r), 1.1) * (0.6 + 0.6 * Math.random()) * slow;
      const el = (38 + Math.random() * 16) * (Math.PI / 180);
      this.pos.set([px, t.height(px, pz) + 0.05, pz], i * 3);
      this.vel.set([Math.cos(a) * Math.cos(el) * v, Math.sin(el) * v, Math.sin(a) * Math.cos(el) * v], i * 3);
      this.life[i] = 1;
      this.size[i] = sz;
      this.heat[i] = 0;
    }
    // Melt jetting: fast, low, downrange droplets from the point of contact.
    const melt = Math.min(260, Math.round(30 + r * 30));
    const vj = Math.sqrt(g * r * 2) * 4;
    for (let k = 0; k < melt; k++) {
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % N;
      const a = down + (Math.random() - 0.5) * (1.2 + 2.2 * (1 - asym));
      const el = (8 + Math.random() * 22) * (Math.PI / 180);
      const v = vj * (0.5 + Math.random());
      this.pos.set([x, t.height(x, z) + 0.1, z], i * 3);
      this.vel.set([Math.cos(a) * Math.cos(el) * v, Math.sin(el) * v, Math.sin(a) * Math.cos(el) * v], i * 3);
      this.life[i] = 1;
      this.size[i] = 0.015 + 0.03 * Math.random();
      this.heat[i] = 0.75 + 0.25 * Math.random();
    }
    this.fresh.push({ x, z, r, age: 0 });
    // The curtain of fine grains: an inverted cone at ~45 deg, its base sweeping outward
    // with the ejecta front, thinning and collapsing as the grains fall back.
    this.addCurtain(x, z, r, rays, down, asym);
    if (this.fresh.length > 12) this.fresh.shift();
    this.onImpact?.(x, z, r, Math.hypot(x - fromX, z - fromZ));
  }

  /**
   * Start the visible fall of an impactor onto (x, z), watched from `eye`; it strikes
   * FALL_TIME later. The fall starts ~19° above the target as seen from the eye (inside
   * the view) and arrives from one side at 35–65°, so it crosses the screen diagonally.
   */
  launch(x: number, z: number, r: number, eye: THREE.Vector3): void {
    const to = new THREE.Vector3(x, this.terrain.height(x, z), z);
    const dx = x - eye.x, dz = z - eye.z, dist = Math.hypot(dx, dz) || 1;
    const height = Math.min(400, Math.max(40, dist * 0.35));
    const el = ((35 + Math.random() * 30) * Math.PI) / 180;
    const side = Math.random() < 0.5 ? -1 : 1;
    // Mostly across the line of sight, a little away from the eye.
    const ax = (-dz / dist) * side + (dx / dist) * 0.4, az = (dx / dist) * side + (dz / dist) * 0.4;
    const k = height / Math.tan(el) / Math.hypot(ax, az);
    const from = new THREE.Vector3(x + ax * k, to.y + height, z + az * k);
    this.falling.push({ from, to, t: 0, r });
  }

  /** Pick an impact point in the camera's view, 80–450 m away, inside the map. */
  private pickTarget(around: THREE.Vector3, camera: THREE.Camera): [number, number] | null {
    const fwd = camera.getWorldDirection(this.ndc);
    const base = Math.atan2(fwd.x, fwd.z);
    for (let i = 0; i < 12; i++) {
      const a = base + (Math.random() - 0.5) * 0.8;
      // Often close: a third within 20-60 m, the rest out to 250 m (never on the rover).
      const d = Math.random() < 0.35 ? 20 + Math.random() * 40 : 60 + Math.random() * 190;
      const x = around.x + Math.sin(a) * d, z = around.z + Math.cos(a) * d;
      if (!this.terrain.inside(x, z)) continue;
      // The crater and the lower part of the fall must be on screen.
      const p = this.ndc.set(x, this.terrain.height(x, z) + 2, z).project(camera);
      if (p.z < 1 && Math.abs(p.x) < 0.85 && p.y > -0.9 && p.y < 0.6) return [x, z];
    }
    return null;
  }

  update(dt: number, around: THREE.Vector3, camera: THREE.Camera): void {
    this.timer -= dt;
    if (this.timer <= 0) {
      const target = this.pickTarget(around, camera);
      // Nothing suitable in view (looking at the sky, map edge): try again shortly.
      this.timer = target ? 45 + Math.random() * 90 : 3;
      if (target) {
        // Size: cumulative N(>D) ∝ D^-2 between 0.3 and 8 m crater radius; near the rover
        // only small ones (a big one would bury it).
        const dist = Math.hypot(target[0] - around.x, target[1] - around.z);
        const rmax = Math.min(8, 0.6 + dist * 0.04);
        this.launch(target[0], target[1], Math.min(rmax, 0.3 * Math.pow(1 - Math.random() * 0.995, -0.5)), camera.position);
      }
    }
    this.updateFalling(dt, around);
    this.updateCurtains(dt);
    for (const c of this.fresh) c.age += dt;
    const g = 1.62;
    const t = this.terrain;
    let n = 0;
    for (let i = 0; i < N; i++) {
      if (this.life[i] <= 0) continue;
      const k = i * 3;
      this.vel[k + 1] -= g * dt;
      // Melt cools by radiation: ~0.25 s e-folding (white -> red -> dark in ~0.6 s).
      if (this.heat[i] > 0) this.heat[i] = Math.max(0, this.heat[i] - dt * (0.6 + 2.5 * this.heat[i]));
      this.pos[k] += this.vel[k] * dt;
      this.pos[k + 1] += this.vel[k + 1] * dt;
      this.pos[k + 2] += this.vel[k + 2] * dt;
      if (this.vel[k + 1] < 0 && this.pos[k + 1] < t.height(this.pos[k], this.pos[k + 2])) {
        this.life[i] = 0;
        continue;
      }
      this.pos.copyWithin(n * 3, k, k + 3);
      if (n !== i) {
        this.vel.copyWithin(n * 3, k, k + 3);
        this.life[n] = this.life[i];
        this.size[n] = this.size[i];
        this.heat[n] = this.heat[i];
        this.life[i] = 0;
      }
      this.aSize[n] = this.size[n];
      this.aHeat[n] = this.heat[n];
      n++;
    }
    this.cursor = n % N;
    this.geo.setDrawRange(0, n);
    // Only the live droplets (packed at the front) go to the GPU, nothing between
    // impacts (the whole set is 270 KB).
    markRange(this.geo.getAttribute('position') as THREE.BufferAttribute, 0, n * 3);
    markRange(this.geo.getAttribute('aSize') as THREE.BufferAttribute, 0, n);
    markRange(this.geo.getAttribute('aHeat') as THREE.BufferAttribute, 0, n);
  }

  private updateFalling(dt: number, around: THREE.Vector3): void {
    let k = 0;
    for (let i = this.falling.length - 1; i >= 0; i--) {
      const f = this.falling[i];
      f.t += dt;
      if (f.t >= FALL_TIME) {
        this.falling.splice(i, 1);
        const d = f.to.clone().sub(f.from);
        this.strike(f.to.x, f.to.z, f.r, around.x, around.z, d.x, d.z, Math.atan2(-d.y, Math.hypot(d.x, d.z)));
        continue;
      }
      if (k >= 8) continue;
      // Head along the straight path; the tail is the last ~40 % of the way, fading out.
      const u = f.t / FALL_TIME, tail = Math.max(0, u - 0.35);
      const P = this.streakPos, C = this.streakCol, o = k * 6;
      P[o] = f.from.x + (f.to.x - f.from.x) * u;
      P[o + 1] = f.from.y + (f.to.y - f.from.y) * u;
      P[o + 2] = f.from.z + (f.to.z - f.from.z) * u;
      P[o + 3] = f.from.x + (f.to.x - f.from.x) * tail;
      P[o + 4] = f.from.y + (f.to.y - f.from.y) * tail;
      P[o + 5] = f.from.z + (f.to.z - f.from.z) * tail;
      C.set([2.4, 2.25, 2.0, 0, 0, 0], o);
      this.headPos.set([P[o], P[o + 1], P[o + 2]], k * 3);
      k++;
    }
    // (Nothing of the impactor is drawn: see the header.)
    k = 0;
    const g = this.streaks.geometry;
    g.setDrawRange(0, k * 2);
    markRange(g.getAttribute('position') as THREE.BufferAttribute, 0, k * 6);
    markRange(g.getAttribute('color') as THREE.BufferAttribute, 0, k * 6);
    const hg = this.heads.geometry;
    hg.setDrawRange(0, k);
    markRange(hg.getAttribute('position') as THREE.BufferAttribute, 0, k * 3);
  }
}
