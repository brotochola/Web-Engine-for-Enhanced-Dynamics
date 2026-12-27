// impactRing.js — bullet impacts from the misc worker to the logic workers (N-129).
//
// The misc worker ticks the bullets on its loop and each logic worker runs onGotShot on its own. They used to share
// one batch: the tick wrote the frame's impacts over the last ones and moved a sequence number, and a logic worker took
// the batch whose number it had not seen. A logic worker that missed a particle frame lost that frame's impacts, and one
// reading while the next batch was written could read a mix of the two.
//
// Now a ring of impact records, IMPACT_FLOATS floats each (entity, damage, x, y, owner, then the shooter's type in 8 bits
// and the low 16 of the entity's life above them: 24 bits, all that a float32 holds exactly), after a header
// whose word 0 counts the impacts ever published (an int32 that wraps). The misc worker (its one writer) writes a
// frame's impacts after the last ones and then publishes the count; each logic worker reads from where it stopped up to
// the published count. The ring holds RING_FRAMES frames of the most impacts a frame keeps, so a logic worker up to that
// many particle frames behind loses nothing; one further behind loses the oldest, and says so.
//
// The life (Transform.life, moved by a despawn) is the one the entity had when it was hit: a logic worker skips an impact
// on one that died since, whose slot may have another entity by then. The shooter's own life travels the same way from
// the shot to the tick's impact: a shooter that died since is told as none (-1), its type kept.

import { entityIdNone } from './entityIdWidth.js';

export const IMPACT_FLOATS = 6;
const HEADER_BYTES = 64;
const RING_FRAMES = 8;
const MIN_SLOTS = 256;

/** The most impacts a frame keeps when the scene does not say: one for every POOL_FRAMES bullets, between these two. */
const POOL_FRAMES = 4;
const DEFAULT_LEAST = 64;
const DEFAULT_MOST = 4096;

/**
 * bullet.maxImpactsPerFrame of a scene's config.bullet: its own number, or (null) a quarter of its bullets, from 64 to
 * 4 096. A bullet that hits past it waits for a later frame (wasm/bulletTick.c), so a whole pool that lands at once has
 * landed in four (up to 16 384 bullets). The scene writes it back into its config: every worker reads one number.
 */
export function maxImpactsPerFrameOf({ maxBullets, maxImpactsPerFrame }) {
  return maxImpactsPerFrame ?? Math.min(DEFAULT_MOST, Math.max(DEFAULT_LEAST, Math.ceil(maxBullets / POOL_FRAMES)));
}

/** The ring's records for up to `maxImpactsPerFrame` impacts a frame: RING_FRAMES frames, a power of two. */
function impactRingSlots(maxImpactsPerFrame) {
  const want = Math.max(1, maxImpactsPerFrame | 0) * RING_FRAMES;
  let slots = MIN_SLOTS;
  while (slots < want) slots *= 2;
  return slots;
}

/** Bytes of an impact ring for up to `maxImpactsPerFrame` impacts a frame. */
export function impactRingBytes(maxImpactsPerFrame) {
  return HEADER_BYTES + impactRingSlots(maxImpactsPerFrame) * IMPACT_FLOATS * 4;
}

/** Views of an impact ring: `header` (word 0, the impacts published), its records `data`, `slots` and `mask`. */
export function bindImpactRing(buffer, maxImpactsPerFrame) {
  const slots = impactRingSlots(maxImpactsPerFrame);
  return {
    header: new Int32Array(buffer, 0, 2),
    data: new Float32Array(buffer, HEADER_BYTES, slots * IMPACT_FLOATS),
    slots,
    mask: slots - 1,
  };
}

/**
 * The writer: `n` impacts of `src` (IMPACT_FLOATS floats each, from index 0; the last the shooter's type with its life
 * at the shot above it) after the ring's last, each with its entity's life of `lives` (Transform.life), then published.
 * More than the ring holds keeps the last of them.
 */
export function publishImpacts(ring, src, n, lives) {
  if (!(n > 0)) return;
  const d = ring.data;
  const mask = ring.mask;
  const at = Atomics.load(ring.header, 0);
  for (let j = 0; j < n; j++) {
    const o = ((at + j) & mask) * IMPACT_FLOATS;
    const s = j * IMPACT_FLOATS;
    d[o] = src[s];
    d[o + 1] = src[s + 1];
    d[o + 2] = src[s + 2];
    d[o + 3] = src[s + 3];
    // A bullet of no entity's (ownerId -1): its unsigned column holds "none", which onGotShot must not hear as an id;
    // nor the id of a shooter that died, whose slot may be another entity's.
    const owner = src[s + 4];
    const typeAndLife = src[s + 5] | 0;
    d[o + 4] = owner >= entityIdNone || (lives[owner] & 0xffff) !== typeAndLife >>> 8 ? -1 : owner;
    d[o + 5] = (typeAndLife & 0xff) + (lives[src[s] | 0] & 0xffff) * 256;
  }
  Atomics.store(ring.header, 0, (at + n) | 0);
}
