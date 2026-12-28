// Pictures of what a hard fall leaves of the walker (dev server: npm run venus): node tools/venus-wreck.mjs [folder] [drops] [touch]
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
const out = process.argv[2] ?? 'raw_data/venus/wreck', drops = +(process.argv[3] ?? 5), touch = process.argv[4] === 'touch';
mkdirSync(out, { recursive: true });
const ctx = await chromium.launchPersistentContext('raw_data/venus/profile', { headless: true, channel: 'chrome', viewport: { width: 1280, height: 720 }, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', '--disable-extensions', '--disable-background-networking', '--no-first-run'] });
let bad = 0;
try {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { bad++; console.log('ERROR', e.message); });
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && !/404/.test(m.text()) && console.log(m.text().slice(0, 1200)));
  await page.goto(`http://localhost:5195/venus.html${touch ? '?touch=1' : ''}`);
  await page.waitForFunction(() => window.venus?.isReady(), null, { timeout: 90000 });
  await page.click('#stroll');
  for (let k = 0; k < drops; k++) {
    await page.evaluate((k) => {
      const V = window.venus, w = V.walker, X = 12 + 5 * k, Z = 12 - 3 * k;
      V.mission.stroll(); V.falls.nextIn = 1e9; V.setRatio(1);
      let s = 77 + 131 * k; w.wreck.chance = () => (s = (s * 16807) % 2147483647) / 2147483647;
      w.place(X, Z, k); V.stones.focus(X, Z); Object.assign(V.orbit, { yaw: 1.1 + k, pitch: 0.42, dist: 3.6 });
    }, k);
    await page.waitForTimeout(1500);
    await page.waitForFunction(() => window.venus.isReady());
    await page.evaluate((k) => { const w = window.venus.walker; w.topple(); w.pos.y += 5 + k; w.quat.setFromAxisAngle(w.pos.clone().set(0.6, 0, 0.8), [0.7, 2.6, 3.6, 1.5, 5.2, 0.1][k % 6]);
      w.wreck.flashes = 0; const old = w.wreck.onSpark; window.lit = false; w.wreck.onSpark = (p) => { window.lit = true; old?.(p); }; }, k);
    await page.waitForFunction(() => window.venus.walker.wrecked, null, { timeout: 15000 }).catch(() => 0);
    await page.waitForTimeout(150);
    await page.screenshot({ path: `${out}/${k}a.jpg`, type: 'jpeg', quality: 90 });
    await page.waitForTimeout(1800);
    // The moment of an arc.
    await page.evaluate(() => new Promise((r) => { const w = window.venus.walker.wreck; if (!w.wires.length) return r(); w.spark(); w.burst(); requestAnimationFrame(() => requestAnimationFrame(() => { const u = w.update; w.update = () => {}; window.thaw = () => (w.update = u); r(); })); }));
    await page.screenshot({ path: `${out}/${k}b.jpg`, type: 'jpeg', quality: 90 });
    await page.evaluate(() => { window.thaw?.(); Object.assign(window.venus.orbit, { dist: 2.6, pitch: 0.6 }); window.venus.orbit.yaw += 1.2; });
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `${out}/${k}c.jpg`, type: 'jpeg', quality: 90 });
    console.log(k, await page.evaluate(() => JSON.stringify({ wrecked: window.venus.walker.wrecked, off: window.venus.walker.wreck.list, dents: window.venus.walker.wreck.dents.length, lit: window.lit })));
  }
} catch (e) { bad++; console.log('FAIL', e.message); } finally { await ctx.close(); }
process.exit(bad ? 1 : 0);
