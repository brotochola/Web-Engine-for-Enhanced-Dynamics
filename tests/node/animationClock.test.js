// DX-GPUANIM phase 1 (docs/internal/GPU_ANIMATION_PLAN.md): every sprite animation's frame comes from a clock
// (src/util/animationClock.js, and wasm/preRenderEmit.c sprite_clock float for float): the halves the GPU record will
// hold, the rate, the units an anchor has run, the anchor's restart, its kept and re-anchored rate changes and its
// freeze; the setters that stamp a new animation, and the turns that keep it; and pre-render taking the frame from the
// clock, the same however often it emits.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  CLOCK_ANCHORED,
  CLOCK_MASK,
  CLOCK_RATE_MAX,
  clockAnchor,
  clockMsFor,
  clockNow,
  clockRate,
  clockTime,
  clockUnits,
  fromHalf,
  toHalf,
} from '../../src/util/animationClock.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { SpriteRenderer, setAnimationAt } from '../../src/components/spriteRenderer.js';
import { DirectionalSprite, FACING_FROM } from '../../src/components/directionalSprite.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Transform } from '../../src/components/transform.js';
import { LightEmitter } from '../../src/components/lightEmitter.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { buildDirectionTable } from '../../src/core/spriteDirections.js';
import { HAS_SPRITE } from '../../src/core/entityTypes.js';
import { Layer } from '../../src/core/layer.js';
import { resetWarnOnce } from '../../src/util/dxWarn.js';
import { bootEmitWorker, oneAnimationMetadata } from '../helpers/preRenderEmitBoot.mjs';

test('every finite half reads back as itself, and a float rounds to its nearest half, ties to even', () => {
  for (let h = 0; h < 0x7c00; h++) assert.equal(toHalf(fromHalf(h)), h, `half ${h.toString(16)}`);
  // 1 + 2^-11 lies halfway between 1 and the next half (1 + 2^-10): to even, 1.
  assert.equal(toHalf(1 + 2 ** -11), toHalf(1));
  // 1 + 3 · 2^-11 lies halfway between 1 + 2^-10 and 1 + 2^-9: to even, the second.
  assert.equal(fromHalf(toHalf(1 + 3 * 2 ** -11)), 1 + 2 ** -9);
  assert.equal(fromHalf(toHalf(2 ** -24)), 2 ** -24, 'the smallest subnormal');
});

test("the rate: frames a ms from animationSpeed's frames per 1/60 s, an f16, 0 for a speed that holds the frame", () => {
  assert.equal(clockRate(0.2), fromHalf(toHalf(Math.fround(Math.fround(0.2) * Math.fround(0.06)))));
  assert.ok(Math.abs(clockRate(0.2) - 0.012) < 0.012 / 1024, 'within half an f16 step of 12 frames a second');
  for (const held of [0, -0, -1, NaN]) assert.equal(clockRate(held), 0, `speed ${held}`);
  assert.equal(clockRate(1e9), CLOCK_RATE_MAX, 'the fastest clock');
  assert.equal(clockRate(Infinity), CLOCK_RATE_MAX);
});

test('the units an anchor has run: elapsed ms in 30 bits times its rate, its frozen units at rate 0', () => {
  const rate = clockRate(0.25); // 15 frames a second
  assert.equal(clockUnits(1000, 1000, rate), 0);
  assert.equal(clockUnits(2000, 1000, rate), Math.trunc(Math.fround(1000 * rate)));
  // A stamp just before the clock's wrap: the elapsed time runs on across it.
  assert.equal(clockUnits(500, CLOCK_MASK - 499, rate), Math.trunc(Math.fround(1000 * rate)));
  assert.equal(clockUnits(123456, 7, 0), 7, 'frozen');
  assert.equal(clockTime(-1), CLOCK_MASK, 'a time wraps into 30 bits');
  assert.equal(clockTime(2 ** 30 + 5.9), 5);
  // A re-anchor that far back shows the frame it showed, or the next.
  for (const units of [0, 1, 7, 100, 12345]) {
    const ms = clockMsFor(units, rate);
    const back = clockUnits(10 ** 6, 10 ** 6 - ms, rate);
    assert.ok(back === units || back === units + 1, `${units} frames: ${back} after the re-anchor`);
  }
});

