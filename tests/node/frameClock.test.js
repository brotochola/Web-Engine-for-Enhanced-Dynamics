// E-24: the frame clock is the instrument the CPU trace could not be.
//
// A stamp that cannot be checked will be believed anyway. These tests are the
// checks that do not need a browser: the physics host's stamp, a
// publish/stamp round trip on a real SharedArrayBuffer, and the
// verdict rules named before the Predator run. The cross-realm time origin
// is the one thing Node cannot see. The browser probe refuses a phase claim
// when that check fails.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HEADER_BYTES,
  SLOT_BYTES,
  SLOT_COUNT,
  FRAME_CLOCK_BYTES,
  FRAME_CLOCK_SLOTS,
  frameClockSlot,
  createFrameClockBuffer,
  bindFrameClock,
  publishFrame,
  stampStep,
  readSlot,
  readPhaseSample,
} from '../../src/util/frameClock.js';
import { summarizePhase } from '../bench/framePhaseSummary.mjs';
import { startHostInNode } from '../helpers/physicsHostInNode.mjs';

test("the physics host stamps its slot each frame, before Box2D's module is in", () => {
  // The host started in Node, its module never coming: a frame steps nothing but still stamps (stampStep).
  const host = startHostInNode();
  const clock = bindFrameClock(createFrameClockBuffer());
  const slot = frameClockSlot('physics');
  const abs = performance.timeOrigin + performance.now();
  publishFrame(clock, abs);
  const count = 4;
  host.send({
    msg: 'init',
    config: { physics: { noLimitFPS: true }, debug: { verboseWorkers: true } },
    globalEntityCount: count,
    frameClockSlot: slot,
    buffers: {
      frameClock: clock.sab,
      componentData: {
        // Room for Transform's link region (its orphan list alone is 4 KB) and the columns of a few entities.
        Transform: new SharedArrayBuffer(1 << 16),
        RigidBody: new SharedArrayBuffer(1 << 16),
        Collider: new SharedArrayBuffer(1 << 16),
      },
    },
  });
  assert.deepEqual(host.posted.filter((m) => m.msg === 'error'), [], 'the init binds its blocks');
  assert.equal(readSlot(clock, slot).start, 0, 'no frame before the start');
  host.send({ msg: 'start' });
  host.send({ msg: 'pause' });
  const stamped = readSlot(clock, slot);
  assert.ok(stamped.start >= abs && stamped.end >= stamped.start, `start ${stamped.start}, end ${stamped.end}`);
  assert.equal(stamped.gen, 1);
  for (let other = 0; other < SLOT_COUNT; other++) {
    if (other !== slot) assert.equal(readSlot(clock, other).start, 0, `slot ${other} untouched`);
  }
});

test('layout and slots', () => {
  assert.equal(HEADER_BYTES, 32);
  assert.equal(SLOT_BYTES, 32);
  assert.equal(FRAME_CLOCK_BYTES, HEADER_BYTES + SLOT_COUNT * SLOT_BYTES);
  assert.equal(frameClockSlot('physics'), FRAME_CLOCK_SLOTS.physics);
  assert.equal(frameClockSlot('logic', 0), 5);
  assert.equal(frameClockSlot('logic', 8), -1);
  assert.equal(frameClockSlot('spatial', 0), 13);
  assert.equal(frameClockSlot('spatial', 8), -1);
});

// LW-5: the lighting worker's slot comes after the custom workers', so no slot an older worker had moved, and the
// last custom copy cannot reach it.
test('the lighting worker has the last slot and moves no other', () => {
  assert.deepEqual(
    [FRAME_CLOCK_SLOTS.main, FRAME_CLOCK_SLOTS.physics, FRAME_CLOCK_SLOTS.renderer, FRAME_CLOCK_SLOTS.misc, FRAME_CLOCK_SLOTS.preRender],
    [0, 1, 2, 3, 4],
  );
  assert.equal(frameClockSlot('logic', 7), 12);
  assert.equal(frameClockSlot('spatial', 7), 20);
  assert.equal(frameClockSlot('custom', 0), 21);
  assert.equal(frameClockSlot('custom', 7), 28);
  assert.equal(frameClockSlot('custom', 8), -1, 'a ninth custom copy does not take the lighting slot');
  assert.equal(frameClockSlot('lighting'), 29);
  assert.equal(SLOT_COUNT, 30);
  assert.equal(FRAME_CLOCK_BYTES, 992);

  const view = bindFrameClock(createFrameClockBuffer());
  const abs = 1_700_000_000_000;
  publishFrame(view, abs);
  stampStep(view, frameClockSlot('lighting'), Float64Array.of(abs + 2, abs + 2.5));
  const lighting = readPhaseSample(view).slots.find((s) => s.name === 'lighting');
  assert.ok(lighting, 'the sample names the slot');
  assert.equal(lighting.start, abs + 2);
  assert.equal(lighting.end, abs + 2.5);
});

