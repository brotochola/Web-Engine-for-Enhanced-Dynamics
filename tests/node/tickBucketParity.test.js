import test from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker, quietly } from '../bench/workerHarness.mjs';
import { buildPoolScene } from '../helpers/poolScene.mjs';
import { GameObject } from '../../src/core/gameObject.js';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { bindEntityIdWidth, EntityIdArray, entityIdWidth } from '../../src/util/entityIdWidth.js';
import { fillLogicOwners, tickBucketPhase } from '../../src/util/logicOwner.js';

// The interval buckets against their definition, through the real logic worker's update(): each frame a type with a
// tickInterval ticks, on each worker, that one's own entities whose phase is the frame's, their ids going up, those that
// died since the frame began left out. Over random births and deaths, for tick() and tickAll, with and without a body, on
// one to three workers, dense, sparse and empty pools, 16 and 32-bit ids.

let ticked = [];

function typeOf({ kind, body, interval }) {
  const components = body ? [SpriteRenderer, RigidBody] : [SpriteRenderer];
  if (kind === 'tickAll') {
    return class Herd extends GameObject {
      static components = components;
      static tickInterval = interval;
      static tickAll(list, count) {
        for (let k = 0; k < count; k++) ticked.push(list[k]);
      }
    };
  }
  return class Grazer extends GameObject {
    static components = components;
    static tickInterval = interval;
    tick() {
      ticked.push(this.index);
    }
  };
}

