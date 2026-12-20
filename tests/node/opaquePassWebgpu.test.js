// E-569: E-448's opaque pass on WebGPU, over keyed frames (DX-ONEPATH step 3: the only frames it draws). A keyed frame
// has rows of a draw slot each; E-567: their program reads the slot's key from the slot stream and its queue row from the
// row stream, both bound as storage, and the pose at that row from the queue's pose columns. The batch's own keyed
// program draws at the painter's depth of each draw slot, as the rows' program does. E-576: its inner draw over the
// frames' solid rectangles.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BATCH_SPACE, InstancedSpriteBatch, POSE_STATIC_FLOATS, SPLIT_POSE_FLOATS, SPLIT_ROW_FLOATS,
} from '../../src/render/instancedSpriteBatch.js';
import { BufferUsage } from '../../src/vendor/pixi.min.js';
import { bindGpuPack, opaqueTablesFloats } from '../../src/render/gpuPackClient.js';
import { gpuIndexedStaticRows } from '../../src/render/gpuQueueLayout.js';
import { FRAME_SOFT } from '../../src/render/frameBase.js';
import {
  OPAQUE_FRAME_MASK, OPAQUE_INNER_DEPTH16_PAST, OPAQUE_RECTS_BINDING, opaqueFragmentWgsl, opaqueKeyedDepthWgsl, opaqueSlotsVertexWgsl,
} from '../../src/render/opaquePass.js';
import { POSES_BINDING, spriteIndexedWgsl, spriteRowsWgsl } from '../../src/render/spriteIndexed.js';
import { instancedSpriteIndexedGpuProgram, instancedSpriteOpaqueGpuProgram } from '../../src/render/webgpu/instancedSpriteWgsl.js';
import { pixelSnapWgsl } from '../../src/render/pixelSnap.js';
import { readEngineShader } from './engineShaderSources.mjs';
import { f32Bits, spritePixelRun, spriteRowVertexRun, spriteVertexRun, staticsRow } from '../helpers/spriteRun.mjs';
import { wgslEntry, wgslResources, wgslStruct, wgslTexture } from '../helpers/wgslRun.mjs';

const wgsl = readEngineShader('instancedSprite.wgsl');
const SHADERS = { sprite: wgsl };

/** The vertex entry's inputs, `name: type` by location or builtin (N-699: the module's reflection, not its text). */
function vertexInputs(source) {
  return Object.entries(wgslEntry(source, 'mainVert').inputs)
    .map(([name, { at, type }]) => `${typeof at === 'number' ? `location(${at})` : `builtin(${at})`} ${name}: ${type}`);
}

// N-699: the programs run on the CPU (spriteRun.mjs) instead of matching their lines. A corner (1, 1) of the 10 x 20 frame
// drawn by queue row 7, its pose turned a quarter at (300, 200) lifted 4: (-20, 10) from its place, 4 up.
const TURNED = { aQuad: [1, 1], aInstXY: [300, 200], aInstRotCS: [0, 1] };
const TURNED_AT = [280, 206];
/** A decoration copy (decorationCopy.js) whose slot `slot` stands at (x, y), unturned, unswayed, unfaded. */
function decoCopy(slot, x, y) {
  const words = new Uint32Array((slot + 2) * 2 * 4);
  words[2] = f32Bits(1);
  words.set([x, y, 1, 0].map(f32Bits), (slot + 1) * 2 * 4);
  return words;
}
const near = (a, b, what, eps = 1e-4) => assert.ok(a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < eps), `${what}: ${a} against ${b}`);

/** The WGSL's declared bindings as Pixi reads them (wgslLayoutDeclares.test.js). */
function declared(source) {
  const out = new Map();
  for (const m of source.matchAll(/@group\((\d+)\)\s*@binding\((\d+)\)\s*var(?:<[^>]+>)?\s+(\w+)/g)) out.set(m[3], `${m[1]}:${m[2]}`);
  return out;
}

