// R-2869: physics no longer waits for the logic workers' frame (E-198's wait is gone), so logic's frame runs beside
// physics's step on every vsync and its writes land anywhere in a step. A step reads them at its start: the body marks
// (box2dBodySync: a spawn, a despawn), then the command ring (box2dCommandRing: a teleport, a velocity); the world step
// then ends by writing each moving body's pose and velocity over the columns. Here logic writes at each point of a step,
// interleaved by hand in one thread: the real spawn, despawn and setters of a real logic worker (buildSaveWorld) on the
// physics worker as shipped (physicsHost.js and weedjsPost.js on the shipped Box2D WASM, physicsWorkerVm.mjs), its
// columns in Box2D's memory as a scene places them. A step stops for logic's write before the first call it makes to a
// Box2D function: the walk's first body, the drain's first velocity, the world step itself. Each write gives the step
// its old value or its new one, whole: none is lost, and the next step takes it.
//
// The step's export can also land between two setters of one logic frame (this.x = a; this.y = b). A pose command
// sends only the axes its setter wrote (NaN for the rest, which physics takes from the body as it applies it), so the
// export cannot slip its pose into the second command and undo the first. N-712: the export writes only a body Box2D
// moved, and the pose physics publishes is the one Box2D exported, so a body at rest that logic moves keeps logic's write
// in its columns and is drawn where the body is.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSaveWorld } from '../helpers/saveWorld.mjs';
import { loadPhysicsWorker } from '../helpers/physicsWorkerVm.mjs';
import { physicsInit } from '../helpers/physicsHostPayload.mjs';
import { GameObject } from '../../src/core/gameObject.js';
import { Transform, enqueuePoseOf } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { CollisionListener } from '../../src/components/collisionListener.js';
import { BODY_DIRTY } from '../../src/box2d/box2dBodySync.js';
import {
  bindCommandRing,
  claimCommandRun,
  commandRingWritePosition,
  enqueueCreateParticle,
  enqueueSetLiquidFunPayload,
} from '../../src/box2d/box2dCommandRing.js';

const N = 4;
// box2dCommandRing.js's header: [1] the count of commands the drain has taken.
const RING_READ = 1;
const WORLD = { config: { logic: { numberOfLogicWorkers: 1 } } };
/** Where logic's write lands in a step: before the step's first call to this Box2D function. */
const HOOK_CALLS = {
  // The walk of the body marks makes a body (a ball is a circle).
  walk: 'create_body_circle',
  // The command drain applies a velocity (each drain hooked here takes a velocity first).
  drain: 'body_set_linear_velocity',
  // Box2D steps the world, which ends by writing each moving body's pose and velocity over the columns.
  world: 'step_world',
};

class MidStepBall extends GameObject {
  static components = [RigidBody, Collider];
  onSpawned() {
    this.collider.radius = 1;
  }
}

/** One that writes down what it touches and what hits it: [hook, entity, other]. */
class MidStepToucher extends MidStepBall {
  static components = [RigidBody, Collider, CollisionListener];
  static told = [];
  static onSpawned(i) {
    Collider.setRadius(i, 5);
    Collider.setEnableHitEvents(i, true);
  }
  static onCollisionEnter(i, other) {
    MidStepToucher.told.push(['enter', i, other]);
  }
  static onCollisionHit(i, other) {
    MidStepToucher.told.push(['hit', i, other]);
  }
}

/**
 * The physics worker for `logic`'s world: Transform, RigidBody and Collider moved into Box2D's memory (what logic had
 * written in them goes along), the scene's body marks, and logic bound to the worker's box2dReady (Box2D's channels and
 * the command ring), as a scene's logic worker binds it. step() is one manual step of 1/60 s; its hooks run logic's
 * writes at a point of the step (HOOK_CALLS).
 */
