// The debug UI's Atlas row (Scene tab): what it says a bake wrote, and how the scene loads it.
import test from 'node:test';
import assert from 'node:assert/strict';

import { bakeReport } from '../../src/core/debug/panels/atlasSection.js';

test('a bake\'s report lists its files and gives the line of assets.bigAtlas', () => {
  const files = [
    { name: 'bigAtlas.bin', blob: new Blob([new Uint8Array(3000)]) },
    { name: 'bigAtlas.png', blob: new Blob([new Uint8Array(2 * 1048576)]) },
    { name: 'bigAtlas-1.webp', blob: new Blob([new Uint8Array(10)]) },
  ];
  assert.equal(bakeReport(files, 'baked'), 'Written in baked: bigAtlas.bin (3 KB), bigAtlas.png (2.00 MB), bigAtlas-1.webp (1 KB).\n'
    + 'The scene loads it with assets.bigAtlas: { data: \'<path to>/baked/bigAtlas.bin\', image: \'<path to>/baked/bigAtlas.png\' }');
});
