import { installStableShadows } from './render/shadowFilter';
import * as THREE from 'three';
import './style.css';
import './ui/garage.css';
import { autoQuality, isMobile, LEVEL_ORDER, loadSettings, makeQuality, saveAutoQuality, saveSettings, type QualityLevel } from './config';
import { Game } from './Game';
import type { WeatherMode } from './fx/MarsWeather';
import { detectLang, lang, LANGS, setLang, setTouch, setVariant, t, type Lang } from './i18n';
import type { Action } from './input/Input';
import { fetchBlob } from './net';
import { ITCH, ITCH_URL, siteUrl } from './platform';
import { loadNasaModel } from './rover/models/nasa';
import { ROVERS, roversFor } from './rover/specs';
import { loadTerrainData } from './terrain/TerrainData';
import { Garage } from './ui/Garage';
import { prefetchInBackground, prefetchSite } from './ui/prefetch';
import { dataUrl } from './version';
import { enterDrive, GAME_TG, homeScreen, inTelegram, launchSite, leaveDrive, SKY_TG, loadTelegram, setupWebApp, telegramLang, TG_API, Trial } from './telegram';
import { setSite, setWorld, WORLDS, type WorldId } from './world';

const BASE = import.meta.env.BASE_URL;

// PWA: always run the newest build (see src/sw.ts).
// - updateViaCache 'none': GitHub Pages serves sw.js with max-age=600; without
//   this the update check can look at a stale HTTP-cached copy for 10 minutes;
// - an update check at every launch and every return to the foreground;
// - when a new worker replaces an old one (the first launch after a deploy), the
//   page is reloaded once if it is not the build that worker serves (a page from
//   an older worker's cache) — on the title screen at once, during a drive only
//   once the app goes to the background. The page itself is fetched network-first,
//   so normally it is already the new build and loading is not started over;
// - on the very first visit the worker is registered only after the game has
//   loaded: its precache would otherwise download the same files again, in
//   parallel with the page's own downloads.
declare const __APP_BUILD__: string;
let playing = false;
let pendingReload = false;
let reloaded = false;
const reloadNow = () => {
  if (reloaded) return;
  reloaded = true;
  location.reload();
};

/** Does the active worker serve this page's own build? false when it cannot tell. */
function workerServesThisBuild(): Promise<boolean> {
  const sw = navigator.serviceWorker.controller;
  if (!sw) return Promise.resolve(false);
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    const timer = setTimeout(() => resolve(false), 2000);
    ch.port1.onmessage = (e) => {
      clearTimeout(timer);
      resolve(e.data === true);
    };
    sw.postMessage({ type: 'HAS_URL', url: import.meta.url }, [ch.port2]);
  });
}

function registerServiceWorker(): void {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) return; // first install: the page is already fresh
    void workerServesThisBuild().then((fresh) => {
      if (fresh) return;
      if (playing) pendingReload = true;
      else reloadNow();
    });
  });
  navigator.serviceWorker
    .register(`${BASE}sw.js`, { scope: BASE, updateViaCache: 'none' })
    .then((reg) => {
      const check = () => {
        if (navigator.onLine) void reg.update().catch(() => undefined);
      };
      check();
      if (reg.waiting) reg.waiting.postMessage('SKIP_WAITING');
      reg.addEventListener('updatefound', () => {
        const w = reg.installing;
        w?.addEventListener('statechange', () => {
          if (w.state === 'installed' && navigator.serviceWorker.controller) w.postMessage('SKIP_WAITING');
        });
      });
      document.addEventListener('visibilitychange', () => {
        if (document.hidden && pendingReload) reloadNow();
        else if (!document.hidden) check();
      });
      setInterval(check, 30 * 60 * 1000);
    })
    .catch((e) => console.warn('[SW] registration failed', e));
}

const useServiceWorker = !ITCH && 'serviceWorker' in navigator && import.meta.env.PROD;
if (useServiceWorker && navigator.serviceWorker.controller) registerServiceWorker();

/** Emergency reset: drop the worker and the caches, then load from the network. */
async function hardReset(): Promise<void> {
  setTimeout(reloadNow, 4000);
  try {
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.filter((r) => r.scope === siteUrl()).map((r) => r.unregister()));
    }
    if (window.caches) {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith('planetokhod:') || k.startsWith('workbox') || k === 'pages' || k === 'mars-data').map((k) => caches.delete(k)));
    }
  } finally {
    reloadNow();
  }
}

// Before any material compiles (the garage preview renders first).
installStableShadows();

const $ = <T extends HTMLElement>(s: string) => document.querySelector<T>(s)!;

if (isMobile) document.body.classList.add('mobile');
// Opened as a Telegram Mini App: Telegram's script loads alongside the game data.
if (inTelegram) document.body.classList.add('tg');
const telegram = loadTelegram().then((wa) => {
  if (wa) setupWebApp(wa);
  // Our planetarium AstroPoint (a line under the menu) lives in Telegram: from inside it, without a browser in between.
  if (wa)
    $<HTMLAnchorElement>('#sky-promo').addEventListener('click', (e) => {
      e.preventDefault();
      wa.openTelegramLink(SKY_TG);
    });
  return wa;
});

/**
 * "Share" (menu): a friend opens this landing site. In Telegram: the Mini App link through
 * Telegram's share sheet; elsewhere the website link through the system sheet, or copied.
 * On itch.io: the game's page there.
 */
