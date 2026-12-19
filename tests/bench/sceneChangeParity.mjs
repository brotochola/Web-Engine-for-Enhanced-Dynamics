#!/usr/bin/env node
/**
 * SST-9: scene A loaded after other scenes in one engine must match A loaded in a fresh page: the same world after the
 * same lockstep frames (scene.hashActiveTransforms, hashLiquidFun, the active count) and the same picture.
 *
 * For each A of --a, a fresh page loads A and runs its lockstep frames (the lockstep catalog, lockstepVisualScenes.mjs:
 * manualStep, N injected 16.67 ms steps, the camera set as there); the reference. Then one page with `keepWorkers`
 * loads A, every B of --b, and A again, each run a few frames, and the last A runs its frames: it must match the
 * reference (a scene the catalog marks 'not-black', not the same world from run to run, must only draw and throw
 * nothing). --control runs the same chain with keepWorkers off too (each scene's workers made new): a failure there is
 * the game's or the page's state, not the kept workers'. Exits 1 on any mismatch, a page error or a black picture.
 *
 *   node tests/bench/sceneChangeParity.mjs [--a balls,oriented] [--b particles,water] [--steps 60] [--control]
 *     [--chromium /opt/pw-browsers/chromium] [--headed] [--bundle] [--keep-png dir]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from './benchChromium.mjs';
import { createStaticBenchmarkServer } from '../helpers/createStaticBenchmarkServer.mjs';
import { captureCanvasPng, diffPngs, verdictFromDiff, analyzePng } from '../helpers/visualPngCompare.mjs';
import { resolveLockstepScenes } from './lockstepVisualScenes.mjs';
import { parseArgs } from './microbenchHelpers.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const VIEWPORT = { width: 1280, height: 720 };

/** In the page: the engine, once a page. */
async function makeEngine({ keepWorkers }) {
  const { default: WEED } = await import('/src/index.js');
  if (typeof WEED.ensureEmbeddedSources === 'function') await WEED.ensureEmbeddedSources();
  const game = new WEED.GameEngine({ autoResize: false, canvasWidth: 1280, canvasHeight: 720, debug: false, keepWorkers });
  window.game = game;
  window.__parity = { WEED, game };
}

/** In the page: load `spec` in lockstep, wait for its world, run `steps` frames, return its state. */
async function loadAndRun({ spec, steps }) {
  const { WEED, game } = window.__parity;
  const ns = await import(spec.module);
  const SceneClass = ns[spec.exportName];
  if (!SceneClass.__parityManualStep) {
    SceneClass.config = { ...SceneClass.config, manualStep: true };
    SceneClass.__parityManualStep = true;
  }
  // A catalog entry with `backend` runs its scene on that renderer (balls-webgpu: the same world drawn by WebGPU).
  if (spec.backend) SceneClass.config = { ...SceneClass.config, renderer: { ...SceneClass.config.renderer, backend: spec.backend } };
  await game.loadScene(spec.module, { export: spec.exportName });
  const scene = game.currentScene;
  const { Camera, LiquidFun } = WEED;
  for (const id of ['particle-lab-panel', 'liquidfun-demo-hud']) {
    const el = document.getElementById(id);
    if (el) el.style.display = 'none';
  }
  Camera.setFree(false);
  if (Number.isFinite(spec.zoom) && spec.zoom > 0) Camera.setZoom(spec.zoom);
  Camera.centerOn(
    Number.isFinite(spec.centerX) ? spec.centerX : scene.config.worldWidth / 2,
    Number.isFinite(spec.centerY) ? spec.centerY : scene.config.worldHeight / 2,
  );
  const lf = () => {
    try {
      return LiquidFun.getParticleCount() | 0;
    } catch {
      return 0;
    }
  };
  if (spec.minActive > 0) {
    const deadline = performance.now() + 120000;
    let last = -1;
    let stable = 0;
    while (stable < 4) {
      const n = scene.countActiveTransforms();
      if (n >= spec.minActive && n === last) stable++;
      else {
        stable = 0;
        last = n;
      }
      if (performance.now() > deadline) throw new Error(`${spec.id}: ${n} active, ${spec.minActive} wanted`);
      await new Promise((r) => setTimeout(r, 16));
    }
  }
  await scene.stepFrames(steps, spec.dtMs);
  const deadline = performance.now() + 5000;
  while (spec.minLiquidFun > 0 && lf() < spec.minLiquidFun && performance.now() < deadline) await scene.stepFrame(spec.dtMs);
  // Every component's columns the page sees, hashed over the scene's entity slots (FNV-1a on their bytes).
  const componentHashes = {};
  for (const name of Object.keys(scene.componentPools || {}).sort()) {
    const C = scene.componentPools[name].ComponentClass;
    let h = 0x811c9dc5;
    for (const key of Object.keys(C).sort()) {
      const col = C[key];
      if (!ArrayBuffer.isView(col) || col.length === 0 || col.length > (1 << 24)) continue;
      const bytes = new Uint8Array(col.buffer, col.byteOffset, col.byteLength);
      for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 0x01000193);
    }
    componentHashes[name] = (h >>> 0).toString(16);
  }
  return {
    components: componentHashes,
    transforms: scene.hashActiveTransforms(),
    liquidFun: scene.hashLiquidFun(),
    active: scene.countActiveTransforms(),
    workersKept: scene.workersKept,
  };
}

