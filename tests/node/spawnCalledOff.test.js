// A spawn called off in onSpawned (this.despawn() there) leaves nothing on its slot, as a despawn leaves nothing: a
// tween it started played on in the slot's next entity, and its light, caster and flash stayed active.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSaveWorld } from '../helpers/saveWorld.mjs';
import { GameObject } from '../../src/core/gameObject.js';
import { Transform } from '../../src/components/transform.js';
import { LightEmitter } from '../../src/components/lightEmitter.js';
import { ShadowCaster } from '../../src/components/shadowCaster.js';
import { FlashComponent } from '../../src/components/flashComponent.js';
import { LpcAnimComponent } from '../../src/components/lpcAnimComponent.js';
import { Tween } from '../../src/core/tween.js';

const config = { logic: { numberOfLogicWorkers: 1 }, tween: { maxTweens: 16 } };

test('a spawn called off in onSpawned: its tween does not move the slot\'s next entity, its light is off', async () => {
  let blocked = true; // the first one finds its place taken
  class Lamp extends GameObject {
    static components = [LightEmitter, ShadowCaster, FlashComponent];
    onSpawned() {
      if (!blocked) return;
      Tween.to(this.index, { x: 500 }, 1000);
      this.despawn();
    }
  }
  await buildSaveWorld([{ class: Lamp, pool: 1, live: 0 }], { config });
  assert.equal(GameObject._spawnAt(Lamp, { x: 10, y: 20 }, -1, false), -1, 'called off');
  for (const C of [Transform, LightEmitter, ShadowCaster, FlashComponent]) assert.equal(C.active[0], 0, C.name);

  blocked = false;
  assert.equal(GameObject._spawnAt(Lamp, { x: 10, y: 20 }, -1, false), 0, 'the same slot');
  Tween.tick(500);
  assert.equal(Transform.x[0], 10, 'the new lamp stays where it spawned');
});

test('a despawn turns a .lpc character\'s component off with the others', async () => {
  class Walker extends GameObject {
    static components = [LpcAnimComponent];
  }
  await buildSaveWorld([{ class: Walker, pool: 1, live: 1 }], { config });
  assert.equal(LpcAnimComponent.active[0], 1);
  Walker.despawn(0);
  assert.equal(LpcAnimComponent.active[0], 0);
});
