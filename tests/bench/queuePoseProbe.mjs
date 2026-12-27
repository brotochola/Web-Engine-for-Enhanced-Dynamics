#!/usr/bin/env node
/**
 * What the renderer is handed, frame by frame: for every queue frame pre-render publishes, the camera it was built with
 * and the pose of the rows of chosen entities, read in the page (the main thread, woken by renderQueueSync's notify) from
 * the published slot. No film: the numbers are the queue's, so a part drawn a frame off its entity, a followed entity off
 * its place on the screen, or a drawn frame that repeats or skips a logic tick shows exactly (N-700, N-701).
 *
 *   node tests/bench/queuePoseProbe.mjs --scene /tests/bench/stressScenes/parentFollowScene.js \
 *     --scene-export ParentFollowScene --entities 0,1 [--seconds 10] [--warmup-ms 2000] [--query k=v] [--rev <rev>] \
 *     [--full-rev] [--overlay <repo path>=<file>] [--channel chromium] [--keys <ms>:<+|-><key>,...] [--out file.json]
 *
 * --keys: keys pressed (+) and released (-) at those ms after the read starts, to drive a scene by its keyboard (an APC
 * driven east, then turned: --keys 0:+d,3000:+s,6000:-d). Every key still down is released at the end.
 * --entities: entity indices; the first is the reference (a parent, the followed one), each other one is reported as
 * its offset from it. --rev: the scene served from a worktree with that revision's src/ (revWorktree.mjs, the working
 * tree's scenes and tools); --full-rev: the whole revision there, its scenes too (an API change); --overlay copies a file
 * over a path there (an untracked asset). Headed (the workers pace by requestAnimationFrame), its window opened behind
 * the foreground (benchChromium.mjs), audio muted. Holds no lock itself: run it under tests/results/SITTING.lock.
 *
 * A slot is read whole when pre-render has not begun the frame two after it (renderQueueSync word 2) by the end of the
 * read; a frame main missed is counted, not guessed. The summary, per entity: its screen place ((x - camera) x zoom)
 * spread, its travel from each read frame to the next frame published (px, a histogram), how far its screen place moved
 * from one to the next (screen px, a histogram), and, for the others, the offset from the first (px, a histogram). The frames themselves go to --out.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from './benchChromium.mjs';

import { createStaticBenchmarkServer } from '../helpers/createStaticBenchmarkServer.mjs';
import { ensureRevWorktree } from './revWorktree.mjs';
import { refuseOption } from './microbenchHelpers.mjs';

const repoRoot = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const VIEWPORT = { width: 1280, height: 720 };

function parseCli(argv) {
  const opts = { query: [], overlay: [], warmupMs: 2000, seconds: 10, entities: [], keys: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => argv[++i];
    if (arg === '--scene') opts.scene = next();
    else if (arg === '--scene-export') opts.sceneExport = next();
    else if (arg === '--entities') opts.entities = next().split(',').map(Number);
    else if (arg === '--seconds') opts.seconds = Number(next());
    else if (arg === '--warmup-ms') opts.warmupMs = Number(next());
    else if (arg === '--query') opts.query.push(next());
    else if (arg === '--rev') opts.rev = next();
    else if (arg === '--full-rev') opts.fullRev = true;
    else if (arg === '--overlay') opts.overlay.push(next());
    else if (arg === '--channel') opts.channel = next();
    else if (arg === '--out') opts.out = next();
    else if (arg === '--keys') opts.keys = parseKeys(next());
    else refuseOption(arg);
  }
  if (!opts.scene || !opts.sceneExport || opts.entities.length === 0) {
    throw new Error('queuePoseProbe: --scene, --scene-export and --entities are required');
  }
  if (opts.overlay.length && !opts.rev) throw new Error('queuePoseProbe: --overlay needs --rev (the working tree is never written)');
  return opts;
}

/** --keys: "<ms>:<+|-><key>" pairs, sorted by time. */
function parseKeys(text) {
  return text.split(',').map((item) => {
    const m = /^(\d+):([+-])(.+)$/.exec(item.trim());
    if (!m) throw new Error(`queuePoseProbe: --keys item ${item} is not <ms>:<+|-><key>`);
    return { ms: Number(m[1]), down: m[2] === '+', key: m[3] };
  }).sort((a, b) => a.ms - b.ms);
}

