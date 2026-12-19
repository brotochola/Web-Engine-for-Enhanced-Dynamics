// R-2869: physics no longer waits for the logic workers' frame (E-198's wait is gone), so logic's frame runs beside
// physics's step on every vsync and its writes land anywhere in a step. A step reads them at its start: the body marks
// (box2dBodySync: a spawn, a despawn), then the command ring (box2dCommandRing: a teleport, a velocity); the world step
// then ends by writing each moving body's pose and velocity over the columns. Here logic writes at each point of a step,
// interleaved by hand in one thread: the real spawn, despawn and setters of a real logic worker (buildSaveWorld), the
// shipped Box2D, and physics's own body walk, command drain and handlers (weedjsPost.js, as shipped). Each write gives
// the step its old value or its new one, whole: none is lost, and the next step takes it.
//
// The step's export can also land between two setters of one logic frame (this.x = a; this.y = b). A pose command
// sends only the axes its setter wrote (NaN for the rest, which physics takes from the body as it applies it), so the
// export cannot slip its pose into the second command and undo the first.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildSaveWorld } from '../helpers/saveWorld.mjs';
import { instantiateBox2dWasm } from '../helpers/box2dWasmInstance.mjs';
import { GameObject } from '../../src/core/gameObject.js';
import { Transform, enqueuePoseOf } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { STATE_CHANNEL_COUNT } from '../../src/box2d/box2dConstants.js';
import { BODY_DIRTY } from '../../src/box2d/box2dBodySync.js';
import {
  bindCommandRing,
  claimCommandRun,
  commandRingWritePosition,
  createCommandRingSab,
  drainCommandRing,
  enqueueCreateParticle,
  enqueueSetLiquidFunPayload,
} from '../../src/box2d/box2dCommandRing.js';

const N = 4;
const BODY_DYNAMIC = 1;
// box2dCommandRing.js's header: [1] the count of commands the drain has taken.
const RING_READ = 1;
const WORLD = { config: { logic: { numberOfLogicWorkers: 1 } } };

class MidStepBall extends GameObject {
  static components = [RigidBody, Collider];
  onSpawned() {
    this.collider.radius = 1;
  }
}

/**
 * Physics for `logic`'s world. sync() is what a step reads of logic's writes, in the shipped order: the body marks'
 * walk (weedjsPost.js syncBodies), then the command drain (drainCommands, with the shipped handlers). step() is Box2D's
 * step, which ends by writing each moving body's pose and velocity over the columns. sync() takes what logic does
 * beside it: `bodies` runs when the walk makes its first body, `drain` when the drain takes its first command.
 */
