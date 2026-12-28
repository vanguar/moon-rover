import * as THREE from 'three';
import { Debris, type Surroundings } from './debris';
import { bakeByMaterial, type BakedPart } from './models/kit';
import type { Rover } from './Rover';

/**
 * What a roll-over does to a rover. Every blow on the hull is judged by its speed: a slow tumble in lunar
 * gravity may leave nothing or a few scratches, a fall down a slope dents panels, and antennas, fenders,
 * lamps or solar wings bend away, hang on their wires or fly off. Chance decides each time; the harder
 * the blow, the likelier. (The strengths are invented: no rover has been rolled over out there.)
 * The parts are those the model was built from: neighbouring ones that stand clear of the hull go together.
 */
interface Piece { mesh: THREE.Mesh; part: BakedPart | null }
interface Assembly {
  pieces: Piece[];
  /** A moving part of the model (dish, wing): hidden as a whole. */
  groups: THREE.Object3D[];
  box: THREE.Box3;
  /** Where it joins the hull, rover frame. */
  root: THREE.Vector3;
  gone: boolean;
}
interface Wire { at: THREE.Vector3; dir: THREE.Vector3; len: number; bend: THREE.Vector3; hue: number; loose: Loose | null; end: THREE.Vector3 }
interface Loose { body: Debris; object: THREE.Group; from: THREE.Vector3 }

const WIRES = 30, SEG = 6;
const HUES = [0x9c2a20, 0xd8d4c8, 0x23262b, 0xb88a2c, 0x2f5a86, 0xd8d4c8];
const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3(), M = new THREE.Matrix4(), Q = new THREE.Quaternion(), UP = new THREE.Vector3(0, 1, 0);

export class RoverDamage {
  /** Loose parts and wires: in the world, not on the rover. */
  readonly group = new THREE.Group();
  /** Replaceable in checks. */
  chance = Math.random;
  /** After an accident has come to rest: how many parts are off, how many hang. */
  onDone?: (off: number, hanging: number) => void;
  private list: Assembly[] | null = null;
  private loose: Loose[] = [];
  private wires: Wire[] = [];
  private cables: THREE.InstancedMesh;
  private originals = new Map<THREE.Mesh, THREE.BufferGeometry>();
  private vel = new THREE.Vector3();
  private spin = new THREE.Vector3();
  private hitIn = 0;
  /** This accident: how brittle things are, how many parts have gone, seconds of rest. */
  private luck = 1;
  private count = 0;
  private told = true;
  private still = 0;
  private hits = 0;
  private dents: THREE.Vector3[] = [];
  /** Size against the LRV. */
  private size: number;
  private corners: THREE.Vector3[] = [];

