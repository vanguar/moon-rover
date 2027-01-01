import * as THREE from 'three';

/**
 * Solid space of a static model as a voxel grid (built once from its triangles): what an
 * astronaut cannot walk through and a camera cannot pass - the LM's struts, ladder,
 * footpads and descent stage exactly where the model has them, not hand-placed circles.
 * Surfaces only (a shell model has no inside), which is enough: a body or a camera ray
 * coming from outside meets the shell first.
 */
export class Occupancy {
  private readonly min = new THREE.Vector3();
  private readonly nx: number;
  private readonly ny: number;
  private readonly nz: number;
  private readonly cells: Uint8Array;

  constructor(obj: THREE.Object3D, private readonly cell = 0.1) {
    obj.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(obj);
    box.expandByScalar(cell);
    this.min.copy(box.min);
    const size = box.getSize(new THREE.Vector3());
    this.nx = Math.ceil(size.x / cell);
    this.ny = Math.ceil(size.y / cell);
    this.nz = Math.ceil(size.z / cell);
    this.cells = new Uint8Array(this.nx * this.ny * this.nz);
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), p = new THREE.Vector3();
    obj.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || !mesh.visible || o.userData.passable) return;
      const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
      if (!pos) return;
      const idx = mesh.geometry.index;
      const n = idx ? idx.count : pos.count;
      const mw = mesh.matrixWorld;
      for (let i = 0; i + 2 < n; i += 3) {
        a.fromBufferAttribute(pos, idx ? idx.getX(i) : i).applyMatrix4(mw);
        b.fromBufferAttribute(pos, idx ? idx.getX(i + 1) : i + 1).applyMatrix4(mw);
        c.fromBufferAttribute(pos, idx ? idx.getX(i + 2) : i + 2).applyMatrix4(mw);
        // Sample the triangle densely enough (half a cell) that no voxel it crosses is missed.
        const k = Math.max(1, Math.ceil(Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a)) / (cell * 0.5)));
        for (let u = 0; u <= k; u++) {
          for (let v = 0; u + v <= k; v++) {
            const w = k - u - v;
            p.set(0, 0, 0).addScaledVector(a, u / k).addScaledVector(b, v / k).addScaledVector(c, w / k);
            this.mark(p);
          }
        }
      }
    });
  }

  private index(x: number, y: number, z: number): number {
    const i = Math.floor((x - this.min.x) / this.cell), j = Math.floor((y - this.min.y) / this.cell), k = Math.floor((z - this.min.z) / this.cell);
    if (i < 0 || j < 0 || k < 0 || i >= this.nx || j >= this.ny || k >= this.nz) return -1;
    return (j * this.nz + k) * this.nx + i;
  }

  private mark(p: THREE.Vector3): void {
    const i = this.index(p.x, p.y, p.z);
    if (i >= 0) this.cells[i] = 1;
  }

  /** Is the point inside a solid voxel? */
  at(x: number, y: number, z: number): boolean {
    const i = this.index(x, y, z);
    return i >= 0 && this.cells[i] === 1;
  }

  /** Does a vertical column of radius r from y0 to y1 at (x, z) touch the model? */
  column(x: number, z: number, r: number, y0: number, y1: number): boolean {
    const m = this.min, cs = this.cell;
    if (x + r < m.x || z + r < m.z || x - r > m.x + this.nx * cs || z - r > m.z + this.nz * cs) return false;
    const i0 = Math.max(0, Math.floor((x - r - m.x) / cs)), i1 = Math.min(this.nx - 1, Math.floor((x + r - m.x) / cs));
    const k0 = Math.max(0, Math.floor((z - r - m.z) / cs)), k1 = Math.min(this.nz - 1, Math.floor((z + r - m.z) / cs));
    const j0 = Math.max(0, Math.floor((y0 - m.y) / cs)), j1 = Math.min(this.ny - 1, Math.floor((y1 - m.y) / cs));
    for (let k = k0; k <= k1; k++) {
      for (let i = i0; i <= i1; i++) {
        // Voxel centre within r of the axis.
        const dx = m.x + (i + 0.5) * cs - x, dz = m.z + (k + 0.5) * cs - z;
        if (dx * dx + dz * dz > (r + cs * 0.5) * (r + cs * 0.5)) continue;
        for (let j = j0; j <= j1; j++) if (this.cells[(j * this.nz + k) * this.nx + i]) return true;
      }
    }
    return false;
  }

  /**
   * Distance from `from` toward `to` before the segment meets the model, or the full
   * length if it does not (marched in steps of half a cell).
   */
  clearLength(from: THREE.Vector3, to: THREE.Vector3): number {
    const len = from.distanceTo(to);
    const steps = Math.ceil(len / (this.cell * 0.5));
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      if (this.at(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t, from.z + (to.z - from.z) * t)) return len * (s - 1) / steps;
    }
    return len;
  }
}
