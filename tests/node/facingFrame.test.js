import { test } from 'node:test';
import assert from 'node:assert/strict';

import { DirectionalSprite } from '../../src/components/directionalSprite.js';
import { LightEmitter } from '../../src/components/lightEmitter.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { Transform } from '../../src/components/transform.js';
import { GameObject } from '../../src/core/gameObject.js';
import { buildDirectionTable } from '../../src/core/spriteDirections.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { fillLogicOwners } from '../../src/util/logicOwner.js';
import { bindPoseColumns, loadWorker, quietly } from '../bench/workerHarness.mjs';
import { installAtlas } from '../helpers/atlas.mjs';
import { buildPoolScene } from '../helpers/poolScene.mjs';

// The facings through the frame that a game runs: the types as createGameObjectInstances() lists them, then update().
// (The other tests of the pass hand it types they wrote themselves.) An entity that walks to the right is drawn walking
// to the right after one frame, whichever way its type ticks, on the worker that owns it and on no other.

const POOL = 40;
const ANIMS = ['walk_up', 'walk_left', 'walk_down', 'walk_right'];
const components = [RigidBody, SpriteRenderer, DirectionalSprite];
let heard = [];

/** Ticks every frame. */
class Walker extends GameObject {
  static components = components;
  tick() {}
}
/** Has no tick(). */
class Statue extends GameObject {
  static components = components;
}
/** Ticks by its class. */
class Flock extends GameObject {
  static components = components;
  static tickAll() {}
}
/** Ticks every third frame, and turns when it ticks. */
class Slug extends GameObject {
  static components = components;
  static tickInterval = 3;
  tick() {}
}
/** Hears that it turned. */
class Sentry extends GameObject {
  static components = components;
  tick() {}
  onDirectionChanged(direction) {
    heard.push([this.index, direction]);
  }
}
const CLASSES = [Walker, Statue, Flock, Slug, Sentry];
const ENTITIES = CLASSES.length * POOL;

/** The scene that every worker of a run shares: all walking to the right, drawn as if they walked down. */
function buildScene(workers) {
  const scene = buildPoolScene({ entities: ENTITIES });
  for (const C of [RigidBody, DirectionalSprite]) C.initializeArrays(new SharedArrayBuffer(C.getBufferSize(ENTITIES)), ENTITIES);
  LightEmitter.clearArrays();
  bindPoseColumns(ENTITIES);
  RigidBody.vx.fill(0); // they stand while they are set up
  DirectionalSprite._tables = [];
  SpriteSheetRegistry.clearForSceneUnload();
  installAtlas(
    { animations: {}, sheets: { civil: { animations: Object.fromEntries(ANIMS.map((name) => [name, 1])) } } },
    { civil: { directions: buildDirectionTable('civil', { walk: { up: 'walk_up', left: 'walk_left', down: 'walk_down', right: 'walk_right' } }, ANIMS) } }
  );
  const sheet = SpriteSheetRegistry.getSpritesheetId('civil');
  GameObject.nextTick = new Uint16Array(ENTITIES);
  GameObject.typeListVersions = new Int32Array(new SharedArrayBuffer(4 * CLASSES.length));
  GameObject.forceProcessOnLogicWorker = null;
  GameObject.entityTypeHasForcedLogicWorker = null;
  GameObject._logicOwner = new Uint8Array(ENTITIES);
  CLASSES.forEach(({ tickInterval }, type) => fillLogicOwners(GameObject._logicOwner, 0, type * POOL, POOL, workers, tickInterval ?? 1));
  for (let i = 0; i < ENTITIES; i++) {
    Transform.entityType[i] = Math.floor(i / POOL);
    RigidBody.active[i] = 1;
    SpriteRenderer.active[i] = 1;
    SpriteRenderer.scaleX[i] = SpriteRenderer.scaleY[i] = 1;
    SpriteRenderer.spritesheetId[i] = sheet;
    DirectionalSprite.resetRow(i);
    DirectionalSprite.setGroup(i, 'walk');
    DirectionalSprite.setFacingFrom(i, 'velocity');
  }
  RigidBody.vx.fill(60);
  return scene;
}

/** The logic worker as worker `index` of `workers`, with the scene's types. */
async function workerOf(scene, workers, index) {
  const lw = await loadWorker('logicWorker.js', 'logicWorker');
  lw.config = { ...scene.config, logic: { staggeredUpdates: true } };
  lw.globalEntityCount = ENTITIES;
  lw.gameObjects = new Array(ENTITIES).fill(null);
  lw.totalLogicWorkers = workers;
  lw.workerIndex = index;
  for (const lists of ['nonDecimatedTypes', 'decimatedTypes', 'tickAllTypes', 'tickAllBucketTypes', 'directionalTypes', 'animEndTypes', 'screenTypes']) lw[lists] = [];
  for (const other of ['_drainSpawnCommandRing', 'processListUpdates', 'sendListUpdatesToLogic0']) lw[other] = () => {};
  lw.registeredClasses = CLASSES.map((C, type) => {
    globalThis.self[C.name] = C;
    return { name: C.name, poolSize: POOL, startIndex: type * POOL, endIndex: (type + 1) * POOL, entityType: type };
  });
  GameObject._liveOwner = workers > 1 ? new Uint8Array(ENTITIES) : null;
  await quietly(() => lw.createGameObjectInstances());
  // The worker found the pools empty; everyone was born before its first frame.
  Transform.active.fill(1);
  if (workers > 1) GameObject._logicOwner.forEach((owner, i) => { GameObject._liveOwner[i] = owner + 1; });
  return lw;
}

for (const workers of [1, 2, 3]) {
  test(`who walks to the right is drawn so after a frame, on its own worker of ${workers}`, async () => {
    const scene = buildScene(workers);
    const right = ANIMS.indexOf('walk_right');
    const down = ANIMS.indexOf('walk_down');
    const { animationState } = SpriteRenderer;
    assert.ok(animationState.every((drawn) => drawn === down), 'all look down at the start');
    heard = [];
    for (let index = 0; index < workers; index++) {
      const lw = await workerOf(scene, workers, index);
      const before = animationState.slice();
      // The slow type turns a third of its entities a frame.
      for (let frame = 0; frame < Slug.tickInterval; frame++) {
        lw.frameNumber = frame;
        lw.update(16.67, 1, false);
        if (frame === 0) {
          for (let i = 0; i < ENTITIES; i++) {
            if (CLASSES[Transform.entityType[i]] === Slug) continue;
            const itsOwn = GameObject._logicOwner[i] === index;
            assert.equal(animationState[i], itsOwn ? right : before[i], `${CLASSES[Transform.entityType[i]].name} ${i}, worker ${index}`);
          }
        }
      }
    }
    assert.ok(animationState.every((drawn) => drawn === right), 'all of them, the slow ones too');
    const sentries = Array.from({ length: POOL }, (_, k) => CLASSES.indexOf(Sentry) * POOL + k);
    assert.deepEqual(heard.map(([i]) => i).sort((a, b) => a - b), sentries, 'each hears it once');
    assert.ok(heard.every(([, direction]) => direction === 'right'));
  });
}
