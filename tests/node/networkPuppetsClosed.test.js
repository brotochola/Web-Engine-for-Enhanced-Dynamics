// On a network client, once create() is over, which entities of a class with networkSync there are is the host's to say:
// spawn(), despawn() and despawnAll() of one there do nothing and say so, on any thread, and the host's word does it all.
import test from 'node:test';
import assert from 'node:assert/strict';

import { buildSaveWorld, liveIndicesOf } from '../helpers/saveWorld.mjs';
import { GameObject } from '../../src/core/gameObject.js';
import { Scene } from '../../src/core/scene.js';
import { bindNetworkTicks, closeNetworkPuppets } from '../../src/core/network/netSync.js';
import { resetEngineModules } from '../../src/util/engineModuleReset.js';

const POOL = 8;

for (const workers of [1, 3]) {
  test(`with ${workers} logic worker(s)`, async (t) => {
    class Tank extends GameObject {
      static networkSync = true;
    }
    class Mark extends GameObject {} // this page's own
    const { scene, logic } = await buildSaveWorld([{ class: Tank, pool: POOL, live: 3 }, { class: Mark, pool: POOL, live: 3 }], {
      config: { logic: { numberOfLogicWorkers: workers } },
    });
    const said = t.mock.method(console, 'warn', () => {});
    const tanks = liveIndicesOf(Tank);
    assert.equal(tanks.length, 3);
    bindNetworkTicks([Tank, Mark], {});
    closeNetworkPuppets();
    try {
      assert.equal(GameObject._spawnAt(Tank, { x: 0, y: 0 }, -1, false), -1);
      GameObject.despawn(tanks[0]);
      assert.equal(Tank.despawnAll(), 0);
      assert.deepEqual(liveIndicesOf(Tank), tanks, 'here');
      for (const call of ['spawn', 'despawn', 'despawnAll']) {
        const words = said.mock.calls.map((c) => c.arguments.join(' ')).filter((s) => s.includes(`Tank.${call}() on a client`));
        assert.equal(words.length, 1, `${call}: ${words}`);
        assert.match(words[0], call === 'spawn' ? / is spawned on the host/ : / is despawned on the host/);
      }

      // The page's and another worker's despawnAll come to logic0 as a message.
      scene.workers.logicWorkers[0].postMessage = (message) => logic.handleCustomMessage(structuredClone(message));
      Scene.prototype._despawnAllFromPage.call(scene, Tank);
      assert.deepEqual(liveIndicesOf(Tank), tanks, 'from another thread');

      GameObject._puppetHand = true; // the host's word
      GameObject.despawn(tanks[1]);
      GameObject._puppetHand = false;
      assert.deepEqual(liveIndicesOf(Tank), [tanks[0], tanks[2]]);

      assert.equal(Mark.despawnAll(), 3, 'a class that does not travel is as ever');
      assert.deepEqual(liveIndicesOf(Mark), []);
    } finally {
      resetEngineModules([], [], null);
    }
    assert.equal(GameObject._puppetsClosed, false);
  });
}
