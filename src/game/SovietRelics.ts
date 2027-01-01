import * as THREE from 'three';
import { Tracks } from '../fx/Tracks';
import type { Physics } from '../physics/Physics';
import type { Rover } from '../rover/Rover';
import { buildLuna21, DECK_Y, RAMP_X, RAMP_Z } from '../rover/models/luna21';
import { buildLunokhodModel, LUNOKHOD_AXLE, LUNOKHOD_R, LUNOKHOD_WHEELS } from '../rover/models/lunokhod';
import { applyWear } from '../rover/models/wear';
import { ROVERS } from '../rover/specs';
import type { TerrainData } from '../terrain/TerrainData';
import { Occupancy } from './Occupancy';
import { RELIC_YAW, relicPath, STAGE_YAW } from './relicPath';

/** Seen from farther than this they are a pixel or two: not drawn. */
const FAR = 900;

/**
 * Luna 21 and Lunokhod 2 as they were left in 1973: the stage with both pairs of ramps down, the
 * ruts from the ramp, the rover turned to the Sun with its lid open and lunar soil on the cells.
 * (A liberty: the real ones stand in Le Monnier crater, 172 km north - docs/REALISM.md.)
 */
export class SovietRelics {
  readonly group = new THREE.Group();
  private ruts: Tracks;
  private occ: Occupancy[] | null = null;
  private solid: THREE.Object3D[];
  private center: THREE.Vector3;

