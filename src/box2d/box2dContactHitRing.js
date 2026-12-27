// Box2D contact-hit event ring — SPMC (weedjs_post producer, N logic consumers).
// Record (f32 dual-view on i32 seq/ids): seq, entityA, entityB, genA, genB, px, py, nx, ny, speed
// N-484: WRITE, the cursors and the sequences are Int32 counts that wrap past 2^31 - 1. The capacity is a power of two,
// so the slot (count & (cap - 1)) stays in order across the wrap, and every comparison of two counts goes through | 0.
// N-732: WRITE counts a record before its slot changes, and a consumer reads WRITE again after the fields it took: a
// record the producer came round to meanwhile is an overrun, never delivered (box2dContactRing.js has the whole rule).

import { memoryFence } from '../util/memoryFence.js';
import { onSceneReset } from '../util/sceneReset.js';

var BOX2D_HIT_HEADER_I32 = 4;
var BOX2D_HIT_STRIDE_I32 = 10; // seq,a,b,genA,genB,px,py,nx,ny,speed (last 5 as f32)
var BOX2D_HIT_DEFAULT_CAPACITY = 8192;

var HDR_WRITE = 0;
var HDR_CAP = 1;
var HDR_OVERFLOW = 2;
var _drainResult = { nextCursor: 0, count: 0, overrun: false };

var ringI32 = null;
var ringF32 = null;
var capacity = 0;

function createContactHitRingSab(eventCapacity) {
  var want = Math.max(
    256,
    (eventCapacity == null ? BOX2D_HIT_DEFAULT_CAPACITY : eventCapacity) | 0,
  );
  var cap = 256;
  while (cap < want) cap *= 2;
  var bytes = (BOX2D_HIT_HEADER_I32 + cap * BOX2D_HIT_STRIDE_I32) * 4;
  var sab = new SharedArrayBuffer(bytes);
  var i32 = new Int32Array(sab);
  Atomics.store(i32, HDR_WRITE, 0);
  Atomics.store(i32, HDR_CAP, cap);
  Atomics.store(i32, HDR_OVERFLOW, 0);
  for (var i = 0; i < cap; i++) {
    i32[BOX2D_HIT_HEADER_I32 + i * BOX2D_HIT_STRIDE_I32] = 0;
  }
  return sab;
}

function bindContactHitRing(sab) {
  if (!sab) {
    ringI32 = null;
    ringF32 = null;
    capacity = 0;
    return;
  }
  ringI32 = new Int32Array(sab);
  ringF32 = new Float32Array(sab);
  capacity = Atomics.load(ringI32, HDR_CAP) | 0;
}

function isContactHitRingBound() {
  return ringI32 != null && capacity > 0;
}

function publishContactHit(entityA, entityB, genA, genB, px, py, nx, ny, speed) {
  if (!ringI32 || !ringF32) return false;
  var cap = capacity;
  var write = Atomics.add(ringI32, HDR_WRITE, 1);
  memoryFence();
  var base = BOX2D_HIT_HEADER_I32 + (write & (cap - 1)) * BOX2D_HIT_STRIDE_I32;
  ringI32[base + 1] = entityA | 0;
  ringI32[base + 2] = entityB | 0;
  ringI32[base + 3] = genA | 0;
  ringI32[base + 4] = genB | 0;
  ringF32[base + 5] = px;
  ringF32[base + 6] = py;
  ringF32[base + 7] = nx;
  ringF32[base + 8] = ny;
  ringF32[base + 9] = speed;
  Atomics.store(ringI32, base, write + 1);
  return true;
}

/**
 * The producer is more than a lap ahead: the consumer's cursor jumps to `write` after `delivered` hits. The impacts lost
 * are counted, as in the contact ring: without it they vanish and the debug panel cannot show that anything was lost.
 */
function overrunAt(i32, write, delivered) {
  Atomics.add(i32, HDR_OVERFLOW, 1);
  _drainResult.nextCursor = write;
  _drainResult.count = delivered;
  _drainResult.overrun = true;
  return _drainResult;
}

function drainContactHitRing(i32, f32, consumerCursor, onHit) {
  if (!i32 || !f32 || !onHit) {
    _drainResult.nextCursor = consumerCursor | 0;
    _drainResult.count = 0;
    _drainResult.overrun = false;
    return _drainResult;
  }
  var cap = i32[HDR_CAP] | 0;
  if (!(cap > 0)) {
    _drainResult.nextCursor = consumerCursor | 0;
    _drainResult.count = 0;
    _drainResult.overrun = false;
    return _drainResult;
  }
  var write = Atomics.load(i32, HDR_WRITE) | 0;
  var read = consumerCursor | 0;
  if (((write - read) | 0) > cap) return overrunAt(i32, write, 0);
  var n = 0;
  while (((write - read) | 0) > 0) {
    var base = BOX2D_HIT_HEADER_I32 + (read & (cap - 1)) * BOX2D_HIT_STRIDE_I32;
    if (Atomics.load(i32, base) !== ((read + 1) | 0)) break;
    var entityA = i32[base + 1] | 0;
    var entityB = i32[base + 2] | 0;
    var genA = i32[base + 3] | 0;
    var genB = i32[base + 4] | 0;
    var px = f32[base + 5];
    var py = f32[base + 6];
    var nx = f32[base + 7];
    var ny = f32[base + 8];
    var speed = f32[base + 9];
    memoryFence();
    var now = Atomics.load(i32, HDR_WRITE);
    if (((now - read) | 0) > cap) return overrunAt(i32, now, n);
    onHit(entityA, entityB, genA, genB, px, py, nx, ny, speed);
    read = (read + 1) | 0;
    n++;
  }
  _drainResult.nextCursor = read;
  _drainResult.count = n;
  _drainResult.overrun = false;
  return _drainResult;
}

function initialContactHitCursor(i32) {
  if (!i32) return 0;
  return Atomics.load(i32, HDR_WRITE) | 0;
}

export {
  BOX2D_HIT_HEADER_I32,
  BOX2D_HIT_STRIDE_I32,
  BOX2D_HIT_DEFAULT_CAPACITY,
  createContactHitRingSab,
  bindContactHitRing,
  isContactHitRingBound,
  publishContactHit,
  drainContactHitRing,
  initialContactHitCursor,
};

// N-666: the scene ends, and its ring's views go with it.
onSceneReset(() => bindContactHitRing(null));
