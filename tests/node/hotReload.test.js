import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

import { HotReload } from '../../src/core/debug/hotReload.js';

// DX 5. A code change meant a manual reload and replaying to where you were.
// npm run dev pings /__weed/reload on a change; the debug build saves the scene,
// reloads, and the next loadScene of that scene restores it once.

const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../server/node_server.js');

function startServer(root, port, env = {}, args = []) {
  const child = spawn(process.execPath, [SERVER, ...args], {
    cwd: root,
    env: { ...process.env, PORT: String(port), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise((resolve, reject) => {
    child.stdout.on('data', (d) => {
      if (String(d).includes('Server running')) resolve(child);
    });
    child.once('error', reject);
    setTimeout(() => reject(new Error('server did not start')), 5000);
  });
}

function stopServer(child) {
  return new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    child.once('exit', resolve);
    child.kill();
  });
}

function get(port, urlPath, onData, headers = {}) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: urlPath, headers }, (res) => {
      res.setEncoding('utf8');
      res.on('data', (chunk) => onData && onData(chunk));
      resolve({ res, req });
    });
  });
}

test('the dev server streams a change event to /__weed/reload', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'weed-hot-'));
  mkdirSync(path.join(root, 'node_modules'));
  const port = 18000 + Math.floor(Math.random() * 1000);
  const child = await startServer(root, port);
  try {
    let text = '';
    const { res, req } = await get(port, '/__weed/reload', (c) => (text += c));
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['content-type'], 'text/event-stream');
    assert.equal(res.headers['cross-origin-embedder-policy'], 'require-corp');
    writeFileSync(path.join(root, 'node_modules', 'ignored.js'), 'x');
    await new Promise((r) => setTimeout(r, 400));
    assert.doesNotMatch(text, /ignored\.js/, 'node_modules is not watched');
    writeFileSync(path.join(root, 'game.js'), 'export const a = 1;');
    const deadline = Date.now() + 4000;
    while (!/data: .*game\.js/.test(text) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    assert.match(text, /data: \{"file":"game\.js"\}/);
    req.destroy();
  } finally {
    await stopServer(child);
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test('a page hears the engine and its own top folder, not the docs, the tests or the root', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'weed-hot-'));
  for (const dir of ['src', 'demos/game', 'docs/internal', 'tests/node']) mkdirSync(path.join(root, dir), { recursive: true });
  const port = 20000 + Math.floor(Math.random() * 1000);
  const child = await startServer(root, port);
  const pageAt = (pagePath) => ({ referer: `http://127.0.0.1:${port}${pagePath}` });
  const streams = [];
  try {
    let demo = '';
    let register = '';
    streams.push((await get(port, '/__weed/reload', (c) => (demo += c), pageAt('/demos/game/index.html'))).req);
    streams.push((await get(port, '/__weed/reload', (c) => (register += c), pageAt('/docs/internal/hypotheses.html'))).req);
    // One file per burst (the server sends the burst's last file a page cares about).
    const write = async (file, until) => {
      writeFileSync(path.join(root, file), 'export const a = 1;');
      const deadline = Date.now() + 4000;
      while (!until() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
      await new Promise((r) => setTimeout(r, 300));
    };
    await write('docs/internal/hypotheses.json', () => register.includes('hypotheses.json'));
    await write('package.json', () => false);
    await write('tests/node/a.test.js', () => false);
    await write('demos/game/scene.js', () => demo.includes('scene.js'));
    await write('src/engine.js', () => demo.includes('engine.js') && register.includes('engine.js'));

    assert.match(register, /data: \{"file":"docs\/internal\/hypotheses\.json"\}/);
    assert.match(demo, /data: \{"file":"demos\/game\/scene\.js"\}/);
    assert.match(demo, /data: \{"file":"src\/engine\.js"\}/);
    assert.match(register, /data: \{"file":"src\/engine\.js"\}/);
    assert.doesNotMatch(demo, /hypotheses|package\.json|a\.test\.js/, 'the demo page did not hear the docs, the root or the tests');
    assert.doesNotMatch(register, /scene\.js|package\.json|a\.test\.js/);
  } finally {
    for (const req of streams) req.destroy();
    await stopServer(child);
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test('WEED_HOT_RELOAD=0 turns the endpoint off', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'weed-hot-'));
  const port = 19000 + Math.floor(Math.random() * 1000);
  const child = await startServer(root, port, { WEED_HOT_RELOAD: '0' });
  try {
    const { res, req } = await get(port, '/__weed/reload');
    assert.equal(res.statusCode, 404);
    req.destroy();
  } finally {
    await stopServer(child);
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test('the restore note is used once, and only restores the scene that was running', () => {
  const store = new Map();
  globalThis.sessionStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  try {
    const url = 'http://localhost:8000/demos/a/aScene.js';
    store.set('weed.hotReload', JSON.stringify({ url, data: { level: 2 } }));
    assert.deepEqual(HotReload.takeRestore(url), { restoreSlot: HotReload.SLOT, data: { level: 2 } });
    assert.equal(HotReload.takeRestore(url), null, 'once');

    store.set('weed.hotReload', JSON.stringify({ url, data: null }));
    assert.equal(HotReload.takeRestore('http://localhost:8000/demos/b/bScene.js'), null);
    assert.equal(store.has('weed.hotReload'), false, 'another scene used the note up');
  } finally {
    delete globalThis.sessionStorage;
  }
});

test('a file the page wrote itself (a bake) reloads nothing, in whatever folder; any other still does', async () => {
  const realReload = HotReload.reloadKeepingState;
  let reloads = 0;
  HotReload.reloadKeepingState = async () => { reloads++; };
  const change = (file) => HotReload.onFileChanged(null, JSON.stringify({ file }));
  try {
    await change('img/baked/bigAtlas.sources.json');
    assert.equal(reloads, 1, 'not its own yet');
    HotReload.ownFiles(['bigAtlas.bin', 'bigAtlas.sources.json']);
    await change('img/baked/bigAtlas.sources.json');
    await change('img\\baked\\bigAtlas.sources.json');
    await change('bigAtlas.bin');
    assert.equal(reloads, 1);
    await change('img/hero.png');
    assert.equal(reloads, 2);
  } finally {
    HotReload.reloadKeepingState = realReload;
    HotReload._own.clear();
  }
});

test('a lost or unreadable hot-reload save reads as null: the scene starts fresh, it does not fail', async () => {
  const { SaveStore, encodeSave } = await import('../../src/core/save/saveGame.js');
  const realGet = SaveStore.get;
  const realWarn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    SaveStore.get = async () => null; // the page unloaded before the save committed
    assert.equal(await HotReload.readSlot(), null);

    SaveStore.get = async () => new Uint8Array([1, 2, 3]); // not a save
    assert.equal(await HotReload.readSlot(), null);

    SaveStore.get = async () => {
      throw new Error('IndexedDB blocked');
    };
    assert.equal(await HotReload.readSlot(), null);
    assert.equal(warnings.length, 3);

    const blob = await encodeSave({
      sceneName: 'Level',
      engineVersion: '0',
      camera: null,
      sun: null,
      entities: [],
      joints: [],
    });
    SaveStore.get = async (slot) => (slot === HotReload.SLOT ? blob : null);
    assert.equal((await HotReload.readSlot()).sceneName, 'Level');
  } finally {
    SaveStore.get = realGet;
    console.warn = realWarn;
  }
});

// DX-SW. npm run dev:sw serves like GitHub Pages: no isolation headers anywhere (pages, the
// reload stream), and /weed-sw.js is the engine's isolation service worker, whatever the folder.
test('--sw serves without the isolation headers and serves weed-sw.js at the root', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'weed-hot-'));
  writeFileSync(path.join(root, 'index.html'), '<!doctype html><title>game</title>');
  const port = 20000 + Math.floor(Math.random() * 1000);
  const child = await startServer(root, port, {}, ['--sw']);
  try {
    const read = (urlPath) => new Promise((resolve) => {
      http.get({ host: '127.0.0.1', port, path: urlPath }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ res, body }));
      });
    });
    const page = await read('/index.html');
    assert.equal(page.res.statusCode, 200);
    for (const h of ['cross-origin-opener-policy', 'cross-origin-embedder-policy', 'cross-origin-resource-policy']) {
      assert.equal(page.res.headers[h], undefined, h);
    }
    const sw = await read('/weed-sw.js');
    assert.equal(sw.res.statusCode, 200);
    assert.equal(sw.res.headers['content-type'], 'text/javascript');
    assert.match(sw.body, /Cross-Origin-Embedder-Policy/);
    const { res, req } = await get(port, '/__weed/reload');
    assert.equal(res.headers['cross-origin-embedder-policy'], undefined);
    req.destroy();
  } finally {
    await stopServer(child);
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
