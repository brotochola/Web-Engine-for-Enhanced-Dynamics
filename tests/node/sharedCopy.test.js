// W30: Pixi's copies out of the render-queue memory by memory.copy into a private WebAssembly.Memory
// (src/render/sharedCopy.js). The arena copies bit for bit, hands out aligned arrays until it is full, and is an
// ordinary ArrayBuffer (E-123: a batch never uploads from shared memory); a batch whose arrays live in it commits the
// same bytes as one with arrays of its own, and copies from anywhere else with TypedArray.set.
import test from 'node:test';
import assert from 'node:assert/strict';

import { createPrivateArena } from '../../src/render/sharedCopy.js';
import { InstancedSpriteBatch, SPLIT_POSE_FLOATS, SPLIT_ROW_FLOATS } from '../../src/render/instancedSpriteBatch.js';
import { TextureSource } from '../../src/vendor/pixi.min.js';
import { spriteGlslShaders } from './engineShaderSources.mjs';

// GlProgram.from probes shader precision on a canvas; Node has none, and a context of null is enough.
globalThis.document ??= { createElement: () => ({ getContext: () => null }) };
const SHADERS = spriteGlslShaders();

const sharedMemory = (pages) => new WebAssembly.Memory({ initial: pages, maximum: pages, shared: true });

test('the arena copies out of the shared memory bit for bit, into arrays of an ordinary ArrayBuffer', () => {
  const shared = sharedMemory(4);
  const arena = createPrivateArena(shared, 3 * 65536);
  assert.ok(arena, 'Node has multi-memory');
  assert.ok(!(arena.buffer instanceof SharedArrayBuffer), 'the arena is not shared');
  const a = arena.f32(1001);
  const b = arena.f32(7);
  assert.equal(a.byteOffset % 16, 0);
  assert.equal(b.byteOffset % 16, 0);
  assert.ok(b.byteOffset >= a.byteOffset + a.byteLength, 'no overlap');
  const src = new Float32Array(shared.buffer, 4096, 1001);
  const words = new Uint32Array(src.buffer, src.byteOffset, src.length);
  for (let i = 0; i < words.length; i++) words[i] = Math.imul(i + 1, 2654435761) >>> 0; // NaNs and -0 among them
  arena.copy(a.byteOffset, src.byteOffset, src.byteLength);
  assert.deepEqual(new Uint32Array(a.buffer, a.byteOffset, a.length), words);
  // Full: null, and the caller keeps an array of its own.
  assert.equal(arena.f32(3 * 65536), null);
  assert.equal(createPrivateArena(null, 1024), null, 'no shared memory, no arena');
});

test('E-676: differs names the first 16 bytes at which an arena range and a shared one differ (of 4 in the last 16)', () => {
  const shared = sharedMemory(2);
  const arena = createPrivateArena(shared, 65536);
  const a = arena.f32(1003);
  const src = new Float32Array(shared.buffer, 4096, 1003);
  const words = new Uint32Array(src.buffer, src.byteOffset, src.length);
  for (let i = 0; i < words.length; i++) words[i] = Math.imul(i + 7, 2654435761) >>> 0;
  const differs = (n) => arena.differs(a.byteOffset, src.byteOffset, n * 4);
  assert.equal(differs(1003), 0, 'nothing copied yet');
  arena.copy(a.byteOffset, src.byteOffset, src.byteLength);
  assert.equal(differs(1003), 1003 * 4, 'the same: every byte');
  assert.equal(differs(0), 0);
  words[517] ^= 1;
  assert.equal(differs(1003), 516 * 4, 'the 16 bytes holding word 517 (words 516 to 519)');
  assert.equal(differs(517), 517 * 4, 'a range that stops before it is the same');
  words[517] ^= 1;
  // In the last 16 bytes (1003 words: 1000 in whole steps, then 3), word by word; a -0 against 0 differs.
  words[1001] = 0x80000000;
  new Uint32Array(a.buffer, a.byteOffset, a.length)[1001] = 0;
  assert.equal(differs(1003), 1001 * 4);
  assert.equal(differs(1001), 1001 * 4);
});

/** A split batch with or without an arena, and the pose stream of `n` rows in a shared memory. */
function splitBatch(withArena, n) {
  const shared = sharedMemory(Math.ceil((n * 15 * 4 * 2) / 65536) + 2);
  const arena = withArena ? createPrivateArena(shared, n * 17 * 4 + 4096) : null;
  const copies = { count: 0 };
  if (arena) {
    const copy = arena.copy;
    arena.copy = (dst, src, len) => {
      copies.count++;
      copy(dst, src, len);
    };
  }
  const statics = { maxSize: 16384, make: (bits, width, height, label) => new TextureSource({ width, height, label }), upload() {}, scatter() {} };
  const batch = new InstancedSpriteBatch({ capacity: n, label: 'w30', split: true, useWebGpu: false, shaders: SHADERS, arena, statics });
  const pose = new Float32Array(shared.buffer, 64, n * SPLIT_POSE_FLOATS);
  const fill = (v, seed) => {
    const u = new Uint32Array(v.buffer, v.byteOffset, v.length);
    for (let i = 0; i < u.length; i++) u[i] = Math.imul(i + seed, 2246822519) >>> 0;
  };
  fill(pose, 1);
  return { batch, arena, pose, copies };
}

const bytes = (v, n) => Buffer.from(v.buffer, v.byteOffset, n * 4);

test('a batch in the arena copies its pose stream in as a batch with arrays of its own does', () => {
  const n = 5000;
  const plain = splitBatch(false, n);
  const inArena = splitBatch(true, n);
  assert.equal(inArena.batch.data.buffer, inArena.arena.buffer, 'the pose stream lives in the arena');
  for (const k of [plain, inArena]) {
    k.batch._arena.copyIn(k.batch.data, k.pose, (n - 3) * SPLIT_ROW_FLOATS);
  }
  assert.equal(inArena.copies.count, 1, 'by memory.copy');
  assert.deepEqual(bytes(inArena.batch.data, (n - 3) * SPLIT_ROW_FLOATS), bytes(plain.batch.data, (n - 3) * SPLIT_ROW_FLOATS));
  // A source outside the shared memory: TypedArray.set, the same bytes.
  const elsewhere = Float32Array.from({ length: 40 }, (_, i) => i * 0.5 - 3);
  inArena.batch._arena.copyIn(inArena.batch.data, elsewhere, 40);
  assert.equal(inArena.copies.count, 1, 'not by memory.copy');
  assert.deepEqual(Array.from(inArena.batch.data.subarray(0, 40)), Array.from(elsewhere));
});
