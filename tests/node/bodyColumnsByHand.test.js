// What a game writes by hand in the columns Box2D writes: RigidBody's velocities and its sleeping flag. Physics reads
// none of them, since they are its own outputs: a 0 stored in the flag of a sleeping body, which many demos did beside an
// acceleration, used to keep it asleep (physics woke only the bodies whose flag said asleep), so a parked car took up to
// 0.4 s to start. N-748: Box2D keeps who sleeps for itself, and the component's setters (this.rigidBody.vx = v) reach the
// body, as the entity's do. Here: the real entities beside the physics worker as shipped (physicsBesideLogic.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { physicsBesideLogic } from '../helpers/physicsBesideLogic.mjs';
import { GameObject } from '../../src/core/gameObject.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { bindCommandRing } from '../../src/box2d/box2dCommandRing.js';

class Ball extends GameObject {
  static components = [RigidBody, Collider];
  /** What the spawn's onSpawned does besides (config.born). */
  onSpawned({ born }) {
    this.collider.radius = 10;
    born?.(this);
  }
}
const spawnBall = (config = {}) => GameObject.get(GameObject._spawnAt(Ball, { x: 0, y: 0, ...config }, -1, false));
const velocityOf = (ball) => [RigidBody.vx[ball.index], RigidBody.vy[ball.index], RigidBody.angularVelocity[ball.index]]
  .map((v) => Number(v.toFixed(3)) + 0);
const asleep = (ball) => RigidBody.sleeping[ball.index] === 1;

/** `it` with a world whose bodies may sleep. */
const physicsTest = (name, it) => test(name, async () => {
  const physics = await physicsBesideLogic(Ball, { physics: { sleeping: true } });
  try {
    await it(physics);
  } finally {
    bindCommandRing(null);
  }
});
/** Still for longer than Box2D waits to put a body to sleep (0.5 s). */
function letSleep(physics, ...balls) {
  for (let frame = 0; frame < 60; frame++) physics.step();
  for (const ball of balls) assert.ok(asleep(ball), `ball ${ball.index} fell asleep`);
}

physicsTest("a velocity set on the entity's rigidBody reaches its body", (physics) => {
  const ball = spawnBall();
  physics.step();
  ball.rigidBody.vx = 60;
  ball.rigidBody.vy = -30;
  ball.rigidBody.angularVelocity = 3;
  physics.step();
  assert.deepEqual(velocityOf(ball), [60, -30, 3]);
  assert.ok(Math.abs(physics.drawn().x[ball.index] - 1) < 1e-3, 'it moved');
  // A brake: a part of what it has.
  ball.rigidBody.vx *= 0.5;
  physics.step();
  assert.deepEqual(velocityOf(ball), [30, -30, 3]);
});

physicsTest("a velocity set on the entity's rigidBody in onSpawned is the one its body is made with", (physics) => {
  const ball = spawnBall({
    born: (b) => {
      b.rigidBody.vx = 60;
      b.rigidBody.angularVelocity = 3;
    },
  });
  assert.equal(physics.queued(), 0, 'nothing to tell physics besides');
  physics.step();
  assert.deepEqual(velocityOf(ball), [60, 0, 3]);
});

physicsTest('a sleeping body starts with its acceleration, whatever its sleeping flag was set to', (physics) => {
  const [untouched, awakeByHand, still] = [0, 200, 400].map((x) => spawnBall({ x }));
  letSleep(physics, untouched, awakeByHand, still);
  for (let frame = 0; frame < 3; frame++) {
    for (const ball of [untouched, awakeByHand]) RigidBody.ax[ball.index] = 600;
    RigidBody.sleeping[awakeByHand.index] = 0;
    physics.step();
  }
  assert.deepEqual(velocityOf(untouched), [30, 0, 0]);
  assert.deepEqual(velocityOf(awakeByHand), [30, 0, 0]);
  assert.ok(asleep(still));
  // The other way: a 1 in the flag of a body that is awake.
  RigidBody.sleeping[untouched.index] = 1;
  physics.step();
  assert.deepEqual(velocityOf(untouched), [40, 0, 0]);
});

physicsTest('the sleeping of its rigidBody puts a body to sleep and wakes it, with those that touch it', (physics) => {
  // Two that touch: Box2D puts them to sleep together, and wakes them so.
  const [left, right] = [0, 20].map((x) => spawnBall({ x }));
  physics.step();
  assert.ok(!asleep(left) && !asleep(right));
  left.rigidBody.sleeping = 1;
  physics.step();
  assert.ok(asleep(left) && asleep(right));
  // The one that was not told to sleep starts at once too.
  RigidBody.ax[right.index] = 600;
  physics.step();
  assert.deepEqual(velocityOf(right), [10, 0, 0]);
  assert.ok(!asleep(left));
  RigidBody.ax[right.index] = 0;
  right.setVelocity(0, 0);
  letSleep(physics, left, right);
  left.rigidBody.sleeping = 0;
  physics.step();
  assert.ok(!asleep(left) && !asleep(right));
});

physicsTest('a body made in the slot of one that slept is awake', (physics) => {
  const first = spawnBall();
  letSleep(physics, first);
  Ball.despawn(first.index);
  const second = spawnBall();
  assert.equal(second.index, first.index);
  RigidBody.ax[second.index] = 600;
  physics.step();
  assert.deepEqual(velocityOf(second), [10, 0, 0]);
});
