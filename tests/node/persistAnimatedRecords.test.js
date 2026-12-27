// E-727: the GPU picks the frame of an animation record (src/render/animRecord.js) from the clock, so a persist frame whose
// clocks moved such sprites to another frame, or that repaired in its buffer the frames they moved to in the other one, has
// no key to mark: the walk over every key stays out of it. The CPU still writes what its own readers use of those frames
// (the queue's texture, the sprite's frame, last texture and bounds), a sprite whose frame the CPU gives is written and
// marked among them, and Pixi's statics, fed by the marks alone, hold every drawn sprite's record or texture.
import test from 'node:test';
import assert from 'node:assert/strict';

import { bootEmitWorker } from '../helpers/preRenderEmitBoot.mjs';
import { animRecordTexture, isAnimRecord } from '../reference/animRecord.mjs';
import { SpriteRenderer, startAnimationAt } from '../../src/components/spriteRenderer.js';
import { Transform } from '../../src/components/transform.js';
import { Layer } from '../../src/core/layer.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { ANIM_CLIP_MAX } from '../../src/render/animRecord.js';
import { computeBufferSize } from '../../src/render/renderQueueLayout.js';
import { clockFrame, clockRate, clockTime, clockUnits } from '../../src/util/animationClock.js';
import { PIXI_KEYED_HEADER } from '../../src/util/wasmMemoryMap.js';
import { EMIT_MARKS, EMIT_PERSIST_MISS, EMIT_SEEN } from '../../src/workers/preRenderEmitClient.js';
import { mulberry32 } from '../bench/microbenchHelpers.mjs';

const N = 40;
const T0 = 500000;
const TICK_MS = 1000 / 60;
const KEY_CHANGED = 0x80000000;
const KEY_TEX_ONLY = 0x40000000;
const KEY_MASK = 0x3fffffff;
/** Persist hits in a row before a frame may leave the keys alone (E-557: each buffer's sprites seen in the other's). */
const SETTLED = 8;

/** The clips by global animation: sheet 1's states 0 to 3, sheet 2's state 0, and one a record has no bits for. */
const EIGHT = 0;
const THREE = 1;
const FIVE = 2;
const ONE = 3;
const OTHER_SHEET = 4;
const PAST_RECORDS = ANIM_CLIP_MAX + 1;
/** Sheet 1's state of the clip a record has no bits for. */
const CPU_STATE = 4;

/** The tables pre-render draws from, every frame of a size of its own (the bounds follow the frame). */
function metadata() {
  const animationFrameCount = new Array(PAST_RECORDS + 1).fill(1);
  animationFrameCount[EIGHT] = 8;
  animationFrameCount[THREE] = 3;
  animationFrameCount[FIVE] = 5;
  animationFrameCount[OTHER_SHEET] = 7;
  animationFrameCount[PAST_RECORDS] = 6;
  const animationFrameStart = [];
  let frames = 0;
  for (const count of animationFrameCount) {
    animationFrameStart.push(frames);
    frames += count;
  }
  return {
    animationFrameStart,
    animationFrameCount,
    proxyToGlobalAnim: { 1: [EIGHT, THREE, FIVE, ONE, PAST_RECORDS], 2: [OTHER_SHEET] },
    animationNameToIndex: {},
    frameWidth: Uint16Array.from({ length: frames }, (_, t) => 8 + ((t * 7) % 24)),
    frameHeight: Uint16Array.from({ length: frames }, (_, t) => 8 + ((t * 5) % 40)),
  };
}
const META = metadata();

const globalAnimation = (e) => META.proxyToGlobalAnim[SpriteRenderer.spritesheetId[e]][SpriteRenderer.animationState[e]];
/** Whether sprite e's frame comes from the clock (an animation of more than one frame). */
const plays = (e) => SpriteRenderer.isAnimated[e] !== 0 && META.animationFrameCount[globalAnimation(e)] > 1;
/** Whether the GPU picks sprite e's frame. */
const isRecord = (e) => plays(e) && globalAnimation(e) <= ANIM_CLIP_MAX && SpriteRenderer.repeatX[e] === 0;

function hash(h, view) {
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 16777619) >>> 0;
  return h;
}

