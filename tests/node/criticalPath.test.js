import { test } from 'node:test';
import assert from 'node:assert/strict';
import { criticalPathSummary, formatCriticalPath } from '../bench/criticalPath.mjs';

// E-223: tests/bench/criticalPath.mjs groups the frame clock's steps by the frame whose bell came before each started.

const FRAME = 1000 / 60;
const T0 = 1_000_000;

/** One sample a main-thread frame: its gen and t0, and the slots as given (name, gen stamped, start, end). */
function sample(frame, slots) {
  return { mainGen: frame + 1, mainT0: T0 + frame * FRAME, slots };
}
const at = (frame, ms) => T0 + frame * FRAME + ms;

test('the worker that finishes last gates the frame, by its lead over the next', () => {
  const samples = [];
  for (let f = 0; f < 3; f++) {
    samples.push(sample(f, [
      { name: 'main', gen: f + 1, start: at(f, 0), end: at(f, 0.1) },
      { name: 'physics', gen: f + 1, start: at(f, 0), end: at(f, 10) },
      { name: 'logic0', gen: f + 1, start: at(f, 0), end: at(f, 6) },
    ]));
  }
  const s = criticalPathSummary(samples);
  assert.equal(s.frames, 3);
  const physics = s.workers.find((w) => w.worker === 'physics');
  const logic = s.workers.find((w) => w.worker === 'logic0');
  assert.equal(physics.gates, 3);
  assert.equal(logic.gates, 0);
  assert.ok(Math.abs(physics.leadP50Ms - 4) < 1e-6);
  assert.ok(Math.abs(s.criticalP50Ms - 10) < 1e-6);
  assert.equal(s.framesOverBudget, 0);
  assert.ok(!s.workers.some((w) => w.worker === 'main'), 'the main thread is not a worker on the path');
  assert.match(formatCriticalPath(s), /physics\s+3\s+100 %/);
});

test('a step longer than a frame belongs to the frame it started in, and the worker skips the next', () => {
  // spatial starts in frame 0 and runs 25 ms: stampStep writes the gen seen at its end (frame 1's).
  const samples = [
    sample(0, [{ name: 'physics', gen: 1, start: at(0, 0), end: at(0, 12) }]),
    sample(1, [
      { name: 'physics', gen: 2, start: at(1, 0), end: at(1, 12) },
      { name: 'spatial0', gen: 2, start: at(0, 0), end: at(0, 25) },
    ]),
    sample(2, [
      { name: 'physics', gen: 3, start: at(2, 0), end: at(2, 12) },
      { name: 'spatial0', gen: 3, start: at(2, 0), end: at(2, 8) },
    ]),
  ];
  const s = criticalPathSummary(samples);
  assert.equal(s.frames, 3);
  const spatial = s.workers.find((w) => w.worker === 'spatial0');
  assert.equal(spatial.gates, 1);
  assert.equal(spatial.skipped, 1);
  assert.equal(spatial.unseen, 0);
  assert.equal(spatial.overBudget, 1);
  assert.equal(s.framesOverBudget, 1);
  assert.ok(Math.abs(s.criticalP99Ms - 25) < 1e-6);
});

test('a worker that stamps its start a hair before main publishes is in that frame', () => {
  const samples = [
    sample(0, [{ name: 'physics', gen: 1, start: at(0, -0.01), end: at(0, 9) }, { name: 'logic0', gen: 1, start: at(0, 0), end: at(0, 5) }]),
    sample(1, [{ name: 'physics', gen: 2, start: at(1, -0.01), end: at(1, 9) }, { name: 'logic0', gen: 2, start: at(1, 0), end: at(1, 5) }]),
  ];
  const s = criticalPathSummary(samples);
  assert.equal(s.frames, 2);
  assert.equal(s.workers.find((w) => w.worker === 'physics').skipped, 0);
  assert.ok(Math.abs(s.criticalP50Ms - 9) < 1e-6);
});

test('a worker whose start comes up to 3 ms before main\'s (main\'s frame landing late) is in that frame', () => {
  // LTP-0 (2026-12-16): on 10-15 % of frames every worker starts 1 to 2.2 ms before main's t0. The misc worker's
  // 0.05 ms step also ends before it, so its stamped gen is the frame before: the start decides, not the gen.
  const samples = [];
  for (let f = 0; f < 3; f++) {
    const early = f === 1 ? -2.2 : -0.1;
    samples.push(sample(f, [
      { name: 'physics', gen: f + 1, start: at(f, early), end: at(f, 9) },
      { name: 'misc', gen: f, start: at(f, early), end: at(f, early + 0.05) },
    ]));
  }
  const s = criticalPathSummary(samples);
  assert.equal(s.frames, 3);
  const physics = s.workers.find((w) => w.worker === 'physics');
  const misc = s.workers.find((w) => w.worker === 'misc');
  assert.equal(physics.skipped, 0);
  assert.equal(misc.skipped, 0);
  assert.equal(misc.gates, 0);
  assert.equal(s.framesOverBudget, 0);
  assert.ok(misc.finishP99Ms < 0, 'the misc worker ends before main\'s frame starts');
});

test('a step shorter than the clock can read is a step: the worker ran in every frame', () => {
  const samples = [];
  for (let f = 0; f < 4; f++) {
    samples.push(sample(f, [
      { name: 'physics', gen: f + 1, start: at(f, 0), end: at(f, 9) },
      { name: 'misc', gen: f + 1, start: at(f, 0.1), end: at(f, f % 2 === 0 ? 0.1 : 0.105) },
    ]));
  }
  const misc = criticalPathSummary(samples).workers.find((w) => w.worker === 'misc');
  assert.equal(misc.ran, 4);
  assert.equal(misc.skipped, 0);
  assert.equal(misc.unseen, 0);
});

test('a step written over before main read it is not seen, and no skipped frame', () => {
  // main reads the slots at the start of its frame. At frame 2 it comes late: spatial has begun that frame's step already,
  // and frame 1's is gone from its slot.
  const step = (f) => ({ name: 'spatial0', gen: f + 1, start: at(f, 0), end: at(f, 2) });
  const physics = (f) => ({ name: 'physics', gen: f + 1, start: at(f, 0), end: at(f, 9) });
  const samples = [
    sample(0, [physics(0), step(0)]),
    sample(1, [physics(1), step(0)]),
    sample(2, [physics(2), step(2)]),
    sample(3, [physics(3), step(3)]),
  ];
  const spatial = criticalPathSummary(samples).workers.find((w) => w.worker === 'spatial0');
  assert.equal(spatial.ran, 3);
  assert.equal(spatial.skipped, 0, 'its step of frame 0 had ended when frame 1 began');
  assert.equal(spatial.unseen, 1);
});
