// N-734: the misc worker never waits for a logic worker to read its impacts, so it can come round to the records one is
// reading: a worker 7 or 8 frames behind ran onGotShot with an impact twice, or with the fields of two. A frame's impacts
// are now one batch of src/util/eventRing.js, announced before its first record is written; the reader copies a block and
// drops it when a batch may have reached it meanwhile. Here the races are made by hand, on one thread, through the logic
// worker's own _pollImpacts (tests/bench/ci/raceStress.mjs makes them with real threads).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker } from '../bench/workerHarness.mjs';
import { Transform } from '../../src/components/transform.js';
import { IMPACT_FLOATS, bindImpactRing, createImpactRing, newestImpact, publishImpacts } from '../../src/util/impactRing.js';

/** The most impacts of a frame, the frames of them that the ring holds, and what a reader copies at a time (eventRing.js). */
const MOST = 64;
const FRAMES = 8;
const BLOCK = 64;

const numbers = (from, to) => Array.from({ length: to - from }, (_, k) => from + k);

/**
 * A logic worker on a ring of its own, and one entity that hears every impact. Impact v carries v in every field, so one
 * made of two shows. `heard`: their numbers in order; `onShot(nth)` runs in each onGotShot; `lost`: what the worker warned
 * of; `from`: how many impacts the ring has seen already.
 */
async function range({ onShot = () => {}, from = 0 } = {}) {
  const logic = await loadWorker('logicWorker.js', 'logicWorker');
  Transform.initializeArrays(new SharedArrayBuffer(Transform.getBufferSize(4)), 4);
  Transform.active.fill(1);
  const buffer = createImpactRing(MOST);
  const ring = new Int32Array(buffer);
  ring[0] = ring[3] = from;
  bindImpactRing(buffer);
  logic._impactRing = ring;
  logic._impactCursor = newestImpact(ring);
  logic._impactsLostWarned = false;
  logic.workerIndex = 0;
  logic.totalLogicWorkers = 1;
  logic.gotShotMethodByType[0] = 1;
  const heard = [];
  const lost = [];
  logic.gameObjects = [{
    onGotShot(damage, hitX, hitY, ownerId, shooterType) {
      const whole = hitX === damage && hitY === damage && ownerId === (damage & 0x7fff) && shooterType === (damage & 0xff);
      if (!whole) assert.fail(`an impact with the fields of two: ${[damage, hitX, hitY, ownerId, shooterType].join(', ')}`);
      heard.push(damage);
      onShot(heard.length);
    },
  }];
  logic._entityThrew = (error) => { throw error; };
  let sent = 0;
  return {
    heard,
    lost,
    /** `frames` frames of the misc worker's, `impacts` each; `onRead(words)` runs as each word of a frame is written. */
    publish(frames, impacts = MOST, onRead = null) {
      const src = new Float32Array(impacts * IMPACT_FLOATS);
      for (let f = 0; f < frames; f++) {
        for (let k = 0; k < impacts; k++, sent++) src.set([0, sent, sent, sent, sent & 0x7fff, sent & 0xff], k * IMPACT_FLOATS);
        let words = 0;
        const read = { get: (from, w) => (w === 'length' ? from.length : (onRead(++words), from[w])) };
        const slow = { subarray: (from, to) => new Proxy(src.subarray(from, to), read) }; // which set() reads word by word
        publishImpacts(onRead === null ? src : slow, impacts);
      }
    },
    /** The logic worker's poll, at the start of a frame of its own. */
    poll() {
      const { warn } = console;
      console.warn = (message) => lost.push(Number(/(\d+) bullet impacts lost/.exec(message)?.[1]));
      try {
        logic._pollImpacts();
      } finally {
        console.warn = warn;
      }
    },
  };
}

test('the misc worker comes round while a worker far behind runs its callbacks: each impact whole, once and in order', async () => {
  const scene = await range({ onShot: (nth) => { if (nth === 1) scene.publish(3); } });
  scene.publish(FRAMES - 1);
  scene.poll();
  // The block it had read is its own. The three frames went over what came next: it goes on from the oldest one left.
  assert.deepEqual(scene.heard, [...numbers(0, BLOCK), ...numbers(3 * MOST, 10 * MOST)]);
  assert.deepEqual(scene.lost, [3 * MOST - BLOCK]);
  scene.poll();
  assert.equal(scene.heard.length + scene.lost[0], 10 * MOST, 'nothing twice: each heard or counted lost');
});

test('a frame half written over the oldest impacts: nobody hears one with the fields of two', async () => {
  const scene = await range();
  scene.publish(FRAMES); // the ring is full
  // The logic worker polls while the misc worker is in the middle of the next frame's third impact.
  scene.publish(1, MOST, (words) => { if (words === 2 * IMPACT_FLOATS + 3) scene.poll(); });
  assert.deepEqual(scene.heard, numbers(2 * MOST, FRAMES * MOST), 'from the oldest that this frame and the next leave whole');
  assert.deepEqual(scene.lost, [2 * MOST]);
  scene.poll();
  assert.deepEqual(scene.heard, numbers(2 * MOST, (FRAMES + 1) * MOST), 'and the frame, once it is whole');
});

test('a worker as far behind as the ring is long loses nothing, nor where the count of impacts wraps', async () => {
  for (const from of [0, 0x7fffffff - 100]) {
    const scene = await range({ from });
    scene.publish(FRAMES);
    scene.poll();
    scene.publish(FRAMES - 1);
    scene.poll();
    assert.deepEqual(scene.heard, numbers(0, (2 * FRAMES - 1) * MOST), `from ${from}`);
    assert.deepEqual(scene.lost, []);
  }
});

test('a worker slower than the misc worker comes out of its poll, and goes on in the next one', async () => {
  // Each impact it runs, the misc worker publishes a whole frame: without a bound it would read for ever.
  const scene = await range({ onShot: () => scene.publish(1) });
  scene.publish(FRAMES);
  scene.poll();
  const heard = scene.heard.length;
  assert.equal(heard, 2 * BLOCK, 'a block, and one more from where it went on');
  scene.poll();
  assert.ok(scene.heard.length > heard);
  assert.ok(scene.heard.every((v, k) => k === 0 || v > scene.heard[k - 1]), 'in order');
});
