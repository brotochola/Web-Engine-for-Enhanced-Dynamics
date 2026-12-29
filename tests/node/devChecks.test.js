// DX-GUARDS: the debug build's run-time checks (src/core/debug/devChecks.js). On by default, off with
// config.debug.checks: false; the production bundle takes a stub with the same exports that does nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as real from '../../src/core/debug/devChecks.js';
import * as stub from '../../src/core/debug/stubs/devChecks.js';
import { GameObject } from '../../src/core/gameObject.js';
import { Scene } from '../../src/core/scene.js';
import { coreComponentData, initWorker, loadWorker, quietly } from '../bench/workerHarness.mjs';

class Probe extends GameObject {}
const sceneWith = (debug) => class Checked extends Scene {
  static entities = [[Probe, 2]];
  static config = { worldWidth: 2000, worldHeight: 2000, ...(debug ? { debug } : {}) };
};

test('a scene turns the checks on by default, and debug.checks: false turns them off', () => {
  real.setDevChecks(false);
  new (sceneWith(null))({});
  assert.equal(real.devChecksOn(), true);
  new (sceneWith({ checks: false }))({});
  assert.equal(real.devChecksOn(), false);
  new (sceneWith({ checks: true }))({});
  assert.equal(real.devChecksOn(), true);
});

test('the stub has every export of the real module, and does nothing', () => {
  assert.deepEqual(Object.keys(stub).sort(), Object.keys(real).sort());
  for (const [name, fn] of Object.entries(stub)) {
    assert.equal(typeof fn, 'function', name);
  }
  stub.setDevChecks(true);
  assert.equal(stub.devChecksOn(), false);
});

test('the production bundle takes the stub, on the page and in the workers', async () => {
  const { debugStubAliases } = await import('../../scripts/debugStubAliases.js');
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const aliases = debugStubAliases(root, true);
  assert.equal(
    aliases[path.resolve(root, 'src/core/debug/devChecks.js')],
    path.resolve(root, 'src/core/debug/stubs/devChecks.js'),
  );
  assert.deepEqual(debugStubAliases(root, false), {});
  // Every build of both configs (the bundles' and the workers') resolves by that one list: the production one
  // (WEED_PROD, read as a config loads) takes the stubs, the debug one none.
  const saved = process.env.WEED_PROD;
  try {
    for (const [prod, isProd] of [['true', true], ['', false]]) {
      process.env.WEED_PROD = prod;
      for (const file of ['webpack.bundle.config.js', 'webpack.config.js']) {
        const { default: configs } = await import(`${new URL(`../../${file}`, import.meta.url).href}?prod=${prod}`);
        assert.ok(configs.length > 0, file);
        for (const config of configs) {
          assert.deepEqual(config.resolve.alias, debugStubAliases(root, isProd), `${file}, prod ${isProd}`);
        }
      }
    }
  } finally {
    if (saved === undefined) delete process.env.WEED_PROD;
    else process.env.WEED_PROD = saved;
  }
});

test('every worker turns them on or off from the scene config', async () => {
  // A logic worker of its own (AbstractWorker's init, which every worker runs), on the smallest scene it takes.
  const first = await loadWorker('logicWorker.js', 'logicWorker');
  for (const [debug, on] of [[{ checks: false }, false], [{}, true], [{ checks: true }, true]]) {
    real.setDevChecks(!on);
    const worker = await quietly(() => new first.constructor(globalThis.self));
    await initWorker(worker, {
      config: { logic: { numberOfLogicWorkers: 1 }, debug },
      globalEntityCount: 1,
      buffers: { componentData: coreComponentData(1), bodyGeneration: new SharedArrayBuffer(4) },
      extra: { workerIndex: 0 },
    });
    assert.equal(real.devChecksOn(), on, JSON.stringify(debug));
  }
  real.setDevChecks(true);
});

// ---------------------------------------------------------------------------------------------------------------------
// E1: a class field named like an accessor.
// ---------------------------------------------------------------------------------------------------------------------

