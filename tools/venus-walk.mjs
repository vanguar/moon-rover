// Walks the Venus walker for a minute and reports what a player would feel: gait, stability, hitches.
import { chromium } from 'playwright';
const ctx = await chromium.launchPersistentContext('raw_data/venus/profile', {
  headless: true, channel: 'chrome', viewport: { width: 1600, height: 900 },
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-first-run'],
});
try {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('ERROR', e.message));
  await page.goto('http://localhost:5195/venus.html');
  await page.waitForFunction(() => window.venus?.isReady(), null, { timeout: 60000 });
  await page.waitForTimeout(3000);
  for (const [name, keys, ms] of [['stand', [], 5000], ['walk', ['KeyW'], 10000], ['run', ['KeyW', 'ShiftLeft'], 20000], ['turn', ['KeyD'], 6000], ['side', ['KeyQ'], 6000], ['back', ['KeyS'], 6000], ['stop', [], 5000]]) {
    for (const k of keys) await page.keyboard.down(k);
    const r = await page.evaluate((ms) => new Promise((res) => {
      const V = window.venus, w = V.walker, t0 = performance.now(), dts = [], p0 = w.pos.clone();
      let last = t0, tilt = 1, lo = 9, hi = -9, reach = 0, steps = 0, few = 8, up = w.legs.map((l) => l.swing), cpu = 0;
      const f = (now) => {
        dts.push(now - last); last = now;
        tilt = Math.min(tilt, 1 - 2 * (w.quat.x ** 2 + w.quat.z ** 2));
        const h = w.pos.y - V.stones.surface(w.pos.x, w.pos.z);
        lo = Math.min(lo, h); hi = Math.max(hi, h);
        cpu = Math.max(cpu, V.cpu.ms);
        few = Math.min(few, w.legs.filter((l) => !l.swing).length);
        w.legs.forEach((l, i) => { if (l.swing && !up[i]) steps++; up[i] = l.swing; reach = Math.max(reach, Math.hypot(l.x - w.pos.x, l.y - w.pos.y, l.z - w.pos.z)); });
        if (now - t0 < ms) return requestAnimationFrame(f);
        dts.shift(); dts.sort((a, b) => a - b);
        res(`moved ${w.pos.distanceTo(p0).toFixed(1)} m, steps ${steps}, feet down >= ${few}, tilt max ${(Math.acos(tilt) * 57.3).toFixed(1)} deg, hull height ${lo.toFixed(2)}..${hi.toFixed(2)} m, reach ${reach.toFixed(2)} m | frame ms: median ${dts[dts.length >> 1].toFixed(1)}, 99% ${dts[Math.floor(dts.length * 0.99)].toFixed(1)}, worst ${dts.at(-1).toFixed(1)}, CPU ${cpu.toFixed(1)}, ratio ${V.ratio().toFixed(2)}`);
      };
      requestAnimationFrame(f);
    }), ms);
    for (const k of keys) await page.keyboard.up(k);
    console.log(name.padEnd(6), r);
  }
} finally {
  await ctx.close();
}