async function physicsOf(gravityY = 0, Ball = MidStepBall) {
  const { scene, logic } = await buildSaveWorld([{ class: Ball, pool: N, live: 0 }], WORLD);
  const n = scene.totalEntityCount;
  const worker = loadPhysicsWorker();
  const hooks = new Map();
  // Every Box2D function the bridge wraps, with the hook set on it run before its first call.
  const Module = worker.context.Module;
  const cwrap = Module.cwrap;
  Module.cwrap = (name, ...types) => {
    const f = cwrap(name, ...types);
    return (...args) => {
      const hook = hooks.get(name);
      if (hook) {
        hooks.delete(name);
        hook();
      }
      return f(...args);
    };
  };
  const malloc = worker.fn('malloc');
  const at = {};
  for (const C of [Transform, RigidBody, Collider]) {
    const bytes = C.getBufferSize(n);
    at[C.name] = malloc(bytes);
    new Uint8Array(worker.memory.buffer, at[C.name], bytes).set(new Uint8Array(C.sharedBuffer, C.sharedBufferByte, bytes));
  }
  const { bodyDirtyFlags, bodyDirtyWords, bodyGeneration, bodyGenEpoch } = scene.buffers;
  worker.send(physicsInit(n, {
    at,
    buffer: worker.memory.buffer,
    physics: { gravity: { x: 0, y: gravityY }, sleeping: false },
    buffers: { bodyDirtyFlags, bodyDirtyWords, bodyGeneration, bodyGenEpoch },
  }));
  const ready = worker.posted.find((m) => m.msg === 'box2dReady');
  assert.ok(ready, `the physics worker booted: ${JSON.stringify(worker.posted.filter((m) => m.msg === 'error'))}`);
  logic.reportReady = () => {}; // this world has no page to load
  logic.bodyGeneration = new Int32Array(bodyGeneration); // which body a contact is of (a scene's init binds it)
  logic._clearContactState(); // one worker a process: the pairs of the world before
  logic.handleCustomMessage(ready);
  const cmdI32 = new Int32Array(ready.commandSab);
  const capacity = worker.fn('get_body_capacity')();
  let poseOut = 0;
  let callsAt = 0;
  let stepId = 0;
  /** The entities whose body the last step made, or destroyed. */
  const bodies = (name) => worker.wasmCalls.slice(callsAt).filter((c) => c[0] === name).map((c) => c.at(-1));

  return {
    dirtyFlags: new Int32Array(bodyDirtyFlags),
    /** One step, with what logic does meanwhile; returns the commands it drained. */
    step({ walk = null, drain = null, world = null } = {}) {
      for (const [point, hook] of Object.entries({ walk, drain, world })) if (hook) hooks.set(HOOK_CALLS[point], hook);
      callsAt = worker.wasmCalls.length;
      const read = Atomics.load(cmdI32, RING_READ);
      worker.send({ msg: 'step', deltaTime: 1000 / 60, id: ++stepId });
      assert.deepEqual(worker.posted.filter((m) => m.msg === 'error'), [], 'the step ran through');
      assert.deepEqual([...hooks.keys()], [], "logic's writes ran");
      return (Atomics.load(cmdI32, RING_READ) - read) | 0;
    },
    made: () => bodies('create_body_circle'),
    /** Entity i's x in the pose physics publishes (publish_pose: what pre-render draws a body at). */
    publishedX(i) {
      if (poseOut === 0) poseOut = malloc(capacity * 16);
      worker.fn('publish_pose')(poseOut, 0);
      return new Float32Array(worker.memory.buffer, poseOut, capacity)[i];
    },
    destroyed: () => bodies('destroy_body'),
    /** Commands claimed that no drain has taken yet. */
    queued: () => (commandRingWritePosition(cmdI32) - Atomics.load(cmdI32, RING_READ)) | 0,
    /** Logic's frame tells the contacts and the hits of the steps since the last one: what a MidStepToucher heard, sorted. */
    told() {
      MidStepToucher.told.length = 0;
      logic.processCollisionCallbacks();
      return MidStepToucher.told.map((t) => t.join(' ')).sort();
    },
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
  const physics = await physicsOf();
  try {
    const i = spawnBall(50, 0);
    ballAt(i).setVelocity(60, 0);
    physics.step();
    const [x1] = wholeState(i);
    assert.ok(near(x1, 51), `it moves: ${x1}`);

    // The next step reads logic's writes (none yet); then logic's frame, while Box2D steps.
    const drained = physics.step({
      world: () => {
        ballAt(i).setPosition(500, 300);
        ballAt(i).setVelocity(0, -120);
        assert.deepEqual([Transform.x[i], Transform.y[i], RigidBody.vx[i], RigidBody.vy[i]], [500, 300, 0, -120]);
      },
    });
    assert.equal(drained, 0);
    const [x2, y2, vx2, vy2] = wholeState(i);
    assert.ok(near(x2, x1 + 1) && y2 === 0 && vx2 === 60 && vy2 === 0,
      `the step moved the body as it was at its start, and wrote it over the columns whole: ${[x2, y2, vx2, vy2]}`);
    assert.equal(physics.queued(), 2, 'the teleport and the velocity wait in the ring');

    assert.equal(physics.step(), 2, 'the next step takes both');
    const [x3, y3, vx3, vy3] = wholeState(i);
    assert.ok(near(x3, 500) && near(y3, 298) && vx3 === 0 && vy3 === -120, `from the new pose and velocity: ${[x3, y3, vx3, vy3]}`);
  } finally {
    bindCommandRing(null);
  }
});

