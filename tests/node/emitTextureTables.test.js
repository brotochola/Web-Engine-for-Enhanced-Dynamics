// DX-ONEPATH (the owner's decision 2 of 2026-12-06): the emit's texture tables are a sheet's each (a span of the sheet
// map, then the map), sized from the texture metadata with no cap: no fixed 256 states a sheet, no 256 sheets, no 65 536
// animations or frames (B3). In a memory of the engine's own they are laid at its end; in Box2D's block, a block of their
// own once the atlas is in (sceneWorkerBootstrap.js placeEmitTextures, physicsHostImpl.js part 'emitTextures').
import test from 'node:test';
import assert from 'node:assert/strict';

import { emitTextureTablesLayout } from '../../src/util/wasmMemoryMap.js';
import { placeEmitTextureTables } from '../../src/workers/preRenderEmitClient.js';
import { createRenderQueueMemory } from '../../src/util/renderQueueMemory.js';
import { placeEmitTextures } from '../../src/util/sceneWorkerBootstrap.js';
import { emitSpec } from '../bench/workerHarness.mjs';
import { computeBufferSize } from '../../src/render/renderQueueLayout.js';
import { computeGpuQueueBufferSize, gpuQueueCaps } from '../../src/render/gpuQueueLayout.js';

/** A sheet's states: the animation of each in `at`, holes between. */
function states(count, at) {
  return Object.assign(new Array(count), at);
}

/** Sheets 0 (two states), 300 (states 0 and 700, a hole between) and 5 (none): four animations, five frames. */
function wideMeta() {
  return {
    proxyToGlobalAnim: { 0: [0, 1], 300: states(701, { 0: 2, 700: 3 }), 5: [] },
    animationFrameStart: [0, 1, 3, 4],
    animationFrameCount: [1, 2, 1, 1],
    frameWidth: Uint16Array.of(10, 11, 12, 13, 14),
    frameHeight: Uint16Array.of(20, 21, 22, 23, 24),
  };
}

test('emitTextureTablesLayout sizes the tables from the metadata: sheets to the largest id, each sheet\'s states to its largest', () => {
  const T = emitTextureTablesLayout(wideMeta());
  assert.deepEqual(
    { sheets: T.sheets, entries: T.entries, animations: T.animations, frames: T.frames },
    { sheets: 301, entries: 2 + 701, animations: 4, frames: 5 },
  );
  assert.equal(T.mapByte, 301 * 8);
  assert.equal(T.frameCountByte, T.mapByte + 703 * 4);
  assert.equal(T.frameWidthByte, T.frameStartByte + 4 * 4);
  assert.equal(T.frameHeightByte, T.frameWidthByte + 12, 'five u16 on 4 bytes');
  assert.equal(T.bytes, T.frameHeightByte + 12);
  assert.equal(emitTextureTablesLayout(null).bytes, 0);
  // Past every old cap: 70 000 sheet ids, a sheet of 70 000 states.
  const big = emitTextureTablesLayout({ proxyToGlobalAnim: { 69999: states(70000, { 69999: 0 }) }, animationFrameStart: [0] });
  assert.equal(big.sheets, 70000);
  assert.equal(big.entries, 70000);
});

