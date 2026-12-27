import { VENUS_STRINGS } from '../i18nVenus';

/** Language chosen in the game's settings; this page speaks Russian or English for now. */
function chosen(): string {
  try {
    const s = JSON.parse(localStorage.getItem('moon-rover-settings') ?? '{}') as { lang?: string };
    if (s.lang) return s.lang;
  } catch {
    /* storage unavailable */
  }
  return navigator.language.slice(0, 2).toLowerCase();
}
const code = chosen(), RU = ['ru', 'uk', 'be', 'kk'].includes(code);

const TEXTS = {
  title: ['Венера, место посадки «Венеры-13»', 'Venus, the Venera 13 landing site'],
  note: ['проба, местность придумана по снимкам', 'preview, terrain imagined from the photographs'],
  scanner: ['Вид сканирующей камеры станции', "The lander's scanning camera"],
  free: ['Свободная камера, высота, м:', 'Free camera, height, m:'],
  walker: ['Шагоход (наша фантазия, таких машин не было)', 'Walker (our own idea, no such machine existed)'],
  real: ['свет настоящий, оранжевый', 'light as it is, orange'],
  lamp: ['свет как под белой лампой', 'light as under a white lamp'],
  fly: ['WASD — лететь, Q/E — высота', 'WASD — fly, Q/E — height'],
  walk: ['W/S — вперёд и назад, A/D — поворот, Q/E — боком', 'W/S — forward and back, A/D — turn, Q/E — sideways'],
  more: ['Shift — быстрее, мышь (зажать) — смотреть, колесо — ближе', 'Shift — faster, drag — look, wheel — closer'],
  keys: ['F — свободная камера, C — цвет света, P — камера «Венеры-13»', "F — free camera, C — colour of light, P — Venera 13's camera"],
  speed: ['м/с, ног на грунте:', 'm/s, feet down:'],
  fps: ['кадр/с, чёткость', 'fps, sharpness'],
  left: ['◀ Боком', '◀ Side'],
  right: ['Боком ▶', 'Side ▶'],
  run: ['Бегом', 'Run'],
  light: ['Свет', 'Light'],
  scan: ['Камера «Венеры-13»', "Venera 13's camera"],
};
export const T = (k: keyof typeof TEXTS): string => TEXTS[k][RU ? 0 : 1];

const WORLDS: Record<string, [string, string]> = { moon: ['Луна', 'Moon'], mars: ['Марс', 'Mars'] };
document.documentElement.lang = RU ? 'ru' : 'en';
document.title = (VENUS_STRINGS[RU ? 'ru' : 'en'] ?? {}).worldVenus ?? 'Venus';
for (const el of document.querySelectorAll<HTMLElement>('[data-i]')) el.textContent = T(el.dataset.i as keyof typeof TEXTS);
for (const el of document.querySelectorAll<HTMLElement>('#worlds [data-world]')) {
  const w = el.dataset.world!;
  el.textContent = w === 'venus' ? document.title : WORLDS[w][RU ? 0 : 1];
  // (?world= also keeps the bot's ?startapp=venus from leading straight back here.)
  if (el instanceof HTMLAnchorElement) el.href = `./?world=${w}${location.hash}`;
}