function physicsOf(scene, logic, gravityY = 0) {
  const { memory, fn } = instantiateBox2dWasm([
    'create_body_box', 'destroy_body', 'body_set_transform', 'body_teleport', 'body_set_linear_velocity', 'body_set_angular_velocity',
    'publish_pose', 'malloc',
  ]);
  const worldId = fn('create_world')(0, gravityY, 1, 30, 0.7, 3, 4000, 1);
  assert.ok(fn('bind_game_buffers')(64));
  fn('world_enable_sleeping')(worldId, 0);
  const capacity = fn('get_body_capacity')();
  const first = fn('get_state_byte_offset')() / 4;
  const commandSab = createCommandRingSab(64);
  logic.reportReady = () => {}; // this world has no page to load
  logic.handleCustomMessage({
    msg: 'box2dReady',
    sab: memory.buffer,
    channelOffsets: Array.from({ length: STATE_CHANNEL_COUNT }, (_, k) => first + k * capacity),
    bodyCapacity: capacity,
    sleepingByteOffset: -1,
    commandSab,
  });

  const post = readFileSync(new URL('../../src/box2d/weedjsPost.js', import.meta.url), 'utf8');
  const slice = (from, to) => {
    const s = post.indexOf(from);
    const e = post.indexOf(to, s);
    assert.ok(s >= 0 && e > s, `${from} is missing in weedjsPost.js`);
    return post.slice(s, e);
  };
  const hooks = { bodies: null, drain: null };
  const fire = (key) => {
    const hook = hooks[key];
    hooks[key] = null;
    if (hook !== null) hook();
  };
  const none = () => {};
  const env = {
    BODY_DIRTY,
    views: {
      entityActive: Transform.active, rbActive: RigidBody.active, colActive: Collider.active, rbKinematic: RigidBody.kinematic,
      rbStatic: RigidBody.static, x: Transform.x, y: Transform.y, rotC: Transform.rotC, rotS: Transform.rotS,
    },
    pxChan: Transform.x,
    pyChan: Transform.y,
    vxChan: RigidBody.vx,
    vyChan: RigidBody.vy,
    hasBody: new Uint8Array(N),
    createFailed: new Uint8Array(N),
    bodyGeneration: new Int32Array(scene.buffers.bodyGeneration),
    seenBodyGeneration: new Int32Array(N),
    bodyDirtyFlags: new Int32Array(scene.buffers.bodyDirtyFlags),
    bodyDirtyWords: new Int32Array(scene.buffers.bodyDirtyWords),
    bodyDirtyHalves: new Uint16Array(scene.buffers.bodyDirtyWords),
    cmdI32: new Int32Array(commandSab),
    cmdF32: new Float32Array(commandSab),
    commandLives: Transform.life,
    box2dCommandRingWritePosition: commandRingWritePosition,
    drainBox2dCommandRing: drainCommandRing,
    world: { destroyBody: (i) => fn('destroy_body')(i) },
    // createBodyForEntity's choice of columns, for a body of one shape.
    createBodyForEntity: (i) =>
      fn('create_body_box')(
        worldId, BODY_DYNAMIC, Transform.x[i], Transform.y[i], Transform.rotation[i], 1, 1, 0, 0, 1, 0.8, 0, 0, 0, 1,
        RigidBody.vx[i], RigidBody.vy[i], RigidBody.angularVelocity[i], 0, 0, 1, 0xffffffff, 0, 0, i,
      ) === i,
    bodySetTransformFn: fn('body_set_transform'),
    bodyTeleportFn: fn('body_teleport'),
    lockedRotationColumns: () => {},
    bodySetLinearVelocityFn: fn('body_set_linear_velocity'),
    bodySetAngularVelocityFn: fn('body_set_angular_velocity'),
    bodySetAwakeFn: null,
    isFixedRotation: () => false,
    markTeleportMoved: none,
    destroyWasmJointsForEntity: none,
    removeDenseBody: none,
    // Only a body made calls it: where logic's write during the walk goes.
    addDenseBody: () => fire('bodies'),
    syncBodyProperties: none,
    bodySetSleepThresholdFn: none,
    // The drain's handlers: the shipped ones, logic's write during the drain before the first.
    handlersOf: (shipped) => {
      const out = {};
      for (const name of Object.keys(shipped)) {
        out[name] = (...args) => {
          fire('drain');
          return shipped[name](...args);
        };
      }
      return out;
    },
  };
  const host = new Function('env', `
    const { ${Object.keys(env).join(', ')} } = env;
    let bornEntity = new Int32Array(8), bornOver = new Uint8Array(8), bornSlot = new Int32Array(${N}), bornCount = 0, bornRingMark = 0;
    let lastBodySyncVisited = 0;
    let commandLimit = 0;
    ${slice('function syncBodySlot(i, flags) {', 'function syncBodies(entityCount) {')}
    ${slice('function syncBodies(entityCount) {', 'function jointRevision(idx) {')}
    const cmdHandlers = handlersOf({
      ${slice('setTransform(entity, x, y, rotC, rotS, position) {', '    moveKinematic: noteKinematicTarget,')}
    });
    ${slice('function drainCommands() {', '// query-services-start')}
    return { syncBodies, drainCommands };
  `)(env);

  let poseOut = 0;
  return {
    hasBody: env.hasBody,
    dirtyFlags: env.bodyDirtyFlags,
    /** A step's reads of logic's writes, with what logic does meanwhile; returns the commands drained. */
    sync({ bodies = null, drain = null } = {}) {
      hooks.bodies = bodies;
      hooks.drain = drain;
      host.syncBodies(N);
      const drained = host.drainCommands();
      assert.equal(hooks.bodies, null, "logic's write during the walk ran");
      assert.equal(hooks.drain, null, "logic's write during the drain ran");
      return drained;
    },
    step: () => fn('step_world')(worldId, 1 / 60, 4),
    /** Entity i's x in the pose physics publishes after a step (publish_pose: what pre-render draws a body at). */
    publishedX(i) {
      if (poseOut === 0) poseOut = fn('malloc')(capacity * 16);
      fn('publish_pose')(poseOut, 0);
      return new Float32Array(memory.buffer, poseOut, capacity)[i];
    },
    /** Commands claimed that no drain has taken yet. */
    queued: () => (commandRingWritePosition(env.cmdI32) - Atomics.load(env.cmdI32, RING_READ)) | 0,
  };
}

