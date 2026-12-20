// DX-ONEPATH step 1 (docs/internal/ONE_PATH_REVIEW.md, "The plan"): keyed frames drawn by queue row send only what
// changed. A frame whose rows and slots are the frame before's keeps the instance stream the GPU holds (no copy, no
// upload once both ring slots hold it); the poses go up as the quads of rows that moved, scattered when they are few for
// the texture rows they span, else those rows whole from the poses the GPU holds (KEYED_SCATTER_COST); the statics the
// same way: scattered, or past the cost the texture rows the sent keys span rewritten densely from the held words. Checked
// on a real batch and the real kernel against stand-ins of the GPU that apply every upload, write, scatter and buffer
// update as the GPU would: after each frame, each drawn instance's row word and slot in the ring slot the geometry draws,
// its pose in the pose texture or buffer and its statics in the statics texture or buffer are the queue's, on WebGL and
// WebGPU, over still frames, sparse and dense moves, churn (with texture-only changes), a pan (rows enter and leave),
// a sprite hidden and shown, a frame kept between keyed ones (DX-ONEPATH step 2: a miss keeps the frame before), a view
// change and piece roots. A churn run against a twin that always scatters leaves the same statics for every key. The SAME
// chain over skipped queue frames, misses and declined packs.
import test from 'node:test';
import assert from 'node:assert/strict';

import { TextureSource } from '../../src/vendor/pixi.min.js';
import { BATCH_SPACE, INSTANCED_SPRITE_FLOATS, InstancedSpriteBatch } from '../../src/render/instancedSpriteBatch.js';
import { KEYED_SCATTER_COST } from '../../src/render/batch/keyedScatter.js';
import { GPU_INDEXED_STATIC_FLOATS, POSE_BLOCKS, gpuIndexedStaticRows } from '../../src/render/gpuQueueLayout.js';
import {
  GPU_KEYED_CHANGED, GPU_KEYED_KEY_WORD, GPU_KEYED_POSE_RECORD_WORDS, GPU_KEYED_ROW_WORDS,
  GPU_KEYED_TEX_ONLY, GPU_KEYED_TEX_WORDS, bindGpuPack, keyedExtraWords, keyedMarksBytes,
} from '../../src/render/gpuPackClient.js';
import { poseBlockFloats } from '../../src/render/spriteIndexed.js';
import { keyedPoseRecordCap } from '../../src/util/renderQueueMemory.js';
import { PIXI_KEYED_HEADER, PIXI_KEYED_POSE } from '../../src/util/wasmMemoryMap.js';
import { readEngineShader, spriteGlslShaders } from './engineShaderSources.mjs';

// GlProgram.from probes shader precision on a canvas; Node has none, and a context of null is enough.
globalThis.document ??= { createElement: () => ({ getContext: () => null }) };

const N = 9000;
const ENTITIES = 20000;
const KEY_ROWS = gpuIndexedStaticRows(ENTITIES + N);
const KEY_NONE = 0xffffffff;
const FLAGS = (GPU_KEYED_CHANGED | GPU_KEYED_TEX_ONLY) >>> 0;
const COLUMNS = ['x', 'y', 'rotC', 'rotS'];

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const F = new Float32Array(1);
const U = new Uint32Array(F.buffer);
const bits = (v) => {
  F[0] = v;
  return U[0];
};

/** N-536: the pose blocks a dense send writes while no row has a z (the lift block, zeros on the GPU, stays). */
const FLOOR_BLOCKS = POSE_BLOCKS - 1;

/** The world: each entity's pose and statics, and the marks the emit would write for its next row. */
function makeWorld(seed) {
  const rng = mulberry32(seed);
  const w = {
    rng,
    x: new Float32Array(ENTITIES), y: new Float32Array(ENTITIES), rotC: new Float32Array(ENTITIES),
    rotS: new Float32Array(ENTITIES), scale: new Float32Array(ENTITIES), tint: new Uint32Array(ENTITIES),
    texture: new Uint16Array(ENTITIES), mark: new Uint32Array(ENTITIES), z: new Float32Array(ENTITIES),
  };
  for (let e = 0; e < ENTITIES; e++) {
    w.x[e] = (rng() - 0.5) * 9000;
    w.y[e] = (rng() - 0.5) * 9000;
    const a = rng() * 6.283;
    w.rotC[e] = Math.cos(a);
    w.rotS[e] = Math.sin(a);
    w.scale[e] = 0.5 + rng();
    w.tint[e] = (rng() * 0xffffff) >>> 0;
    w.texture[e] = (rng() * 400) | 0;
    // A new sprite's first row is marked (as the emit marks it).
    w.mark[e] = GPU_KEYED_CHANGED;
  }
  return w;
}

