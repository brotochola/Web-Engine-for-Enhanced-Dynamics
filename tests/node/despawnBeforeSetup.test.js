// An entity despawned before the logic worker that owns it has set it up: its spawn is called off. The spawn and the
// despawn travel by different roads (a spawn with more than x and y, or one pinned to another worker, by message; the
// despawn by the ring logic0 drains), so the despawn came first, found nothing alive and was lost: the entity appeared
// a moment later and lived for good. The despawn carries the life it is for, so a late one never takes the slot's next
// entity. Here logic0 is the real worker, the page's spawn and despawn are the scene's, and the test plays logic1.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSaveWorld, liveIndicesOf } from '../helpers/saveWorld.mjs';
import { GameObject } from '../../src/core/gameObject.js';
import { Scene } from '../../src/core/scene.js';
import { Transform } from '../../src/components/transform.js';
import { Messages } from '../../src/core/messages.js';

const POOL = 4;

/** A pool of C with none alive, its page (spawn, despawn) and its logic workers' queues (deliver). */
async function worldOf(C) {
  const { scene, logic } = await buildSaveWorld([{ class: C, pool: POOL, live: 0 }], { config: { logic: { numberOfLogicWorkers: 2 } } });
  logic.totalLogicWorkers = 2;
  const queues = [[], []];
  const portTo = (w) => ({ postMessage: (m) => queues[w].push(structuredClone(m)) });
  scene.workers.logicWorkers = [portTo(0), portTo(1)];
  scene._warnedNotInScene = new Set();
  scene._spawnBatchOpen = false;
  logic.sendDataToWorker = (to, m) => {
    queues[+to.slice(5)].push(structuredClone(m));
    return true;
  };
  return {
    logic,
    spawnFromPage: (config) => Scene.prototype._spawnFromPage.call(scene, C, config),
    despawnFromPage: (i) => Scene.prototype._despawnFromPage.call(scene, i),
    /** Logic worker w reads its port. */
    deliver(w) {
      logic.workerIndex = w;
      try {
        for (const m of queues[w].splice(0)) logic.handleCustomMessage(m);
      } finally {
        logic.workerIndex = 0;
      }
    },
    drainRing: () => logic._drainSpawnCommandRing(),
  };
}

const freeSlots = (C) => GameObject.getPoolStats(C).available;

test('the page spawns an entity and despawns it at once; logic0 reads the despawn first', async () => {
  const told = [];
  class Crate extends GameObject {
    onSpawned() {
      told.push('onSpawned');
    }
    onDespawned() {
      told.push('onDespawned');
    }
  }
  const w = await worldOf(Crate);
  const i = w.spawnFromPage({ x: 1, y: 2, hp: 5 });
  w.despawnFromPage(i);
  w.drainRing();
  w.deliver(0);
  assert.equal(Transform.active[i], 0);
  assert.deepEqual(told, [], 'it never was');
  assert.equal(freeSlots(Crate), POOL, 'its slot is free again');
  w.logic.processListUpdates();
  assert.deepEqual(liveIndicesOf(Crate), []);

  const next = w.spawnFromPage({ x: 1, y: 2, hp: 5 });
  w.deliver(0);
  w.drainRing();
  assert.equal(Transform.active[next], 1, 'the next spawn of the slot is not called off');
});

test('a logic worker spawns an entity pinned to another one and despawns it at once', async () => {
  class Boss extends GameObject {
    static forceProcessOnLogicWorker = 1;
  }
  const w = await worldOf(Boss);
  const boss = GameObject._spawnAt(Boss, { x: 1, y: 2 }, -1, true);
  boss.despawn();
  w.deliver(1);
  assert.equal(Transform.active[boss.index], 0);
  assert.equal(freeSlots(Boss), POOL);

  const i = GameObject._spawnAt(Boss, { x: 1, y: 2 }, -1, false);
  assert.equal(Boss.despawn(i), true, 'by index too');
  assert.equal(Boss.despawn(i), false, 'once');
  w.deliver(1);
  assert.equal(Transform.active[i], 0);
  assert.equal(freeSlots(Boss), POOL);
});

test('its messages are dropped and the child linked to it is an orphan', async () => {
  class Cart extends GameObject {}
  const w = await worldOf(Cart);
  const cart = w.spawnFromPage({ hp: 1 });
  const wheel = w.spawnFromPage({ parent: cart });
  const stamp = Messages.spawnGen[cart];
  const life = Transform.life[cart];
  w.despawnFromPage(cart);
  w.drainRing();
  assert.equal(GameObject.send('hello', cart), false, 'nobody to send to');
  w.deliver(0);
  assert.equal(w.logic._pendingFate(cart, stamp | 0x10000, false), 0, 'a message stamped before it is dropped');
  assert.notEqual(Transform.life[cart], life, 'its life ended');
  assert.equal(Transform.active[wheel], 1);
});

test('a despawn that arrives after its entity died does not take the slot\'s next entity', async () => {
  class Crate extends GameObject {}
  const w = await worldOf(Crate);
  const i = w.spawnFromPage({ hp: 1 });
  w.deliver(0);
  w.despawnFromPage(i); // on its way
  GameObject._despawnAt(Crate, i, null); // and its own tick ends it first
  const next = w.spawnFromPage({ hp: 2 });
  assert.equal(next, i, 'the slot, taken again');
  w.drainRing();
  w.deliver(0);
  assert.equal(Transform.active[next], 1, 'reserved when the late despawn came');

  w.despawnFromPage(i);
  GameObject._despawnAt(Crate, i, null);
  assert.equal(GameObject._spawnAt(Crate, { x: 0, y: 0 }, -1, false), i);
  w.drainRing();
  assert.equal(Transform.active[i], 1, 'live when the late despawn came');
});

test('two entities despawn the same one in a frame, and the page spawns into its slot between them: the new one lives', async () => {
  class Enemy extends GameObject {}
  const w = await worldOf(Enemy);
  const i = w.spawnFromPage({ hp: 1 });
  w.deliver(0);
  assert.equal(Enemy.despawn(i), true, "one tower's shot");
  const next = w.spawnFromPage({ hp: 2 });
  assert.equal(next, i, 'the slot, taken again');
  assert.equal(Enemy.despawn(i), false, "the other tower's, whose list still has it");
  GameObject._instanceOf(Enemy, i).despawn(); // and by its instance
  w.deliver(0);
  assert.equal(Transform.active[next], 1);
  assert.equal(freeSlots(Enemy), POOL - 1);
});

test('called off in the moment it goes live: despawned there, once', async () => {
  const told = [];
  class Crate extends GameObject {
    onDespawned() {
      told.push(this.index);
    }
  }
  const w = await worldOf(Crate);
  const i = w.spawnFromPage({ hp: 1 });
  // The other thread's despawn falls between the setup's last look and the generation's move to live.
  const { isCalledOff } = Messages;
  Messages.isCalledOff = (index) => {
    const off = isCalledOff.call(Messages, index);
    if (w.logic.workerIndex === 0 && Transform.x[index] === 7) Messages.callOffSpawn(index);
    return off;
  };
  try {
    Crate.prototype.onSpawned = function () {
      this.x = 7;
    };
    w.deliver(0);
  } finally {
    Messages.isCalledOff = isCalledOff;
  }
  assert.deepEqual(told, [i]);
  assert.equal(Transform.active[i], 0);
  assert.equal(freeSlots(Crate), POOL);
  assert.equal(Messages.spawnGen[i] & 3, 0);
});
