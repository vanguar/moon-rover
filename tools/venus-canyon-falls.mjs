// Over the brink of the canyon: every fall must end, on its feet or wrecked, none half way down the wall. node tools/venus-canyon-falls.mjs. Localhost only.
import { chromium } from 'playwright';
const ctx = await chromium.launchPersistentContext('raw_data/venus/profile', { headless: true, channel: 'chrome', viewport: { width: 1280, height: 720 }, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist','--mute-audio','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost','--no-first-run'] });
let bad = 0;
const page = await ctx.newPage(); page.on('pageerror', (e) => console.log('ERROR', e.message));
await page.goto('http://localhost:5195/venus.html'); await page.waitForFunction(() => window.venus?.isReady(), null, { timeout: 120000 }); await page.click('#stroll');
await page.evaluate(() => { const V = window.venus; while (!V.canyon.built) V.canyon.build(-60, -140, 500); V.wind.held = 1; });
const st = () => page.evaluate(() => { const w = window.venus.walker; return `y ${w.pos.y.toFixed(1)} falling ${w.falling} wrecked ${w.wrecked} v ${w.vel.length().toFixed(2)}`; });
const sway = async () => { const tip = () => page.evaluate(() => { const k = window.venus.walker.wreck, a = k.cables.instanceMatrix.array; return { n: k.cables.count, wires: k.wires.length, p: [...Array(k.cables.count).keys()].map((i) => [a[i * 16 + 12], a[i * 16 + 13], a[i * 16 + 14]]) }; });
const a = await tip(); let most = 0; for (let q = 0; q < 12; q++) { await page.waitForTimeout(250); const b = await tip(); b.p.forEach((v, i) => { if (a.p[i]) most = Math.max(most, Math.hypot(v[0] - a.p[i][0], v[1] - a.p[i][1], v[2] - a.p[i][2])); }); }
console.log('wires', a.wires, 'pieces', a.n, 'sway', (most * 100).toFixed(1), 'cm'); await page.screenshot({ path: 'raw_data/venus/wind/wreck.jpg', type: 'jpeg' });
 };
for (const [x, z, tx, tz] of [[-30, -128, -28, -150], [-41, -112, -36, -150], [-88, -104, -92, -123], [-134, -176, -131, -160], [-20, -170, -22, -150]]) {
  if (await page.evaluate(() => window.venus.walker.wrecked)) await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => /погулять/.test(b.textContent) && b.offsetParent), null, { timeout: 30000 }); await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find((b) => /погулять/.test(b.textContent) && b.offsetParent); b?.click(); });
  const y0 = await page.evaluate(([x, z, a]) => { const V = window.venus; V.walker.place(x, z, a); V.keys.add('KeyW'); return V.walker.pos.y; }, [x, z, Math.atan2(tx - x, tz - z)]);
  let fell = false; for (let q = 0; q < 60; q++) { await page.waitForTimeout(500); if (await page.evaluate(() => window.venus.walker.falling)) { fell = true; break; } }
  await page.evaluate(() => window.venus.keys.clear());
  let q = 0; for (; q < 40; q++) { await page.waitForTimeout(1000); if (await page.evaluate(() => !window.venus.walker.falling || window.venus.walker.still)) break; }
  await page.waitForTimeout(800); if (await page.evaluate(() => window.venus.walker.wreck.wires.length > 3)) await sway();
  if (!fell || q >= 40) bad++;
  console.log(x, z, 'from', y0.toFixed(1), 'fell', fell, 'over after', q, 's:', await st());
}
await ctx.close();
console.log(bad ? `bad ${bad}` : 'all ok');
