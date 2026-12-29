import { cliffDist } from './cliffplan';
import { len } from './noise';
import { caveDist, floorAt, riverD, rockD, topAt } from './riverplan';

/**
 * Drives the walker to a place by itself, as the rovers' autopilot does, but it looks for a way first: round the
 * cliffs, off the brink of the canyon, through the passages. The map has two storeys where rock is hollow: the floor
 * below and the roof above; one leads to the other only where their heights meet.
 */
const CELL = 2, HALF = 100, N = HALF * 2 + 1, DEPTH = 2, NONE = -1e9;
/** Steepest way it takes, and the slope that begins to cost. */
const STEEP = 0.75, EASY = 0.18;
type P2 = [number, number];
const AROUND: P2[] = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

export interface Terrain {
  height(x: number, z: number): number;
  /** Metres of air round a walker that stands on ground of height y: walls, arches, pillars. */
  room(x: number, y: number, z: number): number;
  /** Rock overhead one could stand on, null where there is only the ground. */
  roof(x: number, z: number): number | null;
  /** Whether nothing solid lies between two points a step apart. */
  open(x: number, y: number, z: number, X: number, Y: number, Z: number): boolean;
  /** The rock is built: before that the map is only a guess, and is made anew afterwards. */
  built(): boolean;
}

export class Autopilot {
  on = false;
  /** The way still ahead. */
  path: P2[] = [];
  private goal: P2 = [1e9, 0];
  private stuck = 0;
  private tries = 0;
  private best = 1e9;
  private h: Float32Array | null = null;
  /** Which cells hang together: two with the same number have a way between them. */
  private area = new Int32Array(N * N * DEPTH);
  /** For each cell which of its neighbours (8 directions, 2 storeys) it can step to. */
  private ways = new Uint16Array(N * N * DEPTH);
  private sure = false;
  /** Rock close by: 0 free .. 1 beside it. */
  private tight = new Float32Array(N * N * DEPTH);
  /** How broken the ground is: the greatest step within a metre, m. */
  private rough = new Float32Array(N * N * DEPTH);
  private back = 0;
  /** In narrow places the point of a cell is where there is most room: how far off its middle, m. */
  private off = new Float32Array(N * N * 2);
  /** Places where it has got stuck. */
  private bad = new Map<number, number>();

  constructor(private land: Terrain) {}

  private at(k: number): P2 {
    const c = k % (N * N);
    return [((c % N) - HALF) * CELL + this.off[2 * c], (Math.floor(c / N) - HALF) * CELL + this.off[2 * c + 1]];
  }

