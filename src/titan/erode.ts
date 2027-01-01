import { hash2 } from '../venus/noise';

export interface Erosion {
  steps: number;
  /** How deep a stream cuts: per step, for a catchment of one square metre, and how that grows with the catchment. */
  cut: number;
  grow: number;
  /** The steepest slope that stands (a tangent). */
  talus: number;
}

/** Fills every hollow to its brim, so that all water finds a way out (Barnes et al. 2014, with a queue of shelves). */
function flood(h: Float32Array, soft: Float32Array, n: number, at: number[], fall: number): void {
  const N = n * n, seen = new Uint8Array(N), next = new Int32Array(N), step = 0.1;
  let low = 1e9, high = -1e9;
  for (let i = 0; i < N; i++) {
    if (h[i] < low) low = h[i];
    if (h[i] > high) high = h[i];
  }
  const shelves = new Int32Array(Math.ceil((high - low + 60) / step) + 2).fill(-1);
  const put = (i: number) => {
    const s = Math.min(shelves.length - 1, ((h[i] - low) / step) | 0);
    next[i] = shelves[s];
    shelves[s] = i;
    seen[i] = 1;
  };
  for (let i = 0; i < N; i++) {
    const x = i % n;
    if (x === 0 || x === n - 1 || i < n || i >= N - n || soft[i] <= 0) put(i);
  }
  for (let s = 0; s < shelves.length; s++)
    while (shelves[s] >= 0) {
      const i = shelves[s], x = i % n;
      shelves[s] = next[i];
      if (x === 0 || x === n - 1 || i < n || i >= N - n) continue;
      for (const a of at) {
        const j = i + a;
        if (seen[j]) continue;
        if (h[j] < h[i] + fall) h[j] = h[i] + fall * (0.5 + ((j * 7919) % 101) / 101);
        put(j);
      }
    }
}

/**
 * Rivers carve a height map: every point drains to its lowest neighbour, streams cut the deeper the more land drains
 * through them (the stream power law, solved downstream to upstream: Braun & Willett 2013), and what gets too steep
 * slides down. soft: 0..1, how much a point may be cut;
 * rise: how much it is lifted a step; h is changed in place. Returns the catchment of each point, m2.
 */
export function erode(h: Float32Array, soft: Float32Array, rise: Float32Array, n: number, cell: number, { steps, cut, grow, talus }: Erosion): Float32Array {
  const N = n * n, to = new Int32Array(N), first = new Int32Array(N), next = new Int32Array(N), stack = new Int32Array(N), area = new Float32Array(N), way = new Float32Array(N);
  const at = [1, -1, n, -n, n + 1, n - 1, -n + 1, -n - 1], len = [1, 1, 1, 1, Math.SQRT2, Math.SQRT2, Math.SQRT2, Math.SQRT2];
  // Streams that choose only among eight ways run in straight lines: each way is a little easier or harder, at random.
  const ease = new Float32Array(N * 8);
  for (let i = 0; i < N; i++) for (let k = 0; k < 8; k++) ease[i * 8 + k] = (0.55 + 0.9 * hash2(i % n, (i / n) | 0, 900 + k)) / (len[k] * cell);
  for (let s = 0; s < steps; s++) {
    if (s % 4 === 1) flood(h, soft, n, at, 0.0006 * cell);
    first.fill(-1);
    for (let i = 0; i < N; i++) h[i] += rise[i];
    for (let i = 0; i < N; i++) {
      const x = i % n, z = (i / n) | 0;
      to[i] = i;
      area[i] = cell * cell;
      if (x === 0 || z === 0 || x === n - 1 || z === n - 1 || soft[i] <= 0) continue;
      let best = 0, low = 1e9;
      for (let k = 0; k < 8; k++) {
        const j = i + at[k], fall = (h[i] - h[j]) * ease[i * 8 + k];
        if (h[j] < low) low = h[j];
        if (fall > best) {
          best = fall;
          to[i] = j;
          way[i] = len[k] * cell;
        }
      }
      // A hollow fills up until it overflows.
      if (to[i] === i) h[i] = low + 0.002 * cell;
      else {
        next[i] = first[to[i]];
        first[to[i]] = i;
      }
    }
    let count = 0;
    for (let i = 0; i < N; i++) {
      if (to[i] !== i) continue;
      let head = count;
      stack[count++] = i;
      while (head < count) for (let j = first[stack[head++]]; j >= 0; j = next[j]) stack[count++] = j;
    }
    for (let q = N - 1; q >= 0; q--) if (to[stack[q]] !== stack[q]) area[to[stack[q]]] += area[stack[q]];
    for (let q = 0; q < N; q++) {
      const i = stack[q], j = to[i];
      if (i === j) continue;
      const f = (cut * soft[i] * area[i] ** grow) / way[i];
      if (h[i] > h[j]) h[i] = (h[i] + f * h[j]) / (1 + f);
    }
    // Slides, twice a step.
    for (let t = 0; t < 2; t++)
      for (let i = n + 1; i < N - n - 1; i++) {
        if (soft[i] <= 0) continue;
        for (let k = (s + t + i) & 1; k < 8; k += 2) {
          const j = i + at[k], over = h[i] - h[j] - talus * len[k] * cell;
          if (over > 0) {
            h[i] -= over * 0.22;
            h[j] += over * 0.22 * soft[j];
          }
        }
      }
  }
  return area;
}
