// E-569: E-448's opaque pass on WebGPU, over keyed frames (DX-ONEPATH step 3: the only frames it draws). A keyed frame,
// which WebGPU draws by its pose stream, has rows of a draw slot each, whose key the program reads from the slot stream
// and whose pose from the pose stream, both bound as storage. The batch's own keyed program draws at the painter's depth
// of each draw slot, as the rows' program does. E-576: its inner draw over the frames' solid rectangles.
// E-567: a batch that draws its keyed frames by queue row on WebGPU too: the same rows (a draw slot each), whose program
// reads the slot's queue row from the pose stream and the pose at that row from the queue's pose columns.
import test from 'node:test';
import assert from 'node:assert/strict';

import { BATCH_SPACE, InstancedSpriteBatch, POSE_STATIC_FLOATS, SPLIT_POSE_FLOATS } from '../../src/render/instancedSpriteBatch.js';
import { BufferUsage } from '../../src/vendor/pixi.min.js';
import { bindGpuPack } from '../../src/render/gpuPackClient.js';
import { gpuIndexedStaticRows } from '../../src/render/gpuQueueLayout.js';
import { FRAME_SOFT } from '../../src/render/frameBase.js';
import {
  OPAQUE_FRAME_MASK, OPAQUE_INNER_DEPTH16_PAST, opaqueFragmentWgsl, opaqueKeyedDepthWgsl, opaqueSlotsVertexWgsl, opaqueVertexWgsl,
} from '../../src/render/opaquePass.js';
import { POSES_BINDING, spriteIndexedWgsl, spriteRowsWgsl } from '../../src/render/spriteIndexed.js';
import { instancedSpriteIndexedGpuProgram, instancedSpriteOpaqueGpuProgram } from '../../src/render/webgpu/instancedSpriteWgsl.js';
import { pixelSnapWgsl } from '../../src/render/pixelSnap.js';
import { readEngineShader } from './engineShaderSources.mjs';

const wgsl = readEngineShader('instancedSprite.wgsl');
const SHADERS = { sprite: wgsl };

/** The vertex entry's inputs, `name: type` by location or builtin. */
function vertexInputs(source) {
  const at = source.indexOf('fn mainVert(');
  const params = source.slice(at, source.indexOf(') -> VertexOut {', at));
  return [...params.matchAll(/@(location\(\d+\)|builtin\(\w+\)) (\w+): ([\w<>]+),/g)].map((m) => `${m[1]} ${m[2]}: ${m[3]}`);
}

/** The WGSL's declared bindings as Pixi reads them (wgslLayoutDeclares.test.js). */
function declared(source) {
  const out = new Map();
  for (const m of source.matchAll(/@group\((\d+)\)\s*@binding\((\d+)\)\s*var(?:<[^>]+>)?\s+(\w+)/g)) out.set(m[3], `${m[1]}:${m[2]}`);
  return out;
}