import { Component } from '../../src/core/component.js';
import { resetWarnOnce } from '../../src/util/dxWarn.js';

function warningsOf(fn) {
  const saved = console.warn;
  const lines = [];
  console.warn = (...a) => lines.push(a.join(' '));
  try {
    resetWarnOnce();
    real.setDevChecks(true);
    fn();
  } finally {
    console.warn = saved;
  }
  return lines;
}

class Health extends Component {
  static ARRAY_SCHEMA = { hp: Float32Array };
}

/** A page instance of each class, as Scene._createPageInstances makes them, once a scene has registered the classes. */
function pageInstances(...classes) {
  const Registering = class Registering extends Scene {
    static entities = classes.map((C) => [C, 2]);
    static config = { worldWidth: 2000, worldHeight: 2000 };
  };
  new Registering({});
  return classes.map((C) => new C(C.startIndex, undefined, null, { page: true }));
}

test('E1: a field that hides a component\'s or the engine\'s accessor is named, once per class', () => {
  class Soldier extends GameObject {
    static components = [Health];
    health = 3;
    x = 10;
    ammo = 5;
  }
  const [soldier] = pageInstances(Soldier);
  const lines = warningsOf(() => {
    real.checkFirstInstance(soldier);
    real.checkFirstInstance(new Soldier(Soldier.startIndex + 1, undefined, null, { page: true }));
  });
  assert.deepEqual(lines, [
    'WeedJS: Soldier has a field named health, which hides its Health component: this.health is the field, never ' +
      'the component. Rename the field.',
    "WeedJS: Soldier has a field named x, which hides GameObject's x: on a Soldier, this.x is the field, not the " +
      "engine's x. If the field is meant, a name of its own keeps both: rename it.",
  ]);
});

test('E1: fields with names of their own, and the engine\'s own fields, are silent', () => {
  class Medic extends GameObject {
    static components = [Health];
    heals = 2;
    target = null;
  }
  class Plain extends GameObject {}
  const [medic, plain] = pageInstances(Medic, Plain);
  assert.deepEqual(warningsOf(() => real.checkFirstInstance(medic)), []);
  assert.deepEqual(warningsOf(() => real.checkFirstInstance(plain)), []);
});

test('E1: off, nothing is said', () => {
  class Hidden extends GameObject {
    x = 1;
  }
  const [hidden] = pageInstances(Hidden);
  const lines = warningsOf(() => {
    real.setDevChecks(false);
    real.checkFirstInstance(hidden);
  });
  assert.deepEqual(lines, []);
});

// ---------------------------------------------------------------------------------------------------------------------
// E2: a field first written after onSpawned.
// ---------------------------------------------------------------------------------------------------------------------

import { Transform } from '../../src/components/transform.js';
import { resetFreeList } from '../../src/util/atomicFreeList.js';
import { bindLiving } from '../helpers/living.mjs';

/** A one-slot pool for `C` at index 0, its instance made by the class itself, as a logic worker makes it. */
function onePool(C) {
  Transform.initializeArrays(new SharedArrayBuffer(Transform.getBufferSize(1)), 1);
  Transform.x = new Float32Array(1);
  Transform.y = new Float32Array(1);
  Transform.rotation = new Float32Array(1);
  const top = new Int32Array(new SharedArrayBuffer(8));
  const links = new Uint16Array(1);
  resetFreeList(top, links, 1);
  C.startIndex = 0;
  C.endIndex = 1;
  C.poolSize = 1;
  C.entityType = 0;
  C.freeList = links;
  C.freeListTop = top;
  C._componentClassMap = {};
  const instance = Object.create(C.prototype);
  instance.index = 0;
  instance._hasComponents = {};
  instance._spawnAborted = false;
  C.instances = [instance];
  Transform.active[0] = 0;
  bindLiving([C]);
  return instance;
}

