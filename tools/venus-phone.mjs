// The way a player on a phone comes to Venus: the bot's link, touch controls, sound, the trial and the
// purchase (Telegram and the payment server are stand-ins, nothing is paid). After a build with
// VITE_TG_API=https://pay.test npm run build:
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
  await ctx.route('https://telegram.org/**', (r) => r.fulfill({ contentType: 'text/javascript', body: `
    const cloud = {};
    window.Telegram = { WebApp: { initData: 'test', initDataUnsafe: {}, version: '8.0', platform: 'android', isVersionAtLeast: () => true, ready() {}, expand() {}, requestFullscreen() {}, exitFullscreen() {},
      lockOrientation() {}, disableVerticalSwipes() {}, setHeaderColor() {}, setBackgroundColor() {}, setBottomBarColor() {}, addToHomeScreen() {}, checkHomeScreenStatus(cb) { cb('added'); }, onEvent() {},
      openInvoice(url, cb) { window.invoice = url; setTimeout(() => cb(window.payResult), 200); },
      CloudStorage: { getItems(k, cb) { cb(null, cloud); }, setItem(k, v) { cloud[k] = v; } } } };` }));
  await ctx.route('https://pay.test/**', (r) => r.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: r.request().url().endsWith('/invoice') ? '{"url":"https://t.me/$test","price":150}' : '{"paid":false,"price":150}' }));
  const page = await ctx.newPage(), urls = [], errors = [];
  page.on('request', (r) => urls.push(r.url()));
  page.on('pageerror', (e) => errors.push(e.message));
  const data = encodeURIComponent('user=%7B%22id%22%3A1%7D&start_param=venus&hash=x');
  // (A profile of an earlier run may hold a finished trial.)
  await page.goto('http://localhost:5196/moon-rover/icons/favicon-64.png');
  await page.evaluate(() => localStorage.clear());
  urls.length = 0;
  const t0 = Date.now();
  await page.goto(`http://localhost:5196/moon-rover/?tgWebAppStartParam=venus#tgWebAppData=${data}&tgWebAppVersion=8.0&tgWebAppPlatform=android`);
  await page.waitForFunction(() => window.venus?.isReady(), null, { timeout: 90000 });
  console.log('ready after', Date.now() - t0, 'ms');
  check(page.url().includes('/venus.html#tgWebAppData='), 'the bot link leads to Venus with its launch data');
  check(!urls.some((u) => /\/data\/|\/models\//.test(u)), 'no data of the game downloaded');
  console.log(urls.length, 'requests');
  check(await page.locator('#story').isVisible(), 'the mission is offered');
  await page.screenshot({ path: `${out}/story.jpg`, type: 'jpeg', quality: 85 });
  await page.tap('#go');
  check(await page.evaluate(() => window.venus.mission.state === 'run'), 'and begins');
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
  const loud = () => page.evaluate(() => { const m = window.venus.sound.meter, d = new Float32Array(m.fftSize); let s = 0, p = 0, n = 0;
    return new Promise((res) => { const t = setInterval(() => { m.getFloatTimeDomainData(d); for (const v of d) { s += v * v; p = Math.max(p, Math.abs(v)); } if (++n > 25) { clearInterval(t); res([Math.sqrt(s / n / d.length), p]); } }, 40); }); });
  // (Gusts come at random: a steady wind while the steps are measured.)
  await page.evaluate(() => { const s = window.venus.sound; s.gustIn = 1e9; s.wind.gain.cancelScheduledValues(0); s.wind.gain.value = 0.15; });
  await page.waitForTimeout(300);
  const walking = await loud();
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
  const still = await loud();
  check(still[0] > 0.002 && walking[0] > still[0] * 1.3 && walking[1] < 0.95, `sound: standing ${still[0].toFixed(3)}, walking ${walking[0].toFixed(3)}, peak ${walking[1].toFixed(2)}`);
  check(await page.evaluate(() => window.venus.sound.steps?.duration > 9), 'the recorded steps are loaded');
  await page.tap('#mute');
  await page.waitForTimeout(900);
  check((await loud())[0] < 0.0005, 'the sound button silences it');
  await page.tap('#mute');
  await touch('touchStart', [[200, 300, 1], [220, 300, 2]]);
  const d0 = await page.evaluate(() => window.venus.orbit.dist);
  await touch('touchMove', [[150, 300, 1], [280, 300, 2]]);
  await touch('touchEnd', []);
  check((await page.evaluate(() => window.venus.orbit.dist)) < d0, 'a pinch comes closer');
  await page.tap('[data-tap=pano]');
  await page.waitForTimeout(1500);
  check(await page.locator('#real').isVisible(), 'the link to the real picture is there');
  await page.screenshot({ path: `${out}/pano.jpg`, type: 'jpeg', quality: 85 });
  await page.tap('[data-tap=pano]');
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${out}/pano2.jpg`, type: 'jpeg', quality: 85 });
  await page.tap('[data-tap=pano]');
  await page.setViewportSize({ width: 870, height: 412 });
  await page.waitForTimeout(2000);
  await page.screenshot({ path: `${out}/landscape.jpg`, type: 'jpeg', quality: 85 });
  check(!(await page.locator('#real').isVisible()), 'and gone with the scanner view');
  await page.tap('[data-tap=pano]');
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${out}/pano-wide.jpg`, type: 'jpeg', quality: 85 });
  await page.tap('[data-tap=pano]');
  await page.tap('[data-tap=pano]');
  console.log(await page.evaluate(() => `${window.venus.pace.fps.toFixed(0)} fps, ratio ${window.venus.ratio().toFixed(2)}, ${(window.venus.info.render.triangles / 1e6).toFixed(2)} M triangles`));
  // The trial shared with the Moon and Mars: 120 s, then the wall; a refused payment keeps it, a paid one opens the game.
  const played = await page.evaluate(() => Number(localStorage.getItem('tg-played')));
  check(played > 5 && played < 100, `the free time is being counted: ${played} s`);
  await page.evaluate(() => localStorage.setItem('tg-played', '118'));
  await page.reload();
  await page.waitForFunction(() => window.venus?.isReady(), null, { timeout: 90000 });
  await page.waitForTimeout(3500);
  const wall = () => page.evaluate(() => document.getElementById('paywall').classList.contains('on'));
  check(!(await wall()), 'time does not run before the first touch');
  await page.tap('#stroll');
  await page.waitForTimeout(3500);
  check(await wall(), 'the wall comes when the two minutes are up');
  await page.screenshot({ path: `${out}/paywall.jpg`, type: 'jpeg', quality: 85 });
  await page.evaluate(() => { window.payResult = 'cancelled'; });
  await page.tap('#pay-buy');
  await page.waitForTimeout(1200);
  check(await wall(), 'a cancelled payment leaves the wall');
  await page.evaluate(() => { window.payResult = 'paid'; });
  await page.tap('#pay-buy');
  await page.waitForTimeout(1200);
  check(!(await wall()) && (await page.evaluate(() => localStorage.getItem('tg-paid'))) === '1', 'a payment opens the game, on the Moon and Mars too');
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
