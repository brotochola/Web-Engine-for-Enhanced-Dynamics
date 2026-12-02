// DX-ONEPATH step 1(c) (docs/internal/ONE_PATH_REVIEW.md#DX-ONEPATH): with preRender.packGpuSprites 'preRender', pre-render
// runs the keyed kernel (gpuPackClient.packKeyedAllByRowWasm: no held words, every row marked since the frame Pixi last drew
// keyed listed) into its GPU queue buffers, and Pixi uploads what it wrote (InstancedSpriteBatch.commitKeyed). Checked on
// real batches and the real kernel against stand-ins of the GPU that apply every upload and scatter as the GPU would: a
// batch fed by pre-render's pack draws, frame for frame, what a batch that packs itself (Pixi's mode) draws: each instance's
// row word and slot, its pose, its key's statics. Pre-render packs ahead of Pixi (a frame packed before the one before it
// is drawn), so its marks count from an older DRAWN: a value changed and changed back across two frames in flight that are
// both drawn, and a queue frame Pixi skips (its changes, a texture-only one among them, and one changed back in the frame
// drawn), must still end with the GPU holding the queue's statics. A frame whose marks count from past the frame the
// statics hold (a batch made anew: DRAWN 0) is kept, not drawn, and every row asked for (DX-ONEPATH step 2): the frames
// in flight are kept too, and the first frame whose marks count from no frame is drawn.
import test from 'node:test';
import assert from 'node:assert/strict';

import { TextureSource } from '../../src/vendor/pixi.min.js';
import { BATCH_SPACE, INSTANCED_SPRITE_FLOATS, InstancedSpriteBatch } from '../../src/render/instancedSpriteBatch.js';
import {
  GPU_INDEXED_STATIC_FLOATS, computeGpuQueueBufferSize, createGpuQueueViews, gpuIndexedStaticRows, gpuQueueCaps,
  makePackContext,
} from '../../src/render/gpuQueueLayout.js';
import {
  GPU_KEYED_CHANGED, GPU_KEYED_KEY_WORD, GPU_KEYED_POSE_RECORD_WORDS, GPU_KEYED_ROW_WORDS, GPU_KEYED_TEX_ONLY,
  GPU_KEYED_TEX_WORDS, bindGpuPack, keyedExtraWords, keyedMarksBytes, packKeyedAllByRowWasm,
} from '../../src/render/gpuPackClient.js';
import { poseBlockFloats } from '../../src/render/spriteIndexed.js';
import { keyedPoseRecordCap } from '../../src/util/renderQueueMemory.js';
import { PIXI_KEYED_FORM, PIXI_KEYED_HEADER as H } from '../../src/util/wasmMemoryMap.js';
import { readEngineShader, spriteGlslShaders } from './engineShaderSources.mjs';

// GlProgram.from probes shader precision on a canvas; Node has none, and a context of null is enough.
globalThis.document ??= { createElement: () => ({ getContext: () => null }) };

const VIEW = 1800;
const PARTICLES = 200;
const N = VIEW + PARTICLES;
const ENTITIES = 4000;
const KEY_ROWS = gpuIndexedStaticRows(ENTITIES + N);
const KEY_NONE = 0xffffffff;
const FLAGS = (GPU_KEYED_CHANGED | GPU_KEYED_TEX_ONLY) >>> 0;
const COLUMNS = ['x', 'y', 'rotC', 'rotS'];

const F = new Float32Array(1);
const U = new Uint32Array(F.buffer);
const bits = (v) => {
  F[0] = v;
  return U[0];
};

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The world: each entity's pose and statics, and the queue frame its statics (all of them, or its texture alone) changed. */
function makeWorld() {
  const rng = mulberry32(31);
  const w = {
    x: new Float32Array(ENTITIES), y: new Float32Array(ENTITIES), rotC: new Float32Array(ENTITIES), rotS: new Float32Array(ENTITIES),
    scale: new Float32Array(ENTITIES), tint: new Uint32Array(ENTITIES), texture: new Uint16Array(ENTITIES),
    changedAt: new Uint32Array(ENTITIES).fill(1), texAt: new Uint32Array(ENTITIES),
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
  }
  return w;
}

