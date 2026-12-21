#!/usr/bin/env node
/**
 * Kernel (E-76 W4a, E-112): pre-render's full emit of sprite rows (type 0) in WASM (wasm/preRenderEmit.c, in src/wasm/engine.wasm) against the shipped
 * PreRenderWorker.emitSpriteQueue, on a real worker with Predator's mix.
 *
 *   js    PreRenderWorker.emitSpriteQueue (shipped), as buildRenderQueue calls it on a frame its
 *         persist check missed: Y-sort on, the collect's poses already in the queue columns (E-98d)
 *   wasm  emit_rows, one call per frame; then the JS acts on the play-once ends, the warnings and
 *         the tiled flag it returns, as a product wrapper would
 *   wasmKeyed  the same with E-177's keyed frames on: SpriteRenderer.keyedDirty and the queue's key column bound, so
 *         the emit writes each sprite's key and takes its flag (every sprite flagged on the first frame, as spawns leave
 *         them)
 *   wasmKeyedV2  wasmKeyed with E-312's change frames bound (keyed frames v2): each call is the next queue frame, Pixi
 *         having drawn the one before, so a key is marked for a change after it (the same marks as wasmKeyed)
 *   wasmKeyedSkip  wasmKeyedV2 told nothing reads an unmarked row's statics (E-312 step 2, K_SKIP): their six columns
 *         are left as the frame before wrote them, the same values here (no setter runs), so the checksum holds
 *
 * The emit reads SpriteRenderer and ShadowCaster columns, pre-render's animation
 * state and collector, and the texture metadata; the kernel needs all of them in the memory it
 * imports. The render queue lives in a WebAssembly.Memory already (W9), so the bench builds one with
 * both queue buffers and room after them, moves every column the emit reads there and points the
 * views at it, as W4a would: the JS and the kernel read the same bytes. The kernel's texture tables
 * are flat copies of the worker's metadata (proxyToGlobalAnim[sheet][state], animationFrameCount and
 * animationFrameStart, the frame sizes): 256 states a sheet in a tree whose sprite ids are bytes; DX-ONEPATH decision 2,
 * the tree's own region sized from the metadata (preRenderEmitClient.js placeEmitTextureTables) where it has one.
 *
 * Predator's mix (counts of 2026-10-23): 13 500 of 17 600 entities on screen, people on seven proxy
 * sheets of civil1.json's 54 animations (2–13 frames, speed 0.15, 2 % play-once), the rest one-frame
 * props; shadow casters on every sprite; Y-sort on. (The 10 200 grass blades the emit wrote rows for until DX-GPUDECO
 * are drawn from the decorations' copy since; the queue keeps their room.)
 *
 * `--mix bunny` (WS-2): bunnyMarkRoamStressScene's mix instead, at its defaults: 100 000 one-frame bunnies of one
 * texture (no animation, anchor 0.5, a tint each, the sprite's own scale 1), spread over a world four views large, no
 * ShadowCaster (its columns unbound, as in a scene without the component), the queue sized as the scene sizes it; the
 * collector holds the bunnies in the view and its cull margin (preRender.cullingRatio 0.1 a side), in id order, as the
 * collect lists them. Every mix prints the share of its rows that sit in a plain run (WS-2's four rows: sprites of
 * consecutive ids, one texture and animation, not animated, no repeat, the same inherit), counted on the collector.
 *
 * One variant per process, through runKernelVariants.mjs, which rejects a variant whose checksum
 * differs; without --variant it times WEED_KERNEL_VARIANT when set, else wasm, the shipped kernel (runKernelsVsRev.mjs passes
 * no --variant, so `WEED_KERNEL_VARIANT=wasmKeyedSkip node tests/bench/runKernelsVsRev.mjs --vs <rev> --only preRenderWorker`
 * times the keyed emit against a revision: E-330's copy runs only on keyed frames). The checksum covers every queue column of every written row and the animation state
 * (frame, clock, last texture, bounds) after each of 45 frames, and for the keyed variants the key column.
 *
 *   node tests/bench/runKernelVariants.mjs --script tests/bench/preRenderEmitWasmMicrobench.mjs --variants js,wasm --rounds 5
 *   node tests/bench/runKernelVariants.mjs --script tests/bench/preRenderEmitWasmMicrobench.mjs --variants wasmKeyedSkip -- --mix bunny
 *   node tests/bench/preRenderEmitWasmMicrobench.mjs --variant wasm [--mix predator|bunny] [--scale 0.1] [--output path]
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { Transform } from '../../src/components/transform.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { ShadowCaster } from '../../src/components/shadowCaster.js';
import { computeBufferSize, RENDER_QUEUE_CAMERA_BYTES } from '../../src/render/renderQueueLayout.js';
import { DECORATION_Y_SORT_SCALE } from '../../src/util/configDefaults.js';
import { loadWasmKernel } from '../../src/util/wasmKernel.js';
import * as memoryMap from '../../src/util/wasmMemoryMap.js';
import { isCli, mulberry32, parseArgs, timeIt, warmNormalCompile, writeReport } from './microbenchHelpers.mjs';
import { bindPoseColumns, coreComponentData, emitSpec, initWorker, loadWorker } from './workerHarness.mjs';
import { machineState, warmWasm } from './wasmKernelHelpers.mjs';
import * as emitClient from '../../src/workers/preRenderEmitClient.js';
import { EMIT_SLOTS } from '../../src/wasm/kernelTables.js';
import { clockRate } from '../../src/util/animationClock.js';
import { installEmitJs } from '../reference/preRenderEmitJs.mjs';
import { createRenderQueueMemory } from '../../src/util/renderQueueMemory.js';
import { computeGpuQueueBufferSize } from '../../src/render/gpuQueueLayout.js';
import { gpuQueueCaps } from '../../src/render/gpuQueueLayout.js';

const repoRoot = path.resolve(import.meta.dirname, '../..');
const KERNEL_URL = pathToFileURL(path.join(repoRoot, 'src/wasm/engine.wasm'));

// --scale shrinks every count (a cache-resident population, a diagnostic; the verdict is at 1).
const ARGS = parseArgs();
const SCALE = Number(ARGS.scale ?? 1);
const MIX = String(ARGS.mix ?? 'predator');
if (MIX !== 'predator' && MIX !== 'bunny') throw new Error(`unknown mix ${MIX}`);
const BUNNY = MIX === 'bunny';
const N = Math.round((BUNNY ? 100000 : 17600) * SCALE);
const PEOPLE = BUNNY ? 0 : Math.round(16000 * SCALE);
const SPRITES_ON_SCREEN = 13500 / 17600;
// The queue's capacity: Predator's auto value (computeAutoMaxVisibleRenderables: 42 601 entity slots,
// 10 000 particles, 20 000 decorations, 2 × 2 048 bullet rows, 42 601 glow slots). --max-items
// changes it; a power of two spaces the float columns a multiple of 4 KB apart, and they alias. The bunny mix: the
// scene's maxVisibleRenderables (min(bunnies, ceil(bunnies x view x 3) + 1 024)).
const MAX_ITEMS = Number(ARGS['max-items'] ?? Math.max(1024, BUNNY ? Math.min(N, Math.ceil(N * 0.25 * 3) + 1024) : Math.round(119298 * SCALE)));
// The bunny mix's world: bunnyMarkRoamStressScene's at ?view=0.25 (1920 / sqrt(0.25) x 1080 / sqrt(0.25)).
const WORLD_W = BUNNY ? 3840 : 12000;
const WORLD_H = BUNNY ? 2160 : 8000;
/** The bunny mix's cull box: a 1920 x 1080 view on the world's centre at zoom 1, 10 % of the canvas a side. */
const BUNNY_VIEW = { minX: 960 - 192, maxX: 960 + 1920 + 192, minY: 540 - 108, maxY: 540 + 1080 + 108 };
/** The bunny mix's texture: the props sheet's 32 x 40 one-frame state (bunny.png is 26 x 37). */
const BUNNY_STATE = 3;
const DT = 1000 / 60;
const FRAMES = 45;
const SHEETS = 7;
const PROPS = [[128, 160], [192, 160], [48, 40], [32, 40]];
const GRASS = 4;
const PROXY_STATES = 256;
const DECLINED = 0xffffffff;
const { layoutRegions, NULL_GUARD_BYTES } = memoryMap;
/**
 * DX-ONEPATH decision 2: the tree lays the texture tables in one region sized from the metadata (per-sheet spans and
 * map); an older tree's are fixed, PROXY_STATES states a sheet.
 */
