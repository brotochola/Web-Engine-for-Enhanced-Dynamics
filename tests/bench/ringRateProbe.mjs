#!/usr/bin/env node
/**
 * N-484: how fast a scene moves the write counters of the rings that count in Int32 (the Box2D command ring, the spawn
 * command ring, each logic worker's entity message inbox, and the physics worker's contact, hit and joint-break event
 * rings), and so how long a session must run before one passes 2^31 - 1 and wraps negative.
 *
 * Opens a scene (source tree, headed by default), waits --skip-ms, reads each ring's WRITE word from the main thread
 * (window.scene: box2dHotFields' commandSab, contactSab, hitSab and jointBreakSab, buffers.spawnCommandRing,
 * buffers.messageInboxes), waits --record-ms, reads them again. Reports per ring: WRITE at the end, its rate (claims a second over the window), and the hours left before
 * 2^31 at that rate. Counts, not times: no sitting needed.
 *
 *   MSYS_NO_PATHCONV=1 node tests/bench/ringRateProbe.mjs --scene /demos/predatorScene/predatorScene.js \
 *     --scene-export PredatorScene --query crowd=2.5 [--skip-ms 10000] [--record-ms 20000] [--output path.json] [--headless]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from './benchChromium.mjs';
import { createStaticBenchmarkServer } from '../helpers/createStaticBenchmarkServer.mjs';

const repoRoot = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));

/** Runs in the page: each ring's WRITE word now, and the page's clock. null for a ring the scene does not have. */
function readWrites() {
  const s = window.scene;
  if (!s) return null;
  const word = (sab) => (sab instanceof SharedArrayBuffer ? Atomics.load(new Int32Array(sab), 0) : null);
  const inboxes = s.buffers?.messageInboxes;
  const box2d = s.box2dHotFields;
  return {
    at: performance.now(),
    box2dCommands: word(box2d?.commandSab),
    spawnCommands: word(s.buffers?.spawnCommandRing),
    messageInboxes: Array.isArray(inboxes) ? inboxes.map(word) : null,
    // The physics worker's event rings (one producer each, the readers keep their own cursors), the same Int32 count.
    box2dContacts: word(box2d?.contactSab),
    box2dHits: word(box2d?.hitSab),
    box2dJointBreaks: word(box2d?.jointBreakSab),
  };
}

async function main() {
  const argv = process.argv.slice(2);
  const opts = { query: [], skipMs: 10000, recordMs: 20000, output: null, headless: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--scene') opts.scene = argv[++i];
    else if (a === '--scene-export') opts.sceneExport = argv[++i];
    else if (a === '--query') opts.query.push(argv[++i]);
    else if (a === '--skip-ms') opts.skipMs = Number(argv[++i]);
    else if (a === '--record-ms') opts.recordMs = Number(argv[++i]);
    else if (a === '--output') opts.output = argv[++i];
    else if (a === '--headless') opts.headless = true;
  }
  if (!opts.scene || !opts.sceneExport) throw new Error('usage: --scene <path> --scene-export <Class> [--query k=v]');
  const server = await createStaticBenchmarkServer(repoRoot);
  const browser = await chromium.launch({ headless: opts.headless, args: ['--mute-audio'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    const errors = [];
    page.on('pageerror', (err) => errors.push(String(err)));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });
    const params = new URLSearchParams('src=1');
    for (const pair of opts.query) {
      for (const part of pair.split('&')) {
        const [k, v = ''] = part.split('=');
        params.set(k, v);
      }
    }
    await page.goto(`http://127.0.0.1:${server.port}/tests/bench/integratedWorkerBenchmark.html?${params}`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => Boolean(window.__WEED_BENCHMARK__), undefined, { timeout: 30000 });
    const total = opts.skipMs + opts.recordMs + 5000;
    const prepared = page.evaluate(({ scene, sceneExport, total }) => window.__WEED_BENCHMARK__.prepare({
      warmupMs: total, durationMs: 1000, sampleIntervalMs: 100, sceneModule: scene, sceneExport, canvasWidth: 1280, canvasHeight: 720,
    }), { scene: opts.scene, sceneExport: opts.sceneExport, total });
    prepared.catch((err) => errors.push(String(err)));
    await page.waitForFunction(() => Boolean(window.scene), undefined, { timeout: 90000 });
    await page.waitForTimeout(opts.skipMs);
    const a = await page.evaluate(readWrites);
    await page.waitForTimeout(opts.recordMs);
    const b = await page.evaluate(readWrites);
    if (!a || !b) throw new Error(`no window.scene to read (${errors[0] || 'no error'})`);
    const seconds = (b.at - a.at) / 1000;
    const ring = (from, to) => {
      if (from === null || to === null) return null;
      const perSecond = (to - from) / seconds;
      const hoursTo2p31 = perSecond > 0 ? (2 ** 31 - 1 - to) / perSecond / 3600 : null;
      return { write: to, perSecond: Math.round(perSecond * 10) / 10, hoursTo2p31: hoursTo2p31 === null ? null : Math.round(hoursTo2p31 * 10) / 10 };
    };
    const result = {
      box2dCommands: ring(a.box2dCommands, b.box2dCommands),
      spawnCommands: ring(a.spawnCommands, b.spawnCommands),
      messageInboxes: a.messageInboxes && b.messageInboxes ? a.messageInboxes.map((w, k) => ring(w, b.messageInboxes[k])) : null,
      box2dContacts: ring(a.box2dContacts, b.box2dContacts),
      box2dHits: ring(a.box2dHits, b.box2dHits),
      box2dJointBreaks: ring(a.box2dJointBreaks, b.box2dJointBreaks),
    };
    const report = { scene: opts.sceneExport, query: opts.query, skipMs: opts.skipMs, recordSeconds: Math.round(seconds * 10) / 10, result, errors: errors.slice(0, 10) };
    const text = JSON.stringify(report, null, 1);
    if (opts.output) {
      fs.mkdirSync(path.dirname(path.resolve(opts.output)), { recursive: true });
      fs.writeFileSync(opts.output, text);
    }
    console.log(text);
  } finally {
    await browser.close();
    await server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
