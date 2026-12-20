import test from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker } from '../bench/workerHarness.mjs';
import {
  FRAME_GAP, POSE_SLOTS, POSE_SYNC, POSE_SYNC_BYTES, newFrameGap, noteFrameGap, noteFrameStart, pickFrameByTime, poseSlotOf,
  poseTimeOf,
} from '../../src/util/poseSlots.js';
import { TIME_ORIGIN } from '../../src/util/frameClock.js';

// N-701: pre-render draws the newest pose whose step began half a frame or more before its own frame, the step of the
// vsync before, not the newest published. Every worker wakes on the vsync; in a light scene physics's step of this vsync
// ended before pre-render's latch about half the time, and a third of the frames drew a step twice or skipped one.

const FRAME = 1000 / 60;

/** Pre-render's pick of physics' poses (preRenderWorker.js _pickPose): the one picker, on the pose ring. */
function pickPoseFrame(sync, ready, last, limit) {
  return pickFrameByTime(sync, ready, last, limit, POSE_SYNC.TIME_0, POSE_SLOTS);
}

/** A poseSync whose frames 1..ready began at `times[f]` (epoch ms; undefined: not stamped). */
function syncWith(ready, times) {
  const sync = new Int32Array(new SharedArrayBuffer(POSE_SYNC_BYTES));
  for (let f = Math.max(1, ready - POSE_SLOTS + 1); f <= ready; f++) {
    if (times[f] !== undefined) sync[POSE_SYNC.TIME_0 + poseSlotOf(f)] = poseTimeOf(times[f]);
  }
  Atomics.store(sync, POSE_SYNC.READY, ready);
  return sync;
}

test('the pick: the newest frame stepped half a frame or more before, whichever ended first', () => {
  const vsync = 1_766_000_000_000;
  // Frames 1..10 stepped on vsyncs 1..10, each 0.3 ms after its vsync.
  const times = {};
  for (let f = 1; f <= 10; f++) times[f] = vsync + f * FRAME + 0.3;
  // Pre-render's frame of vsync 10 began 0.1 ms after it: physics's step of vsync 10 has ended (10 is published) or not.
  const at10 = poseTimeOf(vsync + 10 * FRAME + 0.1 - FRAME / 2);
  assert.equal(pickPoseFrame(syncWith(10, times), 10, 8, at10), 9, 'step 10 ended first: the step before is drawn');
  assert.equal(pickPoseFrame(syncWith(9, times), 9, 8, at10), 9, 'step 10 not out yet: the same step');
  // Pre-render late by 2 ms: still the vsync before's.
  assert.equal(pickPoseFrame(syncWith(10, times), 10, 8, poseTimeOf(vsync + 10 * FRAME + 2 - FRAME / 2)), 9);
});

test('the pick never rewinds, never reaches a slot the next publishes may write, and takes an unstamped frame', () => {
  const vsync = 1_766_000_000_000;
  const times = {};
  for (let f = 1; f <= 12; f++) times[f] = vsync + 100;
  const early = poseTimeOf(vsync);
  assert.equal(pickPoseFrame(syncWith(12, times), 12, 11, early), 11, 'every frame too new: the one taken before again');
  assert.equal(pickPoseFrame(syncWith(12, times), 12, 3, early), 12 - (POSE_SLOTS - 2), 'no older than the ring keeps');
  assert.equal(pickPoseFrame(syncWith(12, {}), 12, 11, early), 12, 'no times (a lockstep step): the newest');
  assert.equal(pickPoseFrame(syncWith(2, times), 2, 0, early), 1, 'the first frames: never below frame 1');
  // A wrapped clock (the stamp is 1/16 ms in 30 bits, signed): the compare is the sign of the difference in 30 bits.
  const wrap = 2 ** 29 / 16;
  const around = { 5: wrap - 1, 6: wrap + 1 };
  assert.equal(pickPoseFrame(syncWith(6, around), 6, 4, poseTimeOf(wrap + 0.5)), 5, 'across the wrap');
});

