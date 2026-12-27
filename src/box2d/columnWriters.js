// N-744: Box2D's threads write each body's pose and velocity over Transform's and RigidBody's columns as a step ends
// (the fork's state_export.c), beside logic, which gives the slot of an entity that died to another at once, before
// physics has taken the dead one's body away. An export looks at the slot's life first, so it leaves the new entity's
// columns alone; but the look and the writes after it are two moments, and a despawn and a spawn can come between them.
// So each of those threads has a word, odd while it writes, that moves on every few bodies: a spawn in the slot of a body
// physics may still have waits for each odd one to move once. After that no export that saw the old life is writing.

import { LINK_LIVES_ENDED } from '../components/transformLayout.js';
import { onSceneReset } from '../util/sceneReset.js';

const NO_WORDS = new Int32Array(0);
/** A line of Int32 for each of Box2D's threads, its word first. Empty without physics. */
let words = NO_WORDS;
/** Ints from one thread's word to the next. */
let stride = 1;
/** The value a word was given up at (WAIT_MS): a physics worker that died in the middle of a step is waited for once. */
let givenUp = NO_WORDS;
/** The lives that had ended when this thread last waited (LINK_LIVES_ENDED). */
let waitedAt = -1;

/** Looks at a word before the thread sleeps: about 20 us, a few times what a thread takes to move it on. */
const SPINS = 4096;
/** How long a word is waited for, in ms: longer than any time Windows leaves a thread without a core. */
const WAIT_MS = 100;

/** @param {SharedArrayBuffer} sab @param {{byteOffset: number, count: number, stride: number}} [at] */
export function bindColumnWriters(sab, at) {
  words = at ? new Int32Array(sab, at.byteOffset, at.count * at.stride) : NO_WORDS;
  stride = at ? at.stride : 1;
  givenUp = at ? new Int32Array(at.count) : NO_WORDS;
  waitedAt = -1;
}

onSceneReset(() => bindColumnWriters(null, undefined));

/**
 * Whether this thread has waited since a life last ended, on any thread: one wait does for every life over by then. Asked
 * once the slot is taken from its pool: the end of its last life is counted by then.
 * @param {Int32Array} links Transform.links
 */
export function hasWaitedSinceLastEnd(links) {
  return links[LINK_LIVES_ENDED] === waitedAt;
}

/**
 * Until every export running now is done with the body it is at.
 * @param {Int32Array} links Transform.links
 */
export function waitForColumnWriters(links) {
  // The count first, and atomic: no word is looked at before it, so the lives it counts were over, for the exports too,
  // when the words are (an ARM CPU may turn two plain reads round, and count one that ended after them). The words are
  // plain: a call of Atomics costs 7 ns, a load's too.
  const livesEnded = Atomics.load(links, LINK_LIVES_ENDED);
  for (let at = 0, k = 0; at < words.length; at += stride, k++) {
    const seen = words[at];
    if ((seen & 1) !== 0 && seen !== givenUp[k]) waitForWriter(at, seen, k);
  }
  waitedAt = livesEnded;
}

function waitForWriter(at, seen, k) {
  for (let spin = 0; spin < SPINS; spin++) if (Atomics.load(words, at) !== seen) return;
  // Its thread lost its core in the middle: it needs one more than this one does.
  const end = performance.now() + WAIT_MS;
  while (performance.now() < end) if (Atomics.wait(words, at, seen, 1) === 'not-equal') return;
  givenUp[k] = seen;
}
