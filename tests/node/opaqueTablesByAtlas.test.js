// N-719: the opaque pass's frame tables (a float and a byte a textureId of the atlas, which its kernel takes each frame)
// are a region of their own sized by the atlas, not 7 floats of each sprite instance in Pixi's shared rows (E-479), so
// Pixi's entity batch takes PIXI_INSTANCE_FLOATS an instance there. In a memory of the engine's own they are laid at its
// end; in Box2D's block, a block of their own once the atlas is in (sceneWorkerBootstrap.js placeOpaqueTables,
// physicsHost.js part 'opaqueTables'). The old room was too small for a small queue with a big atlas (7 floats an
// instance against 1.25 a frame): the kernel declined every frame and the pass drew nothing there. The opaque rows then
// take the place of the G-buffer words, which a batch with the pass has none of (8 floats an instance to 5).
import test from 'node:test';
import assert from 'node:assert/strict';

import { TextureSource } from '../../src/vendor/pixi.min.js';
import { BATCH_SPACE, InstancedSpriteBatch, SPLIT_SHARED_FLOATS } from '../../src/render/instancedSpriteBatch.js';
import { bindGpuPack, keyedExtraWords, opaqueTablesFloats } from '../../src/render/gpuPackClient.js';
import { computeGpuQueueBufferSize, gpuIndexedStaticRows, gpuQueueCaps } from '../../src/render/gpuQueueLayout.js';
import { computeBufferSize } from '../../src/render/renderQueueLayout.js';
import { FRAME_SOFT } from '../../src/render/frameBase.js';
import { OPAQUE_KEYED_ROW_FLOATS } from '../../src/render/opaquePass.js';
import { GPU_GBUF_FLOATS, GPU_INDEXED_SLOT_FLOATS } from '../../src/render/gpuQueueLayout.js';
import { createRenderQueueMemory } from '../../src/util/renderQueueMemory.js';
import { PIXI_INSTANCE_FLOATS } from '../../src/util/wasmMemoryMap.js';
import { placeOpaqueTables } from '../../src/util/sceneWorkerBootstrap.js';
import { emitSpec } from '../bench/workerHarness.mjs';
import { buildOpaqueKeyedRows } from '../reference/opaqueKeyedRowsJs.mjs';
import { spriteGlslShaders } from './engineShaderSources.mjs';

// GlProgram.from probes shader precision on a canvas; Node has none, and a context of null is enough.
globalThis.document ??= { createElement: () => ({ getContext: () => null }) };

const shaders = spriteGlslShaders();

test('the tables take a float and a byte a textureId, one frame at least; Pixi\'s shared rows the layout\'s floats an instance', () => {
  assert.equal(opaqueTablesFloats(0), 2, 'an atlas of none has a white slot');
  assert.equal(opaqueTablesFloats(1), 2);
  assert.equal(opaqueTablesFloats(4), 5);
  assert.equal(opaqueTablesFloats(5), 7);
  assert.equal(opaqueTablesFloats(100000), 125000);
  assert.equal(SPLIT_SHARED_FLOATS, PIXI_INSTANCE_FLOATS, 'the batch lays out what the layout sizes');
});

