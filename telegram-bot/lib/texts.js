// Texts of the bot: its profile (description) and its chat replies, in the game's languages.
// Telegram shows the profile in the user's app language; 'en' is the default for all others.
export const NAME = 'Regolith Rover';
export const LANGS = ['en', 'ru', 'uk', 'de', 'ar', 'zh'];

/** The bot's language for a Telegram language_code. */
export function langOf(code) {
  const c = (code ?? '').toLowerCase();
  if (c.startsWith('uk')) return 'uk';
  if (/^(ru|be|kk)/.test(c)) return 'ru';
  for (const l of ['de', 'ar', 'zh']) if (c.startsWith(l)) return l;
  return 'en';
}

export const SHORT = {
  en: 'Drive rovers on the real terrain of the Moon and Mars from NASA data, and walking machines on Venus and Titan.',
  ru: 'Луноходы и марсоходы на настоящем рельефе Луны и Марса по данным NASA, шагающие машины на Венере и Титане.',
  uk: 'Місяцеходи й марсоходи на справжньому рельєфі Місяця та Марса за даними NASA, крокуючі машини на Венері й Титані.',
  de: 'Rover auf dem echten Gelände von Mond und Mars aus NASA-Daten, dazu Laufmaschinen auf Venus und Titan.',
  ar: 'قُد المركبات على تضاريس حقيقية للقمر والمريخ من بيانات ناسا، وآلات تمشي على الزهرة وتيتان.',
  zh: '在依据 NASA 数据重建的真实月球和火星地形上驾驶巡视器，并操控步行机器探索金星和土卫六。',
};

/** Languages in the order of the game's own list, with the names it shows. */
export const LANG_NAMES = { ru: 'Русский', uk: 'Українська', en: 'English', de: 'Deutsch', ar: 'العربية', zh: '中文' };

/** The language prompt of /start: before any language is known, so in all of them. */
export const CHOOSE = '🌐 Choose your language\nВыберите язык · Оберіть мову\nSprache wählen · اختر اللغة · 选择语言';

/** The first launch downloads the terrain data (cached afterwards). */
export const LOADING = {
  en: '⏳ The first launch takes a minute or two: the game downloads real terrain data. Wait until it has fully loaded; later launches are fast.',
  ru: '⏳ Первый запуск занимает минуту-две: игра скачивает настоящие данные рельефа. Дождитесь полной загрузки, дальше игра будет открываться быстро.',
  uk: '⏳ Перший запуск триває хвилину-дві: гра завантажує справжні дані рельєфу. Дочекайтеся повного завантаження, далі гра відкриватиметься швидко.',
  de: '⏳ Der erste Start dauert ein bis zwei Minuten: Das Spiel lädt echte Geländedaten. Warte, bis alles geladen ist; danach startet es schnell.',
  ar: '⏳ يستغرق التشغيل الأول دقيقة أو دقيقتين: تنزّل اللعبة بيانات تضاريس حقيقية. انتظر حتى يكتمل التحميل؛ بعد ذلك ستفتح بسرعة.',
  zh: '⏳ 首次启动需要一两分钟：游戏要下载真实地形数据。请等待完全加载，之后再打开会很快。',
};

const START = {
  en: '👇 Start the bot, choose your language and play.',
  ru: '👇 Запустите бота, выберите язык и играйте.',
  uk: '👇 Запустіть бота, оберіть мову і грайте.',
  de: '👇 Starte den Bot, wähle deine Sprache und spiele.',
  ar: '👇 شغّل البوت، اختر لغتك وابدأ اللعب.',
  zh: '👇 启动机器人，选择语言，开始游戏。',
};

/** The bot's profile ("What can this bot do?", shown before /start; at most 512 characters). */
export const PROFILE = Object.fromEntries(LANGS.map((l) => [l, `${SHORT[l]}\n\n${LOADING[l]}\n\n${START[l]}`]));

