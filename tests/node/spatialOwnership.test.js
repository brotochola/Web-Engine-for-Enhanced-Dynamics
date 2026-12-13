import test from 'node:test';
import assert from 'node:assert/strict';

import { Transform } from '../../src/components/transform.js';
import { Grid } from '../../src/core/grid.js';
import {
  OWN_ACQUIRED, OWN_SEQ, contiguousOwnership, createSpatialOwnership, rebalanceOwnership, spatialOwnershipLayout,
} from '../../src/util/spatialOwnership.js';
import { setupSpatialKernel } from '../bench/spatialWorkerMicrobench.mjs';

test('the contiguous map: an equal share of the rows without a cost, ranges in worker order, edges on blocks', () => {
  const out = new Uint8Array(40);
  assert.equal(contiguousOwnership(null, 40, 2, 2, out), 1);
  assert.deepEqual([...out], [...new Array(20).fill(0), ...new Array(20).fill(1)]);
  // The cost in the first 10 rows: the edge moves up to split it, on an even row (blocks of 2).
  const cost = new Float64Array(40);
  for (let r = 0; r < 10; r++) cost[r] = 100;
  for (let r = 10; r < 40; r++) cost[r] = 1;
  const worst = contiguousOwnership(cost, 40, 2, 2, out);
  const edge = out.indexOf(1);
  assert.equal(edge % 2, 0);
  assert.ok(edge > 0 && edge <= 6, `edge at row ${edge}`);
  assert.ok(worst < 1.2, `largest share ${worst}`);
  // Three workers, ranges in order, each one at least a block.
  contiguousOwnership(cost, 40, 3, 4, out);
  for (let r = 1; r < 40; r++) assert.ok(out[r] >= out[r - 1]);
  assert.deepEqual([...new Set(out)], [0, 1, 2]);
  // One worker: no buffer (it owns every row).
  assert.equal(createSpatialOwnership(40, 1, 2), null);
});

test('the weighing moves the edge to the even split of the measured work, and not under the imbalance', () => {
  const rows = 40;
  const committed = new Uint8Array(rows).fill(1, 20);
  const load = new Int32Array(rows).fill(9);
  const cost = new Float64Array(rows);
  const out = new Uint8Array(rows);
  // Worker 0 takes three times worker 1's ms on the same loads: its rows cost three times as much a load, so the even
  // split of the 4 ms is at row 13.3 (13.3 rows at 0.15 ms), on the block nearest it.
  assert.equal(rebalanceOwnership(load, committed, [3, 1], rows, 2, 2, 1.04, 0.01, cost, out), true);
  const edge = out.indexOf(1);
  assert.equal(edge, 14);
  for (let r = 1; r < rows; r++) assert.ok(out[r] >= out[r - 1]);
  // Within the imbalance, or a worker without a time: nothing moves.
  assert.equal(rebalanceOwnership(load, committed, [1.03, 1], rows, 2, 2, 1.04, 0.01, cost, out), false);
  assert.equal(rebalanceOwnership(load, committed, [3, 0], rows, 2, 2, 1.04, 0.01, cost, out), false);
  // Three workers: the ranges stay in order, each at least a block.
  const three = new Uint8Array(rows);
  contiguousOwnership(null, rows, 3, 2, three);
  assert.equal(rebalanceOwnership(load, three, [1, 1, 4], rows, 3, 2, 1.04, 0.01, cost, out), true);
  for (let r = 1; r < rows; r++) assert.ok(out[r] >= out[r - 1]);
  assert.deepEqual([...new Set(out)], [0, 1, 2]);
  assert.ok(out.indexOf(2) > three.indexOf(2), 'the slow last worker gives up rows');
});

