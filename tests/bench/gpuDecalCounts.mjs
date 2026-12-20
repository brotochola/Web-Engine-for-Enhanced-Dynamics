#!/usr/bin/env node
/**
 * DX-GPUDECALS step 0, the design's own counts on today's GPU particle rings: what a scene would feed the landing draw
 * (docs/internal/GPU_DECALS_PLAN.md design 6), read from the rings' shared buffers on the main thread while the scene runs.
 * The counting is gpuDecalCounter.mjs; this file runs a scene under it (headed Chrome, the source, as
 * gpuParticleRingProbe.mjs does) and prints the report.
 *
 *   MSYS_NO_PATHCONV=1 node tests/bench/gpuDecalCounts.mjs --scene /demos/lpcBlastScene/lpcBlastScene.js \
 *       --scene-export LpcBlastScene --query "crowd=200&autoblast=400&mega=1" [--warmup-ms 8000] [--window-ms 30000]
 *   MSYS_NO_PATHCONV=1 node tests/bench/gpuDecalCounts.mjs --scene /tests/bench/stressScenes/landingDecalsScene.js \
 *       --scene-export LandingDecalsScene --query "drops=200000"
 *   MSYS_NO_PATHCONV=1 node tests/bench/gpuDecalCounts.mjs --scene /demos/predatorScene/predatorScene.js \
 *       --scene-export PredatorScene --query "crowd=2.5&light3d=1&hour=22"
 *   node tests/bench/gpuDecalCounts.mjs --selftest        Node only: a burst counted three ways, and checked against a recount
 *
 * --warmup-ms N (8000)   polled but not reported (the tiles' first claims still count, from the scene's start)
 * --window-ms N (30000)  the frames the report is over
 * --poll-ms N (20)       how often the page reads the rings; --budget-ms N (6): at most this much main-thread time a read (a mega
 *                        blast takes about 60 ms to count, so it is counted over several reads); the report says what it cost
 * --channel chrome|chromium (chrome)  the installed Chrome, or Playwright's Chromium (the counts do not depend on the GPU, the
 *                        scene's speed does: the lead's sitting names the one it runs on)
 * --root <dir>           serve another tree (a worktree of main) while this file's counter is injected into its page
 * --tile-size N / --world-width N / --world-height N   override the scene's config.particle.decalsTileSize and world
 * --ns-per-candidate X   the landing draw's cost a candidate (ns, gpuPassBench.mjs's landing case): the report then says what
 *                        the draw would take a frame in this scene, against the plan's gate of 0.5 ms on the GTX 1650
 * --output path          the report as JSON too
 *
 * Read: `candidates` (live STAY particles a frame: the landing draw's N), `quadrants` (N x k x k), `landings`,
 * `stayCalls`, `freshParticles` (the landing table's points), then `tiles`. A frame is 16.67 ms of the sim clock.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { benchWindowArgs } from './benchWindow.mjs';
import { DecalCounter } from './gpuDecalCounter.mjs';
import { checkDecalCounts } from './hypothesisProbes.mjs';
import { parseArgs } from './microbenchHelpers.mjs';

const repoRoot = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));

const fmt = (n, digits = 0) => (Number.isFinite(n) ? n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }).replace(/,/g, ' ') : String(n));
const stat = (d, digits = 0) => `mean ${fmt(d.mean, digits)}, p50 ${fmt(d.p50, digits)}, p99 ${fmt(d.p99, digits)}, most ${fmt(d.most, digits)}`;

/** The report as lines of text. */
export function formatReport(title, r, { nsPerCandidate = 0 } = {}) {
  const t = r.tiles;
  const c = r.calls;
  const lines = [];
  lines.push(`${title}: ${r.window.frames} frames (${fmt(r.window.seconds, 1)} s of sim time), ${t.tileSize}-px tiles, ${t.world} in the world`);
  lines.push(`  candidates, live STAY particles a frame (design: from read to last landing + 1 frame)`);
  lines.push(`    ${stat(r.candidates)}`);
  lines.push(`    listed from the first landing on (the first-landing bound at its best): ${stat(r.candidatesLandingOnward)}`);
  lines.push(`    listed as today's END_F has it (16 frames of hold): ${stat(r.candidatesToday)}`);
  lines.push(`  quadrants, candidates x k x k (mean k x k ${fmt(c.meanKSquared, 2)}, widest stamp ${fmt(c.widestStampPx)} px): ${stat(r.quadrants)}`);
  lines.push(`  landings a frame (${fmt(r.landings.perSecond)} a second, ${fmt(r.landings.framesOver0)} of ${fmt(r.landings.frames)} frames have one): ${stat(r.landings)}`);
  lines.push(`  STAY calls live a frame: ${stat(r.stayCalls)}`);
  lines.push(`  STAY calls first read a frame: ${stat(r.freshCalls, 1)}; their particles (the landing table's points): ${stat(r.freshParticles)}`);
  lines.push(
    `  STAY calls read ${fmt(c.stayCallsRead)}: ${fmt(c.particlesACall, 1)} particles a call (most ${fmt(c.particlesACallMost)}), ${fmt(c.withALanding)} land` +
      `, ${fmt(c.withNoLanding)} never, ${fmt(c.endless)} endless; first landing ${fmt(c.firstLandingAfterMs)} ms after the call (most ${fmt(c.firstLandingAfterMostMs)}), landings span ${fmt(c.landingSpanMs)} ms`,
  );
  lines.push(`  tiles: boxes (the call's MIN/MAX grown by its largest stamp) took ${fmt(t.boxTilesTakenByTheEnd)} of ${fmt(t.world)} by the end, ${fmt(t.boxTilesTakenBeforeTheWindow)} before the window;`);
  lines.push(`    something lands on ${fmt(t.landedOnByTheEnd)}; boxes took ${fmt(t.boxedNothingLandedOn)} that nothing lands on (${fmt(100 * t.boxedNothingLandedOnShare, 1)} % of those taken); lands outside any box: ${fmt(t.landedOnOutsideAnyBox)}`);
  lines.push(`    a call's box holds ${fmt(t.boxTilesACall, 1)} tiles (most ${fmt(t.boxTilesACallMost)})`);
  lines.push(`    new box tiles in a frame, in the window: ${stat(t.newBoxTilesAFrame, 1)}`);
  lines.push(`    the most new box tiles in one frame since the scene began: ${fmt(t.mostNewBoxTilesInAFrameSinceTheStart)} (at ${fmt(t.thatFrameWasAtSeconds, 1)} s)`);
  lines.push(
    `  read as lost: ${fmt(c.missed)} calls missed, ${fmt(c.lapped)} lapped, ${fmt(c.otherEpoch)} of an older epoch, ${fmt(c.endedBeforeRead)} over before read;` +
      ` ${fmt(c.stampsOfUnknownTexture)} stamps of a texture whose size was not known (a 32-px picture stood in)`,
  );
  lines.push(`  the counter: ${fmt(r.counter.polls)} polls, ${fmt(r.counter.pollMsTotal)} ms in all, ${fmt(r.counter.pollMsMost, 1)} ms the longest (main-thread time the scene does not spend)`);
  if (nsPerCandidate > 0) {
    const ms = (n) => (n * nsPerCandidate) / 1e6;
    lines.push(
      `  the landing draw at ${nsPerCandidate} ns a candidate (k x k = 4): mean ${fmt(ms(r.candidates.mean), 3)} ms, p99 ${fmt(ms(r.candidates.p99), 3)} ms, most ${fmt(ms(r.candidates.most), 3)} ms` +
        `; with the bound at its best: mean ${fmt(ms(r.candidatesLandingOnward.mean), 3)} ms, most ${fmt(ms(r.candidatesLandingOnward.most), 3)} ms; gate 0.5 ms on the GTX 1650`,
    );
  }
  return lines.join('\n');
}

