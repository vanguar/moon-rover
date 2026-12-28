// The walker sent over the brink of the cliff, and off a low part of it (dev server: npm run venus): node tools/venus-fall.mjs [folder]
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
const out = process.argv[2] ?? 'raw_data/venus/fall';
mkdirSync(out, { recursive: true });
const ctx = await chromium.launchPersistentContext('raw_data/venus/profile', { headless: true, channel: 'chrome', viewport: { width: 1280, height: 720 }, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', '--disable-extensions', '--disable-background-networking', '--no-first-run'] });
let bad = 0;
try {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { bad++; console.log('ERROR', e.message); });
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && !/404/.test(m.text()) && console.log(m.text().slice(0, 1200)));
  await page.goto('http://localhost:5195/venus.html');
  await page.waitForFunction(() => window.venus?.isReady(), null, { timeout: 90000 });
  await page.click('#stroll');
  // a, b in the cliff's frame: from the plateau toward the edge; the last one is a low end of the scarp.
  for (const [name, a, b, broken] of [['brink', -13, 6.5, true], ['nose', 12, 7, true], ['low', -33, 11, false]]) {
    const tx = 0.894, tz = 0.447, x = -36 + a * tx - b * tz, z = 108 + a * tz + b * tx;
    await page.evaluate(([x, z, yaw]) => { const V = window.venus; V.falls.nextIn = 1e9; V.setRatio(1); V.walker.place(x, z, yaw); V.stones.focus(x, z); Object.assign(V.orbit, { yaw: 1.2, pitch: 0.2, dist: 6 }); }, [x, z, Math.atan2(tz, -tx)]);
    await page.waitForTimeout(1500);
    await page.waitForFunction(() => window.venus.isReady());
    await page.evaluate(() => { const V = window.venus; window.track = []; window.t0 = performance.now(); const f = () => { const w = V.walker; track.push([((performance.now() - t0) / 1000).toFixed(2), w.pos.y.toFixed(2), V.cliffDist(w.pos.x, w.pos.z).toFixed(1), w.vel.length().toFixed(1), w.legs.filter((l) => l.hangs).length, w.falling, w.wrecked]); if (track.length < 3000) requestAnimationFrame(f); }; f(); V.keys.add('KeyW'); });
    await page.screenshot({ path: `${out}/${name}0.jpg`, type: 'jpeg', quality: 88 });
    const fell = await page.waitForFunction(() => window.venus.walker.falling || window.venus.walker.legs.some((l) => l.hangs), null, { timeout: 25000, polling: 30 }).then(() => true, () => false);
    await page.screenshot({ path: `${out}/${name}1.jpg`, type: 'jpeg', quality: 88 });
    await page.waitForFunction(() => window.venus.walker.falling, null, { timeout: 15000, polling: 30 }).catch(() => 0);
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${out}/${name}2.jpg`, type: 'jpeg', quality: 88 });
    await page.waitForTimeout(4500);
    await page.evaluate(() => window.venus.keys.clear());
    await page.screenshot({ path: `${out}/${name}3.jpg`, type: 'jpeg', quality: 88 });
    const r = await page.evaluate(() => { const w = window.venus.walker, k = track.findIndex((q) => q[5]); const s = track; track = []; return { at: k < 0 ? null : s[k].join(' '), end: s.at(-1).join(' '), worst: Math.max(...s.map((q) => +q[3])), wrecked: w.wrecked, up: w.legs.length, over: window.venus.stones.surface(w.pos.x, w.pos.z), y: w.pos.y, nan: Number.isNaN(w.pos.x) }; });
    console.log(name, JSON.stringify(r));
    if (!fell || (!broken && r.wrecked) || r.nan || r.y < r.over - 0.3) { bad++; console.log('FAIL', name); }
    // (It may come through whole; then it gets up by itself.)
    if (!r.wrecked && !(await page.waitForFunction(() => window.venus.walker.wrecked || (!window.venus.walker.falling && window.venus.walker.upright > 0.8), null, { timeout: 45000 }).then(() => true, () => false))) { bad++; console.log('FAIL stays down', name); }
    if (await page.evaluate(() => window.venus.walker.wrecked)) {
      await page.waitForSelector('#story.on', { timeout: 12000 });
      console.log(await page.locator('#story-title').textContent());
      await page.click('#stroll');
    }
  }
  // In the mission: what has been gathered is sent as far as the wreck still can.
  const seen = new Set();
  for (const [name, got, roll] of [['saved', 55, 0], ['part', 140, 0], ['no link', 55, 1], ['nothing yet', 0, 0]]) {
    await page.evaluate(([got, roll]) => { const V = window.venus, M = V.mission; M.start(); V.falls.nextIn = 1e9; M.step = 3; M.got = got; M.sent = 0;
      const a = -13, b = roll ? 8 : 5, tx = 0.894, tz = 0.447; V.walker.place(-36 + a * tx - b * tz, 108 + a * tz + b * tx, Math.atan2(tz, -tx));
      // (How it lands is chance: the wreck is laid as the case needs it.)
      const fell = V.walker.onFallen; V.walker.onFallen = (w, k) => { V.walker.onFallen = fell; if (roll) V.walker.quat.set(1, 0, 0, 0); else V.walker.quat.set(0, 0, 0, 1); fell(w, k); };
      Object.assign(V.orbit, { yaw: 0.6, pitch: 0.25, dist: 6 }); V.keys.add('KeyW'); }, [got, roll]);
    await page.waitForFunction(() => window.venus.walker.falling, null, { timeout: 40000 });
    await page.evaluate(() => { const f = window.venus.walker.fall; if (f) f.worst = 9; }); // (broken for certain)
    await page.waitForFunction(() => window.venus.walker.wrecked && window.venus.mission.state === 'dying', null, { timeout: 40000 });
    await page.evaluate(() => window.venus.keys.clear());
    await page.waitForTimeout(3600);
    await page.screenshot({ path: `${out}/sos-${name.replace(/ /g, '')}.jpg`, type: 'jpeg', quality: 88 });
    await page.waitForSelector('#story.on', { timeout: 25000 });
    const title = await page.locator('#story-title').textContent();
    seen.add(title);
    console.log(`${name}: ${title} | ${await page.locator('#story-text').textContent()}`);
    if ((title === 'Миссия провалена' || title === 'Mission failed') !== (got > 0 && !roll)) { bad++; console.log('FAIL', name); }
  }
  await page.screenshot({ path: `${out}/failed.jpg`, type: 'jpeg', quality: 88 });
} catch (e) { bad++; console.log('FAIL', e.message); } finally { await ctx.close(); }
process.exit(bad ? 1 : 0);