test('placeEmitTextureTables writes each sheet\'s span and its states, holes -1, and refuses a region too small or a hole', () => {
  const meta = wideMeta();
  const T = emitTextureTablesLayout(meta);
  const buffer = new ArrayBuffer(64 + T.bytes);
  const slots = placeEmitTextureTables(buffer, 64, T.bytes, meta);
  assert.ok(slots);
  assert.equal(slots.tSheets, 301);
  assert.equal(slots.tAnims, 4);
  assert.equal(slots.tFrames, 5);
  const spans = new Uint32Array(buffer, slots.tSheetSpans, 301 * 2);
  const map = new Int32Array(buffer, slots.tSheetMap, T.entries);
  const globalAnim = (sheet, state) => {
    if (sheet >= slots.tSheets) return -1;
    return state < spans[2 * sheet + 1] ? map[spans[2 * sheet] + state] : -1;
  };
  assert.equal(globalAnim(0, 0), 0);
  assert.equal(globalAnim(0, 1), 1);
  assert.equal(globalAnim(0, 2), -1);
  assert.equal(globalAnim(300, 0), 2);
  assert.equal(globalAnim(300, 699), -1);
  assert.equal(globalAnim(300, 700), 3);
  assert.equal(globalAnim(300, 701), -1);
  assert.equal(globalAnim(5, 0), -1);
  assert.equal(globalAnim(301, 0), -1);
  assert.equal(spans[2 * 300 + 1], 701);
  assert.deepEqual([...new Int32Array(buffer, slots.tFrameStart, 4)], [0, 1, 3, 4]);
  assert.deepEqual([...new Int32Array(buffer, slots.tFrameCount, 4)], [1, 2, 1, 1]);
  assert.deepEqual([...new Uint16Array(buffer, slots.tFrameW, 5)], [10, 11, 12, 13, 14]);
  assert.deepEqual([...new Uint16Array(buffer, slots.tFrameH, 5)], [20, 21, 22, 23, 24]);

  assert.equal(placeEmitTextureTables(buffer, 64, T.bytes - 4, meta), null, 'a region too small');
  assert.equal(placeEmitTextureTables(buffer, 64, T.bytes, { ...meta, animationFrameCount: [1, 2, 1] }), null, 'counts short');
  assert.equal(placeEmitTextureTables(buffer, 64, T.bytes, { ...meta, animationFrameStart: [0, 1, undefined, 4] }), null, 'a hole');
  assert.equal(placeEmitTextureTables(buffer, 64, T.bytes, null), null);
  // No sheet, animation or frame: no table, every count 0, whatever the region.
  const none = placeEmitTextureTables(buffer, -1, 0, { proxyToGlobalAnim: {}, animationFrameStart: [], animationFrameCount: [] });
  assert.deepEqual([none.tSheets, none.tAnims, none.tFrames], [0, 0, 0]);
});

test('a memory of the engine\'s own lays the texture tables after every other region; -1 lays none', () => {
  const n = 64;
  const bytes = emitTextureTablesLayout(wideMeta()).bytes;
  const gpuBytes = computeGpuQueueBufferSize(gpuQueueCaps(256, { enabled: true }));
  const without = createRenderQueueMemory(256, computeBufferSize(256), gpuBytes, emitSpec(n, { textureBytes: -1 }));
  const withTables = createRenderQueueMemory(256, computeBufferSize(256), gpuBytes, emitSpec(n, { textureBytes: bytes }));
  assert.equal(without.layout.emit.texturesByte, -1);
  assert.equal(without.layout.emit.texturesBytes, -1);
  const e = withTables.layout.emit;
  assert.equal(e.texturesBytes, bytes);
  const bytesOf = (o) => Object.entries(o).filter(([k, v]) => k.endsWith('Byte') && k !== 'texturesByte' && typeof v === 'number');
  const last = Math.max(...bytesOf(withTables.layout).map(([, v]) => v), ...bytesOf(e).map(([, v]) => v));
  assert.ok(e.texturesByte > last, 'after every other region');
  assert.ok(e.texturesByte + bytes <= withTables.memory.buffer.byteLength);
  // Every other region where it was.
  for (const key of ['tableByte', 'spriteRendererByte', 'warnsByte', 'resultsByte']) assert.equal(e[key], without.layout.emit[key], key);
});

/** A physics worker that answers 'reserveEngineBlock' as physicsHostImpl.js does: the part asked, a byte, or none. */
function fakePhysics(byteOf) {
  const w = new EventTarget();
  w.asked = [];
  w.postMessage = (data) => {
    w.asked.push(data);
    const byte = byteOf(data);
    queueMicrotask(() => {
      w.dispatchEvent(new MessageEvent('message', {
        data: { msg: 'engineBlock', part: data.part, memory: byte > 0 ? {} : null, byte, bytes: data.bytes },
      }));
    });
  };
  return w;
}

function blockScene(meta) {
  return {
    textureMetadata: meta,
    renderQueueMemory: { layout: { inBox2dBlock: true, emit: { texturesByte: -1, texturesBytes: -1 } } },
    workers: { physics: null },
  };
}