async function setup(webgpu) {
  const memory = new WebAssembly.Memory({ initial: 512, maximum: 8192, shared: true });
  const buf = memory.buffer;
  let top = 64;
  const alloc = (Ctor, n) => {
    top = (top + 63) & ~63;
    const v = new Ctor(buf, top, n);
    top += n * Ctor.BYTES_PER_ELEMENT;
    return v;
  };
  const f32 = () => alloc(Float32Array, N);
  const q = {
    count: N, x: f32(), y: f32(), scaleX: f32(), scaleY: f32(), rotC: f32(), rotS: f32(), z: f32(), alpha: f32(),
    tint: alloc(Uint32Array, N), textureId: alloc(Uint32Array, N), anchorX: f32(), anchorY: f32(),
    repeatX: alloc(Uint16Array, N), repeatY: alloc(Uint16Array, N), tileMode: alloc(Uint8Array, N),
    tileMulX: f32(), tileMulY: f32(), tileOffsetU: alloc(Uint32Array, N), tileOffsetV: alloc(Uint32Array, N),
    shadowH: f32(), shadowOffX: f32(), shadowOffY: f32(), type: alloc(Uint8Array, N), key: alloc(Uint32Array, N),
    pieces: alloc(Uint8Array, N),
  };
  const rows = alloc(Float32Array, N * INSTANCED_SPRITE_FLOATS);
  const header = alloc(Uint32Array, 16);
  const block = poseBlockFloats(N);
  const keyed = {
    keyBase: ENTITIES,
    keyRows: KEY_ROWS,
    updatesByte: alloc(Uint32Array, N * GPU_KEYED_ROW_WORDS).byteOffset,
    heldByte: alloc(Uint32Array, KEY_ROWS * 12).byteOffset,
    // E-361: the held texture words apart, so a dense rewrite puts them back first.
    heldTexByte: alloc(Uint32Array, KEY_ROWS * 2).byteOffset,
    marksByte: alloc(Uint32Array, keyedMarksBytes(N) / 4).byteOffset,
    markRows: N,
    headerByte: header.byteOffset,
    shadowByte: -1,
    texUpdatesByte: alloc(Uint32Array, N * GPU_KEYED_TEX_WORDS).byteOffset,
    // DX-ONEPATH's regions (renderQueueMemory.js pixiKeyPoses, pixiKeyPoseRecords, pixiKeyExtra).
    posesByte: alloc(Float32Array, block * POSE_BLOCKS).byteOffset,
    posesBlock: block,
    poseRecordsByte: alloc(Uint32Array, keyedPoseRecordCap(N) * GPU_KEYED_POSE_RECORD_WORDS).byteOffset,
    poseRecordCap: keyedPoseRecordCap(N),
    extraByte: alloc(Uint32Array, keyedExtraWords(KEY_ROWS)).byteOffset,
  };
  const tableByte = (top = (top + 63) & ~63);
  top += 4 * 32 * 4;
  const indexByte = (top = (top + 63) & ~63);
  top += N * 4;
  const resultsByte = (top = (top + 63) & ~63);
  top += 16 + 16 * 8;
  if (top > buf.byteLength) throw new Error('the test memory is too small');
  const pack = await bindGpuPack(memory, { tableByte, tableSlots: 4, indexByte, indexCap: N, resultsByte });
  // The GPU: each texture or storage buffer's words (by its source), each ring buffer's words as its last update sent
  // them, and what went up this frame.
  const gpu = new Map();
  // E-684: `blocks`, the pose blocks a dense send went to (a bit a block).
  const sent = { rings: 0, poses: 0, poseScatters: 0, statics: 0, staticsScatters: 0, blocks: 0 };
  const applyUpdates = (data, updates, count, texUpdates, texCount) => {
    for (let u = 0; u < count; u++) {
      const at = u * GPU_KEYED_ROW_WORDS;
      data.set(updates.subarray(at, at + GPU_INDEXED_STATIC_FLOATS), updates[at + GPU_KEYED_KEY_WORD] * GPU_INDEXED_STATIC_FLOATS);
    }
    for (let u = 0; u < texCount; u++) {
      const at = u * GPU_KEYED_TEX_WORDS;
      data[texUpdates[at] * GPU_INDEXED_STATIC_FLOATS + 4] = texUpdates[at + 1];
      data[texUpdates[at] * GPU_INDEXED_STATIC_FLOATS + 6] = texUpdates[at + 2];
    }
  };
  const applyPoses = (data, records, count, blk) => {
    assert.ok(!(records.buffer instanceof SharedArrayBuffer), 'the scatter reads a private copy (E-123)');
    for (let r = 0; r < count; r++) {
      const at = r * GPU_KEYED_POSE_RECORD_WORDS;
      const quad = records[at];
      for (let b = 0; b < POSE_BLOCKS; b++) data.set(records.subarray(at + 4 + b * 4, at + 8 + b * 4), b * blk + quad * 4);
    }
  };
  let poseSource = null;
  const isPoses = (source) => source === poseSource;
  const statics = webgpu
    ? {
        maxStorageBytes: 1 << 30,
        scatter(source, updates, count, width, height, texUpdates, texCount) {
          applyUpdates(gpu.get(source), updates, count, texUpdates, texCount);
          sent.staticsScatters++;
        },
        writeBlocks() {
          throw new Error('the poses go up as they change, not by block');
        },
        writeRange(source, data, byteOffset, bytes) {
          assert.ok(!(data.buffer instanceof SharedArrayBuffer), 'a range goes up from a private copy');
          assert.equal(byteOffset % 4, 0);
          gpu.get(source).set(new Uint32Array(data.buffer, data.byteOffset + byteOffset, bytes / 4), byteOffset / 4);
          if (isPoses(source)) {
            sent.poses++;
            sent.blocks |= 1 << Math.floor(byteOffset / 4 / (gpu.get(source).length / POSE_BLOCKS));
          } else {
            sent.statics++;
          }
        },
        scatterPoses(source, records, count, blk) {
          applyPoses(gpu.get(source), records, count, blk);
          sent.poseScatters++;
        },
      }
    : {
        maxSize: 16384,
        make(bitsIn, width, height, label) {
          const source = new TextureSource({ width, height, label });
          gpu.set(source, Uint32Array.from(bitsIn.subarray(0, width * height * 4)));
          if (/poses/.test(label)) poseSource = source;
          return source;
        },
        upload(source, bitsIn, width, height, y0, count) {
          assert.ok(!(bitsIn.buffer instanceof SharedArrayBuffer), 'rows go up from a private copy');
          const from = y0 * width * 4;
          gpu.get(source).set(bitsIn.subarray(from, from + count * width * 4), from);
          if (isPoses(source)) {
            sent.poses++;
            sent.blocks |= 1 << Math.floor(y0 / (height / POSE_BLOCKS));
          } else {
            sent.statics++;
          }
        },
        scatter(source, updates, count, width, height, texUpdates, texCount) {
          applyUpdates(gpu.get(source), updates, count, texUpdates, texCount);
          sent.staticsScatters++;
        },
        scatterPoses(source, records, count, blk) {
          applyPoses(gpu.get(source), records, count, blk);
          sent.poseScatters++;
        },
      };
  const batch = new InstancedSpriteBatch({
    capacity: N, label: 'onepath', useWebGpu: webgpu, shaders: webgpu ? { sprite: readEngineShader('instancedSprite.wgsl') } : spriteGlslShaders(),
    gpuPack: pack, split: true, data: rows, statics, keyed,
  });
  assert.equal(batch.poses._diff.on, true, 'the poses go up as they change');
  assert.equal(batch.keyedStatics._dense, true, 'the statics may go up densely');
  if (webgpu) {
    poseSource = batch.poses.source;
    // The buffers as made: their CPU copies' words (zeros).
    gpu.set(batch.keyedStatics.source, Uint32Array.from(new Uint32Array(batch.keyedStatics._rows.buffer, batch.keyedStatics._rows.byteOffset, batch.keyedStatics._rows.length)));
    gpu.set(batch.poses.source, new Uint32Array(batch.poses._rows.length));
    batch.keyedStatics.source.update = () => assert.fail('a keyed batch never sends its statics buffer whole');
  }
  const ringCopies = new Map();
  for (const x of [...batch.ring.rows, ...batch.ring.slots]) {
    x.update = (bytes) => {
      ringCopies.set(x, Uint32Array.from(new Uint32Array(x.data.buffer, x.data.byteOffset, bytes / 4)));
      sent.rings++;
    };
  }
  for (const x of batch._gbufBuffers || []) x.update = () => {};
  return { q, header, batch, gpu, ringCopies, sent, frame: 0, list: new Uint32Array(0) };
}

/**
 * The queue as the emit writes it for `view` (entity ids, in the queue's order) and `particles` keyless rows (type 1,
 * their statics from `seed`): each entity's row its pose and statics, its key marked as the world says; the marks taken.
 */