test('E2: a field first written after onSpawned is named by the audit, once; one written in onSpawned is not', () => {
  class Runner extends GameObject {
    onSpawned() {
      this.lane = 2;
    }
  }
  const runner = onePool(Runner);
  const lines = warningsOf(() => {
    Runner.spawn({});
    runner.target = 7; // what a tick would do
    real.auditFields((C) => C.getFirstActiveInstance(), 1e9);
    real.auditFields((C) => C.getFirstActiveInstance(), 2e9);
  });
  assert.deepEqual(lines, [
    "WeedJS: Runner's field target is first written after onSpawned (or by some spawns only): the object changes shape, " +
      'every method that saw the old one deoptimizes, and the field lives only in this worker. Declare it in the ' +
      'constructor (this.target = …).',
  ]);
});

test('E-540: a class\'s shape is noted at its first spawn only: later spawns walk none of their keys', () => {
  class Walker extends GameObject {}
  let walks = 0;
  const spawned = (fields) =>
    new Proxy(Object.assign(Object.create(Walker.prototype), fields), {
      ownKeys(target) {
        walks++;
        return Reflect.ownKeys(target);
      },
    });
  real.setDevChecks(true);
  real.noteSpawned(spawned({ lane: 1 }));
  assert.equal(walks, 1, 'the first spawn of the class');
  for (let k = 0; k < 50; k++) real.noteSpawned(spawned({ lane: 2 }));
  assert.equal(walks, 1, 'none after it');
});

test('E-540: a field only some spawns write is named, as one written after onSpawned is', () => {
  class Sometimes extends GameObject {
    onSpawned(config) {
      if (config.armed) this.ammo = 3;
    }
  }
  const one = onePool(Sometimes);
  const lines = warningsOf(() => {
    Sometimes.spawn({}); // the class's first spawn: its shape, no ammo
    one.despawn();
    Sometimes.spawn({ armed: true });
    real.auditFields((C) => C.getFirstActiveInstance(), 2.5e9); // between the other tests' clocks: theirs still audit
  });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /Sometimes's field ammo is first written after onSpawned \(or by some spawns only\)/);
});

test('E2: the audit runs once a second at most, and not when the checks are off', () => {
  class Jumper extends GameObject {}
  const jumper = onePool(Jumper);
  const lines = warningsOf(() => {
    Jumper.spawn({});
    real.auditFields((C) => C.getFirstActiveInstance(), 3e9);
    jumper.height = 1;
    real.auditFields((C) => C.getFirstActiveInstance(), 3e9 + 500);
  });
  assert.deepEqual(lines, [], 'half a second later: not yet');
  const off = warningsOf(() => {
    real.setDevChecks(false);
    real.auditFields((C) => C.getFirstActiveInstance(), 5e9);
  });
  assert.deepEqual(off, []);
});

// N-471: a plain field the spawn sets, with another logic worker to tick the entity. On real logic workers (when it
// speaks, and when not): onSpawnedFieldsWarning.test.js.

test('N-471: the spawn\'s own primitive fields are named against a fresh instance, once; objects and the constructor\'s values are not', () => {
  class Courier extends GameObject {
    speed = 1; // a key of the spawn's config writes it
    route = 'none';
    seed = this.index * 3; // from the index: the fresh instance, at the same one, has the same
    idle = NaN;
    path = []; // an object: each worker's own buffer
  }
  const [courier] = pageInstances(Courier); // a pool of 2
  courier.speed = 4;
  courier.route = 'none';
  courier.idle = NaN;
  courier.path = [1, 2];
  courier.cargo = 'mail'; // added by onSpawned
  courier.later = undefined; // added, but reads as a missing field does
  const lines = warningsOf(() => {
    real.noteSpawned(courier, -1, 3);
    real.noteSpawned(courier, -1, 3);
  });
  assert.deepEqual(lines, [
    "WeedJS: Courier's onSpawned (or its spawn config) sets this.speed and this.cargo, plain fields: with 3 logic " +
      'workers each worker has its own, and an entity ticks on the worker that owns it, which need not be the one that ' +
      "spawned it: there the tick reads the constructor's value or an earlier spawn's. Keep that state in a component " +
      'column, or pin the class to one worker (static forceProcessOnLogicWorker = 0).',
  ]);
});

