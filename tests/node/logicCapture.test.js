// N-701: the logic frames' capture (src/util/logicCapture.js): logic's copy of a frame's poses and camera, pre-render's
// pick of the frame of the vsync before, the slot it holds, and the live columns it falls back to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CAPTURE_HEADER_BYTES, CAPTURE_SLOTS, CAPTURE_SYNC, bindCapture, bindCaptureChildren, bindCaptureLocals, bindCaptureStatics,
  captureLocalBytes, captureSlotBytes, captureSlotOf, captureSources, captureStaticsBytes,
  dropGoneEntities, holdCapture, livesEndedSince, releaseCapture, setCapturePaused, setCaptureRanges, writeCapture,
} from '../../src/util/logicCapture.js';
import { mulberry32 } from '../bench/benchMath.js';
import { poseTimeOf } from '../../src/util/poseSlots.js';
import {
  Transform, LINK_LIST_COUNT, LINK_LIVES_ENDED, LINK_LOCAL_WRITES, LINK_WORDS, LOCAL_WRITE_CAPTURES,
} from '../../src/components/transform.js';

const N = 5;

/** A memory like the render-queue one: Transform's columns, then the capture's header and slots, on 8 bytes. */
function makeMemory() {
  return makeMemoryOf(N);
}

/** makeMemory for `N` entities. */
function makeMemoryOf(N) {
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

test('an entity born after the slot took its copy of the lives is drawn, whoever dies meanwhile', () => {
  const { T, capture, sources } = makeMemory();
  Transform.links = new Int32Array(LINK_WORDS);
  Transform.life = T.life;
  Transform.lifeEnd = new Int32Array(N);
  const count = () => Atomics.load(Transform.links, LINK_LIVES_ENDED);
  T.active.fill(0);
  for (const i of [0, 1, 2, 3]) {
    Transform.beginLife(i);
    T.active[i] = 1;
  }
  for (let k = 1; k <= CAPTURE_SLOTS; k++) writeCapture(capture, sources, ms(k * 17), clock(0), camera, null, count(), null, 0);
  // Slot 4 is taken for the first time; no life ended, so the capture keeps the lives it has.
  Transform.beginLife(4);
  T.active[4] = 1;
  writeCapture(capture, sources, ms(4 * 17), clock(0), camera, null, count(), null, 0);
  const slot = capture.slots[0];
  assert.notEqual(slot.life[4], T.life[4], 'its number there is the one from before');
  // Entity 1 dies while that frame is held; entity 2 too, and another is born in its slot.
  Transform.endLife(1);
  T.active[1] = 0;
  Transform.endLife(2);
  Transform.beginLife(2);
  assert.equal(livesEndedSince(capture, 4, count()), true);
  dropGoneEntities(slot, T.active, T.life);
  assert.deepEqual([...slot.active], [1, 0, 0, 1, 1]);
  Transform.clearArrays();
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
    pre.renderQueueCaptureFrame = new Int32Array(1);
    pre._latchCapture();
    assert.equal(pre._heldFrame, 1);
    assert.equal(pre.renderQueueCaptureFrame[0], 1, 'N-718: the queue slot names the frame it draws (the debug overlay draws it)');
    pre._stampQueue();
    assert.equal(pre.renderQueueStamp[0], 500, 'the held frame\'s input, not logic\'s newest');
    pre._releaseCapture();
    // Paused (the live columns drawn): the live word.
    setCapturePaused(capture, true);
    pre._latchCapture();
    assert.equal(pre._heldFrame, 0);
    assert.equal(pre.renderQueueCaptureFrame[0], 0, 'N-718: the live columns drawn');
    pre._stampQueue();
    assert.equal(pre.renderQueueStamp[0], 600, 'live columns: logic\'s newest');
  } finally {
    Transform.clearArrays();
  }
});

test('the scene\'s classes are the ranges a capture looks for live entities in, sorted, with the entities of none', () => {
  const { capture } = makeMemory();
  setCaptureRanges(capture, [{ startIndex: 3, endIndex: 5 }, { startIndex: 1, endIndex: 2 }, { startIndex: 4, endIndex: 99 }]);
  assert.deepEqual([...capture.ranges], [0, 1, 1, 2, 2, 3, 3, 5], 'a gap before, one between, the overlap and the end clamped');
  setCaptureRanges(capture, null);
  assert.deepEqual([...capture.ranges], [0, N]);
});

