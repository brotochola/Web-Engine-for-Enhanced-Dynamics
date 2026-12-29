#!/usr/bin/env node
/**
 * Kernel (E-76 W4b): pre-render's sprite collect in WASM (wasm/preRenderCollect.c) against the JS loop it replaced
 * (tests/reference/preRenderCollectJs.mjs), on a real worker, 250 000 sprites, every column in one shared
 * memory (preRenderCollectKernel.mjs).
 *
 *   bunny     BunnyMark: skipCull, every sprite queued, the sprite query's list (copied into the memory)
 *   bunnyPosed  BunnyMark with every sprite turned and one in two lifted (z): the keyed header's POSE word sees both
 *             (E-687, E-688)
 *   holes     BunnyMark with one sprite in twenty dead, so the list's runs of consecutive ids are twenty long
 *   sparse    half of them dead, so four ids in a row are one time in eight
 *   cull      a straight camera at zoom 0.5 over a world five times the view: about a fifth queued
 *   turned    the same camera turned 0.4 rad (E-51's copy of the loop)
 *   predator  Predator's collect (Phase 4): 60 % of the sprites on bodies, their published pose interpolated,
 *             Y-sort on the foot line of anchors that are mostly not the feet; a straight camera over a world
 *             twice the view, about a quarter queued
 *
 * A small view of a large world, the sprite query's list walked (E-618), the sprites strewn over it in no order:
 *   far10, far50       10 % and 50 % of the sprites in view
 *   far10Rows          10 %, and the sprites in rows over the world, so whole stretches of the list are out of the view
 *   far10Holes         10 %, with half the sprites dead, so the list has few consecutive ids
 *   far10Bodies, far10SortY, far10Both, far50Both
 *                      the published poses interpolated, the Y-sort on the foot line, and the two
 *   far10Turned        10 %, the camera turned 0.4 rad
 *   all                every sprite in view, the cull on
 *   far10Sun, far10SunOwn, far10SunBoth, far10SunTurned
 *                      far10, far10Both and far10Turned under a low sun, every sprite a caster (in Own, one in four of a
 *                      frame of its own): the sprites past the view are asked for their shadows too
 *
 *   js    the JS collect (collectVisibleEntitiesJs) on the worker
 *   wasm  the shipped collectVisibleEntities, the kernel bound (_collectVisibleEntitiesWasm)
 *
 *   node tests/bench/runKernelVariants.mjs --script tests/bench/preRenderCollectWasmMicrobench.mjs --variants js,wasm --rounds 5
 *   node tests/bench/preRenderCollectWasmMicrobench.mjs --variant wasm [--scale 0.1] [--sprites n] [--skew 1]
 *     [--layout engine] [--cases bunny,holes] [--drawn 1] [--output path]
 *
 * --cases times those cases alone (all of them by default). --drawn 1 (E-702): after each collect, one entity's drawn pose
 * (preRenderWorker.js _drawnPose, the last row's entity), as a frame with one light, halo, attached decoration or child
 * asks it: what finding an entity's row of this frame costs on top of the collect.
 */
import { Query } from '../../src/core/query.js';
import { isCli, mulberry32, parseArgs, timeIt, warmNormalCompile, writeReport } from './microbenchHelpers.mjs';
import { loadWorker, quietly } from './workerHarness.mjs';
import { machineState, warmWasm } from './wasmKernelHelpers.mjs';
import { bindCollect, castShadows, collectMemory, useBodies, useFrameSizes, useSortY } from './preRenderCollectKernel.mjs';
import { collectVisibleEntitiesJs } from '../reference/preRenderCollectJs.mjs';

const ARGS = parseArgs();
const SCALE = Number(ARGS.scale ?? 1);
// --sprites sets the count exactly (262144 puts the columns a multiple of 4 KB apart); --skew 1 starts each
// column a cache line past its boundary (E-113).
const N = ARGS.sprites ? Number(ARGS.sprites) : Math.max(1024, Math.round(250000 * SCALE));
const SKEW = Number(ARGS.skew ?? 0) === 1;
// --layout engine (E-691): each column where a scene keeps it, by this tree's layouts (preRenderCollectKernel.mjs
// engineOffsets), so the same command in two trees times their layouts. --cases runs only the cases named.
const ENGINE = ARGS.layout === 'engine';
const DRAWN = Number(ARGS.drawn ?? 0) === 1;

