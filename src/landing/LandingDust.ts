import * as THREE from 'three';
import type { TerrainData } from '../terrain/TerrainData';

/**
 * Dust blown by a descent engine (Apollo LM, the MSL / Mars 2020 sky crane).
 *
 * What the films and the plume-impingement studies show (16 mm DAC films of Apollo 11-17;
 * Immer, Metzger et al. 2011, "Apollo 12 Lunar Module exhaust plume impingement on Lunar
 * Surveyor III"; Lane & Metzger 2015): the exhaust scours the fine soil into a thin sheet
 * that leaves at 1-3° above the ground at hundreds of m/s. In vacuum it does not billow
 * or hang - it streams straight out and is gone at engine cutoff. On film it reads as a
 * translucent, moving haze over the ground with a soft radial grain (motion-blurred
 * streams of grains), thick enough to hide the surface, while boulders and their shadows
 * show through. Nothing in it is a sharp line: the grain is soft, broken and turbulent.
 *
 * Drawn here as
 *  - a sheet that follows the terrain (a polar mesh re-draped on the ground; so it never
 *    cuts into a slope along a hard edge) with soft domain-warped 3-D noise streaming
 *    outward - no seam at any angle, no ruled sunburst;
 *  - puffs: soft clumps flying out ballistically, stretched by the motion blur of a
 *    1/60 s exposure, which give the sheet its volume when seen from the side.
 * Sunlit grains forward-scatter: the dust only adds light (a grey veil darkened the soil).
 */
const RINGS = 28;
const SEGS = 144;
const R_MAX = 70;
const PUFFS = 700;
/** Grain sprays kicked up where the footpads touch down. */
const KICKS = 200;

const NOISE = /* glsl */ `
uint hu3(uvec3 v) { v = v * 1664525u + 1013904223u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> 16u; v.x += v.y * v.z; return v.x; }
float h3(vec3 i) { return float(hu3(uvec3(ivec3(i) + 32768))) * (1.0 / 4294967295.0); }
float vn3(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(h3(i), h3(i + vec3(1, 0, 0)), f.x), mix(h3(i + vec3(0, 1, 0)), h3(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(h3(i + vec3(0, 0, 1)), h3(i + vec3(1, 0, 1)), f.x), mix(h3(i + vec3(0, 1, 1)), h3(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
// The descent stage's shadow: grains behind it (seen from the Sun) are not lit.
// uBody: the body's centre relative to the sheet's origin; ~2.2 m radius.
float lmShade(vec3 p, vec3 sun, vec3 body) {
  vec3 c = body - p;
  float t = dot(c, sun);
  float d = length(c - t * sun);
  return t > 0.0 ? smoothstep(1.6, 2.8, d) : 1.0;
}`;

export class LandingDust {
  readonly group = new THREE.Group();
  readonly u = { uTime: { value: 0 }, uAmt: { value: 0 }, uReach: { value: 1 }, uSun: { value: new THREE.Vector3(0, 1, 0) }, uBody: { value: new THREE.Vector3(0, 1e5, 0) } };
  private sheetGeo: THREE.BufferGeometry;
  private gy: Float32Array;
  private local: Float32Array;
  private drapedAt = new THREE.Vector3(1e9, 0, 0);
  private drapeT = 0;
  private puffs: THREE.InstancedMesh;
  private pPos: Float32Array;
  private pDir: Float32Array;
  private pSize: Float32Array;
  private pA: Float32Array;
  private st: { a: number; r: number; v: number; h: number; s: number; age: number; life: number; o: number }[] = [];
  private mats: THREE.Material[] = [];
  private kicks: { p: THREE.Vector3; v: THREE.Vector3; s: number; age: number; o: number; live: boolean }[] = [];
  private kickT = 0;