test('the opaque WGSL: the blend entry discarding every alpha but 1', () => {
  const frag = opaqueFragmentWgsl(wgsl);
  const pixel = (source, entry, texel, tint = [1, 1, 1, 1]) => spritePixelRun(source, entry, { vColor: tint }, { texel });
  // Alpha 1 (the texel's times the tint's): the blend entry's colour; any less, or an additive frame's (a negative tint
  // alpha), discarded where the blend entry draws it.
  const solid = pixel(frag, 'mainFrag', [0.6, 0.3, 0.1, 1], [1, 0.5, 0.25, 1]);
  assert.deepEqual(solid, pixel(wgsl, 'mainFrag', [0.6, 0.3, 0.1, 1], [1, 0.5, 0.25, 1]));
  assert.deepEqual(solid, { out: [0.6, 0.15, 0.025, 1].map(Math.fround), discarded: false });
  for (const [texel, tint] of [[[0.6, 0.3, 0.1, 0.999], undefined], [[0, 0, 0, 0], undefined], [[0.6, 0.3, 0.1, 1], [1, 1, 1, 0.5]],
    [[0.6, 0.3, 0.1, 1], [1, 1, 1, -1]]]) {
    assert.equal(pixel(frag, 'mainFrag', texel, tint).discarded, true, `${texel} tinted ${tint}: discarded`);
    assert.equal(pixel(wgsl, 'mainFrag', texel, tint).discarded, false);
  }
  // N-699: kept pin: the blend entry with the one line added, nothing else (the runs above show what that line does).
  assert.equal(frag.replace('  if (a < 1.0) { discard; }\n', ''), wgsl);
  // The additive entry is not the pass's: it draws what it drew, half alpha and all.
  const half = [0.3, 0.15, 0.05, 0.5];
  assert.deepEqual(pixel(frag, 'mainFragAdd', half), pixel(wgsl, 'mainFragAdd', half));
  assert.equal(pixel(frag, 'mainFragAdd', half).discarded, false);
});

test('a keyed frame: the painter\'s depth of each draw slot, and the rows\' program reading the slot\'s key first', () => {
  const indexed = spriteIndexedWgsl(wgsl);
  assert.equal(spriteVertexRun(indexed, { aQuad: [1, 1] }).position[2], 0, 'the indexed program: depth 0');
  const own = opaqueKeyedDepthWgsl(indexed, false);
  // 1 - (slot + 1) / denom: its own draw slot the instance.
  const ownDepth = (instance) => spriteVertexRun(own, { aQuad: [1, 1], weedInstance: instance }, { uniforms: { uOpDepth: 1 / 64 } }).position[2];
  assert.equal(ownDepth(5), Math.fround(1 - 6 / 64));
  assert.equal(ownDepth(0), Math.fround(1 - 1 / 64));
  assert.deepEqual(wgslEntry(own, 'mainVert').inputs.weedInstance, { at: 'instance_index', type: 'u32' });
  const tile = wgslStruct(own, 'TileUniforms');
  assert.deepEqual([tile.uTileWorld.offset, tile.uOpDepth.type], [0, 'f32'], 'the tile world first, then the step');
  const twin = opaqueSlotsVertexWgsl(opaqueKeyedDepthWgsl(indexed, true), { poseBlock: 4096 });
  // The twin at the slot it carries (9 here); the slot's statics row (its key, 1) and its row's pose from the slot's
  // streams, the statics read as the indexed program reads them.
  const statics = [...staticsRow({}), ...staticsRow({ tint: 0xff336699, aInstScale: [2, 1] })];
  const t = spriteRowVertexRun(twin, { aQuad: [1, 1] }, { slot: 9, key: 1, statics, uniforms: { uOpDepth: 1 / 64 } });
  near(t.position, [120, 70, 1 - 10 / 64, 1], 'the twin');
  near(t.vColor, [0x33 / 255, 0x66 / 255, 0x99 / 255, 1], 'its key\'s tint');
  assert.equal(instancedSpriteOpaqueGpuProgram({ from: (o) => o }, opaqueFragmentWgsl(twin), 'e569').fragment.entryPoint, 'mainFrag');
  // The row stream's block size is the queue's pose columns': none, no program.
  assert.throws(() => opaqueSlotsVertexWgsl(opaqueKeyedDepthWgsl(indexed, true), { poseBlock: 0 }), /block size/);
});

