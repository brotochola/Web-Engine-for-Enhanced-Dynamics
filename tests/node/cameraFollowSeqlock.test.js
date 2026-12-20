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

test('the free camera\'s wheel writes its zoom target, anchor and point as one set, inside the lock', async () => {
  const { Mouse } = await import('../../src/core/mouse.js');
  const data = boot();
  const seq = Camera._followSeq;
  Mouse.initialize(new Float32Array(Mouse.BUFFER_SIZE / 4));
  Mouse.isPresent = true;
  Mouse.x = 300;
  Mouse.y = 200;
  Camera.setFree(true, { smoothing: 0.15, zoomSensitivity: 0.001 });
  Camera.setFreeTarget(640, 360);
  const seen = [];
  const orig = Camera.follow;
  Camera.follow = function (x, y, smoothing) {
    seen.push([Atomics.load(seq, 0) & 1, data[Camera.IDX_TARGET_ZOOM], data[Camera.IDX_ZOOM_ANCHOR_X],
      data[Camera.IDX_ZOOM_ANCHOR_Y]]);
    orig.call(this, x, y, smoothing);
  };
  const gens = [data[Camera.IDX_POSITION_GEN], data[Camera.IDX_ZOOM_GEN]];
  try {
    Mouse.wheel = -100;
    Camera._updateFree(1000 / 60);
  } finally {
    Camera.follow = orig;
    Mouse.wheel = 0;
    Mouse.isPresent = false;
  }
  assert.equal(seen.length, 1);
  const [odd, targetZoom, anchorX, anchorY] = seen[0];
  assert.equal(odd, 1, 'the follow is written inside the same write as the zoom target and the anchor');
  assert.ok(targetZoom > 1, `the zoom target was already written (${targetZoom})`);
  assert.deepEqual([anchorX, anchorY], [300 - W / 2, 200 - H / 2], 'and the anchor: the pointer from the centre');
  assert.equal(Atomics.load(seq, 0) & 1, 0, 'lock released');
  assert.deepEqual([data[Camera.IDX_POSITION_GEN], data[Camera.IDX_ZOOM_GEN]], gens, 'no position or zoom set');
  Camera.setFree(false);
  assert.deepEqual([data[Camera.IDX_ZOOM_ANCHOR_X], data[Camera.IDX_ZOOM_ANCHOR_Y]], [0, 0], 'turned off: no anchor');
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
