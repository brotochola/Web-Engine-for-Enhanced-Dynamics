// What logic asks of the bodies (a velocity, an impulse) is given to Box2D right before a step, and the step writes the
// velocities and the sleeping flag of every awake body into the shared columns itself. So before a step
// (set_step_follows(1), weedjsPost.js's drainCommands) those asks go to an awake body the short way and write no column;
// without one (a paused frame) they go the long way and show at once. Here, on the shipped WASM: both ways end the same,
// bit for bit, and what a step does not write for a body that sleeps still gets there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { instantiateBox2dWasm } from '../helpers/box2dWasmInstance.mjs';
import { bootPhysicsBodies } from '../helpers/physicsWorkerBodies.mjs';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { enqueueAdjustVelocity, enqueueSetAngularVelocity, enqueueSetVelocity } from '../../src/box2d/box2dCommandRing.js';
import { ShapeType } from '../../src/util/configDefaults.js';

const STATIC = 0;
const DYNAMIC = 1;
const KINEMATIC = 2;
/** The columns by their number in Box2D's memory (box2dConstants.js): x, y, rotation, vx, vy, angular velocity, rotC, rotS. */
const COLUMNS = 8;
const VX = 3;
const VY = 4;
const SPIN = 5;

/** A world without gravity and a box for each of `types`, 10 px apart. `fixed`: the bodies that may not turn. */
function worldOf(types, { fixed = [] } = {}) {
  const { memory, fn } = instantiateBox2dWasm(['set_step_follows', 'body_adjust_linear_velocity', 'body_set_angular_velocity']);
  const world = fn('create_world')(0, 0, 1, 30, 0.7, 3, 4000, 1);
  assert.ok(world && fn('bind_game_buffers')(64));
  fn('world_enable_sleeping')(world, 1);
  types.forEach((type, i) => {
    const slot = fn('create_body_box')(
      world, type, i * 10, 0, 0, 0.5, 0.5, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0xffffffff, 0, fixed.includes(i) ? 1 : 0, i,
    );
    assert.equal(slot, i);
  });
  const capacity = fn('get_body_capacity')();
  const f32 = new Float32Array(memory.buffer);
  const u32 = new Uint32Array(memory.buffer);
  const state = fn('get_state_byte_offset')() >> 2;
  const asleep = fn('get_sleeping_byte_offset')();
  return {
    fn,
    column: (k, i) => f32[state + k * capacity + i],
    /** Every column of every body, as bits. */
    bits: () => types.map((_, i) => Array.from({ length: COLUMNS }, (_, k) => u32[state + k * capacity + i])),
    sleeping: (i) => new Uint8Array(memory.buffer)[asleep + i],
    step: () => fn('step_world')(world, 1 / 60, 4),
  };
}

test('before a step a velocity given to an awake body is in the columns when the step ends, not before', () => {
  const w = worldOf([DYNAMIC]);
  w.fn('set_step_follows')(1);
  w.fn('body_set_linear_velocity')(0, 6, 3);
  assert.equal(w.column(VX, 0), 0, 'the step writes it');
  w.step();
  assert.deepEqual([w.column(VX, 0), w.column(VY, 0)], [6, 3]);

  // The step was the one that followed: nothing does now.
  w.fn('body_set_linear_velocity')(0, 9, 3);
  assert.equal(w.column(VX, 0), 9, 'a paused frame shows it at once');
});

test('the short way and the long one leave the same bodies, bit for bit', () => {
  const TYPES = [DYNAMIC, KINEMATIC, STATIC, DYNAMIC];
  const TURNS_NOT = 3;
  const run = (follows) => {
    const w = worldOf(TYPES, { fixed: [TURNS_NOT] });
    const frames = [];
    for (let frame = 0; frame < 30; frame++) {
      w.fn('set_step_follows')(follows);
      TYPES.forEach((_, i) => {
        w.fn('body_set_linear_velocity')(i, 0.1 + frame / 7, NaN); // set vx: NaN leaves y alone
        w.fn('body_adjust_linear_velocity')(i, 0.3, -0.7, 0.9);
        w.fn('body_apply_linear_impulse_center')(i, 0.01 * frame, 0.2, 1);
        w.fn('body_set_linear_velocity')(i, NaN, frame / 3);
        w.fn('body_set_angular_velocity')(i, 0.4 * (frame % 5));
        w.fn('body_adjust_linear_velocity')(i, 0, 0.2, 1);
      });
      w.step();
      frames.push(w.bits());
    }
    return { frames, w };
  };
  const long = run(0);
  const short = run(1);
  assert.deepEqual(short.frames, long.frames);
  assert.ok(short.w.column(VX, 0) !== 0 && short.w.column(VX, 1) !== 0, 'they moved');
  assert.deepEqual([short.w.column(VX, 2), short.w.column(VY, 2)], [0, 0], 'the static one did not');
  assert.equal(short.w.column(SPIN, TURNS_NOT), 0, 'nor did the one that may not turn take a turn');
});

test('before a step a sleeping body wakes to a velocity, and stays asleep and says so without one', () => {
  const w = worldOf([DYNAMIC, DYNAMIC]);
  for (let frame = 0; frame < 120; frame++) w.step();
  assert.deepEqual([w.sleeping(0), w.sleeping(1)], [1, 1], 'two still seconds');
  w.fn('set_step_follows')(1);
  w.fn('body_set_linear_velocity')(0, 5, 0);
  w.fn('body_set_linear_velocity')(1, 0, 0);
  w.step();
  assert.deepEqual([w.sleeping(0), w.sleeping(1)], [0, 1]);
  assert.deepEqual([w.column(VX, 0), w.column(VX, 1)], [5, 0]);
});

test('a velocity that is no number is refused: the body goes on with the one it has', () => {
  const w = bootPhysicsBodies(1);
  try {
    w.spawn(0, (e) => {
      RigidBody.active[e] = 1;
      RigidBody.static[e] = 0;
      RigidBody.kinematic[e] = 0;
      RigidBody.mass[e] = 1;
      Collider.active[e] = 1;
      Collider.shapeType[e] = ShapeType.Circle;
      Collider.radius[e] = 5;
    });
    w.step();
    enqueueSetVelocity(0, 60, 30);
    w.step();
    enqueueSetVelocity(0, Infinity, 0);
    enqueueSetAngularVelocity(0, Infinity);
    enqueueAdjustVelocity(0, -Infinity, 0, 1);
    w.step();
    assert.deepEqual([RigidBody.vx[0], RigidBody.vy[0], RigidBody.angularVelocity[0]], [60, 30, 0]);
    assert.ok(Math.abs(Transform.x[0] - 2) < 1e-3, `two steps on its way: ${Transform.x[0]}`);
    assert.equal(w.printed.join('').match(/invalid input/g)?.length, 3, 'and Box2D says so, once for each');
  } finally {
    w.release();
  }
});
