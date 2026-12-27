// N-732: physics never waits for a reader of its event rings (contacts, hits, joint breaks), so it can come round to the
// records a logic worker is reading, which then handed on an event with the fields of two (2 in 55.6 million with the
// threads free running). A step's events are now one batch, announced before its first record is written; a reader copies
// a block and drops it when a batch may have reached it meanwhile. Here the races are made by hand, on one thread.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  bindContactRing, closeContactBatch, createContactRingSab, drainContactRing, openContactBatch, publishContactEvent,
} from '../../src/box2d/box2dContactRing.js';
import {
  bindContactHitRing, closeContactHitBatch, createContactHitRingSab, drainContactHitRing, openContactHitBatch, publishContactHit,
} from '../../src/box2d/box2dContactHitRing.js';
import {
  bindJointBreakRing, closeJointBreakBatch, createJointBreakRingSab, drainJointBreakRing, openJointBreakBatch, publishJointBreak,
} from '../../src/box2d/box2dJointBreakRing.js';
import { eventRingOverruns, newestEvent } from '../../src/util/eventRing.js';

/** What a reader copies at a time (eventRing.js, BLOCK). */
const BLOCK = 64;

/** Each ring: its event number v has v in every field, so a mixed one shows. 256 events each. */
const RINGS = {
  contacts: {
    sab: () => createContactRingSab(256),
    bind: bindContactRing,
    open: openContactBatch,
    write: (v) => publishContactEvent(v, v, v, v, v),
    close: closeContactBatch,
    drain: drainContactRing,
  },
  hits: {
    sab: () => createContactHitRingSab(256),
    bind: bindContactHitRing,
    open: openContactHitBatch,
    write: (v) => publishContactHit(v, v, v, v, v, v, v, v, v),
    close: closeContactHitBatch,
    drain: drainContactHitRing,
  },
  'joint breaks': {
    sab: () => createJointBreakRingSab(256),
    bind: bindJointBreakRing,
    open: openJointBreakBatch,
    write: (v) => publishJointBreak(v, v, v, v, v, v),
    close: closeJointBreakBatch,
    drain: drainJointBreakRing,
  },
};
const CAPACITY = 256;

/** A ring bound, with what the tests do on it: whole steps, half ones, and a drain that keeps each event's number. */
function ringOf(kind) {
  const sab = kind.sab();
  const i32 = new Int32Array(sab);
  kind.bind(sab);
  let sent = 0;
  return {
    i32,
    /** A step of `events`: published whole. */
    step(events) {
      kind.open(events);
      for (let k = 0; k < events; k++) kind.write(sent++);
      kind.close();
    },
    /** A step of `events` physics is still in: `written` of them written, not said to be whole. */
    halfStep(events, written) {
      kind.open(events);
      for (let k = 0; k < written; k++) kind.write(sent++);
    },
    /** The numbers handed on from `cursor`, each checked to be one event's in every field, and what the drain said. */
    drain(cursor, onEach = () => {}) {
      const heard = [];
      const result = kind.drain(i32, cursor, (...fields) => {
        assert.ok(fields.every((v) => v === fields[0]), `an event with the fields of two: ${fields.join(', ')}`);
        heard.push(fields[0]);
        onEach(heard.length);
      });
      return { heard, count: result.count, overrun: result.overrun, nextCursor: result.nextCursor };
    },
    release: () => kind.bind(null),
  };
}
const numbers = (from, to) => Array.from({ length: to - from }, (_, k) => from + k);

for (const [name, kind] of Object.entries(RINGS)) {
  test(`N-732: a step of ${name} comes out whole and in order, once it is all written`, () => {
    const ring = ringOf(kind);
    ring.step(100);
    ring.halfStep(100, 60);
    const first = ring.drain(0);
    assert.deepEqual(first, { heard: numbers(0, 100), count: 100, overrun: false, nextCursor: 100 }, 'not the step under way');
    kind.close();
    assert.deepEqual(ring.drain(100), { heard: numbers(100, 160), count: 60, overrun: false, nextCursor: 160 },
      'a step may have fewer events than it said');
    ring.release();
  });

  test(`N-732: ${name}: physics laps a reader in mid drain, half a record in; the block read is whole, the rest is lost`, () => {
    const ring = ringOf(kind);
    ring.step(CAPACITY);
    const got = ring.drain(0, (nth) => {
      if (nth === 1) ring.halfStep(BLOCK + 1, 3); // over the records this block came from, and it may be on the next block's first
    });
    assert.deepEqual(got, { heard: numbers(0, BLOCK), count: BLOCK, overrun: true, nextCursor: CAPACITY },
      'the reader goes on from the newest whole event');
    assert.equal(eventRingOverruns(ring.i32), 1, 'counted once');
    ring.release();
  });

  test(`N-732: ${name}: a step under way counts from its first word, before any record of it is written`, () => {
    const ring = ringOf(kind);
    ring.step(CAPACITY);
    ring.halfStep(10, 0);
    assert.deepEqual(ring.drain(0), { heard: [], count: 0, overrun: true, nextCursor: CAPACITY }, 'event 0 may be going');
    assert.deepEqual(ring.drain(10), { heard: numbers(10, CAPACITY), count: CAPACITY - 10, overrun: false, nextCursor: CAPACITY },
      'event 10 is past the ten it may write');
    ring.release();
  });

  test(`N-732: a full ring of ${name} is handed on whole, with physics at the reader's heels`, () => {
    const ring = ringOf(kind);
    ring.step(CAPACITY);
    // Each event read frees its record: a step of one more after each, a lap behind the reader and never past it.
    const got = ring.drain(0, () => ring.step(1));
    assert.deepEqual(got, { heard: numbers(0, CAPACITY), count: CAPACITY, overrun: false, nextCursor: CAPACITY },
      'what was there when the drain began; the rest at the next');
    assert.deepEqual(ring.drain(CAPACITY).heard, numbers(CAPACITY, 2 * CAPACITY));
    assert.equal(eventRingOverruns(ring.i32), 0);
    ring.release();
  });

  test(`N-732: a step of more ${name} than the ring holds is an overrun, and the next step is heard`, () => {
    const ring = ringOf(kind);
    ring.step(CAPACITY + 10);
    const got = ring.drain(0);
    assert.deepEqual(got, { heard: [], count: 0, overrun: true, nextCursor: CAPACITY + 10 });
    assert.equal(newestEvent(ring.i32), CAPACITY + 10);
    ring.step(3);
    assert.deepEqual(ring.drain(got.nextCursor).heard, numbers(CAPACITY + 10, CAPACITY + 13));
    ring.release();
  });
}
