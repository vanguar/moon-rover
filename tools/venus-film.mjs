// A short film of Venus, frame by frame on a made-up clock (so it is smooth on any machine):
// npx vite --config vite.venus.config.ts --port 5196, then node tools/venus-film.mjs <folder>
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
const out = process.argv[2] ?? 'raw_data/venus/promo', FPS = 30, N = Math.atan2(0.51, -0.86);
mkdirSync(out, { recursive: true });
// x, z, heading, seconds, orbit at the start and at the end
const CLIPS = {
  arch: [57 - 0.51 * 15, -91 + 0.86 * 15, N, 9, { yaw: -0.5, pitch: 0.05, dist: 8.5 }, { yaw: -0.1, pitch: 0.08, dist: 6.5 }],
  lake: [74, -118, 2.6, 6, { yaw: 0.9, pitch: 0.26, dist: 6.2 }, { yaw: 0.3, pitch: 0.18, dist: 5.2 }],
  slabs: [3, 9, 2.6, 5, { yaw: -2.5, pitch: 0.12, dist: 4 }, { yaw: -1.9, pitch: 0.2, dist: 5 }],
};
const ctx = await chromium.launchPersistentContext('raw_data/venus/profile', { headless: true, channel: 'chrome', viewport: { width: 1920, height: 1080 }, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', '--no-first-run'] });
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('ERROR', e.message));
await page.addInitScript(() => {
  const raf = window.requestAnimationFrame.bind(window), now = performance.now.bind(performance);
  let film = false, t = 0, real = 0, queue = [];
  performance.now = () => (film ? t + Math.min(5, now() - real) : now());
  window.requestAnimationFrame = (f) => (film ? queue.push(f) : raf((s) => (film ? queue.push(f) : f(s))));
  window.film = { start() { t = now(); real = now(); film = true; }, step(ms) { t += ms; real = now(); const q = queue; queue = []; for (const f of q) f(t); return q.length; } };
});
await page.goto('http://localhost:5196/venus.html');
await page.waitForFunction(() => window.venus?.isReady(), null, { timeout: 120000 });
if (await page.locator('#stroll').isVisible()) await page.click('#stroll');
await page.evaluate(() => { window.venus.setRatio(1); window.film.start(); });
await page.waitForTimeout(300);
for (const [name, [x, z, yaw, sec, a, b]] of Object.entries(CLIPS)) {
  await page.evaluate(([x, z, yaw, o]) => { const V = window.venus; V.falls.nextIn = 1e9; V.keys.clear(); V.walker.place(x, z, yaw, V.ground.height(x, z) + 1.5); V.stones.focus(x, z); Object.assign(V.orbit, o); V.aimAt.copy(V.walker.pos); }, [x, z, yaw, a]);
  for (let i = 0; i < 150; i++) { await page.evaluate((i) => { if (i === 90) window.venus.keys.add('KeyW'); window.film.step(1000 / 30); }, i); if (i % 10 === 0) await page.waitForTimeout(60); }
  const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-', '-c:v', 'libx264', '-crf', '16', '-pix_fmt', 'yuv420p', `${out}/film-${name}.mp4`], { stdio: ['pipe', 'inherit', 'inherit'] });
  const n = sec * FPS;
  for (let i = 0; i < n; i++) {
    const url = await page.evaluate(([a, b, k, ms]) => {
      const V = window.venus, e = k * k * (3 - 2 * k);
      for (const p of ['yaw', 'pitch', 'dist']) V.orbit[p] = a[p] + (b[p] - a[p]) * e;
      window.film.step(ms);
      return V.renderer.domElement.toDataURL('image/jpeg', 0.95);
    }, [a, b, i / (n - 1), 1000 / FPS]);
    if (!ff.stdin.write(Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'))) await new Promise((r) => ff.stdin.once('drain', r));
  }
  ff.stdin.end();
  await new Promise((r) => ff.on('close', r));
  console.log(name, n, 'frames', await page.evaluate(() => window.venus.walker.pos.toArray().map((v) => v.toFixed(1)).join(' ')));
}
await ctx.close();
