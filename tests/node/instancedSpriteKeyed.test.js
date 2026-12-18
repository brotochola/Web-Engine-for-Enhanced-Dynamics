import test from 'node:test';
import assert from 'node:assert/strict';

import { TextureSource } from '../../src/vendor/pixi.min.js';
import {
  BATCH_SPACE, INSTANCED_SPRITE_FLOATS, InstancedSpriteBatch, KEYED_ASK_WAIT_MAX, KEYED_ASK_WAIT_MIN, POSE_STATIC_FLOATS,
  SPLIT_POSE_FLOATS,
} from '../../src/render/instancedSpriteBatch.js';
import {
  GPU_INDEXED_SLOT_FLOATS, GPU_INDEXED_STATIC_FLOATS, GPU_KEYED_CASTER_FLOATS, GPU_KEYED_STAMP_FLOATS, gpuIndexedStaticRows,
  PIECE_CAST_LAYER0, PIECE_CAST_ROOT_STEP, floatFrameWord, frameWordFloat,
} from '../../src/render/gpuQueueLayout.js';
import { keyedFrameWord, packSplitRows } from '../reference/gpuPackJs.mjs';
import {
  GPU_KEYED_CHANGED, GPU_KEYED_KEY_WORD, GPU_KEYED_ROW_WORDS, GPU_KEYED_TEX_ONLY, GPU_KEYED_TEX_WORDS, bindGpuPack,
} from '../../src/render/gpuPackClient.js';
import { STATICS_TEXELS_PER_ROW, STATICS_TEX_ROW } from '../../src/render/spriteIndexed.js';
import { CASTER_WAYS_TEX_ROW } from '../../src/render/casterWays.js';
import { KeyedCasterRows } from '../../src/render/keyedCasterRows.js';
import { PIXI_KEYED_HEADER as H, PIXI_KEYED_HEADER_WORDS } from '../../src/util/wasmMemoryMap.js';
import { readEngineShader, spriteGlslShaders } from './engineShaderSources.mjs';

// E-177: a keyed batch draws what a split batch draws. With the queue written as the emit writes it (here by the test,
// from a world of entities: each sprite row's statics are its entity's, and its key the entity with the changed bit when
// the entity's flag was set, which the emit clears), each instance's pose and depth are the split batch's at the same
// slot, and the statics its key's row of the texture holds after the frame's scatter (applied in order, as the GL draw
// lands) are the split batch's statics at that slot, over frames whose order, rows and statics move. E-312: the emit
// marks a key for a change after the queue frame Pixi last drew keyed (the header's DRAWN, which the batch stores; 0:
// every key) and stores that frame in the buffer's SINCE word, so the batch draws keyed from its first frame, after a
// gap in the queue's frames and after a frame kept, and never asks while it can draw. A keyed frame stays keyed however
// many updates it sends; one it cannot draw keyed (DX-ONEPATH step 2) keeps the frame before and asks for every row.

// GlProgram.from probes shader precision on a canvas; Node has none, and a context of null is enough.
globalThis.document ??= { createElement: () => ({ getContext: () => null }) };

const read = readEngineShader;
const shaders = {
  ...spriteGlslShaders(),
  shadowVert: read('instancedSpriteShadow.vert.glsl'),
};

const N = 2500;
const ENTITIES = 6000;
const KEY_ROWS = gpuIndexedStaticRows(ENTITIES + N);
const DEPTH = 4;
const KEY_NONE = 0xffffffff;
// What Pixi's upload options say for no type filter (pixiWorker._resetSpriteUploadOpts).
const NO_FILTER = { includeType: -1, excludeType0: -1, excludeType1: -1 };
// The queue columns a sprite's statics are.
// E-189: the texture's word in a statics row (the second texel's blue channel).
const TEX_WORD = 6;
const STATIC_COLUMNS = ['scaleX', 'scaleY', 'alpha', 'tint', 'textureId', 'anchorX', 'anchorY', 'tileMulX', 'tileMulY',
  'tileOffsetU', 'tileOffsetV'];
// E-312 step 2: the statics the emit leaves unwritten on an unmarked keyed row (preRenderEmit.c K_SKIP).
const SKIPPED_COLUMNS = ['scaleX', 'scaleY', 'alpha', 'tint', 'anchorX', 'anchorY'];

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function statics(cols, i, rng) {
  cols.scaleX[i] = rng() * 3;
  cols.scaleY[i] = rng() * 3;
  cols.alpha[i] = rng();
  cols.tint[i] = (rng() * 0xffffff) >>> 0;
  cols.textureId[i] = (rng() * 400) | 0;
  cols.anchorX[i] = rng();
  cols.anchorY[i] = rng();
  cols.tileMulX[i] = rng() < 0.5 ? 0 : rng() * 4;
  cols.tileMulY[i] = rng() < 0.5 ? 0 : rng() * 4;
  cols.tileOffsetU[i] = (rng() * 65535) | 0;
  cols.tileOffsetV[i] = (rng() * 65535) | 0;
}

/** The queue buffer a frame is in (pixiWorker: the buffer of its lastReadFrame). */
const bufferOf = (frame) => (frame - 1) & 1;

