/**
 * Entity message inbox (DX-MESSAGES MSG-2): a multi-producer, single-consumer ring of records of any length on a
 * SharedArrayBuffer, one per logic worker.
 *
 * The ring counts 8-byte units. A record is a header of two units, then its numbers as doubles, one unit each:
 *   Int32 [0] publish word: 0 while not written, the count of numbers + 1 once published, SKIP for a skip record
 *         [1] target   [2] the target's spawn generation   [3] kind (MESSAGE_KIND_*)
 *   Float64 numbers[0 .. count - 1]
 * A producer claims header + numbers with a compare-exchange on WRITE, writes the record and publishes it with one
 * atomic store of its publish word. A record never wraps: one that would cross the end claims the rest of the lap too
 * and leaves a skip record there (one word), then starts at unit 0.
 *
 * The consumer (the owning logic worker) reads in order. It copies each record's numbers into its own Float64Array for
 * that length (one per length used, made once), zeroes the record's units in the ring and moves READ past them before
 * it delivers, so a message sent from a delivery finds the room it frees, and the next lap's writers find clean units:
 * a stale header can never read as published (the publish word is never 0, and the consumer leaves only zeros behind).
 *
 * N-484: WRITE and READ are Int32 counts of units that wrap past 2^31 - 1. The capacity is a power of two, so the
 * position (count & (units - 1)) stays in order across the wrap, and every distance between two counts goes through | 0.
 * Nothing is allocated to push or to drain (after the first record of each length).
 */

export const MESSAGE_HDR_WRITE = 0;
export const MESSAGE_HDR_READ = 1;
/** The ring's capacity in 8-byte units (a power of two). */
export const MESSAGE_HDR_UNITS = 2;
export const MESSAGE_HDR_OVERFLOW = 3;
/** logic.messageInboxNumbers the inbox was made for (the full-inbox warning names it). */
export const MESSAGE_HDR_NUMBERS = 4;
/** Int32 header words before unit 0: 32 bytes, so the units stay 8-byte aligned. */
const HEADER_I32 = 8;
const UNIT0_F64 = HEADER_I32 >> 1;
/** A record's header: publish word, target, generation, kind. */
const RECORD_UNITS = 2;
/** The publish word of a skip record: the rest of the lap is empty. */
const SKIP = -1;

/** The most numbers one message carries (owner, 2026-12-06). */
export const MESSAGE_MAX_NUMBERS = 256;

/** A record's kind: what its numbers are. */
export const MESSAGE_KIND_NUMBERS = 0;
/** One number, delivered as the number. */
export const MESSAGE_KIND_NUMBER = 1;
/** DX-TWEENEND: an engine record, one of the target's tweens ended; its one number is the tween's slot. */
export const MESSAGE_KIND_TWEEN_END = 2;

/**
 * Units of an inbox that holds `numbers` numbers between two drains: the numbers, plus a header for each four of them
 * (four numbers a message, as the old inbox held), at least two records of MESSAGE_MAX_NUMBERS, rounded up to a power
 * of two.
 * @param {number} numbers
 */
export function messageInboxUnits(numbers) {
  const n = Math.max(0, numbers | 0);
  const want = Math.max(n + RECORD_UNITS * Math.ceil(n / 4), 2 * (RECORD_UNITS + MESSAGE_MAX_NUMBERS));
  let units = 1;
  while (units < want) units *= 2;
  return units;
}

/** @param {number} numbers - logic.messageInboxNumbers */
export function messageInboxBytes(numbers) {
  return HEADER_I32 * 4 + messageInboxUnits(numbers) * 8;
}

/** @param {number} numbers - logic.messageInboxNumbers: the numbers the inbox holds between two drains */
export function createMessageInbox(numbers) {
  const sab = new SharedArrayBuffer(messageInboxBytes(numbers));
  const i32 = new Int32Array(sab);
  i32[MESSAGE_HDR_UNITS] = messageInboxUnits(numbers);
  i32[MESSAGE_HDR_NUMBERS] = Math.max(0, numbers | 0);
  return sab;
}

