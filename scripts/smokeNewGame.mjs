// node scripts/smokeNewGame.mjs
//
// docs/guide/START.md walked as its reader walks it, on the bundles in dist/: its blocks saved in an empty folder under the
// names it gives them, its command run, the game played in headless Chromium, saved while it runs (the hot reload), and put
// online as it says, on a host that sends no headers. Then what its end promises: the engine from npm instead of the CDN,
// and the next page's game in the same folder. Keys only, and the page's console must stay empty. No network: a server here
// stands in for the CDN, on another origin, and node_modules is laid out as npm does it.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '../tests/bench/benchChromium.mjs';
import { createStaticBenchmarkServer } from '../tests/helpers/createStaticBenchmarkServer.mjs';
import { ENGINE_ON_CDN, START_PAGE, readStartPage } from './startPage.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'weed-new-game-'));
const game = path.join(work, 'my-game');
const startPage = fs.readFileSync(path.join(root, START_PAGE), 'utf8');
const { files, commands } = readStartPage(startPage);

let failed = 0;
const check = (ok, what) => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
};

/** `text` with `from` changed to `to`, as the page tells the reader to; what is not there stops the walk. */
function edit(text, from, to) {
  if (!text.includes(from)) throw new Error(`${START_PAGE} names ${from}, and its code has none`);
  return text.replaceAll(from, to);
}

/** The page's command run in the game's folder, and the address it prints. */
function run(command) {
  return new Promise((resolve, reject) => {
    const [program, ...args] = command.split(' ');
    if (program !== 'node') throw new Error(`the walk cannot run "${command}"`);
    const server = spawn(process.execPath, args, { cwd: game });
    let said = '';
    const hear = (data) => {
      said += data;
      const url = /http:\/\/[\w.]+:\d+/.exec(said);
      if (url) resolve({ server, url: url[0] });
    };
    server.stdout.on('data', hear);
    server.stderr.on('data', hear);
    server.on('exit', (code) => reject(new Error(`${command} left with ${code}: ${said}`)));
  });
}

/** Where the player is and how many balls there are, from the engine's shared memory; null while the game loads. */
const look = (page) =>
  page.evaluate(async () => {
    if (!globalThis.WEED) return null; // game.js imported before the engine would fail, for the engine too
    const scene = Object.values(await import(new URL('./game.js', location.href).href))[0];
    const named = (name) => scene.entities.find(([C]) => C.name === name)?.[0];
    const player = named('Player').getFirstActiveIndex?.() ?? null;
    if (player === null || !WEED.Transform.x) return null;
    return { x: WEED.Transform.x[player], y: WEED.Transform.y[player], balls: named('Ball')?.activeCount };
  });

/** Looks until `there(what it sees)`, 30 s at most: what it saw, or null. */
async function lookUntil(page, there) {
  for (const end = Date.now() + 30000; Date.now() < end; await page.waitForTimeout(100)) {
    const seen = await look(page).catch(() => null); // the page is loading again
    if (seen && there(seen)) return seen;
  }
  return null;
}

/** Holds `key` until the player is 60 px further along `axis`, to the `way` (1 or -1): whether it went. */
async function push(page, key, axis, way) {
  const from = await look(page);
  await page.keyboard.down(key);
  const to = await lookUntil(page, (seen) => (seen[axis] - from[axis]) * way > 60);
  await page.keyboard.up(key);
  return to !== null;
}

/** Holds S and D into the world's corner (1600 x 1000, both games), a second more than it takes: whether the walls hold. */
async function wallsHold(page) {
  await page.keyboard.down('s');
  await page.keyboard.down('d');
  await lookUntil(page, ({ x, y }) => x > 1500 && y > 900);
  await page.waitForTimeout(1000);
  const { x, y } = await look(page);
  await page.keyboard.up('s');
  await page.keyboard.up('d');
  return x > 1500 && x < 1600 && y > 900 && y < 1000;
}

/** Opens the game and plays it: it starts, the player goes where the keys say, the picture changes, the console is empty. */
async function play(browser, url, label) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const said = [];
  page.on('console', (m) => {
    if (m.type() === 'warning' || m.type() === 'error') said.push(`${m.type()}: ${m.text()}`);
  });
  page.on('pageerror', (e) => said.push(`thrown: ${e.message}`));
  await page.goto(url, { waitUntil: 'load' });
  const quiet = (when) => check(said.length === 0, `${when}: nothing on the console${said.length ? `: ${said.join(' | ')}` : ''}`);
  const started = await lookUntil(page, () => true);
  check(started !== null, `${label}: the game starts${started ? '' : `. Console: ${said.join(' | ') || 'nothing'}`}`);
  if (started) {
    const before = await page.screenshot();
    check(await push(page, 'd', 'x', 1), `${label}: D moves the player right`);
    check(await push(page, 'w', 'y', -1), `${label}: W moves it up`);
    check(!before.equals(await page.screenshot()), `${label}: the picture moved`);
    quiet(label);
  }
  return { page, quiet };
}

