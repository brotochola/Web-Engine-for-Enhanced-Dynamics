import test from 'node:test';
import assert from 'node:assert/strict';

import { BATCH_SPACE, InstancedSpriteBatch, SPLIT_ROW_FLOATS, batchArenaFloats } from '../../src/render/instancedSpriteBatch.js';
import { TextureSource } from '../../src/vendor/pixi.min.js';
import { GPU_KEYED_TINT_WORDS, bindGpuPack, keyedExtraWords, opaqueTablesFloats } from '../../src/render/gpuPackClient.js';
import { createPrivateArena } from '../../src/render/sharedCopy.js';
import { gpuIndexedStaticRows } from '../../src/render/gpuQueueLayout.js';
import { FRAME_GLOW, FRAME_HALF, FRAME_SOFT, FRAME_UNSCANNED } from '../../src/render/frameBase.js';
import {
  OPAQUE_FRAGMENTS_KEPT, OPAQUE_FRAGMENTS_KEPT_AMD_INTEGRATED, OPAQUE_FRAME_MASK, OPAQUE_INNER_GL_MAX_ROWS, OPAQUE_KEYED_ROW_FLOATS,
  OPAQUE_MAX_ROWS, OPAQUE_RECT_TEXELS, OPAQUE_ROW_PIXELS, opaqueFragment, opaqueFragmentsKept, opaqueInnerGlsl, opaquePassPays,
  opaqueRowVertex,
} from '../../src/render/opaquePass.js';
import { pixelSnapGlsl } from '../../src/render/pixelSnap.js';
import { GPU_DISCRETE, GPU_INTEGRATED, GPU_VENDOR_AMD, GPU_VENDOR_INTEL, GPU_VENDOR_NVIDIA } from '../../src/render/gpuClass.js';
import { mipmapBiasSource } from '../../src/render/mipmapBias.js';
import { buildOpaqueKeyedRows } from '../reference/opaqueKeyedRowsJs.mjs';
import { spriteIndexedVertex } from '../../src/render/spriteIndexed.js';
import { readEngineShader, spriteGlslShaders } from './engineShaderSources.mjs';
import { glslProgramWgsl, runGlsl } from '../helpers/glslAsWgsl.mjs';
import { f32Bits, frameTable, spriteGlslVertexRun } from '../helpers/spriteRun.mjs';
import { wgslEntry, wgslTexture } from '../helpers/wgslRun.mjs';

// E-448: the opaque pass draws the instances of binary frames under an opaque tint first, nearest first, writing depth,
// so the batch's own blended pass (every instance, painter order, depth tested) is rejected early behind their solid
// pixels. Its rows are the eligible keyed sprites in reverse painter order (gpuPack.c opaque_keyed_rows / _slots), each
// naming its key and its painter slot, so its depth is the painter's; its fragment shader keeps only alpha exactly 1.

// GlProgram.from probes shader precision on a canvas; Node has none, and a context of null is enough.
globalThis.document ??= { createElement: () => ({ getContext: () => null }) };

const read = readEngineShader;
const shaders = spriteGlslShaders();

// N-699: the WebGL programs run on the CPU (glslAsWgsl.mjs) instead of matching their lines.
/** A pixel of a sprite fragment shader over a 1 x 1 frame whose texel is `texel` (premultiplied), tinted `tint`. */
const pixel = (fragment, texel, tint = [1, 1, 1, 1]) => runGlsl(fragment, 'fragment',
  { vLocal: [0.5, 0.5], vColor: tint, vWorld: [0, 0], vAtlasUV: [0, 0, 1, 1], vRepeat: [0, 0, 0], vPlace: [0.5, 0.5] },
  { uTexture: wgslTexture(1, 1, new Float32Array(texel)) });
/** The clip-space depth a by-row program draws queue row 7 at, its draw slot `gl_InstanceID` (the twin's, aInstPainter). */
const rowDepth = (vertex, inputs, poseBlock = 4096) =>
  spriteGlslVertexRun(vertex, { aQuad: [1, 1] }, { row: 7, poseBlock, uniforms: { uOpDepth: 1 / 64 }, inputs }).gl_Position[2];

test('the opaque fragment shader is the blend one discarding every alpha but 1', () => {
  const out = opaqueFragment(shaders.spriteFrag);
  // Alpha 1 (the texel's times the tint's): the blend shader's colour; any less, or an additive frame's (a negative tint
  // alpha: alpha 0 out), discarded, where the blend shader draws it.
  const solid = pixel(out, [0.6, 0.3, 0.1, 1], [1, 0.5, 0.25, 1]);
  assert.deepEqual(solid, pixel(shaders.spriteFrag, [0.6, 0.3, 0.1, 1], [1, 0.5, 0.25, 1]));
  assert.deepEqual(solid, { out: { finalColor: [0.6, 0.15, 0.025, 1].map(Math.fround) }, discarded: false });
  for (const [texel, tint] of [[[0.6, 0.3, 0.1, 0.999], undefined], [[0, 0, 0, 0], undefined], [[0.6, 0.3, 0.1, 1], [1, 1, 1, 0.5]],
    [[0.6, 0.3, 0.1, 1], [1, 1, 1, -1]]]) {
    assert.equal(pixel(out, texel, tint).discarded, true, `${texel} tinted ${tint}: discarded`);
    assert.equal(pixel(shaders.spriteFrag, texel, tint).discarded, false);
  }
  // N-699: kept pin: the blend shader with the one line added, nothing else (the runs above show what that line does).
  assert.equal(out.replace('  if (a < 1.0) discard;\n', ''), shaders.spriteFrag);
  assert.throws(() => opaqueFragment(shaders.spriteFragAdd), /blend fragment shader/);
});

test('the opaque pass keeps out the soft, half, glowing and unscanned frames', () => {
  assert.equal(OPAQUE_FRAME_MASK, FRAME_SOFT | FRAME_HALF | FRAME_GLOW | FRAME_UNSCANNED);
});

