#!/usr/bin/env node
/**
 * E-727: what pre-render rewrites a frame in animatedSpriteStressScene, counted in its worker and held against the clocks. A check,
 * not a timing: Chromium runs headless and draws nothing. Opens the scene once per case (source tree) and wraps the persist kernel
 * for `--frames` frames: the rows whose clock moved them to another frame, the rows repaired in the other queue buffer, the rows
 * gone over for their keys, the rows marked for Pixi. Fails when
 * - the frames the kernel left, or how many it moved, are not the clocks' (worked out here from the animations' columns);
 * - a frame that only moved animations the GPU picks went over the keys or marked a row (not held against sprites that walk and
 *   turn at once: a turn is a setter's change, which marks its row);
 * - a sprite whose frame the CPU gives (?tiled=) was not marked in a frame that moved it;
 * - a case whose sprites change nothing but their frames and places drew a frame that was no persist one.
 *
 *   node tests/bench/animatedSpriteCheck.mjs [--sprites 200000] [--frames 60] [--cases "moving=half&ysort=1|tiled=1"]
 */
import { chromium } from './benchChromium.mjs';
import { repoRoot } from './measureLib.mjs';
import { parseArgs } from './microbenchHelpers.mjs';
import { NO_DRAW_SOURCE } from './noDrawSource.mjs';
import { pageFaults } from './pageFaults.mjs';
import { createStaticBenchmarkServer } from '../helpers/createStaticBenchmarkServer.mjs';

const CASES = [
  '', 'playing=0', 'playing=1', 'moving=1', 'moving=half', 'moving=all', 'ysort=1&moving=half', 'tiled=1',
  'shadows=2000&lamps=64', 'directional=1', 'directional=1&moving=all',
];
/** Frames a scene draws before the count: its walkers all in the queue, and the persist path past its first hits. */
const SETTLE_FRAMES = 30;
/** Chromium without a window that makes no pixel, like the runner's --no-draw: the count is pre-render's. */
const CHROMIUM_ARGS = [
  '--mute-audio', '--disable-gl-drawing-for-tests', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
];

/** In pre-render's worker: counts every persist frame from now on. */
function startCounting() {
  const PERSIST_MISS = -1;
  const CLOCK_MASK = 0x3fffffff;
  const worker = self.preRenderWorker;
  const kernel = worker._emitWasm;
  const sprites = self.WEED.SpriteRenderer;
  const shown = worker.entityFrameIndex;
  const entities = shown.length;
  /** The frame of its clip sprite i's clock is at (src/util/animationClock.js's rule, worked out again here). */
  const clockFrame = (i, now) => {
    const clip = worker.proxyToGlobalAnim[sprites.spritesheetId[i]][sprites.animationState[i]];
    const count = worker.animationFrameCount[clip];
    const rate = sprites.animationRate[i];
    const ran = (now - sprites.animationStart[i]) & CLOCK_MASK;
    // A start a little ahead of this thread's clock has run nothing; a rate of 0 holds the frames its start column says.
    const units = rate > 0 ? Math.fround(Math.fround(ran > CLOCK_MASK - 0x10000 ? 0 : ran) * rate) >>> 0 : sprites.animationStart[i];
    return sprites.loop[i] === 1 ? units % count : Math.min(units, count - 1);
  };
  const counts = {
    firstFrame: worker.renderQueueFrame, frames: 0, hits: 0, rows: 0, moved: 0, repaired: 0, goneOver: 0, marked: 0,
    wrongFrames: 0, wrongMoves: 0, needlessWalks: 0, lostMarks: 0,
  };
  self.animatedSpriteCounts = counts;
  const before = new Uint16Array(entities);
  const real = kernel.persistFrame;
  kernel.persistFrame = (...args) => {
    before.set(shown);
    const others = real(...args);
    if (others === PERSIST_MISS) return others;
    const [, moved, repaired, wroteKeys, marked] = kernel.results;
    let changed = 0;
    let cpuGivenMoved = 0;
    let cpuGiven = 0;
    for (let i = 0; i < entities; i++) {
      if (sprites.isAnimated[i] === 0 || sprites.active[i] === 0) continue;
      const tiled = sprites.repeatX[i] !== 0;
      if (tiled) cpuGiven++;
      if (shown[i] !== clockFrame(i, worker._clockNow)) counts.wrongFrames++;
      if (shown[i] === before[i]) continue;
      changed++;
      if (tiled) cpuGivenMoved++;
    }
    counts.hits++;
    counts.rows = args[1];
    counts.moved += moved;
    counts.repaired += repaired;
    counts.goneOver += wroteKeys !== 0 ? args[1] : 0;
    counts.marked += marked;
    if (changed !== moved) counts.wrongMoves++;
    if (cpuGiven === 0 && (wroteKeys !== 0 || marked !== 0)) counts.needlessWalks++;
    if (marked < cpuGivenMoved) counts.lostMarks++;
    return others;
  };
}

