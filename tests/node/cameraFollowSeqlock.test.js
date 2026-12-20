import test from 'node:test';
import assert from 'node:assert/strict';

import { Camera } from '../../src/core/camera.js';

// B18. The worker that draws reads the camera's words as one set: a seqlock guards every write of them (zoom, x/y, the
// follow's mode and smoothing, the generations), and the drawn camera it publishes back has a lock of its own. Each test
// puts the other thread at the exact point between two reads or two writes.

const W = 1280;
const H = 720;

function boot() {
  const data = new Float32Array(new SharedArrayBuffer(Camera.FLOAT_COUNT * 4));
  data[Camera.IDX_FOLLOW_X] = Number.NaN;
  data[Camera.IDX_FOLLOW_Y] = Number.NaN;
  data[0] = 1;
  data[5] = 1;
  Camera.initialize(data, W, H);
  Camera._setWorldBounds(Infinity, Infinity);
  return data;
}

test('a drawn frame read during a follow write keeps the last whole set', () => {
  const data = boot();
  Camera.follow(800, 400, 0.25);
  assert.equal(Camera.readDrawnWords(data), -1);
  const words = Camera._words;
  assert.deepEqual([words[3], words[4], words[15]], [800, 400, 0.25]);

  // Logic turns to an entity; pre-render reads in the middle of that write.
  const orig = Camera._followSmoothing;
  let seen = null;
  Camera._followSmoothing = function (s) {
    seen = Camera.readDrawnWords(data);
    return orig.call(this, s);
  };
  try {
    Camera.followEntity(3, 1);
  } finally {
    Camera._followSmoothing = orig;
  }
  assert.equal(seen, -1, 'mid-write: still the point follow');
  assert.deepEqual([words[3], words[4], words[15]], [800, 400, 0.25], 'not the NaN of the half-written entity follow');
  assert.equal(Camera.readDrawnWords(data), 3, 'after the write: the entity');
  assert.equal(words[15], 1);
});

test('camera writes hold the lock, and nested ones keep its parity', () => {
  const data = boot();
  const seq = Camera._followSeq;
  assert.ok(seq, 'SAB camera binds the seqlock');
  const parity = [];
  const orig = Camera._clampToWorldBounds;
  Camera._clampToWorldBounds = function () {
    parity.push(Atomics.load(seq, 0) & 1);
    orig.call(this);
  };
  const s0 = Atomics.load(seq, 0);
  try {
    Camera.setZoom(1.5); // zoom setter inside setZoom
    Camera.setPosition(10, 20);
    Camera.centerOn(400, 300);
    Camera.x = 5;
    Camera.y = 6;
  } finally {
    Camera._clampToWorldBounds = orig;
  }
  assert.deepEqual(parity, [1, 1, 1, 1, 1], 'every clamp ran inside the lock');
  const s1 = Atomics.load(seq, 0);
  assert.equal(s1 & 1, 0, 'lock released');
  assert.ok(s1 > s0);
  assert.equal(data[0], 1.5);
});

test('free-cam zoom toward the pointer writes inside the lock', () => {
  const data = boot();
  const seq = Camera._followSeq;
  data[5] = 2; // targetZoom: zooming
  Camera._freeZoomAnchorX = 300;
  Camera._freeZoomAnchorY = 200;
  Camera._freeFollowX = 640;
  Camera._freeFollowY = 360;
  const parity = [];
  const orig = Camera._endFollow;
  Camera._endFollow = function () {
    parity.push(Atomics.load(seq, 0) & 1);
    orig.call(this);
  };
  try {
    Camera._zoomFreeTowardPointer(1);
  } finally {
    Camera._endFollow = orig;
    Camera._freeZoomAnchorX = null;
    Camera._freeZoomAnchorY = null;
  }
  assert.deepEqual(parity, [1]);
  assert.equal(Atomics.load(seq, 0) & 1, 0);
  assert.ok(data[0] > 1, 'zoom moved toward the target');
});

test('the getters do not take a drawn camera read mid-publish', () => {
  const data = boot();
  Camera.setPosition(100, 50);
  // Pre-render publishes the view it drew (100, 50) with the generations it took.
  Camera._drawn[4] = data[Camera.IDX_POSITION_GEN];
  Camera._drawn[5] = data[Camera.IDX_ZOOM_GEN];
  Camera._publishDrawn(Float64Array.of(1, 100, 50, 0));
  assert.equal(Camera._readDrawn(), true);
  const drawnSeq = Camera._drawnSeq;
  Atomics.add(drawnSeq, 0, 1); // the next publish has begun
  data[Camera.IDX_DRAWN_X] = 999;
  assert.equal(Camera._readDrawn(), false, 'odd: not whole');
  assert.equal(Camera.x, 100, 'the view logic set, not the half-written one');
  Atomics.add(drawnSeq, 0, 1);
});

test('a load that lands during another thread\'s camera write leaves the lock usable', async () => {
  const { applyCameraGlobals, readCameraGlobals } = await import('../../src/core/save/entitySaveSnapshot.js');
  const data = boot();
  data[1] = 10;
  const saved = readCameraGlobals();
  saved[1] = 777;
  saved[2] = 333;
  const seq = Camera._followSeq;

  Atomics.add(seq, 0, 1); // logic is inside followEntity on its own thread
  applyCameraGlobals(saved); // main applies the save
  Atomics.add(seq, 0, 1); // logic's write ends

  assert.equal(Atomics.load(seq, 0) & 1, 0, 'the lock is even again');
  Camera.readDrawnWords(data);
  assert.equal(Camera._words[1], 777, 'readers take fresh values, not the fallback');
  assert.equal(Camera._words[2], 333);
});