test('past the ring\'s first frames, poses are copied only where the slot\'s active has live entities, at any alignment', () => {
  const rng = mulberry32(0x701);
  for (let round = 0; round < 60; round++) {
    const n = 40 + Math.floor(rng() * 90);
    const { T, capture, sources } = makeMemoryOf(n);
    // Classes of random sizes; live entities anywhere, some classes empty.
    const classes = [];
    for (let at = 0; at < n;) {
      const size = 1 + Math.floor(rng() * 30);
      classes.push({ startIndex: at, endIndex: Math.min(n, at + size) });
      at += size;
    }
    setCaptureRanges(capture, classes);
    const density = rng();
    for (let i = 0; i < n; i++) T.active[i] = rng() < density * density ? 1 + Math.floor(rng() * 2) : 0;
    let frame = 0;
    for (let k = 1; k <= CAPTURE_SLOTS; k++) {
      for (let i = 0; i < n; i++) T.x[i] = -k;
      writeCapture(capture, sources, 0, clock(0), null, null, 0, null, 0, 0);
      frame++;
    }
    // Every slot holds the first frames' whole copy; the next capture writes x = 100 + i where the slot's active is set.
    for (let i = 0; i < n; i++) {
      T.x[i] = 100 + i;
      T.y[i] = 200 + i;
      T.z[i] = 300 + i;
    }
    writeCapture(capture, sources, 0, clock(0), null, null, 0, null, 0, 0);
    frame++;
    const slot = capture.slots[captureSlotOf(frame)];
    for (let i = 0; i < n; i++) {
      assert.equal(slot.active[i], T.active[i], `active ${i} (round ${round})`);
      if (T.active[i] !== 0) {
        assert.equal(slot.x[i], 100 + i, `x of live ${i} (round ${round})`);
        assert.equal(slot.y[i], 200 + i);
        assert.equal(slot.z[i], 300 + i);
      }
    }
  }
});

test('a range\'s entities below its first live one and past its last are not copied', () => {
  const n = 400;
  const { T, capture, sources } = makeMemoryOf(n);
  setCaptureRanges(capture, [{ startIndex: 0, endIndex: 100 }, { startIndex: 100, endIndex: 300 }, { startIndex: 300, endIndex: 400 }]);
  for (let k = 1; k <= CAPTURE_SLOTS; k++) {
    T.x.fill(-1);
    writeCapture(capture, sources, 0, clock(0), null, null, 0, null, 0, 0);
  }
  // A pool used at the top of its range (its free list hands out from there): 3..9 and 397..399 live, 5 a hole.
  for (let i = 3; i < 10; i++) T.active[i] = 1;
  T.active[5] = 0;
  for (let i = 397; i < 400; i++) T.active[i] = 1;
  for (let i = 0; i < n; i++) T.x[i] = i;
  writeCapture(capture, sources, 0, clock(0), null, null, 0, null, 0, 0);
  const slot = capture.slots[captureSlotOf(CAPTURE_SLOTS + 1)];
  for (let i = 0; i < n; i++) {
    const copied = (i >= 3 && i < 10) || i >= 397;
    assert.equal(slot.x[i], copied ? i : -1, `x ${i}`);
  }
});

test('logic gives the capture its registered classes when it binds the capture\'s sources', async () => {
  const { loadWorker, cloneWorker } = await import('../bench/workerHarness.mjs');
  const { T, capture } = makeMemory();
  Object.assign(Transform, { x: T.x, y: T.y, rotC: T.rotC, rotS: T.rotS, z: T.z, life: T.life, active: T.active });
  try {
    const logic = cloneWorker(await loadWorker('logicWorker.js', 'logicWorker'));
    logic._capture = capture;
    logic.registeredClasses = [{ name: 'B', startIndex: 2, endIndex: 5 }, { name: 'A', startIndex: 0, endIndex: 2 }];
    logic._bindCaptureSources();
    assert.equal(logic._captureSources.length, 14);
    assert.deepEqual([...capture.ranges], [0, 2, 2, 5]);
  } finally {
    Transform.clearArrays();
  }
});

