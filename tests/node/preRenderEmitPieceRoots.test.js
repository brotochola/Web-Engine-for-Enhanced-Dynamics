// DX-GPUANIM phase 6 step 1 (docs/internal/GPU_ANIMATION_PLAN.md): with setEmitGpuPieces on, preRenderEmit.wasm writes
// a piece root (collector type 6, Adobe or .lpc) of a keyed queue with records as one row that Pixi expands on the GPU,
// not a row a layer. On a real pre-render worker and its column table: the root's row and instance count, the pieces
// column of the other rows, the key's marks, and the cases that still expand on the CPU. Two assets, a uniform Adobe
// one registered before the .lpc fixture, so the .lpc clips' global ids do not start at 0.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { ShadowCaster } from '../../src/components/shadowCaster.js';
import { AdobeAnimComponent } from '../../src/components/adobeAnimComponent.js';
import { LpcAnimComponent } from '../../src/components/lpcAnimComponent.js';
import { AdobeAnimRegistry } from '../../src/core/adobeAnimRegistry.js';
import { lpcPieceAsset, pieceClipFrame } from '../../src/core/animationClips.js';
import { computeBufferSize, RENDER_QUEUE_CAMERA_BYTES } from '../../src/render/renderQueueLayout.js';
import { computeGpuQueueBufferSize, gpuQueueCaps } from '../../src/render/gpuQueueLayout.js';
import { compactShadowCasterIndices } from '../../src/render/gpuShadowCasters.js';
import { ANIM_LOOP, ANIM_PIECE, ANIM_RECORD } from '../../src/render/animRecord.js';
import { pieceClipBases, pieceClipMaxLayers } from '../../src/render/pieceClipTable.js';
import { createRenderQueueMemory } from '../../src/util/renderQueueMemory.js';
import { PIXI_KEYED_FORM, PIXI_KEYED_HEADER } from '../../src/util/wasmMemoryMap.js';
import { CLOCK_MASK, clockRateOf, clockUnits, toHalf } from '../../src/util/animationClock.js';
import { EMIT_BOUNDS, setEmitGpuPieces, setEmitKeyFrames, setEmitPiecesHeld } from '../../src/workers/preRenderEmitClient.js';
import { bindPoseColumns, coreComponentData, initWorker, loadWorker } from '../bench/workerHarness.mjs';
import { oneAnimationMetadata } from '../helpers/preRenderEmitBoot.mjs';
import { lpcFixtureDoc } from '../helpers/lpcFixture.mjs';

const N = 16;
const MAX = 512;
const NOW = 100000;
const KEY_CHANGED = 0x80000000;
const KEY_TEX_ONLY = 0x40000000;
const KEY_NONE = 0xffffffff;
const FULL = 'full';
const RECORD_ONLY = 'record';
const UNMARKED = 'none';

/** A uniform (Adobe shaped) asset: `clips` lists, per clip, the layer count of each of its frames. */
function uniformAsset(clips) {
  const counts = clips.flat();
  const pieces = counts.reduce((a, b) => a + b, 0);
  const column = (value) => Float32Array.from({ length: pieces }, (_, p) => value(p));
  let frame = 0;
  let piece = 0;
  return {
    clipNames: clips.map((_, k) => `clip${k}`),
    clipFrameStart: Uint32Array.from(clips, (c) => (frame += c.length) - c.length),
    clipFrameCount: Uint16Array.from(clips, (c) => c.length),
    clipFrameRate: new Float32Array(clips.length).fill(24),
    assetBoundsMinX: -50, assetBoundsMinY: -100, assetBoundsMaxX: 50, assetBoundsMaxY: 0,
    framePieceStart: Uint32Array.from(counts, (n) => (piece += n) - n),
    framePieceCount: Uint16Array.from(counts),
    pieceTextureId: new Uint16Array(pieces),
    pieceX: column((p) => p * 3),
    pieceY: column((p) => -p),
    pieceRotation: column(() => 0),
    pieceScaleX: column(() => 1),
    pieceScaleY: column(() => 1),
    pieceAlpha: column(() => 1),
    pieceAnchorX: column(() => 0.5),
    pieceAnchorY: column(() => 0.5),
  };
}

AdobeAnimRegistry.clearForSceneUnload();
const adobeId = AdobeAnimRegistry.register('uniform', uniformAsset([[2, 3], [1], [4, 0, 2]]));
const lpcId = AdobeAnimRegistry.register('lpc', lpcPieceAsset('lpc', await lpcFixtureDoc()));

/** The roots of the cases: an Adobe one that loops, a .lpc one that does not, a .lpc one that does. */
const ROOTS = [
  { entity: 2, component: AdobeAnimComponent, assetId: adobeId, clip: 2, loop: 1, back: 90, rate: 0.024 },
  { entity: 5, component: LpcAnimComponent, assetId: lpcId, clip: 3, loop: 0, back: 150, rate: 1 },
  { entity: 7, component: LpcAnimComponent, assetId: lpcId, clip: 6, loop: 1, back: 1234, rate: 1.5 },
];
const SPRITE = 9;

