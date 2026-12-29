// The hours of the day: pictures, no jump in the light, the lamp by itself. node tools/venus-day.mjs [folder]. Localhost only.
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
const out = process.argv[2] ?? 'raw_data/venus/day'; mkdirSync(out, { recursive: true });
let bad = 0; const check = (ok, s) => { console.log(ok ? 'ok  ' : 'FAIL', s); if (!ok) bad++; };
const ctx = await chromium.launchPersistentContext('raw_data/venus/profile', { headless: true, channel: 'chrome', viewport: { width: 1280, height: 720 }, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', '--disable-background-networking', '--no-first-run'] });
try {
  const page = await ctx.newPage(), said = new Set();
  page.on('pageerror', (e) => check(false, e.message));
  page.on('console', (m) => { const s = m.text().slice(0, 700); if (/Shader Error/.test(s) && !said.has(s)) { said.add(s); check(false, s); } });
  await page.goto('http://localhost:5195/venus.html'); await page.waitForFunction(() => window.venus?.isReady(), null, { timeout: 120000 }); await page.click('#stroll');
  await page.evaluate(() => { const V = window.venus; V.setRatio(1); V.walker.place(14, 20, 2.6); Object.assign(V.orbit, { yaw: 0.5, pitch: 0.12, dist: 5 }); });
  await page.waitForTimeout(2500);
  for (const [n, p, lamp] of [['1_day', 0.16, false], ['2_noon', 0.325, false], ['3_evening', 0.585, false], ['4_late', 0.625, null], ['5_dusk', 0.66, true], ['6_night', 0.82, true], ['7_dawn', 0.985, true], ['8_morning', 0.05, false]]) {
    await page.evaluate((p) => { window.venus.sun.phase = p; }, p); await page.waitForTimeout(2600);
    const r = await page.evaluate(() => [window.venus.lampOn(), window.venus.sun.level]);
    check(lamp === null || r[0] === lamp, `${n}: level ${r[1].toFixed(3)}, lamp ${r[0]}`);
    await page.screenshot({ path: `${out}/${n}.jpg`, type: 'jpeg', quality: 90 });
  }
  // The whole cycle in ten seconds: the light changes evenly.
  const jump = await page.evaluate(() => new Promise((res) => { const S = window.venus.sun; S.phase = 0; let last = null, most = 0, k = 0; const f = () => { if (last !== null && k > 4) most = Math.max(most, Math.abs(S.level - last)); last = S.level; S.phase += 1 / 600; ++k < 598 ? requestAnimationFrame(f) : res(most); }; f(); }));
  check(jump < 0.03, `largest step of the light in 12 s of play: ${jump.toFixed(4)}`);
} finally { await ctx.close(); }
console.log(bad ? `bad ${bad}` : 'all ok');