test('the opaque WGSL: the blend entry discarding every alpha but 1, the poses from the stream at each row\'s slot', () => {
  const frag = opaqueFragmentWgsl(wgsl);
  assert.match(frag, /let a = select\(t\.a \* ia, 0\.0, in\.vColor\.a < 0\.0\);\n {2}if \(a < 1\.0\) \{ discard; \}\n {2}return vec4<f32>\(t\.rgb \* in\.vColor\.rgb \* ia, a\);/);
  assert.equal(frag.replace('  if (a < 1.0) { discard; }\n', ''), wgsl);
  // The additive entry is not the pass's: one mark, in mainFrag.
  assert.equal(frag.split('discard').length, 2);

  const split = opaqueVertexWgsl(wgsl);
  const inputs = vertexInputs(split);
  assert.ok(!inputs.some((i) => /aInstXY|aInstRotCS/.test(i)), 'the pose is no input');
  assert.ok(inputs.includes('location(10) aInstSlot: f32'));
  assert.equal(new Set(inputs.map((i) => i.split(' ')[0])).size, inputs.length, 'one input a location');
  assert.match(split, /let weedOpPose = uOpPoses\[u32\(aInstSlot \+ 0\.5\)\];\n {2}let aInstXY = weedOpPose\.xy;\n {2}let aInstRotCS = weedOpPose\.zw;\n/);
  assert.equal(declared(split).get('uOpPoses'), '2:4');
  // The rest is the batch's own: the depth its statics carry, the position.
  assert.match(split, /out\.position = vec4<f32>\(clip\.xy, aInstDepth, 1\.0\);/);
  assert.throws(() => opaqueVertexWgsl('fn mainVert() {}'), /opaque pass's sprite WGSL/);
});

test('a keyed frame drawn by its pose stream: the painter\'s depth of each draw slot, and the rows\' program reading the streams', () => {
  const indexed = spriteIndexedWgsl(wgsl);
  assert.match(indexed, /let aInstDepth = 0\.0;/);
  const own = opaqueKeyedDepthWgsl(indexed, false);
  assert.match(own, /let aInstDepth = 1\.0 - \(f32\(weedInstance\) \+ 1\.0\) \* uniforms\.uOpDepth;/);
  assert.ok(vertexInputs(own).includes('builtin(instance_index) weedInstance: u32'));
  assert.match(own, /struct TileUniforms \{\n {2}uTileWorld: vec4<f32>,\n[^}]*uOpDepth: f32,\n\}/);
  const twin = opaqueSlotsVertexWgsl(opaqueKeyedDepthWgsl(indexed, true));
  assert.match(twin, /let aInstDepth = 1\.0 - \(aInstPainter \+ 1\.0\) \* uniforms\.uOpDepth;/);
  assert.deepEqual(vertexInputs(twin), ['location(0) aQuad: vec2<f32>', 'location(1) aInstPainter: f32']);
  // The slot's key and pose come first, then the statics by the key as the indexed program reads them.
  const lets = twin.indexOf('let weedOpSlot = u32(aInstPainter + 0.5);');
  assert.ok(lets > 0 && lets < twin.indexOf('let weedRow = u32(aInstSlot + 0.5) * 3u;'));
  assert.match(twin, /let aInstSlot = uOpSlots\[weedOpSlot\];\n {2}let weedOpPose = uOpPoses\[weedOpSlot\];/);
  const at = declared(twin);
  assert.deepEqual([at.get('uStatics'), at.get('uOpPoses'), at.get('uOpSlots')], ['2:4', '2:5', '2:6']);
  // Each program's layout names what its WGSL declares, at the same binding, and its GPU layout has the entry.
  const GpuProgram = { from: (o) => o };
  for (const [keyed, source] of [[false, opaqueFragmentWgsl(opaqueVertexWgsl(wgsl))], [true, opaqueFragmentWgsl(twin)]]) {
    const program = instancedSpriteOpaqueGpuProgram(GpuProgram, source, 'e569', { keyed });
    const have = declared(program.vertex.source);
    for (const [name, binding] of Object.entries(program.layout[2])) {
      assert.equal(have.get(name), `2:${binding}`, `${keyed ? 'keyed' : 'split'}: ${name}`);
      assert.ok(program.gpuLayout[2].some((e) => e.binding === binding), `${keyed ? 'keyed' : 'split'}: gpuLayout ${binding}`);
    }
    assert.equal(program.fragment.entryPoint, 'mainFrag');
  }
});

