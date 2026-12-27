// N-732: physics never waits for a reader of its event rings (contacts, hits, joint breaks), so it can come round to the
// slot a logic worker is reading. The reader checked only the slot's sequence, before the fields: it then handed on an
// event with the fields of two (2 in 55.6 million with the threads free running). Here the race is made by hand, in
// the first event's callback: the producer laps the reader and stops halfway through the next slot.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BOX2D_CONTACT_HEADER_I32, BOX2D_CONTACT_STRIDE_I32, bindContactRing, createContactRingSab, drainContactRing,
  publishContactEvent,
} from '../../src/box2d/box2dContactRing.js';
import {
  BOX2D_HIT_HEADER_I32, BOX2D_HIT_STRIDE_I32, bindContactHitRing, createContactHitRingSab, drainContactHitRing,
  publishContactHit,
} from '../../src/box2d/box2dContactHitRing.js';
import {
  BOX2D_JOINT_BREAK_HEADER_I32, BOX2D_JOINT_BREAK_STRIDE_I32, bindJointBreakRing, createJointBreakRingSab,
  drainJointBreakRing, publishJointBreak,
} from '../../src/box2d/box2dJointBreakRing.js';

const HDR_WRITE = 0;
const HDR_CAP = 1;
const HDR_OVERFLOW = 2;

/** Each ring: its event number v has v in every field, so a mixed one shows. */
const RINGS = {
  contacts: {
    header: BOX2D_CONTACT_HEADER_I32,
    stride: BOX2D_CONTACT_STRIDE_I32,
    sab: () => createContactRingSab(256),
    bind: bindContactRing,
    publish: (v) => publishContactEvent(v, v, v, v, v),
    drain: (sab, cursor, onEvent) => drainContactRing(new Int32Array(sab), cursor, (...fields) => onEvent(fields)),
  },
  hits: {
    header: BOX2D_HIT_HEADER_I32,
    stride: BOX2D_HIT_STRIDE_I32,
    sab: () => createContactHitRingSab(256),
    bind: bindContactHitRing,
    publish: (v) => publishContactHit(v, v, v, v, v, v, v, v, v),
    drain: (sab, cursor, onEvent) =>
      drainContactHitRing(new Int32Array(sab), new Float32Array(sab), cursor, (...fields) => onEvent(fields)),
  },
  'joint breaks': {
    header: BOX2D_JOINT_BREAK_HEADER_I32,
    stride: BOX2D_JOINT_BREAK_STRIDE_I32,
    sab: () => createJointBreakRingSab(64),
    bind: bindJointBreakRing,
    publish: (v) => publishJointBreak(v, v, v, v, v, v),
    drain: (sab, cursor, onEvent) => drainJointBreakRing(new Int32Array(sab), cursor, (...fields) => onEvent(fields)),
  },
};

for (const [name, ring] of Object.entries(RINGS)) {
  test(`N-732: the ring of ${name} never hands on an event of two, when physics laps the reader in mid drain`, () => {
    const sab = ring.sab();
    ring.bind(sab);
    const i32 = new Int32Array(sab);
    const cap = i32[HDR_CAP];
    for (let v = 0; v < cap; v++) ring.publish(v);

    const seen = [];
    const result = ring.drain(sab, 0, (fields) => {
      seen.push(fields);
      if (seen.length !== 1) return;
      // Event `cap` whole, over the slot just read; event `cap + 1` counted and half written over event 1's slot, whose
      // sequence still says event 1.
      ring.publish(cap);
      const next = Atomics.add(i32, HDR_WRITE, 1);
      const base = ring.header + (next & (cap - 1)) * ring.stride;
      for (let f = 1; f <= ring.stride >> 1; f++) i32[base + f] = 777;
    });
    ring.bind(null);

    for (const fields of seen) {
      assert.ok(fields.every((v) => v === fields[0]), `an event with the fields of two: ${fields.join(', ')}`);
    }
    assert.equal(seen.length, 1, 'the event read before the lap');
    assert.equal(result.count, 1);
    assert.equal(result.overrun, true, 'the rest is lost, and said to be');
    assert.equal(result.nextCursor, cap + 2, 'the reader goes on from the newest');
    assert.equal(i32[HDR_OVERFLOW], 1, 'counted once');
  });

  test(`N-732: a full ring of ${name} is still handed on whole, with the producer at the reader's heels`, () => {
    const sab = ring.sab();
    ring.bind(sab);
    const cap = new Int32Array(sab)[HDR_CAP];
    for (let v = 0; v < cap; v++) ring.publish(v);
    // Each event read frees its slot: one more published after each, a lap behind the reader and never past it.
    const seen = [];
    const result = ring.drain(sab, 0, (fields) => {
      seen.push(fields[0]);
      ring.publish(cap + fields[0]);
    });
    ring.bind(null);
    assert.equal(result.overrun, false);
    assert.equal(result.count, cap, 'what was there when the drain began; the rest at the next');
    assert.deepEqual(seen, Array.from({ length: cap }, (_, v) => v));
  });
}