test('E-567: a keyed frame drawn by queue row on WebGPU: the rows\' program reads each slot\'s row, the pose at that row', () => {
  const indexed = spriteIndexedWgsl(wgsl);
  const block = 4096;
  // The batch's own: its row and slot in, its pose from the queue's columns at the row, before the statics by the slot.
  const own = spriteRowsWgsl(opaqueKeyedDepthWgsl(indexed, false), block);
  assert.deepEqual(vertexInputs(own), [
    'location(0) aQuad: vec2<f32>', 'builtin(instance_index) weedInstance: u32', 'location(1) aInstRow: u32', 'location(2) aInstSlot: f32',
  ]);
  // DX-GPUANIM phase 6: the row word is row | layer << 24 (a layer of a plain row is not read). A row's pose is the
  // columns' at it, a block apart; a decoration row's (layer 255) its slot's in the decorations' copy.
  const byRow = (source, opts) => spriteRowVertexRun(source, TURNED, { poseBlock: block, lift: 4, ...opts });
  near(byRow(own, { word: (7 | (3 << 24)) >>> 0 }).position.slice(0, 2), TURNED_AT, 'own: its row\'s pose');
  const deco = { word: (0xff000000 | 2) >>> 0, resources: { uDecoCopy: decoCopy(2, 30, 40) } };
  near(byRow(own, deco).position.slice(0, 2), [40, 60], 'own: a decoration row');
  assert.deepEqual([declared(own).get('uStatics'), declared(own).get('uPoses')], ['2:4', `2:${POSES_BINDING}`]);
  // The opaque pass's: the draw slot in; the slot's key, then its row from the row stream, then the pose at that row.
  const twin = opaqueSlotsVertexWgsl(opaqueKeyedDepthWgsl(indexed, true), { poseBlock: block });
  assert.deepEqual(vertexInputs(twin), ['location(0) aQuad: vec2<f32>', 'location(1) aInstPainter: f32']);
  near(byRow(twin, { slot: 9, word: (7 | (3 << 24)) >>> 0 }).position.slice(0, 2), TURNED_AT, 'the twin: its slot\'s row\'s pose');
  near(byRow(twin, { slot: 9, ...deco }).position.slice(0, 2), [40, 60], 'the twin: a decoration row');
  assert.deepEqual(wgslResources(twin).uOpPoses, { at: '2:5', type: 'array<u32>', access: 'read' });
  const at = declared(twin);
  assert.deepEqual([at.get('uStatics'), at.get('uOpPoses'), at.get('uOpSlots'), at.get('uPoses')], ['2:4', '2:5', '2:6', `2:${POSES_BINDING}`]);
  const GpuProgram = { from: (o) => o };
  const programs = [
    instancedSpriteOpaqueGpuProgram(GpuProgram, opaqueFragmentWgsl(twin), 'e567'),
    instancedSpriteIndexedGpuProgram(GpuProgram, own, 'mainFrag', 'e567', { poses: true }),
  ];
  for (const program of programs) {
    const have = declared(program.vertex.source);
    for (const [name, binding] of Object.entries(program.layout[2])) {
      assert.equal(have.get(name), `2:${binding}`, `${program.name}: ${name}`);
      assert.ok(program.gpuLayout[2].some((e) => e.binding === binding), `${program.name}: gpuLayout ${binding}`);
    }
  }
  assert.throws(() => spriteRowsWgsl(wgsl, block), /indexed sprite WGSL/);
});

const N = 2000;
const FRAMES = 64;

