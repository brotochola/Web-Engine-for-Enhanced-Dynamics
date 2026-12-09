import test from 'node:test';
import assert from 'node:assert/strict';

import { GPU_GBUF_FLOATS, GPU_INDEXED_SLOT_FLOATS, GPU_SPACE_WORLD, makePackContext } from '../../src/render/gpuQueueLayout.js';
import {
  GPU_KEYED_CHANGED, GPU_KEYED_HELD_TEX_WORDS, GPU_KEYED_HELD_WORDS, GPU_KEYED_KEY_WORD, GPU_KEYED_PARTICLE_HELD_WORDS, keyedParticleHeldBytes,
  GPU_KEYED_ROW_WORDS,
  GPU_KEYED_TEX_ONLY, GPU_KEYED_TEX_WORDS, bindGpuPack, keyedExtraWords, keyedMarksBytes, packKeyedRowsByRowWasm,
  resetKeyedHeld,
} from '../../src/render/gpuPackClient.js';

// N-521: with the keyed CPU particles' short held words (keyed.particleHeldByte), the keyed pack compares four marked
// particle rows at once against them and takes those that stand still out of its marks (gpuPack.c particle_prefilter),
// and sends the rest as before. These tests hold it to the pack without them: the same updates, texture updates, slots,
// held words and results, frame after frame, and the short held words always what the held words say. A keyed particle
// row is in a particle's form (anchors 0.5, no tiles: preRenderEmit.c particle_row), which the prefilter does not read.

const N = 4096;
const ENTITIES = 1500;
const DECORATIONS = 200;
// The keyed particle slots' keys, past the entities and the decorations (renderQueueMemory.js keyedKeys).
const P_BASE = ENTITIES + DECORATIONS;
const P_KEYS = 6000;
const KEY_BASE = P_BASE + P_KEYS;
const HELD_KEYS = KEY_BASE + N;
const KEY_NONE = 0xffffffff;
const KEY_FLAGS = (GPU_KEYED_CHANGED | GPU_KEYED_TEX_ONLY) >>> 0;
const HALF = 0x3f000000;
const ANIM_RECORD = 0x80000000;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Alphas around packed_tint's rounding (a * 255 + 0.5 near a whole number) and out of [0, 1].
const ALPHAS = [NaN, -0.5, -0, 0, 1, 1.7, 0.5 / 255, 1.5 / 255, 127.5 / 255, 254.5 / 255, Math.fround(0.5 / 255) * 1.0000001];
// Textures whose float rounds (past 2^24) and the ends.
const TEXTURES = [0, 1, 16777216, 16777217, 16777219, 4294967295, 2147483649];

function particleStatics(q, i, rng) {
  q.scaleX[i] = rng() < 0.03 ? 0 : rng() * 2;
  q.scaleY[i] = rng() < 0.03 ? 0 : rng() * 2;
  q.alpha[i] = rng() < 0.2 ? ALPHAS[(rng() * ALPHAS.length) | 0] : rng();
  q.tint[i] = (rng() * 0xffffffff) >>> 0;
  q.textureId[i] = rng() < 0.1 ? TEXTURES[(rng() * TEXTURES.length) | 0] : (rng() * 65535) | 0;
  q.anchorX[i] = 0.5;
  q.anchorY[i] = 0.5;
  q.tileMulX[i] = 0;
  q.tileMulY[i] = 0;
  q.tileOffsetU[i] = 0;
  q.tileOffsetV[i] = 0;
}

/**
 * A queue of N rows: entities first (marked, texture-only, records), then particle rows by ascending slot (gaps, the
 * odd entity among them, a key twice, a texture-only mark), then rows without a key and
 * keys past keyBase. `short`: the pack gets the particles' short held words. `opts.particleRecords`: the particles'
 * keys may carry records too (recordKeys past them). `opts.gbuf`: the G-buffer words ('words', 'statics', or 'wide':
 * statics with more entities than the particles' first key, so particle keys under them have a slot word).
 */