/**
 * A scene of N sprites, most playing a clip as a record, and pre-render's frames of it one by one. `ySort`: the rows carry a
 * sort key (the persist walk's general loop; without it, the plain one's). `walkKeys`: every persist hit walks over the keys,
 * as if any might need a mark (the kernel's E-557 flags masked).
 */
async function boot({ seed = 1, ySort = false, walkKeys = false, pack = 'pixi' } = {}) {
  Layer.reset();
  Layer.initializeFromConfig({}, { decals: {}, castedShadows: {}, entities: { ySort }, lighting: {} });
  const { worker: w, m } = await bootEmitWorker(N, {
    keyed: true, maxItems: N, textureMetadata: META,
    config: { debug: { checks: false }, preRender: { interpolation: false, packGpuSprites: pack, sortSprites: pack } },
  });
  assert.equal(w._queueHasOrder(), ySort);
  // The harness keeps one worker a process: what its last scene left.
  w._keyedComplete.fill(0);
  w._keyedAllMarked = false;
  w._queueBuf = 0;
  w.renderQueueFrame = 0;
  w._staticGen = 0;
  Time.bind(new SharedArrayBuffer(CLOCK_BYTES));
  Time._setSimNow(T0);
  const rng = mulberry32(seed);
  const S = SpriteRenderer;
  for (let e = 0; e < N; e++) {
    Transform.active[e] = 1;
    Transform.x[e] = 10 * e;
    Transform.y[e] = 7 * ((e * 13) % N);
    Transform.rotC[e] = 1;
    S.active[e] = 1;
    S.spritesheetId[e] = 1;
    S.animationState[e] = e % 8 === 7 ? ONE : e % 3;
    S.isAnimated[e] = e % 8 === 7 ? 0 : 1;
    S.animationRate[e] = clockRate(0.05 + 0.6 * rng());
    S.animationStart[e] = T0 - Math.floor(rng() * 3000);
    S.loop[e] = e % 5 === 4 ? 0 : 1; // some play once and hold their last frame
    S.inheritTransformRotation[e] = 1;
    S.scaleX[e] = 1 + (e % 3) * 0.5;
    S.scaleY[e] = 1;
    S.alpha[e] = 1;
  }
  const b = w._emitWasm;
  const real = b.persistFrame;
  const scene = {
    w, S, rng, clock: T0, inView: new Uint8Array(N).fill(1), drawn: 0, hits: 0,
    /** The last frame's: whether it was a persist one, how many rows its clocks moved and it repaired, whether it walked over the keys. */
    hit: false, moved: 0, repaired: 0, walked: false,
    /** Pixi's statics by entity, as the marked rows fed them: the texture or the record's two words, and the alpha. */
    word4: new Uint32Array(N), word6: new Uint32Array(N), alpha: new Float32Array(N).fill(-1),
  };
  b.persistFrame = (table, count, maxItems, flags, dt, band) => {
    const got = real(table, count, maxItems, walkKeys ? (flags & ~EMIT_SEEN) | EMIT_MARKS : flags, dt, band);
    scene.hit = got !== EMIT_PERSIST_MISS;
    if (scene.hit) {
      scene.moved = b.results[1];
      scene.repaired = b.results[2];
      scene.walked = b.results[3] !== 0;
    }
    return got;
  };
  const queueBytes = computeBufferSize(N);
  /** Every byte of both queue buffers and of the columns the emit keeps by entity. */
  scene.checksum = () => {
    let h = hash(2166136261, new Uint8Array(m.buffer, m.layout.queueAByte, queueBytes));
    h = hash(h, new Uint8Array(m.buffer, m.layout.queueBByte, queueBytes));
    for (const column of [w.entityFrameIndex, w.entityLastTextureId, S.boundsHalfW, S.boundsHalfH, S.renderDirty, S.keyedDirty]) h = hash(h, column);
    return h;
  };
  scene.end = () => {
    b.persistFrame = real;
    Time.unbind();
    Layer.reset();
  };
  return scene;
}

/**
 * Pre-render's next frame, `ms` later on the sprites' clock, checked: each row shows the texture of the frame its clock gives,
 * for the CPU's readers too. Then Pixi's, unless it skips this one: the marked rows go up, and the statics hold every drawn
 * sprite's record or texture. Returns the row keys and the keyed header's words of this buffer.
 */
