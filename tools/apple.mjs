// The game in WebKit (Safari, iPhone, iPad): starts every world, takes a picture and measures it.
// A black frame, a lost WebGL context or a shader error fails the run. On a Mac WebKit draws through Metal as Apple's
// devices do (.github/workflows/apple.yml runs it there); on Windows it only checks the page.
//   node tools/apple.mjs <url of the game> <output folder> [name filter]
import { mkdirSync } from 'node:fs';
import { devices, webkit } from 'playwright';

const [, , base = 'http://localhost:4173/moon-rover/', out = 'apple-shots', only = ''] = process.argv;
mkdirSync(out, { recursive: true });
const mac = { viewport: { width: 1440, height: 800 }, deviceScaleFactor: 2 };
const ipad = devices['iPad Pro 11 landscape'], iphone = devices['iPhone 14 Pro landscape'];
const CASES = [
  ['mac-moon-auto', mac, '?world=moon&site=apollo15', 'auto'],
  ['mac-moon-ultra', mac, '?world=moon&site=apollo15', 'ultra'],
  ['mac-moon17-high', mac, '?world=moon&site=apollo17', 'high'],
  ['mac-mars-auto', mac, '?world=mars&site=jezero', 'auto'],
  ['ipad-moon', ipad, '?world=moon&site=apollo15', 'auto'],
  ['ipad-mars', ipad, '?world=mars&site=jezero', 'auto'],
  ['iphone-moon', iphone, '?world=moon&site=apollo15', 'auto'],
  ['iphone-mars', iphone, '?world=mars&site=jezero', 'auto'],
  ['ipad-venus', ipad, 'venus.html', ''],
].filter((c) => c[0].includes(only));

const browser = await webkit.launch();
let bad = 0;
for (const [name, dev, path, quality] of CASES) {
  const ctx = await browser.newContext({ ...dev, locale: 'ru-RU', serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`page: ${e.message}`));
  page.on('crash', () => errors.push('the page crashed'));
  page.on('console', (m) => {
    const s = m.text();
    if (m.type() === 'error' || /WebGL|context/i.test(s)) errors.push(`${m.type()}: ${s.slice(0, 1200)}`);
    if (/^\[(load|quality)/.test(s)) console.log('   ', s);
  });
  await page.addInitScript((q) => {
    if (q) localStorage.setItem('moon-rover-settings', JSON.stringify({ quality: q }));
    addEventListener('webglcontextlost', () => console.error('WebGL context lost'), true);
  }, quality);
  console.log(name);
  try {
    await page.goto(base + path);
    if (quality) {
      await page.waitForSelector('#start', { state: 'visible', timeout: 300000 });
      await page.click('#start');
      await page.waitForTimeout(1500);
      if (await page.isVisible('#b-ok')) await page.click('#b-ok');
      await page.waitForTimeout(8000);
      console.log('   ', await page.evaluate(() => {
        const g = window.game, gl = g.renderer.getContext(), e = gl.getExtension('WEBGL_debug_renderer_info');
        return JSON.stringify({ gpu: e && gl.getParameter(e.UNMASKED_RENDERER_WEBGL), lost: gl.isContextLost(), err: gl.getError(), level: g.q.level, camera: g.camera.position.toArray(), calls: g.renderer.info.render, fps: g.stats?.fps, units: gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS) });
      }));
    } else await page.waitForTimeout(40000);
    // The drawing itself, read back right after a frame: how much of it is not black.
    const lit = quality
      ? await page.evaluate(() => {
          const g = window.game, c = document.createElement('canvas'), x = c.getContext('2d');
          c.width = 160; c.height = 90;
          g.render();
          x.drawImage(g.renderer.domElement, 0, 0, 160, 90);
          const d = x.getImageData(0, 0, 160, 90).data;
          let n = 0;
          for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 24) n++;
          return n / 14400;
        })
      : 1;
    console.log(`    lit ${(lit * 100).toFixed(1)} %`);
    if (lit < 0.2) errors.push('the picture is black');
  } catch (e) {
    errors.push(`failed: ${e.message.split('\n')[0]}`);
  }
  await page.screenshot({ path: `${out}/${name}.png`, timeout: 60000 }).catch((e) => errors.push(`screenshot: ${e.message.split('\n')[0]}`));
  for (const e of [...new Set(errors)].slice(0, 12)) console.log('  !', e);
  if (errors.length) bad++;
  await ctx.close();
}
await browser.close();
console.log(bad ? `${bad} of ${CASES.length} with errors` : 'all fine');
process.exit(bad ? 1 : 0);
