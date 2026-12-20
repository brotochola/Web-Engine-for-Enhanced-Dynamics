// N-701: the logic worker that poses the trees and captures a frame is the one whose frame end leaves no logic worker
// busy (src/core/logicFrameClaim.js), and its capture holds only if no worker began a frame while it copied. The count
// of frames ended it replaces named the last worker by its remainder, which a single skipped vsync put out of step for
// good: from then on the first worker to end captured while the others still ticked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';

import { LINK_FRAME_CLAIM, LINK_WORDS } from '../../src/components/transformLayout.js';
import { beginCompose, beginLogicFrame, claimBitOf, endCompose, endLogicFrame } from '../../src/core/logicFrameClaim.js';

/** Whether no worker began a frame since endLogicFrame returned `claimed`: writeCapture's check (logicCapture.js). */
const frameStillClaimed = (w, claimed) => Atomics.load(w, LINK_FRAME_CLAIM) === claimed;

const words = () => new Int32Array(new SharedArrayBuffer(LINK_WORDS * 4));
const A = claimBitOf(0);
const B = claimBitOf(1);

test('two workers: the one that ends last claims the frame, whichever it is', () => {
  const w = words();
  for (const [first, last] of [[A, B], [B, A], [A, B]]) {
    beginLogicFrame(w, A);
    beginLogicFrame(w, B);
    assert.equal(endLogicFrame(w, first), -1, 'the other still ticks');
    const claimed = endLogicFrame(w, last);
    assert.notEqual(claimed, -1, 'the last to end claims');
    assert.ok(frameStillClaimed(w, claimed));
  }
});

test('a worker that skips a vsync puts nothing out of step: the last to end still claims, every frame after', () => {
  const w = words();
  beginLogicFrame(w, A);
  beginLogicFrame(w, B);
  endLogicFrame(w, A);
  assert.notEqual(endLogicFrame(w, B), -1);
  // B misses a vsync (its frame ran long): A runs one frame alone, every other worker idle, so A may claim it.
  beginLogicFrame(w, A);
  assert.notEqual(endLogicFrame(w, A), -1, 'alone in its frame: nobody is half done');
  // Then both again, A first to end each time: B, the last, claims (a count of frames ended named A from here on).
  for (let f = 0; f < 4; f++) {
    beginLogicFrame(w, A);
    beginLogicFrame(w, B);
    assert.equal(endLogicFrame(w, A), -1, `frame ${f}: A ends while B ticks: not A's`);
    assert.notEqual(endLogicFrame(w, B), -1, `frame ${f}: B's`);
  }
});

test('a worker whose frame threw (begun, never ended) clears its bit at its next frame end: claims resume', () => {
  const w = words();
  beginLogicFrame(w, A);
  beginLogicFrame(w, B); // B's tick throws: no end
  assert.equal(endLogicFrame(w, A), -1, 'B looks busy');
  beginLogicFrame(w, A);
  beginLogicFrame(w, B); // its bit is set already
  assert.equal(endLogicFrame(w, A), -1);
  assert.notEqual(endLogicFrame(w, B), -1, 'B ended this one: the frame is claimed again');
});

test('one worker poses the trees at a time', () => {
  const w = words();
  const c = beginCompose(w);
  assert.notEqual(c, -1);
  assert.equal(beginCompose(w), -1, 'another worker meanwhile: no');
  endCompose(w, c);
  const d = beginCompose(w);
  assert.equal(d, c + 2, 'the next, counted');
  endCompose(w, d);
});

// Four threads, each a logic worker: begin, write its tick (a shared count of writes, one per tick), end, and when its
// end claims the frame, "copy" (read the count, spin, read it again) and check the claim. Whenever the claim still holds,
// no worker wrote during the copy: the capture is whole.
test('four logic workers on threads: every claim that still holds after the copy saw no write during it', async () => {
  const shared = new SharedArrayBuffer(LINK_WORDS * 4 + 16);
  const result = new Int32Array(new SharedArrayBuffer(16));
  const source = `
    const { workerData } = require('node:worker_threads');
    const { claimUrl, shared, result, index, frames } = workerData;
    import(claimUrl).then(({ beginLogicFrame, endLogicFrame, claimBitOf }) => {
      const frameStillClaimed = (w, claimed) => Atomics.load(w, ${LINK_FRAME_CLAIM}) === claimed;
      const words = new Int32Array(shared, 0, ${LINK_WORDS});
      const writes = new Int32Array(shared, ${LINK_WORDS * 4}, 1);
      const bit = claimBitOf(index);
      let spin = 0;
      for (let f = 0; f < frames; f++) {
        beginLogicFrame(words, bit);
        Atomics.add(writes, 0, 1);
        for (let k = 0; k < (f * 7 + index * 13) % 200; k++) spin += k;
        const claimed = endLogicFrame(words, bit);
        if (claimed === -1) continue;
        const before = Atomics.load(writes, 0);
        for (let k = 0; k < 300; k++) spin += k;
        const after = Atomics.load(writes, 0);
        if (frameStillClaimed(words, claimed)) {
          Atomics.add(result, 0, 1);
          if (after !== before) Atomics.add(result, 1, 1);
        } else {
          Atomics.add(result, 2, 1);
        }
      }
      Atomics.add(result, 3, spin & 1);
    });`;
  const claimUrl = new URL('../../src/core/logicFrameClaim.js', import.meta.url).href;
  const workers = [0, 1, 2, 3].map(
    (index) => new Worker(source, { eval: true, workerData: { claimUrl, shared, result, index, frames: 20000 } }),
  );
  await Promise.all(workers.map((w) => new Promise((ok, fail) => (w.on('exit', ok), w.on('error', fail)))));
  assert.ok(result[0] > 0, `some frames were captured whole: ${result[0]}`);
  assert.equal(result[1], 0, `no capture held while a tick wrote during its copy (dropped: ${result[2]})`);
});
