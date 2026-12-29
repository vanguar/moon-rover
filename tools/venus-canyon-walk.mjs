// The walker goes up the dry river and through each of its caves. (server: node node_modules/vite/bin/vite.js --config vite.venus.config.ts)
// node tools/venus-canyon-walk.mjs [folder] [name ...] [phone]. Localhost only.
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
const out = process.argv[2] ?? 'raw_data/venus/canyonwalk', phone = process.argv.includes('phone'), only = process.argv.slice(3).filter((a) => a !== 'phone');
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
  await page.evaluate(() => { while (!window.venus.canyon.built) window.venus.canyon.build(-60, -140, 500); });
  // Stretches by way points; the last number: seconds allowed.
  const legs = {
    river: [[28, -132], [-4, -141], [-24, -150], [-44, -158], [-62, -157], [-72, -146], 150], caveA: [[-68, -143], [-79, -141.5], [-86, -138.5], [-94, -140], [-101, -143], [-108, -141], [-114, -146], 130],
    upper: [[-114, -146], [-129, -159], [-147, -156], [-163, -144], [-174, -139], 130], loop: [[-75, -138], [-86, -123], [-100, -123], [-109, -134], [-114, -146], 130],
    caveB: [[-35, -70], [-37, -78], [-40, -86], [-43, -95], [-40, -103], [-44, -111], [-41, -119], [-33, -126], [-31, -133], [-35, -140], [-31, -148], 220], caveC: [[-34, -155], [-36.5, -166], [-40, -175], [-49, -181], [-59, -181.5], [-68, -176], [-70, -167], [-67, -157], 170],
    maze: [[-140, -155], [-142, -146], [-141, -139], [-139, -130], [-142, -119], [-138, -108], [-141, -97], [-139, -87], [-138, -78], 200], maze2: [[-112, -141.5], [-121, -140.5], [-129, -139], [-135, -140.5], [-141, -139], 130],
    ring: [[-139, -130], [-133, -128.5], [-127, -129], [-125, -119], [-133, -117.5], [-142, -119], [-148, -118.5], [-154, -121], [-152, -131.5], [-158, -129.5], [-162, -127.5], 220],
  };
  for (const [name, list] of Object.entries(legs)) {
    if (only.length && !only.includes(name)) continue;
    const sec = list.pop(), [ax, az] = list[0], [bx, bz] = list[1], arrive = true;
    await page.evaluate(([x, z, yaw]) => { const V = window.venus; V.keys.clear(); V.walker.place(x, z, yaw, V.ground.height(x, z) + 1.5); V.stones.focus(x, z); Object.assign(V.orbit, { yaw: 0.35, pitch: 0.2, dist: 5 }); }, [ax, az, Math.atan2(bx - ax, bz - az)]);
    await page.waitForTimeout(1500);
    const run = page.evaluate(([list, sec]) => new Promise((res) => {
      const V = window.venus, w = V.walker, c = V.camera.position, t0 = performance.now(), r = { frames: 0, camIn: 0, legIn: 0, deep: 0, hull: 9, fell: 0, d: 0, t: 0, at: 0, still: 0, long: 0, n: 0, sum: 0 };
      let k = 1, last = performance.now();
      V.keys.add('KeyW'); V.keys.add('ShiftLeft');
      const f = () => {
        const now = performance.now(), [bx, bz] = list[k]; r.long = Math.max(r.long, now - last); r.sum += now - last; r.n++; last = now; r.at = k;
        const dx = bx - w.pos.x, dz = bz - w.pos.z, e = Math.atan2(dx, dz) - w.yaw, s = Math.atan2(Math.sin(e), Math.cos(e));
        V.keys.delete('KeyA'); V.keys.delete('KeyD');
        if (Math.abs(s) > 0.08) V.keys.add(s > 0 ? 'KeyA' : 'KeyD');
        r.frames++;
        if (V.masses.dist(c.x, c.y, c.z) < 0.05) r.camIn++;
        r.hull = Math.min(r.hull, V.masses.dist(w.pos.x, w.pos.y, w.pos.z));
        for (const l of w.legs) { const d = V.masses.dist(l.x, l.y + 0.1, l.z); if (d < -0.12) r.legIn++; r.deep = Math.min(r.deep, d); }
        if (w.falling) r.fell++;
        r.d = Math.hypot(dx, dz); r.t = (performance.now() - t0) / 1000;
        if (r.d < 1.5 && k < list.length - 1) k++, r.d = 9;
        if (r.d < 1.5 || r.t > sec) { V.keys.clear(); res(r); } else requestAnimationFrame(f);
      };
      f();
    }), [list, sec]);
    await page.waitForTimeout(9000);
    for (let q = 0; q < 5; q++) { await page.screenshot({ path: `${out}/${name}_${q}.jpg`, type: 'jpeg', quality: 88 }); await page.waitForTimeout(6000); }
    const r = await run;
    await page.screenshot({ path: `${out}/${name}_b.jpg`, type: 'jpeg', quality: 90 });
    console.log(name, JSON.stringify(r, (_, v) => (typeof v === 'number' ? +v.toFixed(2) : v)));
    if (arrive && r.d > 1.5) fail(`${name}: did not arrive`);
    if (r.camIn) fail(`${name}: camera in the rock ${r.camIn}`);
    if (r.hull < 0.3) fail(`${name}: hull in the rock`);
    if (r.deep < -0.35) fail(`${name}: a foot ${-r.deep.toFixed(2)} m in the rock`);
    if (r.fell) fail(`${name}: fell`);
  }
} finally { await ctx.close(); }
console.log(bad ? `bad ${bad}` : 'ok');