async function setup(seed, short, opts) {
  const memory = new WebAssembly.Memory({ initial: 128, maximum: 8192, shared: true });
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
    repeatX: alloc(Uint16Array, N), repeatY: alloc(Uint16Array, N), tileMulX: f32(), tileMulY: f32(),
    tileOffsetU: alloc(Uint32Array, N), tileOffsetV: alloc(Uint32Array, N),
    shadowH: f32(), shadowOffX: f32(), shadowOffY: f32(), type: alloc(Uint8Array, N), key: alloc(Uint32Array, N),
    animStart: alloc(Uint32Array, N), animWord: alloc(Uint32Array, N),
  };
  const kind = new Uint8Array(N); // 0 entity, 1 particle, 2 keyless
  let slot = 0;
  for (let i = 0; i < N; i++) {
    q.x[i] = (rng() - 0.5) * 9000;
    q.y[i] = (rng() - 0.5) * 9000;
    q.rotC[i] = 1;
    q.type[i] = 1;
    const tail = i >= N - 150;
    const entity = !tail && (i < 300 || rng() < 0.03);
    if (tail) {
      kind[i] = 2;
      q.key[i] = rng() < 0.5 ? KEY_NONE : KEY_BASE + ((rng() * 100) | 0);
      particleStatics(q, i, rng);
    } else if (entity) {
      kind[i] = 0;
      q.scaleX[i] = rng() * 3;
      q.scaleY[i] = rng() * 3;
      q.alpha[i] = rng();
      q.tint[i] = (rng() * 0xffffffff) >>> 0;
      q.textureId[i] = (rng() * 65535) | 0;
      q.anchorX[i] = rng() < 0.3 ? 0.5 : rng();
      q.anchorY[i] = rng() < 0.3 ? 0.5 : rng();
      const e = (rng() * ENTITIES) | 0;
      const c = rng();
      q.key[i] = c < 0.3 ? (e | GPU_KEYED_CHANGED) >>> 0 : c < 0.4 ? (e | KEY_FLAGS) >>> 0 : e;
      if (rng() < 0.3) {
        q.animWord[i] = (ANIM_RECORD | ((7 + i) << 16) | 0x2244) >>> 0;
        q.animStart[i] = rng() < 0.2 ? 0 : 12345 + i;
      }
    } else {
      kind[i] = 1;
      const twice = rng() < 0.01 && i > 0 && kind[i - 1] === 1;
      if (twice) {
        // The key of the row before, with its statics (one row of statics a key a frame) or, rarely, others.
        const k = (q.key[i - 1] & ~KEY_FLAGS) >>> 0;
        q.key[i] = (k | GPU_KEYED_CHANGED) >>> 0;
        if (rng() < 0.7) {
          for (const c of ['scaleX', 'scaleY', 'alpha', 'tint', 'textureId', 'anchorX', 'anchorY', 'tileMulX', 'tileMulY',
            'tileOffsetU', 'tileOffsetV']) q[c][i] = q[c][i - 1];
        } else {
          particleStatics(q, i, rng);
        }
      } else {
        slot += rng() < 0.4 ? 2 : 1;
        q.key[i] = ((P_BASE + slot) | (rng() < 0.01 ? KEY_FLAGS : GPU_KEYED_CHANGED)) >>> 0;
        particleStatics(q, i, rng);
      }
      // A record word on a few particle rows (one only where their keys are under recordKeys).
      if (rng() < 0.05) {
        q.animWord[i] = (ANIM_RECORD | 0x1234) >>> 0;
        q.animStart[i] = rng() < 0.3 ? 0 : 777;
      }
    }
  }
  if (P_BASE + slot >= KEY_BASE) throw new Error('the particle slots run past their keys');
  const order = alloc(Uint32Array, N);
  for (let i = 0; i < N; i++) order[i] = i;
  const rows = alloc(Uint32Array, N);
  const slots = alloc(Float32Array, N * GPU_INDEXED_SLOT_FLOATS);
  const updates = alloc(Uint32Array, N * GPU_KEYED_ROW_WORDS);
  const texUpdates = alloc(Uint32Array, N * GPU_KEYED_TEX_WORDS);
  const held = alloc(Uint32Array, HELD_KEYS * GPU_KEYED_HELD_WORDS);
  const heldTex = alloc(Uint32Array, HELD_KEYS * GPU_KEYED_HELD_TEX_WORDS);
  const marks = alloc(Uint32Array, keyedMarksBytes(N) / 4);
  const extra = alloc(Uint32Array, keyedExtraWords(HELD_KEYS));
  const pheld = alloc(Uint32Array, keyedParticleHeldBytes(P_KEYS) / 4);
  const gbufEntities = opts.gbuf === 'wide' ? P_BASE + 600 : ENTITIES;
  const gbufOut = alloc(Float32Array, N * GPU_GBUF_FLOATS);
  const gbufFlags = alloc(Uint8Array, gbufEntities);
  const gbufSelf = alloc(Uint8Array, gbufEntities);
  for (let e = 0; e < gbufEntities; e++) {
    gbufFlags[e] = (rng() * 256) | 0;
    gbufSelf[e] = (rng() * 256) | 0;
  }
  const tableByte = (top = (top + 63) & ~63);
  top += 4 * 32 * 4;
  const indexByte = (top = (top + 63) & ~63);
  top += N * 4;
  const particlesByte = (top = (top + 63) & ~63);
  top += 16 + 16 * 8;
  if (top > buf.byteLength) throw new Error('the test memory is too small');
  const b = await bindGpuPack(memory, { tableByte, tableSlots: 4, indexByte, indexCap: N, particlesByte });
  const keyed = {
    keyBase: KEY_BASE, updatesByte: updates.byteOffset, updates: 0,
    texUpdatesByte: opts.texOn ? texUpdates.byteOffset : 0, texUpdates: 0,
    heldByte: held.byteOffset, heldKeys: HELD_KEYS, heldTexByte: opts.apart ? heldTex.byteOffset : 0,
    marksByte: marks.byteOffset, markRows: N, extraByte: extra.byteOffset, recordLimit: 4294967295,
    recordKeys: opts.particleRecords ? KEY_BASE : ENTITIES,
    particleHeldByte: short ? pheld.byteOffset : 0, particleKeyBase: short ? P_BASE : 0, particleKeys: short ? P_KEYS : 0,
  };
  if (opts.gbuf) {
    keyed.gbufOut = gbufOut;
    keyed.gbufFlags = gbufFlags;
    keyed.gbufSelf = gbufSelf;
    keyed.gbufStatics = opts.gbuf !== 'words';
  }
  resetKeyedHeld(buf, keyed);
  return { rng, q, b, kind, order, rows, slots, updates, texUpdates, held, heldTex, extra, pheld, gbufOut, keyed };
}

