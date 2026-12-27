// play.mjs: opens the game in a hidden Chrome, does what it is told and takes pictures. The dev server has to be running (npm run dev).
//
//   node demos/warScene/tools/play.mjs "<query>" step...
//   steps: wait:ms  shot:name  eval:js  run:file.js (of this folder)  key:k  click:x,y  rclick:x,y  move:x,y  drag:x0,y0,x1,y1  mdown:x,y  mup:  wheel:d,x,y
//
// The pictures go to tests/results/war. PORT, W and H: the server's port and the window's size.
import { mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const out = fileURLToPath(new URL('../../../tests/results/war', import.meta.url));
mkdirSync(out, { recursive: true });
const [query, ...steps] = process.argv.slice(2);
const W = Number(process.env.W || 1280), H = Number(process.env.H || 720);
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--mute-audio', '--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: W, height: H } });
const seen = new Map();
page.on('console', (m) => { const t = m.text().slice(0, 420); if (m.type() === 'log' && !/\[bench\]|war:/.test(t)) return; if (m.type() === 'info' || m.type() === 'debug') return; seen.set(t, (seen.get(t) || 0) + 1); if (seen.get(t) === 1) console.log(`[${m.type()}]`, t); });
page.on('pageerror', (e) => console.log('[pageerror]', String(e.stack || e).slice(0, 900)));
page.on('requestfailed', (r) => console.log('[failed]', r.url()));
page.on('response', (r) => { if (r.status() >= 400) console.log('[http]', r.status(), r.url()); });
const t0 = Date.now();
await page.goto(`http://localhost:${process.env.PORT || 8000}/demos/?scene=${process.env.SCENE || "WarScene"}&${query}`);
await page.waitForFunction(() => window.game?.currentScene?.hud || window.game?.scene?.hud, null, { timeout: 120000 }).catch((e) => console.log('no hud', String(e).slice(0, 200)));
console.log('loaded', Date.now() - t0, 'ms');
for (const step of steps) {
  const k = step.indexOf(':'); const what = step.slice(0, k); const arg = step.slice(k + 1);
  const n = arg.split(',').map(Number);
  try {
    if (what === 'wait') await page.waitForTimeout(Number(arg));
    else if (what === 'shot') await page.screenshot({ path: `${out}/${arg}.png`, timeout: 90000 });
    else if (what === 'run') console.log('=', JSON.stringify(await page.evaluate(readFileSync(new URL(arg, import.meta.url), 'utf8'))));
    else if (what === 'eval') console.log('=', JSON.stringify(await page.evaluate(arg)));
    else if (what === 'click') await page.mouse.click(n[0], n[1]);
    else if (what === 'rclick') await page.mouse.click(n[0], n[1], { button: 'right' });
    else if (what === 'move') await page.mouse.move(n[0], n[1]);
    else if (what === 'drag') { await page.mouse.move(n[0], n[1]); await page.mouse.down(); await page.mouse.move((n[0] + n[2]) / 2, (n[1] + n[3]) / 2, { steps: 3 }); await page.mouse.move(n[2], n[3], { steps: 3 }); await page.mouse.up(); }
    else if (what === 'mdown') { await page.mouse.move(n[0], n[1]); await page.mouse.down(); }
    else if (what === 'mup') await page.mouse.up();
    else if (what === 'key') await page.keyboard.press(arg);
    else if (what === 'wheel') { await page.mouse.move(n[1], n[2]); await page.mouse.wheel(0, n[0]); }
  } catch (e) { console.log('step failed', step.slice(0, 80), String(e).slice(0, 300)); }
}
for (const [t, c] of seen) if (c > 1) console.log(`x${c}`, t.slice(0, 120));
await browser.close();
