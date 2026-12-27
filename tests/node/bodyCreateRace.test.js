/**
 * What the physics worker does when it cannot make an entity's body (syncBodySlot's create, weedjsPost.js), run whole on
 * the shipped WASM (bodySlotWorld.mjs). A create that finds the entity despawned meanwhile (no RigidBody or Collider
 * active any more) is not a failure: physics runs beside the logic workers, and SpawnStorm despawned ~470 entities a
 * second while their bodies were being made, each one a warning and a retry mark. A create that fails on a live entity
 * still warns once and retries every step. A body made turned takes the entity's own cosine and sine, not Box2D's.
 *
 * The race is played as it happens: a compound's body is made shapeless first and gets its pieces next, so a despawn
 * that lands between the two (its first half: the pieces freed, the active flags off) leaves physics nothing to shape;
 * the despawn's end (the generation bump) comes after the step. A failing create is Box2D's export answering -1.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { BODY_DIRTY, bumpBodyGeneration } from '../../src/box2d/box2dBodySync.js';
import { ShapeType } from '../../src/box2d/box2dConstants.js';
import { Collider } from '../../src/components/collider.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Transform } from '../../src/components/transform.js';
import { ColliderFixture } from '../../src/core/colliderFixture.js';
import { bodyPoses } from '../helpers/bodyPoses.mjs';
import { bootBodySlotWorld } from '../helpers/bodySlotWorld.mjs';

const ALL = 0xffffffff;
const SQUARES = [[-30, -10, -10, -10, -10, 10, -30, 10], [10, -10, 30, -10, 30, 10, 10, 10]];

/** A static compound of two squares at (x, 100). */
const compound = (x) => (e) => {
  Transform.x[e] = x;
  Transform.y[e] = 100;
  Collider.active[e] = 1;
  Collider.collisionMask[e] = ALL;
  assert.ok(Collider.replacePolygons(e, SQUARES));
};

/** A 20 px box at (x, 100), dynamic unless `still`. */
const box = (x, still = false) => (e) => {
  Transform.x[e] = x;
  Transform.y[e] = 100;
  Collider.active[e] = 1;
  Collider.collisionMask[e] = ALL;
  Collider.setShapeType(e, ShapeType.Box);
  Collider.setSize(e, 20, 20);
  if (!still) {
    RigidBody.active[e] = 1;
    RigidBody.static[e] = 0;
  }
};

/** The first half of a despawn (GameObject._despawnAt): the slot's pieces freed, every active flag off. */
function despawnBegins(e) {
  ColliderFixture.removeAllForEntity(e);
  Transform.active[e] = 0;
  RigidBody.active[e] = 0;
  Collider.active[e] = 0;
}

test('a create that finds its entity despawned meanwhile neither warns nor retries', () => {
  const RACED = 2;
  let despawnDuring = -1;
  const w = bootBodySlotWorld(4, {
    fixtures: 16,
    wrap: {
      create_body: (exported) => (...args) => {
        const slot = exported(...args);
        if (args[args.length - 1] === despawnDuring) despawnBegins(despawnDuring);
        return slot;
      },
    },
  });
  try {
    const flags = new Int32Array(w.init.buffers.bodyDirtyFlags);
    const words = new Int32Array(w.init.buffers.bodyDirtyWords);
    w.spawn(1, compound(100));
    w.spawn(RACED, compound(300));
    despawnDuring = RACED;
    const since = w.wasmCalls.length;
    w.step();
    assert.deepEqual(w.calls('create_body', since).map((call) => call.at(-1)), [1, RACED], 'both bodies were begun');
    const pieces = (e) => w.calls('body_add_shape_polygon', since).filter((call) => call[0] === e).length;
    assert.ok(pieces(1) >= 2, 'the other compound was made whole');
    assert.equal(pieces(RACED), 0, 'the despawned one got no pieces');
    assert.deepEqual(w.calls('destroy_body', since), [[RACED]], 'and its shapeless body was taken away');
    assert.deepEqual(w.warnings, [], 'no warning');
    assert.equal(Atomics.load(flags, RACED), 0, 'no retry mark');
    assert.deepEqual([...words], [0]);
    // The despawn ends (its generation bump marks the slot): the next steps make nothing there.
    bumpBodyGeneration(RACED);
    const after = w.wasmCalls.length;
    w.step();
    w.step();
    assert.deepEqual(w.calls('create_body', after), []);
    assert.deepEqual(w.warnings, []);
  } finally {
    w.release();
  }
});