async function setup(seed) {
  const memory = new WebAssembly.Memory({ initial: 256, maximum: 8192, shared: true });
  const buf = memory.buffer;
  let top = 64;
  const alloc = (Ctor, n) => {
    top = (top + 63) & ~63;
    const v = new Ctor(buf, top, n);
    top += n * Ctor.BYTES_PER_ELEMENT;
    return v;
  };
  const rng = mulberry32(seed);
  const f32 = () => alloc(Float32Array, N);
  const q = {
    count: N, x: f32(), y: f32(), scaleX: f32(), scaleY: f32(), rotC: f32(), rotS: f32(), z: f32(), alpha: f32(),
    tint: alloc(Uint32Array, N), textureId: alloc(Uint32Array, N), anchorX: f32(), anchorY: f32(),
    repeatX: alloc(Uint16Array, N), repeatY: alloc(Uint16Array, N), tileMode: alloc(Uint8Array, N),
    tileMulX: f32(), tileMulY: f32(), tileOffsetU: alloc(Uint32Array, N), tileOffsetV: alloc(Uint32Array, N),
    shadowH: f32(), shadowOffX: f32(), shadowOffY: f32(), type: alloc(Uint8Array, N), key: alloc(Uint32Array, N),
  };
  for (let i = 0; i < N; i++) {
    q.x[i] = (rng() - 0.5) * 9000;
    q.y[i] = (rng() - 0.5) * 9000;
    q.rotC[i] = rng() * 2 - 1;
    q.rotS[i] = rng() * 2 - 1;
    q.type[i] = rng() < 0.1 ? 1 : 0;
    q.shadowH[i] = rng() < 0.2 ? 0 : rng() * 2;
    q.shadowOffX[i] = rng() - 0.5;
    q.shadowOffY[i] = rng() - 0.5;
  }
  // E-312 step 2: the queue the split batch draws, every row's statics in it (its own columns for those the emit may
  // skip, the queue's for the rest), against which each keyed frame is checked.
  const ref = { ...q };
  for (const c of SKIPPED_COLUMNS) ref[c] = c === 'tint' ? alloc(Uint32Array, N) : f32();
  // Its own x column, a copy: gpuPack keeps a queue's column table by its x column.
  ref.x = f32();
  ref.x.set(q.x);
  // The world: each entity's statics, and its keyed flag (set, as spawns leave it).
  const world = {
    scaleX: new Float32Array(ENTITIES), scaleY: new Float32Array(ENTITIES), alpha: new Float32Array(ENTITIES),
    tint: new Uint32Array(ENTITIES), textureId: new Uint32Array(ENTITIES), anchorX: new Float32Array(ENTITIES),
    anchorY: new Float32Array(ENTITIES), tileMulX: new Float32Array(ENTITIES), tileMulY: new Float32Array(ENTITIES),
    tileOffsetU: new Uint32Array(ENTITIES), tileOffsetV: new Uint32Array(ENTITIES),
  };
  for (let e = 0; e < ENTITIES; e++) statics(world, e, rng);
  const dirty = new Uint8Array(ENTITIES).fill(1);
  // E-312: the queue frame each entity's statics and its texture last changed in.
  const changedAt = new Uint32Array(ENTITIES);
  const texChangedAt = new Uint32Array(ENTITIES);
  // E-189: the entities whose texture alone changed since the emit before (an animation's step).
  const texDirty = new Uint8Array(ENTITIES);
  const splitRows = alloc(Float32Array, N * INSTANCED_SPRITE_FLOATS);
  const keyedRows = alloc(Float32Array, N * INSTANCED_SPRITE_FLOATS);
  const header = alloc(Uint32Array, 16);
  const keyed = {
    keyBase: ENTITIES,
    keyRows: KEY_ROWS,
    updatesByte: alloc(Uint32Array, N * GPU_KEYED_ROW_WORDS).byteOffset,
    // E-492: the words the statics hold (12 u32 a key), which the pack compares each row with.
    heldByte: alloc(Uint32Array, KEY_ROWS * 12).byteOffset,
    // E-193: the pack's marks, a bit a queue row.
    marksByte: alloc(Uint32Array, (N + 31) >>> 5).byteOffset,
    markRows: N,
    headerByte: header.byteOffset,
    shadowByte: alloc(Float32Array, N * 3).byteOffset,
    // E-189: room for the texture updates.
    texUpdatesByte: alloc(Uint32Array, N * GPU_KEYED_TEX_WORDS).byteOffset,
  };
  const tableByte = (top = (top + 63) & ~63);
  top += 4 * 32 * 4;
  const indexByte = (top = (top + 63) & ~63);
  top += N * 4;
  const resultsByte = (top = (top + 63) & ~63);
  top += 16 + 16 * 8;
  if (top > buf.byteLength) throw new Error('the test memory is too small');
  const pack = await bindGpuPack(memory, { tableByte, tableSlots: 4, indexByte, indexCap: N, resultsByte });
  // The statics texture: a stand-in that keeps its texels and scatters each update into its key's row, in order. E-201:
  // the pose texture (each queue row's pose, the keyed program fetches by row) keeps the texels its uploads leave.
  const tex = { made: [], texels: null, scatters: [], uploads: [], texScattered: 0, ways: null, wayUploads: [], poses: null };
  const ops = {
    maxSize: 16384,
    make(bits, width, height, label) {
      // DX-ONEPATH item 4: the casters' records' texture, watched apart from the statics'.
      if (label.endsWith('-caster-ways')) {
        tex.ways = { bits, width, height, source: new TextureSource({ width, height, label }) };
        return tex.ways.source;
      }
      if (label.endsWith('-poses')) {
        tex.poses = { width, data: Uint32Array.from(bits.subarray(0, width * height * 4)), source: new TextureSource({ width, height, label }) };
        return tex.poses.source;
      }
      tex.made.push({ width, height, label });
      tex.texels = Uint32Array.from(bits.subarray(0, width * height * 4));
      return new TextureSource({ width, height, label });
    },
    upload(source, bits, width, height, y0, rows) {
      if (tex.poses !== null && source === tex.poses.source) {
        const from = y0 * width * 4;
        tex.poses.data.set(bits.subarray(from, from + rows * width * 4), from);
      } else if (tex.ways !== null && source === tex.ways.source) tex.wayUploads.push([y0, rows]);
      else tex.uploads.push([y0, rows]);
    },
    scatter(source, updates, count, width, height, texUpdates, texCount) {
      assert.deepEqual([width, height], [tex.made[0].width, tex.made[0].height], 'the scatter targets the texture');
      assert.ok(!(updates.buffer instanceof SharedArrayBuffer), 'the scatter reads a private copy (E-123)');
      assert.ok(!(texUpdates.buffer instanceof SharedArrayBuffer), 'and the texture updates too');
      for (let u = 0; u < count; u++) {
        const at = u * GPU_KEYED_ROW_WORDS;
        tex.texels.set(updates.subarray(at, at + GPU_INDEXED_STATIC_FLOATS), updates[at + GPU_KEYED_KEY_WORD] * GPU_INDEXED_STATIC_FLOATS);
      }
      // E-189: a texture update writes its row's words 4 and 6 alone (the second texel's red and blue channels;
      // DX-GPUANIM phase 4: an animation record or the depth term and the texture).
      for (let u = 0; u < texCount; u++) {
        const at = u * GPU_KEYED_TEX_WORDS;
        tex.texels[texUpdates[at] * GPU_INDEXED_STATIC_FLOATS + 4] = texUpdates[at + 1];
        tex.texels[texUpdates[at] * GPU_INDEXED_STATIC_FLOATS + TEX_WORD] = texUpdates[at + 2];
      }
      tex.scatters.push(count + texCount);
      tex.texScattered += texCount;
    },
  };
  const opts = { capacity: N, label: 'e177', useWebGpu: false, shaders, gpuPack: pack, split: true };
  // The reference batch, without keys (its pack context only): a statics helper of its own, which the test does not watch.
  const refStatics = { maxSize: 16384, make: (bits, width, height, label) => new TextureSource({ width, height, label }), upload() {}, scatter() {} };
  const split = new InstancedSpriteBatch({ ...opts, data: splitRows, statics: refStatics });
  const keyedBatch = new InstancedSpriteBatch({ ...opts, data: keyedRows, statics: ops, keyed });
  for (const b of [split, keyedBatch]) {
    for (const x of [...b.ring.rows, ...b.ring.slots]) x.update = () => {};
  }
  // The reference queue's split streams (refStreams), in arrays of the test's own.
  const refPose = new Float32Array(N * SPLIT_POSE_FLOATS);
  const refStat = new Float32Array(N * POSE_STATIC_FLOATS);
  return {
    rng, q, ref, world, dirty, texDirty, changedAt, texChangedAt, header, split, keyed: keyedBatch, tex, frame: 0,
    refPose, refStat, refStatU32: new Uint32Array(refStat.buffer),
    rowEntity: new Int32Array(N), queued: [], unqueued: [], skipStatics: false,
  };
}

