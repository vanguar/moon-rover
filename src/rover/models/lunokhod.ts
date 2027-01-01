import * as THREE from 'three';
import { addLights, approach, bakeByMaterial, canvasTex, Kit, materials, V, wheelSlot, type RoverAnimState, type RoverModel } from './kit';
import { instruments, LID_R, LID_Y, lidParts, tub } from './lunokhodBody';
import { ribbon, sovietMaterials, turned, type SovietMats } from './soviet';

// Wheelbase 1.70 m, track 1.60 m, wheels 510 x 200 mm.
export const LUNOKHOD_WHEELS: [number, number][] = [
  [0.8, 0.85], [-0.8, 0.85], [0.8, 0.283], [-0.8, 0.283], [0.8, -0.283], [-0.8, -0.283], [0.8, -0.85], [-0.8, -0.85],
];
export const LUNOKHOD_R = 0.255;
export const LUNOKHOD_AXLE = -0.3;

/** A wheel of side `s`: three hoops, steel mesh between, perforated lugs in two staggered rows, wire spokes, the motor in the hub. */
function wheel(S: SovietMats, meshMat: THREE.Material, s: number): THREE.Group {
  const R = LUNOKHOD_R, W = 0.2, RH = R - 0.014, g = new THREE.Group(), k = new Kit(g);
  k.add(new THREE.CylinderGeometry(RH, RH, W, 48, 1, true).rotateZ(Math.PI / 2), meshMat);
  for (const x of [-W / 2, 0, W / 2]) k.add(new THREE.TorusGeometry(RH, x ? 0.0055 : 0.004, 6, 48), S.grey, x, 0, 0).rotation.y = Math.PI / 2;
  for (let i = 0; i < 36; i++) {
    const a = (i / 36) * Math.PI * 2, row = i % 2, x0 = row ? -0.004 : 0.004, x1 = row ? -W / 2 : W / 2;
    const e = V(0, Math.cos(a), Math.sin(a)), along = V(0, -Math.sin(a), Math.cos(a)), p = (x: number, r: number) => V(x, e.y * r, e.z * r);
    k.add(ribbon([p(x0, R - 0.004), p(x1, R - 0.004)], 0.02, () => along, 0.0163), S.lug);
    k.add(ribbon([p(x0, RH + 0.003), p(x1, RH + 0.003)], 0.018, () => e, 2), S.grey);
  }
  for (const [hx, rx] of [[s * 0.045, s * W * 0.5], [-s * 0.05, -s * W * 0.5]])
    for (let i = 0; i < 16; i++) {
      // Laced in crossing pairs.
      const a = (Math.floor(i / 2) / 8) * Math.PI * 2, c = i % 2 ? 1 : -1, b = a + c * 0.16, h = a - c * 0.95;
      const p = V(hx, Math.cos(h) * 0.055, Math.sin(h) * 0.055), q = V(rx, Math.cos(b) * RH, Math.sin(b) * RH);
      k.tube(p, q, 0.0021, S.bright, g, 4);
    }
  turned(k, V(-s * 0.13, 0, 0), V(s, 0, 0), [[0, 0], [0.05, 0], [0.05, 0.06], [0.064, 0.064], [0.064, 0.1], [0.056, 0.104], [0.056, 0.16], [0.075, 0.165], [0.075, 0.18], [0.058, 0.184], [0.058, 0.2], [0.072, 0.204], [0.072, 0.222], [0.062, 0.226], [0.062, 0.242], [0.052, 0.246], [0.052, 0.262], [0.04, 0.266], [0.04, 0.28], [0.014, 0.28], [0.014, 0.27], [0, 0.27]], S.enamel, g, 20);
  bakeByMaterial(g, new Set());
  return g;
}

/**
 * The Lunokhods, after the museum twins (Kaluga, Moscow, Le Bourget): a pressurised magnesium
 * tub 2.15 m across the top, flaring out to a ribbed rim; the radiator on top and the lid with
 * solar cells inside; an eight-wheel chassis; in front the television cameras, the French laser
 * reflector, the drum of the narrow-beam antenna and the striped cone of the wide-beam one;
 * behind, the polonium heater in its polished dish and the free-rolling ninth wheel, which
 * measured the way gone. `two`: Lunokhod 2 of 1973, with the third camera raised for the driver,
 * the red letters and the photometer.
 */
