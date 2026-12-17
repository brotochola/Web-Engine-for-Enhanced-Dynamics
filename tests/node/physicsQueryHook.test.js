import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { loadWorker, quietly } from '../bench/workerHarness.mjs';
import { buildPoolScene } from '../helpers/poolScene.mjs';
import { GameObject } from '../../src/core/gameObject.js';
import { Transform } from '../../src/components/transform.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { Box2d } from '../../src/core/box2d.js';
import { LiquidFun } from '../../src/core/liquidFun.js';
import { EntityIdArray } from '../../src/util/entityIdWidth.js';
import { QUERY_KIND, createQueryRingSab, queryHookByType } from '../../src/box2d/box2dQueryRing.js';

// DX-QUERYHOOK: Box2d.queryAABBNextFrame and the rest queue a request on the logic worker's ring; the worker posts its
// frame's requests after the frame; physics answers between steps; the next frame, before the ticks, the worker calls
// the asking entity's onPhysicsQuery(requestId, count, hits) (or the static form, (i, requestId, count, hits)). Through
// the real logic worker: createGameObjectInstances reads which types listen, the box2dReady message binds the ring,
// afterUpdate posts and update calls the hooks. Physics is a second copy of the ring's module that answers from a table.

const PER_TYPE = 4;
let heard = [];

class Seeker extends GameObject {
  static components = [SpriteRenderer];
  tick() {
    heard.push(['tick', this.index]);
  }
  onPhysicsQuery(requestId, count, hits) {
    heard.push(['method', this.index, requestId, count, Array.from(hits.index.subarray(0, count)), hits.x[0]]);
  }
}

class Sensor extends GameObject {
  static components = [SpriteRenderer];
  static onPhysicsQuery(i, requestId, count, hits) {
    heard.push(['static', this, i, requestId, count, Array.from(hits.index.subarray(0, count))]);
  }
}

/** No onPhysicsQuery. */
class Rock extends GameObject {
  static components = [SpriteRenderer];
}

const RING_SOURCE = fs.readFileSync(new URL('../../src/box2d/box2dQueryRingImpl.js', import.meta.url), 'utf8');

/** The physics side: its own copy of the ring, bound to every worker's ring. */
function physicsSide(sab) {
  const scope = {};
  new Function('globalThis', RING_SOURCE)(scope);
  const R = scope.Box2dQueryRing;
  R.bindQueryRingSab(sab, -1);
  const asked = [];
  /** Request a's hits: a of them, entities 100, 101...; a ray's x is b. */
  const answer = (kind, at, category, mask, hitBase, room) => {
    const { i32, f32, hitCap } = R.views();
    const [a, b, c, d] = f32.subarray(at + R.REQUEST_A, at + R.REQUEST_A + 4);
    asked.push([kind, a, b, c, d, category, mask]);
    const n = Math.min(a | 0, room);
    for (let k = 0; k < n; k++) {
      i32[hitBase + k] = 100 + k;
      f32[hitBase + 2 * hitCap + k] = b;
    }
    return n;
  };
  return { asked, serve: () => R.serviceQueryRings(answer) };
}

async function setup(classes) {
  const n = classes.length * PER_TYPE;
  buildPoolScene({ entities: n });
  GameObject.forceProcessOnLogicWorker = null;
  GameObject.entityTypeHasForcedLogicWorker = null;
  const lw = await loadWorker('logicWorker.js', 'logicWorker');
  lw.globalEntityCount = n;
  lw.gameObjects = new Array(n).fill(null);
  lw.previousScreenVisibility = new Uint8Array(n);
  lw.totalLogicWorkers = 1;
  lw.workerIndex = 0;
  lw.nonDecimatedTypes = [];
  lw.decimatedTypes = [];
  lw.tickAllTypes = [];
  lw.tickAllBucketTypes = [];
  lw.directionalTypes = [];
  lw.screenTypes = [];
  lw._drainSpawnCommandRing = () => {};
  lw.processListUpdates = () => {};
  lw._latchDisplayPose = () => {};
  lw.sendListUpdatesToLogic0 = () => {};
  lw.registeredClasses = classes.map((C, t) => {
    globalThis.self[C.name] = C;
    C._activeList = new (EntityIdArray())(1 + PER_TYPE);
    return { name: C.name, poolSize: PER_TYPE, startIndex: t * PER_TYPE, endIndex: (t + 1) * PER_TYPE - 1, entityType: t };
  });
  await quietly(() => lw.createGameObjectInstances());
  // box2dReady makes the instances when they were not made yet (pose in Box2D's memory): here they were.
  lw._gameObjectInstancesCreated = true;
  for (let i = 0; i < n; i++) {
    Transform.active[i] = 1;
    SpriteRenderer.active[i] = 1;
  }
  const sab = createQueryRingSab(1, 8);
  lw.handleCustomMessage({ msg: 'box2dReady', queryRingSab: sab });
  heard = [];
  return { lw, physics: physicsSide(sab) };
}

