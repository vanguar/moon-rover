import { VENUS_STRINGS } from '../i18nVenus';
import { telegramLang } from '../telegram';

/** Language chosen in the game's settings; the pages of Venus and Titan speak Russian or English for now. */
function chosen(): string {
  try {
    const s = JSON.parse(localStorage.getItem('moon-rover-settings') ?? '{}') as { lang?: string };
    if (s.lang) return s.lang;
  } catch {
    /* storage unavailable */
  }
  return (telegramLang() ?? navigator.language).slice(0, 2).toLowerCase();
}
const code = chosen();
export const RU = ['ru', 'uk', 'be', 'kk'].includes(code);
/** For texts that exist in all languages of the game (the purchase). */
export const LANG = code in VENUS_STRINGS ? code : RU ? 'ru' : 'en';
