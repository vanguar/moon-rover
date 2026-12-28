// The camera when the walker goes over the brink: never in the rock (dev server: npm run venus): node tools/venus-camera.mjs [folder]
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
const out = process.argv[2] ?? 'raw_data/venus/camera';
mkdirSync(out, { recursive: true });
const ctx = await chromium.launchPersistentContext('raw_data/venus/profile', { headless: true, channel: 'chrome', viewport: { width: 960, height: 540 }, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', '--disable-extensions', '--disable-background-networking', '--no-first-run'] });
let bad = 0;
try {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { bad++; console.log('ERROR', e.message); });
  await page.goto('http://localhost:5195/venus.html');
  await page.waitForFunction(() => window.venus?.isReady(), null, { timeout: 90000 });
  await page.click('#stroll');
  let n = 0;
  // (A fatal fall ends the outing, a wrecked walker would not go anywhere: each case starts with a fresh page.)
  const fresh = async () => { await page.reload(); await page.waitForFunction(() => window.venus?.isReady(), null, { timeout: 90000 }); await page.click('#stroll'); };
  for (const [a, b, yaw, pitch, dist] of [[-13, 6.5, 0, 0.3, 4.6], [12, 7, 0, 0.3, 4.6], [-13, 6.5, 1.4, 0.2, 6], [12, 7, -1.2, 0.5, 9], [-24, 8, 3, 0.3, 4.6]]) {
    if (n) await fresh();
    const tx = 0.894, tz = 0.447, x = -36 + a * tx - b * tz, z = 108 + a * tz + b * tx;
    await page.evaluate(([x, z, w, o]) => { const V = window.venus; V.falls.nextIn = 1e9; V.setRatio(0.7); V.keys.clear(); V.walker.place(x, z, w); V.stones.focus(x, z); Object.assign(V.orbit, o); }, [x, z, Math.atan2(tz, -tx), { yaw, pitch, dist }]);
    await page.waitForTimeout(2500);
    await page.evaluate(() => { const V = window.venus, c = V.camera.position; window.log = []; let last = c.clone(), t = performance.now(); V.keys.add('KeyW'); window.stopLog = false;
      const f = () => { const q = performance.now(); log.push({ t: q, d: c.distanceTo(last), eye: +c.distanceTo(V.walker.pos).toFixed(2), fall: V.walker.falling || V.walker.wrecked, air: V.air.on, inside: V.solid(c.x, c.y - 0.05, c.z), through: !V.clear(last, c), hidden: !V.clear(V.aimAt, c, 0.9), v: c.distanceTo(last) / Math.max(1e-3, (q - t) / 1000) }); last = c.clone(); t = q; if (!stopLog) requestAnimationFrame(f); }; f(); });
    const fell = await page.waitForFunction(() => window.venus.walker.falling, null, { timeout: 40000, polling: 30 }).then(() => true, () => false);
    for (let k = 0; k < 6; k++) { await page.screenshot({ path: `${out}/${n}_${k}.jpg`, type: 'jpeg', quality: 85 }); await page.waitForTimeout(k < 4 ? 250 : 1500); }
    const r = await page.evaluate(() => { stopLog = true; const l = log.filter((q) => q.fall); const c = (k) => l.filter((q) => q[k]).length; return { frames: l.length, inside: c('inside'), through: c('through'), hidden: c('hidden'), air: c('air'), end: log.at(-1).air, fast: log.map((q, i) => [i, q]).filter(([, q]) => q.v > 20).slice(0, 14).map(([i, q]) => [i, q.fall ? 'F' : '-', q.air ? 'A' : '-', +q.d.toFixed(2), q.eye].join(' ')),  vmax: +Math.max(...log.map((q) => q.v)).toFixed(1) }; });
    console.log(n, JSON.stringify({ fell, ...r }));
    if (!fell || r.inside || r.through) { bad++; console.log('FAIL', n); }
    n++;
  }
} finally { await ctx.close(); }
console.log(bad ? `bad ${bad}` : 'ok');