for (const workers of [2, 3]) {
  test(`${workers} workers: no row is ever held by two, a crowd in a corner gets split between them, every row has its owner`, async () => {
    const k = await setupSpatialKernel({ n: 6000, workers, ownership: true, types: 'predator', spatial: { rowsPerBlock: 2 } });
    const rows = k.workers[0].gridHeight;
    // The crowd in the top two fifths of the map: the equal split by rows gives worker 0 nearly all of it.
    const n = k.n;
    for (let i = 0; i < n; i++) Transform.y[i] = 50 + (Transform.y[i] % (rows * Grid.cellSize * 0.4));
    const ctl = k.workers[0]._ownCtl;
    const start = Uint8Array.from(k.workers[0]._ownCommitted);
    let moves = 0;
    let lastSeq = 0;
    for (let f = 0; f < 360; f++) {
      k.frame();
      for (let r = 0; r < rows; r++) {
        let holders = 0;
        for (const w of k.workers) if (w.rowOwnership[r] === w.workerId) holders++;
        assert.ok(holders <= 1, `frame ${f}: row ${r} held by ${holders} workers`);
      }
      const seq = Atomics.load(ctl, OWN_SEQ);
      if (seq !== lastSeq) {
        moves++;
        lastSeq = seq;
      }
    }
    assert.ok(moves >= 1, 'the edges moved');
    // A hand-over takes a frame or two.
    const settled = () => {
      const s = Atomics.load(ctl, OWN_SEQ);
      return k.workers.every((w) => Atomics.load(ctl, OWN_ACQUIRED + w.workerId) === s);
    };
    for (let f = 0; f < 4 && !settled(); f++) k.frame();
    assert.ok(settled(), 'every worker holds the last proposal');
    for (let r = 0; r < rows; r++) {
      const holders = k.workers.filter((w) => w.rowOwnership[r] === w.workerId).length;
      assert.equal(holders, 1, `row ${r} has ${holders} owners`);
    }
    // Worker 0's range shrank toward the crowd, and each worker holds part of it.
    const now = k.workers[0]._ownProposal;
    assert.ok(now.indexOf(1) < start.indexOf(1), `worker 0's range ends at row ${now.indexOf(1)}, was ${start.indexOf(1)}`);
    const crowdRows = Math.ceil(rows * 0.4);
    for (let w = 0; w < workers; w++) {
      assert.ok(now.subarray(0, crowdRows).includes(w), `worker ${w} has rows in the crowd`);
    }
    // The layout fits the buffer the workers share.
    assert.ok(spatialOwnershipLayout(rows).bytes <= ctl.buffer.byteLength);
  });
}

/** Every entity's published list, sorted (the order is the gather's, not the claim). */
function lists(n) {
  const rows = Grid.neighborData;
  const stride = Grid._stride;
  const out = [];
  for (let e = 0; e < n; e++) {
    const base = e * stride;
    out.push(Array.from(rows.subarray(base + 1, base + 1 + rows[base])).sort((a, b) => a - b).join(','));
  }
  return out;
}

// Still entities, every list rebuilt every frame: the lists do not depend on who searched them.
const STILL = { n: 4000, still: true, types: 'predator', spatial: { rowsPerBlock: 2, neighborReuseSkin: 0, neighborTickInterval: 1 } };

test('a hand-over keeps every list: two workers whose edge moves publish the lists one worker does', async () => {
  const one = await setupSpatialKernel({ ...STILL, workers: 1 });
  for (let f = 0; f < 3; f++) one.frame();
  const expected = lists(one.n);
  const k = await setupSpatialKernel({ ...STILL, workers: 2, ownership: true });
  const [w0] = k.workers;
  const rows = w0.gridHeight;
  const ctl = w0._ownCtl;
  for (let f = 0; f < 3; f++) k.frame();
  assert.deepEqual(lists(k.n), expected, 'before the hand-over');
  // Worker 0 proposes its edge 10 rows down; through the hand-over and after it the lists stay.
  const edge = w0._ownProposal.indexOf(1);
  w0._ownProposal.fill(0, 0, edge + 10);
  Atomics.store(ctl, OWN_SEQ, Atomics.load(ctl, OWN_SEQ) + 1);
  for (let f = 0; f < 6; f++) {
    k.frame();
    assert.deepEqual(lists(k.n), expected, `frame ${f} of the hand-over`);
  }
  for (let r = 0; r < rows; r++) {
    assert.equal(k.workers.filter((w) => w.rowOwnership[r] === w.workerId).length, 1, `row ${r}`);
  }
  assert.equal(w0.ownedRows[w0.ownedRowCount - 1], edge + 9);
  assert.ok(expected.some((l) => l.length > 0), 'the scene has neighbours');
});
