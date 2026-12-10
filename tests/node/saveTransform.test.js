// What a load makes of Transform's columns that mean something to the scene they load into: the angle, which a save
// holds as rotC and rotS only, and the type id, the class's place in the scene's `static entities`. The world is the save kernel's (tests/helpers/saveWorld.mjs): a real logic worker as
// logic0, the shipped capture, codec and load.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSaveWorld, liveIndicesOf } from '../helpers/saveWorld.mjs';
import { GameObject } from '../../src/core/gameObject.js';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { captureSavePayload, applySavePayloadToScene, encodeSave, decodeSave } from '../../src/core/save/saveGame.js';

const opts = { config: { logic: { numberOfLogicWorkers: 1 } } };

const saved = async (scene, options) => decodeSave(await encodeSave(await captureSavePayload(scene, { staysPaused: true, ...options })));

class Windmill extends GameObject {
  static serializable = true;
}
class Ramp extends GameObject {
  static serializable = true;
  static components = [RigidBody, Collider];
}

for (const reload of [false, true]) {
  test(`a load brings an entity's angle back, with its cosine and sine (${reload ? 'a hot reload' : 'a saved game'})`, async () => {
    const { scene } = await buildSaveWorld([{ class: Windmill, pool: 4, live: 1 }, { class: Ramp, pool: 4, live: 1 }], opts);
    for (const C of [Windmill, Ramp]) GameObject._instanceOf(C, liveIndicesOf(C)[0]).rotation = -0.5;

    const payload = await saved(scene, { allEntities: reload });
    for (const C of [Windmill, Ramp]) C.despawnAll();
    await applySavePayloadToScene(scene, payload, { allTypes: reload });

    // The ramp's body is made at this angle (weedjsPost.js createBodyForEntity), so it came back flat.
    for (const C of [Windmill, Ramp]) {
      const i = liveIndicesOf(C)[0];
      assert.equal(Transform.rotation[i], -0.5, C.name);
      assert.equal(Transform.rotC[i], Math.fround(Math.cos(-0.5)));
      assert.equal(Transform.rotS[i], Math.fround(Math.sin(-0.5)));
    }
  });
}

test('a save loads into a scene whose entity list changed: each entity is still of its class', async () => {
  class Crate extends GameObject {
    static serializable = true;
  }
  class Enemy extends GameObject {
    static serializable = true;
  }
  class Tree extends GameObject {}
  const before = await buildSaveWorld([{ class: Crate, pool: 4, live: 2 }, { class: Enemy, pool: 4, live: 2 }], opts);
  const payload = await saved(before.scene);

  // The game's update put trees first: every class after them has another type id.
  const after = await buildSaveWorld([Tree, Crate, Enemy].map((C) => ({ class: C, pool: 4, live: 0 })), opts);
  assert.equal((await applySavePayloadToScene(after.scene, payload)).restored, 4);
  for (const C of [Crate, Enemy]) {
    for (const i of liveIndicesOf(C)) {
      assert.equal(GameObject.is(i, C), true, `${C.name} ${i} is a ${GameObject.classByType[Transform.entityType[i]]?.name}`);
    }
    assert.equal(C.despawn(liveIndicesOf(C)[0]), true);
  }
});
