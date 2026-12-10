// Type.despawnAll() gives back the slots it despawned and no other: not one the page (or another worker) took from the
// pool and has not set up yet, not one an onDespawned spawned into, and none twice. It made the whole free list again,
// so such a slot was alive and free at once, and a later spawn overwrote the living entity.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSaveWorld, liveIndicesOf } from '../helpers/saveWorld.mjs';
import { GameObject } from '../../src/core/gameObject.js';
import { Scene } from '../../src/core/scene.js';
import { Transform } from '../../src/components/transform.js';
import { popFreeIndex, pushFreeIndex, pushFreeSet, resetFreeList, getFreeListCount } from '../../src/util/atomicFreeList.js';

const POOL = 8;

const buildWorld = (entries) => buildSaveWorld(entries, { config: { logic: { numberOfLogicWorkers: 1 } } });
const spawnHere = (C) => GameObject._spawnAt(C, { x: 0, y: 0 }, -1, false);

/** Spawn C here until its pool is full: the indices it gave, in order. */
function fillPool(C) {
  const got = [];
  const warn = console.warn;
  console.warn = () => {};
  try {
    for (let i = spawnHere(C); i >= 0; i = spawnHere(C)) got.push(i);
  } finally {
    console.warn = warn;
  }
  return got;
}

test('Ball.despawnAll() then Ball.spawn() from the page: the new entity\'s slot is not given to a later spawn', async () => {
  class Ball extends GameObject {}
  const { scene, logic } = await buildWorld([{ class: Ball, pool: POOL, live: 3 }]);
  scene._warnedNotInScene = new Set();
  scene._spawnBatchOpen = false;
  const posted = [];
  scene.workers.logicWorkers[0].postMessage = (m) => posted.push(structuredClone(m));

  Scene.prototype._despawnAllFromPage.call(scene, 'Ball');
  const wave = [1, 2].map((hp) => Scene.prototype._spawnFromPage.call(scene, Ball, { x: 5, y: 6, hp }));
  for (const m of posted) logic.handleCustomMessage(m);
  logic.processListUpdates();

  assert.deepEqual(liveIndicesOf(Ball), [...wave].sort((a, b) => a - b), 'the old wave gone, the new one in');
  assert.equal(GameObject.getPoolStats(Ball).available, POOL - wave.length);
  const later = fillPool(Ball);
  assert.equal(new Set([...wave, ...later]).size, POOL, 'every slot once');
  assert.equal(later.length, POOL - wave.length);
  assert.equal(Transform.x[wave[0]], 5, 'and the new wave is where it spawned');
});

test('an entity spawned by an onDespawned during despawnAll keeps its slot', async () => {
  class Wreck extends GameObject {}
  class Car extends GameObject {
    onDespawned() {
      if (made.length < 1) made.push(spawnHere(Car)); // the mechanic's new car, from a free slot
    }
  }
  const made = [];
  await buildWorld([{ class: Car, pool: POOL, live: 2 }, { class: Wreck, pool: 2, live: 0 }]);
  const before = liveIndicesOf(Car);
  Car.despawnAll();
  const [car] = made;
  assert.ok(!before.includes(car));
  const alive = Transform.active[car] === 1; // despawned too when its slot comes after: one or the other, never both
  const later = fillPool(Car);
  assert.equal(new Set(later).size, later.length, 'no slot twice');
  assert.equal(later.includes(car), !alive);
  assert.equal(later.length, alive ? POOL - 1 : POOL);
});

test('an onDespawned that calls its own class\'s despawnAll: one despawn each, no endless recursion', async () => {
  const told = [];
  class Boss extends GameObject {
    onDespawned() {
      told.push(this.index);
      Boss.despawnAll();
    }
  }
  await buildWorld([{ class: Boss, pool: POOL, live: 4 }]);
  const live = liveIndicesOf(Boss);
  Boss.despawn(live[1]);
  assert.deepEqual([...told].sort((a, b) => a - b), live, 'each told once');
  const later = fillPool(Boss);
  assert.deepEqual([...later].sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7]);
});

test('an onDespawned that calls another class\'s despawnAll: both leave the active list', async () => {
  class Turret extends GameObject {}
  class Ship extends GameObject {
    onDespawned() {
      Turret.despawnAll();
    }
  }
  await buildWorld([{ class: Ship, pool: POOL, live: 4 }, { class: Turret, pool: POOL, live: 3 }]);
  assert.equal(GameObject.activeEntitiesData[0], 7);
  assert.equal(Ship.despawnAll(), 4);
  assert.equal(GameObject.activeEntitiesData[0], 0, 'no dead entity in the list');
  assert.equal(GameObject.getPoolStats(Ship).available, POOL);
  assert.equal(GameObject.getPoolStats(Turret).available, POOL);
});

test('pushFreeSet: the slots on top of what is free, interleaved, both list widths', () => {
  for (const wide of [false, true]) {
    const n = 20;
    const start = 100;
    const top = new Int32Array(wide ? 4 : 2);
    const links = wide ? new Uint32Array(n) : new Uint16Array(n);
    resetFreeList(top, links, n, 8);
    const fresh = Array.from({ length: n }, () => popFreeIndex(top, links, start));
    assert.equal(popFreeIndex(top, links, start), -1);
    pushFreeSet(top, links, new Set(fresh), n, start);
    assert.equal(getFreeListCount(top), n);
    assert.deepEqual(Array.from({ length: n }, () => popFreeIndex(top, links, start)), fresh, 'a whole pool: a fresh list');

    pushFreeIndex(top, links, 107, start);
    pushFreeSet(top, links, new Set([100, 103, 108]), n, start);
    assert.equal(getFreeListCount(top), 4);
    const got = [];
    for (let i = popFreeIndex(top, links, start); i >= 0; i = popFreeIndex(top, links, start)) got.push(i);
    assert.deepEqual(got, [103, 108, 100, 107]);
  }
});
