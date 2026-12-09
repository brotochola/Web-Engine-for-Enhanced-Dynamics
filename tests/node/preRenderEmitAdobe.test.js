// W27: preRenderEmit.wasm on frames with piece roots (type 6, Adobe Animate and .lpc). On a real pre-render worker,
// the render-queue memory laid out with the emit's Adobe regions and no keyed ones, the roots are held back (no pieces
// column: no row; DX-ONEPATH, the CPU expansion is gone, and the GPU path's root row is preRenderEmitPieceRoots.test.js's),
// and emitSpriteQueue with the kernel bound must leave the queue, the animation state and the persist state as the JS
// loop leaves them, bit for bit, frame after frame, with sprites, decorations and rows of other types around the roots
// (those after a root move up). The mix: synthetic assets, the demo's own (willian) and the .lpc fixture in the asset
// directory, unregistered asset ids, clips past the last; shadow casters, a tiled sprite (the tile columns dirty after
// it), sort keys with and without an order, Y-sort on and off.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { ShadowCaster } from '../../src/components/shadowCaster.js';
import { DecorationComponent } from '../../src/components/decorationComponent.js';
import { ParticleComponent } from '../../src/components/particleComponent.js';
import { BulletComponent } from '../../src/components/bulletComponent.js';
import { LightEmitter } from '../../src/components/lightEmitter.js';
import { AdobeAnimComponent } from '../../src/components/adobeAnimComponent.js';
import { AdobeAnimRegistry } from '../../src/core/adobeAnimRegistry.js';
import { Layer } from '../../src/core/layer.js';
import { AdobeAnimCompiler } from '../../src/util/adobeAnimCompiler.js';
import { computeBufferSize, RENDER_QUEUE_CAMERA_BYTES } from '../../src/render/renderQueueLayout.js';
import { computeGpuQueueBufferSize, gpuQueueCaps } from '../../src/render/gpuQueueLayout.js';
import { createRenderQueueMemory } from '../../src/util/renderQueueMemory.js';
import { createParticleMemory, particleMemoryBytes } from '../../src/util/particleMemory.js';
import { Transform } from '../../src/components/transform.js';
import { EMIT_ADOBE_ASSET_BYTES } from '../../src/util/wasmMemoryMap.js';
import { EMIT_ADOBE_IN, EMIT_ADOBE_NONE, EMIT_DECLINED, emitAdobeTablesBytes } from '../../src/workers/preRenderEmitClient.js';
import { pieceClipBases, pieceClipMaxLayers } from '../../src/render/pieceClipTable.js';

import { bindPoseColumns, coreComponentData, initWorker, loadWorker } from '../bench/workerHarness.mjs';
import { installEmitJs } from '../reference/preRenderEmitJs.mjs';
import { CLOCK_MASK, clockRate, clockRateOf, clockRawFps } from '../../src/util/animationClock.js';
import { CLIP_TIMING_WORDS, lpcPieceAsset } from '../../src/core/animationClips.js';
import { lpcFixtureDoc } from '../helpers/lpcFixture.mjs';
import { LpcAnimComponent } from '../../src/components/lpcAnimComponent.js';

const repoRoot = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const N = 500;
const ROOTS = 200; // entities 0 … 199 carry AdobeAnimComponent, the rest sprites
const DECOS = 120;
const POOL = 64;
const DT = 1000 / 60;
/** DX-GPUANIM: the sprite clock's time at frame 0. */
const CLOCK0 = 424242;
const FRAMES = 12;

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Sheets 1-2 with 1-, 3- and 8-frame animations, then the builtin textures the other rows use. */
function textureMetadata() {
  const animationFrameStart = [];
  const animationFrameCount = [];
  const widths = [];
  const heights = [];
  const proxyToGlobalAnim = {};
  let offset = 0;
  for (let sheet = 1; sheet <= 2; sheet++) {
    proxyToGlobalAnim[sheet] = {};
    [1, 3, 8].forEach((frames, local) => {
      proxyToGlobalAnim[sheet][local] = animationFrameStart.length;
      animationFrameStart.push(offset);
      animationFrameCount.push(frames);
      for (let f = 0; f < frames; f++) {
        widths.push(16 + ((sheet * 7 + f * 5) % 40));
        heights.push(20 + ((sheet * 11 + f * 3) % 30));
      }
      offset += frames;
    });
  }
  const animationNameToIndex = {};
  for (const name of ['_lightHalo', '_whiteCircle', '_bulletTrail']) {
    animationNameToIndex[name] = animationFrameStart.length;
    animationFrameStart.push(offset);
    animationFrameCount.push(1);
    widths.push(64);
    heights.push(64);
    offset += 1;
  }
  return {
    animationFrameStart, animationFrameCount, proxyToGlobalAnim, animationNameToIndex, totalFrames: offset,
    frameWidth: Uint16Array.from(widths), frameHeight: Uint16Array.from(heights),
  };
}