/** The full description, sent after the language is chosen. */
export const DESCRIPTION = {
  en:
    '🚀 Regolith Rover is a realistic simulator of planetary rovers on four worlds. The Moon and Mars are built from real terrain data.\n\n' +
    '🌕 Moon: the Apollo 15 (Hadley Rille) and Apollo 17 (Taurus-Littrow) landing sites from LRO elevation models and photos.\n' +
    '🔴 Mars: Jezero, Gale and Pavonis Mons from HiRISE: dust devils, storms, Phobos eclipses.\n' +
    '🟡 Venus: a walking machine at the Venera 13 landing site.\n' +
    '🟠 Titan: the Huygens landing site and the shore of Ligeia Mare, with methane rain and rivers.\n\n' +
    '🚙 Apollo LRV, Lunokhod, Yutu-2, Sojourner, Curiosity, Perseverance, Zhurong, Ingenuity. Walk out as an astronaut, watch the landing, fly missions.\n\n' +
    '⭐ 2 minutes free, then unlock the full game once with Telegram Stars.',
  ru:
    '🚀 Regolith Rover — реалистичный симулятор планетоходов: четыре мира в одной игре. Луна и Марс построены по настоящим данным рельефа.\n\n' +
    '🌕 Луна: места посадки «Аполлона-15» (борозда Хэдли) и «Аполлона-17» (Тавр-Литтров) по моделям рельефа и снимкам LRO.\n' +
    '🔴 Марс: Езеро, Гейл и гора Павлина по данным HiRISE: пылевые вихри, бури, затмения Фобосом.\n' +
    '🟡 Венера: шагоход у места посадки «Венеры-13».\n' +
    '🟠 Титан: место посадки «Гюйгенса» и берег моря Лигеи, метановые дожди и реки.\n\n' +
    '🚙 Ровер «Аполлона», «Луноход», «Юйту-2», Sojourner, Curiosity, Perseverance, «Чжужун», Ingenuity. Выход астронавта, посадка, миссии.\n\n' +
    '⭐ 2 минуты бесплатно, затем полная игра навсегда за звёзды Telegram.',
  uk:
    '🚀 Regolith Rover — реалістичний симулятор планетоходів: чотири світи в одній грі. Місяць і Марс побудовано за справжніми даними рельєфу.\n\n' +
    '🌕 Місяць: місця посадки «Аполлона-15» (борозна Хедлі) та «Аполлона-17» (Тавр-Літтров) за моделями рельєфу й знімками LRO.\n' +
    '🔴 Марс: Єзеро, Гейл і гора Павича за даними HiRISE: пилові вихори, бурі, затемнення Фобосом.\n' +
    '🟡 Венера: крокохід біля місця посадки «Венери-13».\n' +
    '🟠 Титан: місце посадки «Гюйгенса» і берег моря Лігеї, метанові дощі та річки.\n\n' +
    '🚙 Ровер «Аполлона», «Луноход», «Юйту-2», Sojourner, Curiosity, Perseverance, «Чжужун», Ingenuity. Вихід астронавта, посадка, місії.\n\n' +
    '⭐ 2 хвилини безкоштовно, далі повна гра назавжди за зірки Telegram.',
  de:
    '🚀 Regolith Rover ist ein realistischer Rover-Simulator auf vier Welten. Mond und Mars sind aus echten Geländedaten gebaut.\n\n' +
    '🌕 Mond: die Landestellen von Apollo 15 (Hadley-Rille) und Apollo 17 (Taurus-Littrow) aus LRO-Höhenmodellen und Fotos.\n' +
    '🔴 Mars: Jezero, Gale und Pavonis Mons aus HiRISE-Daten: Staubteufel, Stürme, Phobos-Finsternisse.\n' +
    '🟡 Venus: eine Laufmaschine an der Landestelle von Venera 13.\n' +
    '🟠 Titan: die Landestelle von Huygens und das Ufer des Ligeia Mare, mit Methanregen und Flüssen.\n\n' +
    '🚙 Apollo-LRV, Lunochod, Yutu-2, Sojourner, Curiosity, Perseverance, Zhurong, Ingenuity. Astronautenausstieg, Landung, Missionen.\n\n' +
    '⭐ 2 Minuten gratis, dann das volle Spiel einmalig mit Telegram-Sternen freischalten.',
  ar:
    '🚀 Regolith Rover محاكي واقعي لمركبات استكشاف الكواكب في أربعة عوالم. القمر والمريخ مبنيان من بيانات تضاريس حقيقية.\n\n' +
    '🌕 القمر: موقعا هبوط أبولو 15 (أخدود هادلي) وأبولو 17 (توروس-ليترو) من نماذج الارتفاع وصور LRO.\n' +
    '🔴 المريخ: جيزيرو وغيل وجبل بافونيس من بيانات HiRISE: دوامات غبار وعواصف وكسوف فوبوس.\n' +
    '🟡 الزهرة: آلة تمشي عند موقع هبوط فينيرا 13.\n' +
    '🟠 تيتان: موقع هبوط هويغنز وشاطئ بحر ليجيا، مع أمطار وأنهار من الميثان.\n\n' +
    '🚙 مركبة أبولو، لونوخود، يوتو-2، سوجورنر، كيوريوسيتي، بيرسيفيرانس، تشورونغ، إنجينيويتي. خروج رائد الفضاء، الهبوط، المهام.\n\n' +
    '⭐ دقيقتان مجانًا، ثم افتح اللعبة الكاملة مرة واحدة بنجوم تيليجرام.',
  zh:
    '🚀 Regolith Rover 是一款写实的巡视器模拟游戏，带你探索四个世界。月球和火星依据真实地形数据重建。\n\n' +
    '🌕 月球：阿波罗 15 号（哈德利月溪）和阿波罗 17 号（金牛-利特罗）着陆点，依据 LRO 高程模型和照片重建。\n' +
    '🔴 火星：杰泽罗、盖尔和孔雀山，依据 HiRISE 数据：尘卷风、沙尘暴、火卫一凌日。\n' +
    '🟡 金星：在金星 13 号着陆点操控步行机器。\n' +
    '🟠 土卫六：惠更斯号着陆点和丽姬娅海海岸，有甲烷雨和甲烷河流。\n\n' +
    '🚙 阿波罗月球车、月球车 1 号、玉兔二号、旅居者号、好奇号、毅力号、祝融号、机智号。宇航员出舱、着陆、任务。\n\n' +
    '⭐ 免费体验 2 分钟，之后用 Telegram 星星一次性解锁完整游戏。',
};