const spawnBall = (x, y) => GameObject._spawnAt(MidStepBall, { x, y }, -1, false);
const ballAt = (i) => GameObject._instanceOf(MidStepBall, i);

/** Entity i's pose and velocity as the columns hold them, each a number and the facing a unit: [x, y, vx, vy]. */
function wholeState(i) {
  const s = [Transform.x[i], Transform.y[i], RigidBody.vx[i], RigidBody.vy[i], Transform.rotC[i], Transform.rotS[i]];
  for (const v of s) assert.ok(Number.isFinite(v), `entity ${i}: ${s.join(', ')}`);
  assert.ok(Math.abs(s[4] * s[4] + s[5] * s[5] - 1) < 1e-4, `entity ${i} faces a unit: ${s[4]}, ${s[5]}`);
  return s.slice(0, 4);
}

const near = (a, b) => Math.abs(a - b) < 1e-3;
const angleOf = (i) => Math.atan2(Transform.rotS[i], Transform.rotC[i]);

test('a teleport and a velocity logic writes while the world steps: that step ends on the old motion, the next starts from the new', async () => {
  const { scene, logic } = await buildSaveWorld([{ class: MidStepBall, pool: N, live: 0 }], WORLD);
  const physics = physicsOf(scene, logic);
  try {
    const i = spawnBall(50, 0);
    ballAt(i).setVelocity(60, 0);
    physics.sync();
    physics.step();
    const [x1] = wholeState(i);
    assert.ok(near(x1, 51), `it moves: ${x1}`);

    // The next step reads logic's writes (none yet); then logic's frame, while Box2D steps.
    assert.equal(physics.sync(), 0);
    ballAt(i).setPosition(500, 300);
    ballAt(i).setVelocity(0, -120);
    assert.deepEqual([Transform.x[i], Transform.y[i], RigidBody.vx[i], RigidBody.vy[i]], [500, 300, 0, -120]);
    physics.step();
    const [x2, y2, vx2, vy2] = wholeState(i);
    assert.ok(near(x2, x1 + 1) && y2 === 0 && vx2 === 60 && vy2 === 0,
      `the step moved the body as it was at its start, and wrote it over the columns whole: ${[x2, y2, vx2, vy2]}`);
    assert.equal(physics.queued(), 2, 'the teleport and the velocity wait in the ring');

    assert.equal(physics.sync(), 2, 'the next step takes both');
    physics.step();
    const [x3, y3, vx3, vy3] = wholeState(i);
    assert.ok(near(x3, 500) && near(y3, 298) && vx3 === 0 && vy3 === -120, `from the new pose and velocity: ${[x3, y3, vx3, vy3]}`);
  } finally {
    bindCommandRing(null);
  }
});

test('commands logic claims while physics drains the ring are not lost: a run not yet written holds the drain, and it and those after it go to the next step', async () => {
  const { scene, logic } = await buildSaveWorld([{ class: MidStepBall, pool: N, live: 0 }], WORLD);
  const physics = physicsOf(scene, logic);
  try {
    const i = spawnBall(50, 0);
    const j = spawnBall(100, 0);
    ballAt(j).setVelocity(-30, 0);
    physics.sync();
    physics.step();
    assert.ok(near(wholeState(j)[0], 99.5));

    ballAt(i).setVelocity(30, 0);
    const drained = physics.sync({
      // Logic, as physics takes that command: LiquidFun.createParticle claims its two slots and has not written them
      // yet; a teleport claims the slot after them and writes it.
      drain: () => {
        assert.ok(claimCommandRun(2));
        ballAt(j).setPosition(400, 0);
      },
    });
    assert.equal(drained, 1, 'the drain stops at the first slot not written yet');
    assert.equal(physics.queued(), 3, 'the run and the teleport wait in the ring');
    physics.step();
    assert.equal(RigidBody.vx[i], 30, 'the command drained before them went to this step');
    const [xj, yj] = wholeState(j);
    assert.ok(near(xj, 99) && yj === 0, `the step moved j from where it was at its start: ${xj}, ${yj}`);

    // Logic writes its run.
    assert.ok(enqueueSetLiquidFunPayload(0, 0, 0, 0, 0));
    assert.ok(enqueueCreateParticle(0, 0, 0, 0, 0));
    assert.equal(physics.sync(), 3, 'the next step takes the run and the teleport');
    physics.step();
    assert.ok(near(wholeState(j)[0], 399.5), `teleported: ${Transform.x[j]}`);
  } finally {
    bindCommandRing(null);
  }
});

