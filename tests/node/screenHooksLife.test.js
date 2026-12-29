// onScreenEnter / onScreenExit follow the entity's life, not its slot, and not the worker that ticks it. Each logic
// worker kept its own "was on screen" for every slot, for the whole scene: an entity spawned on screen in the slot of
// one that died there was never told onScreenEnter, and one whose ticks moved to another worker (they do as entities of
// its class come and go) was told it twice, or told an exit from where it had left long ago.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSaveWorld } from '../helpers/saveWorld.mjs';
import { cloneWorker, quietly } from '../bench/workerHarness.mjs';
import { GameObject } from '../../src/core/gameObject.js';
import { Transform } from '../../src/components/transform.js';
import { CameraInOutListener } from '../../src/components/cameraInOutListener.js';
import { Camera } from '../../src/core/camera.js';

const POOL = 4;
const ON = 100;
const OFF = 5000;
let told = [];

class Enemy extends GameObject {
  static components = [CameraInOutListener];
  onScreenEnter() {
    told.push(`enter ${this.index}`);
  }
  onScreenExit() {
    told.push(`exit ${this.index}`);
  }
}

/** A camera at the origin over 800 x 600, `workers` logic workers with the scene's buffers, no Enemy alive. */
async function world(workers) {
  const { scene, logic } = await buildSaveWorld([{ class: Enemy, pool: POOL, live: 0 }], { config: { logic: { numberOfLogicWorkers: workers } } });
  Camera._data = new Float32Array(32);
  Camera._data[0] = 1;
  Camera._canvasWidth = 800;
  Camera._canvasHeight = 600;
  told = [];
  const copies = [];
  for (let w = 0; w < workers; w++) {
    const copy = cloneWorker(logic);
    copy.workerIndex = w;
    copy.totalLogicWorkers = workers;
    // As initialize() binds it, from the scene's shared buffers.
    copy.previousScreenVisibility = new Uint8Array(scene.buffers.screenVisibilityData || POOL);
    // Each with the types' loops and lists of its own.
    copy.screenTypes = [];
    await quietly(() => copy.createGameObjectInstances());
    copies.push(copy);
  }
  logic.previousScreenVisibility = copies[0].previousScreenVisibility; // the worker the spawns run on
  const look = () => {
    for (const w of copies) {
      w._listOwnEntities();
      w._runScreenTypes(Transform.active);
    }
  };
  return { look };
}

const spawnAt = (x) => GameObject._spawnAt(Enemy, { x, y: 100 }, -1, false);

test('an enemy spawned on screen in the slot of one that died on screen is told onScreenEnter', async () => {
  const { look } = await world(1);
  const first = spawnAt(ON);
  look();
  look();
  assert.deepEqual(told, [`enter ${first}`]);
  Enemy.despawn(first);
  look();
  assert.equal(spawnAt(ON), first, 'the same slot');
  look();
  assert.deepEqual(told, [`enter ${first}`, `enter ${first}`]);
});

test('with two logic workers each enemy is told each change once', async () => {
  const { look } = await world(2);
  const all = [spawnAt(ON), spawnAt(ON), spawnAt(ON), spawnAt(ON)].sort((a, b) => a - b);
  look();
  assert.deepEqual(told.sort(), all.map((i) => `enter ${i}`));
  told = [];
  for (const i of all.slice(0, 3)) Enemy.despawn(i);
  look();
  look();
  assert.deepEqual(told, [], 'the last one never left the screen');
  Transform.x[all[3]] = OFF;
  look();
  look();
  assert.deepEqual(told, [`exit ${all[3]}`]);
});

test('an enemy that despawned in its tick is told nothing', async () => {
  const { look } = await world(1);
  const i = spawnAt(ON);
  look();
  told = [];
  Transform.x[i] = OFF;
  Enemy.despawn(i);
  globalThis.self.logicWorker.checkScreenVisibility(i, null); // what follows a tick
  assert.deepEqual(told, []);
});
