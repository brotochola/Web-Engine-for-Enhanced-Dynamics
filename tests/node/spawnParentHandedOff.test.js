// A child set up by another thread than the one that spawns it: `parent` crosses as the parent's index. The entity itself
// went into the message: every field of it cloned for the one number the other side reads, and a field that cannot be
// cloned (a function: a callback, a closure) made the spawn throw, its slot taken for good.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSaveWorld } from '../helpers/saveWorld.mjs';
import { GameObject } from '../../src/core/gameObject.js';
import { Scene } from '../../src/core/scene.js';
import { Transform } from '../../src/components/transform.js';

class Ship extends GameObject {
  constructor(...args) {
    super(...args);
    this.onHit = () => this.index; // a closure, as any game's class may hold
  }
}
/** Set up by logic1. */
class Gunner extends GameObject {
  static forceProcessOnLogicWorker = 1;
}

async function world() {
  const { scene, logic } = await buildSaveWorld(
    [{ class: Ship, pool: 2, live: 1 }, { class: Gunner, pool: 2, live: 0 }],
    { config: { logic: { numberOfLogicWorkers: 2 } } },
  );
  logic.totalLogicWorkers = 2;
  const toLogic1 = [];
  logic.sendDataToWorker = (to, m) => {
    assert.equal(to, 'logic1');
    toLogic1.push(structuredClone(m));
    return true;
  };
  scene.workers.logicWorkers = [null, { postMessage: (m) => toLogic1.push(structuredClone(m)) }];
  scene._warnedNotInScene = new Set();
  const setUpOnLogic1 = () => {
    logic.workerIndex = 1;
    try {
      for (const m of toLogic1.splice(0)) logic.handleCustomMessage(m);
    } finally {
      logic.workerIndex = 0;
    }
  };
  const ship = GameObject._instanceOf(Ship, [0, 1].find((i) => Transform.active[i] === 1));
  return { scene, ship, toLogic1, setUpOnLogic1 };
}

test('a logic worker\'s spawn({ parent: this }) of a class pinned to another one', async () => {
  const { ship, toLogic1, setUpOnLogic1 } = await world();
  const config = { parent: ship, localX: 5 };
  const i = GameObject._spawnAt(Gunner, config, -1, false);
  assert.equal(toLogic1[0].spawnConfig.parent, ship.index);
  assert.equal(config.parent, ship, 'the caller\'s config is as it was');
  setUpOnLogic1();
  assert.equal(Transform.active[i], 1);
  assert.equal(Transform.parent[i], ship.index);
});

test('the page\'s spawn({ parent: entity })', async () => {
  const { scene, ship, setUpOnLogic1 } = await world();
  scene._spawnBatchOpen = false;
  const i = Scene.prototype._spawnFromPage.call(scene, Gunner, { parent: ship, localX: 5 });
  setUpOnLogic1();
  assert.equal(Transform.parent[i], ship.index);

  // In create(), one that logic0 sets up: its other keys go with the drain's message.
  Object.assign(scene, { _spawnBatchOpen: true, _createSpawnExtras: [], _createLogic0Spawns: 0 });
  Scene.prototype._spawnFromPage.call(scene, Gunner, { parent: ship, localX: 5, forceProcessOnLogicWorker: 0 });
  assert.equal(structuredClone(scene._createSpawnExtras)[0].spawnConfig.parent, ship.index);
});