/** The sprites' entities: N distinct ones for the type 0 rows, none for the type 1 rows (particles, without a key). */
function assignKeys(s) {
  const { q, rng } = s;
  const picked = new Uint8Array(ENTITIES);
  for (let left = N; left > 0;) {
    const e = (rng() * ENTITIES) | 0;
    if (picked[e] === 0) {
      picked[e] = 1;
      left--;
    }
  }
  const inQueue = new Uint8Array(ENTITIES);
  s.queued = [];
  let e = 0;
  for (let i = 0; i < N; i++) {
    while (picked[e] === 0) e++;
    if (q.type[i] === 1) {
      s.rowEntity[i] = -1;
    } else {
      s.rowEntity[i] = e;
      s.queued.push(e);
      inQueue[e] = 1;
    }
    e++;
  }
  s.unqueued = [];
  for (let x = 0; x < ENTITIES; x++) if (inQueue[x] === 0) s.unqueued.push(x);
}

/** E-189: a new texture alone for `count` entities in the queue's rows, flagged as an animation's step flags them. */
function changeTexture(s, count) {
  for (let m = 0; m < count; m++) {
    const e = s.queued[(s.rng() * s.queued.length) | 0];
    s.world.textureId[e] = (s.world.textureId[e] + 1 + ((s.rng() * 1000) | 0)) & 0xffff;
    s.texDirty[e] = 1;
  }
}

/** New statics for `count` entities in the queue's rows (or out of them), flagged as a setter flags them. */
function change(s, count, inQueue = true) {
  const from = inQueue ? s.queued : s.unqueued;
  for (let m = 0; m < count; m++) {
    const e = from[(s.rng() * from.length) | 0];
    statics(s.world, e, s.rng);
    s.dirty[e] = 1;
  }
}

/**
 * What pre-render does for a frame of the main queue (preRenderWorker.emitSpriteQueue, preRenderEmit.c): stamps each
 * flagged entity's change with the frame (the emit clears the flags), writes each sprite row from its entity, its key
 * the entity with the changed bit for a change after the frame Pixi last drew keyed (the header's DRAWN; 0: every
 * sprite), the rows without a key with statics of their own, then stores that frame in the buffer's SINCE word. E-312
 * step 2: with `s.skipStatics`, while Pixi draws keyed (DRAWN not 0), an unmarked row's six statics are left unwritten
 * (scrambled here, so a read of them shows), and the buffer's COMPLETE says so.
 * The reference queue (s.ref) gets every row's. Returns the rows whose statics must go up (the marked and the keyless).
 */
function emit(s) {
  const { q, ref, header: h, world, dirty } = s;
  s.frame++;
  const drawn = Atomics.load(h, H.DRAWN);
  const since = drawn < s.frame ? drawn : 0;
  const skip = s.skipStatics && since > 0;
  let sent = 0;
  for (let i = 0; i < N; i++) {
    const e = s.rowEntity[i];
    if (e < 0) {
      statics(q, i, s.rng);
      for (const c of SKIPPED_COLUMNS) ref[c][i] = q[c][i];
      q.key[i] = KEY_NONE;
      sent++;
      continue;
    }
    for (const c of STATIC_COLUMNS) q[c][i] = world[c][e];
    for (const c of SKIPPED_COLUMNS) ref[c][i] = world[c][e];
    if (dirty[e] !== 0) s.changedAt[e] = s.frame;
    if (s.texDirty[e] !== 0) s.texChangedAt[e] = s.frame;
    dirty[e] = 0;
    s.texDirty[e] = 0;
    // E-189: a texture alone changed marks the key for it, as preRenderEmit.c does; any other change, the whole row.
    const full = since === 0 || s.changedAt[e] > since ? 1 : 0;
    const texOnly = full === 0 && s.texChangedAt[e] > since;
    q.key[i] = (e | (full << 31) | (texOnly ? GPU_KEYED_CHANGED | GPU_KEYED_TEX_ONLY : 0)) >>> 0;
    sent += full | (texOnly ? 1 : 0);
    if (skip && full === 0) {
      for (const c of SKIPPED_COLUMNS) q[c][i] = c === 'tint' ? 0xdeadbeef : -12345.5;
    }
  }
  Atomics.store(h, H.SINCE0 + bufferOf(s.frame), since);
  return sent;
}