async function share(btn: HTMLButtonElement): Promise<void> {
  const text = t('shareText');
  const wa = await telegram;
  if (wa) {
    const url = `${GAME_TG}?startapp=${SITE.id}`;
    wa.openTelegramLink(`https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`);
    return;
  }
  const url = ITCH ? ITCH_URL : siteUrl(`?world=${W.id}&site=${SITE.id}`);
  if (navigator.share) {
    try {
      await navigator.share({ title: document.title, text, url });
      return;
    } catch (e) {
      // Closed by the player - or not allowed (a frame on another site): copy the link instead.
      if (!(e instanceof DOMException && e.name === 'NotAllowedError')) return;
    }
  }
  const label = btn.querySelector('span')!;
  try {
    await navigator.clipboard.writeText(`${text}
${url}`);
    label.textContent = t('shareCopied');
  } catch {
    if (!ITCH) {
      prompt(t('share'), url);
      return;
    }
    // No clipboard access and no prompt() in a frame: the old copy command.
    const area = document.createElement('textarea');
    area.value = `${text}\n${url}`;
    document.body.append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    if (!ok) {
      window.open(url, '_blank', 'noopener');
      return;
    }
    label.textContent = t('shareCopied');
  }
  setTimeout(() => (label.textContent = t('share')), 2500);
}

const settings = loadSettings() as ReturnType<typeof loadSettings> & { lang?: Lang };
// ?world=mars in the URL overrides the saved choice (shareable links).
const urlWorld = new URLSearchParams(location.search).get('world');
if (urlWorld === 'moon' || urlWorld === 'mars') settings.world = urlWorld;
// In Telegram, the Mini App link's ?startapp=<site> picks the world and site (once per launch).
const startSite = launchSite();
const startWorld = (Object.keys(WORLDS) as WorldId[]).find((w) => WORLDS[w].sites.some((s) => s.id === startSite));
if (startWorld) settings.world = startWorld;
const W = setWorld(settings.world);
// ?site=apollo17 likewise picks the landing site.
const SITE = setSite(new URLSearchParams(location.search).get('site') ?? (startWorld ? startSite : settings.site[W.id]));
document.body.classList.add(`world-${W.id}`);
setVariant(W.id, SITE.id);
setTouch(isMobile);
// The touch help lists every toolbar button by its icon (photo, cameras, EVA, ...).
for (const b of document.querySelectorAll<HTMLButtonElement>('#toolbar .tb:not(.zoom):not(.desk):not(.heli-only)')) {
  const row = document.createElement('div');
  row.className = 'krow';
  for (const c of ['mars-only', 'moon-only']) if (b.classList.contains(c)) row.classList.add(c);
  const icon = document.createElement('span');
  icon.className = 'keys ticon';
  icon.append(b.querySelector('svg')!.cloneNode(true));
  const label = document.createElement('span');
  label.dataset.i18n = b.dataset.i18nTitle!;
  row.append(icon, label);
  $('.tabpane[data-pane="tc"]').append(row);
}
// ?lang= (the language chosen in the Telegram bot): applied once per choice, so a later
// change in Settings is kept until another language is chosen in the bot.
const urlLang = new URLSearchParams(location.search).get('lang');
if (LANGS.some((l) => l.id === urlLang)) {
  try {
    if (localStorage.getItem('lang-from-url') !== urlLang) {
      localStorage.setItem('lang-from-url', urlLang!);
      settings.lang = urlLang as Lang;
      saveSettings(settings);
    }
  } catch {
    settings.lang = urlLang as Lang; // no storage: this session only
  }
}
setLang(settings.lang ?? detectLang(telegramLang()));
/** itch.io (no service worker to tell): has the game already loaded once in this browser? */
function loadedBefore(): boolean {
  try {
    return localStorage.getItem('moon-rover-loaded') === '1';
  } catch {
    return false;
  }
}
// First visit (no service worker yet): the terrain data has to be downloaded once.
if (ITCH ? !loadedBefore() : !navigator.serviceWorker?.controller) $('#load-note').classList.remove('hidden');

const loadBar = $<HTMLDivElement>('#load-bar');
const loadText = $<HTMLDivElement>('#load-text');
const loadPct = $('#load-pct');
const progress = { height: 0, ortho: 0, other: 0 };
/** Share of the bar already reached by the stages after the downloads (physics, terrain, shaders). */
let stageFloor = 0;
const setBar = (p: number) => {
  const v = Math.round(Math.max(p, stageFloor) * 100);
  loadBar.style.width = `${v}%`;
  loadPct.textContent = `${v} %`;
};
// The downloads fill the bar to 80 %, the stages after them the rest.
const showProgress = () => setBar((progress.height * 0.5 + progress.ortho * 0.3 + progress.other * 0.2) * 0.8);
const loadStage = (key: string, floor: number) => {
  loadText.textContent = t(key);
  stageFloor = floor;
  setBar(0);
};

/**
 * Image texture decoded off the main thread (createImageBitmap): an <img> is decoded
 * synchronously during the WebGL upload, ~0.3 s per 4096² JPEG on a laptop. An
 * ImageBitmap ignores Texture.flipY, so the flip three.js would apply at upload
 * (flipY = true, the Texture default) is done while decoding; consumers that set
 * flipY = false get the image as stored. The data images carry no colour profile.
 */
