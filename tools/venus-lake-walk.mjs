// The walker goes through the arch, out onto the lake bed and up against a pillar; pieces fall from the caps. (dev server: npm run venus)
// node tools/venus-lake-walk.mjs [folder] [phone]. Localhost only.
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
const out = process.argv[2] ?? 'raw_data/venus/lakewalk', phone = process.argv[3] === 'phone';
mkdirSync(out, { recursive: true });
const ctx = await chromium.launchPersistentContext('raw_data/venus/profile', { headless: true, channel: 'chrome', viewport: phone ? { width: 860, height: 400 } : { width: 1280, height: 720 }, hasTouch: phone, isMobile: phone, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', '--disable-extensions', '--disable-background-networking', '--no-first-run'] });
let bad = 0;
const fail = (s) => { bad++; console.log('FAIL', s); };
try {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => fail(e.message));
  const t0 = Date.now();
  await page.goto('http://localhost:5195/venus.html');
  await page.waitForFunction(() => window.venus?.isReady(), null, { timeout: 120000 });
  console.log('ready after', Date.now() - t0, 'ms');
  await page.click('#stroll');
  // from, to, seconds, whether it must arrive
  const legs = { arch: [50.5, -78, 64, -104, 60, true], lake: [64, -104, 76, -121, 50, true], pillar: [72, -119, 81.5, -126, 25, false], foot: [58, -76, 66.3, -86.5, 25, false] };
  for (const [name, [ax, az, bx, bz, sec, arrive]] of Object.entries(legs)) {
    await page.evaluate(([x, z, yaw]) => { const V = window.venus; V.keys.clear(); V.walker.place(x, z, yaw); V.stones.focus(x, z); Object.assign(V.orbit, { yaw: 0.35, pitch: 0.2, dist: 5 }); }, [ax, az, Math.atan2(bx - ax, bz - az)]);
    await page.waitForTimeout(1500);
    const run = page.evaluate(([bx, bz, sec]) => new Promise((res) => {
      const V = window.venus, w = V.walker, c = V.camera.position, t0 = performance.now(), r = { frames: 0, camIn: 0, legIn: 0, deep: 0, hull: 9, fell: 0, d: 0, t: 0 };
      V.keys.add('KeyW'); V.keys.add('ShiftLeft');
      const f = () => {
        const dx = bx - w.pos.x, dz = bz - w.pos.z, e = Math.atan2(dx, dz) - w.yaw, s = Math.atan2(Math.sin(e), Math.cos(e));
        V.keys.delete('KeyA'); V.keys.delete('KeyD');
        if (Math.abs(s) > 0.08) V.keys.add(s > 0 ? 'KeyA' : 'KeyD');
        r.frames++;
        if (V.lake.dist(c.x, c.y, c.z) < 0.05) r.camIn++;
        r.hull = Math.min(r.hull, V.lake.dist(w.pos.x, w.pos.y, w.pos.z));
        for (const l of w.legs) { const d = V.lake.dist(l.x, l.y + 0.1, l.z); if (d < -0.12) r.legIn++; r.deep = Math.min(r.deep, d); }
        if (w.falling) r.fell++;
        r.d = Math.hypot(dx, dz); r.t = (performance.now() - t0) / 1000;
        if (r.d < 1.2 || r.t > sec) { V.keys.clear(); res(r); } else requestAnimationFrame(f);
      };
      f();
    }), [bx, bz, sec]);
    await page.waitForTimeout(3000);
    if (name === 'arch') await page.evaluate(() => { for (let k = 0; k < 4; k++) window.venus.lake.shed(-1); });
    await page.waitForTimeout(700);
    await page.screenshot({ path: `${out}/${name}_a.jpg`, type: 'jpeg', quality: 90 });
    const r = await run;
    await page.screenshot({ path: `${out}/${name}_b.jpg`, type: 'jpeg', quality: 90 });
    console.log(name, JSON.stringify(r, (_, v) => (typeof v === 'number' ? +v.toFixed(2) : v)));
    if (arrive && r.d > 1.2) fail(`${name}: did not arrive`);
    if (!arrive && r.d < 1.2) fail(`${name}: went into the rock`);
    if (r.camIn) fail(`${name}: camera in the rock ${r.camIn}`);
    if (r.hull < 0.3) fail(`${name}: hull in the rock`);
    if (r.deep < -0.35) fail(`${name}: a foot ${-r.deep.toFixed(2)} m in the rock`);
    if (r.fell) fail(`${name}: fell`);
  }
} finally { await ctx.close(); }
console.log(bad ? `bad ${bad}` : 'ok');