/**
 * The reference queue's split streams (each sprite's pose, and its statics), as a split batch without keys packed them
 * before DX-ONEPATH step 3: the split batch's pack context, gpuPackJs.mjs's packSplitRows (the kernel's oracle). Returns
 * the rows.
 */
function refStreams(s, opts) {
  const ctx = s.split._beginUpload(s.ref, { ...opts });
  return ctx ? packSplitRows(s.ref, ctx, s.refPose, s.refStat, s.refStatU32, s.split.capacity) : 0;
}

/**
 * Uploads the queue to the keyed batch, told the queue frame it reads and that frame's buffer (as Pixi tells it), and
 * checks it draws the reference's sprites (refStreams), keyed by queue row: each slot's row, that row's pose in the pose
 * texture, and its key's texture row. Returns the updates it scattered.
 */
function draw(s, label, opts, frame = s.frame) {
  const n = refStreams(s, opts);
  const k = s.keyed;
  k.keyedFrame = frame;
  k.keyedBuffer = bufferOf(frame);
  const scatters = s.tex.scatters.length;
  assert.equal(k.upload(s.q, { ...opts }), n, `${label}: instances`);
  assert.ok(n > 0, `${label}: the frame was drawn`);
  assert.equal(k.mesh.geometry.instanceCount, n);
  // Each slot's queue row; the pose texture, as its uploads leave it, holds the reference's pose of that slot at that row
  // (x, y, rotC, rotS: four blocks).
  const poses = new Float32Array(s.tex.poses.data.buffer);
  const block = k.poses.block;
  for (let slot = 0; slot < n; slot++) {
    const row = k.dataU32[slot];
    for (let b = 0; b < SPLIT_POSE_FLOATS; b++) {
      if (!Object.is(poses[b * block + row], s.refPose[slot * SPLIT_POSE_FLOATS + b])) assert.fail(`${label}: slot ${slot} (row ${row}) pose word ${b}`);
    }
  }
  const ss = s.refStatU32;
  assert.equal(k.mesh.shader, k._rowShader, `${label}: drawn keyed, by queue row`);
  assert.ok(k.ring.rowGeometries.includes(k.mesh.geometry), `${label}: a row geometry`);
  const texels = s.tex.texels;
  for (let slot = 0; slot < n; slot++) {
    const row = k._slotData[slot * GPU_INDEXED_SLOT_FLOATS];
    for (let j = 0; j < POSE_STATIC_FLOATS; j++) {
      const want = j === DEPTH ? 0 : ss[slot * POSE_STATIC_FLOATS + j];
      if (texels[row * GPU_INDEXED_STATIC_FLOATS + j] !== want) assert.fail(`${label}: slot ${slot} (key row ${row}) static ${j}`);
    }
  }
  return s.tex.scatters.slice(scatters).reduce((a, c) => a + c, 0);
}

/**
 * DX-ONEPATH step 2: uploads the queue to the keyed batch for a frame it keeps (a miss, a declined pack, a frame in flight
 * while it waits for an all-marked frame): nothing packed or scattered, the frame before's instances, geometry and
 * program still drawn. Returns the instances.
 */
function keep(s, label, opts, frame = s.frame) {
  const k = s.keyed;
  const geometry = k.mesh.geometry;
  const shader = k.mesh.shader;
  const before = geometry.instanceCount;
  const held = k.keyedCounts.framesHeld;
  k.keyedFrame = frame;
  k.keyedBuffer = bufferOf(frame);
  const scatters = s.tex.scatters.length;
  assert.equal(k.upload(s.q, { ...opts }), before, `${label}: the frame before's instances`);
  assert.equal(k.mesh.geometry, geometry, `${label}: its geometry`);
  assert.equal(k.mesh.shader, shader, `${label}: its program`);
  assert.equal(k.pieceFrameRows, -1, `${label}: kept`);
  assert.equal(k.keyedCounts.framesHeld, held + 1, `${label}: counted`);
  assert.equal(s.tex.scatters.length, scatters, `${label}: nothing scattered`);
  return before;
}

/** Runs `fn` with console.warn collected; returns the warnings. */
function warnings(fn) {
  const said = [];
  const warn = console.warn;
  console.warn = (m) => said.push(String(m));
  try {
    fn();
  } finally {
    console.warn = warn;
  }
  return said;
}

const sortedOpts = (s) => ({
  ...NO_FILTER, space: BATCH_SPACE.WORLD, type: s.q.type, indexCount: N, depthDenom: N,
  indices: Uint32Array.from({ length: N }, (_, i) => i).sort(() => s.rng() - 0.5),
});

