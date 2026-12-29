// DX-GPUANIM phase 6 step 1 (docs/internal/GPU_ANIMATION_PLAN.md): with setEmitGpuPieces on, preRenderEmit.wasm writes
// a piece root (collector type 6, Adobe or .lpc) of a keyed queue with records as one row that Pixi expands on the GPU,
// not a row a layer. On a real pre-render worker and its column table: the root's row and instance count, the pieces
// column of the other rows, the key's marks, and the roots that have no row (DX-ONEPATH: held back while GPU pieces are
// off, and what a scene cannot load with; the emit never expands a root on the CPU). Two assets, a uniform Adobe
// one registered before the .lpc fixture, so the .lpc clips' global ids do not start at 0.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { ShadowCaster } from '../../src/components/shadowCaster.js';
import { AdobeAnimComponent } from '../../src/components/adobeAnimComponent.js';
import { LpcAnimComponent } from '../../src/components/lpcAnimComponent.js';
import { AdobeAnimRegistry } from '../../src/core/adobeAnimRegistry.js';
import { lpcPieceAsset } from '../../src/core/animationClips.js';
import { computeBufferSize, RENDER_QUEUE_CAMERA_BYTES } from '../../src/render/renderQueueLayout.js';
import { computeGpuQueueBufferSize, gpuQueueCaps } from '../../src/render/gpuQueueLayout.js';
import {
  LIGHT_FLAG_KEYED_CASTERS, LIGHT_FLAG_PIECE_CASTERS, LIGHT_HDR_FLAGS, LIGHT_SLOT_NEWEST, LIGHT_STATE_WORDS,
  computeLightSlotBytes, createLightSlotViews, lightSlotSerial,
} from '../../src/render/lightSlots.js';
import { ANIM_PIECE, ANIM_RECORD } from '../../src/render/animRecord.js';
import { ANIM_LOOP } from '../reference/animRecord.mjs';
import { pieceClipBases, pieceClipMaxLayers } from '../../src/render/pieceClipTable.js';
import { pieceTablesOf } from '../helpers/pieceLayers.mjs';
import { createRenderQueueMemory } from '../../src/util/renderQueueMemory.js';
import { PIXI_KEYED_FORM, PIXI_KEYED_HEADER } from '../../src/util/wasmMemoryMap.js';
import { CLOCK_MASK, clockRateOf, toHalf } from '../../src/util/animationClock.js';
import { EMIT_BOUNDS, setEmitGpuPieces, setEmitKeyFrames } from '../../src/workers/preRenderEmitClient.js';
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
    ...pieceTablesOf(pieces, (p) => ({ x: p * 3, y: -p })),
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
    textureBytes: 1 << 20,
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
        sync: new SharedArrayBuffer(12),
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

  // The collect writes each row's pose into the queue's own columns (N-501), which the emit reads; `pose` keeps a copy
  // of what it wrote, by collector row, for the checks.
  const pose = { x: new Float32Array(MAX), y: new Float32Array(MAX), rc: new Float32Array(MAX), rs: new Float32Array(MAX) };

  /**
   * One emit of the main queue as queue frame `frame`, Pixi having drawn `since`: the rows' collector entries are
   * `entities` (a sprite for SPRITE, else a root); `upright`: every pose unturned; `skip`: Pixi reads the marked rows' statics alone.
   */
  const emit = ({ entities = ROOTS.map((r) => r.entity), types = null, frame = 1, since = frame - 1, capacity = MAX, upright = false, skip = false } = {}) => {
    entities.forEach((entity, i) => {
      worker._renderableType[i] = types ? types[i] : entity === SPRITE ? 0 : 6;
      worker._renderableIndex[i] = entity;
      worker._renderableY[i] = 0;
      pose.x[i] = 100 + entity * 10.25;
      pose.y[i] = 200 + entity * 7.5;
      pose.rc[i] = upright ? 1 : Math.cos(entity * 0.3);
      pose.rs[i] = upright ? 0 : Math.sin(entity * 0.3);
      worker.renderQueueX[i] = pose.x[i];
      worker.renderQueueY[i] = pose.y[i];
      worker.renderQueueRotC[i] = pose.rc[i];
      worker.renderQueueRotS[i] = pose.rs[i];
    });
    // The table takes the roots only with the queue columns' own length; the capacity goes to the kernel alone.
    const source = worker._fillEmitSource(entities.length, MAX, worker._renderableY, worker._renderableType,
      worker._renderableIndex, worker.renderQueueX, worker.renderQueueY, worker.renderQueueRotC, worker.renderQueueRotS,
      worker.renderQueueZ, true, false, false);
    const b = worker._emitWasm;
    setEmitKeyFrames(b, frame, since, skip);
    assert.ok(worker._writeEmitTable(source, 0), 'the kernel takes the columns');
    const rows = b.emitRows(b.tableByte, entities.length, capacity, EMIT_BOUNDS, 1 / 60, worker._zBand);
    assert.ok(rows >= 0, 'the kernel took the frame');
    return { rows, instances: b.results[0] };
  };
  return { worker, pose, emit };
}

