import * as THREE from 'three';

/** A geometry as plain arrays, to pass to a worker and back. */
export interface MeshArrays {
  attributes: Record<string, { array: THREE.TypedArray; itemSize: number; normalized: boolean }>;
  index: Uint32Array | null;
}
export function toArrays(g: THREE.BufferGeometry): MeshArrays {
  const attributes: MeshArrays['attributes'] = {};
  for (const [name, a] of Object.entries(g.attributes)) {
    if ((a as unknown as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute) throw new Error('interleaved geometry');
    const b = a as THREE.BufferAttribute;
    attributes[name] = { array: b.array.slice() as THREE.TypedArray, itemSize: b.itemSize, normalized: b.normalized };
  }
  return { attributes, index: g.index ? Uint32Array.from(g.index.array) : null };
}

export function fromArrays(m: MeshArrays): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  for (const [name, a] of Object.entries(m.attributes)) g.setAttribute(name, new THREE.BufferAttribute(a.array, a.itemSize, a.normalized));
  if (m.index) g.setIndex(new THREE.BufferAttribute(m.index, 1));
  return g;
}
