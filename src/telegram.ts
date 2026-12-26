/**
 * Telegram Mini App: the game opened from the bot (Regolith Rover).
 * - detected from the launch data Telegram puts in the URL hash (kept in sessionStorage
 *   by Telegram's script across reloads); outside Telegram nothing here runs;
 * - Telegram's script is loaded only then (no third-party request for the plain website);
 * - the trial: 2 minutes of driving, counted only while the game really runs, kept in
 *   localStorage and in Telegram CloudStorage (per account, survives reinstalls), then
 *   a one-time purchase with Telegram Stars (backend: telegram-bot/).
 */

import { ITCH } from './platform';

/**
 * Backend of the bot (telegram-bot/, a Cloudflare Worker), set at build time: VITE_TG_API
 * from the repository variable TG_API (.github/workflows/deploy.yml). Without it there is
 * no paywall: the game stays free in Telegram too.
 */
export const TG_API: string = ((import.meta.env.VITE_TG_API as string | undefined) ?? '').replace(/\/+$/, '');
/** Free play before the paywall, seconds. */
export const TRIAL_SECONDS = 120;

type InvoiceStatus = 'paid' | 'cancelled' | 'failed' | 'pending';
type HomeStatus = 'unsupported' | 'unknown' | 'added' | 'missed';

/** The part of Telegram.WebApp (https://core.telegram.org/bots/webapps) the game uses. */
export interface TgWebApp {
  initData: string;
  initDataUnsafe: { user?: { id: number; language_code?: string } };
  version: string;
  platform: string;
  isFullscreen?: boolean;
  isVersionAtLeast(v: string): boolean;
  ready(): void;
  expand(): void;
  requestFullscreen(): void;
  exitFullscreen(): void;
  lockOrientation(): void;
  disableVerticalSwipes(): void;
  setHeaderColor(c: string): void;
  setBackgroundColor(c: string): void;
  setBottomBarColor(c: string): void;
  openInvoice(url: string, cb: (status: InvoiceStatus) => void): void;
  addToHomeScreen(): void;
  openTelegramLink(url: string): void;
  checkHomeScreenStatus(cb: (status: HomeStatus) => void): void;
  onEvent(event: string, cb: (arg?: { status?: string }) => void): void;
  CloudStorage: {
    getItems(keys: string[], cb: (err: string | null, values?: Record<string, string>) => void): void;
    setItem(key: string, value: string, cb?: (err: string | null) => void): void;
  };
}

/** Raw launch data (initData) when the page was opened as a Mini App, else ''. */
function launchData(): string {
  try {
    const h = new URLSearchParams(location.hash.slice(1)).get('tgWebAppData');
    if (h) return h;
    const saved = JSON.parse(sessionStorage.getItem('__telegram__initParams') ?? '{}') as { tgWebAppData?: string };
    return saved.tgWebAppData ?? '';
  } catch {
    return '';
  }
}

const RAW = ITCH ? '' : launchData();
export const inTelegram = RAW !== '';

/** Language of the Telegram user (from the launch data, before Telegram's script has loaded). */
export function telegramLang(): string | undefined {
  try {
    const u = JSON.parse(new URLSearchParams(RAW).get('user') ?? 'null') as { language_code?: string } | null;
    return u?.language_code;
  } catch {
    return undefined;
  }
}

/**
 * Landing site asked for by the Mini App link (t.me/RegolithRoverBot/play?startapp=gale, e.g. from
 * AstroPoint's globes). Given once per launch: a world or site switch reloads the page with the
 * same launch data, and the player's new choice must win then.
 */
export function launchSite(): string | undefined {
  try {
    // start_param of the launch data; Telegram also passes it as the GET parameter tgWebAppStartParam.
    const p =
      new URLSearchParams(RAW).get('start_param') ??
      new URLSearchParams(location.search).get('tgWebAppStartParam') ??
      undefined;
    if (!p || !/^[a-z0-9]{1,32}$/.test(p) || sessionStorage.getItem('start-site') === p) return undefined;
    sessionStorage.setItem('start-site', p);
    return p;
  } catch {
    return undefined;
  }
}

/** The Mini App link ("Share" sends it with ?startapp=<site>). */
export const GAME_TG = 'https://t.me/RegolithRoverBot/play';

/** AstroPoint, our planetarium (cross-promotion in the menu): its bot inside Telegram. */
export const SKY_TG = 'https://t.me/AstroPointSkyBot';

let loading: Promise<TgWebApp | null> | null = null;

/** Telegram's script (once). null outside Telegram or when it fails to load. */
export function loadTelegram(): Promise<TgWebApp | null> {
  if (ITCH || !inTelegram) return Promise.resolve(null);
  loading ??= new Promise((resolve) => {
    const s = document.createElement('script');
    s.src = 'https://telegram.org/js/telegram-web-app.js';
    s.onload = () => resolve((window as unknown as { Telegram?: { WebApp?: TgWebApp } }).Telegram?.WebApp ?? null);
    s.onerror = () => resolve(null);
    document.head.append(s);
  });
  return loading;
}

const can = (wa: TgWebApp, v: string) => {
  try {
    return wa.isVersionAtLeast(v);
  } catch {
    return false;
  }
};

/** Native look in Telegram: own colours, full screen (Bot API 8.0), no swipe-to-close while steering. */
export function setupWebApp(wa: TgWebApp): void {
  document.body.classList.add('tg');
  wa.ready();
  wa.expand();
  try {
    wa.setHeaderColor('#10163a');
    wa.setBackgroundColor('#10163a');
    if (can(wa, '7.10')) wa.setBottomBarColor('#10163a');
    if (can(wa, '7.7')) wa.disableVerticalSwipes();
    if (can(wa, '8.0') && isPhone(wa)) wa.requestFullscreen();
  } catch (e) {
    console.warn('[tg]', e);
  }
}

