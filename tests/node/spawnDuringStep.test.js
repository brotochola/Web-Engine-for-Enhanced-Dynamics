// A spawn into the slot of an entity that just died, while a physics step runs: Box2D still has the dead one's body
// and ends the step by writing its pose and velocity, over the columns the spawn wrote and the new body is made from.
// The new enemy came to life where the last one died, with its velocity. N-744: Box2D writes a slot's columns only
// while the slot has the life its body was made for (state_export.h). Here: the real spawn and despawn beside the
// physics worker as shipped (physicsBesideLogic.mjs).
//
// And a spawn between the two reads a step begins with, the bodies to make and then the commands: the impulse its
// onSpawned gave was read with no body to take it, and the rocket hung where it spawned. So was one read before its
// spawn ended, on another thread.
import test from 'node:test';
import assert from 'node:assert/strict';
import { physicsBesideLogic } from '../helpers/physicsBesideLogic.mjs';
import { GameObject } from '../../src/core/gameObject.js';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { BODY_DIRTY, advanceBodyGeneration, markBodyDirty } from '../../src/box2d/box2dBodySync.js';
import { bindCommandRing, enqueueFrameMark } from '../../src/box2d/box2dCommandRing.js';
import { poseTimeOf } from '../../src/util/poseSlots.js';

class Platform extends GameObject {
  static components = [RigidBody, Collider];
  onSpawned() {
    this.collider.radius = 1;
    this.rigidBody.kinematic = true;
    this.moveKinematicTo(this.x + 30, this.y);
  }
}

class Enemy extends GameObject {
  static components = [RigidBody, Collider];
  /** What the spawn's onSpawned does besides (config.born). */
  onSpawned({ born }) {
    this.collider.radius = 1;
    born?.(this);
  }
}
const throwIt = (enemy) => {
  enemy.y -= 50;
  RigidBody.applyImpulse(enemy.index, 100, 0);
};

const spawnEnemy = (x, y, config = {}) => GameObject._spawnAt(Enemy, { ...config, x, y }, -1, false);
const enemyAt = (i) => GameObject._instanceOf(Enemy, i);
const stateOf = (i) => [
  Transform.x[i], Transform.y[i], Transform.rotation[i], RigidBody.vx[i], RigidBody.vy[i], RigidBody.angularVelocity[i],
];
const angleOf = (i) => Math.atan2(Transform.rotS[i], Transform.rotC[i]);

/** `it` with a world of EntityClass beside physics. */
const physicsTest = (name, EntityClass, it) => test(name, async () => {
  const physics = await physicsBesideLogic(EntityClass);
  try {
    await it(physics);
  } finally {
    bindCommandRing(null);
  }
});

physicsTest('an enemy spawned while the step moves the last one of its slot lives where it spawned', Enemy, (physics) => {
  const i = spawnEnemy(50, 0);
  const enemy = enemyAt(i);
  enemy.setVelocity(60, 0);
  enemy.angularVelocity = 3;
  physics.step();
  assert.ok(Transform.x[i] > 50.9 && RigidBody.vx[i] === 60, 'the first one moves');

  // Physics is in its next step; logic's frame kills that enemy and spawns the next one. Then the step ends.
  physics.step({
    world: () => {
      Enemy.despawn(i);
      assert.equal(spawnEnemy(1000, 700), i, 'the same slot');
    },
  });
  assert.deepEqual(stateOf(i), [1000, 700, 0, 0, 0, 0], "the step wrote nothing of the last one's");
  physics.step();
  assert.deepEqual(stateOf(i), [1000, 700, 0, 0, 0, 0], 'at its place, at rest');

  // And one that onSpawned places and throws.
  enemy.setVelocity(-60, 0);
  physics.step({
    world: () => {
      Enemy.despawn(i);
      assert.equal(spawnEnemy(1000, 700, { born: throwIt }), i);
    },
  });
  physics.step();
  const [x, y, , vx] = stateOf(i);
  assert.ok(vx > 0, `thrown right: ${vx}`);
  assert.ok(x > 1000 && x < 1000 + vx / 30, `a step from where it spawned: ${x}`);
  assert.equal(y, 650);
});

