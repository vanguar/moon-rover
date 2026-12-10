// Routes of the bot backend as one Web-standard handler: handle(Request, env) -> Response.
//   POST /api/status   {initData}       -> {paid, price}   has this user bought the game?
//   POST /api/invoice  {initData, lang} -> {url, price}    Stars invoice (WebApp.openInvoice)
//   POST /api/webhook  Telegram updates: checkout confirmation, language choice, chat commands
//   GET  /api/setup?key=<BOT_TOKEN>     one-time bot setup (webhook, commands, menu button, texts)
import { CHOOSE, DESCRIPTION, INVOICE, LANG_NAMES, LANGS, langOf, LOADING, NAME, PROFILE, SHORT, T } from './texts.js';
import { api, hasPaid, PAYLOAD, price, setPaid, token, useEnv, verifyInitData, webAppUrl, webhookSecret } from './tg.js';

// CORS: the game's page (GitHub Pages) calls status and invoice; it posts text/plain (no preflight).
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'content-type' };
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...CORS } });

export async function handle(request, env) {
  useEnv(env);
  const url = new URL(request.url);
  const route = url.pathname.replace(/\/+$/, '').split('/').pop();
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (route === 'setup' && request.method === 'GET') return setup(url);
  if (request.method !== 'POST') return json({ error: 'not found' }, 404);
  let body = {};
  try {
    body = JSON.parse(await request.text());
  } catch {
    /* empty or not JSON */
  }
  if (route === 'webhook') return webhook(request, body);
  if (route === 'status' || route === 'invoice') {
    const user = verifyInitData(body.initData);
    if (!user) return json({ error: 'bad initData' }, 401);
    try {
      return route === 'status' ? json({ paid: await hasPaid(user.id), price: price() }) : json(await invoice(body.lang ?? user.language_code));
    } catch (e) {
      return json({ error: String(e?.message ?? e), price: price() }, 502);
    }
  }
  return json({ error: 'not found' }, 404);
}

async function invoice(lang) {
  const txt = INVOICE[langOf(lang)];
  const url = await api('createInvoiceLink', {
    title: txt.title,
    description: txt.description,
    payload: PAYLOAD,
    currency: 'XTR',
    prices: [{ label: txt.title, amount: price() }],
  });
  return { url, price: price() };
}

/** The game in a chosen language (?lang=, applied by src/main.ts). */
function gameUrl(lang) {
  const url = new URL(webAppUrl());
  url.searchParams.set('lang', lang);
  return url.toString();
}

const playButton = (lang) => ({ inline_keyboard: [[{ text: T[lang].play, web_app: { url: gameUrl(lang) } }]] });

/** The language prompt: the game's six languages, two per row. */
function chooser() {
  const buttons = Object.entries(LANG_NAMES).map(([l, name]) => ({ text: name, callback_data: `lang:${l}` }));
  const rows = [];
  for (let i = 0; i < buttons.length; i += 2) rows.push(buttons.slice(i, i + 2));
  return { text: CHOOSE, reply_markup: { inline_keyboard: rows } };
}

/**
 * The full description in the chosen language, the first-load note, Play and a way back to the
 * languages; a buyer is reminded the game is theirs (the thanks may be gone with a cleared chat).
 */
function welcome(lang, paid) {
  const t = T[lang];
  const markup = playButton(lang);
  markup.inline_keyboard.push([{ text: t.language, callback_data: 'langs' }]);
  // A buyer gets "the game is yours" in place of the offer (2 minutes free, then Stars).
  const about = paid ? DESCRIPTION[lang].replace(/\n\n⭐[^\n]*$/, `\n\n${t.owned}`) : DESCRIPTION[lang];
  return { text: `${about}\n\n${LOADING[lang]}\n\n${t.tip}\n\n${t.sky}`, reply_markup: markup };
}