/** The pack's whole output and state after a frame. */
function packFrame(s, opts, cap) {
  const n = packKeyedRowsByRowWasm(s.b, s.q, makePackContext(s.q, opts, cap, {}), s.rows, s.slots, s.keyed, cap);
  return {
    n,
    ups: Uint32Array.from(s.updates.subarray(0, s.keyed.updates * GPU_KEYED_ROW_WORDS)),
    texs: Uint32Array.from(s.texUpdates.subarray(0, s.keyed.texUpdates * GPU_KEYED_TEX_WORDS)),
    rows: Uint32Array.from(s.rows.subarray(0, cap)),
    slots: Uint32Array.from(new Uint32Array(s.slots.buffer, s.slots.byteOffset, cap * GPU_INDEXED_SLOT_FLOATS)),
    // The results' words but the short held words' own (in: their byte, first key and keys, which the two packs differ in).
    extra: Uint32Array.from(s.extra).fill(0, 5, 8),
    gbuf: s.keyed.gbufWritten ? Uint32Array.from(new Uint32Array(s.gbufOut.buffer, s.gbufOut.byteOffset, cap * GPU_GBUF_FLOATS)) : null,
    gbufChanged: s.keyed.gbufChanged,
  };
}

const firstDiff = (a, b) => a.findIndex((w, j) => w !== b[j]);

/** Whether particle key r's short held words hold (its bit, after the words). */
const shortHolds = (s, r) => ((s.pheld[P_KEYS * GPU_KEYED_PARTICLE_HELD_WORDS + (r >>> 5)] >>> (r & 31)) & 1) === 1;

