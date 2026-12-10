// End-to-end check of the Telegram Mini App (src/telegram.ts) in a real browser, with
// Telegram's script and the bot backend mocked. Needs the dev server started with the
// test backend address:  VITE_TG_API=https://tgapi.test npx vite --port 5173 --strictPort
//   node tools/telegram.mjs        (another port: PORT=5180 node tools/telegram.mjs)
import { chromium } from 'playwright';

const ORIGIN = `http://localhost:${process.env.PORT ?? 5173}`;
const URL = `${ORIGIN}/moon-rover/?world=moon&site=apollo15`;
const API = 'https://tgapi.test';
let failed = 0;
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failed++;
};

// Telegram.WebApp stand-in: records the calls, CloudStorage in memory, invoices paid at once.
const MOCK = `(() => {
  const calls = (window.__tg = []);
  const cloud = {};
  const handlers = {};
  const rec = (n) => (...a) => calls.push([n, ...a]);
  const raw = new URLSearchParams(location.hash.slice(1)).get('tgWebAppData') || '';
  window.Telegram = { WebApp: {
    initData: raw, initDataUnsafe: {}, version: '8.0', platform: window.__tgPlatform || 'android', isFullscreen: false,
    isVersionAtLeast: (v) => parseFloat(v) <= 8,
    ready: rec('ready'), expand: rec('expand'), lockOrientation: rec('lockOrientation'),
    requestFullscreen() { calls.push(['requestFullscreen']); this.isFullscreen = true; },
    exitFullscreen() { calls.push(['exitFullscreen']); this.isFullscreen = false; },
    disableVerticalSwipes: rec('disableVerticalSwipes'), setHeaderColor: rec('setHeaderColor'), setBackgroundColor: rec('setBackgroundColor'),
    setBottomBarColor: rec('setBottomBarColor'), openTelegramLink: rec('openTelegramLink'), addToHomeScreen: () => { calls.push(['addToHomeScreen']); (handlers.homeScreenAdded || []).forEach((f) => f()); },
    checkHomeScreenStatus: (cb) => setTimeout(() => cb('missed'), 10),
    onEvent: (e, f) => (handlers[e] ||= []).push(f),
    openInvoice: (url, cb) => { calls.push(['openInvoice', url]); setTimeout(() => cb(window.__invoiceResult || 'paid'), 50); },
    CloudStorage: { getItems: (keys, cb) => setTimeout(() => cb(null, Object.fromEntries(keys.map((k) => [k, cloud[k] || '']))), 10), setItem: (k, v) => { cloud[k] = v; } },
  } };
  window.__cloud = cloud;
  window.__tgEvent = (e) => (handlers[e] || []).forEach((f) => f());
})();`;

const browser = await chromium.launch({ headless: true, channel: 'chrome', args: ['--use-angle=d3d11'] });

async function open({ telegram, played = 0, lang, paidOnServer = false, query = '', platform }) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const log = { errors: [], tgScript: 0, api: [] };
  page.on('pageerror', (e) => log.errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && log.errors.push(m.text().slice(0, 200)));
  await page.route('https://telegram.org/**', (r) => {
    log.tgScript++;
    return r.fulfill({ contentType: 'text/javascript', body: MOCK });
  });
  await page.route(`${API}/api/**`, async (r) => {
    const path = new globalThis.URL(r.request().url()).pathname;
    const body = JSON.parse(r.request().postData() || '{}');
    log.api.push([path, r.request().headers()['content-type'], body.initData?.length > 0]);
    const json = path.endsWith('/status') ? { paid: paidOnServer, price: 150 } : { url: 'https://t.me/$test-invoice', price: 150 };
    return r.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(json) });
  });
  if (platform) await page.addInitScript((pl) => (window.__tgPlatform = pl), platform);
  await page.addInitScript(([p]) => {
    if (p !== null && !sessionStorage.getItem('seeded')) {
      localStorage.setItem('tg-played', String(p));
      sessionStorage.setItem('seeded', '1');
    }
  }, [telegram ? played : null]);
  let url = URL + query;
  if (telegram) {
    const user = JSON.stringify({ id: 42, first_name: 'Test', language_code: lang ?? 'en' });
    const data = new URLSearchParams({ user, auth_date: '1700000000', hash: 'ab' }).toString();
    url += `#tgWebAppData=${encodeURIComponent(data)}&tgWebAppVersion=8.0&tgWebAppPlatform=android`;
  }
  await page.goto(url);
  log.noteOnLoad = await page.isVisible('#load-note');
  await page.waitForSelector('#start', { state: 'visible', timeout: 200000 });
  return { page, ctx, log, url };
}

