import test from 'node:test';
import assert from 'node:assert/strict';

import { setupSpatialKernel } from '../bench/spatialWorkerMicrobench.mjs';
import { Collider } from '../../src/components/collider.js';
import { Transform } from '../../src/components/transform.js';
import { Grid } from '../../src/core/grid.js';
import { Messages } from '../../src/core/messages.js';
import { bindMovedBodies, createMovedBodiesSab, publishMovedBodies } from '../../src/box2d/box2dMovedBodies.js';

// The grid rewritten for what moved (E-126) learns what moved from physics' list and from the active list. An entity
// that dies and whose slot is spawned again in the same tick changes neither at once: the active list holds the slot
// before and after, and physics lists the new body a step or two later. Until then the slot stays in the old one's cell, but
// the new entity's neighbours are the ones around it.

const N = 64;
const HERO = 0;
const OLD_PLACE = 20;
const NEW_PLACE = 43;

/** Entities 400 px from one another; HERO and the ones at both places see 100 px around them. */
async function world(workers) {
  const k = await setupSpatialKernel({
    n: N, workers, still: true, spatial: { neighborReuseSkin: 0.04, neighborReuseMaxFrames: 15, neighborTickInterval: 1 },
  });
  Collider.visualRange.fill(0);
  for (const i of [HERO, OLD_PLACE, NEW_PLACE]) Collider.visualRange[i] = 100;
  Collider.radius.fill(8);
  for (let i = 0; i < N; i++) {
    Transform.x[i] = 400 + (i % 8) * 400;
    Transform.y[i] = 400 + (i >> 3) * 400;
  }
  bindMovedBodies(createMovedBodiesSab(N));
  const version = new Int32Array(new SharedArrayBuffer(4));
  for (const w of k.workers) {
    w.queryVersionData = version;
    w._gridMoversMode = 2; // the rewrite whenever the state allows it
  }
  const put = (i, at) => {
    Transform.x[i] = Transform.x[at] + 50;
    Transform.y[i] = Transform.y[at];
  };
  return {
    put,
    /** A frame in which physics lists `moved`. */
    frame(moved = []) {
      publishMovedBodies(Int32Array.from(moved), null, moved.length, null, 0, null);
      k.frame();
      for (const w of k.workers) assert.equal(w._gridMoversThisFrame, 1, 'the grid was rewritten, not rebuilt');
    },
    /** The first frames: the full rebuild that the rewrites start from. */
    start() {
      for (let f = 0; f < 3; f++) k.frame();
    },
    respawn(at) {
      Transform.active[HERO] = 0;
      Messages.releaseGeneration(HERO);
      Messages.reserveGeneration(HERO);
      put(HERO, at);
      Transform.active[HERO] = 1;
      Messages.activateGeneration(HERO);
    },
    listUpdated() {
      Atomics.add(version, 0, 1);
    },
    neighbours(i) {
      const base = i * Grid._stride;
      return Array.from(Grid.neighborData.subarray(base + 1, base + 1 + Grid.neighborData[base])).sort((a, b) => a - b);
    },
    inCellOf(i, place) {
      const cell = Math.floor((Transform.y[place]) * Grid.invCellSize) * Grid.gridWidth + Math.floor((Transform.x[place] + 50) * Grid.invCellSize);
      const base = Grid.getCellBase(cell);
      return Array.from(Grid._gridEntities.subarray(base, base + Grid.getCellCount(cell))).includes(i);
    },
  };
}

for (const workers of [1, 3]) {
  test(`${workers} spatial: an entity spawned in the slot of one that died in the same tick is found where it is`, async () => {
    const w = await world(workers);
    w.put(HERO, OLD_PLACE);
    w.start();
    w.frame();
    assert.deepEqual(w.neighbours(HERO), [OLD_PLACE]);
    assert.ok(w.inCellOf(HERO, OLD_PLACE));

    w.respawn(NEW_PLACE);
    w.frame();
    assert.deepEqual(w.neighbours(HERO), [NEW_PLACE], 'its own list, in the frame it was spawned');

    w.listUpdated();
    w.frame();
    assert.deepEqual(w.neighbours(HERO), [NEW_PLACE], 'and in the next, physics having listed nothing');
    assert.deepEqual(w.neighbours(OLD_PLACE), [], 'gone from the list of the one it was beside');

    w.frame([HERO]);
    assert.deepEqual(w.neighbours(HERO), [NEW_PLACE]);
    assert.ok(w.inCellOf(HERO, NEW_PLACE), 'in the cell of the new place once physics listed it');
    assert.ok(!w.inCellOf(HERO, OLD_PLACE), 'and not in the old one');
    for (let f = 0; f < 16; f++) w.frame();
    assert.deepEqual(w.neighbours(NEW_PLACE), [HERO], 'seen there by its neighbour, whose list is rebuilt within the cap');
  });
}
