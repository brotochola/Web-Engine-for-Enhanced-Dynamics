// The velocity an entity's body is made with, and what is asked of it before it has one. A body was made from the
// velocity columns, which hold what every setter since the spawn did, while the changes among them (addVelocity,
// scaleVelocity) also went to physics as commands: a kick given in onSpawned, or right after the spawn, counted twice
// (addVelocity(60) gave 120). N-744: the spawn leaves physics its velocity as it ends, the body is made with that, and
// every ask after it is applied to the body in order. A body made again in its entity's life goes on with the velocity it
// has. Here: the real spawn beside the physics worker as shipped (physicsBesideLogic.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { physicsBesideLogic } from '../helpers/physicsBesideLogic.mjs';
import { GameObject } from '../../src/core/gameObject.js';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { EntityRestorePlan } from '../../src/core/save/entitySaveSnapshot.js';
import { BODY_DIRTY, advanceBodyGeneration, markBodyDirty } from '../../src/box2d/box2dBodySync.js';
import { bindCommandRing } from '../../src/box2d/box2dCommandRing.js';

const DEEP = 40;
class Ball extends GameObject {
  static components = [RigidBody, Collider];
  /** What the spawn's onSpawned does besides (config.born). */
  onSpawned({ born }) {
    this.collider.radius = 1;
    Collider.collisionMask[this.index] = 0;
    born?.(this);
  }
}
const spawnBall = (config = {}) => GameObject._spawnAt(Ball, { x: 50, y: 0, ...config }, -1, false);
const kick = (i, vx) => RigidBody.applyImpulse(i, vx * RigidBody.mass[i], 0);
/** The velocity Box2D's body has, as the last step exported it: [vx, vy, spin], to a thousandth. */
const velocityOf = (i) => [RigidBody.vx[i], RigidBody.vy[i], RigidBody.angularVelocity[i]].map((v) => Number(v.toFixed(3)) + 0);
/** Its body goes, and another is made, in the same life (a chain's new points, a kind of body Box2D makes anew). */
function remake(i) {
  advanceBodyGeneration(i);
  markBodyDirty(i, BODY_DIRTY.LIFECYCLE);
}

const physicsTest = (name, it) => test(name, async () => {
  const physics = await physicsBesideLogic(Ball, { pool: DEEP });
  try {
    await it(physics);
  } finally {
    bindCommandRing(null);
  }
});

/** Ways a spawn gives its body a velocity, and the velocity each gives. */
const GIVEN = {
  'the vx key': [{ vx: 60 }, [60, 0, 0]],
  setVelocity: [{ born: (b) => b.setVelocity(60, 5) }, [60, 5, 0]],
  addVelocity: [{ born: (b) => b.addVelocity(60, 0) }, [60, 0, 0]],
  'the vx key and addVelocity': [{ vx: 20, born: (b) => b.addVelocity(40, 0) }, [60, 0, 0]],
  scaleVelocity: [{ vx: 120, born: (b) => b.scaleVelocity(0.5) }, [60, 0, 0]],
  angularVelocity: [{ born: (b) => (b.angularVelocity = 3) }, [0, 0, 3]],
  'an impulse': [{ born: (b) => kick(b.index, 60) }, [60, 0, 0]],
  'an impulse, then addVelocity': [{ born: (b) => { kick(b.index, 60); b.addVelocity(5, 0); } }, [65, 0, 0]],
  'an impulse, then setVelocity': [{ born: (b) => { kick(b.index, 60); b.setVelocity(5, 7); } }, [5, 7, 0]],
  'an impulse, then half of all': [{ vx: 40, born: (b) => { kick(b.index, 60); b.scaleVelocity(0.5); } }, [50, 0, 0]],
  'addVelocity, then an impulse': [{ born: (b) => { b.addVelocity(5, 0); kick(b.index, 60); } }, [65, 0, 0]],
  'an impulse, then spin': [{ born: (b) => { kick(b.index, 60); b.angularVelocity = 3; } }, [60, 0, 3]],
};

for (const [slot, spawnIn] of Object.entries({
  'a slot nobody had': (physics, config) => spawnBall(config),
  'the slot of one that just died': (physics, config) => {
    const i = spawnBall({ vx: -300, vy: -300 });
    stepMoving(physics, i);
    Ball.despawn(i);
    assert.equal(spawnBall(config), i);
    return i;
  },
  'the slot of one that dies while the world steps': (physics, config) => {
    const i = spawnBall({ vx: -300, vy: -300 });
    stepMoving(physics, i);
    physics.step({
      world: () => {
        Ball.despawn(i);
        assert.equal(spawnBall(config), i);
      },
    });
    return i;
  },
})) {
  physicsTest(`a velocity a spawn gives its body counts once, in ${slot}`, (physics) => {
    for (const [how, [config, velocity]] of Object.entries(GIVEN)) {
      const i = spawnIn(physics, config);
      physics.step();
      assert.deepEqual(velocityOf(i), velocity, how);
      Ball.despawn(i);
      physics.step();
    }
  });
}
function stepMoving(physics, i) {
  physics.step();
  assert.deepEqual(velocityOf(i), [-300, -300, 0]);
}

