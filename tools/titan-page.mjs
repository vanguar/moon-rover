// Opens titan.html for the checks: installed Chrome, localhost only, one profile. Prints page errors.
import { chromium } from 'playwright';
export async function open(touch = false, url = 'http://localhost:5195/titan.html') {
  const ctx = await chromium.launchPersistentContext('raw_data/titan-profile', {
    headless: true, channel: 'chrome', serviceWorkers: 'block',
    ...(touch ? { viewport: { width: 412, height: 870 }, deviceScaleFactor: 2.6, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36' } : { viewport: { width: 1280, height: 720 } }),
    args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
      '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-first-run'],
  });
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', (e) => { errors.push(e.message); console.log('PAGE ERROR', e.message); });
  page.on('console', (m) => { if (m.type() === 'error' || /THREE|WebGL/.test(m.text())) { if (errors.push(m.text()) < 5) console.log('CONSOLE', m.text().slice(0, 1500)); } });
  const t0 = Date.now();
  await page.goto(url);
  await page.waitForFunction(() => window.titan?.isReady(), null, { timeout: 90000 });
  console.log('ready after', Date.now() - t0, 'ms');
  return { page, ctx, errors, close: () => ctx.close() };
}
