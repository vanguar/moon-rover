// The cloud ceiling: toward the horizon, up, overhead, and a minute later (dev server: npm run venus): node tools/venus-sky.mjs [folder]
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
const out = process.argv[2] ?? 'raw_data/venus/sky';
mkdirSync(out, { recursive: true });
const ctx = await chromium.launchPersistentContext('raw_data/venus/profile', { headless: true, channel: 'chrome', viewport: { width: 1280, height: 720 }, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', '--disable-extensions', '--disable-background-networking', '--no-first-run'] });
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('ERROR', e.message));
page.on('console', (m) => m.type() === 'error' && !/404/.test(m.text()) && console.log(m.text().slice(0, 900)));
await page.goto('http://localhost:5195/venus.html');
await page.waitForFunction(() => window.venus?.isReady(), null, { timeout: 90000 });
await page.click('#stroll');
await page.evaluate(() => { const V = window.venus; V.setRatio(1); V.walker.place(12, 12, 0.4); V.falls.nextIn = 1e9; });
await page.waitForTimeout(1500);
await page.screenshot({ path: `${out}/0walk.jpg`, type: 'jpeg', quality: 92 });
// Free camera, turned up with the mouse.
await page.keyboard.press('KeyF');
const drag = async (dy, dx = 0) => { await page.mouse.move(640, 360); await page.mouse.down(); await page.mouse.move(640 + dx, 360 + dy, { steps: 8 }); await page.mouse.up(); await page.waitForTimeout(400); };
for (const [name, dy] of [['1low', -110], ['2up', -120], ['3top', -300]]) { await drag(dy); await page.screenshot({ path: `${out}/${name}.jpg`, type: 'jpeg', quality: 92 }); }
await page.waitForTimeout(20000);
await page.screenshot({ path: `${out}/4later.jpg`, type: 'jpeg', quality: 92 });
await ctx.close();
