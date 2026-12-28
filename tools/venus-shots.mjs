// Shots of the Venus trial patch: node tools/venus-shots.mjs <folder> [name ...]
// (dev server: npx --no-install vite --config vite.venus.config.ts). Localhost only, outside addresses blocked.
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const out = process.argv[2] ?? 'raw_data/venus/shots', only = process.argv.slice(3);
mkdirSync(out, { recursive: true });
const SHOTS = {
  walker: { orbit: { yaw: 2.5, pitch: 0.22, dist: 3.6 } },
  walk: { orbit: { yaw: 0.7, pitch: 0.3, dist: 4.6 }, hold: ['KeyW'], ms: 9000 },
  run: { orbit: { yaw: 1.4, pitch: 0.2, dist: 5 }, hold: ['KeyW', 'ShiftLeft'], ms: 9000 },
  turn: { orbit: { yaw: 0.3, pitch: 0.7, dist: 5 }, hold: ['KeyA', 'KeyW'], ms: 5000 },
  pano: { pano: true },
  lander: { x: 2.6, z: 3.4, h: 1.5, yaw: 0.65, pitch: -0.22 },
  near: { x: 3.4, z: 2.2, h: 0.55, yaw: 2.6, pitch: -0.5 },
  plain: { x: 14, z: -20, h: 1.6, yaw: 2.4, pitch: -0.08 },
  close: { x: 14, z: -20, h: 0.7, yaw: 2.4, pitch: -0.75 },
  slabs: { x: -30, z: 24, h: 1.6, yaw: -0.7, pitch: -0.4 },
  high: { x: 40, z: 60, h: 25, yaw: 0.6, pitch: -0.3 },
  white: { x: 14, z: -20, h: 1.6, yaw: 2.4, pitch: -0.25, white: true },
};
const ctx = await chromium.launchPersistentContext('raw_data/venus/profile', {
  headless: true, channel: 'chrome', viewport: { width: 1600, height: 900 },
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
    '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-first-run'],
});
try {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('ERROR', e.message));
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && console.log(m.type(), m.text().slice(0, 1500)));
  await page.goto('http://localhost:5195/venus.html');
  await page.waitForFunction(() => window.venus, null, { timeout: 60000 });
  console.log(await page.evaluate(() => { const g = document.createElement('canvas').getContext('webgl2'); return g.getParameter(g.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL); }));
  for (const [name, s] of Object.entries(SHOTS)) {
    if (only.length && !only.includes(name)) continue;
    await page.evaluate((v) => {
      const { pano, white, orbit, hold, ms, ...view } = v;
      window.venus.setFree(!orbit);
      Object.assign(window.venus.view, view);
      Object.assign(window.venus.orbit, orbit);
      window.venus.setPano(!!pano);
      window.venus.setWhite(!!white);
    }, s);
    await page.waitForTimeout(400);
    await page.waitForFunction(() => window.venus.isReady(), null, { timeout: 60000 });
    if (s.hold) {
      const stat = () => page.evaluate(() => { const w = window.venus.walker; return { p: w.pos.toArray(), v: w.vel.length(), up: 1 - 2 * (w.quat.x ** 2 + w.quat.z ** 2), legs: w.legs.filter((l) => !l.swing).length }; });
      const a = await stat();
      for (const k of s.hold) await page.keyboard.down(k);
      const log = [];
      for (let t = 0; t < s.ms; t += 500) { await page.waitForTimeout(500); const q = await stat(); log.push(`${q.v.toFixed(2)}/${q.legs}/${q.up.toFixed(3)}`); }
      const b = await stat();
      console.log(name, 'moved', Math.hypot(b.p[0] - a.p[0], b.p[2] - a.p[2]).toFixed(2), 'm; speed/feet/upright', log.join(' '));
    }
    const fps = await page.evaluate(() => new Promise((res) => {
      let n = 0;
      const t0 = performance.now();
      const f = () => (++n < 40 ? requestAnimationFrame(f) : res((40000 / (performance.now() - t0)).toFixed(0)));
      requestAnimationFrame(f);
    }));
    console.log(name, fps, 'fps,', await page.evaluate(() => window.venus.info.render.triangles), 'triangles, pixel ratio', await page.evaluate(() => `${window.venus.ratio().toFixed(2)}, CPU ${window.venus.cpu.ms.toFixed(1)} ms, ${window.venus.info.render.calls} calls`));
    await page.screenshot({ path: `${out}/${name}.jpg`, type: 'jpeg', quality: 88 });
    for (const k of s.hold ?? []) await page.keyboard.up(k);
  }
} finally {
  await ctx.close();
}