/** Installed in the page: the counter (its module's text, imports made absolute), polling the rings. */
async function installInPage({ source, pollMs, budgetMs, overrides }) {
  // A module of a blob: URL resolves no relative or root-relative specifier, so the counter's imports name this origin.
  const url = URL.createObjectURL(new Blob([source.replaceAll('__ORIGIN__', location.origin)], { type: 'text/javascript' }));
  const { DecalCounter: Counter } = await import(url);
  const { GpuParticles } = await import('/src/core/gpuParticles.js');
  const { Time } = await import('/src/core/timeScale.js');
  const { SpriteSheetRegistry } = await import('/src/core/spriteSheetRegistry.js');
  const scene = window.__WEED_BENCHMARK__.getScene();
  const config = scene?.config ?? {};
  const particle = config.particle ?? {};
  const tileSize = overrides.tileSize || particle.decalsTileSize || 256;
  const worldWidth = overrides.worldWidth || config.worldWidth || 4096;
  const worldHeight = overrides.worldHeight || config.worldHeight || 4096;
  const atlas = SpriteSheetRegistry.atlas;
  // A decal texture's picture, as decalTexturesFrom reads it: an animation's first frame, or a single frame past them.
  const textureSize = atlas
    ? (id) => {
        if (!(id >= 0 && id < atlas.animationCount + atlas.frameCount)) return null;
        const frame = id < atlas.animationCount ? (atlas.framesIn(id) > 0 ? atlas.textureFrame[atlas.animationStart[id]] : -1) : id - atlas.animationCount;
        return frame < 0 ? null : { w: atlas.rect[frame * 4 + 2], h: atlas.rect[frame * 4 + 3] };
      }
    : null;
  const counter = new Counter({ tileSize, worldWidth, worldHeight, startMs: Time.simNowMs, textureSize });
  const poll = (budget = budgetMs) => counter.poll(GpuParticles.layers, Time.simNowMs, budget);
  const timer = setInterval(poll, pollMs);
  window.__decalCounts = {
    counter,
    stop: () => clearInterval(timer),
    now: () => Time.simNowMs,
    poll,
    info: { tileSize, worldWidth, worldHeight, decals: particle.decals !== false, textureSizes: atlas !== null },
  };
  return window.__decalCounts.info;
}

