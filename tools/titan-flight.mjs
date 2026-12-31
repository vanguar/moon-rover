// Leaps and flights in figures and pictures: a leap from flat ground, a glide off the hill, beats of the wings.
//   node tools/titan-flight.mjs [folder]      (server: npm run venus)
import { mkdirSync } from 'node:fs';
import { open } from './titan-page.mjs';
const out = process.argv[2] ?? 'raw_data/titan/flight';
mkdirSync(out, { recursive: true });
const { page, close } = await open();
await page.click('#stroll');
page.on('requestfailed', (r) => console.log('failed', r.url()));
const run = async (name, place, hold, wings, beats, fwd, pics) => {
  await page.evaluate(({ place, fwd }) => { const t = window.titan; t.craft.place(...place); t.craft.drives = 0.8; t.keys.clear(); if (fwd) t.keys.add(fwd); t.orbit.yaw = 0.5; }, { place, fwd });
  await page.waitForTimeout(fwd ? 700 : 300);
  await page.evaluate(() => window.titan.craft.press());
  await page.waitForTimeout(hold);
  await page.evaluate(() => window.titan.craft.release());
  const from = await page.evaluate(() => { const c = window.titan.craft; return [c.pos.x, c.pos.y, c.pos.z]; });
  const t0 = Date.now(), log = [];
  let top = 0, k = 0, next = 0.7;
  for (;;) {
    await page.waitForTimeout(100);
    const t = (Date.now() - t0) / 1000;
    if (wings && t > next && k < 1 + beats) { next += 0.75; k++; await page.evaluate(() => { const c = window.titan.craft; c.press(); c.release(); }); }
    const s = await page.evaluate(() => { const c = window.titan.craft; return { m: c.mode, h: c.height, y: c.pos.y, v: Math.hypot(c.vel.x, c.vel.z), vy: c.vel.y, p: c.pitch, x: c.pos.x, z: c.pos.z }; });
    top = Math.max(top, s.y - from[1]);
    log.push(`${t.toFixed(1)}:${s.h.toFixed(1)}/${s.v.toFixed(1)}/${s.vy.toFixed(1)}`);
    if (pics && (Math.abs(t - 1.7) < 0.07 || Math.abs(t - 4) < 0.07)) await page.screenshot({ path: `${out}/${name}-${t.toFixed(0)}.jpg`, type: 'jpeg', quality: 88 });
    if ((s.m !== 'air' && t > 0.5) || t > 40) { console.log(`${name}: ${t.toFixed(1)} s, rose ${top.toFixed(1)} m, ${Math.hypot(s.x - from[0], s.z - from[2]).toFixed(0)} m along`); break; }
  }
  console.log('  t:height/speed/climb', log.filter((_, i) => i % 5 === 0).join('  '));
};
await run('stand', [20, 40, 0], 800, false, 0, '', false);
await run('running', [20, 40, 1], 800, false, 0, 'KeyW', false);
await run('glide', [-84, -78, 0.85], 800, true, 0, '', true);
await run('dive', [-84, -78, 0.85], 800, true, 0, 'KeyW', false);
await run('beats', [-84, -78, 0.85], 800, true, 5, '', true);
await run('beats-ahead', [-84, -78, 0.85], 800, true, 5, 'KeyW', false);
await close();
