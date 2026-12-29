// The emit writes a frame's sprites a block at a time, a few columns a pass, four rows a step (wasm/preRenderEmit.c
// sprite_block), and sends only the rows with something to say (a setter's flag, a change Pixi has not drawn, a repeat, a
// clip it does not know) to the writer that takes one row. The same frame handed to the kernel one row a call, which makes no
// block, must leave the whole memory the same, to the bit: the queue, the sprites' frames, bounds and last textures, the
// change frames and the setters' flags.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ShadowCaster } from '../../src/components/shadowCaster.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { LINK_DRAW_FRAME, Transform } from '../../src/components/transform.js';
import { CLOCK_MASK, clockRate } from '../../src/util/animationClock.js';
import { EMIT_SLOTS } from '../../src/wasm/kernelTables.js';
import { EMIT_BOUNDS, EMIT_SORT_KEY, EMIT_Y_SORT, setEmitKeyFrames, writeEmitColumns } from '../../src/workers/preRenderEmitClient.js';
import { mulberry32 } from '../bench/microbenchHelpers.mjs';
import { bootEmitWorker } from '../helpers/preRenderEmitBoot.mjs';

const N = 1500;
const FRAMES = 40;
const CLOCK0 = 555555;
const ODD_FLOATS = [0, -0, NaN];
/** The key of a row that draws nothing (preRenderEmit.c KEY_NONE). */
const HIDDEN = 0xffffffff;

/** Sheets 1 to 3 with clips of 1, 2, 5 and 13 frames whose sizes change, and sheet 4, whose one state has no clip. */
function metadata() {
  const start = [];
  const count = [];
  const width = [];
  const height = [];
  const byState = {};
  let at = 0;
  for (let sheet = 1; sheet <= 3; sheet++) {
    byState[sheet] = [];
    [1, 2, 5, 13].forEach((frames, state) => {
      byState[sheet][state] = start.length;
      start.push(at);
      count.push(frames);
      for (let f = 0; f < frames; f++) {
        width.push(10 + ((sheet * 7 + state * 3 + f * 5) % 50));
        height.push(12 + ((sheet * 11 + f * 3) % 40));
      }
      at += frames;
    });
  }
  byState[4] = [start.length + 5];
  return {
    animationFrameStart: start, animationFrameCount: count, proxyToGlobalAnim: byState, animationNameToIndex: {}, totalFrames: at,
    frameWidth: Uint16Array.from(width), frameHeight: Uint16Array.from(height),
  };
}

/** Sprite i as a game may leave it: most plain, some of each odd thing the emit looks at. */
function dress(i, rng, { still }) {
  const s = SpriteRenderer;
  const pick = (share, value, other) => (rng() < share ? value : other);
  s.active[i] = 1;
  s.scaleX[i] = (rng() < 0.2 ? -1 : 1) * (0.5 + rng());
  s.scaleY[i] = pick(0.03, 0, 0.5 + rng());
  s.alpha[i] = pick(0.7, 1, rng());
  s.tint[i] = (rng() * 0xffffff) >>> 0;
  s.anchorX[i] = 0.5;
  s.anchorY[i] = rng();
  s.inheritTransformRotation[i] = pick(0.3, 0, 1);
  s.spriteRotC[i] = pick(0.5, 1, Math.cos(i));
  s.spriteRotS[i] = pick(0.5, 0, Math.sin(i));
  s.zIndex[i] = pick(0.9, 0, ((rng() * 9) | 0) - 4);
  s.repeatX[i] = 0;
  s.repeatY[i] = 0;
  s.boundsHalfW[i] = 20;
  s.boundsHalfH[i] = 20;
  s.spritesheetId[i] = pick(0.02, 0, pick(0.02, 4, 1 + ((i >> 5) % 3)));
  s.animationState[i] = s.spritesheetId[i] === 4 ? 0 : still ? 0 : pick(0.7, (i >> 4) % 4, (rng() * 4) | 0);
  s.isAnimated[i] = pick(0.8, 1, 0);
  s.loop[i] = pick(0.85, 1, 0);
  s.animationSpeed[i] = 0.1 + rng();
  s.animationRate[i] = pick(0.05, 0, pick(0.02, NaN, pick(0.02, -0.01, clockRate(s.animationSpeed[i]))));
  // A clock anchored a while back, some ahead of the frame, some days ago (past the frames float32 counts exactly).
  s.animationStart[i] = s.animationRate[i] === 0 ? (rng() * 40) | 0
    : (CLOCK0 - (rng() < 0.03 ? -500 : rng() < 0.02 ? 900000000 : (rng() * 4000) | 0)) & CLOCK_MASK;
  if (!ShadowCaster.active) return;
  ShadowCaster.active[i] = pick(0.8, 1, 0);
  ShadowCaster.heightMultiplier[i] = pick(0.05, ODD_FLOATS[(rng() * 3) | 0], rng() * 2);
  ShadowCaster.anchorOffsetX[i] = pick(0.7, 0, pick(0.1, ODD_FLOATS[(rng() * 3) | 0], rng()));
  ShadowCaster.anchorOffsetY[i] = pick(0.7, 0, pick(0.1, ODD_FLOATS[(rng() * 3) | 0], rng()));
}

