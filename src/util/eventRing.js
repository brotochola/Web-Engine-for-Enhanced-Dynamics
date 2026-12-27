// A ring of events for the logic workers, one for each kind: physics' contacts, hits and broken joints, and the misc
// worker's bullet impacts. One writer, any number of readers, each with its own cursor, and nobody waits for anybody: the
// writer goes round and writes over what the readers left, and a reader more than a lap behind loses those events, is told
// (an overrun) and goes on from the newest, or from the oldest that is still whole (oldestEvent).
//
// N-732: a reader can be copying a record while the writer comes round to it, and would get one event made of two. So a
// step's events are one batch: the writer says how far it may write (RESERVED), writes the records with plain stores,
// then says they are whole (COMMITTED). A reader copies a block of whole records into its own memory and reads RESERVED
// after it: more than a lap past the block's first record, and the block is not delivered. A fence a batch and a fence a
// block (memoryFence.js), nothing an event.
//
// N-484: the counts and the cursors are Int32 and wrap past 2^31 - 1 (about 140 hours at Predator's 4 200 events a
// second). The capacity is a power of two, so the slot (count & (capacity - 1)) stays in order across the wrap, and every
// comparison of two counts goes through | 0.

import { memoryFence } from './memoryFence.js';

/** The words before the records: records written whole, capacity, times a reader was lapped, records the writer may be on. */
const COMMITTED = 0;
const CAPACITY = 1;
const OVERRUNS = 2;
const RESERVED = 3;
const HEADER = 4;

/** Records a reader copies, checks and delivers at a time. */
const BLOCK = 64;

const NO_I32 = new Int32Array(0);
const NO_F32 = new Float32Array(0);

/**
 * A ring for `events` records of `stride` words: the power of two that holds them, `least` or more.
 * @returns {SharedArrayBuffer}
 */
export function createEventRing(events, least, stride) {
  let capacity = least;
  while (capacity < events) capacity *= 2;
  const sab = new SharedArrayBuffer((HEADER + capacity * stride) * 4);
  new Int32Array(sab)[CAPACITY] = capacity;
  return sab;
}

/** A new reader's cursor: the newest event, not the ones already there. */
export function newestEvent(ring) {
  return ring ? Atomics.load(ring, COMMITTED) : 0;
}

/**
 * The cursor of a reader that was lapped and wants all that is left: the oldest record that the writer cannot be on, with
 * room for one batch more, so the next one does not lap the reader at once. `batches`: how many of the writer's largest
 * the ring holds.
 */
export function oldestEvent(ring, batches) {
  const capacity = ring[CAPACITY];
  return (Atomics.load(ring, RESERVED) - capacity + ((capacity / batches) | 0)) | 0;
}

/** How many times a reader of this ring was lapped and lost events. */
export function eventRingOverruns(ring) {
  return ring ? Atomics.load(ring, OVERRUNS) : 0;
}

/** The writer's side: open(most), a nextRecord() for each event to write at (or putRecords), close(). */
export class EventRingWriter {
  /** @param {number} stride words a record */
  constructor(stride) {
    this.stride = stride;
    this.i32 = NO_I32;
    this.f32 = NO_F32;
    this.mask = 0;
    this.next = 0;
  }

  /** @param {SharedArrayBuffer | null} sab createEventRing's; null lets the ring go */
  bind(sab) {
    this.i32 = sab ? new Int32Array(sab) : NO_I32;
    this.f32 = sab ? new Float32Array(sab) : NO_F32;
    this.mask = sab ? this.i32[CAPACITY] - 1 : 0;
  }

  /** A batch of `most` records or fewer begins: from here their slots change under the readers. */
  open(most) {
    this.next = Atomics.load(this.i32, COMMITTED);
    Atomics.store(this.i32, RESERVED, (this.next + most) | 0);
    memoryFence();
  }

  /** The word the batch's next record starts at. */
  nextRecord() {
    const count = this.next;
    this.next = (count + 1) | 0;
    return HEADER + (count & this.mask) * this.stride;
  }

  /** The batch's next `count` records, copied whole from the start of `records` (a Float32Array of the same words). */
  putRecords(records, count) {
    const first = this.next & this.mask;
    const words = count * this.stride;
    const toEnd = Math.min(words, (this.mask + 1 - first) * this.stride);
    this.f32.set(records.subarray(0, toEnd), HEADER + first * this.stride);
    if (toEnd < words) this.f32.set(records.subarray(toEnd, words), HEADER);
    this.next = (this.next + count) | 0;
  }

  /** The batch's records are whole. */
  close() {
    Atomics.store(this.i32, COMMITTED, this.next);
    Atomics.store(this.i32, RESERVED, this.next);
  }
}

/** A logic worker's side: drain() copies the records into this thread's own `i32` / `f32`, a block at a time, and tells them. */
export class EventRingReader {
  /**
   * @param {number} stride words a record
   * @param {(words: number, onEvent: Function) => void} tell the block's records, its first `words` words, each to onEvent.
   *   The loop over them and nothing else: V8 would keep leaving that loop's code at whatever followed it (E-668).
   */
  constructor(stride, tell) {
    this.stride = stride;
    this.tell = tell;
    this.i32 = new Int32Array(BLOCK * stride);
    this.f32 = new Float32Array(this.i32.buffer);
    this.result = { nextCursor: 0, count: 0, overrun: false };
  }

  /**
   * Every record since `cursor`, in order, to onEvent. Returns { nextCursor, count, overrun }, the same object every time;
   * an overrun is events lost: counted in the ring, and the cursor is at the newest.
   */
  drain(ring, cursor, onEvent) {
    const end = newestEvent(ring);
    let at = cursor | 0;
    let delivered = 0;
    while (at !== end) {
      const count = this._take(ring, at, end);
      if (count < 0) return this._lapped(ring, delivered);
      this.tell(count * this.stride, onEvent);
      at = (at + count) | 0;
      delivered += count;
    }
    return this._ended(at, delivered, false);
  }

  /**
   * Copies the whole records from `cursor` up to `end` (newestEvent's), a block of them at most. Returns how many, or -1
   * when the writer is a lap ahead of the first: they may be another batch's by now.
   */
  _take(ring, cursor, end) {
    const stride = this.stride;
    const own = this.i32;
    const capacity = ring[CAPACITY];
    const left = (end - cursor) | 0;
    const count = left < BLOCK ? left : BLOCK;
    if (left > capacity) return -1;
    // Two runs of words at most: up to the ring's end, and on from its start.
    const first = cursor & (capacity - 1);
    const words = count * stride;
    const toEnd = (capacity - first) * stride;
    const split = toEnd < words ? toEnd : words;
    let shift = HEADER + first * stride;
    for (let w = 0; w < split; w++) own[w] = ring[shift + w];
    shift = HEADER - split;
    for (let w = split; w < words; w++) own[w] = ring[shift + w];
    memoryFence();
    return ((Atomics.load(ring, RESERVED) - cursor) | 0) > capacity ? -1 : count;
  }

  _lapped(ring, count) {
    Atomics.add(ring, OVERRUNS, 1);
    return this._ended(newestEvent(ring), count, true);
  }

  _ended(cursor, count, overrun) {
    this.result.nextCursor = cursor;
    this.result.count = count;
    this.result.overrun = overrun;
    return this.result;
  }
}
