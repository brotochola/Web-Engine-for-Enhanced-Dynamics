/**
 * N-484: every ring whose counts are Int32 keeps working when they pass 2^31 - 1 and wrap negative (a day or more of
 * commands in a busy scene). Each test starts a ring a few records short of 2^31, as if it had run that long, and
 * pushes several laps across the wrap: the records come out in order, a full ring still says so, and an event ring's
 * reader that fell a lap behind still sees the overrun.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createSpawnCommandRingSab,
  bindSpawnCommandRing,
  tryPushSpawn,
  drainSpawnCommands,
  spawnCommandRingCapacity,
} from '../../src/util/spawnCommandRing.js';
import {
  createCommandRingSab,
  bindCommandRing,
  enqueueSetVelocity,
  drainCommandRing,
} from '../../src/box2d/box2dCommandRing.js';
import { createMessageInbox, createMessageViews, pushMessage, drainMessages } from '../../src/util/messageRing.js';
import { Decal } from '../../src/core/decal.js';
import { enqueueStamp } from '../helpers/enqueueStamp.mjs';
import {
  createContactRingSab,
  bindContactRing,
  publishContactEvent,
  drainContactRing,
} from '../../src/box2d/box2dContactRing.js';
import {
  createContactHitRingSab,
  bindContactHitRing,
  publishContactHit,
  drainContactHitRing,
} from '../../src/box2d/box2dContactHitRing.js';
import {
  createJointBreakRingSab,
  bindJointBreakRing,
  publishJointBreak,
  drainJointBreakRing,
} from '../../src/box2d/box2dJointBreakRing.js';

const HEADER_I32 = 4;
/** A few records short of 2^31, so the first lap crosses it. */
const START = 2 ** 31 - 5;

/**
 * Puts a multi-producer ring (write, read, cap at words 0, 1, 2; a slot's sequence at its first word) in the state it
 * would have after `start` records pushed and drained: both counts at start, each slot free for the next count that
 * lands on it.
 */
function primeMpsc(sab, stride, start) {
  const i32 = new Int32Array(sab);
  const cap = i32[2];
  i32[0] = start | 0;
  i32[1] = start | 0;
  for (let k = 0; k < cap; k++) {
    const count = (start + k) | 0;
    i32[HEADER_I32 + (count & (cap - 1)) * stride] = count;
  }
  return cap;
}

/** An event ring (write at word 0) after `start` records published: the slots hold old records, sequences stale. */
function primeEvents(sab, start) {
  new Int32Array(sab)[0] = start | 0;
}

test('a requested capacity rounds up to a power of two (N-484)', () => {
  assert.equal(new Int32Array(createSpawnCommandRingSab(12400))[2], 16384);
  assert.equal(new Int32Array(createSpawnCommandRingSab(4096))[2], 4096);
  assert.equal(new Int32Array(createCommandRingSab(5000))[2], 8192);
  assert.equal(new Int32Array(createCommandRingSab())[2], 4096);
  // DX-MESSAGES: the inbox counts 8-byte units, at least two records of 256 numbers (1 024 units).
  assert.equal(new Int32Array(createMessageInbox(16384))[2], 32768);
  assert.equal(new Int32Array(createMessageInbox(1))[2], 1024);
  assert.equal(new Int32Array(Decal.createStampRingSab(1000))[2], 1024);
  assert.equal(new Int32Array(createContactRingSab(10000))[1], 16384);
  assert.equal(new Int32Array(createContactHitRingSab(300))[1], 512);
  assert.equal(new Int32Array(createJointBreakRingSab(65))[1], 128);
});

test('the spawn command ring keeps order and its full check across 2^31 (N-484)', () => {
  const sab = createSpawnCommandRingSab(12);
  bindSpawnCommandRing(sab);
  const cap = primeMpsc(sab, 8, START);
  assert.equal(spawnCommandRingCapacity(), 16);
  let sent = 0;
  let got = 0;
  for (let lap = 0; lap < 4; lap++) {
    for (let k = 0; k < cap; k++) assert.equal(tryPushSpawn(1, sent++, 0, 0), true);
    assert.equal(tryPushSpawn(1, 999, 0, 0), false, 'a full ring refuses across the wrap');
    drainSpawnCommands((kind, typeId, entityIndex) => {
      assert.equal(entityIndex, got++);
    });
    assert.equal(got, sent);
  }
  assert.ok(new Int32Array(sab)[0] < 0, 'the write count wrapped');
  bindSpawnCommandRing(null);
});

test('the Box2D command ring keeps order and its full check across 2^31 (N-484)', () => {
  const sab = createCommandRingSab(64);
  bindCommandRing(sab);
  const cap = primeMpsc(sab, 8, START);
  const i32 = new Int32Array(sab);
  const f32 = new Float32Array(sab);
  let sent = 0;
  let got = 0;
  const handlers = {
    setVelocity(entity) {
      assert.equal(entity, got++);
    },
  };
  for (let lap = 0; lap < 3; lap++) {
    for (let k = 0; k < cap; k++) assert.equal(enqueueSetVelocity(sent++, 1, 2), true);
    assert.equal(enqueueSetVelocity(999, 0, 0), false, 'a full ring refuses across the wrap');
    assert.equal(drainCommandRing(i32, f32, handlers), cap);
    assert.equal(got, sent);
  }
  assert.ok(i32[0] < 0, 'the write count wrapped');
  bindCommandRing(null);
});

