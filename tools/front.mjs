// The storm front and a dust devil over falling ground (Gale), as pictures: node tools/front.mjs <folder> [port]. Localhost only.
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
const out = process.argv[2] ?? 'raw_data/front'; mkdirSync(out, { recursive: true });
const b = await chromium.launch({ headless: true, channel: 'chrome', args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost'] });
const p = await b.newPage({ viewport: { width: 1000, height: 560 } });
p.on('pageerror', (e) => console.log('ERROR', e.message)); p.on('console', (m) => { if (/Shader Error/.test(m.text())) console.log(m.text().slice(0, 900)); });
await p.goto(`http://localhost:${process.argv[3] ?? 5196}/moon-rover/?world=mars&site=gale&lang=ru`); await p.waitForSelector('#start', { state: 'visible', timeout: 180000 }); await p.click('#start'); await p.waitForTimeout(1500); if (await p.isVisible('#brief')) await p.click('#b-ok'); await p.waitForTimeout(6000);
await p.evaluate(() => { const c = document.querySelector('canvas'); for (let e = c; e && e !== document.body; e = e.parentElement) for (const o of e.parentElement.children) if (o !== e && !/SCRIPT|STYLE/.test(o.tagName)) o.style.visibility = 'hidden'; });
const set = (o) => p.evaluate((o) => {
  const g = window.game, w = g.weather, a = (o.az * Math.PI) / 180, x = o.x ?? -362, z = o.z ?? -1230; g.debugCam = { x, z, h: 2.2, az: o.az, pitch: 0, fov: 55 };
  w.devils.length = 0; w.spawnTimer = 1e9; w.stormTimer = 1e9; w.stormPhase = 'calm'; w.storm = 0;
  if (o.front) { w.stormPhase = 'approach'; w.stormT = 60; w.frontAng = Math.atan2(-Math.cos(a), Math.sin(a)) + 0.3; w.frontDist = o.front; }
  if (o.devil) w.devils.push({ id: 9e5 + Math.random(), x: x + Math.sin(a) * o.devil, z: z - Math.cos(a) * o.devil, vx: 0, vz: 0, r: 22, h: 300, life: 500, age: 40, seed: 0.4, spin: 1, s: 1, bend: 0.4, course: 0 });
}, o);
for (const [n, o] of [['1_front2500', { az: 330, front: 2540 }], ['2_front1200', { az: 330, front: 1240 }], ['3_front500', { az: 330, front: 540 }], ['4_front200', { az: 330, front: 240 }], ['5_devil', { az: 330, devil: 140 }], ['6_both', { az: 330, devil: 140, front: 640 }], ['7_uphill', { az: 150, front: 1240 }], ['8_flat', { az: 30, front: 1240, x: 600, z: 900 }]]) { await set(o); await p.waitForTimeout(1500); await p.screenshot({ path: `${out}/${n}.jpg`, type: 'jpeg', quality: 90 }); }
await b.close();
