// gait.mjs: how people walk: sharp turns, steps backwards, walkers that get nowhere, who slides as it stands. Nothing is drawn.
//
//   node demos/warScene/tools/gait.mjs "mode=battle&army=1500&day=0" battle [warm ms] [ms]    as a battle goes
//   node demos/warScene/tools/gait.mjs "mode=battle&army=400&day=0" march 3000 26000          160 that cross each other, there and back
/* global game */
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { NO_DRAW_SOURCE } from '../../../tests/bench/noDrawSource.mjs';
import { createStaticBenchmarkServer } from '../../../tests/helpers/createStaticBenchmarkServer.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const [q, scenario, warm = 9000, ms = 15000] = process.argv.slice(2);
const server = await createStaticBenchmarkServer(root, 0, { append: { '/src/workers/pixiWorker.js': NO_DRAW_SOURCE } });
const url = server.url ?? server.baseUrl ?? `http://127.0.0.1:${server.port ?? server.server?.address().port}`;
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--mute-audio', '--disable-gl-drawing-for-tests'] });
const p = await b.newPage({ viewport: { width: 1280, height: 720 } });
const seen = new Set();
p.on('pageerror', (e) => console.log('[pageerror]', String(e).slice(0, 300)));
p.on('console', (m) => { const t = m.text().slice(0, 200); if (m.type() === 'error' && !seen.has(t)) { seen.add(t); console.log('[error]', t); } });
await p.goto(`${url}/demos/index.html?scene=WarScene&src=1&debug=0&fog=0&grass=2000&${q}`);
await p.waitForFunction(() => window.game?.currentScene?.head, null, { timeout: 120000 });
await p.waitForTimeout(+warm);
const out = await p.evaluate(async ([kind, dur]) => {
  const { Unit } = await import('/demos/warScene/unit.js');
  const { Man, ARMY } = await import('/demos/warScene/soldier.js');
  const { command, muster } = await import('/demos/warScene/commander.js');
  const { isFree } = await import('/demos/warScene/nav.js');
  const { NavGrid, LpcAnimComponent, Transform: T } = WEED;
  const scene = game.currentScene;
  let men;
  if (kind === 'march') {
    const all = muster(0, (i) => Unit.kind[i] >= 1 && Unit.kind[i] < 10);
    men = all.slice(0, 160);
    const h = men.length >> 1;
    let cx = 0; let cy = 0;
    for (const i of men) { cx += T.x[i] / men.length; cy += T.y[i] / men.length; }
    window.__go = () => { window.__k = (window.__k | 0) + 1; const s = window.__k % 2 ? 1 : -1; command(men.slice(0, h), 1, cx + 420 * s, cy + 60); command(men.slice(h), 1, cx - 420 * s, cy + 60); };
    window.__go(); setInterval(window.__go, 13000);
  } else men = [...ARMY[0].getAllActive(), ...ARMY[1].getAllActive()];
  if (men.length > 3000) men = men.filter((_, k) => k % Math.ceil(men.length / 3000) === 0);
  const n = men.length;
  const px = new Float32Array(n), py = new Float32Array(n), ph = new Float32Array(n).fill(NaN), ax = new Float32Array(n), ay = new Float32Array(n);
  const face = new Array(n).fill('');
  let steps = 0, flips = 0, back = 0, slides = 0, faces = 0, walkSamples = 0, stand = 0, stuck = 0, stuckOf = 0, inside = 0, insideOf = 0, len = 0;
  const targets = new Set(); let fieldsMost = 0; const who = {}; let dense = 0, denseOf = 0, slidePx = 0;
  let t0 = performance.now(); let last = t0; let lastStuck = t0;
  const vx = Man.vx, vy = Man.vy;
  for (let k = 0; k < n; k++) { px[k] = ax[k] = T.x[men[k]]; py[k] = ay[k] = T.y[men[k]]; }
  await new Promise((done) => {
    const id = setInterval(() => {
      const now = performance.now();
      if (now - last < 95) return;
      const dt = (now - last) / 1000; last = now;
      for (let k = 0; k < n; k++) {
        const i = men[k];
        if (Unit.alive[i] !== 1 || Man.act[i] !== 0) { ph[k] = NaN; px[k] = T.x[i]; py[k] = T.y[i]; continue; }
        const dx = T.x[i] - px[k]; const dy = T.y[i] - py[k]; px[k] = T.x[i]; py[k] = T.y[i];
        const v = Math.sqrt(dx * dx + dy * dy) / dt;
        const wants = Man.wayX[i] !== 0 || Man.wayY[i] !== 0;
        insideOf++; if (!isFree(T.x[i], T.y[i])) inside++;
        if (!wants) { stand++; slidePx += v; if (v > 12) { slides++; const key = [Unit.kind[i], Unit.order[i], Man.fights[i], Man.pose[i], Man.stirs?.[i], Man.phase[i]].join('/'); who[key] = (who[key] ?? 0) + 1; } ph[k] = NaN; continue; }
        walkSamples++;
        if (dx * Man.wayX[i] + dy * Man.wayY[i] < -0.3) back++;
        const f = LpcAnimComponent.directionName(i); if (face[k] && f !== face[k]) faces++; face[k] = f;
        if (v < 8) { ph[k] = NaN; continue; }
        const h = Math.atan2(dy, dx);
        if (ph[k] === ph[k]) { let d = Math.abs(h - ph[k]); if (d > Math.PI) d = 2 * Math.PI - d; steps++; len += d; if (d > 0.7) flips++; }
        ph[k] = h;
      }
      if (now - lastStuck > 2000) {
        lastStuck = now;
        for (let k = 0; k < n; k++) { const i = men[k]; if (Unit.alive[i] === 1 && Man.act[i] === 0 && (Man.wayX[i] !== 0 || Man.wayY[i] !== 0)) { stuckOf++; if ((T.x[i] - ax[k]) ** 2 + (T.y[i] - ay[k]) ** 2 < 144) stuck++; } ax[k] = T.x[i]; ay[k] = T.y[i]; }
      }
      const list = NavGrid.getCachedFlowfieldsList(); fieldsMost = Math.max(fieldsMost, list.length); for (const f of list) targets.add(f.targetCell);
      if (now - t0 > dur) { clearInterval(id); done(); }
    }, 25);
  });
  const pc = (a, c) => +((100 * a) / Math.max(1, c)).toFixed(1);
  const top = Object.entries(who).sort((a, b) => b[1] - a[1]).slice(0, 7).map(([k, v]) => `${k}=${v}`).join(' ');
  return { top, men: n, sharpTurns: pc(flips, steps), meanTurnDeg: +((len / Math.max(1, steps)) * 57.3).toFixed(1), backwards: pc(back, walkSamples), faceChangesPerManS: +(faces / Math.max(1, walkSamples) * 10).toFixed(2), standSlides: pc(slides, stand), standPxS: +(slidePx / Math.max(1, stand)).toFixed(1), stuckWalkers: pc(stuck, stuckOf), insideSolid: pc(inside, insideOf), fieldsAtOnce: fieldsMost, fieldsMadeFor: targets.size, walkShare: pc(walkSamples, walkSamples + stand) };
}, [scenario, +ms]);
console.log(scenario, JSON.stringify(out));
await b.close();
await server.close?.();
process.exit(0);
await server.close?.();
process.exit(0);
