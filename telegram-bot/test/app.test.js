// Tests of the bot backend with the Telegram Bot API mocked: node --test
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { beforeEach, test } from 'node:test';
import { handle } from '../lib/app.js';
import { DESCRIPTION, INVOICE, LANGS, langOf, LOADING, PROFILE, SHORT, T } from '../lib/texts.js';
import { useEnv, webhookSecret } from '../lib/tg.js';

const ENV = { BOT_TOKEN: '123456:TEST-token', PRICE_STARS: '150', WEBAPP_URL: 'https://example.org/game/' };
const BASE = 'https://bot.example.workers.dev/api';

/** Launch data signed like Telegram does. */
function initData(user = { id: 42, language_code: 'ru' }, authDate = Math.floor(Date.now() / 1000), token = ENV.BOT_TOKEN) {
  const p = new URLSearchParams({ auth_date: String(authDate), query_id: 'AAE', user: JSON.stringify(user), signature: 'sig' });
  const dcs = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(token).digest();
  p.set('hash', createHmac('sha256', secret).update(dcs).digest('hex'));
  return p.toString();
}

let calls;
let transactions;
beforeEach(() => {
  calls = [];
  transactions = [];
  globalThis.fetch = async (url, init) => {
    const method = String(url).split('/').pop();
    const params = JSON.parse(init.body);
    calls.push({ method, params });
    const result = method === 'getStarTransactions' ? { transactions: transactions.slice(params.offset, params.offset + params.limit) } : method === 'createInvoiceLink' ? 'https://t.me/$invoice' : true;
    return new Response(JSON.stringify({ ok: true, result }));
  };
});

const post = (route, body, headers = {}) => handle(new Request(`${BASE}/${route}`, { method: 'POST', headers: { 'content-type': 'text/plain', ...headers }, body: JSON.stringify(body) }), ENV);
const payment = (id, payload = 'unlock-v1') => ({ id: `p${id}`, amount: 150, source: { type: 'user', user: { id }, invoice_payload: payload } });
const refund = (id) => ({ id: `r${id}`, amount: 150, receiver: { type: 'user', user: { id } } });

test('status: forged, expired or foreign-bot launch data is refused', async () => {
  for (const d of [initData().replace('query_id=AAE', 'query_id=AAF'), initData(undefined, 1_000_000), initData(undefined, undefined, '999:other'), '', undefined]) {
    const r = await post('status', { initData: d });
    assert.equal(r.status, 401);
  }
  assert.equal(calls.length, 0);
});

test('status: not paid, paid, refunded, other payloads and pages of 100', async () => {
  let r = await post('status', { initData: initData() });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { paid: false, price: 150 });
  assert.equal(r.headers.get('access-control-allow-origin'), '*');

  transactions = [payment(7), payment(42, 'other')];
  assert.equal((await (await post('status', { initData: initData() })).json()).paid, false);

  // The buyer's payment on the second page.
  transactions = [...Array.from({ length: 100 }, (_, i) => payment(1000 + i)), payment(42)];
  assert.equal((await (await post('status', { initData: initData() })).json()).paid, true);
  assert.deepEqual(calls.filter((c) => c.method === 'getStarTransactions').slice(-2).map((c) => c.params.offset), [0, 100]);

  transactions = [refund(42), payment(42)];
  assert.equal((await (await post('status', { initData: initData() })).json()).paid, false);
});

/** Workers KV stand-in (get/put/delete), counting its calls. */
function fakeKv() {
  const data = new Map();
  const kv = { data, ops: [], get: async (k) => (kv.ops.push(['get', k]), data.get(k) ?? null), put: async (k, v) => (kv.ops.push(['put', k]), void data.set(k, v)), delete: async (k) => (kv.ops.push(['delete', k]), void data.delete(k)) };
  return kv;
}

