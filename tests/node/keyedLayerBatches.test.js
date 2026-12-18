// DX-ONEPATH step 2: the custom layers' batches and the additive glows' draw keyed against the entity batch's statics
// (InstancedSpriteBatch keyShare). Checked here on what goes to the GPU, a model of the statics texture (every scatter and
// every dense upload land in it) and of the pose texture: a layer's rows read their entities' statics rows, sent once
// whichever queue holds the key, its keyless rows take slots of their own range, the glows' the end of the entities'
// range and the entities' poses, and a follower of pre-render's keyed frames sends every marked row (no held words).
import test from 'node:test';
import assert from 'node:assert/strict';

import { TextureSource } from '../../src/vendor/pixi.min.js';
import { BATCH_SPACE, INSTANCED_SPRITE_FLOATS, InstancedSpriteBatch } from '../../src/render/instancedSpriteBatch.js';
import { gpuIndexedStaticRows } from '../../src/render/gpuQueueLayout.js';
import {
  GPU_KEYED_CHANGED, GPU_KEYED_HELD_TEX_WORDS, GPU_KEYED_HELD_WORDS, GPU_KEYED_KEY_WORD, GPU_KEYED_ROW_WORDS,
  GPU_KEYED_TEX_WORDS, bindGpuPack, keyedExtraWords, keyedMarksBytes,
} from '../../src/render/gpuPackClient.js';
import { PIXI_KEYED_HEADER } from '../../src/util/wasmMemoryMap.js';
import { POSE_TEX_TEXELS } from '../../src/render/spriteIndexed.js';
import { spriteGlslShaders } from './engineShaderSources.mjs';

// GlProgram.from probes shader precision on a canvas; Node has none, and a context of null is enough.
globalThis.document ??= { createElement: () => ({ getContext: () => null }) };

