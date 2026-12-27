// Frame time of the Venus patch with parts switched off (dev server running): node tools/venus-profile.mjs
import { chromium } from 'playwright';
const ctx = await chromium.launchPersistentContext('raw_data/venus/profile', {
  headless: true, channel: 'chrome', viewport: { width: 1600, height: 900 },
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--disable-gpu-vsync', '--disable-frame-rate-limit',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-first-run'],
});
try {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('ERROR', e.message));
  await page.goto('http://localhost:5195/venus.html');
  await page.waitForFunction(() => window.venus?.isReady(), null, { timeout: 60000 });
  const ms = (setup) => page.evaluate(async (src) => {
    const V = window.venus;
    V.scene.traverse((o) => { o.visible = true; });
    V.setRatio(1);
    const g = V.stones.group.children, S = { V, ground: V.scene.children.filter((c) => c.geometry && !c.isInstancedMesh && c.renderOrder === 0), pebbles: g[0], cobbles: g[1], slabs: g.slice(2), walker: V.walker.group };
    new Function('S', src)(S);
    const wait = (n) => new Promise((res) => { const f = () => (n-- ? requestAnimationFrame(f) : res()); f(); });
    await wait(20);
    const t = performance.now();
    await wait(80);
    return `${((performance.now() - t) / 80).toFixed(1)} ms, ${(V.info.render.triangles / 1e6).toFixed(2)} M`;
  }, setup);
  for (const [n, s] of [['all', ''], ['all at 0.5', 'S.V.setRatio(0.5)'], ['no pebbles', 'S.pebbles.visible=false'], ['no cobbles', 'S.cobbles.visible=false'], ['no slabs', 'S.slabs.forEach(o=>o.visible=false)'],
    ['no ground', 'S.ground.forEach(o=>o.visible=false)'], ['no walker', 'S.walker.visible=false'], ['nothing', 'S.V.scene.children.forEach(o=>o.visible=false)'], ['all again', '']]) console.log(n.padEnd(12), await ms(s));
} finally {
  await ctx.close();
}