test('an entity message inbox keeps order and its full check across 2^31 (N-484)', () => {
  // DX-MESSAGES: records of any length in a ring of 8-byte units (messageRing.js); counts are units. Records of two
  // numbers take four units, so 256 of them fill the smallest inbox (1 024 units) exactly, lap after lap.
  const sab = createMessageInbox(0);
  const i32 = new Int32Array(sab);
  const f64 = new Float64Array(sab);
  const units = i32[2];
  // A start on a record's boundary (four units), two records before the wrap.
  const start = (START - (START % 4)) | 0;
  i32[0] = start;
  i32[1] = start;
  const views = createMessageViews();
  const per = units / 4;
  let sent = 0;
  let got = 0;
  for (let lap = 0; lap < 4; lap++) {
    for (let k = 0; k < per; k++) assert.equal(pushMessage(i32, f64, sent++, 0, 0, [3, 0], 2), true);
    assert.equal(pushMessage(i32, f64, 999, 0, 0, [3, 0], 2), false, 'a full inbox refuses across the wrap');
    assert.equal(drainMessages(i32, f64, views, (target) => assert.equal(target, got++)), per);
    assert.equal(got, sent);
  }
  assert.ok(i32[0] < 0, 'the write count wrapped');
});

test('the decal stamp ring keeps order and its full check across 2^31 (N-484)', () => {
  const sab = Decal.createStampRingSab(64);
  Decal.bindStampRing(sab);
  // The slot's width read off the buffer, so a record that grows cannot leave the priming on the wrong words.
  const stride = (sab.byteLength / 4 - HEADER_I32) / new Int32Array(sab)[2];
  const cap = primeMpsc(sab, stride, START);
  const warn = console.warn;
  console.warn = () => {};
  try {
    let sent = 0;
    let got = 0;
    for (let lap = 0; lap < 3; lap++) {
      for (let k = 0; k < cap; k++) assert.equal(enqueueStamp(0, 0, sent++, 1, 1, 0xffffff, 1, 0), true);
      assert.equal(enqueueStamp(0, 0, 999, 1, 1, 0xffffff, 1, 0), false, 'a full ring refuses across the wrap');
      Decal.drainStampRing((x, y, tint, scaleX, scaleY, textureId) => assert.equal(textureId, got++));
      assert.equal(got, sent);
    }
  } finally {
    console.warn = warn;
  }
  assert.ok(new Int32Array(sab)[0] < 0, 'the write count wrapped');
  Decal.bindStampRing(null);
});

/**
 * Four laps of `cap` events from START, drained after each (in order, the cursor an Int32), then a lap and one more
 * that the drain must report as an overrun. Returns that last drain's result.
 */
function eventLaps(publish, drain, cap) {
  let cursor = START | 0;
  let sent = 0;
  let got = 0;
  for (let lap = 0; lap < 4; lap++) {
    for (let k = 0; k < cap; k++) publish(sent++);
    const r = drain(cursor, (id) => assert.equal(id, got++));
    assert.equal(r.overrun, false);
    assert.equal(r.count, cap);
    cursor = r.nextCursor;
    assert.equal(cursor, (START + sent) | 0, 'the cursor stays an Int32 across the wrap');
  }
  // A reader a whole lap and one behind sees the overrun, though the counts straddle the wrap.
  for (let k = 0; k <= cap; k++) publish(sent++);
  const r = drain(cursor, () => assert.fail('an overrun delivers nothing'));
  assert.equal(r.overrun, true);
  return r;
}

test('the Box2D contact ring keeps order and sees an overrun across 2^31 (N-484)', () => {
  const sab = createContactRingSab(256);
  bindContactRing(sab);
  primeEvents(sab, START);
  const i32 = new Int32Array(sab);
  eventLaps(
    (id) => publishContactEvent(1, id, 0, 0, 0),
    (cursor, onId) => drainContactRing(i32, cursor, (kind, a) => onId(a)),
    i32[1],
  );
  assert.ok(i32[0] < 0, 'the write count wrapped');
  bindContactRing(null);
});

test('the Box2D hit ring keeps order and sees an overrun across 2^31 (N-484)', () => {
  const sab = createContactHitRingSab(256);
  bindContactHitRing(sab);
  primeEvents(sab, START);
  const i32 = new Int32Array(sab);
  const f32 = new Float32Array(sab);
  eventLaps(
    (id) => publishContactHit(id, 0, 0, 0, 0, 0, 0, 1, 5),
    (cursor, onId) => drainContactHitRing(i32, f32, cursor, (a) => onId(a)),
    i32[1],
  );
  assert.ok(i32[0] < 0, 'the write count wrapped');
  bindContactHitRing(null);
});

test('the Box2D joint-break ring keeps order and sees an overrun across 2^31 (N-484)', () => {
  const sab = createJointBreakRingSab(64);
  bindJointBreakRing(sab);
  primeEvents(sab, START);
  const i32 = new Int32Array(sab);
  eventLaps(
    (id) => publishJointBreak(id, 0, 0, 0, 0),
    (cursor, onId) => drainJointBreakRing(i32, cursor, (jointIndex) => onId(jointIndex)),
    i32[1],
  );
  assert.ok(i32[0] < 0, 'the write count wrapped');
  bindJointBreakRing(null);
});