test('a keyed memory of the engine\'s own lays the opaque tables at its end, sized by the atlas; -1 lays none and says so', () => {
  const n = 64;
  const rows = 256;
  const instances = 4096;
  const gpuBytes = computeGpuQueueBufferSize(gpuQueueCaps(instances, null, false, false, true, rows));
  const make = (floats) => createRenderQueueMemory(rows, computeBufferSize(rows), gpuBytes,
    emitSpec(n, { pixiKeyed: true, instances, pixiOpaqueTableFloats: floats }), null, true);
  const frames = 50000;
  const laid = make(opaqueTablesFloats(frames));
  const later = make(-1);
  const none = make(0);
  const L = laid.layout;
  assert.equal(L.pixiInstanceRows, instances);
  assert.equal(L.pixiOpaqueTablesFloats, opaqueTablesFloats(frames));
  const bytesOf = (o) => Object.entries(o).filter(([k, v]) => k.endsWith('Byte') && k !== 'pixiOpaqueTablesByte' && typeof v === 'number');
  const last = Math.max(...bytesOf(L).map(([, v]) => v), ...bytesOf(L.emit).map(([, v]) => v));
  assert.ok(L.pixiOpaqueTablesByte > last, 'after every other region');
  assert.ok(L.pixiOpaqueTablesByte + L.pixiOpaqueTablesFloats * 4 <= laid.memory.buffer.byteLength);
  assert.equal(later.layout.pixiOpaqueTablesFloats, -1, 'to be placed once the atlas is in');
  assert.equal(later.layout.pixiOpaqueTablesByte, -1);
  assert.equal(none.layout.pixiOpaqueTablesFloats, 0);
  assert.equal(none.layout.pixiOpaqueTablesByte, -1);
  // Every other region where it was; Pixi's shared rows PIXI_INSTANCE_FLOATS an instance (15 before: 7 of them the
  // tables, 3 the G-buffer words apart from the opaque rows).
  for (const key of ['pixiInstanceByte', 'pixiKeyHeldByte', 'pixiKeyPosesByte', 'gpuAByte']) assert.equal(L[key], later.layout[key], key);
  assert.equal(PIXI_INSTANCE_FLOATS, 5);
  assert.ok(L.pixiIndexByte - L.pixiInstanceByte >= instances * PIXI_INSTANCE_FLOATS * 4);
  assert.ok(L.pixiIndexByte - L.pixiInstanceByte < instances * PIXI_INSTANCE_FLOATS * 4 + 128, 'no more');
});

/** A physics worker that answers 'reserveEngineBlock' as physicsHost.js does: the part asked, a byte, or none. */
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

const blockScene = (frames, floats = -1) => ({
  textureMetadata: { totalFrames: frames },
  renderQueueMemory: { layout: { inBox2dBlock: true, pixiOpaqueTablesFloats: floats, pixiOpaqueTablesByte: -1 } },
  workers: { physics: null },
});

test('placeOpaqueTables asks Box2D\'s memory for the tables once the atlas is in and lays them in the layout', async () => {
  const scene = blockScene(30000);
  scene.workers.physics = fakePhysics(() => 1 << 20);
  await placeOpaqueTables(scene);
  const floats = opaqueTablesFloats(30000);
  assert.deepEqual(scene.workers.physics.asked, [{ msg: 'reserveEngineBlock', bytes: floats * 4, part: 'opaqueTables' }]);
  const L = scene.renderQueueMemory.layout;
  assert.equal(L.pixiOpaqueTablesByte, 1 << 20);
  assert.equal(L.pixiOpaqueTablesFloats, floats);
  await placeOpaqueTables(scene);
  assert.equal(scene.workers.physics.asked.length, 1, 'laid already: nothing more asked');
  // A memory that has them, or one without keyed frames: nothing asked.
  for (const floats0 of [opaqueTablesFloats(9), 0]) {
    const s = blockScene(9, floats0);
    s.workers.physics = fakePhysics(() => 64);
    await placeOpaqueTables(s);
    assert.equal(s.workers.physics.asked.length, 0);
  }
  const full = blockScene(30000);
  full.workers.physics = fakePhysics(() => 0);
  await assert.rejects(placeOpaqueTables(full), /physics\.wasmMemoryMB/);
});

/**
 * A keyed batch drawn by queue row on WebGL over K queue rows in a shared memory (as opaquePass.test.js's), row i's frame
 * i % frames, every fifth one half transparent; `tables`: 'own' (a region of opaqueTablesFloats(frames) floats, as the
 * layout lays them), 'old' (where E-479 put them: the shared rows past their first 8 floats an instance, 15 in all), or
 * 'none'. The shared rows are the layout's PIXI_INSTANCE_FLOATS an instance and no more, but with 'old' (15).
 */
