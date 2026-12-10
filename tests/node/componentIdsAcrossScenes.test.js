import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = globalThis.window || {};
const { Scene } = await import('../../src/core/scene.js');
const { Component } = await import('../../src/core/component.js');
const { GameObject } = await import('../../src/core/gameObject.js');
const { QuerySystem } = await import('../../src/core/querySystem.js');
const { teardownSceneSharedState } = await import('../../src/util/sceneSharedBuffers.js');

// A component's id is its bit in the query masks, given out from 0 by each scene. A game's classes live longer than a
// scene: one that kept its id in the next level shared it with whatever component that level numbered the same.
// One that extends another is a component apart too: its own id, its own columns.

class Health extends Component { static ARRAY_SCHEMA = { hp: Float32Array }; }
class Armor extends Component { static ARRAY_SCHEMA = { plates: Float32Array }; }
class Fuel extends Component { static ARRAY_SCHEMA = { litres: Float32Array }; }
/** A kind of Health: its own component, with an id of its own. */
class Shield extends Health { static ARRAY_SCHEMA = { hp: Float32Array, power: Float32Array }; }
class Soldier extends GameObject { static components = [Health]; }
class Tank extends GameObject { static components = [Armor]; }
class Truck extends GameObject { static components = [Fuel, Health]; }
class Guard extends GameObject { static components = [Shield]; }

const config = { worldWidth: 2000, worldHeight: 2000 };
class LevelOne extends Scene { static config = config; static entities = [[Soldier, 3]]; }
class LevelThree extends Scene { static config = config; static entities = [[Soldier, 3], [Guard, 2]]; }
class LevelTwo extends Scene { static config = config; static entities = [[Tank, 4], [Truck, 5]]; }

/** What Query.query answers in the scene, by entity index. */
function queryIn(scene) {
  const system = new QuerySystem();
  system.buildQueries(scene.registeredClasses.map((r) => ({ class: r.class, count: r.count, startIndex: r.startIndex, entityType: r.entityType })));
  return (...components) => Array.from(system.query(components));
}

function indicesOf(scene, EntityClass) {
  const r = scene.registeredClasses.find((c) => c.class === EntityClass);
  return Array.from({ length: r.count }, (_, k) => r.startIndex + k);
}

const warn = console.warn;
test.beforeEach(() => { console.warn = () => {}; });
test.afterEach(() => { console.warn = warn; });

test('each scene numbers its own components: a query in the second level finds only its component\'s entities', () => {
  const one = new LevelOne({});
  assert.deepEqual(queryIn(one)(Health), indicesOf(one, Soldier));
  teardownSceneSharedState(one);

  const two = new LevelTwo({});
  const ids = Object.values(two.componentPools).map((p) => p.ComponentClass.componentId);
  assert.equal(new Set(ids).size, ids.length, `two components share an id: ${ids}`);
  const query = queryIn(two);
  assert.deepEqual(query(Health), indicesOf(two, Truck));
  assert.deepEqual(query(Armor), indicesOf(two, Tank));
  teardownSceneSharedState(two);
});

test('a component that extends another has an id of its own', () => {
  const three = new LevelThree({});
  const query = queryIn(three);
  assert.deepEqual(query(Shield), indicesOf(three, Guard));
  assert.deepEqual(query(Health), indicesOf(three, Soldier));
  teardownSceneSharedState(three);
});

test('a component that extends another writes its own columns', () => {
  for (const C of [Health, Shield]) C.initializeArrays(new SharedArrayBuffer(C.getBufferSize(2)), 2);
  const shield = new Shield(1);
  shield.hp = 30;
  shield.power = 7;
  assert.deepEqual([Shield.hp[1], Shield.power[1]], [30, 7]);
  assert.equal(Health.hp[1], 0);
  Health.hp[1] = 99;
  assert.equal(shield.hp, 30);
  for (const C of [Health, Shield]) C.clearArrays();
});

test('a query for a component no entity of the scene has finds nothing, not everything', () => {
  const one = new LevelOne({});
  const query = queryIn(one);
  assert.deepEqual(query(Armor), []);
  assert.deepEqual(query(Health, Armor), [], 'nor every entity with the rest');
  assert.deepEqual(query(Health), indicesOf(one, Soldier));
  teardownSceneSharedState(one);
});