test('publish and stamp round-trip on one buffer', () => {
  const view = bindFrameClock(createFrameClockBuffer());
  const abs = 1_700_000_000_000;
  const gen = publishFrame(view, abs);
  assert.equal(gen, 1);
  stampStep(view, frameClockSlot('main'), Float64Array.of(abs, abs + 1.25));
  stampStep(view, frameClockSlot('preRender'), Float64Array.of(abs + 0.4, abs + 7.1));
  const sample = readPhaseSample(view);
  assert.equal(sample.mainGen, 1);
  assert.equal(sample.mainT0, abs);
  const main = sample.slots.find((s) => s.name === 'main');
  const pre = sample.slots.find((s) => s.name === 'preRender');
  assert.equal(main.start, abs);
  assert.equal(main.end, abs + 1.25);
  assert.equal(main.gen, 1);
  assert.equal(pre.start, abs + 0.4);
  assert.equal(pre.gen, 1);
  stampStep(view, -1, Float64Array.of(abs, abs + 1));
  stampStep(view, 99, Float64Array.of(abs, abs + 1));
  assert.equal(readPhaseSample(view).slots.length, 2);
});

function sampleAt(i, starts) {
  const t0 = 1_700_000_000_000 + i * 16.67;
  return {
    mainGen: i + 1,
    mainT0: t0,
    slots: starts.map((s) => ({
      name: s.name,
      gen: s.gen ?? i + 1,
      start: t0 + s.at,
      end: t0 + s.at + (s.dur ?? 5),
    })),
  };
}

const REQUIRED_STARTS = [
  { name: 'main', at: 0, dur: 0.8 },
  { name: 'physics', at: 0.3, dur: 5 },
  { name: 'renderer', at: 0.4, dur: 3 },
  { name: 'misc', at: 0.5, dur: 1 },
  { name: 'preRender', at: 0.2, dur: 7 },
  { name: 'logic0', at: 0.6, dur: 4 },
  { name: 'spatial0', at: 0.35, dur: 6 },
];

test('clustered starts are wake-together', () => {
  const samples = Array.from({ length: 40 }, (_, i) => sampleAt(i, REQUIRED_STARTS));
  const out = summarizePhase(samples);
  assert.equal(out.verdict, 'wake-together');
  assert.ok(out.spreadMs <= 2);
});

test('starts spread across the frame are offset', () => {
  const spread = REQUIRED_STARTS.map((s, i) => ({ ...s, at: i * 2.4 }));
  const samples = Array.from({ length: 40 }, (_, i) => sampleAt(i, spread));
  const out = summarizePhase(samples);
  assert.equal(out.verdict, 'offset');
  assert.ok(out.spreadMs >= 8);
});

test('a worker on a different epoch breaks the clock', () => {
  const bad = REQUIRED_STARTS.map((s) =>
    s.name === 'physics' ? { ...s, at: 5000 } : s
  );
  const samples = Array.from({ length: 40 }, (_, i) => sampleAt(i, bad));
  const out = summarizePhase(samples);
  assert.equal(out.verdict, 'clock-broken');
  assert.ok(out.broken.includes('physics'));
});

test('a scene without physics has a verdict, which names physics as absent', () => {
  const samples = Array.from({ length: 40 }, (_, i) => sampleAt(i, REQUIRED_STARTS.filter((s) => s.name !== 'physics')));
  const out = summarizePhase(samples);
  assert.equal(out.verdict, 'wake-together');
  assert.deepEqual(out.absent, ['physics']);
});

test('a step under the clock\'s grain, which reads 0 long, is not torn', () => {
  const samples = Array.from({ length: 40 }, (_, i) => sampleAt(i, REQUIRED_STARTS.map((s) => (s.name === 'misc' ? { ...s, dur: 0 } : s))));
  const out = summarizePhase(samples);
  assert.equal(out.verdict, 'wake-together');
  assert.equal(out.tornRate, 0);
});

test('a stamp left from the previous frame is not a phase offset', () => {
  const samples = Array.from({ length: 40 }, (_, i) => {
    const base = sampleAt(i, REQUIRED_STARTS.filter((s) => s.name !== 'misc'));
    base.slots.push({
      name: 'misc',
      gen: i,
      start: base.mainT0 - 16.6,
      end: base.mainT0 - 16.6 + 1,
    });
    return base;
  });
  const out = summarizePhase(samples);
  assert.equal(out.verdict, 'wake-together');
  assert.ok(out.spreadMs <= 2);
});

test('a quick worker that woke before main, its slot at the next frame\'s step already, is no offset', () => {
  // main reads the slots as its frame starts; spatial woke 0.1 ms before it and has done that frame's step.
  const samples = Array.from({ length: 40 }, (_, i) =>
    sampleAt(i, REQUIRED_STARTS.map((s) => (s.name === 'spatial0' ? { ...s, at: 16.67 - 0.1, dur: 0.04 } : s))));
  const out = summarizePhase(samples);
  assert.equal(out.verdict, 'wake-together');
  assert.ok(out.spreadMs <= 2);
});

test('torn stamps are not a phase', () => {
  const samples = Array.from({ length: 40 }, (_, i) =>
    sampleAt(i, REQUIRED_STARTS.map((s) => ({ ...s, dur: 80 })))
  );
  const out = summarizePhase(samples);
  assert.equal(out.verdict, 'clock-broken');
});

test('a short capture is not a verdict', () => {
  const out = summarizePhase(Array.from({ length: 5 }, (_, i) => sampleAt(i, REQUIRED_STARTS)));
  assert.equal(out.verdict, 'thin');
});