const TEXTURE_REGION = typeof emitClient.placeEmitTextureTables === 'function';

/** preRenderEmit.c's table, slot for slot. */
const SLOTS = EMIT_SLOTS;
const F_SORT_KEY = 1;
const F_Y_SORT = 2;
const F_TILES_DIRTY = 4;
const F_BOUNDS = 8;

/** The columns of each component the emit reads, moved into the memory. */
const SPRITE_COLUMNS = {
  sScaleX: 'scaleX', sScaleY: 'scaleY', sAlpha: 'alpha', sTint: 'tint', sAnchorX: 'anchorX', sAnchorY: 'anchorY',
  sInherit: 'inheritTransformRotation', sRotC: 'spriteRotC', sRotS: 'spriteRotS', sRepeatX: 'repeatX',
  sRepeatY: 'repeatY', sTileMode: 'tileMode', sTileOffU: 'tileOffsetU', sTileOffV: 'tileOffsetV',
  sHalfW: 'boundsHalfW', sHalfH: 'boundsHalfH', sSheet: 'spritesheetId', sAnim: 'animationState',
  sAnimated: 'isAnimated', sRate: 'animationRate', sLoop: 'loop', sZ: 'zIndex', sStart: 'animationStart',
};
/** DX-GPUANIM: the clock time of the first emit call; each call after it is a 1/60 s frame later. */
const CLOCK0 = 777777;
const CASTER_COLUMNS = { scActive: 'active', scH: 'heightMultiplier', scOffX: 'anchorOffsetX', scOffY: 'anchorOffsetY' };
/** The emit's queue columns, by the worker's field. */
const QUEUE_COLUMNS = {
  qX: 'renderQueueX', qY: 'renderQueueY', qScaleX: 'renderQueueScaleX', qScaleY: 'renderQueueScaleY',
  qRotC: 'renderQueueRotC', qRotS: 'renderQueueRotS', qAlpha: 'renderQueueAlpha', qTint: 'renderQueueTint',
  qTexture: 'renderQueueTextureId', qAnchorX: 'renderQueueAnchorX', qAnchorY: 'renderQueueAnchorY',
  qType: 'renderQueueType', qSortKey: 'renderQueueSortKey', qRepeatX: 'renderQueueRepeatX',
  qRepeatY: 'renderQueueRepeatY', qTileMode: 'renderQueueTileMode', qTileOffU: 'renderQueueTileOffsetU',
  qTileOffV: 'renderQueueTileOffsetV', qTileMulX: 'renderQueueTileMulX', qTileMulY: 'renderQueueTileMulY',
  qShadowH: 'renderQueueShadowH', qShadowOffX: 'renderQueueShadowOffX', qShadowOffY: 'renderQueueShadowOffY',
};

