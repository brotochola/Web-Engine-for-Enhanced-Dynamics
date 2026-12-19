#!/usr/bin/env node
/**
 * SST-20: is a scene's world the same after its start? Opens the bench page (the engine from source), loads the scene,
 * and hashes its world at two points of the start: `world` (createNewGame's spawns set up and listed, before the physics
 * and spatial primes) and `start` (after the primes, before the first frame). The hashes are taken on the page, which
 * sees every component column (scene.componentPools), the entity lists, the pins, the free lists, the body dirty marks
 * and generations, every other shared buffer of the scene (scene.buffers) and a save of every entity built in memory
 * (buildSavePayload, allEntities), each by name. Two trees (--root, --root-b) or two runs of one tree are compared name
 * by name: a change that keeps the world identical leaves every name equal, as two runs of the same tree do (names that
 * differ between two runs of one tree, a stats buffer, are listed apart: they say nothing about the change).
 *
 *   node tests/bench/worldSnapshot.mjs --scene /demos/predatorScene/predatorScene.js --scene-export PredatorScene \
 *     [--query "light3d=1&hour=22"] [--root <tree>] [--root-b <tree>] [--runs 2] [--channel chrome|chromium] [--output f.json]
 *
 * With --root-b, runs alternate A, B, A, B (--runs pairs); without it, --runs runs of one tree (an A/A). Headed by
 * default, muted. From Git Bash set MSYS_NO_PATHCONV=1.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from './benchChromium.mjs';
import { createStaticBenchmarkServer } from '../helpers/createStaticBenchmarkServer.mjs';
import { benchWindowArgs } from './benchWindow.mjs';
import { parseArgs } from './microbenchHelpers.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * Runs in the page before the scene loads: wraps the scene's prime and start so the world is hashed at `world` and
 * at `start`. Returns nothing; the hashes land on window.__worldSnapshots.
 */