test('commands logic claims while physics drains the ring are not lost: a run not yet written holds the drain, and it and those after it go to the next step', async () => {
  const physics = await physicsOf();
  try {
    const i = spawnBall(50, 0);
    const j = spawnBall(100, 0);
    ballAt(j).setVelocity(-30, 0);
    physics.step();
    assert.ok(near(wholeState(j)[0], 99.5));

    ballAt(i).setVelocity(30, 0);
    const drained = physics.step({
      // Logic, as physics takes that command: LiquidFun.createParticle claims its two slots and has not written them
      // yet; a teleport claims the slot after them and writes it.
      drain: () => {
        assert.ok(claimCommandRun(2));
        ballAt(j).setPosition(400, 0);
      },
    });
    assert.equal(drained, 1, 'the drain stops at the first slot not written yet');
    assert.equal(physics.queued(), 3, 'the run and the teleport wait in the ring');
    assert.equal(RigidBody.vx[i], 30, 'the command drained before them went to this step');
    const [xj, yj] = wholeState(j);
    assert.ok(near(xj, 99) && yj === 0, `the step moved j from where it was at its start: ${xj}, ${yj}`);

    // Logic writes its run.
    assert.ok(enqueueSetLiquidFunPayload(0, 0, 0, 0, 0));
    assert.ok(enqueueCreateParticle(0, 0, 0, 0, 0));
    assert.equal(physics.step(), 3, 'the next step takes the run and the teleport');
    assert.ok(near(wholeState(j)[0], 399.5), `teleported: ${Transform.x[j]}`);
  } finally {
    bindCommandRing(null);
  }
});

test('a ball logic spawns while physics walks the body marks, or while the world steps, gets its body at the next step; so does a despawn', async () => {
  const physics = await physicsOf();
  try {
    const a = spawnBall(50, 0);
    ballAt(a).setVelocity(60, 0);
    let b = -1;
    // Logic spawns b as the walk makes a's body.
    physics.step({ walk: () => { b = spawnBall(200, 100); } });
    assert.deepEqual(physics.made(), [a], 'b was marked after the walk took the marks: no body this step');
    assert.notEqual(Atomics.load(physics.dirtyFlags, b) & BODY_DIRTY.LIFECYCLE, 0, "b's mark waits for the next walk");
    assert.deepEqual([Transform.x[b], Transform.y[b]], [200, 100], 'Box2D writes over bodies only: b stays where it spawned');
    const [xa] = wholeState(a);

    // Logic's frame, while the world steps: c spawns, a despawns.
    let c = -1;
    physics.step({
      world: () => {
        c = spawnBall(300, -50);
        MidStepBall.despawn(a);
      },
    });
    assert.deepEqual(physics.made(), [b], 'the next step makes b');
    assert.ok(near(wholeState(a)[0], xa + 1), "the step moved a's body, which it had at its start");
    assert.deepEqual([Transform.x[c], Transform.y[c]], [300, -50], 'c stays where it spawned');

    physics.step();
    assert.deepEqual(physics.destroyed(), [a], "the next step destroys a's body");
    assert.deepEqual(physics.made(), [c], "and makes c's");
    const [xb, yb] = wholeState(b);
    const [xc, yc] = wholeState(c);
    assert.deepEqual([xb, yb, xc, yc], [200, 100, 300, -50]);
  } finally {
    bindCommandRing(null);
  }
});