function frame(scene, ms, { pixiSkips = false } = {}) {
  const { w, S, inView } = scene;
  scene.clock += ms;
  Time._setSimNow(scene.clock);
  const now = clockTime(scene.clock);
  const header = w._keyedHeader;
  Atomics.store(header, PIXI_KEYED_HEADER.DRAWN, scene.drawn >>> 0);
  scene.hit = false;
  scene.walked = false;
  scene.moved = 0;
  scene.repaired = 0;
  w.selectWriteBuffers();
  w._clockNow = now;
  w._renderableCount = 0;
  w._bindCollectPoses();
  for (let e = 0; e < N; e++) if (inView[e]) w.collectRenderable(0, e);
  w._collectSame = true; // no sprite moves here: the collect writes the poses the buffer held
  const rows = w._renderableCount;
  w.buildRenderQueue(TICK_MS);
  const buf = w._queueBuf;
  const keys = Array.from(w.renderQueueKey.subarray(0, rows), (k) => k >>> 0);
  const words = [PIXI_KEYED_HEADER.SAME0, PIXI_KEYED_HEADER.SINCE0, PIXI_KEYED_HEADER.POSE0].map((at) => Atomics.load(header, at + buf) >>> 0);
  scene.hits = scene.hit ? scene.hits + 1 : 0;
  for (let i = 0; i < rows; i++) {
    const e = w._renderableIndex[i];
    const at = `frame ${w.renderQueueFrame}, sprite ${e}`;
    assert.equal(keys[i] & KEY_MASK, e, `${at}: its key`);
    if (!plays(e)) continue;
    const g = globalAnimation(e);
    const fc = META.animationFrameCount[g];
    const texture = META.animationFrameStart[g] + clockFrame(clockUnits(now, S.animationStart[e], S.animationRate[e]), S.loop[e] === 1, fc);
    assert.equal(w.renderQueueTextureId[i], texture, `${at}: the queue's texture`);
    assert.equal(w.entityFrameIndex[e], texture - META.animationFrameStart[g], `${at}: its frame`);
    assert.equal(w.entityLastTextureId[e], texture, `${at}: its last texture`);
  }
  // Pixi draws the frame, if this buffer's marks reach back to the one its statics hold.
  if (!pixiSkips && words[1] <= scene.drawn) {
    for (let i = 0; i < rows; i++) {
      const e = w._renderableIndex[i];
      const record = isRecord(e);
      if (keys[i] >= KEY_CHANGED) {
        scene.word4[e] = record ? w.renderQueueAnimStart[i] : 0;
        scene.word6[e] = record ? w.renderQueueAnimWord[i] : w.renderQueueTextureId[i];
        if ((keys[i] & KEY_TEX_ONLY) === 0) scene.alpha[e] = w.renderQueueAlpha[i];
      }
      const at = `frame ${w.renderQueueFrame}, sprite ${e} on the GPU`;
      assert.equal(isAnimRecord(scene.word6[e]), record, `${at}: a record or a texture`);
      const shown = record
        ? animRecordTexture(scene.word4[e], scene.word6[e], now, META.animationFrameStart, META.animationFrameCount)
        : scene.word6[e];
      assert.equal(shown, w.renderQueueTextureId[i], `${at}: the frame the CPU picked`);
      assert.equal(scene.alpha[e], S.alpha[e], `${at}: its alpha`);
    }
    scene.drawn = w.renderQueueFrame + 1;
  }
  w.renderQueueFrame++;
  w._queueBuf ^= 1;
  return { keys, words };
}

for (const ySort of [false, true]) test(`E-727: clocks that move only the GPU's animations send no persist frame over the keys${ySort ? ' (y-sorted)' : ''}`, async () => {
  const scene = await boot({ ySort });
  const { w, S } = scene;
  let moved = 0;
  let repaired = 0;
  const frames = [w.entityFrameIndex.slice(0, N)];
  for (let f = 0; f < 200; f++) {
    const { keys } = frame(scene, TICK_MS);
    if (scene.hits <= SETTLED) continue;
    assert.equal(scene.walked, false, `frame ${f}: no walk over the keys`);
    assert.ok(keys.every((key) => key < KEY_CHANGED), `frame ${f}: no mark`);
    moved += scene.moved;
    repaired += scene.repaired;
    // The bounds follow the frame the clock moved to (each frame has a size of its own).
    const before = frames[frames.length - 1];
    for (let e = 0; e < N; e++) {
      if (w.entityFrameIndex[e] === before[e]) continue;
      const texture = w.entityLastTextureId[e];
      assert.equal(S.boundsHalfW[e], Math.fround(META.frameWidth[texture] * S.scaleX[e] * 0.5), `frame ${f}: sprite ${e}'s bounds`);
      assert.equal(S.boundsHalfH[e], Math.fround(META.frameHeight[texture] * 0.5), `frame ${f}: sprite ${e}'s bounds`);
    }
    frames.push(w.entityFrameIndex.slice(0, N));
  }
  assert.ok(scene.hits > 190, `${scene.hits} persist frames in a row`);
  assert.ok(moved > 1000 && repaired > 1000, `the clocks moved ${moved} rows and ${repaired} were repaired`);
  scene.end();
});