/**
 * Texture metadata shaped as Scene builds it: sheets 1–7 proxy civil1.json (one global animation per
 * sheet and animation), sheet 8 the props, then the grass blades and the builtin textures.
 */
function textureMetadata() {
  const civil = JSON.parse(fs.readFileSync(path.join(repoRoot, 'demos/img/civil1.json'), 'utf8'));
  const names = Object.keys(civil.animations);
  const animationFrameStart = [];
  const animationFrameCount = [];
  const widths = [];
  const heights = [];
  let offset = 0;
  const add = (frames, w, h) => {
    const g = animationFrameStart.length;
    animationFrameStart.push(offset);
    animationFrameCount.push(frames);
    for (let f = 0; f < frames; f++) {
      widths.push(w);
      heights.push(h);
    }
    offset += frames;
    return g;
  };
  const proxyToGlobalAnim = {};
  for (let s = 1; s <= SHEETS; s++) {
    proxyToGlobalAnim[s] = []; // a state's array, as buildTextureMetadata makes it
    names.forEach((name, local) => { proxyToGlobalAnim[s][local] = add(civil.animations[name].length, 64, 64); });
  }
  const propSheet = SHEETS + 1;
  proxyToGlobalAnim[propSheet] = [];
  PROPS.forEach(([w, h], local) => { proxyToGlobalAnim[propSheet][local] = add(1, w, h); });
  const grass = [];
  for (let k = 0; k < GRASS; k++) grass.push(add(1, 16, 24));
  const animationNameToIndex = {};
  for (const name of ['_lightHalo', '_whiteCircle', '_bulletTrail']) animationNameToIndex[name] = add(1, 64, 64);
  return {
    meta: {
      animationFrameStart,
      animationFrameCount,
      proxyToGlobalAnim,
      animationNameToIndex,
      totalFrames: offset,
      frameWidth: Uint16Array.from(widths),
      frameHeight: Uint16Array.from(heights),
    },
    names,
    propSheet,
    grass,
  };
}

