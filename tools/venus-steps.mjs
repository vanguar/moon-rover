// How far apart the Venus footsteps are (slab, soil, sand), as heard 4.6 m away: node tools/venus-steps.mjs [wav folder]
import { mkdirSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';
const r = await build({ entryPoints: ['src/venus/sound.ts'], bundle: true, format: 'esm', write: false });
const { STEPS } = await import(`data:text/javascript;base64,${Buffer.from(r.outputFiles[0].text).toString('base64')}`);
const RATE = STEPS.RATE, out = process.argv[2], all = [];
const lowpass = (d, f) => { // as the BiquadFilterNode of the game, Q 0.6 dB
  const w = (2 * Math.PI * f) / RATE, al = Math.sin(w) / (2 * 10 ** (0.6 / 20)), c = Math.cos(w), a0 = 1 + al;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  return d.map((x) => { const y = (((1 - c) / 2) * (x + 2 * x1 + x2) + 2 * c * y1 - (1 - al) * y2) / a0; x2 = x1; x1 = x; y2 = y1; y1 = y; return y; });
};
for (const k of ['slab', 'soil', 'sand'])
  for (let s = 1; s <= 6; s++) {
    const d = lowpass(STEPS[k](s), 1250 / 1.41), e = d.reduce((a, v) => a + v * v, 0);
    let q = 0, t10 = 0, t90 = 0;
    d.forEach((v, i) => { q += v * v; if (q < 0.1 * e) t10 = i; if (q < 0.9 * e) t90 = i; });
    const share = [0, 0, 0], N = 1024;
    let cen = 0, sum = 0;
    for (let f = 1; f < N / 4; f++) { let re = 0, im = 0, p = 0; for (let o = 0; o + N <= d.length; o += N) { re = im = 0; for (let i = 0; i < N; i++) { const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N), a = (2 * Math.PI * f * i) / N; re += w * d[o + i] * Math.cos(a); im += w * d[o + i] * Math.sin(a); } p += re * re + im * im; }
      const hz = (f * RATE) / N; share[hz < 160 ? 0 : hz < 450 ? 1 : 2] += p; cen += hz * p; sum += p; }
    if (s === 1) console.log(k.padEnd(5), `10% of the energy by ${((t10 / RATE) * 1000).toFixed(0)} ms, 90% by ${((t90 / RATE) * 1000).toFixed(0)} ms, centre ${(cen / sum).toFixed(0)} Hz, <160 Hz ${((100 * share[0]) / sum).toFixed(0)}%, 160-450 ${((100 * share[1]) / sum).toFixed(0)}%, above ${((100 * share[2]) / sum).toFixed(0)}%, rms ${Math.sqrt(e / d.length).toFixed(3)}`);
    all.push(...d, ...new Float32Array(RATE * 0.35));
  }
if (out) {
  mkdirSync(out, { recursive: true });
  const b = Buffer.alloc(44 + all.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + all.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(RATE, 24); b.writeUInt32LE(RATE * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(all.length * 2, 40);
  all.forEach((v, i) => b.writeInt16LE(Math.max(-1, Math.min(1, v * 0.8)) * 32767, 44 + i * 2));
  writeFileSync(`${out}/steps.wav`, b);
}
