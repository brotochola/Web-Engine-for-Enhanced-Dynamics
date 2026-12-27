// Contacts and sensors that began or ended in a physics step, from physics to every logic worker (eventRing.js: how
// a ring works). A record, in words: kind, entity A, entity B, their generations.

import { createEventRing, eventRingOverruns, EventRingReader, EventRingWriter, newestEvent } from '../util/eventRing.js';
import { onSceneReset } from '../util/sceneReset.js';

const BOX2D_CONTACT_KIND = Object.freeze({
  CONTACT_BEGIN: 1,
  CONTACT_END: 2,
  SENSOR_BEGIN: 3,
  SENSOR_END: 4,
});

const STRIDE = 5;
const LEAST_CAPACITY = 256;
// A dense spawn (10 000 bodies or more) begins and ends far more than 8 192 contacts before logic drains once.
const BOX2D_CONTACT_DEFAULT_CAPACITY = 65536;

const writer = new EventRingWriter(STRIDE);
const reader = new EventRingReader(STRIDE);

function createContactRingSab(events = BOX2D_CONTACT_DEFAULT_CAPACITY) {
  return createEventRing(events, LEAST_CAPACITY, STRIDE);
}

function bindContactRing(sab) {
  writer.bind(sab);
}

/** A step's contacts begin: `most` of them or fewer, each a publishContactEvent, then closeContactBatch. */
function openContactBatch(most) {
  writer.open(most);
}

function publishContactEvent(kind, entityA, entityB, genA, genB) {
  const at = writer.nextRecord();
  const ring = writer.i32;
  ring[at] = kind;
  ring[at + 1] = entityA;
  ring[at + 2] = entityB;
  ring[at + 3] = genA;
  ring[at + 4] = genB;
}

function closeContactBatch() {
  writer.close();
}

/**
 * Every event since `cursor`, in order: onEvent(kind, a, b, genA, genB). Returns { nextCursor, count, overrun }, the same
 * object every time; after an overrun the caller clears its pairs, since it missed events.
 */
function drainContactRing(ring, cursor, onEvent) {
  const end = newestEvent(ring);
  const own = reader.i32;
  let at = cursor | 0;
  let delivered = 0;
  while (at !== end) {
    const count = reader.take(ring, at, end);
    if (count < 0) return reader.lapped(ring, delivered);
    for (let w = 0; w < count * STRIDE; w += STRIDE) onEvent(own[w], own[w + 1], own[w + 2], own[w + 3], own[w + 4]);
    at = (at + count) | 0;
    delivered += count;
  }
  return reader.finish(at, delivered);
}

export {
  BOX2D_CONTACT_KIND,
  BOX2D_CONTACT_DEFAULT_CAPACITY,
  createContactRingSab,
  bindContactRing,
  openContactBatch,
  publishContactEvent,
  closeContactBatch,
  drainContactRing,
  eventRingOverruns as getContactRingOverflow,
  newestEvent as initialContactCursor,
};

// N-666: the scene ends, and its ring's views go with it.
onSceneReset(() => bindContactRing(null));