/** Every region of the memory, from constants: the queue buffers, the moved columns, the tables. */
function regionList(tex) {
  const queueBytes = computeBufferSize(MAX_ITEMS);
  const list = [
    { name: 'guard', bytes: NULL_GUARD_BYTES },
    { name: 'queueA', bytes: queueBytes },
    { name: 'queueB', bytes: queueBytes },
  ];
  const col = (slot, Ctor, count) => list.push({ name: slot, bytes: Ctor.BYTES_PER_ELEMENT * count });
  for (const [slot, f] of Object.entries(SPRITE_COLUMNS)) col(slot, SpriteRenderer.ARRAY_SCHEMA[f], N);
  for (const [slot, f] of Object.entries(CASTER_COLUMNS)) col(slot, ShadowCaster.ARRAY_SCHEMA[f], N);
  col('aFrame', Uint16Array, N);
  col('aLastTex', Uint32Array, N);
  col('cType', Uint8Array, MAX_ITEMS);
  col('cIndex', Int32Array, MAX_ITEMS);
  col('cY', Float32Array, MAX_ITEMS);
  const nAnims = tex.meta.animationFrameStart.length;
  if (TEXTURE_REGION) {
    list.push({ name: 'tTextures', bytes: memoryMap.emitTextureTablesLayout(tex.meta).bytes });
  } else {
    col('tProxy', Int32Array, (tex.propSheet + 1) * PROXY_STATES);
    col('tFrameCount', Int32Array, nAnims);
    col('tFrameStart', Int32Array, nAnims);
    col('tFrameW', Uint16Array, tex.meta.totalFrames);
    col('tFrameH', Uint16Array, tex.meta.totalFrames);
  }
  col('rWarns', Uint32Array, 2 * MAX_ITEMS);
  // [collector row, queue row] pairs (W27), and the kernel's eight counts.
  col('rForeign', Uint32Array, 2 * MAX_ITEMS);
  col('rCounts', Uint32Array, 8);
  col('table', Uint32Array, SLOTS.length);
  // E-177: the sprites' keyed flags (bound only by the wasmKeyed variants).
  col('sKeyedDirty', Uint8Array, N);
  // E-312: each entity's change frames, statics and texture (bound only by wasmKeyedV2 and wasmKeyedSkip); N-238: and
  // the last frame it was emitted in, three u32 an entity (a kernel from before, two an entity, uses two thirds).
  col('kChange', Uint32Array, 3 * N);
  // N-677: Transform.lifeEnd, the frame each slot's life last ended in (a tree whose emit checks it binds it, as a scene
  // does).
  if (SLOTS.includes('tLifeEnd')) col('tLifeEnd', Int32Array, N);
  return list.map((r) => ({ ...r, owner: 'preRender' }));
}

/** A view of the same kind as `from` at region `name`, holding its first `count` values. */
function moved(buffer, regions, name, from, count) {
  const view = new from.constructor(buffer, regions[name].byte, count);
  view.set(from.subarray(0, count));
  return view;
}

