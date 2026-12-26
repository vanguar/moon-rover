# Telegram Mini App «Regolith Rover»

Игра открывается в Telegram как Mini App того же сайта (`https://vanguar.github.io/moon-rover/`).
Обычный сайт не меняется: скрипт Telegram грузится только когда страница открыта из Telegram.

## Что работает в Telegram

- **Название:** Regolith Rover (реголит — грунт и Луны, и Марса). Бот: например `@RegolithRoverBot`.
- **Полный экран** (Bot API 8.0), цвета шапки, запрет «смахнуть вниз = закрыть» во время руления,
  поворот экрана фиксируется в альбомной ориентации при старте поездки. Интерфейс игры отодвинут
  из-под кнопок Telegram (`body.tg` в `src/style.css`).
- **Подсказка при первой загрузке** (пока нет service worker): «скачиваются данные рельефа, дождитесь».
- **Язык** — выбранный в боте (`?lang=`), иначе по языку пользователя Telegram (ru, uk, en, de, ar, zh), пока игрок не выбрал свой
  в «Настройках» (выбор сохраняется).
- **«На главный экран»** — кнопка на титульном экране и в «Настройках» (`WebApp.addToHomeScreen`),
  скрывается, когда ярлык уже добавлен или клиент Telegram это не умеет.
- **Пробный период:** 2 минуты *езды* (меню, пауза, брифинг, фильм посадки, свёрнутое приложение
  не считаются). Время хранится в `localStorage` и в Telegram CloudStorage (по аккаунту — переустановка
  не сбрасывает). Потом игра останавливается и показывается окно «Открыть за N ⭐».
- **Оплата звёздами** — разовая покупка (`XTR`, invoice payload `unlock-v1`), цена приходит с сервера.
  После оплаты игра сразу продолжается; покупка действует для аккаунта на всех устройствах
  (покупки хранятся в Cloudflare KV `PAID`, ключ `u:<id пользователя>`: webhook записывает покупку при оплате
  и удаляет при возврате звёзд, проверка — одно чтение при любом числе продаж; покупателей до появления KV
  сервер один раз переносит из транзакций звёзд бота и ставит ключ `synced`. Без KV, например на Vercel,
  проверка идёт по транзакциям, как раньше, и медленнеет с ростом продаж).
- **Бот:** `/start` (и `/language`) — сначала выбор языка (6 кнопок), затем в том же сообщении полное описание на этом языке, предупреждение о долгой первой загрузке и «Играть» (игра открывается с `?lang=`, язык применяется один раз на выбор — смена в «Настройках» сохраняется); кнопка меню «Play», `/paysupport` и `/terms`
  (обязательны для приёма звёзд), благодарность после оплаты. Описание и короткое описание бота
  на 6 языках игры (`telegram-bot/lib/texts.js`); профиль бота: короткое описание, предупреждение о загрузке, «запустите бота и выберите язык».

Пока у сборки не задан адрес бэкенда (`TG_API`), окна оплаты нет — игра в Telegram бесплатна.

- **Ссылка на место посадки:** `t.me/RegolithRoverBot/play?startapp=<место>` (`apollo15`, `apollo17`, `jezero`,
  `gale`, `pavonis`) открывает игру сразу там: `start_param` данных запуска, один раз за запуск
  (`launchSite` в `src/telegram.ts`), так что дальнейший выбор игрока не перебивается. Так ведут ссылки
  «Проехать здесь» с 3D-глобусов Луны и Марса в AstroPoint.
- **Перекрёстная реклама AstroPoint** (наш планетарий, в Telegram платный: 7 дней бесплатно, затем разово 150 ⭐; бот @AstroPointSkyBot, сайт
  `vanguar.github.io/sky_app/`): строка над подписью автора в меню (`#sky-promo`, в Telegram открывает бота),
  одна строка в приветствии бота и в благодарности за покупку (`T[lang].sky` в `telegram-bot/lib/texts.js`).
  Обратная сторона описана в `sky_app/docs/TELEGRAM.md`.

