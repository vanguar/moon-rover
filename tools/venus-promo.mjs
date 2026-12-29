import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
const out = 'raw_data/venus/promo'; mkdirSync(out, { recursive: true });
const only = process.argv.slice(2), N = Math.atan2(0.51, -0.86); // through the arch, to the lake
const S = {
  slabs1: [3, 9, 2.6, { yaw: 2.4, pitch: 0.12, dist: 4.2 }], slabs2: [3, 9, 2.6, { yaw: -2.2, pitch: 0.2, dist: 4.6 }],
  arch1: [57 - 0.51 * 7, -91 + 0.86 * 7, N, { yaw: 0.25, pitch: 0.06, dist: 9 }], arch2: [57 + 0.51 * 3, -91 - 0.86 * 3, N + Math.PI, { yaw: 2.7, pitch: 0.05, dist: 8 }], arch3: [57 - 0.51 * 14, -91 + 0.86 * 14, N, { yaw: -0.35, pitch: 0.03, dist: 8 }],
  lake1: [74, -118, 2.6, { yaw: 0.6, pitch: 0.22, dist: 6 }], lake2: [84, -132, -0.6, { yaw: 2.5, pitch: 0.16, dist: 5.5 }], lake3: [80, -128, 0.3, { yaw: 0.5, pitch: 0.12, dist: 7 }],
};
const ctx = await chromium.launchPersistentContext('raw_data/venus/profile', { headless: true, channel: 'chrome', viewport: { width: 1920, height: 1080 }, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', '--no-first-run'] });
const page = await ctx.newPage(); page.on('pageerror', (e) => console.log('ERROR', e.message));
await page.goto('http://localhost:5196/venus.html'); await page.waitForFunction(() => window.venus?.isReady(), null, { timeout: 120000 });
if (await page.locator('#stroll').isVisible()) await page.click('#stroll');
await page.addStyleTag({ content: 'body > *:not(canvas) { display: none !important; }' });
for (const [n, [x, z, yaw, o]] of Object.entries(S)) {
  if (only.length && !only.includes(n)) continue;
  await page.evaluate(([x, z, yaw, o]) => { const V = window.venus; V.falls.nextIn = 1e9; V.setRatio(1); V.walker.place(x, z, yaw, V.ground.height(x, z) + 1.5); V.stones.focus(x, z); Object.assign(V.orbit, o); V.aimAt.copy(V.walker.pos); }, [x, z, yaw, o]);
  await page.waitForTimeout(5000); await page.keyboard.down('KeyW'); await page.waitForTimeout(2600);
  await page.screenshot({ path: `${out}/${n}.png` }); await page.keyboard.up('KeyW');
  console.log(n, await page.evaluate(() => window.venus.walker.pos.toArray().map((v) => +v.toFixed(1)).join(' ')));
}
await ctx.close();