/** Press and release --keys on their times from now, while the page reads; release what is still down at the end. */
async function playKeys(page, keys, until) {
  const start = Date.now();
  const down = new Set();
  for (const k of keys) {
    const wait = start + k.ms - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    if (Date.now() >= until) break;
    if (k.down) {
      await page.keyboard.down(k.key);
      down.add(k.key);
    } else {
      await page.keyboard.up(k.key);
      down.delete(k.key);
    }
  }
  const rest = until - Date.now();
  if (rest > 0) await new Promise((resolve) => setTimeout(resolve, rest));
  for (const key of down) await page.keyboard.up(key);
}

/** In the page: every published queue frame's camera and the chosen entities' rows, for `seconds`. */
async function probeInPage({ seconds, entities }) {
  const L = await import('/src/render/renderQueueLayout.js');
  const sc = window.scene;
  const b = sc.buffers;
  const max = sc.config.renderer.maxVisibleRenderables;
  const views = [
    L.createViews(b.renderQueueDataA, max, b.renderQueueDataAByte | 0),
    L.createViews(b.renderQueueDataB, max, b.renderQueueDataBByte | 0),
  ];
  const cams = [L.createRenderQueueCameraViews(b.renderQueueCameraA), L.createRenderQueueCameraViews(b.renderQueueCameraB)];
  const sync = new Int32Array(b.renderQueueSync);
  const frames = [];
  let missed = 0;
  let torn = 0;
  let last = Atomics.load(sync, 0);
  const end = performance.now() + seconds * 1000;
  while (performance.now() < end) {
    const w = Atomics.waitAsync(sync, 0, last, 200);
    if (w.async) await w.value;
    const f = Atomics.load(sync, 0);
    if (f === last) continue;
    if (f > last + 1) missed += f - last - 1;
    last = f;
    const slot = (f - 1) & 1;
    const v = views[slot];
    const c = cams[slot].camera;
    const rec = { f, t: performance.now(), cam: [c[0], c[1], c[2]], rows: {} };
    const n = v.count[0];
    for (let r = 0; r < n; r++) {
      // A sprite row's key is its entity index with two flag bits (preRenderEmit.c KEY_CHANGED, KEY_TEX_ONLY) on a frame
      // its statics or its texture changed.
      const key = v.key[r] & 0x3fffffff;
      if (entities.includes(key)) rec.rows[key] = [v.x[r], v.y[r]];
    }
    // Whole: pre-render begins writing this slot again only for frame f + 2 (a queue without that word, before v0.21.0,
    // is not checked).
    if (sync.length > 2 && Atomics.load(sync, 2) >= f + 2) {
      torn++;
      continue;
    }
    frames.push(rec);
  }
  return { frames, missed, torn };
}

/** A histogram of values rounded to `unit`, as sorted [value, count] pairs. */
function histogram(values, unit) {
  const m = new Map();
  for (const v of values) {
    const k = Math.round(v / unit) * unit;
    m.set(k, (m.get(k) || 0) + 1);
  }
  return [...m.entries()].sort((a, b) => a[0] - b[0]).map(([k, c]) => [+k.toFixed(3), c]);
}

function spread(values) {
  if (values.length === 0) return null;
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  for (const v of values) {
    if (v < min) min = v;
    if (v > max) max = v;
    sum += v;
  }
  return { min: +min.toFixed(3), max: +max.toFixed(3), mean: +(sum / values.length).toFixed(3) };
}