/**
 * Each particle key whose bit says its short held words hold: the held words hold a particle's statics, and the short
 * words are theirs (gpuPack.c particle_prefilter). Returns those keys.
 */
function checkShortHeld(s, label) {
  const apart = s.keyed.heldTexByte > 0;
  let held = 0;
  for (let r = 0; r < P_KEYS; r++) {
    if (!shortHolds(s, r)) continue;
    const k = P_BASE + r;
    const h = k * GPU_KEYED_HELD_WORDS;
    const H = s.held;
    const tex = apart ? s.heldTex[2 * k] : H[h + 6];
    const w4 = apart ? s.heldTex[2 * k + 1] : H[h + 4];
    const particle = H[h + 2] === HALF && H[h + 3] === HALF && w4 === 0 && H[h + 7] === 0
      && H[h + 8] === 0 && H[h + 9] === 0 && H[h + 10] === 0 && H[h + 11] === 0;
    const want = [H[h], H[h + 1], H[h + 5], tex];
    const got = Array.from(s.pheld.subarray(r * 4, r * 4 + 4));
    if (!particle) assert.fail(`${label}: key ${k}'s short held words hold where its held words are no particle's`);
    if (got.some((w, j) => w !== want[j])) {
      assert.fail(`${label}: key ${k}'s short held words ${got} where the held words say ${want}`);
    }
    held++;
  }
  return held;
}

/** One frame's changes, the same on every queue that `rng` drives in step. */
function changeFrame(s, rng, frame) {
  const q = s.q;
  for (let i = 0; i < N; i++) {
    if (s.kind[i] === 2) continue;
    const r = rng();
    const v = rng();
    if (s.kind[i] === 0) {
      q.key[i] = (q.key[i] & ~KEY_FLAGS) >>> 0;
      if (r < 0.05) {
        q.textureId[i] = (q.textureId[i] + 1) & 0xffff;
        q.key[i] = (q.key[i] | KEY_FLAGS) >>> 0;
      } else if (r < 0.1) {
        q.scaleX[i] = v * 3;
        q.key[i] = (q.key[i] | GPU_KEYED_CHANGED) >>> 0;
      } else if (r < 0.15) {
        q.key[i] = (q.key[i] | GPU_KEYED_CHANGED) >>> 0;
      }
      continue;
    }
    // A particle's row is always marked; most hold still.
    if (r < 0.12) q.alpha[i] = v < 0.15 ? ALPHAS[(v * 1000) % ALPHAS.length | 0] : v;
    else if (r < 0.15) q.scaleY[i] = v * 2;
    else if (r < 0.18) q.textureId[i] = v < 0.2 ? TEXTURES[(v * 1000) % TEXTURES.length | 0] : (v * 65535) | 0;
    else if (r < 0.19) q.tint[i] = (v * 0xffffffff) >>> 0;
    else if (r < 0.197) q.animWord[i] = q.animWord[i] ? 0 : (ANIM_RECORD | 0x99) >>> 0;
  }
  // A run of particles fading together (an emitter's).
  if (frame % 4 === 1) {
    const at = 400 + ((rng() * 3000) | 0);
    for (let i = at; i < at + 64; i++) if (s.kind[i] === 1) q.alpha[i] = Math.fround(q.alpha[i] * 0.9);
  }
}

const FORMS = [];
for (const texOn of [true, false]) {
  for (const apart of [true, false]) FORMS.push({ texOn, apart });
}
FORMS.push({ texOn: true, apart: true, particleRecords: true });
FORMS.push({ texOn: true, apart: true, gbuf: 'words' });
FORMS.push({ texOn: true, apart: true, gbuf: 'statics' });
FORMS.push({ texOn: true, apart: false, gbuf: 'wide' });

