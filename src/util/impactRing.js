// Bullet hits, from the misc worker's tick to every logic worker, which runs onGotShot (eventRing.js: how a ring works). A
// frame's impacts are one batch. A record, in floats: the entity, the damage, where (x, y), the owner, then the shooter's
// type in 8 bits and the low 16 of the entity's life above them: 24 bits, all that a float32 holds exactly.
//
// N-129: each logic worker reads from where it stopped, so one that misses a frame of bullets loses none of its impacts.
// The ring holds RING_FRAMES frames of the most that a frame keeps. A hit is damage, so a worker further behind loses the
// oldest alone: it goes on from the first impact that the misc worker cannot be writing over.
//
// The life (Transform.life, moved by a despawn) is the one the entity had when it was hit: a logic worker skips an impact
// on one that died since, whose slot may have another entity by then. The shooter's own life travels the same way from
// the shot to the tick's impact: a shooter that died since is told as none (-1), its type kept.

import { entityIdNone } from './entityIdWidth.js';
import { createEventRing, EventRingReader, EventRingWriter, newestEvent, oldestEvent } from './eventRing.js';
import { onSceneReset } from './sceneReset.js';

export const IMPACT_FLOATS = 6;
const RING_FRAMES = 8;
const LEAST_CAPACITY = 256;

/** The most impacts a frame keeps when the scene does not say: one for every POOL_FRAMES bullets, between these two. */
const POOL_FRAMES = 4;
const DEFAULT_LEAST = 64;
const DEFAULT_MOST = 4096;

const writer = new EventRingWriter(IMPACT_FLOATS);
const reader = new EventRingReader(IMPACT_FLOATS, tellImpacts);
const drained = { nextCursor: 0, lost: 0 };

/**
 * bullet.maxImpactsPerFrame of a scene's config.bullet: its own number, or (null) a quarter of its bullets, from 64 to
 * 4 096. A bullet that hits past it waits for a later frame (wasm/bulletTick.c), so a whole pool that lands at once has
 * landed in four (up to 16 384 bullets). The scene writes it back into its config: every worker reads one number.
 */
export function maxImpactsPerFrameOf({ maxBullets, maxImpactsPerFrame }) {
  return maxImpactsPerFrame ?? Math.min(DEFAULT_MOST, Math.max(DEFAULT_LEAST, Math.ceil(maxBullets / POOL_FRAMES)));
}

/** @returns {SharedArrayBuffer} a ring for frames of up to `maxImpactsPerFrame` impacts */
export function createImpactRing(maxImpactsPerFrame) {
  return createEventRing(maxImpactsPerFrame * RING_FRAMES, LEAST_CAPACITY, IMPACT_FLOATS);
}

/** The misc worker's side: the ring that publishImpacts writes (null lets it go). */
export function bindImpactRing(sab) {
  writer.bind(sab);
}

/**
 * A frame's impacts: `n` of `src` (IMPACT_FLOATS floats each, from index 0; the last the shooter's type with its life at
 * the shot above it), each told with its entity's life of `lives` (Transform.life).
 */
export function publishImpacts(src, n, lives) {
  if (!(n > 0)) return;
  writer.open(n);
  writeImpacts(src, n, lives);
  writer.close();
}

/** The loop over them and nothing else: V8 would keep leaving that loop's code at whatever followed it (E-668). */
function writeImpacts(src, n, lives) {
  const to = writer.f32;
  for (let s = 0; s < n * IMPACT_FLOATS; s += IMPACT_FLOATS) {
    const at = writer.nextRecord();
    to[at] = src[s];
    to[at + 1] = src[s + 1];
    to[at + 2] = src[s + 2];
    to[at + 3] = src[s + 3];
    // A bullet of no entity's (ownerId -1): its unsigned column holds "none", which onGotShot must not hear as an id;
    // nor the id of a shooter that died, whose slot may be another entity's.
    const owner = src[s + 4];
    const typeAndLife = src[s + 5] | 0;
    to[at + 4] = owner >= entityIdNone || (lives[owner] & 0xffff) !== typeAndLife >>> 8 ? -1 : owner;
    to[at + 5] = (typeAndLife & 0xff) + (lives[src[s] | 0] & 0xffff) * 256;
  }
}

/** A new reader's cursor: the newest impact, not the ones already there. */
export { newestEvent as newestImpact };

/** A block goes whole to onImpacts: a call for each impact would box its floats (damage, x, y). */
function tellImpacts(words, onImpacts) {
  onImpacts(reader.f32, words);
}

/**
 * A logic worker's side: every impact since `cursor`, in order and each once, a block at a time to onImpacts(impacts,
 * words): records of IMPACT_FLOATS floats, `words` floats in all, in this thread's own copy, good until it returns.
 * Returns { nextCursor, lost }, the same object every time: `lost`, the oldest impacts, were written over before this
 * worker came to them, or could have been.
 *
 * @param {Int32Array} ring over all of createImpactRing's buffer
 */
export function drainImpacts(ring, cursor, onImpacts) {
  let at = cursor | 0;
  let lost = 0;
  // Lapped, it goes on once: a worker slower than the misc worker would never come out.
  for (let turn = 0; turn < 2; turn++) {
    const { nextCursor, count, overrun } = reader.drain(ring, at, onImpacts);
    if (!overrun) {
      at = nextCursor;
      break;
    }
    const oldest = oldestEvent(ring, RING_FRAMES);
    lost += (oldest - at - count) | 0;
    at = oldest;
  }
  drained.nextCursor = at;
  drained.lost = lost;
  return drained;
}

// The scene ends, and its ring's views go with it.
onSceneReset(() => bindImpactRing(null));
