// Plays "The voice from under the clouds" from start to end (dev server: npm run venus; 8-15 minutes). Localhost only.
// node tools/venus-voice.mjs [take|leave|stay] [walk|run] [phone] [from=trail|way|find]
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
const args = process.argv.slice(2), end = args.find((a) => ['take', 'leave', 'stay'].includes(a)) ?? 'take', hurry = !args.includes('walk'), phone = args.includes('phone'), from = args.find((a) => a.startsWith('from='))?.slice(5);
const out = `raw_data/venus/voice/${end}${phone ? '-phone' : ''}`;
mkdirSync(out, { recursive: true });
const ctx = await chromium.launchPersistentContext(`raw_data/venus/voice-profile-${end}${phone ? '-phone' : ''}`, {
  headless: true, channel: 'chrome', viewport: phone ? { width: 412, height: 870 } : { width: 1280, height: 720 }, isMobile: phone, hasTouch: phone, ...(phone && { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36' }),
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', '--disable-extensions', '--disable-background-networking', '--no-first-run'],
});
let bad = 0;
const fail = (...s) => { bad++; console.log('FAIL', ...s); };
try {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => fail(e.message));
  page.on('crash', () => fail('the tab crashed'));
  await page.goto('http://localhost:5195/venus.html');
  await page.evaluate(() => { localStorage.removeItem('venus-voice'); localStorage.setItem('moon-rover-settings', '{"lang":"ru"}'); });
  await page.reload();
  await page.waitForFunction(() => window.venus?.isReady(), null, { timeout: 90000 });
  const snap = (n) => page.screenshot({ path: `${out}/${n}.jpg`, type: 'jpeg', quality: 86 });
  await snap('0-menu');
  await page.click('#go2'); await snap('0-intro');
  await page.click('#go');
  if (await page.evaluate(() => window.venus.voice.state) !== 'run') fail('did not start');
  await page.evaluate(([hurry, from]) => {
    const V = window.venus, w = V.walker, S = V.voice;
    // The way a player would find: by the arrow while there is one, then from trace to trace, then by the signal alone.
    const trace = [[-90, -101], [-108, -101], [-127, -114], [-141, -120], [-161.5, -123.5]], down = [[-157, -113], [-151, -104], [-150, -92], [-148, -80], [-140, -74]];
    if (from) {
      S.bearings.push({ x: -22, z: -50, yaw: -2.06 }, { x: -92, z: -8, yaw: -2.6 }, { x: -76, z: -103, yaw: -1.83 });
      S.stage = 'trail';
      const [x, z] = from === 'trail' ? [-76, -103] : from === 'way' ? [-157, -120] : [-138, -74];
      if (from === 'find') { S.stage = 'way'; for (const q of ['cloth', 'lid', 'track', 'hole']) S.finds.add(q); }
      w.place(x, z, -1.7);
    }
    const st = (window.st = { falls: 0, frames: 0, sum: 0, long: 0, over50: 0, hits: 0, at: null });
    const struck = S.struck.bind(S); S.struck = (h) => { st.hits++; struck(h); };
    let k = 0, last = performance.now(), fell = false;
    const near = (l) => { while (k < l.length - 1 && Math.hypot(l[k][0] - w.pos.x, l[k][1] - w.pos.z) < 3) k++; return { x: l[k][0], z: l[k][1] }; };
    // (Between the heights round the steep banks, by the way the autopilot would take.)
    let way = [], goal = '', at = 0;
    const round = (t) => {
      if (Math.hypot(t.x - w.pos.x, t.z - w.pos.z) < 7) return { x: t.x, z: t.z, last: true };
      const id = `${t.x},${t.z}`;
      if (id !== goal || performance.now() - at > 8000) { goal = id; at = performance.now(); way = V.autopilot.plan(w.pos.x, w.pos.y, w.pos.z, t.x, t.z) ?? []; }
      while (way.length > 1 && Math.hypot(way[0][0] - w.pos.x, way[0][1] - w.pos.z) < 2.6) way.shift();
      return way.length ? { x: way[0][0], z: way[0][1] } : { x: t.x, z: t.z };
    };
    let was = '';
    const f = (now) => {
      const dt = now - last; last = now; st.frames++; st.sum += dt; st.long = Math.max(st.long, dt); if (dt > 50) st.over50++;
      if (w.falling && !fell) st.falls++; fell = w.falling;
      for (const c of ['KeyW', 'KeyA', 'KeyD', 'ShiftLeft']) V.keys.delete(c);
      const u = V.riverPlan.caveDist(w.pos.x, w.pos.z) < 1.5 && w.pos.y < V.riverPlan.floorAt(w.pos.x, w.pos.z) + 3;
      if (S.stage !== was) { was = S.stage; k = 0; }
      let to = null, stop = 0;
      if (S.stage === 'bear') { to = S.target && round(S.target); stop = to === null || to.last ? 4 : 0; } else if (S.stage === 'trail') to = near(trace); else if (S.stage === 'way') to = near(down);
      else if (S.stage === 'find') { to = S.toward; stop = Math.hypot(S.toward.x + 165.3, S.toward.z + 125.7) < 0.1 ? 2.9 : 0; } else if (S.stage === 'back') { to = S.target; stop = u ? 0 : 5; }
      if (to && S.alive) {
        const dx = to.x - w.pos.x, dz = to.z - w.pos.z, d = Math.hypot(dx, dz);
        let go = d > stop, a = Math.atan2(dx, dz);
        if (S.stage === 'bear' && !go) a = Math.atan2(S.toward.x - w.pos.x, S.toward.z - w.pos.z);
        const e = Math.atan2(Math.sin(a - w.yaw), Math.cos(a - w.yaw));
        if (Math.abs(e) > (go ? 0.09 : 0.06) && (go || S.stage === 'bear')) V.keys.add(e > 0 ? 'KeyA' : 'KeyD');
        if (go && Math.abs(e) < 1) { V.keys.add('KeyW'); if (hurry) V.keys.add('ShiftLeft'); }
      }
      if (S.state !== 'over') requestAnimationFrame(f);
    };
    requestAnimationFrame(f);
  }, [hurry, from]);
  const t0 = Date.now();
  let key = '', at = [0, 0], since = Date.now(), text = '', chosen = false, later = 0;
  for (let n = 0; ; n++) {
    const s = await page.evaluate(() => { const S = window.venus.voice, w = window.venus.walker; return { state: S.state, stage: S.stage, finds: S.finds.size, bear: S.bearings.length, heat: S.heat, got: S.got, sent: S.sent, level: S.level, x: w.pos.x, z: w.pos.z, y: w.pos.y, sun: window.venus.sun.phase, lamp: window.venus.lampOn(), text: document.getElementById('fact').textContent, step: document.getElementById('m-step').textContent }; });
    const line = `${((Date.now() - t0) / 1000).toFixed(0)} s ${s.stage} bearings ${s.bear} finds ${s.finds} heat ${s.heat.toFixed(2)} level ${s.level.toFixed(2)} got ${s.got} sent ${s.sent.toFixed(0)} at ${s.x.toFixed(0)},${s.z.toFixed(0)} y ${s.y.toFixed(0)} sun ${s.sun.toFixed(2)} lamp ${s.lamp}`;
    if (s.text !== text) { text = s.text; console.log('  "' + text.slice(0, 90) + '"'); }
    const now = `${s.state}-${s.stage}-${s.bear}-${s.finds}`;
    if (now !== key) { key = now; console.log(line); later = Date.now() + 1500; }
    if (later && Date.now() > later) { later = 0; await snap(key); }
    if (s.stage === 'choose' && !chosen) { chosen = true; await page.waitForTimeout(1200); await snap('choice'); await page.click('#' + end); }
    if (s.stage === 'back' && n % 12 === 0 && s.sent === 0) await snap(`way-back-${n}`);
    if (s.state === 'over') { console.log('over', line); await page.waitForTimeout(800); await snap('over'); console.log(await page.locator('#story-title').textContent(), '|', await page.locator('#story-text').textContent()); break; }
    if (Math.hypot(s.x - at[0], s.z - at[1]) > 1.2 || s.stage === 'choose' || s.stage === 'stay' || /%/.test(s.step) || s.sent > 0) { at = [s.x, s.z]; since = Date.now(); }
    else if (Date.now() - since > 40000) { fail('stuck', line); await snap('stuck'); break; }
    if (Date.now() - t0 > 1500000) { fail('too long', line); break; }
    await page.waitForTimeout(500);
  }
  const r = await page.evaluate(() => ({ ...window.st, ends: localStorage.getItem('venus-voice') }));
  console.log(`falls ${r.falls}, struck ${r.hits}, frame mean ${(r.sum / r.frames).toFixed(1)} ms, longest ${r.long.toFixed(0)}, over 50 ms: ${r.over50} of ${r.frames}, endings ${r.ends}`);
  if (!(r.ends ?? '').includes(end)) fail('the ending was not reached');
} catch (e) { fail(e.message); } finally { await ctx.close(); }
console.log(bad ? `bad ${bad}` : 'all ok');
process.exit(bad ? 1 : 0);