export const T = {
  en: {
    play: '🚀 Play',
    language: '🌐 Language',
    tip: 'Tip: in the game menu (Settings) you can add the game to your phone home screen and switch the language.',
    thanks: '⭐ Thank you! The full game is unlocked for your Telegram account on all devices. Have a good drive!',
    owned: '⭐ The full game is yours: unlocked for your Telegram account on all devices.',
    sky: '🔭 Also by us: AstroPoint, a planetarium. Point your phone at the sky and find the Moon, Mars and the stars: @AstroPointSkyBot',
    support:
      'Payment support: describe the problem in a reply to this message and give the date of the payment. ' +
      'Stars for the full game are refunded on request within 14 days of purchase.',
    terms:
      'Terms: 2 minutes of play are free. A one-time payment in Telegram Stars unlocks the full game for your Telegram account. ' +
      'The purchase is a digital good; refunds on request via /paysupport.',
    cmdStart: 'Start the game',
    cmdLang: 'Choose the language',
    cmdSupport: 'Payment support',
    cmdTerms: 'Terms of purchase',
  },
  ru: {
    play: '🚀 Играть',
    language: '🌐 Язык',
    tip: 'Совет: в меню игры (Настройки) можно добавить игру на главный экран телефона и сменить язык.',
    thanks: '⭐ Спасибо! Полная игра открыта для вашего аккаунта Telegram на всех устройствах. Хорошей поездки!',
    owned: '⭐ Полная игра у вас открыта: для вашего аккаунта Telegram на всех устройствах.',
    sky: '🔭 Ещё наш проект: AstroPoint — планетарий. Наведите телефон на небо и найдите Луну, Марс и звёзды: @AstroPointSkyBot',
    support:
      'Поддержка по оплате: опишите проблему ответом на это сообщение и укажите дату платежа. ' +
      'Звёзды за полную игру возвращаются по запросу в течение 14 дней после покупки.',
    terms:
      'Условия: 2 минуты игры бесплатно. Разовая оплата звёздами Telegram открывает полную игру для вашего аккаунта Telegram. ' +
      'Покупка — цифровой товар, возврат по запросу через /paysupport.',
    cmdStart: 'Запустить игру',
    cmdLang: 'Выбрать язык',
    cmdSupport: 'Поддержка по оплате',
    cmdTerms: 'Условия покупки',
  },
  uk: {
    play: '🚀 Грати',
    language: '🌐 Мова',
    tip: 'Порада: у меню гри (Налаштування) можна додати гру на головний екран телефона і змінити мову.',
    thanks: '⭐ Дякуємо! Повну гру відкрито для вашого акаунта Telegram на всіх пристроях. Гарної поїздки!',
    owned: '⭐ Повна гра у вас відкрита: для вашого акаунта Telegram на всіх пристроях.',
    sky: '🔭 Ще наш проєкт: AstroPoint — планетарій. Наведіть телефон на небо й знайдіть Місяць, Марс і зорі: @AstroPointSkyBot',
    support:
      'Підтримка з оплати: опишіть проблему у відповідь на це повідомлення і вкажіть дату платежу. ' +
      'Зірки за повну гру повертаються на запит протягом 14 днів після покупки.',
    terms:
      'Умови: 2 хвилини гри безкоштовно. Разова оплата зірками Telegram відкриває повну гру для вашого акаунта Telegram. ' +
      'Покупка — цифровий товар, повернення на запит через /paysupport.',
    cmdStart: 'Запустити гру',
    cmdLang: 'Обрати мову',
    cmdSupport: 'Підтримка з оплати',
    cmdTerms: 'Умови покупки',
  },
  de: {
    play: '🚀 Spielen',
    language: '🌐 Sprache',
    tip: 'Tipp: Im Spielmenü (Einstellungen) kannst du das Spiel zum Startbildschirm hinzufügen und die Sprache wechseln.',
    thanks: '⭐ Danke! Das volle Spiel ist für dein Telegram-Konto auf allen Geräten freigeschaltet. Gute Fahrt!',
    owned: '⭐ Das volle Spiel gehört dir: freigeschaltet für dein Telegram-Konto auf allen Geräten.',
    sky: '🔭 Auch von uns: AstroPoint, ein Planetarium. Richte dein Handy auf den Himmel und finde Mond, Mars und Sterne: @AstroPointSkyBot',
    support:
      'Zahlungssupport: Beschreibe das Problem als Antwort auf diese Nachricht und nenne das Datum der Zahlung. ' +
      'Sterne für das volle Spiel werden auf Anfrage innerhalb von 14 Tagen nach dem Kauf erstattet.',
    terms:
      'Bedingungen: 2 Minuten Spielzeit sind kostenlos. Eine einmalige Zahlung mit Telegram-Sternen schaltet das volle Spiel für dein Telegram-Konto frei. ' +
      'Der Kauf ist ein digitales Gut; Erstattung auf Anfrage über /paysupport.',
    cmdStart: 'Spiel starten',
    cmdLang: 'Sprache wählen',
    cmdSupport: 'Zahlungssupport',
    cmdTerms: 'Kaufbedingungen',
  },
  ar: {
    play: '🚀 العب',
    language: '🌐 اللغة',
    tip: 'نصيحة: من قائمة اللعبة (الإعدادات) يمكنك إضافة اللعبة إلى الشاشة الرئيسية وتغيير اللغة.',
    thanks: '⭐ شكرًا! تم فتح اللعبة الكاملة لحسابك في تيليجرام على جميع الأجهزة. رحلة موفقة!',
    owned: '⭐ اللعبة الكاملة لك: مفتوحة لحسابك في تيليجرام على جميع الأجهزة.',
    sky: '🔭 من مشاريعنا أيضًا: AstroPoint، قبة سماوية. وجّه هاتفك نحو السماء وجد القمر والمريخ والنجوم: @AstroPointSkyBot',
    support:
      'دعم الدفع: صف المشكلة في رد على هذه الرسالة واذكر تاريخ الدفع. ' + 'تُسترد نجوم اللعبة الكاملة عند الطلب خلال 14 يومًا من الشراء.',
    terms:
      'الشروط: دقيقتان من اللعب مجانًا. دفعة واحدة بنجوم تيليجرام تفتح اللعبة الكاملة لحسابك في تيليجرام. ' +
      'الشراء منتج رقمي؛ الاسترداد عند الطلب عبر /paysupport.',
    cmdStart: 'ابدأ اللعبة',
    cmdLang: 'اختيار اللغة',
    cmdSupport: 'دعم الدفع',
    cmdTerms: 'شروط الشراء',
  },
  zh: {
    play: '🚀 开始游戏',
    language: '🌐 语言',
    tip: '提示：在游戏菜单（设置）中可以把游戏添加到手机主屏幕并切换语言。',
    thanks: '⭐ 谢谢！完整游戏已为你的 Telegram 账号在所有设备上解锁。祝你一路顺风！',
    owned: '⭐ 完整游戏已归你所有：已为你的 Telegram 账号在所有设备上解锁。',
    sky: '🔭 我们的另一个项目：天文馆 AstroPoint。把手机对准天空，找到月球、火星和星星：@AstroPointSkyBot',
    support: '支付支持：请回复此消息描述问题并注明付款日期。完整游戏的星星可在购买后 14 天内申请退款。',
    terms: '条款：前 2 分钟免费。使用 Telegram 星星一次性付款即可为你的 Telegram 账号解锁完整游戏。购买为数字商品；可通过 /paysupport 申请退款。',
    cmdStart: '开始游戏',
    cmdLang: '选择语言',
    cmdSupport: '支付支持',
    cmdTerms: '购买条款',
  },
};

export const INVOICE = {
  en: { title: 'Regolith Rover: full game', description: 'Unlimited play on the Moon, Mars, Venus and Titan: all landing sites, rovers and missions. One-time purchase.' },
  ru: { title: 'Regolith Rover: полная игра', description: 'Игра без ограничений на Луне, Марсе, Венере и Титане: все места посадки, планетоходы и миссии. Разовая покупка.' },
  uk: { title: 'Regolith Rover: повна гра', description: 'Гра без обмежень на Місяці, Марсі, Венері та Титані: усі місця посадки, планетоходи й місії. Разова покупка.' },
  de: { title: 'Regolith Rover: Vollversion', description: 'Unbegrenzt spielen auf Mond, Mars, Venus und Titan: alle Landestellen, Rover und Missionen. Einmaliger Kauf.' },
  ar: { title: 'Regolith Rover: اللعبة الكاملة', description: 'لعب بلا حدود على القمر والمريخ والزهرة وتيتان: كل مواقع الهبوط والمركبات والمهام. شراء لمرة واحدة.' },
  zh: { title: 'Regolith Rover：完整版', description: '在月球、火星、金星和土卫六上无限畅玩：所有着陆点、巡视器和任务。一次性购买。' },
};