/** What the spawner asks of the entity it just spawned at vx 20, and the velocity it comes to. */
const ASKED_AFTER = {
  addVelocity: [(i) => RigidBody.addVelocity(i, 40, 1), [60, 1, 0]],
  scaleVelocity: [(i) => RigidBody.scaleVelocity(i, 0.5), [10, 0, 0]],
  'an impulse, then addVelocity': [(i) => { kick(i, 40); RigidBody.addVelocity(i, 5, 0); }, [65, 0, 0]],
  'vy alone': [(i) => RigidBody.setVy(i, 9), [20, 9, 0]],
  'addVelocity, then setVelocity': [(i) => { RigidBody.addVelocity(i, 40, 1); RigidBody.setVelocity(i, 2, 3); }, [2, 3, 0]],
};
physicsTest('what is asked of an entity right after its spawn is added to what the spawn gave, once', (physics) => {
  for (const [how, [ask, velocity]] of Object.entries(ASKED_AFTER)) {
    // Before the step looks for new bodies, and between that and its commands.
    const before = spawnBall({ vx: 20 });
    ask(before);
    let between = -1;
    physics.step({
      walk: () => {
        between = spawnBall({ vx: 20 });
        ask(between);
      },
    });
    physics.step();
    assert.deepEqual([velocityOf(before), velocityOf(between)], [velocity, velocity], how);
    for (const i of [before, between]) Ball.despawn(i);
    physics.step();
  }
});

physicsTest('a body made again goes on with the velocity it has, and what was asked meanwhile counts once', (physics) => {
  const i = spawnBall({ vx: 20 });
  physics.step();
  RigidBody.addVelocity(i, 40, 0);
  remake(i);
  physics.step();
  assert.deepEqual([physics.destroyed(), physics.made()], [[i], [i]]);
  assert.deepEqual(velocityOf(i), [60, 0, 0]);
  // While the world steps: the column has the step's own velocity over the setter's by the time the body is made.
  physics.step({
    world: () => {
      RigidBody.setVx(i, 7);
      remake(i);
    },
  });
  physics.step();
  assert.deepEqual(velocityOf(i), [7, 0, 0]);
});

physicsTest('an entity whose body components are off takes velocities, and its body is made with them', (physics) => {
  const off = (b) => {
    b.rigidBody.active = 0;
    b.collider.active = 0;
  };
  const turnOn = (i) => {
    RigidBody.active[i] = 1;
    Collider.active[i] = 1;
    markBodyDirty(i, BODY_DIRTY.LIFECYCLE);
  };
  const waits = spawnBall({ vx: 20, born: off });
  const atOnce = spawnBall({ vx: 20, born: off });
  const askedFirst = spawnBall({ vx: 20, born: off });
  // On and kicked in the tick of the spawn, in both orders.
  turnOn(atOnce);
  RigidBody.addVelocity(atOnce, 40, 0);
  RigidBody.addVelocity(askedFirst, 40, 0);
  turnOn(askedFirst);
  physics.step();
  assert.deepEqual([velocityOf(atOnce), velocityOf(askedFirst)], [[60, 0, 0], [60, 0, 0]]);
  assert.ok(!physics.made().includes(waits));

  RigidBody.addVelocity(waits, 5, 0);
  physics.step();
  RigidBody.scaleVelocity(waits, 2);
  turnOn(waits);
  physics.step();
  assert.deepEqual(velocityOf(waits), [50, 0, 0], '(20 + 5) × 2');

  // Off again, and on: with the velocity it had.
  RigidBody.active[waits] = 0;
  Collider.active[waits] = 0;
  markBodyDirty(waits, BODY_DIRTY.LIFECYCLE);
  physics.step();
  assert.deepEqual(physics.destroyed(), [waits]);
  turnOn(waits);
  physics.step();
  assert.deepEqual(velocityOf(waits), [50, 0, 0]);
});

physicsTest('spawns nested deeper than the worker lists have their velocities once too', (physics) => {
  const ids = [];
  const nest = (b) => {
    ids.push(b.index);
    if (ids.length < DEEP) spawnBall({ vx: 10, born: nest });
    b.addVelocity(50, 0);
  };
  spawnBall({ vx: 10, born: nest });
  assert.equal(ids.length, DEEP);
  physics.step();
  assert.deepEqual(ids.map(velocityOf), ids.map(() => [60, 0, 0]));
  assert.ok(ids.every((i) => Math.abs(Transform.x[i] - 51) < 1e-3));
});

physicsTest('a loaded entity has the velocity it was saved with, whatever its onSpawned gives it', (physics) => {
  const saved = (name, value) => ({ name, length: 1, values: Float32Array.of(value) });
  const table = {
    typeName: 'Ball',
    indices: Uint32Array.of(0),
    components: [{ name: 'RigidBody', fields: [saved('vx', 60), saved('vy', -30), saved('angularVelocity', 3)] }],
  };
  for (const [given, [config]] of Object.entries(GIVEN)) {
    const i = spawnBall({ ...config, _saveRestore: new EntityRestorePlan(Ball, table) });
    physics.step();
    assert.deepEqual(velocityOf(i), [60, -30, 3], given);
    assert.ok(Math.abs(Transform.x[i] - 51) < 1e-3, given);
    Ball.despawn(i);
  }
});
