// After a fall: the notice with the count, the button that raises the walker, nothing overlapping (dev server: npm run venus): node tools/venus-lying.mjs
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
const out = 'raw_data/venus/lying';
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
    await page.click('#stroll');
    const fall = async () => { await page.evaluate(() => { const V = window.venus; V.falls.nextIn = 1e9; V.walker.place(10, 10, 0.4); V.walker.topple(); }); await page.waitForSelector('#lying.on', { timeout: 20000 }); };
    const up = () => page.waitForFunction(() => !window.venus.walker.falling && window.venus.walker.upright > 0.9, null, { timeout: 30000 }).then(() => true, () => false);
    await fall();
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${out}/${name}.jpg`, type: 'jpeg', quality: 85 });
    console.log(name, await page.textContent('#lying span'));
    const hits = await page.evaluate(() => {
      const r = (e) => e.getBoundingClientRect(), a = r(document.getElementById('lying')), list = [];
      if (a.left < 0 || a.right > innerWidth || a.bottom > innerHeight) list.push('off screen');
      for (const e of document.querySelectorAll('button, #fact.on, #map, #tale-map, #stick, #info')) { const b = r(e), s = getComputedStyle(e); if (e.closest('#lying') || !b.width || s.visibility === 'hidden' || s.display === 'none' || +s.opacity === 0) continue; if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) list.push(e.id || e.textContent); }
      return list;
    });
    check(!hits.length, `${name}: nothing overlaps ${hits.join(', ')}`);
    let t = Date.now();
    check(await up(), `${name}: rises by itself, ${((Date.now() - t) / 1000).toFixed(1)} s`);
    await fall();
    t = Date.now();
    await page.click('#lying button', { timeout: 5000 });
    check(await up(), `${name}: raised by the button, ${((Date.now() - t) / 1000).toFixed(1)} s`);
    await page.waitForTimeout(500);
    check(!(await page.evaluate(() => document.getElementById('lying').classList.contains('on'))), `${name}: the notice is gone`);
  } catch (e) { bad++; console.log('FAIL', name, e.message); } finally { await ctx.close(); }
}
process.exit(bad ? 1 : 0);
