// Box2D contact/sensor event ring — SPMC (one weedjs_post producer, N logic consumers).
// Per-record commit sequence; each consumer keeps a private read cursor.
// Producer overwrites freely. Consumer detects write-read > capacity as overrun
// and jumps cursor (caller must clear pair state).
// N-484: WRITE, the cursors and the sequences are Int32 counts that wrap past 2^31 - 1 (about 140 hours at Predator's
// 4 200 events a second). The capacity is a power of two, so the slot (count & (cap - 1)) stays in order across the
// wrap, and every comparison of two counts goes through | 0.
// N-732: a producer that never waits can come round to a record while a consumer reads it, and its fields would be of
// two events. It counts a record in WRITE before it changes the slot (a fence between), and a consumer reads WRITE again
// after the fields (a fence before): more than a lap on is an overrun, and the record is not delivered.

import { memoryFence } from '../util/memoryFence.js';
import { onSceneReset } from '../util/sceneReset.js';

var BOX2D_CONTACT_KIND = Object.freeze({
  CONTACT_BEGIN: 1,
  CONTACT_END: 2,
  SENSOR_BEGIN: 3,
  SENSOR_END: 4,
});

var BOX2D_CONTACT_HEADER_I32 = 4;
var BOX2D_CONTACT_STRIDE_I32 = 6; // seq, kind, a, b, genA, genB
// Dense spawn scenes (10k+ bodies) can emit >>8k begin/end events before
// logic drains once; 64k ≈ 1.5MB SAB and covers Predator-scale bursts.
var BOX2D_CONTACT_DEFAULT_CAPACITY = 65536;

var HDR_WRITE = 0;
var HDR_CAP = 1;
var HDR_OVERFLOW = 2;
var _drainResult = { nextCursor: 0, count: 0, overrun: false };

var ringI32 = null;
var capacity = 0;

function createContactRingSab(eventCapacity) {
  var want = Math.max(
    256,
    (eventCapacity == null ? BOX2D_CONTACT_DEFAULT_CAPACITY : eventCapacity) | 0,
  );
  var cap = 256;
  while (cap < want) cap *= 2;
  var bytes = (BOX2D_CONTACT_HEADER_I32 + cap * BOX2D_CONTACT_STRIDE_I32) * 4;
  var sab = new SharedArrayBuffer(bytes);
  var i32 = new Int32Array(sab);
  Atomics.store(i32, HDR_WRITE, 0);
  Atomics.store(i32, HDR_CAP, cap);
  Atomics.store(i32, HDR_OVERFLOW, 0);
  for (var i = 0; i < cap; i++) {
    i32[BOX2D_CONTACT_HEADER_I32 + i * BOX2D_CONTACT_STRIDE_I32] = 0;
  }
  return sab;
}

function bindContactRing(sab) {
  if (!sab) {
    ringI32 = null;
    capacity = 0;
    return;
  }
  ringI32 = new Int32Array(sab);
  capacity = Atomics.load(ringI32, HDR_CAP) | 0;
}

function isContactRingBound() {
  return ringI32 != null && capacity > 0;
}

function publishContactEvent(kind, entityA, entityB, genA, genB) {
  if (!ringI32) return false;
  var cap = capacity;
  var write = Atomics.add(ringI32, HDR_WRITE, 1);
  memoryFence();
  var base = BOX2D_CONTACT_HEADER_I32 + (write & (cap - 1)) * BOX2D_CONTACT_STRIDE_I32;
  ringI32[base + 1] = kind | 0;
  ringI32[base + 2] = entityA | 0;
  ringI32[base + 3] = entityB | 0;
  ringI32[base + 4] = genA | 0;
  ringI32[base + 5] = genB | 0;
  Atomics.store(ringI32, base, write + 1);
  return true;
}

/**
 * The producer is more than a lap ahead: what the consumer had left is gone, its cursor jumps to `write` and the loss is
 * counted. `delivered`: the events it got first (it was lapped in mid drain).
 */
function overrunAt(i32, write, delivered) {
  Atomics.add(i32, HDR_OVERFLOW, 1);
  _drainResult.nextCursor = write;
  _drainResult.count = delivered;
  _drainResult.overrun = true;
  return _drainResult;
}

/**
 * Drain from consumerCursor (monotonic). Returns { nextCursor, count, overrun }.
 * onEvent(kind, a, b, genA, genB) called in order when records available, each of one whole event (N-732).
 */
function drainContactRing(i32, consumerCursor, onEvent) {
  if (!i32 || !onEvent) {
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
  var write = Atomics.load(i32, HDR_WRITE);
  var read = consumerCursor | 0;
  if (((write - read) | 0) > cap) return overrunAt(i32, write, 0);
  var n = 0;
  while (((write - read) | 0) > 0) {
    var base = BOX2D_CONTACT_HEADER_I32 + (read & (cap - 1)) * BOX2D_CONTACT_STRIDE_I32;
    if (Atomics.load(i32, base) !== ((read + 1) | 0)) break;
    var kind = i32[base + 1] | 0;
    var entityA = i32[base + 2] | 0;
    var entityB = i32[base + 3] | 0;
    var genA = i32[base + 4] | 0;
    var genB = i32[base + 5] | 0;
    memoryFence();
    var now = Atomics.load(i32, HDR_WRITE);
    if (((now - read) | 0) > cap) return overrunAt(i32, now, n);
    onEvent(kind, entityA, entityB, genA, genB);
    read = (read + 1) | 0;
    n++;
  }
  _drainResult.nextCursor = read;
  _drainResult.count = n;
  _drainResult.overrun = false;
  return _drainResult;
}

function getContactRingOverflow(i32) {
  if (!i32) return 0;
  return Atomics.load(i32, HDR_OVERFLOW) | 0;
}

/**
 * Snap consumer cursor to producer write head (late bind / cold start).
 * Logic has no pair state yet — replaying a partial backlog is worse than
 * starting clean (End without Begin, or Begin for contacts already settled).
 */
function initialContactCursor(i32) {
  if (!i32) return 0;
  return Atomics.load(i32, HDR_WRITE) | 0;
}

export {
  BOX2D_CONTACT_KIND,
  BOX2D_CONTACT_HEADER_I32,
  BOX2D_CONTACT_STRIDE_I32,
  BOX2D_CONTACT_DEFAULT_CAPACITY,
  createContactRingSab,
  bindContactRing,
  isContactRingBound,
  publishContactEvent,
  drainContactRing,
  getContactRingOverflow,
  initialContactCursor,
};

// N-666: the scene ends, and its ring's views go with it.
onSceneReset(() => bindContactRing(null));