// N-701: a step takes the marks on the bodies as it starts, those of the logic frame running beside it too, but the
// commands of that frame wait for the next one.
physicsTest('its body is made where it spawned by a step that does not take its frame\'s commands yet', Enemy, (physics) => {
  const atMs = (ms) => poseTimeOf(1_000_000 + ms);
  const i = spawnEnemy(9, 0);
  enemyAt(i).setVelocity(-30, 0);
  physics.step({ limit: atMs(8) });
  // Logic's frame, marked at 20 ms, while the world steps.
  physics.step({
    limit: atMs(8),
    world: () => {
      enqueueFrameMark(atMs(20));
      Enemy.despawn(i);
      assert.equal(spawnEnemy(600, 500), i);
      enemyAt(i).setVelocity(0, 60);
    },
  });

  physics.step({ limit: atMs(20) });
  assert.deepEqual([physics.destroyed(), physics.made()], [[i], [i]], 'the marks are taken');
  assert.equal(physics.queued(), 2, "the frame's mark and the velocity wait");
  assert.deepEqual([physics.drawn().x[i], physics.drawn().y[i]], [600, 500], 'where it was born');

  physics.step({ limit: atMs(36) });
  assert.ok(Math.abs(physics.drawn().y[i] - 501) < 1e-3 && physics.drawn().x[i] === 600, `on its way: ${physics.drawn().y[i]}`);
});

physicsTest('an impulse given in onSpawned reaches a body whose spawn came after the step looked for new bodies', Enemy, (physics) => {
  spawnEnemy(0, 0); // made by the next step, before its commands
  let i = -1;
  physics.step({ walk: () => (i = spawnEnemy(1000, 700, { born: throwIt })) });
  physics.step();
  const [x, y, , vx] = stateOf(i);
  assert.ok(vx > 0, `thrown right: ${vx}`);
  assert.ok(x > 1000);
  assert.equal(y, 650, 'from where onSpawned put it');
});

physicsTest('a platform sent on its way in onSpawned goes, its spawn after the step looked for new bodies', Platform, (physics) => {
  const spawnPlatform = (x, y) => GameObject._spawnAt(Platform, { x, y }, -1, false);
  const first = spawnPlatform(500, 0); // made by the next step, before its commands
  let i = -1;
  physics.step({ walk: () => (i = spawnPlatform(10, 20)) });
  assert.deepEqual([Transform.x[i], Transform.y[i]], [40, 20], 'at its target by the end of the step');
  assert.equal(RigidBody.vx[i], 0, 'and stopped there');
  assert.deepEqual([Transform.x[first], Transform.y[first]], [530, 0], 'as the one spawned before the step');
});

// N-744: a step beside a spawn that has not ended, on another thread: here the step runs from inside onSpawned.
physicsTest('an impulse read before its spawn ended waits for the body, with what was asked after it', Enemy, (physics) => {
  const other = spawnEnemy(0, 0);
  physics.step();
  let drained = -1;
  const i = spawnEnemy(1000, 700, {
    born(enemy) {
      throwIt(enemy);
      enemyAt(other).setVelocity(5, 0);
      drained = physics.step();
    },
  });
  assert.equal(drained, 0, 'the drain stops at the impulse');
  assert.equal(physics.queued(), 2, 'and what came after it waits too: physics takes all in the order it was asked');
  assert.equal(physics.drawn().x[other], 0);

  assert.equal(physics.step(), 2, 'the spawn over, the next step takes both');
  assert.ok(RigidBody.vx[i] > 0 && Transform.x[i] > 1000, `thrown: ${stateOf(i)}`);
  assert.ok(physics.drawn().x[other] > 0);
});

physicsTest('an impulse of a spawn called off holds nothing', Enemy, (physics) => {
  const other = spawnEnemy(0, 0);
  physics.step();
  spawnEnemy(1000, 700, {
    born(enemy) {
      throwIt(enemy);
      Enemy.despawn(enemy.index);
    },
  });
  enemyAt(other).setVelocity(60, 0);
  assert.equal(physics.step(), 2, 'both taken, the impulse left out: its life is over');
  assert.ok(physics.drawn().x[other] > 0.9);
});