test('a keyed frame drawn by row takes the painter depth from its draw slot, the opaque twin from the slot it carries', () => {
  const row = spriteIndexedVertex(shaders.spriteVert, { poseBlock: 4096 });
  assert.equal(rowDepth(row, { gl_InstanceID: 5 }), 0, 'the by-row program: depth 0');
  const own = opaqueRowVertex(row, false);
  const twin = opaqueRowVertex(row, true);
  // 1 - (slot + 1) / denom: its own draw slot (the instance), the twin's the one its row carries, whatever instance it is.
  assert.equal(rowDepth(own, { gl_InstanceID: 5 }), 1 - 6 / 64);
  assert.equal(rowDepth(own, { gl_InstanceID: 0 }), 1 - 1 / 64);
  assert.equal(rowDepth(twin, { gl_InstanceID: 5, aInstPainter: 9 }), 1 - 10 / 64);
  assert.equal(rowDepth(twin, { gl_InstanceID: 0, aInstPainter: 9 }), 1 - 10 / 64);
  // N-699: kept pin: each declared once (a second declaration is a GLSL compile error the CPU run does not see).
  assert.equal(own.split('uniform float uOpDepth;').length, 2);
  assert.equal('weedIn_aInstPainter' in wgslEntry(glslProgramWgsl(own, 'vertex'), 'weedGlslMain').inputs, false, 'own: no painter input');
  assert.equal(twin.split('in float aInstPainter;').length, 2);
  // The same program otherwise (N-699: kept pin, a text equality: the runs above show the depth it puts in).
  assert.equal(own.replace(/\/\/ E-448[^\n]*\nuniform float uOpDepth;\n/, '').replace('(float(gl_InstanceID) + 1.0) * uOpDepth', 'X'),
    row.replace('aInstDepth = 0.0;', 'aInstDepth = 1.0 - X;'));
});

test('a keyed frame\'s opaque rows: the slots of binary frames whose packed alpha is 255, nearest first', () => {
  const n = 6;
  // Draw slot k reads queue row 10 + k, key 100 + k (DX-GPUANIM phase 6: row words, a layer above slot 5's row).
  const rows = Uint32Array.from({ length: n }, (_, k) => 10 + k + (k === 5 ? 3 << 24 : 0));
  const keys = Float32Array.from({ length: n }, (_, k) => 100 + k);
  const alpha = new Float32Array(20).fill(1);
  const texture = new Uint16Array(20);
  alpha[11] = 254.4 / 255; // packs to 254
  alpha[12] = 254.6 / 255; // packs to 255
  alpha[13] = NaN; // packs to 0
  alpha[14] = 3; // clamped to 1
  texture[15] = 1; // a soft frame
  const texels = new Uint8Array([0, FRAME_SOFT]);
  const out = new Float32Array(n * OPAQUE_KEYED_ROW_FLOATS);
  const scaleX = new Float32Array(20).fill(2);
  const scaleY = new Float32Array(20).fill(-3);
  const cover = new Float64Array(1);
  const m = buildOpaqueKeyedRows(rows, keys, n, alpha, texture, scaleX, scaleY, texels, new Float32Array([50, 70]), out, cover);
  assert.equal(m, 3);
  // The row words' bits, the keys, the slots (slot 5's row has a soft frame: out).
  const got = Array.from(out.subarray(0, m * OPAQUE_KEYED_ROW_FLOATS));
  for (let e = 0; e < m; e++) got[e * OPAQUE_KEYED_ROW_FLOATS] = new Uint32Array(out.buffer)[e * OPAQUE_KEYED_ROW_FLOATS];
  assert.deepEqual(got, [14, 104, 4, 12, 102, 2, 10, 100, 0]);
  // Three rows of frame 0 (50 px) at |2 x -3|.
  assert.equal(cover[0], 3 * 50 * 6);
});

test('the opaque pass draws where its rows spare more fragments than their second vertex pass costs', () => {
  const screen = 1920 * 1080;
  // Solid texels on screen, as the probes counted them. bunnyMark: 250 000 bunnies of 1 278 px (568 at its zoom of 1.5)
  // over the screen 154 times: it pays.
  assert.equal(opaquePassPays(250000 * 1278, screen, 250000), true);
  // bunnyMarkStress: 20 000 bunnies of 568 px, 5.5 screens: it pays.
  assert.equal(opaquePassPays(20000 * 568, screen, 20000), true);
  // Predator at zoom 1: 10 574 people of 928 px, 4.7 screens: it pays (1.14 -> 0.86 ms of GPU).
  assert.equal(opaquePassPays(9817695, screen, 10574), true);
  // Predator at zoom 0.216: the same people, 38 359 of them at 43 px, 0.77 screens: it does not.
  assert.equal(opaquePassPays(38359 * 43, screen, 38359), false);
  // Rows that cover the screen, but each only a little past what the pass still shades: not.
  assert.equal(opaquePassPays(4 * screen, screen, 30000), false);
  // The line itself: what it spares, its rows times OPAQUE_ROW_PIXELS.
  const rows = 10000;
  const pays = (cover) => opaquePassPays(cover, screen, rows);
  const line = OPAQUE_FRAGMENTS_KEPT * screen + OPAQUE_ROW_PIXELS * rows;
  assert.equal(pays(line), true);
  assert.equal(pays(line - 1), false);
});

