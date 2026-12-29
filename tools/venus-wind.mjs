// The wind: calm and gust, streams of sand moving, dust from the feet, wires of a wreck, cost of a frame.
// node tools/venus-wind.mjs [folder] (server: node node_modules/vite/bin/vite.js --config vite.venus.config.ts). Localhost only.
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
const out = process.argv[2] ?? 'raw_data/venus/wind'; mkdirSync(out, { recursive: true });
let bad = 0; const check = (ok, s) => { console.log(ok ? 'ok  ' : 'FAIL', s); if (!ok) bad++; };
const ctx = await chromium.launchPersistentContext('raw_data/venus/profile', { headless: true, channel: 'chrome', viewport: { width: 1280, height: 720 }, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', '--disable-background-networking', '--no-first-run'] });
try {
  const page = await ctx.newPage(), said = new Set();
  page.on('pageerror', (e) => check(false, e.message));
  page.on('console', (m) => { const s = m.text().slice(0, 700); if (/Shader Error/.test(s) && !said.has(s)) { said.add(s); check(false, s); } });
  await page.goto('http://localhost:5195/venus.html'); await page.waitForFunction(() => window.venus?.isReady(), null, { timeout: 120000 }); await page.click('#stroll');
  const shot = (n) => page.screenshot({ path: `${out}/${n}.jpg`, type: 'jpeg', quality: 90 });
  const fps = () => page.evaluate(() => new Promise((res) => { let n = 0; const t0 = performance.now(), f = () => (++n < 60 ? requestAnimationFrame(f) : res(60000 / (performance.now() - t0))); requestAnimationFrame(f); }));
  await page.evaluate(() => window.venus.setRatio(1));
  // Calm, then a gust, over the plain, the sand and the stones.
  for (const [k, [x, z, h, yaw, pitch]] of Object.entries({ plain: [14, 22, 1.7, 0.6, -0.16], low: [8, 14, 0.7, 2.2, -0.3], stones: [-3, 14, 1.1, 1.0, -0.5], sand: [-150, 40, 1.6, 1.0, -0.2] })) {
    await page.evaluate(([x, z, h, yaw, pitch]) => { const V = window.venus; V.setFree(true); Object.assign(V.view, { x, z, h, yaw, pitch }); V.wind.held = 0; }, [x, z, h, yaw, pitch]);
    await page.waitForTimeout(1500); await page.waitForFunction(() => window.venus.isReady()); await shot(`${k}_calm`); const a = await fps();
    await page.evaluate(() => { window.venus.wind.held = 1; });
    await page.waitForTimeout(500); await shot(`${k}_gust0`); await page.waitForTimeout(1500); await shot(`${k}_gust1`);
    console.log(k, 'fps calm', a.toFixed(0), 'gust', (await fps()).toFixed(0));
  }
  // Dust from the feet goes one way.
  await page.evaluate(() => { const V = window.venus; V.setFree(false); V.walker.place(20, 20, -0.6); Object.assign(V.orbit, { yaw: 0.9, pitch: 0.15, dist: 4 }); V.keys.add('KeyW'); });
  await page.waitForTimeout(6000); await shot('walk'); await page.evaluate(() => window.venus.keys.clear());
  // It rises and falls within its bounds, without jumps.
  const r = await page.evaluate(() => new Promise((res) => { const W = window.venus.wind; W.held = null; let first = 3, lo = 9, hi = 0, jump = 0, last = null; const t0 = performance.now(), f = () => { lo = Math.min(lo, W.speed); hi = Math.max(hi, W.speed); if (first-- < 0) jump = Math.max(jump, Math.abs(W.speed - last)); last = W.speed; performance.now() - t0 < 30000 ? requestAnimationFrame(f) : res({ lo, hi, jump }); }; f(); }));
  check(r.lo >= 0.3 && r.hi <= 1 && r.hi - r.lo > 0.15 && r.jump < 0.1, `wind ${r.lo.toFixed(2)}-${r.hi.toFixed(2)} m/s, step ${r.jump.toFixed(3)}`);
} finally { await ctx.close(); }
console.log(bad ? `bad ${bad}` : 'all ok');