test('two logic workers whose frames overlap for good: one captures every frame end once COMPOSE_LATE frames went by', async () => {
  const { loadWorker, cloneWorker } = await import('../bench/workerHarness.mjs');
  const { COMPOSE_LATE, beginCompose, beginLogicFrame, claimBitOf, endCompose } = await import('../../src/core/logicFrameClaim.js');
  const { T, capture } = makeMemory();
  Object.assign(Transform, { x: T.x, y: T.y, rotC: T.rotC, rotS: T.rotS, z: T.z, life: T.life, active: T.active });
  Transform.links = new Int32Array(new SharedArrayBuffer(LINK_WORDS * 4));
  try {
    const logic = cloneWorker(await loadWorker('logicWorker.js', 'logicWorker'));
    Object.assign(logic, { _capture: capture, _latency: null, workerIndex: 0, totalLogicWorkers: 2 });
    logic._injectedDeltaTime = 1; // lockstep frames: no time to pick by
    // Worker 1 is mid-frame at every frame end of this one (two workers out of phase, each over a vsync).
    beginLogicFrame(Transform.links, claimBitOf(1));
    const ready = () => capture.sync[CAPTURE_SYNC.READY];
    for (let f = 1; f < COMPOSE_LATE; f++) {
      logicFrame(T, f);
      logic.afterUpdate();
      assert.equal(ready(), 0, `frame ${f}: worker 1 busy, its own frame end may still capture`);
    }
    for (let f = COMPOSE_LATE; f < COMPOSE_LATE + 4; f++) {
      logicFrame(T, f);
      logic.afterUpdate();
      assert.equal(ready(), f - COMPOSE_LATE + 1, `frame ${f}: late, so captured at this frame end, every one`);
      assert.equal(capture.slots[captureSlotOf(ready())].x[2], f * 10 + 2, 'this frame\'s poses');
    }
    // Worker 1 poses the trees (its frame end found none busy): this worker is not late any more.
    endCompose(Transform.links, beginCompose(Transform.links));
    const before = ready();
    logicFrame(T, 20);
    logic.afterUpdate();
    assert.equal(ready(), before, 'another worker posed them: back to waiting COMPOSE_LATE frames');
  } finally {
    Transform.clearArrays();
  }
});

test('with a logic frame held, the static grid holds what that frame has, not what logic marked since', async () => {
  const { loadWorker, cloneWorker } = await import('../bench/workerHarness.mjs');
  const { bindStaticSceneryGen, staticBlocks, staticSceneryGen } = await import('../../src/core/staticScenery.js');
  const { StaticSceneryGrid } = await import('../../src/render/staticSceneryGrid.js');
  const { T, capture, sources } = makeMemory();
  Object.assign(Transform, { x: T.x, y: T.y, rotC: T.rotC, rotS: T.rotS, z: T.z, life: T.life, active: T.active });
  Transform.links = new Int32Array(new SharedArrayBuffer(LINK_WORDS * 4));
  const blocks = (N + 63) >> 6;
  const live = new Int32Array(new SharedArrayBuffer((1 + blocks) * 4));
  bindStaticSceneryGen(live.buffer);
  bindCaptureStatics(capture, staticBlocks(), new SharedArrayBuffer(captureStaticsBytes(blocks)));
  // A static prop moved, spawned or despawned (staticScenery.js changedAt: its type is not registered here).
  const mark = (i) => {
    live[1 + (i >> 6)]++;
    live[0]++;
  };
  const logicEnds = () => writeCapture(capture, sources, 0, clock(0), camera, null, 0, null, 0, 0, staticSceneryGen());
  try {
    const pre = cloneWorker(await loadWorker('preRenderWorker.js', 'preRenderWorker'));
    pre._staticGrid = new StaticSceneryGrid();
    pre._staticGrid.bindTypes([{ startIndex: 0, endIndex: N, isStatic: true }], N);
    Object.assign(pre, { _capture: capture, _latency: null, poseSync: null, _poseReadyFrame: 0, skipCull: false });
    pre._shadowShift = () => 0;
    pre._staticBlocks = staticBlocks();
    let builds = 0;
    const build = pre._staticGrid._build;
    pre._staticGrid._build = function spy(...size) {
      builds++;
      build.apply(this, size);
    };
    pre.config = { worldWidth: 40_000, worldHeight: 40_000 };
    const cb = { zoom: 1, minX: 0, maxX: 100, minY: 0, maxY: 100, cameraOffsetX: 0, cameraOffsetY: 0 };
    // Whether pre-render's walk of logic's frame `f` has prop 3. Lockstep frames are drawn as they come: held by hand, as a
    // vsync that saw no later one would.
    const drawn = (f) => {
      const newest = capture.sync[CAPTURE_SYNC.READY];
      capture.sync[CAPTURE_SYNC.READY] = f;
      pre._latchCapture();
      assert.equal(pre._heldFrame, f);
      const n = pre._staticSceneryWalk(Int32Array.of(0), cb);
      pre._releaseCapture();
      capture.sync[CAPTURE_SYNC.READY] = newest;
      return pre._staticGrid.list.subarray(0, n).includes(3);
    };
    // Every prop far from the view but prop 3, which logic's frame 1 does not have yet.
    T.active.fill(1);
    T.x.fill(39_000);
    T.y.fill(39_000);
    T.x[3] = T.y[3] = 50;
    T.active[3] = 0;
    mark(3);
    logicEnds();
    // Frame 2 spawns it, and is out before pre-render draws frame 1.
    T.active[3] = 1;
    mark(3);
    logicEnds();
    assert.equal(drawn(1), false);
    assert.equal(drawn(2), true, 'looked at again in the frame that has it');
    // Another of its block changes in frame 3 (looked at with prop 3 as frame 3 has it), and prop 3 leaves in frame 4.
    mark(5);
    logicEnds();
    T.x[3] = 39_000;
    mark(3);
    logicEnds();
    assert.equal(drawn(3), true, 'its later move is not this frame\'s');
    assert.equal(drawn(4), false);
    // Frame 5 changes nothing. Prop 3 is back in frame 6 and gone in frame 9, which take the slot of frame 3 and each
    // other's: a slot has the counts of its own frame.
    logicEnds();
    assert.equal(drawn(5), false);
    for (const [f, x] of [[6, 50], [9, 39_000]]) {
      T.x[3] = x;
      mark(3);
      logicEnds();
      assert.equal(drawn(f), x === 50, `frame ${f}`);
      logicEnds();
      logicEnds();
    }
    // Paused: the live columns and counts.
    T.x[3] = 50;
    mark(3);
    setCapturePaused(capture, true);
    pre._latchCapture();
    assert.equal(pre._captureBound, false);
    const n = pre._staticSceneryWalk(Int32Array.of(0), cb);
    assert.ok(pre._staticGrid.list.subarray(0, n).includes(3), 'moved by the editor');
    assert.equal(builds, 1, 'built once, then its block looked at');
  } finally {
    bindStaticSceneryGen(null);
    Transform.clearArrays();
  }
});

