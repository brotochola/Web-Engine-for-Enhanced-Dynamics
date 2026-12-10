// A load and the compute layers' feeds. A layer with a compute shader reads the bodies of a list (layerFeed.js), which
// setLayer keeps with Collider.layerMask. A load wrote the mask and not the list: a loaded crate the player had set on
// fire burned no more, and one that had gone out still fed the fire, as did whatever took its slot after it died.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSaveWorld, liveIndicesOf } from '../helpers/saveWorld.mjs';
import { GameObject } from '../../src/core/gameObject.js';
import { Layer } from '../../src/core/layer.js';
import { Collider } from '../../src/components/collider.js';
import { visitColliderFeed } from '../../src/util/layerFeed.js';
import { captureSavePayload, applySavePayloadToScene } from '../../src/core/save/saveGame.js';

const BUILT_IN = { decals: {}, castedShadows: {}, entities: {}, lighting: {} };
const FIRE = { fire: { shader: { fragment: 'f', compute: 's', maxBodies: 8 } } };

class Crate extends GameObject {
  static serializable = true;
  static components = [Collider];
  static startsBurning = false;
  onSpawned() {
    this.collider.radius = 5;
    this.setLayer(Crate.startsBurning ? 'fire' : 'entities');
  }
}

const burning = () => {
  const out = [];
  visitColliderFeed(Layer.getId('fire'), (i) => out.push(i));
  return out;
};

for (const startsBurning of [false, true]) {
  test(`a crate spawned ${startsBurning ? 'on fire and put out' : 'cold and set on fire'}: the fire has it after a load as before`, async () => {
    Crate.startsBurning = startsBurning;
    const { scene, logic } = await buildSaveWorld([{ class: Crate, pool: 4, live: 0 }], { config: { logic: { numberOfLogicWorkers: 1 } } });
    Layer.reset();
    Layer.initializeFromConfig(FIRE, BUILT_IN, true);
    try {
      const i = GameObject._spawnAt(Crate, { x: 1, y: 2 }, -1, false);
      logic.processListUpdates();
      GameObject._instanceOf(Crate, i).setLayer(startsBurning ? 'entities' : 'fire');
      const before = burning().length;
      assert.equal(before, startsBurning ? 0 : 1);
      const payload = await captureSavePayload(scene, { staysPaused: true });

      await applySavePayloadToScene(scene, payload, {});
      logic.processListUpdates();
      const loaded = liveIndicesOf(Crate);
      assert.equal(loaded.length, 1);
      assert.deepEqual(burning(), startsBurning ? [] : loaded);

      Crate.despawnAll();
      assert.deepEqual(burning(), [], 'and nothing when it is gone');
    } finally {
      Layer.reset();
    }
  });
}