/** key: progress bar share ('late': loaded after the title screen, not on the bar). */
async function loadTexture(url: string, key: 'ortho' | 'other' | 'late', flipY: boolean): Promise<THREE.Texture> {
  const blob = await fetchBlob(url, key === 'ortho' ? (f) => {
    progress.ortho = f;
    showProgress();
  } : undefined);
  let tex: THREE.Texture;
  try {
    const bmp = await createImageBitmap(blob, { imageOrientation: flipY ? 'flipY' : 'from-image', premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    tex = new THREE.Texture(bmp);
    tex.flipY = false;
  } catch {
    // No ImageBitmap decoding of this image here: the regular <img> path.
    const src = URL.createObjectURL(blob);
    tex = await new THREE.TextureLoader().loadAsync(src).finally(() => URL.revokeObjectURL(src));
    tex.flipY = flipY;
  }
  tex.needsUpdate = true;
  if (key === 'ortho') progress.ortho = 1;
  else if (key === 'other') progress.other = Math.min(1, progress.other + 0.5);
  showProgress();
  return tex;
}

const T0 = performance.now();
const mark = (what: string) => console.info(`[load] ${what} ${((performance.now() - T0) / 1000).toFixed(2)} s`);

async function boot(): Promise<void> {
  loadText.textContent = t('loading');
  void keepScreenOn();
  // The physics engine (Rapier, ~4 MB with its WebAssembly) is a separate chunk,
  // downloaded in parallel with the terrain data instead of before anything shows.
  const physicsModule = import('./physics/Physics');
  // Official NASA models (LM at the Apollo site; Perseverance and Ingenuity on Mars), in parallel with the data.
  const models = Promise.all((W.id === 'moon' ? (['lm'] as const) : (['perseverance', 'ingenuity'] as const)).map((m) => loadNasaModel(m).catch((e) => console.warn('[models]', m, e))));
  const D = `${BASE}${SITE.dataDir}`;
  // Data every site of the world shares (rock atlas, Milky Way map).
  const C = `${BASE}${W.commonDir}`;
  const moon = W.id === 'moon';
  const bin = (name: string) =>
    fetch(dataUrl(`${D}${name}`)).then((r) => (r.ok ? r.arrayBuffer() : null)).then((b) => (b ? new Float32Array(b) : undefined)).catch(() => undefined);
  const [terrain, ortho, baked, stars, constellations, farShadow, farAlbedo, rockPhoto] = await Promise.all([
    loadTerrainData(D, (f) => {
      progress.height = f;
      showProgress();
    }),
    loadTexture(dataUrl(`${D}ortho.webp`), 'ortho', false),
    loadTexture(dataUrl(`${D}shadow.png`), 'other', false),
    moon ? bin('stars.bin') : Promise.resolve(undefined),
    moon ? bin('constellations.bin') : Promise.resolve(undefined),
    loadTexture(dataUrl(`${D}far_shadow.png`), 'other', false).catch(() => undefined),
    moon ? Promise.resolve(undefined) : loadTexture(dataUrl(`${D}far_albedo.webp`), 'other', false).catch(() => undefined),
    loadTexture(dataUrl(`${C}rocks.webp`), 'other', true).catch(() => undefined),
  ]);
  // Mars: the star catalogue in ICRF (the sky turns with the planet), shared by all sites.
  const starsIcrf = moon ? undefined : await fetch(dataUrl(`${BASE}data/stars_icrf.bin`)).then((r) => (r.ok ? r.arrayBuffer() : null)).then((b) => (b ? new Float32Array(b) : undefined)).catch(() => undefined);
  if (rockPhoto) {
    rockPhoto.colorSpace = THREE.SRGBColorSpace;
    rockPhoto.anisotropy = 4;
  }
  mark('data');
  // Not needed for the first frame (7 MB on the Moon): the 0.6 m/px centre orthophoto
  // and the photographic Milky Way start only now, so they do not share the bandwidth
  // with the essential data, and are attached when they arrive (title screen or later).
  const orthoHi = loadTexture(dataUrl(`${D}ortho_hi.webp`), 'late', false).catch(() => undefined);
  const groundPhoto = moon ? null : loadTexture(dataUrl(`${C}ground.webp`), 'late', false).catch(() => undefined);
  const panorama = SITE.panorama ? loadTexture(dataUrl(`${D}pano.webp`), 'late', false).catch(() => undefined) : null;
  const milkyWay = loadTexture(dataUrl(moon ? `${C}milkyway.jpg` : `${BASE}data/milkyway.jpg`), 'late', true).catch(() => undefined);
  await models;
  loadStage('loadPhysics', 0.85);
  const { Physics } = await physicsModule;
  const physics = await Physics.create(terrain);
  mark('physics');

  const level: QualityLevel = settings.quality === 'auto' ? autoQuality() : settings.quality;
  const list = roversFor(W.id);
  const spec = list.find((r) => r.id === settings.rover[W.id]) ?? list[0];
  const game = new Game($('#app'), terrain, physics, ortho, baked, makeQuality(level), settings.quality === 'auto', { stars, constellations, farShadow, farAlbedo, rockPhoto, starsIcrf }, spec, settings.weather);
  void orthoHi.then((tex) => tex && game.setOrthoHi(tex));
  void groundPhoto?.then((tex) => tex && game.setGroundPhoto(tex));
  void panorama?.then((tex) => tex && game.setPanorama(tex));
  void milkyWay?.then((tex) => tex && game.setMilkyWay(tex));
  game.renderer.domElement.addEventListener('webglcontextlost', () => pictureLost(game));
  (window as unknown as { game: Game; ROVERS_: unknown }).game = game;
  (window as unknown as { ROVERS_: unknown }).ROVERS_ = ROVERS;
  mark('game');

  loadStage('loadBuild', 0.9);
  const terrainBuilt = () =>
    new Promise<void>((resolve) => {
      const t0 = performance.now();
      const tick = () => {
        if (game.isReady() || performance.now() - t0 > 15000) resolve();
        else requestAnimationFrame(tick);
      };
      tick();
    });
  await terrainBuilt();
  mark('terrain built');
  stageFloor = 0.95;
  setBar(0);
  // Compile all shaders in parallel (KHR_parallel_shader_compile) without freezing the page.
  const compiled = () => game.renderer.compileAsync(game.scene, game.camera).catch(() => undefined);
  await compiled();
  mark('shaders');
  // First run on this device: measure real frames and start at a level it can hold.
  await game.calibrate(async () => {
    await terrainBuilt();
    await compiled();
  });
  // Live scene behind the title screen (sky, weather and the rover's moving parts keep going).
  game.render();
  mark('first frame');
  game.setMenuOpen(true);
  game.renderer.setAnimationLoop(() => game.idleFrame());
  setupMenu(game);
  if (!ITCH) loadOtherSites();
  else {
    // Without a service worker nothing keeps the other sites' ~60 MB for good: they load when chosen.
    try {
      localStorage.setItem('moon-rover-loaded', '1');
    } catch {
      /* storage unavailable */
    }
  }
}

/**
 * The browser took the graphics away (Safari on an iPhone, an iPad or a Mac short of memory, a driver that failed):
 * the instruments go on over a black picture, and what was computed on the GPU is gone. Load again, a level lower;
 * the mission's progress is saved. In the background it is no sign of a weak device: the same level, once back.
 */
function pictureLost(game: Game): void {
  if (reloaded) return;
  const say = (key: string) => {
    $('#switch-text').textContent = t(key);
    document.body.classList.add('switching');
  };
  if (document.hidden) {
    document.addEventListener('visibilitychange', () => location.reload(), { once: true });
    return;
  }
  game.setPaused(true);
  let times = 0;
  try {
    const last = JSON.parse(sessionStorage.getItem('gl-lost') ?? '{}') as { n?: number; at?: number };
    times = Date.now() - (last.at ?? 0) < 180_000 ? (last.n ?? 0) : 0;
    sessionStorage.setItem('gl-lost', JSON.stringify({ n: times + 1, at: Date.now() }));
  } catch {
    times = 9; // cannot count: no endless reloading
  }
  const lower = LEVEL_ORDER[Math.max(0, LEVEL_ORDER.indexOf(game.quality.level) - 1)];
  if (settings.quality === 'auto') saveAutoQuality(lower, false, game.quality.level);
  else {
    settings.quality = lower;
    saveSettings(settings);
  }
  if (times >= 3) {
    say('glLostAgain');
    $('#switching').classList.add('stopped');
    return;
  }
  say('glLost');
  setTimeout(() => location.reload(), 2500);
}

/** Background downloads of the other sites; stopped when a switch starts its own. */
const background = new AbortController();

/**
 * After the current site has loaded, the other sites download quietly one by one (the
 * other world's saved site first): their buttons are faded with a thin bar until ready.
 */
function loadOtherSites(): void {
  const other: WorldId = W.id === 'moon' ? 'mars' : 'moon';
  const saved = (w: WorldId) => (WORLDS[w].sites.find((s) => s.id === settings.site[w]) ?? WORLDS[w].sites[0]).id;
  const queue: [WorldId, string][] = [
    [other, saved(other)],
    ...WORLDS[W.id].sites.filter((s) => s.id !== SITE.id).map((s): [WorldId, string] => [W.id, s.id]),
    ...WORLDS[other].sites.filter((s) => s.id !== saved(other)).map((s): [WorldId, string] => [other, s.id]),
  ];
  const buttons = (w: WorldId, s: string) =>
    w === W.id ? document.querySelectorAll<HTMLElement>(`.site-btn[data-site="${s}"]`) : s === saved(w) ? document.querySelectorAll<HTMLElement>(`.world[data-world="${w}"]`) : [];
  void prefetchInBackground(
    queue,
    (w, s, f) => {
      for (const b of buttons(w, s)) {
        let bar = b.querySelector<HTMLElement>('.pf');
        if (f >= 1) {
          bar?.remove();
          b.classList.remove('loading');
          continue;
        }
        b.classList.add('loading');
        if (!bar) {
          bar = document.createElement('i');
          bar.className = 'pf';
          bar.append(document.createElement('i'));
          b.append(bar);
        }
        (bar.firstChild as HTMLElement).style.width = `${Math.round(f * 100)}%`;
      }
    },
    background.signal,
  );
}

/**
 * Reload into another world or landing site: its data are downloaded first under the
 * full-screen overlay with a real percentage (src/ui/prefetch.ts), then the new page
 * starts from the cache. drop: URL parameters that would override the saved choice.
 */
function switchTo(w: WorldId, siteId: string | undefined, key: string, drop: string[]): void {
  if (document.body.classList.contains('switching')) return;
  background.abort();
  $('#world-note').textContent = $('#switch-text').textContent = t(key);
  document.body.classList.add('switching');
  void keepScreenOn();
  const bar = $('#switch-bar');
  const pct = $('#switch-pct');
  const u = new URL(location.href);
  for (const p of drop) u.searchParams.delete(p);
  void prefetchSite(w, siteId, (f) => {
    const v = Math.round(f * 100);
    bar.style.width = `${v}%`;
    pct.textContent = `${v} %`;
  }).finally(() => {
    // The same address (no ?world= to drop, e.g. a Telegram launch with its #tgWebAppData)
    // would only be a same-document fragment navigation: reload explicitly.
    if (u.href === location.href) location.reload();
    else location.replace(u.href);
  });
}

let wakeLock: { release(): Promise<void> } | null = null;
/** Keep a phone's screen from going dark during a long load (Screen Wake Lock, where supported). */
async function keepScreenOn(): Promise<void> {
  try {
    wakeLock ??= await (navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock?.request('screen') ?? null;
  } catch {
    /* not supported, or the page is hidden */
  }
}
function letScreenSleep(): void {
  void wakeLock?.release().catch(() => undefined);
  wakeLock = null;
}

function setupMenu(game: Game): void {
  const menu = $('#menu');
  const paywall = $('#paywall');
  const hud = $('#hud');
  const touch = $('#touch');
  const toolbar = $('#toolbar');
  const startBtn = $<HTMLButtonElement>('#start');
  const startLabel = startBtn.querySelector<HTMLElement>('span')!;
  const restartBtn = $<HTMLButtonElement>('#restart');
  const exitBtn = $<HTMLButtonElement>('#exit');
  const quality = $<HTMLSelectElement>('#quality');
  const volume = $<HTMLInputElement>('#volume');
  const tilt = $<HTMLInputElement>('#tilt');
  const langSel = $<HTMLSelectElement>('#lang');
  $('#loading').classList.add('hidden');
  $('#ready').classList.remove('hidden');
  $('#app-version').textContent = __APP_BUILD__;
  $('#hard-reset').addEventListener('click', () => {
    if (confirm(t('resetConfirm'))) void hardReset();
  });
  const shareBtn = $<HTMLButtonElement>('#share');
  shareBtn.addEventListener('click', () => void share(shareBtn));
  if (ITCH) {
    // No worker or caches of ours to reset (and the origin is shared with other games).
    $('#hard-reset').classList.add('hidden');
    shareBtn.classList.toggle('hidden', !ITCH_URL);
  }
  const weatherSel = $<HTMLSelectElement>('#weather');
  weatherSel.value = settings.weather;

  // Menu sections: rover garage / settings / controls.
  const mtabs = document.querySelectorAll<HTMLButtonElement>('.mtab');
  const showSection = (id: string) => {
    mtabs.forEach((b) => b.classList.toggle('on', b.dataset.mt === id));
    document.querySelectorAll<HTMLElement>('.mpane').forEach((p) => p.classList.toggle('on', p.dataset.mp === id));
    if (id === 'journal' && game.finds) game.finds.renderJournal($('#journal'));
    if (id === 'garage') garage.start();
    else garage.stop();
  };
  const garage = new Garage(
    W.id,
    game.rover.spec.id,
    (s) => {
      settings.rover[W.id] = s.id;
      saveSettings(settings);
      game.setRover(s);
      syncToolbar();
    },
    (w: WorldId) => {
      // A different body needs its own terrain, physics and sky: reload into it.
      settings.world = w;
      saveSettings(settings);
      switchTo(w, settings.site[w], 'worldLoading', ['world', 'site']);
    },
    (id) => {
      // Another landing site: its own terrain and sky - reload into it, as for a world.
      settings.site[W.id] = id;
      saveSettings(settings);
      switchTo(W.id, id, 'siteLoading', ['site']);
    },
  );
  mtabs.forEach((b) => b.addEventListener('click', () => showSection(b.dataset.mt!)));
  showSection('garage');
  // Mars: start at a chosen part of the sol (the clock then runs on).
  const daytimeSel = $<HTMLSelectElement>('#daytime');
  daytimeSel.value = '10';
  daytimeSel.addEventListener('change', () => {
    if (daytimeSel.value === 'eclipse') game.showPhobosTransit();
    else game.setMarsLtst(Number(daytimeSel.value));
  });
  weatherSel.addEventListener('change', () => {
    settings.weather = weatherSel.value as WeatherMode;
    saveSettings(settings);
    game.setWeather(settings.weather);
  });
  game.onWeatherChange = (m) => {
    settings.weather = m;
    saveSettings(settings);
    weatherSel.value = m;
  };

  for (const l of LANGS) langSel.add(new Option(l.name, l.id));
  langSel.value = document.documentElement.lang;
  quality.value = settings.quality;
  // "Auto" also says which level it is running at now.
  const autoLabel = () => {
    const name = { min: 'qMin', low: 'qLow', medium: 'qMedium', high: 'qHigh', ultra: 'qUltra' }[game.quality.level];
    quality.options[0].textContent = game.autoQuality ? `${t('qAuto')} (${t(name)})` : t('qAuto');
  };
  autoLabel();
  game.onQualityChange = autoLabel;
  volume.value = String(settings.volume);
  tilt.checked = settings.tiltSteering;

  // Controls tabs: default to the device in use.
  const tabs = document.querySelectorAll<HTMLButtonElement>('.tab');
  const showTab = (id: string) => {
    tabs.forEach((b) => b.classList.toggle('on', b.dataset.tab === id));
    document.querySelectorAll<HTMLElement>('.tabpane').forEach((p) => p.classList.toggle('on', p.dataset.pane === id));
  };
  tabs.forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab!)));
  showTab(isMobile ? 'tc' : 'kb');

  game.input.bindTouch(touch);
  let started = false;

  langSel.addEventListener('change', () => {
    settings.lang = langSel.value as Lang;
    saveSettings(settings);
    setLang(settings.lang);
    garage.updateTexts();
    game.mission.render();
    autoLabel();
    startLabel.textContent = t(started ? 'continue' : 'start');
    payLabel();
  });
  quality.addEventListener('change', () => {
    settings.quality = quality.value as QualityLevel | 'auto';
    saveSettings(settings);
    const lvl = settings.quality === 'auto' ? autoQuality() : settings.quality;
    game.setQuality(lvl, settings.quality === 'auto');
  });
  volume.addEventListener('input', () => {
    settings.volume = Number(volume.value);
    saveSettings(settings);
    game.audio.setVolume(settings.volume);
  });
  tilt.addEventListener('change', async () => {
    settings.tiltSteering = tilt.checked;
    saveSettings(settings);
    if (tilt.checked) {
      // iOS requires the permission request inside a user gesture.
      const ok = await game.input.enableTilt();
      if (!ok) {
        tilt.checked = false;
        settings.tiltSteering = false;
        if (ITCH) game.toast(t('tiltError'));
        else alert(t('tiltError'));
      }
    } else game.input.disableTilt();
  });

  // Toolbar buttons -> the same actions as the keyboard.
  toolbar.querySelectorAll<HTMLButtonElement>('[data-act]').forEach((b) => {
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      game.input.emit(b.dataset.act as Action);
    });
  });
  // Ingenuity's panel: the same actions, and buttons held like the keys they show.
  const heliPad = $('#heli-pad');
  heliPad.querySelectorAll<HTMLButtonElement>('button').forEach((b) => {
    const key = b.dataset.key;
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!key) {
        game.input.emit(b.dataset.act as Action);
        return;
      }
      b.setPointerCapture(e.pointerId);
      b.classList.add('on');
      game.input.hold(key, true);
    });
    if (!key) return;
    for (const end of ['pointerup', 'pointercancel', 'lostpointercapture'])
      b.addEventListener(end, () => {
        b.classList.remove('on');
        game.input.hold(key, false);
      });
  });
  // The instruments fold to one line: on a phone from the start (they would cover the view), the choice is remembered.
  const dock = $('#heli-dock');
  const foldDock = (on: boolean) => {
    dock.classList.toggle('folded', on);
    document.body.classList.toggle('heli-open', !on);
  };
  $('#heli-hud').addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    if (!isMobile && !(e.target as HTMLElement).closest('.hfold') && !dock.classList.contains('folded')) return;
    foldDock(!dock.classList.contains('folded'));
    remember('ui-heli-folded', dock.classList.contains('folded'));
  });
  game.onAutoDrive = () => requestAnimationFrame(syncToolbar);
  function syncToolbar(): void {
    $('#tb-drive').classList.toggle('on', game.autoDrive);
    $('#tb-lights').classList.toggle('on', game.rover.headlights);
    $('#tb-park').classList.toggle('on', game.rover.parkBrake);
    $('#tb-const').classList.toggle('on', game.constellationsOn);
    document.body.classList.toggle('zoomable', game.cameraMode !== 'cabin');
    $('#h-park').classList.toggle('on', game.rover.parkBrake);
    $('#tb-weather').classList.toggle('on', game.weather?.mode === 'storm' || game.weather?.mode === 'devils');
  }
  game.input.onAction(() => requestAnimationFrame(syncToolbar));
  // Mobile: tap the HUD strip to expand/collapse the full instruments.
  $('#h-panel').addEventListener('pointerdown', () => {
    if (isMobile) document.body.classList.toggle('hud-full');
  });

  // Mission briefing: shown at the first start of each mission, then with M or the flag button.
  const brief = $('#brief');
  const openBrief = () => {
    const b = game.mission.briefing();
    $('#b-title').textContent = b.title;
    $('#b-intro').textContent = b.intro;
    const ol = $('#b-steps');
    ol.innerHTML = '';
    for (const s of b.steps) {
      const li = document.createElement('li');
      li.textContent = s.text;
      li.className = s.done ? 'done' : s.current ? 'cur' : '';
      ol.append(li);
    }
    $('#b-keys').textContent = t(game.heli ? 'briefKeysHeli' : isMobile ? 'briefKeysTouch' : 'briefKeys');
    brief.classList.remove('hidden');
    game.setPaused(true);
  };
  const closeBrief = () => {
    brief.classList.add('hidden');
    try {
      localStorage.setItem(`${game.mission.id}-briefed`, '1');
    } catch {
      /* storage unavailable */
    }
    if (menu.classList.contains('hidden') && paywall.classList.contains('hidden')) game.setPaused(false);
    syncPortrait();
  };
  $('#b-ok').addEventListener('click', closeBrief);
  const fail = $('#fail');
  game.onFail = (reason) => {
    $('#fail-text').textContent = t(reason === 'o2' ? 'failTextO2' : document.body.classList.contains('world-mars') ? 'failTextMars' : 'failTextMoon');
    // Out of oxygen there is nothing to go back to: only a new mission.
    $('#fail-retry').classList.toggle('hidden', reason === 'o2');
    fail.classList.remove('hidden');
    game.setPaused(true);
  };
  $('#fail-retry').addEventListener('click', () => {
    fail.classList.add('hidden');
    game.recoverFromFall();
    game.setPaused(false);
  });
  $('#fail-restart').addEventListener('click', () => {
    fail.classList.add('hidden');
    game.mission.reset();
    game.restart();
    game.recoverFromFall();
    game.setPaused(false);
  });
  game.onBriefing = () => (brief.classList.contains('hidden') ? openBrief() : closeBrief());
  // Phones: the task panel and the toolbar fold away so the landscape shows; the choice is
  // remembered. A folded task still shows its heading, step and arrow and opens on a tap;
  // a new step unfolds it for a few seconds.
  const missionEl = $('#mission');
  const remember = (k: string, on: boolean) => {
    try {
      localStorage.setItem(k, on ? '1' : '0');
    } catch {
      /* storage unavailable */
    }
  };
  const recall = (k: string, def: boolean) => {
    try {
      const v = localStorage.getItem(k);
      return v === null ? def : v === '1';
    } catch {
      return def;
    }
  };
  let missionFolded = isMobile && recall('ui-mission-folded', false);
  let peekTimer = 0;
  const foldMission = (on: boolean) => {
    missionFolded = on;
    clearTimeout(peekTimer);
    missionEl.classList.toggle('folded', on);
    remember('ui-mission-folded', on);
  };
  missionEl.classList.toggle('folded', missionFolded);
  missionEl.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    if (!isMobile) openBrief();
    else if ((e.target as HTMLElement).closest('.mfold')) foldMission(!missionEl.classList.contains('folded'));
    else if (missionEl.classList.contains('folded')) foldMission(false);
    else openBrief();
  });
  missionEl.addEventListener('step', () => {
    if (!missionFolded) return;
    missionEl.classList.remove('folded');
    clearTimeout(peekTimer);
    peekTimer = window.setTimeout(() => missionEl.classList.toggle('folded', missionFolded), 7000);
  });
  const moreBtn = $('#tb-more');
  const foldToolbar = (on: boolean) => {
    toolbar.classList.toggle('folded', on);
    remember('ui-toolbar-folded', on);
  };
  toolbar.classList.toggle('folded', isMobile && recall('ui-toolbar-folded', true));
  foldDock(recall('ui-heli-folded', isMobile));
  moreBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    foldToolbar(!toolbar.classList.contains('folded'));
  });
  $('#mission-reset').addEventListener('click', () => {
    game.mission.reset();
    try {
      localStorage.removeItem(`${game.mission.id}-briefed`);
    } catch {
      /* storage unavailable */
    }
  });
  let watchingLanding = false;
  const briefIfNew = () => {
    let seen = false;
    try {
      seen = localStorage.getItem(`${game.mission.id}-briefed`) === '1';
    } catch {
      /* storage unavailable */
    }
    if (!seen && !watchingLanding) openBrief();
  };

  const showGameUi = (on: boolean) => {
    $('#mission').classList.toggle('hidden', !on);
    $('#navarrow').classList.toggle('hidden', !on);
    dock.classList.toggle('hidden', !on);
    hud.classList.toggle('hidden', !on);
    toolbar.classList.toggle('hidden', !on);
    touch.classList.toggle('hidden', !on || !isMobile);
    document.body.classList.toggle('driving', on);
    syncPortrait();
  };

  // A phone held upright over the drive: "rotate the phone" covers it and the game waits.
  const portrait = matchMedia('(orientation: portrait)');
  let portraitPaused = false;
  const syncPortrait = () => {
    const block = isMobile && portrait.matches && document.body.classList.contains('driving');
    if (block && !game.paused) {
      game.setPaused(true);
      portraitPaused = true;
    } else if (!block && portraitPaused) {
      portraitPaused = false;
      if (document.body.classList.contains('driving') && brief.classList.contains('hidden') && paywall.classList.contains('hidden')) game.setPaused(false);
    }
  };
  portrait.addEventListener('change', syncPortrait);
  $('#rotate-menu').addEventListener('click', () => {
    portraitPaused = false;
    openMenu();
  });

  const openMenu = () => {
    if (!started) return;
    game.setPaused(true);
    game.setMenuOpen(true);
    menu.classList.remove('hidden');
    if (document.querySelector('.mtab.on')?.getAttribute('data-mt') === 'garage') garage.start();
    showGameUi(false);
    startLabel.textContent = t('continue');
    restartBtn.classList.remove('hidden');
    exitBtn.classList.remove('hidden');
  };

  // Telegram Mini App: "add to home screen" and the trial - two minutes of driving, then
  // the drive stops until the full game is bought with Telegram Stars (src/telegram.ts).
  let trial: Trial | null = null;
  let tgActive = true;
  const payBtn = $<HTMLButtonElement>('#pay-buy');
  const payStatus = $('#pay-status');
  const payLabel = () => {
    $('#pay-label').textContent = trial?.price ? t('tgPayBtn').replace('{n}', String(trial.price)) : t('tgPayBtnNoPrice');
  };
  const showPaywall = () => {
    game.setPaused(true);
    payLabel();
    payStatus.textContent = '';
    paywall.classList.remove('hidden');
  };
  const hidePaywall = () => paywall.classList.add('hidden');
  payBtn.addEventListener('click', async () => {
    if (!trial) return;
    payBtn.disabled = true;
    payStatus.textContent = t('tgPayWait');
    const status = await trial.buy(lang());
    payBtn.disabled = false;
    payLabel();
    payStatus.textContent = status === 'network' ? t('tgPayNet') : status === 'failed' ? t('tgPayFail') : status === 'pending' ? t('tgPayCheck') : '';
    if (status === 'pending') void trial.refresh();
  });
  $('#pay-menu').addEventListener('click', () => {
    hidePaywall();
    if (menu.classList.contains('hidden')) openMenu();
  });
  void telegram.then((wa) => {
    if (!wa) return;
    const add = homeScreen(wa, (on) => document.querySelectorAll('.tg-home').forEach((e) => e.classList.toggle('hidden', !on)));
    document.querySelectorAll('button.tg-home, .tg-home-btn').forEach((b) => b.addEventListener('click', add));
    // The app minimised inside Telegram (the page itself may stay visible).
    wa.onEvent('deactivated', () => (tgActive = false));
    wa.onEvent('activated', () => (tgActive = true));
    if (!TG_API || !wa.initData) return;
    // Counted only while the drive really runs (not the menu, a pause or the landing film).
    const driving = () => playing && tgActive && !document.hidden && !game.paused && menu.classList.contains('hidden') && !(watchingLanding && game.isLanding);
    trial = new Trial(wa, driving, showPaywall);
    trial.onUnlocked = () => {
      if (paywall.classList.contains('hidden')) return;
      hidePaywall();
      game.toast(t('tgPaid'));
      // Bought from the paywall over the drive or over the menu's Start: into the drive.
      if (menu.classList.contains('hidden')) game.setPaused(false);
      else void play();
    };
    trial.start();
  });

  /** Into the drive; false when the trial is over and the paywall is shown instead. */
  const play = async (): Promise<boolean> => {
    if (trial?.blocked) {
      showPaywall();
      return false;
    }
    playing = true;
    menu.classList.add('hidden');
    game.setMenuOpen(false);
    garage.stop();
    showGameUi(true);
    void game.audio.start(settings.volume);
    if (inTelegram) void telegram.then(enterDrive);
    else if (isMobile) {
      try {
        if (!document.fullscreenElement) await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
        await (screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> }).lock?.('landscape');
      } catch {
        /* not supported (iOS Safari) — the PWA manifest asks for landscape */
      }
    }
    if (settings.tiltSteering && !game.input.tiltEnabled) await game.input.enableTilt();
    else game.input.calibrateTilt();
    if (!started) {
      started = true;
      game.start();
    } else game.setPaused(false);
    syncPortrait();
    syncToolbar();
    game.mission.render();
    briefIfNew();
    return true;
  };

  startBtn.addEventListener('click', play);
  // Watch the LM land (Apollo 15), then play on from the landing site.
  const landBtn = $<HTMLButtonElement>('#land-watch');
  landBtn.classList.toggle('hidden', !['apollo15', 'apollo17', 'jezero'].includes(SITE.id));
  landBtn.addEventListener('click', async () => {
    // The mission briefing waits until the LM is down (it would pause the descent).
    watchingLanding = true;
    if (!(await play())) {
      watchingLanding = false;
      return;
    }
    if (game.startLanding()) landBtn.classList.add('hidden');
    else watchingLanding = false;
  });
  game.onLandingDone = () => {
    watchingLanding = false;
    game.toast(t('landDone'));
    game.mission.render();
    briefIfNew();
  };
  restartBtn.addEventListener('click', () => {
    game.restart();
    void play();
  });
  exitBtn.addEventListener('click', async () => {
    // Leave the drive: back to the title screen, out of fullscreen, sound off.
    game.setPaused(true);
    if (document.fullscreenElement) await document.exitFullscreen().catch(() => undefined);
    if (inTelegram) void telegram.then(leaveDrive);
    (screen.orientation as ScreenOrientation & { unlock?: () => void }).unlock?.();
    startLabel.textContent = t('continue');
    restartBtn.classList.remove('hidden');
    exitBtn.classList.add('hidden');
    menu.scrollTop = 0;
  });

  game.input.onAction((a) => {
    if (a !== 'pause') return;
    // Watching the landing: Esc ends it (the menu is hidden meanwhile and would only pause it).
    // (Only while a landing is really playing: a stale flag must never block the menu.)
    if (watchingLanding && game.isLanding) {
      game.endLanding();
      return;
    }
    watchingLanding = false;
    if (!paywall.classList.contains('hidden')) {
      paywall.classList.add('hidden');
      if (menu.classList.contains('hidden')) openMenu();
    } else if (menu.classList.contains('hidden')) openMenu();
    else if (started) void play();
  });
  document.addEventListener('visibilitychange', () => {
    // (Not while the landing is watched: switching windows, a screenshot, must not freeze it.)
    if (document.hidden && menu.classList.contains('hidden') && !(watchingLanding && game.isLanding)) openMenu();
  });
}

boot()
  .catch((e) => {
    console.error(e);
    loadText.textContent = `${t('loadError')}: ${e instanceof Error ? e.message : e}`;
  })
  .finally(() => {
    letScreenSleep();
    // First visit: install the worker (offline play, PWA) now that the game is loaded.
    if (useServiceWorker && !navigator.serviceWorker.controller) registerServiceWorker();
  });