test('the first frame after a pause is drawn as it comes, not passed over for the frame before the pause', () => {
  const { T, capture, sources } = makeMemory();
  logicFrame(T, 1);
  writeCapture(capture, sources, ms(0), clock(0), camera, null, 0, null, 0, 0, 0);
  assert.equal(holdCapture(capture, ms(20), 0), 1);
  releaseCapture(capture);
  // Paused (an editor moves entities meanwhile), then running: the first capture's frame began after the limit.
  setCapturePaused(capture, true);
  assert.equal(holdCapture(capture, ms(40), 1), 0, 'paused: the live columns');
  logicFrame(T, 7);
  writeCapture(capture, sources, ms(100), clock(0), camera, null, 0, null, 0, 0, 0);
  assert.equal(holdCapture(capture, ms(90), 0), 2, 'the frame after the pause, not frame 1');
  assert.equal(capture.slots[captureSlotOf(2)].x[0], 70);
});

// N-714: the local pose of each body-less child under a body, copied with the frame (pre-render composes such a child on
// its parent's drawn pose with it), and the frame it was copied in; no other child's, and only in the captures that
// follow a write of a local pose.
test('a capture copies the local pose of the children under a body, at any depth, of no other child, after a write', () => {
  const { T, capture, sources } = makeMemory();
  // The scene's buffer of the children's local poses (buffers.captureLocals).
  bindCaptureLocals(capture, new SharedArrayBuffer(captureLocalBytes(N)));
  // 0 has a body; 1 its child, 2 the child of 1; 3 a root without a body, 4 its child. The list as logic publishes it.
  const none = 0xffff;
  const cols = {
    childList: Int32Array.of(1, 4, 2, 0, 0),
    links: new Int32Array(LINK_WORDS),
    parent: Uint16Array.of(none, 0, 1, none, 3),
    localX: Float32Array.of(0, 11, 21, 0, 41),
    localY: Float32Array.of(0, 12, 22, 0, 42),
    localRotation: Float32Array.of(0, 0.25, -0.5, 0, 1),
    localZ: Float32Array.of(0, 3, 4, 0, 5),
  };
  cols.links[LINK_LIST_COUNT] = 3;
  // Written (the spawn keys, the setters: Transform._localWritten).
  cols.links[LINK_LOCAL_WRITES] = LOCAL_WRITE_CAPTURES;
  const body = Uint8Array.of(1, 0, 0, 0, 0);
  bindCaptureChildren(capture, cols, body);
  logicFrame(T, 1);
  assert.equal(writeCapture(capture, sources, ms(0), clock(0), camera, null, 0, null, 0, 0, 0), true);
  let slot = capture.slots[captureSlotOf(1)];
  assert.deepEqual([...slot.localFrame], [0, 1, 1, 0, 0], 'the child of the body and its own child, in frame 1');
  assert.deepEqual([...slot.localX], [0, 11, 21, 0, 0]);
  assert.deepEqual([...slot.localY], [0, 12, 22, 0, 0]);
  assert.deepEqual([...slot.localRotation], [0, 0.25, -0.5, 0, 0]);
  assert.deepEqual([...slot.localZ], [0, 3, 4, 0, 0]);
  assert.equal(cols.links[LINK_LOCAL_WRITES], LOCAL_WRITE_CAPTURES - 1, 'one capture fewer to go');
  // The ring's first frames clear what another scene left; a child unlinked since the list was published is left out,
  // and so is its own child.
  capture.slots[captureSlotOf(2)].localFrame[4] = 2;
  cols.parent[1] = none;
  logicFrame(T, 2);
  writeCapture(capture, sources, ms(17), clock(0), camera, null, 0, null, 0, 0, 0);
  slot = capture.slots[captureSlotOf(2)];
  assert.deepEqual([...slot.localFrame], [0, 0, 0, 0, 0], 'none copied in frame 2');
  // Linked again and moved on: frame 3 has its local pose of then, frame 1 still its own; the last capture of the three.
  cols.parent[1] = 0;
  cols.localX[1] = 15;
  logicFrame(T, 3);
  writeCapture(capture, sources, ms(33), clock(0), camera, null, 0, null, 0, 0, 0);
  assert.equal(capture.slots[captureSlotOf(3)].localX[1], 15);
  assert.equal(capture.slots[captureSlotOf(3)].localFrame[1], 3);
  assert.equal(capture.slots[captureSlotOf(1)].localX[1], 11);
  assert.equal(cols.links[LINK_LOCAL_WRITES], 0);
  // Still since: nothing copied (pre-render takes the live local pose, the frame's own).
  logicFrame(T, 4);
  writeCapture(capture, sources, ms(50), clock(0), camera, null, 0, null, 0, 0, 0);
  slot = capture.slots[captureSlotOf(4)];
  assert.equal(slot.localFrame[1], 1, 'frame 1\'s copy, not frame 4\'s');
  // Written through a setter: the next captures copy again.
  Transform.links = cols.links;
  try {
    new Transform(2).localRotation = 0.75;
  } finally {
    Transform.links = new Int32Array(LINK_WORDS);
  }
  assert.equal(cols.links[LINK_LOCAL_WRITES], LOCAL_WRITE_CAPTURES, 'the setter tells the capture');
  logicFrame(T, 5);
  writeCapture(capture, sources, ms(67), clock(0), camera, null, 0, null, 0, 0, 0);
  slot = capture.slots[captureSlotOf(5)];
  assert.equal(slot.localFrame[2], 5);
  // Without bodies (an empty column), nothing is copied, and the count is left as it is.
  bindCaptureChildren(capture, cols, new Uint8Array(0));
  cols.localX[1] = 99;
  logicFrame(T, 6);
  writeCapture(capture, sources, ms(83), clock(0), camera, null, 0, null, 0, 0, 0);
  slot = capture.slots[captureSlotOf(6)];
  assert.equal(slot.localX[1], 15, 'frame 3\'s, untouched');
  assert.equal(slot.localFrame[1], 3);
  assert.equal(cols.links[LINK_LOCAL_WRITES], LOCAL_WRITE_CAPTURES - 1);
});

