import * as THREE from 'three';
import { fromArrays, toArrays, type MeshArrays } from './meshArrays';
import type { SimplifyJob } from './simplifyWorker';

/** Parts with fewer triangles than this stay as they are. */
const MIN_TRIANGLES = 400;

/** Simplified versions of a geometry by the share of triangles kept (null: could not be made). */
const lods = new WeakMap<THREE.BufferGeometry, Map<number, Promise<THREE.BufferGeometry | null>>>();
const wanted = new WeakMap<THREE.Object3D, number>();

let worker: Worker | null = null;
let nextId = 1;
const waiting = new Map<number, (m: MeshArrays | null) => void>();

/**
 * Show a model with a share of its triangles (weak devices). Each big part is simplified
 * once, in a worker (meshoptimizer: edge collapses that keep the shape and the shading),
 * and swapped in when ready. detail 1 = the full model.
 */
export async function setModelDetail(root: THREE.Object3D, detail: number): Promise<void> {
  if ((wanted.get(root) ?? 1) === detail) return;
  wanted.set(root, detail);
  const jobs: Promise<void>[] = [];
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const full = (m.userData.fullGeometry as THREE.BufferGeometry | undefined) ?? m.geometry;
    if (detail >= 1) {
      m.geometry = full;
      return;
    }
    if ((full.index ? full.index.count : full.getAttribute('position').count) / 3 < MIN_TRIANGLES) return;
    m.userData.fullGeometry = full;
    jobs.push(simplified(full, detail).then((g) => {
      // (Another level may have been chosen meanwhile.)
      if (g && wanted.get(root) === detail) m.geometry = g;
    }));
  });
  await Promise.all(jobs);
}

/** Free a mesh's geometry with its other levels of detail. */
export function disposeGeometry(m: THREE.Mesh): void {
  const full = (m.userData.fullGeometry as THREE.BufferGeometry | undefined) ?? m.geometry;
  if (!full) return;
  full.dispose();
  for (const p of lods.get(full)?.values() ?? []) void p.then((g) => g?.dispose());
}

function simplified(full: THREE.BufferGeometry, detail: number): Promise<THREE.BufferGeometry | null> {
  let byDetail = lods.get(full);
  if (!byDetail) lods.set(full, (byDetail = new Map()));
  let p = byDetail.get(detail);
  if (!p) byDetail.set(detail, (p = request(full, detail)));
  return p;
}

async function request(full: THREE.BufferGeometry, detail: number): Promise<THREE.BufferGeometry | null> {
  try {
    const mesh = toArrays(full);
    const id = nextId++;
    const out = await new Promise<MeshArrays | null>((resolve) => {
      waiting.set(id, resolve);
      startWorker().postMessage({ id, mesh, detail } satisfies SimplifyJob);
    });
    return out && fromArrays(out);
  } catch {
    return null; // the full model stays
  }
}

function startWorker(): Worker {
  if (worker) return worker;
  const w = new Worker(new URL('./simplifyWorker.ts', import.meta.url), { type: 'module' });
  const settle = (id: number, m: MeshArrays | null) => {
    waiting.get(id)?.(m);
    waiting.delete(id);
    if (waiting.size === 0) {
      w.terminate();
      worker = null;
    }
  };
  w.onmessage = (e: MessageEvent<{ id: number; mesh?: MeshArrays }>) => settle(e.data.id, e.data.mesh ?? null);
  w.onerror = () => {
    for (const id of [...waiting.keys()]) settle(id, null);
  };
  return (worker = w);
}