async function keyedBatch(K, frames, tables) {
  const ENT = 2 * K;
  const memory = new WebAssembly.Memory({ initial: 64, maximum: 4096, shared: true });
  const buf = memory.buffer;
  let top = 64;
  const alloc = (Ctor, n) => {
    top = (top + 63) & ~63;
    const v = new Ctor(buf, top, n);
    top += n * Ctor.BYTES_PER_ELEMENT;
    return v;
  };
  const f32 = () => alloc(Float32Array, K);
  const q = {
    count: K, x: f32(), y: f32(), scaleX: f32(), scaleY: f32(), rotC: f32(), rotS: f32(), z: f32(), alpha: f32(),
    tint: alloc(Uint32Array, K), textureId: alloc(Uint32Array, K), anchorX: f32(), anchorY: f32(),
    repeatX: alloc(Uint16Array, K), repeatY: alloc(Uint16Array, K), tileMode: alloc(Uint8Array, K),
    tileMulX: f32(), tileMulY: f32(), tileOffsetU: alloc(Uint32Array, K), tileOffsetV: alloc(Uint32Array, K),
    shadowH: f32(), shadowOffX: f32(), shadowOffY: f32(), type: alloc(Uint8Array, K), key: alloc(Uint32Array, K),
  };
  for (let i = 0; i < K; i++) {
    q.x[i] = i * 3;
    q.y[i] = i * 2;
    q.scaleX[i] = 1 + (i % 3);
    q.scaleY[i] = 1;
    q.rotC[i] = 1;
    q.alpha[i] = i % 5 === 0 ? 0.5 : 1;
    q.textureId[i] = (i * 7) % frames;
    q.key[i] = (i * 13) % ENT | 0x80000000;
  }
  const rows = alloc(Float32Array, K * (tables === 'old' ? 15 : PIXI_INSTANCE_FLOATS));
  const own = tables === 'own' ? alloc(Float32Array, opaqueTablesFloats(frames)) : null;
  const header = alloc(Uint32Array, 16);
  const keyed = {
    keyBase: ENT,
    keyRows: gpuIndexedStaticRows(ENT + K),
    updatesByte: alloc(Uint32Array, K * 16).byteOffset,
    heldByte: alloc(Uint32Array, gpuIndexedStaticRows(ENT + K) * 12).byteOffset,
    marksByte: alloc(Uint32Array, (K + 31) >>> 5).byteOffset,
    markRows: K,
    headerByte: header.byteOffset,
    shadowByte: -1,
    texUpdatesByte: alloc(Uint32Array, K * 2).byteOffset,
  };
  keyed.extraByte = alloc(Uint32Array, keyedExtraWords(keyed.keyRows)).byteOffset;
  const tableByte = (top = (top + 63) & ~63);
  top += 4 * 32 * 4;
  const indexByte = (top = (top + 63) & ~63);
  top += K * 4;
  const resultsByte = (top = (top + 63) & ~63);
  top += 160;
  const pack = await bindGpuPack(memory, { tableByte, tableSlots: 4, indexByte, indexCap: K, resultsByte });
  const textures = {
    maxSize: 16384,
    make: (bits, width, height, label) => new TextureSource({ width, height, label }),
    upload() {},
    scatter() {},
  };
  const batch = new InstancedSpriteBatch({
    capacity: K, label: `n719-${tables}`, useWebGpu: false, shaders, gpuPack: pack, split: true, data: rows, statics: textures,
    keyed, opaquePass: textures, depthTest: false, depthMask: false,
    opaqueTables: tables === 'own' ? own : tables === 'old' ? rows.subarray(K * 8) : null,
  });
  for (const x of [...batch.ring.rows, ...batch.ring.slots, ...(batch.opaque._buffers ?? [])]) x.update = () => {};
  // Every frame binary but one soft frame in seven, each with solid texels (the pass pays at no view).
  const texels = new Uint8Array(frames);
  for (let t = 0; t < frames; t++) if (t % 7 === 3) texels[t] = FRAME_SOFT;
  batch.opaque.setFrameTexels(texels, new Float32Array(frames).fill(4096));
  return { q, batch, texels, K, frames, rows, alloc, textures, pack };
}

/** The frame drawn (WebGL, by queue row): the opaque pass's rows the batch holds, and the reference's for the same slots. */
function drawAndRows({ q, batch, texels, K, frames }) {
  batch.keyedFrame = 1;
  batch.keyedBuffer = 0;
  const drawn = batch.upload(q, { space: BATCH_SPACE.WORLD, includeType: -1, excludeType0: -1, excludeType1: -1, type: q.type, depthDenom: K });
  assert.equal(drawn, K);
  const shown = batch.opaque.host.visible;
  const m = shown ? batch.opaque.mesh.geometry.instanceCount : 0;
  const got = Array.from(new Uint32Array(batch.opaque._rows.buffer, batch.opaque._rows.byteOffset, m * OPAQUE_KEYED_ROW_FLOATS));
  const out = new Float32Array(K * OPAQUE_KEYED_ROW_FLOATS);
  const tex = Uint16Array.from(q.textureId);
  const want = buildOpaqueKeyedRows(batch.dataU32, batch._slotData, K, q.alpha, tex, q.scaleX, q.scaleY, texels,
    new Float32Array(frames).fill(4096), out, new Float64Array(1));
  return { shown, got, want: Array.from(new Uint32Array(out.buffer, 0, want * OPAQUE_KEYED_ROW_FLOATS)), m, wantRows: want };
}

