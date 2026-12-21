import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';

import { GameObject } from '../../src/core/gameObject.js';
import { Box2d } from '../../src/core/box2d.js';
import {
  Transform,
  LINK_COUNT,
  LINK_LIST_COUNT,
  LINK_LIST_SEQ,
  LINK_ORPHAN_HEAD,
  LINK_ORPHAN_TAIL,
  LINK_VERSION,
  LINK_WORDS,
  LINK_ORPHAN_CAP,
  linkRegionLayout,
} from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { gatherEntityTable } from '../../src/core/save/entitySaveSnapshot.js';
import { restoreSave, tableField } from '../helpers/saveTable.mjs';
import { resetFreeList, getFreeListCount } from '../../src/util/atomicFreeList.js';
import { popFreeIndex } from '../helpers/freeList.mjs';
import { bindEntityIdWidth } from '../../src/util/entityIdWidth.js';
import { resetWarnOnce } from '../../src/util/dxWarn.js';
import { loadWorker } from '../bench/workerHarness.mjs';
import { COMPOSE_LATE, beginLogicFrame, claimBitOf, endLogicFrame } from '../../src/core/logicFrameClaim.js';
import { Messages } from '../../src/core/messages.js';
import { bindPhysicsComponents } from '../../src/box2d/physicsHost.js';
import { bootPhysicsBodies } from '../helpers/physicsWorkerBodies.mjs';
import { useChildKernelOnPhysics, usePlaceKernelOnPhysics } from '../helpers/childKernel.mjs';

// DX-PARENT / DX-PARENTTREE (Transform.parent): an entity follows another (a car's lights follow the car), in trees of
// any depth, with a body or without one, with physics or without. N-711: logic writes each body-less child's pose at the
// end of its frame, parents before children (the real logic worker's afterUpdate and _composeChildren, on
// src/core/childLinks.js); it finds the children whose parent despawned (the parent's life moved) and queues them, and
// their own children, for logic0, which despawns them (_drainOrphanedChildren). Physics drives a kinematic child by
// velocity before its step (DX-KINEMATIC). Physics here is the shipped worker on the shipped Box2D wasm
// (physicsWorkerBodies.mjs), its components the ones this realm's logic writes: the game moves a body with its setters
// (a SET_TRANSFORM) and the next step makes it and applies it; a paused frame is a step at a time scale of 0. A frame
// here is physics' step and then the end of logic's frame. Pre-render composes a body-less child from its parent's drawn
// pose (the real pre-render worker's _composeChildren and _displayPose). Logic links and unlinks through GameObject:
// spawn keys, transform.parent (which keeps the child where it is), the loop check, the warnings, and the slot claimed
// once per despawn.

const NONE = 0xffff;
const N = 10;
/** The worker's frames at 64 Hz: one Box2D step of 1/64 s each, so the velocities below move bodies exactly. */
const FPS = 64;

const logic = await loadWorker('logicWorker.js', 'logicWorker');
const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');

/** What logic's child walk listed: its length and the link version it was built from. */
function composed() {
  return { childCount: logic._childLinks.count, childVersion: logic._childLinks.version };
}

class Car extends GameObject {}
Car.components = [RigidBody, Collider];
class Light extends GameObject {}
class Crate extends GameObject {}
Crate.components = [Collider];
/** A body-less entity: a group, a pivot. */
class Sign extends GameObject {}
/** A car whose onSpawned spawns its two lights, as a game spawns a car with its headlights. */
class LitCar extends GameObject {
  onSpawned() {
    Light.spawn({ parent: this, localX: 20, localY: -6 });
    Light.spawn({ parent: this, localX: 20, localY: 6 });
  }
}
LitCar.components = [RigidBody, Collider];

function pool(C, start, size, type) {
  GameObject._assignComponentClassMap(C);
  C.startIndex = start;
  C.endIndex = start + size;
  C.poolSize = size;
  C.entityType = type;
  C.freeListTop = new Int32Array(new SharedArrayBuffer(8));
  C.freeList = new Uint16Array(new SharedArrayBuffer(size * 2));
  resetFreeList(C.freeListTop, C.freeList, size, 1);
  C.instances = [];
  GameObject.classByType[type] = C;
  for (let i = start; i < start + size; i++) new C(i);
}

/** The physics worker of the running test (each world boots its own; the last one's bindings are let go first). */
let booted = null;

/**
 * A scene of N entities: Car 0-1, Light 2-6, Crate 7, Sign 8, LitCar 9 (no room for its lights in the Light pool's
 * own test), its components in Box2D's memory and its pose on Box2D's channels, as a scene lays them out. Physics is
 * the shipped worker on them, no gravity and no sleep: `physics.step()` is one of its frames, 1/FPS s (bodies made,
 * commands applied, kinematic children driven, the step), and then the end of logic's frame (N-711: the body-less
 * children written, the orphans queued, the list published); `physics.pausedStep()` the same at a time scale of 0. Returns the body generations and physics.
 */
function world() {
  bindEntityIdWidth(16);
  resetWarnOnce();
  Box2d.physicsWorkerAbsent = false;
  if (booted) booted.release();
  const clockData = new SharedArrayBuffer(4);
  const timeScale = new Float32Array(clockData);
  timeScale[0] = 1;
  booted = bootPhysicsBodies(N, {
    physics: { gravity: { x: 0, y: 0 }, sleeping: false },
    buffers: { clockData },
  });
  // Logic's child walk on its kernel, in Box2D's memory with Transform's columns, as a scene's logic worker has it.
  useChildKernelOnPhysics(logic, booted, N);
  GameObject.nextTick = null;
  GameObject.forceProcessOnLogicWorker = null;
  GameObject.classByType = [];
  GameObject.instances = [];
  pool(Car, 0, 2, 0);
  pool(Light, 2, 5, 1);
  pool(Crate, 7, 1, 2);
  pool(Sign, 8, 1, 3);
  pool(LitCar, 9, 1, 4);
  const generation = new Int32Array(booted.init.buffers.bodyGeneration);
  const physics = booted;
  const step = physics.step;
  physics.step = () => {
    step(1000 / FPS);
    logic.afterUpdate();
  };
  physics.pausedStep = () => {
    timeScale[0] = 0;
    try {
      physics.step();
    } finally {
      timeScale[0] = 1;
    }
  };
  return { generation, physics };
}

/** The game teleports body i to (x, y), turned by angle, with its setters: physics' next step puts it there. */
function moveBody(i, x, y, angle) {
  const entity = GameObject.instances[i];
  entity.setPosition(x, y);
  entity.rotation = angle;
}

/** What the physics worker says with console.warn while fn runs (its own console, quiet otherwise). */
function physicsWarnings(physics, fn) {
  const own = physics.scope.globals.console;
  const quiet = own.warn;
  const warnings = [];
  own.warn = (m) => warnings.push(String(m));
  try {
    fn();
  } finally {
    own.warn = quiet;
  }
  return warnings;
}

function near(actual, expected, what) {
  assert.ok(Math.abs(actual - expected) < 1e-4, `${what}: ${actual}, expected ${expected}`);
}

/**
 * The child's pose is its parent's turned local offset. The parent's turn is its (rotC, rotS): Box2D's rotation column
 * of a body is its angle as Box2D approximates it (1e-5 off), and the child's rotation is that plus localRotation.
 */