function makeAlloc(buf) {
  let top = 64;
  const alloc = (Ctor, n) => {
    top = (top + 63) & ~63;
    const v = new Ctor(buf, top, n);
    top += n * Ctor.BYTES_PER_ELEMENT;
    if (top > buf.byteLength) throw new Error('the test memory is too small');
    return v;
  };
  return alloc;
}

function makeQueue(alloc) {
  const f32 = () => alloc(Float32Array, N);
  return {
    count: N, x: f32(), y: f32(), scaleX: f32(), scaleY: f32(), rotC: f32(), rotS: f32(), alpha: f32(),
    tint: alloc(Uint32Array, N), textureId: alloc(Uint16Array, N), anchorX: f32(), anchorY: f32(),
    repeatX: alloc(Uint16Array, N), repeatY: alloc(Uint16Array, N), tileMode: alloc(Uint8Array, N),
    tileMulX: f32(), tileMulY: f32(), tileOffsetU: alloc(Uint32Array, N), tileOffsetV: alloc(Uint32Array, N),
    shadowH: f32(), shadowOffX: f32(), shadowOffY: f32(), type: alloc(Uint8Array, N), key: alloc(Uint32Array, N),
    pieces: alloc(Uint8Array, N),
  };
}

function bindPack(memory, alloc) {
  const tableByte = alloc(Uint32Array, 4 * 64).byteOffset;
  const indexByte = alloc(Uint32Array, N).byteOffset;
  const particlesByte = alloc(Uint32Array, 64).byteOffset;
  return bindGpuPack(memory, { tableByte, tableSlots: 4, indexByte, indexCap: N, particlesByte, inverseByte: 0 });
}

/** A stand-in of the GPU: each texture or storage buffer's words, each ring buffer's words as its last update sent them. */
function gpuStandIn(webgpu) {
  const gpu = new Map();
  const ringCopies = new Map();
  let poseSource = null;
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
    for (let r = 0; r < count; r++) {
      const at = r * GPU_KEYED_POSE_RECORD_WORDS;
      const quad = records[at];
      for (let b = 0; b < 4; b++) data.set(records.subarray(at + 4 + b * 4, at + 8 + b * 4), b * blk + quad * 4);
    }
  };
  const statics = webgpu
    ? {
        maxStorageBytes: 1 << 30,
        scatter(source, updates, count, width, height, texUpdates, texCount) {
          assert.ok(!(updates.buffer instanceof SharedArrayBuffer), 'the scatter reads a private copy (E-123)');
          applyUpdates(gpu.get(source), updates, count, texUpdates, texCount);
        },
        writeBlocks(source, data, block, rows) {
          const d = gpu.get(source);
          const u = new Uint32Array(data.buffer, data.byteOffset, data.length);
          for (let b = 0; b < 4; b++) d.set(u.subarray(b * block, b * block + rows), b * block);
        },
        writeRange(source, data, byteOffset, bytes) {
          gpu.get(source).set(new Uint32Array(data.buffer, data.byteOffset + byteOffset, bytes / 4), byteOffset / 4);
        },
        scatterPoses(source, records, count, blk) {
          applyPoses(gpu.get(source), records, count, blk);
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
        },
        scatter(source, updates, count, width, height, texUpdates, texCount) {
          applyUpdates(gpu.get(source), updates, count, texUpdates, texCount);
        },
        scatterPoses(source, records, count, blk) {
          applyPoses(gpu.get(source), records, count, blk);
        },
      };
  return { gpu, ringCopies, statics, poseSource: () => poseSource };
}

