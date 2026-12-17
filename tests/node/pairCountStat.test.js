// E-27 follow-up. The pair-key kernel could not say what share of the logic step
// the key was, because the live pair count was never published. This pins the slot
// and that the worker writes it with the detailed stats off.

import test from 'node:test';
import assert from 'node:assert/strict';
import { LOGIC_STATS } from '../../src/util/workersUtils.js';

test('PAIR_COUNT and PAIR_OWN are appended and inside the logic stride', () => {
  assert.equal(LOGIC_STATS.PAIR_COUNT, 16);
  assert.equal(LOGIC_STATS.PAIR_OWN, 17);
  assert.equal(LOGIC_STATS.IDLE_MS, 15);
  assert.equal(LOGIC_STATS.STRIDE_FLOATS, 18);
  assert.equal(LOGIC_STATS.BUFFER_SIZE_PER_WORKER, 18 * 4);
});

// Review M11. Every logic worker reads every contact, so its pairs (own plus
// foreign) number the same on each, and PAIR_COUNT says nothing about
// how the per-frame own-pair work is split. PAIR_OWN is this worker's share.
test('a logic worker publishes its own pairs beside the pair count', async () => {
  const { loadWorker } = await import('../bench/workerHarness.mjs');
  const w = await loadWorker('logicWorker.js', 'logicWorker');
  w.stats = new Float32Array(LOGIC_STATS.STRIDE_FLOATS);
  w._pairCount = 2;
  w._foreignCount = 3;
  w.collectDetailedStats = false;
  w.reportFPS();
  assert.equal(w.stats[LOGIC_STATS.PAIR_COUNT], 5);
  assert.equal(w.stats[LOGIC_STATS.PAIR_OWN], 2);
});