physicsTest('what is asked of an enemy after its despawn is left out, and holds nobody back', Enemy, (physics) => {
  // Its tick goes on after its despawn: one whose body the step takes away, and one no step ever saw.
  const dying = spawnEnemy(0, 0);
  const other = spawnEnemy(50, 0);
  physics.step();
  const unseen = spawnEnemy(100, 0);
  for (const i of [dying, unseen]) {
    Enemy.despawn(i);
    enemyAt(i).setVelocity(10, 0);
    RigidBody.applyImpulse(i, 100, 0);
  }
  enemyAt(other).setVelocity(60, 0);
  assert.equal(physics.step(), 5, 'all taken in one step');
  assert.ok(physics.drawn().x[other] > 50.9);
  assert.deepEqual([physics.made(), physics.destroyed()], [[], [dying]]);
});

physicsTest('nor does the next one born in the slot get it', Enemy, (physics) => {
  const i = spawnEnemy(0, 0);
  physics.step();
  Enemy.despawn(i);
  enemyAt(i).setVelocity(300, 0);
  RigidBody.applyImpulse(i, 900, 0);
  assert.equal(spawnEnemy(1000, 700, { vx: 6 }), i, 'the same slot');
  physics.step();
  assert.equal(RigidBody.vx[i], 6);
  assert.ok(Math.abs(physics.drawn().x[i] - 1000.1) < 1e-3);
});

physicsTest('a spawn that never ends holds the ring 8 steps, not for good', Enemy, (physics) => {
  const other = spawnEnemy(0, 0);
  physics.step();
  spawnEnemy(1000, 700, {
    born(enemy) {
      throwIt(enemy);
      enemyAt(other).setVelocity(60, 0);
      for (let k = 1; k <= 8; k++) assert.equal(physics.step(), 0, `step ${k}`);
      assert.equal(physics.step(), 2, 'the ninth lets it go');
    },
  });
  assert.ok(physics.drawn().x[other] > 0.9);
});

physicsTest('a spawn sends physics nothing of its pose or its velocity, over the body of the last one in its slot either', Enemy, (physics) => {
  const spawnSending = (x) => {
    const before = physics.queued();
    const i = spawnEnemy(x, 0, { born: (enemy) => { enemy.y = 4; enemy.setVelocity(6, 0); } });
    assert.equal(physics.queued(), before, 'its body is made from what the spawn left (SST-20)');
    return i;
  };
  const i = spawnSending(50);
  physics.step();
  Enemy.despawn(i);
  physics.step(); // the body is gone
  assert.equal(spawnSending(80), i);
  physics.step();
  Enemy.despawn(i);
  assert.equal(spawnSending(90), i, 'the last body still there');
  physics.step();
  assert.deepEqual([Transform.x[i].toFixed(3), Transform.y[i], RigidBody.vx[i]], ['90.100', 4, 6]);
});

physicsTest('an entity spawned turned keeps its turn: its body is made at it', Enemy, (physics) => {
  const turned = GameObject._spawnAt(Enemy, { x: 50, y: 0, rotation: 0.7 }, -1, false);
  const turnedAfter = spawnEnemy(100, 0);
  enemyAt(turnedAfter).rotation = -2;
  // Turned by its cosine and sine, which give no angle: Transform.rotation says it at once.
  const bySine = spawnEnemy(150, 0, { born: (enemy) => enemy.setRotationCS(Math.cos(1.2), Math.sin(1.2)) });
  assert.ok(Math.abs(Transform.rotation[bySine] - 1.2) < 1e-6, `${Transform.rotation[bySine]}`);
  // Its body made again at every step, as a collider that changes does: it does not creep.
  for (let k = 0; k < 50; k++) {
    physics.step();
    advanceBodyGeneration(turned);
    markBodyDirty(turned, BODY_DIRTY.LIFECYCLE);
  }
  const { rotC, rotS } = physics.drawn();
  for (const [i, angle] of [[turned, 0.7], [turnedAfter, -2], [bySine, 1.2]]) {
    assert.ok(Math.abs(angleOf(i) - angle) < 1e-5, `turned to ${angle}, stands at ${angleOf(i)}`);
    assert.ok(Math.abs(Math.atan2(rotS[i], rotC[i]) - angle) < 1e-5, 'and is drawn there');
  }
});
