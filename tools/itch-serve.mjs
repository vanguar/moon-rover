// Serves dist-itch the way itch.io does: the page on one origin, the game in an iframe on
// another one, in a nested folder. Local addresses only.
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.mp3': 'audio/mpeg' };
export const FOLDER = '/html/123456/';
const ALLOW = 'autoplay; fullscreen *; geolocation; microphone; camera; midi; monetization; xr-spatial-tracking; gamepad; gyroscope; accelerometer; xr; web-share';

/** Starts both servers; log gets every request of the game that failed. */
export async function serve(root = 'dist-itch', gamePort = 0, hostPort = 0) {
  const log = [];
  const game = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const rel = path.startsWith(FOLDER) ? path.slice(FOLDER.length) || 'index.html' : null;
    const file = rel === null ? null : join(root, normalize(rel));
    if (!file || rel.includes('..') || !existsSync(file) || !statSync(file).isFile()) {
      log.push(`404 ${path}`);
      res.writeHead(404).end();
      return;
    }
    const size = statSync(file).size;
    const head = { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'cache-control': 'max-age=3600', 'accept-ranges': 'bytes' };
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
    if (range) {
      const a = Number(range[1]), b = range[2] ? Number(range[2]) : size - 1;
      res.writeHead(206, { ...head, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
      createReadStream(file, { start: a, end: b }).pipe(res);
      return;
    }
    res.writeHead(200, { ...head, 'content-length': size });
    createReadStream(file).pipe(res);
  });
  await new Promise((r) => game.listen(gamePort, '127.0.0.1', r));
  const src = `http://127.0.0.1:${game.address().port}${FOLDER}index.html`;
  const page = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!doctype html><meta charset="utf-8"><title>itch test page</title><body style="margin:0;background:#222;color:#bbb;font:14px system-ui"><iframe id="game" src="${src}" allow="${ALLOW}" allowfullscreen style="display:block;border:0;aspect-ratio:16/9;width:min(100vw,1280px,calc((100vh - 40px)*16/9))"></iframe><p style="margin:10px">Outside the game: click here to take the keyboard away from it.</p></body>`);
  });
  await new Promise((r) => page.listen(hostPort, 'localhost', r));
  return { host: `http://localhost:${page.address().port}/`, src, log, close: () => { for (const s of [game, page]) { s.closeAllConnections(); s.close(); } } };
}

// By hand: node tools/itch-serve.mjs, then open http://localhost:5190/
if (process.argv[1]?.endsWith('itch-serve.mjs')) console.log((await serve('dist-itch', 5191, 5190)).host);
