// DX-GPUANIM phase 1 (docs/internal/GPU_ANIMATION_PLAN.md): every sprite animation's frame comes from a clock
// (src/util/animationClock.js, and wasm/preRenderEmit.c clock_units and sprite_frame float for float): the halves the
// GPU record will hold, the rate, the units an anchor has run, the frame rule; the setters that keep the anchor (a new
// animation restarts it, a speed change re-anchors it where it is or keeps it within 1/64, speed 0 freezes it, a turn
// keeps it, a loop played once from now finishes its cycle); the registry's frame counts the logic worker ends
// animations by (phase 2, tests/node/animationEnd.test.js); and pre-render taking the frame from the clock, the same
// however often it emits.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  CLOCK_MASK,
  CLOCK_RATE_MAX,
  clockCycleStart,
  clockFrame,
  clockMsFor,
  clockNow,
  clockRate,
  clockRateInto,
  clockRateOf,
  clockTime,
  clockUnits,
  fromHalf,
  RATE,
  toHalf,
} from '../../src/util/animationClock.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { SETTER_ARGS } from '../../src/core/setterArgs.js';
import {
  DEFAULT_ANIMATION_RATE,
  DEFAULT_ANIMATION_SPEED,
  SpriteRenderer,
  setAnimationAt,
  setAnimationSpeedAt,
} from '../../src/components/spriteRenderer.js';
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

/** The half's number by its formula (fromHalf before N-526 read it so). */
function halfByFormula(h) {
  const sign = h & 0x8000 ? -1 : 1;
  const exp = (h >>> 10) & 0x1f;
  const mant = h & 0x3ff;
  if (exp === 0) return sign * mant * 2 ** -24;
  if (exp === 0x1f) return mant ? NaN : sign * Infinity;
  return sign * (1 + mant / 1024) * 2 ** (exp - 15);
}

test('N-526: fromHalf by bits and clockRateOf by the float32 rounding give the formula\'s numbers', () => {
  for (let h = 0; h < 0x10000; h++) assert.ok(Object.is(fromHalf(h), halfByFormula(h)), `half ${h.toString(16)}`);
  const byFormula = (raw) => {
    const r = Math.fround(raw);
    return r > 0 ? halfByFormula(toHalf(r < CLOCK_RATE_MAX ? r : CLOCK_RATE_MAX)) : 0;
  };
  const edges = [0, -0, -1, NaN, Infinity, CLOCK_RATE_MAX, 4.0001, 3.999, 2 ** -14, 2 ** -14 * (1 - 2 ** -12), 2 ** -15,
    2 ** -24, 2 ** -25, 1e-9, 1 + 2 ** -11, 1 + 3 * 2 ** -11, 2 - 2 ** -12, 0.012];
  for (const raw of edges) {
    assert.ok(Object.is(clockRateOf(raw), byFormula(raw)), `rate ${raw}`);
    // The per-tick form leaves the same rate in RATE (no double returned to box).
    clockRateInto(raw);
    assert.ok(Object.is(RATE[0], byFormula(raw)), `RATE ${raw}`);
  }
  // Every float32 the walkers' speeds give (0..4 frames a ms) at a stride, and a sweep below the half's normals.
  for (let bits = 0x38000000; bits < 0x40800000; bits += 0x3fd) {
    const r = new Float32Array(new Uint32Array([bits]).buffer)[0];
    assert.ok(Object.is(clockRateOf(r), byFormula(r)), `rate ${r}`);
  }
  for (let k = 1; k < 20000; k++) {
    const r = k * 3.1e-9;
    assert.ok(Object.is(clockRateOf(r), byFormula(r)), `rate ${r}`);
  }
});

test("the rate: frames a ms from animationSpeed's frames per 1/60 s, an f16, 0 for a speed that holds the frame", () => {
  assert.equal(clockRate(0.2), fromHalf(toHalf(Math.fround(Math.fround(0.2) * Math.fround(0.06)))));
  assert.ok(Math.abs(clockRate(0.2) - 0.012) < 0.012 / 1024, 'within half an f16 step of 12 frames a second');
  assert.equal(DEFAULT_ANIMATION_RATE, clockRate(DEFAULT_ANIMATION_SPEED));
  for (const held of [0, -0, -1, NaN]) assert.equal(clockRate(held), 0, `speed ${held}`);
  assert.equal(clockRate(1e9), CLOCK_RATE_MAX, 'the fastest clock');
  assert.equal(clockRate(Infinity), CLOCK_RATE_MAX);
});