/**
 * An asset shaped as AdobeAnimCompiler shapes one, from `clips` ([frames, frame rate] each). prebaked false
 * leaves pieceRotC/pieceRotS out (the JS then takes Math.cos/Math.sin of pieceRotation); shortBounds gives the
 * clip bounds two entries fewer than the clips (the last clips fall back to the asset bounds).
 */
function synthAsset(name, seed, clips, { prebaked = true, shortBounds = false } = {}) {
  const r = rng(seed);
  const clipFrameStart = [];
  const framePieceStart = [];
  const framePieceCount = [];
  const p = { x: [], y: [], sx: [], sy: [], rot: [], alpha: [], ax: [], ay: [], tex: [] };
  clips.forEach(([frames]) => {
    clipFrameStart.push(framePieceStart.length);
    for (let f = 0; f < frames; f++) {
      const n = f % 5 === 3 ? 0 : 1 + Math.floor(r() * 9);
      framePieceStart.push(p.x.length);
      framePieceCount.push(n);
      // Every third frame its pieces on one line: on an unturned root they tie for the feet (the last one wins).
      const line = f % 3 === 1 ? (r() - 0.8) * 300 : null;
      for (let k = 0; k < n; k++) {
        p.x.push((r() - 0.5) * 200);
        p.y.push(line !== null ? line : (r() - 0.8) * 300);
        p.sx.push(r() < 0.1 ? -(0.5 + r()) : 0.5 + r());
        p.sy.push(0.5 + r());
        p.rot.push((r() - 0.5) * 6);
        p.alpha.push(r());
        p.ax.push(r());
        p.ay.push(r());
        p.tex.push(1 + Math.floor(r() * 500));
      }
    }
  });
  const bounds = clips.length - (shortBounds ? 2 : 0);
  const rand = (n, lo, hi) => Float32Array.from({ length: n }, () => lo + r() * (hi - lo));
  const asset = {
    name,
    clipNames: clips.map((_, k) => `clip${k}`),
    clipNameToId: Object.fromEntries(clips.map((_, k) => [`clip${k}`, k])),
    clipFrameStart: Uint32Array.from(clipFrameStart),
    clipFrameCount: Uint16Array.from(clips.map(([frames]) => frames)),
    clipFrameRate: Float32Array.from(clips.map(([, rate]) => rate)),
    // Doubles, not floats: the JS reads them as they are.
    assetBoundsMinX: -101.123456789,
    assetBoundsMinY: -250.987654321,
    assetBoundsMaxX: 99.3333333333,
    assetBoundsMaxY: 12.7777777777,
    clipBoundsMinX: rand(bounds, -120, -40),
    clipBoundsMinY: rand(bounds, -260, -150),
    clipBoundsMaxX: rand(bounds, 40, 120),
    clipBoundsMaxY: rand(bounds, 0, 30),
    framePieceStart: Uint32Array.from(framePieceStart),
    framePieceCount: Uint16Array.from(framePieceCount),
    pieceTextureId: Uint16Array.from(p.tex),
    pieceX: Float32Array.from(p.x),
    pieceY: Float32Array.from(p.y),
    pieceRotation: Float32Array.from(p.rot),
    pieceScaleX: Float32Array.from(p.sx),
    pieceScaleY: Float32Array.from(p.sy),
    pieceAlpha: Float32Array.from(p.alpha),
    pieceAnchorX: Float32Array.from(p.ax),
    pieceAnchorY: Float32Array.from(p.ay),
  };
  if (prebaked) {
    asset.pieceRotC = Float32Array.from(p.rot, Math.cos);
    asset.pieceRotS = Float32Array.from(p.rot, Math.sin);
  }
  return asset;
}

let willianAsset = null;
/** The Adobe Animate demo's asset, compiled as the scene compiles it, texture ids of the test's own. */
function willian() {
  if (willianAsset) return willianAsset;
  const dir = path.join(repoRoot, 'demos/fla/willian/willian2');
  const read = (file) => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8').replace(/^﻿/, ''));
  willianAsset = AdobeAnimCompiler.compile('willian', read('Animation.json'), read('spritemap1.json'));
  for (let q = 0; q < willianAsset.pieceTextureId.length; q++) willianAsset.pieceTextureId[q] = 1 + ((q * 13) % 900);
  return willianAsset;
}

/** DX-GPUANIM phase 5: the owner's .lpc character as a piece asset (its clips through timing rows and the LUT). */
const lpcAsset = lpcPieceAsset('lpc', await lpcFixtureDoc());
for (let q = 0; q < lpcAsset.pieceTextureId.length; q++) lpcAsset.pieceTextureId[q] = 1 + ((q * 7) % 900);
let lpcId = 0;

/**
 * The registry the cases use: ids 1, 2 synthetic (prebaked, not), 3 the demo's, 4 synthetic with plain arrays (when
 * asked), then the .lpc character.
 */