test('N-714: without the buffer of local poses (or one too small) nothing is bound, and no child\'s local pose is copied', () => {
  const { T, capture, sources } = makeMemory();
  bindCaptureLocals(capture, new SharedArrayBuffer(captureLocalBytes(N) - 8));
  assert.equal(capture.slots[0].localFrame.length, 0);
  const cols = {
    childList: Int32Array.of(1, 0, 0, 0, 0), links: new Int32Array(LINK_WORDS), parent: Uint16Array.of(0xffff, 0, 0xffff, 0xffff, 0xffff),
    localX: new Float32Array(N), localY: new Float32Array(N), localRotation: new Float32Array(N), localZ: new Float32Array(N),
  };
  cols.links[LINK_LIST_COUNT] = 1;
  cols.links[LINK_LOCAL_WRITES] = LOCAL_WRITE_CAPTURES;
  bindCaptureChildren(capture, cols, Uint8Array.of(1, 0, 0, 0, 0));
  assert.equal(capture.childBody.length, 0, 'not bound');
  logicFrame(T, 1);
  assert.equal(writeCapture(capture, sources, ms(0), clock(0), camera, null, 0, null, 0, 0, 0), true);
  assert.equal(cols.links[LINK_LOCAL_WRITES], LOCAL_WRITE_CAPTURES, 'the count left as it is');
});