const CASES = {
  bunny: { skipCull: true, rot: 0, zoom: 1, world: 1, list: true },
  bunnyPosed: { skipCull: true, rot: 0, zoom: 1, world: 1, list: true, posed: true },
  holes: { skipCull: true, rot: 0, zoom: 1, world: 1, list: true, dead: 0.05 },
  sparse: { skipCull: true, rot: 0, zoom: 1, world: 1, list: true, dead: 0.5 },
  cull: { skipCull: false, rot: 0, zoom: 0.5, world: 5, list: false },
  turned: { skipCull: false, rot: 0.4, zoom: 0.5, world: 5, list: false },
  predator: { skipCull: false, rot: 0, zoom: 1, world: 2, list: false, bodies: true, sortY: true },
  far10: { middle: true, skipCull: false, rot: 0, zoom: 1, world: 3.6, list: true },
  far50: { middle: true, skipCull: false, rot: 0, zoom: 1, world: 1.6, list: true },
  far10Rows: { middle: true, skipCull: false, rot: 0, zoom: 1, world: 3.6, list: true, rows: true },
  far10Holes: { middle: true, skipCull: false, rot: 0, zoom: 1, world: 3.6, list: true, dead: 0.5 },
  far10Bodies: { middle: true, skipCull: false, rot: 0, zoom: 1, world: 3.6, list: true, bodies: true },
  far10SortY: { middle: true, skipCull: false, rot: 0, zoom: 1, world: 3.6, list: true, sortY: true },
  far10Both: { middle: true, skipCull: false, rot: 0, zoom: 1, world: 3.6, list: true, bodies: true, sortY: true },
  far50Both: { middle: true, skipCull: false, rot: 0, zoom: 1, world: 1.6, list: true, bodies: true, sortY: true },
  far10Turned: { middle: true, skipCull: false, rot: 0.4, zoom: 1, world: 3.6, list: true },
  all: { middle: true, skipCull: false, rot: 0, zoom: 1, world: 1, list: true },
  far10Sun: { middle: true, skipCull: false, rot: 0, zoom: 1, world: 3.6, list: true, sun: true },
  far10SunOwn: { middle: true, skipCull: false, rot: 0, zoom: 1, world: 3.6, list: true, sun: true, own: true },
  far10SunBoth: { middle: true, skipCull: false, rot: 0, zoom: 1, world: 3.6, list: true, bodies: true, sortY: true, sun: true },
  far10SunTurned: { middle: true, skipCull: false, rot: 0.4, zoom: 1, world: 3.6, list: true, sun: true },
};

/** Predator's anchors: boids and clouds at the centre, people near the feet, rocks, grass at the feet. */
const ANCHORS = [[0.5, 0.5], [0.5, 0.5], [0.5, 0.98], [0.5, 0.66], [0.5, 1]];

