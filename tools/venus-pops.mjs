// Jumps of the picture as the camera glides 4 cm a frame: a change of detail shows as a frame that differs from the last far more than
// its neighbours do. (dev server: npm run venus): node tools/venus-pops.mjs [folder]. Localhost only.
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
const out = process.argv[2] ?? 'raw_data/venus/pops'; mkdirSync(out, { recursive: true });
const ctx = await chromium.launchPersistentContext('raw_data/venus/profile', { headless: true, channel: 'chrome', viewport: { width: 1280, height: 720 }, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', '--disable-background-networking', '--no-first-run'] });
try {
  const p = await ctx.newPage(); p.on('pageerror', (e) => console.log('ERR', e.message));
  await p.goto('http://localhost:5195/venus.html'); await p.waitForFunction(() => window.venus?.isReady(), null, { timeout: 120000 }); await p.click('#stroll');
  for (const [name, x, z, yaw] of [['plain', 60, 40, 0.8], ['blocks', -60, -10, 1.9], ['hills', 20, -20, -0.7]]) {
    const r = await p.evaluate(async ([x, z, yaw]) => {
      const V = window.venus, W = 640, H = 360, k = document.createElement('canvas'); k.width = W; k.height = H; const g = k.getContext('2d', { willReadFrequently: true });
      V.setRatio(1); V.setFree(true); V.wind.held = 0; V.falls.nextIn = 1e9; V.walker.place(0, 6, 0); Object.assign(V.view, { x, z, h: 1.7, yaw, pitch: -0.12 });
      const wait = () => new Promise((q) => requestAnimationFrame(q)); for (let i = 0; i < 90; i++) await wait();
      const N = 360, d = [], keep = []; let last = null;
      for (let n = 0; n < N; n++) {
        V.view.x -= Math.sin(yaw) * 0.04; V.view.z -= Math.cos(yaw) * 0.04; await wait(); V.renderFrame(); g.drawImage(V.renderer.domElement, 0, 0, W, H);
        const a = g.getImageData(0, 0, W, H).data; if (last) { const top = new Uint32Array(6); let c = 0; for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - last[i]) + Math.abs(a[i + 1] - last[i + 1]) > 30) { c++; top[Math.floor(i / 4 / W / 60)]++; } d.push([c, n, [...top]]); keep.push([last, a]); if (keep.length > 1) { const q = d[d.length - 1][0]; if (q < 400) keep[keep.length - 1] = null; } }
        last = a;
      }
      const s = d.map((q) => q[0]).sort((a, b) => a - b), mid = s[s.length >> 1], jumps = d.map((q, i) => [...q, q[0] - Math.max(d[i - 1]?.[0] ?? q[0], d[i + 1]?.[0] ?? q[0])]).filter((q) => q[3] > 25).sort((a, b) => b[3] - a[3]);
      const z2 = document.createElement('canvas'), urls = []; z2.width = W; z2.height = H; const h = z2.getContext('2d');
      for (const j of jumps.slice(0, 3)) { const f = keep[d.findIndex((q) => q[1] === j[1])]; if (!f) continue; const im = h.createImageData(W, H); for (let i = 0; i < im.data.length; i += 4) { const e = Math.min(255, 4 * (Math.abs(f[1][i] - f[0][i]) + Math.abs(f[1][i + 1] - f[0][i + 1]))); im.data[i] = Math.max(e, f[1][i] * 0.35); im.data[i + 1] = im.data[i + 2] = f[1][i] * 0.35; im.data[i + 3] = 255; } h.putImageData(im, 0, 0); urls.push(z2.toDataURL('image/jpeg', 0.85)); }
      return { usual: mid, p90: s[Math.floor(s.length * 0.9)], jumps: jumps.length, worst: jumps.slice(0, 6).map((q) => `#${q[1]} +${q[3]} rows ${q[2].join(',')}`), urls };
    }, [x, z, yaw]);
    r.urls.forEach((u, i) => writeFileSync(`${out}/${name}${i}.jpg`, Buffer.from(u.split(',')[1], 'base64'))); delete r.urls; console.log(name, JSON.stringify(r));
  }
} catch (e) { console.log('FAIL', e.message.slice(0, 300)); } finally { await ctx.close(); }
