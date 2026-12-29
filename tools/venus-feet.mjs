// Do the feet and shins go through what one sees? Every few frames of a walk each foot, knee and shin is held against the drawn soil and stones.
// node tools/venus-feet.mjs (server as in venus-wind.mjs). Localhost only.
import { chromium } from 'playwright';
const ctx = await chromium.launchPersistentContext('raw_data/venus/profile', { headless: true, channel: 'chrome', viewport: { width: 640, height: 360 }, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', '--disable-background-networking', '--no-first-run'] });
try {
  const p = await ctx.newPage(); p.on('pageerror', (e) => console.log('ERROR', e.message));
  await p.goto('http://localhost:5195/venus.html'); await p.waitForFunction(() => window.venus?.isReady(), null, { timeout: 120000 }); await p.click('#stroll');
  const all = {};
  for (const [x, z, yaw] of [[130, 100, 3.9], [100, -20, 1.6], [-60, 0, -1.6], [-70, -14, 0.5], [-120, -20, -0.7], [-28, 82, -0.3], [40, 60, 0.1]]) {
    await p.evaluate(([x, z, y]) => window.venus.walker.place(x, z, y), [x, z, yaw]); await p.waitForTimeout(1500); await p.keyboard.down('KeyW');
    const r = await p.evaluate(async () => {
      const T = await import('/@id/three'), V = window.venus; V.stones.group.traverse((o) => { if (o.isInstancedMesh) { o.computeBoundingSphere(); o.boundingSphere.radius = 1e4; } }); const w = V.walker, S = V.stones, ray = new T.Raycaster(), down = new T.Vector3(0, -1, 0), from = new T.Vector3(), out = {}, m = new T.Matrix4(), q = new T.Vector3();
      const note = (k, d) => { const o = (out[k] ??= { n: 0, over3: 0, over8: 0, worst: 0, high: 0 }); o.n++; if (d > 0.03) o.over3++; if (d > 0.08) o.over8++; o.worst = Math.max(o.worst, d); if (d < -0.08) o.high++; };
      const t0 = performance.now(); let f = 0;
      while (performance.now() - t0 < 9000) {
        await new Promise((r) => requestAnimationFrame(r)); if (w.falling || ++f % 6) continue;
        const near = [...S.blocks].filter((b) => b.s > 0.12);
        w.legs.forEach((l, i) => {
          const [hip, knee, foot] = w.places(i); foot.y -= 0.06; // (sole)
          const what = l.swing ? 'swing' : l.hangs ? 'hang' : 'stand';
          const soil = V.ground.height(foot.x, foot.z);
          note(`${what} foot/soil`, soil - foot.y - 0.0);
          for (const k of [0.25, 0.5, 0.75]) { q.lerpVectors(knee, foot, k); note(`${what} shin/soil`, V.ground.height(q.x, q.z) - q.y); }
          note('knee/soil', V.ground.height(knee.x, knee.z) - knee.y);
          if (!l.swing && !l.hangs) {
            // The highest drawn stone or slab at the foot.
            ray.set(from.set(foot.x, foot.y + 0.7, foot.z), down); ray.far = 1.4;
            const hit = ray.intersectObject(S.group, true)[0]; const top = Math.max(soil, hit ? hit.point.y : -1e9);
            note(hit && hit.point.y > soil + 0.02 ? (hit.object.isInstancedMesh ? 'foot/stone' : 'foot/slab') : 'foot/bare', top - foot.y);
            if (top - foot.y > 0.06 && (out.list ??= []).length < 6) out.list.push(`${hit?.object.isInstancedMesh ? 'stone' : 'slab'} rock ${l.rock} sink ${l.sink.toFixed(3)} drawn ${(top - soil).toFixed(3)} felt ${(S.surface(foot.x, foot.z) - soil).toFixed(3)} l.y ${(l.y - soil).toFixed(3)} apart ${Math.hypot(l.x - foot.x, l.z - foot.z).toFixed(3)} load ${l.load.toFixed(2)} slip ${l.slip.toFixed(2)}`);
          }
        });
      }
      return out;
    });
    await p.keyboard.up('KeyW');
    if (r.list) console.log(r.list.join('\n')); delete r.list;
    for (const [k, o] of Object.entries(r)) { const a = (all[k] ??= { n: 0, over3: 0, over8: 0, worst: 0, high: 0 }); for (const j of ['n', 'over3', 'over8', 'high']) a[j] += o[j]; a.worst = Math.max(a.worst, o.worst); }
  }
  for (const [k, o] of Object.entries(all)) console.log(k.padEnd(18), `${o.n} looks, deeper than 3 cm ${(100 * o.over3 / o.n).toFixed(1)}%, than 8 cm ${(100 * o.over8 / o.n).toFixed(1)}%, worst ${(100 * o.worst).toFixed(0)} cm, more than 8 cm above ${(100 * o.high / o.n).toFixed(0)}%`);
} finally { await ctx.close(); }