function registerAssets({ plain = false } = {}) {
  AdobeAnimRegistry.clearForSceneUnload();
  const clips = [[12, 24], [1, 30], [0, 24], [5, 0], [7, 12.5], [9, 60]];
  AdobeAnimRegistry.register('synthA', synthAsset('synthA', 11, clips, { prebaked: true, shortBounds: true }));
  AdobeAnimRegistry.register('synthB', synthAsset('synthB', 22, clips, { prebaked: false }));
  AdobeAnimRegistry.register('willian', willian());
  if (plain) {
    // Plain arrays, as an asset built by hand might hold: the JS reads them as doubles, the tables take them as
    // the compiler's classes (exactly, since these came from those classes).
    const a = synthAsset('plain', 33, clips);
    for (const k of Object.keys(a)) if (ArrayBuffer.isView(a[k])) a[k] = Array.from(a[k]);
    AdobeAnimRegistry.register('plain', a);
  }
  lpcId = AdobeAnimRegistry.register('lpc', lpcAsset);
}

async function setup({
  ySort = true, hasOrder = true, maxItems = 8000, count = 1200, seed = 0xad0, tablesBytes = 4 * 1048576,
  plain = false, shadows = true, poses = 'apart',
}) {
  registerAssets({ plain });
  const caps = gpuQueueCaps(maxItems, { enabled: false });
  const m = createRenderQueueMemory(maxItems, computeBufferSize(maxItems), computeGpuQueueBufferSize(caps), {
    entities: N,
    textureBytes: 1 << 20,
    spriteBytes: SpriteRenderer.getBufferSize(N),
    casterBytes: ShadowCaster.getBufferSize(N),
    decorationBytes: DecorationComponent.getBufferSize(DECOS),
    adobe: { animBytes: AdobeAnimComponent.getBufferSize(N), lpcAnimBytes: LpcAnimComponent.getBufferSize(N), tableBytes: tablesBytes },
    // Every other row type's component where the scene lays it (close-out group B): LightEmitter, the particle memory
    // and BulletComponent among the emit's blocks, Transform's pose in the collect's.
    lightBytes: LightEmitter.getBufferSize(N),
    particleBytes: particleMemoryBytes(POOL, ParticleComponent.getBufferSize(POOL)),
    bulletBytes: BulletComponent.getBufferSize(POOL),
  }, null, null, false, {
    entities: N, transformBytes: Transform.getBufferSize(N), colliderBytes: 0, rigidBodyBytes: 0, bullets: null, visibility: null,
  }, { preRender: true, pixi: false });
  const e = m.layout.emit;
  const pm = createParticleMemory(POOL, ParticleComponent.getBufferSize(POOL), { memory: m.memory, baseByte: e.particleMemoryByte, bytes: e.particleMemoryBytes });
  const buffers = {
    componentData: {
      ...coreComponentData(N),
      SpriteRenderer: m.buffer,
      ShadowCaster: m.buffer,
      DecorationComponent: m.buffer,
      AdobeAnimComponent: m.buffer,
      LpcAnimComponent: m.buffer,
      LightEmitter: m.buffer,
      ParticleComponent: m.buffer,
      BulletComponent: m.buffer,
    },
    componentDataByte: {
      SpriteRenderer: e.spriteRendererByte, ShadowCaster: e.shadowCasterByte, DecorationComponent: e.decorationByte,
      AdobeAnimComponent: e.adobeAnimByte, LpcAnimComponent: e.lpcAnimByte, LightEmitter: e.lightEmitterByte, ParticleComponent: pm.layout.componentByte,
      BulletComponent: e.bulletComponentByte,
    },
  };
  for (const C of [SpriteRenderer, ShadowCaster, DecorationComponent, AdobeAnimComponent, LpcAnimComponent, LightEmitter]) C.clearArrays();
  const meta = textureMetadata();
  const worker = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  // The JS emit the kernel replaced, for the runs with _emitWasm null (tests/reference).
  installEmitJs(worker);
  const warned = [];
  const realWarn = console.warn;
  const realError = console.error;
  console.warn = (msg) => warned.push(String(msg));
  console.error = (msg) => warned.push(String(msg));
  try {
    await initWorker(worker, {
      config: {
        worldWidth: 4000, worldHeight: 3000, preRender: { interpolation: false, packGpuSprites: 'preRender', sortSprites: 'preRender' }, renderer: { ySort },
      },
      globalEntityCount: N,
      buffers,
      extra: {
        maxDecorations: DECOS,
        maxParticles: POOL,
        maxBullets: POOL,
        textureMetadata: meta,
        renderQueueMemory: m.memory,
        renderQueueLayout: m.layout,
        renderQueue: {
          maxItems,
          sync: new SharedArrayBuffer(8),
          dataA: m.buffer,
          dataAByte: m.layout.queueAByte,
          dataB: m.buffer,
          dataBByte: m.layout.queueBByte,
          cameraA: new SharedArrayBuffer(RENDER_QUEUE_CAMERA_BYTES),
          cameraB: new SharedArrayBuffer(RENDER_QUEUE_CAMERA_BYTES),
          entityTextureData: m.buffer,
          entityTextureByte: e.lastTextureByte,
        },
      },
    });
  } finally {
    console.warn = realWarn;
    console.error = realError;
  }
  bindPoseColumns(N);
  // Transform's pose where a scene without physics keeps it: the collect's pose block (x, y, rotation, rotC, rotS).
  Transform.x = new Float32Array(m.buffer, m.layout.collect.poseByte, N);
  Transform.y = new Float32Array(m.buffer, m.layout.collect.poseByte + 4 * N, N);
  Transform.rotC = new Float32Array(m.buffer, m.layout.collect.poseByte + 12 * N, N);
  Transform.rotS = new Float32Array(m.buffer, m.layout.collect.poseByte + 16 * N, N);
  // DX-WORLD3D 1d: its z in Transform's own region (the glow rows read it).
  Transform.z = new Float32Array(m.buffer, m.layout.collect.transformByte, N);
  for (const C of [LightEmitter, ParticleComponent, BulletComponent]) assert.equal(Object.values(C).find(ArrayBuffer.isView)?.buffer, m.buffer, `${C.name} is in the memory`);
  assert.equal(AdobeAnimComponent.scaleX.buffer, m.buffer, 'AdobeAnimComponent is in the memory');
  assert.equal(LpcAnimComponent.scaleX.buffer, m.buffer, 'LpcAnimComponent is in the memory');
  assert.ok(worker._emitWasm, 'the worker bound the kernel');
  worker._decorationZoomAlpha = 0.6;
  worker._animEndByType = new Uint8Array(256).fill(1);

  const r = rng(seed);
  const sr = SpriteRenderer;
  for (let i = 0; i < N; i++) {
    // zIndex on every entity: an Adobe root's sort key reads SpriteRenderer.zIndex too.
    sr.zIndex[i] = (i % 7) - 3;
    ShadowCaster.active[i] = shadows && i % 3 !== 0 ? 1 : 0;
    ShadowCaster.heightMultiplier[i] = i % 17 === 0 ? NaN : r() * 2;
    ShadowCaster.anchorOffsetX[i] = i % 11 === 0 ? -0 : r();
    ShadowCaster.anchorOffsetY[i] = r() - 0.5;
    if (i < ROOTS) continue;
    sr.active[i] = 1;
    sr.scaleX[i] = 0.5 + r();
    sr.scaleY[i] = 0.5 + r();
    sr.alpha[i] = r();
    sr.tint[i] = (r() * 0xffffff) >>> 0;
    sr.anchorX[i] = r();
    sr.anchorY[i] = r();
    sr.inheritTransformRotation[i] = i % 3 === 0 ? 0 : 1;
    sr.spriteRotC[i] = Math.cos(i);
    sr.spriteRotS[i] = Math.sin(i);
    // A few tiled sprites: from their first frame on, the other rows clear the tile columns.
    sr.repeatX[i] = i % 41 === 0 ? 32 : 0;
    sr.repeatY[i] = 0;
    sr.tileMode[i] = 1;
    sr.boundsHalfW[i] = 10 + (i % 40);
    sr.boundsHalfH[i] = 12 + (i % 30);
    sr.spritesheetId[i] = 1 + (i % 2);
    sr.animationState[i] = i % 3;
    sr.isAnimated[i] = 1;
    sr.animationSpeed[i] = 0.2 + r() * 0.8;
    sr.animationRate[i] = clockRate(sr.animationSpeed[i]);
    sr.loop[i] = i % 13 === 0 ? 0 : 1;
    worker.entityFrameIndex[i] = i % 8;
    // DX-GPUANIM: each sprite's clock from a stamp up to 2 s back; its anchor is made on the first frame.
    sr.animationStart[i] = (CLOCK0 - ((r() * 2000) | 0)) & CLOCK_MASK;
  }
  worker._clockNow = CLOCK0;
  const a = AdobeAnimComponent;
  for (let i = 0; i < ROOTS; i++) {
    a.active[i] = 1;
    // Mostly the three assets, some with no asset (0), an id nothing registered (7), and with plain, id 4.
    const pick = i % 10;
    // DX-GPUANIM phase 5: most of the rest the .lpc character.
    a.assetId[i] = pick < 3 ? 1 : pick < 6 ? 2 : pick < 8 ? 3 : pick === 8 ? (plain && i % 20 === 8 ? 4 : i % 20 === 18 ? 0 : lpcId) : i % 20 === 9 ? 7 : lpcId;
    const asset = AdobeAnimRegistry.getAsset(a.assetId[i]);
    const clips = asset ? asset.clipNames.length : 1;
    // Every clip, and now and then one past the last (no frames).
    a.clipId[i] = i % 23 === 0 ? clips + 1 : i % clips;
    const frames = AdobeAnimRegistry.getClipFrameCount(a.assetId[i], a.clipId[i]);
    const fps = AdobeAnimRegistry.getClipFrameRate(a.assetId[i], a.clipId[i]);
    // A .lpc clip's length is its timing row's (its frames last different times).
    const timed = asset && asset.clipTiming && (a.clipId[i] + 1) * CLIP_TIMING_WORDS <= asset.clipTiming.length;
    const durationMs = timed ? asset.clipTiming[a.clipId[i] * CLIP_TIMING_WORDS + 2] : fps > 0 ? (frames / fps) * 1000 : 1000;
    // DX-GPUANIM: how far into the clip its clock started (ms of the clip): ahead of the frame's time (an elapsed time
    // that wraps), inside the clip, and past it (the same draws as the old clip times).
    const back = i % 19 === 0 ? -300 : i % 17 === 0 ? durationMs * 2.5 : r() * durationMs;
    a.loop[i] = i % 4 === 0 ? 0 : 1;
    a.playing[i] = 1;
    a.playbackRate[i] = 0.5 + r();
    // Its anchor: the rate a playing clip takes, its start that far back at it; now and then frozen at a frame.
    const frozen = i % 13 === 0;
    a.animationRate[i] = frozen ? 0 : clockRateOf(clockRawFps(fps, a.playbackRate[i]));
    a.animationStart[i] = frozen ? i % 7 : (CLOCK0 - Math.round(back / a.playbackRate[i])) & CLOCK_MASK;
    // Flipped on one axis (the mirror sign), on both, zero-scaled; turned by AdobeAnimComponent's rotation.
    const sx = 0.2 + r() * 0.5;
    const sy = 0.2 + r() * 0.5;
    a.scaleX[i] = i % 5 === 1 ? -sx : i % 5 === 2 ? -sx : sx;
    a.scaleY[i] = i % 5 === 2 ? -sy : i % 5 === 3 ? -sy : i % 29 === 0 ? 0 : sy;
    a.anchorX[i] = r();
    a.anchorY[i] = i % 2 ? 1 : r();
    // Unturned ones among the casters (i % 3 !== 0): their pieces on one line tie for the shadow.
    const turn = i % 6 === 1 ? 0 : (r() - 0.5) * 2;
    a.rotC[i] = Math.cos(turn);
    a.rotS[i] = Math.sin(turn);
    a.alpha[i] = r();
    a.tint[i] = (r() * 0xffffff) >>> 0;
  }
  // DX-GPUANIM phase 5: every other .lpc root on LpcAnimComponent, its own columns; its Adobe ones another asset's
  // (a root that read them would draw that asset).
  const L = LpcAnimComponent;
  for (let i = 0; i < ROOTS; i++) {
    if (a.assetId[i] !== lpcId || i % 2 !== 0) continue;
    for (const k of ['assetId', 'clipId', 'loop', 'playing', 'playbackRate', 'animationRate', 'animationStart', 'scaleX',
      'scaleY', 'anchorX', 'anchorY', 'rotC', 'rotS', 'alpha', 'tint', 'renderVisible', 'layerMask']) L[k][i] = a[k][i];
    L.active[i] = 1;
    a.assetId[i] = 1;
    a.clipId[i] = 0;
  }
  for (let d = 0; d < DECOS; d++) {
    DecorationComponent.scaleX[d] = r();
    DecorationComponent.scaleY[d] = r();
    DecorationComponent.alpha[d] = r();
    DecorationComponent.tint[d] = (r() * 0xffffff) >>> 0;
    DecorationComponent.textureId[d] = d % 5;
    DecorationComponent.anchorX[d] = r();
    DecorationComponent.anchorY[d] = r();
  }

  // The collector: roots, sprites, decorations and rows of other types (a frame with roots), and its poses: in queue A's
  // own columns with `poses: 'queue'`, where the collect writes them (N-501); else apart, in queue B's.
  const types = [];
  const indices = [];
  for (let q = 0; q < count; q++) {
    const pick = r();
    if (pick < 0.3) { types.push(6); indices.push(Math.floor(r() * ROOTS)); }
    else if (pick < 0.6) { types.push(0); indices.push(ROOTS + Math.floor(r() * (N - ROOTS))); }
    else if (pick < 0.85) { types.push(2); indices.push(Math.floor(r() * DECOS)); }
    else { types.push([1, 3, 4, 5][q % 4]); indices.push(q % POOL); }
  }
  // The first rows: a sprite, then a root, so the root's rows follow it, and rows of other types after it.
  types[0] = 0; indices[0] = ROOTS + 1;
  types[1] = 6; indices[1] = 4;
  // A particle slot and a light entity (their indices index those pools).
  types[2] = 1; indices[2] = 2;
  types[3] = 3; indices[3] = ROOTS + 3;
  for (let q = 0; q < count; q++) {
    worker._renderableType[q] = types[q];
    worker._renderableIndex[q] = indices[q];
    worker._renderableY[q] = Math.round(r() * 3000) * 128 + (q % 3 === 0 ? -0 : 0);
  }
  const into = poses === 'queue' ? worker.renderQueueBuffers[0] : worker.renderQueueBuffers[1];
  assert.equal(worker.renderQueueX, worker.renderQueueBuffers[0].x, 'the emit writes queue A');
  const stash = { x: into.x, y: into.y, rc: into.rotC, rs: into.rotS, z: into.z };
  const source = () => worker._fillEmitSource(count, maxItems, worker._renderableY, worker._renderableType,
    worker._renderableIndex, stash.x, stash.y, stash.rc, stash.rs, stash.z, true, hasOrder, hasOrder && ySort);

  /** Frame f's poses and clocks, the same calls on both runs. */
  const prepare = (f) => {
    // DX-GPUANIM: frame f's clock time, the same for both sides.
    worker._clockNow = (CLOCK0 + Math.floor(f * DT)) & CLOCK_MASK;
    const fr = rng(seed * 1000 + f);
    for (let q = 0; q < count; q++) {
      stash.x[q] = fr() * 4000;
      stash.y[q] = fr() * 3000;
      const turn = q % 4 === 0 ? 0 : fr() * 6.3;
      stash.rc[q] = Math.cos(turn);
      stash.rs[q] = Math.sin(turn);
    }
  };

  const queueBytes = new Uint8Array(m.buffer, m.layout.queueAByte, computeBufferSize(maxItems));
  // What either side may write, and what neither may: the collector, its stash, the persist rows.
  const state = [
    worker.entityFrameIndex, worker.entityLastTextureId, SpriteRenderer.boundsHalfW, SpriteRenderer.boundsHalfH,
    a.animationStart, a.animationRate,
    worker._renderableType, worker._renderableIndex, worker._renderableY, stash.x, stash.y, stash.rc, stash.rs,
    ...worker._persistType, ...worker._persistEntity, ...worker._persistFrame, ...worker._persistAnim,
  ];
  const snapshot = () => ({ queue: queueBytes.slice(), state: state.map((v) => v.slice()) });
  const restore = (s) => {
    queueBytes.set(s.queue);
    state.forEach((v, k) => v.set(s.state[k]));
    worker._tiledTileColumns = new Set();
    worker._persistCount = [0, 0];
  };
  return { worker, m, source, prepare, snapshot, restore, types, count, maxItems, warnedAtInit: warned };
}

