import test from 'node:test';
import assert from 'node:assert/strict';
import { bootPhysicsHost } from '../helpers/physicsHostVm.mjs';
import { bootLiquidFunWorker, bootPhysicsBodies } from '../helpers/physicsWorkerBodies.mjs';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { LiquidFun } from '../../src/core/liquidFun.js';
import { ShapeType } from '../../src/box2d/box2dConstants.js';
import { BOX2D_CONTACT_KIND, drainContactRing } from '../../src/box2d/box2dContactRing.js';
import { drainContactHitRing } from '../../src/box2d/box2dContactHitRing.js';
import { bindMovedBodies, getMovedBodiesViews } from '../../src/box2d/box2dMovedBodies.js';

// B7. The physics host scaled a frame's dt by Time.scale and then capped it at 1/30 s, so Time.scale above 2 at 60 Hz
// ran at 2 and fixedFps under 30 ran slow. A long frame is now several ordinary steps: physics seconds follow game
// seconds up to 4 steps a frame, and each step is the one Box2D and LiquidFun are tuned for (no larger dt, no fewer
// collision checks). The host's split runs whole with its bridge stood in for (physicsHostVm.mjs: a fake clock, each
// frame's steps recorded); the bridge's steps run on the shipped WASM (physicsWorkerBodies.mjs), a manual step of
// 50 or 75 ms being two or three steps of 25 ms.

/**
 * The steps the host hands its bridge, a frame each: start's own frame (1/60 s), then one frame per entry of `gaps`,
 * that many ms after the last one started (a frame's step takes `stepMs` of it).
 */
function hostFrames({ physics = {}, clockScale, stepMs = 0 }, gaps) {
  const host = bootPhysicsHost({ physics, clockScale, stepMs });
  host.send('start');
  for (const ms of gaps) {
    host.clock.advance(ms - stepMs);
    if (physics.fixedFps) host.timers.fire();
    else host.frames.vsync();
  }
  return host.steps.map(({ dt, steps }) => ({ dt, steps }));
}

const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

test('Time.scale 3 at 60 Hz and fixedFps 20 keep physics seconds equal to game seconds', () => {
  for (const frame of hostFrames({ clockScale: 3 }, [1000 / 60, 1000 / 60])) {
    assert.equal(frame.steps, 2);
    assert.ok(near(frame.dt * frame.steps, 3 / 60) && frame.dt <= 1 / 30, `${frame.steps} steps of ${frame.dt} s`);
  }
  for (const frame of hostFrames({ physics: { fixedFps: 20 } }, [50, 50])) {
    assert.equal(frame.steps, 2);
    assert.ok(near(frame.dt, 1 / 40), `${frame.dt} s`);
  }
  // The manual step (a lockstep scene's stepFrame) is split the same way.
  const host = bootPhysicsHost({ clockScale: 3 });
  host.send('step', { deltaTime: 1000 / 60, id: 1 });
  assert.equal(host.steps[0].steps, 2);
  assert.ok(near(host.steps[0].dt, 1 / 40));
});

test('an ordinary frame is one step of its own dt; a long hitch is cut at 4 stable steps', () => {
  const [, ordinary, stable] = hostFrames({}, [1000 / 60, 1000 / 30]);
  assert.equal(ordinary.steps, 1);
  assert.ok(near(ordinary.dt, 1 / 60), `${ordinary.dt} s`);
  assert.equal(stable.steps, 1, 'exactly the stable step is one step');
  assert.ok(near(stable.dt, 1 / 30), `${stable.dt} s`);
  // At Time.scale 4 a 500 ms hitch is 1/20 s (the host's cap) of 4: 0.2 s, cut at 4 steps of 1/30.
  const [, hitch] = hostFrames({ clockScale: 4 }, [500]);
  assert.deepEqual(hitch, { dt: 1 / 30, steps: 4 });
});