test('N-472: an AMD integrated GPU counts more fragments kept a covered pixel, so keyedPack at scale 1 goes without the pass', () => {
  const screen = 1920 * 1080;
  assert.equal(opaqueFragmentsKept(GPU_INTEGRATED, GPU_VENDOR_AMD), OPAQUE_FRAGMENTS_KEPT_AMD_INTEGRATED);
  for (const [cls, vendor] of [[GPU_DISCRETE, GPU_VENDOR_NVIDIA], [GPU_DISCRETE, GPU_VENDOR_AMD], [GPU_INTEGRATED, GPU_VENDOR_INTEL], ['unknown', '']]) {
    assert.equal(opaqueFragmentsKept(cls, vendor), OPAQUE_FRAGMENTS_KEPT, `${cls} ${vendor}`);
  }
  const radeon = opaqueFragmentsKept(GPU_INTEGRATED, GPU_VENDOR_AMD);
  // keyedPackStressScene's 20 000 bunnies of 568 px: at scale 1 (5.5 screens) the Radeon drew 4.25 ms with the pass and 3.45
  // without; at 1.5 (12.4 screens) 4.0-4.25 against 6.4-6.6. The GTX pays at both.
  assert.equal(opaquePassPays(20000 * 568, screen, 20000, radeon), false);
  assert.equal(opaquePassPays(20000 * 568 * 2.25, screen, 20000, radeon), true);
  assert.equal(opaquePassPays(20000 * 568, screen, 20000), true);
  // bunnyMark (154 screens) and E-502's 100 000 (62) keep it there.
  assert.equal(opaquePassPays(250000 * 1278, screen, 250000, radeon), true);
  assert.equal(opaquePassPays(100000 * 1278, screen, 100000, radeon), true);
  // The batch takes the GPU's count (any but a positive number: the default).
  const batch = new InstancedSpriteBatch({ capacity: 16, label: 'n472', split: true, useWebGpu: false, shaders, statics: recordTextures(), opaquePass: recordTextures() });
  assert.equal(batch.opaque._kept, OPAQUE_FRAGMENTS_KEPT);
  batch.opaque.setKept(radeon);
  assert.equal(batch.opaque._kept, radeon);
  batch.opaque.setKept(NaN);
  assert.equal(batch.opaque._kept, OPAQUE_FRAGMENTS_KEPT);
});

const N = 2000;

/** The record texture helper as the batch calls it (PixiGpuRecording.textureOps's make and upload), recording. */
function recordTextures() {
  const made = [];
  return {
    made,
    maxSize: 16384,
    make: (bits, width, height, label) => {
      made.push({ bits, width, height, label });
      return new TextureSource({ width, height, label });
    },
    upload() {},
    scatter() {},
  };
}

const opts = (q) => ({ space: BATCH_SPACE.WORLD, includeType: -1, excludeType0: -1, excludeType1: -1, type: q.type, depthDenom: N });

/**
 * A keyed batch drawn by queue row on WebGL over K queue rows (DX-ONEPATH step 3: the opaque pass draws keyed frames only):
 * the queue, the batch (its options over `extra`; the record texture helper its statics' and, unless `extra` names one, its
 * opaque pass's) and that helper. Row i: alpha 0.5 for every fifth, frame i % 7, an entity's key. `withArena`: its arrays in an
 * arena of the queue's memory (W30, as Pixi makes them); a function: the arena it returns, given the memory, the keyed
 * option and the helper's allocator.
 */
async function keyedBatch(extra = {}, label = 'e448-keyed', withArena = false, withExtra = false) {
  const K = 500;
  const ENT = 800;
  const memory = new WebAssembly.Memory({ initial: 128, maximum: 8192, shared: true });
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
    q.scaleX[i] = 1;
    q.scaleY[i] = 1;
    q.rotC[i] = 1;
    q.alpha[i] = i % 5 === 0 ? 0.5 : 1;
    q.textureId[i] = i % 7;
    q.key[i] = (i * 13) % ENT | 0x80000000;
  }
  const rows = alloc(Float32Array, K * 17);
  // N-719: the frames' tables' region, as the layout lays it (room for 2 048 frames).
  const opaqueTables = alloc(Float32Array, opaqueTablesFloats(2048));
  const header = alloc(Uint32Array, 16);
  const keyed = {
    keyBase: ENT,
    keyRows: gpuIndexedStaticRows(ENT + K),
    updatesByte: alloc(Uint32Array, K * 16).byteOffset,
    // E-492: the words the statics hold (12 u32 a key).
    heldByte: alloc(Uint32Array, gpuIndexedStaticRows(ENT + K) * 12).byteOffset,
    // E-193: the pack's marks, a bit a queue row.
    marksByte: alloc(Uint32Array, (K + 31) >>> 5).byteOffset,
    markRows: K,
    headerByte: header.byteOffset,
    shadowByte: -1,
    texUpdatesByte: alloc(Uint32Array, K * 2).byteOffset,
  };
  // DX-ONEPATH's results' words (whether the stream changed, the keys sent), as Pixi's worker lays them out: without them
  // every pack reads as a new stream.
  if (withExtra) keyed.extraByte = alloc(Uint32Array, keyedExtraWords(keyed.keyRows)).byteOffset;
  const tableByte = (top = (top + 63) & ~63);
  top += 4 * 32 * 4;
  const indexByte = (top = (top + 63) & ~63);
  top += K * 4;
  const resultsByte = (top = (top + 63) & ~63);
  top += 160;
  const pack = await bindGpuPack(memory, { tableByte, tableSlots: 4, indexByte, indexCap: K, resultsByte });
  const textures = recordTextures();
  const batch = new InstancedSpriteBatch({
    capacity: K, label, useWebGpu: false, shaders, gpuPack: pack, split: true, data: rows, statics: textures,
    keyed, opaquePass: textures, opaqueTables, depthTest: false, depthMask: false,
    arena: typeof withArena === 'function' ? withArena(memory, keyed, alloc) : withArena ? createPrivateArena(memory, 1 << 20) : null,
    ...extra,
  });
  for (const x of [...batch.ring.rows, ...batch.ring.slots, ...(batch.opaque._buffers ?? [])]) x.update = () => {};
  return { q, batch, textures, K };
}

test('the opaque pass stays off where it cannot draw the same picture', async () => {
  const on = (await keyedBatch()).batch;
  assert.equal(on.opaque.on, true);
  // Its row array is the stream's own length, a word an instance (no pose texture rows: the pass reads the queue's poses).
  assert.equal(on.data.length, on.capacity * SPLIT_ROW_FLOATS);
  assert.equal((await keyedBatch({ blendMode: 'add' })).batch.opaque.on, false);
  assert.equal((await keyedBatch({ premultiplyAlpha: false })).batch.opaque.on, false);
  assert.equal((await keyedBatch({ opaquePass: null })).batch.opaque.on, false);
  // A split batch without keys draws no keyed frame, so no pass either.
  assert.equal(new InstancedSpriteBatch({ capacity: 16, label: 'e448-off', split: true, shaders, useWebGpu: false,
    statics: recordTextures(), opaquePass: recordTextures() }).opaque.on, false);
});