/**
 * The same frames through the JS loop and through the kernel, from the same start: everything they write must
 * be equal. Returns the kernel run's calls ([written or declined] per frame) and what each run warned.
 */
function compare(k, frames = FRAMES, aroundJs = null) {
  const { worker } = k;
  const bound = worker._emitWasm;
  const start = k.snapshot();
  const realMissing = worker._warnMissingTexture;
  const realWarn = console.warn;
  const calls = [];
  const realRows = bound.emitRows;
  bound.emitRows = (...args) => {
    const got = realRows(...args);
    calls.push(got);
    return got;
  };
  const run = (kernel) => {
    k.restore(start);
    worker._emitWasm = kernel ? bound : null;
    const out = [];
    const warned = [];
    console.warn = (msg) => warned.push(String(msg));
    for (let f = 0; f < frames; f++) {
      k.prepare(f);
      const missing = [];
      worker._warnMissingTexture = (key) => missing.push(key);
      const written = worker.emitSpriteQueue(DT, k.source());
      out.push({
        written, snap: k.snapshot(), missing: missing.sort(), tiled: worker._tiledTileColumns.size,
        counts: [...worker._persistCount], gen: worker._staticGen,
      });
    }
    console.warn = realWarn;
    worker._warnMissingTexture = realMissing;
    return { out, warned };
  };
  const genStart = worker._staticGen;
  aroundJs?.(true);
  const js = run(false);
  aroundJs?.(false);
  worker._staticGen = genStart;
  calls.length = 0;
  const wasm = run(true);
  bound.emitRows = realRows;
  worker._emitWasm = bound;
  for (let f = 0; f < frames; f++) {
    const got = wasm.out[f];
    const want = js.out[f];
    assert.equal(got.written, want.written, `frame ${f}: rows written`);
    const at = got.snap.queue.findIndex((x, i) => x !== want.snap.queue[i]);
    if (at >= 0) assert.fail(`frame ${f}: the queue differs at byte ${at} (${describe(worker, k, at)})`);
    got.snap.state.forEach((v, s) => {
      assert.deepEqual(Buffer.from(v.buffer, v.byteOffset, v.byteLength),
        Buffer.from(want.snap.state[s].buffer, want.snap.state[s].byteOffset, want.snap.state[s].byteLength), `frame ${f}: state ${s}`);
    });
    assert.deepEqual(got.missing, want.missing, `frame ${f}: missing textures`);
    assert.deepEqual({ tiled: got.tiled, counts: got.counts, gen: got.gen }, { tiled: want.tiled, counts: want.counts, gen: want.gen }, `frame ${f}`);
  }
  assert.deepEqual(wasm.warned, js.warned, 'the warnings');
  return { calls, js, wasm };
}

