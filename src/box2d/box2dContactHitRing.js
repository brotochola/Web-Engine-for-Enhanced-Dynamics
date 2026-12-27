// Hits above the scene's threshold in a physics step (Collider.enableHitEvents), from physics to every logic worker
// (eventRing.js: how a ring works). A record, in words: entity A, entity B, their generations, then as floats the
// point, the normal and the approach speed.

import { createEventRing, EventRingReader, EventRingWriter, newestEvent } from '../util/eventRing.js';
import { onSceneReset } from '../util/sceneReset.js';

const STRIDE = 9;
const LEAST_CAPACITY = 256;
const BOX2D_HIT_DEFAULT_CAPACITY = 8192;

const writer = new EventRingWriter(STRIDE);
const reader = new EventRingReader(STRIDE);

function createContactHitRingSab(events = BOX2D_HIT_DEFAULT_CAPACITY) {
  return createEventRing(events, LEAST_CAPACITY, STRIDE);
}

function bindContactHitRing(sab) {
  writer.bind(sab);
}

/** A step's hits begin: `most` of them or fewer, each a publishContactHit, then closeContactHitBatch. */
function openContactHitBatch(most) {
  writer.open(most);
}

function publishContactHit(entityA, entityB, genA, genB, px, py, nx, ny, speed) {
  const at = writer.nextRecord();
  const ids = writer.i32;
  const floats = writer.f32;
  ids[at] = entityA;
  ids[at + 1] = entityB;
  ids[at + 2] = genA;
  ids[at + 3] = genB;
  floats[at + 4] = px;
  floats[at + 5] = py;
  floats[at + 6] = nx;
  floats[at + 7] = ny;
  floats[at + 8] = speed;
}

function closeContactHitBatch() {
  writer.close();
}

/** Every hit since `cursor`, in order: onHit(a, b, genA, genB, px, py, nx, ny, speed). Returns as drainContactRing. */
function drainContactHitRing(ring, cursor, onHit) {
  const end = newestEvent(ring);
  const ids = reader.i32;
  const floats = reader.f32;
  let at = cursor | 0;
  let delivered = 0;
  while (at !== end) {
    const count = reader.take(ring, at, end);
    if (count < 0) return reader.lapped(ring, delivered);
    for (let w = 0; w < count * STRIDE; w += STRIDE) {
      onHit(ids[w], ids[w + 1], ids[w + 2], ids[w + 3], floats[w + 4], floats[w + 5], floats[w + 6], floats[w + 7], floats[w + 8]);
    }
    at = (at + count) | 0;
    delivered += count;
  }
  return reader.finish(at, delivered);
}

export {
  BOX2D_HIT_DEFAULT_CAPACITY,
  createContactHitRingSab,
  bindContactHitRing,
  openContactHitBatch,
  publishContactHit,
  closeContactHitBatch,
  drainContactHitRing,
  newestEvent as initialContactHitCursor,
};

// N-666: the scene ends, and its ring's views go with it.
onSceneReset(() => bindContactHitRing(null));