const shaders = spriteGlslShaders();
const KEY_NONE = 0xffffffff;
/** The entities' queue rows, a custom layer's (more than the entities': its updates need the larger room). */
const N = 1200;
const L = 1500;
const ENTITIES = 4000;
/** The keyed table: the entities' keys, the entities' queue's slots, then the layer's. */
const KEY_BASE = ENTITIES;
const LAYER_KEY_BASE = KEY_BASE + N;
const KEY_ROWS = gpuIndexedStaticRows(LAYER_KEY_BASE + L);

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function setup({ sendAll = false } = {}) {
  const memory = new WebAssembly.Memory({ initial: 512, maximum: 8192, shared: true });
  const buf = memory.buffer;
  let top = 64;
  const alloc = (Ctor, n) => {
    top = (top + 63) & ~63;
    const v = new Ctor(buf, top, n);
    top += n * Ctor.BYTES_PER_ELEMENT;
    return v;
  };
  const queue = (rows) => {
    const f32 = () => alloc(Float32Array, rows);
    return {
      count: rows, x: f32(), y: f32(), scaleX: f32(), scaleY: f32(), rotC: f32(), rotS: f32(), z: f32(), alpha: f32(),
      tint: alloc(Uint32Array, rows), textureId: alloc(Uint32Array, rows), anchorX: f32(), anchorY: f32(),
      repeatX: alloc(Uint16Array, rows), repeatY: alloc(Uint16Array, rows), tileMode: alloc(Uint8Array, rows),
      tileMulX: f32(), tileMulY: f32(), tileOffsetU: alloc(Uint32Array, rows), tileOffsetV: alloc(Uint32Array, rows),
      shadowH: f32(), shadowOffX: f32(), shadowOffY: f32(), type: alloc(Uint8Array, rows), key: alloc(Uint32Array, rows),
      pieces: alloc(Uint8Array, rows),
    };
  };
  const qE = queue(N);
  const qL = queue(L);
  const updateRows = Math.max(N, L);
  const header = alloc(Uint32Array, 16);
  const keyed = {
    keyBase: KEY_BASE,
    recordKeys: ENTITIES,
    keyRows: KEY_ROWS,
    updateRows,
    updatesByte: alloc(Uint32Array, updateRows * GPU_KEYED_ROW_WORDS).byteOffset,
    texUpdatesByte: alloc(Uint32Array, updateRows * GPU_KEYED_TEX_WORDS).byteOffset,
    heldByte: alloc(Uint32Array, KEY_ROWS * GPU_KEYED_HELD_WORDS).byteOffset,
    heldTexByte: alloc(Uint32Array, KEY_ROWS * GPU_KEYED_HELD_TEX_WORDS).byteOffset,
    marksByte: alloc(Uint8Array, keyedMarksBytes(updateRows)).byteOffset,
    markRows: updateRows,
    extraByte: alloc(Uint32Array, keyedExtraWords(KEY_ROWS)).byteOffset,
    headerByte: header.byteOffset,
    shadowByte: -1,
  };
  const rowsE = alloc(Float32Array, N * INSTANCED_SPRITE_FLOATS);
  const rowsL = alloc(Float32Array, L * INSTANCED_SPRITE_FLOATS);
  const rowsG = alloc(Float32Array, N * INSTANCED_SPRITE_FLOATS);
  const tableByte = (top = (top + 63) & ~63);
  top += 8 * 40 * 4;
  const indexByte = (top = (top + 63) & ~63);
  top += updateRows * 4;
  const resultsByte = (top = (top + 63) & ~63);
  top += 16 + 16 * 8;
  if (top > buf.byteLength) throw new Error('the test memory is too small');
  const pack = await bindGpuPack(memory, { tableByte, tableSlots: 8, indexByte, indexCap: updateRows, resultsByte });
  // The record textures as the GPU holds them: each made from its bits, then every upload and scatter into it. A
  // statics row is a key's 12 words, 1 024 keys a texture row; a pose texture four blocks.
  const gpu = new Map();
  const scatters = [];
  const statics = {
    maxSize: 16384,
    make(bits, width, height, label) {
      const source = new TextureSource({ width, height, label });
      gpu.set(source, { width, data: Uint32Array.from(bits.subarray(0, width * height * 4)) });
      return source;
    },
    upload(source, bits, width, height, y0, count) {
      const t = gpu.get(source);
      const from = y0 * width * 4;
      t.data.set(bits.subarray(from, from + count * width * 4), from);
    },
    scatter(source, updates, count, width, height, texUpdates, texCount) {
      const t = gpu.get(source);
      const keys = [];
      for (let u = 0; u < count; u++) {
        const at = u * GPU_KEYED_ROW_WORDS;
        const key = updates[at + GPU_KEYED_KEY_WORD];
        t.data.set(updates.subarray(at, at + 12), key * 12);
        keys.push(key);
      }
      for (let u = 0; u < (texCount | 0); u++) {
        const at = u * GPU_KEYED_TEX_WORDS;
        const key = texUpdates[at];
        t.data[key * 12 + 4] = texUpdates[at + 1];
        t.data[key * 12 + 6] = texUpdates[at + 2];
        keys.push(key);
      }
      scatters.push({ source, keys });
    },
  };
  const owner = new InstancedSpriteBatch({
    capacity: N, label: 'entities', useWebGpu: false, shaders, gpuPack: pack, split: true, data: rowsE, statics, keyed,
  });
  const layer = new InstancedSpriteBatch({
    capacity: L, label: 'layer', useWebGpu: false, shaders, gpuPack: pack, split: true, data: rowsL, statics,
    keyShare: { owner, keyBase: LAYER_KEY_BASE, sendAll },
  });
  const glow = new InstancedSpriteBatch({
    capacity: N, label: 'glow', useWebGpu: false, shaders, gpuPack: pack, split: true, data: rowsG, statics,
    premultiplyAlpha: false, blendMode: 'add', keyShare: { owner, tail: true, poses: true, sendAll },
  });
  for (const b of [owner, layer, glow]) {
    for (const x of [...b._buffers, ...b._slotBuffers]) x.update = () => {};
  }
  return { memory, qE, qL, header, owner, layer, glow, gpu, scatters, rng: mulberry32(0x1a7e) };
}

/** A sprite row: an entity's key (marked where `mark`), its statics from the generator. */
function writeRow(q, i, key, rng) {
  q.x[i] = (rng() - 0.5) * 4000;
  q.y[i] = (rng() - 0.5) * 4000;
  const a = rng() * 6.283;
  q.rotC[i] = Math.cos(a);
  q.rotS[i] = Math.sin(a);
  q.scaleX[i] = 0.5 + rng();
  q.scaleY[i] = 0.5 + rng();
  q.anchorX[i] = rng();
  q.anchorY[i] = rng();
  q.alpha[i] = 1;
  q.tint[i] = (rng() * 0xffffff) >>> 0;
  q.textureId[i] = (rng() * 300) | 0;
  q.type[i] = key === KEY_NONE ? 1 : 0;
  q.key[i] = key;
}