/** Which queue column and row a byte of queue A is. */
function describe(worker, k, at) {
  const base = k.m.layout.queueAByte;
  for (const [name, v] of Object.entries(worker.renderQueueBuffers[0])) {
    if (!ArrayBuffer.isView(v) || name === 'sortKeyU32') continue;
    const from = v.byteOffset - base;
    if (at >= from && at < from + v.byteLength) {
      const row = Math.floor((at - from) / v.BYTES_PER_ELEMENT);
      return `${name}[${row}]`;
    }
  }
  return 'outside the columns';
}

test('held roots have no row and the kernel writes the rest as the JS loop does, Y-sorted, with shadows', async (t) => {
  const k = await setup({ ySort: true, seed: 0xad1 });
  const { calls, js } = compare(k);
  assert.equal(calls.length, FRAMES);
  assert.ok(calls.every((c) => c !== EMIT_DECLINED), 'the kernel took every frame');
  const written = js.out[0].written;
  const roots = k.types.filter((x) => x === 6).length;
  assert.equal(written, k.count - roots, 'no row for a root, one for every other row');
  t.diagnostic(`${k.count} collector rows, ${roots} roots, ${written} queue rows`);
});

test('held roots without Y-sort, and without an order: the other rows as the JS loop writes them', async () => {
  for (const [ySort, hasOrder, seed] of [[false, true, 0xad2], [true, false, 0xad3], [false, false, 0xad4]]) {
    const k = await setup({ ySort, hasOrder, seed, shadows: seed !== 0xad3 });
    const { calls } = compare(k, 6);
    assert.ok(calls.every((c) => c !== EMIT_DECLINED), `ySort ${ySort}, order ${hasOrder}: every frame`);
  }
});