const visible = (page, sel) => page.isVisible(sel);
const start = async (page) => {
  await page.click('#start');
  await page.waitForTimeout(1500);
  if (await visible(page, '#brief')) await page.click('#b-ok');
  await page.waitForTimeout(300);
};

// 1. The plain website: nothing of Telegram, no paywall, the game runs.
{
  const { page, ctx, log } = await open({ telegram: false });
  check(!(await page.evaluate(() => document.body.classList.contains('tg'))), 'website: no tg class');
  check(log.tgScript === 0, 'website: Telegram script not loaded');
  check(!(await visible(page, '.tg-home')), 'website: no home-screen button');
  await start(page);
  await page.waitForTimeout(4000);
  check(!(await visible(page, '#paywall')), 'website: no paywall');
  check(await page.evaluate(() => !window.game.paused), 'website: driving');
  check(log.api.length === 0, 'website: no backend calls');
  check(log.errors.length === 0, `website: no errors ${log.errors.join(' | ')}`);
  await ctx.close();
}

// 2. Telegram, trial nearly used up: the paywall after the last seconds, menu, pay.
{
  const { page, ctx, log } = await open({ telegram: true, played: 112, lang: 'de' });
  check(await page.evaluate(() => document.body.classList.contains('tg')), 'tg: tg class');
  check(await page.evaluate(() => document.documentElement.lang === 'de'), 'tg: language from the Telegram user (de)');
  const calls = await page.evaluate(() => window.__tg.map((c) => c[0]));
  for (const c of ['ready', 'expand', 'requestFullscreen', 'disableVerticalSwipes']) check(calls.includes(c), `tg: ${c}()`);
  await page.waitForTimeout(500);
  check(await visible(page, 'button.tg-home'), 'tg: home-screen button on the title screen');
  check(log.api.some(([p, ct, auth]) => p === '/api/status' && ct === 'text/plain' && auth), 'tg: status asked with initData, no preflight');
  // The menu does not use the trial up.
  await page.waitForTimeout(3000);
  const idle = await page.evaluate(() => Number(localStorage.getItem('tg-played')));
  check(idle === 112, `tg: time not counted on the title screen (${idle})`);
  await start(page);
  check(await page.evaluate(() => window.__tg.some((c) => c[0] === 'lockOrientation')), 'tg: landscape locked on start');
  // App minimised inside Telegram: not counted.
  await page.evaluate(() => window.__tgEvent('deactivated'));
  await page.waitForTimeout(3000);
  check(!(await visible(page, '#paywall')), 'tg: minimised app does not use the trial up');
  await page.evaluate(() => window.__tgEvent('activated'));
  await page.waitForSelector('#paywall', { state: 'visible', timeout: 15000 });
  check(true, 'tg: paywall after the trial');
  check(await page.evaluate(() => window.game.paused), 'tg: game paused under the paywall');
  check((await page.textContent('#pay-label')).includes('150'), `tg: price on the button: ${await page.textContent('#pay-label')}`);
  check(await page.evaluate(() => window.__cloud['tg-played'] === '120'), 'tg: played time saved in CloudStorage');
  // Menu, then Continue: the paywall again, the drive does not resume.
  await page.click('#pay-menu');
  await page.waitForTimeout(500);
  check((await visible(page, '#menu')) && !(await visible(page, '#paywall')), 'tg: "menu" opens the menu');
  await page.click('#start');
  await page.waitForTimeout(500);
  check((await visible(page, '#paywall')) && (await page.evaluate(() => window.game.paused)), 'tg: Continue shows the paywall again');
  // Esc from the paywall: the menu.
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  check((await visible(page, '#menu')) && !(await visible(page, '#paywall')), 'tg: Esc from the paywall opens the menu');
  await page.click('#start');
  await page.waitForTimeout(500);
  // Cancelled payment: stays locked.
  await page.evaluate(() => (window.__invoiceResult = 'cancelled'));
  await page.click('#pay-buy');
  await page.waitForTimeout(800);
  check((await visible(page, '#paywall')) && (await page.evaluate(() => window.game.paused)), 'tg: cancelled payment keeps the paywall');
  await page.evaluate(() => (window.__invoiceResult = 'failed'));
  await page.click('#pay-buy');
  await page.waitForTimeout(800);
  check((await page.textContent('#pay-status')).length > 0, `tg: failure shown: ${await page.textContent('#pay-status')}`);
  // Paid.
  await page.evaluate(() => (window.__invoiceResult = 'paid'));
  await page.click('#pay-buy');
  await page.waitForTimeout(1000);
  check(log.api.some(([p]) => p === '/api/invoice'), 'tg: invoice requested');
  check(!(await visible(page, '#paywall')), 'tg: paywall closed after payment');
  check(await page.evaluate(() => !window.game.paused), 'tg: drive resumed after payment');
  check(await page.evaluate(() => localStorage.getItem('tg-paid') === '1' && window.__cloud['tg-paid'] === '1'), 'tg: purchase saved (local + CloudStorage)');
  await page.waitForTimeout(3000);
  check(!(await visible(page, '#paywall')), 'tg: no paywall after purchase');
  // Home screen shortcut (in the menu).
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  await page.click('button.tg-home');
  await page.waitForTimeout(100);
  check(await page.evaluate(() => window.__tg.some((c) => c[0] === 'addToHomeScreen')), 'tg: add to home screen called');
  check(!(await visible(page, '.tg-home')), 'tg: home-screen button hidden once added');
  check(log.errors.length === 0, `tg: no errors ${log.errors.join(' | ')}`);
  await ctx.close();
}