// E-312 (N-148's case without its resync): Pixi takes the newest queue, so it may skip queue frames. The frame it draws
// next marks every change after the last frame it drew keyed, so it is drawn keyed, every change of the frames between
// included; a buffer whose marks count from a frame past the texture (only a texture made anew) keeps the frame before
// (DX-ONEPATH step 2) and asks for every row (DRAWN 0), which the next emit marks and the batch draws keyed.
test('a keyed batch that skips queue frames draws the next one keyed, with the changes of the frames it skipped', async () => {
  const s = await setup(148);
  const { keyed: k, header: h } = s;
  assignKeys(s);
  assert.equal(emit(s), N, 'the first emit marks every sprite');
  assert.equal(draw(s, 'first frame', sortedOpts(s)), N, 'drawn keyed, every row sent');
  assert.equal(Atomics.load(h, H.DRAWN), s.frame, 'its frame stored');
  for (let f = 0; f < 4; f++) {
    change(s, N / 20);
    emit(s);
  }
  const sent = emit(s);
  assert.ok(sent > N / 20, `the changes of five frames (${sent})`);
  assert.equal(draw(s, 'after four frames skipped', sortedOpts(s)), sent, 'drawn keyed');
  assert.notEqual(k.mesh.shader, k.shader, 'with the keyed program');
  change(s, N / 20);
  emit(s);
  Atomics.store(h, H.SINCE0 + bufferOf(s.frame), k._keyDrawn + 1);
  keep(s, 'marks from past the texture', sortedOpts(s));
  assert.equal(Atomics.load(h, H.DRAWN), 0, 'every row asked for');
  assert.equal(emit(s), N, 'the next emit marks every row');
  const answer = draw(s, 'and keyed again', sortedOpts(s));
  // The held words still say what the texture holds: of every row marked, the changed and the keyless go up.
  assert.ok(answer > 0 && answer < N, `drawn keyed, the changes alone sent (${answer})`);
  assert.equal(Atomics.load(h, H.DRAWN), s.frame, 'DRAWN moves on');
});

// DX-ONEPATH step 2: the frames emitted before pre-render saw the request (frames in flight: their marks count from the
// DRAWN before it) are kept too, though the statics hold what they count from: drawing one would move DRAWN past the
// request. The first frame whose marks count from 0 is drawn, every slot exact.
test('after a miss, frames in flight are kept until the all-marked frame asked for, which is drawn', async () => {
  const s = await setup(313);
  const { keyed: k, header: h } = s;
  assignKeys(s);
  emit(s);
  draw(s, 'first frame', sortedOpts(s));
  change(s, N / 20);
  emit(s);
  draw(s, 'second frame', sortedOpts(s));
  const drawnBefore = Atomics.load(h, H.DRAWN);
  // Frame 3 misses (its marks count from past the texture); frame 4 is emitted before Pixi takes frame 3, marked since
  // frame 2 as DRAWN said then.
  change(s, N / 20);
  emit(s);
  const miss = s.frame;
  Atomics.store(h, H.SINCE0 + bufferOf(miss), k._keyDrawn + 1);
  change(s, N / 20);
  emit(s);
  assert.equal(Atomics.load(h, H.SINCE0 + bufferOf(s.frame)), drawnBefore, 'frame 4 marked since frame 2');
  keep(s, 'the miss', sortedOpts(s), miss);
  assert.equal(Atomics.load(h, H.DRAWN), 0, 'every row asked for');
  keep(s, 'a frame in flight', sortedOpts(s));
  assert.equal(Atomics.load(h, H.DRAWN), 0, 'still asked for');
  assert.equal(k.keyedCounts.allMarkedAsks, 1, 'asked once');
  // Frame 5: every row marked; drawn keyed, the changes of frames 3 to 5 in it.
  change(s, N / 20);
  assert.equal(emit(s), N);
  assert.ok(draw(s, 'the frame asked for', sortedOpts(s)) > 0);
  assert.equal(Atomics.load(h, H.DRAWN), s.frame);
  change(s, N / 20);
  emit(s);
  assert.ok(draw(s, 'and the next', sortedOpts(s)) < N, 'marks since frame 5');
  assert.equal(k.keyedCounts.framesHeld, 2);
});

// DX-ONEPATH step 2: a pack the kernel declines (here a queue without its key column, which no scene loaded right has) is
// said once, with the frame's counts, and kept; while it lasts the batch asks for an all-marked frame once, then again
// only after KEYED_ASK_WAIT_MIN kept frames, then twice as many: never a request a frame for good.
test('a declined pack is said once and kept, and the asks for every row are spaced out while it lasts', async () => {
  const s = await setup(314);
  const { keyed: k, header: h } = s;
  assignKeys(s);
  emit(s);
  draw(s, 'first frame', sortedOpts(s));
  const drawnBefore = Atomics.load(h, H.DRAWN);
  const key = s.q.key;
  const asks = [];
  const said = warnings(() => {
    for (let f = 0; f < 3 * KEYED_ASK_WAIT_MIN + 4; f++) {
      emit(s);
      s.q.key = null;
      keep(s, `declined frame ${f}`, sortedOpts(s));
      s.q.key = key;
      if (Atomics.load(h, H.DRAWN) === 0) asks.push(f);
    }
  });
  assert.equal(said.length, 1, 'said once');
  assert.match(said[0], /declined a frame of 2500 rows/);
  assert.match(said[0], /key column missing/);
  // Frame 0 asks; frame 1 (every row marked) declines too: a wait of KEYED_ASK_WAIT_MIN frames, DRAWN put back, and the
  // last of them asks again; its answer declined, a wait twice as long.
  const W = KEYED_ASK_WAIT_MIN;
  assert.deepEqual(asks, [0, 1 + W, 2 + W + 2 * W], 'the frames that asked');
  assert.equal(k.keyedCounts.allMarkedAsks, 3);
  assert.equal(Atomics.load(h, H.DRAWN), drawnBefore, 'waiting, pre-render marks from the last frame drawn');
  assert.ok(KEYED_ASK_WAIT_MAX >= 4 * W);
  // The key column back: the next ask's answer (after a wait of four times the first) is drawn keyed, exact.
  let drawnAt = -1;
  for (let f = 0; f <= 4 * W + 2 && drawnAt < 0; f++) {
    emit(s);
    if (Atomics.load(h, H.SINCE0 + bufferOf(s.frame)) === 0 && Atomics.load(h, H.DRAWN) === 0) {
      assert.ok(draw(s, 'the answer', sortedOpts(s)) > 0);
      drawnAt = f;
    } else {
      keep(s, `waiting ${f}`, sortedOpts(s));
    }
  }
  assert.equal(drawnAt, 4 * W, 'drawn keyed again the frame after the ask');
  assert.equal(Atomics.load(h, H.DRAWN), s.frame);
});

