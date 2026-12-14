import test from 'node:test';
import assert from 'node:assert/strict';

import { NavGrid } from '../../src/core/navGrid.js';
import { createNavigationMemory } from '../../src/util/navigationMemory.js';
import { initWorker, loadWorker, quietly } from '../bench/workerHarness.mjs';

const CONFIG = { enabled: true, cellSize: 1, maxFlowfields: 2, maxPaths: 8, maxPathLength: 8, maxProcessingMsPerFrame: 8 };

test("the particle worker's path queue stays clean however many paths went through it", { concurrency: false }, async () => {
  const W = 64;
  const H = 64;
  const nm = createNavigationMemory(NavGrid.calculateSABSize(CONFIG, W, H), W * H);
  NavGrid.writeHeader(nm.buffer, CONFIG, W, H);
  const pw = await loadWorker('particleWorker.js', 'particleWorker');
  await quietly(() =>
    initWorker(pw, {
      config: { worldWidth: W, worldHeight: H, navigation: CONFIG, particle: { maxParticlesPerThread: 0, decals: false } },
      globalEntityCount: 0,
      buffers: { navigationData: nm.buffer },
      extra: { navigationMemory: nm.memory, navigationLayout: nm.layout },
    }),
  );
  const q = pw.pathRequests;
  const used = () => q.hashState.reduce((n, s) => n + (s !== 0 ? 1 : 0), 0);
  const out = { key: 0, fromCell: 0, toCell: 0 };
  let expect = 0;
  for (let i = 0; i < 20000; i++) {
    const from = (i * 2654435761) % 4096;
    const to = (i * 40503) % 4096;
    assert.ok(q.enqueue(from, to));
    assert.ok(q.enqueue(from, to), 'a pair already queued');
    if (q.size > 20) {
      while (q.size > 0) {
        assert.ok(q.dequeue(out));
        assert.equal(out.fromCell, (expect * 2654435761) % 4096);
        assert.equal(out.toCell, (expect * 40503) % 4096);
        expect++;
      }
      // A slot left marked is one every later request walks over: once all were, each request read the whole table.
      assert.equal(used(), 0, `after ${i + 1} requests`);
    }
  }
});
