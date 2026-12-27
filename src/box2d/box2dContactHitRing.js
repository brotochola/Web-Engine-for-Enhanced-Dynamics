// Hits above the scene's threshold in a physics step (Collider.enableHitEvents), from physics to every logic worker
// (eventRing.js: how a ring works). A record, in words: entity A, entity B, their generations, then as floats the
// point, the normal and the approach speed.

import { createEventRing, EventRingReader, EventRingWriter, newestEvent } from '../util/eventRing.js';
import { onSceneReset } from '../util/sceneReset.js';

const STRIDE = 9;
const LEAST_CAPACITY = 256;
const BOX2D_HIT_DEFAULT_CAPACITY = 8192;

const writer = new EventRingWriter(STRIDE);
const reader = new EventRingReader(STRIDE, tellHits);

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

function tellHits(words, onHit) {
  const ids = reader.i32;
  const floats = reader.f32;
  for (let w = 0; w < words; w += STRIDE) {
    onHit(ids[w], ids[w + 1], ids[w + 2], ids[w + 3], floats[w + 4], floats[w + 5], floats[w + 6], floats[w + 7], floats[w + 8]);
  }
}

/** onHit(a, b, genA, genB, px, py, nx, ny, speed) for every hit since `cursor`. */
function drainContactHitRing(ring, cursor, onHit) {
  return reader.drain(ring, cursor, onHit);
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
