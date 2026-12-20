/**
 * DX-KINEMATIC: kinematic bodies on the shipped Box2D WASM. A kinematic body moves by its velocity alone: a dynamic box
 * resting on a moving one rides along, one in its way is pushed, and neither moves the kinematic body. Then the physics
 * worker whole on the same WASM (physicsWorkerBodies.mjs), driven by the engine's setters: moveKinematicTo's velocity
 * reaches the target at the end of the frame's steps, the body stops there, a paused frame places it; and each body is
 * made with the Box2D type its flags ask for. Not a speed claim.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { instantiateBox2dWasm } from '../helpers/box2dWasmInstance.mjs';
import { bootPhysicsBodies } from '../helpers/physicsWorkerBodies.mjs';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { ChainPoints } from '../../src/core/chainPoints.js';
import { ShapeType } from '../../src/box2d/box2dConstants.js';
import { enqueueMoveKinematic } from '../../src/box2d/box2dCommandRing.js';
import { bindMovedBodies, getMovedBodiesViews } from '../../src/box2d/box2dMovedBodies.js';
import { clearEntityTypes, noteEntityType } from '../../src/core/entityTypes.js';

/** The worker's entities' class: its components are what RigidBody's setters read of an entity (entityTypes.js). */
class Body {
  static components = [RigidBody, Collider];
}
const BODY_ENTITY_TYPE = 1;

const BODY_STATIC = 0;
const BODY_DYNAMIC = 1;
const BODY_KINEMATIC = 2;
const CH = { X: 0, Y: 1, ROTATION: 2, VX: 3, VY: 4, W: 5, ROT_C: 6, ROT_S: 7 };
const DT = 1 / 60;
const SUBSTEPS = 4;

/** A world (gravity gy, length unit 1) and Float32Array views of Box2D's state channels for its bodies. */
function makeWorld(gy) {
  const { memory, fn } = instantiateBox2dWasm(['create_body_box', 'body_set_linear_velocity', 'body_set_transform']);
  const worldId = fn('create_world')(0, gy, 1, 30, 0.7, 3, 4000, 1);
  assert.ok(worldId, 'create_world failed');
  assert.ok(fn('bind_game_buffers')(64), 'bind_game_buffers failed');
  fn('world_enable_sleeping')(worldId, 0);
  const stateByte = fn('get_state_byte_offset')();
  const cap = fn('get_body_capacity')();
  const chan = (c) => new Float32Array(memory.buffer, stateByte + c * cap * 4, cap);
  const views = {
    x: chan(CH.X),
    y: chan(CH.Y),
    rotation: chan(CH.ROTATION),
    vx: chan(CH.VX),
    vy: chan(CH.VY),
    w: chan(CH.W),
    rotC: chan(CH.ROT_C),
    rotS: chan(CH.ROT_S),
  };
  const box = (slot, type, x, y, hx, hy) => {
    const got = fn('create_body_box')(
      worldId, type, x, y, 0, hx, hy, 0, 0, 1, 0.8, 0, 0, 0, 1,
      0, 0, 0, 0, 0, 1, 0xffffffff, 0, 0, slot,
    );
    assert.equal(got, slot, `create_body_box ${slot}`);
  };
  const step = (n = 1) => {
    for (let k = 0; k < n; k++) fn('step_world')(worldId, DT, SUBSTEPS);
  };
  return { fn, worldId, views, box, step };
}