function numbers(seed) {
  let s = seed | 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

/** The type's pool sits after `offset` other ids, so its first id has no phase in particular. */
async function setup({ kind, body, interval, pool, offset, workers, worker }) {
  const total = offset + pool;
  const scene = buildPoolScene({ entities: total });
  RigidBody.initializeArrays(new SharedArrayBuffer(RigidBody.getBufferSize(total)), total);
  Transform.active.fill(0);
  GameObject.nextTick = new Uint16Array(total);
  GameObject.typeListVersions = new Int32Array(new SharedArrayBuffer(16));
  GameObject.forceProcessOnLogicWorker = null;
  GameObject.entityTypeHasForcedLogicWorker = null;
  const lw = await loadWorker('logicWorker.js', 'logicWorker');
  lw.config = { ...scene.config, logic: { staggeredUpdates: true } };
  lw.globalEntityCount = total;
  lw.gameObjects = new Array(total).fill(null);
  lw.totalLogicWorkers = workers;
  lw.workerIndex = worker;
  for (const lists of ['nonDecimatedTypes', 'decimatedTypes', 'tickAllTypes', 'tickAllBucketTypes', 'directionalTypes', 'animEndTypes', 'screenTypes']) lw[lists] = [];
  lw._drainSpawnCommandRing = () => {};
  lw.processListUpdates = () => {};
  lw.sendListUpdatesToLogic0 = () => {};
  const Type = typeOf({ kind, body, interval });
  globalThis.self[Type.name] = Type;
  GameObject._logicOwner = new Uint8Array(total);
  fillLogicOwners(GameObject._logicOwner, 0, offset, pool, workers, interval);
  GameObject._liveOwner = workers > 1 ? new Uint8Array(total) : null;
  lw.registeredClasses = [{ name: Type.name, poolSize: pool, startIndex: offset, endIndex: total - 1, entityType: 0 }];
  await quietly(() => lw.createGameObjectInstances());
  const info = kind === 'tickAll' ? lw.tickAllBucketTypes[0] : lw.decimatedTypes[0];
  assert.equal(info.tickInterval, interval, 'the type ticks through its buckets');
  return { lw, info, Type };
}

/** Entity `id` lives from now on, or is gone: the flags its loops go by, without its type's version. */
function setAlive(id, alive) {
  Transform.active[id] = alive ? 1 : 0;
  if (GameObject._liveOwner !== null) GameObject._liveOwner[id] = alive ? GameObject._logicOwner[id] + 1 : 0;
}

/** Random births and deaths, as spawn and despawn leave them. */
function changePopulation({ Type, rng, pool, offset, births, deaths }) {
  const { active } = Transform;
  const pick = (want, n) => {
    const ids = new Set();
    for (let tries = 0; ids.size < n && tries < n * 8; tries++) {
      const id = offset + Math.floor(rng() * pool);
      if (active[id] === want) ids.add(id);
    }
    return [...ids];
  };
  const gone = pick(1, deaths);
  for (const id of gone) setAlive(id, false);
  for (const id of pick(0, births)) if (!gone.includes(id)) setAlive(id, true);
  GameObject._typeListChanged(Type);
}

/** What the frame ticks on this worker, from the definition. */
function expected({ pool, offset, interval }, frame, worker) {
  const ids = [];
  for (let id = offset; id < offset + pool; id++) {
    if (Transform.active[id] === 1 && GameObject._logicOwner[id] === worker && tickBucketPhase(id, interval) === frame % interval) ids.push(id);
  }
  return ids;
}

const LOADS = [
  { name: 'dense, a few births and deaths a frame', share: 0.95, births: 3, deaths: 3 },
  { name: 'full, a batch dies', share: 1, births: 0, deaths: 9 },
  { name: 'half', share: 0.5, births: 1, deaths: 1 },
  { name: 'almost empty', share: 0.01, births: 1, deaths: 1 },
  { name: 'empty, then born', share: 0, births: 2, deaths: 0 },
];

async function compare(shape, seed) {
  for (const load of LOADS) {
    for (let worker = 0; worker < shape.workers; worker++) {
      const { lw, info, Type } = await setup({ ...shape, worker });
      const { interval, pool, offset, workers } = shape;
      const rng = numbers(seed);
      for (let i = 0; i < pool; i++) if (rng() < load.share) setAlive(offset + i, true);
      GameObject._typeListChanged(Type);
      // One that dies in the frame, after the worker made its list: listed, not alive.
      let late = -1;
      const makeLists = lw._listOwnEntities;
      lw._listOwnEntities = function () {
        makeLists.call(this);
        if (late >= 0) setAlive(late, false);
      };
      const frames = Math.min(3 * interval, 150) + 5;
      let seen = 0;
      for (let frame = 1; frame <= frames; frame++) {
        // Changes on most frames, and stretches with none: a bucket is read many frames after the list changed.
        if (rng() < 0.7 && frame % 50 < 35) changePopulation({ Type, rng, pool, offset, ...load });
        const dies = offset + Math.floor(rng() * pool);
        late = frame % 7 === 0 && Transform.active[dies] === 1 ? dies : -1;
        ticked = [];
        lw.frameNumber = frame;
        lw.update(16.67, 1, false);
        const want = expected(shape, frame, worker);
        assert.deepEqual(ticked, want, `${JSON.stringify(shape)}, ${load.name}, worker ${worker}, frame ${frame}`);
        if (late >= 0) setAlive(late, true);
        seen += ticked.length;
      }
      delete lw._listOwnEntities; // the next one's setup has the same worker
      if (load.share >= 0.5 && pool > 900) assert.ok(seen * 2 * workers * interval > pool * load.share * frames, 'most of the pool ticked');
      const longest = Math.max(...info._buckets.map((b) => b.length));
      assert.equal(longest, Math.ceil(pool / interval), 'a bucket has room for its share of the pool, no more');
    }
  }
}

function restore(width) {
  GameObject.nextTick = null;
  GameObject.typeListVersions = null;
  GameObject._logicOwner = null;
  GameObject._liveOwner = null;
  Transform.active.fill(0);
  bindEntityIdWidth(width);
}

const SHAPES = [
  { kind: 'tickAll', body: false, interval: 200, pool: 5000, offset: 137, workers: 2 },
  { kind: 'tickAll', body: true, interval: 30, pool: 1999, offset: 0, workers: 1 },
  { kind: 'tickAll', body: false, interval: 2, pool: 301, offset: 1, workers: 3 },
  { kind: 'tick', body: false, interval: 200, pool: 4096, offset: 5, workers: 1 },
  { kind: 'tick', body: true, interval: 10, pool: 1000, offset: 33, workers: 2 },
  { kind: 'tick', body: true, interval: 4, pool: 997, offset: 3, workers: 2 },
  { kind: 'tick', body: false, interval: 60, pool: 17, offset: 11, workers: 1 }, // an interval longer than the pool
];

for (const shape of SHAPES) {
  test(`each frame ticks its bucket of the worker's list: ${JSON.stringify(shape)}`, { concurrency: false }, async () => {
    const width = entityIdWidth();
    try {
      await compare(shape, 0x1d2b ^ (shape.pool * 31));
    } finally {
      restore(width);
    }
  });
}

test('the same with 32-bit ids', { concurrency: false }, async () => {
  const width = entityIdWidth();
  try {
    const shape = { kind: 'tickAll', body: false, interval: 200, pool: 5000, offset: 66000, workers: 2 };
    await compare(shape, 77);
    assert.equal(entityIdWidth(), 32);
  } finally {
    restore(width);
  }
});

test('a list that changes every frame has one bucket built a frame, a still one none; a short interval builds them all', { concurrency: false }, async () => {
  const width = entityIdWidth();
  try {
    for (const [interval, together] of [[200, false], [4, true]]) {
      const pool = 4000;
      const { lw, info, Type } = await setup({ kind: 'tickAll', body: false, interval, pool, offset: 0, workers: 1, worker: 0 });
      Transform.active.fill(1, 0, pool);
      GameObject._typeListChanged(Type);
      let walks = 0;
      const rebuild = lw._rebuildTickBuckets;
      lw._rebuildTickBuckets = function (...args) {
        walks++;
        return rebuild.apply(this, args);
      };
      const frame = (f) => {
        lw.frameNumber = f;
        lw.update(16.67, 1, false);
      };
      const stale = () => info._bucketStale.reduce((a, b) => a + b, 0);
      const { _buckets: buckets } = info;
      let f = 1;
      for (; f <= 20; f++) {
        Transform.active[f * 3] = 0;
        GameObject._typeListChanged(Type);
        frame(f);
        assert.equal(stale(), together ? 0 : interval - 1, `frame ${f}: the frame's bucket is fresh`);
      }
      assert.equal(walks, together ? 20 : 0);
      // The list still: each bucket built once, on its own frame, then none.
      for (; f <= 20 + interval; f++) frame(f);
      assert.equal(stale(), 0);
      assert.equal(walks, together ? 20 : 0);
      const made = info._buckets;
      assert.notEqual(made, buckets, 'made on the first frame');
      for (; f <= 20 + 2 * interval; f++) frame(f);
      assert.equal(info._buckets, made, 'and never again');
    }
  } finally {
    restore(width);
  }
});