test('placeEmitTextures asks Box2D\'s memory for the tables once the atlas is in and lays them in the emit layout', async () => {
  const scene = blockScene(wideMeta());
  const bytes = emitTextureTablesLayout(scene.textureMetadata).bytes;
  scene.workers.physics = fakePhysics(() => 1 << 20);
  await placeEmitTextures(scene);
  assert.deepEqual(scene.workers.physics.asked, [{ msg: 'reserveEngineBlock', bytes, part: 'emitTextures' }]);
  const e = scene.renderQueueMemory.layout.emit;
  assert.equal(e.texturesByte, 1 << 20);
  assert.equal(e.texturesBytes, bytes);
  await placeEmitTextures(scene);
  assert.equal(scene.workers.physics.asked.length, 1, 'laid already: nothing more asked');

  const empty = blockScene({ proxyToGlobalAnim: {}, animationFrameStart: [], animationFrameCount: [] });
  empty.workers.physics = fakePhysics(() => 64);
  await placeEmitTextures(empty);
  assert.equal(empty.renderQueueMemory.layout.emit.texturesBytes, 0);
  assert.equal(empty.workers.physics.asked.length, 0);

  const full = blockScene(wideMeta());
  full.workers.physics = fakePhysics(() => 0);
  await assert.rejects(placeEmitTextures(full), /physics\.wasmMemoryMB/);
});

// DX-ONEPATH decision 2: SpriteRenderer's spritesheetId and animationState are u16: a sprite of sheet 300 showing its
// animation 700 draws that animation's frame through the emit kernel; a state in a hole of its sheet, or past it, none.
test('the emit kernel draws a sprite of sheet 300 at animation 700 (u16 ids), and nothing for a state its sheet lacks', async () => {
  const { bootEmitWorker } = await import('../helpers/preRenderEmitBoot.mjs');
  const { SpriteRenderer } = await import('../../src/components/spriteRenderer.js');
  const { Transform } = await import('../../src/components/transform.js');
  const { Layer } = await import('../../src/core/layer.js');
  assert.equal(SpriteRenderer.ARRAY_SCHEMA.spritesheetId, Uint16Array);
  assert.equal(SpriteRenderer.ARRAY_SCHEMA.animationState, Uint16Array);
  Layer.reset();
  Layer.initializeFromConfig({}, { decals: {}, castedShadows: {}, entities: {}, lighting: {} }, true);
  const { worker: w } = await bootEmitWorker(4, { textureMetadata: wideMeta() });
  const show = [[300, 700], [300, 0], [300, 699], [300, 701]];
  for (let e = 0; e < show.length; e++) {
    Transform.active[e] = 1;
    Transform.x[e] = 100 + 50 * e;
    Transform.y[e] = 100;
    Transform.rotC[e] = 1;
    SpriteRenderer.active[e] = 1;
    SpriteRenderer.renderVisible[e] = 1;
    SpriteRenderer.spritesheetId[e] = show[e][0];
    SpriteRenderer.animationState[e] = show[e][1];
    SpriteRenderer.scaleX[e] = 1;
    SpriteRenderer.scaleY[e] = 1;
    SpriteRenderer.alpha[e] = 1;
    w.entityLastTextureId[e] = 0xffffff;
  }
  w._renderableCount = 0;
  w._bindCollectPoses();
  for (let e = 0; e < show.length; e++) w.collectRenderable(0, e);
  w.buildRenderQueue(1000 / 60);
  assert.equal(SpriteRenderer.spritesheetId[0], 300, 'the column holds the id');
  assert.equal(SpriteRenderer.animationState[0], 700);
  // Global animation 3 starts at frame 4; animation 2 (sheet 300's state 0) at frame 3.
  assert.equal(w.entityLastTextureId[0], 4, 'sheet 300, state 700: global animation 3, frame 4');
  assert.equal(w.entityLastTextureId[1], 3, 'sheet 300, state 0: global animation 2, frame 3');
  assert.equal(w.entityLastTextureId[2], 0xffffff, 'a hole in sheet 300: no texture');
  assert.equal(w.entityLastTextureId[3], 0xffffff, 'past sheet 300\'s states: no texture');
});
