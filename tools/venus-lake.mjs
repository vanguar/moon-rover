// Views of the dried-up lake, its arch and pillars: node tools/venus-lake.mjs [folder] [name ...] (dev server: npm run venus). Localhost only.
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
const out = process.argv[2] ?? 'raw_data/venus/lake', only = process.argv.slice(3);
mkdirSync(out, { recursive: true });
const ctx = await chromium.launchPersistentContext('raw_data/venus/profile', { headless: true, channel: 'chrome', viewport: { width: 1280, height: 720 }, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', '--disable-extensions', '--disable-background-networking', '--no-first-run'] });
let bad = 0;
// eye x, z, height; looked at x, z; pitch
const V = {
  gate: [40, -62, 4, 57, -91, 0.05], arch: [46, -75, 1.6, 57, -91, 0.16], through: [50, -79, 1.2, 80, -128, 0.03], span: [55, -86, 1, 59, -94, 0.75], back: [68, -108, 2, 57, -91, 0.12],
  lake: [62, -100, 5, 80, -128, -0.06], pillars: [72, -112, 1.6, 81, -127, 0.12], close: [77.5, -121.5, 1.4, 81.5, -126, 0.25], slab: [83, -113, 1.5, 86.4, -118.4, 0.3], bed: [70, -120, 1.1, 75, -124, -0.7],
  shore: [110, -96, 6, 90, -112, -0.25], high: [30, -80, 32, 80, -128, -0.4],
};
try {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { bad++; console.log('ERROR', e.message); });
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && console.log(m.type(), m.text().slice(0, 900)));
  const t0 = Date.now();
  await page.goto('http://localhost:5195/venus.html');
  await page.waitForFunction(() => window.venus?.isReady(), null, { timeout: 120000 });
  console.log('ready after', Date.now() - t0, 'ms');
  await page.click('#stroll');
  await page.evaluate(() => window.venus.setRatio(1));
  for (const [name, [x, z, h, tx, tz, pitch]] of Object.entries(V)) {
    if (only.length && !only.includes(name)) continue;
    await page.evaluate(([x, z, h, yaw, pitch]) => { window.venus.setFree(true); Object.assign(window.venus.view, { x, z, h, yaw, pitch }); }, [x, z, h, Math.atan2(-(tx - x), -(tz - z)), pitch]);
    await page.waitForTimeout(600);
    await page.waitForFunction(() => window.venus.isReady(), null, { timeout: 60000 });
    await page.waitForTimeout(1200);
    const fps = await page.evaluate(() => new Promise((r) => { let n = 0; const t = performance.now(), f = () => { n++; performance.now() - t < 1000 ? requestAnimationFrame(f) : r(n); }; f(); }));
    console.log(name, 'fps', fps);
    await page.screenshot({ path: `${out}/${name}.jpg`, type: 'jpeg', quality: 90 });
  }
} finally { await ctx.close(); }
console.log(bad ? 'bad' : 'ok');