  /** Heights one can stand at, both storeys. */
  private survey(h: Float32Array, c: number): void {
    const { land, tight } = this;
    let [x, z] = this.at(c), rock = rockD(x, z), g = land.height(x, z), room = land.room(x, g, z);
    if (room < 2.4) {
      const x0 = x, z0 = z;
      for (let a = -2; a <= 2; a++) for (let b = -2; b <= 2; b++) {
        const X = x0 + a * 0.4, Z = z0 + b * 0.4, y = land.height(X, Z), r = land.room(X, y, Z);
        if (r > room + 0.02 && (rock < 0 ? rockD(X, Z) < 0 : rockD(X, Z) >= 0)) { x = X; z = Z; g = y; room = r; }
      }
      this.off[2 * c] = x - x0;
      this.off[2 * c + 1] = z - z0;
      rock = rockD(x, z);
    }
    const wall = cliffDist(x, z);
    const tall = rock < 5 && topAt(x, z) - floorAt(x, z) > 2.2;
    if (wall < -1.7 && (!tall || rock < -0.8) && room > 1.42) {
      h[c] = g;
      for (let a = 0; a < 8; a++) this.rough[c] = Math.max(this.rough[c], Math.abs(land.height(x + Math.cos(a * 0.785), z + Math.sin(a * 0.785)) - g));
      if (this.rough[c] > 1.25 && !tall) h[c] = NONE;
      // (Along the edge of a drop it goes only when there is no other way.)
      let drop = 0;
      for (let a = 0; a < 8; a++) for (const r of [1.7, 2.6]) drop = Math.max(drop, g - land.height(x + r * Math.cos(a * 0.785), z + r * Math.sin(a * 0.785)) - 0.35 * r);
      tight[c] = Math.max(0, 1 - (-wall - 1.7) / 1.5, tall ? 1 - (-rock - 1.2) / 1.3 : 0, 1 - (room - 1.5) / 0.9, Math.min(1.7, 1.5 * (drop - 0.5)));
    }
    // (The roof of a passage is as good as any ground, but not the brink of the canyon.)
    const brink = riverD(x, z);
    if (tall && caveDist(x, z) < 5 && brink > 3) h[c + N * N] = this.sure ? land.roof(x, z) ?? NONE : topAt(x, z);
    if (this.sure && h[c + N * N] !== NONE) {
      // (The end of the roof, over the open mouth of a passage, is a brink too.)
      let edge = 0, close = 0;
      for (let a = 0; a < 8; a++) for (const r of [1.4, 2.6]) {
        const y = land.roof(x + r * Math.cos(a * 0.785), z + r * Math.sin(a * 0.785));
        edge = Math.max(edge, y === null ? 9 : h[c + N * N] - y - 0.35 * r);
        if (r > 2 && land.roof(x + 4.2 * Math.cos(a * 0.785), z + 4.2 * Math.sin(a * 0.785)) === null) close = 1.7;
      }
      if (edge > 1.4) h[c + N * N] = NONE;
      else tight[c + N * N] = Math.max(close, Math.min(1.7, 1.5 * (edge - 0.4)));
    }
    if (brink > 0 && brink < 7 && topAt(x, z) - floorAt(x, z) > 2.2) for (const o of [0, N * N]) if (h[c + o] > floorAt(x, z) + 2) {
      if (brink < 3) h[c + o] = NONE;
      else tight[c + o] = Math.max(tight[c + o], 1 - (brink - 3) / 4);
    }
  }

  private node(x: number, z: number, y: number): number {
    const h = this.h!, i0 = Math.round(x / CELL) + HALF, j0 = Math.round(z / CELL) + HALF;
    let best = -1, most = 1e9;
    for (let j = Math.max(0, j0 - 3); j <= Math.min(N - 1, j0 + 3); j++)
      for (let i = Math.max(0, i0 - 3); i <= Math.min(N - 1, i0 + 3); i++)
        for (let d = 0; d < DEPTH; d++) {
          const k = d * N * N + j * N + i;
          if (h[k] === NONE) continue;
          const e = len((i - HALF) * CELL - x, (j - HALF) * CELL - z) + 6 * Math.max(0, Math.abs(h[k] - y) - 1.6);
          if (e < most) { most = e; best = k; }
        }
    return best;
  }