test('N-471: a constructor that does not pass the options on leaves the entity its own instance', () => {
  class Legacy extends GameObject {
    constructor(index, config, logicWorker) {
      super(index, config, logicWorker);
      this.lane = 0;
    }
  }
  const legacy = onePool(Legacy);
  Legacy.poolSize = 2;
  const realm = GameObject.instances;
  GameObject.instances = [legacy];
  try {
    legacy.lane = 2;
    const lines = warningsOf(() => real.noteSpawned(legacy, -1, 2));
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^WeedJS: Legacy's onSpawned \(or its spawn config\) sets this\.lane, a plain field: with 2 logic workers/);
    assert.equal(GameObject.instances[0], legacy, 'the realm\'s table');
    assert.equal(Legacy.instances[0], legacy, 'the class\'s table');
  } finally {
    GameObject.instances = realm;
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// E3: a body flag written after the body exists.
// ---------------------------------------------------------------------------------------------------------------------

import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { BODY_DIRTY, bindBodySyncBuffers } from '../../src/box2d/box2dBodySync.js';

/** Two physics entities of class `C`, the body-sync buffers bound; slot 0's body waits to be made. */
function bodies(C) {
  const N = 2;
  Transform.initializeArrays(new SharedArrayBuffer(Transform.getBufferSize(N)), N);
  RigidBody.initializeArrays(new SharedArrayBuffer(RigidBody.getBufferSize(N)), N);
  Collider.initializeArrays(new SharedArrayBuffer(Collider.getBufferSize(N)), N);
  const generation = new SharedArrayBuffer(N * 4);
  const flags = bindBodySyncBuffers({
    bodyDirtyFlags: new SharedArrayBuffer(N * 4),
    bodyDirtyWords: new SharedArrayBuffer(4),
    bodyGeneration: generation,
  }).dirtyFlags;
  flags.generation = new Int32Array(generation);
  GameObject.classByType[5] = C;
  for (let i = 0; i < N; i++) {
    Transform.entityType[i] = 5;
    Transform.active[i] = 1;
    RigidBody.active[i] = 1;
    Collider.active[i] = 1;
  }
  flags[0] = BODY_DIRTY.LIFECYCLE;
  return flags;
}

test('E3: rigidBody.fixedRotation written after the body is made is named, once per class', () => {
  class Crate extends GameObject {}
  const flags = bodies(Crate);
  const lines = warningsOf(() => {
    new RigidBody(0).fixedRotation = 1; // the body is still to be made: it reads this
    flags[0] = 0; // the physics step made it
    new RigidBody(0).fixedRotation = 0;
    new RigidBody(1).fixedRotation = 1;
  });
  assert.deepEqual(lines, [
    'WeedJS: Crate writes rigidBody.fixedRotation after its Box2D body exists, so the body does not change. Use ' +
      'this.setFixedRotation(v) (or this.fixedRotation = v), which updates the body.',
  ]);
  assert.equal(RigidBody.fixedRotation[0], 0, 'the column is still written');
});

test('E3: without physics, or with the body still to be made, nothing is said', () => {
  class Barrel extends GameObject {}
  bodies(Barrel);
  const lines = warningsOf(() => {
    new RigidBody(0).fixedRotation = 1;
    bindBodySyncBuffers(null); // physics off
    new RigidBody(1).fixedRotation = 1;
  });
  assert.deepEqual(lines, []);
});

test('N-131: collider.isTrigger changed after the body is made makes the body again; the same value does nothing', () => {
  class Drop extends GameObject {}
  const flags = bodies(Drop);
  flags[0] = 0; // the physics step made both bodies
  flags[1] = 0;
  const lines = warningsOf(() => {
    new Collider(0).isTrigger = true;
    new Collider(1).isTrigger = 0; // already 0
  });
  assert.deepEqual(lines, [], 'nothing to warn about: the write reaches the body');
  assert.equal(Collider.isTrigger[0], 1);
  assert.equal(flags[0] & BODY_DIRTY.LIFECYCLE, BODY_DIRTY.LIFECYCLE, 'published for the next step');
  assert.equal(flags.generation[0], 1, 'a new generation: the physics step makes the body again, as a sensor');
  assert.equal(flags[1], 0, 'no change, no new body');
  assert.equal(flags.generation[1], 0);
  flags[0] = 0;
  new Collider(0).isTrigger = 1;
  assert.equal(flags[0], 0, 'the same value again');
});

test('N-135: collider.enableHitEvents changed after the body is made makes the body again; before, it marks only', () => {
  class Shell extends GameObject {}
  const flags = bodies(Shell);
  Transform.active[1] = 0; // slot 1 is not live yet: its creation reads the flag
  flags[0] = 0;
  new Collider(0).enableHitEvents = true;
  assert.equal(flags.generation[0], 1, 'a live body is made again, with hit events');
  new Collider(0).enableHitEvents = true;
  assert.equal(flags.generation[0], 1, 'the same value again: nothing');
  flags[1] = 0;
  new Collider(1).enableHitEvents = true;
  assert.equal(flags.generation[1], 0);
  assert.equal(flags[1] & BODY_DIRTY.LIFECYCLE, BODY_DIRTY.LIFECYCLE, 'not live: marked for its creation');
});

// ---------------------------------------------------------------------------------------------------------------------
// E4: a mass set by hand, replaced by the collider's.
// ---------------------------------------------------------------------------------------------------------------------

import { ShapeType } from '../../src/util/configDefaults.js';

/** Entity 0 and 1, circles of radius 10 (mass 100π), dynamic. */
function circles(C) {
  bodies(C);
  bindBodySyncBuffers(null);
  for (const i of [0, 1]) {
    Collider.shapeType[i] = ShapeType.Circle;
    Collider.radius[i] = 10;
    RigidBody.static[i] = 0;
    RigidBody.syncMassFromCollider(i);
  }
  real.slotReleased(0);
  real.slotReleased(1);
}

test('N-132: a mass set in onSpawned holds through the spawn\'s sync from the collider, in silence', () => {
  class Boulder extends GameObject {}
  circles(Boulder);
  const lines = warningsOf(() => {
    new RigidBody(0).mass = 50; // in onSpawned
    RigidBody.syncMassFromCollider(0, true); // GameObject.spawn, after onSpawned
  });
  assert.deepEqual(lines, []);
  assert.equal(RigidBody.mass[0], 50, 'the hand-set mass');
  assert.equal(RigidBody.invMass[0], Math.fround(1 / 50));
  // The next spawn of the slot starts over: the collider's mass again.
  RigidBody.clearMassByHand(0);
  RigidBody.syncMassFromCollider(0, true);
  assert.equal(RigidBody.mass[0], Math.fround(Math.PI * 100));
});

test('N-132: a mass set and then a shape changed in onSpawned takes the shape\'s mass (E4 names it)', () => {
  class Rocker extends GameObject {}
  circles(Rocker);
  const lines = warningsOf(() => {
    new RigidBody(0).mass = 50;
    new Collider(0).radius = 20; // the shape's sync replaces it
    RigidBody.syncMassFromCollider(0, true);
  });
  assert.equal(RigidBody.mass[0], Math.fround(Math.PI * 400));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^WeedJS: Rocker's rigidBody\.mass, set by hand to 50, was replaced by its collider's 1256\.637: a change of the collider's shape/);
});

test('E4: a mass set by hand, replaced when the collider\'s shape changes, is named', () => {
  class Ball extends GameObject {}
  circles(Ball);
  const lines = warningsOf(() => {
    new RigidBody(0).mass = 2;
    new Collider(0).radius = 20;
  });
  assert.deepEqual(lines, [
    "WeedJS: Ball's rigidBody.mass, set by hand to 2, was replaced by its collider's 1256.637: a change of the " +
      "collider's shape sets the mass from it again. Set the mass after the shape.",
  ]);
});

test('E4: a mass set after the shape, the same mass, a static body, or a released slot are silent', () => {
  class Rock extends GameObject {}
  circles(Rock);
  const lines = warningsOf(() => {
    new Collider(0).radius = 20;
    new RigidBody(0).mass = 2; // after the shape: kept
    new RigidBody(1).mass = Math.fround(Math.PI * 100);
    RigidBody.syncMassFromCollider(1, true); // the same mass back
    RigidBody.static[0] = 1;
    new Collider(0).radius = 30; // a static body's mass does not move it
    new RigidBody(1).mass = 7;
    real.slotReleased(1); // despawned: the next entity in the slot set nothing
    RigidBody.syncMassFromCollider(1, true);
  });
  assert.deepEqual(lines, []);
});

// ---------------------------------------------------------------------------------------------------------------------
// E7: a key name the keyboard map does not have.
// ---------------------------------------------------------------------------------------------------------------------

import { Keyboard } from '../../src/core/keyboard.js';

function keyboard() {
  const map = { a: 0, s: 1, ' ': 2, shift: 3, arrowleft: 4, f1: 5 };
  Keyboard.initialize(new Uint8Array(12), map);
  return map;
}

test('E7: a key name the engine does not read is named once, with the nearest it reads', () => {
  keyboard();
  const lines = warningsOf(() => {
    assert.equal(Keyboard.isDown('spacee'), false);
    assert.equal(Keyboard.isDown('spacee'), false);
    assert.equal(Keyboard.isPressed('arowleft'), false);
    assert.equal(Keyboard.isDown('insert'), false);
  });
  const reads = 'It reads the letters, digits, punctuation, arrows (arrowleft …), f1 to f12, space, enter, escape, tab, ' +
    'backspace, delete, shift, control, alt, meta, pageup, pagedown, home and end: KeyboardEvent.key, in any case.';
  assert.deepEqual(lines, [
    `WeedJS: Keyboard: "spacee" is not a key the engine reads, so it is never down. Did you mean "space"? ${reads}`,
    `WeedJS: Keyboard: "arowleft" is not a key the engine reads, so it is never down. Did you mean "arrowleft"? ${reads}`,
    `WeedJS: Keyboard: "insert" is not a key the engine reads, so it is never down. ${reads}`,
  ]);
});

test('E7: keys it reads, in any case and by their other names, are silent', () => {
  keyboard();
  const lines = warningsOf(() => {
    for (const k of ['a', 'A', 'space', 'Space', 'spacebar', ' ', 'Shift', 'ArrowLeft', 'F1']) Keyboard.isDown(k);
  });
  assert.deepEqual(lines, []);
});

// N-325: Predator at crowd 2.5 left 6.8 % of its entities in no grid cell and in no neighbour list, and nothing said so.
test('entities past a full grid cell warn once, with the count and the fix; none past it, nothing', () => {
  const lines = warningsOf(() => {
    real.cellOverflow(0, 32);
    real.cellOverflow(2600, 32);
    real.cellOverflow(2700, 32);
  });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /2600 times in a frame an entity did not fit a full spatial grid cell \(spatial\.maxEntitiesPerCell 32\)/);
  assert.match(lines[0], /Raise spatial\.maxEntitiesPerCell/);
  const off = warningsOf(() => {
    real.setDevChecks(false);
    real.cellOverflow(2600, 32);
  });
  assert.deepEqual(off, []);
});

// DX-CONFIGCHECK: a neighbour list cut at maxNeighbors keeps the grid scan's first candidates, and nothing said so.
test('neighbour lists cut at spatial.maxNeighbors warn once, with the count and the fix; none cut, nothing', () => {
  const lines = warningsOf(() => {
    real.neighborCapHit(0, 64);
    real.neighborCapHit(37, 64);
    real.neighborCapHit(40, 64);
  });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /37 neighbour lists in a frame reached spatial\.maxNeighbors \(64\)/);
  assert.match(lines[0], /not the nearest/);
  assert.match(lines[0], /Raise spatial\.maxNeighbors/);
  const off = warningsOf(() => {
    real.setDevChecks(false);
    real.neighborCapHit(37, 64);
  });
  assert.deepEqual(off, []);
});
