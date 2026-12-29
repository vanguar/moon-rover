// The walker sent across the broken plain, one heading after another: does it get through, does it fall? node tools/venus-relief.mjs (server as in venus-wind.mjs). Localhost only.
import { chromium } from 'playwright';
let bad = 0; const ctx = await chromium.launchPersistentContext('raw_data/venus/profile', { headless: true, channel: 'chrome', viewport: { width: 640, height: 360 }, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', '--disable-background-networking', '--no-first-run'] });
try {
  const p = await ctx.newPage(); p.on('pageerror', (e) => { console.log('ERROR', e.message); bad++; });
  await p.goto('http://localhost:5195/venus.html'); await p.waitForFunction(() => window.venus?.isReady(), null, { timeout: 120000 }); await p.click('#stroll');
  for (const [x, z, yaw] of [[50, 30, 0.8], [90, 70, 2.4], [130, 100, 3.9], [100, -20, 1.6], [150, 40, 0.2], [-60, 0, -1.6], [-100, 10, 2.8], [-120, -20, -0.7], [-110, 120, 0.9], [20, 160, 2.0]]) {
    await p.evaluate(([x, z, y]) => window.venus.walker.place(x, z, y), [x, z, yaw]); await p.waitForTimeout(1500);
    await p.keyboard.down('KeyW'); await p.keyboard.down('ShiftLeft');
    const r = await p.evaluate(() => new Promise((res) => { const w = window.venus.walker, a = w.pos.clone(), t0 = performance.now(); let fell = 0, lean = 0, way = 0, l = a.clone(); const f = () => { if (w.falling) fell++; lean = Math.max(lean, 2 * (w.quat.x ** 2 + w.quat.z ** 2)); way += l.distanceTo(w.pos); l.copy(w.pos); performance.now() - t0 < 14000 ? requestAnimationFrame(f) : res({ far: a.distanceTo(w.pos), way, fell, lean: Math.acos(1 - lean) * 57.3, wreck: w.wrecked }); }; f(); }));
    await p.keyboard.up('KeyW'); await p.keyboard.up('ShiftLeft');
    const ok = r.far > 6 && !r.fell && !r.wreck; if (!ok) bad++;
    console.log(ok ? 'ok  ' : 'FAIL', `${x},${z} heading ${yaw}: ${r.far.toFixed(1)} m of ${r.way.toFixed(1)}, lean ${r.lean.toFixed(0)}, frames falling ${r.fell}`);
  }
} finally { await ctx.close(); }
console.log(bad ? `bad ${bad}` : 'all ok');