  /** The map, made when it is first needed. */
  private map(): Float32Array {
    while (!this.prepare(1e9));
    return this.h!;
  }
  private work: { h: Float32Array; n: number } | null = null;
  /** Some more of the map, at most `budget` ms; true when it is all there. (In one go it is seconds.) */
  prepare(budget: number): boolean {
    if (!this.work) {
      if (this.h && (this.sure || !this.land.built())) return true;
      this.sure = this.land.built();
      for (const a of [this.rough, this.tight, this.off, this.area, this.ways]) a.fill(0);
      this.work = { h: new Float32Array(N * N * DEPTH).fill(NONE), n: 0 };
    }
    const w = this.work, t = performance.now(), cells = N * N, all = cells + w.h.length;
    for (; w.n < all; w.n++) {
      if ((w.n < cells || (w.n & 7) === 0) && performance.now() - t > budget) return false;
      if (w.n < cells) this.survey(w.h, w.n);
      else this.join(w.h, w.n - cells);
    }
    this.connect(w.h);
    this.h = w.h;
    this.work = null;
    return true;
  }
  /** From one cell to the next: not too steep anywhere on the way, and no rock between. */
  private step(h: Float32Array, k: number, q: number, l: number): boolean {
    if (Math.abs(h[q] - h[k]) / l > STEEP) return false;
    const [x, z] = this.at(k), [X, Z] = this.at(q), n = 4;
    let was = h[k];
    for (let i = 1; i <= n; i++) {
      const u = x + ((X - x) * i) / n, v = z + ((Z - z) * i) / n, low = this.land.height(u, v), top = k < N * N && q < N * N ? null : this.land.roof(u, v);
      const y = i === n ? h[q] : top !== null && Math.abs(top - was) < Math.abs(low - was) ? top : low;
      if (Math.abs(y - was) > (1.15 * l) / n) return false;
      was = y;
    }
    return this.land.open(x, h[k], z, X, h[q], Z);
  }
  private join(h: Float32Array, k: number): void {
    const { ways } = this;
    if (h[k] === NONE) return;
    const c = k % (N * N), i = c % N, j = Math.floor(c / N);
    for (let w = 0; w < 8; w++) {
      const [a, b] = AROUND[w];
      if (i + a < 0 || j + b < 0 || i + a >= N || j + b >= N) continue;
      for (let d = 0; d < DEPTH; d++) {
        const q = d * N * N + (j + b) * N + i + a;
        // (Each pair once: 1 and 0, 3 and 2, 7 and 4, 6 and 5 are opposite ways.)
        if (q < k || h[q] === NONE || !this.step(h, k, q, CELL * len(a, b))) continue;
        ways[k] |= 1 << (w + 8 * d);
        ways[q] |= 1 << ([1, 0, 3, 2, 7, 6, 5, 4][w] + 8 * (k < N * N ? 0 : 1));
      }
    }
  }
  private connect(h: Float32Array): void {
    const { area, ways } = this, todo: number[] = [];
    let n = 0;
    for (let s = 0; s < h.length; s++) {
      if (h[s] === NONE || area[s]) continue;
      area[s] = ++n;
      todo.push(s);
      while (todo.length) {
        const k = todo.pop()!, c = k % (N * N), i = c % N, j = Math.floor(c / N);
        for (let w = 0; w < 8; w++) {
          const [a, b] = AROUND[w];
          for (let d = 0; d < DEPTH; d++) {
            const q = d * N * N + (j + b) * N + i + a;
            if (!((ways[k] >> (w + 8 * d)) & 1) || area[q]) continue;
            area[q] = n;
            todo.push(q);
          }
        }
      }
    }
  }
  /** Whether it can go straight from one point to the other, on the ground. */
  private straight(x: number, z: number, X: number, Z: number): boolean {
    const n = Math.ceil(len(X - x, Z - z) / 0.5);
    for (let i = 1; i <= n; i++) {
      const u = x + ((X - x) * i) / n, w = z + ((Z - z) * i) / n;
      if (cliffDist(u, w) > -1.2 || this.land.room(u, this.land.height(u, w), w) < 1.2) return false;
    }
    return true;
  }
  /** For each connected area near a point its best cell and how well it suits. */
  private doors(x: number, z: number, y: number, R: number): Map<number, [number, number]> {
    const h = this.h!, i0 = Math.round(x / CELL) + HALF, j0 = Math.round(z / CELL) + HALF, out = new Map<number, [number, number]>(), all: [number, number][] = [];
    for (let j = Math.max(0, j0 - R); j <= Math.min(N - 1, j0 + R); j++)
      for (let i = Math.max(0, i0 - R); i <= Math.min(N - 1, i0 + R); i++)
        for (let d = 0; d < DEPTH; d++) {
          const k = d * N * N + j * N + i;
          if (h[k] === NONE) continue;
          const [X, Z] = this.at(k);
          all.push([len(X - x, Z - z) + 6 * Math.max(0, Math.abs(h[k] - y) - 1.6), k]);
        }
    all.sort((a, b) => a[0] - b[0]);
    // (One behind a wall only if there is nothing else.)
    for (const [e, k] of all) {
      const a = this.area[k], was = out.get(a);
      if (was && was[1] <= e) continue;
      const [X, Z] = this.at(k), v = e + (k >= N * N || this.straight(x, z, X, Z) ? 0 : 8);
      if (!was || v < was[1]) out.set(a, [k, v]);
    }
    return out;
  }
  /** The nearest point to (x, z) it can stand at and get away from: the widest area counts. */
  stand(x: number, z: number): P2 {
    this.map();
    let best: P2 = [x, z], most = -1;
    for (const [a, [k]] of this.doors(x, z, this.land.height(x, z), 4)) {
      let n = 0;
      for (const q of this.area) if (q === a) n++;
      if (n > most) { most = n; best = this.at(k); }
    }
    return best;
  }

