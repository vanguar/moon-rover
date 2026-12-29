// The autopilot goes from place to place, across cliffs' feet, up the plateau and through the maze; the camera button.
// (dev server: npm run venus): node tools/venus-autopilot.mjs [phone]. Localhost only.
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
const out = 'raw_data/venus/auto', phone = process.argv.includes('phone'); mkdirSync(out, { recursive: true });
let bad = 0; const check = (ok, s) => { console.log(ok ? 'ok  ' : 'FAIL', s); if (!ok) bad++; };
const ctx = await chromium.launchPersistentContext('raw_data/venus/profile', { headless: true, channel: 'chrome', viewport: phone ? { width: 400, height: 860 } : { width: 1280, height: 720 }, hasTouch: phone, isMobile: phone, ...(phone && { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36' }), args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', '--disable-background-networking', '--no-first-run'] });
try {
  const page = await ctx.newPage(); page.on('pageerror', (e) => check(false, e.message));
  await page.goto('http://localhost:5195/venus.html'); await page.waitForFunction(() => window.venus?.isReady(), null, { timeout: 120000 }); await page.click('#stroll');
  await page.evaluate(() => { while (!window.venus.canyon.built) window.venus.canyon.build(-60, -140, 500); window.venus.falls.nextIn = 1e9; });
  // Buttons.
  await page.evaluate(() => { window.venus.orbit.yaw = 2.5; window.venus.orbit.pitch = 1; });
  await page.waitForTimeout(500); await page.click('#align'); await page.waitForTimeout(1800);
  check(await page.evaluate(() => Math.abs(window.venus.orbit.yaw) < 0.02), 'the camera is behind again');
  await page.click('#auto'); await page.waitForTimeout(8000);
  check(await page.evaluate(() => window.venus.autopilot.on && window.venus.walker.vel.length() > 0.2), `the autopilot goes ${await page.evaluate(() => JSON.stringify([window.venus.autopilot.on, window.venus.autopilot.path.length, window.venus.walker.vel.length(), document.getElementById('fact').textContent, document.getElementById('goal')?.textContent]))}`); await page.screenshot({ path: `${out}/${phone ? 'phone' : 'desk'}.jpg`, type: 'jpeg' });
  await page.keyboard.down('KeyD'); await page.waitForTimeout(200); await page.keyboard.up('KeyD');
  check(!(await page.evaluate(() => window.venus.autopilot.on)), 'a hand on the controls takes over');
  if (phone) for (const [w, h] of [[400, 860], [360, 720], [860, 400]]) {
    await page.setViewportSize({ width: w, height: h }); await page.waitForTimeout(400);
    const hit = await page.evaluate(() => { document.body.classList.add('mission', 'voice'); const B = (s) => [...document.querySelectorAll(s)].map((e) => e.getBoundingClientRect()).filter((r) => r.width), all = [...B('#helm button').map((r) => ['helm', r]), ...B('#stick').map((r) => ['stick', r]), ...B('#keys button').map((r) => ['keys', r]), ...B('#worlds').map((r) => ['worlds', r]), ...B('#mission').map((r) => ['mission', r]), ...B('#tale-map').map((r) => ['map', r])], o = [];
      for (let i = 0; i < all.length; i++) for (let j = 0; j < i; j++) { const [a, p] = all[i], [b, q] = all[j]; if (a !== b && !(a === 'map' && b === 'mission') && p.left < q.right - 1 && q.left < p.right - 1 && p.top < q.bottom - 1 && q.top < p.bottom - 1) o.push(`${a}/${b}`); if (p.right > innerWidth + 1 || p.left < -1) o.push(`${a} out`); }
      return [...new Set(o)]; });
    check(!hit.length, `${w}x${h}: nothing overlaps ${hit}`); await page.screenshot({ path: `${out}/phone-${w}.jpg`, type: 'jpeg' });
    await page.evaluate(() => document.body.classList.remove('mission', 'voice'));
  }
  // Ways: from, to, within a passage at the start.
  const only = process.argv.find((a) => a.startsWith('only='))?.slice(5).split(',').map(Number);
  const ways = phone ? [] : [[3.6, 5.2, -22, -50], [-22, -50, -92, -8], [-92, -8, -76, -103], [-160, -121, -138, -78, 1], [-138, -76, -164, -127, 1], [-162, -128, -92, -8, 1], [3.6, 5.2, -48, 130], [60, -10, 6, -137], [-35, 95, 40, 88]];
  for (const [x, z, a, b, low] of ways.filter((_, i) => !only || only.includes(i))) {
    const r = await page.evaluate(([x, z, a, b, low, stones]) => new Promise((res) => {
      const V = window.venus, w = V.walker, A = V.autopilot; V.keys.clear(); if (!stones) V.falls.nextIn = 1e9;
      w.place(x, z, Math.atan2(a - x, b - z), low ? V.ground.height(x, z) + 1.5 : 1e9); V.stones.focus(x, z);
      let last = performance.now(), t = 0, fell = 0, where = [], was = false, end = '', len = 0, px = x, pz = z; const t0 = performance.now(); const way = A.plan(w.pos.x, w.pos.y, w.pos.z, a, b), plan = performance.now() - t0;
      A.set(false);
      const f = (n) => { const dt = Math.min(0.1, (n - last) / 1000); last = n; t += dt; len += Math.hypot(w.pos.x - px, w.pos.z - pz); px = w.pos.x; pz = w.pos.z;
        if (w.falling && !was) { fell++; where.push([+w.pos.x.toFixed(0), +w.pos.z.toFixed(0)]); } was = w.falling;
        if (!w.falling) { const g = A.steer(dt, w.pos, w.yaw, { x: a, z: b, r: 3 }); if (typeof g === 'string') end = g; else drive = { fwd: g.fwd * 1.3, side: 0, turn: g.turn * 0.55 }; }
        if (end || t > 260 || w.wrecked) { clearInterval(0); V.walker.update = up; res({ end: w.wrecked ? 'wrecked' : end || 'late', t: +t.toFixed(0), len: +len.toFixed(0), where, way: way?.length, plan: +plan.toFixed(0), fell, at: [+w.pos.x.toFixed(0), +w.pos.z.toFixed(0)] }); } else requestAnimationFrame(f); };
      let drive = { fwd: 0, side: 0, turn: 0 }; const up = w.update; w.update = function (dt) { const c = drive; w.cmd = c; V.avoid(); up.call(w, dt); };
      requestAnimationFrame(f);
    }), [x, z, a, b, low, process.argv.includes('stones')]);
    check(r.end === 'arrived', `${x},${z} -> ${a},${b}: ${JSON.stringify(r)}`);
  }
} catch (e) { check(false, e.message); } finally { await ctx.close(); }
console.log(bad ? `bad ${bad}` : 'all ok');
process.exit(bad ? 1 : 0);
