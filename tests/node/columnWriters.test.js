// N-744: a spawn in the slot of a body physics may still have waits for the exports that run now (columnWriters.js):
// each of Box2D's threads has a word, odd while it writes bodies into the shared columns, that moves on every few
// bodies. Here the words are held by hand, one of them by another thread; the exports' side of it runs on real threads
// in tests/bench/ci/raceStress.mjs (slotReuse).
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { bindColumnWriters, waitForColumnWriters } from '../../src/box2d/columnWriters.js';
import { bindBodySyncBuffers, bumpBodyGeneration, waitForLastBody } from '../../src/box2d/box2dBodySync.js';
import { LINK_LIVES_ENDED, LINK_WORDS } from '../../src/components/transformLayout.js';

const STRIDE = 16;
/** The words of three threads, at the values given. */
function writersAt(...values) {
  const words = new Int32Array(new SharedArrayBuffer(3 * STRIDE * 4));
  values.forEach((v, k) => (words[k * STRIDE] = v));
  bindColumnWriters(words.buffer, { byteOffset: 0, count: 3, stride: STRIDE });
  return words;
}
/** Transform.links once so many lives have ended. */
function ended(lives) {
  const links = new Int32Array(LINK_WORDS);
  links[LINK_LIVES_ENDED] = lives;
  return links;
}
/** How long fn took, in ms. */
function msOf(fn) {
  const from = performance.now();
  fn();
  return performance.now() - from;
}

test('no thread writes: the spawn goes on at once', () => {
  writersAt(4, 0, 1002);
  try {
    assert.ok(msOf(() => waitForColumnWriters(ended(1))) < 20);
  } finally {
    bindColumnWriters(null);
  }
  assert.ok(msOf(() => waitForColumnWriters(ended(1))) < 20, 'without physics there is nobody to wait for');
});

test('a thread in the middle of its bodies is waited for until its word moves, even or odd', async () => {
  const words = writersAt(4, 7, 2);
  // It moves its word on by 2, to its next few bodies, 40 ms after it is told to.
  const thread = new Worker(`
    const { parentPort, workerData } = require('node:worker_threads');
    const words = new Int32Array(workerData);
    parentPort.on('message', () => {
      const until = performance.now() + 40;
      while (performance.now() < until);
      Atomics.add(words, ${STRIDE}, 2);
    });
    parentPort.postMessage('up');
  `, { eval: true, workerData: words.buffer });
  try {
    await once(thread, 'message');
    thread.postMessage('move');
    waitForColumnWriters(ended(1));
    assert.equal(Atomics.load(words, STRIDE), 9, 'it had moved by the time the spawn went on');
  } finally {
    bindColumnWriters(null);
    await thread.terminate();
  }
});

test('a thread that died in the middle is given up after a tenth of a second, once', () => {
  const words = writersAt(4, 7, 2);
  try {
    const first = msOf(() => waitForColumnWriters(ended(1)));
    assert.ok(first >= 99 && first < 1000, `${first} ms`);
    assert.ok(msOf(() => waitForColumnWriters(ended(2))) < 20, 'its word is known now');
    words[STRIDE] = 9;
    assert.ok(msOf(() => waitForColumnWriters(ended(3))) >= 99, 'another word is waited for again');
  } finally {
    bindColumnWriters(null);
  }
});

test('a spawn waits only while physics may still have the last body of its slot', () => {
  const { dirtyFlags } = bindBodySyncBuffers({
    bodyDirtyFlags: new SharedArrayBuffer(8),
    bodyDirtyWords: new SharedArrayBuffer(4),
    bodyGeneration: new SharedArrayBuffer(8),
  });
  const words = writersAt(4, 7, 2);
  try {
    assert.ok(msOf(() => waitForLastBody(1, ended(5))) < 20, 'no despawn waits for physics');
    bumpBodyGeneration(1); // one, not read by physics yet
    assert.ok(msOf(() => waitForLastBody(1, ended(5))) >= 99);
    words[STRIDE] = 9;
    Atomics.store(dirtyFlags, 1, 0); // physics took it, and the body away
    assert.ok(msOf(() => waitForLastBody(1, ended(6))) < 20, 'no step can be writing it');
  } finally {
    bindColumnWriters(null);
    bindBodySyncBuffers(null);
  }
});

test('one wait does for every life that had ended by then: a tick that despawns many and spawns as many waits once', () => {
  bindBodySyncBuffers({
    bodyDirtyFlags: new SharedArrayBuffer(8),
    bodyDirtyWords: new SharedArrayBuffer(4),
    bodyGeneration: new SharedArrayBuffer(8),
  });
  const words = writersAt(4, 7, 2);
  try {
    bumpBodyGeneration(0);
    bumpBodyGeneration(1);
    assert.ok(msOf(() => waitForLastBody(1, ended(2))) >= 99, 'two lives ended, and the first of the two slots is taken');
    words[STRIDE] = 9; // the exports go on, with bodies of other slots
    assert.ok(msOf(() => waitForLastBody(0, ended(2))) < 20, 'the other slot');
    assert.ok(msOf(() => waitForLastBody(0, ended(3))) >= 99, 'a third life ended since');
    words[STRIDE] = 11;
    writersAt(4, 7, 2);
    assert.ok(msOf(() => waitForLastBody(0, ended(3))) >= 99, "another scene's threads, and its own count of lives");
  } finally {
    bindColumnWriters(null);
    bindBodySyncBuffers(null);
  }
});