test('a keyed batch draws its frames by queue row with the opaque pass, at the painter depth of each draw slot', async () => {
  const { q, batch, textures, K } = await keyedBatch();
  assert.ok(batch.keyed && batch.opaque.on && batch.opaque.rowShader !== null);
  // The by-row program at the painter's depth of its draw slot, the opaque twin at the slot each row carries.
  assert.equal(rowDepth(batch._rowShader.glProgram.vertex, { gl_InstanceID: 5, aInstPainter: 9 }, batch.poses.block), 1 - 6 / 64);
  assert.equal(rowDepth(batch.opaque.rowShader.glProgram.vertex, { gl_InstanceID: 5, aInstPainter: 9 }, batch.poses.block), 1 - 10 / 64);
  const texels = new Uint8Array(7);
  texels[3] = FRAME_SOFT;
  batch.opaque.setFrameTexels(texels);
  batch.keyedFrame = 1;
  batch.keyedBuffer = 0;
  assert.equal(batch.upload(q, { ...opts(q), depthDenom: K }), K);
  assert.equal(batch.mesh.shader, batch._rowShader, 'drawn by row');
  assert.equal(batch.opaque.host.visible, true);
  assert.equal(batch.opaque.mesh.shader, batch.opaque.rowShader);
  assert.equal(batch.mesh.state.depthTest, true);
  // Draw slot k is queue row k here (no index list): the eligible ones, nearest first, each with its row, key and slot.
  const want = [];
  for (let k = K - 1; k >= 0; k--) if (q.alpha[k] === 1 && q.textureId[k] !== 3) want.push(k);
  const R = OPAQUE_KEYED_ROW_FLOATS;
  assert.equal(batch.opaque.mesh.geometry.instanceCount, want.length);
  for (let e = 0; e < want.length; e++) {
    const k = want[e];
    // DX-GPUANIM phase 6: the row word's bits (row | layer << 24, the layer 0 here), then the key and the slot.
    const at = e * R;
    assert.deepEqual([new Uint32Array(batch.opaque._rows.buffer, batch.opaque._rows.byteOffset)[at], batch.opaque._rows[at + 1],
      batch.opaque._rows[at + 2]], [k, batch._slotData[k], k], `row ${e}`);
  }
  assert.equal(batch._rowShader.resources.uniforms.uniforms.uOpDepth, 1 / (K + 1));
  // Nothing copied before it: its poses are the queue's.
  assert.deepEqual(batch.opaque.host.children, [batch.opaque.mesh]);
  assert.ok(textures.made.every((m) => !m.label.endsWith('-opaque-poses')));
  // E-577: with the frames' solid rectangles, the inner rows' program draws the same rows, the rectangles in their texture.
  assert.ok(batch.opaque.innerRowShader !== null);
  assert.equal(batch.opaque.innerRowShader.resources.uStatics, batch.opaque.rowShader.resources.uStatics);
  assert.equal(batch.opaque.innerRowShader.resources.uPoses, batch.opaque.rowShader.resources.uPoses);
  const rects = new Float32Array(7 * 4);
  for (let t = 0; t < 7; t++) rects.set([0.25, 0.25, 0.5, 0.5], t * 4);
  batch.opaque.setFrameTexels(texels, new Float32Array(7).fill(4096 * 4096), { rects, area: new Float32Array(7).fill(100) });
  batch.keyedFrame = 2;
  assert.equal(batch.upload(q, { ...opts(q), depthDenom: K }), K);
  assert.equal(batch.opaque.mesh.shader, batch.opaque.innerRowShader);
  assert.equal(batch.opaque.mesh.geometry.instanceCount, want.length);
  assert.equal(batch.opaque.innerRowShader.resources.uOpRects, batch.opaque._rectSource);
});

test('E-685: the arena Pixi sizes for a keyed batch holds every copy the batch takes there, its opaque rows last', async () => {
  // With texture and tint updates (Pixi's entities batch has both): the tint words were left out of the arena, so the
  // opaque rows' copy, taken last, was a plain array and every recheck sent all of them.
  let asked = 0;
  let room = 0;
  const { batch } = await keyedBatch({}, 'e685', (memory, keyed, alloc) => {
    keyed.tintUpdatesByte = alloc(Uint32Array, 500 * GPU_KEYED_TINT_WORDS).byteOffset;
    room = batchArenaFloats(500, keyed, true);
    const arena = createPrivateArena(memory, room * 4 + 4096);
    const f32 = arena.f32;
    arena.f32 = (length) => {
      asked += length;
      return f32(length);
    };
    return arena;
  });
  assert.equal(batch.keyedStatics._tintUpdates.length, 500 * GPU_KEYED_TINT_WORDS, 'the batch takes the tint words');
  assert.ok(asked > 0 && asked <= room, `the batch asked for ${asked} floats, the arena was sized for ${room}`);
  assert.equal(batch.opaque._rows.buffer, batch._arena._buffer, 'the opaque rows\' copy lives in the arena');
});