/** Each key's statics row as the GPU holds it: scale x, scale y, anchor x, anchor y (floats) and the texture (word 6). */
function heldRow(s, key) {
  const t = s.gpu.get(s.owner.keyedStatics.source);
  const f = new Float32Array(t.data.buffer, t.data.byteOffset + key * 48, 12);
  return [f[0], f[1], f[2], f[3], f[6]];
}

function rowStatics(q, i) {
  return [q.scaleX[i], q.scaleY[i], q.anchorX[i], q.anchorY[i], q.textureId[i]].map(Math.fround);
}

const worldOpts = (q, extra = {}) => ({
  space: BATCH_SPACE.WORLD, type: q.type, depthDenom: q.count, includeType: -1, excludeType0: -1, excludeType1: -1, ...extra,
});

function frame(s, f) {
  for (const b of [s.owner, s.layer, s.glow]) {
    b.keyedFrame = f;
    b.keyedBuffer = (f - 1) & 1;
  }
}

test('a custom layer draws keyed against the entities\' statics: one statics row a key, its keyless rows in its own slots', async () => {
  const s = await setup();
  const { owner, layer, qE, qL, header, rng } = s;
  assert.equal(layer.keyed, true, 'the layer\'s batch is keyed');
  assert.equal(layer.keyedStatics.source, owner.keyedStatics.source, 'it reads the entities\' statics texture');
  assert.equal(layer._rowShader.resources.uStatics, owner.keyedStatics.source);
  assert.notEqual(layer.poses.source, owner.poses.source, 'and its own poses (its own queue)');
  assert.equal(layer.keyedStatics._rows.length, 0, 'no statics copy of its own');
  // Frame 1 (DRAWN 0, SINCE 0: every row marked): entities 0..N-1 in the entities' queue; the layer holds entities
  // N..N+L-201, then 100 of the entities' own (in both queues), then 100 keyless rows.
  for (let i = 0; i < N; i++) writeRow(qE, i, (i | GPU_KEYED_CHANGED) >>> 0, rng);
  const both = [];
  for (let i = 0; i < L; i++) {
    if (i < L - 200) writeRow(qL, i, ((N + i) | GPU_KEYED_CHANGED) >>> 0, rng);
    else if (i < L - 100) {
      // An entity of the entities' queue: the same statics in both queues (one entity), its key marked in both.
      const e = (i - (L - 200)) * 7;
      writeRow(qL, i, (e | GPU_KEYED_CHANGED) >>> 0, rng);
      for (const c of ['scaleX', 'scaleY', 'anchorX', 'anchorY', 'tint', 'textureId', 'alpha']) qL[c][i] = qE[c][e];
      both.push(e);
    } else writeRow(qL, i, KEY_NONE, rng);
  }
  Atomics.store(header, PIXI_KEYED_HEADER.SINCE0, 0);
  frame(s, 1);
  assert.equal(owner.upload(qE, worldOpts(qE)), N, 'the entities drawn');
  assert.equal(owner.mesh.shader, owner._rowShader, 'keyed by queue row');
  assert.equal(Atomics.load(header, PIXI_KEYED_HEADER.DRAWN), 1, 'the entities batch stores DRAWN');
  s.scatters.length = 0;
  assert.equal(layer.upload(qL, worldOpts(qL)), L, 'the layer\'s rows drawn');
  assert.equal(layer.mesh.shader, layer._rowShader, 'keyed by queue row');
  assert.equal(Atomics.load(header, PIXI_KEYED_HEADER.DRAWN), 1, 'DRAWN as the entities batch left it');
  const sent = s.scatters.flatMap((x) => x.keys);
  assert.ok(s.scatters.every((x) => x.source === owner.keyedStatics.source), 'its sends land in the entities\' statics');
  for (const e of both) assert.ok(!sent.includes(e), `entity ${e}, in both queues: sent once, by the entities batch`);
  // What each row reads: its key's statics row, its queue row's pose.
  const slots = layer._slotData;
  for (let i = 0; i < L; i++) {
    const raw = qL.key[i];
    const key = raw === KEY_NONE ? LAYER_KEY_BASE + i : raw & 0x3fffffff;
    assert.equal(slots[i], key, `row ${i}: its slot's key`);
    assert.equal(layer.dataU32[i], i, `row ${i}: its queue row`);
    assert.deepEqual(heldRow(s, key), rowStatics(qL, i), `row ${i} (key ${key}): its statics in the texture`);
  }
  const poses = s.gpu.get(layer.poses.source);
  assert.equal(poses.width, POSE_TEX_TEXELS);
  const pf = new Float32Array(poses.data.buffer);
  for (let i = 0; i < L; i += 37) assert.equal(pf[i], Math.fround(qL.x[i]), `row ${i}: its x in the layer's pose texture`);
  // Frame 2: nothing changed (no marks); the keyless rows hold what their slots hold. Nothing goes up.
  for (let i = 0; i < L; i++) if (qL.key[i] !== KEY_NONE) qL.key[i] &= ~GPU_KEYED_CHANGED;
  for (let i = 0; i < N; i++) qE.key[i] &= ~GPU_KEYED_CHANGED;
  Atomics.store(header, PIXI_KEYED_HEADER.SINCE1, 1);
  frame(s, 2);
  owner.upload(qE, worldOpts(qE));
  s.scatters.length = 0;
  layer.upload(qL, worldOpts(qL));
  assert.deepEqual(s.scatters.flatMap((x) => x.keys), [], 'a still frame sends nothing');
  // Frame 3: an entity leaves the layer for the entities' queue with new statics (marked: the emit's change frame).
  const moved = 3;
  const e = N + moved;
  writeRow(qE, 0, (e | GPU_KEYED_CHANGED) >>> 0, rng);
  Atomics.store(header, PIXI_KEYED_HEADER.SINCE0, 2);
  frame(s, 3);
  owner.upload(qE, worldOpts(qE));
  assert.deepEqual(heldRow(s, e), rowStatics(qE, 0), 'the entity\'s statics, sent by the batch whose queue holds it');
});

