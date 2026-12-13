// DX-GPUBULLETS: the table of the bullets' ends, in shared memory. The particle worker is its one writer: when a bullet
// ends (a hit, its lifespan, a despawn) it writes the slot's row (GPU_ENDS: the bullet's generation, then when it ended,
// ms after its birth) and lists the slot in a ring; the renderer sends the rows the ring lists (gpuParticleEnds.js), and
// the particle shaders stop the bullet's head there.
//
// Bytes: a header of 64 (WRITTEN, the slots ever listed, uint32 wrapping), the ring (RING_SLOTS uint32), the table (a
// power of two of slots, two words each).

import { GPU_ENDS } from './gpuParticleLayout.js';

export const BULLET_ENDS = Object.freeze({
  WRITTEN: 0,
  HEADER_BYTES: 64,
  RING_SLOTS: 4096,
});

/** Slots of the table for `maxBullets`: a power of two (the GPU keeps it in whole rows of a power of two). */
export function bulletEndSlots(maxBullets) {
  let slots = 1;
  while (slots < maxBullets) slots *= 2;
  return slots;
}

/** Bytes of the memory for `maxBullets`. */
export function bulletEndsBytes(maxBullets) {
  return BULLET_ENDS.HEADER_BYTES + BULLET_ENDS.RING_SLOTS * 4 + bulletEndSlots(maxBullets) * GPU_ENDS.WORDS * 4;
}

/** A new memory for `maxBullets`, every row of generation 0 (no bullet ended). */
export function createBulletEnds(maxBullets) {
  return new SharedArrayBuffer(bulletEndsBytes(maxBullets));
}

/**
 * The memory's views.
 * @param {SharedArrayBuffer} sab
 */
export function bindBulletEnds(sab) {
  const ringByte = BULLET_ENDS.HEADER_BYTES;
  const tableByte = ringByte + BULLET_ENDS.RING_SLOTS * 4;
  const tableWords = (sab.byteLength - tableByte) >> 2;
  return {
    header: new Int32Array(sab, 0, BULLET_ENDS.HEADER_BYTES >> 2),
    ring: new Uint32Array(sab, ringByte, BULLET_ENDS.RING_SLOTS),
    ringSlots: BULLET_ENDS.RING_SLOTS,
    table: new Uint32Array(sab, tableByte, tableWords),
    tableFloats: new Float32Array(sab, tableByte, tableWords),
    /** The writer's count of listed slots, published at the end of its frame (publishBulletEnds). */
    written: new Uint32Array(1),
  };
}

/**
 * Slot `slot`'s bullet of generation `generation` ended `endMs` after its birth (the writer's side; publishBulletEnds
 * makes it seen).
 */
export function writeBulletEnd(ends, slot, generation, endMs) {
  const at = slot * GPU_ENDS.WORDS;
  ends.tableFloats[at + GPU_ENDS.END_F] = endMs;
  Atomics.store(ends.table, at + GPU_ENDS.GENERATION, generation);
  const n = ends.written[0];
  ends.ring[n & (ends.ringSlots - 1)] = slot;
  ends.written[0] = n + 1;
}

/** The ends written so far, to the renderer. */
export function publishBulletEnds(ends) {
  Atomics.store(ends.header, BULLET_ENDS.WRITTEN, ends.written[0] | 0);
}