// 3. Bought on another device: the backend says paid, no paywall even past the trial.
{
  const { page, ctx, log } = await open({ telegram: true, played: 500, paidOnServer: true, lang: 'ru' });
  check(await page.evaluate(() => document.documentElement.lang === 'ru'), 'tg paid: language ru');
  await page.waitForTimeout(800);
  await start(page);
  await page.waitForTimeout(3000);
  check(!(await visible(page, '#paywall')) && (await page.evaluate(() => !window.game.paused)), 'tg paid: drives freely');
  check(log.errors.length === 0, `tg paid: no errors ${log.errors.join(' | ')}`);
  await ctx.close();
}

// 4. Trial already over at launch (reopened app): Start shows the paywall, the landing film too.
{
  const { page, ctx } = await open({ telegram: true, played: 120 });
  await page.waitForTimeout(800);
  await page.click('#start');
  await page.waitForTimeout(800);
  check(await visible(page, '#paywall'), 'tg over: Start shows the paywall');
  await page.click('#pay-menu');
  await page.click('#land-watch');
  await page.waitForTimeout(800);
  check((await visible(page, '#paywall')) && !(await page.evaluate(() => window.game.isLanding)), 'tg over: no landing film past the trial');
  await ctx.close();
}

// 5. Language chosen in the bot (?lang=): applied once, a later change in Settings is kept.
{
  const { page, ctx, log, url } = await open({ telegram: true, lang: 'en', query: '&lang=uk' });
  check(log.noteOnLoad, 'first visit: loading note shown');
  check(await page.evaluate(() => document.documentElement.lang === 'uk'), 'bot language uk applied');
  await page.evaluate(() => document.querySelector('[data-mt="settings"]').click());
  await page.selectOption('#lang', 'de');
  await page.reload();
  await page.waitForSelector('#start', { state: 'visible', timeout: 200000 });
  check(await page.evaluate(() => document.documentElement.lang === 'de'), 'Settings choice kept on relaunch with the same ?lang');
  await page.goto(url.replace('lang=uk', 'lang=zh'));
  await page.waitForSelector('#start', { state: 'visible', timeout: 200000 });
  check(await page.evaluate(() => document.documentElement.lang === 'zh'), 'a new bot choice (zh) applied');
  check(log.errors.length === 0, `lang: no errors ${log.errors.join(' | ')}`);
  await ctx.close();
}

// 6. Telegram Desktop: the menu in the narrow window, full screen for the drive, back on Exit.
{
  const { page, ctx, log } = await open({ telegram: true, platform: 'tdesktop', paidOnServer: true });
  await page.setViewportSize({ width: 470, height: 780 });
  await page.waitForTimeout(300);
  check(await page.evaluate(() => !window.__tg.some((c) => c[0] === 'requestFullscreen')), 'desktop: no full screen for the menu');
  check(await page.evaluate(() => document.querySelector('#menu').scrollWidth <= innerWidth), 'desktop: menu fits the narrow window');
  await start(page);
  check(await page.evaluate(() => window.__tg.some((c) => c[0] === 'requestFullscreen') && !window.__tg.some((c) => c[0] === 'lockOrientation')), 'desktop: full screen on start');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  await page.click('#exit');
  await page.waitForTimeout(400);
  check(await page.evaluate(() => window.__tg.some((c) => c[0] === 'exitFullscreen')), 'desktop: Exit leaves full screen');
  check(log.errors.length === 0, `desktop: no errors ${log.errors.join(' | ')}`);
  await ctx.close();
}