function writeQueue(s, w, view, particles = 0, seed = 7) {
  const { q } = s;
  let i = 0;
  for (const e of view) {
    q.x[i] = w.x[e];
    q.y[i] = w.y[e];
    q.rotC[i] = w.rotC[e];
    q.rotS[i] = w.rotS[e];
    q.z[i] = w.z[e];
    q.scaleX[i] = q.scaleY[i] = w.scale[e];
    q.alpha[i] = 1;
    q.tint[i] = w.tint[e];
    q.textureId[i] = w.texture[e];
    q.anchorX[i] = q.anchorY[i] = 0.5;
    q.tileMulX[i] = q.tileMulY[i] = 0;
    q.tileOffsetU[i] = q.tileOffsetV[i] = 0;
    q.type[i] = 0;
    q.pieces[i] = 0;
    q.key[i] = (e | w.mark[e]) >>> 0;
    i++;
  }
  const rng = mulberry32(seed);
  for (let p = 0; p < particles; p++, i++) {
    q.x[i] = rng() * 100;
    q.y[i] = rng() * 100;
    q.rotC[i] = 1;
    q.rotS[i] = 0;
    q.scaleX[i] = q.scaleY[i] = 0.25;
    q.alpha[i] = 1;
    q.tint[i] = (rng() * 0xffffff) >>> 0;
    q.textureId[i] = 3;
    q.anchorX[i] = q.anchorY[i] = 0.5;
    q.tileMulX[i] = q.tileMulY[i] = 0;
    q.tileOffsetU[i] = q.tileOffsetV[i] = 0;
    q.type[i] = 1;
    q.pieces[i] = 0;
    q.key[i] = KEY_NONE;
  }
  q.count = i;
}

/** Takes the marks the emit wrote (the next frame's rows carry none unless something changes again). */
function takeMarks(w, view) {
  for (const e of view) w.mark[e] = 0;
}

/** Uploads the queue's rows in `list` (the painter's order) as frame s.frame + 1; returns what went up. */
function draw(s, list, dense = false) {
  s.frame++;
  for (const k of Object.keys(s.sent)) s.sent[k] = 0;
  s.batch.keyedFrame = s.frame;
  s.batch.keyedBuffer = (s.frame - 1) & 1;
  s.list = list;
  // `dense`: the queue's rows in order with no list (Pixi's entity pack without a painter: the indices null).
  const n = s.batch.upload(s.q, {
    space: BATCH_SPACE.WORLD, type: s.q.type, indices: dense ? null : list, indexCount: dense ? 0 : list.length,
    depthDenom: N, includeType: -1, excludeType0: -1, excludeType1: -1,
  });
  return { n, ...s.sent };
}

const identity = (n) => Uint32Array.from({ length: n }, (_, i) => i);

/**
 * The pose diff's state is what the GPU holds, every float of every block: the held poses, but (E-689) below a block's
 * _stale the CPU copy, which a moving block taken goes into straight from the queue.
 */
function checkHeld(s, label) {
  const poses = s.batch.poses;
  const gpu = s.gpu.get(poses.source);
  const held = new Uint32Array(poses._held.buffer, poses._held.byteOffset, poses._held.length);
  const copy = poses._rowsU32;
  const block = poses.block;
  for (let b = 0; b < POSE_BLOCKS; b++) {
    const stale = b < POSE_BLOCKS - 1 ? poses._stale[b] : 0;
    for (let i = 0; i < block; i++) {
      const at = b * block + i;
      const mine = i < stale ? copy[at] : held[at];
      if (mine !== gpu[at]) assert.fail(`${label}: block ${b} float ${i} (${i < stale ? 'the copy' : 'held'}) is not the GPU's`);
    }
  }
}

/** E-687, E-688: the keyed header's POSE word pre-render writes for the queue as it stands (rows [0, count)). */
function poseWordOf(q) {
  let flat = true;
  let upright = true;
  for (let i = 0; i < q.count; i++) {
    if (bits(q.z[i]) !== 0) flat = false;
    if (bits(q.rotC[i]) !== 0x3f800000 || bits(q.rotS[i]) !== 0) upright = false;
  }
  return (flat ? PIXI_KEYED_POSE.FLAT : 0) | (upright ? PIXI_KEYED_POSE.UPRIGHT : 0);
}

/** The statics words of queue row i, as the keyed pack builds them (gpuPack.c keyed_send: no record, no G-buffer word). */
function staticsOf(q, i) {
  const a8 = Math.trunc(Math.min(1, Math.max(0, q.alpha[i])) * 255 + 0.5) & 255;
  return [
    bits(q.scaleX[i]), bits(q.scaleY[i]), bits(q.anchorX[i]), bits(q.anchorY[i]),
    0, ((a8 << 24) | (q.tint[i] & 0xffffff)) >>> 0, bits(q.textureId[i]), bits(q.tileMulX[i]),
    bits(q.tileMulY[i]), bits(q.tileOffsetU[i] / 65536), bits(q.tileOffsetV[i] / 65536), 0,
  ];
}

/**
 * What the GPU draws this frame is the queue's: each drawn instance's row word and slot in the ring slot the geometry
 * draws from (as its last update sent it), its row's pose in the poses and its key's statics in the statics.
 */
function checkDrawn(s, label) {
  const { batch, q, list } = s;
  const n = list.length;
  assert.equal(batch.mesh.shader, batch._rowShader, `${label}: drawn keyed by queue row`);
  assert.equal(batch.mesh.geometry.instanceCount, n, `${label}: instances`);
  const ring = batch.ring.last;
  assert.equal(batch.mesh.geometry, batch.ring.rowGeometries[ring], `${label}: the ring slot drawn`);
  const rowWords = s.ringCopies.get(batch.ring.rows[ring]);
  const slotWords = s.ringCopies.get(batch.ring.slots[ring]);
  assert.ok(rowWords && rowWords.length >= n && slotWords && slotWords.length >= n, `${label}: the ring slot holds the stream`);
  const poses = s.gpu.get(batch.poses.source);
  const statics = s.gpu.get(batch.keyedStatics.source);
  const block = batch.poses.block;
  const cols = COLUMNS.map((c) => q[c]);
  for (let k = 0; k < n; k++) {
    const i = list[k];
    if (rowWords[k] !== i) assert.fail(`${label}: instance ${k} row word ${rowWords[k]}, not ${i}`);
    const raw = (q.key[i] & ~FLAGS) >>> 0;
    const slot = raw < ENTITIES ? raw : ENTITIES + k;
    if (slotWords[k] !== bits(slot)) assert.fail(`${label}: instance ${k} slot`);
    for (let c = 0; c < 4; c++) {
      if (poses[c * block + i] !== bits(cols[c][i])) assert.fail(`${label}: row ${i} ${COLUMNS[c]} on the GPU is not the queue's`);
    }
    if (poses[4 * block + i] !== bits(Math.fround(q.z[i] * batch.poses.lift))) assert.fail(`${label}: row ${i}'s lift on the GPU`);
    const want = staticsOf(q, i);
    for (let wd = 0; wd < 12; wd++) {
      if (statics[slot * 12 + wd] !== want[wd]) assert.fail(`${label}: instance ${k} (row ${i}, key ${slot}) statics word ${wd}`);
    }
  }
}