async function runScene(args) {
  const { chromium } = await import('./benchChromium.mjs');
  const { createStaticBenchmarkServer } = await import('../helpers/createStaticBenchmarkServer.mjs');
  const sceneModule = String(args.scene ?? '/tests/bench/stressScenes/landingDecalsScene.js');
  const sceneExport = String(args['scene-export'] ?? 'LandingDecalsScene');
  const query = typeof args.query === 'string' ? args.query.replace(/^\?/, '') : '';
  const warmupMs = Number(args['warmup-ms'] ?? 8000);
  const windowMs = Number(args['window-ms'] ?? 30000);
  const pollMs = Number(args['poll-ms'] ?? 20);
  const budgetMs = Number(args['budget-ms'] ?? 6);
  const serveRoot = args.root ? path.resolve(String(args.root)) : repoRoot;
  const channel = typeof args.channel === 'string' ? args.channel : 'chrome';
  const overrides = { tileSize: Number(args['tile-size'] ?? 0), worldWidth: Number(args['world-width'] ?? 0), worldHeight: Number(args['world-height'] ?? 0) };
  // The counter's text, its imports of src/ made absolute (the page names its origin): the page loads it as a module of its
  // own, over any tree served.
  const source = fs
    .readFileSync(path.join(repoRoot, 'tests/bench/gpuDecalCounter.mjs'), 'utf8')
    .split("from '../../src/")
    .join("from '__ORIGIN__/src/");

  const server = await createStaticBenchmarkServer(serveRoot);
  const url = `http://127.0.0.1:${server.port}/tests/bench/integratedWorkerBenchmark.html?src=1${query ? `&${query}` : ''}`;
  const launchArgs = [
    '--mute-audio',
    '--autoplay-policy=no-user-gesture-required',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    ...(os.platform() === 'win32' ? ['--disable-features=CalculateNativeWinOcclusion'] : []),
    ...benchWindowArgs(),
  ];
  const browser = await chromium.launch({ headless: false, ...(channel === 'chromium' ? {} : { channel }), args: launchArgs });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(180000);
    page.on('pageerror', (err) => console.error('[page error]', err));
    page.on('console', (msg) => {
      if (msg.type() === 'warning' || msg.type() === 'error') console.log(`[page ${msg.type()}] ${msg.text().slice(0, 300)}`);
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.__WEED_BENCHMARK__), undefined, { timeout: 30000 });
    // The scene is prepared (built, running); the benchmark's own warmup and window are not used: this tool's are.
    await page.evaluate(
      ({ m, e }) =>
        window.__WEED_BENCHMARK__.prepare({
          warmupMs: 1000,
          durationMs: 1000,
          sampleIntervalMs: 100,
          sceneModule: m,
          sceneExport: e,
          collectDetailedStats: false,
          collectGpuStats: false,
        }),
      { m: sceneModule, e: sceneExport },
    );
    const info = await page.evaluate(installInPage, { source, pollMs, budgetMs, overrides });
    console.log(`${sceneExport}${query ? ` ?${query}` : ''}: tile ${info.tileSize} px, world ${info.worldWidth} x ${info.worldHeight}, decals ${info.decals ? 'on' : 'OFF (a STAY particle despawns: nothing to count)'}, texture sizes ${info.textureSizes ? 'from the atlas' : 'unknown (32 px)'}`);
    await page.waitForTimeout(warmupMs);
    const from = await page.evaluate(() => window.__decalCounts.now());
    await page.waitForTimeout(windowMs);
    const result = await page.evaluate(
      ({ from: f }) => {
        const d = window.__decalCounts;
        d.stop();
        d.poll(Infinity); // what the budget left unread
        return d.counter.summary(f, d.now());
      },
      { from },
    );
    const channelName = channel === 'chromium' ? 'Playwright Chromium' : `installed ${channel}`;
    console.log(formatReport(`${sceneExport}${query ? ` ?${query}` : ''} (${channelName})`, result, { nsPerCandidate: Number(args['ns-per-candidate'] ?? 0) }));
    // hypothesisProbes.mjs's rule: a run that did not exercise the path is refused, not read as a small number.
    const verdict = checkDecalCounts(result, { decals: info.decals });
    console.log(`  probe: ${verdict.ok ? (verdict.weak ? 'OK, weak' : 'OK') : `REFUSED ${verdict.code}`}: ${verdict.detail}`);
    if (!verdict.ok) process.exitCode = 1;
    if (typeof args.output === 'string') {
      fs.mkdirSync(path.dirname(path.resolve(args.output)), { recursive: true });
      fs.writeFileSync(args.output, `${JSON.stringify({ scene: sceneModule, sceneExport, query, channel, warmupMs, windowMs, result, probe: verdict }, null, 2)}\n`);
      console.log(`wrote ${args.output}`);
    }
  } finally {
    await browser.close();
    await server.close();
  }
}