test('E-676: the opaque rows go up only when the ring slot drawn from does not hold them, compared and copied in the arena', async () => {
  const { q, batch, K } = await keyedBatch({}, 'e676', true);
  assert.equal(batch.opaque._rows.buffer, batch._arena._buffer, 'the rows\' copy lives in the arena');
  // Every frame binary: the rows are the slots whose alpha is 1.
  batch.opaque.setFrameTexels(new Uint8Array(7));
  const sends = [];
  batch.opaque._buffers.forEach((b, r) => {
    b.update = (bytes) => sends.push([r, bytes]);
  });
  const copied = [];
  const copy = batch._arena._copy;
  batch._arena._copy = (d, s, n) => {
    if (d >= batch.opaque._rows.byteOffset && d < batch.opaque._rows.byteOffset + batch.opaque._rows.byteLength) copied.push(d - batch.opaque._rows.byteOffset);
    copy(d, s, n);
  };
  const R = OPAQUE_KEYED_ROW_FLOATS;
  const rowsNow = () => {
    const want = [];
    for (let k = K - 1; k >= 0; k--) if (q.alpha[k] >= 1) want.push(k);
    return want;
  };
  const frame = (f) => {
    sends.length = 0;
    copied.length = 0;
    batch.keyedFrame = f;
    batch.keyedBuffer = (f - 1) & 1;
    assert.equal(batch.upload(q, { ...opts(q), depthDenom: K }), K);
    const want = rowsNow();
    assert.equal(batch.opaque.mesh.geometry.instanceCount, want.length, `frame ${f}: rows`);
    assert.equal(batch.opaque.mesh.geometry, batch.opaque._geometries[batch.ring.last], `frame ${f}: the ring slot drawn from`);
    const words = new Uint32Array(batch.opaque._rows.buffer, batch.opaque._rows.byteOffset, want.length * R);
    for (let e = 0; e < want.length; e++) {
      if (words[e * R] !== want[e] || batch.opaque._rows[e * R + 2] !== want[e]) assert.fail(`frame ${f}: row ${e} is not row ${want[e]}'s`);
    }
    return { sends: sends.map((s) => s.join(':')), copied: copied.slice() };
  };
  const bytes = () => rowsNow().length * R * 4;
  // Each ring slot takes the rows once; then a frame whose rows they hold sends and copies nothing.
  assert.deepEqual(frame(1), { sends: [`0:${bytes()}`], copied: [0] });
  assert.deepEqual(frame(2), { sends: [`1:${bytes()}`], copied: [] });
  assert.deepEqual(frame(3), { sends: [], copied: [] });
  assert.deepEqual(frame(4), { sends: [], copied: [] });
  // A row far down the draw order turns opaque: the copy from the first 16 bytes that differ, both slots again.
  q.alpha[5] = 1;
  q.key[5] |= 0x80000000;
  const first = rowsNow().indexOf(5) * R * 4;
  const f5 = frame(5);
  assert.deepEqual(f5.sends, [`0:${bytes()}`]);
  assert.deepEqual(f5.copied, [first - (first % 16)]);
  assert.deepEqual(frame(6).sends, [`1:${bytes()}`]);
  assert.deepEqual(frame(7), { sends: [], copied: [] });
  // Fewer rows (the nearest one turns soft): a prefix the slots hold is not enough, the rows' count moved them.
  q.alpha[K - 1] = 0.5;
  q.key[K - 1] |= 0x80000000;
  assert.deepEqual(frame(8).sends, [`1:${bytes()}`]);
  assert.deepEqual(frame(9).sends, [`0:${bytes()}`]);
  assert.deepEqual(frame(10), { sends: [], copied: [] });
  // Without an arena every frame copies and sends, as before.
  const plain = await keyedBatch({}, 'e676-plain');
  plain.batch.opaque.setFrameTexels(new Uint8Array(7));
  let plainSends = 0;
  for (const b of plain.batch.opaque._buffers) b.update = () => plainSends++;
  for (let f = 1; f <= 4; f++) {
    plain.batch.keyedFrame = f;
    plain.batch.keyedBuffer = (f - 1) & 1;
    plain.batch.upload(plain.q, { ...opts(plain.q), depthDenom: plain.K });
  }
  assert.equal(plainSends, 4);
});

test('E-676: a frame whose stream is the last pack\'s and whose pack sent no statics builds no opaque rows', async () => {
  const { q, batch, K } = await keyedBatch({}, 'e676-kept', true, true);
  batch.opaque.setFrameTexels(new Uint8Array(7));
  const pack = batch._gpuPack;
  const kernel = pack.opaqueKeyedRows;
  let built = 0;
  pack.opaqueKeyedRows = (...a) => {
    built++;
    return kernel(...a);
  };
  const R = OPAQUE_KEYED_ROW_FLOATS;
  let f = 0;
  // Each frame's kernel runs, and its drawn rows checked against the queue's.
  const frame = () => {
    built = 0;
    f++;
    batch.keyedFrame = f;
    batch.keyedBuffer = (f - 1) & 1;
    assert.equal(batch.upload(q, { ...opts(q), depthDenom: K }), K);
    const want = [];
    for (let k = K - 1; k >= 0; k--) if (q.alpha[k] >= 1) want.push(k);
    if (batch.opaque.host.visible) {
      assert.equal(batch.opaque.mesh.geometry.instanceCount, want.length, `frame ${f}: rows`);
      const words = new Uint32Array(batch.opaque._rows.buffer, batch.opaque._rows.byteOffset, want.length * R);
      for (let e = 0; e < want.length; e++) if (words[e * R] !== want[e]) assert.fail(`frame ${f}: row ${e} is not row ${want[e]}'s`);
    }
    return built;
  };
  assert.equal(frame(), 1, 'the first frame builds them');
  assert.equal(frame(), 0);
  assert.equal(frame(), 0);
  // A row marked whose statics changed: built; still marked, its statics now the held ones: kept.
  q.alpha[5] = 1;
  q.key[5] |= 0x80000000;
  assert.equal(frame(), 1);
  assert.equal(frame(), 0);
  // The frames' texels change.
  batch.opaque.setFrameTexels(new Uint8Array(7));
  assert.equal(frame(), 1);
  // A frame that builds none (the pass not allowed) while a row changes: the next kept frame builds them, from its pack.
  batch.opaque.setAllowed(false);
  q.alpha[10] = 1;
  q.key[10] |= 0x80000000;
  assert.equal(frame(), 0);
  batch.opaque.setAllowed(true);
  assert.equal(frame(), 1, 'the rows a frame without the pass did not build');
  assert.equal(frame(), 0);
  // E-690: the cover is worked out a slice a frame, by the cover's own kernel on these frames: the rows' never runs for it.
  let runs = 0;
  for (let i = 0; i < 40; i++) runs += frame();
  assert.equal(runs, 0, `the cover's frames: ${runs} rows built in 40`);
});

