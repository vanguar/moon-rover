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
 * Has this user bought the game? Read from the bot's own Stars transactions (no database):
 * unlock payments from the user minus refunds to them.
 */
export async function hasPaid(userId) {
  let balance = 0;
  for (let offset = 0; offset < 20000; offset += 100) {
    const { transactions } = await api('getStarTransactions', { offset, limit: 100 });
    for (const tx of transactions) {
      if (tx.source?.type === 'user' && tx.source.user?.id === userId && tx.source.invoice_payload === PAYLOAD) balance++;
      else if (tx.receiver?.type === 'user' && tx.receiver.user?.id === userId) balance--;
    }
    if (transactions.length < 100) break;
  }
  return balance > 0;
}

export const isRu = (code) => /^(ru|uk|be|kk)/.test(code ?? '');