test('N-521: the keyed pack with the particles\' short held words sends what it sends without them, over random frames', async () => {
  for (const form of FORMS) {
    const name = JSON.stringify(form);
    const plain = await setup(521, false, form);
    const short = await setup(521, true, form);
    const rngs = [mulberry32(0x5210), mulberry32(0x5210)];
    let sent = 0;
    let shortHeld = 0;
    for (let frame = 0; frame < 36; frame++) {
      [plain, short].forEach((s, k) => {
        changeFrame(s, rngs[k], frame);
        if (frame === 12) resetKeyedHeld(s.b.buffer, s.keyed, true);
        if (frame === 24) resetKeyedHeld(s.b.buffer, s.keyed);
        // Some frames list fewer records than they send (the rest into the held words alone).
        s.keyed.recordLimit = frame % 5 === 2 ? 40 : 4294967295;
        // Some frames' marks cover only the first rows: the rest of the marked rows go in the draw-order loop.
        s.keyed.markRows = frame % 7 === 4 ? 2100 : N;
        if (frame === 30) {
          for (let i = N - 1; i > 0; i--) {
            const j = (i * 7919) % (i + 1);
            const t = s.order[i];
            s.order[i] = s.order[j];
            s.order[j] = t;
          }
        }
      });
      const cap = frame % 9 === 5 ? 3210 : N;
      const out = [plain, short].map((s) => {
        const opts = frame >= 30 ? { space: GPU_SPACE_WORLD, indices: s.order, indexCount: N, type: s.q.type }
          : { space: GPU_SPACE_WORLD, type: s.q.type };
        return packFrame(s, opts, cap);
      });
      const label = `${name}, frame ${frame}`;
      assert.equal(out[1].n, out[0].n, `${label}: rows`);
      for (const k of ['ups', 'texs', 'rows', 'slots', 'extra']) {
        assert.equal(out[1][k].length, out[0][k].length, `${label}: ${k}' length`);
        assert.equal(firstDiff(out[1][k], out[0][k]), -1, `${label}: the same ${k}`);
      }
      assert.equal(out[1].gbufChanged, out[0].gbufChanged, `${label}: the G-buffer words' change`);
      if (out[0].gbuf) assert.equal(firstDiff(out[1].gbuf, out[0].gbuf), -1, `${label}: the same G-buffer words`);
      assert.equal(firstDiff(short.held, plain.held), -1, `${label}: the same held words`);
      assert.equal(firstDiff(short.heldTex, plain.heldTex), -1, `${label}: the same held texture words`);
      shortHeld = checkShortHeld(short, label);
      sent += out[0].ups.length / GPU_KEYED_ROW_WORDS + out[0].texs.length / GPU_KEYED_TEX_WORDS;
    }
    assert.ok(sent > 5000, `${name}: the frames send (${sent})`);
    assert.ok(shortHeld > 1500, `${name}: most particle keys' short held words hold their statics (${shortHeld})`);
  }
});