async function bootGpuPieces(opts) {
  const k = await boot(opts);
  setEmitGpuPieces(k.worker._emitWasm, true);
  return k;
}

const maxLayersOf = (root) => pieceClipMaxLayers(AdobeAnimRegistry.getAsset(root.assetId))[root.clip];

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
  assert.equal(got.instances, ROOTS.reduce((sum, root) => sum + maxLayersOf(root), 0), 'results word 0: the instances');
  ROOTS.forEach((root, row) => {
    const C = root.component;
    const i = root.entity;
    const label = `row ${row}`;
    assert.equal(w.renderQueueType[row], 6, `${label}: type`);
    // No frame (preRenderEmit.c PIECE_ROOT_TEXTURE): what reads the texture and not the record draws nothing for it.
    assert.equal(w.renderQueueTextureId[row], 0xffffff, `${label}: textureId`);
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

// E-687, E-688: a root's row (adobe_root) holds a pose the collect did not write as it stands (the body's turn with the
// component's): its z and turn go into the emit's word (results[7]: 2 a z not +0, 4 a turn not (1, +0)).
test('a root row\'s z and turn go into the emit\'s pose word', async () => {
  const { worker: w, emit } = await bootGpuPieces();
  for (const root of ROOTS) {
    root.component.rotC[root.entity] = 1;
    root.component.rotS[root.entity] = 0;
  }
  w.renderQueueZ.fill(0);
  const seen = (opts) => {
    assert.equal(emit({ upright: true, ...opts }).rows, ROOTS.length);
    return w._emitWasm.results[7];
  };
  assert.equal(seen(), 0, 'upright on the floor');
  const last = ROOTS.length - 1;
  const root = ROOTS[last];
  w.renderQueueZ[last] = -0;
  assert.equal(seen(), 2, 'a root at z -0');
  w.renderQueueZ[last] = 0;
  root.component.rotS[root.entity] = 1e-7;
  assert.equal(seen(), 4, 'a root turned by its component');
  root.component.rotS[root.entity] = 0;
  assert.equal(seen({ upright: false }), 4, 'roots turned by their bodies');
  assert.equal(seen(), 0, 'upright again');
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

// E-312 step 2, for a root as for a sprite: what every row's passes read (pose, scale, alpha, type, texture, pieces) is
// written every frame, for a row holds another entity from one frame to the next; the rest only where the key is marked.
test('with Pixi reading the marked rows alone, an unmarked root leaves its tint, anchor and record unwritten', async () => {
  const { worker: w, emit } = await bootGpuPieces();
  emit({ frame: 1, since: 0 });
  const read = ['Tint', 'AnchorX', 'AnchorY', 'AnimStart', 'AnimWord'];
  const always = ['X', 'Y', 'RotC', 'RotS', 'ScaleX', 'ScaleY', 'Alpha', 'Type', 'TextureId', 'Pieces'];
  const rows = (names) => names.map((c) => [...w[`renderQueue${c}`].subarray(0, ROOTS.length)]);
  const whole = rows(read);
  const every = rows(always);
  const spoil = () => { for (const c of [...read, ...always]) w[`renderQueue${c}`].fill(9, 0, ROOTS.length); };
  spoil();
  emit({ frame: 2, skip: true });
  assert.deepEqual(marks(w), [UNMARKED, UNMARKED, UNMARKED]);
  assert.deepEqual(rows(always), every, 'what each row is read for');
  for (const column of rows(read)) assert.deepEqual(column, [9, 9, 9], 'left as it was');
  const [adobe, lpc] = ROOTS;
  lpc.component.alpha[lpc.entity] *= 0.5;
  adobe.component.loop[adobe.entity] ^= 1;
  spoil();
  emit({ frame: 3, skip: true });
  assert.deepEqual(marks(w), [RECORD_ONLY, FULL, UNMARKED]);
  rows(read).forEach((column, k) => {
    assert.equal(column[1], whole[k][1], `${read[k]} of the root marked in full`);
    assert.equal(column[2], 9, `${read[k]} of the unmarked one`);
  });
  assert.equal(w.renderQueueAnimStart[0], (whole[3][0] ^ ANIM_LOOP) >>> 0, 'the record of the one whose record moved');
  assert.equal(w.renderQueueAnimWord[0], whole[4][0]);
  // Pixi asks for every row: all of them, whatever changed.
  spoil();
  emit({ frame: 4, since: 0, skip: true });
  assert.deepEqual(marks(w), [FULL, FULL, FULL]);
  assert.deepEqual(rows(read)[1], whole[1]);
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

// A scene cannot load with one (sceneLoadLimits.js): the two rows would share the entity's key.
test('a root whose entity draws a sprite too has no row', async () => {
  const { worker: w, emit } = await bootGpuPieces();
  const [first, both, last] = ROOTS;
  SpriteRenderer.active[both.entity] = 1;
  w.renderQueuePieces.fill(0xab);
  const got = emit();
  assert.equal(got.rows, 2, 'the other roots, a row each');
  assert.equal(got.instances, maxLayersOf(first) + maxLayersOf(last), 'only the other roots count instances');
  assert.equal(w.renderQueuePieces[0], maxLayersOf(first));
  assert.equal(w.renderQueuePieces[1], maxLayersOf(last));
  assert.equal(w.renderQueueKey[1] & 0x3fffffff, last.entity);
});

// DX-ONEPATH: GPU pieces off (Pixi's by-row batch has not said its clips or its keyed casters) holds the roots back;
// nothing expands them on the CPU any more.
test('with GPU pieces off, the default, a keyed queue holds its roots back: no row', async () => {
  const { worker: w, emit } = await boot();
  assert.equal(w._emitWasm.gpuPieces, false);
  w.renderQueuePieces.fill(0xab);
  w.renderQueueKey.fill(0xabcdef);
  const got = emit({ frame: 1, since: 0 });
  assert.equal(got.rows, 0, 'no row');
  assert.equal(got.instances, 0);
  assert.equal(w.renderQueueKey[0], 0xabcdef, 'nothing written');
  assert.equal(w.renderQueuePieces[0], 0xab, 'the pieces column is not written');
});

// DX-ONEPATH step 2: roots held back (while Pixi's by-row batch has not said its clips or its keyed casters) have no row,
// neither one the GPU expands nor their layers; the other rows go as before, and a root back is sent in full.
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
  w.renderQueueKey.fill(0xabcdef);
  got = emit({ entities, frame: 3, since: 2 });
  assert.deepEqual([got.rows, got.instances], [1, 0], "the sprite's row alone");
  assert.equal(w.renderQueueKey[0] & 0x3fffffff, SPRITE);
  assert.equal(w.renderQueueKey[1], 0xabcdef, 'nothing after it');
  setEmitGpuPieces(b, true);
  got = emit({ entities, frame: 4, since: 3 });
  assert.equal(got.rows, 4);
  assert.deepEqual(marks(w, entities), [FULL, UNMARKED, FULL, FULL], 'the roots back in full, the sprite as it was');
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
    // The entity's root has no row while it draws a sprite too: the sprite's row is the second either way.
    const spriteRow = 1;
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

test('a root back after its entity drew a sprite too (no row then) is marked in full, with no setter\'s flag', async () => {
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
  const { worker: w } = await boot();
  assert.equal(w._keyedFrames, true, 'keyed frames');
  const H = w._keyedHeader;
  const entities = ROOTS.map((r) => r.entity);
  const run = () => {
    entities.forEach((entity, i) => {
      w._renderableType[i] = 6;
      w._renderableIndex[i] = entity;
      w._renderableY[i] = 0;
      w.renderQueueX[i] = 100 + entity;
      w.renderQueueY[i] = 200 + entity;
      w.renderQueueRotC[i] = 1;
      w.renderQueueRotS[i] = 0;
    });
    const source = w._fillEmitSource(entities.length, MAX, w._renderableY, w._renderableType, w._renderableIndex,
      w.renderQueueX, w.renderQueueY, w.renderQueueRotC, w.renderQueueRotS, w.renderQueueZ, true, false, false);
    const rows = w.emitSpriteQueue(16, source);
    return { rows, roots: H[PIXI_KEYED_HEADER.ROOTS0 + w._queueBuf], gpu: w._emitWasm.gpuPieces };
  };
  const instances = ROOTS.reduce((sum, root) => sum + maxLayersOf(root), 0);
  const heldBack = { rows: 0, roots: 0, gpu: false };
  H[PIXI_KEYED_HEADER.ROOTS0 + w._queueBuf] = 0xdead;
  assert.deepEqual(run(), heldBack, 'Pixi has said nothing: held back, no row');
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
  assert.deepEqual(run(), heldBack, 'a clip table of another registry');
  H[PIXI_KEYED_HEADER.PIECES] = clips;
  // Step 7: shadows read the queue's rows (sun casters): roots go to the GPU only while the casters go as keyed rows,
  // which carry a root's code for Pixi to expand (_piecesCastKeyed).
  w.shadowsEnabled = true;
  const caps = w.gpuQueueCaps;
  w.gpuQueueCaps = { ...(caps || {}), maxSun: 64 };
  H[PIXI_KEYED_HEADER.LIVE] = 0;
  assert.deepEqual(run(), heldBack, 'Pixi\'s maps draw no keyed caster rows: held back');
  assert.ok(w._keyedKeyBase > 0);
  H[PIXI_KEYED_HEADER.LIVE] = 1;
  assert.deepEqual(run(), { rows: ROOTS.length, roots: instances, gpu: true }, 'keyed caster rows: the roots on the GPU');
  // DX-ONEPATH item 4: a caster's own way (a kind, a frame of its own) goes by key: the rows stay keyed, the roots too.
  // (LW-2: the shadows' pack holds the scan's findings; LW-6: it is the lighting worker's, and pre-render holds none of
  // it, so nothing the scan finds can reach the gate.)
  assert.equal(w._shadowPack, undefined, 'pre-render holds no shadows\' pack');
  assert.deepEqual(run(), { rows: ROOTS.length, roots: instances, gpu: true }, 'a caster\'s own way: still a row a root');
  w.gpuQueueCaps = caps;
  w.shadowsEnabled = false;
  assert.deepEqual(run(), { rows: ROOTS.length, roots: instances, gpu: true });
});

// DX-ONEPATH step 2: a batch drawn by queue row (FORM) says its piece clips and registers its keyed casters at load;
// until both are said, its roots are held back (no row), never expanded on the CPU; before the batch is made (FORM 0) as
// well (the CPU expansion is gone). Held for 120 frames in a row is said once.
test("step 2: a by-row batch's roots are held back until Pixi says its clips and keyed casters, never expanded", async () => {
  const { worker: w } = await boot();
  const H = w._keyedHeader;
  const entities = [ROOTS[0].entity, SPRITE, ROOTS[1].entity, ROOTS[2].entity];
  const run = () => {
    entities.forEach((entity, i) => {
      w._renderableType[i] = entity === SPRITE ? 0 : 6;
      w._renderableIndex[i] = entity;
      w._renderableY[i] = 0;
      w.renderQueueX[i] = 100 + entity;
      w.renderQueueY[i] = 200 + entity;
      w.renderQueueRotC[i] = 1;
      w.renderQueueRotS[i] = 0;
    });
    const source = w._fillEmitSource(entities.length, MAX, w._renderableY, w._renderableType, w._renderableIndex,
      w.renderQueueX, w.renderQueueY, w.renderQueueRotC, w.renderQueueRotS, w.renderQueueZ, true, false, false);
    const rows = w.emitSpriteQueue(16, source);
    return { rows, roots: H[PIXI_KEYED_HEADER.ROOTS0 + w._queueBuf], gpu: w._emitWasm.gpuPieces };
  };
  const instances = ROOTS.reduce((sum, root) => sum + maxLayersOf(root), 0);
  const clips = pieceClipBases(AdobeAnimRegistry.assetById).clips;
  const heldBack = { rows: 1, roots: 0, gpu: false };
  const onGpu = { rows: 4, roots: instances, gpu: true };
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
    // A caster's own way: the scan's findings are the lighting worker's shadows' pack's (LW-6), which pre-render does not
    // hold: the gate is the same.
    assert.equal(w._shadowPack, undefined, 'pre-render holds no shadows\' pack');
    assert.deepEqual(run(), onGpu, "a caster's own way: by key, a row a root");
    H[PIXI_KEYED_HEADER.FORM] = 0;
    H[PIXI_KEYED_HEADER.PIECES] = 0;
    assert.deepEqual(run(), heldBack, 'no keyed batch made yet: held back too, never expanded');
    H[PIXI_KEYED_HEADER.FORM] = PIXI_KEYED_FORM.ROWS;
    H[PIXI_KEYED_HEADER.PIECES] = clips;
    assert.deepEqual(run(), onGpu, 'said');
    // Held frame after frame (a Pixi that never says): said once, at the 120th.
    H[PIXI_KEYED_HEADER.PIECES] = 0;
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

test('a root the GPU expands casts from its one row: the ShadowCaster\'s height and offsets', async () => {
  const { worker: w, emit } = await bootGpuPieces({ casters: true });
  const heights = castFirstAndLast();
  const got = emit();
  assert.equal(got.rows, ROOTS.length);
  ROOTS.forEach((root, row) => {
    assert.equal(w.renderQueueShadowH[row], Math.fround(heights[row]), `root ${row}: the ShadowCaster's height`);
    assert.equal(w.renderQueueShadowOffX[row], heights[row] > 0 ? Math.fround(0.3) : 0, `root ${row}: its offsets`);
  });
});

// DX-ONEPATH 4b: no full rows any more; a keyed scan that declines (a caster without an entity key) keeps last frame's
// shadows, roots or not. LW-3: it publishes no light slot (the newest keeps the last pack, which Pixi reads).
test('step 7: a frame with GPU roots whose keyed scan declined keeps last frame\'s shadows', async () => {
  const { worker: w } = await boot();
  // LW-6: the shadows' pack (ShadowPack, which holds its own shadows flag and caps) is the lighting worker's: a step packs
  // the newest queue slot, whose light inputs say whether pre-render's emit left roots to the GPU (QUEUE_LIGHT.PIECES).
  const lighting = await loadWorker('lightingWorker.js', 'lightingWorker');
  const pack = lighting._shadowPack;
  w.shadowsEnabled = true;
  pack.shadowsEnabled = true;
  const caps = w.gpuQueueCaps;
  const packCaps = pack.gpuQueueCaps;
  w.gpuQueueCaps = { ...(caps || {}), maxSun: 64 };
  pack.gpuQueueCaps = w.gpuQueueCaps;
  // LW-3: the two light slots, sized for these caps; each publish counts in the state word's serial. The render queue
  // stands in: a slot of no rows, never rewritten.
  const slotBytes = computeLightSlotBytes(w.gpuQueueCaps);
  const slotMemory = new SharedArrayBuffer(2 * slotBytes);
  const { _lightSlotViews: slots, _lightState: lightState, _queue: queue } = lighting;
  lighting._lightSlotViews = [
    createLightSlotViews(slotMemory, w.gpuQueueCaps, 0), createLightSlotViews(slotMemory, w.gpuQueueCaps, slotBytes),
  ];
  lighting._lightState = new Int32Array(LIGHT_STATE_WORDS);
  lighting._queue = { rows: () => ({}), torn: () => false };
  let frame = 0;
  /** The worker's step on the next queue frame (every frame due), `pieces` its slot's flag: the pack's result. */
  const packFrame = (pieces) => {
    frame++;
    lighting._packShadows(frame, frame, 1, false, pieces, false);
    return pack._gpuShadowsResult;
  };
  const published = () => lightSlotSerial(Atomics.load(lighting._lightState, 0));
  const newest = () => lighting._lightSlotViews[Atomics.load(lighting._lightState, 0) & LIGHT_SLOT_NEWEST];
  const sun = pack._packGpuSun;
  const stamp = pack._stampAgainstSun;
  let keyed = false;
  pack._packGpuSun = () => {
    pack._gpuSunKeyed = keyed;
    return keyed ? 3 : -1;
  };
  pack._keyedScanDeclinedWarned = false;
  pack._stampAgainstSun = () => 0;
  const said = [];
  const error = console.error;
  console.error = (msg) => said.push(String(msg));
  try {
    const res = packFrame(true);
    assert.equal(res.packed, false);
    assert.equal(published(), 0, 'nothing published: last frame\'s shadows');
    assert.equal(said.length, 1, 'said, as an engine bug');
    assert.match(said[0], /without an entity key/);
    const live = w._keyedHeader[PIXI_KEYED_HEADER.LIVE];
    w._keyedHeader[PIXI_KEYED_HEADER.LIVE] = 1;
    assert.equal(w._piecesCastKeyed(), true, 'the roots stay on the GPU: no wait');
    w._keyedHeader[PIXI_KEYED_HEADER.LIVE] = live;
    packFrame(true);
    assert.equal(published(), 0, 'and again');
    assert.equal(said.length, 1, 'said once');
    keyed = true;
    const out = packFrame(true);
    assert.equal(published(), 1, 'keyed rows: published');
    assert.equal(out.keyed, true);
    assert.equal(out.pieces, true, 'the rows carry roots\' codes');
    assert.equal(newest().header[LIGHT_HDR_FLAGS], LIGHT_FLAG_KEYED_CASTERS | LIGHT_FLAG_PIECE_CASTERS, 'the slot says so');
    const plain = packFrame(false);
    assert.equal(published(), 2, 'no roots: the keyed rows');
    assert.equal(plain.pieces, false);
    assert.equal(newest().header[LIGHT_HDR_FLAGS], LIGHT_FLAG_KEYED_CASTERS);
    assert.equal(res, plain, 'one result object');
  } finally {
    console.error = error;
    pack._packGpuSun = sun;
    pack._stampAgainstSun = stamp;
    Object.assign(lighting, { _lightSlotViews: slots, _lightState: lightState, _queue: queue });
    w.gpuQueueCaps = caps;
    pack.gpuQueueCaps = packCaps;
    w.shadowsEnabled = false;
    pack.shadowsEnabled = false;
  }
});