export async function setupCollectKernel(caseName, seed = 0xb0b) {
  const c = CASES[caseName];
  const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  const m = collectMemory(pre, N, N, { skew: SKEW, engine: ENGINE });
  const v = m.views;
  const rng = mulberry32(seed);
  const w = 1920 * c.world;
  const h = 1080 * c.world;
  for (let i = 0; i < N; i++) {
    v.tActive[i] = 1;
    v.x[i] = 8 + rng() * (w - 16);
    v.y[i] = 8 + (c.rows ? i / N : rng()) * (h - 16);
    v.rotC[i] = 1;
    v.rotS[i] = 0;
    if (c.posed) {
      const a = rng() * 6.3;
      v.rotC[i] = Math.cos(a);
      v.rotS[i] = Math.sin(a);
      v.z[i] = rng() < 0.5 ? 0 : 1 + rng() * 40;
    }
    v.sActive[i] = 1;
    v.sVisible[i] = 1;
    v.halfW[i] = 13;
    v.halfH[i] = 18.5;
    v.sheet[i] = 1;
    v.anchorX[i] = 0.5;
    v.anchorY[i] = 0.5;
  }
  pre.cameraData = {};
  pre._querySpriteRenderer = null;
  pre.canvasWidth = 1920;
  pre.canvasHeight = 1080;
  pre.cullingRatio = 0.05;
  pre._skipCullMode = c.skipCull ? 1 : 0;
  pre.skipCull = c.skipCull;
  pre._frameCameraZoom = c.zoom;
  // The camera's corner: the older cases' view starts at the world's middle, the others' has its middle there.
  pre._frameCameraX = w / 2 - (c.middle ? 1920 / 2 : 0);
  pre._frameCameraY = h / 2 - (c.middle ? 1080 / 2 : 0);
  pre._frameCameraRot = c.rot;
  pre.renderQueueEnabled = true;
  pre._entitySortY = false;
  pre._collectEntityGlow = () => {};
  pre._poseX = null;
  pre._rbActive = null;
  if (c.bodies) {
    for (let i = 0; i < N; i++) {
      v.rb[i] = rng() < 0.6 ? 1 : 0;
      const a = rng() * 6.3;
      v.px[i] = v.x[i] + (rng() - 0.5) * 4;
      v.py[i] = v.y[i] + (rng() - 0.5) * 4;
      v.pc[i] = Math.cos(a);
      v.ps[i] = Math.sin(a);
      const a0 = rng() < 0.3 ? a : a + (rng() - 0.5) * 0.2;
      v.qx[i] = v.px[i] + (rng() - 0.5) * 4;
      v.qy[i] = v.py[i] + (rng() - 0.5) * 4;
      v.qc[i] = Math.cos(a0);
      v.qs[i] = Math.sin(a0);
    }
    useBodies(pre, m, { interpolate: true, alpha: 0.5 });
  }
  if (c.sortY) {
    const frames = v.frameW.length;
    for (let f = 0; f < frames; f++) {
      v.frameW[f] = 16 + ((rng() * 112) | 0);
      v.frameH[f] = 16 + ((rng() * 112) | 0);
    }
    for (let i = 0; i < N; i++) {
      const [ax, ay] = ANCHORS[(rng() * ANCHORS.length) | 0];
      v.anchorX[i] = ax;
      v.anchorY[i] = ay;
      v.scaleX[i] = 1;
      v.scaleY[i] = 1;
      v.inherit[i] = rng() < 0.5 ? 1 : 0;
      v.faceC[i] = 1;
      v.faceS[i] = 0;
      v.lastTexture[i] = (rng() * frames) | 0;
    }
    useSortY(pre, m, (i) => i % frames);
  }
  if (c.sun) {
    v.casts.fill(1);
    v.castH.fill(1);
    v.castAnchorX.fill(NaN);
    v.castAnchorY.fill(NaN);
    if (c.own) {
      v.frameW.fill(60);
      v.frameH.fill(120);
      v.scaleX.fill(1);
      v.scaleY.fill(1);
      useFrameSizes(pre, m);
      for (let i = 0; i < N; i++) v.castFrame[i] = rng() < 0.25 ? 1 + (i % 64) : 0;
    }
    // Two px a px of height, to the right and down; the view narrower than the cull's box as preRender.cullingRatio 0.05 leaves it.
    castShadows(pre, [1.8, 0.8, 0, 0, 1.4, 64, 22]);
  }
  // BunnyMark's sprite query lists every bunny (32-bit ids past 65 535); the other cases scan every index. A query
  // hands back an empty list, never null (the worker reads its length): with no ids both collects scan every index.
  const alive = mulberry32(seed ^ 0xdead);
  const ids = Uint32Array.from({ length: N }, (_, i) => i).filter(() => !c.dead || alive() >= c.dead);
  const noList = new Uint32Array(0);
  let listLength = ids.length;
  Query.queryActiveEntities = () => (c.list ? ids.subarray(0, listLength) : noList);
  const k = await bindCollect(m);

  // --drawn 1: the drawn pose of the last row's entity, after the collect.
  const drawnOut = new Float64Array(5);
  const drawn = () => {
    const n = pre._renderableCount;
    pre._drawnPose(n > 0 ? pre._renderableIndex[n - 1] : 0, drawnOut);
  };
  /** One collect of the first `items` entities into an empty collector. */
  const sized = (items, fn) => {
    pre._renderableCount = 0;
    // resetFrameCounters' reset of the rows indexed for _drawnPose, in a tree whose worker keeps that count (N-678).
    if (pre._rowsIndexedTo !== undefined) pre._rowsIndexedTo = 0;
    pre.visibleEntitiesCount = 0;
    listLength = Math.min(items, ids.length);
    pre.globalEntityCount = items;
    fn();
    if (DRAWN) drawn();
    pre.globalEntityCount = N;
    listLength = ids.length;
    return pre._renderableCount;
  };
  const js = (items = N) => sized(items, () => collectVisibleEntitiesJs(pre));
  const wasm = (items = N) => sized(items, () => { pre._collectWasm = k; pre.collectVisibleEntities(); });
  const hash = () => {
    let x = 2166136261;
    const n = pre._renderableCount;
    const columns = [v.oY, v.oType, v.oIndex, v.oX, v.oPy, v.oRc, v.oRs];
    if (DRAWN) columns.push(drawnOut);
    for (const a of columns) {
      const bytes = new Uint8Array(a.buffer, a.byteOffset, a === drawnOut ? a.byteLength : n * a.BYTES_PER_ELEMENT);
      for (let i = 0; i < bytes.length; i++) x = Math.imul(x ^ bytes[i], 16777619) >>> 0;
    }
    return Math.imul(x ^ pre.visibleEntitiesCount, 16777619) >>> 0;
  };
  return { pre, k, js, wasm, hash };
}

