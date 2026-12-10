// node scripts/smokeNewGame.mjs
//
// The road of someone who starts a game, on the bundles in dist/: create-weed-game, npm run dev, play it, save its scene
// with the game running (the hot reload), npm run build, npm run preview and play that. Headless Chromium, keys only;
// the page's console must stay empty. The package is laid out as npm installs it: package.json and dist/.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'weed-new-game-'));
const game = path.join(work, 'my-game');
let failed = 0;
const check = (ok, what) => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
};
const node = (args, cwd) => spawnSync(process.execPath, args, { cwd, encoding: 'utf8' });

/** The game's own server (scripts/dev.mjs), and the address it prints. It takes the next port when one is in use. */
function serve(args) {
  return new Promise((resolve, reject) => {
    const server = spawn(process.execPath, ['scripts/dev.mjs', ...args], { cwd: game, env: { ...process.env, PORT: '8123' } });
    let said = '';
    const hear = (data) => {
      said += data;
      const url = /http:\/\/localhost:\d+/.exec(said);
      if (url) resolve({ server, url: url[0] });
    };
    server.stdout.on('data', hear);
    server.stderr.on('data', hear);
    server.on('exit', (code) => reject(new Error(`the game's server left with ${code}: ${said}`)));
  });
}

const hudText = (page) => page.evaluate(() => document.getElementById('hud').textContent);

/** `times` dashes to one side: the key held, space pressed. */
async function dash(page, key, times) {
  await page.keyboard.down(key);
  for (let i = 0; i < times; i++) {
    await page.waitForTimeout(300);
    await page.keyboard.press('Space', { delay: 60 });
  }
  await page.waitForTimeout(400);
  await page.keyboard.up(key);
}

/** Opens the game and plays it: the HUD shows, two dashes are counted, nothing is said on the console. */
async function play(browser, url, label) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const said = [];
  page.on('console', (m) => {
    if (m.type() === 'warning' || m.type() === 'error') said.push(`${m.type()}: ${m.text()}`);
  });
  page.on('pageerror', (e) => said.push(`thrown: ${e.message}`));
  await page.goto(url, { waitUntil: 'load' });
  try {
    await page.waitForFunction(() => /dashes: 0$/.test(document.getElementById('hud').textContent), null, { timeout: 30000 });
  } catch {
    check(false, `${label}: the game starts. Console: ${said.join(' | ') || 'nothing'}`);
    return { page, said };
  }
  const before = await page.screenshot();
  await dash(page, 'd', 2);
  const text = await hudText(page);
  check(/dashes: 2$/.test(text), `${label}: two dashes are counted: "${text}"`);
  check(!before.equals(await page.screenshot()), `${label}: the picture moved`);
  check(said.length === 0, `${label}: nothing on the console${said.length ? `: ${said.join(' | ')}` : ''}`);
  return { page, said };
}

const servers = [];
const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
try {
  const made = node([path.join(root, 'packages/create-weed-game/index.mjs'), 'my-game'], work);
  check(made.status === 0, `create-weed-game ${made.stderr.trim()}`);
  const engine = path.join(game, 'node_modules/@weed.js/engine');
  fs.mkdirSync(engine, { recursive: true });
  fs.copyFileSync(path.join(root, 'package.json'), path.join(engine, 'package.json'));
  fs.cpSync(path.join(root, 'dist'), path.join(engine, 'dist'), { recursive: true });

  const dev = await serve([]);
  servers.push(dev.server);
  const { page, said } = await play(browser, dev.url, 'npm run dev');
  // The scene saved while it runs: the new code is in (the next dash writes its text), and the count goes on.
  const scene = path.join(game, 'src/gameScene.js');
  const code = fs.readFileSync(scene, 'utf8');
  const swapped = page.waitForEvent('console', { predicate: (m) => /hot swapped/.test(m.text()), timeout: 15000 });
  fs.writeFileSync(scene, code.split('WASD to move').join('Saved'));
  try {
    await swapped;
    await dash(page, 'a', 1);
    const text = await hudText(page);
    check(/^Saved.*dashes: 3$/.test(text), `hot reload: the new text, and the dashes go on: "${text}"`);
  } catch {
    check(false, 'hot reload: the running game takes the saved scene');
  }
  check(said.length === 0, `hot reload: nothing on the console${said.length ? `: ${said.join(' | ')}` : ''}`);
  await page.close();

  const built = node(['scripts/build.mjs'], game);
  check(built.status === 0, `npm run build ${built.stderr.trim()}`);
  const preview = await serve(['dist']);
  servers.push(preview.server);
  await play(browser, preview.url, 'npm run preview');
} catch (error) {
  failed++;
  console.log(`FAIL ${error.stack}`);
} finally {
  await browser.close();
  await Promise.all(servers.map((server) => new Promise((done) => {
    server.removeAllListeners('exit');
    server.once('exit', done);
    server.kill();
  })));
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
console.log(failed ? `new game: ${failed} checks failed` : 'new game: passed');
process.exit(failed ? 1 : 0);