// The short held words decide a quad of still particle rows: where they say the rows' statics while the held words do
// not (a state the pack never leaves them in), the rows send nothing; with the held words saying it too, the same.
test('N-521: four still particle rows that the short held words match go up no more', async () => {
  const s = await setup(522, true, { texOn: true, apart: true });
  const opts = { space: GPU_SPACE_WORLD, type: s.q.type };
  packFrame(s, opts, N);
  const again = packFrame(s, opts, N);
  // Four rows at the start of a word of the marks (so the pack takes them as one quad), all particles in a particle's
  // form, with keys that ascend and that no other row has.
  const rowsOf = new Map();
  for (let i = 0; i < N; i++) {
    const k = (s.q.key[i] & ~KEY_FLAGS) >>> 0;
    rowsOf.set(k, (rowsOf.get(k) || 0) + 1);
  }
  let quad = -1;
  for (let i = 320; i + 3 < N - 150 && quad < 0; i += 32) {
    let all = true;
    for (let j = i; j < i + 4; j++) {
      const k = (s.q.key[j] & ~KEY_FLAGS) >>> 0;
      all = all && s.kind[j] === 1 && (s.q.key[j] & GPU_KEYED_TEX_ONLY) === 0 && s.q.anchorX[j] === 0.5 && s.q.anchorY[j] === 0.5
        && s.q.tileMulX[j] === 0 && s.q.tileMulY[j] === 0 && s.q.tileOffsetU[j] === 0 && s.q.tileOffsetV[j] === 0
        && rowsOf.get(k) === 1 && (j === i || k > ((s.q.key[j - 1] & ~KEY_FLAGS) >>> 0));
    }
    if (all) quad = i;
  }
  assert.ok(quad >= 0, 'a quad of particle rows');
  const keys = [0, 1, 2, 3].map((j) => (s.q.key[quad + j] & ~KEY_FLAGS) >>> 0);
  // Still: nothing for them.
  const sentKeys = (out) => new Set(Array.from({ length: out.ups.length / GPU_KEYED_ROW_WORDS }, (_, u) => out.ups[u * GPU_KEYED_ROW_WORDS + GPU_KEYED_KEY_WORD]));
  assert.ok(keys.every((k) => !sentKeys(again).has(k)), 'still rows send nothing');
  // The held words of the four lose their scale (as statics made again would), the short ones still match: nothing.
  for (const k of keys) s.held[k * GPU_KEYED_HELD_WORDS] = 0x12345;
  const skipped = packFrame(s, opts, N);
  assert.ok(keys.every((k) => !sentKeys(skipped).has(k)), 'the short held words decide the quad');
  // One of the four changes its scale: that row goes up, by keyed_send, and its short held words take the new scale.
  s.q.scaleX[quad + 2] = 9.5;
  const one = packFrame(s, opts, N);
  const got = sentKeys(one);
  assert.ok(got.has(keys[2]), 'the changed row goes up');
  assert.ok(!got.has(keys[0]) && !got.has(keys[1]) && !got.has(keys[3]), 'the rest of the four do not');
  assert.ok(shortHolds(s, keys[2] - P_BASE), 'its short held words hold');
  assert.equal(s.pheld[(keys[2] - P_BASE) * 4], new Uint32Array(Float32Array.of(9.5).buffer)[0], 'with the new scale');
  // Still again: nothing for the four.
  const still = packFrame(s, opts, N);
  assert.ok(keys.every((k) => !sentKeys(still).has(k)), 'the four still send nothing');
  // Marks that do not cover the queue: the pack goes without them and leaves none holding.
  s.keyed.markRows = N - 1;
  packFrame(s, opts, N);
  assert.ok(keys.every((k) => !shortHolds(s, k - P_BASE)), 'none holds after a pack without them');
});

// A run of frames where every particle's statics change (tweens): the pack stops comparing them for a while (the state
// word after the bits), sending what it sends without them, and compares them again once they stand still.
test('N-521: frames where every particle changes leave the compare off, then still ones take it back', async () => {
  const form = { texOn: true, apart: true };
  const plain = await setup(523, false, form);
  const short = await setup(523, true, form);
  const opts = { space: GPU_SPACE_WORLD };
  const stateWord = (s) => s.pheld[keyedParticleHeldBytes(P_KEYS) / 4 - 1];
  let sparse = 0;
  let skipped = false;
  for (let frame = 0; frame < 90; frame++) {
    const out = [plain, short].map((s) => {
      if (frame >= 3 && frame < 40) {
        for (let i = 0; i < N; i++) if (s.kind[i] === 1) s.q.alpha[i] = Math.fround(((i * 7 + frame * 13) % 251) / 251);
      }
      return packFrame(s, { ...opts, type: s.q.type }, N);
    });
    const label = `frame ${frame}`;
    for (const k of ['ups', 'texs', 'rows', 'slots', 'extra']) {
      assert.equal(firstDiff(out[1][k], out[0][k]), -1, `${label}: the same ${k}`);
    }
    assert.equal(firstDiff(short.held, plain.held), -1, `${label}: the same held words`);
    checkShortHeld(short, label);
    if (frame >= 5 && frame < 40 && stateWord(short) > 1) sparse++;
    if (frame >= 80) skipped = skipped || checkShortHeld(short, label) > 1500;
  }
  assert.ok(sparse > 20, `the compare stays off while every particle changes (${sparse} frames)`);
  assert.ok(skipped, 'still particles are compared again');
});