/** A queue of N rows and the kernel on one memory, as opaquePass.test.js's (keyed: a key column and the keyed regions). */
async function setup({ keyed = false, ent = 3000, extra = {} } = {}) {
  const memory = new WebAssembly.Memory({ initial: 128, maximum: 8192, shared: true });
  const buf = memory.buffer;
  let top = 64;
  const alloc = (Ctor, n) => {
    top = (top + 63) & ~63;
    const v = new Ctor(buf, top, n);
    top += n * Ctor.BYTES_PER_ELEMENT;
    return v;
  };
  let seed = 7;
  const rng = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296);
  const f32 = () => alloc(Float32Array, N);
  const q = {
    count: N, x: f32(), y: f32(), scaleX: f32(), scaleY: f32(), rotC: f32(), rotS: f32(), z: f32(), alpha: f32(),
    tint: alloc(Uint32Array, N), textureId: alloc(Uint32Array, N), anchorX: f32(), anchorY: f32(),
    repeatX: alloc(Uint16Array, N), repeatY: alloc(Uint16Array, N), tileMode: alloc(Uint8Array, N),
    tileMulX: f32(), tileMulY: f32(), tileOffsetU: alloc(Uint32Array, N), tileOffsetV: alloc(Uint32Array, N),
    shadowH: f32(), shadowOffX: f32(), shadowOffY: f32(), type: alloc(Uint8Array, N), staticGen: new Uint32Array([3]),
    key: alloc(Uint32Array, N),
  };
  for (let i = 0; i < N; i++) {
    q.x[i] = rng() * 1920;
    q.y[i] = rng() * 1080;
    q.scaleX[i] = 1;
    q.scaleY[i] = 1;
    q.rotC[i] = 1;
    q.alpha[i] = rng() < 0.2 ? 0.5 : 1;
    q.tint[i] = (rng() * 0xffffff) >>> 0;
    q.textureId[i] = (rng() * FRAMES) | 0;
    q.anchorX[i] = 0.5;
    q.anchorY[i] = 0.5;
    q.key[i] = (i * 13) % ent | 0x80000000;
  }
  const rows = alloc(Float32Array, N * (SPLIT_POSE_FLOATS + POSE_STATIC_FLOATS));
  // N-719: the frames' tables' region, as the layout lays it (room for 2 048 frames).
  const opaqueTables = alloc(Float32Array, opaqueTablesFloats(2048));
  const header = alloc(Uint32Array, 16);
  const regions = keyed
    ? {
        keyBase: ent,
        keyRows: gpuIndexedStaticRows(ent + N),
        updatesByte: alloc(Uint32Array, N * 16).byteOffset,
        heldByte: alloc(Uint32Array, gpuIndexedStaticRows(ent + N) * 12).byteOffset,
        marksByte: alloc(Uint32Array, (N + 31) >>> 5).byteOffset,
        markRows: N,
        headerByte: header.byteOffset,
        shadowByte: -1,
        texUpdatesByte: alloc(Uint32Array, N * 2).byteOffset,
      }
    : null;
  // The painter's order a frame may draw by: an index list in the memory.
  const order = alloc(Uint32Array, N);
  for (let k = 0; k < N; k++) order[k] = (k * 7 + 3) % N;
  const tableByte = (top = (top + 63) & ~63);
  top += 4 * 32 * 4;
  const indexByte = (top = (top + 63) & ~63);
  top += N * 4;
  const resultsByte = (top = (top + 63) & ~63);
  top += 160;
  const pack = await bindGpuPack(memory, { tableByte, tableSlots: 4, indexByte, indexCap: N, resultsByte });
  // E-567: the helper's block writes (the pose buffer's) counted.
  const poseWrites = [];
  const batch = new InstancedSpriteBatch({
    capacity: N, label: 'e569', split: true, useWebGpu: true, shaders: SHADERS, data: rows, gpuPack: pack,
    statics: { maxStorageBytes: 1 << 30, scatter() {}, writeBlocks: (source, data, block, n) => poseWrites.push(n) },
    keyed: regions, opaquePass: { maxStorageBytes: 1 << 30 }, opaqueTables, depthTest: false, depthMask: false, ...extra,
  });
  const uploads = { keyed: [] };
  for (const b of [...batch.ring.rows, ...batch.ring.slots]) b.update = () => {};
  if (batch.keyedStatics.source) batch.keyedStatics.source.update = () => {};
  for (const b of batch.opaque._buffers || []) b.update = (bytes) => uploads.keyed.push(bytes);
  return { q, batch, uploads, order, poseWrites };
}

