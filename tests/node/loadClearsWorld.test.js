// What a load clears. It despawns what is there, then spawns the saved entities. An onDespawned that spawns (an enemy drops a coin)
// put its coins into a class the load had already cleared: they stayed in the loaded world, beside the saved ones. A
// hot reload and a restart after a lost GPU clear every entity create() spawned, so they left a coin per enemy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSaveWorld, liveIndicesOf } from '../helpers/saveWorld.mjs';
import { GameObject } from '../../src/core/gameObject.js';
import { Messages } from '../../src/core/messages.js';
import { popEntity } from '../../src/util/atomicFreeList.js';
import { tryPushSpawn } from '../../src/util/spawnCommandRing.js';
import { Transform } from '../../src/components/transform.js';
import { captureSavePayload, applySavePayloadToScene } from '../../src/core/save/saveGame.js';

for (const reload of [false, true]) {
  test(`the coins that the cleared enemies drop do not stay in the loaded world (${reload ? 'a hot reload' : 'a saved game'})`, async () => {
    class Coin extends GameObject {
      static serializable = true;
    }
    class Enemy extends GameObject {
      static serializable = true;
      onDespawned() {
        GameObject._spawnAt(Coin, { x: this.x, y: this.y }, -1, false);
      }
    }
    const { scene, logic } = await buildSaveWorld(
      [{ class: Coin, pool: 8, live: 1 }, { class: Enemy, pool: 4, live: 3 }],
      { config: { logic: { numberOfLogicWorkers: 1 } } }
    );
    const [coins, enemies] = [liveIndicesOf(Coin), liveIndicesOf(Enemy)];
    Transform.x[coins[0]] = 777;
    const payload = await captureSavePayload(scene, { staysPaused: true, allEntities: reload });

    await applySavePayloadToScene(scene, payload, { allTypes: reload });
    logic.processListUpdates();

    assert.equal(liveIndicesOf(Enemy).length, enemies.length);
    assert.deepEqual(liveIndicesOf(Coin).map((i) => Transform.x[i]), [777], 'the saved coin, and no other');
    assert.equal(GameObject.getPoolStats(Coin).available, 7);
    if (reload) assert.deepEqual(liveIndicesOf(Coin), coins, 'on its own index');
  });
}

for (const reload of [false, true]) {
  test(`what a custom worker's create() spawned is cleared like what the page's did (${reload ? 'a hot reload' : 'a saved game'})`, async () => {
    class Enemy extends GameObject {
      static serializable = true;
    }
    const { scene, logic } = await buildSaveWorld([{ class: Enemy, pool: 8, live: 2 }], { config: { logic: { numberOfLogicWorkers: 1 } } });
    const enemies = liveIndicesOf(Enemy);
    const payload = await captureSavePayload(scene, { staysPaused: true, allEntities: reload });

    // The scene loads again: its custom worker spawns its wave, as customWorkerHost.js spawnRemote sends it, and logic0
    // has not read the ring when the load comes.
    Enemy.despawnAll();
    for (let k = 0; k < 2; k++) {
      const i = popEntity(Enemy.freeListTop, Enemy.freeList, Enemy.startIndex);
      Messages.reserveGeneration(i);
      assert.ok(tryPushSpawn(Enemy.entityType, i, 5, 5, -1));
    }
    await applySavePayloadToScene(scene, payload, { allTypes: reload });
    logic._drainSpawnCommandRing(); // frame 1
    logic.processListUpdates();

    assert.equal(liveIndicesOf(Enemy).length, 2, 'the saved wave alone');
    if (reload) assert.deepEqual(liveIndicesOf(Enemy), enemies, 'each on its own index');
  });
}
