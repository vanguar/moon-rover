import * as THREE from 'three';
import { DISK_R, GAP, GORE_LEN, GORES, VENT_R } from './canopySize';

/**
 * The message in the gores: ten bits per character over the 80 gores of each ring, a letter
 * as its number in the alphabet; three rings of the disk read "DARE / MIGHTY / THINGS", the
 * band the coordinates of JPL (34°11'58" N 118°10'31" W). Unused places hold 127.
 */
const RINGS: (string | number)[][] = [
  [...'DARE', 127, 127, 127, 127],
  [...'MIGHTY', 127, 127],
  [...'THINGS', 127, 127],
  [34, 11, 58, 'N', 118, 10, 31, 'W'],
];

/** Colour bits of a ring, one per gore (true = international orange). */
function ringBits(ring: (string | number)[]): boolean[] {
  return ring.flatMap((c) => {
    const v = typeof c === 'number' ? c : c.charCodeAt(0) - 64;
    return Array.from({ length: 10 }, (_, b) => ((v >> (9 - b)) & 1) === 1);
  });
}

/**
 * The canopy unrolled: gores across, apex (top) to hem down; nothing (alpha 0) in the vent
 * and in the gap but the radial tapes that join the band to the disk.
 */
export function canopyTexture(): THREE.CanvasTexture {
  const W = 2048, H = 512, gw = W / GORES;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;
  const y = (m: number) => (m / GORE_LEN) * H;
  const band0 = DISK_R + GAP;
  g.fillStyle = '#ece8df';
  g.fillRect(0, y(VENT_R), W, y(DISK_R) - y(VENT_R));
  g.fillRect(0, y(band0), W, H - y(band0));
  const spans = [[2.3, 4.0], [4.0, 5.8], [5.8, DISK_R], [band0, GORE_LEN]];
  RINGS.forEach((ring, i) => {
    ringBits(ring).forEach((on, k) => {
      if (!on) return;
      g.fillStyle = '#cf4a1c';
      g.fillRect(k * gw, y(spans[i][0]), gw + 0.5, y(spans[i][1]) - y(spans[i][0]));
    });
  });
  // Radial tapes on the gore seams, and the reinforcing tapes of vent, disk edge and band.
  g.fillStyle = 'rgba(150,132,112,0.55)';
  for (let k = 0; k < GORES; k++) {
    g.fillRect(k * gw - 1, y(VENT_R), 2, y(DISK_R) - y(VENT_R));
    g.fillRect(k * gw - 1, y(band0), 2, H - y(band0));
  }
  g.fillStyle = '#b9ab97';
  for (let k = 0; k < GORES; k++) g.fillRect(k * gw - 2, y(DISK_R), 4, y(GAP));
  for (const m of [VENT_R, DISK_R - 0.07, band0, GORE_LEN - 0.07]) g.fillRect(0, y(m), W, Math.max(2, y(0.07)));
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}