test('a keyed batch draws a split batch\'s sprites, the statics the emit marks changed scattered by key', async () => {
  const s = await setup(177);
  const { keyed: k, tex, header: h } = s;
  assert.equal(k.keyed, true, 'a split batch with the regions, the scatter and the kernel goes keyed');
  assert.equal(s.split.keyed, false);
  assert.deepEqual(tex.made.map((t) => [t.width, t.height]), [[STATICS_TEX_ROW * STATICS_TEXELS_PER_ROW, KEY_ROWS / STATICS_TEX_ROW]],
    'one texture, a statics row for every key');
  assignKeys(s);
  const keyless = s.q.type.filter((t) => t === 1).length;
  // E-312: the first frame marks every sprite and is drawn keyed: every row goes up.
  assert.equal(emit(s), N);
  assert.equal(draw(s, 'first frame', sortedOpts(s)), N, 'every row goes up');
  // E-492: the same frame again finds its marks' statics in the texture (the held words): only the rows without a key go
  // up, whose slots (their draw slots) the new order moved.
  assert.equal(draw(s, 'the first frame again', sortedOpts(s)), keyless, 'the same frame again sends the marks no more');
  assert.equal(emit(s), keyless);
  assert.equal(draw(s, 'nothing changed', sortedOpts(s)), keyless, 'nothing changed: only the rows without a key go up');
  assert.equal(draw(s, 'the same queue frame again', sortedOpts(s)), keyless);
  // In the same order, their slots hold what they held: nothing.
  const order = sortedOpts(s);
  draw(s, 'one order', order);
  assert.equal(draw(s, 'the same queue frame in the same order', order), 0, 'the same frame in the same order sends nothing');
  change(s, N / 20);
  const few = emit(s);
  assert.ok(few > keyless && few <= keyless + N / 20, `the changed sprites and the rows without a key (${few})`);
  assert.equal(draw(s, 'a twentieth changed', sortedOpts(s)), few);
  // Entities out of the queue change, then come into it: their flags waited for them.
  change(s, 300, false);
  assert.equal(emit(s), keyless);
  assert.equal(draw(s, 'changes out of the queue', sortedOpts(s)), keyless);
  assignKeys(s);
  const other = emit(s);
  assert.ok(other > keyless, `the entities new to the queue go up (${other})`);
  assert.equal(draw(s, 'other entities', sortedOpts(s)), other);
  change(s, N / 20);
  const queueOrder = emit(s);
  assert.equal(draw(s, 'queue order', { ...NO_FILTER, space: BATCH_SPACE.WORLD, type: s.q.type, depthDenom: N }), queueOrder);
  assert.deepEqual(tex.uploads, [], 'the texture takes scatters only');
  // A queue without the key column: the frame before stays (DX-ONEPATH step 2: never split), every row asked for. The
  // next frame marks every row and is drawn keyed: the changes of both frames go up, no more (the held words).
  change(s, N / 20);
  emit(s);
  const key = s.q.key;
  s.q.key = null;
  const said = warnings(() => keep(s, 'no key column', sortedOpts(s)));
  assert.equal(said.length, 1, 'the declined pack said');
  s.q.key = key;
  assert.equal(Atomics.load(h, H.DRAWN), 0, 'every row asked for');
  change(s, N / 20);
  assert.equal(emit(s), N, 'every row marked');
  const both = draw(s, 'after a frame kept', sortedOpts(s));
  assert.ok(both > keyless + N / 20 && both <= keyless + N / 10, `drawn keyed, two frames' changes sent (${both})`);
  assert.equal(Atomics.load(h, H.DRAWN), s.frame);
});

// DX-ONEPATH step 2: the loss check that paused such frames (drawn split for 30 s) is gone.
test('keyed frames whose updates outweigh what a split frame would send stay keyed', async () => {
  const s = await setup(179);
  const h = s.header;
  // Every row without a key (a LiquidFun scene's sprites, say): a keyed frame sends them all, an update of 64 bytes a row
  // against the 40 bytes of statics a split frame sends a row.
  s.q.type.fill(1);
  assignKeys(s);
  for (let f = 0; f < 40; f++) {
    emit(s);
    assert.equal(draw(s, `frame ${f}`, sortedOpts(s)), N, `frame ${f}: drawn keyed, every row sent`);
    assert.equal(Atomics.load(h, H.DRAWN), s.frame, `frame ${f}: DRAWN moves on`);
  }
});

// E-312 step 2: while the batch draws keyed, pre-render leaves an unmarked row's statics unwritten. Frames that send
// many updates stay keyed from such buffers (DX-ONEPATH step 2: the loss check's pause, which drew split from a buffer
// that held every row's statics, is gone), and exact: the rows left unmarked are never read.
test('E-312 step 2: frames that send many updates stay keyed, exact, from buffers that skipped statics', async () => {
  const s = await setup(312);
  const h = s.header;
  s.skipStatics = true;
  assignKeys(s);
  emit(s);
  assert.equal(draw(s, 'first frame', sortedOpts(s)), N);
  change(s, N / 50);
  emit(s);
  assert.ok(draw(s, 'a frame that skipped', sortedOpts(s)) >= 0, 'drawn keyed');
  // Most sprites change every frame, and the rows without a key go every frame: far more updates than a split frame's
  // statics would weigh, from buffers whose unmarked rows hold scrambled statics.
  for (let f = 0; f < 20; f++) {
    change(s, N);
    emit(s);
    assert.ok(draw(s, `busy frame ${f}`, sortedOpts(s)) > N / 2, `busy frame ${f}: drawn keyed, most rows sent`);
  }
  // A frame the kernel cannot pack keyed (no key column) keeps the frame before and asks for every row (DRAWN 0): the
  // next emit marks and writes every row (it skips none: its marks count from no frame), drawn keyed; then the emit
  // skips unmarked rows again.
  const key = s.q.key;
  emit(s);
  s.q.key = null;
  warnings(() => keep(s, 'no key column', sortedOpts(s)));
  s.q.key = key;
  assert.equal(Atomics.load(h, H.DRAWN), 0, 'every row asked for');
  change(s, N / 50);
  assert.equal(emit(s), N, 'every row marked');
  assert.ok(draw(s, 'the frame asked for', sortedOpts(s)) > 0, 'drawn keyed');
  assert.equal(Atomics.load(h, H.DRAWN), s.frame, 'DRAWN moves on');
  change(s, N / 50);
  emit(s);
  assert.ok(draw(s, 'skipping again', sortedOpts(s)) > 0, 'drawn keyed');
});

