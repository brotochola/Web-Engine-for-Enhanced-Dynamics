import test from 'node:test';
import assert from 'node:assert/strict';

import { setupSpatialKernel } from '../bench/spatialWorkerMicrobench.mjs';
import { Collider } from '../../src/components/collider.js';
import { Transform } from '../../src/components/transform.js';
import { Grid } from '../../src/core/grid.js';

// A kept neighbour list is at most neighborReuseMaxFrames old. An entity can be out of its worker's search for a while
// (in another spatial worker's rows, or with no visualRange) and come back to where it was: the list waited there, and
// those frames count too.

const N = 64;
const HERO = 0;
const NEWCOMER = 30;
const AWAY_FRAMES = 60;

function place(i, x, y) {
  Transform.x[i] = x;
  Transform.y[i] = y;
}

/** Entities 400 px from one another, without a list but HERO, which sees 100 px around it. */
async function world(workers, neighborTickInterval, neighborReuseMaxFrames = 15) {
  const k = await setupSpatialKernel({
    n: N, workers, still: true, spatial: { neighborReuseSkin: 0.04, neighborReuseMaxFrames, neighborTickInterval },
  });
  Collider.visualRange.fill(0);
  Collider.visualRange[HERO] = 100;
  Collider.radius.fill(8);
  for (let i = 0; i < N; i++) place(i, 400 + (i % 8) * 400, 400 + (i >> 3) * 400);
  return {
    k,
    frames(count) {
      for (let f = 0; f < count; f++) k.frame();
    },
    ownerOf: (i) => k.workers[0].rowOwnership[Math.floor(Transform.y[i] * k.workers[0].invCellSize)],
    neighbours() {
      const base = HERO * Grid._stride;
      return Array.from(Grid.neighborData.subarray(base + 1, base + 1 + Grid.neighborData[base])).sort((a, b) => a - b);
    },
  };
}

for (const interval of [1, 15]) {
  test(`neighborTickInterval ${interval}: back from another spatial worker's rows, an entity sees who came meanwhile`, async () => {
    const w = await world(2, interval);
    const home = [Transform.x[20] + 50, Transform.y[20]];
    place(HERO, ...home);
    const owner = w.ownerOf(HERO);
    const away = Array.from({ length: N }, (_, i) => i).find((i) => i > 0 && w.ownerOf(i) !== owner);
    w.frames(20);
    assert.deepEqual(w.neighbours(), [20]);

    place(HERO, Transform.x[away] + 50, Transform.y[away]);
    w.frames(AWAY_FRAMES);
    assert.deepEqual(w.neighbours(), [away]);
    place(NEWCOMER, home[0], home[1] + 40);
    w.frames(2);

    place(HERO, ...home);
    w.frames(1);
    assert.deepEqual(w.neighbours(), [20, NEWCOMER]);
  });

  test(`neighborTickInterval ${interval}: given its visualRange back, an entity sees who came meanwhile`, async () => {
    const w = await world(1, interval);
    place(HERO, Transform.x[20] + 50, Transform.y[20]);
    w.frames(20);
    assert.deepEqual(w.neighbours(), [20]);

    Collider.visualRange[HERO] = 0;
    w.frames(AWAY_FRAMES);
    assert.deepEqual(w.neighbours(), []);
    place(NEWCOMER, Transform.x[HERO], Transform.y[HERO] + 40);
    w.frames(2);

    Collider.visualRange[HERO] = 100;
    w.frames(1);
    assert.deepEqual(w.neighbours(), [20, NEWCOMER]);
  });

  test(`neighborTickInterval ${interval}: an entity without its visualRange for two frames gets its list back with it`, async () => {
    const w = await world(1, interval);
    place(HERO, Transform.x[20] + 50, Transform.y[20]);
    for (let f = 0; f < 16; f++) {
      w.frames(17);
      assert.deepEqual(w.neighbours(), [20]);
      Collider.visualRange[HERO] = 0;
      w.frames(2);
      Collider.visualRange[HERO] = 100;
      w.frames(1);
      assert.deepEqual(w.neighbours(), [20], `after ${f} rounds`);
    }
  });
}

test('a list that stays in its worker\'s search is kept up to the cap, past the 255 frames the scan stamps count', async () => {
  const w = await world(1, 1, 1000);
  place(HERO, Transform.x[20] + 50, Transform.y[20]);
  w.frames(1);
  for (let f = 2; f < 600; f++) {
    w.frames(1);
    assert.equal(w.k.workers[0].neighborsRebuiltThisFrame, 0, `frame ${f}`);
  }
});