async function main() {
  const variant = String(ARGS.variant || 'js');
  if (!['js', 'wasm'].includes(variant)) throw new Error(`unknown variant ${variant}`);
  const cases = {};
  let checksum = 2166136261;
  let tier = null;
  const names = ARGS.cases ? String(ARGS.cases).split(',') : Object.keys(CASES);
  for (const name of names) if (!CASES[name]) throw new Error(`unknown case ${name}`);
  for (const name of names) {
    const s = await quietly(() => setupCollectKernel(name));
    const run = variant === 'wasm' ? s.wasm : s.js;
    const queued = run();
    checksum = Math.imul(checksum ^ s.hash(), 16777619) >>> 0;
    // Normal compiles, not OSR: short calls over the first 64 entities.
    if (variant === 'wasm') {
      const casting = CASES[name].sun ? 'Casting' : '';
      const fn = s.k[CASES[name].rot ? `collectSpritesTurned${casting}` : `collectSprites${casting}`];
      tier = await warmWasm(fn, () => run(64));
    }
    else warmNormalCompile(() => run(64));
    cases[name] = timeIt(`preRender collect ${variant} ${name}${DRAWN ? ' + drawn pose' : ''} (${N} sprites, ${queued} queued)`, () => run(), { iterations: 20, warmup: 5 });
    cases[name].queued = queued;
  }
  const report = {
    feature: 'preRender-collect-wasm',
    variant,
    functions: ['collectVisibleEntitiesJs', 'PreRenderWorker.collectVisibleEntities', 'preRenderCollect.collect_sprites', 'preRenderCollect.collect_sprites_turned'],
    n: N,
    layout: ENGINE ? 'engine' : SKEW ? 'skew' : 'lines',
    drawn: DRAWN,
    seed: 0xb0b,
    checksum,
    wasmTier: tier,
    machine: machineState(),
    cases,
  };
  if (ARGS.output) writeReport(String(ARGS.output), report);
  else {
    console.log(`checksum ${checksum}${tier ? ` tier ${tier}` : ''}`);
    for (const [name, c] of Object.entries(cases)) console.log(`  ${name}: ${c.opsPerSec.toFixed(1)} ops/s (${c.queued} queued)`);
  }
}

if (isCli(import.meta.url)) await main();
