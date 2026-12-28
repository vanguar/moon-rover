// Views of the landforms of the Venus patch, and the walker sent across each: node tools/venus-places.mjs [folder] [name ...]
// (dev server: npm run venus). Localhost only, outside addresses blocked.
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const out = process.argv[2] ?? 'raw_data/venus/places', only = process.argv.slice(3);
mkdirSync(out, { recursive: true });
// from -> to across the place, camera height
const PLACES = {
  hill: [[14, 46], [50, 100]], dunes: [[-42, 36], [-90, 54]], blocks: [[-38, -8], [-90, -20]], channel: [[2, -36], [14, -88]], pits: [[70, 2], [112, 14]],
  cliffs: [[-24, 84], [-35, 106]], cleft: [[-35, 106], [-50, 140]],
};
const ctx = await chromium.launchPersistentContext('raw_data/venus/profile', {
  headless: true, channel: 'chrome', viewport: { width: 1280, height: 720 },
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
    '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-first-run'],
});
let bad = 0;
try {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { bad++; console.log('ERROR', e.message); });
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && console.log(m.type(), m.text().slice(0, 800)));
  const t0 = Date.now();
  await page.goto('http://localhost:5195/venus.html');
  await page.waitForFunction(() => window.venus?.isReady(), null, { timeout: 90000 });
  console.log('ready after', Date.now() - t0, 'ms');
  await page.click('#stroll');
  await page.evaluate(() => window.venus.setRatio(1));
  const settle = async () => { await page.waitForTimeout(500); await page.waitForFunction(() => window.venus.isReady(), null, { timeout: 60000 }); await page.waitForTimeout(300); };
  if (!only.length || only.includes('horizon'))
    for (const [k, yaw] of [['shield', Math.atan2(430, -760)], ['ridges', Math.atan2(-0.8, 0.6)]]) {
      await page.evaluate((yaw) => { window.venus.setFree(true); Object.assign(window.venus.view, { x: 6, z: 6, h: 2, yaw, pitch: 0 }); }, yaw);
      await settle();
      await page.screenshot({ path: `${out}/${k}.jpg`, type: 'jpeg', quality: 88 });
    }
  for (const [name, [a, b]] of Object.entries(PLACES)) {
    if (only.length && !only.includes(name)) continue;
    const yaw = Math.atan2(b[0] - a[0], b[1] - a[1]);
    await page.evaluate(([a, yaw]) => { window.venus.setFree(true); Object.assign(window.venus.view, { x: a[0], z: a[1], h: 4, yaw: yaw + Math.PI, pitch: -0.12 }); }, [a, yaw]);
    await settle();
    await page.screenshot({ path: `${out}/${name}.jpg`, type: 'jpeg', quality: 88 });
    await page.evaluate(([a, yaw]) => { const V = window.venus; V.setFree(false); V.stones.focus(a[0], a[1]); V.walker.place(a[0], a[1], yaw); Object.assign(V.orbit, { yaw: 0.5, pitch: 0.28, dist: 5 }); }, [a, yaw]);
    await settle();
    // Simulated by the clock of the page; steered at the far side like a player would.
    const r = await page.evaluate(([a, b]) => new Promise((res) => {
      const V = window.venus, w = V.walker, t0 = performance.now(), dts = [];
      let last = t0, tilt = 1, low = 9, stuck = 0, far = 1e9, lo = 1e9, hi = -1e9, shot = false;
      V.keys.add('KeyW'); V.keys.add('ShiftLeft');
      const f = (now) => {
        dts.push(now - last); last = now;
        const dx = b[0] - w.pos.x, dz = b[1] - w.pos.z, d = Math.hypot(dx, dz);
        const e = Math.atan2(Math.sin(Math.atan2(dx, dz) - w.yaw), Math.cos(Math.atan2(dx, dz) - w.yaw));
        V.keys.delete('KeyA'); V.keys.delete('KeyD');
        if (Math.abs(e) > 0.1) V.keys.add(e > 0 ? 'KeyA' : 'KeyD');
        tilt = Math.min(tilt, 1 - 2 * (w.quat.x ** 2 + w.quat.z ** 2));
        low = Math.min(low, w.pos.y - 0.42 - V.stones.surface(w.pos.x, w.pos.z));
        lo = Math.min(lo, w.pos.y); hi = Math.max(hi, w.pos.y);
        if (d < far - 0.3) { far = d; stuck = now; }
        if (d < 2 || now - t0 > 75000 || (stuck && now - stuck > 15000)) {
          V.keys.clear(); dts.shift(); dts.sort((x, y) => x - y);
          return res(`left to go ${d.toFixed(1)} of ${Math.hypot(b[0] - a[0], b[1] - a[1]).toFixed(0)} m in ${((now - t0) / 1000).toFixed(0)} s, climbed ${(hi - lo).toFixed(1)} m, tilt max ${(Math.acos(tilt) * 57.3).toFixed(0)} deg, belly clearance ${low.toFixed(2)} m | frame ms median ${dts[dts.length >> 1].toFixed(1)}, 99% ${dts[Math.floor(dts.length * 0.99)].toFixed(1)}, worst ${dts.at(-1).toFixed(0)}`);
        }
        requestAnimationFrame(f);
      };
      requestAnimationFrame(f);
    }), [a, b]);
    console.log(name.padEnd(8), r);
    await page.screenshot({ path: `${out}/${name}-walk.jpg`, type: 'jpeg', quality: 88 });
  }
  console.log('seen:', await page.evaluate(() => [...window.venus.seen].join(' ')));
} catch (e) { bad++; console.log('FAIL', e.message); } finally { await ctx.close(); }
process.exit(bad ? 1 : 0);
