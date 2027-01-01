import * as THREE from 'three';
import type { TerrainData } from '../terrain/TerrainData';
import type { Solid } from './Hardware';
import type { Parachute } from './Parachute';

/** Something of the landing at a place: built when the player first comes near it. */
interface Relic {
  x: number;
  z: number;
  /** Built from this far (m): farther off it is a pixel or two. */
  range: number;
  build: (m: typeof import('./MarsHardware'), p: typeof import('./Parachute')) => THREE.Object3D;
  state: 'far' | 'building' | 'ready';
}

/**
 * The Mars 2020 landing hardware in the scene. Nothing of it delays the start: the code is
 * a chunk of its own, fetched and run only when the player comes within reach, one object
 * at a time, its shaders compiled in the background and the parachute's cloth
 * worked out in a worker.
 */
export class MarsRelics {
  readonly group = new THREE.Group();
  private relics: Relic[] = [];
  private busy = false;
  private chute: Parachute | null = null;
  private settling: Parachute | null = null;
  onSolid?: (x: number, z: number, r: number, h: number) => void;

  constructor(terrain: TerrainData, private detail: number, private compile: (o: THREE.Object3D) => Promise<unknown>) {
    const s = terrain.meta.sites ?? {}, L = terrain.meta.landing;
    const { backshell: b, chute: c, crane: k } = s;
    const add = (x: number, z: number, range: number, build: Relic['build']) => this.relics.push({ x, z, range, build, state: 'far' });
    if (b && c) {
      add(b.x, b.z, 700, (m) => m.buildBackshell(terrain, b.x, b.z, c));
      // (The heap lies across the line to the backshell, as on PIA25218.)
      add(c.x, c.z, 500, (_m, p) => {
        this.settling = new p.Parachute(terrain, c.x, c.z, Math.atan2(c.z - b.z, c.x - b.x) + Math.PI / 2 - 0.15, b, this.detail);
        return this.settling.group;
      });
    }
    if (k) add(k.x, k.z, 700, (m) => m.buildDescentStage(terrain, k.x, k.z, { x: k.x - L.x, z: k.z - L.z }));
    const tubes = (terrain.meta.hardware ?? []).filter((h) => h.type === 'tube');
    if (tubes.length) add(tubes[0].x, tubes[0].z, 160, (m) => m.buildTubes(terrain, tubes));
  }

  private async build(r: Relic): Promise<void> {
    this.busy = true;
    r.state = 'building';
    try {
      const [m, p] = await Promise.all([import('./MarsHardware'), import('./Parachute')]);
      const o = r.build(m, p), chute = this.settling;
      await this.compile(o);
      await chute?.ready;
      this.group.add(o);
      for (const q of (o.userData.solids ?? []) as Solid[]) this.onSolid?.(r.x + q.x, r.z + q.z, q.r, q.h);
      if (chute) this.chute = chute;
      this.settling = null;
      r.state = 'ready';
    } catch {
      // No connection for the chunk: tried again when the player is near next time.
      r.state = 'far';
      await new Promise((f) => setTimeout(f, 10000));
    }
    this.busy = false;
  }

  update(dt: number, who: THREE.Vector3, camera: THREE.Vector3, windAt: (x: number, z: number) => THREE.Vector3, wheels: { x: number; z: number }[]): void {
    if (!this.busy) {
      const r = this.relics.find((q) => q.state === 'far' && Math.hypot(q.x - who.x, q.z - who.z) < q.range);
      if (r) void this.build(r);
    }
    if (this.chute) this.chute.update(dt, camera, windAt(this.chute.cx, this.chute.cz), wheels);
  }
}