/** Node only: a few bursts on a ring as the emitter writes them, counted three ways and recounted from the rings. */
async function selfTest() {
  const [{ GpuParticles }, { Layer }, { ParticleEmitter }, { CLOCK_BYTES, Time }, { LAYER_KIND }, { seededRandom }, layout, landing, records] = await Promise.all([
    import('../../src/core/gpuParticles.js'),
    import('../../src/core/layer.js'),
    import('../../src/core/particleEmitter.js'),
    import('../../src/core/timeScale.js'),
    import('../../src/util/configDefaults.js'),
    import('../../src/util/utils.js'),
    import('../../src/util/gpuParticleLayout.js'),
    import('../../src/util/gpuParticleLanding.js'),
    import('../../src/util/gpuParticleRecord.js'),
  ]);
  const { GPU_CALL, GPU_CALL_WORDS, GPU_FRAME_MS, GPU_RECORD_FLOATS, GPU_REC, GPU_RECIPE, GPU_RECIPE_WORDS, GPU_RING } = layout;
  const layers = { drops: { kind: LAYER_KIND.PARTICLES, maxParticlesPerThread: 524288 } };
  Layer.reset();
  Layer.initializeFromConfig(layers, { decals: {}, castedShadows: {}, entities: {}, lighting: {} });
  GpuParticles.initializeFromConfig({ layers });
  GpuParticles.writerSlot = 0;
  const clockData = new SharedArrayBuffer(CLOCK_BYTES);
  new Float32Array(clockData, 0, 1)[0] = 1;
  Time.bind(clockData);
  Time._setSimNow(1000);
  globalThis.rng = seededRandom(0xdec, 'decal-counts');

  const W = 4096;
  const H = 2304;
  const TILE = 256;
  const options = { tileSize: TILE, worldWidth: W, worldHeight: H, startMs: 900, textureSize: () => ({ w: 24, h: 16 }), keepCalls: true };
  const once = new DecalCounter(options);
  const often = new DecalCounter(options);
  const sliced = new DecalCounter(options);
  const info = GpuParticles.layers.filter(Boolean)[0];
  const bursts = [
    { at: 1000, drops: 40000 },
    { at: 1100, drops: 24000 },
    { at: 1500, drops: 8000 },
  ];
  let emitted = 0;
  for (const burst of bursts) {
    Time._setSimNow(burst.at);
    for (let k = 0; k < burst.drops / 8; k++) {
      emitted += ParticleEmitter.emit({
        layer: 'drops', count: 8, x: 800 + rng() * 2400, y: 500 + rng() * 1300, z: { min: 10, max: 30 }, angleXY: { min: 0, max: Math.PI * 2 },
        speed: { min: 12, max: 72 }, vz: { min: 60, max: 240 }, gravity: 936, stayOnTheFloor: true, lifespan: 10000, scale: { min: 0.5, max: 0.9 },
        tint: 0xff2020, bounces: 2, bounciness: 0.4,
      });
      if (k % 500 === 0) often.poll(GpuParticles.layers, burst.at);
    }
    often.poll(GpuParticles.layers, burst.at);
  }
  once.poll(GpuParticles.layers, 1000);
  let slices = 1;
  while (!sliced.poll(GpuParticles.layers, 1000, 0.5) && slices < 100000) slices++;
  const failures = [];
  const check = (what, ok, detail = '') => {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? `: ${detail}` : ''}`);
    if (!ok) failures.push(what);
  };

  // A recount, straight from the rings: every particle's landing, and each call's span.
  const ring = info.rings[0];
  const rec = new Float32Array(records.GPU_RECORDS_MOST * GPU_RECORD_FLOATS);
  const recBits = new Uint32Array(rec.buffer);
  const out = new Float64Array(records.GPU_RECORDS_MOST * landing.GPU_LANDING_FIELDS);
  const perFrame = new Map();
  let lands = 0;
  let particles = 0;
  const calls = Atomics.load(ring.header, GPU_RING.CALLS) >>> 0;
  for (let call = 0; call < calls; call++) {
    const row = call & (ring.callRows - 1);
    const n = ring.callBits[row * GPU_CALL_WORDS + GPU_CALL.COUNT];
    for (let from = 0; from < n; from += records.GPU_RECORDS_MOST) {
      const take = Math.min(records.GPU_RECORDS_MOST, n - from);
      records.gpuParticleRecords(ring, row, from, take, rec, recBits, 0);
      landing.gpuParticleLandings(rec, recBits, take, out);
      particles += take;
      for (let k = 0; k < take; k++) {
        const age = out[k * landing.GPU_LANDING_FIELDS + landing.GPU_LANDING.AGE];
        if (age === Infinity) continue;
        lands++;
        const f = Math.floor((ring.epoch[0] + rec[k * GPU_RECORD_FLOATS + GPU_REC.BIRTH] + age) / GPU_FRAME_MS) - once.base;
        perFrame.set(f, (perFrame.get(f) ?? 0) + 1);
      }
    }
  }
  check('every particle was counted as a candidate by the calls', once.kept.reduce((s, c) => s + c.n, 0) === particles && particles === emitted, `${particles} particles, ${emitted} emitted`);
  const last = Math.max(...perFrame.keys());
  const summed = once.landings.plain(0, last + 5).reduce((a, b) => a + b, 0);
  check('landings counted equal the landings of a recount from the rings', summed === lands, `${summed} against ${lands}`);
  let same = true;
  for (const [f, n] of perFrame) if (once.landings.values[f] !== n) same = false;
  check('and in the same frames', same, `${perFrame.size} frames with a landing`);

  const wanted = new Float64Array(last + 8);
  for (const c of once.kept) for (let f = c.live; f <= Math.min(c.last, wanted.length - 1); f++) wanted[f] += c.n;
  const got = once.candidates.running(0, wanted.length - 1);
  check('the candidates a frame are the particles of the calls listed in it', got.every((v, f) => v === wanted[f]), `most ${Math.max(...got)}`);
  check('every call began in a frame the bursts were written in', once.kept.every((c) => [1000, 1100, 1500].some((t) => Math.floor(t / GPU_FRAME_MS) - once.base === c.first)));
  check('a call is listed until after its last landing', once.kept.every((c) => c.landing === 0 || c.end >= c.lastLands + GPU_FRAME_MS - 1e-6));
  check('and never past today\'s END_F', once.kept.every((c) => c.end <= c.todayEnd + 1e-6));
  const without = (x) => JSON.stringify({ ...x, counter: 0 });
  check('read in one poll or in many, the same counts', without(once.summary(1000, 4000)) === without(often.summary(1000, 4000)));
  check('and read in slices of half a millisecond', without(once.summary(1000, 4000)) === without(sliced.summary(1000, 4000)), `${slices} reads`);
  const s = once.summary(1000, 4000);
  check('no landing is outside the tiles its call\'s box takes', s.tiles.landedOnOutsideAnyBox === 0, `${s.tiles.landedOnByTheEnd} tiles landed on, ${s.tiles.boxTilesTakenByTheEnd} taken by boxes`);
  check('the window\'s landings are the run\'s', Math.round(s.landings.mean * s.window.frames) === lands, `${Math.round(s.landings.mean * s.window.frames)}`);
  check('the probe accepts a run that landed', checkDecalCounts(s, { decals: true }).ok, checkDecalCounts(s, { decals: true }).detail);
  const nothing = new DecalCounter(options).summary(1000, 4000);
  check('and refuses one that read no STAY call', checkDecalCounts(nothing, { decals: true }).code === 'NO_STAY_CALLS');
  check('and one with decals off', checkDecalCounts(s, { decals: false }).code === 'DECALS_OFF');
  check('and one that lost calls', checkDecalCounts({ ...s, calls: { ...s.calls, missed: 3 } }, { decals: true }).code === 'CALLS_LOST');
  check('and one whose window holds no landing', checkDecalCounts(once.summary(9000, 12000), { decals: true }).code === 'NO_LANDINGS');
  console.log(formatReport('selftest (3 bursts: 40 000, 24 000 and 8 000 drops, bounces 2)', s));
  console.log(`selfTest: ${failures.length === 0 ? 'all ok' : `${failures.length} FAILED`}`);
  if (failures.length > 0) process.exitCode = 1;
  GpuParticles.reset();
  Layer.reset();
  Time.unbind();
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());
if (isMain) {
  const args = parseArgs();
  if (args.selftest) await selfTest();
  else await runScene(args);
}
