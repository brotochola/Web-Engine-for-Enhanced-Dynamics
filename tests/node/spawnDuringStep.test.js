// A spawn into the slot of an entity that just died, while a physics step runs: Box2D still has the dead one's body
// and ends the step by writing its pose and velocity, over the columns the spawn wrote and the new body is made from.
// The new enemy came to life where the last one died, with its velocity. Here: the real spawn and despawn (a logic
// world, saveWorld.mjs) beside the physics worker whole on the shipped WASM (physicsWorkerBodies.mjs), the components
// in Box2D's memory and logic bound to the worker by its own box2dReady, as in a scene.
//
// And a spawn between the two reads a step begins with, the bodies to make and then the commands: the impulse its
// onSpawned gave was read with no body to take it, and the rocket hung where it spawned.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSaveWorld } from '../helpers/saveWorld.mjs';
import { bootPhysicsBodies } from '../helpers/physicsWorkerBodies.mjs';
import { GameObject } from '../../src/core/gameObject.js';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { BODY_DIRTY, advanceBodyGeneration } from '../../src/box2d/box2dBodySync.js';
import { commandRingWritePosition } from '../../src/box2d/box2dCommandRing.js';

const N = 4;

class Platform extends GameObject {
  static components = [RigidBody, Collider];
  onSpawned() {
    this.collider.radius = 1;
    this.rigidBody.kinematic = true;
    this.moveKinematicTo(this.x + 30, this.y);
  }
}

let throwIt = false;
class Enemy extends GameObject {
  static components = [RigidBody, Collider];
  onSpawned() {
    this.collider.radius = 1;
    if (!throwIt) return;
    this.y -= 50;
    RigidBody.applyImpulse(this.index, 100, 0);
  }
}

/**
 * A logic world of N entities of a class and the physics worker on it, no gravity, sleeping off. `step()` sends the
 * worker a step; `race(at, fn)` runs fn, as logic's frame would run beside the next step, at the moment `at` names:
 * 'stepping', once physics has synced its bodies and its commands and steps the world (which then ends by writing the
 * bodies' poses over the columns); 'making bodies', while physics makes a body of the step's bodies to make, which it
 * read before fn's spawn marked its own (a spawn after the step looked for new bodies, before it reads the commands).
 */
async function sceneWithPhysics(EntityClass) {
  const { scene, logic } = await buildSaveWorld(
    [{ class: EntityClass, pool: N, live: 0 }],
    { config: { logic: { numberOfLogicWorkers: 1 } } },
  );
  const AT = { stepping: 'step_world', 'making bodies': 'create_body_circle' };
  let racing = null;
  const w = bootPhysicsBodies(
    scene.totalEntityCount,
    { physics: { gravity: { x: 0, y: 0 }, sleeping: false } },
    ({ context }) => {
      const cwrap = context.Module.cwrap;
      context.Module.cwrap = (name, ...types) => {
        const call = cwrap(name, ...types);
        if (!Object.values(AT).includes(name)) return call;
        return (...args) => {
          if (racing !== null && racing.call === name) {
            const { fn } = racing;
            racing = null;
            fn();
          }
          return call(...args);
        };
      };
    },
  );
  logic.reportReady = () => {}; // this world has no page to load
  logic.handleCustomMessage(w.ready);
  const ring = new Int32Array(w.ready.commandSab);
  return {
    ...w,
    race(at, fn) {
      racing = { call: AT[at], fn };
    },
    step() {
      w.step();
      if (racing !== null) throw new Error(`nothing raced: physics did not call ${racing.call} in that step`);
    },
    /** The commands fn sent physics. */
    commandsOf(fn) {
      const before = commandRingWritePosition(ring);
      fn();
      return commandRingWritePosition(ring) - before;
    },
  };
}

const spawnEnemy = (x, y) => GameObject._spawnAt(Enemy, { x, y }, -1, false);
const stateOf = (i) => [
  Transform.x[i], Transform.y[i], Transform.rotation[i], RigidBody.vx[i], RigidBody.vy[i], RigidBody.angularVelocity[i],
];

