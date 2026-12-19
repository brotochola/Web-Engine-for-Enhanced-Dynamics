// A spawn into the slot of an entity that just died, while a physics step runs: Box2D still has the dead one's body
// and ends the step by writing its pose and velocity, over the columns the spawn wrote and the new body is made from.
// The new enemy came to life where the last one died, with its velocity. Here: the real spawn and despawn, on the
// shipped Box2D's memory, and physics' own sync of a slot and its command handlers (weedjsPost.js), as shipped.
//
// And a spawn between the two reads a step begins with, the bodies to make and then the commands: the impulse its
// onSpawned gave was read with no body to take it, and the rocket hung where it spawned.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildSaveWorld } from '../helpers/saveWorld.mjs';
import { instantiateBox2dWasm } from '../helpers/box2dWasmInstance.mjs';
import { GameObject } from '../../src/core/gameObject.js';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { STATE_CHANNEL_COUNT } from '../../src/box2d/box2dConstants.js';
import { BODY_DIRTY } from '../../src/box2d/box2dBodySync.js';
import {
  bindCommandRing,
  commandRingWritePosition,
  createCommandRingSab,
  drainCommandRing,
} from '../../src/box2d/box2dCommandRing.js';

const N = 4;
const BODY_DYNAMIC = 1;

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

/** Physics for `logic`'s world: sync() as a step begins (its bodies, then its commands), step() to the end of one. */
function physicsOf(scene, logic) {
  const { memory, fn } = instantiateBox2dWasm(['create_body_box', 'destroy_body', 'body_set_transform']);
  const worldId = fn('create_world')(0, 0, 1, 30, 0.7, 3, 4000, 1);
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
  const dirtyFlags = new Int32Array(scene.buffers.bodyDirtyFlags);
  const none = () => {};
  const env = {
    BODY_DIRTY,
    views: {
      entityActive: Transform.active, rbActive: RigidBody.active, colActive: Collider.active, rbKinematic: RigidBody.kinematic,
      rbStatic: RigidBody.static, x: Transform.x, y: Transform.y, rotC: Transform.rotC, rotS: Transform.rotS,
    },
    hasBody: new Uint8Array(N),
    createFailed: new Uint8Array(N),
    bodyGeneration: new Int32Array(scene.buffers.bodyGeneration),
    seenBodyGeneration: new Int32Array(N),
    bodyDirtyFlags: dirtyFlags,
    pxChan: Transform.x,
    pyChan: Transform.y,
    bodyDirtyHalves: new Uint16Array(scene.buffers.bodyDirtyWords),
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
    bodyApplyLinearImpulseCenterFn: fn('body_apply_linear_impulse_center'),
    bodySetAwakeFn: null,
    isFixedRotation: () => false,
    markTeleportMoved: none,
    destroyWasmJointsForEntity: none,
    removeDenseBody: none,
    addDenseBody: none,
    syncBodyProperties: none,
    bodySetSleepThresholdFn: none,
  };
  const host = new Function('env', `
    const { ${Object.keys(env).join(', ')} } = env;
    let bornEntity = new Int32Array(8), bornOver = new Uint8Array(8), bornSlot = new Int32Array(${N}), bornCount = 0, bornRingMark = 0;
    ${slice('function syncBodySlot(i, flags) {', 'function syncBodies(entityCount) {')}
    ${slice('// body-impulse-start', '// body-impulse-end')}
    ${slice('// kinematic-targets-start', '// kinematic-targets-end')}
    return {
      applyImpulse: applyImpulseToBody,
      moveKinematic: noteKinematicTarget,
      targets: () => Array.from(kinematicTargets.subarray(0, kinematicTargetCount)),
      begin(mark) { bornCount = 0; bornRingMark = mark; },
      syncBodySlot,
      ${slice('setTransform(entity, x, y, rotC, rotS, position) {', '    setVelocity(entity')}
    };
  `)(env);

  const i32 = new Int32Array(commandSab);
  const f32 = new Float32Array(commandSab);
  const handlers = {
    setTransform: host.setTransform,
    setVelocity: (e, vx, vy) => env.hasBody[e] && fn('body_set_linear_velocity')(e, vx, vy),
    applyImpulse: host.applyImpulse,
    moveKinematic: host.moveKinematic,
    setAngularVelocity: (e, w) => env.hasBody[e] && fn('body_set_angular_velocity')(e, w),
  };
  return {
    targets: host.targets,
    /** A step begins: its bodies, then (after what `between` does on logic meanwhile) its commands. */
    sync(between = null) {
      host.begin(commandRingWritePosition(i32));
      for (let i = 0; i < N; i++) {
        const flags = Atomics.exchange(dirtyFlags, i, 0);
        if (flags !== 0) host.syncBodySlot(i, flags);
      }
      if (between !== null) between();
      return drainCommandRing(i32, f32, handlers, Transform.life);
    },
    step: () => fn('step_world')(worldId, 1 / 60, 4),
  };
}

const spawnEnemy = (x, y) => GameObject._spawnAt(Enemy, { x, y }, -1, false);
const stateOf = (i) => [Transform.x[i], Transform.y[i], Transform.rotation[i], RigidBody.vx[i], RigidBody.vy[i], RigidBody.angularVelocity[i]];

