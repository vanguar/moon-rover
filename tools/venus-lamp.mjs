// The headlight button by day and in a cave (server: node node_modules/vite/bin/vite.js --config vite.venus.config.ts): node tools/venus-lamp.mjs. Localhost only.
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
const out = 'raw_data/venus/lamp'; mkdirSync(out, { recursive: true });
let bad = 0; const check = (ok, s) => { console.log(ok ? 'ok  ' : 'FAIL', s); if (!ok) bad++; };
for (const phone of [false, true]) {
  const ctx = await chromium.launchPersistentContext('raw_data/venus/profile', { headless: true, channel: 'chrome', viewport: phone ? { width: 400, height: 860 } : { width: 1280, height: 720 }, hasTouch: phone, isMobile: phone, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', '--disable-background-networking', '--no-first-run'] });
  const page = await ctx.newPage(), on = () => page.evaluate(() => window.venus.lampOn()), n = phone ? 'phone' : 'desk';
  page.on('pageerror', (e) => check(false, e.message));
  await page.goto('http://localhost:5195/venus.html'); await page.waitForFunction(() => window.venus?.isReady(), null, { timeout: 120000 }); await page.click('#stroll');
  check(!(await on()), 'off by day');
  const r = await page.evaluate(() => { const b = document.getElementById('worlds').getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth; }); check(r, 'the buttons fit');
  await page.click('#lamp'); await page.waitForTimeout(1500); check(await on(), 'the button lights it'); await page.screenshot({ path: `${out}/${n}_day.jpg`, type: 'jpeg' });
  await page.click('#lamp'); await page.waitForTimeout(300); check(!(await on()), 'and puts it out');
  await page.evaluate(() => { const V = window.venus; while (!V.canyon.built) V.canyon.build(-60, -140, 500); V.walker.place(-91, -139.5, -1.6, V.ground.height(-91, -139.5) + 1.5); V.aimAt.copy(V.walker.pos); V.camera.position.copy(V.walker.pos).setX(-89); });
  await page.waitForTimeout(4000); check(await on(), 'by itself in the dark'); await page.screenshot({ path: `${out}/${n}_cave.jpg`, type: 'jpeg' });
  if (!phone) { await page.evaluate(() => { window.venus.orbit.yaw = 2.6; window.venus.orbit.dist = 3; }); await page.waitForTimeout(1800); await page.screenshot({ path: `${out}/${n}_front.jpg`, type: 'jpeg' }); }
  if (phone) await page.click('#lamp'); else await page.keyboard.press('KeyL');
  await page.waitForTimeout(1500); check(!(await on()), 'out by hand in the dark'); await page.screenshot({ path: `${out}/${n}_off.jpg`, type: 'jpeg' });
  await ctx.close();
}
console.log(bad ? `bad ${bad}` : 'all ok');
