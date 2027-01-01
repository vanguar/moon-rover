import type { WorldId } from '../world';
import { buildLrvModel, LRV_WHEELS } from './model';
import type { RoverModel } from './models/kit';
import { buildLunokhodModel, LUNOKHOD_AXLE, LUNOKHOD_R, LUNOKHOD_WHEELS } from './models/lunokhod';
import { buildMslModel, MSL_AXLE, MSL_WHEELS } from './models/msl';
import { buildIngenuityModel, buildPerseveranceGlb, PERSE_GLB_AXLE, PERSE_GLB_LINKAGE, PERSE_GLB_WHEELS } from './models/nasa';
import { buildSojournerModel, SOJOURNER_AXLE, SOJOURNER_R, SOJOURNER_WHEELS } from './models/sojourner';
import { buildYutuModel, YUTU_AXLE, YUTU_R, YUTU_WHEELS } from './models/yutu';
import { buildZhurongModel, ZHURONG_AXLE, ZHURONG_R, ZHURONG_WHEELS } from './models/zhurong';

export type RoverId = 'lrv' | 'lunokhod' | 'yutu2' | 'sojourner' | 'curiosity' | 'perseverance' | 'zhurong' | 'ingenuity';

/** Part of a photo that is animated on the selection card (coordinates in 0..1 of the cropped photo). */
export type PhotoPart =
  /**
   * A wire wheel seen at an angle, in pixels of the 960x600 photo, from which its spokes and
   * lugs are taken out: they are drawn, turning. `rim` and `far`: the outer and the other ring,
   * an ellipse as centre, half width, half height and how far right of the centre its top is.
   * `hub`: what stands before the spokes. `dark`: spokes against the light.
   */
  | { kind: 'wheel'; rim: Ring; far: Ring; hub: [number, number][][]; speed: number; dark?: boolean }
  /** Rigid part rotating about a pivot inside a polygon (antenna, mast, lid). */
  | { kind: 'sway'; poly: [number, number][]; px: number; py: number; amp: number; period: number }
  /** Specular glint sweeping across a polygon (solar panels, foil). */
  | { kind: 'glint'; poly: [number, number][]; period: number };

export type Ring = [number, number, number, number, number];

export interface RoverSpec {
  id: RoverId;
  world: WorldId;
  country: 'usa' | 'ussr' | 'china';
  year: number;
  /** Wheel centres (x left, z forward) in the chassis frame. */
  wheels: [number, number][];
  wheelRadius: number;
  wheelWidth: number;
  axleY: number;
  travel: number;
  /**
   * Rocker-bogie suspension (every Mars rover): on each side a rocker turns on the body and
   * carries the front wheel and, at its rear end, the bogie with the middle and rear wheels.
   * A differential lets the two rockers turn only against each other, so the body pitches by
   * the mean of the two. No springs; `travel` is then the give of the wheels' flexing spokes.
   * Pivots as [x, y, z] of the left side, chassis frame. Wheel order: front, middle, rear, left first.
   */
  bogie?: { rocker: [number, number, number]; bogie: [number, number, number] };
  /** Fully loaded mass, kg. */
  mass: number;
  /** Chassis collider half-extents and offset (body box). */
  body: { half: [number, number, number]; offset: [number, number, number]; inertia?: [number, number, number] };
  /** Massless upper volume the rover rests on when it is upside down. */
  top: { half: [number, number, number]; offset: [number, number, number] };
  /** Steering angle factor per wheel (front +1, rear −1, fixed 0). */
  steer: number[];
  maxSteer: number;
  /** Skid steering (Lunokhod): no steerable wheels, left/right sides driven differentially. */
  skid?: boolean;
  /** Game top speed, m/s (real rovers are far slower — see `real.speedKmh`). */
  maxSpeed: number;
  batteryWh: number;
  idleW: number;
  solarW: number;
  lightsW: number;
  /** Wheels that leave visible ruts. */
  trackWheels: number[];
  tread: 'chevron' | 'grouser' | 'cleat';
  /** Crew on board (LRV) or a remote-driven robot seen through its cameras. */
  crew: boolean;
  /** Not a rover: the Ingenuity helicopter (flies from its pad next to Perseverance). */
  heli?: boolean;
  build(): RoverModel;
  photo: { file: string; credit: string; license: string; url: string; parts: PhotoPart[] };
  /** Real-mission facts; distance only for completed missions (active rovers keep driving). */
  real: { massKg: number; lengthM: number; speedKmh: number; wheels: number; power: string; distanceKm?: number; distanceBySite?: Record<string, number> };
}

