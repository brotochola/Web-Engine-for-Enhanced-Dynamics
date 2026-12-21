// E-692, the debug build's check (devChecks.js poseWritesAfterCapture): after a capture copied by the marks, an entity
// whose live pose is not its slot's copy and that carries no mark was written into Transform's columns without a method
// (Transform.x[i] = v): it is not drawn there. Named once per class, after one entity showed on two turns of the window
// in a row.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  CAPTURE_HEADER_BYTES, CAPTURE_SLOTS, bindCapture, bindCaptureKernel, captureSlotBytes, captureSources, setCaptureRanges,
  writeCapture,
} from '../../src/util/logicCapture.js';
import { loadCaptureMarksKernel } from '../../src/util/captureMarksClient.js';
import { poseWritesAfterCapture, setDevChecks, setDevLookups } from '../../src/core/debug/devChecks.js';
import { resetWarnOnce } from '../../src/util/dxWarn.js';

const N = 32;

/** A capture of N live entities of one class without a body, its marks bound (as logicCaptureMarks.test.js's). */
async function makeWorld() {
  const f = (N * 4 + 7) & ~7;
  let at = 64;
  const take = (bytes) => {
    const b = at;
    at += (bytes + 7) & ~7;
    return b;
  };
  const cols = { x: take(f), y: take(f), rotC: take(f), rotS: take(f), z: take(f), life: take(f), active: take(N) };
  // E-701: and the pending summary, a byte for the one chunk.
  const marks = { moved: take(N), pending: take(N), turned: take(N), chunks: take(1) };
  const header = take(CAPTURE_HEADER_BYTES);
  const slots = [];
  for (let s = 0; s < CAPTURE_SLOTS; s++) slots.push(take(captureSlotBytes(N)));
  const pages = Math.ceil(at / 65536);
  const memory = new WebAssembly.Memory({ initial: pages, maximum: pages, shared: true });
  const buffer = memory.buffer;
  const T = {
    x: new Float32Array(buffer, cols.x, N),
    y: new Float32Array(buffer, cols.y, N),
    rotC: new Float32Array(buffer, cols.rotC, N).fill(1),
    rotS: new Float32Array(buffer, cols.rotS, N),
    z: new Float32Array(buffer, cols.z, N),
    life: new Int32Array(buffer, cols.life, N),
    active: new Uint8Array(buffer, cols.active, N).fill(1),
    _poseMoved: new Uint8Array(buffer, marks.moved, N),
    _posePending: new Uint8Array(buffer, marks.pending, N),
    _poseTurned: new Uint8Array(buffer, marks.turned, N),
    _posePendingChunks: new Uint8Array(buffer, marks.chunks, 1),
  };
  for (let i = 0; i < N; i++) T.x[i] = i * 10;
  const capture = bindCapture(buffer, header, slots, N);
  bindCaptureKernel(capture, await loadCaptureMarksKernel(memory));
  setCaptureRanges(capture, [{ startIndex: 0, endIndex: N, copyWhole: false }]);
  const sources = captureSources(capture, T);
  const sim = Float64Array.of(0);
  const capture1 = () => writeCapture(capture, sources, 0, sim, null, null, 0, null, 0, 0, 0, false);
  // Past the first ring, which copies whole.
  for (let k = 0; k < CAPTURE_SLOTS + 1; k++) assert.equal(capture1(), true);
  return { T, capture, capture1 };
}

/** The check run over `turns` whole turns of its window (three by default), the warnings it gave. */
function checkTurns(T, capture, turns = 3) {
  const warned = [];
  const warn = console.warn;
  console.warn = (line) => warned.push(String(line));
  try {
    for (let k = 0; k < 16 * turns; k++) poseWritesAfterCapture(T, capture);
  } finally {
    console.warn = warn;
  }
  return warned;
}

test('E-692: the debug check names a class that wrote a pose into Transform\'s columns, not one that used the methods', async () => {
  resetWarnOnce();
  setDevChecks(true);
  setDevLookups(() => 'Walker');
  try {
    const { T, capture, capture1 } = await makeWorld();
    // Written as the methods write it: the value, then the mark. The capture copies it; nothing to say.
    T.x[6] = 1234.5;
    T._poseMoved[6] = 1;
    assert.equal(capture1(), true);
    assert.deepEqual(checkTurns(T, capture), []);
    // Written into the column alone: logic sees it, no capture copies it.
    T.x[5] = 999;
    assert.equal(capture1(), true);
    const warned = checkTurns(T, capture);
    assert.equal(warned.length, 1, warned.join('\n'));
    assert.match(warned[0], /Walker wrote Transform\.x\[i\] directly/);
    // Once per class.
    assert.deepEqual(checkTurns(T, capture), []);
  } finally {
    setDevChecks(false);
    setDevLookups(null, null, null);
    resetWarnOnce();
  }
});