function assertFollows(child, parent, lx, ly, lr = 0) {
  const pc = Transform.rotC[parent];
  const ps = Transform.rotS[parent];
  near(Transform.x[child], Transform.x[parent] + pc * lx - ps * ly, 'x');
  near(Transform.y[child], Transform.y[parent] + ps * lx + pc * ly, 'y');
  near(Transform.rotC[child], pc * Math.cos(lr) - ps * Math.sin(lr), 'rotC');
  near(Transform.rotS[child], ps * Math.cos(lr) + pc * Math.sin(lr), 'rotS');
  near(Math.cos(Transform.rotation[child]), Math.cos(Transform.rotation[parent] + lr), 'rotation');
}

function captureWarnings(fn) {
  const warnings = [];
  const warn = console.warn;
  console.warn = (m) => warnings.push(String(m));
  try {
    fn();
  } finally {
    console.warn = warn;
  }
  return warnings;
}

function publishedList() {
  assert.equal(Atomics.load(Transform.links, LINK_LIST_SEQ) & 1, 0, 'the published list is not being written');
  return Array.from(Transform.childList.subarray(0, Atomics.load(Transform.links, LINK_LIST_COUNT)));
}

test("Transform's link region: physics binds the same bytes (16- and 32-bit ids, at a byte offset)", () => {
  try {
    for (const width of [16, 32]) {
      bindEntityIdWidth(width);
      const n = 37;
      const byte = 64 * 5;
      const sab = new SharedArrayBuffer(byte + Transform.getBufferSize(n));
      Transform.initializeArrays(sab, n, byte);
      // The physics host's binding (RigidBody's and Collider's columns on a buffer of their own).
      const other = new SharedArrayBuffer(RigidBody.getBufferSize(n) + Collider.getBufferSize(n));
      const { transform, transformLinks: links } = bindPhysicsComponents(
        { Transform: sab, RigidBody: other, Collider: other },
        { Transform: byte },
        n,
        width,
      );
      assert.deepEqual(Object.keys(transform), Object.keys(Transform.ARRAY_SCHEMA), 'the same columns');
      for (const name of Object.keys(transform)) {
        assert.equal(transform[name].constructor, Transform[name].constructor, `${name}'s type (${width}-bit ids)`);
        assert.equal(transform[name].byteOffset, Transform[name].byteOffset, `${name} at the same byte`);
        assert.equal(transform[name].length, Transform[name].length, `${name} the same length`);
      }
      assert.equal(transform.parent.constructor, width === 32 ? Uint32Array : Uint16Array);
      assert.equal(Transform.parent[0], width === 32 ? 0xffffffff : 0xffff, 'no parent at first');
      for (const [name, mine] of [
        ['links', links.words],
        ['parentLife', links.parentLife],
        ['childList', links.list],
        ['orphans', links.orphans],
        ['life', links.life],
      ]) {
        assert.equal(mine.byteOffset, Transform[name].byteOffset, `${name} at the same byte (${width}-bit ids)`);
        assert.equal(mine.length, Transform[name].length, `${name} the same length`);
      }
      // N-677: the pre-render frame each life ended in, after the lives (physics does not bind it).
      assert.equal(Transform.lifeEnd.byteOffset, Transform.life.byteOffset + Transform.life.byteLength, 'lifeEnd after life');
      assert.equal(Transform.lifeEnd.length, n);
      // E-692: then each entity's moved mark, then the capture's pending slots, a byte each on 8 bytes.
      const lifeEndEnd = Transform.lifeEnd.byteOffset + Transform.lifeEnd.byteLength;
      assert.equal(Transform._poseMoved.byteOffset, lifeEndEnd, 'the marks after lifeEnd');
      assert.equal(Transform._poseMoved.length, n);
      assert.equal(Transform._posePending.byteOffset, lifeEndEnd + ((n + 7) & ~7), 'the pending slots after the marks');
      assert.equal(Transform._posePending.length, n);
      // E-699: then the turned marks (rotation and z), a byte each on 8 bytes.
      assert.equal(Transform._poseTurned.byteOffset, lifeEndEnd + 2 * ((n + 7) & ~7), 'the turned marks after the pending slots');
      assert.equal(Transform._poseTurned.length, n);
      // E-701: then the pending summary, a byte a chunk of 4 096 entities, on 8 bytes.
      const chunks = Math.ceil(n / 4096);
      assert.equal(Transform._posePendingChunks.byteOffset, lifeEndEnd + 3 * ((n + 7) & ~7), 'the summary after the turned marks');
      assert.equal(Transform._posePendingChunks.length, chunks);
      const end = Transform._posePendingChunks.byteOffset + ((chunks + 7) & ~7);
      assert.equal(end, sab.byteLength, 'the region ends the block getBufferSize sized');
      assert.equal(linkRegionLayout(n).bytes,
        LINK_WORDS * 4 + n * 16 + LINK_ORPHAN_CAP * 4 + 3 * ((n + 7) & ~7) + ((chunks + 7) & ~7));
    }
  } finally {
    bindEntityIdWidth(16);
  }
});

test("with no link logic's frame end reads one word and walks nothing; an entity without a parent pays nothing", () => {
  const { physics } = world();
  const car = Car.spawn({ x: 10, y: 20, width: 40, height: 20 });
  assert.ok(car);
  moveBody(car.index, 50, 60, 0.5);
  physics.step();
  physics.step();
  near(car.x, 50, 'the steps ran: the car is where the game put it');
  assert.deepEqual(composed(), { childCount: 0, childVersion: 0 }, 'no rebuild: the version never moved');
  assert.equal(Atomics.load(Transform.links, LINK_VERSION), 0, 'no link was ever made');
  assert.equal(Atomics.load(Transform.links, LINK_LIST_SEQ), 0, 'no list built, nothing published');
  assert.equal(Transform.links[LINK_ORPHAN_HEAD], 0);
  assert.equal(car.transform.parent, null);
});

