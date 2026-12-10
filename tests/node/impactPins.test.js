import test from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker } from '../bench/workerHarness.mjs';
import { buildSaveWorld, liveIndicesOf } from '../helpers/saveWorld.mjs';
import { Transform } from '../../src/components/transform.js';
import { GameObject } from '../../src/core/gameObject.js';
import { BulletPool } from '../../src/core/bulletPool.js';
import { bindEntityIdWidth } from '../../src/util/entityIdWidth.js';
import { IMPACT_FLOATS, bindImpactRing, impactRingBytes, publishImpacts } from '../../src/util/impactRing.js';

// N-129: processImpacts sent each impact to the logic worker targetId % workers, where ticks and collision callbacks
// honour GameObject.forceProcessOnLogicWorker: a pinned entity was shot on a worker that does not tick it. And the
// impacts were one batch the particle worker overwrote each frame: a logic worker that missed a particle frame lost
// its impacts. Now a ring (impactRing.js) each logic worker reads from where it stopped.

const MAX_IMPACTS = 64;

/** Bind `worker` to a fresh impact ring, as its init binds it. Returns the ring's writer side. */
function bindRing(worker) {
  const buffer = new SharedArrayBuffer(impactRingBytes(MAX_IMPACTS));
  worker._impactRing = bindImpactRing(buffer, MAX_IMPACTS);
  worker._impactData = worker._impactRing.data;
  worker._impactMask = worker._impactRing.mask;
  worker._impactRead = Atomics.load(worker._impactRing.header, 0);
  worker._impactsLostWarned = false;
  return bindImpactRing(buffer, MAX_IMPACTS);
}

/** The real logic worker on a fresh impact ring, and the ring's writer side. */
async function ringWorker() {
  const worker = await loadWorker('logicWorker.js', 'logicWorker');
  // E-528: an impact reads its target's entity type (a static onGotShot); every target here is type 0, with none.
  // Room for every target id the tests shoot (up to 50): an id past the columns reads no type, and hears nothing.
  Transform.initializeArrays(new SharedArrayBuffer(Transform.getBufferSize(64)), 64);
  Transform.active.fill(1);
  return { worker, ring: bindRing(worker) };
}

/** A particle frame's impacts on `targets` (damage 10 + k), published as the particle worker publishes them. */
function particleFrame(ring, targets, damage0 = 10) {
  const src = new Float32Array(targets.length * IMPACT_FLOATS);
  targets.forEach((id, k) => src.set([id, damage0 + k, 1, 2, 99, 3], k * IMPACT_FLOATS));
  publishImpacts(ring, src, targets.length, Transform.life);
}

/** Every shot a poll of `worker` runs, as [entity, damage], with every target listening. */
function poll(worker, workerIndex, totalWorkers, ids) {
  worker.workerIndex = workerIndex;
  worker.totalLogicWorkers = totalWorkers;
  const shots = [];
  const gameObjects = [];
  for (const id of ids) gameObjects[id] = { onGotShot: (damage) => shots.push([id, damage]) };
  worker.gameObjects = gameObjects;
  // Their stand-in entities are type 0 with an onGotShot method of their own (a bullet makes the instance for it).
  worker.gotShotMethodByType[0] = 1;
  worker._pollImpacts();
  return shots;
}

test('a pinned entity is shot on the worker it is pinned to, the rest by index', async () => {
  const saved = GameObject.forceProcessOnLogicWorker;
  try {
    const pins = new Int16Array(16).fill(-1);
    pins[5] = 0; // 5 % 2 is 1: the modulo would send it to worker 1
    GameObject.forceProcessOnLogicWorker = pins;
    const targets = [4, 5, 7];
    const w0 = await ringWorker();
    particleFrame(w0.ring, targets);
    assert.deepEqual(poll(w0.worker, 0, 2, targets), [[4, 10], [5, 11]]);
    const w1 = await ringWorker();
    particleFrame(w1.ring, targets);
    assert.deepEqual(poll(w1.worker, 1, 2, targets), [[7, 12]]);
    GameObject.forceProcessOnLogicWorker = null;
    const w2 = await ringWorker();
    particleFrame(w2.ring, targets);
    assert.deepEqual(poll(w2.worker, 1, 2, targets), [[5, 11], [7, 12]], 'without pins, by index');
  } finally {
    GameObject.forceProcessOnLogicWorker = saved;
  }
});