  /** The cheapest way (A*), or null. */
  plan(x: number, y: number, z: number, tx: number, tz: number): P2[] | null {
    const h = this.map(), there = this.doors(tx, tz, this.land.height(tx, tz), 4);
    let from = -1, to = -1, least = 1e9;
    for (const [a, [k, e]] of this.doors(x, z, y, 3)) {
      const t = there.get(a);
      if (t && e + t[1] < least) { least = e + t[1]; from = k; to = t[0]; }
    }
    if (from < 0) return null;
    const cost = new Float32Array(h.length).fill(1e9), back = new Int32Array(h.length).fill(-1), done = new Uint8Array(h.length), [gx, gz] = this.at(to);
    // A heap of [estimate, node].
    const heap: [number, number][] = [];
    const push = (e: number, k: number) => {
      let i = heap.push([e, k]) - 1;
      for (; i > 0; ) {
        const p = (i - 1) >> 1;
        if (heap[p][0] <= heap[i][0]) break;
        [heap[p], heap[i]] = [heap[i], heap[p]];
        i = p;
      }
    };
    const pop = () => {
      const top = heap[0], last = heap.pop()!;
      if (heap.length) {
        heap[0] = last;
        for (let i = 0; ; ) {
          let m = i;
          for (const c of [2 * i + 1, 2 * i + 2]) if (c < heap.length && heap[c][0] < heap[m][0]) m = c;
          if (m === i) break;
          [heap[m], heap[i]] = [heap[i], heap[m]];
          i = m;
        }
      }
      return top[1];
    };
    cost[from] = 0;
    push(0, from);
    while (heap.length) {
      const k = pop();
      if (k === to) break;
      if (done[k]) continue;
      done[k] = 1;
      const c = k % (N * N), i = c % N, j = Math.floor(c / N);
      for (let w = 0; w < 8; w++) {
        const [a, b] = AROUND[w], u = i + a, v = j + b;
        if (u < 0 || v < 0 || u >= N || v >= N) continue;
        for (let d = 0; d < DEPTH; d++) {
          const q = d * N * N + v * N + u;
          if (!((this.ways[k] >> (w + 8 * d)) & 1) || done[q]) continue;
          const l = CELL * len(a, b), s = Math.abs(h[q] - h[k]) / l;
          const e = cost[k] + l * (1 + 10 * Math.max(0, s - EASY) + 6 * this.tight[q] ** 2 + 14 * Math.max(0, this.rough[q] - 0.35)) + (this.bad.get(q) ?? 0);
          if (e >= cost[q]) continue;
          cost[q] = e;
          back[q] = k;
          const [X, Z] = this.at(q);
          push(e + len(X - gx, Z - gz), q);
        }
      }
    }
    if (cost[to] > 1e8) return null;
    const way: P2[] = [];
    for (let k = to; k >= 0; k = back[k]) way.unshift(this.at(k));
    // (A place inside a pillar or a wall: as near as one can stand.)
    const [ex, ez] = this.at(to);
    if (this.straight(ex, ez, tx, tz)) way.push([tx, tz]);
    // The corners of the grid taken off.
    for (let r = 0; r < 2; r++) for (let i = 1; i < way.length - 1; i++) way[i] = [0.25 * way[i - 1][0] + 0.5 * way[i][0] + 0.25 * way[i + 1][0], 0.25 * way[i - 1][1] + 0.5 * way[i][1] + 0.25 * way[i + 1][1]];
    return way;
  }

