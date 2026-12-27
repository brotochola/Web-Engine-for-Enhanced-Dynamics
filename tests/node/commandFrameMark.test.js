import test from 'node:test';
import assert from 'node:assert/strict';

import {
  bindCommandRing,
  createCommandRingSab,
  drainCommandRing,
  enqueueFrameMark,
  enqueueSetTransform,
} from '../../src/box2d/box2dCommandRing.js';
import { poseTimeOf } from '../../src/util/poseSlots.js';
import { TIME_ORIGIN } from '../../src/util/frameClock.js';
import { loadWorker } from '../bench/workerHarness.mjs';
import { commandsClaimed } from '../helpers/commandRingCounts.mjs';

// N-701: each logic frame starts with a mark in physics' command ring, stamped with when the frame began, before any of
// its commands; physics' step passes a mark (and takes what follows it) only once that frame began half a frame or more
// before its own (the host's limit), so a step takes the whole logic frame of the refresh before and nothing of the
// frame running beside it. A body moved by its pose setters every tick then moves a tick a step, where it moved 0, 1 or
// 2 as the race between the two workers fell (the owner's APC demo, 2026-12-19).

/** The SET_TRANSFORM x values the drain hands to physics, and the drain's count. */
function drain(sab, limit) {
  const xs = [];
  const n = drainCommandRing(new Int32Array(sab), new Float32Array(sab), {
    setTransform: (entity, x) => xs.push(x),
  }, limit);
  return { xs, n };
}

test('a step takes the logic frames that began before its limit, and stops at the mark of a newer one', () => {
  const sab = createCommandRingSab(64);
  bindCommandRing(sab);
  try {
    const t = (ms) => poseTimeOf(1_000_000 + ms);
    // Logic frame A (began at 0 ms) moved the body to 4, frame B (16.7 ms) to 8, frame C (33.3 ms) to 12.
    enqueueFrameMark(t(0));
    enqueueSetTransform(0, 4, 0, 1, 0);
    enqueueFrameMark(t(16.7));
    enqueueSetTransform(0, 8, 0, 1, 0);
    enqueueFrameMark(t(33.3));
    enqueueSetTransform(0, 12, 0, 1, 0);
    // Physics' step at 25 ms (its limit 25 - 8.3): frame A is taken, frame B began after the limit and waits.
    assert.deepEqual(drain(sab, t(16.7)).xs, [4], 'frame B waits for the next step');
    assert.deepEqual(drain(sab, t(16.7)).xs, [], 'and stays waiting at the same limit');
    // The next step (limit 33.3): B is taken, C waits.
    assert.deepEqual(drain(sab, t(33.3)).xs, [8]);
    // No limit (a lockstep frame): everything.
    assert.deepEqual(drain(sab, 0), { xs: [12], n: 1 }, 'the count: the command, not the mark before it');
    assert.equal(drain(sab, 0).n, 0, 'the ring is empty');
    enqueueFrameMark(t(50));
    enqueueFrameMark(t(66.7));
    assert.deepEqual(drain(sab, 0), { xs: [], n: 0 }, 'marks alone: no command taken');
  } finally {
    bindCommandRing(null);
  }
});

test('a mark compares across the wrap of the time word', () => {
  const sab = createCommandRingSab(64);
  bindCommandRing(sab);
  try {
    // The 30-bit word (poseSlots.js poseTimeOf): its largest value less 10, and 20 past it, negative.
    const before = 2 ** 29 - 11;
    const after = ((2 ** 29 + 19) << 2) >> 2;
    enqueueSetTransform(0, 1, 0, 1, 0);
    enqueueFrameMark(after);
    enqueueSetTransform(0, 2, 0, 1, 0);
    assert.deepEqual(drain(sab, before).xs, [1], 'what came before the mark is taken; a frame after the wrap is newer');
    assert.deepEqual(drain(sab, after + 1).xs, [2]);
  } finally {
    bindCommandRing(null);
  }
});

test("logic marks each frame's start in the ring, stamped with when it began, before the frame's ticks", async () => {
  const logic = await loadWorker('logicWorker.js', 'logicWorker');
  const sab = createCommandRingSab(64);
  bindCommandRing(sab);
  try {
    const i32 = new Int32Array(sab);
    const start = commandsClaimed(i32);
    logic.lastFrameTime = 1234.5;
    logic._markFrameStart();
    assert.equal(commandsClaimed(i32), start + 1, 'one mark');
    const base = 4 + (start & 63) * 8;
    assert.equal(i32[base + 1], 48, 'FRAME_MARK');
    assert.equal(i32[base + 3], poseTimeOf(TIME_ORIGIN + 1234.5), "the frame's start");
    logic._injectedDeltaTime = 16.67;
    logic._markFrameStart();
    assert.equal(commandsClaimed(i32), start + 1, 'a lockstep frame marks nothing (its step takes every command)');
  } finally {
    logic._injectedDeltaTime = 0;
    bindCommandRing(null);
  }
});
