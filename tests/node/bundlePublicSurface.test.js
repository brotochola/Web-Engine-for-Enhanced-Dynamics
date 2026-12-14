import test from 'node:test';
import assert from 'node:assert/strict';

import * as entry from '../../src/index.js';
import WEED, {
  GameEngine,
  Query,
  Box2d,
  Decal,
  Flash,
  Decoration,
  SharedResource,
  SharedResourceMailbox,
  ColliderFixture,
  mixSeed,
  saveGame,
  DEBUG_FLAGS,
  ShapeType,
} from '../../src/index.js';

// F10: engine internals the WEED surface used to carry; the engine's modules import them from their own files. The
// workers' WEED has no name the page's lacks (workerWeed.test.js), so it has none of these either.
const ENGINE_INTERNALS = [
  'DEBUG_SELECTED_ENTITY_OFFSET',
  'ENTITY_GLOW_SORT_BIAS',
  'FORCE_PROCESS_ON_LOGIC_WORKER_NONE',
  'logicWorkerThatShouldTick',
  'resolveForceProcessOnLogicWorker',
  'decorationNoParent',
  'setupWorkerCommunication',
];

test('engine internals are not on WEED, WEED.enums or the named exports', () => {
  for (const name of ENGINE_INTERNALS) {
    assert.equal(name in WEED, false, `WEED.${name}`);
    assert.equal(name in WEED.enums, false, `WEED.enums.${name}`);
    assert.equal(name in entry, false, `export ${name}`);
  }
});

test('public barrel symbols stay callable', () => {
  assert.equal(typeof GameEngine, 'function');
  assert.equal(typeof Query.query, 'function');
  assert.equal(typeof Query.reset, 'function');
  assert.equal(typeof Box2d.explode, 'function');
  assert.equal(typeof Decal.stamp, 'function');
  assert.equal(typeof Flash.spawn, 'function');
  assert.equal(Flash.create, undefined);
  assert.equal(typeof Decoration, 'function');
  assert.equal(typeof SharedResource, 'function');
  assert.equal(WEED.SharedResource, SharedResource);
  assert.equal(typeof SharedResourceMailbox, 'function');
  assert.equal(WEED.SharedResourceMailbox, SharedResourceMailbox);
  assert.equal(typeof ColliderFixture.forEach, 'function');
  assert.equal(WEED.ColliderFixture, ColliderFixture);
  assert.equal(typeof DEBUG_FLAGS.SHOW_JOINTS, 'number');
  assert.equal(ShapeType.Box, 0);
  assert.equal(typeof mixSeed, 'function');
  assert.equal(typeof mixSeed(1, 2), 'number');
  assert.equal(typeof saveGame, 'function');
  assert.equal(WEED.GameEngine, GameEngine);
  assert.equal(WEED.Query, Query);
  assert.equal(WEED.Box2d, Box2d);
  assert.equal(WEED.saveGame, saveGame);
  assert.equal(WEED.bindMovedBodies, undefined);
  assert.equal(WEED.collectSerializableEntities, undefined);
  assert.equal(WEED.AbstractWorker, undefined);
});
