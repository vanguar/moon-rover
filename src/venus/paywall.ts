import { TELEGRAM_STRINGS } from '../i18nTelegram';
import { TG_API, Trial, TRIAL_SECONDS, type TgWebApp } from '../telegram';
import { LANG } from './lang';

const DICT = TELEGRAM_STRINGS as Record<string, Record<string, string>>;
const t = (k: string) => DICT[LANG]?.[k] ?? DICT.en[k] ?? k;

/**
 * The trial and purchase on the pages of Venus and Titan, the same as on the Moon and Mars (src/telegram.ts): the two free minutes
 * are shared by all worlds, one payment opens everything. Outside Telegram it is free, as they are.
 */
export function setupPaywall(wa: TgWebApp, playing: () => boolean): { readonly open: boolean } {
  const state = { open: false };
  if (!TG_API || !wa.initData) return state;
  const el = document.getElementById('paywall')!, buy = document.getElementById('pay-buy') as HTMLButtonElement;
  const status = document.getElementById('pay-status')!, menu = document.getElementById('pay-menu') as HTMLAnchorElement;
  let active = true;
  wa.onEvent('deactivated', () => (active = false));
  wa.onEvent('activated', () => (active = true));
  const show = (on: boolean) => {
    state.open = on;
    el.classList.toggle('on', on);
  };
  const label = () => {
    buy.textContent = trial.price ? t('tgPayBtn').replace('{n}', String(trial.price)) : t('tgPayBtnNoPrice');
  };
  // (Time already used up elsewhere: the wall comes at once, not after the first touch.)
  const trial: Trial = new Trial(wa, () => active && !document.hidden && (playing() || trial.played >= TRIAL_SECONDS), () => {
    label();
    status.textContent = '';
    show(true);
  });
  trial.onUnlocked = () => show(false);
  document.getElementById('pay-title')!.textContent = t('tgPayTitle');
  document.getElementById('pay-text')!.textContent = t('tgPayText');
  menu.textContent = t('tgPayMenu');
  menu.href = `./?world=moon${location.hash}`;
  buy.addEventListener('click', async () => {
    buy.disabled = true;
    status.textContent = t('tgPayWait');
    const s = await trial.buy(LANG);
    buy.disabled = false;
    label();
    status.textContent = s === 'network' ? t('tgPayNet') : s === 'failed' ? t('tgPayFail') : s === 'pending' ? t('tgPayCheck') : '';
    if (s === 'pending') void trial.refresh();
  });
  trial.start();
  return state;
}