test('E-567: a keyed frame drawn by queue row on WebGPU: the rows\' program reads each slot\'s row, the pose at that row', () => {
  const indexed = spriteIndexedWgsl(wgsl);
  const block = 4096;
  // The batch's own: its row and slot in, its pose from the queue's columns at the row, before the statics by the slot.
  const own = spriteRowsWgsl(opaqueKeyedDepthWgsl(indexed, false), block);
  assert.deepEqual(vertexInputs(own), [
    'location(0) aQuad: vec2<f32>', 'builtin(instance_index) weedInstance: u32', 'location(1) aInstRow: u32', 'location(2) aInstSlot: f32',
  ]);
  // DX-GPUANIM phase 6: the row word is row | layer << 24; the pose terms are vars a piece layer sets again.
  assert.match(own, /let weedPr = aInstRow & 0xffffffu;\n {2}var aInstXY = vec2<f32>\(uPoses\[weedPr\], uPoses\[weedPr \+ 4096u\]\);\n {2}var aInstRotCS = vec2<f32>\(uPoses\[weedPr \+ 8192u\], uPoses\[weedPr \+ 12288u\]\);\n {2}let weedRow = u32\(aInstSlot \+ 0\.5\) \* 3u;/);
  assert.deepEqual([declared(own).get('uStatics'), declared(own).get('uPoses')], ['2:4', `2:${POSES_BINDING}`]);
  // The opaque pass's: the draw slot in; the slot's key, then its row from the pose stream, then the pose at that row.
  const twin = opaqueSlotsVertexWgsl(opaqueKeyedDepthWgsl(indexed, true), { poseBlock: block });
  assert.deepEqual(vertexInputs(twin), ['location(0) aQuad: vec2<f32>', 'location(1) aInstPainter: f32']);
  assert.match(twin, /let aInstSlot = uOpSlots\[weedOpSlot\];\n {2}let weedPr = uOpPoses\[weedOpSlot\] & 0xffffffu;\n {2}let aInstXY = vec2<f32>\(uPoses\[weedPr\], uPoses\[weedPr \+ 4096u\]\);/);
  assert.match(twin, /var<storage, read> uOpPoses: array<u32>;/);
  const at = declared(twin);
  assert.deepEqual([at.get('uStatics'), at.get('uOpPoses'), at.get('uOpSlots'), at.get('uPoses')], ['2:4', '2:5', '2:6', `2:${POSES_BINDING}`]);
  const GpuProgram = { from: (o) => o };
  const programs = [
    instancedSpriteOpaqueGpuProgram(GpuProgram, opaqueFragmentWgsl(twin), 'e567', { keyed: true, poses: true }),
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
async function setup({ keyed = false, ent = 3000, byRow = false, extra = {} } = {}) {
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
    count: N, x: f32(), y: f32(), scaleX: f32(), scaleY: f32(), rotC: f32(), rotS: f32(), alpha: f32(),
    tint: alloc(Uint32Array, N), textureId: alloc(Uint16Array, N), anchorX: f32(), anchorY: f32(),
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
  const particlesByte = (top = (top + 63) & ~63);
  top += 160;
  const pack = await bindGpuPack(memory, { tableByte, tableSlots: 4, indexByte, indexCap: N, particlesByte, inverseByte: 0 });
  // E-567: with byRow, the helper's block writes (the pose buffer's) counted.
  const poseWrites = [];
  const batch = new InstancedSpriteBatch({
    capacity: N, label: 'e569', split: true, useWebGpu: true, shaders: SHADERS, data: rows, gpuPack: pack,
    statics: keyed
      ? { maxStorageBytes: 1 << 30, scatter() {}, ...(byRow ? { writeBlocks: (source, data, block, n) => poseWrites.push(n) } : {}) }
      : null,
    keyed: regions, posesByRow: byRow, opaquePass: { maxStorageBytes: 1 << 30 }, depthTest: false, depthMask: false, ...extra,
  });
  const uploads = { keyed: [] };
  for (const b of [...batch._buffers, ...batch._staticBuffers, ...(batch._slotBuffers || [])]) b.update = () => {};
  if (batch._staticsSource) batch._staticsSource.update = () => {};
  for (const b of batch._opKeyedBuffers || []) b.update = (bytes) => uploads.keyed.push(bytes);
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

test('a keyed batch on WebGPU draws its frames by their pose stream with the opaque pass, a draw slot a row', async () => {
  const { q, batch, uploads, order } = await setup({ keyed: true });
  assert.ok(batch.keyed && !batch.posesByRow && batch.opaqueOn && batch._opRowShader !== null);
  for (const b of batch._slotBuffers) assert.ok((b.descriptor.usage & BufferUsage.STORAGE) !== 0, 'the slot stream is storage');
  // The batch's keyed program at the painter's depth of its draw slot, the rows' at the slot each carries.
  assert.match(batch._indexedShader.gpuProgram.vertex.source, /aInstDepth = 1\.0 - \(f32\(weedInstance\) \+ 1\.0\) \* uniforms\.uOpDepth;/);
  assert.match(batch._opRowShader.gpuProgram.vertex.source, /aInstDepth = 1\.0 - \(aInstPainter \+ 1\.0\) \* uniforms\.uOpDepth;/);
  assert.equal(batch._opRowShader.resources.uStatics, batch._indexedShader.resources.uStatics);
  assert.equal(batch._opRowShader.resources.uniforms, batch._indexedShader.resources.uniforms);
  const texels = new Uint8Array(FRAMES);
  texels[3] = FRAME_SOFT;
  batch.setFrameTexels(texels);
  batch.keyedBuffer = 0;
  for (let frame = 1; frame <= 3; frame++) {
    batch.keyedFrame = frame;
    // Frame 2 draws in a painter's order (an index list); 1 and 3 in the queue's (slot k, row k).
    const listed = frame === 2;
    const drawn = batch.upload(q, opts(q, listed ? { indices: order, indexCount: N } : {}));
    assert.equal(drawn, N);
    assert.equal(batch.mesh.shader, batch._indexedShader, 'drawn by the pose stream');
    const want = eligibleRows(q, texels, listed ? (k) => order[k] : (k) => k);
    assert.ok(want.length > N / 2 && want.length < N, `${want.length} eligible`);
    assert.equal(batch.opaqueHost.visible, true, `frame ${frame}`);
    assert.equal(batch.opaqueMesh.shader, batch._opRowShader);
    assert.equal(batch.opaqueMesh.geometry.instanceCount, want.length);
    assert.deepEqual(Array.from(batch._opKeyedRows.subarray(0, want.length)), want, `frame ${frame}: the rows`);
    assert.equal(uploads.keyed.at(-1), want.length * 4);
    assert.equal(batch._opRowShader.resources.uOpPoses, batch._buffers[batch._lastRing]);
    assert.equal(batch._opRowShader.resources.uOpSlots, batch._slotBuffers[batch._lastRing]);
    assert.equal(batch.mesh.state, batch._depthState);
  }
  // The pack's own depth step (gpuQueueLayout.js makePackContext: the painter's denom, depthDenom + 1).
  assert.equal(batch.shader.resources.uniforms.uniforms.uOpDepth, 1 / (N + 1));
  const variants = batch.opaqueVariants();
  assert.deepEqual(variants.map((v) => v.shader), [
    batch._opRowShader, batch._opInnerRowShader, batch.shader, batch._indexedShader,
  ]);
  // The caller's veto drops it, as on WebGL.
  batch.setOpaqueAllowed(false);
  batch.keyedFrame = 4;
  batch.upload(q, opts(q));
  assert.equal(batch.opaqueHost.visible, false);
  assert.equal(batch.mesh.state.depthTest, false);
});

test('E-567: a keyed batch on WebGPU drawn by queue row takes the opaque pass, its rows the draw slots, its poses by row', async () => {
  const { q, batch, uploads, order, poseWrites } = await setup({ keyed: true, byRow: true });
  assert.ok(batch.keyed && batch.posesByRow && batch.opaqueOn && batch._opRowShader !== null);
  // The batch's by-row program at the painter's depth of its draw slot; the rows' at the slot each carries, both reading the
  // pose buffer, the statics and the uniforms the indexed program reads.
  assert.match(batch._rowShader.gpuProgram.vertex.source, /aInstDepth = 1\.0 - \(f32\(weedInstance\) \+ 1\.0\) \* uniforms\.uOpDepth;/);
  assert.match(batch._opRowShader.gpuProgram.vertex.source, /let weedPr = uOpPoses\[weedOpSlot\] & 0xffffffu;/);
  for (const shader of [batch._rowShader, batch._opRowShader]) {
    assert.equal(shader.resources.uPoses, batch._poseSource);
    assert.equal(shader.resources.uStatics, batch._indexedShader.resources.uStatics);
    assert.equal(shader.resources.uniforms, batch._indexedShader.resources.uniforms);
  }
  assert.ok((batch._poseSource.descriptor.usage & BufferUsage.STORAGE) !== 0, 'the pose buffer is storage');
  const texels = new Uint8Array(FRAMES);
  texels[3] = FRAME_SOFT;
  batch.setFrameTexels(texels);
  batch.keyedBuffer = 0;
  for (let frame = 1; frame <= 3; frame++) {
    batch.keyedFrame = frame;
    const listed = frame === 2;
    const drawn = batch.upload(q, opts(q, listed ? { indices: order, indexCount: N } : {}));
    assert.equal(drawn, N);
    assert.equal(batch.mesh.shader, batch._rowShader, 'drawn by queue row');
    // Each draw slot's queue row in the pose stream; every queue row's pose went up.
    const rowOf = listed ? (k) => order[k] : (k) => k;
    // DX-GPUANIM phase 6: as a row word (row | layer << 24, no layer here).
    for (let k = 0; k < N; k += 97) assert.equal(batch.dataU32[k], rowOf(k), `frame ${frame}: slot ${k}'s row`);
    assert.equal(poseWrites.at(-1), N);
    assert.equal(poseWrites.length, frame);
    const want = eligibleRows(q, texels, rowOf);
    assert.equal(batch.opaqueHost.visible, true, `frame ${frame}`);
    assert.equal(batch.opaqueMesh.shader, batch._opRowShader);
    assert.equal(batch.opaqueMesh.geometry.instanceCount, want.length);
    assert.deepEqual(Array.from(batch._opKeyedRows.subarray(0, want.length)), want, `frame ${frame}: the rows`);
    assert.equal(uploads.keyed.at(-1), want.length * 4);
    // The streams of the ring slot this frame drew from: its rows (the pose stream) and its keys.
    assert.equal(batch._opRowShader.resources.uOpPoses, batch._buffers[batch._lastRing]);
    assert.equal(batch._opRowShader.resources.uOpSlots, batch._slotBuffers[batch._lastRing]);
  }
  const variants = batch.opaqueVariants();
  assert.deepEqual(variants.map((v) => v.shader), [
    batch._opRowShader, batch._opInnerRowShader, batch.shader, batch._indexedShader, batch._rowShader,
  ]);
});

test('WebGPU\'s opaque pass stays off where it cannot draw, or its streams do not fit the storage binding', async () => {
  const on = async (extra) => (await setup({ keyed: true, extra })).batch.opaqueOn;
  assert.equal(await on({}), true);
  assert.equal(await on({ blendMode: 'add' }), false);
  assert.equal(await on({ premultiplyAlpha: false }), false);
  assert.equal(await on({ opaquePass: null }), false);
  assert.equal(await on({ opaquePass: {} }), false);
  assert.equal(await on({ opaquePass: { maxStorageBytes: N * SPLIT_POSE_FLOATS * 4 - 4 } }), false);
  // A split batch without keys draws no frame, so no pass either.
  const base = { capacity: 16, label: 'e569-off', split: true, useWebGpu: true, shaders: SHADERS, opaquePass: { maxStorageBytes: 1 << 20 } };
  assert.equal(new InstancedSpriteBatch(base).opaqueOn, false);
  // Without the pass, the pose stream is only a vertex stream.
  const off = (await setup({ keyed: true, extra: { opaquePass: null } })).batch;
  assert.equal(off._buffers[0].descriptor.usage & BufferUsage.STORAGE, 0);
});

test('E-576: with frames\' solid rectangles, a WebGPU batch draws the inner programs, over the same rows and streams', async () => {
  for (const byRow of [false, true]) {
    const { q, batch } = await setup({ keyed: true, byRow });
    assert.ok(batch._opInnerRowShader !== null, `byRow ${byRow}`);
    assert.match(batch._opInnerRowShader.gpuProgram.vertex.source, /uOpRects/);
    assert.ok(!batch._opInnerRowShader.gpuProgram.fragment.source.includes('discard'));
    const texels = new Uint8Array(FRAMES);
    texels[3] = FRAME_SOFT;
    const rects = new Float32Array(FRAMES * 4);
    const area = new Float32Array(FRAMES);
    for (let t = 0; t < FRAMES; t++) {
      rects.set([0.25, 0.25, 0.5, 0.5], t * 4);
      area[t] = 4096 * 4096;
    }
    batch.setFrameTexels(texels, new Float32Array(FRAMES).fill(4096 * 4096), { rects, area });
    batch.keyedBuffer = 0;
    for (let frame = 1; frame <= 2; frame++) {
      batch.keyedFrame = frame;
      assert.equal(batch.upload(q, opts(q)), N);
      const want = eligibleRows(q, texels, (k) => k);
      assert.equal(batch.opaqueHost.visible, true, `byRow ${byRow} frame ${frame}`);
      assert.equal(batch.opaqueMesh.shader, batch._opInnerRowShader);
      assert.equal(batch.opaqueMesh.geometry.instanceCount, want.length);
      assert.equal(batch._opInnerRowShader.resources.uOpPoses, batch._buffers[batch._lastRing]);
      assert.equal(batch._opInnerRowShader.resources.uOpSlots, batch._slotBuffers[batch._lastRing]);
      assert.equal(batch._opInnerRowShader.resources.uOpRects, batch._opRectBuffer);
      if (byRow) assert.equal(batch._opInnerRowShader.resources.uPoses, batch._poseSource);
      assert.equal(batch.mesh.state, batch._depthState);
    }
  }
});

test('a WebGPU batch draws the inner program where frames have solid rectangles, its cover their frames\' solid texels', async () => {
  const { batch } = await setup({ keyed: true });
  assert.equal(batch.opaqueOn, true);
  assert.ok(batch._opInnerRowShader !== null && batch._opRectBuffer !== null);
  assert.equal(batch._opInnerRowShader.resources.uOpRects, batch._opRectBuffer);
  assert.equal(batch._opInnerRowShader.resources.uniforms, batch._opRowShader.resources.uniforms);
  const texels = new Uint8Array(4);
  const solid = new Float32Array([40, 30, 0, 9]);
  // Without rectangles (an atlas baked before E-576): the opaque program, over the solid texels.
  batch.setFrameTexels(texels, solid, { rects: new Float32Array(16), area: new Float32Array(4) });
  assert.equal(batch._opInner, false);
  assert.equal(batch._opArea, solid);
  batch.setFrameTexels(texels, solid);
  assert.equal(batch._opInner, false);
  // With some: the inner program, the rectangles going up in their buffer, the cover the solid texels of the frames it
  // draws (a rectangle past its insets) alone.
  const rects = new Float32Array(16);
  rects.set([0.25, 0.25, 0.5, 0.75], 0);
  rects.set([0, 0, 0.125, 1], 4);
  const area = new Float32Array([6, 0, 0, 0]);
  batch.setFrameTexels(texels, solid, { rects, area });
  assert.equal(batch._opInner, true);
  assert.deepEqual(Array.from(batch._opArea), [40, 0, 0, 0]);
  assert.equal(batch._opRectBuffer.data, rects);
  // Solid texels unknown: the pass always drawn, as without rectangles.
  batch.setFrameTexels(texels, null, { rects, area });
  assert.equal(batch._opInner, true);
  assert.equal(batch._opArea.length, 0);
  // A batch on the pixel grid has no inner draw: the opaque program, over the solid texels.
  const { batch: snapped } = await setup({ keyed: true, extra: { shaders: { sprite: pixelSnapWgsl(wgsl) } } });
  assert.equal(snapped.opaqueOn, true);
  assert.equal(snapped._opInnerRowShader, null);
  snapped.setFrameTexels(texels, solid, { rects, area });
  assert.equal(snapped._opInner, false);
  assert.equal(snapped._opArea, solid);
});

test('E-578: the batch\'s inner draw takes its helper\'s depth past the row\'s (a depth16unorm canvas\'s, or 24 bits\')', async () => {
  const { batch } = await setup({ keyed: true, extra: { opaquePass: { maxStorageBytes: 1 << 30, depthPast: OPAQUE_INNER_DEPTH16_PAST } } });
  assert.match(batch._opInnerRowShader.gpuProgram.vertex.source, /out\.position\.z = out\.position\.z \+ 2\.28885328e-5;/);
  const { batch: plain } = await setup({ keyed: true });
  assert.match(plain._opInnerRowShader.gpuProgram.vertex.source, /out\.position\.z = out\.position\.z \+ 1\.19209290e-7;/);
});
