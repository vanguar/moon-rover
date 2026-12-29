// Plays the "127 minutes" mission from start to end as a player on a phone would, by the arrow alone
// (dev server: npm run venus; takes about 14 minutes): node tools/venus-mission.mjs [folder] [run]
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
const out = process.argv[2] ?? 'raw_data/venus/mission', hurry = process.argv[3] === 'run';
mkdirSync(out, { recursive: true });
const ctx = await chromium.launchPersistentContext(`raw_data/venus/mission-profile${hurry ? 2 : ''}`, {
  headless: true, channel: 'chrome', viewport: { width: 412, height: 870 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true,
  userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
    '--disable-extensions', '--disable-background-networking', '--no-first-run'],
});
let bad = 0;
try {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { bad++; console.log('ERROR', e.message); });
  await page.goto('http://localhost:5195/venus.html');
  await page.evaluate(() => localStorage.clear());
  await page.waitForFunction(() => window.venus?.isReady(), null, { timeout: 90000 });
  await page.tap('#go');
  await page.evaluate((hurry) => {
    const V = window.venus, w = V.walker, M = V.mission;
    window.path = 0;
    let lx = w.pos.x, lz = w.pos.z;
    let way = [], goal = '', at = 0;
    const round = (t) => {
      const id = `${t.x},${t.z}`;
      if (id !== goal || performance.now() - at > 8000) { goal = id; at = performance.now(); way = V.autopilot.plan(w.pos.x, w.pos.y, w.pos.z, t.x, t.z) ?? []; }
      while (way.length > 1 && Math.hypot(way[0][0] - w.pos.x, way[0][1] - w.pos.z) < 2.6) way.shift();
      return way.length ? { x: way[0][0], z: way[0][1] } : t;
    };
    const f = () => {
      window.path += Math.hypot(w.pos.x - lx, w.pos.z - lz); lx = w.pos.x; lz = w.pos.z;
      for (const k of ['KeyW', 'KeyA', 'KeyD', 'ShiftLeft']) V.keys.delete(k);
      const t = M.target;
      if (t && M.alive) {
        // (Round what is in the way, as a player would.)
        const d = Math.hypot(t.x - w.pos.x, t.z - w.pos.z), q = d > 7 ? round(t) : t, dx = q.x - w.pos.x, dz = q.z - w.pos.z, e = Math.atan2(Math.sin(Math.atan2(dx, dz) - w.yaw), Math.cos(Math.atan2(dx, dz) - w.yaw));
        if (d > t.r * 0.8) {
          if (Math.abs(e) > 0.1) V.keys.add(e > 0 ? 'KeyA' : 'KeyD');
          if (Math.abs(e) < 1.2) V.keys.add('KeyW');
          if (hurry) V.keys.add('ShiftLeft');
        }
      }
      if (M.state !== 'over') requestAnimationFrame(f);
    };
    requestAnimationFrame(f);
  }, hurry);
  const t0 = Date.now();
  let step = -1, shot = 0, was = [0, 0], still = 0;
  const snap = (n) => page.screenshot({ path: `${out}/${n}.jpg`, type: 'jpeg', quality: 85 });
  for (;;) {
    const s = await page.evaluate(() => { const M = window.venus.mission, w = window.venus.walker; return { state: M.state, step: M.step, min: M.minutes, heat: M.heat, got: M.got, sent: M.sent, work: M.work, x: w.pos.x, z: w.pos.z, path, fps: window.venus.pace.fps, ratio: window.venus.ratio(), t: M.target?.name }; });
    const line = `${((Date.now() - t0) / 1000).toFixed(0)} s  step ${s.step} minute ${s.min.toFixed(0)} heat ${s.heat.toFixed(2)} got ${s.got} sent ${s.sent.toFixed(0)} walked ${s.path.toFixed(0)} m at ${s.x.toFixed(0)},${s.z.toFixed(0)} -> ${s.t} | ${s.fps.toFixed(0)} fps x${s.ratio.toFixed(2)}`;
    if (s.step !== step) { step = s.step; console.log(line); await snap(`step${step}`); shot = 0; }
    if (s.work > 2.5 && !shot) { shot = 1; await snap(`work${step}`); }
    if (s.state === 'dying' && shot < 5) { shot = 5; console.log('dying', line); await page.waitForTimeout(3500); await snap('dying'); }
    if (s.state === 'over') { console.log('over', line); await page.waitForTimeout(700); await snap('over'); console.log(await page.locator('#story-text').textContent()); break; }
    // Stuck on the way?
    if (Math.hypot(s.x - was[0], s.z - was[1]) > 1.5 || !s.t || s.work > 0 || (step === 4 && s.sent > 0)) { was = [s.x, s.z]; still = Date.now(); }
    else if (Date.now() - still > 40000) { bad++; console.log('STUCK', line); await snap('stuck'); break; }
    if (Date.now() - t0 > 1200000) { bad++; console.log('too long', line); break; }
    await page.waitForTimeout(500);
  }
} catch (e) { bad++; console.log('FAIL', e.message); } finally { await ctx.close(); }
process.exit(bad ? 1 : 0);