test('a layer with more rows than the entities\' queue sends its updates through the shared regions', async () => {
  const s = await setup();
  const { owner, layer, qL, header, rng } = s;
  for (let i = 0; i < L; i++) writeRow(qL, i, i % 3 === 0 ? KEY_NONE : (((i * 2) % ENTITIES) | GPU_KEYED_CHANGED) >>> 0, rng);
  // Distinct keys a row (an entity holds one row of a queue).
  for (let i = 0; i < L; i++) if (qL.key[i] !== KEY_NONE) qL.key[i] = (i | GPU_KEYED_CHANGED) >>> 0;
  Atomics.store(header, PIXI_KEYED_HEADER.SINCE0, 0);
  frame(s, 1);
  assert.equal(layer.upload(qL, worldOpts(qL)), L);
  assert.ok(owner.keyedStatics._updates.length >= L * GPU_KEYED_ROW_WORDS, 'the entities batch copies a layer\'s updates whole');
  for (let i = 0; i < L; i += 13) {
    const key = qL.key[i] === KEY_NONE ? LAYER_KEY_BASE + i : qL.key[i] & 0x3fffffff;
    assert.deepEqual(heldRow(s, key), rowStatics(qL, i), `row ${i}`);
  }
});

test('the additive glows draw keyed: the entities\' queue rows and poses, their keyless slots at the end of the entities\' range', async () => {
  const s = await setup();
  const { owner, glow, qE, header, rng } = s;
  assert.equal(glow.keyed, true);
  assert.equal(glow.poses.source, owner.poses.source, 'the entities\' pose texture');
  assert.equal(glow._rowShader.resources.uPoses, owner.poses.source);
  assert.equal(glow.poses, owner.poses, 'no pose copy of its own: the entities\' poses');
  // The entities' queue: sprites and glow rows (type 3, keyless); the entities batch lists the others, the glow batch
  // the glow rows (Pixi's split, packSpriteLayer).
  const list = [];
  const glows = [];
  for (let i = 0; i < N; i++) {
    const isGlow = i % 5 === 2;
    writeRow(qE, i, isGlow ? KEY_NONE : i % 7 === 0 ? KEY_NONE : (i | GPU_KEYED_CHANGED) >>> 0, rng);
    qE.type[i] = isGlow ? 3 : qE.key[i] === KEY_NONE ? 1 : 0;
    (isGlow ? glows : list).push(i);
  }
  const idxE = Uint32Array.from(list);
  const idxG = Uint32Array.from(glows);
  Atomics.store(header, PIXI_KEYED_HEADER.SINCE0, 0);
  frame(s, 1);
  owner.upload(qE, worldOpts(qE, { indices: idxE, indexCount: idxE.length }));
  const poses = s.gpu.get(owner.poses.source);
  const before = poses.data.slice();
  assert.equal(glow.upload(qE, worldOpts(qE, { indices: idxG, indexCount: idxG.length })), idxG.length, 'every glow row drawn');
  assert.equal(glow.mesh.shader, glow._rowShader, 'keyed by queue row');
  assert.deepEqual(poses.data, before, 'the entities\' frame took the poses: the glows upload none');
  const ng = idxG.length;
  const ownerKeys = new Set(Array.from(owner._slotData.subarray(0, idxE.length)));
  for (let k = 0; k < ng; k++) {
    const key = glow._slotData[k];
    assert.equal(key, KEY_BASE + N - ng + k, `glow ${k}: a slot at the end of the entities' range`);
    assert.ok(!ownerKeys.has(key), `glow ${k}: no entities' slot`);
    assert.equal(glow.dataU32[k], idxG[k], `glow ${k}: its queue row`);
    assert.deepEqual(heldRow(s, key), rowStatics(qE, idxG[k]), `glow ${k}: its statics`);
  }
  // A frame whose entities batch drew nothing keyed (no rows listed): the glows have it take this frame's poses.
  for (let k = 0; k < ng; k++) qE.x[idxG[k]] += 5;
  Atomics.store(header, PIXI_KEYED_HEADER.SINCE1, 1);
  frame(s, 2);
  assert.notEqual(owner.poses.frame, 2);
  glow.upload(qE, worldOpts(qE, { indices: idxG, indexCount: idxG.length }));
  assert.equal(owner.poses.frame, 2, 'the entities\' pose texture holds frame 2');
  const pf = new Float32Array(poses.data.buffer);
  for (let k = 0; k < ng; k += 11) assert.equal(pf[idxG[k]], Math.fround(qE.x[idxG[k]]), `glow ${k}: this frame's x`);
});

