import test from 'node:test';
import assert from 'node:assert/strict';

import { setupSpatialKernel } from '../bench/spatialWorkerMicrobench.mjs';
import { setActiveList } from '../bench/workerHarness.mjs';
import { Collider } from '../../src/components/collider.js';
import { Transform } from '../../src/components/transform.js';
import { Grid } from '../../src/core/grid.js';
import { Messages } from '../../src/core/messages.js';

// A slot goes back to its pool and out again as another entity: the new one's neighbours are the ones around it, not the
// list its slot had in the life before, which the stagger would leave in the row and skin reuse filter again.

const N = 64;
const HERO = 0;

function place(i, x, y) {
  Transform.x[i] = x;
  Transform.y[i] = y;
}

/** Entities 400 px from one another, without a list but HERO, which sees 100 px around it. */
async function world(neighborTickInterval) {
  const k = await setupSpatialKernel({
    n: N, workers: 1, still: true, spatial: { neighborReuseSkin: 0.04, neighborReuseMaxFrames: 15, neighborTickInterval },
  });
  Collider.visualRange.fill(0);
  Collider.visualRange[HERO] = 100;
  Collider.radius.fill(8);
  for (let i = 0; i < N; i++) place(i, 400 + (i % 8) * 400, 400 + (i >> 3) * 400);
  const activeSab = k.workers[0].activeEntitiesData.buffer;
  return {
    frames(count) {
      for (let f = 0; f < count; f++) k.frame();
    },
    despawn() {
      Transform.active[HERO] = 0;
      Messages.releaseGeneration(HERO);
      setActiveList(activeSab, Array.from({ length: N - 1 }, (_, i) => i + 1));
    },
    spawn(x, y) {
      Messages.reserveGeneration(HERO);
      place(HERO, x, y);
      Transform.active[HERO] = 1;
      Messages.activateGeneration(HERO);
      setActiveList(activeSab, Array.from({ length: N }, (_, i) => i));
    },
    neighbours() {
      const base = HERO * Grid._stride;
      return Array.from(Grid.neighborData.subarray(base + 1, base + 1 + Grid.neighborData[base])).sort((a, b) => a - b);
    },
  };
}

for (const interval of [1, 15]) {
  test(`neighborTickInterval ${interval}: a respawned slot sees what is around it on its first frame`, async () => {
    const w = await world(interval);
    const at = (i) => [Transform.x[i] + 50, Transform.y[i]];
    w.spawn(...at(20));
    w.frames(20);
    assert.deepEqual(w.neighbours(), [20]);

    w.despawn();
    w.frames(3);
    w.spawn(...at(43));
    w.frames(1);
    assert.deepEqual(w.neighbours(), [43], 'somewhere else');

    w.despawn();
    w.spawn(...at(10));
    w.frames(1);
    assert.deepEqual(w.neighbours(), [10], 'somewhere else, in the frame it died');

    w.despawn();
    w.frames(3);
    const [x, y] = at(10);
    place(30, x, y + 40);
    w.spawn(x, y);
    w.frames(1);
    assert.deepEqual(w.neighbours(), [10, 30], 'where it died, another having come there since');
  });
}
