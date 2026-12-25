// Checks the automatic quality (src/perf/FrameController.ts) on simulated devices:
// which level and resolution it settles on, how fast, and that it stays there.
// Usage: npm run test:quality
import { build } from 'vite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const out = mkdtempSync(join(tmpdir(), 'quality-'));
await build({ configFile: false, logLevel: 'error', build: { outDir: out, lib: { entry: 'src/perf/FrameController.ts', formats: ['es'], fileName: () => 'fc.mjs' } } });
const { FrameController } = await import(pathToFileURL(join(out, 'fc.mjs')).href);
rmSync(out, { recursive: true, force: true });

const LEVELS = ['min', 'low', 'medium', 'high'];
// Relative cost of a level: CPU (draw calls), GPU geometry, GPU pixels at full resolution.
const COST = { min: [0.55, 0.15, 0.3], low: [0.65, 0.25, 0.6], medium: [0.8, 0.55, 0.8], high: [1, 1, 1.2] };
const FLOOR = { min: 0.55, low: 0.6, medium: 0.6, high: 0.5 };

/** dev: ms at High - cpu, geometry, pixels; hz: display refresh. */
function drive(dev, start, secs = 90) {
  const c = new FrameController(dev.mobile);
  let level = LEVELS.indexOf(start), t = 0, downs = 0, lastDown = 0, seed = 1;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  let stall = dev.stall ?? 0; // seconds of shader compiling at the start and after a level change
  let headroom = false, sum = 0, n = 0;
  while (t < secs) {
    const [kc, kg, kp] = COST[LEVELS[level]];
    const cpu = dev.cpu * kc, gpu = dev.geo * kg + dev.px * kp * c.scale ** 2;
    let ms = Math.max(cpu, gpu) * (0.95 + 0.1 * rnd());
    if (dev.hitch && rnd() < dev.hitch) ms += 150;
    if (stall > 0 && rnd() < 0.5) {
      ms += 800;
      stall -= 0.8;
    }
    const vs = 1000 / dev.hz;
    const dt = (Math.max(1, Math.ceil(ms / vs - 0.02)) * vs) / 1000;
    t += dt;
    if (t > secs - 20) { sum += dt; n++; }
    const d = c.update(dt, cpu / 1000, { minScale: FLOOR[LEVELS[level]], canStepDown: level > 0 });
    if (d?.levelsDown) {
      level = Math.max(0, level - d.levelsDown);
      downs++;
      lastDown = t;
      c.levelChanged();
      stall = dev.stall ?? 0;
    }
    headroom ||= !!d?.headroom;
  }
  return { level: LEVELS[level], scale: +c.scale.toFixed(2), fps: Math.round(n / sum), downs, lastDown: +lastDown.toFixed(1), headroom };
}

const cases = [
  ['fast phone, 60 Hz', { mobile: true, cpu: 6, geo: 4, px: 5, hz: 60 }, 'high', (r) => r.level === 'high' && r.scale === 1 && r.headroom],
  ['fast phone, 120 Hz', { mobile: true, cpu: 5, geo: 3, px: 3, hz: 120 }, 'high', (r) => r.level === 'high' && r.scale === 1],
  ['fast phone with rare hitches', { mobile: true, cpu: 6, geo: 4, px: 5, hz: 60, hitch: 0.01 }, 'high', (r) => r.level === 'high' && r.downs === 0],
  ['fast phone in power saving (display at 30 Hz)', { mobile: true, cpu: 6, geo: 4, px: 5, hz: 30 }, 'high', (r) => r.level === 'high' && r.scale === 1 && !r.headroom],
  ['fast phone, 6 s of shader compiling', { mobile: true, cpu: 6, geo: 4, px: 5, hz: 60, stall: 6 }, 'high', (r) => r.level === 'high' && r.downs === 0],
  ['one level too high, stalls after the change', { mobile: true, cpu: 6, geo: 35, px: 15, hz: 60, stall: 5 }, 'high', (r) => r.downs === 1 && r.fps >= 29],
  ['1.5 fps: still gets to the bottom', { mobile: true, cpu: 300, geo: 700, px: 600, hz: 60 }, 'high', (r) => r.level === 'min'],
  ['weak GPU, many pixels', { mobile: true, cpu: 8, geo: 10, px: 40, hz: 60 }, 'medium', (r) => r.fps >= 38],
  ['weak GPU, geometry', { mobile: true, cpu: 10, geo: 80, px: 20, hz: 60 }, 'medium', (r) => r.level !== 'medium' && r.fps >= 29 && r.lastDown < 15],
  ['weak CPU', { mobile: true, cpu: 36, geo: 10, px: 8, hz: 60 }, 'medium', (r) => r.level !== 'medium' && r.fps >= 29 && r.scale === 1],
  ['very weak phone (8 fps on Medium)', { mobile: true, cpu: 30, geo: 150, px: 60, hz: 60 }, 'medium', (r) => r.level === 'min' && r.lastDown < 8 && r.fps >= 28],
  ['hopeless: stays at the bottom, no oscillation', { mobile: true, cpu: 200, geo: 300, px: 200, hz: 60 }, 'medium', (r) => r.level === 'min' && r.downs <= 2],
  ['laptop, integrated GPU', { mobile: false, cpu: 6, geo: 10, px: 22, hz: 60 }, 'medium', (r) => r.fps >= 45],
];
let failed = 0;
for (const [name, dev, start, ok] of cases) {
  const r = drive(dev, start);
  const good = ok(r);
  if (!good) failed++;
  console.log(good ? 'ok  ' : 'FAIL', name, JSON.stringify(r));
}
process.exit(failed ? 1 : 0);