test('a logic worker that misses particle frames runs every impact they published, each once', async () => {
  const { worker, ring } = await ringWorker();
  // Two particle frames before the logic frame: the second used to overwrite the first.
  particleFrame(ring, [1, 2], 10);
  particleFrame(ring, [3], 20);
  assert.deepEqual(poll(worker, 0, 1, [1, 2, 3]), [[1, 10], [2, 11], [3, 20]]);
  assert.deepEqual(poll(worker, 0, 1, [1, 2, 3]), [], 'nothing twice');
  particleFrame(ring, [2], 30);
  assert.deepEqual(poll(worker, 0, 1, [1, 2, 3]), [[2, 30]]);
});

test('the ring wraps, and a worker further behind than it holds runs the newest and says it lost the rest', async () => {
  const { worker, ring } = await ringWorker();
  const warns = [];
  const warn = console.warn;
  console.warn = (msg) => warns.push(String(msg));
  try {
    // Around the ring a few times, polled each frame: every impact once, in order.
    const seen = [];
    for (let f = 0; f < 3 * ring.slots / MAX_IMPACTS; f++) {
      const ids = Array.from({ length: MAX_IMPACTS }, (_, k) => 1 + ((f * 7 + k) % 50));
      particleFrame(ring, ids, f * 1000);
      for (const [, d] of poll(worker, 0, 1, Array.from({ length: 51 }, (_, i) => i))) seen.push(d);
      assert.equal(seen.length, (f + 1) * MAX_IMPACTS, `frame ${f}: each impact once`);
      assert.equal(seen[seen.length - 1], f * 1000 + MAX_IMPACTS - 1);
    }
    assert.deepEqual(warns, []);
    // Now more than the ring holds between two polls: the newest ring.slots run, and the loss is said once.
    const frames = ring.slots / MAX_IMPACTS + 2;
    for (let f = 0; f < frames; f++) particleFrame(ring, Array.from({ length: MAX_IMPACTS }, () => 3), f * 100);
    const shots = poll(worker, 0, 1, [3]);
    assert.equal(shots.length, ring.slots, 'the ring\'s worth');
    assert.equal(shots[0][1], 2 * 100, 'from the oldest it still holds');
    assert.equal(warns.length, 1);
    assert.match(warns[0], new RegExp(`${2 * MAX_IMPACTS} bullet impacts lost`));
  } finally {
    console.warn = warn;
  }
});

test('a shotgun\'s pellets in one frame: the one that kills is the last the target hears', async () => {
  const { worker, ring } = await ringWorker();
  let hp = 25;
  let kills = 0;
  worker.workerIndex = 0;
  worker.totalLogicWorkers = 1;
  worker.gotShotMethodByType[0] = 1;
  worker.gameObjects = [];
  worker.gameObjects[4] = {
    onGotShot(damage) {
      hp -= damage;
      if (hp > 0) return;
      kills++;
      Transform.active[4] = 0; // its despawn
    },
  };
  particleFrame(ring, [4, 4, 4, 4, 4, 4]);
  worker._pollImpacts();
  assert.equal(kills, 1);
});

