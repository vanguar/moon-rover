// Ingenuity's flight, computed in the running game (dev server on port 5196: node node_modules/vite/bin/vite.js --port 5196 --open false):
// hover, stop, wind, rising ground, slopes, landing, automatic loop. node tools/heli.mjs [port]. Localhost only.
import { chromium } from 'playwright';
const b = await chromium.launch({ headless: true, channel: 'chrome', args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost'] });
const p = await b.newPage({ viewport: { width: 640, height: 360 } }); let bad = 0;
const check = (ok, s) => { console.log(ok ? 'ok  ' : 'FAIL', s); if (!ok) bad++; };
p.on('pageerror', (e) => check(false, e.message)); p.on('console', (m) => { if (/Shader Error/.test(m.text())) check(false, m.text().slice(0, 500)); });
await p.goto(`http://localhost:${process.argv[2] ?? 5196}/moon-rover/?world=mars`); await p.waitForSelector('#start', { state: 'visible', timeout: 180000 }); await p.click('#start'); await p.waitForTimeout(1500); if (await p.isVisible('#brief')) await p.click('#b-ok');
await p.waitForTimeout(6000);
const r = await p.evaluate(() => {
  const g = window.game; if (!g.heli) g.enterHeli(); g.timeScale = 0;
  const h = g.heli, T = g.terrain, out = {}, wind = g.weather.wind, dt = 1 / 60, w0 = wind.clone();
  const run = (s, cmd = {}, each) => { for (let t = 0; t < s; t += dt) { wind.copy(run.w); h.battery = 1; h.update(dt, { fwd: 0, yaw: 0, lift: 0, ...cmd }, true); if (each && each(t) === false) return t; } return s; };
  const at = (x, z, yaw) => { h.pad.set(x, T.height(x, z), z); h.yaw = yaw; h.reset(); };
  const tilt = () => Math.acos(Math.min(1, 1 - 2 * (h.object.quaternion.x ** 2 + h.object.quaternion.z ** 2))) * 57.3;
  const P = h.pad.clone(), V = w0.clone(); run.w = V.set(4, 0, -2);
  // Take-off and hover.
  h.takeOff(); let top = 0, up = 0; run(14, {}, () => { top = Math.max(top, h.agl); up = Math.max(up, h.vel.y); });
  let drift = 0, lean = 0; const at0 = h.pos.clone(); run(20, {}, () => { drift = Math.max(drift, h.pos.distanceTo(at0)); lean = Math.max(lean, tilt()); });
  out.hover = { phase: h.phase, top, up, agl: h.agl, drift, lean };
  // Full speed and the stick let go.
  h.yaw = 0; let vm = 0; run(12, { fwd: 1 }, () => { vm = Math.max(vm, Math.hypot(h.vel.x, h.vel.z)); }); const s0 = h.pos.clone(), cr = tilt();
  const ts = run(25, {}, () => Math.hypot(h.vel.x, h.vel.z) > 0.2); out.stop = { vm, cruise: cr, time: ts, dist: h.pos.distanceTo(s0), phase: h.phase };
  // Storm.
  run.w = V.set(18, 0, 6); drift = lean = 0; run(6); const q0 = h.pos.clone(); run(20, {}, () => { drift = Math.max(drift, h.pos.distanceTo(q0)); lean = Math.max(lean, tilt()); }); out.storm = { drift, lean, phase: h.phase };
  run.w = V.set(4, 0, -2); run(4);
  // Landing.
  let bounce = 0, touch = 0, down = false; h.land(); const tl = run(30, {}, () => { if (h.touching) down = true; if (h.vel.y < touch && h.agl < 0.05) touch = h.vel.y; if (down) bounce = Math.max(bounce, h.agl); return h.phase !== 'landed'; }); const l0 = h.pos.clone(); run(6); out.land = { time: tl, phase: h.phase, touch, bounce, slid: h.pos.distanceTo(l0), rest: h.rest };
  // Rising ground: low and fast against slopes of every direction, from a hundred places.
  const n = [0, 1, 0], slopes = []; for (let x = -2600; x < 2600; x += 90) for (let z = -2600; z < 2600; z += 90) { T.normal(x, z, n, 6); const a = Math.acos(n[1]) * 57.3; if (a > 10 && a < 30) slopes.push([x, z, a, Math.atan2(-n[0], -n[2])]); }
  let crashed = 0, low = 9, sat = 0, tried = 0; const c0 = slopes.length, by = Math.max(1, Math.floor(c0 / 30));
  for (let i = 0; i < c0; i += by) { const [x, z, a, yaw] = slopes[i]; const bx = x - Math.sin(yaw) * 45, bz = z - Math.cos(yaw) * 45; T.normal(bx, bz, n, 3); if (n[1] < 0.97) continue; tried++; at(bx, bz, yaw); h.takeOff(); run(13); h.yaw = yaw; run(14, { fwd: 1 }, () => { low = Math.min(low, h.agl); if (h.phase === 'landed') { sat++; return false; } }); if (h.phase === 'crashed') crashed++; }
  out.rise = { slopes: c0, tried, crashed, sat, low };
  // Landing on slopes, and standing there.
  let ok = 0, fell = 0, slid = 0, m = 0; const worst = []; for (let i = 0; i < c0 && m < 24; i += by) { const [x, z, a] = slopes[i]; if (a > 22) continue; m++; at(x, z, 1); const y = tilt(); h.takeOff(); run(12); h.land(); run(20, {}, () => h.phase === 'auto'); if (h.phase === 'landed') ok++; else { fell++; worst.push([a, h.phase]); } const o = h.pos.clone(); run(8); slid = Math.max(slid, h.pos.distanceTo(o)); }
  out.slope = { tried: m, ok, fell, slid, worst };
  // The loop by itself.
  at(P.x, P.z, 0); h.startAuto(); let far = 0, hi = 0; const ta = run(200, {}, () => { far = Math.max(far, h.pos.distanceTo(P)); hi = Math.max(hi, h.agl); return h.phase !== 'landed'; }); out.auto = { time: ta, far, hi, phase: h.phase, off: Math.hypot(h.pos.x - P.x, h.pos.z - P.z) };
  // Holding "down" all the way from 10 m, and a crash.
  h.takeOff(); run(10); run(4, { lift: 1 }); const fromY = h.agl; let vmax = 0; run(40, { lift: -1 }, () => { vmax = Math.min(vmax, h.vel.y); return h.phase !== 'landed'; }); out.down = { fromY, vmax, phase: h.phase };
  h.takeOff(); run(10); h.crash('heliCrash'); run(6); out.wreck = { phase: h.phase, agl: h.agl }; h.reset(); out.reset = { phase: h.phase, tilt: tilt() };
  g.timeScale = 1; return out;
});
for (const [k, v] of Object.entries(r)) console.log(k, JSON.stringify(v, (_, x) => (typeof x === 'number' ? +x.toFixed(2) : x)));
check(r.hover.phase === 'manual' && r.hover.top < 3.6 && r.hover.drift < 0.8, 'takes off, hovers in place'); check(r.stop.vm > 8 && r.stop.time < 15 && r.stop.phase === 'manual', 'flies and stops');
check(r.storm.phase === 'manual' && r.storm.drift < 3, 'holds in a storm'); check(r.land.phase === 'landed' && r.land.rest && r.land.touch > -1.3 && r.land.slid < 0.05, 'lands softly and stands');
check(!r.rise.crashed && !r.rise.sat && r.rise.tried > 5, 'climbs with the ground'); check(r.slope.ok >= r.slope.tried * 0.9 && r.slope.slid < 0.2, 'lands on slopes');
check(r.auto.phase === 'landed' && r.auto.off < 1, 'flies the loop'); check(r.down.phase === 'landed', 'down to the ground by hand'); check(r.wreck.phase === 'crashed' && r.wreck.agl < 0.3 && r.reset.phase === 'landed', 'wreck and back');
await b.close(); console.log(bad ? `bad ${bad}` : 'all ok');