/** The summary: per entity its screen place, its travel a published frame, and its offset from the first. */
function summarise(result, entities) {
  const { frames } = result;
  const ref = entities[0];
  const out = { frames: frames.length, missed: result.missed, torn: result.torn, entities: {} };
  for (const e of entities) {
    const sx = [];
    const sy = [];
    const travel = [];
    const screenStep = [];
    const dx = [];
    const dy = [];
    let prev = null;
    for (const fr of frames) {
      const row = fr.rows[e];
      if (!row) {
        prev = null;
        continue;
      }
      const zoom = fr.cam[0];
      sx.push((row[0] - fr.cam[1]) * zoom);
      sy.push((row[1] - fr.cam[2]) * zoom);
      // Travel to the next published frame only (a frame main missed leaves a gap, not a double step).
      const placeX = sx[sx.length - 1];
      const placeY = sy[sy.length - 1];
      if (prev && fr.f === prev.f + 1) {
        travel.push(Math.sqrt((row[0] - prev.x) ** 2 + (row[1] - prev.y) ** 2));
        // How far its place on the screen moved: a follow that eases smoothly moves it little and evenly.
        screenStep.push(Math.sqrt((placeX - prev.sx) ** 2 + (placeY - prev.sy) ** 2));
      }
      prev = { f: fr.f, x: row[0], y: row[1], sx: placeX, sy: placeY };
      if (e !== ref && fr.rows[ref]) {
        dx.push(row[0] - fr.rows[ref][0]);
        dy.push(row[1] - fr.rows[ref][1]);
      }
    }
    const missing = frames.filter((fr) => !fr.rows[e]).length;
    out.entities[e] = {
      missing,
      screenX: spread(sx),
      screenY: spread(sy),
      screenXHist: histogram(sx, 1),
      screenYHist: histogram(sy, 1),
      travelHist: histogram(travel, 0.5),
      screenStepHist: histogram(screenStep, 0.5),
      ...(e !== ref ? { offsetXHist: histogram(dx, 0.5), offsetYHist: histogram(dy, 0.5) } : {}),
    };
  }
  return out;
}

async function main() {
  const opts = parseCli(process.argv.slice(2));
  const root = opts.rev ? ensureRevWorktree(opts.rev, { srcOnly: !opts.fullRev }).root : repoRoot;
  for (const pair of opts.overlay) {
    const at = pair.indexOf('=');
    const to = path.join(root, pair.slice(0, at));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(pair.slice(at + 1), to);
  }
  const server = await createStaticBenchmarkServer(root);
  const browser = await chromium.launch({
    headless: false,
    channel: opts.channel === 'chromium' ? undefined : 'chrome',
    // A window behind the foreground still paces at the display's rate.
    args: [
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      '--disable-features=CalculateNativeWinOcclusion',
      '--enable-unsafe-webgpu',
      '--mute-audio',
    ],
  });
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: VIEWPORT });
    page.on('pageerror', (err) => errors.push(String(err)));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });
    const params = new URLSearchParams('src=1');
    for (const pair of opts.query) {
      const [key, value = ''] = pair.split('=');
      params.set(key, value);
    }
    await page.goto(`http://127.0.0.1:${server.port}/tests/bench/integratedWorkerBenchmark.html?${params}`, {
      waitUntil: 'networkidle',
    });
    await page.waitForFunction(() => Boolean(window.__WEED_BENCHMARK__), undefined, { timeout: 30000 });
    await page.evaluate(
      ({ scene, sceneExport, size, ms }) =>
        window.__WEED_BENCHMARK__.prepare({
          warmupMs: ms,
          durationMs: 1000,
          sampleIntervalMs: 100,
          sceneModule: scene,
          sceneExport,
          canvasWidth: size.width,
          canvasHeight: size.height,
        }),
      { scene: opts.scene, sceneExport: opts.sceneExport, size: VIEWPORT, ms: opts.warmupMs },
    );
    await page.waitForTimeout(opts.warmupMs);
    const reading = page.evaluate(probeInPage, { seconds: opts.seconds, entities: opts.entities });
    if (opts.keys.length) await playKeys(page, opts.keys, Date.now() + opts.seconds * 1000);
    const result = await reading;
    const summary = summarise(result, opts.entities);
    const record = { scene: opts.sceneExport, query: opts.query, keys: opts.keys, rev: opts.rev || 'working tree', channel: opts.channel || 'chrome', errors, summary };
    console.log(JSON.stringify(record, null, 1));
    if (opts.out) {
      fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
      fs.writeFileSync(opts.out, JSON.stringify({ ...record, frames: result.frames }, null, 1));
    }
  } finally {
    await browser.close();
    await server.close();
  }
  process.exitCode = errors.length ? 1 : 0;
}

await main();
