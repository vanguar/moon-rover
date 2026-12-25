import { MeshoptSimplifier } from 'meshoptimizer/simplifier';
import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { fromArrays, toArrays, type MeshArrays } from './meshArrays';

/** Simplifies one mesh off the main thread (see modelDetail.ts). */
export interface SimplifyJob {
  id: number;
  mesh: MeshArrays;
  /** Share of the triangles to keep. */
  detail: number;
}

/** Largest shape error allowed, as a share of the part's size (~1 cm on a 2 m part). */
const MAX_ERROR = 0.006;

self.onmessage = async (e: MessageEvent<SimplifyJob>) => {
  const { id, mesh, detail } = e.data;
  try {
    await MeshoptSimplifier.ready;
    // Triangle soups (split wheels, marching cubes) get shared vertices first: there is
    // nothing to collapse in them otherwise.
    const g = mergeVertices(fromArrays(mesh), 1e-4);
    const xyz = (a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute) => {
      const out = new Float32Array(a.count * 3);
      for (let i = 0; i < a.count; i++) out.set([a.getX(i), a.getY(i), a.getZ(i)], i * 3);
      return out;
    };
    const index = Uint32Array.from(g.index!.array);
    const target = Math.floor((index.length * detail) / 3) * 3;
    const [out] = MeshoptSimplifier.simplifyWithAttributes(index, xyz(g.getAttribute('position')), 3, xyz(g.getAttribute('normal')), 3, [0.3, 0.3, 0.3], null, target, MAX_ERROR, ['Prune']);
    g.setIndex(new THREE.BufferAttribute(out, 1));
    postMessage({ id, mesh: toArrays(g) });
  } catch (err) {
    postMessage({ id, error: String(err) });
  }
};
