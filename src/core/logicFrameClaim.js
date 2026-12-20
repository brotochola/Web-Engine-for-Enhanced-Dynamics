/**
 * N-701, N-711: which logic worker poses the entity trees and captures a logic frame, with any number of logic workers
 * and no wait between them (E-661).
 *
 * Each logic worker flags itself busy for its frame's work: its bit of LINK_FRAME_CLAIM, set at the frame's start and
 * cleared at its end. The word's top byte counts the frames begun. The worker whose end leaves no bit set has seen every
 * frame begun end: no tick is half done, so it poses the trees and captures. Its capture holds only if the word is still
 * what its end left it at: no worker began a frame while it copied. A worker that skipped a vsync, ran late or threw in
 * its tick changes only which frames are captured: there is no count to fall out of step (the count of frames ended,
 * which named the last worker of a frame by its remainder, did after one skipped vsync, for good).
 *
 * The trees are posed by one worker at a time: LINK_COMPOSE_SEQ is odd while one poses them, and counts the poses in
 * twos. If every worker ends with another busy for COMPOSE_LATE of its frames, it poses the trees anyway, uncaptured.
 *
 * Imports only the link region's layout: every logic worker and the tests load it as it is.
 */
import { LINK_COMPOSE_SEQ, LINK_FRAME_CLAIM } from '../components/transformLayout.js';

/** The busy bits: one per logic worker (a worker past the 24th shares a bit with one 24 before it). */
const BUSY = 0xffffff;
/** The top byte's unit: frames begun. */
const BEGUN = 1 << 24;
/** A worker's frames with no pose of the trees, by anyone, after which it poses them itself. */
export const COMPOSE_LATE = 3;

/** The busy bit of logic worker `index`. */
export function claimBitOf(index) {
  return 1 << (index % 24);
}

/** At the start of a logic frame, before its first write: this worker is busy, and one more frame has begun. */
export function beginLogicFrame(words, bit) {
  for (;;) {
    const v = Atomics.load(words, LINK_FRAME_CLAIM);
    const next = ((v + BEGUN) & ~BUSY) | (v & BUSY) | bit;
    if (Atomics.compareExchange(words, LINK_FRAME_CLAIM, v, next) === v) return;
  }
}

/**
 * At the end of a logic frame's ticks: this worker is idle. The word it left when no worker is busy (the frame is
 * this worker's to pose and capture; its low 24 bits are 0, so never -1), else -1.
 */
export function endLogicFrame(words, bit) {
  for (;;) {
    const v = Atomics.load(words, LINK_FRAME_CLAIM);
    const next = v & ~bit;
    if (Atomics.compareExchange(words, LINK_FRAME_CLAIM, v, next) === v) return (next & BUSY) === 0 ? next : -1;
  }
}

/** Whether no worker began a frame since endLogicFrame returned `claimed`: a capture made meanwhile is whole. */
export function frameStillClaimed(words, claimed) {
  return Atomics.load(words, LINK_FRAME_CLAIM) === claimed;
}

/** This worker poses the trees, if no other is: the count it took (pass it to endCompose), else -1. */
export function beginCompose(words) {
  const c = Atomics.load(words, LINK_COMPOSE_SEQ);
  if ((c & 1) !== 0) return -1;
  return Atomics.compareExchange(words, LINK_COMPOSE_SEQ, c, (c + 1) | 0) === c ? c : -1;
}

/** The trees are posed: the next pose may begin. */
export function endCompose(words, c) {
  Atomics.store(words, LINK_COMPOSE_SEQ, (c + 2) | 0);
}
