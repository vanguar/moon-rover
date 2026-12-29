// The game in Safari and in WebKit (Mac, iPhone, iPad): starts every world, looks all round from every camera and
// measures the frames. A black frame, broken (NaN) pixels, a lost WebGL context or a shader error fails the run.
// On a Mac both draw through Metal, as Apple's devices do (.github/workflows/apple.yml runs it there); on Windows only
// WebKit is there and it checks the page alone.
//   node tools/apple.mjs <url of the game> <output folder> [name filter]
// Names starting with "safari" need `sudo safaridriver --enable`.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { devices, webkit } from 'playwright';

const [, , base = 'http://localhost:4173/moon-rover/', out = 'apple-shots', only = ''] = process.argv;
mkdirSync(out, { recursive: true });
const mac = { viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2 };
const ipad = devices['iPad Pro 11 landscape'], iphone = devices['iPhone 14 Pro landscape'];
const MOON = '?world=moon&site=apollo15', MARS = '?world=mars&site=jezero';
const CASES = [
  ['safari-moon-high', null, MOON, 'high'],
  ['safari-moon-ultra', null, MOON, 'ultra'],
  ['safari-moon17-ultra', null, '?world=moon&site=apollo17', 'ultra'],
  ['safari-mars-ultra', null, MARS, 'ultra'],
  ['webkit-moon-ultra', mac, MOON, 'ultra'],
  ['ipad-moon', ipad, MOON, 'auto'],
  ['ipad-mars', ipad, MARS, 'auto'],
  ['iphone-moon', iphone, MOON, 'auto'],
  ['iphone-mars', iphone, MARS, 'auto'],
  ['ipad-venus', ipad, 'venus.html', ''],
].filter((c) => c[0].includes(only) && (c[1] || process.platform === 'darwin'));

/** Playwright's WebKit as { go, run, shot, end }. */
async function openWebkit(dev, quality) {
  const browser = await webkit.launch();
  const ctx = await browser.newContext({ ...dev, locale: 'ru-RU', serviceWorkers: 'block' });
  const page = await ctx.newPage();
  await page.addInitScript(`(${prepare})(${JSON.stringify(quality)})`);
  return {
    go: (u) => page.goto(u),
    run: (f) => page.evaluate(`(${f})()`),
    shot: async (p) => void (await page.screenshot({ path: p, type: 'jpeg', quality: 80, scale: 'css', timeout: 60000 })),
    end: () => browser.close(),
  };
}
/** Safari itself, by WebDriver. */
let driver = null;
async function openSafari(quality) {
  if (!driver) {
    driver = spawn('safaridriver', ['-p', '4444']);
    await sleep(3000);
  }
  const call = async (path, body, method = 'POST') => {
    const r = await fetch(`http://localhost:4444/session${path}`, { method, headers: { 'content-type': 'application/json' }, body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined });
    const v = (await r.json()).value;
    if (v?.error) throw new Error(`${path.split('/').slice(2).join('/')}: ${v.error}: ${v.message}`.replace(/\n/g, ' '));
    return v;
  };
  const s = await call('', { capabilities: { alwaysMatch: { browserName: 'safari' } } });
  const id = `/${s.sessionId}`;
  console.log(`    Safari ${s.capabilities.browserVersion}`);
  await sleep(3000);
  // (Safari may give the tab another name when a page of another site opens in it.)
  const tab = async () => {
    const tabs = await call(`${id}/window/handles`, null, 'GET');
    await call(`${id}/window`, { handle: tabs[tabs.length - 1] });
  };
  await tab();
  await call(`${id}/timeouts`, { script: 300000, pageLoad: 300000 });
  await call(`${id}/window/rect`, { width: 1280, height: 800 }).catch((e) => console.log('   ', e.message));
  const run = (f) => call(`${id}/execute/async`, { script: `const done = arguments[0]; Promise.resolve((${f})()).then(done, (e) => done('failed: ' + e.message));`, args: [] });
  return {
    go: async (u) => {
      // The settings live with the site: set them on a light page of it first.
      await call(`${id}/url`, { url: `${base}icons/favicon-64.png` });
      await sleep(1000);
      await tab();
      await run(`() => { localStorage.setItem('moon-rover-settings', JSON.stringify({ quality: ${JSON.stringify(quality)} })); }`);
      await call(`${id}/url`, { url: u });
      await tab();
      await run(`() => (${prepare})('')`);
    },
    run,
    shot: async (p) => writeFileSync(p.replace('.jpg', '.png'), Buffer.from(await call(`${id}/screenshot`, null, 'GET'), 'base64')),
    end: () => call(id, null, 'DELETE'),
  };
}

function prepare(q) {
  if (q) localStorage.setItem('moon-rover-settings', JSON.stringify({ quality: q }));
  const log = (window.__log = []);
  const err = console.error;
  console.error = (...a) => { log.push(a.map(String).join(' ').slice(0, 1200)); err(...a); };
  addEventListener('error', (e) => log.push(`page: ${e.message} ${e.error?.stack ?? ''}`));
  addEventListener('unhandledrejection', (e) => log.push(`page: ${e.reason} ${e.reason?.stack ?? ''}`));
  addEventListener('webglcontextlost', () => log.push('WebGL context lost'), true);
}