test("with no link logic's pose writes never read the parent column (N-218: at 250 000 entities it missed the cache)", () => {
  world();
  const sign = Sign.spawn({ x: 2, y: 2 });
  const light = Light.spawn({ x: 3, y: 3 });
  const column = Transform.parent;
  let reads = 0;
  Transform.parent = new Proxy(column, {
    get(target, key) {
      if (typeof key === 'string' && key !== 'length' && Number.isInteger(+key)) reads++;
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  try {
    sign.x = 5;
    sign.y = 6;
    sign.setPosition(7, 8);
    sign.rotation = 0.5;
    sign.setRotationCS(0, 1);
    assert.equal(reads, 0, 'no link: no parent read');
    assert.equal(Transform.x[sign.index], 7);
    assert.equal(Transform.rotS[sign.index], 1);
  } finally {
    Transform.parent = column;
  }
  // A link anywhere and the writes check again: a write to the child is ignored.
  const car = Car.spawn({ x: 0, y: 0, width: 40, height: 20 });
  captureWarnings(() => {
    light.transform.parent = car;
    light.setPosition(100, 100);
  });
  assert.notEqual(Transform.x[light.index], 100, "the child's write is still ignored once a link exists");
});

test('a child follows its rotated parent in the same frame', () => {
  const { physics } = world();
  const car = Car.spawn({ x: 100, y: 50, width: 40, height: 20 });
  const front = Light.spawn({ parent: car, localX: 30, localY: -8 });
  const turned = Light.spawn({ parent: car.index, localX: -12, localY: 4, localRotation: Math.PI / 4 });
  assert.ok(car && front && turned);
  assert.equal(front.transform.parent, car.index);
  assert.equal(turned.transform.parent, car.index, 'an index links as the entity does');
  assert.equal(Atomics.load(Transform.links, LINK_COUNT), 2);
  // Linked, it is where its parent puts it before the next frame.
  near(front.x, 130, 'x at the link');
  near(front.y, 42, 'y at the link');

  for (const [x, y, angle] of [
    [200, 100, Math.PI / 2],
    [210, 90, -2.5],
    [-40, 300, 3.1],
  ]) {
    // The game puts the car there, turned; physics' step applies it, and logic writes the children at the end of its
    // frame.
    moveBody(car.index, x, y, angle);
    physics.step();
    assertFollows(front.index, car.index, 30, -8);
    assertFollows(turned.index, car.index, -12, 4, Math.PI / 4);
    assert.ok(Transform.rotation[turned.index] > -Math.PI && Transform.rotation[turned.index] <= Math.PI, 'rotation wrapped');
  }
  // Box2D moves and turns the car itself (its velocities): the children are where the step left it.
  car.setVelocity(FPS * 5, -FPS * 3);
  car.angularVelocity = 2;
  const from = car.x;
  physics.step();
  physics.step();
  near(car.x - from, 10, 'the step moved the car');
  assertFollows(front.index, car.index, 30, -8);
  assertFollows(turned.index, car.index, -12, 4, Math.PI / 4);
  assert.deepEqual(publishedList().sort(), [front.index, turned.index].sort(), 'the list pre-render composes');

  // A new local offset is taken at the next step.
  front.transform.localX = 0;
  front.transform.localY = 10;
  physics.step();
  assertFollows(front.index, car.index, 0, 10);
  assert.equal(car.transform.parent, null, 'the parent has none');
});

test('transform.parent on a live entity links it where it is; null unlinks it, and it stays where it is', () => {
  const { physics } = world();
  const car = Car.spawn({ x: 0, y: 0, width: 40, height: 20 });
  const light = Light.spawn({ x: 5, y: 5 });
  light.transform.parent = car;
  assert.deepEqual([light.transform.localX, light.transform.localY], [5, 5], 'its offset from where it is');
  moveBody(car.index, 100, 100, 0);
  physics.step();
  near(light.x, 105, 'follows');
  light.transform.localX = 10;
  physics.step();
  near(light.x, 110, 'at its new offset');
  light.transform.parent = null;
  assert.equal(light.transform.parent, null);
  assert.equal(Atomics.load(Transform.links, LINK_COUNT), 0);
  moveBody(car.index, 400, 400, 1);
  physics.step();
  near(light.x, 110, 'stays where it was unlinked');
  assert.deepEqual(publishedList(), []);
  light.x = 7;
  near(light.x, 7, 'its own again: logic moves it');
});

test("the parent's despawn takes the child within a frame", () => {
  const { physics } = world();
  const car = Car.spawn({ x: 100, y: 50, width: 40, height: 20 });
  const light = Light.spawn({ parent: car, localX: 30 });
  moveBody(car.index, 120, 50, 0);
  physics.step();
  near(light.x, 150, 'follows');

  // Frame n: logic despawns the car. Its walk at the end of the frame finds the light orphaned, leaves it where it was
  // and queues it.
  car.despawn();
  physics.step();
  near(light.x, 150, 'not written once orphaned');
  assert.equal(Transform.active[light.index], 1, 'still alive this frame');
  assert.equal(Transform.links[LINK_ORPHAN_HEAD] - Transform.links[LINK_ORPHAN_TAIL], 1, 'queued for logic0');
  assert.deepEqual(publishedList(), [], 'out of the published list');

  // Frame n + 1: logic0 despawns it first thing.
  assert.equal(logic._drainOrphanedChildren(), 1);
  assert.equal(Transform.active[light.index], 0, 'gone');
  assert.equal(Transform.parent[light.index], NONE, 'its link released');
  assert.equal(Atomics.load(Transform.links, LINK_COUNT), 0);
  assert.equal(Transform.links[LINK_ORPHAN_TAIL], Transform.links[LINK_ORPHAN_HEAD]);
  physics.step();
  assert.equal(Transform.links[LINK_ORPHAN_HEAD] - Transform.links[LINK_ORPHAN_TAIL], 0, 'not queued again');
  assert.equal(composed().childCount, 0, 'logic no longer lists it');
  assert.deepEqual(publishedList(), []);
});

test('a reused slot inherits nothing: no child follows the next car in its slot, and a new light has no parent', () => {
  const { physics, generation } = world();
  const car = Car.spawn({ x: 100, y: 50, width: 40, height: 20 });
  const carIndex = car.index;
  const light = Light.spawn({ parent: car, localX: 30, localY: 2, localRotation: 1 });
  const lightIndex = light.index;
  moveBody(carIndex, 100, 50, 0);
  physics.step();
  const before = { x: light.x, y: light.y };

  // In one logic frame the car despawns and another spawns into its slot (the free list hands the same one back).
  const life0 = Transform.life[carIndex];
  car.despawn();
  const next = Car.spawn({ x: 900, y: 900, width: 40, height: 20 });
  assert.equal(next.index, carIndex, 'the same slot');
  assert.equal(Transform.life[carIndex], life0 + 1, 'the despawn ended its life');
  assert.notEqual(generation[carIndex], 0);
  moveBody(carIndex, 905, 900, 0.3);
  physics.step();
  near(light.x, before.x, 'did not jump to the new car');
  near(light.y, before.y, 'did not jump to the new car');
  assert.equal(logic._drainOrphanedChildren(), 1, 'despawned at the next frame');
  assert.equal(Transform.active[lightIndex], 0);

  // A light spawned into the old light's slot: no parent, no offset.
  const fresh = Light.spawn({ x: 1, y: 2 });
  assert.equal(fresh.index, lightIndex, 'the same slot');
  assert.equal(fresh.transform.parent, null);
  assert.equal(fresh.transform.localX, 0);
  assert.equal(fresh.transform.localY, 0);
  assert.equal(fresh.transform.localRotation, 0);
  physics.step();
  near(fresh.x, 1, 'its own pose');
  assert.equal(Atomics.load(Transform.links, LINK_COUNT), 0);
});

test("a link made in the parent's onSpawned waits for its activation, and then follows it", () => {
  const { physics, generation } = world();
  // The light pool has room for LitCar's two lights.
  const car = LitCar.spawn({ x: 300, y: 200, width: 40, height: 20 });
  assert.ok(car);
  const lights = [];
  for (let i = Light.startIndex; i < Light.endIndex; i++) if (Transform.parent[i] === car.index) lights.push(i);
  assert.equal(lights.length, 2);
  for (const l of lights) assert.equal(Transform.parentLife[l], Transform.life[car.index], 'the life it lives in');
  assert.ok(generation);
  assert.ok(Atomics.load(Transform.links, LINK_VERSION) > 0);
  moveBody(car.index, 320, 210, Math.PI);
  physics.step();
  assertFollows(lights[0], car.index, 20, Transform.localY[lights[0]]);
  assertFollows(lights[1], car.index, 20, Transform.localY[lights[1]]);
  assert.equal(Transform.links[LINK_ORPHAN_HEAD], 0, 'no orphan on the way');
});

test('a waiting link (its parent still spawning) is neither written nor orphaned; an aborted parent orphans it', () => {
  const { physics } = world();
  // Physics steps in the middle of the parent's onSpawned, after its light spawned and linked: the link waits.
  let midSpawn = null;
  class StepCar extends GameObject {
    onSpawned() {
      const light = Light.spawn({ parent: this, localX: 5 });
      midSpawn = { light: light.index, life: Transform.parentLife[light.index] };
      Transform.bumpLinks(); // another link changed meanwhile: logic lists this one too
      physics.step();
    }
  }
  StepCar.components = [RigidBody, Collider];
  pool(StepCar, 9, 1, 4);
  const car = StepCar.spawn({ x: 10, y: 10, width: 40, height: 20 });
  assert.equal(midSpawn.life, Transform.life[car.index], 'the link waited, in the life its parent activated in');
  assert.equal(Transform.links[LINK_ORPHAN_HEAD], 0, 'not taken for an orphan mid-spawn');
  assert.equal(logic._drainOrphanedChildren(), 0);
  moveBody(car.index, 60, 10, 0);
  physics.step();
  near(Transform.x[midSpawn.light], 65, 'follows once its parent is active');

  // That car goes, and its light with it.
  car.despawn();
  physics.step();
  assert.equal(logic._drainOrphanedChildren(), 1);

  // A parent whose onSpawned spawns a light and then gives up (despawns itself): the light is an orphan.
  let orphan = -1;
  class GiveUpCar extends GameObject {
    onSpawned() {
      orphan = Light.spawn({ parent: this, localX: 5 }).index;
      this.despawn();
    }
  }
  GiveUpCar.components = [RigidBody, Collider];
  pool(GiveUpCar, 9, 1, 4);
  assert.equal(GiveUpCar.spawn({ x: 0, y: 0, width: 40, height: 20 }), null, 'its spawn aborted');
  assert.equal(Transform.parent[orphan], GiveUpCar.startIndex, 'the light is still linked to the slot');
  assert.notEqual(Transform.parentLife[orphan], Transform.life[GiveUpCar.startIndex], 'to a life that ended');
  physics.step();
  assert.equal(logic._drainOrphanedChildren(), 1, 'the walk queued it and logic0 despawned it');
  assert.equal(Transform.active[orphan], 0);
});

test('a parent taken from its pool on another thread (the page) and not set up yet: the link waits for it', () => {
  const { physics } = world();
  Messages.spawnGen = new Uint16Array(N);
  try {
    // The page's two spawns in one frame: the parent's index is reserved, its setup still on its way to logic0, and
    // the child (spawned by message, on another road) is set up first.
    const take = () => {
      const i = popFreeIndex(Car.freeListTop, Car.freeList, Car.startIndex);
      Messages.reserveGeneration(i);
      return i;
    };
    const p = take();
    const warnings = captureWarnings(() => {
      const light = Light.spawn({ parent: p, localX: 30 });
      assert.equal(Transform.parent[light.index], p, 'linked to the parent on its way');
      physics.step();
      assert.equal(Transform.links[LINK_ORPHAN_HEAD], 0, 'waiting, not orphaned');
      GameObject._spawnAt(Car, { x: 100, y: 50, width: 40, height: 20 }, p);
      moveBody(p, 120, 50, 0);
      physics.step();
      near(light.x, 150, 'follows once its parent is set up');
    });
    assert.deepEqual(warnings, []);

    // A parent whose setup gives up (its spawn undone): that life ends, and the child is an orphan.
    const q = take();
    const orphan = Light.spawn({ parent: q, localX: 5 }).index;
    class GiveUp extends GameObject {
      onSpawned() {
        this.despawn();
      }
    }
    GiveUp.components = [RigidBody, Collider];
    GameObject._assignComponentClassMap(GiveUp);
    Object.assign(GiveUp, { startIndex: Car.startIndex, endIndex: Car.endIndex, poolSize: Car.poolSize, entityType: 0 });
    Object.assign(GiveUp, { freeListTop: Car.freeListTop, freeList: Car.freeList, instances: [] });
    new GiveUp(q);
    assert.equal(GameObject._spawnAt(GiveUp, { x: 0, y: 0, width: 40, height: 20 }, q), null, 'its spawn undone');
    physics.step();
    assert.equal(logic._drainOrphanedChildren(), 1, 'the walk queued it and logic0 despawned it');
    assert.equal(Transform.active[orphan], 0);
  } finally {
    Messages.spawnGen = new Uint16Array(0);
  }
});

test("a parent whose body is made again (its sensor flag changed) keeps its children", () => {
  const { physics, generation } = world();
  const car = Car.spawn({ x: 0, y: 0, width: 40, height: 20 });
  const light = Light.spawn({ parent: car, localX: 15 });
  const gen0 = generation[car.index];
  const life0 = Transform.life[car.index];
  car.collider.isTrigger = true; // remakeBody: a new body generation for a live entity, the same life
  assert.equal(generation[car.index], gen0 + 1);
  assert.equal(Transform.life[car.index], life0, 'its life goes on');
  assert.equal(Transform.parentLife[light.index], life0);
  moveBody(car.index, 50, 0, 0);
  physics.step();
  near(light.x, 65, 'still follows');
  assert.equal(Transform.links[LINK_ORPHAN_HEAD], 0, 'not an orphan');
});

test('the warnings, once each: a child with a static body, a write to a child; with physics off a link is made all the same', () => {
  const { physics } = world();
  const car = Car.spawn({ x: 0, y: 0, width: 40, height: 20 });
  const crate = Crate.spawn({ x: 1, y: 1, width: 4, height: 4 });
  const light = Light.spawn({ x: 3, y: 3 });

  let warnings = captureWarnings(() => {
    crate.transform.parent = car;
    crate.transform.parent = car;
  });
  assert.equal(warnings.length, 1, 'once');
  assert.match(warnings[0], /^WeedJS: Crate: a child follows its parent only without a body or with a kinematic one/);
  assert.equal(crate.transform.parent, null, 'not linked');

  Box2d.physicsWorkerAbsent = true;
  try {
    warnings = captureWarnings(() => {
      light.transform.parent = car;
    });
  } finally {
    Box2d.physicsWorkerAbsent = false;
  }
  // N-711: logic poses the trees, with physics or without.
  assert.equal(warnings.length, 0, 'physics off: nothing said');
  assert.equal(light.transform.parent, car.index, 'linked');
  assert.equal(Atomics.load(Transform.links, LINK_COUNT), 1, 'the light linked, the crate not');

  light.transform.localX = 10;
  light.transform.localY = 0;
  moveBody(car.index, 100, 0, 0);
  physics.step();
  warnings = captureWarnings(() => {
    light.x = 500;
    light.setPosition(600, 600);
    light.rotation = 2;
    light.setRotationCS(0, 1);
    light.transform.y = 700;
  });
  assert.equal(warnings.length, 1, 'said once for the class');
  assert.match(warnings[0], /Light: its position, height and rotation come from its parent .*The write was ignored\./);
  near(light.x, 110, 'x put back');
  near(light.y, 0, 'y untouched');
  near(Transform.rotC[light.index], 1, 'rotation untouched');
});

test('a despawn from inside onDespawned finds the slot claimed and frees nothing', () => {
  // onDespawned despawns itself again, as logic0's orphan pass could while the entity's own despawn runs.
  world();
  let inner = null;
  class Twice extends GameObject {
    onDespawned() {
      inner = GameObject.despawn(this.index);
      this.despawn();
    }
  }
  pool(Twice, 7, 1, 2);
  const once = Twice.spawn({});
  const free = getFreeListCount(Twice.freeListTop);
  once.despawn();
  assert.equal(inner, false, 'the slot is claimed: the second despawn finds it so');
  assert.equal(getFreeListCount(Twice.freeListTop), free + 1, 'pushed back once');
  assert.equal(Transform.active[once.index], 0);
});

test('two despawns at once, on two threads, free the slot once', async () => {
  // As two logic workers despawning the same entity (logic0's orphan pass and the child's own worker).
  bindEntityIdWidth(16);
  const n = 1;
  const transform = new SharedArrayBuffer(Transform.getBufferSize(n));
  const sync = {
    bodyDirtyFlags: new SharedArrayBuffer(4),
    bodyDirtyWords: new SharedArrayBuffer(4),
    bodyGeneration: new SharedArrayBuffer(4),
    bodyGenEpoch: new SharedArrayBuffer(4),
  };
  const top = new Int32Array(new SharedArrayBuffer(8));
  const links = new Uint16Array(new SharedArrayBuffer(2));
  resetFreeList(top, links, n, 1);
  const go = new Int32Array(new SharedArrayBuffer(8));
  const active = new Uint8Array(transform, 0, n);
  const url = new URL('../helpers/parentDespawnRaceWorker.mjs', import.meta.url);
  const data = { n, transform, sync, top: top.buffer, links: links.buffer, go: go.buffer, holdMs: 0.3 };
  const threads = [new Worker(url, { workerData: data }), new Worker(url, { workerData: data })];
  try {
    await Promise.all(threads.map((w) => new Promise((resolve, reject) => {
      w.once('message', resolve);
      w.once('error', reject);
    })));
    const rounds = 60;
    let doubled = 0;
    for (let round = 1; round <= rounds; round++) {
      assert.equal(popFreeIndex(top, links, 0), 0, 'the slot is free for this round');
      active[0] = 1;
      Atomics.store(go, 1, 0);
      Atomics.store(go, 0, round);
      Atomics.notify(go, 0);
      let done = Atomics.load(go, 1);
      while (done < 2) {
        Atomics.wait(go, 1, done, 2000);
        done = Atomics.load(go, 1);
      }
      if (getFreeListCount(top) !== 1) {
        doubled++;
        resetFreeList(top, links, n, 1);
      }
      assert.equal(active[0], 0, 'despawned');
    }
    assert.equal(doubled, 0, `rounds whose slot went back twice: ${doubled} of ${rounds}`);
  } finally {
    Atomics.store(go, 0, -1);
    Atomics.notify(go, 0);
    await Promise.all(threads.map((w) => w.terminate()));
  }
});

// DX-WORLD3D: Transform.z is height above the floor, 0 by default; a root's is the game's, a child's its parent's plus
// localZ (no rotation term), composed by logic's child walk with the child's x and y, read-only for a game; saved like x and y.
test("z: a root sets it, a child takes its parent's plus localZ, and its own write is refused", () => {
  const { physics } = world();
  const car = Car.spawn({ x: 100, y: 50, z: 12, width: 40, height: 20 });
  const sign = Sign.spawn({ x: 5, y: 5 });
  assert.ok(car && sign);
  assert.equal(car.z, 12, 'the spawn key');
  assert.equal(sign.z, 0, 'the floor by default');
  sign.z = 7.5;
  assert.equal(Transform.z[sign.index], 7.5);
  assert.equal(sign.transform.z, 7.5, "the component's accessor reads the same column");
  const front = Light.spawn({ parent: car, localX: 30, localZ: 20 });
  const deep = Light.spawn({ parent: front, localZ: -5 });
  assert.ok(front && deep);
  assert.equal(front.z, 32, 'composed at the link: the parent 12 plus 20');
  assert.equal(deep.z, 27, 'a grandchild: 32 - 5');
  // The game raises the car (z is not interpolated: the next step composes the children from it).
  car.z = 40;
  moveBody(car.index, 110, 60, 1.2);
  physics.step();
  assert.equal(front.z, 60);
  assert.equal(deep.z, 55, 'parents before children in one walk');
  front.transform.localZ = 0;
  physics.step();
  assert.equal(front.z, 40);
  assert.equal(deep.z, 35);
  // A child's own write: warned, not written.
  const warnings = captureWarnings(() => {
    front.z = 999;
  });
  assert.equal(front.z, 40, 'refused');
  assert.ok(warnings.some((w) => w.includes('localZ')), 'the warning names localZ');
  // Linked at run time, it keeps its height: localZ from the two.
  sign.transform.parent = car;
  assert.equal(sign.transform.localZ, 7.5 - 40);
  physics.step();
  near(sign.z, 7.5, 'where it was');
});

test('a saved game remaps parent: the child follows its parent at their new indices', () => {
  const { physics, generation } = world();
  const other = Car.spawn({ x: 0, y: 0, width: 40, height: 20 });
  const car = Car.spawn({ x: 100, y: 0, width: 40, height: 20 });
  const light = Light.spawn({ parent: car, localX: 25, localY: 5 });
  assert.notEqual(other.index, car.index);
  const records = [gatherEntityTable(Car, [car.index]), gatherEntityTable(Light, [light.index])];
  assert.equal(tableField(records[1], 'Transform', 'parent')[0], car.index, 'the save holds the parent');
  assert.equal(tableField(records[1], 'Transform', 'localX')[0], 25);
  assert.equal(tableField(records[1], 'Transform', 'localZ')[0], 0, 'DX-WORLD3D: the height columns are saved too');

  const saved = { self: globalThis.self.Car, light: globalThis.self.Light, process: logic.processListUpdates };
  globalThis.self.Car = Car;
  globalThis.self.Light = Light;
  logic.processListUpdates = () => {};
  let reply;
  try {
    reply = restoreSave(logic, {
      serializableClassNames: ['Car', 'Light'],
      entities: records,
      chains: null,
      fixtures: null,
      meshes: null,
    });
  } finally {
    globalThis.self.Car = saved.self;
    globalThis.self.Light = saved.light;
    logic.processListUpdates = saved.process;
  }
  assert.equal(reply.restored, 2);
  const map = new Map();
  for (let k = 0; k < reply.idPairs.length; k += 2) map.set(reply.idPairs[k], reply.idPairs[k + 1]);
  const newCar = map.get(car.index);
  const newLight = map.get(light.index);
  assert.notEqual(newCar, car.index, 'the car came back at another index');
  assert.equal(Transform.parent[newLight], newCar, 'parent remapped');
  assert.equal(Transform.parentLife[newLight], Transform.life[newCar], 'linked to its parent\'s life now');
  assert.ok(generation);
  assert.equal(Atomics.load(Transform.links, LINK_COUNT), 1, 'one link, counted once');
  moveBody(newCar, 40, 40, Math.PI / 2);
  physics.step();
  assertFollows(newLight, newCar, 25, 5);
  assert.equal(Transform.links[LINK_ORPHAN_HEAD], 0, 'not an orphan');
});

test("pre-render composes a child from its parent's drawn pose (interpolated), in a pass of its own", () => {
  const { physics } = world();
  const car = Car.spawn({ x: 0, y: 0, width: 40, height: 20 });
  const light = Light.spawn({ parent: car, localX: 10, localY: 0 });
  const tip = Light.spawn({ parent: light, localX: 5, localY: 0 });
  moveBody(car.index, 100, 0, Math.PI / 2);
  physics.step();

  // The latched pose: the car's previous publish at (0, 0) facing 0, this one at (100, 0) facing pi/2, drawn halfway. In
  // Box2D's memory, as the published pose is (the children kernel reads it there).
  const malloc = physics.fn('malloc');
  const column = () => new Float32Array(physics.memory.buffer, (malloc(N * 4 + 8) + 7) & ~7, N);
  const pose = (x, y, c, s) => {
    const arrays = [column(), column(), column(), column()];
    arrays[0][car.index] = x;
    arrays[1][car.index] = y;
    arrays[2][car.index] = c;
    arrays[3][car.index] = s;
    return arrays;
  };
  const saved = {
    poseX: pre._poseX, poseY: pre._poseY, poseRotC: pre._poseRotC, poseRotS: pre._poseRotS,
    prevX: pre._prevPoseX, prevY: pre._prevPoseY, prevC: pre._prevPoseRotC, prevS: pre._prevPoseRotS,
    rb: pre._rbActive, interp: pre.interpolatePhysicsPose, alpha: pre._poseAlpha, mark: pre._childMark,
  };
  [pre._poseX, pre._poseY, pre._poseRotC, pre._poseRotS] = pose(100, 0, 0, 1);
  [pre._prevPoseX, pre._prevPoseY, pre._prevPoseRotC, pre._prevPoseRotS] = pose(0, 0, 1, 0);
  pre._rbActive = RigidBody.active;
  pre.interpolatePhysicsPose = true;
  pre._poseAlpha = 0.5;
  usePlaceKernelOnPhysics(pre, physics, N); // what init binds
  try {
    const parent = new Float64Array(4);
    pre._displayPose(car.index, parent);
    near(parent[0], 50, 'the car is drawn halfway');
    const live = new Float64Array(4);
    pre._displayPose(light.index, live);
    near(live[0], Transform.x[light.index], 'before the pass: its live pose');

    pre._composeChildren();
    const drawn = new Float64Array(4);
    pre._displayPose(light.index, drawn);
    near(drawn[0], parent[0] + parent[2] * 10, 'x from the drawn parent');
    near(drawn[1], parent[1] + parent[3] * 10, 'y from the drawn parent');
    near(drawn[2], parent[2], 'facing the drawn parent');
    near(drawn[3], parent[3], 'facing the drawn parent');
    // DX-PARENTTREE: a grandchild comes after its parent in the list, from its parent's composed pose.
    const tipDrawn = new Float64Array(4);
    pre._displayPose(tip.index, tipDrawn);
    near(tipDrawn[0], drawn[0] + drawn[2] * 5, 'a grandchild from its parent\'s drawn pose: x');
    near(tipDrawn[1], drawn[1] + drawn[3] * 5, 'y');

    // Unlinked: its live pose again from the next frame on.
    light.transform.parent = null;
    physics.step();
    pre._composeChildren();
    pre._displayPose(light.index, drawn);
    near(drawn[0], Transform.x[light.index], 'live again');
  } finally {
    pre._poseX = saved.poseX;
    pre._poseY = saved.poseY;
    pre._poseRotC = saved.poseRotC;
    pre._poseRotS = saved.poseRotS;
    pre._prevPoseX = saved.prevX;
    pre._prevPoseY = saved.prevY;
    pre._prevPoseRotC = saved.prevC;
    pre._prevPoseRotS = saved.prevS;
    pre._rbActive = saved.rb;
    pre.interpolatePhysicsPose = saved.interp;
    pre._poseAlpha = saved.alpha;
    pre._bindChildPlace(null);
    pre._childMark = saved.mark;
  }
});

// ─── DX-PARENTTREE: trees of any depth, body-less parents, re-parenting, loops, subtrees ───────────────────────────

test('a tree of any depth is written in one walk, parents before children, whatever their indices', () => {
  const { physics } = world();
  const root = Sign.spawn({ x: 100, y: 100 });
  const lights = [];
  for (let k = 0; k < 5; k++) lights.push(Light.spawn({ x: 0, y: 0 }));
  lights.sort((a, b) => a.index - b.index); // whichever slots the pool handed out
  // root → lights[4] → lights[3] → ... → lights[0]: each child's index is below its parent's.
  let up = root;
  for (let k = 4; k >= 0; k--) {
    lights[k].transform.parent = up;
    lights[k].transform.localX = 10;
    lights[k].transform.localY = 0;
    lights[k].transform.localRotation = 0.8;
    up = lights[k];
  }
  assert.equal(Atomics.load(Transform.links, LINK_COUNT), 5);
  // The body-less root moves in logic; one walk at the end of its frame places all five levels.
  root.setPosition(200, 50);
  root.rotation = 0.25;
  physics.step();
  let parent = root.index;
  for (let k = 4; k >= 0; k--) {
    assertFollows(lights[k].index, parent, 10, 0, 0.8);
    parent = lights[k].index;
  }
  const depthOrder = [4, 3, 2, 1, 0].map((k) => lights[k].index);
  assert.deepEqual(publishedList(), depthOrder, 'the list pre-render composes: parents first');
  near(Transform.rotation[lights[0].index], 0.25 + 5 * 0.8 - 2 * Math.PI, 'turns add up, wrapped');
});

test('re-parenting at run time keeps the child where it is, and its subtree comes with it', () => {
  const { physics } = world();
  const a = Car.spawn({ x: 0, y: 0, width: 40, height: 20 });
  const b = Car.spawn({ x: 300, y: 0, width: 40, height: 20 });
  moveBody(b.index, 300, 0, Math.PI / 2);
  const arm = Light.spawn({ parent: a, localX: 50, localY: 0 });
  const tip = Light.spawn({ parent: arm, localX: 20, localY: 0 });
  physics.step();
  near(tip.x, 70, 'the tip at the end of the arm');

  arm.transform.parent = b;
  near(arm.x, 50, 'it did not move: x');
  near(arm.y, 0, 'y');
  near(arm.transform.localX, 0, 'its offset from b, in b\'s frame: x');
  near(arm.transform.localY, 250, 'y');
  near(arm.transform.localRotation, -Math.PI / 2, 'and its turn relative to b');
  physics.step();
  near(arm.x, 50, 'still there after the step');
  near(tip.x, 70, 'its child too');
  assert.equal(Atomics.load(Transform.links, LINK_COUNT), 2, 'a new parent is not a new link');

  moveBody(b.index, 400, 100, Math.PI);
  physics.step();
  assertFollows(arm.index, b.index, 0, 250, -Math.PI / 2);
  assertFollows(tip.index, arm.index, 20, 0);
  moveBody(a.index, -500, 0, 0);
  physics.step();
  assertFollows(arm.index, b.index, 0, 250, -Math.PI / 2);
});

test('a link that would close a loop throws, naming the chain, and links nothing', () => {
  world();
  const sign = Sign.spawn({ x: 0, y: 0 });
  const a = Light.spawn({ parent: sign });
  const b = Light.spawn({ parent: a });
  const c = Light.spawn({ parent: b });
  assert.throws(
    () => {
      sign.transform.parent = c;
    },
    new RegExp(
      `^Error: WeedJS: Sign \\(entity ${sign.index}\\) cannot follow Light \\(entity ${c.index}\\): Light already follows ` +
        `Sign \\(Light ${c.index} → Light ${b.index} → Light ${a.index} → Sign ${sign.index}\\), and a tree has no loops`,
    ),
  );
  assert.throws(() => {
    a.transform.parent = a;
  }, /Light \(entity \d+\): an entity cannot be its own parent/);
  assert.throws(() => {
    a.transform.parent = c.index;
  }, /cannot follow/);
  assert.equal(sign.transform.parent, null);
  assert.equal(a.transform.parent, sign.index);
  assert.equal(Atomics.load(Transform.links, LINK_COUNT), 3, 'the tree as it was');
});

test('a loop written behind logic\'s back (two workers at once) is left out with one warning; the rest goes on', () => {
  const { physics } = world();
  const car = Car.spawn({ x: 0, y: 0, width: 40, height: 20 });
  const fine = Light.spawn({ parent: car, localX: 7 });
  const a = Light.spawn({ x: 1, y: 1 });
  const b = Light.spawn({ x: 2, y: 2 });
  const under = Light.spawn({ x: 3, y: 3 });
  Transform.writeLink(a.index, b.index, Transform.life[b.index]);
  Transform.writeLink(b.index, a.index, Transform.life[a.index]);
  Transform.writeLink(under.index, b.index, Transform.life[b.index]);
  let fromPhysics = [];
  let warnings = captureWarnings(() => {
    fromPhysics = physicsWarnings(physics, () => {
      moveBody(car.index, 100, 0, 0);
      physics.step();
    });
  });
  assert.deepEqual(fromPhysics, [], "physics' own walk (its kinematic drive) leaves it to logic's: said once, not twice");
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /Transform\.parent: entities .* are in a loop of parents \(or under one\)/);
  assert.deepEqual(publishedList(), [fine.index], 'the loop and what hangs from it are left out');
  near(fine.x, 107, 'the rest is written');
  near(under.x, 3, 'under the loop: where it was');
  near(a.x, 1, 'in the loop: where it was');
  warnings = captureWarnings(() => {
    Transform.bumpLinks();
    physics.step();
  });
  assert.equal(warnings.length, 0, 'said once');
});

test('a despawn takes its whole subtree: one walk queues every level, and logic0 despawns them', () => {
  const { physics } = world();
  const root = Sign.spawn({ x: 0, y: 0 });
  const a = Light.spawn({ parent: root, localX: 5 });
  const b = Light.spawn({ parent: a, localX: 5 });
  const c = Light.spawn({ parent: b, localX: 5 });
  const free = Light.spawn({ x: 1, y: 1 });
  physics.step();
  near(c.x, 15, 'three levels down');

  root.despawn();
  physics.step();
  assert.equal(Transform.links[LINK_ORPHAN_HEAD] - Transform.links[LINK_ORPHAN_TAIL], 3, 'all three levels in one walk');
  assert.deepEqual(publishedList(), []);
  assert.equal(logic._drainOrphanedChildren(), 3);
  for (const e of [a, b, c]) assert.equal(Transform.active[e.index], 0, 'gone');
  assert.equal(Transform.active[free.index], 1, 'an entity outside the tree stays');
  assert.equal(Atomics.load(Transform.links, LINK_COUNT), 0);
});

test('a body-less parent leads its children; every despawn ends a life', () => {
  const { physics } = world();
  const lone = Sign.spawn({ x: 0, y: 0 });
  const life0 = Transform.life[lone.index];
  lone.despawn();
  assert.equal(Transform.life[lone.index], life0 + 1, 'with no link anywhere too');
  const pivot = Sign.spawn({ x: 50, y: 50 });
  const moon = Light.spawn({ parent: pivot, localX: 0, localY: -30 });
  pivot.rotation = Math.PI / 2;
  physics.step();
  near(moon.x, 80, 'turned a quarter about the pivot: x');
  near(moon.y, 50, 'y');
  const life1 = Transform.life[pivot.index];
  pivot.despawn();
  assert.equal(Transform.life[pivot.index], life1 + 1, 'its life ends: its children are orphans');
});

// ─── DX-KINEMATIC children: a child with its own collider ─────────────────────────────────────────────────────────

class Arm extends GameObject {}
Arm.components = [RigidBody, Collider];

test('a kinematic child gets the velocity that takes it to where its parent will be; a parent\'s teleport places it', () => {
  const { physics } = world();
  pool(Arm, 9, 1, 4);
  const car = Car.spawn({ x: 0, y: 0, width: 40, height: 20 });
  const arm = Arm.spawn({ parent: car, localX: 30, localY: 0, isKinematic: true, width: 10, height: 10 });
  assert.ok(arm);
  assert.equal(arm.transform.parent, car.index, 'a kinematic body may follow');
  assert.equal(arm.isKinematic, true);
  near(arm.x, 30, 'placed at its offset');
  physics.step(); // Box2D makes both bodies
  /** What physics sent the arm's body in one frame: its Box2D setter calls, as [name, ...arguments]. */
  const armCalls = (frame) => {
    const mark = physics.wasmCalls.length;
    frame();
    return physics.wasmCalls
      .slice(mark)
      .filter(([name, e]) => name.startsWith('body_set_') && e === arm.index)
      .map(([name, , ...args]) => [name, ...args]);
  };
  /** The calls by name, their arguments to 1e-4 (the drive computes in doubles from float32 poses). */
  const assertCalls = (actual, expected, what) => {
    assert.deepEqual(actual.map(([name]) => name), expected.map(([name]) => name), what);
    actual.forEach(([name, ...args], k) => args.forEach((v, j) => near(v, expected[k][j + 1], `${what}: ${name}'s argument ${j}`)));
  };

  // The car moves at FPS px/s, a px a frame: the arm gets the velocity that keeps it 30 px ahead after the step.
  car.setVelocity(FPS, 0);
  assertCalls(armCalls(() => physics.step()), [['body_set_linear_velocity', FPS, 0]], 'no turn: no angular velocity sent');
  near(car.x, 1, 'the car moved');
  near(arm.x, 31, 'and the arm with it');
  assert.deepEqual(armCalls(() => physics.step()), [], 'the same velocity is not sent again');
  near(arm.x - car.x, 30, 'at its offset');

  // A new offset: the velocity that takes it there in one frame, then the car's again.
  arm.transform.localX = 40;
  assertCalls(armCalls(() => physics.step()), [['body_set_linear_velocity', 11 * FPS, 0]], '(3 + 40 - 32) px in 1/FPS s');
  near(arm.x - car.x, 40, 'there after the step');
  assertCalls(armCalls(() => physics.step()), [['body_set_linear_velocity', FPS, 0]], 'the car\'s velocity again');

  // The car's SET_TRANSFORM this frame: the arm is placed where its parent will be, still, and marked teleported.
  moveBody(car.index, 100, 0, 0);
  assertCalls(armCalls(() => physics.step()), [
    ['body_set_transform', 141, 0, 1, 0],
    ['body_set_linear_velocity', 0, 0],
    ['body_set_angular_velocity', 0],
  ], 'placed where its parent will be, still');
  near(car.x, 101, 'the car went on from where it was put');
  near(arm.x, 141, 'and the arm is at its offset');

  // A paused frame (a time scale of 0) places it where its parent is.
  arm.transform.localX = 50;
  assertCalls(armCalls(() => physics.pausedStep()), [
    ['body_set_transform', 151, 0, 1, 0],
    ['body_set_linear_velocity', 0, 0],
    ['body_set_angular_velocity', 0],
  ], 'a paused frame places it where its parent is');
  near(car.x, 101, 'nothing stepped');

  // Logic's walk leaves a kinematic child to Box2D: a parent that damping slows in the step (which the drive
  // does not foresee) leaves it ahead of its offset, where its body went.
  car.rigidBody.linearDamping = 30;
  physics.step();
  physics.step();
  assert.ok(arm.x - car.x > 50.01, `ahead of its offset, at its body's pose: ${arm.x - car.x}`);
  assert.deepEqual(publishedList(), [], 'pre-render draws it at its body\'s pose');
});

test('a child whose body stops being kinematic lets its parent go; a dynamic or static child is refused', () => {
  world();
  pool(Arm, 9, 1, 4);
  const car = Car.spawn({ x: 0, y: 0, width: 40, height: 20 });
  const arm = Arm.spawn({ parent: car, localX: 30, isKinematic: true, width: 10, height: 10 });
  let warnings = captureWarnings(() => arm.moveKinematicTo(5, 5));
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /Arm: moveKinematicTo on a child: its pose comes from its parent/);
  const version = Atomics.load(Transform.links, LINK_VERSION);
  arm.rigidBody.static = false; // still kinematic: listed again, nothing said
  assert.ok(Atomics.load(Transform.links, LINK_VERSION) > version);
  warnings = captureWarnings(() => {
    arm.isKinematic = false;
  });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^WeedJS: Arm: a child follows its parent only without a body or with a kinematic one/);
  assert.equal(arm.transform.parent, null, 'let go');
  assert.equal(Atomics.load(Transform.links, LINK_COUNT), 0);

  const other = Car.spawn({ x: 5, y: 5, width: 40, height: 20 });
  warnings = captureWarnings(() => {
    other.transform.parent = car;
  });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /Car: a child follows its parent only without a body or with a kinematic one/);
  assert.equal(other.transform.parent, null);
});

