// E-609: on a plain scene's persist frame (the poses already in the queue, no order, no shadow casters) the emit kernel
// passes rows four at a time where they are sprites of consecutive ids with nothing to write. The frame must end as the JS
// persist path (tests/reference/preRenderEmitJs.mjs) leaves it, whichever lane of a run holds what takes it out of the run.
import test from 'node:test';
import assert from 'node:assert/strict';

import { bootEmitWorker, oneAnimationMetadata } from '../helpers/preRenderEmitBoot.mjs';
import { installEmitJs } from '../reference/preRenderEmitJs.mjs';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { ShadowCaster } from '../../src/components/shadowCaster.js';
import { Layer } from '../../src/core/layer.js';
import { clockRate } from '../../src/util/animationClock.js';
import { EMIT_NO_CASTERS, EMIT_PERSIST_MISS, EMIT_SEEN, writeEmitColumns, writePersistColumns } from '../../src/workers/preRenderEmitClient.js';
import { mulberry32 } from '../bench/microbenchHelpers.mjs';

const N = 160;
const FRAMES = 4;
const DT = 1000 / 60;
const SPRITE = 0;
const PARTICLE = 1;
/** A particle's index, past the end of the memory when taken for an entity's: a read of a column there would trap. */
const FAR = 0x30000000;

async function boot(keyed = false) {
  Layer.reset();
  Layer.initializeFromConfig({}, { decals: {}, castedShadows: {}, entities: {}, lighting: {} }, true);
  const { worker: w, m } = await bootEmitWorker(N, {
    keyed, maxItems: N, textureMetadata: oneAnimationMetadata(FRAMES), config: { debug: { checks: false } },
  });
  installEmitJs(w);
  assert.equal(w._queueHasOrder(), false);
  const regions = [
    w.renderQueueBuffers[0].x, w.renderQueueBuffers[0].y, w.renderQueueBuffers[0].z, w.renderQueueBuffers[0].rotC,
    w.renderQueueBuffers[0].rotS, w.renderQueueBuffers[0].textureId,
    w.entityFrameIndex, w.entityLastTextureId, SpriteRenderer.boundsHalfW, SpriteRenderer.boundsHalfH,
    w._persistType[0], w._persistEntity[0], w._persistFrame[0], w._persistAnim[0],
  ];
  return { w, all: new Uint8Array(m.buffer), regions: regions.map((a) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength)) };
}

/** Plain sprites: the transform's facing, one frame, nothing dirty. The clock shows frame 2 of those that are animated. */
function plainSprites(w) {
  const S = SpriteRenderer;
  for (let e = 0; e < N; e++) {
    S.spritesheetId[e] = 1;
    S.animationState[e] = 0;
    S.animationRate[e] = clockRate(1);
    S.animationStart[e] = 0;
    S.isAnimated[e] = 0;
    S.loop[e] = 1;
    S.scaleX[e] = 1;
    S.scaleY[e] = 1;
    S.inheritTransformRotation[e] = 1;
    S.spriteRotC[e] = Math.fround(Math.cos(e));
    S.spriteRotS[e] = Math.fround(Math.sin(e));
    S.renderDirty[e] = 0;
    S.keyedDirty[e] = 0;
    w.entityFrameIndex[e] = 0;
  }
}