// E-191: with keyed shadows on, a keyed frame also carries each draw slot's shadow terms (its queue row's, in draw order),
// and its geometry for the sun's pass (the pose, slot and shadow streams) is ready; a frame drawn split is not.
test('keyed frames send a texture-only change as a texture update, and draw the new texture', async () => {
  const s = await setup(189);
  const k = s.keyed;
  assignKeys(s);
  emit(s);
  assert.notEqual(draw(s, 'first frame', sortedOpts(s)), -1);
  assert.equal(s.tex.texScattered, 0, 'the answer sends every sprite whole');
  const keyless = s.q.type.filter((x) => x === 1).length;
  for (let f = 0; f < 4; f++) {
    changeTexture(s, 400);
    change(s, 30);
    emit(s);
    const before = s.tex.texScattered;
    assert.notEqual(draw(s, `frame ${f}`, sortedOpts(s)), -1, `frame ${f}: keyed`);
    const tu = s.tex.texScattered - before;
    assert.equal(k.keyedStatics.pack.texUpdates, tu);
    assert.ok(tu > 300, `frame ${f}: ${tu} texture updates`);
    assert.ok(k.keyedStatics.pack.updates >= keyless && k.keyedStatics.pack.updates <= keyless + 30, `frame ${f}: ${k.keyedStatics.pack.updates} whole`);
  }
});

// E-191 step 2, DX-ONEPATH step 2: its caller registers keyed caster rows once (registerKeyedCasters: the shadow maps, at
// load), the header's LIVE word says so, and no frame changes it: drawn, or kept from before through a stretch longer
// than the two frames the word was once read within (a miss, then the frames until the one asked for), so pre-render's
// casters stay keyed rows. The programs for those rows read the statics texture, and a batch commits such rows through its
// ring with their own attributes (a stamp row's light too).
test('keyed casters: registered once in LIVE, which drawn and kept frames leave set; the caster rows go up with their own attributes', async () => {
  const s = await setup(192);
  const { keyed: k, header: h } = s;
  assignKeys(s);
  emit(s);
  assert.equal(draw(s, 'first frame', sortedOpts(s)), N);
  assert.equal(Atomics.load(h, H.LIVE), 0, 'no word before the caller draws keyed caster rows');
  assert.equal(s.split.registerKeyedCasters(), false, 'a batch not keyed registers nothing');
  assert.equal(Atomics.load(h, H.LIVE), 0);
  Atomics.store(h, H.WAYS_DRAWN, 99);
  assert.equal(k.registerKeyedCasters(), true);
  assert.equal(Atomics.load(h, H.LIVE), 1, 'registered');
  // DX-ONEPATH item 4: and the casters' records by key, a texel a key, every one the default; WAYS_DRAWN from 0.
  assert.ok(s.tex.ways !== null, "the records' texture");
  assert.equal(s.tex.ways.width, CASTER_WAYS_TEX_ROW);
  assert.ok(s.tex.ways.height * CASTER_WAYS_TEX_ROW >= KEY_ROWS, 'a texel a key');
  assert.ok(s.tex.ways.bits.every((v) => v === 0));
  assert.equal(Atomics.load(h, H.WAYS_DRAWN), 0, 'a new table takes every record that is not the default');
  // A scan's updates (the key, then the record) go into the table and up, the texture rows they span; WAYS_DRAWN moves.
  const list = new Uint32Array(3 * 5);
  list.set([7, 0x80000001, 5, 6, 8], 0);
  list.set([CASTER_WAYS_TEX_ROW + 3, 0x80000002, 9, 10, 11], 5);
  list.set([KEY_ROWS + CASTER_WAYS_TEX_ROW * 64, 1, 1, 1, 1], 10); // past the table: left out
  k.takeCasterWays(4, list, 3);
  assert.deepEqual(Array.from(k.casterWays.records.subarray(7 * 4, 8 * 4)), [0x80000001, 5, 6, 8]);
  assert.deepEqual(Array.from(k.casterWays.records.subarray((CASTER_WAYS_TEX_ROW + 3) * 4, (CASTER_WAYS_TEX_ROW + 4) * 4)), [0x80000002, 9, 10, 11]);
  assert.deepEqual(s.tex.wayUploads, [[0, 2]], 'the rows the keys span');
  assert.equal(Atomics.load(h, H.WAYS_DRAWN), 4);
  k.takeCasterWays(4, list, 1);
  assert.equal(s.tex.wayUploads.length, 1, 'a scan taken once (a buffer read again, a republished one)');
  k.takeCasterWays(5, list, 0);
  assert.equal(s.tex.wayUploads.length, 1, 'a scan with no update uploads nothing');
  assert.equal(Atomics.load(h, H.WAYS_DRAWN), 5, 'and is taken');
  emit(s);
  draw(s, 'keyed', sortedOpts(s));
  assert.equal(Atomics.load(h, H.LIVE), 1, 'a frame drawn leaves it');
  // A pack the kernel declines (no key column), then the frame asked for declined too and the wait after it: kept.
  const key = s.q.key;
  for (let f = 0; f < 4; f++) {
    emit(s);
    s.q.key = null;
    warnings(() => keep(s, `kept frame ${f}`, sortedOpts(s)));
    s.q.key = key;
    assert.equal(Atomics.load(h, H.LIVE), 1, `kept frame ${f}: still registered`);
  }
  assert.ok(k.keyedCounts.framesHeld >= 4, 'four frames kept in a row');

  const casters = new KeyedCasterRows({ capacity: 8, useWebGpu: false });
  const rows = new Float32Array(5 * GPU_KEYED_STAMP_FLOATS).map((_, i) => i + 0.25);
  const g = casters.commit(rows, 5, GPU_KEYED_STAMP_FLOATS);
  assert.equal(g.instanceCount, 5);
  assert.deepEqual(Object.keys(g.attributes).sort(), ['aInstFrame', 'aInstLight', 'aInstShadow', 'aInstSlot', 'aInstXY', 'aQuad']);
  assert.deepEqual([g.attributes.aInstSlot.offset, g.attributes.aInstFrame.offset, g.attributes.aInstShadow.offset, g.attributes.aInstLight.offset], [8, 12, 16, 32]);
  // DX-WORLD3D 1c: the shadow terms and the caster's z, one vec4.
  assert.equal(g.attributes.aInstShadow.format, 'float32x4');
  assert.equal(g.attributes.aInstXY.stride, GPU_KEYED_STAMP_FLOATS * 4);
  assert.deepEqual(Array.from(casters.data.subarray(0, rows.length)), Array.from(rows), 'the rows as given');
  assert.equal(casters.data.length, 8 * GPU_KEYED_STAMP_FLOATS, 'room for a stamp row a caster');
  const g2 = casters.commit(rows, 3, GPU_KEYED_CASTER_FLOATS);
  assert.deepEqual(Object.keys(g2.attributes).sort(), ['aInstFrame', 'aInstShadow', 'aInstSlot', 'aInstXY', 'aQuad'], 'a sun row has no light');
  assert.equal(g2.attributes.aInstXY.stride, GPU_KEYED_CASTER_FLOATS * 4);
  assert.notEqual(g2.attributes.aInstXY.buffer, g.attributes.aInstXY.buffer, 'the other ring slot');
  assert.equal(casters.commit(rows, 0, GPU_KEYED_CASTER_FLOATS), null, 'none');
  assert.equal(casters.commit(rows, 9, GPU_KEYED_CASTER_FLOATS).instanceCount, 8, 'its capacity at most');
});

