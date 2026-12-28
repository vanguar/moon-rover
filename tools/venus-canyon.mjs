// Views of the dry river, its canyon and caves: node tools/venus-canyon.mjs [folder] [name ...] (server: node node_modules/vite/bin/vite.js --config vite.venus.config.ts). Localhost only.
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
const out = process.argv[2] ?? 'raw_data/venus/canyon', only = process.argv.slice(3);
mkdirSync(out, { recursive: true });
const ctx = await chromium.launchPersistentContext('raw_data/venus/profile', { headless: true, channel: 'chrome', viewport: { width: 1280, height: 720 }, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', '--disable-extensions', '--disable-background-networking', '--no-first-run'] });
let bad = 0;
// eye x, z, height; looked at x, z; pitch
const V = {
  mouth: [34, -124, 2, 0, -141, 0], delta: [62, -118, 5, 10, -138, -0.03], gorge: [-14, -145, 1.8, -44, -158, 0.05], loop: [-60, -157, 1.8, -76, -138, 0.12], apex: [-78, -130, 1.8, -98, -123, 0.12], west: [-140, -159, 1.8, -165, -144, 0.1], back: [-120, -152, 1.6, -110, -134, 0.1],
  wall: [-104, -126, 1.7, -112, -120, 0.35], close: [-107, -124.5, 1.2, -110, -122, 0.1], caveA: [-72, -143, 1.5, -80, -141.5, 0.1], inA: [-84, -139.4, 1.3, -94, -140, 0.08], outA: [-100, -142.8, 1.3, -112, -141.5, 0.1], caveB: [-34, -66, 1.7, -39, -84, 0.03], inB: [-41, -119, 1.3, -36, -124, 0.15], caveC: [-34, -154, 1.5, -40, -165, 0.05], inC: [-46, -169, 1.2, -58, -170, 0.05],
  rim: [-60, -105, 3, -110, -130, -0.18], above: [-20, -95, 38, -80, -140, -0.5], far: [-150, -120, 30, -500, -190, -0.12], horizon: [-120, -95, 12, -900, -260, -0.02],
};
try {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { bad++; console.log('ERROR', e.message); });
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && console.log(m.type(), m.text().slice(0, 900)));
  const t0 = Date.now();
  await page.goto('http://localhost:5195/venus.html');
  await page.waitForFunction(() => window.venus?.isReady(), null, { timeout: 120000 });
  console.log('ready after', Date.now() - t0, 'ms');
  await page.click('#stroll');
  await page.evaluate(() => window.venus.setRatio(1));
  const t1 = Date.now(), cost = await page.evaluate(() => { const t = performance.now(); while (!window.venus.canyon.built) window.venus.canyon.build(-60, -140, 500); return performance.now() - t; });
  console.log('canyon built in', cost.toFixed(0), 'ms of work,', await page.evaluate(() => { let n = 0; window.venus.canyon.group.traverse((o) => { if (o.isMesh && !o.isInstancedMesh) n += o.geometry.index.count / 3; }); return `${n} triangles`; }), Date.now() - t1);
  for (const [k, [x, z, h, tx, tz, pitch]] of Object.entries(V)) {
    if (only.length && !only.includes(k)) continue;
    await page.evaluate(([x, z, h, tx, tz, pitch, cave]) => { const V = window.venus; V.setFree(true); const yaw = Math.atan2(tx - x, tz - z); if (cave) V.walker.place(x + 2.4 * Math.sin(yaw), z + 2.4 * Math.cos(yaw), yaw, V.ground.height(x, z) + 1.5); else V.walker.place(20, 20, 0); Object.assign(V.view, { x, z, h, yaw: Math.atan2(x - tx, z - tz), pitch }); }, [x, z, h, tx, tz, pitch, /^in|^out/.test(k)]);
    await page.waitForTimeout(700);
    await page.waitForFunction(() => window.venus.isReady(), null, { timeout: 60000 });
    await page.waitForTimeout(/^in|^out/.test(k) ? 3500 : 1000);
    const fps = await page.evaluate(() => new Promise((res) => { let n = 0; const t0 = performance.now(), f = () => (++n < 40 ? requestAnimationFrame(f) : res(40000 / (performance.now() - t0))); requestAnimationFrame(f); }));
    await page.screenshot({ path: `${out}/${k}.jpg`, type: 'jpeg', quality: 88 });
    console.log(k, 'fps', fps.toFixed(0));
  }
} finally { await ctx.close(); }
console.log(bad ? `bad ${bad}` : 'ok');