test('the units an anchor has run: elapsed ms in 30 bits times its rate, its frozen units at rate 0', () => {
  const rate = clockRate(0.25); // 15 frames a second
  assert.equal(clockUnits(1000, 1000, rate), 0);
  assert.equal(clockUnits(2000, 1000, rate), Math.trunc(Math.fround(1000 * rate)));
  // A start just before the clock's wrap: the elapsed time runs on across it.
  assert.equal(clockUnits(500, CLOCK_MASK - 499, rate), Math.trunc(Math.fround(1000 * rate)));
  // A start stamped a main frame ahead of this reader's clock: it has run nothing, not 12 days less 16 ms.
  assert.equal(clockUnits(1000, 1016, rate), 0);
  assert.equal(clockUnits(CLOCK_MASK - 3, 12, rate), 0, 'across the wrap too');
  assert.equal(clockUnits(123456, 7, 0), 7, 'frozen');
  assert.equal(clockUnits(123456, 7, NaN), 7, 'a NaN rate written by hand holds too');
  assert.equal(clockUnits(123456, 7, -1), 7, 'and a negative one');
  assert.equal(clockTime(-1), CLOCK_MASK, 'a time wraps into 30 bits');
  assert.equal(clockTime(2 ** 30 + 5.9), 5);
  // A re-anchor that far back shows the frame it showed, or the next.
  for (const units of [0, 1, 7, 100, 12345]) {
    const ms = clockMsFor(units, rate);
    const back = clockUnits(10 ** 6, 10 ** 6 - ms, rate);
    assert.ok(back === units || back === units + 1, `${units} frames: ${back} after the re-anchor`);
  }
});

test('the frame: wrapped when it loops, held on its last when it plays once', () => {
  assert.equal(clockFrame(13, true, 5), 3);
  assert.equal(clockFrame(2, false, 4), 2, 'before its end');
  assert.equal(clockFrame(13, false, 4), 3, 'past its end');
});