// N-264. On a 2-core laptop a Predator step cost 20 to 60 ms: a long frame took two steps, the next frame came as long,
// and physics fell to 16 to 388 frames in 10 s. A step that costs more than half the stable dt takes no catch-up steps.
test('a frame catches up only while one step costs under half the stable dt', () => {
  const [, cheap] = hostFrames({ stepMs: 9 }, [50]);
  assert.equal(cheap.steps, 2, 'a 9 ms step still catches a 50 ms frame up');
  assert.ok(near(cheap.dt, 1 / 40));
  const [, dear, short] = hostFrames({ stepMs: 25 }, [50, 25]);
  assert.equal(dear.steps, 1, 'a 25 ms step takes one step');
  assert.equal(dear.dt, 1 / 30, 'the one step stays the stable one: the frame loses the rest');
  assert.equal(short.steps, 1, 'a frame under the stable dt is one step of its own dt, as always');
  assert.ok(near(short.dt, 0.025));
  // No step measured yet (start's frame at Time.scale 3), lockstep (fixedFps) and the manual step: as before.
  assert.equal(hostFrames({ clockScale: 3, stepMs: 40 }, [])[0].steps, 2);
  for (const frame of hostFrames({ physics: { fixedFps: 20 }, stepMs: 40 }, [50, 50])) assert.equal(frame.steps, 2);
  const host = bootPhysicsHost({ stepMs: 40 });
  host.send('step', { deltaTime: 50, id: 1 });
  host.send('step', { deltaTime: 50, id: 2 });
  assert.deepEqual(host.steps.map((s) => s.steps), [2, 2]);
});

const ALL = 0xffffffff;

/** A 20 px circle at (x, y), dynamic or static, moving at (vx, 0); its contacts give hit events. */
const ball = (x, y, { type = 'dynamic', vx = 0 } = {}) => (e) => {
  RigidBody.active[e] = 1;
  RigidBody.static[e] = type === 'static' ? 1 : 0;
  RigidBody.mass[e] = 1;
  RigidBody.vx[e] = vx;
  Collider.active[e] = 1;
  Collider.shapeType[e] = ShapeType.Circle;
  Collider.radius[e] = 10;
  Collider.collisionMask[e] = ALL;
  Collider.enableHitEvents[e] = 1;
  Transform.x[e] = x;
  Transform.y[e] = y;
};

/** The physics worker on the shipped WASM with n entities and no gravity. */
const worldOf = (n) => bootPhysicsBodies(n, { physics: { gravity: { x: 0, y: 0 }, subStepCount: 4 } });

test('a long frame is that many ordinary Box2D steps, and each one gets the forces again', () => {
  const w = worldOf(4);
  try {
    w.spawn(1, ball(500, 500));
    RigidBody.ax[1] = 600;
    w.step();
    assert.ok(near(RigidBody.vx[1], 10, 1e-3), `600 px/s² for 1/60 s: ${RigidBody.vx[1]}`);
    const from = w.wasmCalls.length;
    w.step(75);
    const steps = w.wasmCalls.slice(from).filter((c) => c[0] === 'step_world');
    assert.equal(steps.length, 3, 'three steps');
    for (const [, , dt, subSteps] of steps) assert.ok(near(dt, 0.025) && subSteps === 4, `a step of ${dt} s, ${subSteps} sub-steps`);
    assert.ok(near(RigidBody.vx[1], 10 + 600 * 0.075, 1e-3), `the acceleration over the whole frame: ${RigidBody.vx[1]}`);
  } finally {
    w.release();
  }
});

