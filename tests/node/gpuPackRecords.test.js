// DX-GPUANIM phase 4: a keyed queue row that carries an animation record (renderQueueLayout's animStart and animWord,
// written by the emit; src/render/animRecord.js) sends it as its statics' words 4 and 6, so the GPU picks its frame:
// - a full mark sends the record in the row's update;
// - a texture-only mark sends the record words alone (a texture update: the row, word 4, word 6), and nothing when the
//   statics already hold them (the held words, E-492, with the dense pair a key, E-361);
// - a full mark whose words 4 and 6 alone differ goes up as a texture update too;
// - a row without a record sends 0 and its texture, as before;
// - only the keys under `recordKeys` (the entities') carry records: the emit writes a row's record words with its mark
//   only, so any other row's slot may hold a stale one, which the pack ignores;
// - the keyed caster scan gives every row its own frame (the texture column + 1, signed as its scale's x), so the
//   shadow maps never read a record.
import test from 'node:test';
import assert from 'node:assert/strict';

import { GPU_INDEXED_SLOT_FLOATS, GPU_KEYED_CASTER_FLOATS, GPU_POSE_FLOATS, makePackContext } from '../../src/render/gpuQueueLayout.js';
import {
  GPU_KEYED_CHANGED, GPU_KEYED_HELD_TEX_WORDS, GPU_KEYED_HELD_WORDS, GPU_KEYED_KEY_WORD, GPU_KEYED_ROW_WORDS,
  GPU_KEYED_TEX_ONLY, GPU_KEYED_TEX_WORDS, bindGpuPack, keyedMarksBytes, packKeyedCastersScanWasm, packKeyedRowsWasm,
  resetKeyedHeld,
} from '../../src/render/gpuPackClient.js';
import { ANIM_LOOP, ANIM_RECORD } from '../../src/render/animRecord.js';

const N = 64;
const KEY_BASE = 1000;
const HELD_KEYS = KEY_BASE + N;
const KEY_NONE = 0xffffffff;

async function setup() {
  const memory = new WebAssembly.Memory({ initial: 32, maximum: 256, shared: true });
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
    count: N, x: f32(), y: f32(), scaleX: f32(), scaleY: f32(), rotC: f32(), rotS: f32(), alpha: f32(),
    tint: alloc(Uint32Array, N), textureId: alloc(Uint16Array, N), anchorX: f32(), anchorY: f32(),
    repeatX: alloc(Uint16Array, N), repeatY: alloc(Uint16Array, N), tileMulX: f32(), tileMulY: f32(),
    tileOffsetU: alloc(Uint32Array, N), tileOffsetV: alloc(Uint32Array, N),
    shadowH: f32(), shadowOffX: f32(), shadowOffY: f32(), type: alloc(Uint8Array, N), key: alloc(Uint32Array, N),
    animStart: alloc(Uint32Array, N), animWord: alloc(Uint32Array, N),
  };
  for (let i = 0; i < N; i++) {
    q.scaleX[i] = i % 5 === 0 ? -1.5 : 1.5;
    q.scaleY[i] = 1;
    q.alpha[i] = 1;
    q.tint[i] = 0xffffff;
    q.textureId[i] = 100 + i;
    q.anchorX[i] = 0.5;
    q.anchorY[i] = 1;
    q.shadowH[i] = 1;
    q.key[i] = (i | GPU_KEYED_CHANGED) >>> 0;
    // Even rows carry a record (clip 7 + i, a rate's half bits, a start and the loop bit on every fourth).
    if (i % 2 === 0) {
      q.animWord[i] = (ANIM_RECORD | ((7 + i) << 16) | 0x2244) >>> 0;
      q.animStart[i] = (12345 + i) | (i % 4 === 0 ? ANIM_LOOP : 0);
    }
  }
  const pose = alloc(Float32Array, N * GPU_POSE_FLOATS);
  const slots = alloc(Float32Array, N * GPU_INDEXED_SLOT_FLOATS);
  const updates = alloc(Uint32Array, N * GPU_KEYED_ROW_WORDS);
  const texUpdates = alloc(Uint32Array, N * GPU_KEYED_TEX_WORDS);
  const held = alloc(Uint32Array, HELD_KEYS * GPU_KEYED_HELD_WORDS);
  const heldTex = alloc(Uint32Array, HELD_KEYS * GPU_KEYED_HELD_TEX_WORDS);
  const marks = alloc(Uint32Array, keyedMarksBytes(N) / 4);
  const casters = alloc(Float32Array, N * GPU_KEYED_CASTER_FLOATS);
  const tableByte = (top = (top + 63) & ~63);
  top += 4 * 32 * 4;
  const indexByte = (top = (top + 63) & ~63);
  top += N * 4;
  const particlesByte = (top = (top + 63) & ~63);
  top += 16 + 16 * 8;
  const b = await bindGpuPack(memory, { tableByte, tableSlots: 4, indexByte, indexCap: N, particlesByte, inverseByte: 0 });
  const keyed = {
    keyBase: KEY_BASE, updatesByte: updates.byteOffset, updates: 0, texUpdatesByte: texUpdates.byteOffset, texUpdates: 0,
    heldByte: held.byteOffset, heldKeys: HELD_KEYS, heldTexByte: heldTex.byteOffset, marksByte: marks.byteOffset, markRows: N,
    // The entities' keys carry records (row i's key is i, all under it).
    recordKeys: KEY_BASE,
  };
  resetKeyedHeld(b.buffer, keyed);
  const pack = () => packKeyedRowsWasm(b, q, makePackContext(q, {}, N, {}), pose, slots, keyed, N);
  return { b, q, keyed, updates, texUpdates, held, heldTex, casters, pack };
}

