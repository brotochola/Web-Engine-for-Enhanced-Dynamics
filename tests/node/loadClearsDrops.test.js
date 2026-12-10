// A load despawns what is there, then spawns the saved entities. An onDespawned that spawns (an enemy drops a coin)
// put its coins into a class the load had already cleared: they stayed in the loaded world, beside the saved ones. A
// hot reload and a restart after a lost GPU clear every entity create() spawned, so they left a coin per enemy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSaveWorld, liveIndicesOf } from '../helpers/saveWorld.mjs';
import { GameObject } from '../../src/core/gameObject.js';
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