test('a ball logic spawns while physics walks the body marks, or while the world steps, gets its body at the next step; so does a despawn', async () => {
  const { scene, logic } = await buildSaveWorld([{ class: MidStepBall, pool: N, live: 0 }], WORLD);
  const physics = physicsOf(scene, logic);
  try {
    const a = spawnBall(50, 0);
    ballAt(a).setVelocity(60, 0);
    let b = -1;
    // Logic spawns b as the walk makes a's body.
    physics.sync({ bodies: () => { b = spawnBall(200, 100); } });
    assert.equal(physics.hasBody[a], 1);
    assert.equal(physics.hasBody[b], 0, 'b was marked after the walk took the marks: no body this step');
    assert.notEqual(Atomics.load(physics.dirtyFlags, b) & BODY_DIRTY.LIFECYCLE, 0, "b's mark waits for the next walk");
    physics.step();
    assert.deepEqual([Transform.x[b], Transform.y[b]], [200, 100], 'Box2D writes over bodies only: b stays where it spawned');
    const [xa] = wholeState(a);

    physics.sync();
    assert.equal(physics.hasBody[b], 1, 'the next step makes it');
    // Logic's frame, while the world steps: c spawns, a despawns.
    const c = spawnBall(300, -50);
    MidStepBall.despawn(a);
    physics.step();
    assert.ok(near(wholeState(a)[0], xa + 1), "the step moved a's body, which it had at its start");
    assert.equal(physics.hasBody[c], 0);
    assert.deepEqual([Transform.x[c], Transform.y[c]], [300, -50], 'c stays where it spawned');

    physics.sync();
    assert.equal(physics.hasBody[a], 0, "the next step destroys a's body");
    assert.equal(physics.hasBody[c], 1, "and makes c's");
    physics.step();
    const [xb, yb] = wholeState(b);
    const [xc, yc] = wholeState(c);
    assert.deepEqual([xb, yb, xc, yc], [200, 100, 300, -50]);
  } finally {
    bindCommandRing(null);
  }
});

test('set x, then the step writes its pose over the columns, then set y: the body goes to both; the old command, which read x back, lost it', async () => {
  const { scene, logic } = await buildSaveWorld([{ class: MidStepBall, pool: N, live: 0 }], WORLD);
  const physics = physicsOf(scene, logic);
  try {
    // Moving, 1 px a step: the step's export writes only a body that moved (N-712), and these move.
    const i = spawnBall(50, 0);
    const old = spawnBall(150, 0);
    ballAt(i).setVelocity(60, 0);
    ballAt(old).setVelocity(60, 0);
    physics.sync();
    physics.step();

    assert.equal(physics.sync(), 0);
    // Logic's frame: set x. `old` gets the command set x sent before R-2869: the whole pose, read back from the columns.
    ballAt(i).x = 80;
    Transform.x[old] = 180;
    enqueuePoseOf(old);
    // Physics's step ends: its export writes each body's pose over the columns logic wrote.
    physics.step();
    assert.ok(near(Transform.x[i], 52) && near(Transform.x[old], 152), 'the export landed between the two setters');
    // Then set y.
    ballAt(i).y = 40;
    Transform.y[old] = 40;
    enqueuePoseOf(old);

    physics.sync();
    physics.step();
    const [ix, iy] = wholeState(i);
    const [ox, oy] = wholeState(old);
    assert.ok(near(ix, 81) && near(iy, 40), `set x and set y both reach the body: ${ix}, ${iy}`);
    assert.ok(near(ox, 153) && near(oy, 40), `the old second command carried the export's x: set x was lost: ${ox}, ${oy}`);
  } finally {
    bindCommandRing(null);
  }
});

