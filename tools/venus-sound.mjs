// Spectrum of the Venus sound while the walker walks: node tools/venus-sound.mjs (dev server: npm run venus; localhost only).
import { chromium } from 'playwright';
const ctx = await chromium.launchPersistentContext('raw_data/venus/profile', { headless: true, channel: 'chrome', viewport: { width: 900, height: 500 },
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', '--disable-extensions', '--disable-background-networking', '--no-first-run'] });
try {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('ERROR', e.message));
  await page.goto('http://localhost:5195/venus.html');
  await page.waitForFunction(() => window.venus?.isReady(), null, { timeout: 60000 });
  for (const keys of [[], ['KeyW'], ['KeyW', 'ShiftLeft']]) {
    await page.keyboard.press('KeyX'); // (sound starts with a key)
    for (const k of keys) await page.keyboard.down(k);
    await page.waitForTimeout(2500);
    console.log((keys.join('+') || 'stand').padEnd(15), await page.evaluate(() => new Promise((res) => {
      const s = window.venus.sound, m = s.meter, f = new Float32Array(m.frequencyBinCount), d = new Float32Array(m.fftSize), hz = m.context.sampleRate / m.fftSize;
      s.gustIn = 1e9; s.wind.gain.cancelScheduledValues(0); s.wind.gain.value = 0.15;
      m.smoothingTimeConstant = 0;
      const e = [0, 0, 0, 0], edge = [200, 600, 1500, 1e9]; let n = 0, rms = 0, peak = 0;
      const t = setInterval(() => {
        m.getFloatFrequencyData(f); m.getFloatTimeDomainData(d);
        f.forEach((v, i) => { if (i && v > -200) e[edge.findIndex((q) => i * hz < q)] += 10 ** (v / 10); });
        for (const v of d) { rms += v * v; peak = Math.max(peak, Math.abs(v)); }
        if (++n < 150) return;
        clearInterval(t);
        const sum = e.reduce((a, b) => a + b);
        res(`rms ${Math.sqrt(rms / n / d.length).toFixed(3)} peak ${peak.toFixed(2)} | share <200 Hz ${(100 * e[0] / sum).toFixed(1)}%, 200-600 ${(100 * e[1] / sum).toFixed(1)}%, 600-1500 ${(100 * e[2] / sum).toFixed(2)}%, above ${(100 * e[3] / sum).toFixed(3)}%`);
      }, 40);
    })));
    for (const k of keys) await page.keyboard.up(k);
  }
} finally { await ctx.close(); }
