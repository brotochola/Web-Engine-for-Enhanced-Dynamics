import test from 'node:test';
import assert from 'node:assert/strict';

import { Grid } from '../../src/core/grid.js';

test('Grid.overlapCircle and queryAABB find nothing when the grid was never initialized', { concurrency: false }, () => {
  const snapshot = {
    maxNeighbors: Grid.maxNeighbors,
    maxEntitiesPerCell: Grid.maxEntitiesPerCell,
    rowsPerBlock: Grid.rowsPerBlock,
    neighborStride: Grid.neighborStride,
    stride: Grid._stride,
  };
  Grid.reset();
  try {
    const out = new Int32Array(8).fill(-7);
    assert.equal(Grid.overlapCircle(100, 100, 80, out), 0);
    assert.equal(Grid.queryAABB(0, 0, 100, 100, out), 0);
    assert.deepEqual([...out], new Array(8).fill(-7), 'nothing written');
  } finally {
    Grid.maxNeighbors = snapshot.maxNeighbors;
    Grid.maxEntitiesPerCell = snapshot.maxEntitiesPerCell;
    Grid.rowsPerBlock = snapshot.rowsPerBlock;
    Grid.neighborStride = snapshot.neighborStride;
    Grid._stride = snapshot.stride;
    Grid.reset();
  }
});
