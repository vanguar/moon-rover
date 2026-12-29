// Dots in the picture: holes between surfaces (the backdrop made magenta shows through) and lone pixels unlike all round them, black, white or flashing.
// node tools/venus-dots.mjs [folder] (dev server: npm run venus). Localhost only.
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
const out = process.argv[2] ?? 'raw_data/venus/dots'; mkdirSync(out, { recursive: true });
const ctx = await chromium.launchPersistentContext('raw_data/venus/dots-profile', { headless: true, channel: 'chrome', viewport: { width: 1100, height: 600 }, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', '--disable-background-networking', '--no-first-run'] });
let bad = 0;
try {
  const page = await ctx.newPage(); page.on('pageerror', (e) => { bad++; console.log('ERROR', e.message); });
  await page.goto('http://localhost:5195/venus.html'); await page.waitForFunction(() => window.venus?.isReady(), null, { timeout: 120000 }); await page.click('#stroll');
  for (const [name, x, z, yaw] of [['start', 3.6, 5.2, 0.5], ['slabs', -28, 32, 2], ['channel', 8, -50, 3], ['blocks', -76, -20, 1], ['cliff', -30, 100, -0.5], ['plain', 60, 40, 0.8], ['relief', 100, -20, 1.6], ['canyon', -120, -70, -1.2], ['plateau', -100, -101, -1.6], ['cave', -140, -90, 3.1]]) {
    await page.evaluate(([x, z, yaw, n]) => { const V = window.venus; V.falls.nextIn = 1e9; V.walker.place(x, z, yaw, n === 'cave' ? V.ground.height(x, z) + 1.5 : undefined); V.setRatio(0.8); }, [x, z, yaw, name]);
    await page.waitForTimeout(2500); await page.waitForFunction(() => window.venus.isReady(), null, { timeout: 60000 });
    const r = await page.evaluate(async () => {
      const V = window.venus, R = V.renderer, c = R.domElement, sky = V.scene.children.find((m) => m.renderOrder === 10);
      const k = document.createElement('canvas'); k.width = c.width; k.height = c.height; const g = k.getContext('2d', { willReadFrequently: true });
      const W = c.width, H = c.height, grab = () => { V.renderFrame(); g.drawImage(c, 0, 0); return g.getImageData(0, 0, W, H).data; };
      const { Color } = await import("/@id/three"), old = R.getClearColor(new Color()).clone(), oa = R.getClearAlpha();
      const res = { holes: 0, dark: 0, bright: 0, flash: 0, frames: 0, where: [], pic: null };
      const lum = (d, i) => 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2];
      const base = V.camera.position.clone(), turn = V.camera.quaternion.clone();
      const ring = [[-3, 0], [3, 0], [0, -3], [0, 3], [-2, -2], [2, 2], [-2, 2], [2, -2]];
      V.keys.add('KeyW');
      for (let f = 0; f < 24; f++) {
        await new Promise((q) => setTimeout(q, 180)); res.frames++;
        sky.visible = false; R.setClearColor(new Color(1, 0, 1), 1);
        const m = grab().slice(); sky.visible = true; R.setClearColor(old, oa);
        const a = grab().slice(); V.camera.position.x += 0.0015; V.camera.updateMatrixWorld(); const b = grab().slice(); V.camera.position.x -= 0.0015; V.camera.updateMatrixWorld();
        const mag = (i) => m[i + 2] > m[i + 1] * 1.6 + 25;
        let hit = null;
        for (let y = 4; y < H - 4; y++) for (let x = 4; x < W - 4; x++) {
          const i = (y * W + x) * 4;
          let kind = '';
          if (mag(i) && ring.filter(([p, q]) => mag(((y + q) * W + x + p) * 4)).length <= 1) kind = 'holes';
          else {
            const L = lum(a, i), Q = ring.map(([p, q]) => lum(a, ((y + q) * W + x + p) * 4)), hi = Math.max(...Q), lo = Math.min(...Q);
            if (hi - lo < 40) { if (L < lo * 0.35 - 2) kind = 'dark'; else if (L > hi + 70) kind = 'bright'; else if (Math.abs(L - lum(b, i)) > 45) kind = 'flash'; }
          }
          if (kind) { res[kind]++; if (kind === 'holes' || !hit) hit = [kind, x, y]; if (res.where.length < 300) res.where.push([kind, f, x, y, a[i], a[i + 1], a[i + 2]]); }
        }
        if (hit && !res.pic) { const im = g.createImageData(W, H); im.data.set(hit[0] === 'holes' ? m : a); g.putImageData(im, 0, 0); res.pic = k.toDataURL('image/png'); res.at = hit; }
      }
      V.keys.delete('KeyW');
      return res;
    });
    if (r.holes + r.dark + r.bright > 0) bad++;
    console.log(name.padEnd(8), `holes ${r.holes}, dark ${r.dark}, bright ${r.bright}, flash ${r.flash} in ${r.frames} frames`, JSON.stringify(r.at ?? ''), JSON.stringify(r.where.slice(0, 5)));
    if (r.pic) writeFileSync(`${out}/${name}.png`, Buffer.from(r.pic.split(',')[1], 'base64'));
  }
} catch (e) { bad++; console.log('FAIL', e.message); } finally { await ctx.close(); }
console.log(bad ? `bad ${bad}` : 'all ok');
process.exit(bad ? 1 : 0);
