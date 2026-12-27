// The way a player on a phone comes to Venus: the bot's link, touch controls. After `npm run build`:
//   node tools/venus-phone.mjs [folder]
import { mkdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
const out = process.argv[2] ?? 'raw_data/venus/phone';
mkdirSync(out, { recursive: true });
const srv = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--port', '5196', '--strictPort'], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 4000));
const ctx = await chromium.launchPersistentContext('raw_data/venus/phone-profile', {
  headless: true, channel: 'chrome', viewport: { width: 412, height: 870 }, deviceScaleFactor: 2.6, isMobile: true, hasTouch: true, serviceWorkers: 'block',
  userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
    '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-first-run'],
});
let bad = 0;
const check = (ok, what) => { console.log(ok ? 'ok  ' : 'FAIL', what); if (!ok) bad++; };
try {
  const page = await ctx.newPage(), urls = [], errors = [];
  page.on('request', (r) => urls.push(r.url()));
  page.on('pageerror', (e) => errors.push(e.message));
  const data = encodeURIComponent('user=%7B%22id%22%3A1%7D&start_param=venus&hash=x');
  const t0 = Date.now();
  await page.goto(`http://localhost:5196/moon-rover/?tgWebAppStartParam=venus#tgWebAppData=${data}&tgWebAppVersion=8.0&tgWebAppPlatform=android`);
  await page.waitForFunction(() => window.venus?.isReady(), null, { timeout: 90000 });
  console.log('ready after', Date.now() - t0, 'ms');
  check(page.url().includes('/venus.html#tgWebAppData='), 'the bot link leads to Venus with its launch data');
  check(!urls.some((u) => /\/data\/|\/models\//.test(u)), 'no data of the game downloaded');
  console.log(urls.length, 'requests');
  const cdp = await ctx.newCDPSession(page);
  const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y, id]) => ({ x, y, id })) });
  const box = await page.locator('#stick').boundingBox(), cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  const at = () => page.evaluate(() => { const w = window.venus.walker; return [w.pos.x, w.pos.z, w.yaw]; });
  let a = await at();
  await touch('touchStart', [[cx, cy, 1]]);
  await touch('touchMove', [[cx, cy - 60, 1]]);
  await page.waitForTimeout(3000);
  // A second finger looks around while the first one walks.
  const yaw = await page.evaluate(() => window.venus.orbit.yaw);
  await touch('touchStart', [[cx, cy - 60, 1], [250, 300, 2]]);
  await touch('touchMove', [[cx, cy - 60, 1], [330, 320, 2]]);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${out}/walk.jpg`, type: 'jpeg', quality: 85 });
  await touch('touchEnd', []);
  let b = await at();
  check(Math.hypot(b[0] - a[0], b[1] - a[1]) > 1.5, `the stick walks: ${Math.hypot(b[0] - a[0], b[1] - a[1]).toFixed(1)} m`);
  check((await page.evaluate(() => window.venus.orbit.yaw)) !== yaw, 'the other finger looks around');
  await page.waitForTimeout(2500);
  a = await at();
  await page.waitForTimeout(1000);
  b = await at();
  check(Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.1, 'it stops when the stick is let go');
  await touch('touchStart', [[200, 300, 1], [220, 300, 2]]);
  const d0 = await page.evaluate(() => window.venus.orbit.dist);
  await touch('touchMove', [[150, 300, 1], [280, 300, 2]]);
  await touch('touchEnd', []);
  check((await page.evaluate(() => window.venus.orbit.dist)) < d0, 'a pinch comes closer');
  await page.tap('[data-tap=pano]');
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${out}/pano.jpg`, type: 'jpeg', quality: 85 });
  await page.tap('[data-tap=pano]');
  await page.setViewportSize({ width: 870, height: 412 });
  await page.waitForTimeout(2000);
  await page.screenshot({ path: `${out}/landscape.jpg`, type: 'jpeg', quality: 85 });
  console.log(await page.evaluate(() => `${window.venus.pace.fps.toFixed(0)} fps, ratio ${window.venus.ratio().toFixed(2)}, ${(window.venus.info.render.triangles / 1e6).toFixed(2)} M triangles`));
  check(!errors.length, `no errors ${errors.join('; ')}`);
  // The game itself is untouched: without the parameter it opens as before.
  const game = await ctx.newPage();
  await game.goto('http://localhost:5196/moon-rover/');
  await game.waitForSelector('#start', { state: 'visible', timeout: 180000 });
  check(!game.url().includes('venus'), 'the plain address still opens the game');
  // The three planets are tabs of one menu.
  await game.screenshot({ path: `${out}/menu.jpg`, type: 'jpeg', quality: 85 });
  await game.click('.world[data-world=venus]');
  await game.waitForFunction(() => window.venus?.isReady(), null, { timeout: 90000 });
  check(game.url().includes('/venus.html'), 'the Venus tab opens Venus');
  await page.click('#worlds [data-world=mars]');
  await page.waitForSelector('#start', { state: 'visible', timeout: 180000 });
  check(await page.evaluate(() => document.body.classList.contains('world-mars')), 'from Venus (opened by the bot) back to Mars');
} catch (e) {
  check(false, e.message);
} finally {
  await ctx.close();
  srv.kill();
}
process.exit(bad ? 1 : 0);
