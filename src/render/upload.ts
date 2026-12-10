import type * as THREE from 'three';

/** More pending ranges than this and the whole array goes up instead (one call). */
const MAX_RANGES = 32;

/**
 * Mark part of a buffer attribute changed: only those elements go to the GPU at the
 * next draw. A plain `needsUpdate` re-sends the whole array, and the big dynamic
 * buffers (ruts 1.7 MB, meteor ejecta 270 KB, dust 75 KB+) re-sent whole every few
 * frames stalled integrated and mobile GPUs for 30-60 ms each time.
 *
 * Ranges pile up while the object is not drawn (three.js clears them on upload): past
 * MAX_RANGES they collapse into one range over the whole array, which later ranges
 * merge into, so the list stays short and nothing marked is lost.
 *
 * @param start first element (array index, not item)
 * @param count number of elements (array entries)
 */
export function markRange(attr: THREE.BufferAttribute, start: number, count: number): void {
  if (count <= 0) return;
  if (attr.updateRanges.length >= MAX_RANGES) {
    attr.clearUpdateRanges();
    attr.addUpdateRange(0, attr.array.length);
  }
  attr.addUpdateRange(start, count);
  attr.needsUpdate = true;
}
