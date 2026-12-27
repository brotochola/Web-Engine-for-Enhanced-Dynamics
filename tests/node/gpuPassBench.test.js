import test from 'node:test';
import assert from 'node:assert/strict';

import { MAPS_HEIGHTS, MAPS_TWIN, mapsTableLayout } from '../../src/render/mapsTable.js';
import { benchMapsTable } from '../bench/gpuPass/passes.js';

// N-729: gpuPassBench's maps table came out empty from the day packMapsTable took an atlas's tables (4f6f052e), and its
// sunColumns pass was timed with every column dropped.
test("gpuPassBench's maps table says every textureId has heights, read at its own place in the atlas", () => {
  for (const count of [1, 24, 3000]) {
    const table = benchMapsTable(count);
    const layout = mapsTableLayout(count);
    assert.deepEqual([table.width, table.height], [layout.width, layout.height]);
    for (let t = 0; t < count; t++) {
      assert.deepEqual(Array.from(table.data.subarray(t * 4, t * 4 + 4)), [0, 0, MAPS_TWIN | MAPS_HEIGHTS, 0], `textureId ${t} of ${count}`);
    }
  }
});