test('a saved tree loads as a tree: a body-less root, two levels under it, and a kinematic child', () => {
  const { physics } = world();
  pool(Arm, 9, 1, 4);
  const root = Sign.spawn({ x: 10, y: 10 });
  const a = Light.spawn({ parent: root, localX: 20 });
  const b = Light.spawn({ parent: a, localX: 0, localY: 15 });
  const car = Car.spawn({ x: 300, y: 0, width: 40, height: 20 });
  const arm = Arm.spawn({ parent: car, localX: 30, isKinematic: true, width: 10, height: 10 });
  const records = [
    gatherEntityTable(Sign, [root.index]),
    gatherEntityTable(Light, [a.index, b.index]),
    gatherEntityTable(Car, [car.index]),
    gatherEntityTable(Arm, [arm.index]),
  ];
  // Despawned first; the load spawns them again and links each child to its parent's new index.
  const names = ['Sign', 'Light', 'Car', 'Arm'];
  const saved = { process: logic.processListUpdates };
  for (const [k, C] of [Sign, Light, Car, Arm].entries()) {
    saved[names[k]] = globalThis.self[names[k]];
    globalThis.self[names[k]] = C;
  }
  logic.processListUpdates = () => {};
  let reply;
  try {
    for (const e of [root, a, b, car, arm]) e.despawn();
    logic._drainOrphanedChildren();
    reply = restoreSave(logic, { serializableClassNames: names, entities: records, chains: null, fixtures: null, meshes: null });
  } finally {
    for (const name of names) globalThis.self[name] = saved[name];
    logic.processListUpdates = saved.process;
  }
  assert.equal(reply.restored, 5);
  const map = new Map();
  for (let k = 0; k < reply.idPairs.length; k += 2) map.set(reply.idPairs[k], reply.idPairs[k + 1]);
  const [nRoot, nA, nB, nCar, nArm] = [root, a, b, car, arm].map((e) => map.get(e.index));
  assert.equal(Transform.parent[nA], nRoot);
  assert.equal(Transform.parent[nB], nA);
  assert.equal(Transform.parent[nArm], nCar);
  assert.equal(Transform.parent[nRoot], NONE);
  assert.equal(RigidBody.kinematic[nArm], 1, 'kinematic, as saved');
  assert.equal(Atomics.load(Transform.links, LINK_COUNT), 3);
  Transform.x[nRoot] = 100;
  Transform.y[nRoot] = 100;
  physics.step();
  assertFollows(nA, nRoot, 20, 0);
  assertFollows(nB, nA, 0, 15);
  assert.equal(Transform.links[LINK_ORPHAN_HEAD] - Transform.links[LINK_ORPHAN_TAIL], 0, 'no orphan');
});