  /** k: brightness scale (the Moon's sunlit dust; Mars' redder, dimmer). */
  constructor(private terrain: TerrainData, color = new THREE.Color(1.0, 0.98, 0.94), k = 1) {
    // ---- Sheet: polar mesh, rings closer near the centre.
    const n = (RINGS + 1) * SEGS;
    this.local = new Float32Array(n * 2);
    this.gy = new Float32Array(n);
    const pos = new Float32Array(n * 3);
    for (let i = 0; i <= RINGS; i++) {
      const r = R_MAX * Math.pow(i / RINGS, 1.6);
      for (let j = 0; j < SEGS; j++) {
        const a = (j / SEGS) * Math.PI * 2, o = i * SEGS + j;
        this.local[o * 2] = Math.cos(a) * r;
        this.local[o * 2 + 1] = Math.sin(a) * r;
        pos[o * 3] = this.local[o * 2];
        pos[o * 3 + 2] = this.local[o * 2 + 1];
      }
    }
    const idx: number[] = [];
    for (let i = 0; i < RINGS; i++) {
      for (let j = 0; j < SEGS; j++) {
        const a = i * SEGS + j, b = i * SEGS + ((j + 1) % SEGS), c = a + SEGS, d = b + SEGS;
        idx.push(a, b, c, b, d, c);
      }
    }
    this.sheetGeo = new THREE.BufferGeometry();
    this.sheetGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.sheetGeo.setAttribute('gy', new THREE.BufferAttribute(this.gy, 1).setUsage(THREE.DynamicDrawUsage));
    this.sheetGeo.setIndex(idx);
    for (const [lift, kk] of [[0.3, 1.0], [0.85, 0.55]] as const) {
      const m = new THREE.ShaderMaterial({
        uniforms: { ...this.u, uLift: { value: lift }, uK: { value: kk * k }, uCol: { value: color } },
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        vertexShader: /* glsl */ `
          attribute float gy; uniform float uLift; varying vec2 vL; varying float vY;
          // The sheet leaves the ground at ~2°: it rises with distance.
          void main() { vL = position.xz; vY = gy + uLift + length(position.xz) * 0.035; gl_Position = projectionMatrix * modelViewMatrix * vec4(position.x, vY, position.z, 1.0); }`,
        fragmentShader: /* glsl */ `
          varying vec2 vL; varying float vY; uniform float uTime, uAmt, uReach, uK; uniform vec3 uCol, uSun, uBody;
          ${NOISE}
          void main() {
            float r = length(vL);
            vec2 dir = vL / max(r, 1e-3);
            // Turbulence: the streams wander a little in angle (domain warp, slow).
            float w = (vn3(vec3(dir * 2.2, r * 0.05 - uTime * 0.6)) - 0.5) * 0.5;
            vec2 dw = vec2(dir.x * cos(w) - dir.y * sin(w), dir.x * sin(w) + dir.y * cos(w));
            // Soft radial grain: noise on a circle (no seam) stretched along the flow,
            // streaming outward; three octaves, low contrast.
            float s = 0.0, amp = 0.55, fa = 5.0, fr = 0.07, sp = 9.0;
            for (int o = 0; o < 3; o++) {
              s += amp * vn3(vec3(dw * fa, (r - uTime * sp) * fr));
              amp *= 0.5; fa *= 2.3; fr *= 2.0; sp *= 1.6;
            }
            s /= 0.9625;
            // Clumps: the sheet is patchy, thicker in some sectors.
            float clump = vn3(vec3(dw * 1.6 + 7.0, r * 0.03 - uTime * 0.35));
            // Near the nozzle the streams crowd together: there the grain fades into an even
            // haze, so the flow never converges into a drawn sunburst.
            float grain = smoothstep(0.3, 0.8, s);
            float dens = mix(0.55, 0.3 + 0.7 * grain, smoothstep(3.0, 14.0, r)) * (0.7 + 0.6 * clump);
            // Envelope: scoured clean right under the nozzle, thickest some metres out,
            // thinning with a ragged edge (jets reach out unevenly).
            float reach = uReach * (0.65 + 0.7 * vn3(vec3(dir * 1.8, uTime * 0.15)));
            dens *= smoothstep(0.8, 5.0, r) * (1.0 - smoothstep(reach * 0.25, reach, r));
            gl_FragColor = vec4(uCol * dens * uAmt * 0.06 * uK * lmShade(vec3(vL.x, vY, vL.y), uSun, uBody), 1.0);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }`,
      });
      // The sheet lies centimetres above the ground: seen from the cabin or from afar the
      // depth buffer cannot tell them apart - it is pulled toward the camera.
      m.polygonOffset = true;
      m.polygonOffsetFactor = -2;
      m.polygonOffsetUnits = -60;
      this.mats.push(m);
      const mesh = new THREE.Mesh(this.sheetGeo, m);
      mesh.frustumCulled = false;
      mesh.renderOrder = 3;
      this.group.add(mesh);
    }
    // ---- Puffs: instanced camera-facing quads stretched along their flight (motion blur).
    const q = new THREE.InstancedBufferGeometry();
    q.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    q.setIndex([0, 1, 2, 0, 2, 3]);
    const N = PUFFS + KICKS;
    this.pPos = new Float32Array(N * 3);
    this.pDir = new Float32Array(N * 4);
    this.pSize = new Float32Array(N * 2);
    this.pA = new Float32Array(N * 2);
    q.setAttribute('iPos', new THREE.InstancedBufferAttribute(this.pPos, 3).setUsage(THREE.DynamicDrawUsage));
    q.setAttribute('iDir', new THREE.InstancedBufferAttribute(this.pDir, 4).setUsage(THREE.DynamicDrawUsage));
    q.setAttribute('iSize', new THREE.InstancedBufferAttribute(this.pSize, 2).setUsage(THREE.DynamicDrawUsage));
    q.setAttribute('iA', new THREE.InstancedBufferAttribute(this.pA, 2).setUsage(THREE.DynamicDrawUsage));
    q.instanceCount = PUFFS + KICKS;
    const pm = new THREE.ShaderMaterial({
      uniforms: { uCol: { value: color }, uK: { value: k }, uSun: this.u.uSun, uBodyW: { value: new THREE.Vector3(0, 1e5, 0) } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute vec3 iPos; attribute vec4 iDir; attribute vec2 iSize; attribute vec2 iA;
        varying vec2 vUv; varying vec2 vA; varying float vSh; uniform vec3 uSun, uBodyW;
        ${NOISE}
        void main() {
          vSh = lmShade(iPos, uSun, uBodyW);
          vec4 c = viewMatrix * vec4(iPos, 1.0);
          vec3 dv = (viewMatrix * vec4(iDir.xyz, 0.0)).xyz;
          // Streak along the flight as projected on the screen; seen end-on it is round.
          float sl = length(dv.xy);
          vec2 ax = sl > 1e-4 ? dv.xy / sl : vec2(1.0, 0.0);
          vec2 ay = vec2(-ax.y, ax.x);
          float len = iSize.x + iDir.w * sl;
          c.xy += ax * position.x * len + ay * position.y * iSize.x;
          vUv = position.xy; vA = iA;
          gl_Position = projectionMatrix * c;
        }`,
      fragmentShader: /* glsl */ `
        varying vec2 vUv; varying vec2 vA; varying float vSh; uniform vec3 uCol; uniform float uK;
        ${NOISE}
        void main() {
          // A soft clump of grains: gaussian falloff broken by noise (no disc, no edge).
          float g = exp(-dot(vUv, vUv) * 2.6);
          float n = 0.55 + 0.9 * vn3(vec3(vUv * 2.2 + vA.y * 17.0, vA.y * 3.0));
          float a = g * n * vA.x;
          if (a < 0.002) discard;
          gl_FragColor = vec4(uCol * a * 0.012 * uK * vSh, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.mats.push(pm);
    this.puffs = new THREE.InstancedMesh(q, pm, PUFFS + KICKS);
    this.puffs.frustumCulled = false;
    this.puffs.renderOrder = 4;
    for (let i = 0; i < PUFFS; i++) this.st.push({ a: 0, r: 0, v: 0, h: 0, s: 0, age: 1, life: 0, o: Math.random() });
    for (let i = 0; i < KICKS; i++) this.kicks.push({ p: new THREE.Vector3(), v: new THREE.Vector3(), s: 0, age: 0, o: 0, live: false });
    this.group.add(this.puffs);
    this.group.visible = false;
  }

  /**
   * centre: the point under the nozzle (x, z; y unused); amt 0..1: how hard the jet works
   * the soil (it grows as the engine nears the ground); reach: sheet radius, m.
   */
  update(dt: number, centre: THREE.Vector3, amt: number, reach: number, sun: THREE.Vector3, body: THREE.Vector3): void {
    this.u.uAmt.value = amt;
    this.u.uSun.value.copy(sun).normalize();
    (this.puffs.material as THREE.ShaderMaterial).uniforms.uBodyW.value.copy(body);
    this.u.uReach.value = reach;
    this.u.uTime.value += dt;
    this.group.visible = amt > 0.01 || this.kickT > 0;
    if (this.kickT > 0 || this.kicks[0].live) this.updateKicks(dt);
    if (amt <= 0.01) {
      for (let i = 0; i < PUFFS; i++) {
        this.st[i].age = this.st[i].life;
        this.pA[i * 2] = 0;
      }
      this.u.uAmt.value = 0;
      const g = this.puffs.geometry;
      for (const n of ['iPos', 'iDir', 'iSize', 'iA']) (g.getAttribute(n) as THREE.BufferAttribute).needsUpdate = true;
      return;
    }
    const gy0 = this.terrain.height(centre.x, centre.z);
    this.group.position.set(centre.x, gy0, centre.z);
    this.u.uBody.value.copy(body).sub(this.group.position);
    // Re-drape the sheet on the ground when it has moved (and now and then: the terrain
    // under it may refine as tiles load).
    this.drapeT -= dt;
    if (this.drapedAt.distanceToSquared(centre) > 0.25 || this.drapeT < 0) {
      for (let o = 0; o < this.gy.length; o++) {
        this.gy[o] = this.terrain.height(centre.x + this.local[o * 2], centre.z + this.local[o * 2 + 1]) - gy0;
      }
      (this.sheetGeo.getAttribute('gy') as THREE.BufferAttribute).needsUpdate = true;
      this.drapedAt.copy(centre);
      this.drapeT = 0.5;
    }
    // Puffs: emitted near the nozzle's footprint at a rate that grows with the scouring,
    // flying out at tens of m/s (the visible, coarser fraction) rising at 1-3°.
    for (let i = 0; i < PUFFS; i++) {
      const p = this.st[i];
      p.age += dt;
      if (p.age >= p.life) {
        if (Math.random() > amt * 0.9 + 0.05) {
          this.pA[i * 2] = 0;
          continue;
        }
        p.a = Math.random() * Math.PI * 2;
        p.r = 1.5 + Math.random() * 6;
        p.v = 18 + Math.random() * 45;
        p.h = 0.15 + Math.random() * 0.5;
        p.s = 0.45 + Math.random() * 0.8;
        p.age = 0;
        p.life = (reach * (0.5 + Math.random() * 0.6)) / p.v;
        p.o = Math.random();
      }
      p.r += p.v * dt;
      const ca = Math.cos(p.a), sa = Math.sin(p.a);
      const x = centre.x + ca * p.r, z = centre.z + sa * p.r;
      // Rising at ~2° and spreading as it goes (the clump grows with distance).
      const size = p.s * (1 + p.r * 0.06);
      const y = this.terrain.height(x, z) + Math.max(p.h + p.r * 0.035, size * 0.55);
      const f = p.age / p.life;
      this.pPos.set([x, y, z], i * 3);
      // Motion blur: the flight over a 1/60 s exposure.
      this.pDir.set([ca, 0.035, sa, p.v / 60], i * 4);
      this.pSize[i * 2] = size;
      // Thin at birth (the grains are still in the jet's core), thickest a few metres out.
      this.pA[i * 2] = amt * THREE.MathUtils.smoothstep(p.r, 2, 9) * (1 - f) * (1 - f);
      this.pA[i * 2 + 1] = p.o;
    }
    const g = this.puffs.geometry;
    for (const n of ['iPos', 'iDir', 'iSize', 'iA']) (g.getAttribute(n) as THREE.BufferAttribute).needsUpdate = true;
  }

  /**
   * Footpads touching down at ~0.3-0.6 m/s: each throws a low, thin fan of grains a metre
   * or two out. In vacuum there is no cloud - every grain flies its own parabola (1.62 m/s²)
   * and is down again within a second or so.
   */
  kick(pads: THREE.Vector3[], speed: number): void {
    let k = 0;
    const per = Math.floor(KICKS / pads.length);
    for (const pad of pads) {
      for (let n = 0; n < per; n++, k++) {
        const g = this.kicks[k];
        const a = Math.random() * Math.PI * 2, r = 0.45 + Math.random() * 0.25;
        g.p.set(pad.x + Math.cos(a) * r, pad.y + 0.05, pad.z + Math.sin(a) * r);
        // Out of the pad's rim, low (10-30°), up to ~2.5x the touchdown speed.
        const v = speed * (0.8 + Math.random() * 1.8), el = THREE.MathUtils.degToRad(10 + Math.random() * 20);
        g.v.set(Math.cos(a) * Math.cos(el) * v, Math.sin(el) * v, Math.sin(a) * Math.cos(el) * v);
        g.s = 0.06 + Math.random() * 0.12;
        g.age = 0;
        g.o = Math.random();
        g.live = true;
      }
    }
    this.kickT = 3;
  }

  private updateKicks(dt: number): void {
    this.kickT -= dt;
    for (let i = 0; i < KICKS; i++) {
      const g = this.kicks[i], j = PUFFS + i;
      if (!g.live) {
        this.pA[j * 2] = 0;
        continue;
      }
      g.age += dt;
      g.v.y -= 1.62 * dt;
      g.p.addScaledVector(g.v, dt);
      const gy = this.terrain.height(g.p.x, g.p.z);
      if (g.p.y < gy) {
        g.live = false;
        this.pA[j * 2] = 0;
        continue;
      }
      this.pPos.set([g.p.x, g.p.y, g.p.z], j * 3);
      const sp = g.v.length();
      this.pDir.set([g.v.x / sp, g.v.y / sp, g.v.z / sp, sp / 60], j * 4);
      this.pSize[j * 2] = g.s;
      this.pA[j * 2] = 0.9 * Math.min(1, g.age * 20);
      this.pA[j * 2 + 1] = g.o;
    }
  }

  dispose(): void {
    this.sheetGeo.dispose();
    this.puffs.geometry.dispose();
    for (const m of this.mats) m.dispose();
  }
}