test("contacts and hits that begin in an earlier step of the frame are given out; a one-step frame gives its own once", () => {
  const w = worldOf(8);
  try {
    const ring = new Int32Array(w.ready.contactSab);
    const hitI32 = new Int32Array(w.ready.hitSab);
    const hitF32 = new Float32Array(w.ready.hitSab);
    let cursor = 0;
    let hitCursor = 0;
    // What a logic worker reads of the frame: the pairs that began touching, and the pairs that hit.
    const drain = () => {
      const begun = [];
      cursor = drainContactRing(ring, cursor, (kind, a, b) => {
        if (kind === BOX2D_CONTACT_KIND.CONTACT_BEGIN) begun.push([Math.min(a, b), Math.max(a, b)]);
      }).nextCursor;
      const hit = [];
      hitCursor = drainContactHitRing(hitI32, hitF32, hitCursor, (a, b) => hit.push([Math.min(a, b), Math.max(a, b)])).nextCursor;
      return { begun, hit };
    };
    // A ball 1 px into a static one, at 600 px/s toward it: it hits it in the first 25 ms step of the frame and rests
    // on it through the other two.
    w.spawn(0, ball(1000, 1000, { type: 'static' }));
    w.spawn(1, ball(1019, 1000, { vx: -600 }));
    w.step(75);
    assert.deepEqual(drain(), { begun: [[0, 1]], hit: [[0, 1]] }, 'the first step\'s events, given out once');
    // Another pair, in a frame of one step.
    w.spawn(2, ball(2000, 1000, { type: 'static' }));
    w.spawn(3, ball(2019, 1000, { vx: -600 }));
    w.step();
    assert.deepEqual(drain(), { begun: [[2, 3]], hit: [[2, 3]] });
  } finally {
    w.release();
  }
});

test('LiquidFun radial gravity (N-17) pulls before every step of the frame, the first included', () => {
  // Three lone particles (far apart: nothing else moves them), two on the axes through the centre and one on it.
  const w = bootLiquidFunWorker();
  try {
    LiquidFun.createParticle({ x: 1100, y: 1000 });
    LiquidFun.createParticle({ x: 1000, y: 1100 });
    LiquidFun.createParticle({ x: 1000, y: 1000 });
    w.step();
    LiquidFun.setRadialGravity(1000, 1000, 600);
    w.step(50); // two steps of 25 ms: 600 px/s² for 50 ms, 30 px/s toward (1000, 1000)
    const views = LiquidFun.getViews();
    assert.equal(views.count[0], 3);
    const want = [[-30, 0], [0, -30], [0, 0]];
    for (let i = 0; i < 3; i++) {
      assert.ok(near(views.vx[i], want[i][0], 1e-3) && near(views.vy[i], want[i][1], 1e-3),
        `particle at (${views.x[i]}, ${views.y[i]}): velocity (${views.vx[i]}, ${views.vy[i]})`);
    }
  } finally {
    w.release();
  }
});

test('a body that moved in any step of the frame is published once, with its latest asleep flag', () => {
  // A ball at rest (it falls asleep after Box2D's half second) and one moving on, in a world with sleeping on.
  const sleepyWorld = () => {
    const w = worldOf(4);
    bindMovedBodies(w.ready.movedSab);
    w.spawn(1, ball(500, 500));
    w.spawn(2, ball(900, 500, { vx: 60 }));
    return w;
  };
  /** The moved list as the spatial worker reads it: [entity, fell asleep] in its order. */
  const moved = () => {
    const v = getMovedBodiesViews();
    return Array.from(v.movedList.subarray(0, v.count), (e, k) => [e, v.fellAsleep[k]]);
  };
  let w = sleepyWorld();
  let asleepAt = 0;
  try {
    // The step it falls asleep at, a 25 ms step a frame.
    for (let s = 1; s <= 100 && asleepAt === 0; s++) {
      w.step(25);
      if (moved().some(([e, asleep]) => e === 1 && asleep === 1)) asleepAt = s;
    }
  } finally {
    bindMovedBodies(null);
    w.release();
  }
  assert.ok(asleepAt > 2, `it falls asleep at step ${asleepAt}`);
  // The same world again, then a frame of three steps around that one: it falls asleep in the middle step, and is
  // asleep (Box2D reports no move) in the last.
  w = sleepyWorld();
  try {
    for (let s = 1; s < asleepAt - 1; s++) w.step(25);
    assert.ok(!moved().some(([e, asleep]) => e === 1 && asleep === 1), 'still awake');
    w.step(75);
    assert.deepEqual(moved().sort((a, b) => a[0] - b[0]), [[1, 1], [2, 0]]);
  } finally {
    bindMovedBodies(null);
    w.release();
  }
});
