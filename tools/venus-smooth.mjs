// Is the picture smooth: time between frames on a walk and a run over the plain, nothing locked. node tools/venus-smooth.mjs (server as in venus-wind.mjs). Localhost only.
import { chromium } from 'playwright';
const ctx = await chromium.launchPersistentContext('raw_data/venus/profile', { headless: true, channel: 'chrome', viewport: { width: 1280, height: 720 }, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', '--disable-background-networking', '--no-first-run'] });
try {
  const p = await ctx.newPage(); p.on('pageerror', (e) => console.log('ERROR', e.message));
  await p.goto('http://localhost:5195/venus.html'); await p.waitForFunction(() => window.venus?.isReady(), null, { timeout: 120000 }); await p.click('#stroll'); await p.waitForTimeout(4000);
  for (const [name, x, z, yaw, keys] of [['walk', 20, 20, 0.9, ['KeyW']], ['run', -45, 0, -1.6, ['KeyW', 'ShiftLeft']], ['rough', 80, 60, 1.0, ['KeyW', 'ShiftLeft']], ['blocks', -60, -14, -1.6, ['KeyW']]]) {
    await p.evaluate(([x, z, y]) => window.venus.walker.place(x, z, y), [x, z, yaw]); await p.waitForTimeout(4000);
    for (const k of keys) await p.keyboard.down(k);
    const r = await p.evaluate(() => new Promise((res) => { const d = [], a = window.venus.walker.pos.clone(); let l = performance.now(); const t0 = l, f = (t) => { const q = performance.now(); d.push(q - l); l = q; q - t0 < 14000 ? requestAnimationFrame(f) : (d.sort((a, b) => a - b), res({ mean: 14000 / d.length, p50: d[d.length >> 1], p99: d[Math.floor(d.length * 0.99)], max: d.at(-1), over50: d.filter((v) => v > 50).length, ratio: window.venus.ratio(), moved: a.distanceTo(window.venus.walker.pos) })); }; requestAnimationFrame(f); }));
    for (const k of keys) await p.keyboard.up(k);
    console.log(name.padEnd(7), Object.entries(r).map(([k, v]) => `${k} ${v.toFixed(k === 'ratio' ? 2 : 1)}`).join(', '));
  }
} finally { await ctx.close(); }
