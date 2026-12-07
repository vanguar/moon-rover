// Cloudflare Worker entry: all routes of lib/app.js (/api/status, /api/invoice, /api/webhook, /api/setup).
import { handle } from './lib/app.js';

export default { fetch: (request, env) => handle(request, env) };