for (const ySort of [false, true]) test(`E-727: a sprite whose frame the CPU gives is written and marked among them, and only its frames go over the keys${ySort ? ' (y-sorted)' : ''}`, async () => {
  const scene = await boot({ ySort });
  const { w, S } = scene;
  // A clip past the record's bits, two frames a second: the frames between its moves have nothing to mark.
  const cpu = 13;
  S.animationState[cpu] = CPU_STATE;
  S.isAnimated[cpu] = 1;
  S.animationRate[cpu] = clockRate(2 / 60);
  S.animationStart[cpu] = T0;
  S.loop[cpu] = 1;
  let moves = 0;
  let quiet = 0;
  let sinceMove = Infinity;
  for (let f = 0; f < 300; f++) {
    const was = w.entityFrameIndex[cpu];
    const { keys } = frame(scene, TICK_MS);
    sinceMove = w.entityFrameIndex[cpu] !== was ? 0 : sinceMove + 1;
    if (scene.hits <= SETTLED) continue;
    // Its move is marked in this buffer, repaired and marked in the other, and each buffer's mark is cleared the next time.
    assert.equal(scene.walked, sinceMove < 4, `frame ${f}, ${sinceMove} after its move`);
    for (let i = 0; i < keys.length; i++) {
      const marked = w._renderableIndex[i] === cpu && sinceMove < 2;
      assert.equal(keys[i], (w._renderableIndex[i] | (marked ? KEY_CHANGED | KEY_TEX_ONLY : 0)) >>> 0, `frame ${f}, row ${i}`);
    }
    if (sinceMove === 0) moves++;
    if (!scene.walked && scene.moved > 0) quiet++;
  }
  assert.ok(moves > 6, `it moved ${moves} times`);
  assert.ok(quiet > 150, `${quiet} frames between moved the others alone`);
  scene.end();
});

test('E-727: a clip written without its setter is marked by the persist frame that moves it (sprite_row\'s rule)', async () => {
  const scene = await boot();
  const { S } = scene;
  for (let f = 0; f < 20; f++) frame(scene, TICK_MS);
  assert.ok(scene.hits > SETTLED && !scene.walked);
  // The other sheet's state 0: the rows' check sees the same state, so the frame stays a persist one.
  S.spritesheetId[EIGHT] = 2;
  S.animationStart[EIGHT] = scene.clock - 5;
  S.animationRate[EIGHT] = clockRate(1);
  let marked = -1;
  for (let f = 0; f < 12 && marked < 0; f++) {
    // Until the clock moves it, its row shows the frame of the clip before: frame()'s checks are for marked writes.
    const { w } = scene;
    Atomics.store(w._keyedHeader, PIXI_KEYED_HEADER.DRAWN, scene.drawn >>> 0);
    scene.clock += TICK_MS;
    w.selectWriteBuffers();
    w._clockNow = clockTime(scene.clock);
    w._renderableCount = 0;
    w._bindCollectPoses();
    for (let e = 0; e < N; e++) w.collectRenderable(0, e);
    w.buildRenderQueue(TICK_MS);
    assert.ok(scene.hit, 'a persist frame');
    const row = w._renderableIndex.indexOf(EIGHT);
    if (w.renderQueueKey[row] >= KEY_CHANGED) {
      marked = f;
      const g = META.proxyToGlobalAnim[2][0];
      assert.equal((w.renderQueueAnimWord[row] >>> 16) & ANIM_CLIP_MAX, g, 'its record is the new clip\'s');
      assert.equal(
        animRecordTexture(w.renderQueueAnimStart[row], w.renderQueueAnimWord[row], w._clockNow, META.animationFrameStart, META.animationFrameCount),
        w.renderQueueTextureId[row], 'and shows the frame the CPU picked',
      );
    }
    scene.drawn = w.renderQueueFrame + 1;
    w.renderQueueFrame++;
    w._queueBuf ^= 1;
  }
  assert.ok(marked >= 0, 'its record was sent');
  scene.end();
});

