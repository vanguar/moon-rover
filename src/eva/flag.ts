import * as THREE from 'three';

/** US flag patch (13 stripes, blue canton with stars as dots). */
export function flagTexture(): THREE.CanvasTexture {
  // 1.9 : 1, 13 stripes, canton 7 stripes high and 0.76 of the hoist wide, 50 stars.
  const c = document.createElement('canvas');
  c.width = 228;
  c.height = 120;
  const g = c.getContext('2d')!;
  const sh = c.height / 13;
  for (let i = 0; i < 13; i++) {
    g.fillStyle = i % 2 ? '#f3f1ea' : '#b22234';
    g.fillRect(0, Math.floor(i * sh), c.width, Math.ceil(sh) + 1);
  }
  const cw = c.height * 0.76, ch = sh * 7;
  g.fillStyle = '#3c3b6e';
  g.fillRect(0, 0, cw, ch);
  g.fillStyle = '#f3f1ea';
  for (let r = 0; r < 9; r++)
    for (let k = 0; k < (r % 2 ? 5 : 6); k++) {
      g.beginPath();
      g.arc((cw / 12) * (1 + 2 * k + (r % 2)), (ch / 10) * (r + 1), 1.6, 0, Math.PI * 2);
      g.fill();
    }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