async function installHook() {
  const { Scene } = await import('/src/core/scene.js');
  const { GameObject } = await import('/src/core/gameObject.js');
  const { Component } = await import('/src/core/component.js');
  const { buildSavePayload } = await import('/src/core/save/entitySaveSnapshot.js');

  /** 32-bit hash of a typed array's bytes (words where aligned, then bytes). */
  const hashView = (view, h = 0x811c9dc5) => {
    const buf = view.buffer;
    const off = view.byteOffset;
    const len = view.byteLength;
    let k = 0;
    if (off % 4 === 0) {
      const words = new Int32Array(buf, off, len >> 2);
      for (let i = 0; i < words.length; i++) h = Math.imul(h ^ words[i], 0x01000193);
      k = words.length << 2;
    }
    const bytes = new Uint8Array(buf, off, len);
    for (; k < len; k++) h = Math.imul(h ^ bytes[k], 0x01000193);
    return h >>> 0;
  };
  const hashString = (s, h) => {
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
    return h;
  };
  /** A deep hash of a plain value (a save payload): typed arrays by bytes, objects by sorted keys. */
  const hashValue = (v, h = 0x811c9dc5, seen = new Set()) => {
    if (v === null || v === undefined) return hashString(String(v), h);
    if (ArrayBuffer.isView(v)) return hashView(v, hashString(v.constructor.name, h));
    if (v instanceof ArrayBuffer || (typeof SharedArrayBuffer !== 'undefined' && v instanceof SharedArrayBuffer)) {
      return hashView(new Uint8Array(v), h);
    }
    const t = typeof v;
    if (t === 'number') return hashString(Number.isNaN(v) ? 'NaN' : String(v), h);
    if (t === 'string' || t === 'boolean' || t === 'bigint') return hashString(`${t}:${v}`, h);
    if (t === 'function') return hashString(`fn:${v.name}`, h);
    if (seen.has(v)) return hashString('cycle', h);
    seen.add(v);
    if (Array.isArray(v)) {
      h = hashString(`[${v.length}`, h);
      for (const x of v) h = hashValue(x, h, seen);
      return h;
    }
    if (v instanceof Map) {
      h = hashString('map', h);
      for (const [a, b] of v) h = hashValue(b, hashValue(a, h, seen), seen);
      return h;
    }
    for (const key of Object.keys(v).sort()) {
      // The save's clock reads and the engine's version (every commit bumps it): not what the world is.
      if (key === 'savedAt' || key === 'createdAt' || key === 'engineVersion') continue;
      h = hashValue(v[key], hashString(key, h), seen);
    }
    return h;
  };

  const snapshot = (scene) => {
    const out = {};
    const put = (name, view) => {
      if (view && ArrayBuffer.isView(view)) out[name] = hashView(view);
    };
    // Every component column, by component and field.
    for (const [name, pool] of Object.entries(scene.componentPools || {})) {
      const C = pool?.ComponentClass;
      if (!C) continue;
      for (const field of Object.keys(C.ARRAY_SCHEMA || {})) {
        Component._schemaEntry(C.ARRAY_SCHEMA[field]);
        put(`component ${name}.${field}`, C[field]);
      }
    }
    // The pose columns some components keep outside their schema (Box2D's hot fields, or the Weed pose SAB).
    for (const [name, pool] of Object.entries(scene.componentPools || {})) {
      const C = pool?.ComponentClass;
      if (!C) continue;
      for (const field of ['x', 'y', 'rotC', 'rotS', 'rotation', 'vx', 'vy', 'angularVelocity', 'sleeping', 'speed']) {
        if (C.ARRAY_SCHEMA && field in C.ARRAY_SCHEMA) continue;
        put(`pose ${name}.${field}`, C[field]);
      }
    }
    put('lists activeEntitiesData', GameObject.activeEntitiesData);
    put('pins forceProcessOnLogicWorker', GameObject.forceProcessOnLogicWorker);
    put('nextTick', GameObject.nextTick);
    for (const r of scene.registeredClasses || []) {
      const E = r.class || r.EntityClass || r;
      if (typeof E !== 'function') continue;
      put(`list ${E.name}`, E._activeList);
      put(`freeList ${E.name}`, E.freeList);
      put(`freeListTop ${E.name}`, E.freeListTop);
    }
    // Every shared buffer the scene keeps in scene.buffers, by its path.
    const walk = (v, p, depth) => {
      if (!v || depth > 4) return;
      if (typeof SharedArrayBuffer !== 'undefined' && v instanceof SharedArrayBuffer) {
        out[`buffer ${p}`] = hashView(new Uint8Array(v));
        return;
      }
      if (ArrayBuffer.isView(v)) {
        out[`buffer ${p}`] = hashView(v);
        return;
      }
      if (typeof v !== 'object') return;
      for (const k of Object.keys(v)) walk(v[k], p ? `${p}.${k}` : k, depth + 1);
    };
    walk(scene.buffers, '', 0);
    // A save of every entity, built in memory as saveGame builds it (no settle: the workers are paused here).
    try {
      out['save allEntities'] = hashValue(buildSavePayload(scene, {}, { allEntities: true })) >>> 0;
    } catch (err) {
      out['save allEntities'] = `error: ${err && err.message}`;
    }
    return out;
  };

  window.__worldSnapshots = {};
  const prime = Scene.prototype._primePhysics;
  Scene.prototype._primePhysics = function (...args) {
    window.__worldSnapshots.world = snapshot(this);
    return prime.apply(this, args);
  };
  const startMain = Scene.prototype.startMainLoop;
  Scene.prototype.startMainLoop = function (...args) {
    window.__worldSnapshots.start = snapshot(this);
    return startMain.apply(this, args);
  };
}

