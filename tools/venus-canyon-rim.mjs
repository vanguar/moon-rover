// From the land into the river, all along both banks and the mouth: the walker gets in (down or by a fall), nothing invisible holds it.
// node tools/venus-canyon-rim.mjs. The walk is computed, not played. Localhost only.
import { chromium } from 'playwright';
const ctx = await chromium.launchPersistentContext('raw_data/venus/profile-rim', { headless: true, channel: 'chrome', viewport: { width: 640, height: 360 }, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', '--no-first-run'] });
const page = await ctx.newPage(); let bad = 0, n = 0;
page.on('pageerror', (e) => { bad++; console.log('ERROR', e.message); });
await page.goto('http://localhost:5195/venus.html'); await page.waitForFunction(() => window.venus?.isReady(), null, { timeout: 120000 });
await page.evaluate(() => { const V = window.venus; while (!V.canyon.built) V.canyon.build(-60, -140, 500); });
const from = await page.evaluate(() => { const D = window.venus.riverPlan.riverD, out = []; for (let x = -190; x <= 50; x += 2) for (let z = -190; z <= -100; z += 2) { const d = D(x, z); if (d < 5 || d > 7 || out.some((o) => Math.hypot(o[0] - x, o[1] - z) < 7)) continue; const gx = D(x + 1, z) - D(x - 1, z), gz = D(x, z + 1) - D(x, z - 1), l = Math.hypot(gx, gz) || 1; out.push([x, z, -gx / l, -gz / l]); } return out; });
for (const [x, z, dx, dz] of from) {
  const r = await page.evaluate(([x, z, dx, dz]) => {
    const V = window.venus, w = V.walker, R = V.riverPlan; w.place(x, z, Math.atan2(dx, dz)); const y0 = w.pos.y; let last = [x, z], still = 0, longest = 0, t = 0;
    for (; t < 40; t += 1 / 60) {
      V.stones.focus(w.pos.x, w.pos.z); w.cmd = w.falling ? { fwd: 0, side: 0, turn: 0 } : { fwd: 1.3, side: 0, turn: 0 }; V.avoid(); w.update(1 / 60);
      if (w.falling) return { how: 'fell', t }; if (R.riverD(w.pos.x, w.pos.z) < -3) return { how: 'in', t };
      still += 1 / 60; if (Math.hypot(w.pos.x - last[0], w.pos.z - last[1]) > 0.35) { last = [w.pos.x, w.pos.z]; still = 0; } longest = Math.max(longest, still);
    }
    return { how: 'HELD', t, x: w.pos.x, z: w.pos.z, d: R.riverD(w.pos.x, w.pos.z), drop: R.topAt(w.pos.x, w.pos.z) - R.floorAt(w.pos.x, w.pos.z), y: w.pos.y - R.floorAt(w.pos.x, w.pos.z), cave: R.caveDist(w.pos.x, w.pos.z), longest };
  }, [x, z, dx, dz]);
  n++; if (r.how === 'HELD') { bad++; console.log(x, z, JSON.stringify(r, (_, v) => (typeof v === 'number' ? +v.toFixed(2) : v))); }
}
console.log(`${n} places, held at ${bad}`); await ctx.close();