test('a body at rest that logic moves while the world steps keeps logic\'s write in its columns, and its teleport is drawn where the body is (N-712)', async () => {
  const { scene, logic } = await buildSaveWorld([{ class: MidStepBall, pool: N, live: 0 }], WORLD);
  const physics = physicsOf(scene, logic);
  try {
    const i = spawnBall(50, 0);
    physics.sync();
    physics.step();
    for (let k = 1; k <= 5; k++) {
      physics.sync();
      // Logic's frame, while Box2D steps: the next place, every frame (the APC demo's hull, moved by this.x).
      ballAt(i).x = 50 + 4 * k;
      ballAt(i).rotation = 0.1 * k;
      physics.step();
      // The step's export compares the body with the pose it last exported, not with the columns: it leaves logic's
      // write, whose command the next step applies, and the pose it publishes is the body's.
      assert.equal(Transform.x[i], 50 + 4 * k, `frame ${k}: logic's x stays`);
      assert.ok(near(angleOf(i), 0.1 * k), `frame ${k}: and its rotation: ${angleOf(i)}`);
      assert.equal(physics.publishedX(i), 50 + 4 * (k - 1), `frame ${k}: published at the body's x, a command behind`);
    }
    physics.sync();
    physics.step();
    assert.equal(physics.publishedX(i), 70, 'the last command applied');
    assert.ok(near(angleOf(i), 0.5), `and the last rotation: ${angleOf(i)}`);
  } finally {
    bindCommandRing(null);
  }
});

test('setPosition with the export landing right after it: the body goes there and keeps the rotation it has, not the one the setter saw', async () => {
  const { scene, logic } = await buildSaveWorld([{ class: MidStepBall, pool: N, live: 0 }], WORLD);
  const physics = physicsOf(scene, logic);
  try {
    const i = spawnBall(50, 0);
    ballAt(i).angularVelocity = 3;
    physics.sync();
    physics.step();
    const seen = angleOf(i);
    assert.ok(near(seen, 0.05), `it turns: ${seen}`);

    physics.sync();
    ballAt(i).setPosition(300, 200);
    physics.step();
    const turned = angleOf(i);
    assert.ok(Transform.x[i] === 50 && Transform.y[i] === 0, "the export wrote the body's pose over the setter's");
    assert.ok(near(turned, seen + 0.05), `and its newer rotation: ${turned}`);

    physics.sync();
    physics.step();
    const [x, y] = wholeState(i);
    assert.ok(near(x, 300) && near(y, 200), `teleported: ${x}, ${y}`);
    // The rotation the body had when the command was applied, a step on; the setter's (seen) would read about 0.1.
    assert.ok(near(angleOf(i), turned + 0.05), `rotation kept: ${angleOf(i)}`);
  } finally {
    bindCommandRing(null);
  }
});

test('the commands physics applies write no pose over logic\'s columns: logic\'s next value, written before the drain, stays (N-712)', async () => {
  const { scene, logic } = await buildSaveWorld([{ class: MidStepBall, pool: N, live: 0 }], WORLD);
  const physics = physicsOf(scene, logic);
  try {
    const i = spawnBall(50, 0);
    physics.sync();
    physics.step();
    // Logic's frame: set x, its command sent. Then its next frame's set x writes the column, and physics drains the
    // first command before that setter reads the column back for its own (an echo of 54 there sent 54 twice, and the
    // body stood still a frame, then jumped two).
    ballAt(i).x = 54;
    Transform.x[i] = 58;
    physics.sync();
    assert.equal(Transform.x[i], 58, "the teleport's drain left logic's column alone");
    physics.step();
    assert.equal(Transform.x[i], 58, 'so did the step, the body at rest');
    assert.equal(physics.publishedX(i), 54, 'the body is drawn where Box2D has it');
    // A velocity command and a rotation command leave the position alone too.
    ballAt(i).vx = 1;
    ballAt(i).rotation = 0.5;
    Transform.x[i] = 62;
    physics.sync();
    assert.equal(Transform.x[i], 62, 'nor did a velocity or a rotation command write it');
    assert.equal(physics.publishedX(i), 54);
  } finally {
    bindCommandRing(null);
  }
});

test('set rotation then set x in one frame keeps the rotation, also when the export lands between them', async () => {
  const { scene, logic } = await buildSaveWorld([{ class: MidStepBall, pool: N, live: 0 }], WORLD);
  const physics = physicsOf(scene, logic);
  try {
    const p = spawnBall(50, 0);
    const q = spawnBall(150, 0);
    physics.sync();
    physics.step();

    physics.sync();
    // Logic's frame: p turns and moves before the export; q turns before it and moves after it.
    ballAt(p).rotation = 1;
    ballAt(p).x = 120;
    ballAt(q).rotation = 1;
    physics.step();
    // N-712: the export writes a body only when Box2D moved it, so neither at rest is written back over logic.
    assert.ok(near(angleOf(q), 1) && Transform.x[p] === 120, "the export left logic's writes in the columns");
    ballAt(q).x = 220;

    physics.sync();
    physics.step();
    const [px, py] = wholeState(p);
    const [qx, qy] = wholeState(q);
    assert.ok(near(px, 120) && py === 0 && near(angleOf(p), 1), `p: ${px}, ${py}, ${angleOf(p)}`);
    assert.ok(near(qx, 220) && qy === 0 && near(angleOf(q), 1), `q: ${qx}, ${qy}, ${angleOf(q)}`);
  } finally {
    bindCommandRing(null);
  }
});