## Устройство

| Файл | Что |
|---|---|
| `src/telegram.ts` | распознавание запуска из Telegram, загрузка `telegram-web-app.js`, полный экран, `Trial` (таймер, CloudStorage, покупка) |
| `src/i18nTelegram.ts` | тексты окна оплаты и кнопки на 6 языках |
| `src/main.ts` | окно оплаты (`#paywall`), блокировка «Поехали/Продолжить/Смотреть посадку» после пробного периода |
| `telegram-bot/lib/app.js` | бэкенд: `/api/status`, `/api/invoice`, `/api/webhook`, `/api/setup` |
| `telegram-bot/worker.js`, `wrangler.toml` | запуск на Cloudflare Workers (рекомендуется) |
| `telegram-bot/api/*.js` | тот же бэкенд как функции Vercel (запасной вариант) |
| `tools/telegram.mjs` | проверка в браузере с поддельным Telegram и бэкендом (`npm run test:tg`) |
| `telegram-bot/test/app.test.js` | тесты бэкенда (`npm --prefix telegram-bot test`) |
| `docs/telegram/cover-640x360.png` | обложка для BotFather (`/newapp`) |

Хостинг бэкенда: **Cloudflare Workers** — бесплатно (100 000 запросов в день) и коммерческое
использование разрешено. Бесплатный тариф Vercel (Hobby) по условиям — только некоммерческий,
а приём оплаты — уже коммерция.

## Что сделать владельцу (один раз)

1. **Бот.** В Telegram открыть `@BotFather` → `/newbot` → имя `Regolith Rover` → username,
   например `RegolithRoverBot` (должен оканчиваться на `bot`). Скопировать **токен**.
   Аватар: `/setuserpic` → `public/icons/icon-512.png`.
2. **Cloudflare.** Зарегистрироваться на <https://dash.cloudflare.com/sign-up> (бесплатно). Затем в терминале
   Claude Code (префикс `!` выполняет команду в сессии):
   ```
   ! cd telegram-bot; npx wrangler login
   ! cd telegram-bot; npx wrangler deploy
   ! cd telegram-bot; npx wrangler secret put BOT_TOKEN
   ```
   `deploy` печатает адрес вида `https://regolith-rover-bot.<ваш-поддомен>.workers.dev`;
   на `secret put` вставить токен бота.
3. **Настройка бота** — открыть в браузере
   `https://regolith-rover-bot.<поддомен>.workers.dev/api/setup?key=<ТОКЕН>`.
   В ответе все пункты должны быть `true` (вебхук, команды, имя, описания, кнопка меню).
4. **Адрес бэкенда для игры:**
   ```
   ! gh variable set TG_API --body "https://regolith-rover-bot.<поддомен>.workers.dev"
   ! gh workflow run deploy.yml
   ```
5. **Mini App в BotFather:** `/mybots` → бот → *Bot Settings* → *Configure Mini App* → *Enable Mini App* →
   URL `https://vanguar.github.io/moon-rover/` (кнопка «Открыть» в профиле бота, каталог приложений).
   Прямая ссылка: `/newapp` → бот → название `Regolith Rover`, описание, обложка
   `docs/telegram/cover-640x360.png`, (GIF — пропустить `/empty`), URL тот же, короткое имя `play` →
   ссылка `https://t.me/RegolithRoverBot/play`.
6. **Проверка оплаты:** временно поставить цену 1 ⭐ (`PRICE_STARS = "1"` в `telegram-bot/wrangler.toml`,
   `npx wrangler deploy`), проиграть 2 минуты, купить, вернуть 150 и снова `deploy`.

Цена меняется только на сервере (`PRICE_STARS`) — пересобирать игру не нужно.
Вывод звёзд: <https://fragment.com> (через 21 день после покупки, от 1000 ⭐).
