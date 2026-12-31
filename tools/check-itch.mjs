// Checks a built folder against itch.io's limits for HTML5 games (after unpacking) and for
// addresses that only work on our own site:  node tools/check-itch.mjs dist-itch
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const MAX_FILES = 1000;
const MAX_TOTAL = 500e6;
const MAX_FILE = 200e6;
const MAX_PATH = 240;

const root = process.argv[2] ?? 'dist-itch';
const files = [];
const walk = (dir) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else files.push({ path: relative(root, p).split(sep).join('/'), size: statSync(p).size });
  }
};
walk(root);

const errors = [];
const total = files.reduce((s, f) => s + f.size, 0);
const longest = files.reduce((a, f) => (f.path.length > a.length ? f.path : a), '');
const biggest = files.reduce((a, f) => (f.size > a.size ? f : a), { path: '', size: 0 });
for (const p of ['index.html', 'venus.html', 'titan.html']) if (!files.some((f) => f.path === p)) errors.push(`no ${p} at the root`);
if (files.length > MAX_FILES) errors.push(`${files.length} files, the limit is ${MAX_FILES}`);
if (total > MAX_TOTAL) errors.push(`${total} bytes in all, the limit is ${MAX_TOTAL}`);
for (const f of files) {
  if (f.size > MAX_FILE) errors.push(`${f.path}: ${f.size} bytes, the limit is ${MAX_FILE}`);
  if (f.path.length > MAX_PATH) errors.push(`path longer than ${MAX_PATH}: ${f.path}`);
}

// Two names that differ only in case are one file on some systems.
const seen = new Map();
for (const f of files) {
  const k = f.path.toLowerCase();
  if (seen.has(k)) errors.push(`names differ only in case: ${seen.get(k)}, ${f.path}`);
  seen.set(k, f.path);
}

// The itch build: relative addresses only, no service worker, no Telegram, no payment backend.
if (files.some((f) => f.path === 'sw.js' || f.path.endsWith('.webmanifest'))) errors.push('PWA files in the itch build');
for (const f of files.filter((x) => /^((?:index|venus|titan)\.html|assets\/.*\.(js|css))$/.test(x.path))) {
  const s = readFileSync(join(root, f.path), 'utf8');
  if (/\b(?:src|href)="\/(?!\/)/.test(s)) errors.push(`${f.path}: absolute address in the HTML`);
  for (const bad of ['/moon-rover/', 'telegram-web-app.js', 'workers.dev', 'serviceWorker.register']) if (s.includes(bad)) errors.push(`${f.path}: contains ${bad}`);
}

const mb = (n) => `${(n / 1e6).toFixed(1)} MB`;
console.log(`${root}: ${files.length} files (max ${MAX_FILES}), ${mb(total)} (max ${mb(MAX_TOTAL)}), biggest ${biggest.path} ${mb(biggest.size)} (max ${mb(MAX_FILE)}), longest path ${longest.length} (max ${MAX_PATH})`);
if (errors.length) {
  console.error(errors.map((e) => `FAIL ${e}`).join('\n'));
  process.exit(1);
}
console.log('itch.io limits: ok');