/** The rows [type, index], in the queue of buffer 0 with their poses, remembered as what it last held. */
function hold(w, rows) {
  w._clockNow = 2 * 1024;
  w._queueBuf = 0;
  w._setWriteBuffer(0);
  for (let i = 0; i < rows.length; i++) {
    [w._renderableType[i], w._renderableIndex[i]] = rows[i];
    w.renderQueueX[i] = i * 3;
    w.renderQueueY[i] = i * 5;
    w.renderQueueZ[i] = i;
    w.renderQueueRotC[i] = 0.5;
    w.renderQueueRotS[i] = -0.5;
    w.renderQueueTextureId[i] = 0;
  }
  w._fillEmitSource(rows.length, N, w._renderableY, w._renderableType, w._renderableIndex, w.renderQueueX, w.renderQueueY,
    w.renderQueueRotC, w.renderQueueRotS, w.renderQueueZ, true, false, false);
  assert.ok(writeEmitColumns(w._emitWasm, w, SpriteRenderer, ShadowCaster, w._emitSource));
  assert.ok(writePersistColumns(w._emitWasm, w, SpriteRenderer, 0));
  w._emitWasm.persistRemember(w._emitWasm.tableByte, rows.length, N);
  w._persistCount[0] = rows.length;
}

/** This frame by the JS and by the kernel from the same memory: both miss, or both leave the same one. Returns the hit. */
function samePersist(k, count, what) {
  const { w, all, regions } = k;
  const start = all.slice();
  const hit = w._type0PersistHit(0, count, w._renderableType, w._renderableIndex);
  const others = hit ? w._writeType0PosesOnly(count, w._renderableType, w._renderableIndex, w._renderableY, w.renderQueueX,
    w.renderQueueY, w.renderQueueRotC, w.renderQueueRotS, w.renderQueueZ, DT) : EMIT_PERSIST_MISS;
  const want = { others, repaired: hit ? w._persistFramesRepaired : 0, moved: hit ? w._persistFramesMoved : 0 };
  const wantBytes = regions.map((r) => r.slice());
  let ownFacing = 0;
  // E-688: whether an own facing it wrote is turned (not (1, +0)).
  let turned = 0;
  for (let i = 0; i < count; i++) {
    const e = w._renderableIndex[i];
    if (w._renderableType[i] !== SPRITE || SpriteRenderer.inheritTransformRotation[e]) continue;
    ownFacing = 1;
    if (Math.fround(SpriteRenderer.spriteRotC[e]) !== 1 || !Object.is(SpriteRenderer.spriteRotS[e], 0)) turned = 4;
  }
  all.set(start);
  const got = w._persistFrameWasm(0, count, N, DT);
  const r = w._emitWasm.results;
  assert.deepEqual({ others: got, repaired: hit ? r[2] : 0, moved: hit ? r[1] : 0 }, want, what);
  if (!hit) return false;
  regions.forEach((bytes, i) => assert.deepEqual(bytes, wantBytes[i], `${what}: region ${i}`));
  assert.equal(r[6], ownFacing << 1, `${what}: no word differs, and whether a sprite has its own facing`);
  assert.equal(r[7], turned, `${what}: whether an own facing written is turned (E-688)`);
  return true;
}

/** What takes the sprite of row i out of a run; `hit`: the frame still persists. */
const CHANGES = {
  'renderDirty set': { hit: false, make: (w, i, e) => { SpriteRenderer.renderDirty[e] = 1; } },
  'another animation': { hit: false, make: (w, i, e) => { SpriteRenderer.animationState[e] = 256; } },
  'another frame': { hit: true, make: (w, i, e) => { w.entityFrameIndex[e] = 3; } },
  'a frame past its animation': { hit: false, make: (w, i, e) => { w.entityFrameIndex[e] = 256; } },
  'its own facing': { hit: true, make: (w, i, e) => { SpriteRenderer.inheritTransformRotation[e] = 0; } },
  'an animation that plays': { hit: true, make: (w, i, e) => { SpriteRenderer.isAnimated[e] = 1; } },
  'another entity in its row': { hit: false, make: (w, i) => { w._renderableIndex[i] = N - 1; } },
  'another type in its row': { hit: false, make: (w, i) => { w._renderableType[i] = PARTICLE; } },
  'another entity remembered': { hit: false, make: (w, i) => { w._persistEntity[0][i] = N - 1; } },
  'another type remembered': { hit: false, make: (w, i) => { w._persistType[0][i] = PARTICLE; } },
};