const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg}: ${a} vs ${b}`);

test('a moving kinematic platform carries the box resting on it, and the box does not push it down', () => {
  const w = makeWorld(10);
  const PLATFORM = 0;
  const BOX = 1;
  w.box(PLATFORM, BODY_KINEMATIC, 0, 0, 4, 0.5);
  w.box(BOX, BODY_DYNAMIC, 0, -1, 0.5, 0.5);
  w.step(60); // the box settles on the platform
  near(w.views.y[PLATFORM], 0, 0, 'gravity and the box leave a kinematic body where it is');
  near(w.views.y[BOX], -1, 0.02, 'the box rests on the platform');
  w.fn('body_set_linear_velocity')(PLATFORM, 2, 0);
  w.step(60);
  near(w.views.x[PLATFORM], 2, 1e-3, 'the platform moved 2 in a second, by its velocity');
  near(w.views.y[PLATFORM], 0, 0, 'still not pushed down');
  near(w.views.vx[PLATFORM], 2, 0, 'its velocity is its own');
  // Friction (0.8 × g) takes it to the platform's speed in a quarter second, slipping ~0.25 behind meanwhile.
  near(w.views.vx[BOX], 2, 0.01, 'the box rides along at the platform\'s speed');
  near(w.views.x[BOX], 1.75, 0.05, 'having slipped only while friction got it going');
  near(w.views.y[BOX], -1, 0.02, 'on top of it');
});

test('a kinematic body pushes a dynamic one in its way and keeps its own velocity', () => {
  const w = makeWorld(0);
  const DOOR = 0;
  const CRATE = 1;
  const WALL = 2;
  w.box(DOOR, BODY_KINEMATIC, 0, 0, 0.5, 2);
  w.box(CRATE, BODY_DYNAMIC, 3, 0, 0.5, 0.5);
  w.box(WALL, BODY_STATIC, 20, 0, 0.5, 4);
  w.fn('body_set_linear_velocity')(DOOR, 4, 0);
  w.step(90);
  near(w.views.x[DOOR], 6, 1e-3, 'the door moved 4 a second for 1.5 s');
  near(w.views.vx[DOOR], 4, 0, 'the crate did not slow it');
  assert.ok(w.views.x[CRATE] >= 6.99, `the crate was pushed ahead of the door: ${w.views.x[CRATE]}`);
  assert.ok(w.views.vx[CRATE] > 3, `and moves with it: ${w.views.vx[CRATE]}`);
});

/**
 * The physics worker whole on the shipped WASM (physicsWorkerBodies.mjs), sleeping off, its time scale the scene's
 * clock's (`timeScale[0]`), with a chain pool (`chains`). Its entities are of one type with a RigidBody and a Collider,
 * which RigidBody's setters read. `box(e, ...)` spawns a 20 px box, made by the next step; `bodyTypes()` the Box2D type
 * each body was made with, by entity; `stepsSince(k)` the world steps taken since wasm call k.
 */
function kinematicWorld(n, { gravityY = 0, chains = false } = {}) {
  const clockData = new SharedArrayBuffer(4);
  const timeScale = new Float32Array(clockData);
  timeScale[0] = 1;
  const maxChainPoints = 8;
  const data = new SharedArrayBuffer(ChainPoints.getBufferSize(maxChainPoints, n));
  if (chains) ChainPoints.initializeArrays(data, maxChainPoints, n);
  const w = bootPhysicsBodies(n, {
    physics: { gravity: { x: 0, y: gravityY }, sleeping: false },
    buffers: { clockData },
    ...(chains
      ? { chains: { enabled: true, maxChainPoints, entityCount: n, lengthUnitsPerMeter: 100, data, dataByte: 0 } }
      : {}),
  });
  noteEntityType(BODY_ENTITY_TYPE, Body);
  const CREATES = new Set(['create_body', 'create_body_box', 'create_body_circle']);
  return {
    ...w,
    timeScale,
    box(e, { x = 0, y = 0, width = 20, height = 20, vx = 0, kinematic = false, isStatic = false, rigidBody = true,
      chain = false } = {}) {
      w.spawn(e, (i) => {
        Transform.entityType[i] = BODY_ENTITY_TYPE;
        Transform.x[i] = x;
        Transform.y[i] = y;
        Transform.rotC[i] = 1;
        Transform.rotS[i] = 0;
        RigidBody.active[i] = rigidBody ? 1 : 0;
        RigidBody.mass[i] = 1;
        RigidBody.vx[i] = vx;
        Collider.active[i] = 1;
        Collider.collisionMask[i] = 0xffffffff;
        Collider.shapeType[i] = ShapeType.Box;
        Collider.width[i] = width;
        Collider.height[i] = height;
        if (chain) {
          assert.equal(Collider.setChain(i, new Float32Array([-60, 0, -20, 0, 20, 0, 60, 0]), 4, false), true);
          // Only its lifecycle marked: the body made by the create rule alone, no type switch after.
          new Int32Array(w.init.buffers.bodyDirtyFlags)[i] = 0;
        }
        RigidBody.static[i] = isStatic ? 1 : 0;
        RigidBody.kinematic[i] = kinematic ? 1 : 0;
      });
    },
    bodyTypes() {
      const types = {};
      for (const [name, , type, ...rest] of w.wasmCalls) if (CREATES.has(name)) types[rest[rest.length - 1]] = type;
      return types;
    },
    stepsSince: (k) => w.wasmCalls.slice(k).filter(([name]) => name === 'step_world').length,
    release() {
      clearEntityTypes();
      w.release();
    },
  };
}

const LIFT = 0;
const CRATE = 1;
const angleOf = (i) => Math.atan2(Transform.rotS[i], Transform.rotC[i]);

test("moveKinematicTo reaches its target at the end of the frame's steps and stops there; the last target wins", () => {
  const world = kinematicWorld(2);
  try {
    world.box(LIFT, { x: 100, y: 100, width: 40, height: 10, kinematic: true });
    world.box(CRATE, { x: 1000, y: 100 });
    world.step(); // the bodies made
    RigidBody.moveKinematicTo(LIFT, 900, 900, 0); // replaced below: the last target of a frame wins
    RigidBody.moveKinematicTo(LIFT, 150, 25, 0.5);
    // A target for a body that is not kinematic, as a logic worker that still saw it kinematic sent it (moveKinematicTo
    // refuses a dynamic body): physics leaves the body.
    enqueueMoveKinematic(CRATE, 5000, 5000, 1, 0);
    const from = world.wasmCalls.length;
    world.step(50); // a frame of 1/20 s: two steps of 1/40 s (B7)
    assert.equal(world.stepsSince(from), 2, 'the frame took two steps');
    near(Transform.x[LIFT], 150, 1e-3, 'x at the target');
    near(Transform.y[LIFT], 25, 1e-3, 'y at the target');
    near(angleOf(LIFT), 0.5, 2e-3, 'turned to the target (Box2D integrates the turn in small chords)');
    const motion = (e) => [RigidBody.vx[e], RigidBody.vy[e], RigidBody.angularVelocity[e]];
    assert.deepEqual(motion(LIFT), [0, 0, 0], 'stopped there');
    assert.deepEqual([Transform.x[CRATE], Transform.y[CRATE], ...motion(CRATE)], [1000, 100, 0, 0, 0], 'crate left');

    for (let k = 0; k < 10; k++) world.step();
    near(Transform.x[LIFT], 150, 1e-3, 'it stays where it arrived');
    assert.deepEqual([RigidBody.vx[LIFT], RigidBody.angularVelocity[LIFT]], [0, 0], 'no target, no velocity');
  } finally {
    world.release();
  }
});

test('a paused frame (a time scale of 0) places the kinematic body at its target and publishes its teleport', () => {
  const world = kinematicWorld(1);
  bindMovedBodies(world.ready.movedSab);
  const moved = () => {
    const v = getMovedBodiesViews();
    return Array.from(v.movedList.subarray(0, v.count));
  };
  try {
    world.box(LIFT, { kinematic: true });
    world.step();
    world.timeScale[0] = 0;
    RigidBody.moveKinematicTo(LIFT, -300, 400, Math.PI / 2);
    const from = world.wasmCalls.length;
    world.step();
    assert.equal(world.stepsSince(from), 0, 'paused: nothing stepped');
    assert.deepEqual([Transform.x[LIFT], Transform.y[LIFT]], [-300, 400], 'placed');
    near(Transform.rotC[LIFT], 0, 1e-6, 'turned a quarter: cos');
    near(Transform.rotS[LIFT], 1, 1e-6, 'turned a quarter: sin');
    assert.equal(RigidBody.vx[LIFT], 0, 'no velocity left behind');
    assert.deepEqual(moved(), [LIFT], 'its teleport in the moved list: pre-render snaps rather than sweeps');

    // Its target used up: the next running frame leaves the body to its own velocity.
    world.timeScale[0] = 1;
    RigidBody.setVelocity(LIFT, 60, 0);
    world.step();
    assert.equal(RigidBody.vx[LIFT], 60, 'no target steers it');
    near(Transform.x[LIFT], -299, 1e-3, 'it goes by its velocity');
  } finally {
    bindMovedBodies(null);
    world.release();
  }
});

test('the worker makes a kinematic body for RigidBody.kinematic; static for static, a Collider or a chain', () => {
  const world = kinematicWorld(6, { gravityY: 600, chains: true });
  const warn = console.warn;
  console.warn = () => {}; // setChain says a chain's body is static
  try {
    // Each spawned going right at 60 px/s, under gravity.
    const cases = [
      ['a RigidBody', { kinematic: false }, BODY_DYNAMIC],
      ['RigidBody.kinematic', { kinematic: true }, BODY_KINEMATIC],
      ['RigidBody.static', { isStatic: true }, BODY_STATIC],
      ['static and a stale kinematic flag', { isStatic: true, kinematic: true }, BODY_STATIC],
      ['a Collider alone', { rigidBody: false, kinematic: true }, BODY_STATIC],
      ['a chain', { chain: true, kinematic: true }, BODY_STATIC],
    ];
    cases.forEach(([, options], e) => world.box(e, { x: 200 * e, y: 100, vx: 60, ...options }));
    world.step();
    const types = world.bodyTypes();
    const differ = cases.filter(([, , type], e) => types[e] !== type).map(([name], e) => `${name}: ${types[e]}`);
    assert.deepEqual(differ, [], 'made with the type of its flags');
    near(Transform.x[1], 201, 1e-3, 'the kinematic body moves by its velocity');
    assert.equal(Transform.y[1], 100, 'and gravity leaves it');
    assert.ok(Transform.y[0] > 100, 'the dynamic one falls');
    for (const e of [2, 3, 4, 5]) {
      assert.deepEqual([Transform.x[e], Transform.y[e]], [200 * e, 100], `${cases[e][0]} stays`);
    }

    // And at run time: the dynamic body turned kinematic (RigidBody.setKinematic marks its type for physics).
    RigidBody.setKinematic(0, true);
    const from = world.wasmCalls.length;
    world.step();
    const switched = world.wasmCalls.slice(from).filter(([name]) => name === 'body_set_type');
    assert.deepEqual(switched, [['body_set_type', 0, BODY_KINEMATIC]]);
    const vy = RigidBody.vy[0];
    assert.ok(vy > 0, 'it was falling');
    world.step();
    assert.equal(RigidBody.vy[0], vy, 'it keeps the velocity it had: gravity leaves it');
  } finally {
    console.warn = warn;
    world.release();
  }
});
