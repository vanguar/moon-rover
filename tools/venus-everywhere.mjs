// The autopilot everywhere, faster than life (no drawing): every place there and back, through the arch both ways, between the
// pillars, and random ways over the whole map. Dev server on 5195 (vite --config vite.venus.config.ts), then
//   node tools/venus-everywhere.mjs [pace=1.3] [seed=1] [random=24] [only=text] [why]
import { chromium } from 'playwright';
const arg = (k, d) => process.argv.find((a) => a.startsWith(`${k}=`))?.slice(k.length + 1) ?? d;
const pace = +arg('pace', 1.3), seed = +arg('seed', 1), many = +arg('random', 24), only = arg('only', '');
const ctx = await chromium.launchPersistentContext('raw_data/venus/ev-profile', { headless: true, channel: 'chrome', viewport: { width: 640, height: 360 }, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', '--disable-background-networking', '--disable-component-update', '--no-first-run'] });
let bad = 0, n = 0;
try {
  const page = await ctx.newPage(); page.on('pageerror', (e) => { bad++; console.log('ERROR', e.message); });
  await page.addInitScript(() => { const raf = window.requestAnimationFrame.bind(window); window.requestAnimationFrame = (f) => raf(function g(t) { if (window.__hold) raf(g); else f(t); }); });
  await page.goto(`http://localhost:${process.env.PORT ?? 5195}/venus.html`); await page.waitForFunction(() => window.venus?.isReady(), null, { timeout: 120000 }); await page.click('#stroll');
  const ways = await page.evaluate(([many, seed]) => {
    const V = window.venus; window.__hold = true; while (!V.canyon.built) V.canyon.build(-60, -140, 500); V.falls.nextIn = 1e9;
    let s = seed * 7919; const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const P = V.places, out = [], L = { x: 3.6, z: 5.2, r: 3 };
    let was = L; for (const p of P) { out.push([`-> ${p.id}`, was, p]); was = p; }
    for (const p of P) out.push([`${p.id} -> start`, p, L]);
    // The arch stands along (0.86, 0.51): through it, both ways, and on to the pillars.
    const A = P.find((p) => p.id === 'arch'), K = P.find((p) => p.id === 'lake'), at = (d) => ({ x: A.x - 0.51 * d, z: A.z + 0.86 * d, r: 2 });
    out.push(['through the arch in', at(12), at(-12), 'arch'], ['through the arch out', at(-12), at(12), 'arch'], ['arch middle', at(14), { x: A.x, z: A.z, r: 13, into: 1.6 }, 'arch']);
    for (let i = 0; i < 8; i++) { const a = i * 0.785 + 0.3; out.push([`pillars ${i}`, { x: K.x + 19 * Math.cos(a), z: K.z + 19 * Math.sin(a), r: 2 }, { x: K.x - 19 * Math.cos(a), z: K.z - 19 * Math.sin(a), r: 2 }]); }
    for (let i = 0; i < many; i++) { const q = () => ({ x: (rnd() - 0.5) * 185, z: (rnd() - 0.5) * 260 - 45, r: 3 }); out.push([`random ${i}`, q(), q()]); }
    return out;
  }, [many, seed]);
  console.log('map and first way:', await page.evaluate(() => { const V = window.venus, t = performance.now(); V.autopilot.plan(3.6, V.ground.height(3.6, 5.2), 5.2, 57, -91); const m = performance.now(); V.autopilot.plan(3.6, V.ground.height(3.6, 5.2), 5.2, -139, -130); return `${Math.round(m - t)} ms, next ${Math.round(performance.now() - m)} ms`; }));
  for (const [name, a, b, must] of ways) {
    if (only && !name.includes(only)) continue;
    const r = await page.evaluate(async ([a, b, pace, must, why]) => {
      const V = window.venus, w = V.walker, A = V.autopilot, dt = 1 / 30, focus = () => { V.stones.focus(w.pos.x, w.pos.z); };
      const from = A.stand?.(a.x, a.z) ?? [a.x, a.z];
      for (let i = 0; i < 400 && !V.stones.update(from[0], from[1], 400).done; i++); for (let i = 0; i < 300 && !V.crust.update(from[0], from[1], 9); i++);
      w.place(from[0], from[1], Math.atan2(b.x - from[0], b.z - from[1]), V.masses.near(from[0], from[1]) ? V.ground.height(...from) + 1.5 : 1e9); focus();
      A.set(false); b = { ...b }; if (!b.into && b.r <= 3) [b.x, b.z] = A.stand(b.x, b.z); let t = 0, fell = 0, was = false, end = '', len = 0, under = false, px = w.pos.x, pz = w.pos.z, slow = 0; const where = [], hang = []; let ask = w.cmd;
      const straight = Math.hypot(b.x - w.pos.x, b.z - w.pos.z), limit = 60 + 5 * Math.max(straight, 2 * (A.plan(w.pos.x, w.pos.y, w.pos.z, b.x, b.z)?.length ?? 0)) / pace;
      let tick = performance.now();
      while (!end && t < limit && !w.wrecked) {
        t += dt; focus(); V.stones.update(w.pos.x, w.pos.z, 30); V.crust.update(w.pos.x, w.pos.z, 1); V.crust.tick(dt);
        if (w.falling && !was) { fell++; where.push([Math.round(w.pos.x), Math.round(w.pos.z)]); } was = w.falling;
        w.cmd = { fwd: 0, side: 0, turn: 0 };
        if (!w.falling) { const g = A.steer(dt, w.pos, w.yaw, b); if (typeof g === 'string') { end = g; break; } w.cmd = { fwd: g.fwd * Math.min(pace, g.most ?? 9), side: 0, turn: g.turn * 0.55 }; }
        ask = { ...w.cmd }; V.avoid(); w.update(dt);
        const step = Math.hypot(w.pos.x - px, w.pos.z - pz); len += step; px = w.pos.x; pz = w.pos.z;
        slow = step / dt < 0.05 && !w.falling ? slow + dt : 0; if (slow > 5) { hang.push([+px.toFixed(1), +pz.toFixed(1), ...(why ? [`y ${(w.pos.y - V.ground.height(px, pz)).toFixed(2)} brink ${w.legs.filter((l) => l.hangs).length} asked ${ask.fwd.toFixed(2)} ${ask.turn.toFixed(2)} left ${w.cmd.fwd.toFixed(2)} ${w.cmd.side.toFixed(2)} next ${A.path.slice(0, 2).map((q) => q.map((v) => v.toFixed(1)))} rock ${V.masses.dist(px, w.pos.y, pz).toFixed(2)} blocks ${[...V.stones.blocks, ...V.canyon.formations.posts].filter((b) => b.s >= 0.3 && Math.hypot(b.x - px, b.z - pz) < b.s + 2).map((b) => `${b.x.toFixed(1)},${b.z.toFixed(1)} s${b.s.toFixed(2)}`)}`] : [])]); slow = 0; }
        if (must && Math.hypot(px - 57, pz + 91) < 2.6) under = true;
        if (performance.now() - tick > 400) { await new Promise((r) => setTimeout(r)); tick = performance.now(); }
      }
      return { end: w.wrecked ? 'wrecked' : end || 'late', t: Math.round(t), len: Math.round(len), straight: Math.round(straight), fell, ...(where.length && { where }), ...(hang.length && { hang }), ...(must && { under }), left: +Math.hypot(b.x - px, b.z - pz).toFixed(1), at: [Math.round(px), Math.round(pz)] };
    }, [a, b, pace, must, process.argv.includes('why')]);
    const ok = r.end === 'arrived' && (!must || r.under); n++; if (!ok) bad++;
    console.log(ok ? (r.fell || r.hang ? 'ok ~' : 'ok  ') : 'FAIL', name, `(${Math.round(a.x)},${Math.round(a.z)} -> ${Math.round(b.x)},${Math.round(b.z)})`, JSON.stringify(r));
  }
} catch (e) { bad++; console.log('ERROR', e.message); } finally { await ctx.close(); }
console.log(`${n} ways, ${bad} bad`);
process.exit(bad ? 1 : 0);
