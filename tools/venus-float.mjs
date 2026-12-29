// Do stones and slabs hang in the air? For every stone near the walker: how far its rim stands clear of the soil all round, and pictures of the worst (dev server: npm run venus). Localhost only.
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
const out = 'raw_data/venus/float'; mkdirSync(out, { recursive: true });
const ctx = await chromium.launchPersistentContext('raw_data/venus/profile', { headless: true, channel: 'chrome', viewport: { width: 1000, height: 600 }, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost'] });
const page = await ctx.newPage(); page.on('pageerror', (e) => console.log('ERROR', e.message));
await page.goto('http://localhost:5195/venus.html'); await page.waitForFunction(() => window.venus?.isReady(), null, { timeout: 90000 }); await page.click('#stroll');
await page.addStyleTag({ content: '#info,#helm,#worlds,#fact,#navarrow,#mark{display:none!important}' });
for (const [n, x, z] of [['blocks', -70, -8], ['cliff', -30, 95], ['canyon', -110, -68], ['relief', 100, -20], ['lake', 70, -90], ['plateau', -100, -100]]) {
  await page.evaluate(([x, z]) => { const V = window.venus; V.falls.nextIn = 1e9; V.setRatio(1); V.walker.place(x, z, 0); V.walker.group.visible = false; }, [x, z]);
  await page.waitForTimeout(2500); await page.waitForFunction(() => window.venus.isReady(), null, { timeout: 60000 });
  const r = await page.evaluate(async () => {
    const T = await import('/@id/three'), V = window.venus, m = new T.Matrix4(), p = new T.Vector3(), c = new T.Vector3(), list = []; let n = 0, over = 0;
    V.stones.group.traverse((o) => {
      if (!o.isInstancedMesh || !o.count) return;
      const pos = o.geometry.getAttribute('position'), step = Math.max(1, Math.floor(pos.count / 150));
      for (let i = 0; i < o.count; i++) {
        o.getMatrixAt(i, m); const e = m.elements, s = Math.hypot(e[0], e[1], e[2]); if (s < 0.25) continue; n++;
        // Per direction: the lowest point of the outline against the soil there.
        c.set(e[12], e[13], e[14]); const gap = new Array(12).fill(9), far = new Array(12).fill(0);
        for (let k = 0; k < pos.count; k += step) { p.fromBufferAttribute(pos, k).applyMatrix4(m); const a = Math.floor(((Math.atan2(p.x - c.x, p.z - c.z) + Math.PI) / 6.2832) * 11.99), d = p.y - V.ground.height(p.x, p.z); if (Math.hypot(p.x - c.x, p.z - c.z) > 0.35 * s) { gap[a] = Math.min(gap[a], d); far[a] = 1; } }
        const g = gap.filter((_, a) => far[a]), worst = Math.max(...g); if (worst > 0.08 && worst < 8) { over++; list.push([+worst.toFixed(2), +s.toFixed(2), g.filter((q) => q > 0.05).length, +c.x.toFixed(1), +c.z.toFixed(1), +Math.hypot(c.x - V.walker.pos.x, c.z - V.walker.pos.z).toFixed(0)]); }
      }
    });
    list.sort((a, b) => b[0] - a[0]); return { n, over, list: list.slice(0, 5) };
  });
  console.log(n, `stones ${r.n}, clear of the soil somewhere by more than 8 cm: ${r.over}`, JSON.stringify(r.list), '(gap, size, sides of 12, x, z, distance)');
  // From the side of the worst, and round about.
  for (const [i, q] of r.list.slice(0, 2).entries()) {
    await page.evaluate(([x, z, s]) => { const V = window.venus; V.walker.place(x + 3 + 2 * s, z + 2, 0); V.walker.group.visible = false; const t = V.walker.pos; V.orbit.yaw = Math.atan2(t.x - x, t.z - z) + Math.PI + Math.PI; V.orbit.pitch = 0.05; V.orbit.dist = 3; }, [q[3], q[4], q[1]]);
    await page.waitForTimeout(1500); await page.evaluate(() => { window.venus.walker.group.visible = false; }); await page.screenshot({ path: `${out}/${n}${i}.jpg`, type: 'jpeg', quality: 90 });
  }
  await page.evaluate(([x, z]) => { const V = window.venus; V.walker.place(x, z, 0); V.walker.group.visible = false; V.orbit.pitch = 0.1; }, [x, z]); await page.waitForTimeout(2000);
  for (let k = 0; k < 4; k++) { await page.evaluate((k) => { const V = window.venus; V.orbit.yaw = k * 1.57; V.camera.fov = 38; V.camera.updateProjectionMatrix(); V.walker.group.visible = false; }, k); await page.waitForTimeout(900); await page.screenshot({ path: `${out}/${n}-${k}.jpg`, type: 'jpeg', quality: 90 }); }
}
await ctx.close();
