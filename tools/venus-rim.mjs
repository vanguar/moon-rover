// Is the rock one stands on the rock one sees? And does a fall stay out of it? Around the whole rim of the cliff
// (dev server: npm run venus): node tools/venus-rim.mjs [touch]
import { chromium } from 'playwright';
const touch = process.argv[2] === 'touch';
const ctx = await chromium.launchPersistentContext('raw_data/venus/profile', { headless: true, channel: 'chrome', viewport: { width: 900, height: 600 }, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', '--disable-extensions', '--no-first-run'] });
let bad = 0;
try {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { bad++; console.log('ERROR', e.message); });
  await page.goto(`http://localhost:5195/venus.html${touch ? '?touch=1' : ''}`);
  await page.waitForFunction(() => window.venus?.isReady(), null, { timeout: 90000 });
  await page.evaluate(() => document.getElementById('stroll').click());
  // Seen: the highest triangle of the face over a point, by brute force over the drawn meshes.
  const r = await page.evaluate(() => {
    const V = window.venus, tris = new Map(), C = 1;
    for (const m of V.cliffs.walls.children) {
      const p = m.geometry.attributes.position.array, x = m.geometry.index.array;
      for (let k = 0; k < x.length; k += 3) {
        const t = [0, 1, 2].map((q) => [p[x[k + q] * 3], p[x[k + q] * 3 + 1], p[x[k + q] * 3 + 2]]);
        const a = Math.floor(Math.min(t[0][0], t[1][0], t[2][0]) / C), b = Math.floor(Math.max(t[0][0], t[1][0], t[2][0]) / C), c = Math.floor(Math.min(t[0][2], t[1][2], t[2][2]) / C), d = Math.floor(Math.max(t[0][2], t[1][2], t[2][2]) / C);
        for (let i = a; i <= b; i++) for (let j = c; j <= d; j++) { const key = i * 10000 + j; if (!tris.has(key)) tris.set(key, []); tris.get(key).push(t); }
      }
    }
    window.seenTop = (x, z) => {
      let y = V.ground.height(x, z);
      for (const [a, b, c] of tris.get(Math.floor(x / C) * 10000 + Math.floor(z / C)) ?? []) {
        const D = (b[2] - c[2]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[2] - c[2]);
        if (Math.abs(D) < 1e-9) continue;
        const u = ((b[2] - c[2]) * (x - c[0]) + (c[0] - b[0]) * (z - c[2])) / D, v = ((c[2] - a[2]) * (x - c[0]) + (a[0] - c[0]) * (z - c[2])) / D;
        if (u >= -1e-6 && v >= -1e-6 && u + v <= 1 + 1e-6) y = Math.max(y, u * a[1] + v * b[1] + (1 - u - v) * c[1]);
      }
      return y;
    };
    let n = 0, low = 0, high = 0, early = 0, worst = 0;
    const L = V.cliffs.line, step = Math.round(0.6 / V.cliffs.step), w = V.walker, keep = w.pos.y;
    for (let i = 0; i < L.length; i += step) {
      const l = L[i];
      if (l.top < 2.5) continue;
      w.pos.y = l.foot + l.top + 0.8; // (as if it stood up there)
      V.stones.level = w.pos.y + 0.6;
      let gap = 0;
      for (let d = -1.4; d < 3.4; d += 0.1) {
        const x = l.x - l.nx * d, z = l.z - l.nz * d, s = seenTop(x, z), h = V.stones.surface(x, z);
        if (s < l.foot + l.top - 1) continue; // (the face, not the top)
        n++;
        if (h < s - 0.3) { low++; if (h < s - 1.5) gap += 0.1; }
        if (h > s + 0.3) high++;
      }
      if (gap > 0.15) early++;
      worst = Math.max(worst, gap);
    }
    w.pos.y = keep;
    return `${n} points on top: ${(100 * low / n).toFixed(1)}% stand lower than seen, ${(100 * high / n).toFixed(1)}% higher; ground missing under visible rock at ${early} places, up to ${worst.toFixed(1)} m`;
  });
  console.log(r);
  if (!/^\d+ points on top: [01]\.\d%/.test(r)) { bad++; console.log('FAIL surface'); }
  // Walks over the brink all along it.
  for (let k = 0; k < 10; k++) {
    const q = await page.evaluate((k) => new Promise((res) => {
      const V = window.venus, w = V.walker, L = V.cliffs.line, high = L.map((l, i) => [l, i]).filter(([l]) => l.top > 6);
      const [l] = high[Math.floor(((k + 0.5) / 10) * high.length)], x = l.x - l.nx * 4, z = l.z - l.nz * 4;
      V.falls.nextIn = 1e9; V.mission.stroll(); V.setRatio(0.6); w.place(x, z, Math.atan2(l.nx, l.nz)); V.stones.focus(x, z);
      const t0 = performance.now(); let at = null, inside = 0, frames = 0;
      // How deep the middle of the hull is in the rock: from above and from the side, whichever is less.
      const deep = () => { let up = window.seenTop(w.pos.x, w.pos.z) - w.pos.y; if (up <= 0) return 0; const f = w.wall(w.pos); return f ? Math.min(up, f.full ?? f.deep) : 0; };
      setTimeout(() => V.keys.add('KeyW'), 800);
      const f = () => {
        if (w.falling && at === null) { window.fellAt = { up: +w.upright.toFixed(2), under: +(w.pos.y - V.stones.surface(w.pos.x, w.pos.z)).toFixed(2), hang: w.legs.filter((l) => l.hangs).length, slide: +w.vel.length().toFixed(2) }; let d = 0; const s = w.yaw; const y0 = window.seenTop(w.pos.x, w.pos.z); while (d < 3 && window.seenTop(w.pos.x + Math.sin(s) * d, w.pos.z + Math.cos(s) * d) > y0 - 1.5) d += 0.05; at = d; }
        if (w.falling) { frames++; inside = Math.max(inside, deep()); }
        if ((w.wrecked && w.still) || performance.now() - t0 > 28000) { V.keys.clear(); res({ k, ...window.fellAt, fell: at !== null, toEdge: at === null ? null : +at.toFixed(2), inside: +inside.toFixed(2), wrecked: w.wrecked, drop: +(l.foot + l.top - w.pos.y).toFixed(1), d: +V.cliffDist(w.pos.x, w.pos.z).toFixed(1) }); } else requestAnimationFrame(f);
      };
      requestAnimationFrame(f);
    }), k);
    // (The rim is broken: over a deep notch in it, short of the edge, a fall is right too.)
    const ok = q.fell && (q.toEdge < 0.7 || q.under > 1.5) && q.inside < 0.35;
    if (!ok) bad++;
    console.log(ok ? 'ok  ' : 'FAIL', JSON.stringify(q));
  }
} catch (e) { bad++; console.log('FAIL', e.message); } finally { await ctx.close(); }
process.exit(bad ? 1 : 0);