export function buildLunokhodModel(two = false): RoverModel & { lid(angle: number): void; aim(yaw: number, tilt: number): void } {
  const root = new THREE.Group();
  const k = new Kit(root);
  const S = sovietMaterials(), E = S.enamel;
  if (!two) {
    // The first one was greyer: aluminised cloth under thin enamel.
    E.color.set(0xb9b9b4);
    E.metalness = 0.35;
    E.roughness = 0.38;
  }
  tub(k, S, LUNOKHOD_WHEELS, LUNOKHOD_AXLE);
  const hinge = k.group(0, LID_Y, -LID_R), lid = k.group(0, 0, LID_R, hinge);
  lidParts(k, S, lid, hinge);
  const { antBase, antYaw, antTilt } = instruments(k, S, two);

  // The ninth wheel, trailing on its arm.
  const ninthArm = k.group(-0.38, -0.08, -0.8);
  for (const x of [-0.05, 0.05]) k.tube(V(x, 0, 0), V(x, -0.33, -0.42), 0.012, S.alu, ninthArm);
  const ninth = k.group(0, -0.33, -0.42, ninthArm);
  for (const x of [-0.022, 0.022]) k.add(new THREE.TorusGeometry(0.135, 0.005, 5, 28), S.steel, x, 0, 0, ninth).rotation.y = Math.PI / 2;
  for (let i = 0; i < 16; i++) {
    const turn = new THREE.Matrix4().makeRotationX((i / 16) * Math.PI * 2);
    k.add(new THREE.BoxGeometry(0.05, 0.02, 0.004).translate(0, 0.139, 0).applyMatrix4(turn), S.steel, 0, 0, 0, ninth);
    if (i < 8 && i % 2 === 0) k.add(new THREE.CylinderGeometry(0.004, 0.004, 0.27, 5).applyMatrix4(turn), S.alu, 0, 0, 0, ninth);
  }
  turned(k, V(-0.06, 0, 0), V(1, 0, 0), [[0, 0], [0.022, 0], [0.022, 0.12], [0, 0.12]], E, ninth, 12);

  const meshTex = canvasTex(64, 64, (g) => {
    g.fillStyle = '#000';
    g.fillRect(0, 0, 64, 64);
    g.fillStyle = '#fff';
    for (let i = 0; i < 8; i++) {
      g.fillRect(i * 8, 0, 3, 64);
      g.fillRect(0, i * 8, 64, 3);
    }
  });
  meshTex.wrapS = meshTex.wrapT = THREE.RepeatWrapping;
  meshTex.repeat.set(40, 5);
  const meshMat = new THREE.MeshStandardMaterial({ color: 0x6f6f6c, metalness: 0.75, roughness: 0.5, alphaMap: meshTex, alphaTest: 0.5, side: THREE.DoubleSide });
  const left = wheel(S, meshMat, 1), right = wheel(S, meshMat, -1);
  const wheels = LUNOKHOD_WHEELS.map(([x, z], i) => {
    const wv = wheelSlot(root, x, LUNOKHOD_AXLE, z);
    for (const c of (x > 0 ? left : right).children) wv.spin.add(c.clone());
    wv.spin.rotation.x = i * 1.7;
    return wv;
  });

  const lights = addLights(k, root, materials(), [[0.42, -0.02, 0.82], [-0.42, -0.02, 0.82]], 110);

  bakeByMaterial(lid, new Set());
  bakeByMaterial(antTilt, new Set());
  bakeByMaterial(antYaw, new Set<THREE.Object3D>([antTilt]));
  bakeByMaterial(ninth, new Set());
  bakeByMaterial(ninthArm, new Set<THREE.Object3D>([ninth]));
  bakeByMaterial(root, new Set<THREE.Object3D>([hinge, antBase, ninthArm, ...wheels.map((w) => w.steer)]));

  // Driver's view: the forward television cameras, ~0.95 m above the ground.
  const cockpitAnchor = new THREE.Object3D();
  cockpitAnchor.position.set(0, 0.4, 1.3);
  root.add(cockpitAnchor);

  let lidA = 0;
  let roll = 0;
  return {
    root,
    wheels,
    cockpitAnchor,
    lights: lights.lights,
    setHeadlights: lights.set,
    setSteering() {},
    lid(angle: number) {
      hinge.rotation.x = -angle;
    },
    aim(yaw: number, tilt: number) {
      antYaw.rotation.y = yaw;
      antTilt.rotation.x = tilt;
    },
    animate(st: RoverAnimState) {
      // Lid: half closed for travel at speed, open to charge when stopped; always moving in the preview.
      const open = st.preview ? (Math.sin(st.time * 0.35) > -0.6 ? 1 : 0) : Math.abs(st.speed) < 0.4 ? 1 : 0.55;
      lidA = approach(lidA, open * 1.85, 0.9, st.dt);
      hinge.rotation.x = -lidA;
      // Antenna tracks Earth: slow corrections relative to the body.
      antYaw.rotation.y = approach(antYaw.rotation.y, 0.6 + Math.sin(st.time * 0.08) * 0.3, 0.5, st.dt);
      antTilt.rotation.x = approach(antTilt.rotation.x, 0.45 + Math.sin(st.time * 0.11) * 0.1, 0.5, st.dt);
      roll += (st.speed / 0.139) * st.dt;
      ninth.rotation.x = roll;
    },
  };
}