const texBits = (t) => new Uint32Array(Float32Array.of(t).buffer)[0];

test('DX-GPUANIM phase 4: a full mark sends a record row\'s record as words 4 and 6, a texture row 0 and its texture', async () => {
  const s = await setup();
  assert.equal(s.pack(), N);
  assert.equal(s.keyed.updates, N, 'every row marked: an update each');
  for (let u = 0; u < N; u++) {
    const at = u * GPU_KEYED_ROW_WORDS;
    const i = s.updates[at + GPU_KEYED_KEY_WORD];
    const record = i % 2 === 0;
    assert.equal(s.updates[at + 4], record ? s.q.animStart[i] : 0, `row ${i}: word 4`);
    assert.equal(s.updates[at + 6], record ? s.q.animWord[i] : texBits(100 + i), `row ${i}: word 6`);
    // The dense pair holds them: word 6, then word 4.
    assert.equal(s.heldTex[2 * i], s.updates[at + 6], `row ${i}: held word 6`);
    assert.equal(s.heldTex[2 * i + 1], s.updates[at + 4], `row ${i}: held word 4`);
  }
});

test('DX-GPUANIM phase 4: a record that changed goes up as its words 4 and 6 alone; one the statics hold, not at all', async () => {
  const s = await setup();
  s.pack();
  // Texture-only marks: rows 0 and 2 re-anchored (their records changed), row 4 unchanged, row 1 a texture row's frame.
  for (let i = 0; i < N; i++) s.q.key[i] = i;
  for (const i of [0, 2, 4, 1]) s.q.key[i] = (i | GPU_KEYED_CHANGED | GPU_KEYED_TEX_ONLY) >>> 0;
  s.q.animStart[0] = 777;
  s.q.animWord[2] = (s.q.animWord[2] & ~0xffff) | 0x1111;
  s.q.textureId[1] = 999;
  assert.equal(s.pack(), N);
  assert.equal(s.keyed.updates, 0, 'no full update');
  const sent = [];
  for (let t = 0; t < s.keyed.texUpdates; t++) sent.push([...s.texUpdates.subarray(t * GPU_KEYED_TEX_WORDS, (t + 1) * GPU_KEYED_TEX_WORDS)]);
  assert.deepEqual(sent.sort((a, b) => a[0] - b[0]), [
    [0, 777, s.q.animWord[0]],
    [1, 0, texBits(999)],
    [2, s.q.animStart[2], s.q.animWord[2]],
  ], 'the changed records and the texture row\'s frame; row 4 holds its record already');
  assert.equal(s.heldTex[1], 777, 'the held word 4 takes the sent start');
  // A full mark whose words 4 and 6 alone differ: a texture update too.
  for (let i = 0; i < N; i++) s.q.key[i] = i;
  s.q.key[6] = (6 | GPU_KEYED_CHANGED) >>> 0;
  s.q.animStart[6] = 4242;
  s.pack();
  assert.equal(s.keyed.updates, 0);
  assert.equal(s.keyed.texUpdates, 1);
  assert.deepEqual([...s.texUpdates.subarray(0, 3)], [6, 4242, s.q.animWord[6]]);
});

test('DX-GPUANIM phase 4: a key at or past recordKeys sends 0 and its texture, whatever its record words hold', async () => {
  const s = await setup();
  s.keyed.recordKeys = 32;
  assert.equal(s.pack(), N);
  assert.equal(s.keyed.updates, N);
  for (let u = 0; u < N; u++) {
    const at = u * GPU_KEYED_ROW_WORDS;
    const i = s.updates[at + GPU_KEYED_KEY_WORD];
    const record = i % 2 === 0 && i < 32;
    assert.equal(s.updates[at + 4], record ? s.q.animStart[i] : 0, `row ${i}: word 4`);
    assert.equal(s.updates[at + 6], record ? s.q.animWord[i] : texBits(100 + i), `row ${i}: word 6`);
  }
  // No record keys at all: every row its texture.
  resetKeyedHeld(s.b.buffer, s.keyed);
  s.keyed.recordKeys = 0;
  s.pack();
  for (let u = 0; u < N; u++) {
    const at = u * GPU_KEYED_ROW_WORDS;
    const i = s.updates[at + GPU_KEYED_KEY_WORD];
    assert.equal(s.updates[at + 4], 0, `row ${i}: word 4`);
    assert.equal(s.updates[at + 6], texBits(100 + i), `row ${i}: word 6`);
  }
});

test('DX-GPUANIM phase 4: the keyed caster scan gives every row its own frame, signed as its scale\'s x', async () => {
  const s = await setup();
  for (let i = 0; i < N; i++) s.q.key[i] = i;
  s.q.key[N - 1] = KEY_NONE >>> 0;
  s.q.shadowH[N - 1] = 0;
  const n = packKeyedCastersScanWasm(s.b, s.q, N, s.casters, KEY_BASE, N);
  assert.equal(n, N - 1);
  for (let c = 0; c < n; c++) {
    const i = s.casters[c * GPU_KEYED_CASTER_FLOATS + 2];
    const frame = s.casters[c * GPU_KEYED_CASTER_FLOATS + 3];
    const want = (100 + i + 1) * (s.q.scaleX[i] < 0 ? -1 : 1);
    assert.equal(frame, want, `caster row of entity ${i}`);
  }
});
