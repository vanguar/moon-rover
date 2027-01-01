// Views of Titan at chosen moments. With the server running (npm run venus):
//   node tools/titan-shots.mjs [folder] [name,name...] [touch] [bare]
import { mkdirSync } from 'node:fs';
import { open } from './titan-page.mjs';
const [out = 'raw_data/titan', only = ''] = process.argv.slice(2).filter((a) => a !== 'touch' && a !== 'bare');
mkdirSync(out, { recursive: true });
/** x, z, yaw of the machine; yaw, pitch, dist of the camera; clock of the storm; seconds since the river was let go. */
const VIEWS = {
  start: { at: [null, -19, 0.1], cam: [0, 0.16, 5.6] },
  near: { at: [2.6, -3.2, -0.5], cam: [0.2, 0.25, 3.4] },
  pebbles: { at: [6, -8, 0.4], cam: [2.2, 0.55, 2.6] },
  north: { at: [6, 8, 3.1], cam: [0, 0.0, 6] },
  saturn: { at: [20, 60, 0.2], cam: [0, -0.25, 6] },
  hill: { at: [-30, -20, -2.2], cam: [0, 0.1, 7] },
  top: { at: [-84, -78, 1.0], cam: [0, 0.3, 8] },
  dunes: { at: [104, 33, 0.9], cam: [0, 0.14, 7] },
  side: { at: [40, 40, 0], cam: [1.5, 0.1, 3.4] },
  rain: { at: [5, -30, 3.0], cam: [0, 0.1, 5], clock: 46, wet: 0.9, rain: 1 },
  curtain: { at: [6, 8, 3.1], cam: [0, -0.1, 6], clock: 22 },
  flood: { at: [34, 6, -1.4], cam: [0, 0.3, 9], clock: 52, wet: 1, rain: 1, river: 110 },
  float: { at: [null, 60, 0], cam: [0.6, 0.14, 6], clock: 55, wet: 1, rain: 1, river: 170 },
  bank: { at: [-20, 24, 2.0], cam: [2.6, 0.12, 5], clock: 56, wet: 1, rain: 0.2, river: 120, clearing: 0.5 },
  shoal: { at: [-8, 40, 0.3], cam: [0.5, 0.2, 4], clock: 56, wet: 1, rain: 0, river: 100, clearing: 0.8 },
  low: { at: [null, 70, 0], cam: [2.4, 0.03, 5], clock: 56, wet: 1, rain: 0, river: 170, clearing: 0.9 },
  /** As the probe saw it: 40 cm over the ground, toward the south. */
  probe: { at: [0.5, 9, 0.1], cam: [3.1, 0.05, 7], eye: 1 },
  machine: { at: [6, -8, 0.4], cam: [2.6, 0.30, 2.1] },
  face: { at: [6, -8, 0.4], cam: [3.6, 0.12, 1.7] },
  /** Afoot in the shallows; afloat. (key: held for the last seconds) */
  wade: { at: [null, 70, -0.3], cam: [0.9, 0.22, 4.2], clock: 56, wet: 1, rain: 0, river: 170, clearing: 0.9, depth: 0.45, key: 'KeyW' },
  row: { at: [null, 60, 0], cam: [0.8, 0.22, 4.2], clock: 56, wet: 1, rain: 0, river: 170, clearing: 0.9, key: 'KeyW' },
  /** The head of the flood comes past. */
  head: { front: 3, cam: [0.4, 0.22, 6], clock: 50, wet: 1, rain: 0.6, river: 38 },
  planet: { at: [null, 205, 0.2], cam: [0, 0.02, 3], clock: 60, wet: 1, river: 260, clearing: 1, fov: 24 },
  lake: { at: [null, 205, 0.2], cam: [0, 0.0, 7], clock: 60, wet: 1, river: 260, clearing: 1 },
};
const { page, close } = await open(process.argv.includes('touch'));
await page.click('#stroll');
await page.evaluate(() => window.titan.setRatio(1));
if (process.argv.includes('bare')) await page.addStyleTag({ content: 'body > *:not(canvas) { display: none !important; }' });
for (const [name, v] of Object.entries(VIEWS)) {
  if (only && !only.split(',').includes(name)) continue;
  await page.evaluate((v) => {
    const t = window.titan, w = t.weather, [x, z, yaw] = v.at ?? [];
    w.reset();
    Object.assign(w, { clock: v.clock ?? 0, wet: v.wet ?? 0, rain: v.rain ?? 0, river: v.river ?? -1, clearing: v.clearing ?? 0 });
    w.update(0.001, 0);
    if (v.front !== undefined) t.craft.place(t.riverX(t.flood.front + 24) + 11, t.flood.front + 24, 3.3);
    else t.craft.place(x ?? t.riverX(z), z, yaw);
    t.camera.fov = v.fov ?? 62; t.camera.updateProjectionMatrix();
    Object.assign(t.orbit, { yaw: v.cam[0], pitch: v.cam[1], dist: v.cam[2] });
    if (v.depth) { let x = t.riverX(z), n = 0; while (t.craft.depth(x, z) > v.depth && n++ < 400) x += 0.1; t.craft.place(x, z, yaw); }
  }, v);
  await page.waitForTimeout(v.key ? 900 : 2600);
  if (v.key) { await page.evaluate((k) => window.titan.keys.add(k), v.key); await page.waitForTimeout(2300); }
  await page.screenshot({ path: `${out}/${name}.jpg`, type: 'jpeg', quality: 88 });
  if (v.key) await page.evaluate(() => window.titan.keys.clear());
  console.log(name, await page.evaluate(() => { const t = window.titan; return `${t.pace.fps.toFixed(0)} fps, CPU ${t.cpu.ms.toFixed(1)} ms, ${t.info.render.calls} calls, ${(t.info.render.triangles / 1e6).toFixed(2)} M, ${t.craft.mode}`; }));
}
await close();