const fill = (n: number, v: number) => new Array(n).fill(v);

/** Pivots of a model drawn by RockerBogie (kit.ts): the bogie turns `rise` above the middle of its two axles. */
function linkage(wheels: [number, number][], axle: number, rocker: [number, number, number], rise: number): RoverSpec['bogie'] {
  return { rocker, bogie: [rocker[0], axle + rise, (wheels[2][1] + wheels[4][1]) / 2] };
}

export const ROVERS: Record<RoverId, RoverSpec> = {
  lrv: {
    id: 'lrv', world: 'moon', country: 'usa', year: 1971,
    wheels: LRV_WHEELS,
    wheelRadius: 0.41, wheelWidth: 0.23, axleY: -0.35, travel: 0.15, mass: 620,
    body: { half: [0.7, 0.2, 1.6], offset: [0, 0, 0], inertia: [560, 740, 230] },
    top: { half: [0.85, 0.45, 0.75], offset: [0, 0.62, -0.2] },
    steer: [1, 1, -1, -1], maxSteer: 0.45, maxSpeed: 5.0,
    batteryWh: 1500, idleW: 60, solarW: 600, lightsW: 60,
    trackWheels: [0, 1, 2, 3], tread: 'chevron', crew: true, build: buildLrvModel,
    photo: {
      file: 'lrv.jpg', credit: 'NASA / David R. Scott (AS15-88-11866)', license: 'Public domain',
      url: 'https://commons.wikimedia.org/wiki/File:Apollo_15_flag,_rover,_LM,_Irwin.jpg', parts: [
        { kind: 'sway', poly: [[0.63, 0], [1, 0], [1, 0.3], [0.63, 0.18]], px: 0.8, py: 0.24, amp: 0.05, period: 7 },
        { kind: 'sway', poly: [[0.5, 0.47], [0.64, 0.47], [0.64, 0.64], [0.5, 0.64]], px: 0.58, py: 0.62, amp: 0.07, period: 5 },
        { kind: 'glint', poly: [[0.48, 0.5], [0.87, 0.5], [0.87, 0.72], [0.48, 0.72]], period: 6 },
      ],
    },
    // Each mission had its own LRV: Apollo 15 drove 27.8 km, Apollo 17 35.7 km (NASA mission reports).
    real: { massKg: 210, lengthM: 3.1, speedKmh: 18, wheels: 4, power: '2 × 36 V Ag-Zn', distanceKm: 27.8, distanceBySite: { apollo17: 35.7 } },
  },
  lunokhod: {
    id: 'lunokhod', world: 'moon', country: 'ussr', year: 1970,
    wheels: LUNOKHOD_WHEELS, wheelRadius: LUNOKHOD_R, wheelWidth: 0.2, axleY: LUNOKHOD_AXLE, travel: 0.1, mass: 756,
    body: { half: [0.8, 0.38, 0.9], offset: [0, 0.3, 0] },
    top: { half: [0.6, 0.3, 0.7], offset: [0, 0.85, 0] },
    steer: fill(8, 0), maxSteer: 0, skid: true, maxSpeed: 2.8,
    batteryWh: 2400, idleW: 140, solarW: 1000, lightsW: 50,
    trackWheels: [0, 1, 6, 7], tread: 'grouser', crew: false, build: () => buildLunokhodModel(),
    photo: {
      file: 'lunokhod-wheels.jpg', credit: 'Armael (Wikimedia Commons), Lunokhod-1 at the Musée de l\'Air et de l\'Espace', license: 'CC0',
      url: 'https://commons.wikimedia.org/wiki/File:Lunokhod_1_moon_rover_(MMA_2011)_(2).JPG', parts: [
        { kind: 'wheel', rim: [125.3, 350.4, 45.3, 58.5, 13], far: [122, 350.5, 72, 70.5, 6], hub: [[[94.5, 347.5], [96.2, 336.2], [105, 328.8], [120, 328.8], [135, 336.2], [145, 340], [150, 333.8], [157.5, 343.8], [162.5, 352.5], [168.8, 365], [165, 370], [156.2, 370], [150, 375], [137.5, 379.5], [127.5, 375], [122.5, 367.5], [115, 366.2], [102.5, 360]], [[157.5, 352.5], [215, 340], [215, 356.2], [167.5, 363.8]], [[147.5, 333], [215, 320], [215, 326.2], [150, 337]]], speed: 0.9, dark: true },
        { kind: 'wheel', rim: [827.3, 317.5, 29.7, 65.5, 4], far: [790.3, 314.5, 28.8, 63.5, 3.9], hub: [[[808, 317.5], [809.5, 305], [816.2, 300.5], [823.8, 302.5], [831.2, 300], [840, 305], [850, 310], [854, 317.5], [852.5, 326.2], [846.2, 328.8], [836.2, 334.5], [827.5, 336.2], [822.5, 332.5], [813.8, 334.5], [808.8, 327.5]]], speed: 0.9 },
        { kind: 'wheel', rim: [747.5, 360.6, 35, 73, 7], far: [716.5, 356.6, 33.9, 70.8, 6.8], hub: [[[725.5, 360], [728, 346.2], [736.2, 340], [743.8, 343], [752.5, 341.2], [762.5, 347.5], [775, 353.8], [778.8, 363.8], [776.2, 373.8], [767.5, 375.8], [757.5, 381.2], [747.5, 381.2], [742.5, 377.5], [732.5, 379.5], [727, 372.5]]], speed: 0.9 },
        { kind: 'wheel', rim: [640.6, 418, 47.7, 82, 15], far: [607.6, 411, 46.3, 79.5, 14.5], hub: [[[616.2, 415], [620, 402.5], [627.5, 393.8], [636.2, 393.8], [641.2, 400], [648.8, 397], [657.5, 402.5], [670, 413.8], [675, 423.8], [672.5, 433.8], [665, 437.5], [655, 438.8], [642.5, 443], [636.2, 438.8], [625, 438.8], [617.5, 430]]], speed: 0.9 },
        { kind: 'wheel', rim: [498, 495.5, 65, 96, 17], far: [444, 485.5, 63, 93.1, 16.5], hub: [[[467.5, 500], [470, 480], [480, 467.5], [488.8, 464.5], [498.8, 470], [507.5, 469.5], [517.5, 475], [532.5, 490], [536.5, 500], [533.8, 515], [522.5, 519.5], [512.5, 520], [500, 523], [490, 518], [485, 517.5], [473.8, 511.2]]], speed: 0.9 },
        { kind: 'sway', poly: [[0.7, 0.15], [0.98, 0.15], [0.98, 0.36], [0.7, 0.3]], px: 0.72, py: 0.22, amp: 0.05, period: 6 },
        { kind: 'glint', poly: [[0.25, 0.08], [0.5, 0.03], [0.84, 0.09], [0.7, 0.17], [0.3, 0.17]], period: 5 },
      ],
    },
    real: { massKg: 756, lengthM: 4.42, speedKmh: 2, wheels: 8, power: 'Solar + Po-210 heater', distanceKm: 10.5 },
  },
  yutu2: {
    id: 'yutu2', world: 'moon', country: 'china', year: 2019,
    wheels: YUTU_WHEELS, wheelRadius: YUTU_R, wheelWidth: 0.15, axleY: YUTU_AXLE, travel: 0.06, mass: 140,
    body: { half: [0.38, 0.21, 0.48], offset: [0, 0.21, 0] },
    top: { half: [0.3, 0.2, 0.3], offset: [0, 0.6, 0.2] },
    steer: [1, 1, 0, 0, -1, -1], maxSteer: 0.6, maxSpeed: 1.4,
    batteryWh: 600, idleW: 40, solarW: 220, lightsW: 25,
    trackWheels: [0, 1, 4, 5], tread: 'grouser', crew: false, build: buildYutuModel,
    photo: {
      file: 'yutu2.jpg', credit: 'CNSA / CLEP (via IAU)', license: 'CC BY 4.0',
      url: 'https://commons.wikimedia.org/wiki/File:Yutu-2_leaving_Chang_e-4-iau1901a.jpg', parts: [
        { kind: 'sway', poly: [[0.52, 0.18], [0.64, 0.18], [0.64, 0.48], [0.52, 0.48]], px: 0.6, py: 0.47, amp: 0.06, period: 6 },
        { kind: 'glint', poly: [[0.32, 0.47], [0.62, 0.46], [0.69, 0.6], [0.34, 0.63]], period: 4.5 },
      ],
    },
    real: { massKg: 135, lengthM: 1.5, speedKmh: 0.2, wheels: 6, power: 'Solar + RHU' },
  },
  sojourner: {
    id: 'sojourner', world: 'mars', country: 'usa', year: 1997,
    wheels: SOJOURNER_WHEELS, wheelRadius: SOJOURNER_R, wheelWidth: 0.079, axleY: SOJOURNER_AXLE, travel: 0.008, mass: 11.5,
    bogie: linkage(SOJOURNER_WHEELS, SOJOURNER_AXLE, [0.155, 0.03, 0.06], 0.07),
    body: { half: [0.15, 0.06, 0.22], offset: [0, 0.06, 0] },
    top: { half: [0.2, 0.03, 0.28], offset: [0, 0.14, 0] },
    steer: [1, 1, 0, 0, -1, -1], maxSteer: 0.6, maxSpeed: 0.8,
    batteryWh: 150, idleW: 4, solarW: 16, lightsW: 2,
    trackWheels: [0, 1, 4, 5], tread: 'cleat', crew: false, build: buildSojournerModel,
    photo: {
      file: 'sojourner.jpg', credit: 'NASA / JPL', license: 'Public domain',
      url: 'https://commons.wikimedia.org/wiki/File:Sojourner_on_Mars_PIA01122.jpg', parts: [
        { kind: 'sway', poly: [[0.48, 0], [0.55, 0], [0.57, 0.42], [0.5, 0.42]], px: 0.535, py: 0.4, amp: 0.04, period: 3.5 },
        { kind: 'glint', poly: [[0.18, 0.48], [0.41, 0.27], [0.78, 0.45], [0.47, 0.61]], period: 4 },
      ],
    },
    real: { massKg: 11.5, lengthM: 0.65, speedKmh: 0.036, wheels: 6, power: 'Solar 16 W', distanceKm: 0.1 },
  },
  curiosity: {
    id: 'curiosity', world: 'mars', country: 'usa', year: 2012,
    wheels: MSL_WHEELS, wheelRadius: 0.25, wheelWidth: 0.4, axleY: MSL_AXLE, travel: 0.03, mass: 899,
    bogie: linkage(MSL_WHEELS, MSL_AXLE, [0.66, 0.2, 0.3], 0.46),
    body: { half: [0.56, 0.26, 0.93], offset: [0, 0.26, 0] },
    top: { half: [0.4, 0.4, 0.3], offset: [0, 0.9, 0.6] },
    steer: [1, 1, 0, 0, -1, -1], maxSteer: 0.55, maxSpeed: 2.2,
    batteryWh: 2600, idleW: 180, solarW: 110, lightsW: 40,
    trackWheels: [0, 1, 4, 5], tread: 'chevron', crew: false, build: () => buildMslModel('curiosity'),
    photo: {
      file: 'curiosity.jpg', credit: 'NASA / JPL-Caltech / MSSS (Mont Mercou, sol 3070)', license: 'Public domain',
      url: 'https://commons.wikimedia.org/wiki/File:Curiosity_rover_selfie_at_Mont_Mercou_Sol_3070_(53677088587).jpg', parts: [
        { kind: 'sway', poly: [[0.3, 0.06], [0.49, 0.06], [0.49, 0.29], [0.3, 0.29]], px: 0.39, py: 0.5, amp: 0.035, period: 8 },
        { kind: 'glint', poly: [[0.5, 0.3], [0.7, 0.33], [0.68, 0.5], [0.48, 0.45]], period: 6 },
      ],
    },
    real: { massKg: 899, lengthM: 3.0, speedKmh: 0.14, wheels: 6, power: 'MMRTG 110 W' },
  },
  perseverance: {
    id: 'perseverance', world: 'mars', country: 'usa', year: 2021,
    // Geometry of the official NASA model (wheel centres measured on it).
    wheels: PERSE_GLB_WHEELS, wheelRadius: 0.2625, wheelWidth: 0.4, axleY: PERSE_GLB_AXLE, travel: 0.03, mass: 1025,
    bogie: PERSE_GLB_LINKAGE,
    body: { half: [0.56, 0.26, 0.93], offset: [0, 0.26, 0] },
    top: { half: [0.4, 0.4, 0.3], offset: [0, 0.9, 0.6] },
    steer: [1, 1, 0, 0, -1, -1], maxSteer: 0.55, maxSpeed: 2.2,
    batteryWh: 2600, idleW: 180, solarW: 110, lightsW: 40,
    trackWheels: [0, 1, 4, 5], tread: 'grouser', crew: false, build: () => buildPerseveranceGlb() ?? buildMslModel('perseverance'),
    photo: {
      file: 'perseverance.jpg', credit: 'NASA / JPL-Caltech / MSSS', license: 'Public domain',
      url: 'https://commons.wikimedia.org/wiki/File:Perseverance_Stuns_in_New_Selfie.png', parts: [
        { kind: 'glint', poly: [[0.44, 0.05], [0.68, 0.02], [0.69, 0.2], [0.45, 0.26]], period: 6 },
      ],
    },
    real: { massKg: 1025, lengthM: 3.0, speedKmh: 0.152, wheels: 6, power: 'MMRTG 110 W' },
  },
  zhurong: {
    id: 'zhurong', world: 'mars', country: 'china', year: 2021,
    wheels: ZHURONG_WHEELS, wheelRadius: ZHURONG_R, wheelWidth: 0.2, axleY: ZHURONG_AXLE, travel: 0.02, mass: 240,
    bogie: linkage(ZHURONG_WHEELS, ZHURONG_AXLE, [0.6, 0.1, 0.15], 0.28),
    body: { half: [0.48, 0.21, 0.63], offset: [0, 0.21, 0] },
    top: { half: [0.3, 0.3, 0.3], offset: [0, 0.8, 0.4] },
    steer: [1, 1, 0, 0, -1, -1], maxSteer: 0.55, maxSpeed: 1.7,
    batteryWh: 1000, idleW: 60, solarW: 240, lightsW: 30,
    trackWheels: [0, 1, 4, 5], tread: 'chevron', crew: false, build: buildZhurongModel,
    photo: {
      file: 'zhurong.jpg', credit: 'CNSA (via China News Service)', license: 'CC BY 4.0',
      url: 'https://commons.wikimedia.org/wiki/File:Zhurong-with-lander-selfie-flat.jpg', parts: [
        { kind: 'sway', poly: [[0.08, 0.53], [0.39, 0.53], [0.39, 0.7], [0.1, 0.7]], px: 0.39, py: 0.6, amp: 0.035, period: 4 },
        { kind: 'sway', poly: [[0.61, 0.53], [0.99, 0.53], [0.99, 0.7], [0.61, 0.7]], px: 0.61, py: 0.6, amp: -0.035, period: 4 },
        { kind: 'sway', poly: [[0.4, 0.04], [0.6, 0.04], [0.6, 0.2], [0.4, 0.2]], px: 0.5, py: 0.33, amp: 0.05, period: 7 },
        { kind: 'glint', poly: [[0.1, 0.55], [0.39, 0.55], [0.39, 0.68], [0.12, 0.68]], period: 5 },
      ],
    },
    real: { massKg: 240, lengthM: 2.6, speedKmh: 0.2, wheels: 6, power: 'Solar', distanceKm: 1.9 },
  },
  ingenuity: {
    id: 'ingenuity', world: 'mars', country: 'usa', year: 2021, heli: true,
    wheels: [], wheelRadius: 0, wheelWidth: 0, axleY: 0, travel: 0, mass: 1.8,
    body: { half: [0.1, 0.1, 0.1], offset: [0, 0.2, 0] },
    top: { half: [0.1, 0.1, 0.1], offset: [0, 0.4, 0] },
    steer: [], maxSteer: 0, maxSpeed: 10,
    batteryWh: 38, idleW: 0, solarW: 0, lightsW: 0,
    trackWheels: [], tread: 'cleat', crew: false, build: buildIngenuityModel,
    photo: {
      file: 'ingenuity.jpg', credit: 'NASA / JPL-Caltech / ASU / MSSS (Mastcam-Z)', license: 'Public domain',
      url: 'https://commons.wikimedia.org/wiki/File:Mastcam-Z_Gives_Ingenuity_a_Close-up.jpg', parts: [
        { kind: 'glint', poly: [[0.43, 0.1], [0.57, 0.1], [0.57, 0.28], [0.43, 0.28]], period: 5 },
        { kind: 'sway', poly: [[0.44, 0.28], [0.56, 0.28], [0.56, 0.64], [0.44, 0.64]], px: 0.5, py: 0.45, amp: 0.02, period: 6 },
      ],
    },
    real: { massKg: 1.8, lengthM: 1.2, speedKmh: 36, wheels: 0, power: 'Li-ion 38 Wh + solar', distanceKm: 17 },
  },
};

export const ROVER_ORDER: RoverId[] = ['lrv', 'lunokhod', 'yutu2', 'perseverance', 'ingenuity', 'curiosity', 'zhurong', 'sojourner'];

export function roversFor(world: WorldId): RoverSpec[] {
  return ROVER_ORDER.map((id) => ROVERS[id]).filter((r) => r.world === world);
}
