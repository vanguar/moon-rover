// The heat of the drives: running trips the protection, rest cools them, a walk never does; the panel on several screens (dev server: npm run venus): node tools/venus-drives.mjs
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
const out = 'raw_data/venus/drives';
mkdirSync(out, { recursive: true });
let bad = 0;
const check = (ok, what) => { if (!ok) bad++; console.log(ok ? 'ok  ' : 'FAIL', what); };
for (const [name, w, h] of [['desk', 1280, 720], ['land', 860, 400], ['port', 400, 860], ['small', 360, 720]]) {
  const phone = name !== 'desk';
  const ctx = await chromium.launchPersistentContext('raw_data/venus/profile', { headless: true, channel: 'chrome', viewport: { width: w, height: h }, ...(phone && { hasTouch: true, isMobile: true, userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36' }), args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', '--disable-extensions', '--disable-background-networking', '--no-first-run'] });
  try {
    const page = await ctx.newPage();
    page.on('pageerror', (e) => { bad++; console.log('ERROR', e.message); });
    await page.goto('http://localhost:5195/venus.html');
    await page.waitForFunction(() => window.venus?.isReady(), null, { timeout: 90000 });
    const D = () => page.evaluate(() => { const V = window.venus, D = V.drives; return { warm: D.warm, off: D.throttled, v: Math.hypot(V.walker.vel.x, V.walker.vel.z), name: document.getElementById('drives-name').textContent, temp: document.getElementById('drives-temp').textContent, heat: (V.voice.state === 'off' ? V.mission : V.voice).heat }; });
    const overlaps = async (what) => {
      const hits = await page.evaluate(() => {
        const list = [], els = ['m-step', 'drives', 'sig', 'm-data', 'tale-map', 'info', 'fact', 'worlds', 'helm', 'stick'].map((i) => document.getElementById(i)).filter((e) => { if (!e) return false; const s = getComputedStyle(e), b = e.getBoundingClientRect(); return b.width && b.height && s.display !== 'none' && (e.id !== 'fact' || e.classList.contains('on')); });
        for (const a of els) for (const b of els) if (a.id < b.id) { const p = a.getBoundingClientRect(), q = b.getBoundingClientRect(); if (p.left < q.right - 1 && q.left < p.right - 1 && p.top < q.bottom - 1 && q.top < p.bottom - 1) list.push(`${a.id}/${b.id}`); }
        return list;
      });
      check(!hits.length, `${name} ${what}: nothing overlaps ${hits.join(', ')}`);
    };
    await page.click('#go');
    if (name === 'desk') {
      // Round and round, so that the ground stays easy.
      await page.evaluate(() => { window.venus.falls.nextIn = 1e9; window.venus.walker.place(60, -20, 0.6); });
      await page.keyboard.down('KeyW'); await page.keyboard.down('KeyA');
      await page.waitForTimeout(40000);
      let d = await D(); check(d.warm < 0.6 && !d.off, `a walk: ${d.warm.toFixed(2)} ${d.temp}`);
      await page.keyboard.down('ShiftLeft');
      const t = Date.now(); while (!(d = await D()).off && Date.now() - t < 120000) await page.waitForTimeout(300);
      check(d.off, `a run trips it after ${((Date.now() - t) / 1000).toFixed(0)} s, ${d.temp}, "${d.name}"`);
      await page.waitForTimeout(3000); d = await D(); check(d.v < 0.6, `throttled: ${d.v.toFixed(2)} m/s`);
      await page.screenshot({ path: `${out}/${name}-hot.jpg`, type: 'jpeg', quality: 85 });
      for (const k of ['KeyW', 'KeyA', 'ShiftLeft']) await page.keyboard.up(k);
      const r = Date.now(); while ((d = await D()).off && Date.now() - r < 60000) await page.waitForTimeout(300);
      check(!d.off, `rest frees it after ${((Date.now() - r) / 1000).toFixed(0)} s, ${d.temp}`);
    } else {
      await page.evaluate(() => { window.venus.drives.warm = 0.99; window.venus.drives.warm = 1; });
      await page.waitForTimeout(700); await page.screenshot({ path: `${out}/${name}-hot.jpg`, type: 'jpeg', quality: 85 });
    }
    await overlaps('127 minutes');
    await page.reload(); await page.waitForFunction(() => window.venus?.isReady(), null, { timeout: 90000 });
    await page.click('#go2'); await page.click('#go'); await page.evaluate(() => { window.venus.drives.warm = 1; window.venus.voice.got = 20; });
    await page.waitForTimeout(700); await page.screenshot({ path: `${out}/${name}-voice.jpg`, type: 'jpeg', quality: 85 });
    await overlaps('voice');
  } catch (e) { bad++; console.log('FAIL', name, e.message); } finally { await ctx.close(); }
}
console.log(bad ? `bad ${bad}` : 'all ok');
process.exit(bad ? 1 : 0);