test('an enemy spawned while the step moves the last one of its slot lives where it spawned', async () => {
  const world = await sceneWithPhysics(Enemy);
  try {
    const i = spawnEnemy(50, 0);
    const enemy = GameObject._instanceOf(Enemy, i);
    enemy.setVelocity(60, 0);
    enemy.angularVelocity = 3;
    world.step();
    assert.ok(Transform.x[i] > 50.9 && RigidBody.vx[i] === 60, 'the first one moves');

    // Physics is in its next step; logic's frame kills that enemy and spawns the next one. Then the step ends.
    world.race('stepping', () => {
      Enemy.despawn(i);
      assert.equal(spawnEnemy(1000, 700), i, 'the same slot');
    });
    world.step();
    world.step();
    assert.deepEqual(stateOf(i), [1000, 700, 0, 0, 0, 0], 'at its place, at rest');

    // And one that onSpawned places and throws.
    throwIt = true;
    enemy.setVelocity(-60, 0);
    world.race('stepping', () => {
      Enemy.despawn(i);
      assert.equal(spawnEnemy(1000, 700), i);
    });
    world.step();
    world.step();
    const [x, y, , vx] = stateOf(i);
    assert.ok(vx > 0, `thrown right: ${vx}`);
    assert.ok(x > 1000 && x < 1000 + vx / 30, `a step from where it spawned: ${x}`);
    assert.equal(y, 650);
  } finally {
    throwIt = false;
    world.release();
  }
});

test('an impulse given in onSpawned reaches a body whose spawn came after the step looked for new bodies', async () => {
  const world = await sceneWithPhysics(Enemy);
  try {
    spawnEnemy(0, 0); // made by the next step, before its commands
    let i = -1;
    world.race('making bodies', () => {
      throwIt = true;
      i = spawnEnemy(1000, 700);
      throwIt = false;
    });
    world.step();
    world.step();
    const [x, y, , vx] = stateOf(i);
    assert.ok(vx > 0, `thrown right: ${vx}`);
    assert.ok(x > 1000);
    assert.equal(y, 650, 'from where onSpawned put it');
  } finally {
    throwIt = false;
    world.release();
  }
});

test('a platform sent on its way in onSpawned goes, its spawn after the step looked for new bodies', async () => {
  const world = await sceneWithPhysics(Platform);
  const spawnPlatform = (x, y) => GameObject._spawnAt(Platform, { x, y }, -1, false);
  try {
    const first = spawnPlatform(500, 0); // made by the next step, before its commands
    let i = -1;
    world.race('making bodies', () => {
      i = spawnPlatform(10, 20);
    });
    world.step();
    assert.deepEqual([Transform.x[i], Transform.y[i]], [40, 20], 'at its target by the end of the step');
    assert.equal(RigidBody.vx[i], 0, 'and stopped there');
    assert.deepEqual([Transform.x[first], Transform.y[first]], [530, 0], 'as the one spawned before the step');
  } finally {
    world.release();
  }
});

test('a spawn sends physics its pose only over a body that is still there', async () => {
  const world = await sceneWithPhysics(Enemy);
  try {
    let i = -1;
    const sent = world.commandsOf(() => (i = spawnEnemy(50, 0)));
    assert.equal(sent, 0, "a new slot: its body's columns say it all (SST-20)");
    world.step();
    Enemy.despawn(i);
    world.step(); // the body is gone
    assert.equal(world.commandsOf(() => assert.equal(spawnEnemy(80, 0), i)), 0);
    world.step();
    Enemy.despawn(i);
    assert.equal(world.commandsOf(() => assert.equal(spawnEnemy(90, 0), i)), 3, 'its pose, its velocity, its turn');
    world.step();
    assert.deepEqual([Transform.x[i], Transform.y[i]], [90, 0]);
  } finally {
    world.release();
  }
});

test('an entity spawned turned keeps its turn: its body is made at it', async () => {
  const world = await sceneWithPhysics(Enemy);
  try {
    const turned = GameObject._spawnAt(Enemy, { x: 50, y: 0, rotation: 0.7 }, -1, false);
    const turnedAfter = spawnEnemy(100, 0);
    GameObject._instanceOf(Enemy, turnedAfter).rotation = -2;
    // Its body made again at every step, as a collider that changes does: it does not creep.
    for (let k = 0; k < 50; k++) {
      world.step();
      advanceBodyGeneration(turned);
      world.mark(turned, BODY_DIRTY.LIFECYCLE);
    }
    const angleOf = (i) => Math.atan2(Transform.rotS[i], Transform.rotC[i]);
    assert.ok(Math.abs(angleOf(turned) - 0.7) < 1e-5, `spawned at 0.7, stands at ${angleOf(turned)}`);
    assert.ok(Math.abs(angleOf(turnedAfter) + 2) < 1e-5, `turned to -2, stands at ${angleOf(turnedAfter)}`);
  } finally {
    world.release();
  }
});