test('set x, then the step writes its pose over the columns, then set y: the body goes to both; the old command, which read x back, lost it', async () => {
  const physics = await physicsOf();
  try {
    const i = spawnBall(50, 0);
    const old = spawnBall(150, 0);
    // Moving, 1 px a step: the step's export writes only a body that moved (N-712), and these move.
    ballAt(i).setVelocity(60, 0);
    ballAt(old).setVelocity(60, 0);
    physics.step();

    const drained = physics.step({
      // Logic's frame: set x. `old` gets the command set x sent before R-2869: the whole pose, read back from the columns.
      world: () => {
        ballAt(i).x = 80;
        Transform.x[old] = 180;
        enqueuePoseOf(old);
      },
    });
    assert.equal(drained, 0);
    // Physics's step ended: its export wrote each body's pose over the columns logic wrote.
    assert.ok(near(Transform.x[i], 52) && near(Transform.x[old], 152), 'the export landed between the two setters');
    // Then set y.
    ballAt(i).y = 40;
    Transform.y[old] = 40;
    enqueuePoseOf(old);

    physics.step();
    const [ix, iy] = wholeState(i);
    const [ox, oy] = wholeState(old);
    assert.ok(near(ix, 81) && near(iy, 40), `set x and set y both reach the body: ${ix}, ${iy}`);
    assert.ok(near(ox, 153) && near(oy, 40), `the old second command carried the export's x: set x was lost: ${ox}, ${oy}`);
  } finally {
    bindCommandRing(null);
  }
});

test("a body at rest that logic moves while the world steps keeps logic's write in its columns, and its teleport is drawn where the body is (N-712)", async () => {
  const physics = await physicsOf();
  try {
    const i = spawnBall(50, 0);
    physics.step();
    for (let k = 1; k <= 5; k++) {
      // Logic's frame, while Box2D steps (this step drained the frame before's commands): the next place, every frame
      // (the APC demo's hull, moved by this.x).
      physics.step({
        world: () => {
          ballAt(i).x = 50 + 4 * k;
          ballAt(i).rotation = 0.1 * k;
        },
      });
      // The step's export compares the body with the pose it last exported, not with the columns: it leaves logic's
      // write, whose command the next step applies, and the pose it publishes is the body's.
      assert.equal(Transform.x[i], 50 + 4 * k, `frame ${k}: logic's x stays`);
      assert.ok(near(angleOf(i), 0.1 * k), `frame ${k}: and its rotation: ${angleOf(i)}`);
      assert.equal(physics.publishedX(i), 50 + 4 * (k - 1), `frame ${k}: published at the body's x, a command behind`);
    }
    physics.step();
    assert.equal(physics.publishedX(i), 70, 'the last command applied');
    assert.ok(near(angleOf(i), 0.5), `and the last rotation: ${angleOf(i)}`);
  } finally {
    bindCommandRing(null);
  }
});