export async function setupEmitKernel(opts = {}) {
  const seed = opts.seed ?? 0x5e1d;
  const tex = textureMetadata();
  const layout = layoutRegions(regionList(tex));
  const memory = new WebAssembly.Memory({ initial: layout.pages, maximum: layout.pages, shared: true });
  const buffer = memory.buffer;
  const regions = layout.regions;

  const buffers = { componentData: coreComponentData(N) };
  buffers.componentData.ShadowCaster = new SharedArrayBuffer(ShadowCaster.getBufferSize(N));
  const worker = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  // The JS emit the kernel replaced, for the js variant (tests/reference).
  installEmitJs(worker);
  // Pre-render boots only on a render-queue memory with the emit's regions (close-out group B): a small one of the
  // engine's layout, for the boot; the columns then move into this bench's own memory below, where both variants run.
  const bootCaps = gpuQueueCaps(MAX_ITEMS, { enabled: false });
  const boot = createRenderQueueMemory(MAX_ITEMS, computeBufferSize(MAX_ITEMS), computeGpuQueueBufferSize(bootCaps), emitSpec(N));
  await initWorker(worker, {
    config: {
      worldWidth: WORLD_W,
      worldHeight: WORLD_H,
      canvasWidth: 1920,
      canvasHeight: 1080,
      preRender: { interpolation: false, skipCull: false },
      renderer: { ySort: true },
      debug: { collectDetailedStats: false },
    },
    globalEntityCount: N,
    buffers,
    extra: {
      textureMetadata: tex.meta,
      renderQueueMemory: boot.memory,
      renderQueueLayout: boot.layout,
      renderQueue: {
        maxItems: MAX_ITEMS,
        sync: new SharedArrayBuffer(12),
        dataA: buffer,
        dataAByte: regions.queueA.byte,
        dataB: buffer,
        dataBByte: regions.queueB.byte,
        cameraA: new SharedArrayBuffer(RENDER_QUEUE_CAMERA_BYTES),
        cameraB: new SharedArrayBuffer(RENDER_QUEUE_CAMERA_BYTES),
        entityTextureData: new SharedArrayBuffer(N * 4),
      },
    },
  });
  bindPoseColumns(N);
  if (worker.renderQueueX.buffer !== buffer) throw new Error('the queue is not in the kernel memory');
  // The kernel runs on this bench's memory (emit_rows below); the worker's emitSpriteQueue is the JS reference.
  worker._emitWasm = null;

  // Move every column the emit reads; both variants read them there.
  for (const [slot, f] of Object.entries(SPRITE_COLUMNS)) SpriteRenderer[f] = moved(buffer, regions, slot, SpriteRenderer[f], N);
  for (const [slot, f] of Object.entries(CASTER_COLUMNS)) ShadowCaster[f] = moved(buffer, regions, slot, ShadowCaster[f], N);
  worker.entityFrameIndex = moved(buffer, regions, 'aFrame', worker.entityFrameIndex, N);
  worker.entityLastTextureId = moved(buffer, regions, 'aLastTex', worker.entityLastTextureId, N);
  worker._renderableType = moved(buffer, regions, 'cType', worker._renderableType, MAX_ITEMS);
  worker._renderableIndex = moved(buffer, regions, 'cIndex', worker._renderableIndex, MAX_ITEMS);
  worker._renderableY = moved(buffer, regions, 'cY', worker._renderableY, MAX_ITEMS);
  // N-677: no slot's life ended in the frame emitted (the column zeros, the frame 1): every row checked, none hidden.
  if (SLOTS.includes('tLifeEnd')) {
    Transform.lifeEnd = new Int32Array(buffer, regions.tLifeEnd.byte, N);
    worker._drawFrame = 1;
  }

  // Predator's mix.
  const rng = mulberry32(seed);
  const sr = SpriteRenderer;
  const walk = ['walk_up', 'walk_left', 'walk_down', 'walk_right'].map((a) => tex.names.indexOf(a));
  const idle = ['idle_up', 'idle_left', 'idle_down', 'idle_right'].map((a) => tex.names.indexOf(a));
  const hurt = tex.names.indexOf('hurt');
  const frameIndex = worker.entityFrameIndex;
  if (BUNNY) {
    for (let i = 0; i < N; i++) {
      Transform.x[i] = rng() * WORLD_W;
      Transform.y[i] = rng() * WORLD_H;
      Transform.rotC[i] = 1;
      Transform.rotS[i] = 0;
      sr.active[i] = 1;
      sr.renderVisible[i] = 1;
      sr.scaleX[i] = 1;
      sr.scaleY[i] = 1;
      sr.alpha[i] = 1;
      sr.tint[i] = (rng() * 0xffffff) | 0;
      sr.anchorX[i] = 0.5;
      sr.anchorY[i] = 0.5;
      sr.inheritTransformRotation[i] = 1;
      sr.spriteRotC[i] = 1;
      sr.spriteRotS[i] = 0;
      sr.spritesheetId[i] = tex.propSheet;
      sr.animationState[i] = BUNNY_STATE;
      sr.isAnimated[i] = 0;
      sr.animationSpeed[i] = 0.2;
      sr.animationRate[i] = clockRate(0.2);
      sr.loop[i] = 1;
      ShadowCaster.active[i] = 0;
    }
  }
  for (let i = BUNNY ? N : 0; i < N; i++) {
    const person = i < PEOPLE;
    Transform.x[i] = 8 + rng() * (WORLD_W - 16);
    Transform.y[i] = 8 + rng() * (WORLD_H - 16);
    Transform.rotC[i] = 1;
    Transform.rotS[i] = 0;
    sr.active[i] = 1;
    sr.renderVisible[i] = 1;
    const s = person ? 0.9 + rng() * 0.2 : 0.6 + rng() * 0.8;
    sr.scaleX[i] = s;
    sr.scaleY[i] = s;
    sr.alpha[i] = 1;
    sr.tint[i] = person ? 0xffffff : 0xe8e8e8;
    sr.anchorX[i] = 0.5;
    sr.anchorY[i] = person ? 0.98 : 1;
    sr.inheritTransformRotation[i] = 1;
    sr.spriteRotC[i] = 1;
    sr.spriteRotS[i] = 0;
    if (person) {
      const r = rng();
      const playOnce = r < 0.02;
      const anim = playOnce ? hurt : r < 0.62 ? walk[i & 3] : r < 0.92 ? idle[i & 3] : Math.floor(rng() * tex.names.length);
      sr.spritesheetId[i] = 1 + (i % SHEETS);
      sr.animationState[i] = anim;
      sr.isAnimated[i] = 1;
      sr.animationSpeed[i] = 0.15;
      sr.animationRate[i] = clockRate(0.15);
      sr.loop[i] = playOnce ? 0 : 1;
      const frames = tex.meta.animationFrameCount[tex.meta.proxyToGlobalAnim[sr.spritesheetId[i]][anim]];
      frameIndex[i] = Math.floor(rng() * frames);
      // DX-GPUANIM: a stamp up to 4 s back (the draw the old clock's phase took).
      sr.animationStart[i] = (CLOCK0 - Math.floor(rng() * 4000)) & 0x3fffffff;
    } else {
      sr.spritesheetId[i] = tex.propSheet;
      sr.animationState[i] = i % PROPS.length;
      sr.isAnimated[i] = 0;
      sr.animationSpeed[i] = 0.2;
      sr.animationRate[i] = clockRate(0.2);
      sr.loop[i] = 1;
    }
    ShadowCaster.active[i] = 1;
    ShadowCaster.heightMultiplier[i] = 1;
    ShadowCaster.anchorOffsetX[i] = 0;
    ShadowCaster.anchorOffsetY[i] = 0;
  }
  // The collector after collectVisibleEntities, poses in the queue (E-98d).
  const cType = worker._renderableType;
  const cIndex = worker._renderableIndex;
  const cY = worker._renderableY;
  const qX = worker.renderQueueX;
  const qY = worker.renderQueueY;
  const qRotC = worker.renderQueueRotC;
  const qRotS = worker.renderQueueRotS;
  const qZ = worker.renderQueueZ;
  let count = 0;
  let sprites = 0;
  const inView = BUNNY
    ? (i) => Transform.x[i] > BUNNY_VIEW.minX && Transform.x[i] < BUNNY_VIEW.maxX
      && Transform.y[i] > BUNNY_VIEW.minY && Transform.y[i] < BUNNY_VIEW.maxY
    : () => rng() < SPRITES_ON_SCREEN;
  for (let i = 0; i < N; i++) {
    if (!inView(i)) continue;
    cType[count] = 0;
    cIndex[count] = i;
    cY[count] = Math.round(Transform.y[i]) * DECORATION_Y_SORT_SCALE;
    qX[count] = Transform.x[i];
    qY[count] = Transform.y[i];
    qRotC[count] = Transform.rotC[i];
    qRotS[count] = Transform.rotS[i];
    count++;
    sprites++;
  }
  const plainShare = plainRunShare(cType, cIndex, count, frameIndex, tex.meta);

  // The kernel's tables: flat copies of the worker's texture metadata.
  const meta = tex.meta;
  const nAnims = meta.animationFrameStart.length;
  let textureSlots = null;
  if (TEXTURE_REGION) {
    textureSlots = emitClient.placeEmitTextureTables(buffer, regions.tTextures.byte, regions.tTextures.bytes, meta);
    if (textureSlots === null) throw new Error('the texture tables do not fit their region');
  } else {
    const proxy = new Int32Array(buffer, regions.tProxy.byte, (tex.propSheet + 1) * PROXY_STATES).fill(-1);
    for (const [sheet, states] of Object.entries(meta.proxyToGlobalAnim)) {
      for (const [state, g] of Object.entries(states)) proxy[Number(sheet) * PROXY_STATES + Number(state)] = g;
    }
    new Int32Array(buffer, regions.tFrameCount.byte, nAnims).set(meta.animationFrameCount);
    new Int32Array(buffer, regions.tFrameStart.byte, nAnims).set(meta.animationFrameStart);
    new Uint16Array(buffer, regions.tFrameW.byte, meta.totalFrames).set(meta.frameWidth);
    new Uint16Array(buffer, regions.tFrameH.byte, meta.totalFrames).set(meta.frameHeight);
  }

  const t = new Uint32Array(buffer, regions.table.byte, SLOTS.length);
  const at = (slot, value) => {
    const k = SLOTS.indexOf(slot);
    if (k < 0) throw new Error(`no slot ${slot}`);
    t[k] = value;
  };
  const tables = TEXTURE_REGION ? [] : ['tProxy', 'tFrameCount', 'tFrameStart', 'tFrameW', 'tFrameH'];
  // The bunny mix has no ShadowCaster: its slots stay 0, as the client leaves them for a scene without it.
  for (const name of ['cType', 'cIndex', 'cY', 'aFrame', 'aLastTex', ...tables, 'rWarns', 'rForeign', 'rCounts',
    ...Object.keys(SPRITE_COLUMNS), ...(BUNNY ? [] : Object.keys(CASTER_COLUMNS))]) {
    at(name, regions[name].byte);
  }
  if (textureSlots !== null) for (const [slot, value] of Object.entries(textureSlots)) at(slot, value);
  for (const [slot, field] of Object.entries(QUEUE_COLUMNS)) {
    const view = worker[field];
    at(slot, view && view.buffer === buffer ? view.byteOffset : 0);
  }
  at('stashX', qX.byteOffset);
  at('stashY', qY.byteOffset);
  at('stashRc', qRotC.byteOffset);
  at('stashRs', qRotS.byteOffset);
  if (SLOTS.includes('tLifeEnd')) {
    at('tLifeEnd', regions.tLifeEnd.byte);
    at('eDrawFrame', 1);
  }
  if (textureSlots === null) {
    at('tSheets', tex.propSheet + 1);
    at('tAnims', nAnims);
    at('tFrames', meta.totalFrames);
  }
  if (opts.keyed) {
    if (!SLOTS.includes('sKeyedDirty')) throw new Error('this tree has no keyed frames');
    SpriteRenderer.keyedDirty = moved(buffer, regions, 'sKeyedDirty', new Uint8Array(N).fill(1), N);
    at('sKeyedDirty', regions.sKeyedDirty.byte);
    at('qKey', worker.renderQueueKey.byteOffset);
    // DX-GPUANIM phase 4: the keyed queue's animation records, where this tree writes them (as the scene's keyed frames do).
    if (SLOTS.includes('qAnimWord') && worker.renderQueueAnimWord && worker.renderQueueAnimWord.buffer === buffer) {
      at('qAnimStart', worker.renderQueueAnimStart.byteOffset);
      at('qAnimWord', worker.renderQueueAnimWord.byteOffset);
    }
  }
  // E-312: the change frames, and the frames each call writes and counts its marks from.
  let keyFrame = 0;
  if (opts.keyFrames) {
    if (!SLOTS.includes('kChange')) throw new Error('this tree has no keyed frames v2 (E-312)');
    if (opts.keySkip && !SLOTS.includes('kSkip')) throw new Error('this tree has no K_SKIP (E-312 step 2)');
    at('kChange', regions.kChange.byte);
  }
  const nextKeyFrame = () => {
    keyFrame++;
    at('kFrame', keyFrame);
    at('kSince', keyFrame - 1);
    if (opts.keySkip) at('kSkip', keyFrame > 1 ? 1 : 0);
  };

  const source = () => worker._fillEmitSource(count, MAX_ITEMS, cY, cType, cIndex, qX, qY, qRotC, qRotS, qZ, false, true, true);
  source();
  // DX-GPUANIM: each emit call a frame later on the clock, the same sequence for every variant.
  let calls = 0;
  const tick = () => {
    const now = (CLOCK0 + Math.floor(calls++ * DT)) & 0x3fffffff;
    worker._clockNow = now;
    at('clockNow', now);
  };
  const emitJsRaw = () => worker.emitSpriteQueue(DT, worker._emitSource);
  const emitJs = () => {
    tick();
    return emitJsRaw();
  };

  const { emit_rows: emitRows } = await loadWasmKernel('preRenderEmit', KERNEL_URL, memory, ['emit_rows']);
  const results = new Uint32Array(buffer, regions.rCounts.byte, 4);
  const flags = () => F_SORT_KEY | F_Y_SORT | F_BOUNDS
    | (worker.renderQueueTileMode !== null && worker._tiledTileColumns.has(worker.renderQueueTileMode) ? F_TILES_DIRTY : 0);
  let declined = 0;
  /** What a product wrapper does around the kernel: the JS emit when declined, then the warnings. */
  const emitWasm = (rows = count) => {
    if (opts.keyFrames) nextKeyFrame();
    tick();
    const written = emitRows(regions.table.byte, rows, MAX_ITEMS, flags(), DT / 1000, worker._zBand) >>> 0;
    if (written === DECLINED) {
      declined++;
      return emitJsRaw();
    }
    if (results[1] > 0) throw new Error(`${results[1]} missing textures in a fixture that has them all`);
    if (results[2] && worker.renderQueueTileMode !== null) worker._tiledTileColumns.add(worker.renderQueueTileMode);
    return written;
  };

  // The keyed variants hash the key column too (the marks the keyed emit writes); the others do not bind it.
  const hashed = [
    ...Object.values(QUEUE_COLUMNS).map((f) => worker[f]).filter(Boolean),
    ...(opts.keyed ? [worker.renderQueueKey] : []),
    ...(opts.keyed && worker.renderQueueAnimWord && worker.renderQueueAnimWord.length > 0
      ? [worker.renderQueueAnimStart, worker.renderQueueAnimWord] : []),
  ];
  const state = [frameIndex, worker.entityLastTextureId, sr.boundsHalfW, sr.boundsHalfH];
  // By value, each element a u32 (a float32 its bits): a column's width (B3: the frame ids u16 -> u32) leaves the sum.
  // No frame (0xffff before B3, 0xffffff since) hashes as one value in the texture columns.
  const textures = new Set([worker.renderQueueTextureId, worker.entityLastTextureId]);
  function hashFrame(h, written) {
    for (const c of hashed) h = hashValues(h, c, written, textures.has(c));
    for (const a of state) h = hashValues(h, a, a.length, textures.has(a));
    return h;
  }

  return {
    worker, count, sprites, source, emitJs, emitWasm, emitRows, hashFrame, plainShare,
    declined: () => declined, tableByte: regions.table.byte,
  };
}

