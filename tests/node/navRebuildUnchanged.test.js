import test from 'node:test';
import assert from 'node:assert/strict';

import { NavGrid } from '../../src/core/navGrid.js';
import { createNavigationMemory } from '../../src/util/navigationMemory.js';
import { initWorker, loadWorker, quietly } from '../bench/workerHarness.mjs';

// E-347: a scene that rebuilds the walkability on a timer (Predator: every 300 frames) with its obstacles where they
// were cleared every flowfield and path, so every requester computed its field again. The particle worker's rebuild
// now builds apart, and invalidates and writes only when the walkability differs from the shared one.
const W = 8;
const H = 4;
const CONFIG = { enabled: true, cellSize: 1, maxFlowfields: 2, maxPaths: 4, maxPathLength: 32, maxProcessingMsPerFrame: 8 };

test('a rebuild to the same walkability keeps the flowfields; one that changes it clears them', { concurrency: false }, async () => {
  const nm = createNavigationMemory(NavGrid.calculateSABSize(CONFIG, W, H), W * H);
  NavGrid.writeHeader(nm.buffer, CONFIG, W, H);
  const walk = new Uint8Array(nm.buffer, NavGrid._HEADER_SIZE, W * H);
  walk.fill(1);
  walk[3] = 0; // a wall no obstacle entity makes: the first rebuild (no obstacles) changes the grid

  const pw = await loadWorker('particleWorker.js', 'particleWorker');
  await quietly(() =>
    initWorker(pw, {
      config: { worldWidth: W, worldHeight: H, navigation: CONFIG, particle: { maxParticlesPerThread: 0, decals: false } },
      globalEntityCount: 0,
      buffers: { navigationData: nm.buffer },
      extra: { navigationMemory: nm.memory, navigationLayout: nm.layout },
    }),
  );
  const version = () => Atomics.load(NavGrid._headerView, 0);
  const target = 2 * W + 6;

  pw.computeFlowfield(target);
  assert.ok(NavGrid._findFlowfieldSlot(target) >= 0, 'a field was written');
  const v0 = version();

  pw.rebuildWalkabilityFromIndices([]);
  assert.equal(version(), v0 + 1, 'the wall went: invalidated');
  assert.equal(walk[3], 1, 'the new walkability written');
  assert.equal(NavGrid._findFlowfieldSlot(target), -1, 'the field computed on the old grid is gone');

  pw.computeFlowfield(target);
  const slot = NavGrid._findFlowfieldSlot(target);
  assert.ok(slot >= 0);
  pw.rebuildWalkabilityFromIndices([]);
  pw.rebuildWalkabilityFromIndices([]);
  assert.equal(version(), v0 + 1, 'the same walkability: nothing invalidated');
  assert.equal(NavGrid._findFlowfieldSlot(target), slot, 'the field stays');
  assert.ok(walk.every((c) => c === 1));
});
