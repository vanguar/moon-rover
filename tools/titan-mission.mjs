// Plays "The second half" to an ending, by the arrow and the autopilot, the world running faster:
//   node tools/titan-mission.mjs [save|leave|ride|cold] [folder]      (server: npm run venus)
import { mkdirSync } from 'node:fs';
import { open } from './titan-page.mjs';
const way = process.argv[2] ?? 'save', out = process.argv[3] ?? 'raw_data/titan/play';
mkdirSync(out, { recursive: true });
const { page, errors, close } = await open();
const shot = (n) => page.screenshot({ path: `${out}/${way}-${n}.jpg`, type: 'jpeg', quality: 85 });
await shot('00-panel');
await page.click('#go');
await page.evaluate(() => { window.titan.setRatio(0.6); window.titan.check.fast = 3; });
const state = () => page.evaluate(() => { const t = window.titan, m = t.mission, c = t.craft; return { state: m.state, stage: m.stage, clock: +t.weather.clock.toFixed(1), taken: [...m.taken.keys()].join(), sent: +m.sent.toFixed(2), core: +c.core.toFixed(2), drives: +c.drives.toFixed(2), mode: c.mode, h: +c.height.toFixed(1), at: [c.pos.x, c.pos.z].map(Math.round).join(), v: +c.vel.length().toFixed(1), station: [t.station.pos.x, t.station.pos.z].map(Math.round).join(), told: document.getElementById('fact').textContent }; });
let last = '', told = '', n = 1;
const t0 = Date.now();
while (Date.now() - t0 < 420000) {
  const s = await state();
  if (s.told !== told) { told = s.told; console.log('   »', told); }
  const key = s.stage + s.taken + s.state;
  if (key !== last) { last = key; console.log(JSON.stringify({ ...s, told: undefined })); await shot(String(n++).padStart(2, '0') + '-' + s.stage); }
  if (s.state === 'over') break;
  if (s.stage === 'choose' && way !== 'cold') { await page.waitForTimeout(400); await page.click({ save: '#take', leave: '#leave', ride: '#stay' }[way]); continue; }
  await page.evaluate((way) => {
    const t = window.titan, m = t.mission, c = t.craft, auto = document.getElementById('auto');
    c.warmth = way === 'cold' ? 'drives' : c.core < 0.75 ? 'hull' : c.warmth === 'hull' && c.core > 0.97 ? 'drives' : c.warmth;
    if (m.subject) {
      // Look at the subject past the machine.
      const cam = t.camera.position, d = m.subject.clone().sub(c.pos), yaw = Math.atan2(d.x, d.z);
      t.orbit.yaw = Math.atan2(Math.sin(yaw - c.yaw), Math.cos(yaw - c.yaw));
      t.orbit.pitch = Math.max(-0.1, Math.min(0.9, -Math.atan2(d.y, Math.hypot(d.x, d.z)) + 0.05));
      if (auto.classList.contains('on') && c.mode === 'ground') auto.click();
    } else {
      const go = m.target, far = go && Math.hypot(go.x - c.pos.x, go.z - c.pos.z) > go.r * 0.8;
      if (m.stage !== 'shots') t.orbit.yaw *= 0.7;
      // On the hill with only the view from above left: leap, open the wings, beat them.
      const top = m.stage === 'shots' && !far && c.pos.y > 14;
      if (top && c.mode === 'ground') { c.warmth = 'drives'; c.yaw = 0.8; if (c.drives < 0.75) return; if (!window.leapAt) { c.press(); window.leapAt = setTimeout(() => { c.release(); window.leapAt = null; }, 500); } }
      else if (c.mode === 'air' && m.stage === 'shots') { if (c.height > 1.5 && performance.now() > (window.beatAt ?? 0)) { window.beatAt = performance.now() + 260; c.release(); c.press(); c.release(); } }
      else { t.keys.delete('KeyW'); if (far && !auto.classList.contains('on')) auto.click(); }
    }
  }, way);
  await page.waitForTimeout(150);
}
const s = await state();
console.log(JSON.stringify(s), await page.locator('#story-title').textContent());
await page.waitForTimeout(700);
await shot('99-end');
console.log(errors.length ? `${errors.length} errors: ${[...new Set(errors)].join(' | ').slice(0, 400)}` : 'no errors');
await close();