// E-690: the cover's recheck spread over the frames. The whole cover was worked out one frame in 16 (opaque_keyed_rows
// over every slot, 2.6 ms at bunnyMark 595 000); now a slice of it a frame (gpuPack.c opaque_walk), each slice within the
// 16 frames after the rows last moved, none while every slice has been since.
test('E-690: every slice of the cover is worked out again within 16 frames of the rows moving, and none while they stand', async () => {
  const { q, batch, K } = await keyedBatch({}, 'e690', true, true);
  const op = batch.opaque;
  // Each frame's solid texels (whole pixels at scales 1 and 2: every sum exact, so the slices add up to the whole cover bit
  // for bit), enough that the pass pays with no view (OPAQUE_ROW_PIXELS a row).
  const texels = new Uint8Array(7);
  const solid = Float32Array.from({ length: 7 }, (_, t) => 1000 + t);
  op.setFrameTexels(texels, solid);
  // The slices each kernel works out: the rows' (by row) and the cover's alone.
  const pack = batch._gpuPack;
  const rowsKernel = pack.opaqueKeyedRows;
  const coverKernel = pack.opaqueKeyedCover;
  let calls = [];
  pack.opaqueKeyedRows = (...a) => {
    calls.push({ kernel: 'rows', slices: a[11], first: a[12], count: a[13] });
    return rowsKernel(...a);
  };
  pack.opaqueKeyedCover = (...a) => {
    calls.push({ kernel: 'cover', slices: a[9], first: a[10], count: a[11] });
    return coverKernel(...a);
  };
  let f = 0;
  /** One frame: the slices worked out in it ("rows 3", "cover 4", "rows all"), its drawn rows checked against the queue's. */
  const frame = () => {
    calls = [];
    f++;
    batch.keyedFrame = f;
    batch.keyedBuffer = (f - 1) & 1;
    assert.equal(batch.upload(q, { ...opts(q), depthDenom: K }), K);
    const want = [];
    for (let k = K - 1; k >= 0; k--) if (q.alpha[k] >= 1) want.push(k);
    assert.equal(op.host.visible, true, `frame ${f}: the pass drawn`);
    assert.equal(op.mesh.geometry.instanceCount, want.length, `frame ${f}: rows`);
    const words = new Uint32Array(op._rows.buffer, op._rows.byteOffset, want.length * OPAQUE_KEYED_ROW_FLOATS);
    for (let e = 0; e < want.length; e++) if (words[e * OPAQUE_KEYED_ROW_FLOATS] !== want[e]) assert.fail(`frame ${f}: row ${e}`);
    return calls.filter((c) => c.count > 0).map((c) => {
      assert.equal(c.slices, 16, `frame ${f}: sixteen slices`);
      return `${c.kernel} ${c.count === 16 ? 'all' : c.first}`;
    });
  };
  // The whole cover as the kernels summed it until E-690, at the queue now (draw slot k is queue row k here).
  const wholeNow = () => {
    let cover = 0;
    for (let k = 0; k < K; k++) if (q.alpha[k] >= 1) cover += solid[q.textureId[k]] * q.scaleX[k] * q.scaleY[k];
    return cover;
  };
  /** Frames until a frame works no slice out, each frame's slices listed. */
  const until = (limit = 40) => {
    const seen = [];
    for (let i = 0; i < limit; i++) {
      const got = frame();
      if (got.length === 0) return seen;
      seen.push(...got);
    }
    assert.fail(`slices still worked out after ${limit} frames: ${seen.slice(-4)}`);
  };
  /** Every slice once, from the one after `from`, the first by `kernel`, the others by the cover's alone. */
  const rotation = (kernel, from) => Array.from({ length: 16 }, (_, i) => `${i === 0 ? kernel : 'cover'} ${(from + i) % 16}`);
  // The first frame works out the whole cover with its rows; the frames after it nothing (their packs kept).
  assert.deepEqual(frame(), ['rows all']);
  assert.equal(op._cover[0], wholeNow());
  assert.deepEqual(until(), []);
  // A row turns opaque (its statics sent): that frame builds the rows with the next slice; the 15 kept frames after it the
  // other slices, each once, by the cover's kernel alone; then nothing. The cover is the whole one again.
  q.alpha[5] = 1;
  q.key[5] |= 0x80000000;
  assert.deepEqual(until(), rotation('rows', 0));
  assert.equal(op._cover[0], wholeNow(), 'the slices add up to the whole cover');
  // Moved again partway through: the frame that moves starts the sixteen again from the slice it is at.
  q.alpha[10] = 1;
  q.key[10] |= 0x80000000;
  assert.deepEqual(frame(), ['rows 0']);
  for (let i = 1; i <= 5; i++) assert.deepEqual(frame(), [`cover ${i}`]);
  q.scaleX[300] = 2;
  q.key[300] |= 0x80000000;
  assert.deepEqual(until(), rotation('rows', 6));
  assert.equal(op._cover[0], wholeNow());
  // Frames whose rows move every frame: each builds its rows with the next slice, every slice within sixteen frames.
  const moving = [];
  for (let i = 0; i < 20; i++) {
    q.scaleY[i * 7] = 2;
    q.key[i * 7] |= 0x80000000;
    moving.push(...frame());
  }
  assert.deepEqual(moving, Array.from({ length: 20 }, (_, i) => `rows ${(6 + i) % 16}`));
  assert.deepEqual(until(), rotation('cover', 10).slice(0, 15));
  assert.equal(op._cover[0], wholeNow());
  // The frames' texels change: the whole cover at once, with the rows; then nothing.
  op.setFrameTexels(texels, solid);
  assert.deepEqual(frame(), ['rows all']);
  assert.deepEqual(until(), []);
  // A frame the pass may not draw works nothing out, and what the slices saw may have moved by the next: that one builds the
  // rows (the frame before built none) with the next slice, and the 15 after it the others.
  op.setAllowed(false);
  calls = [];
  f++;
  batch.keyedFrame = f;
  batch.keyedBuffer = (f - 1) & 1;
  assert.equal(batch.upload(q, { ...opts(q), depthDenom: K }), K);
  assert.equal(op.host.visible, false);
  assert.deepEqual(calls, []);
  op.setAllowed(true);
  assert.deepEqual(until(), rotation('rows', 0));
  assert.equal(op._cover[0], wholeNow());
});

