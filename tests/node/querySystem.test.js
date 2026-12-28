import test from 'node:test';
import assert from 'node:assert/strict';

import { QuerySystem } from '../../src/core/querySystem.js';
import { bindLivingLists, newLivingFrame } from '../../src/core/livingList.js';
import { GameObject } from '../../src/core/gameObject.js';
import { Transform } from '../../src/components/transform.js';

class QueryTestComponentA {}
QueryTestComponentA.componentId = 0;

class QueryTestComponentB {}
QueryTestComponentB.componentId = 1;

class PrecomputedTransform {}
PrecomputedTransform.componentId = 10;

class PrecomputedRigidBody {}
PrecomputedRigidBody.componentId = 11;

class PrecomputedCollider {}
PrecomputedCollider.componentId = 12;

class PrecomputedSpriteRenderer {}
PrecomputedSpriteRenderer.componentId = 13;

class PrecomputedAdobeAnimComponent {}
PrecomputedAdobeAnimComponent.componentId = 14;

class PrecomputedLightEmitter {}
PrecomputedLightEmitter.componentId = 15;

class PrecomputedShadowCaster {}
PrecomputedShadowCaster.componentId = 16;

class PrecomputedFlashComponent {}
PrecomputedFlashComponent.componentId = 17;

class PrecomputedLightOccluder {}
PrecomputedLightOccluder.componentId = 18;

class PrecomputedCameraInOutListener {}
PrecomputedCameraInOutListener.componentId = 19;

class PrecomputedCollisionListener {}
PrecomputedCollisionListener.componentId = 20;

class PrecomputedGrab {}
PrecomputedGrab.componentId = 24;


class PrecomputedDecorationComponent {}
PrecomputedDecorationComponent.componentId = 22;

class PrecomputedBulletComponent {}
PrecomputedBulletComponent.componentId = 23;

/** Three types' slots, 1 000 each: Enemy and Boss have both components, Prop only A. */
const METADATA = ['QueryTestEnemy', 'QueryTestBoss', 'QueryTestProp'].map((className, k) => ({
  entityType: k,
  className,
  componentMask: k === 2 ? 1n : 3n,
  startIndex: k * 1000,
  endIndex: (k + 1) * 1000,
  poolSize: 1000,
}));
const BOTH = [QueryTestComponentA, QueryTestComponentB];

/** This thread's scene: METADATA's types with these entities alive. */
function livingScene(living) {
  Transform.active = new Uint8Array(3000);
  GameObject.typeListVersions = new Int32Array(new SharedArrayBuffer(4 * METADATA.length));
  for (const i of living) Transform.active[i] = 1;
  bindLivingLists(METADATA);
  newLivingFrame();
}

/** Who lives, changed: these born or dead, each telling its type (GameObject._typeListChanged). */
function change(value, ids) {
  for (const i of ids) {
    Transform.active[i] = value;
    GameObject._typeListChanged({ entityType: (i / 1000) | 0 });
  }
}

/** The page's system over METADATA, with its queries, and a worker's of what it sends. */
function pageAndWorker(queries) {
  const page = new QuerySystem();
  page.entityMetadata = METADATA;
  for (const mask of queries) page._declare(`q${mask}`, mask);
  return [page, QuerySystem.fromSerialized(JSON.parse(JSON.stringify(page.serialize())))];
}

test('definePrecomputedQueries covers all built-in entity components as single-component queries', () => {
  const previousLog = console.log;
  console.log = () => {};
  const querySystem = new QuerySystem();
  try {
    querySystem.definePrecomputedQueries({
      Transform: PrecomputedTransform,
      RigidBody: PrecomputedRigidBody,
      Collider: PrecomputedCollider,
      SpriteRenderer: PrecomputedSpriteRenderer,
      AdobeAnimComponent: PrecomputedAdobeAnimComponent,
      LightEmitter: PrecomputedLightEmitter,
      ShadowCaster: PrecomputedShadowCaster,
      FlashComponent: PrecomputedFlashComponent,
      LightOccluder: PrecomputedLightOccluder,
      CameraInOutListener: PrecomputedCameraInOutListener,
      CollisionListener: PrecomputedCollisionListener,
      Grab: PrecomputedGrab,
      DecorationComponent: PrecomputedDecorationComponent,
      BulletComponent: PrecomputedBulletComponent,
    });

    const queryNames = new Set(querySystem.precomputedQueries.map((query) => query.name));

    assert.deepEqual(
      Array.from(queryNames).sort(),
      [
        'AdobeAnimComponent',
        'CameraInOutListener',
        'Collider',
        'CollisionListener',
        'FlashComponent',
        'Grab',
        'LightEmitter',
        'LightEmitter+FlashComponent',
        'LightEmitter+ShadowCaster',
        'LightOccluder',
        'RigidBody',
        'RigidBody+Collider',
        'ShadowCaster',
        'SpriteRenderer',
        'SpriteRenderer+RigidBody',
        'Transform',
      ]
    );
    assert.equal(queryNames.has('DecorationComponent'), false);
    assert.equal(queryNames.has('BulletComponent'), false);
  } finally {
    console.log = previousLog;
  }
});