test('the asset directory: every registered asset in the tables, as the kernel reads it', async () => {
  const k = await setup({ seed: 0xad6 });
  const b = k.worker._emitWasm;
  const e = k.m.layout.emit;
  const words = new Uint32Array(k.m.buffer, e.adobeAssetsByte, (4 * EMIT_ADOBE_ASSET_BYTES) / 4);
  const kind = (id) => words[(id * EMIT_ADOBE_ASSET_BYTES) / 4];
  assert.equal(b.adobeReady, true);
  assert.equal(b.adobeFrom, AdobeAnimRegistry.assetById);
  assert.deepEqual([kind(0), kind(1), kind(2), kind(3)], [EMIT_ADOBE_NONE, EMIT_ADOBE_IN, EMIT_ADOBE_IN, EMIT_ADOBE_IN]);
  // synthB's record (preRenderEmit.c AdobeAsset): its clips' frame counts and rates, its first global piece clip and its
  // clips' most layers, as adobe_root reads them; no timing rows (an Adobe asset).
  const synthB = AdobeAnimRegistry.getAsset(2);
  const rec = (2 * EMIT_ADOBE_ASSET_BYTES) / 4;
  const clips = synthB.clipFrameCount.length;
  assert.ok(clips > 0);
  assert.deepEqual([words[rec + 1], words[rec + 3], words[rec + 5], words[rec + 7], words[rec + 10]], [clips, clips, 0, 0, clips]);
  assert.deepEqual([...new Uint16Array(k.m.buffer, words[rec + 2], clips)], [...synthB.clipFrameCount]);
  assert.deepEqual([...new Float32Array(k.m.buffer, words[rec + 4], clips)], [...Float32Array.from(synthB.clipFrameRate)]);
  assert.equal(words[rec + 9], pieceClipBases(AdobeAnimRegistry.assetById).base[2]);
  assert.deepEqual([...new Uint16Array(k.m.buffer, words[rec + 11], clips)], [...pieceClipMaxLayers(synthB)]);
});