test('following pre-render\'s keyed frames (sendAll), a layer sends every marked and keyless row, the held words untouched', async () => {
  const s = await setup({ sendAll: true });
  const { owner, layer, qL, header, rng } = s;
  const held = new Uint32Array(s.memory.buffer, owner.keyedStatics.pack.heldByte, KEY_ROWS * GPU_KEYED_HELD_WORDS);
  for (let i = 0; i < L; i++) writeRow(qL, i, i < 300 ? KEY_NONE : (i < 900 ? (i | GPU_KEYED_CHANGED) : i) >>> 0, rng);
  Atomics.store(header, PIXI_KEYED_HEADER.SINCE0, 0);
  frame(s, 1);
  const heldBefore = held.slice();
  s.scatters.length = 0;
  assert.equal(layer.upload(qL, worldOpts(qL)), L);
  const sent = s.scatters.flatMap((x) => x.keys);
  assert.equal(sent.length, 900, 'the 300 keyless rows and the 600 marked ones');
  assert.deepEqual(held, heldBefore, 'no held words read or written');
  // Again: the same rows go again (pre-render's pack keeps no copy to compare with).
  s.scatters.length = 0;
  frame(s, 2);
  Atomics.store(header, PIXI_KEYED_HEADER.SINCE1, 0);
  layer.upload(qL, worldOpts(qL));
  assert.equal(s.scatters.flatMap((x) => x.keys).length, 900);
});

test('a follower never takes its owner\'s header words, and a frame whose marks it cannot read keeps its frame before (never split)', async () => {
  const s = await setup();
  const { owner, layer, qL, header, rng } = s;
  for (let i = 0; i < L; i++) writeRow(qL, i, (i | GPU_KEYED_CHANGED) >>> 0, rng);
  // Marks counted from frame 5, which the statics do not hold (the entities batch drew none keyed yet).
  Atomics.store(header, PIXI_KEYED_HEADER.SINCE0, 5);
  frame(s, 7);
  s.scatters.length = 0;
  const drawn = layer.upload(qL, worldOpts(qL));
  assert.equal(drawn, 0, 'the frame before (none yet) stays');
  assert.equal(s.scatters.length, 0, 'nothing sent');
  assert.equal(owner._keyDrawn, 0);
  assert.equal(Atomics.load(header, PIXI_KEYED_HEADER.DRAWN), 0, 'DRAWN untouched');
  // The same rows, marks from 0: drawn keyed.
  Atomics.store(header, PIXI_KEYED_HEADER.SINCE1, 0);
  frame(s, 8);
  assert.equal(layer.upload(qL, worldOpts(qL)), L);
  assert.equal(layer.mesh.shader, layer._rowShader, 'keyed by queue row');
});