// A table made again (the clip table grew, an atlas loaded again) has the one before it destroyed: a program left on that
// one draws from a freed texture.
test('every program of a keyed batch follows a new atlas, texture table and clip table', async () => {
  const source = (label) => new TextureSource({ width: 4, height: 4, label });
  const { batch } = await keyedBatch({ animClips: source('clips') }, 'followers');
  // The batch's programs and its opaque pass's (batch/batchOpaquePass.js).
  const programs = [...Object.entries(batch), ...Object.entries(batch.opaque).map(([name, v]) => [`opaque.${name}`, v])]
    .filter(([, v]) => v?.resources?.uTexLut !== undefined || v?.resources?.uTexture !== undefined);
  const names = programs.map(([name]) => name);
  for (const name of ['_rowShader', 'opaque.rowShader', 'opaque.innerRowShader']) assert.ok(names.includes(name), `${name} in ${names}`);
  const atlas = source('atlas 2');
  const lut = source('texture table 2');
  const clips = source('clips 2');
  batch.setAtlasSource(atlas);
  batch.setLutSource(lut);
  batch.setAnimClips(clips);
  // Names, not textures, in the failure: printing two of Pixi's takes minutes.
  const stale = programs.flatMap(([name, { resources: r }]) => [
    r.uTexture !== atlas && `${name} uTexture`, r.uSampler !== atlas.style && `${name} uSampler`,
    r.uTexLut !== lut && `${name} uTexLut`, r.uAnimClips !== clips && `${name} uAnimClips`,
  ].filter(Boolean));
  assert.deepEqual(stale, []);
});

test('E-577: WebGL\'s inner draw, the opaque programs without a discard over the frames\' solid rectangles', async () => {
  const rowsVertex = (vert) => opaqueRowVertex(spriteIndexedVertex(vert, { poseBlock: 1024 }), true);
  const source = rowsVertex(shaders.spriteVert);
  const inner = opaqueInnerGlsl(source, shaders.spriteFrag);
  // Frame 5 of six (10 x 20 px, an atlas of its size), its solid rectangle in the rectangles' second row (4 a row here):
  // the quarter from (0.25, 0.5), half the frame wide. Drawn by row 7 at (100, 50), draw slot 9, depth 1 - 10 / 64.
  const lut = (frames) => wgslTexture(3 * frames, 1, new Float32Array(Array(frames).fill([...frameTable(10, 20).data]).flat()));
  const opRects = new Uint32Array(8 * 4);
  opRects.set([0.25, 0.5, 0.5, 0.25].map(f32Bits), 5 * 4);
  const corner = (vertex, aQuad, { tint = 0xffffffff, tileInv = [0, 0], resolution = [4, 4], rect = opRects } = {}) => spriteGlslVertexRun(vertex,
    { aQuad, aInstTexId: 5, tint, aInstTileInv: tileInv }, { row: 7, poseBlock: 1024, inputs: { aInstPainter: 9 },
      uniforms: { uOpDepth: 1 / 64, uResolution: resolution },
      resources: { uTexLut: lut(6), uOpRects: wgslTexture(4, 2, rect), uTexture: wgslTexture(10, 20, new Float32Array(800)) } });
  // The corner on the rectangle, half an atlas texel and a 64th inside it (0.515625 / 10, / 20), not on the whole quad;
  // the depth two 24-bit steps past the row's.
  const inset = [0.515625 / 10, 0.515625 / 20];
  const near = (a, b, what) => assert.ok(a.every((v, i) => Math.abs(v - b[i]) < 1e-4), `${what}: ${a} against ${b}`);
  for (const q of [[0, 0], [1, 1]]) {
    const out = corner(inner, q);
    const local = [0, 1].map((k) => [0.25, 0.5][k] + inset[k] + q[k] * ([0.5, 0.25][k] - 2 * inset[k]));
    near(out.vLocal, local, `corner ${q}`);
    near(out.gl_Position, [100 + 10 * local[0], 50 + 20 * local[1], Math.fround(1 - 10 / 64) + 2.3841858e-7, 1], `corner ${q}`);
    assert.notEqual(out.gl_Position[2], Math.fround(1 - 10 / 64), 'the depth past the row\'s');
    assert.deepEqual(out.vWorld, out.gl_Position.slice(0, 2), 'its world place');
    // The rest as the opaque program draws it.
    const opaque = corner(source, q);
    for (const name of ['vColor', 'vAtlasUV', 'vRepeat']) assert.deepEqual(out[name], opaque[name], name);
  }
  // Collapsed, after everything main writes (no depth step on it): a tile, a tint under alpha 1, a rectangle no wider
  // than its insets, and a read past level 0 alone (the bias from the fragment shader: none, 4^-0.5 of the det; -1, 4^0.5).
  const COLLAPSED = [0, 0, -2, 1];
  assert.deepEqual(corner(inner, [1, 1], { tileInv: [0.5, 0] }).gl_Position, COLLAPSED);
  assert.deepEqual(corner(inner, [1, 1], { tint: 0xf0ffffff }).gl_Position, COLLAPSED);
  const thin = opRects.slice();
  thin[5 * 4 + 2] = f32Bits(2 * inset[0]);
  assert.deepEqual(corner(inner, [1, 1], { rect: thin }).gl_Position, COLLAPSED);
  assert.deepEqual(corner(inner, [1, 1], { resolution: [2, 2] }).gl_Position, COLLAPSED, 'a frame\'s texel to a px: level 0 is not alone');
  const biased = opaqueInnerGlsl(source, mipmapBiasSource(shaders.spriteFrag, -1));
  assert.notDeepEqual(corner(biased, [1, 1], { resolution: [2, 2] }).gl_Position, COLLAPSED, 'a level up: it is');
  assert.deepEqual(corner(biased, [1, 1], { resolution: [1, 1] }).gl_Position, COLLAPSED);
  assert.equal(opaqueInnerGlsl(rowsVertex(pixelSnapGlsl(shaders.spriteVert)), shaders.spriteFrag), null, 'on the pixel grid: none');
  // WebGL's rows are two 24-bit steps apart over window depth 0.5 to 1: the inner draw's two steps past need half as many.
  assert.equal(OPAQUE_INNER_GL_MAX_ROWS, OPAQUE_MAX_ROWS / 2);

  // The batch: the inner program over the opaque one's resources, the rectangles going up in a record texture (a helper
  // of the pass's own here, so its uploads are the rectangles' alone).
  const textures = recordTextures();
  const uploads = [];
  textures.upload = (source, bits, width, height, y0, rows) => uploads.push({ source, bits: bits.slice(), width, height, y0, rows });
  const { batch } = await keyedBatch({ opaquePass: textures }, 'e577');
  assert.ok(batch.opaque.on && batch.opaque.innerRowShader !== null);
  const halfAlpha = [0.3, 0.15, 0.05, 0.5];
  assert.equal(pixel(batch.opaque.innerRowShader.glProgram.fragment, halfAlpha).discarded, false, 'the blending fragment shader: no discard');
  assert.equal(pixel(batch.opaque.rowShader.glProgram.fragment, halfAlpha).discarded, true);
  assert.equal(batch.opaque.innerRowShader.resources.uOpRects, batch.opaque._rectSource);
  assert.equal(textures.made.at(-1).label, 'e577-opaque-rects');
  const texels = new Uint8Array(4);
  const solid = new Float32Array([40, 30, 0, 9]);
  const rects = new Float32Array(16);
  rects.set([0.25, 0.25, 0.5, 0.75], 0);
  const area = new Float32Array([6, 0, 0, 0]);
  batch.opaque.setFrameTexels(texels, solid, { rects, area });
  assert.equal(batch.opaque._inner, true);
  assert.deepEqual(Array.from(batch.opaque._area), [40, 0, 0, 0]);
  assert.equal(uploads.length, 1);
  assert.deepEqual(Array.from(new Float32Array(uploads[0].bits.buffer, 0, 16)), Array.from(rects));
  assert.deepEqual([uploads[0].width, uploads[0].height, uploads[0].y0, uploads[0].rows], [OPAQUE_RECT_TEXELS, 1, 0, 1]);
  // More frames than a row holds: a texture of two rows, the program reading it.
  const many = new Float32Array((OPAQUE_RECT_TEXELS + 5) * 4);
  many.set([0, 0, 1, 1], OPAQUE_RECT_TEXELS * 4);
  const manyArea = new Float32Array(OPAQUE_RECT_TEXELS + 5);
  manyArea[OPAQUE_RECT_TEXELS] = 9;
  const made = textures.made.length;
  batch.opaque.setFrameTexels(new Uint8Array(OPAQUE_RECT_TEXELS + 5), null, { rects: many, area: manyArea });
  assert.equal(textures.made.length, made + 1);
  assert.deepEqual([textures.made.at(-1).width, textures.made.at(-1).height], [OPAQUE_RECT_TEXELS, 2]);
  assert.equal(batch.opaque.innerRowShader.resources.uOpRects, batch.opaque._rectSource);
  assert.equal(batch.opaque._area.length, 0, 'solid texels unknown: always drawn');
  // Without rectangles, or on the pixel grid: the opaque program.
  batch.opaque.setFrameTexels(texels, solid, { rects: new Float32Array(16), area: new Float32Array(4) });
  assert.equal(batch.opaque._inner, false);
  const { batch: snapped } = await keyedBatch({
    shaders: { ...shaders, spriteVert: pixelSnapGlsl(shaders.spriteVert) }, opaquePass: recordTextures(),
  }, 'e577-snap');
  assert.equal(snapped.opaque.on, true);
  assert.equal(snapped.opaque.innerRowShader, null);
  snapped.opaque.setFrameTexels(texels, solid, { rects, area });
  assert.equal(snapped.opaque._inner, false);
  assert.equal(snapped.opaque._area, solid);
});