/**
 * The registry's assets the kernel's directory left out (kind none, registered) gone for the JS run: it then draws
 * and advances nothing for them, as the kernel does.
 */
function withoutLeftOut(k) {
  const saved = new Map();
  return (before) => {
    const byId = AdobeAnimRegistry.assetById;
    const words = new Uint32Array(k.m.buffer, k.m.layout.emit.adobeAssetsByte, (byId.length * EMIT_ADOBE_ASSET_BYTES) / 4);
    if (before) {
      for (let id = 1; id < byId.length; id++) {
        if (byId[id] && words[(id * EMIT_ADOBE_ASSET_BYTES) / 4] === EMIT_ADOBE_NONE) {
          saved.set(id, byId[id]);
          byId[id] = null;
        }
      }
    } else {
      for (const [id, asset] of saved) byId[id] = asset;
      saved.clear();
    }
  };
}

test('an asset with plain arrays goes in the tables; one with no room is not drawn and says why', async () => {
  // Plain arrays: copied into the compiler's classes, no message, and the kernel writes what the JS writes.
  const plain = await setup({ seed: 0xad7, plain: true });
  const words = new Uint32Array(plain.m.buffer, plain.m.layout.emit.adobeAssetsByte, (5 * EMIT_ADOBE_ASSET_BYTES) / 4);
  assert.equal(words[(4 * EMIT_ADOBE_ASSET_BYTES) / 4], EMIT_ADOBE_IN, 'the plain asset is in the tables');
  assert.equal(plain.warnedAtInit.length, 0);
  const one = compare(plain, 3);
  assert.ok(one.calls.every((c) => c !== EMIT_DECLINED), 'the kernel takes the frames with its roots');

  // No room for the demo's asset (the synthetic ones fit): one error when the tables are written; its roots draw nothing, which is what the JS draws for an asset the registry does not have.
  registerAssets();
  const byId = AdobeAnimRegistry.assetById;
  const small = await setup({ seed: 0xad8, tablesBytes: emitAdobeTablesBytes([byId[1], byId[2], byId[3]]) - 1 });
  const said = small.warnedAtInit.filter((w) => w.includes('"willian"'));
  assert.equal(said.length, 1, small.warnedAtInit.join('\n'));
  assert.match(said[0], /Piece-animation asset "willian" \(Adobe Animate or \.lpc\) needs \d+ bytes of tables/);
  const smallWords = new Uint32Array(small.m.buffer, small.m.layout.emit.adobeAssetsByte, (4 * EMIT_ADOBE_ASSET_BYTES) / 4);
  assert.equal(smallWords[(3 * EMIT_ADOBE_ASSET_BYTES) / 4], EMIT_ADOBE_NONE, 'left out');
  const two = compare(small, 3, withoutLeftOut(small));
  assert.ok(two.calls.every((c) => c !== EMIT_DECLINED), 'the kernel takes those frames too');

});

