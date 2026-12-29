import * as THREE from 'three';
import { Debris, type Surroundings } from './debris';
import { TOUCH } from './device';
import { painted, type HullParts } from './walkermodel';
import { shared, stoneMaterial } from './shaders';
import { wind } from './wind';

/**
 * What a hard fall does to the walker. Nothing is certain: every blow may leave a dent and scratches, and in a
 * fatal fall may tear a leg off at the knee or the hip, or the cowl, cooler or drill off the hull; the harder
 * the blow, the likelier. A part may also stay hanging on its wires. (The strengths are invented.)
 *
 * Torn power cables spark until the battery's protection cuts them off: short electric arcs that throw drops of
 * molten metal. Nothing burns, there is no oxygen; and the gas, 65 kg/m3, stops a drop 0.4 mm in radius within
 * about 12 cm, so the sparks are small tufts, not sheaves.
 */
export interface Blow { x: number; y: number; z: number; nx: number; ny: number; nz: number; speed: number; leg: number; part: number }

type Part = keyof HullParts;
interface Shape { mesh: THREE.Mesh; pos: Float32Array; normal: Float32Array; info: Float32Array }
interface Loose { body: Debris; name: Part | null; leg: number; grabs: { mesh: THREE.Mesh | THREE.InstancedMesh; i: number; local: THREE.Matrix4 }[] }
/** What a torn end belongs to: a loose piece, the hull (-1) or the thigh of a leg (0..7). */
type Root = Debris | number;
/** A torn wire, in the frame of its root. */
interface Wire { body: Root; at: THREE.Vector3; dir: THREE.Vector3; len: number; bend: THREE.Vector3; color: THREE.Color; live: boolean; thick: number }
interface Drop { x: number; y: number; z: number; vx: number; vy: number; vz: number; heat: number; cool: number; drag: number }

const SEG = 6, WIRES = 64, DROPS = TOUCH ? 90 : 180, STEP = 1 / 240;
const UP = new THREE.Vector3(0, 1, 0), ONE = new THREE.Vector3(1, 1, 1), A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3(), Q = new THREE.Quaternion(), M = new THREE.Matrix4(), I = new THREE.Matrix4();
const HUES = [0x8a4a1c, 0x1c1a18, 0x5e1c12, 0xa89f8c, 0x2a2622].map((c) => new THREE.Color(c));

export interface Host {
  pos: THREE.Vector3; quat: THREE.Quaternion; vel: THREE.Vector3;
  /** Speed of the hull's turning. */
  spin: THREE.Vector3;
  /** Instanced leg members: hip, thigh, shin. */
  members: THREE.InstancedMesh[];
  /** Hip end of the thigh, knee and foot of a leg in the world. */
  joints(leg: number): [THREE.Vector3, THREE.Vector3, THREE.Vector3];
}

export class Wreck {
  readonly group = new THREE.Group();
  /** Legs: 0 whole, 1 the shin is gone, 2 the leg is gone. */
  readonly lost = new Uint8Array(8);
  onSpark?: (p: THREE.Vector3) => void;
  onHit?: (p: THREE.Vector3, speed: number) => void;
  /** The coolant escapes: a cloud from here. */
  onLeak?: (p: THREE.Vector3) => void;
  /** Chance 0..1 (the checks may replace it). */
  chance: () => number = Math.random;
  private shapes = {} as Record<Part, Shape>;
  private loose: Loose[] = [];
  private wires: Wire[] = [];
  private tension = new Map<string, number>();
  private dents: THREE.Vector3[] = [];
  private bent = false;
  private cables: THREE.InstancedMesh;
  private rings: THREE.InstancedMesh;
  private torn: { body: Root; local: THREE.Matrix4 }[] = [];
  private drops: Drop[] = [];
  private glow: THREE.InstancedMesh;
  private flash = { t: 1, x: 0, y: 0, z: 0 };
  private arc = { left: 0, next: 0 };
  private leak = 0;
  private acc = 0;
  private dirty = false;

