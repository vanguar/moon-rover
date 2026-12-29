// Straight edges of the dust and prints, clicks and overload of the sound: node tools/venus-glitch.mjs [folder] (server as in venus-wind.mjs). Localhost only.
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
const out = process.argv[2] ?? 'raw_data/venus/glitch'; mkdirSync(out, { recursive: true });
let bad = 0; const check = (ok, s) => { console.log(ok ? 'ok  ' : 'FAIL', s); if (!ok) bad++; };
const ctx = await chromium.launchPersistentContext('raw_data/venus/profile', { headless: true, channel: 'chrome', viewport: { width: 1280, height: 720 }, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', '--disable-background-networking', '--no-first-run'] });
try {
  const page = await ctx.newPage(), said = new Set();
  page.on('pageerror', (e) => check(false, e.message));
  page.on('console', (m) => { const s = m.text().slice(0, 500); if (/Shader Error/.test(s) && !said.has(s)) { said.add(s); check(false, s); } });
  // The sound is rendered offline: the same graph, driven by a script, every sample kept.
  await page.addInitScript(() => {
    const Real = window.OfflineAudioContext;
    window.AudioContext = function (opt) {
      const c = new Real(2, 48000 * 12, 48000);
      window.audioHint = opt?.latencyHint;
      Object.defineProperty(c, 'state', { get: () => 'running' });
      return (window.offline = c);
    };
  });
  await page.goto('http://localhost:5195/venus.html');
  await page.waitForFunction(() => window.venus?.isReady(), null, { timeout: 120000 });
  await page.click('#stroll');
  await page.waitForTimeout(1500);

  // Picture: the frame with the dust (or prints) and without it, the difference made strong.
  for (const what of ['dust', 'prints']) {
    const r = await page.evaluate(async (what) => {
      const V = window.venus, c = V.renderer.domElement, W = c.width, H = c.height;
      V.setRatio(1);
      const x = V.walker.pos.x, z = V.walker.pos.z;
      const grab = () => { V.renderFrame(); const k = document.createElement('canvas'); k.width = W; k.height = H; const g = k.getContext('2d'); g.drawImage(c, 0, 0); return g.getImageData(0, 0, W, H).data; };
      let mesh;
      if (what === 'dust') {
        for (let i = 0; i < 24; i++) V.falls.puff(x + (i % 6 - 2.5) * 0.75, V.walker.pos.y - 0.2 + Math.floor(i / 6) * 0.55, z + 0.4, 0, 0, 0, 0.1, 0.2, 5);
        for (let i = 0; i < 20; i++) V.falls.drift(0.02);
        mesh = V.falls.dust;
      } else mesh = V.scene.children.find((q) => q.isInstancedMesh && q.renderOrder === 5);
      const was = mesh.count, a = grab(); mesh.count = 0; const b = grab(); mesh.count = was;
      const k = document.createElement('canvas'); k.width = W; k.height = H; const g = k.getContext('2d'), im = g.createImageData(W, H);
      for (let i = 0; i < a.length; i += 4) { for (let q = 0; q < 3; q++) im.data[i + q] = Math.min(255, 12 * Math.abs(a[i + q] - b[i + q])); im.data[i + 3] = 255; }
      g.putImageData(im, 0, 0);
      return { url: k.toDataURL('image/png'), n: was };
    }, what);
    writeFileSync(`${out}/${what}.png`, Buffer.from(r.url.split(',')[1], 'base64'));
    console.log(what, r.n);
  }

  // The last frame of a puff: its density must stay a small number (it was NaN, and the whole square flashed).
  const worst = await page.evaluate(() => { const F = window.venus.falls; let m = 0; for (let k = 0; k < 400; k++) { if (k % 5 === 0) F.puff(0, 0, 0, 0, 0, 0, 0.1, 0.2, 0.3 + Math.random()); F.drift(0.016 + 0.03 * Math.random()); for (let i = 0; i < F.dust.count; i++) { const v = F.dust.instanceMatrix.array[i * 16 + 5]; if (!(v >= 0 && v <= 1)) m++; } } return m; });
  check(worst === 0, `puffs with a broken density: ${worst}`);

  // Sound: each kind of noise by itself, then all together.
  const s = await page.evaluate(async () => {
    const V = window.venus, c = window.offline, S = V.sound, plan = [];
    for (let i = 0; i < 50 && !(S.steps && S.falls); i++) await new Promise((r) => setTimeout(r, 100));
    const at = (t, f) => plan.push([t, f]);
    at(1.0, () => S.scrape(0, 4)); at(2.0, () => S.scrape(0, 4)); at(3.0, () => S.crumble(0.8, 0, 4)); at(4.0, () => S.crumble(0.8, 0, 4)); at(5.0, () => S.slide(0.1, 0, 4));
    for (let t = 9; t < 11.5; t += 0.09) at(t, () => S.step(['slab', 'soil', 'sand'][Math.floor(t * 7) % 3], 0, 1));
    at(9.5, () => S.rumble(1)); at(9.7, () => S.slide(1, 0, 4)); for (let t = 9.8; t < 11.5; t += 0.15) { at(t, () => S.rock(1, 0, 3)); at(t, () => S.crumble(1, 0, 3)); }
    S.update = S.constructor.prototype.update.bind(S, [0, 0], 4);
    const by = new Map(); for (const [t, f] of plan) { const q = Math.round(t * 48000 / 128) * 128 / 48000; by.set(q, [...(by.get(q) ?? []), f]); }
    for (const [t, l] of by) c.suspend(t).then(() => { l.forEach((f) => f()); Object.getPrototypeOf(c).resume.call(c); });
    const b = await c.startRendering(), d = b.getChannelData(0);
    // A click: the second difference jumps far above what is around it.
    const j = (a, e) => { let m = 0, at = 0, sum = 0, n = 0; for (let i = Math.floor(a * 48000) + 2; i < e * 48000; i++) { const v = Math.abs(d[i] - 2 * d[i - 1] + d[i - 2]); sum += v * v; n++; if (v > m) { m = v; at = i / 48000; } } return `max ${m.toExponential(1)} at ${at.toFixed(3)}, over rms ${(m / Math.sqrt(sum / n)).toFixed(0)}`; };
    let peak = 0, over = 0; for (const v of d) { peak = Math.max(peak, Math.abs(v)); if (Math.abs(v) > 1) over++; }
    return { hint: window.audioHint, loaded: !!(S.steps && S.falls), peak, over, scrape: j(0.95, 1.9), scrape2: j(1.95, 2.9), crumble: j(2.95, 3.9), crumble2: j(3.95, 4.9), slide: j(4.95, 8.95), pcm: Array.from(d, (v) => Math.round(Math.max(-1, Math.min(1, v)) * 32767)) };
  });
  const pcm = Buffer.alloc(44 + s.pcm.length * 2); pcm.write('RIFF'); pcm.writeUInt32LE(36 + s.pcm.length * 2, 4); pcm.write('WAVEfmt ', 8); pcm.writeUInt32LE(16, 16); pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(1, 22); pcm.writeUInt32LE(48000, 24); pcm.writeUInt32LE(96000, 28); pcm.writeUInt16LE(2, 32); pcm.writeUInt16LE(16, 34); pcm.write('data', 36); pcm.writeUInt32LE(s.pcm.length * 2, 40); s.pcm.forEach((v, i) => pcm.writeInt16LE(v, 44 + i * 2));
  writeFileSync(`${out}/sound.wav`, pcm); delete s.pcm; console.log(s);
  check(s.loaded, 'recordings loaded'); check(s.peak < 1, `peak ${s.peak.toFixed(2)}, samples over 1: ${s.over}`);
} finally { await ctx.close(); }
console.log(bad ? `bad ${bad}` : 'all ok');