test('frames without a root after the asset tables keep row i at queue row i', async () => {
  const k = await setup({ seed: 0xada });
  const cType = k.worker._renderableType;
  for (let q = 0; q < k.count; q++) {
    if (cType[q] === 6) cType[q] = 0;
    if (cType[q] === 0 && k.worker._renderableIndex[q] < ROOTS) k.worker._renderableIndex[q] += ROOTS;
  }
  const { calls } = compare(k, 4);
  assert.ok(calls.every((c) => c === k.count), 'one queue row per collector row');
});

// N-501: a root is one row or none (DX-ONEPATH), so the rows after a held root move up and each collector row's pose is
// read before a later row writes over it: the poses go straight into the queue's own columns in a frame with roots too.
// (DX-GPUANIM phase 5 found them overwritten there while the emit still expanded a root into its pieces.)
test('a frame with piece roots collects its poses into the queue itself', async () => {
  const k = await setup({ seed: 0xadb });
  const w = k.worker;
  for (const [adobe, lpc] of [[[], []], [[], [0, 1, 2]], [[3, 4], []]]) {
    w._frameAdobeEntities = adobe;
    w._frameLpcEntities = lpc;
    w._bindCollectPoses();
    assert.equal(w._collectPx, w.renderQueueX, `Adobe roots ${adobe.length}, .lpc roots ${lpc.length}`);
    assert.equal(w._collectRotS, w.renderQueueRotS);
  }
});

test("held roots with the poses in the queue's own columns: the rows move up and read each pose before it is overwritten", async (t) => {
  for (const [ySort, seed] of [[true, 0xae1], [false, 0xae2]]) {
    const k = await setup({ ySort, seed, poses: 'queue' });
    assert.equal(k.source().stashX, k.worker.renderQueueX, "the stash is the queue's own x column");
    const { calls, js } = compare(k, 6);
    assert.ok(calls.every((c) => c !== EMIT_DECLINED), `ySort ${ySort}: the kernel took every frame`);
    const roots = k.types.filter((x) => x === 6).length;
    assert.ok(roots > 0 && js.out[0].written === k.count - roots, 'every root held, the rows after each moved up');
    t.diagnostic(`ySort ${ySort}: ${k.count} collector rows, ${roots} roots held`);
  }
});

test('a LiquidFun row still declines the frame', async () => {
  const k = await setup({ seed: 0xadb });
  const b = k.worker._emitWasm;
  k.worker._renderableType[50] = 7;
  assert.ok(k.worker._writeEmitTable(k.source()));
  assert.equal(b.emitRows(b.tableByte, k.count, k.maxItems, 0, DT / 1000, 1, k.worker._zBand), EMIT_DECLINED);
});