test('a layer\'s piece roots expand into their layers on the GPU in a buffer whose LAYER_ROOTS says so, never from a stale column', async () => {
  const s = await setup();
  const { layer, glow, qL, header, rng } = s;
  const rows = L - 10;
  for (let i = 0; i < L; i++) writeRow(qL, i, ((N + i) | GPU_KEYED_CHANGED) >>> 0, rng);
  qL.count = rows;
  // Two roots (5 and 3 layers) among plain rows; pre-render's layer emits left 8 instances of roots in buffer 0.
  qL.pieces[0] = 5;
  qL.pieces[7] = 3;
  Atomics.store(header, PIXI_KEYED_HEADER.SINCE0, 0);
  Atomics.store(header, PIXI_KEYED_HEADER.LAYER_ROOTS0, 8);
  frame(s, 1);
  assert.equal(layer.upload(qL, worldOpts(qL)), rows + 6, 'the roots drawn as 5 and 3 instances');
  assert.equal(layer.keyedStatics.pack.pieces, true);
  assert.equal(glow._keyTail, true, 'the glows never take the layers\' word');
  // Buffer 1 with no layer roots: the column is stale, a row is one instance.
  Atomics.store(header, PIXI_KEYED_HEADER.SINCE1, 0);
  Atomics.store(header, PIXI_KEYED_HEADER.LAYER_ROOTS1, 0);
  frame(s, 2);
  assert.equal(layer.upload(qL, worldOpts(qL)), rows, 'a stale pieces column is not read');
});

test('while its owner waits for an all-marked frame, a follower keeps its frame too, and draws the one asked for', async () => {
  const s = await setup();
  const { owner, layer, qE, qL, header, rng } = s;
  for (let i = 0; i < N; i++) writeRow(qE, i, (i | GPU_KEYED_CHANGED) >>> 0, rng);
  for (let i = 0; i < L; i++) writeRow(qL, i, ((N + i) | GPU_KEYED_CHANGED) >>> 0, rng);
  Atomics.store(header, PIXI_KEYED_HEADER.SINCE0, 0);
  frame(s, 1);
  assert.equal(owner.upload(qE, worldOpts(qE)), N);
  assert.equal(layer.upload(qL, worldOpts(qL)), L, 'frame 1 drawn keyed');
  // The owner misses frame 2 (its marks from frame 9, past what the statics hold): it keeps and asks (DRAWN 0).
  Atomics.store(header, PIXI_KEYED_HEADER.SINCE1, 9);
  frame(s, 2);
  owner.upload(qE, worldOpts(qE));
  assert.equal(owner._askedAllMarked, true, 'the owner asked for an all-marked frame');
  assert.equal(Atomics.load(header, PIXI_KEYED_HEADER.DRAWN), 0);
  // Frame 3 is in flight (marks from frame 1): the follower keeps its frame, sends nothing.
  for (let i = 0; i < 50; i++) qL.key[i] = (qL.key[i] & ~GPU_KEYED_CHANGED) >>> 0;
  qL.count = 50;
  Atomics.store(header, PIXI_KEYED_HEADER.SINCE0, 1);
  frame(s, 3);
  s.scatters.length = 0;
  assert.equal(layer.upload(qL, worldOpts(qL)), L, 'frame 1\'s instances stay');
  assert.equal(s.scatters.length, 0, 'nothing sent while the owner waits');
  // Frame 4, the one asked for (marks from 0): the owner draws, then the follower.
  qL.count = L;
  Atomics.store(header, PIXI_KEYED_HEADER.SINCE1, 0);
  frame(s, 4);
  assert.equal(owner.upload(qE, worldOpts(qE)), N);
  assert.equal(owner._askedAllMarked, false, 'answered');
  assert.equal(layer.upload(qL, worldOpts(qL)), L);
  assert.equal(Atomics.load(header, PIXI_KEYED_HEADER.DRAWN), 4, 'DRAWN moves on');
});

