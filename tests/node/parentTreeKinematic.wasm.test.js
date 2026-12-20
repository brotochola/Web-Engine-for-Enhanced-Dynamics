/**
 * DX-PARENTTREE + DX-KINEMATIC on the shipped Box2D WASM: a child with its own collider (a kinematic body) follows its
 * parent. The physics worker runs whole (physicsWorkerBodies.mjs), its entities spawned and linked by GameObject as a
 * game spawns them (the parent and local spawn keys): before each step physics gives the child the velocity that takes
 * it to where its parent will be, so it stays at its offset as the parent moves and turns, and it pushes the dynamic
 * bodies in its way; at the end of logic's frame (the real logic worker's afterUpdate: its child walk, N-711) a body-less
 * grandchild is written where the child got to. A teleport of the parent places the child there at once, still, and
 * lists it with the bodies that moved. Lengths in Box2D's meters
 * (lengthUnitsPerMeter 1). Not a speed claim.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { GameObject } from '../../src/core/gameObject.js';
import { Box2d } from '../../src/core/box2d.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { Transform } from '../../src/components/transform.js';
import { LINK_KINEMATIC } from '../../src/components/transformLayout.js';
import { ChildLinks } from '../../src/core/childLinks.js';
import { createMovedBodiesSab, getMovedBodiesViews } from '../../src/box2d/box2dMovedBodies.js';
import { resetFreeList } from '../../src/util/atomicFreeList.js';
import { bindEntityIdWidth } from '../../src/util/entityIdWidth.js';
import { resetWarnOnce } from '../../src/util/dxWarn.js';
import { bootPhysicsBodies } from '../helpers/physicsWorkerBodies.mjs';
import { useChildKernelOnPhysics } from '../helpers/childKernel.mjs';
import { loadWorker } from '../bench/workerHarness.mjs';

const N = 16;
const FPS = 60;

/** A body: dynamic, static or kinematic by its spawn keys. */
class Block extends GameObject {}
Block.components = [RigidBody, Collider];
/** A body-less entity. */
class Spark extends GameObject {}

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

const logic = await loadWorker('logicWorker.js', 'logicWorker');

/** The physics worker of the running test (each scene boots its own; the last one's bindings are let go first). */
let booted = null;

/**
 * The physics worker on N entities (Block 0-11, Spark 12-15), gravity gy, no sleep, its moved-bodies list bound;
 * `step()` is one frame of 1/FPS s and then the end of logic's frame, `pausedStep()` one at a time scale of 0.
 */
function scene(gy) {
  bindEntityIdWidth(16);
  resetWarnOnce();
  Box2d.physicsWorkerAbsent = false;
  if (booted) booted.release();
  const clockData = new SharedArrayBuffer(4);
  const timeScale = new Float32Array(clockData);
  timeScale[0] = 1;
  booted = bootPhysicsBodies(N, {
    physics: { gravity: { x: 0, y: gy }, sleeping: false, lengthUnitsPerMeter: 1 },
    buffers: { clockData },
    movedSab: createMovedBodiesSab(N),
  });
  // Logic's child walk on its kernel, in Box2D's memory with Transform's columns, as a scene's logic worker has it.
  useChildKernelOnPhysics(logic, booted, N);
  GameObject.nextTick = null;
  GameObject.forceProcessOnLogicWorker = null;
  GameObject.classByType = [];
  GameObject.instances = [];
  pool(Block, 0, 12, 0);
  pool(Spark, 12, 4, 1);
  const step = booted.step;
  booted.step = () => {
    step(1000 / FPS);
    logic.afterUpdate();
  };
  booted.pausedStep = () => {
    timeScale[0] = 0;
    try {
      step(1000 / FPS);
    } finally {
      timeScale[0] = 1;
    }
  };
  return booted;
}

const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg}: ${a} vs ${b}`);

/** Where a child of p at (lx, ly) should be: p's pose and the offset. */
function composed(p, lx, ly) {
  const c = Transform.rotC[p.index];
  const s = Transform.rotS[p.index];
  return { x: p.x + c * lx - s * ly, y: p.y + s * lx + c * ly };
}

test('a kinematic child follows its moving, turning kinematic parent and pushes a crate in its way', () => {
  const sc = scene(0);
  const arm = Block.spawn({ x: 0, y: 0, width: 2, height: 0.5, isKinematic: true, vx: 0.5, angularVelocity: 1.2 });
  const hammer = Block.spawn({ parent: arm, localX: 4, width: 1, height: 1, isKinematic: true });
  // On the hammer's path: it turns from +x toward +y (y down) while the arm drifts right.
  const crate = Block.spawn({ x: 2.8, y: 3.1, width: 1, height: 1 });
  const spark = Spark.spawn({ parent: hammer, localY: 1 }); // body-less: a grandchild hanging from the hammer
  assert.ok(arm && hammer && crate && spark);
  // The end of the logic frame that spawned them, before physics' next step: logic's walk lists the hammer (physics drives
  // a kinematic child from the first step after that; the test below has a step before it).
  logic.afterUpdate();
  let worst = 0;
  for (let f = 0; f < 90; f++) {
    sc.step();
    const want = composed(arm, 4, 0);
    worst = Math.max(worst, Math.abs(hammer.x - want.x), Math.abs(hammer.y - want.y));
    const at = composed(hammer, 0, 1);
    near(spark.x, at.x, 1e-5, `frame ${f}: the body-less grandchild is written where the hammer got to`);
    near(spark.y, at.y, 1e-5, `frame ${f}: y`);
  }
  near(arm.x, 0.75, 1e-3, 'the arm drifted right');
  assert.ok(worst < 0.01, `the hammer stays at its offset as the arm moves and turns: off by ${worst} at most`);
  near(Math.cos(hammer.rotation), Math.cos(arm.rotation), 0.01, 'and turns with it');
  const moved = Math.sqrt((crate.x - 2.8) ** 2 + (crate.y - 3.1) ** 2);
  assert.ok(moved > 0.5, `the crate in the hammer's sweep was pushed: ${moved}`);
});