test('definePrecomputedQueries skips optional components without componentId', () => {
  const previousLog = console.log;
  console.log = () => {};
  const querySystem = new QuerySystem();
  const adobeWithoutId = class AdobeAnimComponent {};
  adobeWithoutId.componentId = null;
  try {
    querySystem.definePrecomputedQueries({
      Transform: PrecomputedTransform,
      RigidBody: PrecomputedRigidBody,
      Collider: PrecomputedCollider,
      SpriteRenderer: PrecomputedSpriteRenderer,
      AdobeAnimComponent: adobeWithoutId,
      LightEmitter: undefined,
      ShadowCaster: undefined,
      FlashComponent: undefined,
      LightOccluder: undefined,
      CameraInOutListener: PrecomputedCameraInOutListener,
      CollisionListener: PrecomputedCollisionListener,
    });

    const queryNames = new Set(querySystem.precomputedQueries.map((query) => query.name));
    assert.equal(queryNames.has('AdobeAnimComponent'), false);
    assert.equal(queryNames.has('LightEmitter'), false);
    assert.equal(queryNames.has('Transform'), true);
    assert.equal(queryNames.has('RigidBody+Collider'), true);
  } finally {
    console.log = previousLog;
  }
});

test('definePrecomputedQueries merges scene-declared custom active queries and dedupes overlaps', () => {
  const previousLog = console.log;
  const previousTransformComponentId = Transform.componentId;
  console.log = () => {};
  const querySystem = new QuerySystem();

  class SceneQueryEnemy extends GameObject {}
  class SceneQueryProp extends GameObject {}

  SceneQueryEnemy.components = [QueryTestComponentA, QueryTestComponentB];
  SceneQueryProp.components = [QueryTestComponentA];
  Transform.componentId = 30;
  QueryTestComponentA.componentId = 0;
  QueryTestComponentB.componentId = 1;

  try {
    querySystem.buildQueries([
      { class: SceneQueryEnemy, count: 10, startIndex: 0, entityType: 0 },
      { class: SceneQueryProp, count: 5, startIndex: 10, entityType: 1 },
    ]);
    querySystem.definePrecomputedQueries(
      {
        Transform: PrecomputedTransform,
        RigidBody: PrecomputedRigidBody,
        Collider: PrecomputedCollider,
        SpriteRenderer: PrecomputedSpriteRenderer,
        AdobeAnimComponent: PrecomputedAdobeAnimComponent,
        LightEmitter: PrecomputedLightEmitter,
        ShadowCaster: PrecomputedShadowCaster,
        FlashComponent: PrecomputedFlashComponent,
        LightOccluder: PrecomputedLightOccluder,
        CameraInOutListener: PrecomputedCameraInOutListener,
        CollisionListener: PrecomputedCollisionListener,
      },
      [
        [QueryTestComponentA, QueryTestComponentB],
        [PrecomputedRigidBody, PrecomputedCollider], // duplicate of built-in query
      ]
    );

    const queryNames = querySystem.precomputedQueries.map((query) => query.name);
    assert.equal(queryNames.filter((name) => name === 'RigidBody+Collider').length, 1);
    assert.ok(queryNames.includes('QueryTestComponentA+QueryTestComponentB'));

    const customQuery = querySystem.precomputedQueries.find(
      (query) => query.name === 'QueryTestComponentA+QueryTestComponentB'
    );
    assert.equal(customQuery.queryMask, 3n);
    assert.deepEqual([...querySystem._typeIndicesForQuery(3n)], [0]);
  } finally {
    console.log = previousLog;
    Transform.componentId = previousTransformComponentId;
  }
});

test('query mask caches by componentClasses array identity', () => {
  const querySystem = new QuerySystem();
  const classes = [QueryTestComponentA, QueryTestComponentB];

  const first = querySystem._generateQueryMask(classes);
  assert.equal(querySystem.queryMaskByClasses.get(classes), first);

  const second = querySystem._generateQueryMask(classes);
  assert.equal(second, first);

  const equivalent = querySystem._generateQueryMask([QueryTestComponentA, QueryTestComponentB]);
  assert.equal(equivalent, first);
});

test('queryActiveEntities takes the declared queries, queryActiveEntitiesSlow any, on the page and in a worker', () => {
  livingScene([7, 1500]);
  for (const system of pageAndWorker([])) {
    assert.throws(() => system.queryActiveEntities(BOTH), /queryActiveEntities\(\[QueryTestComponentA, QueryTestComponentB\]\) is not precomputed/);
    assert.equal(system.queryPublishedFrame(BOTH), -1);
    assert.deepEqual([...system.queryActiveEntitiesSlow(BOTH)], [7, 1500]);
  }
});

