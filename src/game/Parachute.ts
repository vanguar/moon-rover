import * as THREE from 'three';
import type { TerrainData } from '../terrain/TerrainData';
import { NOISE_GLSL } from '../render/lunar';
import { canopyTexture } from '../landing/canopy';
import { DISK_R, GORE_LEN, GORES, VENT_R } from '../landing/canopySize';
import { CELL, clothSize, type ClothInit } from './clothSim';
import type { ClothAsk } from './clothWorker';

/**
 * Perseverance's parachute on the ground: the drawn cloth and its suspension lines. How the
 * cloth moves is worked out in a worker (clothSim.ts); this side only uploads the result.
 */
export class Parachute {
  readonly group = new THREE.Group();
  /** Resolves when the heap has settled and can be shown. */
  readonly ready: Promise<void>;
  private worker = new Worker(new URL('./clothWorker.ts', import.meta.url), { type: 'module' });
  private n: number;
  private rings: number;
  private secs: number;
  private geo = new THREE.BufferGeometry();
  private lineGeo = new THREE.BufferGeometry();
  private lineRest = new Float32Array(0);
  private lineHem = new Uint32Array(0);
  private lineW = new Float32Array(0);
  private hem0 = new Float32Array(0);
  /** The arrays while they are on this side (null: the worker has them). */
  private back: { p: Float32Array; n: Float32Array } | null = null;
  private acc = 0;

