// Joints that broke in a physics step, from physics to every logic worker (eventRing.js: how a ring works). A record,
// in words: the joint, its entity A, its entity B, their generations, and Joint.revision when it broke.

import { createEventRing, EventRingReader, EventRingWriter, newestEvent } from '../util/eventRing.js';
import { onSceneReset } from '../util/sceneReset.js';

const STRIDE = 6;
const LEAST_CAPACITY = 64;
const BOX2D_JOINT_BREAK_DEFAULT_CAPACITY = 1024;

const writer = new EventRingWriter(STRIDE);
const reader = new EventRingReader(STRIDE);

function createJointBreakRingSab(events = BOX2D_JOINT_BREAK_DEFAULT_CAPACITY) {
  return createEventRing(events, LEAST_CAPACITY, STRIDE);
}

function bindJointBreakRing(sab) {
  writer.bind(sab);
}

/** A step's broken joints begin: `most` of them or fewer, each a publishJointBreak, then closeJointBreakBatch. */
function openJointBreakBatch(most) {
  writer.open(most);
}

function publishJointBreak(jointIndex, entityA, entityB, genA, genB, revision) {
  const at = writer.nextRecord();
  const ring = writer.i32;
  ring[at] = jointIndex;
  ring[at + 1] = entityA;
  ring[at + 2] = entityB;
  ring[at + 3] = genA;
  ring[at + 4] = genB;
  ring[at + 5] = revision;
}

function closeJointBreakBatch() {
  writer.close();
}

/** Every break since `cursor`, in order: onBreak(joint, a, b, genA, genB, revision). Returns as drainContactRing. */
function drainJointBreakRing(ring, cursor, onBreak) {
  const end = newestEvent(ring);
  const own = reader.i32;
  let at = cursor | 0;
  let delivered = 0;
  while (at !== end) {
    const count = reader.take(ring, at, end);
    if (count < 0) return reader.lapped(ring, delivered);
    for (let w = 0; w < count * STRIDE; w += STRIDE) {
      onBreak(own[w], own[w + 1], own[w + 2], own[w + 3], own[w + 4], own[w + 5]);
    }
    at = (at + count) | 0;
    delivered += count;
  }
  return reader.finish(at, delivered);
}

export {
  BOX2D_JOINT_BREAK_DEFAULT_CAPACITY,
  createJointBreakRingSab,
  bindJointBreakRing,
  openJointBreakBatch,
  publishJointBreak,
  closeJointBreakBatch,
  drainJointBreakRing,
  newestEvent as initialJointBreakCursor,
};

// N-666: the scene ends, and its ring's views go with it.
onSceneReset(() => bindJointBreakRing(null));