test('setPosition with the export landing right after it: the body goes there and keeps the rotation it has, not the one the setter saw', async () => {
  const physics = await physicsOf();
  try {
    const i = spawnBall(50, 0);
    ballAt(i).angularVelocity = 3;
    physics.step();
    const seen = angleOf(i);
    assert.ok(near(seen, 0.05), `it turns: ${seen}`);

    physics.step({ world: () => ballAt(i).setPosition(300, 200) });
    const turned = angleOf(i);
    assert.ok(Transform.x[i] === 50 && Transform.y[i] === 0, "the export wrote the body's pose over the setter's");
    assert.ok(near(turned, seen + 0.05), `and its newer rotation: ${turned}`);

    physics.step();
    const [x, y] = wholeState(i);
    assert.ok(near(x, 300) && near(y, 200), `teleported: ${x}, ${y}`);
    // The rotation the body had when the command was applied, a step on; the setter's (seen) would read about 0.1.
    assert.ok(near(angleOf(i), turned + 0.05), `rotation kept: ${angleOf(i)}`);
  } finally {
    bindCommandRing(null);
  }
});

test("the commands physics applies write no pose over logic's columns: logic's next value, written before the drain, stays (N-712)", async () => {
  const physics = await physicsOf();
  try {
    const i = spawnBall(50, 0);
    physics.step();
    // Logic's frame: set x, its command sent. Then its next frame's set x writes the column, and physics drains the
    // first command before that setter reads the column back for its own (an echo of 54 there sent 54 twice, and the
    // body stood still a frame, then jumped two).
    ballAt(i).x = 54;
    Transform.x[i] = 58;
    let drainedX = NaN;
    physics.step({ world: () => (drainedX = Transform.x[i]) });
    assert.equal(drainedX, 58, "the teleport's drain left logic's column alone");
    assert.equal(Transform.x[i], 58, 'so did the step, the body at rest');
    assert.equal(physics.publishedX(i), 54, 'the body is drawn where Box2D has it');
    // A velocity command and a rotation command leave the position alone too.
    ballAt(i).vx = 1;
    ballAt(i).rotation = 0.5;
    Transform.x[i] = 62;
    let published = NaN;
    physics.step({
      world: () => {
        drainedX = Transform.x[i];
        published = physics.publishedX(i);
      },
    });
    assert.equal(drainedX, 62, 'nor did a velocity or a rotation command write it');
    assert.equal(published, 54);
  } finally {
    bindCommandRing(null);
  }
});