test('pre-render latches the step of the vsync before and marks it taken, so physics publishes past it', async () => {
  const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  const slot = () => ({ x: new Float32Array(1), y: new Float32Array(1), rotC: new Float32Array(1), rotS: new Float32Array(1) });
  pre.poseBuffers = Array.from({ length: POSE_SLOTS }, slot);
  pre.interpolatePhysicsPose = false;
  // Physics stepped frames 1..6 on six vsyncs; its step of this vsync (6) ended before pre-render's frame began.
  const start = performance.now();
  const times = {};
  for (let f = 1; f <= 6; f++) times[f] = TIME_ORIGIN + start - (6 - f) * FRAME + 0.2;
  pre.poseSync = syncWith(6, times);
  pre.lastFrameTime = start + 0.1;
  pre._pickGap[FRAME_GAP.PREV] = start + 0.1 - FRAME;
  pre._pickedPose = 4;
  pre._latchPose();
  assert.equal(pre._poseReadyFrame, 5, 'the step of the vsync before');
  assert.equal(Atomics.load(pre.poseSync, POSE_SYNC.CONSUMED), 5, 'marked taken');
  assert.ok(Math.abs(pre._pickGap[FRAME_GAP.AVG] - FRAME) < 0.01, 'the gap between its frames');
  // Under preRender.interpolation the blend times the newest publish: it is taken.
  pre.interpolatePhysicsPose = true;
  pre._latchPose();
  assert.equal(pre._poseReadyFrame, 6, 'interpolation: the newest');
});

test('a TIME word is a 30-bit signed number at any hour (a Smi in V8: no heap number where it is passed), never 0', () => {
  const start = Date.UTC(2026, 11, 19);
  for (let k = 0; k < 24 * 8; k++) {
    const v = poseTimeOf(start + k * 450_000 + 0.37);
    assert.ok(v >= -(2 ** 29) && v < 2 ** 29, `${v} at ${k}`);
    assert.notEqual(v, 0);
  }
  // Two stamps a frame apart compare by their difference in 30 bits, on both sides of the wrap.
  const wrapAt = 2 ** 29 / 16;
  for (const t of [wrapAt - 8, wrapAt, wrapAt + 8, 3 * wrapAt]) {
    const a = poseTimeOf(t);
    const b = poseTimeOf(t + 16.7);
    assert.ok(((a - b) << 2) < 0 && ((b - a) << 2) > 0, `at ${t}`);
  }
});

test('the frame gap: smoothed from its first frame, a pause or a second wake left out, half of it at most a 60 Hz half', () => {
  const g = newFrameGap();
  assert.equal(g[FRAME_GAP.HALF], FRAME / 2, 'no frame yet: half a 60 Hz frame');
  noteFrameStart(g, 1000);
  assert.ok(Number.isNaN(g[FRAME_GAP.AVG]), 'one start: no gap yet');
  assert.equal(g[FRAME_GAP.HALF], FRAME / 2);
  noteFrameStart(g, 1008);
  assert.equal(g[FRAME_GAP.AVG], 8, 'the first gap is taken as it is');
  assert.equal(g[FRAME_GAP.HALF], 4, 'a 125 Hz frame: half of its gap');
  noteFrameStart(g, 1008); // the same start again: no gap
  noteFrameGap(g, 1.5); // a second wake in one vsync
  noteFrameGap(g, 250); // a pause
  assert.equal(g[FRAME_GAP.AVG], 8, 'left out');
  noteFrameGap(g, 1000 / 30);
  assert.ok(Math.abs(g[FRAME_GAP.AVG] - (0.9 * 8 + 0.1 * 1000 / 30)) < 1e-9, 'smoothed');
  for (let k = 0; k < 200; k++) noteFrameGap(g, 1000 / 30);
  assert.equal(g[FRAME_GAP.HALF], FRAME / 2, 'a 30 Hz worker still looks back half a 60 Hz frame');
});