const opts = (q, extra = {}) => ({
  space: BATCH_SPACE.WORLD, includeType: -1, excludeType0: -1, excludeType1: -1, type: q.type, depthDenom: N, ...extra,
});

function eligibleRows(q, texels, rowOf) {
  const want = [];
  for (let k = N - 1; k >= 0; k--) {
    const i = rowOf(k);
    if (q.alpha[i] >= 1 && (texels[q.textureId[i]] & OPAQUE_FRAME_MASK) === 0) want.push(k);
  }
  return want;
}

test('E-567: a keyed batch on WebGPU drawn by queue row takes the opaque pass, its rows the draw slots, its poses by row', async () => {
  const { q, batch, uploads, order, poseWrites } = await setup({ keyed: true });
  assert.ok(batch.keyed && batch.opaque.on && batch.opaque.rowShader !== null);
  // The batch's by-row program at the painter's depth of its draw slot; the rows' at the slot each carries, both reading the
  // pose buffer, the statics and the uniforms.
  const rowRun = (shader, opts) => spriteRowVertexRun(shader.gpuProgram.vertex.source, TURNED,
    { poseBlock: batch.poses.block, lift: 4, uniforms: { uOpDepth: 1 / 64 }, ...opts }).position;
  near(rowRun(batch._rowShader, { slot: 5 }), [...TURNED_AT, 1 - 6 / 64, 1], 'the batch\'s by-row program');
  near(rowRun(batch.opaque.rowShader, { slot: 9, word: (7 | (3 << 24)) >>> 0 }), [...TURNED_AT, 1 - 10 / 64, 1], 'the rows\' program');
  assert.equal(batch._rowShader.resources.uPoses, batch.poses.source);
  assert.equal(batch.opaque.rowShader.resources.uPoses, batch.poses.source);
  assert.equal(batch.opaque.rowShader.resources.uStatics, batch._rowShader.resources.uStatics);
  assert.equal(batch.opaque.rowShader.resources.uniforms, batch._rowShader.resources.uniforms);
  assert.ok((batch.poses.source.descriptor.usage & BufferUsage.STORAGE) !== 0, 'the pose buffer is storage');
  const texels = new Uint8Array(FRAMES);
  texels[3] = FRAME_SOFT;
  batch.opaque.setFrameTexels(texels);
  batch.keyedBuffer = 0;
  for (let frame = 1; frame <= 3; frame++) {
    batch.keyedFrame = frame;
    const listed = frame === 2;
    const drawn = batch.upload(q, opts(q, listed ? { indices: order, indexCount: N } : {}));
    assert.equal(drawn, N);
    assert.equal(batch.mesh.shader, batch._rowShader, 'drawn by queue row');
    // Each draw slot's queue row in the row stream; every queue row's pose went up.
    const rowOf = listed ? (k) => order[k] : (k) => k;
    // DX-GPUANIM phase 6: as a row word (row | layer << 24, no layer here).
    for (let k = 0; k < N; k += 97) assert.equal(batch.dataU32[k], rowOf(k), `frame ${frame}: slot ${k}'s row`);
    assert.equal(poseWrites.at(-1), N);
    assert.equal(poseWrites.length, frame);
    const want = eligibleRows(q, texels, rowOf);
    assert.equal(batch.opaque.host.visible, true, `frame ${frame}`);
    assert.equal(batch.opaque.mesh.shader, batch.opaque.rowShader);
    assert.equal(batch.opaque.mesh.geometry.instanceCount, want.length);
    assert.deepEqual(Array.from(batch.opaque._rows.subarray(0, want.length)), want, `frame ${frame}: the rows`);
    assert.equal(uploads.keyed.at(-1), want.length * 4);
    // The streams of the ring slot this frame drew from: its rows and its keys.
    assert.equal(batch.opaque.rowShader.resources.uOpPoses, batch.ring.rows[batch.ring.last]);
    assert.equal(batch.opaque.rowShader.resources.uOpSlots, batch.ring.slots[batch.ring.last]);
  }
  const variants = batch.opaque.variants();
  assert.deepEqual(variants.map((v) => v.shader), [
    batch.opaque.rowShader, batch.opaque.innerRowShader, batch._rowShader,
  ]);
});