test('F2: the batch and its parts keep their shapes through keyed frames (every field declared in their constructors)', async () => {
  const { q, batch, K } = await keyedBatch({}, 'f2-shape', true);
  batch.opaque.setFrameTexels(new Uint8Array(7));
  batch.opaque.setView(1.25, 1920 * 1080);
  batch.opaque.setKept(0.5);
  const parts = {
    batch, opaque: batch.opaque, poses: batch.poses, statics: batch.keyedStatics, ring: batch.ring, arena: batch._arena,
  };
  const keys = (o) => Object.keys(o).join(' ');
  // A number field born a Smi (an integer) that later holds a fraction changes representation: a new map too (E-350).
  const born = {};
  for (const [name, o] of Object.entries(parts)) {
    born[name] = { keys: keys(o), smi: Object.keys(o).filter((k) => typeof o[k] === 'number' && Number.isInteger(o[k]) && !Object.is(o[k], -0)) };
  }
  for (let f = 1; f <= 8; f++) {
    // Moving rows, an alpha that turns a row see-through and back, and two still frames.
    if (f <= 6) for (let i = 0; i < K; i += 3) q.x[i] += 0.5;
    q.alpha[7] = f % 2 === 0 ? 0.5 : 1;
    batch.keyedFrame = f;
    batch.keyedBuffer = (f - 1) & 1;
    assert.equal(batch.upload(q, { ...opts(q), depthDenom: K }), K, `frame ${f}`);
  }
  assert.ok(batch.opaque.on && batch.opaque.mesh.geometry.instanceCount > 0, 'the opaque pass drew');
  for (const [name, o] of Object.entries(parts)) {
    assert.equal(keys(o), born[name].keys, `${name}: no field added after its constructor`);
    const turned = born[name].smi.filter((k) => typeof o[k] === 'number' && !Number.isInteger(o[k]));
    assert.deepEqual(turned, [], `${name}: born integers that took fractions (start them as doubles)`);
  }
});