/** The consumer's per-length arrays (drainMessages fills them as lengths come): one realm's, made once. */
export function createMessageViews() {
  return new Array(MESSAGE_MAX_NUMBERS + 1).fill(null);
}

/**
 * Push one record: `length` numbers from `src` (any array-like of numbers: a typed array, an array).
 * @returns {boolean} false when the inbox has no room (the caller counts the overflow)
 */
export function pushMessage(i32, f64, target, gen, kind, src, length) {
  const units = i32[MESSAGE_HDR_UNITS];
  const mask = units - 1;
  const need = RECORD_UNITS + length;
  for (;;) {
    const write = Atomics.load(i32, MESSAGE_HDR_WRITE);
    const read = Atomics.load(i32, MESSAGE_HDR_READ);
    const pos = write & mask;
    // A record that would cross the lap's end takes the rest of the lap too, and starts at unit 0.
    const skip = pos + need > units ? units - pos : 0;
    if (((write - read) | 0) + skip + need > units) return false;
    if (Atomics.compareExchange(i32, MESSAGE_HDR_WRITE, write, (write + skip + need) | 0) !== write) continue;
    let at = pos;
    if (skip !== 0) {
      Atomics.store(i32, HEADER_I32 + 2 * pos, SKIP);
      at = 0;
    }
    const h = HEADER_I32 + 2 * at;
    i32[h + 1] = target;
    i32[h + 2] = gen;
    i32[h + 3] = kind;
    const b = UNIT0_F64 + at + RECORD_UNITS;
    for (let k = 0; k < length; k++) f64[b + k] = src[k];
    Atomics.store(i32, h, length + 1);
    return true;
  }
}

/**
 * Deliver what was in the inbox when the drain began (a message sent while delivering waits for the next drain, so two
 * entities cannot ping-pong forever inside one frame), in order, up to the first record not yet published.
 * `deliver(target, gen, kind, numbers)` gets the record's numbers in `views[count]`, a Float64Array of their count that
 * the next record of that count overwrites.
 * @param {(Float64Array|null)[]} views - createMessageViews()
 * @param {(target: number, gen: number, kind: number, numbers: Float64Array) => void} deliver
 * @returns {number} records delivered
 */
export function drainMessages(i32, f64, views, deliver) {
  const units = i32[MESSAGE_HDR_UNITS];
  const mask = units - 1;
  const end = Atomics.load(i32, MESSAGE_HDR_WRITE);
  // Only this thread moves READ.
  let read = Atomics.load(i32, MESSAGE_HDR_READ);
  let n = 0;
  while (read !== end) {
    const at = read & mask;
    const h = HEADER_I32 + 2 * at;
    const word = Atomics.load(i32, h);
    if (word === 0) break; // claimed, not yet published
    if (word === SKIP) {
      i32[h] = 0;
      read = (read + units - at) | 0;
      Atomics.store(i32, MESSAGE_HDR_READ, read);
      continue;
    }
    const count = word - 1;
    const target = i32[h + 1];
    const gen = i32[h + 2];
    const kind = i32[h + 3];
    let view = views[count];
    if (view === null) {
      view = new Float64Array(count);
      views[count] = view;
    }
    const b = UNIT0_F64 + at;
    for (let k = 0; k < count; k++) view[k] = f64[b + RECORD_UNITS + k];
    // Clean units for the next lap's writers, then the room is theirs.
    const stop = b + RECORD_UNITS + count;
    for (let u = b; u < stop; u++) f64[u] = 0;
    read = (read + RECORD_UNITS + count) | 0;
    Atomics.store(i32, MESSAGE_HDR_READ, read);
    deliver(target, gen, kind, view);
    n++;
  }
  return n;
}
