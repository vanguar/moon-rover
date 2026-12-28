// The walker laid on its back: pictures of how it rolls over and rises, and off the brink (dev server: npm run venus): node tools/venus-tumble.mjs [folder] [touch]
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
const out = process.argv[2] ?? 'raw_data/venus/tumble', touch = process.argv[3] === 'touch';
mkdirSync(out, { recursive: true });
const ctx = await chromium.launchPersistentContext('raw_data/venus/profile', { headless: true, channel: 'chrome', viewport: { width: 960, height: 600 }, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', '--disable-extensions', '--disable-background-networking', '--no-first-run'] });
let bad = 0;
try {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { bad++; console.log('ERROR', e.message); });
  await page.goto(`http://localhost:5195/venus.html${touch ? '?touch=1' : ''}`);
  await page.waitForFunction(() => window.venus?.isReady(), null, { timeout: 90000 });
  await page.click('#stroll');
  for (const [name, x, z] of [['plain', 10, 10], ['hill', 40, 88]]) {
    await page.evaluate(([x, z]) => { const V = window.venus; V.falls.nextIn = 1e9; V.setRatio(1); V.walker.place(x, z, 0.4); V.stones.focus(x, z); Object.assign(V.orbit, { yaw: 1.2, pitch: 0.22, dist: 4.4 }); }, [x, z]);
    await page.waitForTimeout(1500);
    await page.waitForFunction(() => window.venus.isReady());
    await page.evaluate(() => window.venus.walker.topple());
    for (let k = 0; k < 16; k++) {
      await page.waitForTimeout(420);
      await page.screenshot({ path: `${out}/${name}${String(k).padStart(2, '0')}.jpg`, type: 'jpeg', quality: 85 });
    }
    const ok = await page.waitForFunction(() => !window.venus.walker.falling && window.venus.walker.upright > 0.9, null, { timeout: 30000 }).then(() => true, () => false);
    console.log(name, ok ? 'on its feet' : 'FAIL');
    if (!ok) bad++;
  }
} catch (e) { bad++; console.log('FAIL', e.message); } finally { await ctx.close(); }
process.exit(bad ? 1 : 0);