// E-726: each thread lists the living for itself (livingList.js).
test('a query gives the living entities of its types, the same list until a frame finds one born or dead', () => {
  for (const which of [0, 1]) {
    livingScene([2, 7, 999, 1001, 1500, 2001, 2050]);
    const system = pageAndWorker([3n, 1n])[which];
    for (const ask of ['queryActiveEntities', 'queryActiveEntitiesSlow']) {
      const first = system[ask](BOTH);
      assert.deepEqual([...first], [2, 7, 999, 1001, 1500]);
      change(1, [4, 1002]);
      change(0, [7]);
      assert.strictEqual(system[ask](BOTH), first, 'the frame it is of goes on');
      assert.deepEqual([...first], [2, 7, 999, 1001, 1500]);

      newLivingFrame();
      const second = system[ask](BOTH);
      assert.deepEqual([...second], [2, 4, 999, 1001, 1002, 1500]);
      assert.notStrictEqual(second, first, 'another object: a copy of the list is told by it');
      assert.deepEqual([...system[ask]([QueryTestComponentA])], [2, 4, 999, 1001, 1002, 1500, 2001, 2050]);
      const madeIn = system.queryPublishedFrame(BOTH);

      newLivingFrame();
      change(1, [2500]);
      newLivingFrame();
      assert.strictEqual(system[ask](BOTH), second, 'a type it does not have');
      assert.equal(system.queryPublishedFrame(BOTH), madeIn);
      change(0, [4, 1002, 2500]);
      change(1, [7]);
      newLivingFrame();
      assert.deepEqual([...system[ask](BOTH)], [2, 7, 999, 1001, 1500]);
      assert.ok(system.queryPublishedFrame(BOTH) > madeIn);
    }
  }
});

// E-104. The walks read each type mask as a list of type indices, lowest first, built once; the
// BigInt walk they replace allocated per bit. Types past bit 31 and 32 are where a 32-bit shortcut
// would go wrong.
test('worker queries visit a sparse 64-type mask in ascending type order', () => {
  const types = 64;
  const per = 10;
  const matching = new Set([0, 5, 33, 63]);
  const metadata = [];
  for (let t = 0; t < types; t++) {
    metadata.push({
      entityType: t,
      className: `QueryWideType${t}`,
      componentMask: (matching.has(t) ? 3n : 1n).toString(),
      startIndex: t * per,
      endIndex: (t + 1) * per,
      poolSize: per,
    });
  }
  // Every third slot active.
  Transform.active = Uint8Array.from({ length: types * per }, (_, i) => (i % 3 === 0 ? 1 : 0));
  GameObject.typeListVersions = new Int32Array(new SharedArrayBuffer(4 * types));
  bindLivingLists(metadata);
  newLivingFrame();
  const queries = QuerySystem.fromSerialized({ metadata, precomputedQueries: [{ name: 'A+B', queryMask: '3' }] });
  const ordered = [...matching].sort((a, b) => a - b);
  const all = ordered.flatMap((t) => Array.from({ length: per }, (_, k) => t * per + k));
  assert.deepEqual(Array.from(queries.query(BOTH)), all);
  const activeMatches = all.filter((i) => i % 3 === 0);
  assert.deepEqual(Array.from(queries.queryActiveEntities(BOTH)), activeMatches);
});

// E-265: a classes array the identity cache has not seen (a literal written in a tick) finds its mask by the classes
// themselves; the same mask as the hoisted array's and as the string key's, in any order; an iterable that is not an
// array and a class without an id still take the slow path every time.
test('a fresh classes literal gets the same query mask without the string key', () => {
  const querySystem = new QuerySystem();
  const hoisted = [QueryTestComponentA, QueryTestComponentB];
  const mask = querySystem._generateQueryMask(hoisted);
  assert.equal(mask, (1n << 0n) | (1n << 1n));
  let cacheSize = querySystem.queryMaskCache.size;
  assert.equal(querySystem._generateQueryMask([QueryTestComponentA, QueryTestComponentB]), mask);
  assert.equal(querySystem._generateQueryMask([QueryTestComponentB, QueryTestComponentA]), mask);
  assert.equal(querySystem._generateQueryMask([QueryTestComponentA]), 1n << 0n);
  assert.equal(querySystem._generateQueryMask([QueryTestComponentA]), 1n << 0n);
  assert.equal(querySystem._generateQueryMask(new Set([QueryTestComponentB])), 1n << 1n);
  assert.equal(querySystem._generateQueryMask(new Set([QueryTestComponentA, QueryTestComponentB])), mask);
  // No new string key for an order already seen: the second literal found the trie.
  assert.ok(querySystem.queryMaskCache.size <= cacheSize + 2);
  cacheSize = querySystem.queryMaskCache.size;
  for (let k = 0; k < 5; k++) querySystem._generateQueryMask([QueryTestComponentB, QueryTestComponentA]);
  assert.equal(querySystem.queryMaskCache.size, cacheSize);

  // A class with no id yet is not remembered: once it has one, the mask includes it.
  class Late {}
  Late.componentId = null;
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.equal(querySystem._generateQueryMask([QueryTestComponentA, Late]), (1n << 0n) | (1n << 64n), 'a bit no type has');
  } finally {
    console.warn = warn;
  }
  Late.componentId = 5;
  assert.equal(querySystem._generateQueryMask([QueryTestComponentA, Late]), (1n << 0n) | (1n << 5n));
});
