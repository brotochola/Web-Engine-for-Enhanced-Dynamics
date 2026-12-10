// docs/guide/START.md is the first code a newcomer runs, pasted block by block: here, without a browser, that each block
// names its file and parses, that its server serves, and that its game runs on the engine's classes. scripts/smokeNewGame.mjs
// (npm run test:bundle) walks the whole page in one.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { START_PAGE, engineVersions, pinEngine, readStartPage } from '../../scripts/startPage.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const text = fs.readFileSync(path.join(ROOT, START_PAGE), 'utf8');
const { files, commands, unnamed } = readStartPage(text);

/** Runs `use` with a new folder that holds the page's files, and removes it. */
async function inGameFolder(use) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weed-start-'));
  try {
    for (const [name, code] of files) fs.writeFileSync(path.join(dir, name), code);
    await use(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

const pageScript = () => /<script type="module">([\s\S]*?)<\/script>/.exec(files.get('index.html'))[1];

test('every block has a file to go to, and the command runs one of them', () => {
  assert.deepEqual([...files.keys()], ['index.html', 'game.js', 'server.mjs', 'weed-sw.js']);
  assert.deepEqual(unnamed, []);
  assert.deepEqual(commands, ['node server.mjs']);
});

test('every script of the page parses', () => inGameFolder((dir) => {
  fs.writeFileSync(path.join(dir, 'page.mjs'), pageScript());
  fs.writeFileSync(path.join(dir, 'game.mjs'), files.get('game.js'));
  for (const name of ['page.mjs', 'game.mjs', 'server.mjs', 'weed-sw.js']) {
    const parsed = spawnSync(process.execPath, ['--check', name], { cwd: dir, encoding: 'utf8' });
    assert.equal(parsed.status, 0, parsed.stderr);
  }
}));

test('the page loads game.js on one engine version: this minor, no newer than this version', () => {
  assert.match(pageScript(), /\/dist\/weed\.bundle\.esm\.min\.js'/);
  assert.match(pageScript(), /'\.\/game\.js'/);
  const versions = engineVersions(text);
  assert.equal(versions.length, 2, 'the page and weed-sw.js');
  assert.equal(versions[0], versions[1]);
  const [major, minor, patch] = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version.split('.').map(Number);
  const page = versions[0].split('.').map(Number);
  assert.deepEqual(page.slice(0, 2), [major, minor]);
  assert.ok(page[2] <= patch, `${versions[0]} is newer than the engine`);
});

test('a release moves every address of the page to its version, and nothing else', () => {
  const next = pinEngine(text, '9.10.11');
  assert.deepEqual(engineVersions(next), ['9.10.11', '9.10.11']);
  assert.equal(pinEngine(next, engineVersions(text)[0]), text);
});

/** Runs the page's server in `dir`: `{ port, stop }`, the port the one it prints. */
async function startServer(dir) {
  const server = spawn(process.execPath, commands[0].split(' ').slice(1), { cwd: dir });
  const port = await new Promise((resolve, reject) => {
    server.stdout.on('data', (said) => resolve(Number(/http:\/\/127\.0\.0\.1:(\d+)/.exec(said)?.[1])));
    server.on('exit', (code) => reject(new Error(`the server left with ${code}`)));
  });
  const stop = () => new Promise((resolve) => {
    server.removeAllListeners('exit');
    server.once('exit', resolve);
    server.kill();
  });
  return { port, stop };
}

const get = (port, urlPath) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: urlPath }, (res) => {
    let body = '';
    res.setEncoding('utf8');
    res.on('data', (chunk) => (body += chunk));
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
  }).on('error', reject);
});

test('its server sends the folder with the isolation headers, and nothing outside it', () => inGameFolder(async (dir) => {
  const game = path.join(dir, 'my game'); // a folder's name with a space
  fs.mkdirSync(game);
  for (const name of files.keys()) fs.renameSync(path.join(dir, name), path.join(game, name));
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'secret');
  const server = await startServer(game);
  const second = await startServer(game);
  try {
    assert.notEqual(second.port, server.port, 'a port in use: the next one');
    const page = await get(server.port, '/');
    assert.equal(page.status, 200);
    assert.equal(page.body, files.get('index.html'));
    assert.equal(page.headers['cross-origin-opener-policy'], 'same-origin');
    assert.equal(page.headers['cross-origin-embedder-policy'], 'require-corp');
    assert.equal(page.headers['content-type'], 'text/html');
    assert.equal((await get(server.port, '/game.js?v=1')).headers['content-type'], 'text/javascript');
    for (const outside of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/..%5csecret.txt', '/nope.js', '//', '/%']) {
      assert.equal((await get(server.port, outside)).status, 404, outside);
    }
  } finally {
    await server.stop();
    await second.stop();
  }
}));

test('its server tells an open game once about a save, and not about a read', () => inGameFolder(async (dir) => {
  const server = await startServer(dir);
  const told = [];
  let request;
  try {
    await new Promise((resolve, reject) => {
      request = http.get({ host: '127.0.0.1', port: server.port, path: '/__weed/reload' }, (res) => {
        assert.equal(res.headers['content-type'], 'text/event-stream');
        res.setEncoding('utf8');
        res.on('data', (chunk) => told.push(chunk));
        res.on('error', () => {}); // the test hangs up
        resolve();
      });
      request.on('error', reject);
    });
    await get(server.port, '/index.html'); // Windows reports a read as a change
    fs.appendFileSync(path.join(dir, 'game.js'), '\n// edited');
    fs.appendFileSync(path.join(dir, 'game.js'), ' in two writes\n');
    for (const end = Date.now() + 5000; told.length === 0 && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(told, ['data: {"file":"game.js"}\n\n']);
  } finally {
    request.destroy();
    await server.stop();
  }
}));

test('its game registers cleanly, fills its pools, and the keys push the player', () => inGameFolder(async (dir) => {
  const { default: WEED } = await import('../../src/index.js');
  globalThis.WEED = WEED; // game.js reads the global, as on the page and in the workers
  const { warnMissingListenerTags } = await import('../../src/util/listenerTags.js');
  const { transformBlobScript } = await import('../../src/util/utils.js');
  fs.renameSync(path.join(dir, 'game.js'), path.join(dir, 'game.mjs'));
  const { MyGame } = await import(pathToFileURL(path.join(dir, 'game.mjs')).href);
  new Function('exports', 'WEED', transformBlobScript(files.get('game.js'), 'http://x/game.js')); // the bundle's workers

  const warnings = [];
  const registered = MyGame.entities.map(([C]) => ({ class: C, components: WEED.GameObject._collectComponents(C) }));
  warnMissingListenerTags(registered, WEED.GameObject, (m) => warnings.push(m));
  assert.deepEqual(warnings, []);

  const spawned = new Map();
  for (const [C] of MyGame.entities) C.spawn = () => spawned.set(C, (spawned.get(C) ?? 0) + 1);
  const scene = Object.create(MyGame.prototype);
  scene.rng = Math.random;
  scene.create();
  scene.createNewGame();
  assert.deepEqual(MyGame.entities.map(([C]) => [C, spawned.get(C)]), MyGame.entities);

  const isDown = WEED.Keyboard.isDown;
  try {
    WEED.Keyboard.isDown = (key) => key === 'd' || key === 'w';
    const Player = MyGame.entities.find(([C]) => C.name === 'Player')[0];
    let push;
    Player.prototype.tick.call({ addAcceleration: (x, y) => (push = [x, y]) });
    assert.ok(push[0] > 0 && push[1] < 0, `right and up: ${push}`);
  } finally {
    WEED.Keyboard.isDown = isDown;
  }
}));
