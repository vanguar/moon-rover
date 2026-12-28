import { ClothSim, type ClothInit } from './clothSim';

/**
 * The parachute's cloth off the main thread (a step takes a few milliseconds): asked for a
 * frame at a time; the arrays go back and forth without copying.
 */
export interface ClothAsk {
  dt: number;
  wx: number;
  wz: number;
  wheels: number[];
  p: Float32Array;
  n: Float32Array;
}

const post = self.postMessage as unknown as (m: unknown, transfer: Transferable[]) => void;
let sim: ClothSim | null = null;
self.onmessage = (e: MessageEvent<ClothInit | ClothAsk>) => {
  const m = e.data;
  if ('ground' in m) {
    sim = new ClothSim(m);
    const p = sim.p.slice(), n = new Float32Array(p.length);
    sim.normals(n);
    post({ p, n }, [p.buffer, n.buffer]);
  } else if (sim) {
    sim.advance(m.dt, m.wx, m.wz, m.wheels);
    m.p.set(sim.p);
    sim.normals(m.n);
    post({ p: m.p, n: m.n }, [m.p.buffer, m.n.buffer]);
  }
};