// 7. Switching the world from a Telegram address without ?world= (only #tgWebAppData): must reload.
{
  const { page, ctx, log, url } = await open({ telegram: true, paidOnServer: true });
  const tgUrl = `${ORIGIN}/moon-rover/?lang=en` + url.slice(url.indexOf('#'));
  await page.goto(tgUrl);
  await page.waitForSelector('#start', { state: 'visible', timeout: 200000 });
  await page.evaluate(() => document.querySelector('.world[data-world="mars"]').click());
  const ok = await page.waitForFunction(() => document.body.classList.contains('world-mars') && !!document.querySelector('#start') && getComputedStyle(document.querySelector('#ready')).display !== 'none', null, { timeout: 120000 }).then(() => true, () => false);
  check(ok, 'switch to Mars from a Telegram address reloads into Mars');
  check(log.errors.length === 0, `switch: no errors ${log.errors.join(' | ')}`);
  await ctx.close();
}

// 8. A Mini App link with ?startapp=gale (AstroPoint's Mars globe) opens Gale once; a later
//    switch keeps the player's choice; the AstroPoint line under the menu opens its bot in Telegram.
{
  const { page, ctx, log, url } = await open({ telegram: true, paidOnServer: true });
  const user = JSON.stringify({ id: 42, first_name: 'Test', language_code: 'en' });
  const data = new URLSearchParams({ user, auth_date: '1700000000', start_param: 'gale', hash: 'ab' }).toString();
  const startUrl = `${ORIGIN}/moon-rover/?tgWebAppStartParam=gale#tgWebAppData=${encodeURIComponent(data)}&tgWebAppVersion=8.0&tgWebAppPlatform=android`;
  await page.evaluate(() => sessionStorage.clear());
  await page.goto(startUrl);
  await page.waitForSelector('#start', { state: 'visible', timeout: 200000 });
  check(await page.evaluate(() => document.body.classList.contains('world-mars') && !!document.querySelector('.site-btn.on[data-site="gale"]')), 'startapp=gale opens Mars at Gale');
  await page.reload();
  await page.waitForSelector('#start', { state: 'visible', timeout: 200000 });
  await page.evaluate(() => document.querySelector('.world[data-world="moon"]').click());
  const back = await page.waitForFunction(() => document.body.classList.contains('world-moon') && getComputedStyle(document.querySelector('#ready')).display !== 'none', null, { timeout: 120000 }).then(() => true, () => false);
  check(back, 'after startapp a switch to the Moon is kept');
  check(await page.evaluate(() => document.querySelector('#sky-promo').textContent.includes('AstroPoint')), 'AstroPoint line under the menu');
  await page.evaluate(() => document.querySelector('#sky-promo').click());
  check(await page.evaluate(() => window.__tg.some((c) => c[0] === 'openTelegramLink' && c[1] === 'https://t.me/AstroPointSkyBot')), 'AstroPoint line opens its bot in Telegram');
  check(log.errors.length === 0, `startapp: no errors ${log.errors.join(' | ')}`);
  void url;
  await ctx.close();
}

// 9. "Share": in Telegram the share sheet with the Mini App link to this site; on the website
// (no system sheet in desktop Chrome) the website link is copied.
{
  const { page, ctx, log } = await open({ telegram: true, lang: 'ru', query: '' });
  await page.click('#share');
  await page.waitForTimeout(300);
  const link = await page.evaluate(() => window.__tg.find((c) => c[0] === 'openTelegramLink')?.[1] ?? '');
  const u = new globalThis.URL(link || 'https://x/');
  check(u.href.startsWith('https://t.me/share/url?'), `share/tg: Telegram share sheet (${link.slice(0, 40)})`);
  check(u.searchParams.get('url') === 'https://t.me/RegolithRoverBot/play?startapp=apollo15', 'share/tg: Mini App link with this site');
  check((u.searchParams.get('text') ?? '').includes('Луны'), 'share/tg: text in the player language');
  check(log.errors.length === 0, `share/tg: no errors ${log.errors.join(' | ')}`);
  await ctx.close();
}
{
  const { page, ctx, log } = await open({ telegram: false, query: '' });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate(() => delete Navigator.prototype.share);
  await page.click('#share');
  await page.waitForTimeout(300);
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  check(clip.includes(`${ORIGIN}/moon-rover/?world=moon&site=apollo15`), 'share/web: website link copied');
  check(/✓/.test(await page.textContent('#share')), 'share/web: "copied" shown on the button');
  check(log.errors.length === 0, `share/web: no errors ${log.errors.join(' | ')}`);
  await ctx.close();
}

await browser.close();
console.log(failed ? `${failed} FAILED` : 'ALL OK');
process.exit(failed ? 1 : 0);
