/**
 * DX-KINEMATIC: kinematic bodies on the shipped Box2D WASM. A kinematic body moves by its velocity alone: a dynamic box
 * resting on a moving one rides along, one in its way is pushed, and neither moves the kinematic body. The physics
 * host's moveKinematicTo glue (weedjsPost.js, kinematic-targets-start/end), run as shipped on the real bodies: the
 * velocity it sets reaches the target at the end of the frame's steps, the body stops there, a paused frame places it.
 * Not a speed claim.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { instantiateBox2dWasm } from '../helpers/box2dWasmInstance.mjs';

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

/** The physics host's kinematic-targets block, run as shipped on these bodies. */
function loadTargets(w, bodies, kinematic) {
  const src = readFileSync(new URL('../../src/box2d/weedjsPost.js', import.meta.url), 'utf8');
  const s = src.indexOf('// kinematic-targets-start');
  const e = src.indexOf('// kinematic-targets-end');
  assert.ok(s >= 0 && e > s, 'the kinematic-targets block is missing in weedjsPost.js');
  const teleported = [];
  const env = {
    hasBody: bodies,
    bodyForCommand: (i) => bodies[i] === 1,
    views: { ...w.views, rbKinematic: kinematic, rbStatic: new Uint8Array(bodies.length), fixedRotation: new Uint8Array(bodies.length) },
    bodySetTransformFn: w.fn('body_set_transform'),
    bodySetLinearVelocityFn: w.fn('body_set_linear_velocity'),
    bodySetAngularVelocityFn: w.fn('body_set_angular_velocity'),
    markTeleportMoved: (i) => teleported.push(i),
  };
  const block = new Function(
    'env',
    `const { hasBody, bodyForCommand, views, bodySetTransformFn, bodySetLinearVelocityFn, bodySetAngularVelocityFn, markTeleportMoved } = env;
    ${src.slice(s, e)}
    return { noteKinematicTarget, driveKinematicTargets, stopKinematicTargets };`,
  )(env);
  return { ...block, teleported, env };
}

test('moveKinematicTo reaches its target at the end of the frame\'s steps and stops there; the last target wins', () => {
  const w = makeWorld(0);
  const LIFT = 0;
  const CRATE = 1;
  w.box(LIFT, BODY_KINEMATIC, 0, 0, 1, 0.25);
  w.box(CRATE, BODY_DYNAMIC, 10, 0, 0.5, 0.5);
  const bodies = new Uint8Array(64);
  bodies[LIFT] = 1;
  bodies[CRATE] = 1;
  const kinematic = new Uint8Array(64);
  kinematic[LIFT] = 1;
  const t = loadTargets(w, bodies, kinematic);

  const hostSteps = 2;
  t.noteKinematicTarget(LIFT, 9, 9, 1, 0); // replaced below: the last target of a frame wins
  t.noteKinematicTarget(LIFT, 1.5, -0.75, Math.cos(0.5), Math.sin(0.5));
  t.noteKinematicTarget(CRATE, 50, 50, 1, 0); // a dynamic body: not a kinematic target
  t.driveKinematicTargets(DT * hostSteps);
  w.step(hostSteps);
  t.stopKinematicTargets();
  near(w.views.x[LIFT], 1.5, 1e-4, 'x at the target');
  near(w.views.y[LIFT], -0.75, 1e-4, 'y at the target');
  near(w.views.rotation[LIFT], 0.5, 2e-3, 'turned to the target (Box2D integrates the turn in small chords)');
  near(w.views.vx[LIFT], 0, 0, 'stopped there');
  near(w.views.w[LIFT], 0, 0, 'and not turning');
  near(w.views.x[CRATE], 10, 0, 'the crate was not moved');

  w.step(10);
  near(w.views.x[LIFT], 1.5, 1e-4, 'it stays where it arrived');
  t.driveKinematicTargets(DT); // nothing listed: nothing set
  near(w.views.vx[LIFT], 0, 0, 'no target, no velocity');
});

test('a paused frame (T of 0) places the kinematic body at its target and marks the teleport', () => {
  const w = makeWorld(0);
  w.box(0, BODY_KINEMATIC, 0, 0, 1, 1);
  const bodies = new Uint8Array(64);
  bodies[0] = 1;
  const kinematic = new Uint8Array(64);
  kinematic[0] = 1;
  const t = loadTargets(w, bodies, kinematic);
  t.noteKinematicTarget(0, -3, 4, 0, 1);
  t.driveKinematicTargets(0);
  near(w.views.x[0], -3, 0, 'placed: x');
  near(w.views.y[0], 4, 0, 'placed: y');
  near(w.views.rotC[0], 0, 1e-6, 'turned a quarter: cos');
  near(w.views.rotS[0], 1, 1e-6, 'turned a quarter: sin');
  near(w.views.vx[0], 0, 0, 'no velocity left behind');
  assert.deepEqual(t.teleported, [0], 'pre-render snaps rather than sweeps');
  t.stopKinematicTargets();
  t.driveKinematicTargets(DT);
  near(w.views.vx[0], 0, 0, 'the target was used up');
});

test('the host makes a kinematic body for RigidBody.kinematic, a static one for static or a Collider alone', () => {
  const src = readFileSync(new URL('../../src/box2d/weedjsPost.js', import.meta.url), 'utf8');
  const s = src.indexOf('  function bodyTypeOf(');
  const e = src.indexOf('\n  }\n', s);
  assert.ok(s >= 0 && e > s, 'bodyTypeOf is missing in weedjsPost.js');
  const views = { rbStatic: new Uint8Array(4), rbKinematic: new Uint8Array(4) };
  const Box2dBodyType = { STATIC: BODY_STATIC, DYNAMIC: BODY_DYNAMIC, KINEMATIC: BODY_KINEMATIC };
  const bodyTypeOf = new Function('views', 'Box2dBodyType', `${src.slice(s, e + 4)} return bodyTypeOf;`)(views, Box2dBodyType);
  views.rbKinematic[1] = 1;
  views.rbStatic[2] = 1;
  views.rbKinematic[3] = 1;
  views.rbStatic[3] = 1;
  assert.equal(bodyTypeOf(0, true, false), BODY_DYNAMIC);
  assert.equal(bodyTypeOf(1, true, false), BODY_KINEMATIC);
  assert.equal(bodyTypeOf(2, true, false), BODY_STATIC);
  assert.equal(bodyTypeOf(3, true, false), BODY_STATIC, 'static wins over a stale kinematic flag');
  assert.equal(bodyTypeOf(1, false, false), BODY_STATIC, 'a Collider alone');
  assert.equal(bodyTypeOf(1, true, true), BODY_STATIC, 'a chain');
});
