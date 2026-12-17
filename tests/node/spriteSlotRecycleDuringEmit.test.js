import test from 'node:test';
import assert from 'node:assert/strict';

import { bootEmitWorker } from '../helpers/preRenderEmitBoot.mjs';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { Transform } from '../../src/components/transform.js';
import { Layer } from '../../src/core/layer.js';

// N-671. Predator warned once '[PRE_RENDER] no global anim for sheetId=1 animState=31 entity=40500; using INVALID
// textureId'. Entity 40500 is a DropMoney (crowd 1's pools: Flash 0-1023, House, TallLight, Civilian, Tree, Barrel, Rock,
// Fire, Explosion, MySoldier, Destination, then DropMoney from 39525), and sheet 1 is bigAtlas, whose animation 31 is
// 'money': the pair every DropMoney has. The emit kernel had read another one. Logic recycled the slot while pre-render
// built its frame: the collect listed the money that lay there; a soldier picked it up (its despawn puts the slot on top
// of the free list) and a death dropped money into the same slot before the emit read its row, in the middle of its
// spawn's setSprite, which writes the sheet before the animation over the spawn's reset (animation 65535, no
// animation of any sheet). The warning read the columns again after the kernel, when setSprite had finished: it named
// the good pair, and a slot whose collect and emit saw two entities looked like a sprite with a broken animation.
//
// Logic's writes are put where its thread put them: the despawn and the spawn up to setSprite's sheet between the
// collect and the emit, the rest of setSprite and the activation after the kernel read the row and before the warning.

const N = 4;
/** The recycled entity, and the animation its sprite shows (Predator's 'money', bigAtlas's 31). */
const E = 2;
const MONEY = 1;
/** SpriteRenderer.animationState's none (a spawn's reset writes -1 into the u16 column). */
const NO_ANIMATION = 65535;
const INVALID_TEXTURE = 0xffffff;

/** Sheet 1 with two one-frame animations, textures 0 and 1. */
function metadata() {
  return {
    animationFrameStart: [0, 1],
    animationFrameCount: [1, 1],
    proxyToGlobalAnim: { 1: [0, 1] },
    animationNameToIndex: {},
    frameWidth: new Uint16Array(2).fill(16),
    frameHeight: new Uint16Array(2).fill(16),
  };
}

async function setup({ keyed = false } = {}) {
  Layer.reset();
  Layer.initializeFromConfig({}, { decals: {}, castedShadows: {}, entities: {}, lighting: {} }, true);
  // Transform in the memory, as a scene keeps it: the frames its lives ended in are what the emit compares (N-677).
  const { worker: w } = await bootEmitWorker(N, { textureMetadata: metadata(), config: { debug: { checks: false } }, transform: true, keyed });
  for (let e = 0; e < N; e++) {
    Transform.active[e] = 1;
    Transform.x[e] = 100 * (e + 1);
    Transform.rotC[e] = 1;
    SpriteRenderer.active[e] = 1;
    SpriteRenderer.renderVisible[e] = 1;
    SpriteRenderer.spritesheetId[e] = 1;
    SpriteRenderer.animationState[e] = e === E ? MONEY : 0;
    SpriteRenderer.scaleX[e] = 1;
    SpriteRenderer.scaleY[e] = 1;
    SpriteRenderer.alpha[e] = 1;
    SpriteRenderer.renderDirty[e] = 1;
    SpriteRenderer.keyedDirty[e] = 1;
  }
  return w;
}

/** The despawn's writes (GameObject._deactivateSlotComponents), then the next spawn's reset and setSprite's first. */
function recycleUpToSetSpritesSheet(e) {
  Transform.active[e] = 0;
  SpriteRenderer.active[e] = 0;
  SpriteRenderer.renderVisible[e] = 0;
  SpriteRenderer.spritesheetId[e] = 0;
  SpriteRenderer.animationState[e] = NO_ANIMATION;
  // _spawnAt: inactive until after onSpawned; the sprite's reset.
  SpriteRenderer.active[e] = 1;
  SpriteRenderer.renderVisible[e] = 0;
  SpriteRenderer.animationState[e] = NO_ANIMATION;
  SpriteRenderer.spritesheetId[e] = 0;
  SpriteRenderer.renderDirty[e] = 1;
  SpriteRenderer.keyedDirty[e] = 1;
  // onSpawned's setSprite('money'): setSpriteAt writes the sheet, active and visible, then (setAnimationStateAt) the
  // animation.
  SpriteRenderer.spritesheetId[e] = 1;
  SpriteRenderer.active[e] = 1;
  SpriteRenderer.renderVisible[e] = 1;
}

/** The rest of setSprite (its animation), and the activation after onSpawned. */
function finishSpawn(e) {
  SpriteRenderer.animationState[e] = MONEY;
  SpriteRenderer.renderDirty[e] = 1;
  SpriteRenderer.keyedDirty[e] = 1;
  Transform.active[e] = 1;
}

/**
 * One frame of pre-render's: the collect lists every entity (each live when it runs), `between` runs after it, and
 * `afterKernel` after the emit kernel returned, before the worker reads its warnings. Returns the warnings printed and
 * what the kernel listed, and the texture of entity E's row (found by the x its collect stashed).
 */
