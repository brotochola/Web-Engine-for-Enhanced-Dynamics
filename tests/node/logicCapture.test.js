// N-701: the logic frames' capture (src/util/logicCapture.js): logic's copy of a frame's poses and camera, pre-render's
// pick of the frame of the vsync before, the slot it holds, and the live columns it falls back to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CAPTURE_HEADER_BYTES, CAPTURE_SLOTS, CAPTURE_SYNC, bindCapture, captureSlotBytes, captureSlotOf, captureSources,
  dropGoneEntities, holdCapture, livesEndedSince, releaseCapture, setCapturePaused, writeCapture,
} from '../../src/util/logicCapture.js';
import { poseTimeOf } from '../../src/util/poseSlots.js';
import { Transform, LINK_LIVES_ENDED, LINK_WORDS } from '../../src/components/transform.js';

const N = 5;

/** A memory like the render-queue one: Transform's columns, then the capture's header and slots, on 8 bytes. */
function makeMemory() {
  const f = (N * 4 + 7) & ~7;
  let at = 64;
  const take = (bytes) => {
    const b = at;
    at += (bytes + 7) & ~7;
    return b;
  };
  const cols = { x: take(f), y: take(f), rotC: take(f), rotS: take(f), z: take(f), life: take(f), active: take(N) };
  const header = take(CAPTURE_HEADER_BYTES);
  const slots = [];
  for (let s = 0; s < CAPTURE_SLOTS; s++) slots.push(take(captureSlotBytes(N)));
  const buffer = new SharedArrayBuffer(at);
  const T = {
    x: new Float32Array(buffer, cols.x, N),
    y: new Float32Array(buffer, cols.y, N),
    rotC: new Float32Array(buffer, cols.rotC, N),
    rotS: new Float32Array(buffer, cols.rotS, N),
    z: new Float32Array(buffer, cols.z, N),
    life: new Int32Array(buffer, cols.life, N),
    active: new Uint8Array(buffer, cols.active, N),
  };
  const capture = bindCapture(buffer, header, slots, N);
  return { T, capture, sources: captureSources(capture, T) };
}

/** Logic's frame k: every entity at (k * 10 + i, k), a camera at x = k. */
function logicFrame(T, k) {
  for (let i = 0; i < N; i++) {
    T.x[i] = k * 10 + i;
    T.y[i] = k;
    T.rotC[i] = 1;
    T.rotS[i] = 0;
    T.z[i] = k / 2;
    T.active[i] = 1;
  }
}

const camera = new Float32Array(17);
/** Logic's simulation clock as writeCapture reads it (an array: a double crossing a call is a heap number). */
const clock = (ms) => Float64Array.of(ms);
const ms = (t) => poseTimeOf(1e6 + t); // a frame time, 1/16 ms units

test('logic copies a frame into the next slot, with the camera and the clock, then READY', () => {
  const { T, capture, sources } = makeMemory();
  assert.ok(capture && sources);
  T.life.set([1, 3, 5, 7, 9]);
  logicFrame(T, 1);
  camera[0] = 2;
  camera[1] = 111;
  assert.equal(writeCapture(capture, sources, ms(0), clock(1234.5), camera, null, 0, null, 0), true);
  assert.equal(capture.sync[CAPTURE_SYNC.READY], 1);
  const slot = capture.slots[captureSlotOf(1)];
  assert.deepEqual([...slot.x], [10, 11, 12, 13, 14]);
  assert.deepEqual([...slot.y], [1, 1, 1, 1, 1]);
  assert.deepEqual([...slot.z], [0.5, 0.5, 0.5, 0.5, 0.5]);
  assert.deepEqual([...slot.life], [1, 3, 5, 7, 9]);
  assert.deepEqual([...slot.active], [1, 1, 1, 1, 1]);
  assert.equal(slot.camera[1], 111);
  assert.equal(slot.sim[0], 1234.5);
  assert.equal(capture.sync[CAPTURE_SYNC.TIME_0], ms(0));
  // The live columns move on; the copy does not.
  logicFrame(T, 2);
  assert.equal(slot.x[0], 10);
});