for (const webgpu of [false, true]) {
  const backend = webgpu ? 'WebGPU' : 'WebGL';

  test(`still frames send nothing once both ring slots hold the stream (${backend})`, async () => {
    const s = await setup(webgpu);
    const w = makeWorld(11);
    const view = Array.from({ length: 8000 }, (_, i) => i * 2);
    const list = identity(8000 + 500);
    writeQueue(s, w, view, 500);
    takeMarks(w, view);
    let got = draw(s, list);
    assert.equal(got.n, list.length);
    checkDrawn(s, 'frame 1');
    assert.ok(got.poses > 0 && got.statics > 0, 'the first frame sends the poses and the statics (densely: every key sent)');
    for (let f = 2; f <= 6; f++) {
      writeQueue(s, w, view, 500);
      got = draw(s, list);
      checkDrawn(s, `frame ${f}`);
      // Frame 2 fills the other ring slot; from frame 3 nothing at all goes up.
      const want = f === 2 ? 2 : 0;
      assert.deepEqual([got.rings, got.poses, got.poseScatters, got.statics, got.staticsScatters], [want, 0, 0, 0, 0],
        `frame ${f}: what went up`);
    }
    assert.equal(s.batch.keyedCounts.streamKept, 5);
    assert.equal(s.batch.keyedCounts.posesKept, 5);
    // A miss between still keyed ones (DX-ONEPATH step 2): the frame before stays and nothing goes up; the GPU still holds
    // the stream, the poses and the statics, so the keyed frames after it send nothing either.
    Atomics.store(s.header, PIXI_KEYED_HEADER.SINCE0 + (s.frame & 1), 0xffffff);
    writeQueue(s, w, view, 500);
    got = draw(s, list);
    assert.equal(got.n, list.length, 'the frame before\'s instances');
    assert.equal(s.batch.pieceFrameRows, -1, 'kept');
    assert.deepEqual([got.rings, got.poses, got.poseScatters, got.statics, got.staticsScatters], [0, 0, 0, 0, 0], 'nothing up');
    assert.equal(s.header[PIXI_KEYED_HEADER.DRAWN], 0, 'every row asked for');
    Atomics.store(s.header, PIXI_KEYED_HEADER.SINCE0 + ((s.frame - 1) & 1), 0);
    for (let f = 0; f < 3; f++) {
      writeQueue(s, w, view, 500);
      got = draw(s, list);
      checkDrawn(s, `still after the frame kept, ${f}`);
      assert.deepEqual([got.rings, got.poses, got.poseScatters, got.statics, got.staticsScatters], [0, 0, 0, 0, 0]);
    }
    assert.equal(s.header[PIXI_KEYED_HEADER.DRAWN], s.frame, 'DRAWN moves on');
  });

  test(`moves: a few quads scattered, many sent as the texture rows they span; a stream kept all along (${backend})`, async () => {
    const s = await setup(webgpu);
    const w = makeWorld(12);
    const view = Array.from({ length: N }, (_, i) => i);
    const list = identity(N);
    writeQueue(s, w, view);
    takeMarks(w, view);
    draw(s, list);
    checkDrawn(s, 'frame 1');
    // A handful move: fewer than a KEYED_SCATTER_COST-th of the quads they span.
    for (const e of [3, 700, 4000, 8990]) w.x[e] += 2;
    writeQueue(s, w, view);
    let got = draw(s, list);
    checkDrawn(s, 'sparse');
    assert.deepEqual([got.poseScatters, got.poses], [1, 0], 'the four quads scattered');
    // A run of rows moves: dense, the texture rows of the run alone (one of the blocks' three, each block).
    for (let e = 4200; e < 6000; e++) w.y[e] -= 1;
    writeQueue(s, w, view);
    got = draw(s, list);
    checkDrawn(s, 'a run');
    assert.deepEqual([got.poseScatters, got.poses, got.blocks], [0, 1, 0b10], 'one upload, of the y block (E-684; no lifts: N-536)');
    // Half of them, everywhere.
    for (let e = 0; e < N; e += 2) w.rotS[e] = -w.rotS[e];
    writeQueue(s, w, view);
    got = draw(s, list);
    checkDrawn(s, 'half');
    assert.deepEqual([got.poseScatters, got.poses, got.blocks], [0, 1, 0b1000], 'the rotS block');
    assert.ok(s.batch.keyedCounts.streamKept >= 3, 'the rows and slots never moved');
    assert.deepEqual([s.batch.keyedCounts.posesScattered, s.batch.keyedCounts.posesDense], [1, 3]);
  });

  test(`E-684: sprites that move and never turn send x and y a block at a time, rotC and rotS compared and never sent (${backend})`, async () => {
    const s = await setup(webgpu);
    const w = makeWorld(21);
    const view = Array.from({ length: N }, (_, i) => i);
    const list = identity(N);
    const frame = (label, dx, dy, rows = view) => {
      for (const e of rows) {
        w.x[e] += dx;
        w.y[e] += dy;
      }
      writeQueue(s, w, rows);
      takeMarks(w, rows);
      const got = draw(s, rows === view ? list : identity(rows.length));
      checkDrawn(s, label);
      checkHeld(s, label);
      return got;
    };
    frame('frame 1', 0, 0);
    // Every sprite moves: the four compared at once find x and y changed in every quad; those two move from then on.
    let got = frame('all move', 1, 0.5);
    assert.deepEqual([got.poseScatters, got.blocks, s.batch.poses._moving], [0, 0b11, 0b11]);
    for (let f = 0; f < 4; f++) {
      got = frame(`moving ${f}`, 0.25, -0.5);
      assert.deepEqual([got.poses, got.blocks, s.batch.poses._moving], [2, 0b11, 0b11], `moving ${f}: x and y alone`);
    }
    // Frame 1 found every quad changed against the empty held poses, so 'all move' went a block at a time too.
    assert.equal(s.batch.keyedCounts.posesBlocks, 5);
    // One turns while they move: its rotC and rotS go up too (compared: the texture rows its quad spans), x and y taken.
    w.rotC[77] = 0;
    w.rotS[77] = 1;
    got = frame('one turns', 0.25, 0.25);
    assert.deepEqual([got.blocks, s.batch.poses._moving], [0b1111, 0b11]);
    // x stops: the sample sees it, and x is compared (and not sent) from that frame on; y still moves.
    got = frame('x stops', 0, 1);
    assert.deepEqual([got.blocks, s.batch.poses._moving], [0b10, 0b10]);
    got = frame('x still', 0, 1);
    assert.deepEqual([got.poses, got.blocks], [1, 0b10]);
    // Fewer rows, then all of them again, while y moves (the rows past the count keep what the GPU holds).
    const fewer = view.slice(0, 5000);
    frame('fewer rows', 0, 1, fewer);
    frame('fewer rows again', 0, -1, fewer);
    got = frame('all rows again', 0, 1);
    assert.equal(s.batch.poses._moving, 0b10);
    // A row leaves the floor while y moves: the five compared at once with the lifts, then back on the floor.
    w.z[10] = 12;
    got = frame('a lift', 0, 1);
    assert.equal(s.batch.poses._moving, 0, 'a frame with a lift compares the five at once');
    w.z[10] = 0;
    frame('the lift lands', 0, 1);
    frame('on the floor again', 0, 1);
    // Every one stops: nothing goes up, and the four are compared at once again.
    got = frame('all stop', 0, 0);
    assert.deepEqual([got.poses, got.poseScatters, s.batch.poses._moving], [0, 0, 0]);
    got = frame('still', 0, 0);
    assert.deepEqual([got.poses, got.poseScatters], [0, 0]);
    // A pan (rows shift) while they move: taken a block at a time from the frame after the four found most changed.
    const shifted = view.slice(400).concat(view.slice(0, 400));
    for (let f = 0; f < 4; f++) {
      const rows = f % 2 === 0 ? shifted : view;
      got = frame(`pan ${f}`, 1, 1, rows);
    }
    assert.ok(s.batch.poses._moving !== 0, 'the pan\'s blocks move');
  });

  // E-689: a moving block is taken from the queue straight into the CPU copy, its held block left behind; whatever reads
  // the held poses next must find what the GPU holds: here poses that go back to where the held block was left, compared
  // four (five) at once, then a block compared alone with its end rows there.
  test(`E-689: a block taken into the copy leaves its held poses behind, brought up before a compare (${backend})`, async () => {
    const s = await setup(webgpu);
    const w = makeWorld(31);
    w.rotC.fill(1);
    w.rotS.fill(0);
    const view = Array.from({ length: N }, (_, i) => i);
    const list = identity(N);
    const frame = (label) => {
      writeQueue(s, w, view);
      takeMarks(w, view);
      const got = draw(s, list);
      checkDrawn(s, label);
      checkHeld(s, label);
      return got;
    };
    const move = (dx, dy) => {
      for (const e of view) {
        w.x[e] += dx;
        w.y[e] -= dy;
      }
    };
    const stale = () => [...s.batch.poses._stale];
    frame('frame 1');
    move(0.5, 0.25);
    frame('all move');
    // The held poses as the four at once left them.
    const x1 = w.x.slice();
    const y1 = w.y.slice();
    for (let f = 0; f < 3; f++) {
      move(0.5, 0.25);
      frame(`taken ${f}`);
    }
    assert.deepEqual(stale(), [N, N, 0, 0], 'x and y lag in the held poses');
    w.x.set(x1);
    w.y.set(y1);
    w.z[5] = 3;
    frame('back where the held poses were, one row lifted');
    assert.deepEqual(stale(), [0, 0, 0, 0], 'brought up for the five at once');
    w.z[5] = 0;
    frame('landed');
    move(0.5, 0.25);
    frame('moving again');
    const xHeld = w.x.slice();
    for (let f = 0; f < 3; f++) {
      move(0.5, 0.25);
      frame(`taken again ${f}`);
    }
    assert.equal(stale()[0], N);
    // x stops (y moves on), its first and last rows back where the held block was left: x compared alone.
    move(0, 0.25);
    for (const e of [0, 1, 2, 3, N - 4, N - 3, N - 2, N - 1]) w.x[e] = xHeld[e];
    const got = frame('x stops, its end rows back');
    assert.equal(s.batch.poses._moving, 0b10, 'y moves, x compared');
    assert.deepEqual(stale(), [0, N, 0, 0], 'x brought up for its compare');
    assert.ok(got.poses >= 2, 'x and y up');
    // Fewer rows taken, then all again: the rows past the fewer keep what the GPU holds.
    const fewer = view.slice(0, 5001);
    for (let f = 0; f < 3; f++) {
      for (const e of fewer) w.y[e] -= 1;
      writeQueue(s, w, fewer);
      takeMarks(w, fewer);
      draw(s, identity(fewer.length));
      checkDrawn(s, `fewer ${f}`);
      checkHeld(s, `fewer ${f}`);
    }
    move(0, 0.25);
    frame('all again');
    move(0, 0);
    frame('all stop');
    frame('still');
    assert.deepEqual(stale(), [0, 0, 0, 0], 'every held block brought up');
  });

  test(`churn: past the cost the statics go up densely, and every key holds what a scatter leaves (${backend})`, async () => {
    const dense = await setup(webgpu);
    const twin = await setup(webgpu);
    // The twin always scatters.
    twin.batch.keyedStatics._dense = false;
    // An atlas without a texture that casts columns (as the bunny's): nothing reads the statics' CPU copy, so the pack may
    // stop listing records once a frame must go dense.
    for (const t of [dense, twin]) t.batch.setColumnTextures(new Uint8Array(512), 0);
    const worlds = [makeWorld(13), makeWorld(13)];
    const view = Array.from({ length: 6000 }, (_, i) => 3000 + i);
    const list = identity(6000 + 300);
    for (let f = 1; f <= 8; f++) {
      for (let t = 0; t < 2; t++) {
        const w = worlds[t];
        if (f > 1) {
          // Half the sprites (the last 3 000 of the view: a run of keys) flip their tint; a few elsewhere change their
          // texture alone (an animation's frame: texture updates), and a few others something else.
          for (let e = 6000; e < 9000; e++) {
            w.tint[e] = w.tint[e] === 0xffffff ? 0xeeddcc : 0xffffff;
            w.mark[e] = GPU_KEYED_CHANGED;
          }
          for (let e = 3000 + f; e < 6000; e += 97) {
            w.texture[e] = (w.texture[e] + 1) % 400;
            w.mark[e] = FLAGS;
          }
          for (let e = 3500 + f; e < 6000; e += 301) {
            w.scale[e] += 0.25;
            w.mark[e] = GPU_KEYED_CHANGED;
          }
        }
        const s = t === 0 ? dense : twin;
        writeQueue(s, w, view, 300, 7 + (f & 1));
        takeMarks(w, view);
        draw(s, list);
        checkDrawn(s, `${t === 0 ? 'dense' : 'scatter'} frame ${f}`);
      }
      assert.deepEqual(dense.gpu.get(dense.batch.keyedStatics.source), twin.gpu.get(twin.batch.keyedStatics.source),
        `frame ${f}: the same statics for every key`);
    }
    assert.ok(dense.batch.keyedCounts.staticsDense >= 7, `dense frames (${JSON.stringify(dense.batch.keyedCounts)})`);
    // After the first dense frame the pack lists no more records than the next would need: the rest went into the held
    // words alone (and the statics still equal the twin's, above).
    assert.ok(dense.batch.keyedStatics.pack.over > 0 || dense.batch.keyedStatics.recordHint < 4294967295, 'the records stop past the hint');
    assert.equal(twin.batch.keyedCounts.staticsDense, 0);
    // A frame of two changes far apart: on WebGL each record is cheaper than the texture rows they span (scattered); on
    // WebGPU too, against the keys between them. One change: on WebGL a record against a texture row (scattered); on
    // WebGPU one key's 48 bytes written (dense).
    const w = worlds[0];
    for (const [changes, label] of [[[3100, 8900], 'two far apart'], [[3100], 'one']]) {
      for (const e of changes) {
        w.tint[e] ^= 1;
        w.mark[e] = GPU_KEYED_CHANGED;
      }
      writeQueue(dense, w, view, 300, 7);
      takeMarks(w, view);
      const before = { ...dense.batch.keyedCounts };
      const got = draw(dense, list);
      checkDrawn(dense, label);
      const scatter = changes.length > 1 || !webgpu;
      assert.equal(dense.batch.keyedCounts.staticsScattered - before.staticsScattered, scatter ? 1 : 0, `${label}: scattered`);
      assert.equal(dense.batch.keyedCounts.staticsDense - before.staticsDense, scatter ? 0 : 1, `${label}: dense`);
      assert.equal(got.statics, scatter ? 0 : 1);
    }
    assert.ok(1 * KEYED_SCATTER_COST < 1024, 'one record is cheaper than a texture row');
    // Fifty changes spread over the view, the records stopped at ten (as a hint left from a dense frame would): the frame
    // goes dense, the forty sent into the held words alone with the rest.
    for (let e = 3000; e < 9000; e += 120) {
      w.tint[e] ^= 1;
      w.mark[e] = GPU_KEYED_CHANGED;
    }
    writeQueue(dense, w, view, 300, 7);
    takeMarks(w, view);
    dense.batch.keyedStatics.recordHint = 10;
    const before = dense.batch.keyedCounts.staticsDense;
    draw(dense, list);
    checkDrawn(dense, 'past the records');
    assert.deepEqual([dense.batch.keyedStatics.pack.updates, dense.batch.keyedStatics.pack.over], [10, 40]);
    assert.equal(dense.batch.keyedCounts.staticsDense, before + 1, 'dense');
  });

  test(`a pan, a sprite hidden and shown, a view change and a frame kept between keyed ones (${backend})`, async () => {
    const s = await setup(webgpu);
    const w = makeWorld(14);
    const viewAt = (from, n, hidden = -1) => {
      const v = [];
      for (let e = from; e < from + n; e++) if (e !== hidden) v.push(e);
      return v;
    };
    const showFrom = (view) => {
      // Rows entering the view are marked (N-238); the rest carry the marks the world left.
      for (const e of view) if (!s.seen.has(e)) w.mark[e] |= GPU_KEYED_CHANGED;
      s.seen = new Set(view);
    };
    s.seen = new Set();
    let from = 1000;
    for (let f = 1; f <= 12; f++) {
      // The camera pans: 37 rows leave at one end and enter at the other; a quarter of the sprites move.
      from += 37;
      const hidden = f >= 4 && f <= 6 ? from + 500 : -1;
      const view = viewAt(from, 7000, hidden);
      for (let e = from; e < from + 7000; e += 4) w.x[e] += 0.5;
      showFrom(view);
      writeQueue(s, w, view, 200, 7);
      // Frame 8 is kept (the keyed header says its marks count from a frame past the one the statics hold).
      Atomics.store(s.header, PIXI_KEYED_HEADER.SINCE0 + ((f - 1) & 1), f === 8 ? 0xffffff : 0);
      const list = identity(view.length + 200);
      const before = s.batch.mesh.geometry;
      const got = draw(s, list);
      assert.equal(got.n, list.length, `frame ${f}: every row drawn`);
      if (f === 8) {
        // E-312: the emit keeps marking what changed after the last frame drawn keyed: the marks stay for frame 9.
        assert.equal(s.batch.mesh.geometry, before, 'frame 8: the frame before stays');
        assert.equal(s.batch.pieceFrameRows, -1, 'frame 8: kept');
        assert.deepEqual([got.rings, got.poses, got.poseScatters, got.statics, got.staticsScatters], [0, 0, 0, 0, 0]);
        continue;
      }
      takeMarks(w, view);
      checkDrawn(s, `pan frame ${f}${hidden >= 0 ? ' (one hidden)' : ''}`);
    }
    // E-684: whole (keyed_pose_take) or a block at a time (the blocks a pan changes move: pose_block_take).
    assert.ok(s.batch.keyedCounts.posesTaken + s.batch.keyedCounts.posesBlocks > 0,
      `a pan's shifted rows taken, not compared (${JSON.stringify(s.batch.keyedCounts)})`);
    // A view change (a resize): another part of the world, then back.
    for (const at of [12000, from]) {
      const view = viewAt(at, 5000);
      showFrom(view);
      writeQueue(s, w, view, 0);
      draw(s, identity(view.length));
      takeMarks(w, view);
      checkDrawn(s, `the view at ${at}`);
    }
  });

  test(`piece roots: their instances' row words, and a still frame of them sends nothing (${backend})`, async () => {
    const s = await setup(webgpu);
    const w = makeWorld(15);
    const view = Array.from({ length: 2000 }, (_, i) => i * 3);
    const list = identity(2000);
    let roots = 0;
    const write = () => {
      writeQueue(s, w, view);
      roots = 0;
      for (let i = 0; i < 2000; i += 50) {
        s.q.pieces[i] = 4;
        roots += 4;
      }
    };
    for (let f = 1; f <= 4; f++) {
      write();
      takeMarks(w, view);
      Atomics.store(s.header, PIXI_KEYED_HEADER.ROOTS0 + (f & 1 ? 0 : 1), roots);
      const got = draw(s, list);
      assert.equal(got.n, 2000 + 40 * 3, `frame ${f}: a root's four layers`);
      const ring = s.batch.ring.last;
      const words = s.ringCopies.get(s.batch.ring.rows[ring]);
      assert.deepEqual(Array.from(words.subarray(0, 6)), [0, 1 << 24, 2 << 24, 3 << 24, 1, 2], `frame ${f}: the row words`);
      if (f >= 3) assert.deepEqual([got.rings, got.poses, got.poseScatters, got.statics, got.staticsScatters], [0, 0, 0, 0, 0]);
    }
  });
}