// Fable's review (2026-12-16): the velocity setters had set x's race. set vx sent vy read back from its column, which is
// Box2D's export: written while a step runs, the command carried the vy of the step before and undid that step's
// gravity on vy when the next step applied it. addVelocity and scaleVelocity sent a sum and a product of the same
// columns. Each now sends only what its caller gave: set vx its axis (NaN for the other, the body's), addVelocity and
// scaleVelocity a change applied to the body's velocity when physics takes it.
const G = 600; // px/s²: 10 px/s a step at 1/60 s
const DV = G / 60;

test('set vx every frame while the world steps under gravity: no step\'s gravity is lost on vy', async () => {
  const { scene, logic } = await buildSaveWorld([{ class: MidStepBall, pool: N, live: 0 }], WORLD);
  const physics = physicsOf(scene, logic, G);
  try {
    const i = spawnBall(50, 0);
    physics.sync();
    physics.step();
    const steps = 10;
    for (let k = 1; k <= steps; k++) {
      physics.sync();
      // Logic's frame, while Box2D steps: a new vx each frame (a game steering), vy left alone.
      ballAt(i).vx = k;
      physics.step();
    }
    physics.sync();
    physics.step();
    const vy = RigidBody.vy[i];
    assert.ok(Math.abs(vy - (steps + 2) * DV) < 1e-2, `vy holds every step's gravity: ${vy}, want ${(steps + 2) * DV}`);
    assert.equal(RigidBody.vx[i], steps, 'and the last vx');
  } finally {
    bindCommandRing(null);
  }
});

test('set vx, then the step writes its velocity over the columns, then set vy: the body gets both', async () => {
  const { scene, logic } = await buildSaveWorld([{ class: MidStepBall, pool: N, live: 0 }], WORLD);
  const physics = physicsOf(scene, logic);
  try {
    const i = spawnBall(50, 0);
    ballAt(i).setVelocity(60, 0);
    physics.sync();
    physics.step();

    physics.sync();
    ballAt(i).vx = -30;
    physics.step();
    assert.equal(RigidBody.vx[i], 60, 'the export landed between the two setters');
    ballAt(i).vy = 45;

    physics.sync();
    physics.step();
    assert.deepEqual(wholeState(i).slice(2), [-30, 45], 'set vx and set vy both reach the body');
  } finally {
    bindCommandRing(null);
  }
});

test('addVelocity and scaleVelocity while the world steps under gravity: the change goes to the body\'s velocity as physics takes it', async () => {
  const { scene, logic } = await buildSaveWorld([{ class: MidStepBall, pool: N, live: 0 }], WORLD);
  const physics = physicsOf(scene, logic, G);
  try {
    const a = spawnBall(50, 0);
    const b = spawnBall(150, 0);
    ballAt(a).setVelocity(0, 0);
    ballAt(b).setVelocity(0, 100);
    physics.sync();
    physics.step();
    assert.ok(Math.abs(RigidBody.vy[a] - DV) < 1e-3 && Math.abs(RigidBody.vy[b] - (100 + DV)) < 1e-3);

    physics.sync();
    // Logic's frame, while Box2D steps: a kick up on a, b slowed to half.
    ballAt(a).addVelocity(0, -50);
    ballAt(b).scaleVelocity(0.5);
    physics.step();
    // The step ended on the old motion: a at 2 DV, b at 100 + 2 DV. The next step takes the change, then steps.
    physics.sync();
    physics.step();
    assert.ok(Math.abs(RigidBody.vy[a] - (2 * DV - 50 + DV)) < 1e-2, `a: the kick on the body's velocity: ${RigidBody.vy[a]}`);
    assert.ok(Math.abs(RigidBody.vy[b] - ((100 + 2 * DV) * 0.5 + DV)) < 1e-2, `b: halved from the body's velocity: ${RigidBody.vy[b]}`);
  } finally {
    bindCommandRing(null);
  }
});