/** In the page: every camera, all round. The darkest frame and the broken pixels before the final pass. */
const look = async () => {
  const g = window.game, r = g.renderer, gl = r.getContext(), c = document.createElement('canvas'), x = c.getContext('2d', { willReadFrequently: true });
  c.width = 160; c.height = 90;
  const lit = () => {
    x.drawImage(r.domElement, 0, 0, 160, 90);
    const d = x.getImageData(0, 0, 160, 90).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 24) n++;
    return Math.round((n / 14400) * 100);
  };
  const broken = () => {
    const t = g.composer?.renderTarget2, u = g.composer?.renderTarget1;
    let n = 0;
    for (const q of [t, u]) {
      if (!q) continue;
      const a = new Uint16Array(q.width * q.height * 4);
      r.readRenderTargetPixels(q, 0, 0, q.width, q.height, a);
      for (let i = 0; i < a.length; i++) if ((a[i] & 0x7c00) === 0x7c00) n++;
    }
    return n;
  };
  const e = gl.getExtension('WEBGL_debug_renderer_info'), rows = [];
  g.setPaused(true);
  for (const mode of ['chase', 'cabin', 'top']) {
    g.setCameraMode?.(mode);
    const row = [];
    for (let k = 0; k < 12; k++) {
      g.orbit.yaw = (k * Math.PI) / 6;
      if (g.look) g.look.yaw = (k * Math.PI) / 6;
      await new Promise((ok) => setTimeout(ok, 120));
      g.render();
      const l = lit(), b = broken();
      row.push(b ? `${l}(${b})` : l);
    }
    rows.push(`${mode}: ${row.join(' ')}`);
  }
  g.setPaused(false);
  g.setCameraMode?.('chase');
  return { gpu: e && gl.getParameter(e.UNMASKED_RENDERER_WEBGL), lost: gl.isContextLost(), err: gl.getError(), level: g.q.level, px: [r.domElement.width, r.domElement.height], fps: Math.round(g.stats?.fps ?? 0), rows };
};

/** In the page: is it drawn at all? Nothing heavy. */
const first = async () => {
  const g = window.game, el = g.renderer.domElement, gl = g.renderer.getContext(), box = el.parentElement, c = document.createElement('canvas'), x = c.getContext('2d');
  let frames = 0;
  const tick = () => { frames++; requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  await new Promise((ok) => setTimeout(ok, 2000));
  const v = { frames, hidden: document.visibilityState, full: !!document.fullscreenElement, win: [innerWidth, innerHeight, devicePixelRatio], box: [box.clientWidth, box.clientHeight], canvas: [el.width, el.height, el.style.width, el.style.height], buffer: [gl.drawingBufferWidth, gl.drawingBufferHeight], max: gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), lost: gl.isContextLost(), err: gl.getError(), level: g.quality.level, paused: g.paused, ratio: g.renderer.getPixelRatio(), pace: g.pace?.scale };
  try {
    c.width = 160; c.height = 90;
    g.render();
    x.drawImage(el, 0, 0, 160, 90);
    const d = x.getImageData(0, 0, 160, 90).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 24) n++;
    v.lit = Math.round((n / 14400) * 100);
  } catch (e) { v.lit = `${e} ${e.stack}`; }
  v.log = window.__log;
  return v;
};

let bad = 0;
for (const [name, dev, path, quality] of CASES) {
  console.log(name);
  const errors = [];
  let p = null;
  try {
    p = dev ? await openWebkit(dev, quality) : await openSafari(quality);
    await p.go(base + path);
    if (quality) {
      await p.run(`async () => { for (let i = 0; i < 600; i++) { const s = document.querySelector('#start'); if (s && s.offsetParent) return; await new Promise((k) => setTimeout(k, 500)); } throw new Error('the menu did not open'); }`);
      await p.run(`async () => { document.querySelector('#start').click(); await new Promise((k) => setTimeout(k, 2000)); document.querySelector('#b-ok').click(); await new Promise((k) => setTimeout(k, 6000)); }`);
      await p.shot(`${out}/${name}-start.jpg`);
      console.log('    at the start', JSON.stringify(await p.run(first)));
      const v = await p.run(look);
      if (typeof v === 'string') throw new Error(v);
      const { rows, ...info } = v;
      console.log('   ', JSON.stringify(info));
      for (const r of rows) console.log('   ', r);
      // (Looking down the sky or into a shadow is dark, yet the ground is never all gone.)
      if (rows[0].split(': ')[1].split(' ').some((n) => parseInt(n) < 10)) errors.push('a black picture');
      if (rows.some((r) => r.includes('('))) errors.push('broken pixels');
      if (info.lost) errors.push('context lost');
    } else await sleep(40000);
    errors.push(...(await p.run('() => window.__log ?? []')));
    await p.shot(`${out}/${name}.jpg`);
  } catch (e) {
    errors.push(`failed: ${e.message.split('\n')[0]}`);
  }
  for (const e of [...new Set(errors)].slice(0, 12)) console.log('  !', e);
  if (errors.length) bad++;
  await p?.end().catch(() => undefined);
}
driver?.kill();
console.log(bad ? `${bad} of ${CASES.length} with errors` : 'all fine');
process.exit(bad ? 1 : 0);