async function runOnce(browser, root, opts) {
  const server = await createStaticBenchmarkServer(root, 0, {});
  const qs = ['src=1'];
  if (opts.query) qs.push(opts.query.replace(/^\?/, ''));
  const url = `${server.baseUrl ?? `http://127.0.0.1:${server.port}`}/tests/bench/integratedWorkerBenchmark.html?${qs.join('&')}`;
  const context = await browser.newContext({ viewport: null });
  const page = await context.newPage();
  page.on('pageerror', (e) => console.error(`[page error] ${e.message}`));
  try {
    await page.goto(url, { waitUntil: 'load' });
    await page.waitForFunction(() => Boolean(window.__WEED_BENCHMARK__), undefined, { timeout: 60000 });
    await page.evaluate(installHook);
    await page.evaluate(
      (o) => window.__WEED_BENCHMARK__.prepare(o),
      { sceneModule: opts.scene, sceneExport: opts.sceneExport, collectDetailedStats: false },
    );
    await page.waitForFunction(() => Boolean(window.__worldSnapshots?.start), undefined, { timeout: 120000 });
    return await page.evaluate(() => window.__worldSnapshots);
  } finally {
    await context.close();
    await server.close();
  }
}

/** Names whose hashes differ between two snapshots. */
function differing(a, b) {
  const names = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
  return [...names].filter((n) => a?.[n] !== b?.[n]).sort();
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const opts = {
    scene: String(args.scene || ''),
    sceneExport: String(args['scene-export'] || ''),
    query: typeof args.query === 'string' ? args.query : '',
  };
  if (!opts.scene || !opts.sceneExport) throw new Error('--scene and --scene-export are required');
  const rootA = args.root ? path.resolve(String(args.root)) : repoRoot;
  const rootB = args['root-b'] ? path.resolve(String(args['root-b'])) : null;
  const runs = Number(args.runs ?? 2);
  const browser = await chromium.launch({
    channel: typeof args.channel === 'string' ? args.channel : 'chrome',
    headless: false,
    args: ['--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows', ...benchWindowArgs()],
  });
  const results = { A: [], B: [] };
  try {
    for (let r = 0; r < runs; r++) {
      results.A.push(await runOnce(browser, rootA, opts));
      console.log(`run ${r} A: ${Object.keys(results.A[r].world).length} names`);
      if (rootB) {
        results.B.push(await runOnce(browser, rootB, opts));
        console.log(`run ${r} B: ${Object.keys(results.B[r].world).length} names`);
      }
    }
  } finally {
    await browser.close();
  }
  // Names that move between runs of one tree say nothing about the change.
  const noisy = new Set();
  for (const side of ['A', 'B']) {
    const rs = results[side];
    for (let r = 1; r < rs.length; r++) {
      for (const point of ['world', 'start']) for (const n of differing(rs[0][point], rs[r][point])) noisy.add(`${point}: ${n}`);
    }
  }
  console.log(`\nnames that differ between runs of one tree (left out of the comparison): ${noisy.size ? [...noisy].join('; ') : 'none'}`);
  let verdict = 'no second tree';
  if (rootB) {
    const diffs = new Set();
    for (let r = 0; r < runs; r++) {
      for (const point of ['world', 'start']) {
        for (const n of differing(results.A[r][point], results.B[r][point])) {
          if (!noisy.has(`${point}: ${n}`)) diffs.add(`${point}: ${n}`);
        }
      }
    }
    verdict = diffs.size ? 'DIFFERENT' : 'IDENTICAL';
    console.log(`A ${rootA} vs B ${rootB}: ${verdict}${diffs.size ? `: ${[...diffs].join('; ')}` : ''}`);
    const names = Object.keys(results.A[0].world).length + Object.keys(results.A[0].start).length;
    console.log(`(${names} names compared at world and start, ${runs} run(s) a side)`);
  }
  if (args.output) {
    fs.writeFileSync(String(args.output), JSON.stringify({ opts, rootA, rootB, verdict, noisy: [...noisy], results }, null, 2));
    console.log(`wrote ${args.output}`);
  }
  if (verdict === 'DIFFERENT') process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
