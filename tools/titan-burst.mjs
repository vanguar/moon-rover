// A burst of frames of the machine in motion (time slowed down for it): splashes, waves, gait.
//   node tools/titan-burst.mjs folder z depth keys yaw,pitch,dist [frames] [step s] [lead s] [site]
import { mkdirSync } from 'node:fs';
import { open } from './titan-page.mjs';
const [out, z, depth, keys, cam, frames = 6, step = 0.12, lead = 2, site = ''] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const { page, close, errors } = await open(false, `http://localhost:5195/titan.html${site ? `?site=${site}` : ''}`);
await page.click('#stroll');
await page.addStyleTag({ content: 'body > *:not(canvas) { display: none !important; }' });
await page.evaluate(({ z, depth, cam, site }) => {
  const t = window.titan, w = t.weather;
  t.setRatio(1);
  if (!site) { w.reset(); Object.assign(w, { clock: 56, wet: 1, rain: 0, river: 200, clearing: 0.9 }); w.update(0.001, 0); }
  let x = t.riverX(z), n = 0;
  while (t.craft.depth(x, z) > depth && n++ < 900) x += 0.1;
  if (site) { x = -10; z = -20; while (t.craft.depth(x, z) < depth && n++ < 900) z += 0.2; }
  t.craft.place(x, z, site ? 1.6 : 0);
  Object.assign(t.orbit, { yaw: cam[0], pitch: cam[1], dist: cam[2] });
}, { z: +z, depth: +depth, cam: cam.split(',').map(Number), site });
await page.waitForTimeout(700);
await page.evaluate((k) => k.forEach((q) => window.titan.keys.add(q)), keys.split(',').filter(Boolean));
await page.waitForTimeout(lead * 1000);
for (let i = 0; i < frames; i++) {
  await page.evaluate(() => (window.titan.check.hold = true));
  await page.waitForTimeout(60);
  await page.screenshot({ path: `${out}/${i}.jpg`, type: 'jpeg', quality: 90 });
  await page.evaluate((s) => { window.titan.check.hold = false; window.titan.check.step = s; }, +step);
  await page.waitForTimeout(step * 1000 + 250);
}
console.log(await page.evaluate(() => { const t = window.titan; return `${t.craft.mode}, ${t.craft.speed.toFixed(2)} m/s, depth ${t.craft.depth().toFixed(2)}, ${t.pace.fps.toFixed(0)} fps`; }), errors.length, 'errors');
await close();