for (const webgpu of [false, true]) {
  const backend = webgpu ? 'WebGPU' : 'WebGL';

  test(`a lone mover's quad is scattered, not a texture row of each block; clustered movers with it too (${backend})`, async () => {
    const s = await setup(webgpu);
    const w = makeWorld(17);
    const view = Array.from({ length: N }, (_, i) => i);
    const list = identity(N);
    writeQueue(s, w, view);
    takeMarks(w, view);
    draw(s, list, true);
    checkDrawn(s, 'frame 1');
    // One walker.
    w.x[8000] += 1;
    writeQueue(s, w, view);
    let got = draw(s, list, true);
    checkDrawn(s, 'one walker');
    // WebGL: one record against a texture row of 1024 quads; WebGPU: one quad's 16 bytes of the x block written (E-684: the
    // block that changed alone), no dispatch.
    assert.deepEqual([got.poseScatters, got.poses], webgpu ? [0, 1] : [1, 0]);
    // A cluster of 400 rows (100 quads) and the walker again: few for the texture rows (or quads) they span.
    for (let e = 0; e < 400; e++) w.y[e] += 1;
    w.x[8000] += 1;
    writeQueue(s, w, view);
    got = draw(s, list, true);
    checkDrawn(s, 'a cluster and a walker');
    assert.deepEqual([got.poseScatters, got.poses], [1, 0]);
  });

  test(`a frame pre-render says holds what the frame two before held is kept whole while the GPU holds that one; every other kind of frame breaks the chain (${backend})`, async () => {
    const s = await setup(webgpu);
    const w = makeWorld(18);
    const pack = s.batch._gpuPack;
    const real = pack.spritesKeyedRows;
    let packs = 0;
    pack.spritesKeyedRows = (...a) => {
      packs++;
      return real(...a);
    };
    const view = Array.from({ length: 3000 }, (_, i) => i * 5);
    const rows = view.length;
    const rng = mulberry32(1818);
    // What each queue frame held (the words Pixi's keyed pack reads), so SAME is set as pre-render's compares set it.
    const held = [];
    const snapshot = () => {
      const cols = [s.q.x, s.q.y, s.q.rotC, s.q.rotS, s.q.key, s.q.pieces, s.q.tint, s.q.scaleX];
      return cols.map((c) => Buffer.from(c.buffer, c.byteOffset, s.q.count * c.BYTES_PER_ELEMENT).toString('base64')).join('|');
    };
    let kept = 0;
    let broke = 0;
    let lastKind = '';
    // A blink: a sprite steps aside for one frame and back the next, so that frame holds what the frame two before held
    // while the GPU holds the step: it must be packed (the chain says the GPU holds the step's frame alone).
    let blinked = -1;
    let blinks = 0;
    for (let f = 1; f <= 160; f++) {
      const r = rng();
      let kind = f <= 4 ? 'still' : r < 0.5 ? 'still' : r < 0.58 ? 'move' : r < 0.66 ? 'tint' : r < 0.74 ? 'miss'
        : r < 0.82 ? 'list' : r < 0.9 ? 'blink' : 'roots';
      if (blinked >= 0) {
        w.x[blinked] -= 1;
        blinked = -1;
        kind = 'back';
        blinks++;
      } else if (kind === 'blink') {
        blinked = view[(rng() * rows) | 0];
        w.x[blinked] += 1;
      }
      if (kind === 'move') w.x[view[(rng() * rows) | 0]] += 1;
      if (kind === 'tint') {
        const e = view[(rng() * rows) | 0];
        w.tint[e] ^= 1;
        w.mark[e] = GPU_KEYED_CHANGED;
      }
      writeQueue(s, w, view);
      if (kind === 'roots') s.q.pieces[0] = 2;
      held[f] = snapshot();
      const buf = (f - 1) & 1;
      Atomics.store(s.header, PIXI_KEYED_HEADER.SAME0 + buf, f > 2 && held[f - 2] === held[f] ? f - 2 : 0);
      Atomics.store(s.header, PIXI_KEYED_HEADER.SINCE0 + buf, kind === 'miss' ? 0xffffff : 0);
      Atomics.store(s.header, PIXI_KEYED_HEADER.ROOTS0 + buf, kind === 'roots' ? 2 : 0);
      const before = { packs, kept: s.batch.keyedCounts.framesKept };
      const got = draw(s, identity(rows), kind !== 'list');
      if (kind === 'miss') {
        // DX-ONEPATH step 2: the frame before stays, no pack; E-312: the marks stay until a keyed frame takes them.
        assert.equal(s.batch.pieceFrameRows, -1, `frame ${f}: kept`);
        assert.equal(packs, before.packs, `frame ${f}: no pack`);
        assert.deepEqual([got.poses, got.poseScatters, got.statics, got.staticsScatters], [0, 0, 0, 0], `frame ${f}: nothing up`);
        lastKind = kind;
        continue;
      }
      takeMarks(w, view);
      if (kind === 'roots') {
        assert.equal(got.n, rows + 1, `frame ${f}: a root's two layers`);
      } else {
        checkDrawn(s, `frame ${f} (${kind})`);
      }
      const wasKept = s.batch.keyedCounts.framesKept > before.kept;
      if (wasKept) {
        kept++;
        assert.equal(packs, before.packs, `frame ${f}: kept, no pack`);
        assert.deepEqual([got.poses, got.poseScatters, got.statics, got.staticsScatters], [0, 0, 0, 0], `frame ${f}: nothing up`);
        assert.ok(kind === 'still', `frame ${f}: only a still frame is kept (${kind})`);
        assert.ok(lastKind !== 'miss' && lastKind !== 'roots', `frame ${f}: not right after a frame that breaks the chain`);
      } else if (kind === 'still' && held[f - 2] === held[f]) {
        broke++;
      }
      lastKind = kind;
    }
    assert.ok(kept > 20, `frames kept (${kept}, ${JSON.stringify(s.batch.keyedCounts)})`);
    assert.ok(broke > 3, `flagged frames packed again after a break (${broke})`);
    assert.ok(blinks > 3, `blinks (${blinks})`);
    pack.spritesKeyedRows = real;
  });
}