function frame(w, { between = null, afterKernel = null } = {}) {
  const b = w._emitWasm;
  const emitRows = b.emitRows;
  const printed = [];
  const listed = [];
  const warn = console.warn;
  console.warn = (msg) => printed.push(String(msg));
  b.emitRows = (...args) => {
    const written = emitRows(...args);
    for (let k = 0; k < b.results[1]; k++) listed.push(b.u32[b.warnsAt + 2 * k]);
    if (afterKernel !== null) afterKernel();
    return written;
  };
  try {
    w.selectWriteBuffers();
    w._renderableCount = 0;
    w._bindCollectPoses();
    w._stampDrawFrame();
    for (let e = 0; e < N; e++) w.collectRenderable(0, e);
    if (between !== null) between();
    w.buildRenderQueue(1000 / 60);
  } finally {
    b.emitRows = emitRows;
    console.warn = warn;
  }
  const rows = w.renderQueueCount[0];
  let texture = -1;
  for (let r = 0; r < rows; r++) if (w.renderQueueX[r] === 100 * (E + 1)) texture = w.renderQueueTextureId[r];
  w._queueBuf ^= 1;
  return { printed: printed.filter((m) => m.includes('no global anim')), listed, texture };
}

test('N-671: a slot recycled between the collect and the emit draws nothing that frame, and warns nothing', async () => {
  const w = await setup();
  for (let f = 0; f < 3; f++) assert.deepEqual(frame(w).printed, []);
  // _missingTextureWarns says each key once: a fresh set, so a warning of an earlier test cannot hide this one's.
  w._missingTextureWarns = new Set();
  const raced = frame(w, { between: () => recycleUpToSetSpritesSheet(E), afterKernel: () => finishSpawn(E) });
  assert.deepEqual(raced.listed, [E], 'the kernel read the sheet with the reset\'s animation (the race happened)');
  assert.equal(raced.texture, INVALID_TEXTURE, 'the row drew nothing (neither the money before nor the next one)');
  assert.deepEqual(raced.printed, [], 'no warning for a slot in its next spawn');
  const next = frame(w);
  assert.equal(next.texture, MONEY, 'the next frame draws the new money');
  assert.deepEqual(next.printed, []);
  Layer.reset();
});

test('N-671: a slot still in its spawn when the warnings are read warns nothing', async () => {
  const w = await setup();
  frame(w);
  w._missingTextureWarns = new Set();
  // Logic's thread held inside setSprite (a preemption) past the emit's end.
  const raced = frame(w, { between: () => recycleUpToSetSpritesSheet(E) });
  assert.deepEqual(raced.listed, [E]);
  assert.deepEqual(raced.printed, []);
  finishSpawn(E);
  assert.equal(frame(w).texture, MONEY);
  Layer.reset();
});

test('N-671: a live sprite whose sheet has no such animation still warns, naming its sheet, animation and entity', async () => {
  const w = await setup();
  w._missingTextureWarns = new Set();
  SpriteRenderer.animationState[E] = 7;
  SpriteRenderer.renderDirty[E] = 1;
  SpriteRenderer.keyedDirty[E] = 1;
  const got = frame(w);
  assert.deepEqual(got.listed, [E]);
  assert.equal(got.texture, INVALID_TEXTURE);
  assert.deepEqual(got.printed, [
    `[PRE_RENDER] no global anim for sheetId=1 animState=7 entity=${E}; using INVALID textureId`,
  ]);
  Layer.reset();
});

/**
 * N-677, the other half of the race: the despawn and the whole next spawn land between the collect and the emit. The
 * collect stashed the money's pose (x 300); the emit reads the sprite columns live, which are the new entity's by then.
 */
function recycleWhole(e) {
  recycleUpToSetSpritesSheet(e);
  Transform.endLife(e);
  Transform.x[e] = 900;
  SpriteRenderer.scaleX[e] = 2;
  SpriteRenderer.animationState[e] = 0;
  SpriteRenderer.renderDirty[e] = 1;
  SpriteRenderer.keyedDirty[e] = 1;
  Transform.active[e] = 1;
}

/** The queue row the collect gave entity e this frame (the full emit writes collector row i at queue row i). */
function rowOf(w, e) {
  for (let r = 0; r < w.renderQueueCount[0]; r++) if (w._renderableIndex[r] === e) return r;
  return -1;
}

for (const keyed of [false, true]) {
  test(`N-677: the row of a slot recycled whole between the collect and the emit draws nothing that frame (${keyed ? 'keyed' : 'not keyed'})`, async () => {
    const w = await setup({ keyed });
    frame(w);
    const raced = frame(w, { between: () => recycleWhole(E) });
    // It drew the new entity (animation 0's texture, scale 2) where the money lay (x 300) before the emit checked the
    // frame the slot's life ended in.
    assert.equal(raced.texture, -1, 'nothing where the money lay');
    const r = rowOf(w, E);
    assert.ok(r >= 0, 'the collect listed the money');
    assert.equal(w.renderQueueTextureId[r], INVALID_TEXTURE);
    assert.equal(w.renderQueueAlpha[r], 0);
    assert.equal(w.renderQueueScaleX[r], 0);
    assert.equal(w.renderQueueX[r], -10000);
    assert.equal(SpriteRenderer.keyedDirty[E], 1, 'its keyed flag stays for the frame that draws the new entity');
    for (let e = 0; e < N; e++) {
      if (e !== E) assert.equal(w.renderQueueTextureId[rowOf(w, e)], 0, `entity ${e} drawn as before`);
    }
    const next = frame(w);
    assert.deepEqual(next.printed, []);
    const n = rowOf(w, E);
    assert.equal(w.renderQueueX[n], 900, 'the next frame draws the new entity where it is');
    assert.equal(w.renderQueueTextureId[n], 0);
    assert.equal(w.renderQueueScaleX[n], 2);
    Layer.reset();
  });
}
