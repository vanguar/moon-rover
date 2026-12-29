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
  private survey(): Float32Array {
    const h = new Float32Array(N * N * DEPTH).fill(NONE), { land, tight } = this;
    for (let c = 0; c < N * N; c++) {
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
        tight[c] = Math.max(0, 1 - (-wall - 1.7) / 1.5, tall ? 1 - (-rock - 1.2) / 1.3 : 0, 1 - (room - 1.5) / 0.9);
      }
      // (The roof of a passage is as good as any ground, but not the brink of the canyon.)
      const brink = riverD(x, z);
      if (tall && caveDist(x, z) < 5 && brink > 3) h[c + N * N] = topAt(x, z);
      if (brink > 0 && brink < 7 && topAt(x, z) - floorAt(x, z) > 2.2) for (const o of [0, N * N]) if (h[c + o] > floorAt(x, z) + 2) {
        if (brink < 3) h[c + o] = NONE;
        else tight[c + o] = Math.max(tight[c + o], 1 - (brink - 3) / 4);
      }
    }
    return h;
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

  /** The cheapest way (A*), or null. */
  plan(x: number, y: number, z: number, tx: number, tz: number): P2[] | null {
    const h = (this.h ??= this.survey()), from = this.node(x, z, y), to = this.node(tx, tz, this.land.height(tx, tz));
    if (from < 0 || to < 0) return null;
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
      for (const [a, b] of AROUND) {
        const u = i + a, v = j + b;
        if (u < 0 || v < 0 || u >= N || v >= N) continue;
        for (let d = 0; d < DEPTH; d++) {
          const q = d * N * N + v * N + u;
          if (h[q] === NONE || done[q]) continue;
          const l = CELL * len(a, b), s = Math.abs(h[q] - h[k]) / l;
          if (s > STEEP) continue;
          const e = cost[k] + l * (1 + 10 * Math.max(0, s - EASY) + 6 * this.tight[q] ** 2 + 9 * Math.max(0, this.rough[q] - 0.35)) + (this.bad.get(q) ?? 0);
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
    way.push([tx, tz]);
    // The corners of the grid taken off.
    for (let r = 0; r < 2; r++) for (let i = 1; i < way.length - 1; i++) way[i] = [0.25 * way[i - 1][0] + 0.5 * way[i][0] + 0.25 * way[i + 1][0], 0.25 * way[i - 1][1] + 0.5 * way[i][1] + 0.25 * way[i + 1][1]];
    return way;
  }

  /** What it would do now: how far forward 0..1 and turn -1..1 (left positive), or why it lets go. */
  steer(dt: number, p: { x: number; y: number; z: number }, yaw: number, to: { x: number; z: number; r: number }): { fwd: number; turn: number } | 'arrived' | 'stuck' | 'noWay' {
    const d = len(to.x - p.x, to.z - p.z);
    if (d < Math.max(1.2, to.r * 0.6) || (d < to.r && this.stuck > 1.5)) return 'arrived';
    if (len(to.x - this.goal[0], to.z - this.goal[1]) > 0.5) {
      this.goal = [to.x, to.z];
      this.tries = this.stuck = 0;
      this.bad.clear();
      this.path = [];
    }
    if ((this.back -= dt) > 0) return { fwd: -0.7, turn: 0 };
    if (!this.path.length) {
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
    return { fwd: Math.abs(a) > 1.1 ? 0 : care * (1 - 0.55 * Math.min(1, Math.abs(a) / 1.1)), turn: Math.max(-1, Math.min(1, a * 2.4)) };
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