/** A keyed batch by queue row on its own keyed regions (renderQueueMemory.js pixiKey*), its GPU a stand-in. */
function makeBatch(webgpu, pack, alloc, rows) {
  const g = gpuStandIn(webgpu);
  const header = alloc(Uint32Array, 16);
  const block = poseBlockFloats(N);
  const keyed = {
    keyBase: ENTITIES,
    keyRows: KEY_ROWS,
    updatesByte: alloc(Uint32Array, N * GPU_KEYED_ROW_WORDS).byteOffset,
    heldByte: alloc(Uint32Array, KEY_ROWS * 12).byteOffset,
    heldTexByte: alloc(Uint32Array, KEY_ROWS * 2).byteOffset,
    marksByte: alloc(Uint32Array, keyedMarksBytes(N) / 4).byteOffset,
    markRows: N,
    headerByte: header.byteOffset,
    shadowByte: -1,
    texUpdatesByte: alloc(Uint32Array, N * GPU_KEYED_TEX_WORDS).byteOffset,
    posesByte: alloc(Float32Array, block * 4).byteOffset,
    posesBlock: block,
    poseRecordsByte: alloc(Uint32Array, keyedPoseRecordCap(N) * GPU_KEYED_POSE_RECORD_WORDS).byteOffset,
    poseRecordCap: keyedPoseRecordCap(N),
    extraByte: alloc(Uint32Array, keyedExtraWords(KEY_ROWS)).byteOffset,
  };
  // A stale DRAWN from a batch before this one: a batch made stores 0 (its statics are new).
  header[H.DRAWN] = 77;
  const batch = new InstancedSpriteBatch({
    capacity: N, label: 'onepath-1c', useWebGpu: webgpu,
    shaders: webgpu ? { sprite: readEngineShader('instancedSprite.wgsl') } : spriteGlslShaders(),
    gpuPack: pack, split: true, data: rows, statics: g.statics, keyed, posesByRow: true,
  });
  assert.equal(batch.posesByRow, true, 'drawn by queue row');
  assert.equal(header[H.DRAWN], 0, 'a batch made says its statics are new');
  assert.equal(header[H.FORM], PIXI_KEYED_FORM.ROWS, 'and that it draws by queue row');
  if (webgpu) {
    g.gpu.set(batch._staticsSource, new Uint32Array(batch._rowStatics.length));
    g.gpu.set(batch._poseSource, new Uint32Array(batch._poseRows.length));
  }
  for (const x of [...batch._buffers, ...batch._slotBuffers]) {
    x.update = (bytes) => g.ringCopies.set(x, Uint32Array.from(new Uint32Array(x.data.buffer, x.data.byteOffset, bytes / 4)));
  }
  for (const x of [...(batch._staticBuffers || []), ...(batch._gbufBuffers || [])]) x.update = () => {};
  return { batch, header, g };
}

/**
 * Queue `q` as the emit writes it for queue frame `frame` of world `w`: the view's rows (entities 0, 2, 4…), then the
 * keyless particles; each entity's key marked when its statics changed after `since` (texture-only when its texture
 * alone did), as the emit marks the changes since the DRAWN it read.
 */