const isPhone = (wa: TgWebApp) => wa.platform === 'android' || wa.platform === 'ios';

/**
 * Into the drive: on a phone keep the current (landscape) orientation; on a computer ask
 * for full screen - Telegram Desktop opens Mini Apps in a narrow portrait window, fine for
 * the menu but not for driving.
 */
export function enterDrive(wa: TgWebApp | null): void {
  if (!wa || !can(wa, '8.0')) return;
  try {
    if (!isPhone(wa)) {
      if (!wa.isFullscreen) wa.requestFullscreen();
    } else if (innerWidth > innerHeight) wa.lockOrientation();
  } catch {
    /* older client */
  }
}

/** Leaving the drive (Exit): a computer goes back to the normal window. */
export function leaveDrive(wa: TgWebApp | null): void {
  if (!wa || isPhone(wa) || !can(wa, '8.0') || !wa.isFullscreen) return;
  try {
    wa.exitFullscreen();
  } catch {
    /* older client */
  }
}

/** "Add to home screen" (Bot API 8.0): calls show(true) when the button makes sense. */
export function homeScreen(wa: TgWebApp, show: (on: boolean) => void): () => void {
  if (!can(wa, '8.0')) {
    show(false);
    return () => undefined;
  }
  const refresh = () => wa.checkHomeScreenStatus((s) => show(s === 'missed' || s === 'unknown'));
  refresh();
  wa.onEvent('homeScreenAdded', () => show(false));
  return () => wa.addToHomeScreen();
}

const LS_PLAYED = 'tg-played';
const LS_PAID = 'tg-paid';

const lsGet = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const lsSet = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* storage unavailable */
  }
};

/**
 * Two free minutes, then the paywall. isActive: is the drive really running (not the
 * menu, a pause, a briefing or a hidden app); onLock: time is up.
 */
export class Trial {
  played = Number(lsGet(LS_PLAYED)) || 0;
  paid = lsGet(LS_PAID) === '1';
  /** Price in Stars from the backend (0: not known yet). */
  price = 0;
  locked = false;
  /** The game got bought (here, on another device, or confirmed by the backend). */
  onUnlocked: () => void = () => undefined;
  private timer = 0;

  constructor(
    private readonly wa: TgWebApp,
    private readonly isActive: () => boolean,
    private readonly onLock: () => void,
  ) {}

  /** Merge the saved state (this device, the Telegram account, the backend) and start counting. */
  start(): void {
    try {
      this.wa.CloudStorage.getItems([LS_PLAYED, LS_PAID], (err, v) => {
        if (err || !v) return;
        this.played = Math.max(this.played, Number(v[LS_PLAYED]) || 0);
        if (v[LS_PAID] === '1') this.unlock();
      });
    } catch {
      /* CloudStorage needs Bot API 6.9 */
    }
    void this.refresh();
    this.timer = window.setInterval(() => this.tick(), 1000);
  }

  /** Ask the backend whether this account has bought the game. */
  async refresh(): Promise<boolean> {
    try {
      const r = await post('status', { initData: this.wa.initData });
      if (typeof r.price === 'number') this.price = r.price;
      if (r.paid === true) this.unlock();
    } catch (e) {
      console.warn('[tg] status', e);
    }
    return this.paid;
  }

  private tick(): void {
    if (this.paid || this.locked || !this.isActive()) return;
    this.played++;
    if (this.played % 5 === 0) this.save();
    if (this.played >= TRIAL_SECONDS) {
      this.save();
      this.locked = true;
      this.onLock();
    }
  }

  /** Is the drive blocked (time up and not bought)? */
  get blocked(): boolean {
    if (!this.paid && this.played >= TRIAL_SECONDS) this.locked = true;
    return this.locked && !this.paid;
  }

  unlock(): void {
    if (this.paid && !this.locked) return;
    this.paid = true;
    this.locked = false;
    lsSet(LS_PAID, '1');
    this.cloud(LS_PAID, '1');
    clearInterval(this.timer);
    this.onUnlocked();
  }

  /** Open the Stars invoice; resolves with the outcome. */
  async buy(lang: string): Promise<InvoiceStatus | 'network'> {
    let url: string;
    try {
      const r = await post('invoice', { initData: this.wa.initData, lang });
      if (typeof r.url !== 'string') return 'network';
      url = r.url;
      if (typeof r.price === 'number') this.price = r.price;
    } catch {
      return 'network';
    }
    const status = await new Promise<InvoiceStatus>((resolve) => this.wa.openInvoice(url, resolve));
    if (status === 'paid') this.unlock();
    return status;
  }

  private save(): void {
    lsSet(LS_PLAYED, String(this.played));
    this.cloud(LS_PLAYED, String(this.played));
  }

  private cloud(k: string, v: string): void {
    try {
      this.wa.CloudStorage.setItem(k, v);
    } catch {
      /* CloudStorage needs Bot API 6.9 */
    }
  }
}

/** POST to the bot backend (text/plain: no CORS preflight). */
async function post(path: string, data: unknown): Promise<Record<string, unknown>> {
  const r = await fetch(`${TG_API}/api/${path}`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify(data) });
  const j = (await r.json()) as Record<string, unknown>;
  if (!r.ok && typeof j.price !== 'number') throw new Error(String(j.error ?? r.status));
  return j;
}
