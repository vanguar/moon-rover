import { len, noise2, smooth } from '../venus/noise';

/**
 * A shore of Ligeia Mare, the second largest sea of Titan, near its north pole. Real (radar of Cassini): a sea of nearly pure liquid
 * methane, some 160 m deep in the middle and all but still; rivers that come down through gorges 240 to 570 m deep with
 * walls steeper than 40 degrees, drowned to the level of the sea (Vid Flumina). Invented: this very bay, its shoals and bars, the cobbles,
 * the islets, and that the gorge is a few times smaller here. Metres; x east, z south, out to the sea; its level is 0.
 */
const TAU = 2 * Math.PI;
/** Where the shore runs: z of the water's edge, more or less. */
export const coast = (x: number): number => 26 + 74 * (noise2(x / 190, 1.5, 401) - 0.5) + 30 * (noise2(x / 61, 7.5, 402) - 0.5) + 9 * (noise2(x / 19, 3.5, 403) - 0.5)
  + 900 * (noise2(x / 1300 + 4.4, 9.5, 404) - 0.5) * smooth(230, 1100, Math.abs(x));
/** Middle of the gorge. */
export const gorgeX = (z: number): number => -98 + 24 * Math.sin(z / 58) + 11 * Math.sin(z / 24 + 1) + 260 * Math.sin((z + 250) / 620) * smooth(-240, -700, z);
/** Half the width of the liquid in it. */
export const gorgeW = (z: number): number => 13 + 5 * (noise2(z / 30, 2.5, 405) - 0.5) + 15 * smooth(-50, 40, z) + 42 * smooth(-260, -900, z);
/** The bluff over the bay. */
export const BLUFF = { x: 78, z: -150, h: 30, r: 70 };
const ISLETS = [[96, 128, 24, 7.5], [128, 150, 15, 4.5], [-30, 190, 19, 6], [520, 760, 90, 24], [-760, 980, 130, 34], [1500, 1700, 260, 60]];

interface Spot { h: number; bed: number; dune: number; ice: number }

