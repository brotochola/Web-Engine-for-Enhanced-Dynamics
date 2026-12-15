/**
 * LW-3 (LIGHTING_WORKER_PLAN.md, "The light slots"): which of the two light slots the writer fills and which one the
 * reader takes, through one int32 state word in shared memory.
 *
 * The word: bit 0 the newest complete slot; bit 1 slot 0 held by the reader, bit 2 slot 1 held; bits 3 and up the number
 * of the last publish (0: nothing published yet; it wraps past 0 to 1, and a reader only compares it for change).
 *
 * - The writer fills the slot that is not the newest (lightSlotToWrite), then makes it the newest (lightSlotPublish). A
 *   slot the reader still holds is not written: lightSlotToWrite gives -1 and the writer packs nothing that step (it
 *   counts it). Only the writer's publish changes the newest slot, so while the writer fills a slot no reader can take it.
 * - The reader takes the newest slot (lightSlotAcquire), reads it, and gives it back (lightSlotRelease) before it takes
 *   one again. The take is a compare-exchange: a publish between the reader's load and its mark makes it take the new
 *   newest instead.
 *
 * One writer and one reader. The plan's margin makes them meet only when the reader runs a whole period late.
 */

/** The newest complete slot's bit. */
export const LIGHT_SLOT_NEWEST = 1;
/** Slot 0's held bit; slot 1's is the next one up (LIGHT_SLOT_HELD_0 << slot). */
export const LIGHT_SLOT_HELD_0 = 2;
/** Where the publish number starts. */
export const LIGHT_SLOT_SERIAL_SHIFT = 3;
const SERIAL_ONE = 1 << LIGHT_SLOT_SERIAL_SHIFT;

/** The slot a taken state word names (lightSlotAcquire's result). */
export function lightSlotOf(taken) {
  return taken & LIGHT_SLOT_NEWEST;
}

/** The publish number a state word holds: 0 before the first publish. */
export function lightSlotSerial(state) {
  return state >>> LIGHT_SLOT_SERIAL_SHIFT;
}

/** The writer's slot for its next pack (the one that is not the newest), or -1 while the reader holds it. */
export function lightSlotToWrite(state, at) {
  const s = Atomics.load(state, at);
  const slot = (s & LIGHT_SLOT_NEWEST) ^ 1;
  return (s & (LIGHT_SLOT_HELD_0 << slot)) !== 0 ? -1 : slot;
}

/** Makes `slot` (filled since lightSlotToWrite named it) the newest; returns the word it stored. */
export function lightSlotPublish(state, at, slot) {
  for (;;) {
    const s = Atomics.load(state, at);
    const next = lightSlotPublished(s, slot);
    if (Atomics.compareExchange(state, at, s, next) === s) return next;
  }
}

/** The word after publishing `slot` over `s`: the number one up (past 0 on a wrap), the held bits kept. */
export function lightSlotPublished(s, slot) {
  let next = (s + SERIAL_ONE) | 0;
  if ((next >>> LIGHT_SLOT_SERIAL_SHIFT) === 0) next = (next + SERIAL_ONE) | 0;
  return (next & ~LIGHT_SLOT_NEWEST) | (slot & LIGHT_SLOT_NEWEST);
}

/**
 * The reader takes the newest slot and holds it. Returns the word as taken (lightSlotOf: the slot, lightSlotSerial: its
 * publish), or 0 when nothing was published yet. The reader holds one slot at a time: it gives the last one back first.
 */
export function lightSlotAcquire(state, at) {
  for (;;) {
    const s = Atomics.load(state, at);
    const taken = lightSlotTryAcquire(state, at, s);
    if (taken !== -1) return taken;
  }
}

/**
 * One try of lightSlotAcquire from the word `seen` the reader loaded: the word as taken, 0 if nothing was published, -1
 * if the word changed since `seen` (a publish came in between: load again).
 */
export function lightSlotTryAcquire(state, at, seen) {
  if ((seen >>> LIGHT_SLOT_SERIAL_SHIFT) === 0) return 0;
  const next = seen | (LIGHT_SLOT_HELD_0 << (seen & LIGHT_SLOT_NEWEST));
  return Atomics.compareExchange(state, at, seen, next) === seen ? next : -1;
}

/** The reader gives back the slot it took. */
export function lightSlotRelease(state, at, slot) {
  Atomics.and(state, at, ~(LIGHT_SLOT_HELD_0 << (slot & LIGHT_SLOT_NEWEST)));
}
