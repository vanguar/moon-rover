import { VENUS_STRINGS } from '../i18nVenus';
import { telegramLang } from '../telegram';

/** Language chosen in the game's settings; this page speaks Russian or English for now. */
function chosen(): string {
  try {
    const s = JSON.parse(localStorage.getItem('moon-rover-settings') ?? '{}') as { lang?: string };
    if (s.lang) return s.lang;
  } catch {
    /* storage unavailable */
  }
  return (telegramLang() ?? navigator.language).slice(0, 2).toLowerCase();
}
const code = chosen(), RU = ['ru', 'uk', 'be', 'kk'].includes(code);
/** For texts that exist in all languages of the game (the purchase). */
export const LANG = code in VENUS_STRINGS ? code : RU ? 'ru' : 'en';

const TEXTS = {
  title: ['Венера, место посадки «Венеры-13»', 'Venus, the Venera 13 landing site'],
  note: ['проба, местность придумана по снимкам', 'preview, terrain imagined from the photographs'],
  scanner: ['Вид сканирующей камеры станции', "The lander's scanning camera"],
  scanNote: ['Не снимок: наша местность так, как её увидел бы сканер «Венеры-13», полосой 180° на 37°. Сторона', "Not a photograph: our terrain as Venera 13's scanner would see it, a strip of 180 by 37 degrees. Side"],
  of: ['из', 'of'],
  photo: ['Настоящий снимок (архив NASA) ↗', 'The real picture (NASA archive) ↗'],
  rotate: ['Поверните телефон боком, будет крупнее.', 'Turn the phone sideways for a larger view.'],
  free: ['Свободная камера, высота, м:', 'Free camera, height, m:'],
  walker: ['Шагоход (наша фантазия, таких машин не было)', 'Walker (our own idea, no such machine existed)'],
  real: ['свет настоящий, оранжевый', 'light as it is, orange'],
  lamp: ['свет как под белой лампой', 'light as under a white lamp'],
  fly: ['WASD — лететь, Q/E — высота', 'WASD — fly, Q/E — height'],
  walk: ['W/S — вперёд и назад, A/D — поворот, Q/E — боком', 'W/S — forward and back, A/D — turn, Q/E — sideways'],
  more: ['Shift — быстрее, мышь (зажать) — смотреть, колесо — ближе', 'Shift — faster, drag — look, wheel — closer'],
  keys: ['F — свободная камера, C — цвет света, P — вид сканера станции, M — звук', "F — free camera, C — colour of light, P — lander's scanner, M — sound"],
  speed: ['м/с, ног на грунте:', 'm/s, feet down:'],
  fps: ['кадр/с, чёткость', 'fps, sharpness'],
  left: ['◀ Боком', '◀ Side'],
  right: ['Боком ▶', 'Side ▶'],
  run: ['Бегом', 'Run'],
  light: ['Свет', 'Light'],
  sound: ['Звук', 'Sound'],
  hill: ['слоистый холм', 'layered hill'],
  dunes: ['песчаная рябь', 'rippled sand'],
  blocks: ['россыпь глыб', 'field of blocks'],
  channel: ['лавовое русло', 'lava channel'],
  pits: ['провалы', 'collapse pits'],
  cliffs: ['скалы', 'cliffs'],
  m: ['м', 'm'],
  hillFact: ['Слоистый холм. Такую плитчатую породу сняли «Венера-10», «-13» и «-14».', 'Layered hill. Venera 10, 13 and 14 photographed platy rock like this.'],
  dunesFact: ['Песчаная рябь. Ветер у грунта слабый, 0,3–0,6 м/с, но воздух в 50 раз плотнее земного и может двигать песок.', 'Rippled sand. The wind here is a mere 0.3-0.6 m/s, but the air is 50 times denser than ours and can move sand.'],
  blocksFact: ['Россыпь глыб. Острые камни, как на снимке «Венеры-9».', 'Field of blocks. Sharp rocks, as in the Venera 9 picture.'],
  channelFact: ['Лавовое русло. На Венере их много; самое длинное, долина Балтис, тянется примерно на 6800 км.', 'Lava channel. Venus has many; the longest, Baltis Vallis, runs for about 6800 km.'],
  pitsFact: ['Провалы. Грунт осел над пустотами; цепочки таких ям видны на радарных снимках «Магеллана».', 'Collapse pits. The ground sank into voids below; Magellan radar images show chains of such pits.'],
  cliffsFact: ['Обрыв из слоёв лавы. На радарных снимках «Магеллана» видны уступы и следы оползней. Осторожно, стены осыпаются.', 'A scarp of bedded lava. Magellan radar images show scarps and landslides. Careful, the walls are crumbling.'],
  scan: ['Вид сканера станции', "Lander's scanner"],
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