test('WebGPU\'s opaque pass stays off where it cannot draw, or its streams do not fit the storage binding', async () => {
  const on = async (extra) => (await setup({ keyed: true, extra })).batch.opaque.on;
  assert.equal(await on({}), true);
  assert.equal(await on({ blendMode: 'add' }), false);
  assert.equal(await on({ premultiplyAlpha: false }), false);
  assert.equal(await on({ opaquePass: null }), false);
  assert.equal(await on({ opaquePass: {} }), false);
  // The row stream's buffer (a word an instance: N-713's row stream follower) and the slots' must fit the binding.
  assert.equal(await on({ opaquePass: { maxStorageBytes: N * SPLIT_ROW_FLOATS * 4 - 4 } }), false);
  assert.equal(await on({ opaquePass: { maxStorageBytes: N * SPLIT_ROW_FLOATS * 4 } }), true);
  // A split batch without keys draws no keyed frame, so no pass either.
  const base = {
    capacity: 16, label: 'e569-off', split: true, useWebGpu: true, shaders: SHADERS,
    statics: { maxStorageBytes: 1 << 30, scatter() {} }, opaquePass: { maxStorageBytes: 1 << 20 },
  };
  assert.equal(new InstancedSpriteBatch(base).opaque.on, false);
  // Without the pass, the row stream is only a vertex stream.
  const off = (await setup({ keyed: true, extra: { opaquePass: null } })).batch;
  assert.equal(off.ring.rows[0].descriptor.usage & BufferUsage.STORAGE, 0);
});

test('E-576: with frames\' solid rectangles, a WebGPU batch draws the inner programs, over the same rows and streams', async () => {
  {
    const { q, batch } = await setup({ keyed: true });
    assert.ok(batch.opaque.innerRowShader !== null);
    assert.deepEqual(wgslResources(batch.opaque.innerRowShader.gpuProgram.vertex.source).uOpRects,
      { at: `2:${OPAQUE_RECTS_BINDING}`, type: 'array<vec4<f32>>', access: 'read' });
    const blend = batch.opaque.innerRowShader.gpuProgram.fragment;
    assert.equal(spritePixelRun(blend.source, blend.entryPoint, {}, { texel: [0.3, 0.15, 0.05, 0.5] }).discarded, false, 'no discard');
    const texels = new Uint8Array(FRAMES);
    texels[3] = FRAME_SOFT;
    const rects = new Float32Array(FRAMES * 4);
    const area = new Float32Array(FRAMES);
    for (let t = 0; t < FRAMES; t++) {
      rects.set([0.25, 0.25, 0.5, 0.5], t * 4);
      area[t] = 4096 * 4096;
    }
    batch.opaque.setFrameTexels(texels, new Float32Array(FRAMES).fill(4096 * 4096), { rects, area });
    batch.keyedBuffer = 0;
    for (let frame = 1; frame <= 2; frame++) {
      batch.keyedFrame = frame;
      assert.equal(batch.upload(q, opts(q)), N);
      const want = eligibleRows(q, texels, (k) => k);
      assert.equal(batch.opaque.host.visible, true, `frame ${frame}`);
      assert.equal(batch.opaque.mesh.shader, batch.opaque.innerRowShader);
      assert.equal(batch.opaque.mesh.geometry.instanceCount, want.length);
      assert.equal(batch.opaque.innerRowShader.resources.uOpPoses, batch.ring.rows[batch.ring.last]);
      assert.equal(batch.opaque.innerRowShader.resources.uOpSlots, batch.ring.slots[batch.ring.last]);
      assert.equal(batch.opaque.innerRowShader.resources.uOpRects, batch.opaque._rectBuffer);
      assert.equal(batch.opaque.innerRowShader.resources.uPoses, batch.poses.source);
      assert.equal(batch.mesh.state, batch.opaque._depthState);
    }
  }
});