const save = (dir, name, code) => fs.writeFileSync(path.join(dir, name), code);
const closing = [];
const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
try {
  // The CDN: the same addresses, answered by this repository's dist/ with the CDN's headers.
  const cdn = await createStaticBenchmarkServer(root);
  closing.push(() => cdn.close());
  const page = (name) => files.get(name).replace(ENGINE_ON_CDN, `http://127.0.0.1:${cdn.port}`);

  // 1 to 4: the three files and the command.
  fs.mkdirSync(game);
  for (const name of ['index.html', 'game.js', 'server.mjs']) save(game, name, page(name));
  const { server, url } = await run(commands[0]);
  closing.push(() => new Promise((done) => {
    server.removeAllListeners('exit');
    server.once('exit', done);
    server.kill();
  }));
  const { page: tab, quiet } = await play(browser, url, commands[0]);
  check(await wallsHold(tab), `${commands[0]}: the walls hold the player`);

  // 5: a save while the game runs. The speed's sign, not its size: D goes left only with the new code.
  await tab.evaluate(() => (window.sameVisit = true));
  const swapped = tab.waitForEvent('console', { predicate: (m) => /hot swapped/.test(m.text()), timeout: 15000 });
  save(game, 'game.js', edit(page('game.js'), '3000', '-3000'));
  await swapped.catch(() => null);
  check(await push(tab, 'd', 'x', -1), 'a save: the running game takes the new code');
  check(await tab.evaluate(() => window.sameVisit === true), 'a save: with no reload');
  // More balls: the pools change, so the save reloads the page with the game as it was; F5 starts another one.
  save(game, 'game.js', edit(page('game.js'), 'BALLS = 300', 'BALLS = 1500'));
  await tab.waitForFunction(() => window.sameVisit === undefined, null, { timeout: 15000 });
  check((await lookUntil(tab, () => true))?.balls === 300, 'more balls: the save keeps the running game');
  await tab.reload();
  check((await lookUntil(tab, (seen) => seen.balls === 1500)) !== null, 'more balls: F5 starts one with 1500');
  quiet('the saves');
  await tab.close();

  // 6: put online. A host like GitHub Pages: no header of its own.
  const online = path.join(work, 'online');
  fs.mkdirSync(online);
  save(online, 'index.html', edit(page('index.html'), 'weed.bundle.esm.min.js', 'weed.prod.bundle.esm.min.js'));
  for (const name of ['game.js', 'weed-sw.js']) save(online, name, page(name));
  const host = await createStaticBenchmarkServer(online, 0, { isolationHeaders: false });
  closing.push(() => host.close());
  await (await play(browser, `http://127.0.0.1:${host.port}/`, 'online')).page.close();

  // The end: the engine from npm (package.json and dist/, as npm lays them out), at the address the page gives.
  const installed = path.join(game, 'node_modules/@weed.js/engine');
  fs.mkdirSync(installed, { recursive: true });
  fs.copyFileSync(path.join(root, 'package.json'), path.join(installed, 'package.json'));
  fs.cpSync(path.join(root, 'dist'), path.join(installed, 'dist'), { recursive: true });
  const fromNpm = /`(\.\/node_modules\/[^`]+)`/.exec(startPage)[1];
  save(game, 'index.html', files.get('index.html').replace(/https:\/\/cdn[^']+/, fromNpm));
  save(game, 'game.js', page('game.js'));
  await (await play(browser, url, 'npm install @weed.js/engine')).page.close();
  // And the next page's game, in this folder's game.js.
  fs.copyFileSync(path.join(root, 'docs/guide/first-game/coinRushScene.js'), path.join(game, 'game.js'));
  const next = await browser.newPage();
  await next.goto(url);
  const hud = next.locator('#coin-rush-hud', { hasText: 'coins left 12' });
  check(await hud.waitFor({ timeout: 30000 }).then(() => true, () => false), "FIRST_GAME.md's game runs in the folder");
  check(await wallsHold(next), 'and its walls hold the player');
} catch (error) {
  failed++;
  console.log(`FAIL ${error.stack}`);
} finally {
  await browser.close();
  for (const close of closing) await close();
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
console.log(failed ? `new game: ${failed} checks failed` : 'new game: passed');
process.exit(failed ? 1 : 0);