test('E-692: writes caught between their value and their mark, on turns apart, are not named', async () => {
  resetWarnOnce();
  setDevChecks(true);
  setDevLookups(() => 'Walker');
  try {
    const { T, capture, capture1 } = await makeWorld();
    const warned = [];
    // Another thread wrote x[5] and has not marked it yet when the window passes; its mark lands, a capture copies it.
    T.x[5] = 999;
    warned.push(...checkTurns(T, capture, 1));
    T._poseMoved[5] = 1;
    assert.equal(capture1(), true);
    warned.push(...checkTurns(T, capture, 1));
    // The same, later, with another entity of the class.
    T.x[9] = 77;
    warned.push(...checkTurns(T, capture, 1));
    T._poseMoved[9] = 1;
    assert.equal(capture1(), true);
    warned.push(...checkTurns(T, capture, 2));
    assert.deepEqual(warned, []);
  } finally {
    setDevChecks(false);
    setDevLookups(null, null, null);
    resetWarnOnce();
  }
});

test('E-692: with the checks off, the pose check reads nothing', async () => {
  setDevChecks(false);
  const { T, capture, capture1 } = await makeWorld();
  T.x[5] = 999;
  assert.equal(capture1(), true);
  assert.deepEqual(checkTurns(T, capture), []);
});

test('E-699: a rotation written into its columns is named though the entity\'s x and y were marked', async () => {
  resetWarnOnce();
  setDevChecks(true);
  setDevLookups(() => 'Spinner');
  try {
    const { T, capture, capture1 } = await makeWorld();
    // Moved with setPosition (x and its mark) and turned by hand: the capture copies x and y only.
    T.x[7] = 55;
    T.rotS[7] = 0.5;
    T._poseMoved[7] = 1;
    assert.equal(capture1(), true);
    const warned = checkTurns(T, capture);
    assert.equal(warned.length, 1, warned.join('\n'));
    assert.match(warned[0], /Spinner wrote Transform\.rotS\[i\] directly/);
  } finally {
    setDevChecks(false);
    setDevLookups(null, null, null);
    resetWarnOnce();
  }
});

test('E-699: a turn written with its mark is not named, nor a move written with its own', async () => {
  resetWarnOnce();
  setDevChecks(true);
  setDevLookups(() => 'Spinner');
  try {
    const { T, capture, capture1 } = await makeWorld();
    T.rotS[8] = 0.25;
    T.z[8] = 3;
    T._poseTurned[8] = 1;
    T.y[9] = 41;
    T._poseMoved[9] = 1;
    assert.equal(capture1(), true);
    assert.deepEqual(checkTurns(T, capture), []);
  } finally {
    setDevChecks(false);
    setDevLookups(null, null, null);
    resetWarnOnce();
  }
});

test('E-695: a body physics moves, caught between its write and its mark on every turn, is not named', async () => {
  resetWarnOnce();
  setDevChecks(true);
  // Entity 5 has its body made; 6 is of the same class without one.
  setDevLookups(() => 'Ball', (e) => e === 5);
  try {
    const { T, capture, capture1 } = await makeWorld();
    const warned = [];
    for (let turn = 0; turn < 4; turn++) {
      // Physics wrote the body's pose on its own thread; its marks land after its step's publish, past the window.
      T.x[5] = 1000 + turn;
      T.rotS[5] = turn / 8;
      warned.push(...checkTurns(T, capture, 1));
      T._poseMoved[5] = 1;
      T._poseTurned[5] = 1;
      assert.equal(capture1(), true);
    }
    assert.deepEqual(warned, []);
    // A pose written into a column of an entity without a body is still named.
    T.x[6] = 4321;
    assert.equal(capture1(), true);
    const named = checkTurns(T, capture);
    assert.equal(named.length, 1, named.join('\n'));
    assert.match(named[0], /Ball wrote Transform\.x\[i\] directly/);
  } finally {
    setDevChecks(false);
    setDevLookups(null, null, null);
    resetWarnOnce();
  }
});