  /**
   * At (cx, cz), the long axis along `axis` (radians from +x toward +z); the lines run to
   * `anchor`, the backshell. `detail` 0..1: mesh fineness.
   */
  constructor(private t: TerrainData, readonly cx: number, readonly cz: number, axis: number, private anchor: { x: number; z: number }, detail: number) {
    const { secs: S, rings: R } = clothSize(detail), N = S * R;
    this.secs = S;
    this.rings = R;
    this.n = N;
    const y0 = t.height(cx, cz), grid = Math.ceil(34 / CELL) + 1, h = ((grid - 1) * CELL) / 2;
    const ground = new Float32Array(grid * grid);
    for (let j = 0; j < grid; j++) for (let i = 0; i < grid; i++) {
      // (The highest of the ground about: the sheet spans what is smaller than its mesh.)
      const x = cx - h + i * CELL, z = cz - h + j * CELL, o = CELL * 0.4;
      ground[j * grid + i] = Math.max(t.height(x, z), t.height(x + o, z + o), t.height(x - o, z + o), t.height(x + o, z - o), t.height(x - o, z - o)) - y0;
    }
    this.group.position.set(cx, y0, cz);

    // One more column of vertices closes the seam of the texture.
    const tri: number[] = [], uv = new Float32Array((N + R) * 2);
    const vid = (i: number, k: number) => (k === S ? N + i : i * S + k);
    for (let i = 0; i < R; i++)
      for (let k = 0; k <= S; k++) {
        uv[vid(i, k) * 2] = k / S;
        uv[vid(i, k) * 2 + 1] = 1 - (VENT_R + ((GORE_LEN - VENT_R) * i) / (R - 1)) / GORE_LEN;
        if (i < R - 1 && k < S) tri.push(vid(i, k), vid(i, k + 1), vid(i + 1, k), vid(i, k + 1), vid(i + 1, k + 1), vid(i + 1, k));
      }
    for (const a of ['position', 'normal']) this.geo.setAttribute(a, new THREE.BufferAttribute(new Float32Array((N + R) * 3), 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    this.geo.setIndex(tri);
    this.geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 18);
    const mesh = new THREE.Mesh(this.geo, clothMaterial());
    mesh.castShadow = mesh.receiveShadow = true;
    this.group.add(mesh);

    this.ready = new Promise((done) => {
      this.worker.onmessage = (e: MessageEvent<{ p: Float32Array; n: Float32Array }>) => {
        const first = !this.back && this.lineRest.length === 0;
        this.back = e.data;
        if (first) this.rig(e.data.p);
        this.upload(e.data.p, e.data.n);
        if (first) done();
      };
    });
    const init: ClothInit = { ground, grid, axis, secs: S, rings: R };
    this.worker.postMessage(init, [ground.buffer]);
  }

  /** The suspension lines, laid out from the settled hem. */
  private rig(p: Float32Array): void {
    const { t, cx, cz, anchor } = this, R = this.rings, S = this.secs, y0 = this.group.position.y;
    const id = (i: number, k: number) => i * S + ((k + S) % S);
    const ground = (x: number, z: number) => t.height(cx + x, cz + z) - y0;
    // Where cloth lies (0.4 m cells): the lines pass under it.
    const cell = (x: number, z: number) => Math.floor(x / 0.4) * 4096 + Math.floor(z / 0.4), under = new Set<number>();
    for (let q = 0; q < this.n; q++) under.add(cell(p[q * 3], p[q * 3 + 2]));
    // Suspension lines (Technora, ~3 mm): from the hem in slack curves to the riser.
    const lines = 80, segs = 26, side = 3;
    const la = new THREE.Vector2(anchor.x - cx, anchor.z - cz);
    const dir = la.clone().normalize(), conf = la.clone().addScaledVector(dir, -3.2);
    const pos: number[] = [], nor: number[] = [], idx: number[] = [], hem: number[] = [], lw: number[] = [];
    this.hem0 = new Float32Array(lines * 3);
    let seed = 80;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    for (let l = 0; l < lines; l++) {
      const q = id(R - 1, Math.round((l / lines) * S)) * 3;
      const ax = p[q], ay = p[q + 1], az = p[q + 2];
      this.hem0.set([ax, ay, az], l * 3);
      const s1 = rnd() * 6.28, s2 = rnd() * 6.28, amp = 0.25 + rnd() * 0.8, spread = (rnd() - 0.5) * 0.35;
      const pt = (s: number) => {
        // Gathered into the riser over the last metres.
        const b = 1 - (1 - s) ** 2.1, fan = Math.sin(Math.PI * s);
        const w = fan * (amp * Math.sin(s * 5 + s1) + 0.4 * amp * Math.sin(s * 13 + s2) + 0.1 * Math.sin(s * 37 + s1));
        const x = ax + (conf.x + spread * dir.y - ax) * b - dir.y * w, z = az + (conf.y - spread * dir.x - az) * b + dir.x * w;
        const lift = 0.012 + 0.03 * Math.max(0, Math.sin(s * 19 + s2)) ** 4;
        const gy = ground(x, z);
        return new THREE.Vector3(x, s > 0 && under.has(cell(x, z)) ? gy - 0.03 : Math.max(gy + lift, ay * Math.max(0, 1 - s * 9)), z);
      };
      const base = pos.length / 3, d = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0), e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
      for (let i = 0; i <= segs; i++) {
        const s = i / segs, c = pt(s);
        d.copy(pt(Math.min(1, s + 0.01))).sub(pt(Math.max(0, s - 0.01))).normalize();
        e1.crossVectors(d, up).normalize();
        e2.crossVectors(e1, d);
        for (let j = 0; j < side; j++) {
          const a = (j / side) * Math.PI * 2;
          pos.push(c.x, c.y, c.z);
          nor.push(e1.x * Math.cos(a) + e2.x * Math.sin(a), e1.y * Math.cos(a) + e2.y * Math.sin(a), e1.z * Math.cos(a) + e2.z * Math.sin(a));
          hem.push(l);
          lw.push(Math.max(0, 1 - s * 7) ** 2);
          if (i < segs) {
            const o = base + i * side, j1 = (j + 1) % side;
            idx.push(o + j, o + j1, o + side + j, o + j1, o + side + j1, o + side + j);
          }
        }
      }
    }
    this.lineRest = new Float32Array(pos);
    this.lineHem = new Uint32Array(hem);
    this.lineW = new Float32Array(lw);
    this.lineGeo = new THREE.BufferGeometry();
    this.lineGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3).setUsage(THREE.DynamicDrawUsage));
    this.lineGeo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    this.lineGeo.setIndex(idx);
    const lineMesh = new THREE.Mesh(this.lineGeo, lineMaterial());
    lineMesh.frustumCulled = false;
    lineMesh.receiveShadow = true;
    this.group.add(lineMesh);
  }

  private upload(p: Float32Array, nr: Float32Array): void {
    const { n } = this, S = this.secs, R = this.rings;
    const pa = this.geo.getAttribute('position') as THREE.BufferAttribute, na = this.geo.getAttribute('normal') as THREE.BufferAttribute;
    const P = pa.array as Float32Array, Q = na.array as Float32Array;
    P.set(p);
    Q.set(nr);
    for (let i = 0; i < R; i++)
      for (let c = 0; c < 3; c++) {
        P[(n + i) * 3 + c] = P[i * S * 3 + c];
        Q[(n + i) * 3 + c] = Q[i * S * 3 + c];
      }
    pa.needsUpdate = na.needsUpdate = true;
    // The first metres of each line go with the hem they are sewn to.
    const la = this.lineGeo.getAttribute('position') as THREE.BufferAttribute, L = la.array as Float32Array, seg = (R - 1) * S;
    for (let i = 0; i < this.lineW.length; i++) {
      const w = this.lineW[i];
      if (w === 0) continue;
      const l = this.lineHem[i], q = (seg + (Math.round((l / GORES) * S) % S)) * 3;
      for (let c = 0; c < 3; c++) L[i * 3 + c] = this.lineRest[i * 3 + c] + (p[q + c] - this.hem0[l * 3 + c]) * w;
    }
    la.needsUpdate = true;
  }

  /** Metres from the heap beyond which the cloth is not moved (a pixel or less). */
  static readonly RANGE = 220;

  /** wheels: what stands on the cloth (world x, z), pressed down there. */
  update(dt: number, camera: THREE.Vector3, wind: THREE.Vector3, wheels: { x: number; z: number }[]): void {
    if (Math.hypot(camera.x - this.cx, camera.z - this.cz) > Parachute.RANGE) return;
    this.acc = Math.min(this.acc + dt, 0.05);
    // (While the worker is still at the last frame, time adds up for the next.)
    if (!this.back) return;
    const on = wheels.map((w) => [w.x - this.cx, w.z - this.cz]).filter(([x, z]) => Math.abs(x) < 14 && Math.abs(z) < 14).flat();
    const ask: ClothAsk = { dt: this.acc, wx: wind.x, wz: wind.z, wheels: on, ...this.back };
    this.acc = 0;
    this.back = null;
    this.worker.postMessage(ask, [ask.p.buffer, ask.n.buffer]);
  }
}

function clothMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ map: canopyTexture(), roughness: 0.82, side: THREE.DoubleSide, alphaTest: 0.5 });
  m.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vCl;\nvarying vec3 vClW;')
      .replace('#include <fog_vertex>', `#include <fog_vertex>\nvCl = vec2(uv.x * ${(2 * Math.PI * DISK_R).toFixed(2)}, uv.y * ${GORE_LEN.toFixed(2)});\nvClW = position;`);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec2 vCl;\nvarying vec3 vClW;\n${NOISE_GLSL}
// Creases of thin cloth: sharp ridges of a folded noise at two sizes (m).
vec2 creaseSlope(vec2 q, float fw) {
vec2 s = vec2(0.0);
float f = 1.1, h = 0.055;
mat2 r = mat2(0.8, 0.6, -0.6, 0.8), m = r;
for (int i = 0; i < 4; i++) {
  vec3 n = lnoised(m * q * f + float(i) * 7.3);
  float d = 2.0 * n.x - 1.0, k = 1.0 - abs(d);
  s += (n.yz * m) * (-4.0 * k * tanh(d * 12.0)) * f * h * (1.0 - smoothstep(0.15, 0.6, fw * f));
  f *= 2.3; h *= 0.36; m = r * m;
}
return s;
}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
{
float fw = max(length(dFdx(vCl)), length(dFdy(vCl)));
vec2 cs = creaseSlope(vCl, fw);
vec3 sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition);
vec3 r1 = cross(sy, normal), r2 = cross(normal, sx);
float det = dot(sx, r1);
normal = normalize(abs(det) * normal - sign(det) * (dot(cs, dFdx(vCl)) * r1 + dot(cs, dFdy(vCl)) * r2));
}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
{
// A year of dust: thick in the hollows and along the folds, thin on the crests.
vec3 nw = normalize(cross(dFdx(vClW), dFdy(vClW)));
float flatUp = smoothstep(0.55, 0.98, abs(nw.y));
float d = lnoised(vCl * 0.55 + 3.0).x * 0.6 + lnoised(vCl * 2.3).x * 0.4;
float dust = clamp(0.5 + 0.45 * smoothstep(0.3, 0.72, d) * (0.45 + 0.55 * flatUp), 0.0, 0.9);
diffuseColor.rgb = mix(diffuseColor.rgb * vec3(0.95, 0.9, 0.84), vec3(0.43, 0.265, 0.18), dust);
// Sand blown into the folds and over the edges.
float sandy = smoothstep(0.62, 0.72, lnoised(vClW.xz * 0.9 + 11.0).x * 0.7 + lnoised(vClW.xz * 3.7).x * 0.3) * flatUp;
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.29, 0.17, 0.11), sandy * 0.85);
}`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
#if NUM_DIR_LIGHTS > 0
{
// Thin nylon lets a third of the light through: a fold lit from behind glows.
float back = max(0.0, -dot(normal, directionalLights[0].direction));
reflectedLight.directDiffuse += back * 0.3 * directionalLights[0].color * BRDF_Lambert(material.diffuseColor);
}
#endif`);
  };
  return m;
}

/** Thin cords: never narrower than about a pixel, but then only as visible as they are wide. */
function lineMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: 0x9a5a38, roughness: 0.85, transparent: true, depthWrite: false });
  m.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying float vCov;').replace(
      '#include <begin_vertex>',
      `vec3 transformed = position;
{
  float dist = max(0.1, -(modelViewMatrix * vec4(position, 1.0)).z);
  float px = dist * 2.0 / (projectionMatrix[1][1] * 720.0);
  float r = max(0.0022, px * 0.5);
  vCov = min(1.0, 0.0022 / r * 1.4);
  transformed += normal * r;
}`,
    );
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vCov;').replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.a *= vCov;');
  };
  return m;
}