/**
 * WS-2's premise: the share of the collector's rows that sit in a plain run, taken greedily from row 0 (an upper bound
 * for a walk that backs off after a failed try). A run is four rows i .. i + 3 of sprites of ids e .. e + 3, none
 * animated nor repeating, of one sheet and animation that the tables know, each frame under its animation's count, all
 * four with the same inherit. The keyed flags (0 for all after the first frame: nothing here calls a setter), the
 * last texture (the one computed, from the second frame on) and the statics decision (one per frame on these mixes)
 * hold for every row of either mix, so they leave the count.
 */
function plainRunShare(cType, cIndex, count, frameIndex, meta) {
  const sr = SpriteRenderer;
  const plain = (i) => {
    const e = cIndex[i];
    const sheet = sr.spritesheetId[e];
    const anim = sr.animationState[e];
    const g = meta.proxyToGlobalAnim[sheet]?.[anim];
    if (g === undefined || g < 0 || g >= meta.animationFrameCount.length) return false;
    const frames = meta.animationFrameCount[g];
    for (let k = 0; k < 4; k++) {
      const id = e + k;
      if (cType[i + k] !== 0 || cIndex[i + k] !== id) return false;
      if (sr.isAnimated[id] !== 0 || sr.repeatX[id] !== 0 || sr.repeatY[id] !== 0) return false;
      if (sr.spritesheetId[id] !== sheet || sr.animationState[id] !== anim) return false;
      if (sr.inheritTransformRotation[id] !== sr.inheritTransformRotation[e] || frameIndex[id] >= frames) return false;
    }
    return true;
  };
  let inRuns = 0;
  let i = 0;
  while (i < count) {
    if (count - i >= 4 && plain(i)) {
      inRuns += 4;
      i += 4;
    } else {
      i++;
    }
  }
  return count > 0 ? inRuns / count : 0;
}