test('pre-render draws the frame of the vsync before, whichever ended since, and holds it', () => {
  const { T, capture, sources } = makeMemory();
  const gap = 1000 / 60;
  for (let k = 1; k <= 3; k++) {
    logicFrame(T, k);
    writeCapture(capture, sources, ms(k * gap), clock(0), camera, null, 0, null, 0);
  }
  // Pre-render's frame at the vsync of logic frame 3: frame 3 began at its own vsync (too new), frame 2 the one before.
  const now = 1e6 + 3 * gap;
  const f = holdCapture(capture, poseTimeOf(now - gap / 2), 0);
  assert.equal(f, 2);
  assert.equal(capture.sync[CAPTURE_SYNC.HELD], 2);
  assert.equal(capture.slots[captureSlotOf(f)].x[0], 20);
  // The next vsync: frame 3, never back to 2.
  const g = holdCapture(capture, poseTimeOf(now + gap / 2), f);
  assert.equal(g, 3);
});

test('logic skips the slot pre-render holds, and takes it once pre-render lets it go at its frame\'s end', () => {
  const { T, capture, sources } = makeMemory();
  logicFrame(T, 1);
  writeCapture(capture, sources, ms(0), clock(0), camera, null, 0, null, 0);
  const held = holdCapture(capture, ms(100), 0);
  assert.equal(held, 1);
  logicFrame(T, 2);
  assert.equal(writeCapture(capture, sources, ms(17), clock(0), camera, null, 0, null, 0), true);
  logicFrame(T, 3);
  assert.equal(writeCapture(capture, sources, ms(33), clock(0), camera, null, 0, null, 0), true);
  // Frame 4 goes in frame 1's slot, which pre-render draws from.
  logicFrame(T, 4);
  assert.equal(writeCapture(capture, sources, ms(50), clock(0), camera, null, 0, null, 0), false);
  assert.equal(capture.sync[CAPTURE_SYNC.READY], 3);
  assert.equal(capture.slots[captureSlotOf(1)].x[0], 10);
  releaseCapture(capture);
  assert.equal(capture.sync[CAPTURE_SYNC.HELD], 0);
  assert.equal(writeCapture(capture, sources, ms(50), clock(0), camera, null, 0, null, 0), true);
  assert.equal(capture.slots[captureSlotOf(4)].x[0], 40);
  assert.equal(holdCapture(capture, ms(100), held), 4);
});

test('a lockstep frame (no time) is drawn as it comes; paused, the live columns are drawn until the next capture', () => {
  const { T, capture, sources } = makeMemory();
  logicFrame(T, 1);
  writeCapture(capture, sources, 0, clock(0), camera, null, 0, null, 0);
  assert.equal(holdCapture(capture, ms(0), 0), 1);
  releaseCapture(capture);
  // Logic paused (an editor moves entities in the live columns): nothing held, however recent the last capture.
  setCapturePaused(capture, true);
  assert.equal(holdCapture(capture, ms(1), 1), 0);
  assert.equal(capture.sync[CAPTURE_SYNC.HELD], 0);
  // A frame stepped or the loop resumed: its capture is drawn again.
  logicFrame(T, 2);
  assert.equal(writeCapture(capture, sources, 0, clock(0), camera, null, 0, null, 0), true);
  assert.equal(holdCapture(capture, ms(2), 1), 2);
});

test('nothing is held before the first capture', () => {
  const { T, capture, sources } = makeMemory();
  assert.equal(holdCapture(capture, ms(0), 0), 0);
  logicFrame(T, 1);
  assert.equal(writeCapture(capture, sources, ms(0), clock(0), camera, null, 0, null, 0), true);
  assert.equal(holdCapture(capture, ms(100), 0), 1);
});

test('a bound Transform has a z for every entity, so every slot copies one; a z of no entries means no capture', () => {
  // Transform's columns, z among them (transformLayout.js): bound, z has an entry per entity, as x and life do.
  const buffer = new SharedArrayBuffer(Transform.getBufferSize(N));
  Transform.initializeArrays(buffer, N, 0);
  assert.equal(Transform.z.length, N);
  assert.equal(Transform.z.length, Transform.life.length);
  Transform.clearArrays();
  assert.equal(Transform.z.length, 0, 'unbound: no z, and no x either');
  assert.equal(Transform.x, null);
  const { T, capture } = makeMemory();
  assert.equal(captureSources(capture, { ...T, z: new Float32Array(0) }), null);
});

test('a column outside the memory, or of another length, means no capture', () => {
  const { T, capture } = makeMemory();
  assert.equal(captureSources(capture, { ...T, x: new Float32Array(N) }), null);
  assert.equal(captureSources(capture, { ...T, life: new Int32Array(T.life.buffer, T.life.byteOffset, N - 1) }), null);
  assert.equal(bindCapture(new SharedArrayBuffer(64), 0, [8, 16, 24], N), null);
});

