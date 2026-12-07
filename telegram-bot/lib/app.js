// Routes of the bot backend as one Web-standard handler: handle(Request, env) -> Response.
//   POST /api/status   {initData}       -> {paid, price}   has this user bought the game?
//   POST /api/invoice  {initData, lang} -> {url, price}    Stars invoice (WebApp.openInvoice)
//   POST /api/webhook  Telegram updates: checkout confirmation, chat commands
//   GET  /api/setup?key=<BOT_TOKEN>     one-time bot setup (webhook, commands, menu button, texts)
import { DESCRIPTION, INVOICE, NAME, SHORT, T } from './texts.js';
import { api, hasPaid, isRu, PAYLOAD, price, token, useEnv, verifyInitData, webAppUrl, webhookSecret } from './tg.js';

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
  const txt = INVOICE[isRu(lang) ? 'ru' : 'en'];
  const url = await api('createInvoiceLink', {
    title: txt.title,
    description: txt.description,
    payload: PAYLOAD,
    currency: 'XTR',
    prices: [{ label: txt.title, amount: price() }],
  });
  return { url, price: price() };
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
    const m = u.message;
    if (m) {
      const t = T[isRu(m.from?.language_code) ? 'ru' : 'en'];
      const play = { reply_markup: { inline_keyboard: [[{ text: t.play, web_app: { url: webAppUrl() } }]] } };
      const send = (text, extra = {}) => api('sendMessage', { chat_id: m.chat.id, text, parse_mode: 'HTML', ...extra });
      const cmd = (m.text ?? '').split(/[\s@]/)[0];
      if (m.successful_payment) await send(t.thanks, play);
      else if (cmd === '/paysupport') await send(t.support);
      else if (cmd === '/terms') await send(t.terms);
      else if (m.chat.type === 'private') await send(t.welcome, play);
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
    allowed_updates: ['message', 'pre_checkout_query'],
    drop_pending_updates: true,
  });
  for (const lang of ['en', 'ru']) {
    const lc = lang === 'en' ? {} : { language_code: lang };
    const t = T[lang];
    await step(`commands_${lang}`, 'setMyCommands', {
      commands: [
        { command: 'start', description: t.cmdStart },
        { command: 'paysupport', description: t.cmdSupport },
        { command: 'terms', description: t.cmdTerms },
      ],
      ...lc,
    });
    await step(`name_${lang}`, 'setMyName', { name: NAME, ...lc });
    await step(`description_${lang}`, 'setMyDescription', { description: DESCRIPTION[lang], ...lc });
    await step(`short_${lang}`, 'setMyShortDescription', { short_description: SHORT[lang], ...lc });
  }
  await step('menu_button', 'setChatMenuButton', { menu_button: { type: 'web_app', text: T.en.menu, web_app: { url: webAppUrl() } } });
  return json(out);
}
