import test from 'node:test';
import assert from 'node:assert/strict';

import { isXyOnlySpawnConfig, ringCarriesSpawnConfig } from '../../src/util/createSpawnBatch.js';

test('isXyOnlySpawnConfig treats position and owner as metadata', () => {
  assert.equal(isXyOnlySpawnConfig(null), true);
  assert.equal(isXyOnlySpawnConfig({}), true);
  assert.equal(isXyOnlySpawnConfig({ x: 1, y: 2 }), true);
  assert.equal(isXyOnlySpawnConfig({ x: 1, y: 2, forceProcessOnLogicWorker: 0 }), true);
  assert.equal(isXyOnlySpawnConfig({ x: 1, y: 2, vx: 3 }), false);
  assert.equal(isXyOnlySpawnConfig({ tint: 0xff00ff }), false);
});

test('a runtime spawn with more than x/y does not go through the ring (N-10)', () => {
  // The ring carries type, index and x/y. A main-thread TerrainIsland spawn with
  // polys reached logic0 without them and failed ("Failed ring spawn").
  assert.equal(ringCarriesSpawnConfig({ x: 1, y: 2 }, false), true);
  assert.equal(ringCarriesSpawnConfig({ x: 1, y: 2, forceProcessOnLogicWorker: 1 }, false), true);
  assert.equal(ringCarriesSpawnConfig({ x: 1, y: 2, polys: [[0, 0, 1, 0, 0, 1]] }, false), false);
  assert.equal(ringCarriesSpawnConfig({ x: 1, vx: 5 }, false), false);
  // Inside create() the extras sidecar carries the rest.
  assert.equal(ringCarriesSpawnConfig({ x: 1, y: 2, polys: [] }, true), true);
});