function hashBytes(h, bytes) {
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 16777619) >>> 0;
  return h;
}

function hashValues(h, a, n, texture = false) {
  if (a instanceof Float64Array) return hashBytes(h, new Uint8Array(a.buffer, a.byteOffset, n * 8));
  const v = a instanceof Float32Array ? new Uint32Array(a.buffer, a.byteOffset, n) : a;
  for (let i = 0; i < n; i++) {
    const x = v[i] >>> 0;
    h = Math.imul(h ^ (texture && (x === 0xffff || x === 0xffffff) ? 0xffffffff : x), 16777619) >>> 0;
  }
  return h;
}

async function main() {
  const args = parseArgs();
  const variant = String(args.variant || process.env.WEED_KERNEL_VARIANT || 'wasm');
  if (!['js', 'wasm', 'wasmKeyed', 'wasmKeyedV2', 'wasmKeyedSkip'].includes(variant)) throw new Error(`unknown variant ${variant}`);
  const kernel = variant !== 'js';
  const k = await setupEmitKernel({
    seed: Number(args.seed ?? 0x5e1d), keyed: variant.startsWith('wasmKeyed'),
    keyFrames: variant === 'wasmKeyedV2' || variant === 'wasmKeyedSkip', keySkip: variant === 'wasmKeyedSkip',
  });
  const emit = kernel ? () => k.emitWasm() : () => k.emitJs();

  // 45 frames from the fixture's state: the animation clocks advance, play-once sprites end.
  let checksum = 2166136261;
  let written = 0;
  for (let f = 0; f < FRAMES; f++) {
    written = emit();
    checksum = Math.imul(checksum ^ written, 16777619) >>> 0;
    checksum = k.hashFrame(checksum, written);
  }
  if (written !== k.count) throw new Error(`wrote ${written} of ${k.count} rows`);

  // Normal compiles, not OSR: short calls over the first 64 rows.
  let tier = null;
  if (kernel) {
    tier = await warmWasm(k.emitRows, () => k.emitWasm(64));
  } else {
    k.worker._emitSource.count = 64;
    warmNormalCompile(() => k.emitJs());
    k.source();
  }
  const cases = {
    emit: timeIt(`preRender emit ${variant} (${k.sprites} sprites)`, emit, { iterations: 20, warmup: 10 }),
  };
  const nsPerRow = 1e9 / cases.emit.opsPerSec / k.count;
  const report = {
    feature: 'preRender-emit-wasm',
    variant,
    mix: MIX,
    functions: ['PreRenderWorker.emitSpriteQueue', 'preRenderEmit.emit_rows'],
    rows: { sprites: k.sprites, plainRunShare: k.plainShare, nsPerRow },
    checksum,
    declined: k.declined(),
    wasmTier: tier,
    machine: machineState(),
    cases,
  };
  if (args.output) writeReport(String(args.output), report);
  console.log(`${MIX}: checksum ${checksum} rows ${k.count} (${k.sprites} sprites, ${(100 * k.plainShare).toFixed(1)} % in plain runs)${tier ? ` tier ${tier}` : ''} emit ${cases.emit.opsPerSec.toFixed(1)} ops/s, ${nsPerRow.toFixed(2)} ns a row`);
}

if (isCli(import.meta.url)) await main();