test('a create that fails on a live entity warns once, retries every step, and keeps the body it makes', () => {
  const E = 1;
  let failing = true;
  const attempts = [];
  const w = bootBodySlotWorld(2, {
    physics: { gravity: { x: 0, y: 1000 } },
    wrap: {
      create_body_box: (exported) => (...args) => {
        const e = args[args.length - 1];
        attempts.push(e);
        return failing && e === E ? -1 : exported(...args);
      },
    },
  });
  try {
    const flags = new Int32Array(w.init.buffers.bodyDirtyFlags);
    const words = new Int32Array(w.init.buffers.bodyDirtyWords);
    w.spawn(E, box(100));
    w.step();
    assert.deepEqual(attempts, [E]);
    assert.equal(w.warnings.length, 1, 'one warning');
    assert.equal(w.warnings[0][1], E, 'naming the entity');
    assert.equal(Atomics.load(flags, E), BODY_DIRTY.LIFECYCLE, 'marked for the next step');
    assert.equal(words[0], 1 << E);
    w.step();
    assert.deepEqual(attempts, [E, E], 'tried again');
    assert.equal(w.warnings.length, 1, 'the same failure warns once');
    assert.equal(Atomics.load(flags, E), BODY_DIRTY.LIFECYCLE, 'and is marked again');
    assert.equal(Transform.y[E], 100, 'no body: nothing moved it');

    failing = false;
    w.step();
    assert.deepEqual(attempts, [E, E, E]);
    assert.equal(Atomics.load(flags, E), 0, 'made: no mark');
    assert.equal(words[0], 0);
    const y = Transform.y[E];
    assert.ok(y > 100, `the body falls (y ${y})`);
    w.step();
    w.step();
    assert.deepEqual(attempts, [E, E, E], 'kept: never made again');
    assert.ok(Transform.y[E] > y, 'and still falling');
    assert.equal(w.warnings.length, 1);
    assert.deepEqual(w.calls('body_teleport'), [], 'an unturned body is made where it stands');
  } finally {
    w.release();
  }
});

test('a body made turned takes the cosine and sine the entity had, not Box2D\'s own', () => {
  // Box2D's cosine and sine of an angle are up to 0.0017 rad off (at 1 rad its cosine is 0.00036 off), so a body made
  // again each frame (a collider that is dug) turned by itself.
  const TURNED = 0;
  const FIXED = 1;
  const angle = 1;
  const cos = Math.fround(Math.cos(angle));
  const sin = Math.fround(Math.sin(angle));
  const w = bootBodySlotWorld(2);
  try {
    const turn = (e) => {
      Transform.rotation[e] = angle;
      Transform.rotC[e] = cos;
      Transform.rotS[e] = sin;
    };
    w.spawn(TURNED, (e) => {
      box(100, true)(e);
      turn(e);
    });
    w.spawn(FIXED, (e) => {
      box(300)(e);
      RigidBody.fixedRotation[e] = 1;
      turn(e);
    });
    w.step();
    // Where it was made (NaN: the body's own place).
    assert.deepEqual(w.calls('body_teleport'), [[TURNED, NaN, NaN, cos, sin, 0]]);
    // Box2D keeps them as it normalises a rotation: within a float's rounding.
    const { rotC, rotS } = bodyPoses(w.fn, w.memory);
    const off = Math.max(Math.abs(rotC[TURNED] - cos), Math.abs(rotS[TURNED] - sin));
    assert.ok(off < 1e-6, `the body's cosine and sine are ${off} off the entity's`);
    assert.deepEqual([Transform.rotC[TURNED], Transform.rotS[TURNED]], [cos, sin], "and its columns are the entity's own");
    // A body of fixed rotation is made unturned, and stays so.
    assert.equal(w.calls('create_body_box').find((call) => call.at(-1) === FIXED)[4], 0, 'made at angle 0');
    assert.deepEqual([Transform.rotC[FIXED], Transform.rotS[FIXED]], [1, 0]);
  } finally {
    w.release();
  }
});