test('an anchor restarts at its stamp, keeps a rate within 1/64, re-anchors past it where it is, and freezes', () => {
  const start = new Uint32Array(1);
  const rate = new Float32Array(1);
  const play = new Uint32Array(1);
  const run = (stamp, speed, now) => clockAnchor(start, rate, play, 0, stamp, speed, now);
  // A new stamp: frame 0 at it, 12 frames a second after.
  assert.equal(run(5000, 0.2, 5000), 0);
  assert.equal(play[0], (5000 | CLOCK_ANCHORED) >>> 0);
  const atSecond = run(5000, 0.2, 6000);
  assert.ok(atSecond === 11 || atSecond === 12, `a second at 12 fps: ${atSecond}`);
  // A change under 1/64: the anchor keeps its rate (drawn within 1/64 of the asked one).
  const kept = rate[0];
  run(5000, 0.2 * 1.01, 6000);
  assert.equal(rate[0], kept, 'the rate kept');
  // Twice as fast: re-anchored where it is, then on at the new rate.
  const before = run(5000, 0.2 * 1.01, 7000);
  const after = run(5000, 0.4, 7000);
  assert.notEqual(rate[0], kept, 'the rate taken');
  assert.ok(after === before || after === before + 1, `re-anchored at ${before}: ${after}`);
  const later = run(5000, 0.4, 8000);
  assert.ok(Math.abs(later - after - 24) <= 1, `24 frames a second on: ${later - after}`);
  // Speed 0 holds the frame; a speed again goes on from it.
  const held = run(5000, 0, 8000);
  assert.equal(held, later);
  assert.equal(run(5000, 0, 99000), held, 'frozen');
  assert.equal(rate[0], 0);
  const resumed = run(5000, 0.2, 99000);
  assert.ok(resumed === held || resumed === held + 1, `resumed at ${held}: ${resumed}`);
  // A new stamp at speed 0: frame 0, held.
  assert.equal(run(120000, 0, 130000), 0);
});

// ── The setters ──

const N = 8;
const LPC = ['walk_up', 'walk_left', 'walk_down', 'walk_right', 'idle_up', 'idle_left', 'idle_down', 'idle_right', 'die'];

function bind() {
  SpriteRenderer.initializeArrays(new SharedArrayBuffer(SpriteRenderer.getBufferSize(N)), N);
  DirectionalSprite.initializeArrays(new SharedArrayBuffer(DirectionalSprite.getBufferSize(N)), N);
  RigidBody.initializeArrays(new SharedArrayBuffer(RigidBody.getBufferSize(N)), N);
  Transform.initializeArrays(new SharedArrayBuffer(Transform.getBufferSize(N)), N);
  for (const k of ['x', 'y', 'rotC', 'rotS']) Transform[k] = new Float32Array(N);
  for (const k of ['vx', 'vy']) RigidBody[k] = new Float32Array(N);
  Transform.rotC.fill(1);
  LightEmitter.clearArrays();
  DirectionalSprite._tables = [];
}

function sheet(name, animations) {
  const indexToName = {};
  const anims = {};
  animations.forEach((n, k) => {
    indexToName[k] = n;
    anims[n] = { originalName: n, index: k };
  });
  const directions = buildDirectionTable(name, undefined, animations, []);
  SpriteSheetRegistry.registerProxy(name, { isProxy: true, targetSheet: 'bigAtlas', prefix: `${name}_`, animations: anims, indexToName, directions });
  SpriteSheetRegistry.frameDimensions.set(name, new Map());
  return SpriteSheetRegistry.getSpritesheetId(name);
}

/** The sim clock at `ms` (stopped: every read gives it). */
function clockAt(ms) {
  Time._setSimNow(ms);
}

beforeEach(() => {
  SpriteSheetRegistry.clearForSceneUnload();
  resetWarnOnce();
  bind();
  Time.bind(new SharedArrayBuffer(CLOCK_BYTES));
});

afterEach(() => {
  Time.unbind();
});

test('setAnimation stamps another animation, not the same one nor a loop flag alone', () => {
  const id = sheet('plain', ['run', 'jump', 'fall']);
  SpriteRenderer.spritesheetId[0] = id;
  SpriteRenderer.animationState[0] = 255;
  clockAt(1000);
  assert.equal(clockNow(), 1000);
  setAnimationAt(0, HAS_SPRITE, 'run', true);
  assert.equal(SpriteRenderer.animationStart[0], 1000, 'a new animation starts now');
  clockAt(2500);
  setAnimationAt(0, HAS_SPRITE, 'run', true);
  assert.equal(SpriteRenderer.animationStart[0], 1000, 'the same animation runs on');
  setAnimationAt(0, HAS_SPRITE, 'run', false);
  assert.equal(SpriteRenderer.animationStart[0], 1000, 'a loop flag alone keeps the clock');
  setAnimationAt(0, HAS_SPRITE, 'jump', false);
  assert.equal(SpriteRenderer.animationStart[0], 2500, 'another animation starts at its frame 0');
});