/** n rows: sprites of consecutive ids. */
const sprites = (from, n) => Array.from({ length: n }, (_, j) => [SPRITE, from + j]);

test('a plain list persists as it is, whole runs and the rows past the last', async () => {
  const k = await boot();
  for (const n of [0, 1, 3, 4, 5, 8, 15, 64, 127, N]) {
    plainSprites(k.w);
    hold(k.w, sprites(0, n));
    assert.equal(samePersist(k, n, `${n} sprites`), true);
  }
});

for (const [name, change] of Object.entries(CHANGES)) {
  test(`one sprite of a run with ${name}: as the JS has it, in every lane`, async () => {
    const k = await boot();
    for (const first of [0, 7]) {
      for (let row = 0; row < 24; row++) {
        plainSprites(k.w);
        const rows = sprites(first, 24);
        hold(k.w, rows);
        change.make(k.w, row, rows[row][1]);
        assert.equal(samePersist(k, rows.length, `row ${row}`), change.hit);
      }
    }
  });
}

test('other types between the sprites, consecutive too and past every entity column, are counted and not read', async () => {
  const k = await boot();
  for (let at = 0; at <= 12; at++) {
    for (const n of [1, 4, 9]) {
      plainSprites(k.w);
      const particles = Array.from({ length: n }, (_, j) => [PARTICLE, FAR + j]);
      const rows = [...sprites(0, at), ...particles, ...sprites(at, 20)];
      hold(k.w, rows);
      assert.equal(samePersist(k, rows.length, `${n} particles after ${at} sprites`), true);
    }
  }
});

test('random lists with gaps, other types and changes persist or miss as the JS does', async () => {
  const k = await boot();
  const { w } = k;
  const rng = mulberry32(0xe609);
  const changes = Object.values(CHANGES);
  const ends = { hit: 0, miss: 0 };
  for (let c = 0; c < 1500; c++) {
    plainSprites(w);
    const dead = rng() * rng();
    const foreign = rng() < 0.5 ? 0 : rng() * 0.2;
    const rows = [];
    for (let e = 0; e < N - 1 && rows.length < N; e++) {
      if (rng() < dead) continue;
      rows.push(rng() < foreign ? [PARTICLE, FAR + e] : [SPRITE, e]);
    }
    hold(w, rows);
    for (let left = Math.floor(rng() * 4); left > 0; left--) {
      const i = Math.floor(rng() * rows.length);
      const change = changes[Math.floor(rng() * changes.length)];
      // Most frames persist: of the changes that make one miss, one in eight stays.
      if (rows[i]?.[0] === SPRITE && (change.hit || rng() < 0.125)) change.make(w, i, rows[i][1]);
    }
    ends[samePersist(k, rows.length, `case ${c}`) ? 'hit' : 'miss']++;
  }
  assert.ok(ends.hit > 500 && ends.miss > 50, JSON.stringify(ends));
});

test('a keyed sprite flagged in any lane of a run has the walk write the keys, and nothing else does', async () => {
  const k = await boot(true);
  const { w } = k;
  const b = w._emitWasm;
  const flags = EMIT_NO_CASTERS | EMIT_SEEN;
  const rows = sprites(3, 21);
  const keysWritten = (entity, flag) => {
    plainSprites(w);
    hold(w, rows);
    if (entity >= 0) SpriteRenderer.keyedDirty[entity] = flag;
    assert.equal(b.persistFrame(b.tableByte, rows.length, N, flags, DT / 1000, w._zBand), 0, 'sprites alone, persisted');
    return b.results[3];
  };
  assert.equal(keysWritten(-1, 0), 0, 'none flagged');
  for (const [, e] of rows) {
    assert.equal(keysWritten(e, 1), 1, `entity ${e}: its statics`);
    assert.equal(SpriteRenderer.keyedDirty[e] & 1, 0, `entity ${e}: its flag taken`);
  }
  Layer.reset();
});