async function webhook(request, u) {
  if (!token() || request.headers.get('x-telegram-bot-api-secret-token') !== webhookSecret()) return new Response(null, { status: 401 });
  try {
    const q = u.pre_checkout_query;
    if (q) {
      // Must be answered within 10 s, or the payment fails.
      const ok = q.invoice_payload === PAYLOAD && q.currency === 'XTR' && q.total_amount === price();
      await api('answerPreCheckoutQuery', ok ? { pre_checkout_query_id: q.id, ok } : { pre_checkout_query_id: q.id, ok, error_message: 'The price has changed, please reopen the game.' });
    }
    // Language buttons: the prompt turns into the description in that language, with Play.
    const cb = u.callback_query;
    if (cb) {
      await api('answerCallbackQuery', { callback_query_id: cb.id });
      const lang = /^lang:(\w+)$/.exec(cb.data ?? '')?.[1];
      const target = cb.message && { chat_id: cb.message.chat.id, message_id: cb.message.message_id };
      if (target && T[lang]) {
        const paid = await hasPaid(cb.from?.id).catch(() => false);
        await api('editMessageText', { ...target, ...welcome(lang, paid) });
      }
      else if (target && cb.data === 'langs') await api('editMessageText', { ...target, ...chooser() });
    }
    const m = u.message;
    if (m) {
      const lang = langOf(m.from?.language_code);
      const t = T[lang];
      const send = (msg) => api('sendMessage', { chat_id: m.chat.id, ...msg });
      const cmd = (m.text ?? '').split(/[\s@]/)[0];
      // Stored before the thanks, so a failed message cannot lose the purchase; a failed
      // write answers 500 and Telegram delivers the update again.
      try {
        if (m.successful_payment?.invoice_payload === PAYLOAD) await setPaid(m.from?.id, true);
        if (m.refunded_payment?.invoice_payload === PAYLOAD) await setPaid(m.from?.id, false);
      } catch (e) {
        console.error(e);
        return new Response(null, { status: 500 });
      }
      if (m.refunded_payment) return new Response(null, { status: 200 });
      if (m.successful_payment) await send({ text: `${t.thanks}\n\n${t.sky}`, reply_markup: playButton(lang) });
      else if (cmd === '/paysupport') await send({ text: t.support });
      else if (cmd === '/terms') await send({ text: t.terms });
      // /start, /language and anything else in a private chat: choose the language first.
      else if (m.chat.type === 'private') await send(chooser());
    }
  } catch (e) {
    console.error(e);
  }
  return new Response(null, { status: 200 });
}

async function setup(url) {
  if (!token()) return json({ error: 'BOT_TOKEN is not set' }, 500);
  if (url.searchParams.get('key') !== token()) return json({ error: 'key must be the bot token' }, 401);
  const out = {};
  const step = async (name, method, params) => {
    try {
      out[name] = await api(method, params);
    } catch (e) {
      out[name] = `ERROR ${e.message}`;
    }
  };
  await step('webhook', 'setWebhook', {
    url: `${url.origin}${url.pathname.replace(/setup\/?$/, 'webhook')}`,
    secret_token: webhookSecret(),
    allowed_updates: ['message', 'pre_checkout_query', 'callback_query'],
    drop_pending_updates: true,
  });
  for (const lang of LANGS) {
    const lc = lang === 'en' ? {} : { language_code: lang };
    const t = T[lang];
    await step(`commands_${lang}`, 'setMyCommands', {
      commands: [
        { command: 'start', description: t.cmdStart },
        { command: 'language', description: t.cmdLang },
        { command: 'paysupport', description: t.cmdSupport },
        { command: 'terms', description: t.cmdTerms },
      ],
      ...lc,
    });
    await step(`name_${lang}`, 'setMyName', { name: NAME, ...lc });
    await step(`description_${lang}`, 'setMyDescription', { description: PROFILE[lang], ...lc });
    await step(`short_${lang}`, 'setMyShortDescription', { short_description: SHORT[lang], ...lc });
  }
  await step('menu_button', 'setChatMenuButton', { menu_button: { type: 'web_app', text: 'Play', web_app: { url: webAppUrl() } } });
  return json(out);
}
