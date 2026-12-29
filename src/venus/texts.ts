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
  keys: ['F — свободная камера, C — цвет света, P — вид сканера станции, M — звук, X — скорость ×2, L — фара', "F — free camera, C — colour of light, P — lander's scanner, M — sound, X — speed ×2, L — headlight"],
  speed: ['м/с, ног на грунте:', 'm/s, feet down:'],
  fps: ['кадр/с, чёткость', 'fps, sharpness'],
  left: ['◀ Боком', '◀ Side'],
  right: ['Боком ▶', 'Side ▶'],
  run: ['Бегом', 'Run'],
  twice: ['Скорость ×2 (X)', 'Speed ×2 (X)'],
  lampButton: ['Фара (L)', 'Headlight (L)'],
  light: ['Свет', 'Light'],
  sound: ['Звук', 'Sound'],
  hill: ['слоистый холм', 'layered hill'],
  dunes: ['песчаная рябь', 'rippled sand'],
  blocks: ['россыпь глыб', 'field of blocks'],
  channel: ['лавовое русло', 'lava channel'],
  pits: ['провалы', 'collapse pits'],
  cliffs: ['скалы', 'cliffs'],
  arch: ['каменная арка', 'rock arch'],
  lake: ['высохшее озеро', 'dried-up lake'],
  river: ['устье реки', 'river mouth'],
  cave: ['расщелина сквозь скалу', 'cleft through the rock'],
  cave2: ['лавовая трубка', 'lava tube'],
  drip: ['натёчный зал', 'dripstone hall'],
  maze: ['гипсовый лабиринт', 'gypsum maze'],
  m: ['м', 'm'],
  duskFact: ['Вечереет. На самом деле день на Венере длится 58 земных суток, здесь время ускорено.', 'Evening. In truth a day on Venus lasts 58 of ours; here time runs faster.'],
  nightFact: ['Ночь. Звёзд не видно: облака сплошные. И не холоднее ни на градус, густой воздух держит те же 460 °C.', 'Night. No stars: the clouds have no gaps. And no cooler either: the dense air keeps its 460 °C.'],
  dawnFact: ['Светает. Венера вращается наоборот, поэтому Солнце всходит на западе, но за облаками его не видно.', 'Dawn. Venus turns the other way: the Sun rises in the west, though the clouds hide it.'],
  hillFact: ['Слоистый холм. Такую плитчатую породу сняли «Венера-10», «-13» и «-14».', 'Layered hill. Venera 10, 13 and 14 photographed platy rock like this.'],
  dunesFact: ['Песчаная рябь. Ветер у грунта слабый, 0,3–0,6 м/с, но воздух в 50 раз плотнее земного и может двигать песок.', 'Rippled sand. The wind here is a mere 0.3-0.6 m/s, but the air is 50 times denser than ours and can move sand.'],
  blocksFact: ['Россыпь глыб. Острые камни, как на снимке «Венеры-9».', 'Field of blocks. Sharp rocks, as in the Venera 9 picture.'],
  channelFact: ['Лавовое русло. На Венере их много; самое длинное, долина Балтис, тянется примерно на 6800 км.', 'Lava channel. Venus has many; the longest, Baltis Vallis, runs for about 6800 km.'],
  pitsFact: ['Провалы. Грунт осел над пустотами; цепочки таких ям видны на радарных снимках «Магеллана».', 'Collapse pits. The ground sank into voids below; Magellan radar images show chains of such pits.'],
  cliffsFact: ['Обрыв из слоёв лавы. На радарных снимках «Магеллана» видны уступы и следы оползней. Осторожно, стены осыпаются.', 'A scarp of bedded lava. Magellan radar images show scarps and landslides. Careful, the walls are crumbling.'],
  archFact: ['Каменная арка (фантазия). Твёрдый тёмный пласт прикрывал мягкую породу под ним, она осыпалась первой, и открылся проём. Сверху до сих пор крошится.', 'Rock arch (imagined). A hard dark bed sheltered the soft rock beneath, which crumbled first and opened the hole. The top is still falling apart.'],
  lakeFact: ['Высохшее озеро (фантазия). По расчётам, в древности на Венере могла быть вода. Столбы на дне уцелели под твёрдыми шапками, как в Каппадокии.', 'Dried-up lake (imagined). Models allow water on ancient Venus. The pillars on its bed survived beneath hard caps, as in Cappadocia.'],
  riverFact: ['Устье высохшей реки (фантазия). Каньон уходит за горизонт. Настоящие русла на Венере тянутся на тысячи километров, но промыла их, видимо, лава.', 'Mouth of a dry river (imagined). The canyon runs on beyond the horizon. Real channels on Venus go on for thousands of kilometres, though lava probably cut them.'],
  caveFact: ['Сквозная пещера (фантазия). Когда-то вода пробила здесь короткий путь через излучину. На другом конце снова каньон.', 'A cave right through the rock (imagined). Water once took a short cut across the bend here. The canyon waits at the far end.'],
  cave2Fact: ['Лавовая трубка. Поток застыл сверху, а расплав вытек. На радарных снимках Венеры видны цепочки провалов, похожих на рухнувшие трубки. Эта ведёт в каньон.', 'A lava tube. The flow froze on top and the melt ran out. Radar images of Venus show chains of pits like fallen tubes. This one leads to the canyon.'],
  dripFact: ['Натёчный зал (фантазия). Сталактиты и сталагмиты выросли, когда здесь ещё капала вода. На Земле за сто лет прирастает примерно сантиметр.', 'Dripstone hall (imagined). It grew while water still dripped here. On Earth it gains about a centimetre in a hundred years.'],
  mazeFact: ['Гипсовый лабиринт (фантазия). Ходы идут по трещинам, как в пещере Оптимистической под Тернополем. Выходов три, в одном тупике растут кристаллы.', 'Gypsum maze (imagined). The passages follow cracks, as in Optymistychna cave in Ukraine. There are three ways out, and crystals in one blind end.'],
  storyTitle: ['127 минут', '127 minutes'],
  storyText: ['Столько проработала здесь «Венера-13» в 1982 году: 457 °C, 89 атмосфер. Рассчитывали на 32. Ваш паук должен продержаться дольше, собрать образцы и передать данные на орбиту. Бег греет его сильнее шага. Живым отсюда не вернётся никто, важно, сколько он успеет.', 'That is how long Venera 13 worked here in 1982, at 457 °C and 89 atmospheres; 32 were planned. Your spider has to last longer, collect samples and send its data to orbit. Running heats it more than walking. Nothing gets out of here alive: what counts is how much it manages.'],
  best: ['Ваш лучший результат:', 'Your best so far:'],
  go: ['Начать задание', 'Start the mission'],
  again: ['Ещё раз', 'Try again'],
  stroll: ['Просто погулять', 'Just wander'],
  min: ['мин', 'min'],
  mbit: ['Мбит', 'Mbit'],
  data: ['Данные:', 'Data:'],
  sentShort: ['передано', 'sent'],
  stationName: ['станция', 'the station'],
  lavaName: ['край русла', 'channel rim'],
  sandName: ['песок', 'the sand'],
  cleftName: ['расщелина', 'the cleft'],
  mouthIn: ['вход в расщелину', 'the mouth of the cleft'],
  mouthOut: ['выход из расщелины', 'the way out of the cleft'],
  sendName: ['вершина холма', 'the hilltop'],
  stationDo: ['Осмотреть «Венеру-13»', 'Inspect Venera 13'],
  lavaDo: ['Взять образец лавы у русла', 'Sample the lava by the channel'],
  sandDo: ['Взять образец песка', 'Sample the sand'],
  cleftDo: ['Образец из расщелины в скалах', 'Sample inside the cleft'],
  sendDo: ['Передать данные с холма', 'Send the data from the hill'],
  waitDo: ['Продержаться дольше «Венеры-13»', 'Outlast Venera 13'],
  freeDo: ['Рекорд побит. Паук ещё работает', 'Record broken. Still working'],
  looking: ['Осмотр', 'Inspecting'],
  drilling: ['Бурение', 'Drilling'],
  station1: ['Перед вами «Венера-13». Подойдите к ней и остановитесь: снимем, что с ней стало.', 'Venera 13 stands before you. Walk up to it and stop: we shall record what has become of it.'],
  lava1: ['Станция цела, но давно молчит. Теперь к лавовому руслу, возьмём образец породы.', 'The station is in one piece, long silent. Now to the lava channel for a rock sample.'],
  sand1: ['Похоже на базальт. Дальше песчаная рябь: откуда этот песок?', 'It looks like basalt. Next, the rippled sand: where does it come from?'],
  cleft1: ['Песок взят. Сейсмометр что-то слышит…', 'Sand collected. The seismometer hears something…'],
  send1: ['Свежий скол у нас, но стены осыпаются. Уходите и поднимайтесь на холм: оттуда достанем до орбиты.', 'We have the fresh rock, but the walls are coming down. Get out and climb the hill: orbit is in reach from there.'],
  quake: ['Толчок! Со скал посыпались камни. В расщелине открылась свежая порода, нужен образец.', 'A tremor! Rocks are coming off the cliffs. Fresh rock lies open in the cleft: get a sample.'],
  stopLook: ['Остановитесь для осмотра.', 'Stop here to inspect it.'],
  stopDrill: ['Остановитесь, чтобы пробурить.', 'Stop here to drill.'],
  sending: ['Связь есть. Стойте на месте, данные уходят на орбиту.', 'Contact. Stand still while the data goes up.'],
  sentAll: ['Все данные на орбите. Рекорд побит, паук ещё жив.', 'All the data is in orbit. The record is broken and the spider still lives.'],
  sentWait: ['Все данные на орбите. Теперь продержитесь до 127-й минуты: стойте, так паук греется медленнее.', 'All the data is in orbit. Now last until minute 127: stand still, it heats more slowly.'],
  beaten: ['127 минут! Паук проработал дольше «Венеры-13».', '127 minutes! The spider has outlasted Venera 13.'],
  struck: ['Удар по корпусу! Теплоизоляция повреждена.', 'Hull struck! The insulation is damaged.'],
  extra: ['Дополнительный образец:', 'Extra sample:'],
  dying: ['Перегрев. Приводы отказывают…', 'Overheated. The drives are failing…'],
  crash: ['Паук разбился. Скорость удара', 'The spider is wrecked. Impact at'],
  kmh: ['км/ч', 'km/h'],
  tumbled: ['Паук упал, но цел. Он поднимается.', 'It fell, but holds together. It is getting up.'],
  crashTitle: ['Паук разбился', 'The spider is wrecked'],
  crashText: ['Падения с обрыва он не выдержал. Плотный воздух притормаживает падение, но 720 кг это не спасает.', 'It did not survive the fall from the cliff. The dense air slows a fall, but not enough for 720 kg.'],
  sos: ['Пытаюсь отправить собранные данные…', 'Trying to send what it has gathered…'],
  sosDo: ['Аварийная передача', 'Emergency transmission'],
  sosDone: ['Все данные ушли на орбиту. Паук отключился.', 'All the data has reached orbit. The spider has gone dead.'],
  sosPart: ['Питание кончилось, связь оборвалась. Ушла только часть данных.', 'Power gone, contact lost. Only part of the data got through.'],
  sosNone: ['Связи нет: антенна не видит орбиту. Данные потеряны.', 'No contact: the antenna cannot see the orbiter. The data is lost.'],
  failed: ['Миссия провалена', 'Mission failed'],
  fatal: ['Фатальный провал', 'Total failure'],
  failedSaved: ['Паук разбился, но собранные данные спасены.', 'The spider is wrecked, but what it had gathered is saved.'],
  failedPart: ['Паук разбился, часть данных погибла вместе с ним.', 'The spider is wrecked and part of the data died with it.'],
  fatalText: ['Паук разбился, отправить данные не удалось. Всё собранное потеряно.', 'The spider is wrecked and could send nothing. Everything it had gathered is lost.'],
  fatalEmpty: ['Паук разбился, не успев ничего собрать.', 'The spider was wrecked before it could gather anything.'],
  win: ['Задание выполнено', 'Mission accomplished'],
  end: ['Паук замолчал', 'The spider has fallen silent'],
  lived: ['Паук проработал', 'The spider worked for'],
  over127: ['и пережил «Венеру-13».', 'and outlasted Venera 13.'],
  under127: ['из 127.', 'of 127.'],
  advSend: ['Данные погибли вместе с ним: их нужно передать с вершины холма.', 'The data died with it: it has to be sent from the hilltop.'],
  advCool: ['Шагом он греется меньше, чем бегом.', 'Walking heats it less than running.'],
  advStay: ['На холме стойте, пока не уйдут все данные.', 'Stay on the hill until all the data is gone.'],
  advExtra: ['Есть ещё образцы: в россыпи глыб и у провалов.', 'There are more samples: in the field of blocks and by the pits.'],
  advAll: ['Собрано и передано всё, что здесь было.', 'Everything there was has been collected and sent.'],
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