test('a DirectionalSprite keeps its clock through a turn; another group or a pinned animation restarts it', () => {
  const id = sheet('civil', LPC);
  SpriteRenderer.active[0] = 1;
  SpriteRenderer.scaleX[0] = 1;
  SpriteRenderer.scaleY[0] = 1;
  SpriteRenderer.spritesheetId[0] = id;
  SpriteRenderer.animationState[0] = 255;
  DirectionalSprite.resetRow(0);
  DirectionalSprite.facingFrom[0] = FACING_FROM.MANUAL;
  DirectionalSprite.facing[0] = 0;
  clockAt(400);
  DirectionalSprite.setGroup(0, 'walk');
  assert.equal(SpriteRenderer.animationStart[0], 400);
  const right = SpriteRenderer.animationState[0];
  clockAt(900);
  DirectionalSprite.facing[0] = Math.PI;
  DirectionalSprite.resolve(0);
  assert.notEqual(SpriteRenderer.animationState[0], right, 'it turned');
  assert.equal(SpriteRenderer.animationStart[0], 400, 'the walk cycle runs on through the turn');
  DirectionalSprite.setGroup(0, 'walk');
  assert.equal(SpriteRenderer.animationStart[0], 400, 'the group it plays: nothing restarts');
  clockAt(1300);
  DirectionalSprite.setGroup(0, 'idle');
  assert.equal(SpriteRenderer.animationStart[0], 1300, 'another group');
  clockAt(1700);
  DirectionalSprite.pin(0, LPC.indexOf('die'));
  assert.equal(SpriteRenderer.animationStart[0], 1700, 'a pinned animation');
});

// ── Pre-render ──

test("pre-render takes the frame from the clock: again at the same time, the same frame; a new stamp's frame 0", async () => {
  Layer.reset();
  Layer.initializeFromConfig({}, { decals: {}, castedShadows: {}, entities: {}, lighting: {} }, true);
  try {
    const { worker: w } = await bootEmitWorker(2, { textureMetadata: oneAnimationMetadata(8) });
    Transform.active[0] = 1;
    Transform.x[0] = 100;
    Transform.y[0] = 100;
    Transform.rotC[0] = 1;
    SpriteRenderer.active[0] = 1;
    SpriteRenderer.spritesheetId[0] = 1;
    SpriteRenderer.animationState[0] = 0;
    SpriteRenderer.isAnimated[0] = 1;
    SpriteRenderer.loop[0] = 1;
    SpriteRenderer.animationSpeed[0] = 0.25; // 15 frames a second
    SpriteRenderer.animationStart[0] = 10000;
    SpriteRenderer.scaleX[0] = 1;
    SpriteRenderer.scaleY[0] = 1;
    SpriteRenderer.alpha[0] = 1;
    const emitAt = (now) => {
      w._clockNow = now;
      w._renderableCount = 0;
      w._bindCollectPoses();
      w.collectRenderable(0, 0);
      w.buildRenderQueue(1000 / 60);
      w._queueBuf ^= 1;
      return w.entityFrameIndex[0];
    };
    assert.equal(emitAt(10000), 0, 'the stamp: frame 0');
    const at = emitAt(10400);
    assert.equal(at, Math.trunc(Math.fround(400 * clockRate(0.25))) % 8, '400 ms at 15 frames a second');
    // The same time again (a second queue, a frame that emits twice): the same frame, not one more.
    assert.equal(emitAt(10400), at);
    assert.equal(emitAt(10400), at);
    // A frame skipped: the clock jumps with the time (a frame per emit no longer caps it).
    assert.equal(emitAt(12000), Math.trunc(Math.fround(2000 * clockRate(0.25))) % 8);
    // A new stamp (setAnimation, setSpritesheet, a spawn): its frame 0.
    SpriteRenderer.animationStart[0] = 12000;
    assert.equal(emitAt(12000), 0);
    assert.equal(w.renderQueueTextureId[0], 0, 'the queue shows it');
  } finally {
    Layer.reset();
  }
});