test('a kinematic child follows a dynamic parent that gravity and friction move', () => {
  const sc = scene(10);
  Block.spawn({ x: 0, y: 2, width: 200, height: 1, isStatic: true }); // the ground
  const truck = Block.spawn({ x: 0, y: 1, width: 2, height: 1, vx: 6 });
  const plow = Block.spawn({ parent: truck, localX: 1.6, localY: -0.1, width: 0.5, height: 0.8, isKinematic: true });
  assert.ok(truck && plow);
  let worst = 0;
  for (let f = 0; f < 60; f++) {
    sc.step();
    if (f < 2) continue; // the first frame places it from where it was made
    const want = composed(truck, 1.6, -0.1);
    worst = Math.max(worst, Math.abs(plow.x - want.x), Math.abs(plow.y - want.y));
  }
  assert.ok(truck.x > 1, `the truck slid: ${truck.x}`);
  assert.ok(worst < 0.02, `the plow keeps up (this step's forces are not foreseen): off by ${worst} at most`);
});

test("a teleport of the parent places its kinematic child at once, still, and lists the child's move", () => {
  const sc = scene(0);
  const base = Block.spawn({ x: 0, y: 0, width: 2, height: 2, isKinematic: true });
  const tool = Block.spawn({ parent: base, localX: 3, width: 1, height: 1, isKinematic: true });
  sc.step();
  sc.step();
  const before = getMovedBodiesViews();
  assert.equal(before.movedBits[tool.index], 0, 'a still child is not among the bodies that moved');
  // The parent's SET_TRANSFORM this frame, turned a quarter.
  base.setPosition(50, -20);
  base.rotation = Math.PI / 2;
  sc.step();
  near(tool.x, 50, 1e-5, 'placed under the turned parent: x');
  near(tool.y, -17, 1e-5, 'y');
  near(tool.vx, 0, 0, 'still');
  assert.equal(getMovedBodiesViews().movedBits[tool.index], 1, 'listed with the bodies that moved: it jumped there');
  // A paused frame (a time scale of 0: nothing steps) places it where its parent puts it, at once.
  tool.transform.localX = 5;
  sc.pausedStep();
  near(base.y, -20, 1e-5, 'nothing stepped');
  near(tool.x, 50, 1e-5, 'placed while paused: x');
  near(tool.y, -15, 1e-5, 'y');
});

test("physics makes no child list of its own while logic's lists no kinematic child, and drives one once it does", () => {
  const sc = scene(0);
  // Whose ChildLinks rebuilt its list: physics' (its drive) or logic's (its walk).
  const rebuilds = [];
  const rebuild = ChildLinks.prototype.rebuild;
  ChildLinks.prototype.rebuild = function (version) {
    rebuilds.push(this.drives ? 'physics' : 'logic');
    return rebuild.call(this, version);
  };
  try {
    const cart = Block.spawn({ x: 0, y: 0, width: 2, height: 1, isKinematic: true, vx: 1 });
    const flag = Spark.spawn({ parent: cart, localX: 1 });
    const tail = Spark.spawn({ parent: cart, localX: -1 });
    assert.ok(cart && flag && tail);
    for (let f = 0; f < 3; f++) sc.step();
    assert.deepEqual(rebuilds, ['logic'], 'body-less children only: logic lists them, physics builds nothing');
    assert.equal(Transform.links[LINK_KINEMATIC], 0, 'none kinematic, logic says');
    assert.equal(logic._childLinks.up.length, 0, "logic's keeps no parent entries (only physics' drive walks up)");
    near(flag.x, cart.x + 1, 1e-5, 'the body-less children follow');
    near(tail.x, cart.x - 1, 1e-5, 'both');

    const hook = Block.spawn({ parent: cart, localX: 3, width: 0.5, height: 0.5, isKinematic: true });
    assert.ok(hook);
    sc.step();
    assert.equal(Transform.links[LINK_KINEMATIC], 1, "logic's walk listed the kinematic child at the end of the frame");
    sc.step();
    assert.deepEqual(rebuilds, ['logic', 'logic', 'physics'], 'physics built its list from the next step');
    near(hook.x, composed(cart, 3, 0).x, 1e-4, 'and drove the child to its offset: x');
    near(hook.y, composed(cart, 3, 0).y, 1e-4, 'y');
    sc.step();
    near(hook.vx, cart.vx, 1e-4, "then at its parent's velocity");

    hook.despawn();
    sc.step();
    assert.equal(Transform.links[LINK_KINEMATIC], 0, 'gone: none kinematic again');
    const after = rebuilds.length;
    for (let f = 0; f < 3; f++) sc.step();
    assert.equal(rebuilds.length, after, 'and nobody rebuilds a list while no link changes');
    near(flag.x, cart.x + 1, 1e-5, 'the body-less children still follow');
  } finally {
    ChildLinks.prototype.rebuild = rebuild;
  }
});