  constructor(terrain: TerrainData, physics: Physics, sun: THREE.Vector3, earth: THREE.Vector3, stageAt: { x: number; z: number }, roverAt: { x: number; z: number }) {
    const H = (x: number, z: number) => terrain.height(x, z), R = physics.R, world = physics.world;
    const dustColor = new THREE.Color(0.2, 0.195, 0.188);
    const wear = (o: THREE.Object3D, dust: number, lowY: number) => {
      o.updateMatrixWorld(true);
      applyWear(o, { dust: { value: dust }, dustColor, metalDust: true, lowY, rootInv: { value: o.matrixWorld.clone().invert() } });
    };

    // ---- The stage, each leg and ramp down to the ground it stands on.
    const { x: sx, z: sz } = stageAt, h0 = H(sx, sz), c = Math.cos(STAGE_YAW), s = Math.sin(STAGE_YAW);
    const out = (x: number, z: number): [number, number] => [sx + x * c + z * s, sz - x * s + z * c];
    const stage = buildLuna21((x, z) => H(...out(x, z)) - h0);
    stage.root.position.set(sx, h0, sz);
    stage.root.rotation.y = STAGE_YAW;
    wear(stage.root, 0.8, 0.5);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), STAGE_YAW), at = (x: number, y: number, z: number) => {
      const [wx, wz] = out(x, z);
      return [wx, h0 + y, wz] as const;
    };
    world.createCollider(R.ColliderDesc.cuboid(1.25, 0.45, 1.25).setTranslation(...at(0, 1.05, 0)).setRotation(q));
    world.createCollider(R.ColliderDesc.cuboid(RAMP_X + 0.2, 0.05, RAMP_Z).setTranslation(...at(0, DECK_Y - 0.05, 0)).setRotation(q));
    for (const p of stage.pads) world.createCollider(R.ColliderDesc.cylinder(0.35, 0.16).setTranslation(...at(p.x, p.y + 0.35, p.z)));
    for (const { a, b } of stage.ramps) {
      const d = b.clone().sub(a), tilt = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), d.clone().normalize()), m = a.clone().lerp(b, 0.5);
      world.createCollider(R.ColliderDesc.cuboid(0.135, 0.025, d.length() / 2).setTranslation(...at(m.x, m.y - 0.02, m.z)).setRotation(q.clone().multiply(tilt)));
    }

    // ---- The rover, its front toward the Sun (a little aside), level with the ground under its wheels.
    const yaw = RELIC_YAW, f = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw)), l = new THREE.Vector3(f.z, 0, -f.x);
    const wheels = LUNOKHOD_WHEELS.map(([x, z]) => {
      const p = new THREE.Vector3(roverAt.x, 0, roverAt.z).addScaledVector(l, x).addScaledVector(f, z);
      return p.setY(H(p.x, p.z));
    });
    const mean = (k: number[]) => k.reduce((t, i) => t.add(wheels[i]), new THREE.Vector3()).divideScalar(k.length);
    const fwd = mean([0, 1, 2, 3]).sub(mean([4, 5, 6, 7])).normalize(), left = mean([0, 2, 4, 6]).sub(mean([1, 3, 5, 7])).normalize(), up = fwd.clone().cross(left).normalize();
    const model = buildLunokhodModel(true), root = model.root;
    // (The wheels have settled some two centimetres into the soil in half a century.)
    root.position.copy(mean([0, 1, 2, 3, 4, 5, 6, 7])).addScaledVector(up, LUNOKHOD_R - LUNOKHOD_AXLE - 0.02);
    root.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(left.clone().cross(fwd).cross(fwd).negate().normalize(), up, fwd));
    // Each wheel on its own arm, down to the ground under it.
    model.wheels.forEach((w, i) => {
      const gap = wheels[i].clone().sub(root.position).dot(up) + LUNOKHOD_R - 0.02;
      w.steer.position.y = THREE.MathUtils.clamp(gap, LUNOKHOD_AXLE - 0.07, LUNOKHOD_AXLE + 0.07);
    });
    // (So that, standing before it, one sees the Sun in the cells.)
    model.lid(1.72);
    const e = earth.clone().applyQuaternion(root.quaternion.clone().invert());
    model.aim(Math.atan2(e.x, e.z), Math.acos(THREE.MathUtils.clamp(e.y, -1, 1)));
    wear(root, 0.85, 0.02);
    world.createCollider(R.ColliderDesc.cuboid(0.9, 0.5, 1.0).setTranslation(root.position.x, root.position.y + 0.2, root.position.z).setRotation(root.quaternion));

    this.group.add(stage.root, root);
    this.solid = [stage.root, root];
    this.center = new THREE.Vector3((sx + roverAt.x) / 2, h0, (sz + roverAt.z) / 2);

    // ---- The ruts: down the ramp facing away, a wide turn round on to the Sun.
    this.ruts = new Tracks(terrain, ROVERS.lunokhod, sun, 2600);
    const path = relicPath(stageAt, roverAt);
    const n = Math.ceil(path.getLength() / 0.05), dir = new THREE.Vector3();
    const ghost = {
      speed: 0.3, wheelRimSpeed: new Array(8).fill(0.3), wheelContact: new Array(8).fill(true), wheelLoad: new Array(8).fill((836 * 1.62) / 8),
      wheelWorld: LUNOKHOD_WHEELS.map(() => new THREE.Vector3()), forwardVector: (o: THREE.Vector3) => o.copy(dir),
    };
    for (let i = 0; i <= n; i++) {
      // (Driven from Earth by eye, in stops and corrections: never quite the curve.)
      const p = path.getPointAt(i / n), w = Math.sin((i / n) * Math.PI), a = i * 0.05;
      path.getTangentAt(i / n, dir);
      const off = w * (0.16 * Math.sin(a * 0.9 + 1) + 0.09 * Math.sin(a * 2.3)), lx = dir.z, lz = -dir.x;
      LUNOKHOD_WHEELS.forEach(([x, z], k) => ghost.wheelWorld[k].set(p.x + lx * (x + off) + dir.x * z, 0, p.z + lz * (x + off) + dir.z * z));
      this.ruts.update(ghost as unknown as Rover, 0.05 / 0.3);
    }
    this.group.add(this.ruts.mesh);
  }

  /** What the crew on foot and the camera cannot pass. */
  get solids(): Occupancy[] {
    return (this.occ ??= this.solid.map((o) => new Occupancy(o, 0.08)));
  }

  /** Near enough to (x, z) to ask about them? */
  near(x: number, z: number, d = 45): boolean {
    return Math.hypot(x - this.center.x, z - this.center.z) < d;
  }

  setAmbient(ratio: number): void {
    this.ruts.setAmbient(ratio);
  }

  update(camera: THREE.Vector3): void {
    for (const o of [...this.solid, this.ruts.mesh]) o.visible = this.near(camera.x, camera.z, FAR);
  }
}