function teardown(lw) {
  lw.handleCustomMessage({ msg: 'box2dReady' });
  queryHookByType.fill(0);
  Transform.active.fill(0);
}

/** One logic frame: the hooks (and ticks) of update, then afterUpdate's post. */
function frame(lw, number) {
  lw.frameNumber = number;
  lw.update(16.67, 1, false);
  lw.afterUpdate();
}

test('a request is heard the frame physics answers it, before the ticks; method and static forms', { concurrency: false }, async () => {
  const { lw, physics } = await setup([Seeker, Sensor, Rock]);
  try {
    assert.equal(lw.useQueryRing, true, 'box2dReady bound the ring');
    assert.deepEqual(Array.from(queryHookByType.subarray(0, 3)), [1, 1, 0]);
    const list = Seeker._activeList;
    list[0] = 1;
    list[1] = 2;

    assert.equal(Box2d.castRayClosestNextFrame(2, 41, 1, 7.5, 0, 0), true);
    assert.equal(Box2d.queryAABBNextFrame(5, 42, 3, 0, 1, 1, { categoryBits: 4, maskBits: 8 }), true);
    assert.equal(LiquidFun.queryAABBNextFrame(5, 43, 0, 0, 0, 0), true);
    assert.equal(physics.serve(), 0, 'nothing reaches physics before the frame ends');
    frame(lw, 1);
    assert.deepEqual(heard, [['tick', 2]], 'not heard on the frame that asked');
    heard = [];
    assert.equal(physics.serve(), 3);
    assert.deepEqual(physics.asked, [
      [QUERY_KIND.RAY_CLOSEST, 1, 7.5, 0, 0, 1, -1],
      [QUERY_KIND.AABB, 3, 0, 1, 1, 4, 8],
      [QUERY_KIND.PARTICLE_AABB, 0, 0, 0, 0, 1, -1],
    ]);
    frame(lw, 2);
    assert.deepEqual(heard, [
      ['method', 2, 41, 1, [100], 7.5],
      ['static', Sensor, 5, 42, 3, [100, 101, 102]],
      ['static', Sensor, 5, 43, 0, []],
      ['tick', 2],
    ]);
    heard = [];
    frame(lw, 3);
    assert.deepEqual(heard, [['tick', 2]], 'each answer is heard once');
  } finally {
    teardown(lw);
  }
});

test('an entity despawned (or its slot reused) since it asked hears nothing; one whose type has no hook cannot ask', { concurrency: false }, async () => {
  const { lw, physics } = await setup([Seeker, Sensor, Rock]);
  try {
    assert.equal(Box2d.overlapCircleNextFrame(0, 1, 2, 0, 0, 5), true);
    assert.equal(Box2d.castRayAllNextFrame(1, 2, 2, 0, 0, 5), true);
    assert.equal(LiquidFun.rayCastNextFrame(2, 3, 2, 0, 0, 5), true);
    frame(lw, 1);
    physics.serve();
    Transform.active[0] = 0; // despawned
    Transform.life[1]++; // despawned, its slot spawned again
    frame(lw, 2);
    // A particle ray's hits are indices only (hits.x is the last Box2D ray's).
    assert.deepEqual(heard.map((h) => h.slice(0, 5)), [['method', 2, 3, 2, [100, 101]]]);
    assert.throws(() => Box2d.queryAABBNextFrame(9, 1, 0, 0, 1, 1), /entity 9 .*onPhysicsQuery/);
    assert.throws(() => Box2d.queryAABBNextFrame(-1, 1, 0, 0, 1, 1), /onPhysicsQuery/);
  } finally {
    teardown(lw);
  }
});

test('a hook that throws is reported on its entity and the others still hear theirs', { concurrency: false }, async () => {
  const { lw, physics } = await setup([Seeker, Sensor]);
  const threw = [];
  lw._entityThrew = (error, entity, where) => threw.push([error.message, entity, where]);
  const original = Seeker.prototype.onPhysicsQuery;
  Seeker.prototype.onPhysicsQuery = function (requestId) {
    if (requestId === 1) throw new Error('boom');
    heard.push(['method', this.index, requestId]);
  };
  try {
    Box2d.queryAABBNextFrame(0, 1, 0, 0, 0, 0);
    Box2d.queryAABBNextFrame(1, 2, 0, 0, 0, 0);
    frame(lw, 1);
    physics.serve();
    frame(lw, 2);
    assert.deepEqual(threw, [['boom', 0, 'onPhysicsQuery']]);
    assert.deepEqual(heard, [['method', 1, 2]]);
  } finally {
    Seeker.prototype.onPhysicsQuery = original;
    teardown(lw);
  }
});

test('with no ring (no type defines the hook) the forms say so by returning false', { concurrency: false }, async () => {
  const { lw } = await setup([Seeker]);
  try {
    lw.handleCustomMessage({ msg: 'box2dReady' });
    assert.equal(lw.useQueryRing, false);
    assert.equal(Box2d.queryAABBNextFrame(0, 1, 0, 0, 1, 1), false);
  } finally {
    teardown(lw);
  }
});