test('a small queue with a big atlas: where E-479 kept the tables (7 floats an instance) the pass drew nothing; in their own region it draws every opaque row', async () => {
  // 8 instances, 100 frames: 56 floats of room against the 125 the tables take.
  const K = 8;
  const frames = 100;
  assert.ok(7 * K < opaqueTablesFloats(frames));
  const old = drawAndRows(await keyedBatch(K, frames, 'old'));
  assert.equal(old.shown, false, 'the kernel declined the frame: no opaque pass');
  const now = drawAndRows(await keyedBatch(K, frames, 'own'));
  assert.equal(now.shown, true, 'the opaque pass draws');
  assert.ok(now.wantRows > 0);
  assert.equal(now.m, now.wantRows);
  assert.deepEqual(now.got, now.want, 'the reference\'s rows, nearest first');
  // No tables at all: the batch draws its frame without the pass, as a kernel that declines.
  const none = drawAndRows(await keyedBatch(K, frames, 'none'));
  assert.equal(none.shown, false);
});

test('where the old room held the tables, the pass draws the same rows from their own region', async () => {
  const K = 500;
  const frames = 7;
  const old = drawAndRows(await keyedBatch(K, frames, 'old'));
  const now = drawAndRows(await keyedBatch(K, frames, 'own'));
  assert.equal(old.shown, true);
  assert.equal(now.shown, true);
  assert.equal(now.m, old.m);
  assert.deepEqual(now.got, old.got, 'the same rows');
  assert.deepEqual(now.got, now.want, 'the reference\'s');
});

test('the opaque rows take the G-buffer words\' place past the slots, and a batch that would write both is refused', async () => {
  const K = 16;
  const s = await keyedBatch(K, 7, 'own');
  // The owner's: its row stream, its slots, then its opaque rows, all in its PIXI_INSTANCE_FLOATS an instance.
  const at = (v) => (v.byteOffset - s.rows.byteOffset) / 4;
  assert.equal(at(s.batch._sharedPose), 0);
  assert.equal(at(s.batch._sharedSlots), K);
  assert.equal(at(s.batch.opaque._sharedRows), K * (1 + GPU_INDEXED_SLOT_FLOATS));
  assert.equal(at(s.batch.opaque._sharedRows) + s.batch.opaque._sharedRows.length, K * SPLIT_SHARED_FLOATS);
  assert.equal(s.batch._sharedGbuf.length, 0, 'no G-buffer words beside the opaque pass');
  // A follower with G-buffer words (keyShare.gbufFlags) has them in the same place; with the opaque pass too, it is refused.
  const follower = (gbufFlags, opaquePass) => new InstancedSpriteBatch({
    capacity: K, label: 'n719-follower', useWebGpu: false, shaders, gpuPack: s.pack, split: true, statics: s.textures,
    data: s.alloc(Float32Array, K * SPLIT_SHARED_FLOATS), keyShare: { owner: s.batch, keyBase: 4 * K, gbufFlags },
    ...(opaquePass ? { opaquePass: s.textures, opaqueTables: s.batch.opaque._sharedTables } : {}),
  });
  const words = follower(new Uint8Array(4), false);
  assert.equal(words._sharedGbuf.length, K * GPU_GBUF_FLOATS);
  assert.equal(words._sharedGbuf.byteOffset, words._sharedSlots.byteOffset + K * GPU_INDEXED_SLOT_FLOATS * 4);
  assert.throws(() => follower(new Uint8Array(4), true), /share their place in the shared rows/);
  assert.equal(follower(new Uint8Array(0), true).opaque.wanted, true, 'the pass without the words');
});
