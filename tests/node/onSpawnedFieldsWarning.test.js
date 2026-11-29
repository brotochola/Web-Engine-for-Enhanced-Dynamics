import test from 'node:test';
import assert from 'node:assert/strict';

import { Tagger, Spawner, PinnedMarker, SoloMarker, ColumnMarker } from '../helpers/onSpawnedFieldsWorld.mjs';
import { startWorld } from '../helpers/onSpawnedFieldsPage.mjs';

// N-471 (debug build, DX-GUARDS): a plain field a class's spawn sets is on the spawning logic worker's object only,
// and with two or more logic workers another may tick the entity (onSpawnedFieldsAcrossWorkers.test.js). At the
// class's first spawn on a worker, devChecks compares the instance after onSpawned with a fresh one and names the
// fields, once, when the class is unpinned and its pool holds more than one. Real logic workers, each in its own
// thread, on one scene's shared buffers; the page's real spawn routing (tests/helpers/onSpawnedFieldsPage.mjs).

const TAGGER_LINE =
  "WeedJS: Tagger's onSpawned (or its spawn config) sets this.field and this.late, plain fields: with 2 logic workers " +
  'each worker has its own, and the worker that ticks an entity changes as entities of its class spawn and despawn, ' +
  "so a tick on another worker reads the constructor's value or an earlier spawn's. Keep that state in a component " +
  'column, or pin the class to one worker (static forceProcessOnLogicWorker = 0).';

/** The check's lines among what the workers warned, as [worker, text]. */
const fieldLines = (world) =>
  world.warnings.filter((w) => w.text.includes('plain field')).map((w) => [w.workerIndex, w.text]);

/** create()'s spawns: `count` of each class from the page before the first frame, then one frame. */
async function spawnAtStart(world, spawns) {
  const { scene } = world;
  scene._spawnBatchOpen = true;
  for (const [C, count] of spawns) {
    for (let k = 0; k < count; k++) scene._spawnFromPage(C, { x: 10 * k, y: 0 });
  }
  scene._spawnBatchOpen = false;
  await scene._flushCreateSpawns();
  await world.frame();
}

test('N-471: a field set in onSpawned is named once per worker that sets the class up; pinned, pool of one and column-only classes are not', { concurrency: false }, async () => {
  const world = await startWorld({
    classes: [[Tagger, 8], [Spawner, 1], [PinnedMarker, 4], [SoloMarker, 1], [ColumnMarker, 4]],
  });
  try {
    await spawnAtStart(world, [[Tagger, 4], [Spawner, 1], [PinnedMarker, 3], [SoloMarker, 1], [ColumnMarker, 3]]);
    // logic0 set up the unpinned spawns; logic1 the pinned ones (PinnedMarker, Spawner), each writing a plain field.
    assert.deepEqual(fieldLines(world), [[0, TAGGER_LINE]]);

    // More Taggers, from the page (on logic0) and from logic1's tick (its first Tagger: it says it there too, once).
    world.scene._spawnFromPage(Tagger, { x: 50, y: 0 });
    Atomics.store(world.cmd, 0, 2);
    await world.frame();
    await world.frame();
    assert.equal(world.blocks(Tagger).size, 7, 'every Tagger spawned');
    assert.deepEqual(fieldLines(world), [[0, TAGGER_LINE], [1, TAGGER_LINE]]);
  } finally {
    await world.stop();
  }
});

test('N-471: with one logic worker, nothing is said', { concurrency: false }, async () => {
  const world = await startWorld({ classes: [[Tagger, 8]], logicWorkers: 1 });
  try {
    await spawnAtStart(world, [[Tagger, 4]]);
    assert.equal(world.blocks(Tagger).size, 4);
    assert.deepEqual(fieldLines(world), []);
  } finally {
    await world.stop();
  }
});

test('N-471: with debug.checks false, nothing is said', { concurrency: false }, async () => {
  const world = await startWorld({ classes: [[Tagger, 8]], debug: { checks: false } });
  try {
    await spawnAtStart(world, [[Tagger, 4]]);
    assert.equal(world.blocks(Tagger).size, 4);
    assert.deepEqual(fieldLines(world), []);
  } finally {
    await world.stop();
  }
});
