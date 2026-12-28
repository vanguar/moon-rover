/** Integer lattice hash (PCG2D, as src/render/hash.ts) in [0, 1). */
export function hash2(ix: number, iz: number, seed = 0): number {
  let x = (Math.imul((ix + 1048576) | 0, 1664525) + 1013904223) | 0;
  let y = (Math.imul((iz + 1048576 + seed * 7919) | 0, 1664525) + 1013904223) | 0;
  x = (x + Math.imul(y, 1664525)) | 0;
  y = (y + Math.imul(x, 1664525)) | 0;
  x ^= x >>> 16;
  y ^= y >>> 16;
  x = (x + Math.imul(y, 1664525)) | 0;
  y = (y + Math.imul(x, 1664525)) | 0;
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

// The four corners of recently used cells: neighbouring points mostly share a cell, and hashing is the cost.
const SLOTS = 8192;
const slotAt = new Int32Array(SLOTS * 3).fill(0x7fffffff), corner = new Float64Array(SLOTS * 4);

/** Smooth value noise, 0..1. */
export function noise2(x: number, z: number, seed = 0): number {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10), v = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
  const k = (Math.imul(ix, 73856093) ^ Math.imul(iz, 19349663) ^ Math.imul(seed, 83492791)) >>> 19, q = k * 3, o = k * 4;
  if (slotAt[q] !== ix || slotAt[q + 1] !== iz || slotAt[q + 2] !== seed) {
    slotAt[q] = ix;
    slotAt[q + 1] = iz;
    slotAt[q + 2] = seed;
    corner[o] = hash2(ix, iz, seed);
    corner[o + 1] = hash2(ix + 1, iz, seed);
    corner[o + 2] = hash2(ix, iz + 1, seed);
    corner[o + 3] = hash2(ix + 1, iz + 1, seed);
  }
  const a = corner[o], b = corner[o + 1], c = corner[o + 2], d = corner[o + 3];
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

/** Small seeded generator for one cell or patch. */
export function rng(ix: number, iz: number, seed: number): () => number {
  let s = Math.floor(hash2(ix, iz, seed) * 4294967296) | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Math.hypot is many times slower than this. */
export const len = (x: number, z: number): number => Math.sqrt(x * x + z * z);

export const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
