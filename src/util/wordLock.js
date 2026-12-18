/**
 * N-669: a lock in one Int32 word of a SharedArrayBuffer, for the short cross-thread sections (the decoration list and
 * grid, the joints' list, a mesh's spans, a layer's feed list, a sound channel's voice list). Three states: FREE (0), HELD
 * (1), CONTENDED (2: held, and a thread may sleep on the word). A free lock is taken with one compareExchange and let
 * go with one exchange, which notifies only when the word was CONTENDED, so an uncontended pair costs what the plain
 * spin lock cost. A thread that finds it held spins SPINS_BEFORE_SLEEP times with Atomics.pause, then marks it
 * CONTENDED and sleeps on the word until the holder lets go (the futex mutex of Drepper's "Futexes Are Tricky").
 *
 * Why: on a phone with more engine threads than cores, a holder the OS deschedules made every waiter burn its whole
 * time slice; a sleeping waiter gives the core back. The page's main thread cannot block (Atomics.wait throws there),
 * so it spins until the lock is free, as before. Whether this realm may block is decided once, when the module loads.
 *
 * The sleep has no timeout: every release of a CONTENDED word notifies, and Windows sleeps a timed wait of 1 ms or
 * more about 15 ms. Whatever writes the word must go through releaseWordLock (a plain store of 0 would leave sleepers).
 *
 * claimSeqWrite / releaseSeqWrite (below) do the same for a seqlock's writers: a bounded spin, then a sleep on the
 * generation word, which every release notifies.
 */
import { spinPause } from './spinPause.js';

const FREE = 0;
const HELD = 1;
const CONTENDED = 2;

/**
 * Spins (a load and an Atomics.pause each) before a waiter sleeps. Measured on the Ryzen 7 4800H (Node 24): a spin is
 * about 35 ns, so 2 048 are about 70 µs (about 100 µs where a pause is Intel's 140 cycles, about 10 µs on ARM, whose
 * pause is a `yield`). The decoration sections, timed in Node, hold the lock 0.2 to 1.5 µs for one spawn, despawn or
 * move, 20 to 120 µs for a chunk of 1 024 and about 0.2 ms to copy a list of 100 000, so an ordinary wait ends in the
 * spin, and only a long or stuck holder (descheduled, or copying a whole list) puts the waiters to sleep.
 */
const SPINS_BEFORE_SLEEP = 2048;

/** Whether this thread may block in Atomics.wait: a worker or Node, not a page's main thread. Decided once. */
const CAN_SLEEP = (() => {
  try {
    // A value the word does not hold: returns at once where blocking is allowed, throws where it is not.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 1, 0);
    return true;
  } catch {
    return false;
  }
})();

/** Take the lock in word `index` of `i32`. */
export function acquireWordLock(i32, index) {
  if (Atomics.compareExchange(i32, index, FREE, HELD) !== FREE) acquireContended(i32, index);
}

/** Let go of the lock in word `index` of `i32` (the caller holds it); wake one sleeper if any may sleep on it. */
export function releaseWordLock(i32, index) {
  if (Atomics.exchange(i32, index, FREE) === CONTENDED) Atomics.notify(i32, index, 1);
}

/** The lock was held: spin a while, then sleep on the word until a release finds it free for this thread. */
function acquireContended(i32, index) {
  for (let n = 0; n < SPINS_BEFORE_SLEEP; n++) {
    spinPause();
    if (Atomics.load(i32, index) === FREE && Atomics.compareExchange(i32, index, FREE, HELD) === FREE) return;
  }
  if (!CAN_SLEEP) {
    // The page's main thread: spin until it is free. A worker that took it while CONTENDED marks it again.
    for (;;) {
      spinPause();
      if (Atomics.load(i32, index) === FREE && Atomics.compareExchange(i32, index, FREE, HELD) === FREE) return;
    }
  }
  // Taken as CONTENDED: its release wakes the next sleeper (one extra notify when nobody sleeps, never a lost one).
  while (Atomics.exchange(i32, index, CONTENDED) !== FREE) Atomics.wait(i32, index, CONTENDED);
}

/**
 * A seqlock's writer claim, for a generation word several threads may write (the sim clock's, a texture's change
 * record): the word is even when no write is in progress and odd during one, and readers retry while it is odd or moved.
 * A writer claims it by moving it from even to odd with one compareExchange and gets the even value back; it lets go
 * with releaseSeqWrite. A writer that finds it odd spins SPINS_BEFORE_SLEEP times, then sleeps on the word while it
 * holds the odd value it saw. The word cannot carry a "sleeper" mark (readers read it as the generation), so every
 * release notifies: one Atomics.notify a write (about 70 ns in Node), on words written a few times a frame at most.
 * @param {Int32Array} i32
 * @param {number} index
 * @returns {number} the even generation the word held before this write
 */
export function claimSeqWrite(i32, index) {
  const gen = Atomics.load(i32, index);
  if ((gen & 1) === 0 && Atomics.compareExchange(i32, index, gen, (gen + 1) | 0) === gen) return gen;
  return claimSeqWriteContended(i32, index);
}

/** End the write claimSeqWrite began: the generation goes on to the next even value, and any sleeping writer wakes. */
export function releaseSeqWrite(i32, index) {
  Atomics.add(i32, index, 1);
  Atomics.notify(i32, index);
}

/** Another writer holds the generation: spin a while, then (where this realm may block) sleep until it lets go. */
function claimSeqWriteContended(i32, index) {
  for (let n = 0; ; n++) {
    const gen = Atomics.load(i32, index);
    if ((gen & 1) === 0) {
      if (Atomics.compareExchange(i32, index, gen, (gen + 1) | 0) === gen) return gen;
    } else if (n >= SPINS_BEFORE_SLEEP && CAN_SLEEP) {
      // Returns at once if the holder let go since the load; its release notifies otherwise.
      Atomics.wait(i32, index, gen);
    } else {
      spinPause();
    }
  }
}