test('store: earlier buyers copied once, then one read per check and no Telegram calls', async () => {
  const kv = fakeKv();
  const env = { ...ENV, PAID: kv };
  const status = async (id) => (await (await handle(new Request(`${BASE}/status`, { method: 'POST', body: JSON.stringify({ initData: initData({ id }) }) }), env)).json()).paid;
  transactions = [...Array.from({ length: 100 }, (_, i) => payment(1000 + i)), payment(42), payment(7), refund(7), payment(8, 'other')];
  assert.equal(await status(42), true);
  assert.equal(kv.data.get('synced'), '1');
  assert.equal(kv.data.get('u:1050'), '1');
  for (const id of [7, 8]) assert.equal(kv.data.has(`u:${id}`), false);
  const scans = calls.filter((c) => c.method === 'getStarTransactions').length;
  kv.ops.length = 0;
  assert.equal(await status(7), false);
  assert.equal(await status(1099), true);
  assert.equal(calls.filter((c) => c.method === 'getStarTransactions').length, scans, 'no more scans');
  assert.deepEqual(kv.ops, [['get', 'u:7'], ['get', 'u:1099']]);
  // A fresh worker instance on a filled store: no scan either.
  calls.length = 0;
  const kv2 = fakeKv();
  kv2.data.set('synced', '1');
  kv2.data.set('u:5', '1');
  assert.equal(await (await (await handle(new Request(`${BASE}/status`, { method: 'POST', body: JSON.stringify({ initData: initData({ id: 5 }) }) }), { ...ENV, PAID: kv2 })).json()).paid, true);
  assert.equal(calls.length, 0);
});

test('store: the webhook records the payment before the thanks, and removes it on refund', async () => {
  const kv = fakeKv();
  kv.data.set('synced', '1');
  const env = { ...ENV, PAID: kv };
  useEnv(env);
  const h = { 'x-telegram-bot-api-secret-token': webhookSecret() };
  const hook = (extra) => handle(new Request(`${BASE}/webhook`, { method: 'POST', headers: h, body: JSON.stringify({ message: { chat: { id: 9, type: 'private' }, from: { id: 9, language_code: 'en' }, ...extra } }) }), env);
  globalThis.fetch = async () => new Response(JSON.stringify({ ok: false, description: 'Forbidden' }));
  assert.equal((await hook({ successful_payment: { currency: 'XTR', total_amount: 150, invoice_payload: 'unlock-v1' } })).status, 200);
  assert.equal(kv.data.get('u:9'), '1', 'kept although the thanks failed');
  await hook({ successful_payment: { currency: 'XTR', total_amount: 150, invoice_payload: 'other' } });
  assert.equal(kv.data.size, 2);
  const n = calls.length;
  await hook({ refunded_payment: { currency: 'XTR', total_amount: 150, invoice_payload: 'unlock-v1' } });
  assert.equal(kv.data.has('u:9'), false);
  assert.equal(calls.length, n, 'refund notice not answered');
  // After choosing a language a buyer is told the game is theirs (the thanks may have been cleared).
  globalThis.fetch = async (url, init) => (calls.push({ method: String(url).split('/').pop(), params: JSON.parse(init.body) }), new Response(JSON.stringify({ ok: true, result: true })));
  kv.data.set('u:9', '1');
  const choose = async (id, lang = 'ru') => {
    await handle(new Request(`${BASE}/webhook`, { method: 'POST', headers: h, body: JSON.stringify({ callback_query: { id: 'c', data: `lang:${lang}`, from: { id }, message: { message_id: 1, chat: { id } } } }) }), env);
    return calls.at(-1).params.text;
  };
  // In its place, not next to it: the offer of the trial would contradict it.
  for (const l of LANGS) {
    const offer = DESCRIPTION[l].split('\n\n').at(-1);
    assert.ok(offer.startsWith('⭐'), `offer last in the ${l} description`);
    const buyer = await choose(9, l);
    assert.ok(buyer.includes(T[l].owned) && !buyer.includes(offer), `buyer ${l}`);
    assert.equal(buyer.match(/⭐/g).length, 1);
    const other = await choose(10, l);
    assert.ok(other.includes(offer) && !other.includes(T[l].owned), `not a buyer ${l}`);
    assert.ok(buyer.length <= 4096);
  }
  // The store unavailable: 500, so Telegram sends the payment again.
  kv.put = async () => {
    throw new Error('KV down');
  };
  assert.equal((await hook({ successful_payment: { currency: 'XTR', total_amount: 150, invoice_payload: 'unlock-v1' } })).status, 500);
});