/** The counts so far, with the frames drawn since. */
function readCounts() {
  return { ...self.animatedSpriteCounts, frames: self.preRenderWorker.renderQueueFrame - self.animatedSpriteCounts.firstFrame };
}

const args = parseArgs();
const sprites = Number(args.sprites ?? 200000);
const frames = Number(args.frames ?? 60);
const cases = args.cases === undefined ? CASES : String(args.cases === true ? '' : args.cases).split('|');

/** One case's counts, from a page of its own. */
async function countCase(browser, port, query) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = await pageFaults(page);
  try {
    await page.goto(`http://127.0.0.1:${port}/tests/bench/integratedWorkerBenchmark.html?src=1&sprites=${sprites}&${query}`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => Boolean(window.__WEED_BENCHMARK__), undefined, { timeout: 30000 });
    await page.evaluate(() => window.__WEED_BENCHMARK__.prepare({
      warmupMs: 1000, durationMs: 1000, sampleIntervalMs: 100, canvasWidth: 1280, canvasHeight: 720,
      sceneModule: '/tests/bench/stressScenes/animatedSpriteStressScene.js', sceneExport: 'AnimatedSpriteStressScene',
    }));
    const worker = page.workers().find((w) => w.url().includes('preRenderWorker'));
    if (!worker) throw new Error('no pre-render worker');
    /** Asks the worker every 100 ms, for half a minute at most, until it says `done`. */
    const until = async (ask, done) => {
      let answer = await worker.evaluate(ask);
      for (let tries = 0; tries < 300 && !done(answer); tries++) {
        await page.waitForTimeout(100);
        answer = await worker.evaluate(ask);
      }
      return answer;
    };
    await until(() => self.preRenderWorker.renderQueueFrame, (drawn) => drawn >= SETTLE_FRAMES);
    await worker.evaluate(startCounting);
    return { counts: await until(readCounts, (c) => c.frames >= frames), errors };
  } finally {
    await page.close();
  }
}

/** What is wrong with a case's counts: a line each. */
function faults(query, c) {
  const out = [];
  const setters = /directional=1.*moving=|moving=.*directional=1/.test(query);
  if (c.frames < frames) out.push(`only ${c.frames} frames drawn`);
  if (!setters && c.hits < c.frames - 1) out.push(`${c.frames - c.hits} of ${c.frames} frames were no persist frame`);
  if (c.wrongFrames > 0) out.push(`${c.wrongFrames} sprites not on their clock's frame`);
  if (c.wrongMoves > 0) out.push(`${c.wrongMoves} frames whose count of moved rows is not the sprites that changed`);
  if (!setters && c.needlessWalks > 0) out.push(`${c.needlessWalks} of ${c.hits} frames that only moved the GPU's animations went over every key`);
  if (c.lostMarks > 0) out.push(`${c.lostMarks} frames moved a sprite whose frame the CPU gives and did not mark it`);
  return out;
}

const server = await createStaticBenchmarkServer(repoRoot, 0, { append: { '/src/workers/pixiWorker.js': NO_DRAW_SOURCE } });
const browser = await chromium.launch({ headless: true, args: CHROMIUM_ARGS });
let failed = 0;
try {
  console.log(`${sprites} sprites; rows a persist frame:\n   moved  repaired  gone over  marked   persist/frames  case`);
  for (const query of cases) {
    const { counts: c, errors } = await countCase(browser, server.port, query);
    const each = (n) => String(c.hits > 0 ? Math.round(n / c.hits) : 0);
    console.log(`${each(c.moved).padStart(8)} ${each(c.repaired).padStart(9)} ${each(c.goneOver).padStart(10)} ${each(c.marked).padStart(7)} `
      + `${`${c.hits}/${c.frames}`.padStart(16)}  ${query || '(the scene alone)'}`);
    for (const fault of [...faults(query, c), ...errors]) {
      failed++;
      console.log(`          FAIL: ${fault}`);
    }
  }
} finally {
  await browser.close();
  await server.close();
}
console.log(failed === 0 ? 'ok' : `${failed} faults`);
process.exit(failed === 0 ? 0 : 1);