// DX-GPUANIM phase 6 step 7: with `pieces`, a piece root's caster row (its frame float the root code with its layers L)
// goes up as L rows, layer j's frame word PIECE_CAST_LAYER0 + j, the rest of each copy as sent (a stamp row's lamp tile
// too), and every other row as it is; the rows grow past the capacity, which counts the rows sent; the columns pass reads
// what the commit wrote (rowsData).
test('keyed casters: a piece root\'s row goes up as a row a layer, the others as they are', async () => {
  const b = new KeyedCasterRows({ capacity: 192, useWebGpu: false });
  const f = GPU_KEYED_STAMP_FLOATS;
  const sent = 6;
  const rows = new Float32Array(sent * f).map((_, i) => i + 0.25);
  const code = (layers) => PIECE_CAST_LAYER0 + PIECE_CAST_ROOT_STEP * layers;
  // B3: the frame words (gpuQueueLayout.js KEYED_FRAME_ID): plain frames, a mirrored one, two roots.
  for (let k = 0; k < sent; k++) rows[k * f + 3] = frameWordFloat(keyedFrameWord(k * 1000 + 1, 0));
  rows[1 * f + 3] = frameWordFloat(code(3));
  rows[2 * f + 3] = frameWordFloat(keyedFrameWord(-42, 0)); // a mirrored frame
  rows[4 * f + 3] = frameWordFloat(code(255));
  const tiles = Uint16Array.of(4, 4, 7, 7, 9, 9);
  const g = b.commit(rows, sent, f, tiles, true);
  const total = 4 + 3 + 255;
  assert.equal(g.instanceCount, total, 'the plain rows and every layer');
  assert.ok(total > b.capacity || b._pieceData.length >= total * f);
  assert.equal(b.rowsData, b._pieceData, 'the columns pass reads the expanded rows');
  assert.equal(g.attributes.aInstXY.stride, f * 4);
  assert.deepEqual(Object.keys(g.attributes).sort(), ['aInstFrame', 'aInstLight', 'aInstShadow', 'aInstSlot', 'aInstXY', 'aQuad']);
  const out = b.rowsData;
  const want = [];
  for (let k = 0; k < sent; k++) {
    const c = floatFrameWord(rows[k * f + 3]);
    const layers = c >= code(1) && c < code(256) ? (c - PIECE_CAST_LAYER0) / PIECE_CAST_ROOT_STEP : 0;
    for (let j = 0; j < Math.max(layers, 1); j++) {
      const row = Array.from(rows.subarray(k * f, (k + 1) * f));
      if (layers > 0) row[3] = frameWordFloat(PIECE_CAST_LAYER0 + j);
      row[GPU_KEYED_CASTER_FLOATS + 2] = tiles[k] + 1;
      want.push(...row);
    }
  }
  assert.deepEqual(Array.from(out.subarray(0, total * f)), want);
  // The sun's rows next, through the other ring slot, the arrays kept while they hold them.
  const sun = new Float32Array(2 * GPU_KEYED_CASTER_FLOATS);
  sun[3] = frameWordFloat(code(2));
  sun[GPU_KEYED_CASTER_FLOATS + 3] = frameWordFloat(keyedFrameWord(5, 0));
  const g2 = b.commit(sun, 2, GPU_KEYED_CASTER_FLOATS, null, true);
  assert.equal(g2.instanceCount, 3);
  assert.notEqual(g2.attributes.aInstXY.buffer, g.attributes.aInstXY.buffer, 'the other ring slot');
  assert.deepEqual(Array.from(out.subarray(0, 3)), [0, 0, 0], 'the first root\'s x, y and key as sent');
  assert.deepEqual([out[3], out[GPU_KEYED_CASTER_FLOATS + 3], out[2 * GPU_KEYED_CASTER_FLOATS + 3]].map(floatFrameWord),
    [PIECE_CAST_LAYER0, PIECE_CAST_LAYER0 + 1, 5]);
  // Without the flag the rows go up as before, into its own.
  const g3 = b.commit(rows, 2, f);
  assert.equal(g3.instanceCount, 2);
  assert.equal(b.rowsData, b.data);
});