test('a loop played once from now: the start that finishes the cycle it is in, from the frame it shows', () => {
  Time.bind(new SharedArrayBuffer(CLOCK_BYTES));
  try {
    const rate = clockRate(0.2);
    Time._setSimNow(1100);
    // 13 frames run: frame 1 of a cycle of 4 shows, and still shows (or the next) from the new start.
    const start = clockCycleStart(0, rate, 4);
    assert.equal(clockUnits(1100, start, rate) % 4, clockUnits(1100, 0, rate) % 4);
    assert.ok(clockUnits(1100, start, rate) < 4, 'in its first cycle again');
    assert.equal(clockCycleStart(1000, rate, 4), 1000, 'in its first cycle: the clock stands');
    assert.equal(clockCycleStart(13, 0, 4), 1, 'frozen: its units within one cycle');
    assert.equal(clockCycleStart(777, rate, 1), 777, 'one frame: nothing to finish');
  } finally {
    Time.unbind();
  }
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
  // As a spawn leaves a sprite: the default speed and its rate.
  SpriteRenderer.animationSpeed.fill(DEFAULT_ANIMATION_SPEED);
  SpriteRenderer.animationRate.fill(DEFAULT_ANIMATION_RATE);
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

/** Entity i's frames run at `now`, from its anchor. */
const unitsOf = (i, now) => clockUnits(now, SpriteRenderer.animationStart[i], SpriteRenderer.animationRate[i]);

function speed(i, value) {
  SETTER_ARGS[0] = value;
  setAnimationSpeedAt(i, HAS_SPRITE);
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

test('setAnimation restarts the clock for another animation, not for the same one nor for a loop flag alone', () => {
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
  assert.equal(unitsOf(0, 2500), 0);
});

test("the registry's frame counts: a proxy's from its bigAtlas animation, 0 unknown, looked up again when sheets change", () => {
  SpriteSheetRegistry.register('bigAtlas', { animations: { hero_run: ['a', 'b', 'c'], rock: ['rock'] } });
  const bigAtlas = SpriteSheetRegistry.getSpritesheetId('bigAtlas');
  const proxy = (frames) => {
    SpriteSheetRegistry.registerProxy('hero', {
      isProxy: true, targetSheet: 'bigAtlas', prefix: 'hero_', indexToName: { 0: 'run', 1: 'gone' },
      animations: { run: { originalName: 'run', prefixedName: frames, index: 0 }, gone: { originalName: 'gone', prefixedName: 'hero_gone', index: 1 } },
    });
    return SpriteSheetRegistry.getSpritesheetId('hero');
  };
  const hero = proxy('hero_run');
  assert.equal(SpriteSheetRegistry.frameCountOf(hero, 0), 3);
  assert.equal(SpriteSheetRegistry.frameCountOf(hero, 0), 3, 'from the table');
  assert.equal(SpriteSheetRegistry.frameCountOf(hero, 1), 0, 'no such bigAtlas animation');
  assert.equal(SpriteSheetRegistry.frameCountOf(hero, 7), 0, 'no such animation');
  assert.equal(SpriteSheetRegistry.frameCountOf(0, 0), 0, 'no sheet');
  assert.equal(SpriteSheetRegistry.frameCountOf(bigAtlas, 1), 1, 'bigAtlas itself');
  proxy('rock');
  assert.equal(SpriteSheetRegistry.frameCountOf(hero, 0), 1, 'the sheet changed: looked up again');
});

test('a speed change re-anchors where the animation is, keeps a rate within 1/64, and 0 freezes it', () => {
  clockAt(5000);
  SpriteRenderer.animationStart[0] = 5000;
  // 12 frames a second for a second.
  clockAt(6000);
  const before = unitsOf(0, 6000);
  assert.ok(before === 11 || before === 12, `a second at 12 fps: ${before}`);
  // Within 1/64: the rate and the start stand (Predator's walkers set a speed every tick).
  speed(0, DEFAULT_ANIMATION_SPEED * 1.01);
  assert.equal(SpriteRenderer.animationRate[0], DEFAULT_ANIMATION_RATE, 'the rate kept');
  assert.equal(SpriteRenderer.animationStart[0], 5000, 'no re-anchor');
  // Twice as fast: re-anchored where it is, then on at the new rate.
  speed(0, 0.4);
  assert.equal(SpriteRenderer.animationRate[0], clockRate(0.4));
  const after = unitsOf(0, 6000);
  assert.ok(after === before || after === before + 1, `re-anchored at ${before}: ${after}`);
  const later = unitsOf(0, 7000);
  assert.ok(Math.abs(later - after - 24) <= 1, `24 frames a second on: ${later - after}`);
  // Speed 0 holds the frame; a speed again goes on from it.
  clockAt(7000);
  speed(0, 0);
  assert.equal(SpriteRenderer.animationRate[0], 0);
  assert.equal(unitsOf(0, 99000), later, 'frozen where it was');
  clockAt(99000);
  speed(0, 0.2);
  const resumed = unitsOf(0, 99000);
  assert.ok(resumed === later || resumed === later + 1, `resumed at ${later}: ${resumed}`);
  // The facade's speed goes through the setter (a demo writes this.spriteRenderer.animationSpeed).
  const facade = Object.create(SpriteRenderer.prototype);
  Object.defineProperty(facade, 'index', { value: 0 });
  facade.animationSpeed = 0.8;
  assert.equal(SpriteRenderer.animationRate[0], clockRate(0.8), 'the facade re-anchors too');
  assert.equal(facade.animationSpeed, Math.fround(0.8));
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

test("pre-render takes the frame from the clock: again at the same time, the same frame; a new start's frame 0", async () => {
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
    SpriteRenderer.animationRate[0] = clockRate(0.25);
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
    assert.equal(emitAt(10000), 0, 'the start: frame 0');
    const at = emitAt(10400);
    assert.equal(at, Math.trunc(Math.fround(400 * clockRate(0.25))) % 8, '400 ms at 15 frames a second');
    // The same time again (a second queue, a frame that emits twice): the same frame, not one more.
    assert.equal(emitAt(10400), at);
    assert.equal(emitAt(10400), at);
    // A frame skipped: the clock jumps with the time (a frame per emit no longer caps it).
    assert.equal(emitAt(12000), Math.trunc(Math.fround(2000 * clockRate(0.25))) % 8);
    // A new start (setAnimation, setSpritesheet, a spawn): its frame 0.
    SpriteRenderer.animationStart[0] = 12000;
    assert.equal(emitAt(12000), 0);
    assert.equal(w.renderQueueTextureId[0], 0, 'the queue shows it');
    // Pre-render reads the clock before the main thread moves it, and a logic worker starts an attack on the moved one:
    // frame 0, not the last frame for one frame.
    SpriteRenderer.loop[0] = 0;
    SpriteRenderer.animationStart[0] = 13016;
    assert.equal(emitAt(13000), 0, 'a start ahead of the frame');
  } finally {
    Layer.reset();
  }
});