// The gaps step1a round 2's review named (docs/internal/ONE_PATH_REVIEW.md, "Step1a round 2's fresh review"): the SAME
// chain over a queue frame Pixi skips, and over a miss or a declined pack (DX-ONEPATH step 2: kept from before) before a
// frame SAME names. A frame is kept whole only when SAME names a frame the GPU's state is known to hold.
for (const webgpu of [false, true]) {
  const backend = webgpu ? 'WebGPU' : 'WebGL';

  /** Still queue frames of `view`, each drawn as frame `f` with SAME naming `same` (0: none) and `kind` a drawn frame, a
   * miss (its marks from past the statics) or a declined pack (no key column): whether it was packed, kept whole by
   * SAME, or kept from before (held). */
  const sameRig = async (seed) => {
    const s = await setup(webgpu);
    const w = makeWorld(seed);
    const view = Array.from({ length: 2000 }, (_, i) => i * 7);
    const pack = s.batch._gpuPack;
    const real = pack.spritesKeyedRows;
    let packs = 0;
    pack.spritesKeyedRows = (...a) => {
      packs++;
      return real(...a);
    };
    const warn = console.warn;
    const said = [];
    const frameAs = (f, same, kind = 'drawn') => {
      s.frame = f - 1;
      writeQueue(s, w, view);
      const buf = (f - 1) & 1;
      Atomics.store(s.header, PIXI_KEYED_HEADER.SAME0 + buf, same);
      Atomics.store(s.header, PIXI_KEYED_HEADER.SINCE0 + buf, kind === 'miss' ? 0xffffff : 0);
      const key = s.q.key;
      if (kind === 'decline') s.q.key = null;
      const before = { packs, kept: s.batch.keyedCounts.framesKept, held: s.batch.keyedCounts.framesHeld };
      console.warn = (m) => said.push(String(m));
      try {
        draw(s, identity(view.length), true);
      } finally {
        console.warn = warn;
        s.q.key = key;
      }
      const out = {
        packed: packs > before.packs, kept: s.batch.keyedCounts.framesKept > before.kept,
        held: s.batch.keyedCounts.framesHeld > before.held,
      };
      if (!out.held) {
        takeMarks(w, view);
        checkDrawn(s, `frame ${f}`);
      }
      return out;
    };
    return { s, frameAs, said, restore: () => { pack.spritesKeyedRows = real; } };
  };
  const PACKED = { packed: true, kept: false, held: false };
  const KEPT = { packed: false, kept: true, held: false };
  const HELD = { packed: false, kept: false, held: true };

  test(`SAME over a skipped queue frame: kept when it names a frame the GPU holds, packed when it names the one skipped (${backend})`, async () => {
    const { frameAs, restore } = await sameRig(19);
    assert.deepEqual(frameAs(1, 0), PACKED);
    assert.deepEqual(frameAs(2, 0), PACKED, 'still: the GPU holds frames 1 and 2');
    // Queue frame 3 is skipped (Pixi takes frame 4 at once).
    assert.deepEqual(frameAs(4, 2), KEPT, 'frame 4 holds what frame 2 held, which the GPU holds: kept whole');
    assert.deepEqual(frameAs(5, 3), PACKED, 'frame 5 names frame 3, never drawn: packed');
    assert.deepEqual(frameAs(6, 4), KEPT, 'frame 6 names frame 4: kept whole');
    restore();
  });

  test(`a miss or a declined pack before a frame SAME names: kept from before, and the chain starts again (${backend})`, async () => {
    const { s, frameAs, said, restore } = await sameRig(20);
    assert.deepEqual(frameAs(1, 0), PACKED);
    assert.deepEqual(frameAs(2, 0), PACKED);
    assert.deepEqual(frameAs(3, 0, 'miss'), HELD, 'a miss keeps the frame before');
    assert.equal(s.header[PIXI_KEYED_HEADER.DRAWN], 0, 'and asks for every row');
    assert.deepEqual(frameAs(4, 2), PACKED, 'frame 4 names frame 2, which the GPU still holds: packed all the same (the frame asked for)');
    assert.equal(s.header[PIXI_KEYED_HEADER.DRAWN], 4);
    assert.deepEqual(frameAs(5, 3), PACKED, 'frame 5 names the frame missed: packed');
    assert.deepEqual(frameAs(6, 4), KEPT, 'frame 6 names frame 4: kept whole');
    // A frame SAME names is kept whole before any pack (the key column unread); one it does not name is packed, and the
    // kernel declines it.
    assert.deepEqual(frameAs(7, 0, 'decline'), HELD, 'a declined pack keeps the frame before');
    assert.equal(said.length, 1, 'said once');
    assert.equal(s.header[PIXI_KEYED_HEADER.DRAWN], 0, 'and asks for every row');
    assert.deepEqual(frameAs(8, 6), PACKED, 'frame 8 names frame 6: packed (the frame asked for)');
    assert.deepEqual(frameAs(9, 7), PACKED, 'frame 9 names the frame declined: packed');
    assert.deepEqual(frameAs(10, 8), KEPT, 'frame 10 names frame 8: kept whole');
    restore();
  });
}