test('at a time scale of 0 the children of a body-less parent still follow it, and go when it despawns', () => {
  const { physics } = world();
  const sign = Sign.spawn({ x: 100, y: 100 });
  const lamp = Light.spawn({ parent: sign, localX: 10 });
  physics.step();
  // A hitstop: logic still ends its frames (N-711: it poses the tree), physics' frames step nothing, and Box2D has
  // nothing to sync (neither has a body).
  sign.x = 300;
  sign.rotation = Math.PI / 2;
  physics.pausedStep();
  assertFollows(lamp.index, sign.index, 10, 0);
  near(lamp.y, 110, 'turned a quarter about the sign');
  sign.despawn();
  physics.pausedStep();
  assert.equal(Transform.links[LINK_ORPHAN_HEAD] - Transform.links[LINK_ORPHAN_TAIL], 1, 'queued for logic0');
  assert.equal(logic._drainOrphanedChildren(), 1);
  assert.equal(Transform.active[lamp.index], 0);
  physics.pausedStep();
  assert.equal(Transform.links[LINK_LIST_COUNT], 0, 'pre-render has no child to compose');
});

test('two logic workers: the trees are posed by the one whose frame end leaves none busy, or after COMPOSE_LATE frames by any', () => {
  const { physics } = world();
  const sign = Sign.spawn({ x: 100, y: 100 });
  const lamp = Light.spawn({ parent: sign, localX: 10 });
  physics.step();
  near(lamp.x, 110, 'posed by the only logic worker');
  const words = Transform.links;
  const other = claimBitOf(1);
  logic.totalLogicWorkers = 2;
  try {
    // Logic worker 1 ticks through every frame end of this one (logic0): the trees are its to pose.
    beginLogicFrame(words, other);
    sign.x = 200;
    for (let f = 1; f < COMPOSE_LATE; f++) {
      logic.afterUpdate();
      near(lamp.x, 110, `frame ${f}: worker 1 still busy, so not posed here`);
    }
    logic.afterUpdate();
    near(lamp.x, 210, `nobody posed them for ${COMPOSE_LATE} frames: this worker did`);
    // Worker 1 ends; this worker's next frame ends with none busy: it poses them at once.
    endLogicFrame(words, other);
    sign.x = 300;
    logic.afterUpdate();
    near(lamp.x, 310, 'the last to end poses them');
  } finally {
    logic.totalLogicWorkers = 1;
  }
});