test('invoice: Stars, the configured price, localized', async () => {
  const r = await post('invoice', { initData: initData(), lang: 'en' });
  assert.deepEqual(await r.json(), { url: 'https://t.me/$invoice', price: 150 });
  const c = calls.find((x) => x.method === 'createInvoiceLink').params;
  assert.equal(c.currency, 'XTR');
  assert.equal(c.payload, 'unlock-v1');
  assert.deepEqual(c.prices, [{ label: INVOICE.en.title, amount: 150 }]);
  assert.equal(c.provider_token, undefined);
  await post('invoice', { initData: initData({ id: 5, language_code: 'uk' }) });
  assert.equal(calls.at(-1).params.title, INVOICE.uk.title);
  await post('invoice', { initData: initData({ id: 5, language_code: 'pt-br' }) });
  assert.equal(calls.at(-1).params.title, INVOICE.en.title);
});

test('Telegram API errors come back as 502 with the price', async () => {
  globalThis.fetch = async () => new Response(JSON.stringify({ ok: false, description: 'Bad Request' }));
  const r = await post('status', { initData: initData() });
  assert.equal(r.status, 502);
  assert.equal((await r.json()).price, 150);
});

test('webhook: secret required; checkout approved only for this product and price', async () => {
  assert.equal((await post('webhook', {})).status, 401);
  assert.equal((await post('webhook', {}, { 'x-telegram-bot-api-secret-token': 'wrong' })).status, 401);
  useEnv(ENV);
  const h = { 'x-telegram-bot-api-secret-token': webhookSecret() };
  const q = { id: 'q1', currency: 'XTR', total_amount: 150, invoice_payload: 'unlock-v1', from: { id: 42 } };
  assert.equal((await post('webhook', { pre_checkout_query: q }, h)).status, 200);
  assert.deepEqual(calls.at(-1), { method: 'answerPreCheckoutQuery', params: { pre_checkout_query_id: 'q1', ok: true } });
  await post('webhook', { pre_checkout_query: { ...q, total_amount: 100 } }, h);
  assert.equal(calls.at(-1).params.ok, false);
  await post('webhook', { pre_checkout_query: { ...q, invoice_payload: 'x' } }, h);
  assert.equal(calls.at(-1).params.ok, false);
});

test('webhook: /start asks the language, then the description and Play in it', async () => {
  useEnv(ENV);
  const h = { 'x-telegram-bot-api-secret-token': webhookSecret() };
  await post('webhook', { message: { chat: { id: 9, type: 'private' }, from: { id: 9, language_code: 'uk' }, text: '/start' } }, h);
  const ask = calls.at(-1);
  assert.equal(ask.method, 'sendMessage');
  const buttons = ask.params.reply_markup.inline_keyboard.flat();
  assert.deepEqual(buttons.map((b) => b.callback_data), ['lang:ru', 'lang:uk', 'lang:en', 'lang:de', 'lang:ar', 'lang:zh']);
  assert.ok(ask.params.reply_markup.inline_keyboard.every((row) => row.length <= 2));
  // Choosing Deutsch: the prompt becomes the German description, Play opens the game in German.
  const cb = (data) => ({ callback_query: { id: 'c1', data, from: { id: 9 }, message: { message_id: 77, chat: { id: 9 } } } });
  await post('webhook', cb('lang:de'), h);
  assert.deepEqual(calls.findLast((c) => c.method === 'answerCallbackQuery'), { method: 'answerCallbackQuery', params: { callback_query_id: 'c1' } });
  const edit = calls.at(-1);
  assert.equal(edit.method, 'editMessageText');
  assert.equal(edit.params.message_id, 77);
  assert.ok(edit.params.text.startsWith(DESCRIPTION.de) && edit.params.text.includes(LOADING.de));
  const [[play], [back]] = edit.params.reply_markup.inline_keyboard;
  assert.equal(play.text, T.de.play);
  assert.equal(play.web_app.url, `${ENV.WEBAPP_URL}?lang=de`);
  assert.equal(back.callback_data, 'langs');
  assert.ok(edit.params.text.length <= 4096);
  // Back to the languages; unknown data only answered.
  await post('webhook', cb('langs'), h);
  assert.deepEqual(calls.at(-1).params.reply_markup, ask.params.reply_markup);
  const n = calls.length;
  await post('webhook', cb('lang:xx'), h);
  assert.equal(calls.length, n + 1);
});