/** What setters do between two frames: a share of the sprites change something, flagged as SpriteRenderer's setters flag it. */
function setters(rng, share) {
  const s = SpriteRenderer;
  for (let i = 0; i < N; i++) {
    if (rng() >= share) continue;
    const what = (rng() * 5) | 0;
    if (what === 0) s.scaleX[i] = 0.5 + rng();
    else if (what === 1) s.tint[i] = (rng() * 0xffffff) >>> 0;
    else if (what === 2) s.repeatX[i] = s.repeatX[i] ? 0 : 32;
    else if (what === 3) s.animationState[i] = (rng() * 4) | 0;
    else s.animationStart[i] = (s.animationStart[i] + 1000) & CLOCK_MASK;
    s.keyedDirty[i] |= what < 3 ? 1 : 2;
  }
}

const COLLECTOR = ['cType', 'cIndex', 'cY', 'stashX', 'stashY', 'stashRc', 'stashRs', 'stashZ'];

/** Every slot that steps with the row, and the bytes it steps. */
function rowSlots(b) {
  const steps = { cType: 1, qType: 1, qTileMode: 1, qPieces: 1, qRepeatX: 2, qRepeatY: 2 };
  const slots = [];
  EMIT_SLOTS.forEach((name, k) => {
    if ((COLLECTOR.includes(name) || /^q[A-Z]/.test(name)) && b.table[k] !== 0) slots.push([k, steps[name] ?? 4]);
  });
  return slots;
}

