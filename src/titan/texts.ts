import { TITAN_STRINGS } from '../i18nTitan';
import { ITCH } from '../platform';
import { LANG, RU } from '../venus/lang';

const TEXTS = {
  title: ['Титан, место посадки «Гюйгенса»', 'Titan, the Huygens landing site'],
  note: ['проба, местность придумана по снимкам', 'preview, terrain imagined from the photographs'],
  keys: ['W/S: вперёд и назад, A/D: поворот, Shift: быстрее, мышь (зажать): смотреть, колесо: ближе', 'W/S: forward and back, A/D: turn, Shift: faster, drag: look, wheel: closer'],
  keys2: ['Пробел: прыжок (дольше держите, выше прыгнет), в воздухе крылья и взмах. T: куда греть, L: фара, G: автопилот, V: камера за спину, M: звук', 'Space: leap (hold for a higher one), in the air wings and a beat. T: where the heat goes, L: headlight, G: autopilot, V: camera behind, M: sound'],
  speed: ['м/с', 'm/s'], up: ['высота', 'height'], fps: ['кадр/с, чёткость', 'fps, sharpness'], m: ['м', 'm'], min: ['мин', 'min'],
  run: ['Бегом', 'Run'], leap: ['Прыжок', 'Leap'], open: ['Крылья', 'Wings'], beat: ['Взмах', 'Beat'], sound: ['Звук', 'Sound'],
  lampButton: ['Фара (L)', 'Headlight (L)'], autoButton: ['Автопилот (G)', 'Autopilot (G)'], alignButton: ['Камера за спину (V)', 'Camera behind (V)'],
  heat: ['Тепло', 'Heat'], heatHull: ['корпус', 'hull'], heatDrives: ['приводы', 'drives'], heatFeet: ['ступни', 'feet'],
  saidHull: ['Тепло идёт в корпус: машина отогревается.', 'Heat to the hull: the machine warms up.'],
  saidDrives: ['Тепло идёт в приводы: прыжок выше, крылья сильнее. Корпус остывает.', 'Heat to the drives: higher leaps, stronger wings. The hull is cooling.'],
  saidFeet: ['Тепло идёт в ступни: они не примёрзнут. Но не стойте долго, грунт под ними закипит.', 'Heat to the feet: they will not freeze on. But do not stand for long, the ground will boil under them.'],
  core: ['Корпус', 'Hull'], drives: ['Приводы', 'Drives'],
  cold: ['Корпус остывает! Направьте тепло в корпус (T).', 'The hull is getting cold! Send the heat to the hull (T).'],
  stuckNow: ['Ступни примерзают. Шевелитесь или грейте ступни (T).', 'The feet are freezing on. Move, or heat them (T).'],
  sinking: ['Метан под ступнями закипел, машина проседает. Сойдите с места.', 'Methane boils under the feet and the machine is sinking. Move off.'],
  hardLand: ['Жёсткая посадка. Раскройте крылья в воздухе ещё одним нажатием.', 'A hard landing. Press again in the air to open the wings.'],
  border: ['Край карты: дальше местность не построена.', 'Edge of the map: no ground has been built beyond.'],
  huygens: ['«Гюйгенс»', 'Huygens'], hill: ['светлый холм', 'bright hill'], dunes: ['тёмные дюны', 'dark dunes'], stones: ['ледяная галька', 'ice pebbles'], gully: ['овраги', 'gullies'], basin: ['котловина', 'basin'],
  huygensFact: ['«Гюйгенс». Сел 14 января 2005 года и передавал с поверхности больше часа. Дальше от Земли не садился никто.', 'Huygens. It landed on 14 January 2005 and sent from the surface for over an hour. Nothing has ever landed farther from Earth.'],
  hillFact: ['Светлый холм. Водяной лёд здесь твёрд, как гранит. Прыгните с вершины и нажмите ещё раз: раскроются крылья.', 'A bright hill. Water ice is as hard as granite here. Leap from the top and press again: the wings will open.'],
  dunesFact: ['Дюны. Это не песок, а тёмные органические крупинки, выпавшие из дымки. Поля таких дюн опоясывают экватор Титана.', 'Dunes. Not sand but dark organic grains, fallen out of the haze. Fields of such dunes girdle the equator of Titan.'],
  stonesFact: ['Галька из водяного льда. Окатана, как в земной реке, и это след текучего метана.', 'Pebbles of water ice, rounded as in a river on Earth: the work of running methane.'],
  gullyFact: ['Овраги. Спускаясь, «Гюйгенс» снял в холмах ветвистые русла: их промывают метановые дожди.', 'Gullies. On its way down Huygens photographed branching channels in the hills, cut by methane rain.'],
  basinFact: ['Котловина. Сейчас сухо. Большие моря Титана лежат далеко, у полюсов.', 'A basin, dry for now. The great seas of Titan lie far away, near the poles.'],
  meteorFact: ['Метеор! Он сгорает на высоте сотен километров, над дымкой. Настоящая дымка его, скорее всего, скрыла бы: ещё одна наша вольность.', 'A meteor! It burns up hundreds of kilometres high, above the haze. The real haze would most likely hide it: one more liberty of ours.'],
  moonsFact: ['Светлые точки у Сатурна: его спутники Мимас, Энцелад, Тефия, Диона и Рея. Они крупнее настоящих, а время в небе ускорено.', 'The bright dots by Saturn are its moons: Mimas, Enceladus, Tethys, Dione and Rhea. They are drawn larger than life, and time in the sky runs fast.'],
  saturnFact: ['Сатурн в небе: наша вольность. На самом деле он с этой стороны Титана не виден, да и дымка скрыла бы его.', 'Saturn in the sky is our own liberty. In truth it is never seen from this side of Titan, and the haze would hide it.'],
  rainFact: ['Дождь! Капли метана величиной с горошину падают в шесть раз медленнее земных.', 'Rain! Drops of methane as large as peas, falling six times slower than on Earth.'],
  floodFact: ['Сверху идёт вода, вернее, метан. На поплавках можно плыть.', 'The river is coming, a river of methane. On its cushions the machine can float.'],
  storyTitle: ['Вторая половина', 'The second half'],
  storyText: ['В 2005 году «Гюйгенс» передавал снимки по двум каналам, но приёмник одного из них на «Кассини» включить забыли. Половина кадров пропала. Вы вернулись снять их заново. Орбитальный аппарат будет на связи 72 минуты, а с севера идёт ливень. Долго стоять нельзя: здесь −179 °C. Машина, буря и сюжет придуманы.', 'In 2005 Huygens sent its pictures over two channels, but nobody had told Cassini to switch on the receiver for one of them. Half the pictures were lost. You are back to take them again. The orbiter will be in reach for 72 minutes, and a storm is coming from the north. Do not stand still for long: it is −179 °C. The machine, the storm and the plot are invented.'],
  ends: ['Концовок найдено:', 'Endings found:'],
  go: ['Начать задание', 'Start the mission'], again: ['Ещё раз', 'Try again'], stroll: ['Просто погулять', 'Just wander'],
  near1: ['Перед вами «Гюйгенс». Подойдите к нему и остановитесь.', 'Huygens stands before you. Walk up to it and stop.'],
  shots1: ['Цел. Он сделал свою работу, теперь наша очередь. Четыре потерянных кадра, порядок любой, стрелка ведёт к ближайшему. На севере уже видно, как опускается завеса дождя.', 'In one piece. It did its work, now it is our turn. Four lost pictures in any order, the arrow leads to the nearest. In the north you can see the curtain of rain coming down.'],
  frame: ['Поверните камеру: объект должен попасть в рамку.', 'Turn the camera until the subject is in the frame.'],
  halt: ['Остановитесь для снимка.', 'Stop to take the picture.'],
  airHint: ['Кадр сверху: прыгните с вершины холма, раскройте крылья и наведите камеру на «Гюйгенс». Нужна высота 12 м: четыре-пять взмахов, а приводы заранее прогрейте (T).', 'The view from above: leap from the hilltop, open the wings and point the camera at Huygens. You need 12 m of height.'],
  shot_stones: ['Галька в русле', 'Pebbles in the bed'], shot_dunes: ['Дюны', 'The dunes'], shot_gully: ['Овраги на холме', 'Gullies on the hill'], shot_air: ['Вид сверху', 'From above'],
  got: ['Кадр есть:', 'Picture taken:'],
  shotsLeft: ['Кадры:', 'Pictures:'],
  allShots: ['Все четыре кадра у нас. Слышите гул? Дождь идёт быстрее, чем мы думали.', 'All four pictures are ours. Do you hear the rumble? The rain is coming faster than we thought.'],
  drop1: ['Первая капля. Падает медленно, как во сне. За ней придут остальные. Держите корпус в тепле.', 'The first drop. It falls slowly, as in a dream. The rest will follow. Keep the hull warm.'],
  choice: ['Гул вверх по руслу', 'A rumble up the river'],
  choiceText: ['Впервые за много лет сюда идёт река. «Гюйгенс» стоит прямо в русле. На всё времени не хватит.', 'For the first time in many years the river is coming. Huygens stands right in its bed. There is no time for everything.'],
  choiceFew: ['Снято кадров:', 'Pictures taken:'],
  save: ['Спасти «Гюйгенс»', 'Save Huygens'], send: ['Передать кадры', 'Send the pictures'], ride: ['Уплыть с рекой', 'Go with the river'],
  save1: ['Бегом к «Гюйгенсу»! Здесь он весит как 30 кг на Земле: возьмём на трос и вытащим на высокий берег.', 'Run to Huygens! It weighs here what 30 kg would on Earth: put a rope on it and drag it up the bank.'],
  save2: ['Есть, трос закреплён. Тяните на берег, к отметке. Прыгать с грузом нельзя.', 'The rope holds. Pull for the bank, to the mark. No leaping with a load.'],
  save3: ['Он в безопасности! Теперь передаём, что успеем: низкий берег, связь слабая. Стойте здесь, но не дайте себе замёрзнуть.', 'It is safe! Now send what we can: the bank is low and the link is weak. Stay here, but do not let yourself freeze.'],
  send1: ['На вершину холма: только оттуда уйдёт всё.', 'To the top of the hill: only from there will everything get through.'],
  send2: ['Связь есть. Стойте и смотрите вниз, на русло.', 'Contact. Stand still, and look down at the river.'],
  ride1: ['В русло! Когда придёт вода, машина всплывёт сама. Отпустите её по течению.', 'Into the bed! When the river comes the machine will float by itself. Let the current take it.'],
  ride2: ['Плывём. Связи скоро не будет, зато никто ещё не видел, куда течёт эта река.', 'Afloat. Contact will soon be gone, but nobody has ever seen where this river goes.'],
  taken: ['Река подняла «Гюйгенс» и понесла. Он весит меньше, чем вытесняет.', 'The river has lifted Huygens and carries it off. It weighs less than what it displaces.'],
  tooLate: ['Река забрала «Гюйгенс». Осталось передать кадры: на холм!', 'The river has taken Huygens. What is left is to send the pictures: to the hill!'],
  doNear: ['Подойти к «Гюйгенсу»', 'Walk up to Huygens'], doShots: ['Снять потерянные кадры:', 'Retake the lost pictures:'], doWait: ['Ждать первую каплю', 'Wait for the first drop'],
  doSave: ['Закрепить трос: стойте у «Гюйгенса»', 'Fix the rope: stand by Huygens'], doTow: ['Тащить на высокий берег', 'Drag it up the bank'], doTrickle: ['Передача с берега', 'Sending from the bank'],
  doSend: ['Подняться на холм и передать кадры', 'Climb the hill and send the pictures'], doRide: ['Ждать реку в русле', 'Wait for the river in its bed'], doFloat: ['Плыть по течению', 'Go with the current'],
  link: ['связь ещё', 'in reach for'], sent: ['передано', 'sent'],
  aBank: ['высокий берег', 'the high bank'], aRiver: ['русло', 'the river bed'], aDown: ['вниз по течению', 'downstream'],
  endSave: ['Он ещё стоит', 'It still stands'],
  endSaveText: ['Река прошла в сорока метрах от «Гюйгенса» и не тронула его. Передать удалось не всё, но у того, кто прилетит следующим, будет к чему подойти.', 'The river passed forty metres from Huygens and did not touch it. Not everything got through, but whoever comes next will have something to walk up to.'],
  endSend: ['Вторая половина', 'The second half'],
  endSendText: ['Кадры, которых ждали с 2005 года, дошли до Земли. «Гюйгенс» уплыл с первой за много лет рекой, как лодка, которой он всегда немного был.', 'The pictures awaited since 2005 have reached Earth. Huygens left with the first river in many years, like the boat it had always been a little.'],
  endRide: ['Вниз по течению', 'Downstream'],
  endRideText: ['Дождь кончился. Там, где час назад была сухая котловина, лежит озеро, и в нём отражается Сатурн. Кадры никто не получил. Зато вы это видели.', 'The rain is over. Where an hour ago there was a dry basin lies a lake, with Saturn mirrored in it. Nobody received the pictures. But you saw this.'],
  endCold: ['Замёрзла', 'Frozen'],
  endColdText: ['Корпус остыл, и машина замолчала. Направляйте тепло в корпус, когда промокли, и не стойте без дела.', 'The hull went cold and the machine fell silent. Send the heat to the hull when you are wet, and keep moving.'],
  endLate: ['Связь ушла за горизонт', 'Out of reach'],
  endLateText: ['72 минуты прошли, а кадры остались на Титане. Передавать их нужно с вершины холма.', 'The 72 minutes are over and the pictures are still on Titan. They have to be sent from the hilltop.'],
  yours: ['Ваши кадры:', 'Your pictures:'],
  apOn: ['Автопилот включён. Тронете управление, и он отдаст его вам.', 'Autopilot on. Touch the controls and it hands over.'], apOff: ['Автопилот выключен.', 'Autopilot off.'],
  apArrived: ['Автопилот: пришли.', 'Autopilot: here we are.'], apNone: ['Автопилоту сейчас некуда идти.', 'The autopilot has nowhere to go now.'],
};
export type Key = keyof typeof TEXTS;
export const T = (k: Key): string => TEXTS[k][RU ? 0 : 1];

const WORLDS: Record<string, [string, string]> = { moon: ['Луна', 'Moon'], mars: ['Марс', 'Mars'], venus: ['Венера', 'Venus'] };
document.documentElement.lang = RU ? 'ru' : 'en';
document.title = (TITAN_STRINGS[LANG] ?? TITAN_STRINGS.en).worldTitan;
for (const el of document.querySelectorAll<HTMLElement>('[data-i]')) el.textContent = T(el.dataset.i as Key);
for (const el of document.querySelectorAll<HTMLElement>('#worlds [data-world]')) {
  const w = el.dataset.world!;
  el.textContent = w === 'titan' ? TITAN_STRINGS[RU ? 'ru' : 'en'].worldTitan : WORLDS[w][RU ? 0 : 1];
  if (el instanceof HTMLAnchorElement) el.href = w === 'venus' ? `venus.html${location.hash}` : `./${ITCH ? 'index.html' : ''}?world=${w}${location.hash}`;
}
