import * as THREE from 'three';
import { TOUCH } from './device';
import { noise3 } from './lakeplan';
import { noise2, rng, smooth } from './noise';
import { CHAMBER, floorAt, LINES } from './riverplan';
import { formationMaterial } from './shaders';

/**
 * What water left in the caves (imagined, like the water itself): dripstone after the Soreq cave and Aven Armand,
 * blades of clear gypsum after the maze caves of Podolia. Few, and where they would grow: stalactites along the
 * cracks of the roof, stalagmites under the larger of them, crystals on the walls of one blind chamber.
 */
type Solid = (x: number, y: number, z: number) => number;

/** A body of revolution that is not one: ribbed, bent, uneven. r = radius along t (0 at its root .. 1 at its end). */
function turned(seed: number, rows: number, around: number, ribs: number, bend: number, down: boolean, r: (t: number) => number): THREE.BufferGeometry {
  const pos: number[] = [], index: number[] = [], s = seed * 7.3;
  for (let j = 0; j <= rows; j++) {
    const t = j / rows, y = down ? -t : t;
    for (let i = 0; i < around; i++) {
      const a = (i / around) * Math.PI * 2, c = Math.cos(a), q = Math.sin(a);
      const k = Math.max(0.01, r(t)) * (1 + ribs * noise3(c * 2.6 + s, t * 1.6, q * 2.6) + 0.5 * ribs * noise3(c * 6 + s, t * 5, q * 6));
      pos.push(c * k + bend * (noise2(t * 2.3, 1, seed) - noise2(0, 1, seed)), y, q * k + bend * (noise2(t * 2.3, 5, seed) - noise2(0, 5, seed)));
    }
  }
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < around; i++) {
      const a = j * around + i, b = j * around + ((i + 1) % around), c = a + around, d = b + around;
      if (down) index.push(a, b, c, b, d, c);
      else index.push(a, c, b, b, c, d);
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

/** A blade of gypsum: flat, its edges bevelled, its end cut on the slant. Length 1 along +y, half width 1. */
function blade(seed: number): THREE.BufferGeometry {
  const r = rng(seed, 2, 981), flat = 0.3 + 0.3 * r(), cut = 0.5 + 0.3 * r(), slant = 0.05 + 0.1 * r();
  const ring = [[-1, 0.1], [-cut, flat], [cut * 0.9, flat * 0.9], [1, -0.05], [cut, -flat], [-cut * 0.95, -flat * 0.95]], pos: number[] = [], n = ring.length;
  const end = ring.map(([x, z]) => [x * 0.93, 1 - slant * (1 + x) - 0.05 * Math.abs(z) / flat, z * 0.93]), tip = [ring[0][0] * 0.4, 1.02 - slant * 0.4, 0];
  for (let i = 0; i < n; i++) {
    const k = (i + 1) % n, a = [ring[i][0], -0.08, ring[i][1]], b = [ring[k][0], -0.08, ring[k][1]];
    pos.push(...a, ...end[i], ...b, ...b, ...end[i], ...end[k], ...end[i], ...tip, ...end[k]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals(); // (every facet its own)
  return g;
}

export class Formations {
  readonly group = new THREE.Group();
  /** Stalagmites the walker has to walk round: x, y, z, half width. */
  readonly posts: { x: number; y: number; z: number; s: number }[] = [];

  constructor(private solid: Solid) {
    this.dripstone();
    this.crystals();
    this.group.traverse((o) => (o.renderOrder = -1));
  }

  private put(g: THREE.BufferGeometry, m: THREE.Material, list: THREE.Matrix4[]): void {
    if (!list.length) return;
    const mesh = new THREE.InstancedMesh(g, m, list.length);
    list.forEach((x, i) => mesh.setMatrixAt(i, x));
    mesh.computeBoundingSphere();
    this.group.add(mesh);
  }

  /** Roof over a point, or null where there is none in sight. */
  private roof(x: number, z: number): number | null {
    let y = floorAt(x, z) + 1.4;
    if (this.solid(x, y, z) < 0.1) return null;
    for (let i = 0; i < 60; i++) {
      const d = this.solid(x, y, z);
      if (d < 0.03) return y;
      y += Math.max(0.04, d * 0.6);
    }
    return null;
  }

  private dripstone(): void {
    const r = rng(31, 3, 982), V = 4, mat = formationMaterial(false), N = TOUCH ? 10 : 16;
    const hang: THREE.Matrix4[][] = Array.from({ length: V }, () => []), stand: THREE.Matrix4[][] = Array.from({ length: V }, () => []), whole: THREE.Matrix4[][] = [[], []];
    const q = new THREE.Quaternion(), Y = new THREE.Vector3(0, 1, 0), place = (x: number, y: number, z: number, w: number, h: number, d = 0.85 + 0.3 * r()) => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), q.setFromAxisAngle(Y, r() * 6.28), new THREE.Vector3(w, h, w * d));
    let columns = 0;
    // The hall behind the south wall; a few in the tall cleft as well.
    for (const [cave, tries] of [[2, TOUCH ? 900 : 1500], [0, 260]] as const) {
      const line = LINES[cave];
      for (let n = 0; n < tries; n++) {
        const k = Math.floor(line.length * (0.16 + 0.68 * r())), p = line[k], e = line[Math.min(line.length - 1, k + 1)], l = Math.hypot(e.x - p.x, e.z - p.z) || 1, off = (r() * 2 - 1) * (p.w + 0.4);
        const x = p.x - ((e.z - p.z) / l) * off + r() - 0.5, z = p.z + ((e.x - p.x) / l) * off + r() - 0.5, big = r();
        // In rows along the cracks the water came by, thickest in a few places.
        const crack = Math.abs(noise2(x / 2.3, z / 2.3, 983) - 0.5), much = smooth(0.35, 0.65, noise2(x / 4.5, z / 4.5, 984));
        if (crack > 0.025 + 0.06 * much || r() > 0.25 + 0.75 * much) continue;
        const y = this.roof(x, z);
        if (y === null) continue;
        const f = floorAt(x, z), side = line.reduce((n, o) => Math.min(n, Math.hypot(o.x - x, o.z - z)), 9), room = y - f - (side > 1.9 ? 0.7 : 2.25);
        if (room < 0.1 || y - f > 7.5) continue;
        const long = Math.min(room, 0.07 + 0.2 * big + 1.5 * big ** 6), wide = 0.014 + 0.085 * long * (0.6 + 0.8 * r());
        if (cave === 2 && side > 2.9 && y - f < 4.4 && columns < 3 && big > 0.7 && !this.posts.some((b) => Math.hypot(b.x - x, b.z - z) < 4)) {
          // Grown together from both ends.
          whole[columns++ % 2].push(place(x, f - 0.15, z, 0.2 + 0.1 * r(), y - f + 0.9));
          this.posts.push({ x, y: f, z, s: 0.5 });
          continue;
        }
        hang[Math.floor(r() * V)].push(place(x, y + 0.1 + 0.05 * wide, z, wide, long + 0.1));
        if (long > 0.42 && side > 1.7) {
          // (A way stays open along the middle: the tall ones stand by the walls.)
          const h = Math.min(y - long - f - 0.35, 0.25 + 1.0 * r() * r() + 0.4 * long, side > 2.7 ? 9 : 0.3), w = 0.09 + 0.13 * r() + 0.07 * h;
          if (h < 0.12) continue;
          stand[Math.floor(r() * V)].push(place(x + 0.06 * (r() - 0.5), f - 0.12, z + 0.06 * (r() - 0.5), w, h + 0.12));
          if (h > 0.45) this.posts.push({ x, y: f - 0.1, z, s: 0.5 });
        }
      }
    }
    for (let v = 0; v < V; v++) {
      const s = 40 + v;
      this.put(turned(s, 18, N, 0.34, 0.9, true, (t) => (0.16 + 0.84 * (1 - t) ** (0.8 + 0.3 * v)) * (1 + 0.3 * (noise2(t * 5, v, 985) - 0.5)) * (t > 0.96 ? 0.55 : 1) + 1.1 * Math.max(0, 1 - t / 0.12) ** 2), mat, hang[v]);
      // Piled up drip by drip: uneven steps, a blunt head.
      this.put(turned(s + 20, 30, N, 0.22, 0.35, false, (t) => (1 - 0.42 * t) * (0.9 + 0.3 * Math.abs(noise2(t * 13, v, 986) - 0.5) * 2) * Math.sqrt(Math.max(0, 1 - Math.max(0, (t - 0.86) / 0.14) ** 2)) + 0.75 * Math.max(0, 1 - t / 0.2) ** 2), mat, stand[v]);
    }
    for (const v of [0, 1]) this.put(turned(70 + v, 40, N + 6, 0.3, 0.5, false, (t) => 0.75 + 0.35 * Math.abs(noise2(t * 11, v, 987) - 0.5) * 2 + 0.9 * (Math.abs(t - 0.45 - 0.1 * v) / 0.55) ** 2.4), mat, whole[v]);
  }

  private crystals(): void {
    const r = rng(32, 3, 988), V = 5, lists: THREE.Matrix4[][] = Array.from({ length: V }, () => []), mat = formationMaterial(true);
    const n = new THREE.Vector3(), d = new THREE.Vector3(), q = new THREE.Quaternion(), Y = new THREE.Vector3(0, 1, 0), roll = new THREE.Quaternion();
    /** The rock met from (x, y, z) along a level direction. */
    const hit = (x: number, y: number, z: number, a: number, most: number): THREE.Vector3 | null => {
      const c = Math.cos(a), s = Math.sin(a);
      for (let t = 0.3; t < most; ) {
        const e = this.solid(x + c * t, y, z + s * t);
        if (e < 0.03) return new THREE.Vector3(x + c * t, y, z + s * t);
        t += Math.max(0.05, e * 0.6);
      }
      return null;
    };
    const cluster = (p: THREE.Vector3, count: number, most: number) => {
      const e = 0.15, S = this.solid;
      n.set(S(p.x + e, p.y, p.z) - S(p.x - e, p.y, p.z), S(p.x, p.y + e, p.z) - S(p.x, p.y - e, p.z), S(p.x, p.y, p.z + e) - S(p.x, p.y, p.z - e)).normalize();
      for (let i = 0; i < count; i++) {
        const big = i < 2 ? 0.7 + 0.3 * r() : r() ** 2.2, long = Math.max(0.05, most * big), spread = 0.35 + 0.75 * r();
        d.set(r() * 2 - 1, r() * 1.7 - 0.5, r() * 2 - 1).normalize().multiplyScalar(spread).add(n).normalize();
        q.setFromUnitVectors(Y, d).multiply(roll.setFromAxisAngle(Y, r() * 6.28));
        const w = (0.075 + 0.05 * r()) * long + 0.006, at = 0.17 * most * (i < 2 ? 0.4 : 1) + 0.04;
        const foot = p.clone().add(new THREE.Vector3((r() - 0.5) * at * 2, (r() - 0.5) * at * 2, (r() - 0.5) * at * 2));
        for (let j = 0; j < 5; j++) foot.addScaledVector(n, -S(foot.x, foot.y, foot.z)); // (onto the rock, then into it)
        if (Math.abs(S(foot.x, foot.y, foot.z)) > 0.04) continue;
        foot.addScaledVector(n, -0.05 - 0.05 * long);
        lists[Math.floor(r() * V)].push(new THREE.Matrix4().compose(foot, q, new THREE.Vector3(w, long, w)));
      }
    };
    // The blind chamber: a few large druses low on its walls, small ones between.
    const [cx, cz] = CHAMBER, f = floorAt(cx, cz);
    for (let k = 0; k < 7; k++) {
      // (Where wall and floor meet, for the most part: one large bunch and lesser ones crowding round it.)
      const a = k * 0.9 + 0.5 * r(), up = 0.12 + 0.9 * r() ** 2.5, most = 0.45 + 0.7 * r(), p = hit(cx, f + up, cz, a, 8);
      if (!p) continue;
      cluster(p, 24 + Math.floor(14 * r()), most);
      for (let m = TOUCH ? 3 : 6; m > 0; m--) {
        const b = hit(cx, f + Math.max(0.08, up + 0.7 * (r() - 0.6)), cz, a + 0.4 * (r() - 0.5), 8);
        if (b) cluster(b, 10, most * (0.15 + 0.4 * r()));
      }
    }
    for (let k = 0; k < (TOUCH ? 6 : 10); k++) {
      const p = hit(cx, f + 0.3 + 2.4 * r(), cz, r() * 6.28, 8);
      if (p) cluster(p, 11, 0.1 + 0.16 * r());
    }
    // Here and there in the passages of the maze a tuft.
    for (let k = 0; k < (TOUCH ? 14 : 24); k++) {
      const line = LINES[3 + Math.floor(r() * (LINES.length - 3))], o = line[Math.floor(line.length * (0.2 + 0.6 * r()))], p = hit(o.x, floorAt(o.x, o.z) + 0.5 + 1.6 * r(), o.z, r() * 6.28, 5);
      if (p) cluster(p, 9, 0.08 + 0.14 * r());
    }
    lists.forEach((l, k) => this.put(blade(k), mat, l));
  }
}