  constructor(private rover: Rover, private air: Omit<Surroundings, 'machine'>) {
    const { body, top } = rover.spec;
    this.size = Math.hypot(...body.half) / 1.76;
    for (const b of [body, top])
      for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) this.corners.push(new THREE.Vector3(b.offset[0] + x * b.half[0], b.offset[1] + y * b.half[1], b.offset[2] + z * b.half[2]));
    this.cables = new THREE.InstancedMesh(new THREE.CylinderGeometry(1, 1, 1.1, 6, 1), new THREE.MeshStandardMaterial({ roughness: 0.6, metalness: 0.05 }), WIRES * SEG);
    this.cables.count = 0;
    this.cables.frustumCulled = false;
    this.cables.castShadow = true;
    this.group.add(this.cables);
  }

  /** What has come off, for the checks. */
  get state(): { off: number; hanging: number; dents: number; scratches: number; assemblies: number } {
    const hanging = this.loose.filter((l) => l.body.rope).length;
    return { off: this.loose.length - hanging, hanging, dents: this.dents.length, scratches: this.hits, assemblies: this.assemblies().length };
  }

  /** Whole again. */
  reset(): void {
    for (const l of this.loose) this.drop(l);
    this.loose = [];
    this.wires = [];
    this.dents = [];
    this.hits = 0;
    this.cables.count = 0;
    this.rover.wearHits.value.forEach((h) => h.set(0, 0, 0, 0));
    for (const [m, g] of this.originals) {
      m.geometry.dispose();
      m.geometry = g;
      if (m.userData.fullGeometry) m.userData.fullGeometry = g;
    }
    this.originals.clear();
    for (const a of this.list ?? []) {
      a.gone = false;
      for (const g of a.groups) g.visible = true;
    }
    for (const l of this.rover.model.lights) if (l.userData.whole) l.color.copy(l.userData.whole as THREE.Color);
    this.told = true;
    this.count = 0;
  }
  private drop(l: Loose): void {
    this.group.remove(l.object);
    l.object.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
  }

  dispose(): void {
    this.reset();
    this.group.removeFromParent();
    this.cables.geometry.dispose();
    (this.cables.material as THREE.Material).dispose();
  }

  /** Once per frame, after the physics. */
  update(dt: number): void {
    const o = this.rover.object, lv = this.rover.body.linvel(), av = this.rover.body.angvel();
    this.hitIn -= dt;
    const up = B.set(0, 1, 0).applyQuaternion(o.quaternion).y;
    if (up < 0.75 && dt > 0) {
      if (this.told) {
        this.told = false;
        this.count = 0;
        // Some machines, and some falls, are luckier than others.
        this.luck = 0.25 + 1.35 * this.chance();
      }
      if (this.hitIn <= 0) this.feel(lv, av);
      this.still = Math.hypot(lv.x, lv.y, lv.z) + Math.hypot(av.x, av.y, av.z) < 0.3 ? this.still + dt : 0;
    } else if (!this.told) this.still += dt;
    if (!this.told && this.still > 1.5) {
      this.told = true;
      this.still = 0;
      if (this.count) this.onDone?.(this.state.off, this.state.hanging);
    }
    this.vel.set(lv.x, lv.y, lv.z);
    this.spin.set(av.x, av.y, av.z);
    const steps = Math.max(1, Math.min(12, Math.ceil(dt / 0.009)));
    for (const l of this.loose) {
      const b = l.body;
      // (What hangs is pulled along again when the rover moves on.)
      if (b.rope) b.wake(this.vel.length() + this.spin.length() > 0.08);
      if (b.rest) continue;
      for (let k = 0; k < steps; k++) b.step(dt / steps);
      l.object.position.copy(b.pos);
      l.object.quaternion.copy(b.quat);
    }
    if (this.wires.length) this.drawWires();
  }

  /** Has a corner of the hull just struck the ground? */
  private feel(lv: { x: number; y: number; z: number }, av: { x: number; y: number; z: number }): void {
    const o = this.rover.object;
    let worst = 0, at: THREE.Vector3 | null = null;
    for (const c of this.corners) {
      const p = A.copy(c).applyQuaternion(o.quaternion);
      const gap = o.position.y + p.y - this.air.ground(o.position.x + p.x, o.position.y + p.y, o.position.z + p.z);
      if (gap > 0.16 * this.size + 0.03) continue;
      const before = this.vel.y + this.spin.z * p.x - this.spin.x * p.z, after = lv.y + av.z * p.x - av.x * p.z;
      // (Stopped, not merely passing by.)
      if (before < -0.5 && after > before * 0.55 && -before > worst) {
        worst = -before;
        at = c;
      }
    }
    if (!at) return;
    this.hitIn = 0.18;
    this.strike(at, worst);
  }

  /** A blow of `speed` m/s on the hull at a point of the rover's frame. */
  strike(at: THREE.Vector3, speed: number): void {
    const o = this.rover.object, inward = new THREE.Vector3(0, 1, 0).applyQuaternion(Q.copy(o.quaternion).invert());
    const spot = this.skin(at).add(C.set(this.chance() - 0.5, this.chance() - 0.5, this.chance() - 0.5).multiplyScalar(0.25 * this.size));
    const hard = THREE.MathUtils.smoothstep(speed, 0.6, 3.2);
    if (this.chance() < 0.25 + 0.75 * hard) this.scratch(spot, speed);
    if (this.chance() < hard) this.dent(spot, inward, speed);
    this.rover.bodyDamage = Math.min(0.6, this.rover.bodyDamage + 0.012 * Math.max(0, speed - 1));
    for (const a of this.assemblies()) {
      if (a.gone || this.count >= 5) continue;
      const d = a.box.distanceToPoint(at) / this.size, near = Math.exp(-3.2 * d * d);
      // What lies between the hull and the ground takes the blow; the rest is only shaken.
      const load = speed * (0.42 + 0.95 * near) - 1.15;
      if (load > 0 && this.chance() < Math.min(0.62, (load / 6.5) * this.luck)) this.tear(a, speed, inward);
    }
  }

  /** The point of the model nearest to a corner of its box: a round tub has no corners. */
  private skin(at: THREE.Vector3): THREE.Vector3 {
    const root = this.rover.model.root, best = at.clone();
    root.updateMatrixWorld(true);
    const inv = root.matrixWorld.clone().invert();
    let d = Infinity;
    for (const m of this.meshes()) {
      if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
      const toRoot = M.multiplyMatrices(inv, m.matrixWorld);
      if (new THREE.Box3().copy(m.geometry.boundingBox!).applyMatrix4(toRoot).distanceToPoint(at) ** 2 >= d) continue;
      const P = m.geometry.getAttribute('position');
      for (let i = 0; i < P.count; i++) {
        const e = A.fromBufferAttribute(P, i).applyMatrix4(toRoot).distanceToSquared(at);
        if (e < d) {
          d = e;
          best.copy(A);
        }
      }
    }
    return best;
  }

  private scratch(at: THREE.Vector3, speed: number): void {
    const list = this.rover.wearHits.value, h = list[this.hits % list.length];
    this.hits++;
    h.set(at.x, at.y, at.z, (0.16 + 0.05 * Math.min(5, speed) + 0.12 * this.chance()) * this.size);
  }

  /** A mesh whose geometry may be spoilt: a copy of its own, the sound one kept. */
  private own(m: THREE.Mesh): THREE.BufferGeometry {
    if (!this.originals.has(m)) {
      const full = (m.userData.fullGeometry as THREE.BufferGeometry | undefined) ?? m.geometry;
      this.originals.set(m, full);
      m.geometry = full.clone();
      if (m.userData.fullGeometry) m.userData.fullGeometry = m.geometry;
    }
    return m.geometry;
  }

  /** The skin gives way: an uneven hollow; thin parts in it are bent along. */
  private dent(at: THREE.Vector3, inward: THREE.Vector3, speed: number): void {
    if (this.dents.length > 14 || this.dents.some((d) => d.distanceTo(at) < 0.12 * this.size)) return;
    this.dents.push(at.clone());
    const deep = Math.min(0.16, 0.026 * (speed - 0.3)) * (0.6 + 0.8 * this.chance()) * this.size, R = (0.2 + 0.03 * Math.min(6, speed) + 0.1 * this.chance()) * this.size, turn = this.chance() * 6.28;
    const root = this.rover.model.root, inv = root.matrixWorld.clone().invert(), box = new THREE.Box3();
    root.updateMatrixWorld(true);
    for (const m of this.meshes()) {
      if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
      const toRoot = M.multiplyMatrices(inv, m.matrixWorld).clone();
      if (box.copy(m.geometry.boundingBox!).applyMatrix4(toRoot).distanceToPoint(at) > R) continue;
      const g = this.own(m), P = g.getAttribute('position'), N = g.getAttribute('normal'), back = toRoot.clone().invert(), s = toRoot.getMaxScaleOnAxis();
      const dir = inward.clone().transformDirection(back), c = at.clone().applyMatrix4(back), r1 = R / s, d1 = deep / s;
      let hit = false;
      for (let i = 0; i < P.count; i++) {
        const x = P.getX(i) - c.x, y = P.getY(i) - c.y, z = P.getZ(i) - c.z, d = Math.sqrt(x * x + y * y + z * z);
        if (d > r1 * 1.4) continue;
        const wavy = 1 + 0.22 * Math.sin(turn + (9 * x + 13 * z) / (this.size / s)) + 0.16 * Math.sin(turn * 3 + (23 * y - 17 * x) / (this.size / s)), r = d / (r1 * wavy);
        if (r >= 1) continue;
        hit = true;
        const f = d1 * (1 - r * r) ** 2 * (0.8 + 0.4 * Math.sin(turn * 5 + (41 * x + 37 * y + 29 * z) / (this.size / s)));
        P.setXYZ(i, P.getX(i) + dir.x * f, P.getY(i) + dir.y * f, P.getZ(i) + dir.z * f);
        if (N) {
          const slope = (4 * r * (1 - r * r) * d1) / r1 / (d + 1e-6);
          A.set(N.getX(i) - x * slope, N.getY(i) - y * slope, N.getZ(i) - z * slope).normalize();
          N.setXYZ(i, A.x, A.y, A.z);
        }
      }
      if (hit) {
        P.needsUpdate = true;
        if (N) N.needsUpdate = true;
      }
    }
  }

  /** It gives way at its root: off, or left hanging on its wires. */
  private tear(a: Assembly, speed: number, inward: THREE.Vector3): void {
    a.gone = true;
    this.count++;
    const rover = this.rover, root = rover.model.root;
    root.updateMatrixWorld(true);
    const size = a.box.getSize(new THREE.Vector3()), mid = a.box.getCenter(new THREE.Vector3());
    // Its hull: corners of its box, a little inside; heavier toward the root.
    const points: [number, number, number, number, number][] = [];
    // (A wide panel needs points across it too, or the hull's edge would cut through.)
    const along = (s: number) => { const n = THREE.MathUtils.clamp(Math.ceil(s / (0.22 * this.size)) + 1, 2, 5); return Array.from({ length: n }, (_, i) => -0.42 + (0.84 * i) / (n - 1)); };
    for (const x of along(size.x)) for (const y of along(size.y)) for (const z of along(size.z)) {
      A.set(mid.x + x * size.x, mid.y + y * size.y, mid.z + z * size.z).applyMatrix4(root.matrixWorld);
      points.push([A.x, A.y, A.z, 0.012 * this.size + 0.06 * Math.min(size.x, size.y, size.z), 1]);
    }
    const mass = Math.max(0.15, 90 * Math.max(size.x, 0.03) * Math.max(size.y, 0.03) * Math.max(size.z, 0.03)), area = 0.35 * Math.max(size.x * size.y, size.y * size.z, size.x * size.z);
    const body = new Debris(points, mass, area, { ...this.air, machine: (p) => this.within(p) });
    // The same parts of the model, now on their own.
    const object = new THREE.Group();
    const pose = new THREE.Matrix4().makeTranslation(body.pos.x, body.pos.y, body.pos.z).invert();
    const add = (geo: THREE.BufferGeometry, m: THREE.Mesh) => object.add(new THREE.Mesh(geo.applyMatrix4(M.multiplyMatrices(pose, m.matrixWorld)), m.material));
    for (const { mesh, part } of a.pieces) {
      if (!part) {
        add(this.source(mesh).clone(), mesh);
        continue;
      }
      const g = this.own(mesh);
      add(cut(g, part), mesh);
      const I = g.index!;
      for (let i = part.i0; i < part.i0 + part.ni; i++) I.setX(i, part.v0);
      I.needsUpdate = true;
    }
    for (const g of a.groups) g.visible = false;
    object.updateMatrixWorld(true);
    bakeByMaterial(object, new Set());
    object.position.copy(body.pos);
    this.group.add(object);
    // Thrown by the blow: it keeps the speed the hull has just lost, and springs back from the bend.
    const wheel = A.copy(mid).applyQuaternion(rover.object.quaternion);
    body.vel.copy(this.vel).add(C.copy(this.spin).cross(wheel)).multiplyScalar(0.75 + 0.3 * this.chance());
    const out = C.copy(mid).sub(a.root).normalize().multiplyScalar(0.25 + 0.16 * speed * this.chance()).addScaledVector(inward, 0.22 * speed * this.chance()).applyQuaternion(rover.object.quaternion);
    body.vel.add(out);
    body.spin.copy(this.spin).multiplyScalar(0.6).add(C.set(this.chance() - 0.5, this.chance() - 0.5, this.chance() - 0.5).multiplyScalar(0.9 * speed));
    const loose: Loose = { body, object, from: a.root.clone() };
    this.loose.push(loose);
    const joint = root.localToWorld(a.root.clone());
    if (this.chance() < THREE.MathUtils.lerp(0.68, 0.25, THREE.MathUtils.smoothstep(speed, 1.5, 7)))
      body.rope = { from: () => root.localToWorld(A.copy(loose.from)), to: body.own(joint), length: Math.max(0.06, (0.12 + 0.3 * this.chance()) * this.size) };
    // Lamps go dark with their housing. (Not switched off: another number of lights would rebuild every shader.)
    for (const l of rover.model.lights)
      if (a.box.distanceToPoint(l.position) < 0.06 * this.size) {
        l.userData.whole ??= l.color.clone();
        l.color.setScalar(0);
      }
    this.fray(a, body.rope ? loose : null, body.own(joint), inward);
  }

  /** Torn wires at the root; those that still hold run to the part. */
  private fray(a: Assembly, loose: Loose | null, end: THREE.Vector3, inward: THREE.Vector3): void {
    const n = 2 + Math.floor(this.chance() * 4), rnd = () => this.chance() - 0.5;
    for (let k = 0; k < n && this.wires.length < WIRES; k++) {
      const holds = loose && k < Math.max(1, n - 2) ? loose : null;
      const dir = a.box.getCenter(new THREE.Vector3()).sub(a.root).normalize().add(new THREE.Vector3(rnd(), rnd(), rnd()).multiplyScalar(1.3)).addScaledVector(inward, 0.2).normalize();
      this.wires.push({ at: a.root.clone().add(new THREE.Vector3(rnd(), rnd(), rnd()).multiplyScalar(0.035 * this.size)), dir, len: (0.07 + 0.24 * this.chance() ** 1.5) * this.size, bend: new THREE.Vector3(rnd(), rnd(), rnd()).multiplyScalar(1.5), hue: HUES[Math.floor(this.chance() * HUES.length)], loose: holds, end: end.clone() });
    }
  }

  private drawWires(): void {
    const root = this.rover.model.root, c = new THREE.Color(), s = new THREE.Vector3(), prev = new THREE.Vector3(), next = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), side = new THREE.Vector3();
    let n = 0;
    this.wires.forEach((w, k) => {
      a.copy(w.at).applyMatrix4(root.matrixWorld);
      side.copy(w.bend).transformDirection(root.matrixWorld);
      const hold = w.loose;
      if (hold) b.copy(w.end).applyQuaternion(hold.body.quat).add(hold.body.pos);
      else b.copy(w.dir).transformDirection(root.matrixWorld).multiplyScalar(w.len).add(a);
      // Slack sags; a stub is stiff copper and only droops.
      const span = a.distanceTo(b), rope = hold?.body.rope?.length ?? 0, slack = hold ? Math.sqrt(Math.max(0, (rope * 1.25) ** 2 - span * span)) * 0.5 : w.len * 0.3;
      prev.copy(a);
      for (let i = 1; i <= SEG; i++) {
        const t = i / SEG, arch = hold ? 4 * t * (1 - t) : t * t;
        next.lerpVectors(a, b, t).addScaledVector(side, arch * (hold ? 0.035 + 0.3 * slack : 0.45 * w.len));
        next.y -= arch * slack;
        const l = prev.distanceTo(next) || 1e-4, r = (0.0028 + 0.0016 * (k % 3)) * Math.sqrt(this.size);
        Q.setFromUnitVectors(UP, C.copy(next).sub(prev).divideScalar(l));
        // The insulation is stripped at the very end of a stub.
        const bare = !hold && i === SEG;
        this.cables.setMatrixAt(n, M.compose(B.copy(prev).add(next).multiplyScalar(0.5), Q, s.set(bare ? r * 0.55 : r, l, bare ? r * 0.55 : r)));
        this.cables.setColorAt(n++, c.set(bare ? 0xc06a35 : w.hue));
        prev.copy(next);
      }
    });
    this.cables.count = n;
    this.cables.instanceMatrix.needsUpdate = true;
    if (this.cables.instanceColor) this.cables.instanceColor.needsUpdate = true;
  }

  /** Inside the hull: how deep, and the way out. */
  private within(p: { x: number; y: number; z: number }): { deep: number; nx: number; ny: number; nz: number } | null {
    const o = this.rover.object, { half, offset } = this.rover.spec.body;
    A.set(p.x, p.y, p.z).sub(o.position).applyQuaternion(Q.copy(o.quaternion).invert());
    const x = A.x - offset[0], y = A.y - offset[1], z = A.z - offset[2], dx = half[0] - Math.abs(x), dy = half[1] - Math.abs(y), dz = half[2] - Math.abs(z), d = Math.min(dx, dy, dz);
    if (d <= 0) return null;
    A.set(d === dx ? Math.sign(x) : 0, d === dy ? Math.sign(y) : 0, d === dz ? Math.sign(z) : 0).applyQuaternion(o.quaternion);
    return { deep: d, nx: A.x, ny: A.y, nz: A.z };
  }

  private source(m: THREE.Mesh): THREE.BufferGeometry {
    return this.originals.get(m) ?? (m.userData.fullGeometry as THREE.BufferGeometry | undefined) ?? m.geometry;
  }
  /** Solid meshes of the chassis: no wheels, no instrument screens, nothing with a skeleton. */
  private meshes(): THREE.Mesh[] {
    const { root, wheels, panel } = this.rover.model, skip = new Set<THREE.Object3D>(wheels.map((w) => w.steer)), out: THREE.Mesh[] = [];
    if (panel) skip.add(panel.group);
    const visit = (o: THREE.Object3D) => {
      if (skip.has(o) || !o.visible) return;
      const m = o as THREE.Mesh;
      if (m.isMesh && !(m as unknown as THREE.SkinnedMesh).isSkinnedMesh && !(m as unknown as THREE.InstancedMesh).isInstancedMesh && !Array.isArray(m.material) && !m.material.transparent) out.push(m);
      o.children.forEach(visit);
    };
    visit(root);
    return out;
  }

  /** What can come off, worked out from the parts of the model once it is needed. */
  assemblies(): Assembly[] {
    if (this.list) return this.list;
    const { model, spec } = this.rover, { root } = model, k = this.size;
    root.updateMatrixWorld(true);
    const inv = root.matrixWorld.clone().invert(), limit = 1.5 * Math.hypot(...spec.body.half);
    const holds = (o: THREE.Object3D, x?: THREE.Object3D) => { for (let p = x; p; p = p.parent ?? undefined) if (p === o) return true; return false; };
    const out: Assembly[] = [], parts: (Piece & { box: THREE.Box3 })[] = [], kept: THREE.Box3[] = [];
    if (model.panel) kept.push(new THREE.Box3().setFromObject(model.panel.group).applyMatrix4(inv));
    // The moving groups: a dish, a whip, a wing.
    const top = new Map<THREE.Object3D, THREE.Mesh[]>();
    for (const m of this.meshes()) {
      let o: THREE.Object3D = m;
      while (o.parent && o.parent !== root && !o.parent.userData.hull) o = o.parent;
      const baked = m.userData.parts as BakedPart[] | undefined;
      if (o === m && baked) {
        const g = this.source(m), P = g.getAttribute('position'), toRoot = new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld);
        for (const part of baked) {
          const box = new THREE.Box3();
          for (let i = part.v0; i < part.v0 + part.nv; i++) box.expandByPoint(A.fromBufferAttribute(P, i).applyMatrix4(toRoot));
          parts.push({ mesh: m, part, box });
        }
      } else if (o !== m) top.set(o, [...(top.get(o) ?? []), m]);
    }
    for (const [o, meshes] of top) {
      const box = new THREE.Box3();
      for (const m of meshes) box.union(new THREE.Box3().setFromBufferAttribute(this.source(m).getAttribute('position') as THREE.BufferAttribute).applyMatrix4(M.multiplyMatrices(inv, m.matrixWorld)));
      // (The eye of the player and the driver's grip stay; so does a suspension as long as the hull.)
      if (holds(o, model.cockpitAnchor) || (model.handGrip && holds(o, model.handGrip)) || box.getSize(A).length() > (box.getCenter(B).y > spec.body.offset[1] + 0.5 * spec.body.half[1] ? 1.6 : 1) * limit) kept.push(box);
      else out.push({ pieces: meshes.map((mesh) => ({ mesh, part: null })), groups: [o], box, root: o.getWorldPosition(new THREE.Vector3()).applyMatrix4(inv), gone: false });
    }
    // The fixed parts that stand clear of the hull, in clusters of those that touch.
    const { half, offset } = spec.body, free: typeof parts = [], bulk = 0.012 * 8 * half[0] * half[1] * half[2], crew = spec.crew ? new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(...spec.top.offset), new THREE.Vector3(...spec.top.half).multiplyScalar(2)) : null;
    // A robot sees from its mast: that one stays up.
    const eye = spec.crew ? null : model.cockpitAnchor.getWorldPosition(new THREE.Vector3()).applyMatrix4(inv);
    for (const p of parts) {
      const s = p.box.getSize(new THREE.Vector3()), c = p.box.getCenter(new THREE.Vector3());
      const fender = spec.wheels.some(([x, z]) => Math.hypot(c.x - x, c.z - z) < spec.wheelRadius * 0.6) && c.y > spec.axleY + 0.3 * spec.wheelRadius && s.z > spec.wheelRadius * 1.1;
      const inside = Math.abs(c.x - offset[0]) < 0.9 * half[0] && Math.abs(c.y - offset[1]) < 0.9 * half[1] && Math.abs(c.z - offset[2]) < 0.9 * half[2];
      if (!fender && (s.length() > 0.8 * limit || s.x * s.y * s.z > bulk || inside || c.y < offset[1] || crew?.containsPoint(c) || (eye && c.y > offset[1] + half[1] && Math.hypot(c.x - eye.x, c.z - eye.z) < 0.3 * k))) kept.push(p.box);
      else free.push(p);
    }
    const seen = new Set<number>();
    for (let i = 0; i < free.length; i++) {
      if (seen.has(i)) continue;
      seen.add(i);
      const group = [i], box = free[i].box.clone();
      for (let q = 0; q < group.length; q++)
        for (let j = 0; j < free.length; j++) {
          if (seen.has(j) || !free[j].box.clone().expandByScalar(0.012 * k).intersectsBox(free[group[q]].box)) continue;
          seen.add(j);
          group.push(j);
          box.union(free[j].box);
        }
      const size = box.getSize(new THREE.Vector3());
      if (size.length() < 0.09 * k || size.length() > limit) continue;
      const touches = kept.filter((b) => b.distanceToPoint(b.clampPoint(box.getCenter(A), B)) >= 0 && b.clone().expandByScalar(0.02 * k).intersectsBox(box));
      if (model.panel && touches.includes(kept[0])) continue;
      // It is held where it meets the hull: the point of its box nearest to the middle of the body.
      const at = box.clampPoint(new THREE.Vector3(...offset), new THREE.Vector3());
      const a: Assembly = { pieces: group.map((g) => ({ mesh: free[g].mesh, part: free[g].part })), groups: [], box, root: at, gone: false };
      // A dish goes with its mast.
      for (const o of out) {
        if (!o.groups.length || !box.clone().expandByScalar(0.06 * k).containsPoint(o.root)) continue;
        a.pieces.push(...o.pieces);
        a.groups.push(...o.groups);
        box.union(o.box);
        o.gone = true;
      }
      out.push(a);
    }
    const list = out.filter((a) => !a.gone);
    // What is not joined to the hull except through such an assembly (a dish on its mast) goes with it.
    const near = (a: THREE.Box3, b: THREE.Box3) => a.clone().expandByScalar(0.02 * k).intersectsBox(b);
    const firm = [new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(...offset), new THREE.Vector3(...half).multiplyScalar(2)), ...kept.filter((b) => !parts.some((p) => p.box === b))];
    let rest = parts.filter((p) => kept.includes(p.box));
    for (let q = 0; q < firm.length; q++) rest = rest.filter((p) => !(near(firm[q], p.box) && firm.push(p.box)));
    for (let grown = true; grown; ) {
      grown = false;
      rest = rest.filter((p) => {
        const a = list.find((a) => near(a.box, p.box));
        if (!a) return true;
        a.pieces.push({ mesh: p.mesh, part: p.part });
        a.box.union(p.box);
        grown = true;
        return false;
      });
    }
    return (this.list = list);
  }
}

/** One part cut out of a merged geometry. */
function cut(g: THREE.BufferGeometry, p: BakedPart): THREE.BufferGeometry {
  const out = new THREE.BufferGeometry(), I = g.index!, index: number[] = [];
  for (const [name, a] of Object.entries(g.attributes)) {
    const n = a.itemSize, data = new Float32Array(p.nv * n);
    for (let i = 0; i < p.nv; i++) for (let c = 0; c < n; c++) data[i * n + c] = a.getComponent(p.v0 + i, c);
    out.setAttribute(name, new THREE.BufferAttribute(data, n));
  }
  for (let i = p.i0; i < p.i0 + p.ni; i++) index.push(I.getX(i) - p.v0);
  out.setIndex(index);
  return out;
}