test('an enemy spawned while the step moves the last one of its slot lives where it spawned', async () => {
  const { scene, logic } = await buildSaveWorld([{ class: Enemy, pool: N, live: 0 }], { config: { logic: { numberOfLogicWorkers: 1 } } });
  const physics = physicsOf(scene, logic);
  try {
    const i = spawnEnemy(50, 0);
    const enemy = GameObject._instanceOf(Enemy, i);
    enemy.setVelocity(60, 0);
    enemy.angularVelocity = 3;
    physics.sync();
    physics.step();
    assert.ok(Transform.x[i] > 50.9 && RigidBody.vx[i] === 60, 'the first one moves');

    // Physics is in its next step; logic's frame kills that enemy and spawns the next one. Then the step ends.
    physics.sync();
    Enemy.despawn(i);
    assert.equal(spawnEnemy(1000, 700), i, 'the same slot');
    physics.step();

    physics.sync();
    physics.step();
    assert.deepEqual(stateOf(i), [1000, 700, 0, 0, 0, 0], 'at its place, at rest');

    // And one that onSpawned places and throws.
    throwIt = true;
    enemy.setVelocity(-60, 0);
    physics.sync();
    Enemy.despawn(i);
    assert.equal(spawnEnemy(1000, 700), i);
    physics.step();
    physics.sync();
    physics.step();
    const [x, y, , vx] = stateOf(i);
    assert.ok(vx > 0, `thrown right: ${vx}`);
    assert.ok(x > 1000 && x < 1000 + vx / 30, `a step from where it spawned: ${x}`);
    assert.equal(y, 650);
  } finally {
    throwIt = false;
    bindCommandRing(null);
  }
});

test('an impulse given in onSpawned reaches a body whose spawn came after the step looked for new bodies', async () => {
  const { scene, logic } = await buildSaveWorld([{ class: Enemy, pool: N, live: 0 }], { config: { logic: { numberOfLogicWorkers: 1 } } });
  const physics = physicsOf(scene, logic);
  throwIt = true;
  try {
    let i = -1;
    physics.sync(() => {
      i = spawnEnemy(1000, 700);
    });
    physics.step();
    physics.sync();
    physics.step();
    const [x, y, , vx] = stateOf(i);
    assert.ok(vx > 0, `thrown right: ${vx}`);
    assert.ok(x > 1000);
    assert.equal(y, 650, 'from where onSpawned put it');
  } finally {
    throwIt = false;
    bindCommandRing(null);
  }
});

test('a platform sent on its way in onSpawned goes, when its spawn came after the step looked for new bodies', async () => {
  const { scene, logic } = await buildSaveWorld([{ class: Platform, pool: N, live: 0 }], { config: { logic: { numberOfLogicWorkers: 1 } } });
  const physics = physicsOf(scene, logic);
  try {
    let i = -1;
    physics.sync(() => {
      i = GameObject._spawnAt(Platform, { x: 10, y: 20 }, -1, false);
    });
    assert.deepEqual(physics.targets(), [i]);
  } finally {
    bindCommandRing(null);
  }
});

test('a spawn sends physics its pose only over a body that is still there', async () => {
  const { scene, logic } = await buildSaveWorld([{ class: Enemy, pool: N, live: 0 }], { config: { logic: { numberOfLogicWorkers: 1 } } });
  const physics = physicsOf(scene, logic);
  try {
    const i = spawnEnemy(50, 0);
    assert.equal(physics.sync(), 0, "a new slot: its body's columns say it all (SST-20)");
    Enemy.despawn(i);
    physics.sync(); // the body is gone
    assert.equal(spawnEnemy(80, 0), i);
    assert.equal(physics.sync(), 0);
    Enemy.despawn(i);
    assert.equal(spawnEnemy(90, 0), i);
    assert.equal(physics.sync(), 3, 'its pose, its velocity, its turn');
  } finally {
    bindCommandRing(null);
  }
});

test('an entity spawned turned keeps its turn: its body is made at it', async () => {
  const { scene, logic } = await buildSaveWorld([{ class: Enemy, pool: N, live: 0 }], { config: { logic: { numberOfLogicWorkers: 1 } } });
  const physics = physicsOf(scene, logic);
  try {
    const turned = GameObject._spawnAt(Enemy, { x: 50, y: 0, rotation: 0.7 }, -1, false);
    const turnedAfter = spawnEnemy(100, 0);
    GameObject._instanceOf(Enemy, turnedAfter).rotation = -2;
    // Its body made again at every step, as a collider that changes does: it does not creep.
    for (let k = 0; k < 50; k++) {
      physics.sync();
      physics.step();
      Atomics.add(new Int32Array(scene.buffers.bodyGeneration), turned, 1);
      Atomics.or(new Int32Array(scene.buffers.bodyDirtyFlags), turned, BODY_DIRTY.LIFECYCLE);
    }
    const angleOf = (i) => Math.atan2(Transform.rotS[i], Transform.rotC[i]);
    assert.ok(Math.abs(angleOf(turned) - 0.7) < 1e-5, `spawned at 0.7, stands at ${angleOf(turned)}`);
    assert.ok(Math.abs(angleOf(turnedAfter) + 2) < 1e-5, `turned to -2, stands at ${angleOf(turnedAfter)}`);
  } finally {
    bindCommandRing(null);
  }
});