/** small(x, z): relief of a few metres across and less, as on the plain. */
export function shore(x: number, z: number, fine: boolean, small: number, o: Spot): Spot {
  const s = coast(x) - z, far = smooth(260, 900, len(x, z));
  // The beach: a few hundredths of slope, then old shorelines, then the upland that the rains have cut.
  let h = s > 0 ? 0.042 * Math.min(s, 46) + 0.016 * Math.max(0, s - 46) * (1 - smooth(900, 2400, s)) : 0.026 * Math.max(s, -24) + 0.055 * Math.min(0, s + 24);
  h = Math.max(h, -26 - 12 * noise2(x / 400, z / 400, 406));
  const rise = s + 70 * (noise2(x / 86, z / 86, 407) - 0.5) + 26 * (noise2(x / 33, z / 33, 408) - 0.5);
  let up = smooth(66, 250, rise) * (34 + 26 * noise2(x / 230, z / 230, 409));
  const b = len(x - BLUFF.x, z - BLUFF.z) / BLUFF.r;
  if (b < 1.3) up = up * smooth(0.15, 1.3, b) + (1 - smooth(0.1, 1.27, b)) * BLUFF.h * (1 + 0.4 * (noise2(x / 27, z / 27, 410) - 0.5) * smooth(0.05, 0.4, b));
  h += up;
  let ice = smooth(1.2, 9, up), bed = 0;
  // Ridges of cobbles along the older, higher shores: each storm of a season left one, broken and uneven.
  if (s > -6 && s < 90) {
    const r = s + 7 * (noise2(x / 31, z / 47, 411) - 0.5) + 3 * (noise2(x / 9, z / 13, 412) - 0.5), ridge = (0.5 + 0.5 * Math.cos((r / 12.5) * TAU)) ** 3, kept = smooth(0.34, 0.62, noise2(x / 24, z / 17, 413)) * smooth(1.5, 5, s) * (1 - smooth(44, 78, s));
    h += 0.30 * ridge * kept;
    bed = Math.max(ridge * kept, 0.8 * smooth(0.50, 0.70, noise2(x / 13, z / 7, 414)) * smooth(-6, -1, s) * (1 - smooth(2, 7, s)));
  }
  for (const [cx, cz, r, top] of ISLETS) {
    const d = len(x - cx + 0.5 * r * (noise2(x / r, z / r, 415) - 0.5), z - cz + 0.5 * r * (noise2(x / r, z / r, 416) - 0.5)) / r;
    if (d > 1.9) continue;
    const k = (1 - smooth(0, 1.9, d)) ** 1.5;
    const crag = noise2(x / (0.34 * r), z / (0.34 * r), 426) - 0.5, rib = Math.abs(noise2(x / (0.21 * r) + 9, z / (0.17 * r), 427) - 0.5);
    h += (top * (0.62 + 0.5 * smooth(0.5, 1, k) + 0.75 * crag - 0.5 * rib) - h) * smooth(0.02, 0.60, k + 0.22 * crag * smooth(0.02, 0.2, k));
    ice = Math.max(ice, smooth(0.16, 0.42, k));
    bed = Math.max(bed, smooth(0.04, 0.14, k) * (1 - smooth(0.3, 0.5, k)) * 0.7);
  }
  if (fine) h += small * (s > 0 ? 0.75 : 0.55);
  else h += small * 0.35 * far;
  // The gorge: liquid at the level of the sea far inland between steep walls; at its mouth a drowned valley.
  const w = gorgeW(z), inland = smooth(30, -70, z), ragged = 7 * (noise2(x / 17, z / 17, 417) - 0.5) + 2.4 * (noise2(x / 5, z / 5, 418) - 0.5), d = Math.abs(x - gorgeX(z)) + ragged * (0.4 + 0.6 * inland), steep = 0.16 + 0.95 * inland + 0.30 * inland * (noise2(z / 27, 5.5 + Math.sign(x - gorgeX(z)), 419) - 0.5);
  if (s > -60) {
    // (Ledges where harder beds stand out.)
    const over = d - w, wall = over < 0 ? Math.max(-7, over * 0.5) : over * steep + inland * 1.6 * (noise2(over / 6.5, z / 60, 420) - 0.5) * smooth(2, 9, over), t = smooth(-60, -5, s), e = h - wall, soft = 1.2 + 3 * inland, mix = smooth(-soft, soft, e);
    h += (wall - h) * mix * t;
    ice = Math.max(ice, inland * mix * smooth(0.5, 3, h));
    bed = Math.max(bed, 0.55 * smooth(0.45, 0.65, noise2(x / 8, z / 11, 421)) * smooth(7, 1, Math.abs(over - 1)) * t);
  }
  o.h = h;
  o.ice = ice * (1 - bed);
  o.bed = bed;
  o.dune = 0;
  return o;
}

/** How fast the land behind is lifted while rivers cut it, 0..1: a dissected upland with the great gorge through it. */
export function upland(x: number, z: number): number {
  const s = coast(x) - z, w = 620 * (noise2(x / 1100, z / 1100, 422) - 0.5) + 240 * (noise2(x / 380, z / 380, 423) - 0.5);
  const gap = Math.abs(x - gorgeX(z)) + 70 * (noise2(x / 190, z / 190, 424) - 0.5);
  return smooth(0, 620, s - 420 + w) * (0.66 + 0.8 * noise2(x / 760, z / 760, 425)) * smooth(gorgeW(z) + 20, gorgeW(z) + 260, gap) * smooth(255, 420, Math.max(Math.abs(x), Math.abs(z))) * (1 - smooth(3500, 4000, Math.max(Math.abs(x), Math.abs(z))));
}

/** What there is to walk to. */
export const SIGHTS = [
  { id: 'shallows', x: 14, z: coast(14) + 12, r: 7 },
  { id: 'strand', x: 34, z: coast(34) - 32, r: 9 },
  { id: 'gorge', x: gorgeX(-38) + 30, z: -38, r: 12 },
  { id: 'bluff', x: BLUFF.x, z: BLUFF.z, r: 14 },
  { id: 'islet', x: 96, z: 128, r: 17 },
] as const;
export const BEACH = { x: 10, z: coast(10) - 11, yaw: 0.12 };