test('a WebGPU batch draws the inner program where frames have solid rectangles, its cover their frames\' solid texels', async () => {
  const { batch } = await setup({ keyed: true });
  assert.equal(batch.opaque.on, true);
  assert.ok(batch.opaque.innerRowShader !== null && batch.opaque._rectBuffer !== null);
  assert.equal(batch.opaque.innerRowShader.resources.uOpRects, batch.opaque._rectBuffer);
  assert.equal(batch.opaque.innerRowShader.resources.uniforms, batch.opaque.rowShader.resources.uniforms);
  const texels = new Uint8Array(4);
  const solid = new Float32Array([40, 30, 0, 9]);
  // Without rectangles (an atlas baked before E-576): the opaque program, over the solid texels.
  batch.opaque.setFrameTexels(texels, solid, { rects: new Float32Array(16), area: new Float32Array(4) });
  assert.equal(batch.opaque._inner, false);
  assert.equal(batch.opaque._area, solid);
  batch.opaque.setFrameTexels(texels, solid);
  assert.equal(batch.opaque._inner, false);
  // With some: the inner program, the rectangles going up in their buffer, the cover the solid texels of the frames it
  // draws (a rectangle past its insets) alone.
  const rects = new Float32Array(16);
  rects.set([0.25, 0.25, 0.5, 0.75], 0);
  rects.set([0, 0, 0.125, 1], 4);
  const area = new Float32Array([6, 0, 0, 0]);
  batch.opaque.setFrameTexels(texels, solid, { rects, area });
  assert.equal(batch.opaque._inner, true);
  assert.deepEqual(Array.from(batch.opaque._area), [40, 0, 0, 0]);
  assert.equal(batch.opaque._rectBuffer.data, rects);
  // Solid texels unknown: the pass always drawn, as without rectangles.
  batch.opaque.setFrameTexels(texels, null, { rects, area });
  assert.equal(batch.opaque._inner, true);
  assert.equal(batch.opaque._area.length, 0);
  // A batch on the pixel grid has no inner draw: the opaque program, over the solid texels.
  const { batch: snapped } = await setup({ keyed: true, extra: { shaders: { sprite: pixelSnapWgsl(wgsl) } } });
  assert.equal(snapped.opaque.on, true);
  assert.equal(snapped.opaque.innerRowShader, null);
  snapped.opaque.setFrameTexels(texels, solid, { rects, area });
  assert.equal(snapped.opaque._inner, false);
  assert.equal(snapped.opaque._area, solid);
});

test('E-578: the batch\'s inner draw takes its helper\'s depth past the row\'s (a depth16unorm canvas\'s, or 24 bits\')', async () => {
  // The inner corner of frame 0 (its whole frame solid) drawn by slot 9: the row's depth, then the step past.
  const innerDepth = (b) => spriteRowVertexRun(b.opaque.innerRowShader.gpuProgram.vertex.source, { aQuad: [1, 1] }, {
    slot: 9, poseBlock: b.poses.block, uniforms: { uOpDepth: 1 / 64 },
    resources: { uOpRects: new Float32Array([0, 0, 1, 1]), uTexture: wgslTexture(10, 20, new Float32Array(800)) },
  }).position[2];
  const row = Math.fround(1 - 10 / 64);
  const { batch } = await setup({ keyed: true, extra: { opaquePass: { maxStorageBytes: 1 << 30, depthPast: OPAQUE_INNER_DEPTH16_PAST } } });
  assert.equal(innerDepth(batch), Math.fround(row + Math.fround(2.28885328e-5)), 'a depth16unorm canvas\'s step and a half');
  const { batch: plain } = await setup({ keyed: true });
  assert.equal(innerDepth(plain), Math.fround(row + Math.fround(1.19209290e-7)), 'two 24-bit steps');
});