test('an entity gone since the held frame (despawned, or its slot taken by another) is not drawn from it', () => {
  const { T, capture, sources } = makeMemory();
  T.life.set([1, 1, 1, 1, 1]);
  logicFrame(T, 1);
  writeCapture(capture, sources, ms(0), clock(0), camera, null, 0, null, 0);
  const slot = capture.slots[0];
  T.active[1] = 0; // despawned
  T.life[2] = 3; // despawned, its slot spawned again
  dropGoneEntities(slot, T.active, T.life);
  assert.deepEqual([...slot.active], [1, 0, 0, 1, 1]);
  // Held again: the same answer.
  dropGoneEntities(slot, T.active, T.life);
  assert.deepEqual([...slot.active], [1, 0, 0, 1, 1]);
});

test('pre-render looks for gone entities only when a life ended since the frame it holds was captured', () => {
  const { T, capture, sources } = makeMemory();
  // Transform.endLife counts each life it ends, after it moves the life.
  Transform.links = new Int32Array(LINK_WORDS);
  Transform.life = T.life;
  Transform.lifeEnd = new Int32Array(N);
  T.life.set([1, 1, 1, 1, 1]);
  logicFrame(T, 1);
  writeCapture(capture, sources, ms(0), clock(0), camera, null, Atomics.load(Transform.links, LINK_LIVES_ENDED), null, 0);
  assert.equal(livesEndedSince(capture, 1, Atomics.load(Transform.links, LINK_LIVES_ENDED)), false);
  Transform.endLife(2);
  assert.equal(T.life[2], 2);
  assert.equal(Transform.links[LINK_LIVES_ENDED], 1);
  assert.equal(livesEndedSince(capture, 1, Atomics.load(Transform.links, LINK_LIVES_ENDED)), true);
  // The next frame, in the next slot, has the count of its own copy; the first keeps its.
  logicFrame(T, 2);
  writeCapture(capture, sources, ms(17), clock(0), camera, null, Atomics.load(Transform.links, LINK_LIVES_ENDED), null, 0);
  assert.equal(livesEndedSince(capture, 2, Atomics.load(Transform.links, LINK_LIVES_ENDED)), false);
  assert.equal(livesEndedSince(capture, 1, Atomics.load(Transform.links, LINK_LIVES_ENDED)), true);
  Transform.clearArrays();
});

test('a slot keeps its copy of life while no life ended since it was taken, after the ring\'s first frames', () => {
  const { T, capture, sources } = makeMemory();
  T.life.set([1, 1, 1, 1, 1]);
  // The ring's first frames take life whatever the count (a slot may hold another scene's).
  for (const s of capture.slots) s.life.fill(7);
  for (let k = 1; k <= CAPTURE_SLOTS; k++) {
    logicFrame(T, k);
    writeCapture(capture, sources, ms(k * 17), clock(0), camera, null, 0, null, 0);
  }
  for (const s of capture.slots) assert.deepEqual([...s.life], [1, 1, 1, 1, 1]);
  // Not copied again with the same count (a life written without endLife shows it), copied once the count moved.
  T.life[3] = 9;
  writeCapture(capture, sources, ms(4 * 17), clock(0), camera, null, 0, null, 0);
  assert.deepEqual([...capture.slots[0].life], [1, 1, 1, 1, 1]);
  writeCapture(capture, sources, ms(5 * 17), clock(0), camera, null, 1, null, 0);
  assert.deepEqual([...capture.slots[1].life], [1, 1, 1, 9, 1]);
  assert.equal(livesEndedSince(capture, 5, 1), false);
  assert.equal(livesEndedSince(capture, 4, 1), true);
});

test('the camera is copied as one set while logic is not writing it', () => {
  const { T, capture, sources } = makeMemory();
  const seq = new Int32Array(new SharedArrayBuffer(4));
  camera[1] = 5;
  logicFrame(T, 1);
  writeCapture(capture, sources, ms(0), clock(0), camera, seq, 0, null, 0);
  assert.equal(capture.slots[0].camera[1], 5);
  // A write left open (odd) still copies after its tries, rather than never.
  Atomics.store(seq, 0, 1);
  camera[1] = 6;
  writeCapture(capture, sources, ms(17), clock(0), camera, seq, 0, null, 0);
  assert.equal(capture.slots[1].camera[1], 6);
});