for (const webgpu of [false, true]) {
  const backend = webgpu ? 'WebGPU' : 'WebGL';

  test(`N-536: lifts go up while a row has a z and once more as they land; then no lift block (${backend})`, async () => {
    const s = await setup(webgpu);
    const w = makeWorld(19);
    const view = Array.from({ length: N }, (_, i) => i);
    const list = identity(N);
    writeQueue(s, w, view);
    takeMarks(w, view);
    draw(s, list);
    checkDrawn(s, 'frame 1, on the floor');
    // A run of rows moves, one of them rising: every block, the lift too.
    const run = () => { for (let e = 4200; e < 6000; e++) w.y[e] -= 1; };
    run();
    w.z[5000] = 37.5;
    writeQueue(s, w, view);
    let got = draw(s, list);
    checkDrawn(s, 'one row up');
    assert.deepEqual([got.poseScatters, got.poses], [0, 2], 'y and the lift block (E-684: the blocks that changed)');
    // It lands: the lifts go up once more, as zeros.
    run();
    w.z[5000] = 0;
    writeQueue(s, w, view);
    got = draw(s, list);
    checkDrawn(s, 'landed');
    assert.deepEqual([got.poseScatters, got.poses], [0, 2], 'y and the zeros sent');
    // Everyone on the floor, the GPU's lifts zeros: four blocks.
    run();
    writeQueue(s, w, view);
    got = draw(s, list);
    checkDrawn(s, 'on the floor again');
    assert.deepEqual([got.poseScatters, got.poses], [0, 1], 'no lift block: y alone');
  });

  // E-687, E-688: the header's POSE word (no row has a z; none a turn) lets the commit skip the z scan and the rotation
  // compares. Against a twin whose header says nothing (the commit finds out itself), over a crowd that moves upright on
  // the floor (BunnyMark), one sprite turning and turning back, a lift, fewer rows and all again, still frames, a pan, a
  // dense frame and a crowd that turns: every frame sends the same and the GPU holds the same poses.
  test(`E-687, E-688: the header's pose word changes nothing the GPU gets (${backend})`, async () => {
    const said = await setup(webgpu);
    const twin = await setup(webgpu);
    const w = makeWorld(68);
    w.rotC.fill(1);
    w.rotS.fill(0);
    const view = Array.from({ length: 8000 }, (_, i) => i);
    const words = new Set();
    let blockFrames = 0;
    const frame = (label, dx, dy, rows = view, dense = false) => {
      for (const e of rows) {
        w.x[e] += dx;
        w.y[e] += dy;
      }
      writeQueue(said, w, rows, 500);
      writeQueue(twin, w, rows, 500);
      takeMarks(w, rows);
      const word = poseWordOf(said.q);
      words.add(word);
      Atomics.store(said.header, PIXI_KEYED_HEADER.POSE0 + (said.frame & 1), word);
      Atomics.store(twin.header, PIXI_KEYED_HEADER.POSE0 + (twin.frame & 1), 0);
      const list = identity(rows.length + 500);
      const blocksBefore = said.batch.keyedCounts.posesBlocks;
      const got = draw(said, list, dense);
      const want = draw(twin, list, dense);
      if (said.batch.keyedCounts.posesBlocks > blocksBefore) blockFrames++;
      assert.deepEqual(got, want, `${label}: what went up`);
      checkDrawn(said, label);
      checkHeld(said, label);
      checkHeld(twin, `${label} (the twin)`);
      const a = said.gpu.get(said.batch.poses.source);
      const b = twin.gpu.get(twin.batch.poses.source);
      const at = a.findIndex((x, i) => x !== b[i]);
      assert.equal(at, -1, `${label}: the GPU's poses (word ${at})`);
      return got;
    };
    frame('frame 1', 0, 0);
    for (let f = 0; f < 5; f++) frame(`moving ${f}`, 0.25, -0.5);
    w.rotC[77] = 0;
    w.rotS[77] = 1;
    frame('one turns', 0.25, 0.25);
    frame('turned, moving', 0.25, 0.25);
    w.rotC[77] = 1;
    w.rotS[77] = 0;
    frame('turns back', 0.25, 0.25);
    for (let f = 0; f < 3; f++) frame(`upright again ${f}`, 0, 1);
    w.z[10] = 12;
    frame('a lift', 0, 1);
    w.z[10] = 0;
    frame('the lift lands', 0, 1);
    const fewer = view.slice(0, 5000);
    frame('fewer rows', 0, 1, fewer);
    frame('fewer rows again', 0, -1, fewer);
    frame('all rows again', 0, 1);
    frame('all stop', 0, 0);
    frame('still', 0, 0);
    const shifted = view.slice(400).concat(view.slice(0, 400));
    for (let f = 0; f < 4; f++) frame(`pan ${f}`, 1, 1, f % 2 === 0 ? shifted : view);
    frame('dense', 0.5, 0, view, true);
    frame('dense again', 0.5, 0, view, true);
    for (const e of view) {
      w.rotC[e] = Math.cos(e);
      w.rotS[e] = Math.sin(e);
    }
    for (let f = 0; f < 3; f++) frame(`a crowd that turns ${f}`, 0.25, 0.25);
    for (const e of view) {
      w.rotC[e] = 1;
      w.rotS[e] = 0;
    }
    for (let f = 0; f < 3; f++) frame(`upright once more ${f}`, 0.25, 0.25);
    assert.deepEqual([...words].sort(), [PIXI_KEYED_POSE.FLAT, PIXI_KEYED_POSE.UPRIGHT, PIXI_KEYED_POSE.FLAT | PIXI_KEYED_POSE.UPRIGHT]);
    assert.ok(blockFrames >= 10, `frames a block at a time (${blockFrames})`);
  });
}