function writeQueue(q, w, since, frame) {
  let i = 0;
  for (let v = 0; v < VIEW; v++, i++) {
    const e = v * 2;
    q.x[i] = w.x[e];
    q.y[i] = w.y[e];
    q.rotC[i] = w.rotC[e];
    q.rotS[i] = w.rotS[e];
    q.scaleX[i] = q.scaleY[i] = w.scale[e];
    q.alpha[i] = 1;
    q.tint[i] = w.tint[e];
    q.textureId[i] = w.texture[e];
    q.anchorX[i] = q.anchorY[i] = 0.5;
    q.tileMulX[i] = q.tileMulY[i] = 0;
    q.tileOffsetU[i] = q.tileOffsetV[i] = 0;
    q.type[i] = 0;
    q.pieces[i] = 0;
    const full = w.changedAt[e] > since;
    const tex = !full && w.texAt[e] > since;
    q.key[i] = (e | (full ? GPU_KEYED_CHANGED : tex ? GPU_KEYED_CHANGED | GPU_KEYED_TEX_ONLY : 0)) >>> 0;
  }
  const rng = mulberry32(frame);
  for (let p = 0; p < PARTICLES; p++, i++) {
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

/** The statics words of queue row i, as the keyed pack builds them (gpuPack.c keyed_send: no record, no G-buffer word). */
function staticsOf(q, i) {
  const a8 = Math.trunc(Math.min(1, Math.max(0, q.alpha[i])) * 255 + 0.5) & 255;
  return [
    bits(q.scaleX[i]), bits(q.scaleY[i]), bits(q.anchorX[i]), bits(q.anchorY[i]),
    0, ((a8 << 24) | (q.tint[i] & 0xffffff)) >>> 0, bits(q.textureId[i]), bits(q.tileMulX[i]),
    bits(q.tileMulY[i]), bits(q.tileOffsetU[i] / 65536), bits(q.tileOffsetV[i] / 65536), 0,
  ];
}

const OPTS = {
  space: BATCH_SPACE.WORLD, indices: null, indexCount: 0, depthDenom: N, includeType: -1, excludeType0: -1, excludeType1: -1,
};

/** What batch `s` draws now: queue `q`'s rows in order, each one's pose and its key's statics; returns its statics' words. */
function checkDrawn(s, q, label) {
  const { batch, g } = s;
  const n = q.count;
  assert.equal(batch.mesh.shader, batch._rowShader, `${label}: drawn keyed by queue row`);
  assert.equal(batch.mesh.geometry.instanceCount, n, `${label}: instances`);
  const ring = batch._lastRing;
  const rowWords = g.ringCopies.get(batch._buffers[ring]);
  const slotWords = g.ringCopies.get(batch._slotBuffers[ring]);
  const poses = g.gpu.get(batch._poseSource);
  const statics = g.gpu.get(batch._staticsSource);
  const block = batch._poseBlock;
  const cols = COLUMNS.map((c) => q[c]);
  for (let k = 0; k < n; k++) {
    if (rowWords[k] !== k) assert.fail(`${label}: instance ${k} row word ${rowWords[k]}`);
    const raw = (q.key[k] & ~FLAGS) >>> 0;
    const slot = raw < ENTITIES ? raw : ENTITIES + k;
    if (slotWords[k] !== bits(slot)) assert.fail(`${label}: instance ${k} slot`);
    for (let c = 0; c < 4; c++) {
      if (poses[c * block + k] !== bits(cols[c][k])) assert.fail(`${label}: row ${k} ${COLUMNS[c]} on the GPU is not the queue's`);
    }
    const want = staticsOf(q, k);
    for (let wd = 0; wd < 12; wd++) {
      if (statics[slot * 12 + wd] !== want[wd]) {
        assert.fail(`${label}: instance ${k} (key ${slot}) statics word ${wd}: ${statics[slot * 12 + wd]}, not ${want[wd]}`);
      }
    }
  }
  return statics;
}

for (const webgpu of [false, true]) {
  const backend = webgpu ? 'WebGPU' : 'WebGL';

  test(`pre-render's keyed pack draws what Pixi's does, with frames in flight and a frame skipped (${backend})`, async () => {
    const memory = new WebAssembly.Memory({ initial: 256, maximum: 4096, shared: true });
    const buf = memory.buffer;
    const alloc = makeAlloc(buf);
    // Pixi's mode: its own pack and regions, one queue (it draws each frame as it is written).
    const pixiPack = await bindPack(memory, alloc);
    const pixi = makeBatch(webgpu, pixiPack, alloc, alloc(Float32Array, N * INSTANCED_SPRITE_FLOATS));
    const qPixi = makeQueue(alloc);
    // Pre-render's mode: its pack (its own tables and scratch, the marks region Pixi's pack does not use there), its two
    // queue buffers and GPU queue buffers; Pixi's batch made as in pixi pack mode.
    const prePack = await bindPack(memory, alloc);
    const pre = makeBatch(webgpu, await bindPack(memory, alloc), alloc, alloc(Float32Array, N * INSTANCED_SPRITE_FLOATS));
    const qPre = [makeQueue(alloc), makeQueue(alloc)];
    const caps = gpuQueueCaps(N, null, true, true);
    assert.equal(caps.maxIndexedUpdates, N, 'room for an update a row');
    const gpuBufs = [0, 1].map(() => {
      const bytes = computeGpuQueueBufferSize(caps);
      const at = alloc(Uint8Array, bytes).byteOffset;
      return createGpuQueueViews(buf, caps, at);
    });
    const keyedSpec = {
      keyBase: ENTITIES, recordKeys: ENTITIES, updatesByte: 0, texUpdatesByte: 0, updates: 0, texUpdates: 0,
      marksByte: pre.batch._keyedPack.marksByte, markRows: N, gbufOut: new Float32Array(0), gbufFlags: new Uint8Array(0),
      gbufSelf: new Uint8Array(0), gbufZ: new Int16Array(0), gbufStatics: true, pieces: false,
    };
    const ctxOut = {};
    const packed = new Map();
    const w = makeWorld();
    const pixiStatics = new Map();

    /** Pre-render's frame f: the emit's marks since the DRAWN it reads, SINCE stored, the keyed pack into buffer (f - 1) & 1. */
    const packPre = (f) => {
      const b = (f - 1) & 1;
      const since = Atomics.load(pre.header, H.DRAWN);
      writeQueue(qPre[b], w, since, f);
      Atomics.store(pre.header, H.SINCE0 + b, since);
      const dst = gpuBufs[b];
      keyedSpec.updatesByte = dst.spriteIxUpdates.byteOffset;
      keyedSpec.texUpdatesByte = dst.spriteIxTexUpdates.byteOffset;
      const ctx = makePackContext(qPre[b], OPTS, N, ctxOut);
      const n = packKeyedAllByRowWasm(prePack, qPre[b], ctx, dst.spritePose, dst.spriteSlots, keyedSpec, N);
      assert.equal(n, N, `frame ${f}: every row packed`);
      packed.set(f, { n, updates: keyedSpec.updates, texUpdates: keyedSpec.texUpdates });
      return packed.get(f);
    };
    /** Pixi in pre-render's mode draws queue frame f: what pre-render wrote, uploaded. */
    const commitPre = (f) => {
      const b = (f - 1) & 1;
      pre.batch.keyedFrame = f;
      pre.batch.keyedBuffer = b;
      const p = packed.get(f);
      return pre.batch.commitKeyed(qPre[b], gpuBufs[b], p.n, p.updates, p.texUpdates, true, N);
    };
    /** Pixi's own mode draws queue frame f (marks since the frame before: it draws every one). */
    const drawPixi = (f) => {
      writeQueue(qPixi, w, Atomics.load(pixi.header, H.DRAWN), f);
      pixi.batch.keyedFrame = f;
      pixi.batch.keyedBuffer = (f - 1) & 1;
      assert.equal(pixi.batch.upload(qPixi, OPTS), N);
      pixiStatics.set(f, Uint32Array.from(checkDrawn(pixi, qPixi, `Pixi's pack, frame ${f}`)));
    };
    /** After pre-render's frame f is drawn: the queue's, and every drawn key's statics Pixi's mode held at frame f. */
    const checkPre = (f, label) => {
      const q = qPre[(f - 1) & 1];
      const statics = checkDrawn(pre, q, label);
      const ref = pixiStatics.get(f);
      for (let k = 0; k < q.count; k++) {
        const raw = (q.key[k] & ~FLAGS) >>> 0;
        const slot = raw < ENTITIES ? raw : ENTITIES + k;
        for (let wd = 0; wd < 12; wd++) {
          if (statics[slot * 12 + wd] !== ref[slot * 12 + wd]) assert.fail(`${label}: key ${slot} word ${wd} differs from Pixi's pack`);
        }
      }
      assert.equal(Atomics.load(pre.header, H.DRAWN), f, `${label}: DRAWN moves on`);
    };
    const tintOf = (e) => w.tint[e];
    const X = 10; // changed and changed back across two frames in flight
    const Y = 20; // changed in the frame Pixi skips, nothing after
    const Z = 30; // changed in the skipped frame and back in the frame drawn
    const T = 40; // its texture alone changed in the skipped frame
    const x0 = tintOf(X);
    const z0 = tintOf(Z);

    // Frame 1: everything marked (DRAWN 0); drawn by both.
    drawPixi(1);
    let p = packPre(1);
    assert.equal(p.updates, N, 'the first frame lists every row');
    commitPre(1);
    checkPre(1, 'frame 1');

    // Frames 2 and 3 packed before 2 is drawn (both count from DRAWN 1): X changes in 2 and changes back in 3.
    w.tint[X] = 0x123456;
    w.changedAt[X] = 2;
    w.x[100] += 3;
    drawPixi(2);
    p = packPre(2);
    w.tint[X] = x0;
    w.changedAt[X] = 3;
    drawPixi(3);
    const p3 = packPre(3);
    assert.equal(Atomics.load(pre.header, H.SINCE0 + 0), 1, 'frame 3 counts from DRAWN 1: frame 2 is not drawn yet');
    // Only X and the keyless rows go (statics); the pose moved goes with every pose.
    assert.equal(p.updates, 1 + PARTICLES);
    assert.equal(p3.updates, 1 + PARTICLES);
    commitPre(2);
    checkPre(2, 'frame 2 (X changed)');
    commitPre(3);
    checkPre(3, 'frame 3 (X changed back)');
    assert.equal(pre.g.gpu.get(pre.batch._staticsSource)[X * 12 + 5] & 0xffffff, x0, 'X ends with its first tint');

    // Frame 4 is packed and skipped (Pixi takes frame 5 at once): Y and Z change, T's texture, in 4; Z back in 5.
    w.tint[Y] = 0x00ff00;
    w.changedAt[Y] = 4;
    w.tint[Z] = 0xff0000;
    w.changedAt[Z] = 4;
    w.texture[T] = 399;
    w.texAt[T] = 4;
    drawPixi(4);
    packPre(4);
    w.tint[Z] = z0;
    w.changedAt[Z] = 5;
    drawPixi(5);
    p = packPre(5);
    assert.equal(Atomics.load(pre.header, H.SINCE0 + 0), 3, 'frame 5 counts from DRAWN 3');
    assert.equal(p.updates, 2 + PARTICLES, 'Y and Z, and the keyless rows');
    assert.equal(p.texUpdates, 1, 'T as a texture update');
    commitPre(5);
    checkPre(5, 'frame 5, frame 4 skipped');

    // Frame 6: nothing changed since 5 (keyless rows alone).
    drawPixi(6);
    p = packPre(6);
    assert.equal(p.updates, PARTICLES);
    assert.equal(p.texUpdates, 0);
    commitPre(6);
    checkPre(6, 'frame 6');
    assert.equal(pre.batch.keyedCounts.staticsDense, 0, 'never dense in this mode');

    // A frame whose marks count from past the frame the statics hold (here a stale SINCE, as before a batch made anew draws
    // its first frame) is kept, and every row is asked for (DX-ONEPATH step 2: DRAWN 0, as Pixi's own pack asks). Frame 8,
    // packed before Pixi took frame 7 (its marks since DRAWN 6), is kept too; frame 9, packed after, lists every row and
    // is drawn: the GPU holds the queue's statics, X's change of frame 7 among them.
    w.tint[X] = 0x654321;
    w.changedAt[X] = 7;
    drawPixi(7);
    packPre(7);
    w.tint[Y] = 0x0000ff;
    w.changedAt[Y] = 8;
    drawPixi(8);
    packPre(8);
    Atomics.store(pre.header, H.SINCE0 + 0, 9);
    const geometry = pre.batch.mesh.geometry;
    const before = geometry.instanceCount;
    commitPre(7);
    assert.equal(pre.batch.pieceFrameRows, -1, 'kept');
    assert.equal(pre.batch.mesh.geometry, geometry, 'the frame before stays');
    assert.equal(pre.batch.mesh.geometry.instanceCount, before);
    assert.equal(Atomics.load(pre.header, H.DRAWN), 0, 'every row asked for');
    assert.equal(pre.g.gpu.get(pre.batch._staticsSource)[X * 12 + 5] & 0xffffff, x0, 'X not sent');
    assert.equal(Atomics.load(pre.header, H.SINCE0 + 1), 6, 'frame 8 counts from DRAWN 6');
    commitPre(8);
    assert.equal(pre.batch.pieceFrameRows, -1, 'a frame in flight is kept too');
    assert.equal(Atomics.load(pre.header, H.DRAWN), 0, 'still asked for');
    drawPixi(9);
    p = packPre(9);
    assert.equal(Atomics.load(pre.header, H.SINCE0 + 0), 0, 'frame 9 counts from no frame');
    assert.equal(p.updates, N, 'every row listed');
    commitPre(9);
    checkPre(9, 'frame 9, the frame asked for');
    assert.equal(pre.g.gpu.get(pre.batch._staticsSource)[X * 12 + 5] & 0xffffff, 0x654321, 'X sent');
    assert.deepEqual([pre.batch.keyedCounts.framesHeld, pre.batch.keyedCounts.allMarkedAsks], [2, 1]);
  });
}
