import test from 'node:test';
import assert from 'node:assert/strict';
import { loadWorker } from '../bench/workerHarness.mjs';

test('E-333: 8 persist misses in a row rest the queue 60 frames; after it, one miss rests it again', async () => {
  const proto = Object.getPrototypeOf(await loadWorker('preRenderWorker.js', 'preRenderWorker'));
  let remembered = 0;
  const w = {
    _persistMisses: 0,
    _persistRest: 0,
    _persistMissLimit: 8,
    _persistCount: [5, 5],
    _rememberType0SetWasm() { remembered++; },
  };
  for (let k = 0; k < 7; k++) proto._persistMissed.call(w, 0, 5, 10, false);
  assert.equal(remembered, 7);
  assert.equal(w._persistRest, 0);
  proto._persistMissed.call(w, 0, 5, 10, false);
  assert.equal(remembered, 7, 'the 8th miss forgets instead');
  assert.equal(w._persistRest, 60);
  assert.deepEqual(w._persistCount, [-1, -1]);
  // After the rest: the first try misses (nothing remembered) and remembers, the second decides.
  proto._persistMissed.call(w, 0, 5, 10, false);
  assert.equal(remembered, 8);
  proto._persistMissed.call(w, 0, 5, 10, false);
  assert.equal(w._persistRest, 60, 'still missing: rests again');
});