test('with more than one logic worker, a frame another worker began during the copy is not published', () => {
  const { T, capture, sources } = makeMemory();
  const claim = new Int32Array(new SharedArrayBuffer(4));
  logicFrame(T, 1);
  claim[0] = 1 << 24; // logicFrameClaim.js: one frame begun, none busy, as the claimer's frame end left it
  assert.equal(writeCapture(capture, sources, ms(0), clock(0), camera, null, 0, claim, 1 << 24), true, 'the claim held');
  assert.equal(capture.sync[CAPTURE_SYNC.READY], 1);
  logicFrame(T, 2);
  claim[0] = (2 << 24) | 2; // another worker began its frame while this one copied
  assert.equal(writeCapture(capture, sources, ms(17), clock(0), camera, null, 0, claim, 1 << 24), false, 'dropped');
  assert.equal(capture.sync[CAPTURE_SYNC.READY], 1, 'READY unmoved: pre-render never sees the torn copy');
});

test('logic0 says it paused, and again after a frame stepped while paused; a running step leaves it clear', async () => {
  const { loadWorker, cloneWorker } = await import('../bench/workerHarness.mjs');
  const logic = cloneWorker(await loadWorker('logicWorker.js', 'logicWorker'));
  const { T, capture, sources } = makeMemory();
  logic._capture = capture;
  logic.workerIndex = 0;
  logic.isPaused = false;
  logic.pause();
  assert.equal(capture.sync[CAPTURE_SYNC.PAUSED], 1);
  // A frame stepped while paused (AbstractWorker's 'step'): its capture clears the word, the step's end sets it again.
  logicFrame(T, 1);
  writeCapture(capture, sources, 0, clock(0), camera, null, 0, null, 0);
  assert.equal(capture.sync[CAPTURE_SYNC.PAUSED], 0);
  logic.afterManualStep();
  assert.equal(capture.sync[CAPTURE_SYNC.PAUSED], 1);
  // Running: the next capture clears it and a step leaves it clear.
  logic.isPaused = false;
  writeCapture(capture, sources, 0, clock(0), camera, null, 0, null, 0);
  logic.afterManualStep();
  assert.equal(capture.sync[CAPTURE_SYNC.PAUSED], 0);
});

test('E-197: a captured frame carries the input logic acted on in it, and pre-render stamps its queue with the held one\'s', async () => {
  const { loadWorker, cloneWorker } = await import('../bench/workerHarness.mjs');
  const { createLatencyStampBuffer, bindLatencyStamp, STAMP_LOGIC } = await import('../../src/util/latencyStamp.js');
  const { T, capture } = makeMemory();
  const latency = bindLatencyStamp(createLatencyStampBuffer(1));
  Object.assign(Transform, { x: T.x, y: T.y, rotC: T.rotC, rotS: T.rotS, z: T.z, life: T.life, active: T.active });
  Transform.links = new Int32Array(LINK_WORDS);
  try {
    // Logic, one worker: its frame acted on input 500; its frame end stores it and captures the frame with it.
    const logic = cloneWorker(await loadWorker('logicWorker.js', 'logicWorker'));
    Object.assign(logic, { _capture: capture, _latency: latency, workerIndex: 0, totalLogicWorkers: 1 });
    logic._injectedDeltaTime = 1; // a lockstep frame: no time, drawn as it comes
    logic._latencyActing = 500;
    logicFrame(T, 1);
    logic.afterUpdate();
    assert.equal(capture.sync[CAPTURE_SYNC.READY], 1);
    assert.equal(capture.slots[captureSlotOf(1)].stamp[0], 500, 'the frame carries its input');
    // Logic's next frame acted on input 600 and is out (the live word), not captured: pre-render draws frame 1.
    Atomics.store(latency.i32, STAMP_LOGIC, 600);
    const pre = cloneWorker(await loadWorker('preRenderWorker.js', 'preRenderWorker'));
    Object.assign(pre, { _capture: capture, _latency: latency, poseSync: null, _poseReadyFrame: 0 });
    pre.renderQueueStamp = new Int32Array(1);
    pre._latchCapture();
    assert.equal(pre._heldFrame, 1);
    pre._stampQueue();
    assert.equal(pre.renderQueueStamp[0], 500, 'the held frame\'s input, not logic\'s newest');
    pre._releaseCapture();
    // Paused (the live columns drawn): the live word.
    setCapturePaused(capture, true);
    pre._latchCapture();
    assert.equal(pre._heldFrame, 0);
    pre._stampQueue();
    assert.equal(pre.renderQueueStamp[0], 600, 'live columns: logic\'s newest');
  } finally {
    Transform.clearArrays();
  }
});
