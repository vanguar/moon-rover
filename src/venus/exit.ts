import { ITCH } from '../platform';
import { RU } from './lang';

/** The way out of Venus and Titan (pages of their own): back to the game's menu, at the end of the row of worlds. */
export function setupExit(): void {
  let world = 'moon';
  try {
    if ((JSON.parse(localStorage.getItem('moon-rover-settings') ?? '{}') as { world?: string }).world === 'mars') world = 'mars';
  } catch {
    /* storage unavailable */
  }
  const a = document.createElement('a');
  a.id = 'exit';
  // (?world= keeps the bot's ?startapp=venus or titan from leading straight back here.)
  a.href = `./${ITCH ? 'index.html' : ''}?world=${world}${location.hash}`;
  a.title = RU ? 'Выйти в меню' : 'Exit to the menu';
  a.setAttribute('aria-label', a.title);
  a.innerHTML = '<svg viewBox="0 0 24 24"><path d="M13 4.5H5.5v15H13" /><path d="M10 12h10M16.5 8.5L20 12l-3.5 3.5" /></svg>';
  document.getElementById('worlds')!.append(a);
}