  /** What it would do now: how far forward 0..1 and turn -1..1 (left positive), or why it lets go. */
  steer(dt: number, p: { x: number; y: number; z: number }, yaw: number, to: { x: number; z: number; r: number; into?: number }): { fwd: number; turn: number; most?: number } | 'arrived' | 'stuck' | 'noWay' {
    const d = len(to.x - p.x, to.z - p.z);
    if (d < (to.into ?? Math.max(1.2, to.r * 0.6)) || (d < to.r && this.stuck > (to.into ? 5 : 1.5))) return 'arrived';
    if (this.path.length === 1 && len(this.path[0][0] - p.x, this.path[0][1] - p.z) < 1.2 && d < to.r + 5) return 'arrived';
    if (len(to.x - this.goal[0], to.z - this.goal[1]) > 0.5) {
      this.goal = [to.x, to.z];
      this.tries = this.stuck = 0;
      this.bad.clear();
      this.path = [];
    }
    if ((this.back -= dt) > 0) return { fwd: -0.7, turn: 0 };
    if (!this.path.length) {
      if (!this.prepare(14)) return { fwd: 0, turn: 0 };
      const way = this.plan(p.x, p.y, p.z, to.x, to.z);
      if (!way) return 'noWay';
      this.path = way;
      this.best = 1e9;
    }
    // On to the first place far enough ahead.
    while (this.path.length > 1 && len(this.path[0][0] - p.x, this.path[0][1] - p.z) < (this.narrow(p) ? 1.3 : 2.6)) this.path.shift();
    const [ax, az] = this.path[0], e = Math.atan2(ax - p.x, az - p.z) - yaw, a = Math.atan2(Math.sin(e), Math.cos(e));
    // No nearer to the goal along the way for a while: look for another.
    const left = this.path.length * CELL + len(ax - p.x, az - p.z);
    if (left < this.best - 0.3) {
      this.best = left;
      this.stuck = 0;
    } else if ((this.stuck += dt) > 9) {
      if (++this.tries > 3) return 'stuck';
      const k = this.node(ax, az, p.y);
      if (k >= 0) for (const [i, j] of [[0, 0], ...AROUND]) for (const o of [0, N * N]) this.bad.set((k % (N * N)) + j * N + i + o, 12);
      this.stuck = 0;
      this.back = 2.5;
      this.path = [];
      return { fwd: 0, turn: 0 };
    }
    // Slower over broken ground.
    const q = (k: number) => { const w = this.path[Math.min(k, this.path.length - 1)], n = this.node(w[0], w[1], p.y); return n < 0 ? 0 : this.rough[n]; };
    const care = 1 - 0.55 * Math.min(1, Math.max(0, Math.max(q(0), q(1)) - 0.4) / 0.5);
    // No running beside a wall, along a drop or down a ledge, here or a few steps ahead.
    const here = this.node(p.x, p.z, p.y), risky = (k: number) => k >= 0 && (this.tight[k] > 0.3 || this.rough[k] > 0.55), n = (i: number) => { const w = this.path[Math.min(i, this.path.length - 1)]; return this.node(w[0], w[1], p.y); };
    const most = risky(here) || risky(n(0)) || risky(n(1)) || risky(n(2)) ? 1 : 9;
    return { most, fwd: Math.abs(a) > 1.1 ? 0 : care * (1 - 0.55 * Math.min(1, Math.abs(a) / 1.1)), turn: Math.max(-1, Math.min(1, a * 2.4)) };
  }

  /** Rock close by, here or a step ahead: no corners are cut. */
  private narrow(p: { x: number; y: number; z: number }): boolean {
    const w = this.path[0], a = this.node(p.x, p.z, p.y), b = this.node(w[0], w[1], p.y);
    return (a >= 0 && this.tight[a] > 0.25) || (b >= 0 && this.tight[b] > 0.25);
  }

  /** Off, or on afresh. */
  set(on: boolean): void {
    this.on = on;
    this.path = [];
    this.back = 0;
    this.goal = [1e9, 0];
  }
}