  constructor(private host: Host, private world: Surroundings, parts: HullParts, mat: THREE.Material) {
    for (const name of Object.keys(parts) as Part[]) {
      const g = parts[name], mesh = new THREE.Mesh(g, mat), array = (n: string) => (g.getAttribute(n).array as Float32Array).slice();
      mesh.matrixAutoUpdate = false;
      mesh.frustumCulled = false;
      this.shapes[name] = { mesh, pos: array('position'), normal: array('normal'), info: array('aInfo') };
      this.group.add(mesh);
    }
    const wire = painted(new THREE.CylinderGeometry(1, 1, 1.12, 6, 1), 0xffffff, 2);
    this.cables = new THREE.InstancedMesh(wire, stoneMaterial(), WIRES * SEG);
    wire.setAttribute('aTint', new THREE.InstancedBufferAttribute(new Float32Array(WIRES * SEG * 3), 3));
    this.rings = new THREE.InstancedMesh(tornRing(), mat, 20);
    const spark = new THREE.ShaderMaterial({
      // The matrix carries: place [3], speed of a drop [0], width [1].x, heat [1].y (below 0: glow of the arc).
      vertexShader: /* glsl */ `
        varying vec2 vQ; varying float vH;
        void main() {
          vec3 c = (viewMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz, v = mat3(viewMatrix) * instanceMatrix[0].xyz;
          float w = max(instanceMatrix[1].x, -c.z * 0.0011), l = length(v.xy);
          vec2 d = l > 1e-4 ? v.xy / l : vec2(1.0, 0.0);
          vQ = position.xy; vH = instanceMatrix[1].y;
          c.xy += d * position.x * (w + 0.007 * l) + vec2(-d.y, d.x) * position.y * w;
          gl_Position = projectionMatrix * vec4(c, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        varying vec2 vQ; varying float vH;
        void main() {
          float r = dot(vQ, vQ);
          if (r > 1.0) discard;
          if (vH < 0.0) { float g = exp(-r * 9.0) * 0.9 + exp(-r * 90.0) * 1.5; gl_FragColor = vec4(vec3(0.62, 0.80, 1.0) * g * -vH * (1.0 - r), 1.0); return; }
          // Black body cooling down: white, yellow, orange, dull red.
          vec3 c = mix(vec3(0.55, 0.06, 0.0), mix(vec3(1.0, 0.45, 0.08), vec3(1.0, 0.93, 0.75), smoothstep(0.5, 0.95, vH)), smoothstep(0.1, 0.5, vH));
          gl_FragColor = vec4(c * exp(-r * 3.0) * smoothstep(0.0, 0.2, vH) * 1.5, 1.0);
        }`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    this.glow = new THREE.InstancedMesh(new THREE.PlaneGeometry(2, 2), spark, DROPS + 4);
    this.glow.renderOrder = 21;
    for (const m of [this.cables, this.rings, this.glow]) {
      m.count = 0;
      m.frustumCulled = false;
      this.group.add(m);
    }
  }

  /** Whole again. */
  reset(): void {
    this.lost.fill(0);
    this.loose.length = this.wires.length = this.torn.length = this.drops.length = this.dents.length = 0;
    this.tension.clear();
    this.arc.left = this.leak = 0;
    this.flash.t = 1;
    shared.uArc.value.w = 0;
    this.cables.count = this.rings.count = this.glow.count = 0;
    if (!this.bent) return;
    this.bent = false;
    for (const s of Object.values(this.shapes)) this.put(s, s.pos, s.normal, s.info);
  }
  private put(s: Shape, pos: Float32Array, normal: Float32Array, info: Float32Array): void {
    const g = s.mesh.geometry;
    for (const [n, a] of [['position', pos], ['normal', normal], ['aInfo', info]] as const) {
      (g.getAttribute(n).array as Float32Array).set(a);
      g.getAttribute(n).needsUpdate = true;
    }
  }

  gone(name: Part): boolean {
    return this.loose.some((l) => l.name === name);
  }
  /** What has come off or hangs, for the checks. */
  get list(): string[] {
    return this.loose.map((l) => `${l.name ?? `${this.lost[l.leg] === 1 ? 'shin' : 'leg'}${l.leg}`}${l.body.rope ? ' hangs' : ''}`);
  }

  /** The blows of one step of the fall. before = the hull's speed ahead of them; fatal: the machine is broken by them. */
  strike(blows: Blow[], before: THREE.Vector3, fatal: boolean): void {
    for (const b of blows) {
      if (b.leg < 0) this.dent(b);
      if (!fatal) continue;
      // Each part has a chance to give way that grows with the hardest blow it has had: not a new one with every touch.
      const hold = (key: string, load: number, from: number, range: number, most: number) => {
        const p = Math.min(most, Math.max(0, (load - from) / range)), was = this.tension.get(key) ?? 0;
        if (p <= was) return false;
        this.tension.set(key, p);
        return this.chance() < (p - was) / (1 - was);
      };
      if (b.leg >= 0) {
        if (!this.lost[b.leg] && hold(`leg${b.leg}`, b.speed, 4.5, 11, 0.7)) this.tear(b.leg, b.part === 0 || b.part === 2 ? 1 : 2, before);
        continue;
      }
      // (A blow on the hull shakes everything, most of all what it falls on.)
      A.set(b.x, b.y, b.z).sub(this.host.pos).applyQuaternion(Q.copy(this.host.quat).invert());
      const near = (x: number, y: number, z: number) => Math.exp(-3 * Math.hypot(A.x - x, A.y - y, A.z - z) ** 2);
      const odds: [Part, number][] = [['cap', near(0, 0.3, 0.1)], ['cooler', near(0, 0.4, -0.3)], ['drill', near(0, -0.4, 0.4)]];
      for (const [name, k] of odds) if (!this.gone(name) && hold(name, b.speed * (0.75 + 0.45 * k), 4.6, 9, 0.75)) this.shed(name, before);
      for (let i = 0; i < 8; i++) if (!this.lost[i] && hold(`leg${i}`, b.speed * 0.72, 4.5, 14, 0.4)) this.tear(i, this.chance() < 0.6 ? 1 : 2, before);
    }
  }

  /** The skin gives way where it was struck: an uneven hollow with scraped metal round it. */
  private dent(b: Blow): void {
    if (b.speed < 2.2 || this.dents.length > 20) return;
    const q = Q.copy(this.host.quat).invert(), at = new THREE.Vector3(b.x, b.y, b.z).sub(this.host.pos).applyQuaternion(q), n = B.set(b.nx, b.ny, b.nz).applyQuaternion(q);
    if (this.dents.some((d) => d.distanceToSquared(at) < 0.012)) return;
    this.dents.push(at);
    this.bent = true;
    const deep = Math.min(0.055, 0.0085 * (b.speed - 1.6)) * (0.6 + 0.8 * this.chance()), size = 0.13 + 0.012 * b.speed + 0.06 * this.chance(), turn = this.chance() * 6.28;
    // Along the slide the marks run longer.
    const slide = C.set(this.host.vel.x, this.host.vel.y, this.host.vel.z).applyQuaternion(q);
    slide.addScaledVector(n, -slide.dot(n));
    if (slide.length() < 0.2) slide.set(Math.cos(turn), 0, Math.sin(turn));
    slide.normalize();
    for (const [name, s] of Object.entries(this.shapes) as [Part, Shape][]) {
      if (this.gone(name)) continue;
      const g = s.mesh.geometry, P = g.getAttribute('position').array as Float32Array, N = g.getAttribute('normal').array as Float32Array, K = g.getAttribute('aInfo').array as Float32Array;
      const core = name === 'core'; // (the pressure vessel hardly gives; the thin cowl does, and what is packed under it)
      let touched = false;
      for (let i = 0; i < P.length; i += 3) {
        const x = P[i] - at.x, y = P[i + 1] - at.y, z = P[i + 2] - at.z, d2 = x * x + y * y + z * z;
        if (d2 > 0.25) continue;
        const d = Math.sqrt(d2) + 1e-6, wavy = 1 + 0.25 * Math.sin(turn + 9 * x + 13 * z) + 0.18 * Math.sin(turn * 3 + 31 * z - 23 * y + 17 * x), r = d / (size * wavy);
        const along = x * slide.x + y * slide.y + z * slide.z, across = Math.sqrt(Math.max(0, d2 - along * along)), mark = Math.max(0, 1 - Math.hypot(across / (size * 0.8), along / (size * 1.6)));
        if (mark > 0 && K[i + 2] < 1.5) { K[i + 2] = Math.max(K[i + 2], 1 + 0.4 * Math.min(1, mark * 1.6)); touched = true; }
        if (r >= 1) continue;
        touched = true;
        const soft = core ? (P[i + 1] > 0.15 && P[i + 2] < 0.36 ? 1.15 : 0.3) : 1, f = (1 - r * r) ** 2, slope = (4 * r * (1 - r * r) * deep * soft) / size;
        P[i] += n.x * deep * soft * f; P[i + 1] += n.y * deep * soft * f; P[i + 2] += n.z * deep * soft * f;
        // Tilted toward the middle of the hollow.
        A.set(N[i] - (x / d) * slope, N[i + 1] - (y / d) * slope, N[i + 2] - (z / d) * slope).normalize();
        N[i] = A.x; N[i + 1] = A.y; N[i + 2] = A.z;
      }
      if (touched) for (const a of ['position', 'normal', 'aInfo']) g.getAttribute(a).needsUpdate = true;
    }
  }

  /** Speed of a place of the hull: part of it from before the blow, for a torn part flies on. */
  private flung(body: Debris, before: THREE.Vector3): void {
    const h = this.host, r = A.copy(body.pos).sub(h.pos), kick = this.arcs() ? 0.7 : 1.1;
    body.vel.crossVectors(h.spin, r).add(B.copy(h.vel).lerp(before, 0.35));
    r.normalize();
    body.vel.addScaledVector(r, kick * (0.4 + 0.8 * this.chance()));
    body.vel.y += 0.5 * this.chance();
    body.spin.copy(h.spin).add(B.set(this.chance() - 0.5, this.chance() - 0.5, this.chance() - 0.5).multiplyScalar(5));
    body.onHit = (p, s) => this.onHit?.(p, s * 0.7);
  }
  private arcs(): boolean {
    return this.arc.left > 0;
  }

  /** A leg gives way at the knee (1) or the hip (2). */
  private tear(leg: number, how: 1 | 2, before: THREE.Vector3): void {
    const h = this.host, [hip, knee, foot] = h.joints(leg), on: [number, number, number, number, number][] = [];
    const along = (a: THREE.Vector3, b: THREE.Vector3, t: number, r: number, part: number) => { C.copy(a).lerp(b, t); on.push([C.x, C.y, C.z, r, part]); };
    if (how === 2) { along(hip, knee, 0.04, 0.055, 5); along(hip, knee, 0.5, 0.05, 4); }
    along(knee, foot, 0.02, 0.06, 5); along(knee, foot, 0.5, 0.042, 3); along(knee, foot, 0.97, 0.06, 3);
    const body = new Debris(on, how === 2 ? 34 : 15, how === 2 ? 0.16 : 0.09, this.world);
    this.flung(body, before);
    const inv = body.matrix.clone().invert(), grabs: Loose['grabs'] = [];
    for (let k = how === 2 ? 1 : 2; k < 3; k++) {
      const local = new THREE.Matrix4();
      h.members[k].getMatrixAt(leg, local);
      grabs.push({ mesh: h.members[k], i: leg, local: local.premultiply(inv) });
    }
    const joint = how === 2 ? hip : knee, end = how === 2 ? C.copy(knee).sub(hip).normalize().clone() : C.copy(foot).sub(knee).normalize().clone();
    this.lost[leg] = how;
    this.loose.push({ body, name: null, leg, grabs });
    // Both ends are torn metal with wires.
    const root = how === 2 ? C.copy(joint).sub(h.pos).normalize().clone() : C.copy(knee).sub(hip).normalize().clone();
    const stump = how === 2 ? -1 : leg;
    this.ring(stump, joint, root, how === 2 ? 1 : 0.85);
    this.ring(body, joint, end.clone().negate(), how === 2 ? 1 : 0.85);
    this.fray(stump, joint, root, 3 + Math.floor(this.chance() * 3), true, 0.13);
    this.fray(body, joint, end.negate(), 2 + Math.floor(this.chance() * 3), false, 0.12);
    if (this.chance() < 0.3) this.hang(body, stump, joint, 0.18 + 0.25 * this.chance());
    this.spark();
  }

  /** The cowl, cooler or drill comes off the hull. */
  private shed(name: Part, before: THREE.Vector3): void {
    const h = this.host, on: [number, number, number, number, number][] = [], P = (x: number, y: number, z: number, r: number, m: number) => { C.set(x, y, z).applyQuaternion(h.quat).add(h.pos); on.push([C.x, C.y, C.z, r, m]); };
    let mass = 6, area = 0.03, root: [number, number, number] = [0, -0.12, 0.42];
    if (name === 'cap') {
      for (let k = 0; k < 9; k++) P(Math.sin(k * 0.698) * 0.41, 0.16, Math.cos(k * 0.698) * 0.48, 0.012, 1);
      for (let k = 0; k < 5; k++) P(Math.sin(k * 1.257) * 0.22, 0.31, Math.cos(k * 1.257) * 0.26, 0.012, 1);
      P(0, 0.36, 0, 0.012, 1);
      P(0, 0.63, 0.06, 0.012, 0.15);
      mass = 19; area = 0.6; root = [0.2, 0.2, 0.12];
    } else if (name === 'cooler') {
      for (const x of [-0.19, 0.19]) for (const y of [0.13, 0.44]) for (const z of [-0.49, -0.13]) P(x, y, z, 0.012, 1);
      mass = 32; area = 0.15; root = [0.05, 0.16, -0.27];
    } else for (const [y, z] of [[-0.12, 0.45], [-0.25, 0.41], [-0.42, 0.37]]) P(0, y, z, 0.035, 1);
    const body = new Debris(on, mass, area, this.world), mesh = this.shapes[name].mesh, joint = new THREE.Vector3(...root).applyQuaternion(h.quat).add(h.pos);
    this.flung(body, before);
    this.loose.push({ body, name, leg: -1, grabs: [{ mesh, i: 0, local: M.compose(h.pos, h.quat, ONE).clone().premultiply(body.matrix.clone().invert()) }] });
    const out = C.copy(joint).sub(h.pos).normalize().clone();
    this.fray(-1, joint, out, name === 'drill' ? 3 : 6, true, name === 'drill' ? 0.03 : 0.13);
    this.fray(body, joint, out.clone().negate(), 3, false, 0.06);
    if (name === 'cooler') this.leak = 2.6;
    if (this.chance() < (name === 'cap' ? 0.25 : 0.4)) this.hang(body, -1, joint, 0.25 + 0.3 * this.chance());
    this.spark();
  }

  private frame(root: Root, out: THREE.Matrix4): THREE.Matrix4 {
    if (root instanceof Debris) return out.copy(root.matrix);
    if (root < 0) return out.compose(this.host.pos, this.host.quat, ONE);
    this.host.members[1].getMatrixAt(root, out);
    return out;
  }
  private local(root: Root, p: THREE.Vector3): THREE.Vector3 {
    return p.clone().applyMatrix4(this.frame(root, I).invert());
  }
  private worldly(root: Root, p: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
    return out.copy(p).applyMatrix4(this.frame(root, I));
  }

  private fray(body: Root, joint: THREE.Vector3, out: THREE.Vector3, n: number, live: boolean, wide: number): void {
    for (let k = 0; k < n && this.wires.length < WIRES - 12; k++) {
      const rnd = () => this.chance() - 0.5, at = joint.clone().add(A.set(rnd(), rnd(), rnd()).multiplyScalar(Math.min(0.06, wide)));
      const dir = out.clone().add(A.set(rnd(), rnd(), rnd()).multiplyScalar(1.5)).transformDirection(this.frame(body, I).invert());
      this.wires.push({ body, at: this.local(body, at), dir, len: 0.09 + 0.24 * this.chance() ** 1.5, bend: new THREE.Vector3(rnd(), rnd(), rnd()).multiplyScalar(1.6), color: HUES[Math.floor(this.chance() * HUES.length)], live, thick: 0.0028 + 0.0035 * this.chance() });
    }
  }
  private ring(body: Root, joint: THREE.Vector3, out: THREE.Vector3, size: number): void {
    if (this.torn.length >= 20) return;
    const world = M.compose(joint, new THREE.Quaternion().setFromUnitVectors(UP, out).multiply(Q.setFromAxisAngle(UP, this.chance() * 6.28)), C.set(size, 0.7 + 0.7 * this.chance(), size)).clone();
    this.torn.push({ body, local: world.premultiply(this.frame(body, I).invert()) });
  }
  /** Its wires hold: it dangles or drags along. */
  private hang(body: Debris, root: Root, joint: THREE.Vector3, length: number): void {
    const at = this.local(root, joint), to = this.local(body, joint);
    body.rope = { from: () => this.worldly(root, at, new THREE.Vector3()), to, length };
  }

  /** A short circuit: an arc, molten drops. */
  private spark(): void {
    if (this.arc.left <= 0) this.arc.next = 0;
    this.arc.left = Math.max(this.arc.left, 5 + 6 * this.chance());
  }
  private burst(): void {
    const live = this.wires.filter((w) => w.live);
    if (!live.length) return;
    const w = live[Math.floor(this.chance() * live.length)], p = this.tip(w, 1, new THREE.Vector3());
    Object.assign(this.flash, { t: 0, x: p.x, y: p.y, z: p.z });
    const n = 6 + Math.floor((TOUCH ? 12 : 24) * this.chance()), out = A.copy(w.dir).transformDirection(this.frame(w.body, I));
    for (let k = 0; k < n; k++) {
      if (this.drops.length >= DROPS) this.drops.shift();
      const s = 2 + 8 * this.chance() ** 2, r = 0.0002 + 0.0007 * this.chance() ** 2, d = B.set(this.chance() - 0.5, this.chance() - 0.35, this.chance() - 0.5).normalize().addScaledVector(out, 0.5).normalize();
      this.drops.push({ x: p.x, y: p.y, z: p.z, vx: d.x * s, vy: d.y * s, vz: d.z * s, heat: 0.75 + 0.35 * this.chance(), cool: 0.12 + 500 * r * (0.6 + 0.6 * this.chance()), drag: 0.0035 / r });
    }
    this.onSpark?.(p);
  }

  /** What the wind does to a loose wire of length 1: leans it over, and lets it swing, each in its own time. */
  private sway(own: number): number {
    const t = wind.time;
    return (0.03 + 0.18 * wind.gust * wind.gust + (0.02 + 0.06 * wind.gust) * (Math.sin(t * 2.3 + own) + 0.5 * Math.sin(t * 3.9 + own * 1.7))) * (0.2 + 0.8 * wind.open);
  }
  private swayed = 0;

  /** A place along a wire, t = 0 root .. 1 end: springy, bent by its own weight. */
  private tip(w: Wire, t: number, out: THREE.Vector3): THREE.Vector3 {
    out.copy(w.dir).multiplyScalar(t).addScaledVector(w.bend, t * t * 0.5);
    out.x += 0.1 * Math.sin(t * 7 + w.len * 90); out.z += 0.1 * Math.sin(t * 6 + w.len * 50) - 0.1 * Math.sin(w.len * 50);
    out.x -= 0.1 * Math.sin(w.len * 90);
    out.multiplyScalar(w.len).add(w.at);
    this.worldly(w.body, C.copy(out), out);
    const push = this.sway(w.len * 90) * w.len * t * t;
    out.x += push * 0.86; out.z += push * 0.51;
    out.y -= 0.45 * w.len * t * t * (0.4 + 3 * w.len);
    const g = this.world.ground(out.x, out.y, out.z) + w.thick;
    if (out.y < g && g - out.y < 0.5) out.y = g;
    return out;
  }

  update(dt: number): void {
    const h = this.host;
    let moving = false;
    this.acc = Math.min(0.1, this.acc + dt);
    while (this.acc >= STEP) {
      this.acc -= STEP;
      for (const l of this.loose) if (!l.body.rest || l.body.rope) { l.body.rest &&= !l.body.rope || h.vel.lengthSq() < 0.01; l.body.step(STEP); if (!l.body.rest) moving = true; }
    }
    I.compose(h.pos, h.quat, ONE);
    for (const [name, s] of Object.entries(this.shapes) as [Part, Shape][]) if (!this.gone(name)) s.mesh.matrix.copy(I);
    for (const l of this.loose)
      for (const g of l.grabs) {
        M.multiplyMatrices(l.body.matrix, g.local);
        if (g.mesh instanceof THREE.InstancedMesh) { g.mesh.setMatrixAt(g.i, M); g.mesh.instanceMatrix.needsUpdate = true; }
        else g.mesh.matrix.copy(M);
      }
    if (!this.wires.length && !this.drops.length) return;
    // (In the wind they are never quite still.)
    if (moving || h.vel.lengthSq() > 1e-4 || h.spin.lengthSq() > 1e-4 || !this.dirty || wind.time - this.swayed > 0.032) {
      this.swayed = wind.time;
      this.wiring();
    }
    this.dirty = true;
    this.shine(dt);
    if (this.leak > 0) {
      const was = Math.floor(this.leak * 5);
      this.leak -= dt;
      if (Math.floor(this.leak * 5) !== was) this.onLeak?.(this.worldly(-1, A.set(0.05, 0.2, -0.25), new THREE.Vector3()));
    }
  }

  private wiring(): void {
    const m = this.cables, tint = m.geometry.getAttribute('aTint') as THREE.InstancedBufferAttribute;
    let n = 0;
    const from = new THREE.Vector3(), to = new THREE.Vector3(), d = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
    const piece = (r: number, c: THREE.Color) => {
      if (n >= WIRES * SEG) return;
      d.copy(to).sub(from);
      const l = d.length() || 1e-4;
      m.setMatrixAt(n, M.compose(from.clone().add(to).multiplyScalar(0.5), q.setFromUnitVectors(UP, d.divideScalar(l)), s.set(r, l, r)));
      tint.setXYZ(n++, c.r, c.g, c.b);
    };
    for (const l of this.loose) {
      const rope = l.body.rope;
      if (!rope) continue;
      const a = rope.from(), b = this.worldly(l.body, rope.to, new THREE.Vector3()), gap = a.distanceTo(b);
      for (let k = 0; k < 3; k++) {
        const len = rope.length * (1 + 0.16 * k), sag = Math.sqrt(Math.max(0, 0.375 * gap * (len - gap))) + 0.35 * Math.max(0, len - gap) * Math.max(0, 1 - gap / len);
        from.copy(a);
        for (let i = 1; i <= SEG; i++) {
          const t = i / SEG, bow = 4 * t * (1 - t);
          to.copy(a).lerp(b, t);
          const push = bow * this.sway(k * 2.1) * 0.35 * Math.max(sag, 0.05);
          to.x += push * 0.86; to.z += push * 0.51;
          to.y -= bow * sag; to.x += bow * 0.02 * Math.sin(k * 2.1); to.z += bow * 0.02 * Math.cos(k * 2.1);
          to.y = Math.max(to.y, this.world.ground(to.x, to.y + 0.05, to.z) + 0.004);
          piece(0.0045 + 0.001 * k, HUES[k]);
          from.copy(to);
        }
      }
    }
    for (const w of this.wires) {
      this.tip(w, 0, from);
      for (let i = 1; i <= SEG; i++) {
        this.tip(w, i / SEG, to);
        piece(i === SEG ? w.thick * 0.55 : w.thick, i === SEG ? HUES[0] : w.color); // (bare copper at the end)
        from.copy(to);
      }
    }
    m.count = n;
    m.instanceMatrix.needsUpdate = tint.needsUpdate = true;
    this.torn.forEach((t, i) => {
      M.multiplyMatrices(this.frame(t.body, I), t.local);
      this.rings.setMatrixAt(i, M);
    });
    this.rings.count = this.torn.length;
    this.rings.instanceMatrix.needsUpdate = true;
  }

  private shine(dt: number): void {
    const a = this.arc, f = this.flash;
    if (a.left > 0) {
      a.left -= dt;
      if ((a.next -= dt) < 0) {
        this.burst();
        // Rarer and rarer as the battery gives out; never so fast that it flickers.
        a.next = 0.36 + (0.25 + 1.8 / (0.8 + a.left)) * this.chance() ** 1.5;
      }
    }
    f.t += dt;
    const lit = f.t < 0.14 ? Math.exp(-f.t / 0.045) * (0.7 + 0.3 * Math.sin(f.t * 400)) : 0;
    shared.uArc.value.set(f.x, f.y, f.z, lit * 0.32);
    let n = 0;
    const e = M.identity().elements, add = (x: number, y: number, z: number, vx: number, vy: number, vz: number, w: number, heat: number) => {
      e[0] = vx; e[1] = vy; e[2] = vz; e[4] = w; e[5] = heat; e[12] = x; e[13] = y; e[14] = z;
      this.glow.setMatrixAt(n++, M);
    };
    if (lit > 0.02) add(f.x, f.y, f.z, 0, 0, 0, 0.2, -lit);
    this.drops = this.drops.filter((d) => (d.heat *= Math.exp(-dt / d.cool)) > 0.06);
    for (const d of this.drops) {
      const v = Math.hypot(d.vx, d.vy, d.vz), k = 1 / (1 + d.drag * v * dt), x0 = d.x, y0 = d.y, z0 = d.z;
      // (The way under quadratic drag, exact: a drop crosses most of it within one frame.)
      const way = v > 1e-3 ? Math.log(1 + d.drag * v * dt) / (d.drag * v) : dt;
      d.x += d.vx * way; d.y += d.vy * way - 0.5 * 8.87 * dt * way; d.z += d.vz * way;
      d.vx *= k; d.vz *= k; d.vy = d.vy * k - 8.87 * dt;
      const g = this.world.ground(d.x, d.y + 0.05, d.z);
      if (d.y < g + 0.003) { d.y = g + 0.003; d.vx *= 0.4; d.vz *= 0.4; d.vy = Math.abs(d.vy) * 0.2; }
      const s = 1 / Math.max(dt, 1e-3);
      add(d.x, d.y, d.z, (d.x - x0) * s, (d.y - y0) * s, (d.z - z0) * s, 0.0022, Math.min(1, d.heat));
    }
    this.glow.count = n;
    this.glow.instanceMatrix.needsUpdate = true;
  }
}

/** The rim of a torn tube: strips of metal of uneven length, bent outward. */
function tornRing(): THREE.BufferGeometry {
  const pos: number[] = [], normal: number[] = [], n = 26, h = (k: number) => 0.012 + 0.05 * Math.abs(Math.sin(k * 2.7 + 1.3) * Math.sin(k * 5.1 + 0.4)) + 0.016 * Math.abs(Math.sin(k * 11.7));
  const at = (k: number, t: number) => {
    const a = ((k % n) / n) * Math.PI * 2, y = h(k % n) * t, r = 0.047 + 0.018 * t * t * (0.3 + Math.abs(Math.sin((k % n) * 3.3)));
    return [Math.sin(a) * r, y - 0.004, Math.cos(a) * r];
  };
  for (let k = 0; k < n; k++)
    for (const [i, t] of [[0, 0], [1, 0], [1, 1], [0, 0], [1, 1], [0, 1]] as const) {
      pos.push(...at(k + i, t));
      const a = ((k + i) / n) * Math.PI * 2;
      normal.push(Math.sin(a), 0, Math.cos(a));
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((pos.length / 3) * 2), 2));
  return painted(g, 0x6f6a63, 1);
}