async function openPage(browser, url, keepWorkers) {
  const page = await browser.newPage({ viewport: VIEWPORT });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    const t = m.text();
    if (m.type() === 'error' && !t.includes('Failed to load resource')) errors.push(t);
    if (m.type() === 'warning' && t.includes('kept for the next scene')) errors.push(t);
  });
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => document.body.dataset.benchmarkReady === 'true', undefined, { timeout: 60000 });
  await page.evaluate(makeEngine, { keepWorkers });
  return { page, errors };
}

async function main() {
  const args = parseArgs();
  const listOf = (v, d) => String(v || d).split(',').map((s) => s.trim()).filter(Boolean);
  const aScenes = resolveLockstepScenes(listOf(args.a, 'balls'));
  const bScenes = resolveLockstepScenes(listOf(args.b, 'particles'));
  const steps = Number(args.steps) || 60;
  const warmSteps = 5;
  const launch = { headless: !args.headed };
  if (args.chromium) launch.executablePath = String(args.chromium);
  const server = await createStaticBenchmarkServer(repoRoot);
  const url = `http://127.0.0.1:${server.port}/tests/bench/integratedWorkerBenchmark.html${args.bundle ? '' : '?src=1'}`;
  const browser = await chromium.launch(launch);
  const modes = args.control ? [true, false] : [true];
  let failed = false;
  try {
    for (const a of aScenes) {
      // The fresh loads, made as the comparison needs them: headless Chromium draws the same world in another way now
      // and then (balls' tints, about one load in three, the world's columns the same), so a picture that differs from
      // the first is compared with a second and a third fresh one before it fails.
      const refs = [];
      const freshRef = async () => {
        const ref = await openPage(browser, url, false);
        const state = await ref.page.evaluate(loadAndRun, { spec: a, steps });
        const png = await captureCanvasPng(ref.page);
        const look = await analyzePng(ref.page, png);
        await ref.page.evaluate(() => window.__parity.game.destroy());
        await ref.page.close();
        refs.push({ state, png, look, errors: ref.errors });
        return refs[refs.length - 1];
      };
      await freshRef();
      for (const keepWorkers of modes) {
        const chain = await openPage(browser, url, keepWorkers);
        await chain.page.evaluate(loadAndRun, { spec: a, steps: warmSteps });
        for (const b of bScenes) await chain.page.evaluate(loadAndRun, { spec: b, steps: warmSteps });
        const state = await chain.page.evaluate(loadAndRun, { spec: a, steps });
        const png = await captureCanvasPng(chain.page);
        let diff = null;
        let verdict = 'drift';
        let ref = null;
        for (let r = 0; r < 3 && verdict !== 'exact'; r++) {
          ref = r < refs.length ? refs[r] : await freshRef();
          diff = await diffPngs(chain.page, ref.png, png);
          verdict = verdictFromDiff({ black: ref.look.nonBlack === 0, ...diff });
        }
        await chain.page.evaluate(() => window.__parity.game.destroy());
        const refState = ref.state;
        const sameWorld =
          state.transforms.hash === refState.transforms.hash &&
          state.transforms.count === refState.transforms.count &&
          state.liquidFun.hash === refState.liquidFun.hash &&
          state.active === refState.active &&
          JSON.stringify(state.components) === JSON.stringify(refState.components);
        const errs = [...ref.errors, ...chain.errors];
        // A scene the catalog does not hold to one world (match 'not-black': Predator's three logic workers) must draw
        // something and throw nothing; the others the same world and the same picture.
        const look = await analyzePng(chain.page, png);
        const ok = errs.length === 0 && (a.match === 'not-black' ? look.nonBlack > 0 : sameWorld && verdict === 'exact');
        if (!ok) failed = true;
        console.log(
          `${ok ? 'OK  ' : 'FAIL'} ${a.id} after ${bScenes.map((b) => b.id).join(', ')} (keepWorkers ${keepWorkers}, ` +
            `${state.workersKept} workers kept): world ${sameWorld ? 'same' : `differs (${JSON.stringify(state)} vs ${JSON.stringify(refState)})`}, ` +
            `picture ${verdict} (${diff.differing} px differ, max ${diff.maxDelta}; ${refs.length} fresh load(s))`,
        );
        for (const e of errs.slice(0, 6)) console.log(`     ${e.slice(0, 300)}`);
        if (args['keep-png'] && verdict !== 'exact') {
          fs.mkdirSync(String(args['keep-png']), { recursive: true });
          fs.writeFileSync(path.join(String(args['keep-png']), `${a.id}-fresh.png`), ref.png);
          fs.writeFileSync(path.join(String(args['keep-png']), `${a.id}-after-${keepWorkers ? 'kept' : 'new'}.png`), png);
        }
        await chain.page.close();
      }
    }
  } finally {
    await browser.close();
    await server.close();
  }
  console.log(failed ? 'RESULT: FAILED' : 'RESULT: OK');
  if (failed) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
