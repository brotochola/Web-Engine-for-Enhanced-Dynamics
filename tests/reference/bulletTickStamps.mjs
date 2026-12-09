// The ray-stamp upkeep of the bullet tick's test variants (tests/bench/bulletTickKernel.mjs): bulletTickClient.js held it
// until only the tests read it. The shipped tick (bullet_tick_lean) keeps no ray stamps; a variant that does counts its
// rays in the column table's gGen slot and needs the stamps cleared before the count wraps.
import { BULLET_TICK_SLOTS } from '../../src/core/bulletTickClient.js';

const G_GEN = BULLET_TICK_SLOTS.indexOf('gGen');

/** A stamping test variant's ray numbers left before the stamps wrap; past it they are cleared, as Ray._beginRayGen clears its own. */
export function readyBulletStamps(b, rays) {
  const gen = b.table[G_GEN] >>> 0;
  if (gen + rays >= 0xFFFFFFFF) {
    b.stamp.fill(0);
    b.table[G_GEN] = 0;
  }
}