test('N-500: a frame whose entities queue is empty still moves DRAWN, so the layers\' marks count from it', async () => {
  const s = await setup();
  const { owner, layer, qE, qL, header, rng } = s;
  for (let i = 0; i < N; i++) writeRow(qE, i, (i | GPU_KEYED_CHANGED) >>> 0, rng);
  for (let i = 0; i < L; i++) writeRow(qL, i, ((N + i) | GPU_KEYED_CHANGED) >>> 0, rng);
  Atomics.store(header, PIXI_KEYED_HEADER.SINCE0, 0);
  frame(s, 1);
  assert.equal(owner.upload(qE, worldOpts(qE)), N);
  assert.equal(layer.upload(qL, worldOpts(qL)), L);
  assert.equal(Atomics.load(header, PIXI_KEYED_HEADER.DRAWN), 1);
  // Frames 2 to 4: no entity in the entities' queue, the layer drawn. Each frame's marks count from the frame before.
  qE.count = 0;
  for (let i = 0; i < L; i++) qL.key[i] = (qL.key[i] & ~GPU_KEYED_CHANGED) >>> 0;
  for (let f = 2; f <= 4; f++) {
    Atomics.store(header, PIXI_KEYED_HEADER.SINCE0 + ((f - 1) & 1), Atomics.load(header, PIXI_KEYED_HEADER.DRAWN));
    frame(s, f);
    assert.equal(owner.upload(qE, worldOpts(qE)), 0, `frame ${f}: no entity drawn`);
    assert.equal(Atomics.load(header, PIXI_KEYED_HEADER.DRAWN), f, `frame ${f}: DRAWN moves on with no entity`);
    assert.equal(layer.upload(qL, worldOpts(qL)), L, `frame ${f}: the layer drawn keyed`);
  }
  // An entity list with no rows (a frame of glow rows only) does the same.
  qE.count = N;
  Atomics.store(header, PIXI_KEYED_HEADER.SINCE1, 4);
  frame(s, 5);
  assert.equal(owner.upload(qE, worldOpts(qE, { indices: new Uint16Array(N), indexCount: 0 })), 0);
  assert.equal(Atomics.load(header, PIXI_KEYED_HEADER.DRAWN), 5);
  // Pre-render pack mode's empty frame (Pixi calls keyedEmptyFrame) too.
  Atomics.store(header, PIXI_KEYED_HEADER.SINCE0, 5);
  frame(s, 6);
  owner.keyedEmptyFrame();
  assert.equal(Atomics.load(header, PIXI_KEYED_HEADER.DRAWN), 6);
  // A follower's empty frame never takes the header.
  frame(s, 7);
  qL.count = 0;
  assert.equal(layer.upload(qL, worldOpts(qL)), 0);
  assert.equal(Atomics.load(header, PIXI_KEYED_HEADER.DRAWN), 6, 'a layer never stores DRAWN');
});

test('N-500: an empty frame leaves DRAWN alone while the owner waits for its all-marked frame, and answers the one asked for', async () => {
  const s = await setup();
  const { owner, qE, header, rng } = s;
  for (let i = 0; i < N; i++) writeRow(qE, i, (i | GPU_KEYED_CHANGED) >>> 0, rng);
  Atomics.store(header, PIXI_KEYED_HEADER.SINCE0, 0);
  frame(s, 1);
  owner.upload(qE, worldOpts(qE));
  // Frame 2 misses (marks from frame 9): the owner asks for an all-marked frame (DRAWN 0).
  Atomics.store(header, PIXI_KEYED_HEADER.SINCE1, 9);
  frame(s, 2);
  owner.upload(qE, worldOpts(qE));
  assert.equal(Atomics.load(header, PIXI_KEYED_HEADER.DRAWN), 0);
  // Frame 3, empty, still in flight (marks from frame 1): the ask stands.
  qE.count = 0;
  Atomics.store(header, PIXI_KEYED_HEADER.SINCE0, 1);
  frame(s, 3);
  assert.equal(owner.upload(qE, worldOpts(qE)), 0);
  assert.equal(Atomics.load(header, PIXI_KEYED_HEADER.DRAWN), 0, 'the ask stands');
  assert.equal(owner._askedAllMarked, true);
  // Frame 4, empty, the one asked for (marks from 0): answered.
  Atomics.store(header, PIXI_KEYED_HEADER.SINCE1, 0);
  frame(s, 4);
  assert.equal(owner.upload(qE, worldOpts(qE)), 0);
  assert.equal(owner._askedAllMarked, false, 'answered');
  assert.equal(Atomics.load(header, PIXI_KEYED_HEADER.DRAWN), 4);
});