/**
 * A pre-render worker on a keyed render-queue memory with both piece components in it, as a scene lays it out; with
 * `casters`, ShadowCaster too (no entity casts until a test says so).
 */
async function boot({ casters = false } = {}) {
  const caps = gpuQueueCaps(MAX, { enabled: false });
  const m = createRenderQueueMemory(MAX, computeBufferSize(MAX), computeGpuQueueBufferSize(caps), {
    entities: N,
    spriteBytes: SpriteRenderer.getBufferSize(N),
    casterBytes: casters ? ShadowCaster.getBufferSize(N) : 0,
    decorationBytes: 0,
    adobe: { animBytes: AdobeAnimComponent.getBufferSize(N), lpcAnimBytes: LpcAnimComponent.getBufferSize(N), tableBytes: 1 << 20 },
    pixiKeyed: true,
  });
  const e = m.layout.emit;
  for (const C of [SpriteRenderer, AdobeAnimComponent, LpcAnimComponent, ShadowCaster]) C.clearArrays();
  const worker = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  await initWorker(worker, {
    config: { worldWidth: 1000, worldHeight: 1000, preRender: { interpolation: false } },
    globalEntityCount: N,
    buffers: {
      componentData: {
        ...coreComponentData(N), SpriteRenderer: m.buffer, AdobeAnimComponent: m.buffer, LpcAnimComponent: m.buffer,
        ...(casters ? { ShadowCaster: m.buffer } : {}),
      },
      componentDataByte: {
        SpriteRenderer: e.spriteRendererByte, AdobeAnimComponent: e.adobeAnimByte, LpcAnimComponent: e.lpcAnimByte,
        ...(casters ? { ShadowCaster: e.shadowCasterByte } : {}),
      },
    },
    extra: {
      textureMetadata: oneAnimationMetadata(1),
      renderQueueMemory: m.memory,
      renderQueueLayout: m.layout,
      renderQueue: {
        maxItems: MAX,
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
  bindPoseColumns(N);
  assert.ok(worker._emitWasm?.texturesReady, 'the emit kernel bound');
  assert.ok(e.rootKeyedByte >= 0, 'the layout has the roots\' records');
  assert.equal(LpcAnimComponent.tint.buffer, m.buffer, 'LpcAnimComponent is in the memory');
  worker._clockNow = NOW;

  ROOTS.forEach((root, k) => {
    const C = root.component;
    const i = root.entity;
    C.active[i] = 1;
    C.assetId[i] = root.assetId;
    C.clipId[i] = root.clip;
    C.loop[i] = root.loop;
    C.animationStart[i] = NOW - root.back;
    C.animationRate[i] = clockRateOf(root.rate * 1000);
    C.scaleX[i] = k === 1 ? -0.5 : 1.5 + k;
    C.scaleY[i] = 0.75 + k;
    C.anchorX[i] = 0.125 * (k + 1);
    C.anchorY[i] = 1;
    C.rotC[i] = Math.cos(0.4 + k);
    C.rotS[i] = Math.sin(0.4 + k);
    C.alpha[i] = 0.5 + 0.1 * k;
    C.tint[i] = 0x102030 * (k + 1);
  });
  SpriteRenderer.active[SPRITE] = 1;
  SpriteRenderer.spritesheetId[SPRITE] = 1;
  SpriteRenderer.scaleX[SPRITE] = 1;
  SpriteRenderer.scaleY[SPRITE] = 1;
  SpriteRenderer.alpha[SPRITE] = 1;

  const pose = {
    x: worker._renderablePx, y: worker._renderablePy, rc: worker._renderableRotC, rs: worker._renderableRotS,
  };

  /**
   * One emit of the main queue as queue frame `frame`, Pixi having drawn `since`: the rows' collector entries are
   * `entities` (a sprite for SPRITE, else a root).
   */
  const emit = ({ entities = ROOTS.map((r) => r.entity), types = null, frame = 1, since = frame - 1, capacity = MAX } = {}) => {
    entities.forEach((entity, i) => {
      worker._renderableType[i] = types ? types[i] : entity === SPRITE ? 0 : 6;
      worker._renderableIndex[i] = entity;
      worker._renderableY[i] = 0;
      pose.x[i] = 100 + entity * 10.25;
      pose.y[i] = 200 + entity * 7.5;
      pose.rc[i] = Math.cos(entity * 0.3);
      pose.rs[i] = Math.sin(entity * 0.3);
    });
    // The table takes the roots only with the queue columns' own length; the capacity goes to the kernel alone.
    const source = worker._fillEmitSource(entities.length, MAX, worker._renderableY, worker._renderableType,
      worker._renderableIndex, pose.x, pose.y, pose.rc, pose.rs, true, false, false);
    const b = worker._emitWasm;
    setEmitKeyFrames(b, frame, since);
    assert.ok(worker._writeEmitTable(source, 0), 'the kernel takes the columns');
    const rows = b.emitRows(b.tableByte, entities.length, capacity, EMIT_BOUNDS, 1 / 60, 1, worker._zBand);
    assert.ok(rows >= 0, 'the kernel took the frame');
    return { rows, instances: b.results[0], overflow: b.results[4], casters: b.results[5] };
  };
  return { worker, pose, emit };
}

async function bootGpuPieces(opts) {
  const k = await boot(opts);
  setEmitGpuPieces(k.worker._emitWasm, true);
  return k;
}

const maxLayersOf = (root) => pieceClipMaxLayers(AdobeAnimRegistry.getAsset(root.assetId))[root.clip];

/** The layers of the frame a root shows now: the rows the CPU path writes for it. */
function layersNow(root) {
  const asset = AdobeAnimRegistry.getAsset(root.assetId);
  const C = root.component;
  const units = clockUnits(NOW, C.animationStart[root.entity], C.animationRate[root.entity]);
  const frame = pieceClipFrame(asset, root.clip, units, root.loop !== 0);
  return asset.framePieceCount[asset.clipFrameStart[root.clip] + frame];
}

function markOf(key) {
  if ((key >>> 0) < KEY_CHANGED) {
    assert.equal(key & KEY_TEX_ONLY, 0, 'the texture-only bit without the changed one');
    return UNMARKED;
  }
  return (key & KEY_TEX_ONLY) !== 0 ? RECORD_ONLY : FULL;
}

/** Each root row's mark; every key names its entity. */
function marks(worker, entities = ROOTS.map((r) => r.entity)) {
  return entities.map((entity, row) => {
    const key = worker.renderQueueKey[row];
    assert.equal(key & 0x3fffffff, entity, `row ${row}'s key names its entity`);
    return markOf(key);
  });
}

test('a piece root is one row: its pose, statics, record, instance count and key', async () => {
  const { worker: w, pose, emit } = await bootGpuPieces();
  const { base } = pieceClipBases(AdobeAnimRegistry.assetById);
  assert.ok(base[lpcId] > 0, 'the .lpc clips do not start at global clip 0');
  for (const root of ROOTS) assert.ok(maxLayersOf(root) > 1, 'a clip of several layers');

  w.renderQueuePieces.fill(0xab);
  w.renderQueueTextureId.fill(0xabab);
  w.renderQueueType.fill(0xab);
  const got = emit();

  assert.equal(got.rows, ROOTS.length, 'one row a root');
  assert.equal(got.overflow, 0);
  assert.equal(got.instances, ROOTS.reduce((sum, root) => sum + maxLayersOf(root), 0), 'results word 0: the instances');
  ROOTS.forEach((root, row) => {
    const C = root.component;
    const i = root.entity;
    const label = `row ${row}`;
    assert.equal(w.renderQueueType[row], 6, `${label}: type`);
    // No frame (preRenderEmit.c PIECE_ROOT_TEXTURE): what reads the texture and not the record draws nothing for it.
    assert.equal(w.renderQueueTextureId[row], 0xffff, `${label}: textureId`);
    assert.equal(w.renderQueueX[row], pose.x[row], `${label}: x`);
    assert.equal(w.renderQueueY[row], pose.y[row], `${label}: y`);
    const rc = pose.rc[row] * C.rotC[i] - pose.rs[row] * C.rotS[i];
    const rs = pose.rs[row] * C.rotC[i] + pose.rc[row] * C.rotS[i];
    assert.equal(w.renderQueueRotC[row], Math.fround(rc), `${label}: rotC`);
    assert.equal(w.renderQueueRotS[row], Math.fround(rs), `${label}: rotS`);
    for (const [column, field] of [['ScaleX', 'scaleX'], ['ScaleY', 'scaleY'], ['AnchorX', 'anchorX'],
      ['AnchorY', 'anchorY'], ['Alpha', 'alpha'], ['Tint', 'tint']]) {
      assert.equal(w[`renderQueue${column}`][row], C[field][i], `${label}: ${field}`);
    }
    assert.equal(w.renderQueueKey[row] & 0x3fffffff, i, `${label}: key`);
    const start = (C.animationStart[i] | (root.loop ? ANIM_LOOP : 0) | ANIM_PIECE) >>> 0;
    assert.equal(w.renderQueueAnimStart[row], start, `${label}: animStart`);
    assert.ok(C.animationStart[i] <= CLOCK_MASK && toHalf(C.animationRate[i]) > 0);
    const word = (ANIM_RECORD | ((base[root.assetId] + root.clip) << 16) | toHalf(C.animationRate[i])) >>> 0;
    assert.equal(w.renderQueueAnimWord[row], word, `${label}: animWord`);
    assert.equal(w.renderQueuePieces[row], maxLayersOf(root), `${label}: pieces`);
  });
});

test('the other rows of a frame with roots have no pieces', async () => {
  const { worker: w, emit } = await bootGpuPieces();
  const [a, b] = ROOTS;
  w.renderQueuePieces.fill(0xab);
  const got = emit({ entities: [SPRITE, a.entity, SPRITE, b.entity, SPRITE] });
  assert.equal(got.rows, 5);
  assert.deepEqual([...w.renderQueuePieces.subarray(0, 5)], [0, maxLayersOf(a), 0, maxLayersOf(b), 0]);
  assert.equal(got.instances, maxLayersOf(a) + maxLayersOf(b));
});

test('a root is marked in full at first and not again while nothing changes', async () => {
  const { worker: w, emit } = await bootGpuPieces();
  emit({ frame: 1, since: 0 });
  assert.deepEqual(marks(w), [FULL, FULL, FULL]);
  emit({ frame: 2, since: 1 });
  assert.deepEqual(marks(w), [UNMARKED, UNMARKED, UNMARKED]);
});

test('a static written straight into the component column marks the root in full, once', async () => {
  const { worker: w, emit } = await bootGpuPieces();
  emit({ frame: 1, since: 0 });
  emit({ frame: 2 });
  let frame = 2;
  for (const field of ['alpha', 'tint', 'scaleX', 'scaleY', 'anchorX', 'anchorY']) {
    const { component: C, entity } = ROOTS[1];
    C[field][entity] = field === 'tint' ? 0xabcdef : C[field][entity] * 0.5;
    emit({ frame: ++frame });
    assert.deepEqual(marks(w), [UNMARKED, FULL, UNMARKED], field);
    emit({ frame: ++frame });
    assert.deepEqual(marks(w), [UNMARKED, UNMARKED, UNMARKED], `${field}, the frame after`);
  }
});

test('a change of clip or clock start alone (play) marks the record only', async () => {
  const { worker: w, emit } = await bootGpuPieces();
  emit({ frame: 1, since: 0 });
  emit({ frame: 2 });
  const [adobe, lpc] = ROOTS;
  lpc.component.clipId[lpc.entity] = lpc.clip + 1;
  emit({ frame: 3 });
  assert.deepEqual(marks(w), [UNMARKED, RECORD_ONLY, UNMARKED], 'clip');
  adobe.component.animationStart[adobe.entity] = NOW - 5;
  emit({ frame: 4 });
  assert.deepEqual(marks(w), [RECORD_ONLY, UNMARKED, UNMARKED], 'clock start');
  // Pixi did not draw frame 4: its change is marked again.
  emit({ frame: 5, since: 3 });
  assert.deepEqual(marks(w), [RECORD_ONLY, UNMARKED, UNMARKED], 'after a frame Pixi did not draw');
});

test('a root out of the queue for a frame is marked in full as it comes back', async () => {
  const { worker: w, emit } = await bootGpuPieces();
  const all = ROOTS.map((r) => r.entity);
  emit({ frame: 1, since: 0 });
  emit({ frame: 2 });
  emit({ frame: 3, entities: [all[0], all[2]] });
  assert.deepEqual(marks(w, [all[0], all[2]]), [UNMARKED, UNMARKED]);
  emit({ frame: 4 });
  assert.deepEqual(marks(w), [UNMARKED, FULL, UNMARKED]);
});

test('a root whose entity draws a sprite too expands on the CPU', async () => {
  const { worker: w, emit } = await bootGpuPieces();
  const [first, both, last] = ROOTS;
  SpriteRenderer.active[both.entity] = 1;
  const layers = layersNow(both);
  assert.ok(layers > 1);
  w.renderQueuePieces.fill(0xab);
  const got = emit();
  assert.equal(got.rows, 2 + layers, 'a row a layer');
  assert.equal(got.instances, maxLayersOf(first) + maxLayersOf(last), 'only the other roots count instances');
  for (let row = 1; row <= layers; row++) {
    assert.equal(w.renderQueueKey[row], KEY_NONE, `row ${row}: key`);
    assert.equal(w.renderQueuePieces[row], 0, `row ${row}: pieces`);
  }
  assert.equal(w.renderQueuePieces[0], maxLayersOf(first));
  assert.equal(w.renderQueuePieces[1 + layers], maxLayersOf(last));
  assert.equal(w.renderQueueKey[1 + layers] & 0x3fffffff, last.entity);
});

test('with GPU pieces off, the default, a keyed queue expands its roots', async () => {
  const { worker: w, emit } = await boot();
  assert.equal(w._emitWasm.gpuPieces, false);
  const rows = ROOTS.reduce((sum, root) => sum + layersNow(root), 0);
  assert.ok(rows > ROOTS.length);
  w.renderQueuePieces.fill(0xab);
  const got = emit({ frame: 1, since: 0 });
  assert.equal(got.rows, rows, 'a row a layer');
  assert.equal(got.instances, 0);
  for (let row = 0; row < rows; row++) assert.equal(w.renderQueueKey[row], KEY_NONE, `row ${row}: key`);
  assert.ok(w.renderQueuePieces.subarray(0, rows).every((v) => v === 0xab), 'the pieces column is not written');
});

// DX-ONEPATH step 2: roots held back (while Pixi's by-row batch has not said its clips or its keyed casters) have no row,
// neither one the GPU expands nor their layers; the other rows go as before, and a root back is sent in full. The GPU
// form on wins over a hold.
test('roots held back have no row, the other rows go as before, and a root back is marked in full', async () => {
  const { worker: w, emit } = await boot();
  const b = w._emitWasm;
  const entities = [ROOTS[0].entity, SPRITE, ROOTS[1].entity, ROOTS[2].entity];
  setEmitGpuPieces(b, true);
  emit({ entities, frame: 1, since: 0 });
  let got = emit({ entities, frame: 2, since: 1 });
  assert.equal(got.rows, 4, 'a row a root');
  assert.deepEqual(marks(w, entities), [UNMARKED, UNMARKED, UNMARKED, UNMARKED]);
  setEmitGpuPieces(b, false);
  setEmitPiecesHeld(b, true);
  w.renderQueueKey.fill(0xabcdef);
  got = emit({ entities, frame: 3, since: 2 });
  assert.deepEqual([got.rows, got.instances, got.casters, got.overflow], [1, 0, 0, 0], "the sprite's row alone");
  assert.equal(w.renderQueueKey[0] & 0x3fffffff, SPRITE);
  assert.equal(w.renderQueueKey[1], 0xabcdef, 'nothing after it');
  setEmitPiecesHeld(b, false);
  setEmitGpuPieces(b, true);
  got = emit({ entities, frame: 4, since: 3 });
  assert.equal(got.rows, 4);
  assert.deepEqual(marks(w, entities), [FULL, UNMARKED, FULL, FULL], 'the roots back in full, the sprite as it was');
  setEmitPiecesHeld(b, true);
  got = emit({ entities, frame: 5, since: 4 });
  assert.equal(got.rows, 4, 'the GPU form on: not held');
});

test('a sprite row taking the slot a GPU root held is sent in full at once, whichever row comes first', async () => {
  for (const spriteFirst of [false, true]) {
    const { worker: w, emit } = await bootGpuPieces();
    const [first, both, last] = ROOTS;
    emit({ frame: 1, since: 0 });
    emit({ frame: 2 });
    for (const [field, value] of [['active', 1], ['spritesheetId', 1], ['scaleX', 1], ['scaleY', 1], ['alpha', 1]]) {
      SpriteRenderer[field][both.entity] = value;
    }
    SpriteRenderer.keyedDirty.fill(0);
    const pair = spriteFirst ? [[both.entity, 0], [both.entity, 6]] : [[both.entity, 6], [both.entity, 0]];
    const rows = [[first.entity, 6], ...pair, [last.entity, 6]];
    const entities = rows.map((r) => r[0]);
    const types = rows.map((r) => r[1]);
    const spriteRow = spriteFirst ? 1 : 1 + layersNow(both);
    const markAt = (frame) => {
      emit({ frame, entities, types });
      assert.equal(w.renderQueueType[spriteRow], 0, `frame ${frame}: the sprite's row`);
      return markOf(w.renderQueueKey[spriteRow]);
    };
    assert.equal(markAt(3), FULL, spriteFirst ? 'sprite first' : 'root first');
    assert.equal(markAt(4), UNMARKED, 'and not again');
  }
});

test('an entity whose root becomes a sprite alone sends the sprite in full, with no setter\'s flag', async () => {
  const { worker: w, emit } = await bootGpuPieces();
  const [first, gone, last] = ROOTS;
  emit({ frame: 1, since: 0 });
  emit({ frame: 2 });
  gone.component.active[gone.entity] = 0;
  for (const [field, value] of [['active', 1], ['spritesheetId', 1], ['scaleX', 1], ['scaleY', 1], ['alpha', 1]]) {
    SpriteRenderer[field][gone.entity] = value;
  }
  SpriteRenderer.keyedDirty.fill(0);
  const entities = [first.entity, gone.entity, last.entity];
  emit({ frame: 3, entities, types: [6, 0, 6] });
  assert.deepEqual(marks(w, entities), [UNMARKED, FULL, UNMARKED]);
  emit({ frame: 4, entities, types: [6, 0, 6] });
  assert.equal(markOf(w.renderQueueKey[1]), UNMARKED, 'and not again');
});

test('a root back to one row after its entity drew a sprite too is marked in full, with no setter\'s flag', async () => {
  const { worker: w, emit } = await bootGpuPieces();
  const both = ROOTS[1];
  emit({ frame: 1, since: 0 });
  emit({ frame: 2 });
  SpriteRenderer.active[both.entity] = 1;
  emit({ frame: 3 });
  SpriteRenderer.active[both.entity] = 0;
  SpriteRenderer.keyedDirty.fill(0);
  emit({ frame: 4 });
  assert.deepEqual(marks(w), [UNMARKED, FULL, UNMARKED]);
});

test('step 8: the worker leaves roots to the GPU while Pixi can expand them (PIECES), every row asked for or not', async () => {
  const { worker: w, pose } = await boot();
  assert.equal(w._keyedFrames, true, 'keyed frames');
  const H = w._keyedHeader;
  const entities = ROOTS.map((r) => r.entity);
  const run = () => {
    entities.forEach((entity, i) => {
      w._renderableType[i] = 6;
      w._renderableIndex[i] = entity;
      w._renderableY[i] = 0;
      pose.x[i] = 100 + entity;
      pose.y[i] = 200 + entity;
      pose.rc[i] = 1;
      pose.rs[i] = 0;
    });
    const source = w._fillEmitSource(entities.length, MAX, w._renderableY, w._renderableType, w._renderableIndex,
      pose.x, pose.y, pose.rc, pose.rs, true, false, false);
    const rows = w.emitSpriteQueue(16, source);
    return { rows, roots: H[PIXI_KEYED_HEADER.ROOTS0 + w._queueBuf], gpu: w._emitWasm.gpuPieces };
  };
  const cpuRows = ROOTS.reduce((sum, root) => sum + layersNow(root), 0);
  const instances = ROOTS.reduce((sum, root) => sum + maxLayersOf(root), 0);
  // The first frame copies the registry into the emit's tables, and with them its piece clips.
  H[PIXI_KEYED_HEADER.ROOTS0 + w._queueBuf] = 0xdead;
  assert.deepEqual(run(), { rows: cpuRows, roots: 0, gpu: false }, 'Pixi has said nothing: a row a layer');
  const clips = pieceClipBases(AdobeAnimRegistry.assetById).clips;
  assert.ok(clips > 0);
  assert.equal(w._emitPieceClips, clips);
  H[PIXI_KEYED_HEADER.PIECES] = clips;
  assert.deepEqual(run(), { rows: ROOTS.length, roots: instances, gpu: true }, 'Pixi expands them: a row a root');
  // DX-ONEPATH step 2: a frame Pixi could not draw keyed it keeps, and it asks for every row (DRAWN 0): the roots still go
  // to the GPU, a row a root.
  H[PIXI_KEYED_HEADER.DRAWN] = 0;
  assert.deepEqual(run(), { rows: ROOTS.length, roots: instances, gpu: true }, 'every row asked for: still a row a root');
  H[PIXI_KEYED_HEADER.PIECES] = clips + 1;
  assert.deepEqual(run(), { rows: cpuRows, roots: 0, gpu: false }, 'a clip table of another registry');
  H[PIXI_KEYED_HEADER.PIECES] = clips;
  // Step 7: shadows read the queue's rows (sun casters): roots go to the GPU only while the casters go as keyed rows,
  // which carry a root's code for Pixi to expand (_piecesCastKeyed).
  w.shadowsEnabled = true;
  const caps = w.gpuQueueCaps;
  w.gpuQueueCaps = { ...(caps || {}), maxSun: 64 };
  H[PIXI_KEYED_HEADER.LIVE] = 0;
  assert.deepEqual(run(), { rows: cpuRows, roots: 0, gpu: false }, 'Pixi\'s maps draw no keyed caster rows: the casters go full');
  assert.ok(w._keyedKeyBase > 0);
  H[PIXI_KEYED_HEADER.LIVE] = 1;
  assert.deepEqual(run(), { rows: ROOTS.length, roots: instances, gpu: true }, 'keyed caster rows: the roots on the GPU');
  // DX-ONEPATH item 4: a caster's own way (a kind, a frame of its own) goes by key: the rows stay keyed, the roots too.
  w._casterKindsOn = true;
  w._shadowFramesOn = true;
  assert.deepEqual(run(), { rows: ROOTS.length, roots: instances, gpu: true }, 'a caster\'s own way: still a row a root');
  w._casterKindsOn = false;
  w._shadowFramesOn = false;
  w.gpuQueueCaps = caps;
  w.shadowsEnabled = false;
  assert.deepEqual(run(), { rows: ROOTS.length, roots: instances, gpu: true });
});

// DX-ONEPATH step 2: a batch drawn by queue row (FORM) says its piece clips and registers its keyed casters at load;
// until both are said, its roots are held back (no row), never expanded on the CPU. Before the batch is made (FORM 0) the
// emit still expands them (DX-ONEPATH item 4: a caster's own way no longer does). Held for 120 frames in a row is said once.
test("step 2: a by-row batch's roots are held back until Pixi says its clips and keyed casters, never expanded", async () => {
  const { worker: w, pose } = await boot();
  const H = w._keyedHeader;
  const entities = [ROOTS[0].entity, SPRITE, ROOTS[1].entity, ROOTS[2].entity];
  const run = () => {
    entities.forEach((entity, i) => {
      w._renderableType[i] = entity === SPRITE ? 0 : 6;
      w._renderableIndex[i] = entity;
      w._renderableY[i] = 0;
      pose.x[i] = 100 + entity;
      pose.y[i] = 200 + entity;
      pose.rc[i] = 1;
      pose.rs[i] = 0;
    });
    const source = w._fillEmitSource(entities.length, MAX, w._renderableY, w._renderableType, w._renderableIndex,
      pose.x, pose.y, pose.rc, pose.rs, true, false, false);
    const rows = w.emitSpriteQueue(16, source);
    const b = w._emitWasm;
    return { rows, roots: H[PIXI_KEYED_HEADER.ROOTS0 + w._queueBuf], gpu: b.gpuPieces, held: b.piecesHeld };
  };
  const cpuRows = 1 + ROOTS.reduce((sum, root) => sum + layersNow(root), 0);
  const instances = ROOTS.reduce((sum, root) => sum + maxLayersOf(root), 0);
  const clips = pieceClipBases(AdobeAnimRegistry.assetById).clips;
  const heldBack = { rows: 1, roots: 0, gpu: false, held: true };
  const onGpu = { rows: 4, roots: instances, gpu: true, held: false };
  const expanded = { rows: cpuRows, roots: 0, gpu: false, held: false };
  H[PIXI_KEYED_HEADER.FORM] = PIXI_KEYED_FORM.ROWS;
  H[PIXI_KEYED_HEADER.PIECES] = 0;
  assert.deepEqual(run(), heldBack, "its clips not said: the sprite's row alone");
  H[PIXI_KEYED_HEADER.PIECES] = clips + 1;
  assert.deepEqual(run(), heldBack, 'a clip table of another registry');
  H[PIXI_KEYED_HEADER.PIECES] = clips;
  assert.deepEqual(run(), onGpu, 'said: a row a root');
  // The sun's casters: roots wait for the keyed casters too, which carry a root's code for Pixi to cast its layers.
  w.shadowsEnabled = true;
  const caps = w.gpuQueueCaps;
  w.gpuQueueCaps = { ...(caps || {}), maxSun: 64 };
  try {
    H[PIXI_KEYED_HEADER.LIVE] = 0;
    assert.deepEqual(run(), heldBack, 'keyed casters not registered');
    H[PIXI_KEYED_HEADER.LIVE] = 1;
    assert.deepEqual(run(), onGpu, 'registered');
    w._casterKindsOn = true;
    assert.deepEqual(run(), onGpu, "a caster's own way: by key, a row a root");
    w._casterKindsOn = false;
    H[PIXI_KEYED_HEADER.FORM] = 0;
    H[PIXI_KEYED_HEADER.PIECES] = 0;
    assert.deepEqual(run(), expanded, 'no keyed batch made yet: expanded');
    // Held frame after frame (a Pixi that never says): said once, at the 120th.
    H[PIXI_KEYED_HEADER.FORM] = PIXI_KEYED_FORM.ROWS;
    const said = [];
    const warn = console.warn;
    console.warn = (...args) => said.push(args.join(' '));
    try {
      for (let f = 0; f < 119; f++) run();
      assert.equal(said.length, 0, '119 frames held: nothing said');
      run();
      assert.equal(said.length, 1, 'the 120th: said');
      assert.match(said[0], /held back for 120 frames/);
      for (let f = 0; f < 200; f++) run();
      assert.equal(said.length, 1, 'once');
    } finally {
      console.warn = warn;
    }
    H[PIXI_KEYED_HEADER.PIECES] = clips;
    assert.deepEqual(run(), onGpu);
    assert.equal(w._piecesHeldFrames, 0, 'the count starts again');
  } finally {
    w.gpuQueueCaps = caps;
    w.shadowsEnabled = false;
  }
});

// Step 7: a frame whose roots went to the GPU casts them only from keyed rows. Its sun rows gone full would draw the roots
// as nothing: last frame's shadows stand (DX-ONEPATH item 4: no back-off, nothing sends such a frame's rows full any
// more); a keyed frame with roots flags its rows for Pixi's expansion.
/**
 * The ShadowCasters of the cases: the first and the last root cast (heights 1.75 and 0.5, offsets of their own, which a
 * composite of pieces does not use), the middle one does not.
 */
function castFirstAndLast() {
  const [a, b, c] = ROOTS;
  assert.equal(ShadowCaster.active.buffer, AdobeAnimComponent.active.buffer, 'ShadowCaster is in the memory');
  for (const [root, active, h] of [[a, 1, 1.75], [b, 0, 2], [c, 1, 0.5]]) {
    ShadowCaster.active[root.entity] = active;
    ShadowCaster.heightMultiplier[root.entity] = h;
    ShadowCaster.anchorOffsetX[root.entity] = 0.3;
    ShadowCaster.anchorOffsetY[root.entity] = -0.2;
  }
  return [1.75, 0, 0.5];
}

test('the CPU path casts every piece from its root\'s ground, and the character once', async () => {
  const { worker: w, pose, emit } = await boot({ casters: true });
  const heights = castFirstAndLast();
  const layers = ROOTS.map(layersNow);
  assert.ok(layers.every((n) => n > 1), 'characters of several pieces');
  w.renderQueueShadowH.fill(9);
  const got = emit();
  assert.equal(got.rows, layers.reduce((a, b) => a + b, 0), 'a row a piece');
  let row = 0;
  ROOTS.forEach((root, k) => {
    const h = heights[k];
    const gx = pose.x[k];
    const gy = pose.y[k];
    for (let j = 0; j < layers[k]; j++, row++) {
      const label = `root ${k}, piece ${j}`;
      // The first piece casts with the root's height (the caster lists count it), the others with it negated.
      assert.equal(w.renderQueueShadowH[row], h > 0 ? Math.fround(j === 0 ? h : -h) : 0, `${label}: height`);
      // Every piece's offset from the root's ground, its position (never a piece's own frame base).
      assert.equal(w.renderQueueShadowOffX[row], h > 0 ? Math.fround(w.renderQueueX[row] - gx) : 0, `${label}: offset x`);
      assert.equal(w.renderQueueShadowOffY[row], h > 0 ? Math.fround(w.renderQueueY[row] - gy) : 0, `${label}: offset y`);
    }
  });
  assert.equal(got.casters, layers[0] + layers[2], 'results word 5: the rows that cast');
  const idx = new Uint32Array(MAX);
  const n = compactShadowCasterIndices(w.renderQueueShadowH, w.renderQueueType, got.rows, idx);
  assert.deepEqual([...idx.subarray(0, n)], [0, layers[0] + layers[1]], 'one caster a character, its first piece');
});

test('a root the GPU expands casts from its one row as before, and only the CPU\'s pieces count in word 5', async () => {
  const { worker: w, emit } = await bootGpuPieces({ casters: true });
  const heights = castFirstAndLast();
  const got = emit();
  assert.equal(got.rows, ROOTS.length);
  assert.equal(got.casters, 0);
  ROOTS.forEach((root, row) => {
    assert.equal(w.renderQueueShadowH[row], Math.fround(heights[row]), `root ${row}: the ShadowCaster's height`);
    assert.equal(w.renderQueueShadowOffX[row], heights[row] > 0 ? Math.fround(0.3) : 0, `root ${row}: its offsets`);
  });
  // The last root's entity draws a sprite too: it expands on the CPU, a caster a character there.
  const last = ROOTS[2];
  SpriteRenderer.active[last.entity] = 1;
  const mixed = emit({ frame: 2 });
  assert.equal(mixed.rows, 2 + layersNow(last));
  assert.equal(mixed.casters, layersNow(last));
  assert.equal(w.renderQueueShadowH[2], Math.fround(0.5));
  assert.ok([...w.renderQueueShadowH.subarray(3, mixed.rows)].every((v) => v === Math.fround(-0.5)));
});

test('step 7: a frame with GPU roots whose sun rows went full keeps last frame\'s shadows', async () => {
  const { worker: w } = await boot();
  w.shadowsEnabled = true;
  const caps = w.gpuQueueCaps;
  w.gpuQueueCaps = { ...(caps || {}), maxSun: 64 };
  const calls = [];
  const sun = w._packGpuSun;
  const republish = w._republishGpuShadows;
  const stamp = w._stampAgainstSun;
  let keyed = false;
  w._packGpuSun = () => {
    w._gpuSunKeyed = keyed;
    return 3;
  };
  w._republishGpuShadows = () => calls.push('republish');
  w._stampAgainstSun = () => 0;
  w.shadowUpdateInterval = 1;
  const said = [];
  const error = console.error;
  console.error = (msg) => said.push(String(msg));
  try {
    w._emitPieceInstances = 12;
    const res = w._packGpuShadows({}, {});
    assert.deepEqual(calls, ['republish'], 'last frame\'s shadows');
    assert.equal(said.length, 1, 'said, as an engine bug');
    assert.match(said[0], /without an entity key/);
    const live = w._keyedHeader[PIXI_KEYED_HEADER.LIVE];
    w._keyedHeader[PIXI_KEYED_HEADER.LIVE] = 1;
    assert.equal(w._piecesCastKeyed(), true, 'the roots stay on the GPU: no wait');
    w._keyedHeader[PIXI_KEYED_HEADER.LIVE] = live;
    w._packGpuShadows({}, {});
    assert.equal(calls.length, 2, 'and again');
    assert.equal(said.length, 1, 'said once');
    keyed = true;
    const out = w._packGpuShadows({}, {});
    assert.equal(calls.length, 2, 'keyed rows: no republish');
    assert.equal(out.keyed, true);
    assert.equal(out.pieces, true, 'the rows carry roots\' codes');
    w._emitPieceInstances = 0;
    keyed = false;
    const plain = w._packGpuShadows({}, {});
    assert.equal(calls.length, 2, 'no roots: full rows as before');
    assert.equal(plain.pieces, false);
    assert.equal(res, plain, 'one result object');
  } finally {
    console.error = error;
    w._packGpuSun = sun;
    w._republishGpuShadows = republish;
    w._stampAgainstSun = stamp;
    w.gpuQueueCaps = caps;
    w.shadowsEnabled = false;
  }
});