/** `frames` frames of a scene in which things change now and then, and Pixi skips some: what each frame left, as text. */
async function eventful(options, frames) {
  const scene = await boot(options);
  const { w, S, rng, inView } = scene;
  const log = [];
  const seen = { hits: 0, unwalked: 0, movedUnwalked: 0, same: 0 };
  const mark = (e) => {
    S.renderDirty[e] = 1;
    S.keyedDirty[e] = 1;
  };
  for (let f = 0; f < frames; f++) {
    // Quiet stretches, in which the clocks alone move, between busy ones; a pause (the clock stands) in some.
    const busy = (f >> 5) % 3 === 1;
    const paused = (f >> 4) % 7 === 5;
    if (busy ? rng() < 0.6 : rng() < 0.02) {
      const e = (rng() * N) | 0;
      const what = rng();
      if (what < 0.3) startAnimationAt(e); // its record alone: the frame stays a persist one
      else if (what < 0.45) {
        S.alpha[e] = Math.fround(rng());
        mark(e);
      } else if (what < 0.6) {
        S.isAnimated[e] = S.isAnimated[e] ? 0 : 1;
        mark(e);
      } else if (what < 0.7) {
        S.repeatX[e] = S.repeatX[e] ? 0 : 2; // one that repeats keeps its texture, and its key a mark
        mark(e);
      } else if (what < 0.8) {
        S.animationState[e] = S.animationState[e] === CPU_STATE ? THREE : CPU_STATE;
        S.isAnimated[e] = 1;
        mark(e);
      } else if (what < 0.9) inView[e] ^= 1;
      else S.keyedDirty[e] = 1; // a statics change with no row of its own
    }
    // The quiet stretches start with the GPU's animations alone: a sprite that repeats keeps a mark on its key.
    if (!busy && f % 32 === 0) {
      for (let e = 0; e < N; e++) {
        if (S.repeatX[e] === 0 && S.animationState[e] !== CPU_STATE) continue;
        S.repeatX[e] = 0;
        S.animationState[e] = THREE;
        mark(e);
      }
    }
    const { keys, words } = frame(scene, paused ? 0 : TICK_MS, { pixiSkips: rng() < 0.12 });
    log.push(`${f}: hit ${scene.hit} moved ${scene.moved} repaired ${scene.repaired} generation ${w._staticGen} header ${words} state ${scene.checksum()} keys ${keys.map((k) => k.toString(16))}`);
    if (!scene.hit) continue;
    seen.hits++;
    if (words[0] !== 0) seen.same++;
    if (scene.walked) continue;
    seen.unwalked++;
    if (scene.moved > 0) seen.movedUnwalked++;
  }
  scene.end();
  return { log, seen };
}

test('E-727: the frames that leave the keys alone leave every word, mark and header as a walk over them does', async () => {
  for (const pack of ['pixi', 'preRender']) {
    for (const seed of [1, 2, 3, 4]) {
      const ySort = seed % 2 === 0;
      const at = `${pack} seed ${seed}`;
      const kept = await eventful({ seed, ySort, pack }, 500);
      const walked = await eventful({ seed, ySort, pack, walkKeys: true }, 500);
      assert.deepEqual(kept.log, walked.log, at);
      assert.equal(walked.seen.unwalked, 0, `${at}: every hit walked over the keys`);
      assert.ok(kept.seen.movedUnwalked > 100, `${at}: ${kept.seen.movedUnwalked} frames moved their records and left the keys alone`);
      assert.ok(kept.seen.hits - kept.seen.unwalked > 20, `${at}: ${kept.seen.hits - kept.seen.unwalked} frames had marks to make`);
      assert.ok(kept.seen.same > 5, `${at}: ${kept.seen.same} frames said they hold what the buffer held (the pauses)`);
    }
  }
});
