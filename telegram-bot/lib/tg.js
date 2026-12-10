// Shared helpers of the Telegram bot backend (Web-standard, no dependencies:
// runs on Cloudflare Workers with nodejs_compat and on Vercel Functions).
import { Buffer } from 'node:buffer';
import { createHmac, timingSafeEqual } from 'node:crypto';

/** Settings of the current request: Workers pass them as `env`, Vercel in process.env. */
let ENV = {};
export function useEnv(env) {
  ENV = env ?? globalThis.process?.env ?? {};
}
export const token = () => ENV.BOT_TOKEN ?? '';
export const webAppUrl = () => ENV.WEBAPP_URL || 'https://vanguar.github.io/moon-rover/';
/** Price of the full game in Telegram Stars (XTR), a one-time purchase. */
export const price = () => Number(ENV.PRICE_STARS) || 150;
/** Invoice payload of the one-time unlock: payments are recognised by it. */
export const PAYLOAD = 'unlock-v1';

export async function api(method, params = {}) {
  const r = await fetch(`https://api.telegram.org/bot${token()}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(params),
  });
  const j = await r.json();
  if (!j.ok) throw new Error(`${method}: ${j.description}`);
  return j.result;
}

/** Secret Telegram sends with every webhook call (derived from the token: nothing more to configure). */
export function webhookSecret() {
  return createHmac('sha256', 'webhook').update(token()).digest('hex').slice(0, 48);
}

/**
 * Mini App launch data (Telegram.WebApp.initData) checked against the bot token:
 * https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 * Returns the user, or null when the data is forged or older than maxAge seconds.
 */
export function verifyInitData(raw, maxAge = 7 * 86400) {
  if (!token() || typeof raw !== 'string' || !raw) return null;
  const p = new URLSearchParams(raw);
  const hash = p.get('hash');
  if (!hash) return null;
  p.delete('hash');
  const dcs = [...p.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(token()).digest();
  const mine = createHmac('sha256', secret).update(dcs).digest();
  const theirs = Buffer.from(hash, 'hex');
  if (theirs.length !== mine.length || !timingSafeEqual(mine, theirs)) return null;
  if (Date.now() / 1000 - Number(p.get('auth_date') ?? 0) > maxAge) return null;
  try {
    return JSON.parse(p.get('user') ?? 'null');
  } catch {
    return null;
  }
}

/**
 * Buyers, from the bot's own Stars transactions: unlock payments minus refunds, by user id.
 * Pages of 100 (one Bot API call each), so this grows with sales: used only to fill the
 * store once, or when there is no store (Vercel).
 */
async function buyersFromTransactions() {
  const balance = new Map();
  const add = (id, d) => balance.set(id, (balance.get(id) ?? 0) + d);
  for (let offset = 0; offset < 20000; offset += 100) {
    const { transactions } = await api('getStarTransactions', { offset, limit: 100 });
    for (const tx of transactions) {
      if (tx.source?.type === 'user' && tx.source.invoice_payload === PAYLOAD && tx.source.user?.id) add(tx.source.user.id, 1);
      else if (tx.receiver?.type === 'user' && tx.receiver.user?.id) add(tx.receiver.user.id, -1);
    }
    if (transactions.length < 100) break;
  }
  return [...balance].filter(([, n]) => n > 0).map(([id]) => id);
}

/**
 * Purchases kept per user in Workers KV (binding PAID): "u:<id>" = "1", written by the
 * webhook on payment and removed on refund, so a status check is one read whatever the sales.
 * "synced" marks that the buyers from before the store were copied into it.
 */
const store = () => ENV.PAID ?? null;
/** Stores known to be filled (per worker instance: saves a read on every check). */
const synced = new WeakSet();

async function syncStore(kv) {
  if (synced.has(kv)) return;
  if ((await kv.get('synced')) !== '1') {
    for (const id of await buyersFromTransactions()) await kv.put(`u:${id}`, '1');
    await kv.put('synced', '1');
  }
  synced.add(kv);
}

/** A payment or refund of the unlock, from the webhook. */
export async function setPaid(userId, paid) {
  const kv = store();
  if (!kv || !userId) return;
  if (paid) await kv.put(`u:${userId}`, '1');
  else await kv.delete(`u:${userId}`);
}

/** Has this user bought the game? */
export async function hasPaid(userId) {
  const kv = store();
  if (!kv) return (await buyersFromTransactions()).includes(userId);
  await syncStore(kv);
  return (await kv.get(`u:${userId}`)) === '1';
}