test('webhook: payment thanks, /paysupport, /terms, groups ignored', async () => {
  useEnv(ENV);
  const h = { 'x-telegram-bot-api-secret-token': webhookSecret() };
  const msg = (extra) => ({ message: { chat: { id: 9, type: 'private' }, from: { id: 9, language_code: 'en' }, ...extra } });
  await post('webhook', msg({ successful_payment: { currency: 'XTR', total_amount: 150 } }), h);
  assert.match(calls.at(-1).params.text, /Thank you/);
  assert.match(calls.at(-1).params.text, /@AstroPointSkyBot/);
  assert.equal(calls.at(-1).params.reply_markup.inline_keyboard[0][0].web_app.url, `${ENV.WEBAPP_URL}?lang=en`);
  await post('webhook', msg({ text: '/paysupport' }), h);
  assert.match(calls.at(-1).params.text, /Payment support/);
  await post('webhook', msg({ text: '/terms@RegolithRoverBot', from: { language_code: 'ru' } }), h);
  assert.match(calls.at(-1).params.text, /Условия/);
  const n = calls.length;
  await post('webhook', { message: { chat: { id: -1, type: 'group' }, text: 'hi' } }, h);
  assert.equal(calls.length, n);
});

test('setup: needs the token as key; sets webhook, commands, texts, menu button', async () => {
  const get = (q) => handle(new Request(`${BASE}/setup${q}`), ENV);
  assert.equal((await get('?key=nope')).status, 401);
  assert.equal(calls.length, 0);
  const out = await (await get(`?key=${encodeURIComponent(ENV.BOT_TOKEN)}`)).json();
  assert.ok(Object.values(out).every((v) => v === true), JSON.stringify(out));
  const wh = calls.find((c) => c.method === 'setWebhook').params;
  assert.equal(wh.url, `${BASE}/webhook`);
  assert.equal(wh.secret_token, webhookSecret());
  assert.ok(wh.allowed_updates.includes('callback_query'), 'language buttons need callback queries');
  assert.ok(calls.find((c) => c.method === 'setMyCommands').params.commands.some((x) => x.command === 'language'));
  assert.match(wh.secret_token, /^[A-Za-z0-9_-]{1,256}$/);
  assert.equal(calls.filter((c) => c.method === 'setMyDescription').length, LANGS.length);
  assert.equal(calls.find((c) => c.method === 'setChatMenuButton').params.menu_button.web_app.url, ENV.WEBAPP_URL);
});

test('CORS preflight and unknown routes', async () => {
  const r = await handle(new Request(`${BASE}/status`, { method: 'OPTIONS' }), ENV);
  assert.equal(r.status, 204);
  assert.equal(r.headers.get('access-control-allow-origin'), '*');
  assert.equal((await post('nothing', {})).status, 404);
});

test('texts fit Telegram limits', () => {
  assert.deepEqual(['uk', 'ru', 'be', 'de-AT', 'ar', 'zh-hans', 'fr', undefined].map(langOf), ['uk', 'ru', 'ru', 'de', 'ar', 'zh', 'en', 'en']);
  for (const l of LANGS) {
    assert.deepEqual(Object.keys(T[l]).sort(), Object.keys(T.en).sort(), `chat texts ${l}`);
    assert.ok(PROFILE[l].length <= 512, `profile ${l} ${PROFILE[l].length}`);
    assert.ok(SHORT[l].length <= 120, `short ${l} ${SHORT[l].length}`);
    assert.ok(INVOICE[l].title.length <= 32 && INVOICE[l].description.length <= 255);
  }
});
