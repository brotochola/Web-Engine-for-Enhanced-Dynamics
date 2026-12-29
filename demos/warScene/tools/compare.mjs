// compare.mjs: ?mode=bench of the game in some ways, by turns, there and back (A B, B A), and one table of all of them: the frames a
// second, the ms of each thread, and how the crowd walks. In the installed Chrome, in a window behind the others.
//
//   node demos/warScene/tools/compare.mjs "maze=1&army=10000&armies=1000,5000,10000" now: separation:bodies=0 [--rounds 2] [--out file.json] [--shot name]
//
// The first text goes in every page's address; each `name:query` is a way, with what it adds. --shot takes a picture of each turn
// halfway through, into tests/results/war.
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '../../../tests/bench/benchChromium.mjs';
import { createStaticBenchmarkServer } from '../../../tests/helpers/createStaticBenchmarkServer.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const results = fileURLToPath(new URL('../../../tests/results/war', import.meta.url));
const texts = process.argv.slice(2);
const flag = (name, fallback) => {
  const at = texts.indexOf(`--${name}`);
  return at < 0 ? fallback : texts.splice(at, 2)[1];
};
const rounds = Number(flag('rounds', 2));
const out = flag('out', null);
const shot = flag('shot', null);
const [query, ...asked] = texts;
const ways = asked.map((text) => ({ name: text.slice(0, text.indexOf(':')), adds: text.slice(text.indexOf(':') + 1) }));

const server = await createStaticBenchmarkServer(root);
const url = server.url ?? server.baseUrl ?? `http://127.0.0.1:${server.port ?? server.server?.address().port}`;
mkdirSync(results, { recursive: true });

/** One page, from its start to the end of its battles: the bench's own result (bench.js). */
async function turn({ name, adds }) {
  const browser = await chromium.launch({
    channel: 'chrome', headless: false,
    args: [
      '--mute-audio', '--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows', '--disable-features=CalculateNativeWinOcclusion',
    ],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1536, height: 738 } });
    const seen = new Set();
    const say = (kind, text) => {
      if (!seen.has(text)) console.log(`[${name}: ${kind}]`, text.slice(0, 300));
      seen.add(text);
    };
    page.on('pageerror', (error) => say('page error', String(error.stack ?? error)));
    page.on('console', (message) => message.type() === 'error' && say('error', message.text()));
    await page.goto(`${url}/demos/index.html?scene=WarScene&src=1&debug=0&mode=bench&fog=0&day=0&hour=12&${query}&${adds}`);
    const bench = () => window.game?.currentScene?.bench;
    await page.waitForFunction(bench, null, { timeout: 45000 });
    if (shot) {
      await page.waitForFunction(() => window.game.currentScene.bench.step === 0 && window.game.currentScene.bench.phase === 'look', null, { timeout: 40000 });
      await page.waitForTimeout(2500);
      await page.screenshot({ path: `${results}/${shot}-${name}.png`, timeout: 60000 });
    }
    await page.waitForFunction(() => window.game.currentScene.bench.phase === 'done', null, { timeout: 1800000, polling: 1000 });
    return await page.evaluate(() => window.game.currentScene.bench.result);
  } finally {
    await browser.close();
  }
}

const turns = [];
for (let round = 0; round < rounds; round++) {
  for (const way of round % 2 === 0 ? ways : [...ways].reverse()) {
    const result = await turn(way);
    turns.push({ way: way.name, round, at: new Date().toISOString(), ...result });
    console.log(`${way.name}, turn ${round + 1} of ${rounds}: done`);
    if (out) writeFileSync(out, JSON.stringify({ query, ways, turns }, null, 1));
  }
}
await server.close?.();

/** The mean of what the turns of a way saw of an army, by `read`. */
const mean = (way, army, read) => {
  const all = turns.filter((t) => t.way === way).map((t) => read(t.rows.find((row) => row.army === army)));
  return Math.round((10 * all.reduce((sum, v) => sum + v, 0)) / all.length) / 10;
};
const view = (way, army, read) => (turns[0].rows[0].there ? mean(way, army, (row) => read(row.near)) : `${mean(way, army, (row) => read(row.near))} / ${mean(way, army, (row) => read(row.far))}`);
const table = [];
for (const { army } of turns[0].rows) {
  for (const { name } of ways) {
    const row = { 'a side': army, way: name, fps: view(name, army, (v) => v.fps) };
    for (const worker of ['spatial', 'logic', 'physics', 'preRender', 'renderer']) row[worker] = view(name, army, (v) => v.ms[worker]);
    for (const [title, read] of [['steps/s', (v) => v.rates.physics], ['on top %', (v) => v.onTop], ['walking %', (v) => v.walking], ['stuck %', (v) => v.stuck], ['back %', (v) => v.back], ['in wall %', (v) => v.inWall]]) row[title] = view(name, army, read);
    if (turns[0].rows[0].there) row['there %, each 15 s'] = turns[0].rows[0].there.map((_, k) => mean(name, army, (r) => r.there[k])).join(' ');
    table.push(row);
  }
}
console.table(table);
process.exit(0);