test('a bullet with no shooter: onGotShot hears -1, not an entity, at either id width', async () => {
  for (const [width, Ids] of [[16, Uint16Array], [32, Uint32Array]]) {
    bindEntityIdWidth(width);
    try {
      const { worker, ring } = await ringWorker();
      const owners = [];
      worker.workerIndex = 0;
      worker.totalLogicWorkers = 1;
      worker.gotShotMethodByType[0] = 1;
      worker.gameObjects = [];
      worker.gameObjects[4] = { onGotShot: (damage, hitX, hitY, ownerId) => owners.push(ownerId) };
      // ownerId's column as BulletPool fills it, then the tick's record: -1 (a turret that is not an entity), and the
      // highest id of a 16-bit scene, which is somebody.
      const column = new Ids([-1, 65534]);
      const src = new Float32Array(2 * IMPACT_FLOATS);
      src.set([4, 1, 0, 0, column[0], 0]);
      src.set([4, 1, 0, 0, column[1], 0], IMPACT_FLOATS);
      publishImpacts(ring, src, 2, Transform.life);
      worker._pollImpacts();
      assert.deepEqual(owners, [-1, 65534], `${width}-bit ids`);
    } finally {
      bindEntityIdWidth(16);
    }
  }
});

test('an asteroid that splits when it dies: the pellets left hit neither piece, in its slot or not', async () => {
  const shots = [];
  class Asteroid extends GameObject {
    onSpawned(config) {
      this.hp = config.hp ?? 25;
    }
    onGotShot(damage, hitX, hitY, ownerId, shooterEntityType) {
      shots.push([this.hp, shooterEntityType]);
      this.hp -= damage;
      if (this.hp > 0) return;
      this.despawn();
      for (const x of [0, 9]) GameObject._spawnAt(Asteroid, { x, y: 0, hp: 5 }, -1, false);
    }
  }
  const { logic } = await buildSaveWorld([{ class: Asteroid, pool: 8, live: 0 }], { config: { logic: { numberOfLogicWorkers: 1 } } });
  const ring = bindRing(logic);
  const big = GameObject._spawnAt(Asteroid, { x: 0, y: 0 }, -1, false);
  logic.processListUpdates();

  particleFrame(ring, [big, big, big, big, big], 13); // 13 + 14 kill it
  logic._pollImpacts();
  logic.processListUpdates();

  assert.deepEqual(shots, [[25, 3], [12, 3]]);
  assert.equal(liveIndicesOf(Asteroid).length, 2, 'both pieces live');
  assert.ok(liveIndicesOf(Asteroid).includes(big), 'one of them in its slot');
  particleFrame(ring, [big], 1);
  logic._pollImpacts();
  assert.deepEqual(shots[2], [5, 3], 'and a later bullet hits it');
});

test('an entity spawned in the slot of one that died since it was hit is not shot', async () => {
  const shots = [];
  class Enemy extends GameObject {
    static onGotShot(i, damage) {
      shots.push([i, damage]);
    }
  }
  const { logic } = await buildSaveWorld([{ class: Enemy, pool: 4, live: 1 }], { config: { logic: { numberOfLogicWorkers: 1 } } });
  const [i] = liveIndicesOf(Enemy);
  // The particle worker's frame, while logic's runs: its bullet tick (one hit, on i) and what it publishes of it...
  const particles = await loadWorker('particleWorker.js', 'particleWorker');
  particles._impactRing = bindRing(logic);
  particles._impactHeader = Int32Array.of(1, 1);
  particles._impactData = Float32Array.of(i, 10, 1, 2, 99, 3);
  particles._maxImpactsPerFrame = MAX_IMPACTS;
  const { tick } = BulletPool;
  BulletPool.tick = () => ({ activeCount: 0 });
  try {
    particles.tickAllBullets(16, 1);
  } finally {
    BulletPool.tick = tick;
  }
  assert.equal(Atomics.load(particles._impactRing.header, 0), 1);
  Enemy.despawn(i); // ... where it dies of something else, and the next one takes its slot
  assert.equal(GameObject._spawnAt(Enemy, { x: 500, y: 0 }, -1, false), i);
  logic._pollImpacts();
  assert.deepEqual(shots, []);
});