test('set rotation then set x in one frame keeps the rotation, also when the export lands between them', async () => {
  const physics = await physicsOf();
  try {
    const p = spawnBall(50, 0);
    const q = spawnBall(150, 0);
    physics.step();

    // Logic's frame: p turns and moves before the export; q turns before it and moves after it.
    physics.step({
      world: () => {
        ballAt(p).rotation = 1;
        ballAt(p).x = 120;
        ballAt(q).rotation = 1;
      },
    });
    // N-712: the export writes a body only when Box2D moved it, so neither at rest is written back over logic.
    assert.ok(near(angleOf(q), 1) && Transform.x[p] === 120, "the export left logic's writes in the columns");
    ballAt(q).x = 220;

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
  const physics = await physicsOf(G);
  try {
    const i = spawnBall(50, 0);
    physics.step();
    const steps = 10;
    for (let k = 1; k <= steps; k++) {
      // Logic's frame, while Box2D steps: a new vx each frame (a game steering), vy left alone.
      physics.step({ world: () => { ballAt(i).vx = k; } });
    }
    physics.step();
    const vy = RigidBody.vy[i];
    assert.ok(Math.abs(vy - (steps + 2) * DV) < 1e-2, `vy holds every step's gravity: ${vy}, want ${(steps + 2) * DV}`);
    assert.equal(RigidBody.vx[i], steps, 'and the last vx');
  } finally {
    bindCommandRing(null);
  }
});

test('set vx, then the step writes its velocity over the columns, then set vy: the body gets both', async () => {
  const physics = await physicsOf();
  try {
    const i = spawnBall(50, 0);
    ballAt(i).setVelocity(60, 0);
    physics.step();

    physics.step({ world: () => { ballAt(i).vx = -30; } });
    assert.equal(RigidBody.vx[i], 60, 'the export landed between the two setters');
    ballAt(i).vy = 45;

    physics.step();
    assert.deepEqual(wholeState(i).slice(2), [-30, 45], 'set vx and set vy both reach the body');
  } finally {
    bindCommandRing(null);
  }
});

test('addVelocity and scaleVelocity while the world steps under gravity: the change goes to the body\'s velocity as physics takes it', async () => {
  const physics = await physicsOf(G);
  try {
    const a = spawnBall(50, 0);
    const b = spawnBall(150, 0);
    ballAt(a).setVelocity(0, 0);
    ballAt(b).setVelocity(0, 100);
    physics.step();
    assert.ok(Math.abs(RigidBody.vy[a] - DV) < 1e-3 && Math.abs(RigidBody.vy[b] - (100 + DV)) < 1e-3);

    // Logic's frame, while Box2D steps: a kick up on a, b slowed to half.
    physics.step({
      world: () => {
        ballAt(a).addVelocity(0, -50);
        ballAt(b).scaleVelocity(0.5);
      },
    });
    // The step ended on the old motion: a at 2 DV, b at 100 + 2 DV. The next step takes the change, then steps.
    physics.step();
    assert.ok(Math.abs(RigidBody.vy[a] - (2 * DV - 50 + DV)) < 1e-2, `a: the kick on the body's velocity: ${RigidBody.vy[a]}`);
    assert.ok(Math.abs(RigidBody.vy[b] - ((100 + 2 * DV) * 0.5 + DV)) < 1e-2, `b: halved from the body's velocity: ${RigidBody.vy[b]}`);
  } finally {
    bindCommandRing(null);
  }
});

// The step that finds two bodies touching tells it when it ends, and by then logic may have despawned one of the two and
// spawned another entity in its slot, or had its body made again (setIsTrigger): physics tells a begin or a hit only of the
// bodies its entities still have.
for (const [what, act, heard] of [
  ['nothing', () => {}, { atOnce: ['enter 2 3', 'enter 3 2', 'hit 2 3', 'hit 3 2'], after: [] }],
  ['one despawns', (a) => MidStepToucher.despawn(a), { atOnce: [], after: [] }],
  ['one despawns and the next entity spawns in its slot, far away', (a) => {
    MidStepToucher.despawn(a);
    assert.equal(GameObject._spawnAt(MidStepToucher, { x: 900, y: 900 }, -1, false), a, 'the slot just freed');
  }, { atOnce: [], after: [] }],
  ['one becomes a trigger', (a) => Collider.setIsTrigger(a, true), { atOnce: [], after: ['enter 2 3', 'enter 3 2'] }],
]) {
  test(`two bodies begin to touch in a step, and meanwhile: ${what}`, async () => {
    /** A ball that flies at another at rest; `act` runs in the step where they meet. Returns that step's news, and the next three's. */
    const meet = async (act, inStep) => {
      const physics = await physicsOf(0, MidStepToucher);
      try {
        const [rest, flying] = [50, 0].map((x) => GameObject._spawnAt(MidStepToucher, { x, y: 0 }, -1, false));
        assert.deepEqual([flying, rest], [2, 3], 'a pool hands out its slots from the last down');
        RigidBody.setVelocity(flying, 600, 0);
        for (let s = 1; ; s++) {
          assert.ok(s < 20, 'they meet');
          physics.step(s === inStep ? { world: () => act(flying) } : {});
          const atOnce = physics.told();
          if (inStep ? s < inStep : atOnce.length === 0) continue;
          const after = [];
          for (let k = 0; k < 3; k++) {
            physics.step();
            after.push(...physics.told());
          }
          return { step: s, atOnce, after };
        }
      } finally {
        bindCommandRing(null);
      }
    };
    const { step } = await meet(() => {});
    const { atOnce, after } = await meet(act, step);
    assert.deepEqual({ atOnce, after }, heard);
  });
}