async function run(t, { ySort = true, casters = true, stash = 'queue', scattered = 0, share = 0.02, others = 0.01, still = false, seed }) {
  const { worker: w, m } = await bootEmitWorker(N, {
    maxItems: N, textureMetadata: metadata(), keyed: true, casters, transform: true, config: { renderer: { ySort } },
  });
  const b = w._emitWasm;
  const rng = mulberry32(seed);
  for (let i = 0; i < N; i++) dress(i, rng, { still });
  w.entityFrameIndex.fill(0);
  w.entityLastTextureId.fill(0xffffff);
  SpriteRenderer.keyedDirty.fill(1);
  const memory = new Uint8Array(m.buffer);
  const A = w.renderQueueBuffers[0];
  const B = w.renderQueueBuffers[1];
  const from = stash === 'queue' ? A : B;
  const source = {
    persist: true, collectorType: w._renderableType, collectorIndex: w._renderableIndex, collectorY: w._renderableY,
    stashX: from.x, stashY: from.y, stashRotC: from.rotC, stashRotS: from.rotS, stashZ: from.z,
  };
  const flags = EMIT_SORT_KEY | EMIT_BOUNDS | (ySort ? EMIT_Y_SORT : 0);
  // What the kernel lists for JS is by the call's own rows; the table is what the two runs are called with.
  const e = m.layout.emit;
  const own = [[e.tableByte, 4 * EMIT_SLOTS.length], [e.warnsByte, 8 * N], [e.foreignByte, 8 * N], [e.resultsByte, 32]];
  // Sprites never in view: the gaps between the others' ids.
  const away = Array.from({ length: N }, () => rng() < scattered);
  let blocks = 0;
  let sprites = 0;
  for (let f = 1; f <= FRAMES; f++) {
    // The frame's list: the entities in view in id order (a few leave, a few come back), some rows of another type between.
    let n = 0;
    for (let i = 0; i < N && n < N; i++) {
      if (away[i] || rng() < 0.01) continue;
      const other = rng() < others;
      w._renderableType[n] = other ? 3 : 0;
      w._renderableIndex[n] = i;
      w._renderableY[n] = rng() < 0.02 ? -0 : Math.fround(Math.round(rng() * 2000) * 1e-3);
      from.x[n] = rng() * 1000;
      from.y[n] = rng() * 1000;
      const turned = rng() < 0.2;
      from.rotC[n] = turned ? Math.cos(i) : 1;
      from.rotS[n] = turned ? Math.sin(i) : 0;
      from.z[n] = rng() < 0.05 ? 12 : 0;
      n++;
    }
    if (f > 1) setters(rng, share);
    // A slot whose life ended in this frame: a spawn flagged it since.
    w._drawFrame = f;
    Transform.links[LINK_DRAW_FRAME] = f;
    for (let k = 0; k < 3; k++) {
      const i = (rng() * N) | 0;
      Transform.lifeEnd[i] = f;
      SpriteRenderer.keyedDirty[i] = 1;
    }
    w._clockNow = (CLOCK0 + f * 17) & CLOCK_MASK;
    // Pixi drew the frame before, but now and then the one before that; the first frames mark every key.
    setEmitKeyFrames(b, f, f < 3 ? 0 : f % 7 === 0 ? f - 2 : f - 1, f >= 3);
    assert.ok(writeEmitColumns(b, w, SpriteRenderer, ShadowCaster, source), 'every column is in the memory');
    const start = memory.slice();
    assert.equal(b.emitRows(b.tableByte, n, N, flags, 1 / 60, w._zBand), n);
    const byBlocks = memory.slice();
    const seen = b.results[7];
    const tiled = b.results[2];

    memory.set(start);
    const table = b.table.slice();
    const slots = rowSlots(b);
    let seenByRow = 0;
    let tiledByRow = 0;
    for (let r = 0; r < n; r++) {
      for (const [k, step] of slots) b.table[k] = table[k] + r * step;
      assert.equal(b.emitRows(b.tableByte, 1, 1, flags, 1 / 60, w._zBand), 1);
      seenByRow |= b.results[7];
      tiledByRow |= b.results[2];
    }
    b.table.set(table);
    const byRow = memory.slice();
    for (const [at, bytes] of own) {
      byBlocks.fill(0, at, at + bytes);
      byRow.fill(0, at, at + bytes);
    }
    // The row of a recycled slot draws nothing: its depth and its turn are whatever they were.
    for (let r = 0; r < n; r++) {
      if (w.renderQueueKey[r] !== HIDDEN) continue;
      for (const column of [w.renderQueueSortKey, w.renderQueueRotC, w.renderQueueRotS]) {
        byBlocks.fill(0, column.byteOffset + 4 * r, column.byteOffset + 4 * r + 4);
        byRow.fill(0, column.byteOffset + 4 * r, column.byteOffset + 4 * r + 4);
      }
    }
    if (Buffer.compare(byBlocks, byRow) !== 0) {
      const at = byRow.findIndex((v, k) => v !== byBlocks[k]);
      const column = slots.map(([k, step]) => [EMIT_SLOTS[k], (at - table[k]) / step]).filter(([, r]) => r >= 0 && r < N);
      assert.fail(`frame ${f}: byte ${at} is ${byBlocks[at]} by blocks and ${byRow[at]} by row (${JSON.stringify(column.sort((p, q) => p[1] - q[1])[0])})`);
    }
    assert.equal(seen, seenByRow, `frame ${f}: the z and turn words`);
    assert.equal(tiled, tiledByRow, `frame ${f}: a repeating sprite seen`);
    const keys = w.renderQueueKey;
    for (let r = 0; r < n; r++) {
      if (w._renderableType[r] !== 0) continue;
      sprites++;
      if (keys[r] < 0x40000000) blocks++;
    }
    // The rows the kernel left to JS (another type) hold what they held: nothing reads them here.
  }
  assert.ok(blocks > sprites * 0.4, `many rows say nothing but their pose (${blocks} of ${sprites})`);
  t.diagnostic(`${blocks} unmarked rows of ${sprites}`);
}

test('a frame of consecutive sprites written by blocks is the frame written row by row', (t) => run(t, { seed: 1 }));
test('and one of sprites with gaps between their ids', (t) => run(t, { scattered: 0.5, seed: 2 }));
test('and with the poses copied from elsewhere', (t) => run(t, { stash: 'other', scattered: 0.2, seed: 3 }));
test('and without Y-sort', (t) => run(t, { ySort: false, seed: 4 }));
test('and in a scene without ShadowCaster', (t) => run(t, { casters: false, seed: 5 }));
test('and where setters run on one sprite in five', (t) => run(t, { share: 0.2, seed: 6 }));
test('and where nothing is animated', (t) => run(t, { still: true, share: 0, others: 0, seed: 7 }));
