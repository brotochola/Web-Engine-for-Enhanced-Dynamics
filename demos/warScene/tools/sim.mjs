// sim.mjs: a whole war with nobody drawing, and how both sides are every minute of it.
//
//   node demos/warScene/tools/sim.mjs "mode=base&bot=1&truce=0&purse=1&level=3&seed=7" <game minutes> <speed>
/* global game */
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { NO_DRAW_SOURCE } from '../../../tests/bench/noDrawSource.mjs';
import { createStaticBenchmarkServer } from '../../../tests/helpers/createStaticBenchmarkServer.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const [q, mins = 15, speed = 4, js = '0'] = process.argv.slice(2);
const server = await createStaticBenchmarkServer(root, 0, { append: { '/src/workers/pixiWorker.js': NO_DRAW_SOURCE } });
const url = server.url ?? server.baseUrl ?? `http://127.0.0.1:${server.port ?? server.server?.address().port}`;
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--mute-audio', '--disable-gl-drawing-for-tests'] });
const p = await b.newPage({ viewport: { width: 640, height: 400 } });
const seen = new Set();
p.on('pageerror', (e) => console.log('[pageerror]', String(e.stack).slice(0, 600)));
p.on('console', (m) => { const t = m.text().slice(0, 400); if ((m.type() === 'error' || m.type() === 'warning') && !seen.has(t)) { seen.add(t); console.log(`[${m.type()}]`, t); } });
await p.goto(`${url}/demos/index.html?scene=WarScene&src=1&debug=0&fog=0&grass=200&shadows=0&day=0&${q}`);
await p.waitForFunction(() => window.game?.currentScene?.head && window.game.currentScene.rivals.length > 0, null, { timeout: 120000 });
await p.evaluate(`(async()=>{WEED.Time.scale=${speed};const g=game.currentScene;window.GM=0;let last=performance.now();const pl=g.play.bind(g);g.play=(ms,now)=>{if(g.running())window.GM+=ms*WEED.Time.scale;return pl(ms,now)};${js}})()`);
let said = -1;
const t0 = Date.now();
for (;;) {
  await p.waitForTimeout(700);
  const r = await p.evaluate(async () => {
    const { War } = await import('/demos/warScene/war.js'); const { Unit } = await import('/demos/warScene/unit.js'); const { ARMY } = await import('/demos/warScene/soldier.js'); const { Vehicle } = await import('/demos/warScene/vehicle.js');
    const g = game.currentScene; const side = (s) => { let men = 0, workers = 0, steel = 0, fighting = 0; for (const i of ARMY[s].getAllActive()) if (Unit.alive[i] === 1) { if (Unit.kind[i] === 0) workers++; else men++; } for (const i of Vehicle.getAllActive()) if (Unit.side[i] === s) steel++; return `${workers}w ${men}m ${steel}t ${g.heads[s].bases.length}b`; };
    return { gm: window.GM / 60000, blue: side(0), red: side(1), waves: g.rivals.map((r) => `${r.waves}/${Math.round(r.wave)}`).join(' '), lost: [War.lostMen.load(0), War.lostMen.load(1), War.lostSteel.load(0), War.lostSteel.load(1), War.lostBase.load(0), War.lostBase.load(1)].join(), stock: [0, 1, 2, 3].map((k) => g.heads[1].stock(k)).join(), over: g._overAt > 0 || War.phase[0] !== 1, won: g._won };
  });
  if (Math.floor(r.gm) !== said || r.over) { said = Math.floor(r.gm); console.log(`${r.gm.toFixed(1)} min | blue ${r.blue} | red ${r.red} | waves ${r.waves} | lost ${r.lost} | red stock ${r.stock}${r.over ? ` | OVER won=${r.won}` : ''}`); }
  if (r.over || r.gm >= +mins || Date.now() - t0 > 560000) break;
}
await b.close(); await server.close?.(); process.exit(0);
