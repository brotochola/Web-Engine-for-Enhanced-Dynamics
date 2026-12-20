// E-692: every way the pose is written marks the entity moved, which logic's capture copies by (src/util/logicCapture.js);
// writing the value it already has does not. E-699: by column group, x and y in Transform._poseMoved, the rotation and z
// in Transform._poseTurned, each write marking its group's and not the other's (the capture copies only the marked
// group). Transform.moveBy is `x[i] += dx` through the pose work.
import test from 'node:test';
import assert from 'node:assert/strict';

import { Transform, LINK_WORDS } from '../../src/components/transform.js';
import { GameObject } from '../../src/core/gameObject.js';
import { Tween } from '../../src/core/tween.js';
import { bindCommandRing } from '../../src/box2d/box2dCommandRing.js';
import { bindStaticTypes, staticSceneryGen } from '../../src/core/staticScenery.js';
import { STATIC_TYPE, entity, nextFloat32, withWorld } from '../helpers/setterWorld.mjs';

const N = 4;

/** withWorld with the columns the marks need (z, parent, links, the marks), restored after. */
function withMarks(fn) {
  const saved = ['z', 'localX', 'localY', 'localRotation', 'localZ', 'parent', 'links', 'parentLife', 'active', '_poseMoved',
    '_posePending', '_poseTurned'].map((k) => [k, Transform[k]]);
  Transform.z = new Float32Array(N);
  Transform.localX = new Float32Array(N);
  Transform.localY = new Float32Array(N);
  Transform.localRotation = new Float32Array(N);
  Transform.localZ = new Float32Array(N);
  Transform.parentLife = new Int32Array(N);
  Transform.parent = new Uint16Array(N).fill(0xffff);
  Transform.links = new Int32Array(LINK_WORDS);
  Transform.active = new Uint8Array(N);
  Transform._poseMoved = new Uint8Array(N);
  Transform._posePending = new Uint8Array(N);
  Transform._poseTurned = new Uint8Array(N);
  try {
    withWorld((w) => fn(w, Transform._poseMoved, Transform._poseTurned));
  } finally {
    for (const [k, v] of saved) Transform[k] = v;
  }
}

/** The marks bound (withMarks'): x and y's, the rotation and z's. */
const MARKS = () => ({ moved: Transform._poseMoved, turned: Transform._poseTurned });

/**
 * `write()` marks entity i in its group's column (`group`: 'moved', 'turned' or 'both') and nothing in the other's, and
 * `again()` (the same value) marks nothing.
 */
function assertMarks(group, i, label, write, again) {
  const { moved, turned } = MARKS();
  moved.fill(0);
  turned.fill(0);
  write();
  assert.equal(moved[i], group === 'turned' ? 0 : 1, `${label}: x and y's mark`);
  assert.equal(turned[i], group === 'moved' ? 0 : 1, `${label}: the rotation and z's mark`);
  moved.fill(0);
  turned.fill(0);
  if (again) {
    again();
    assert.equal(moved[i] | turned[i], 0, `${label} with the value it has does not mark`);
  }
}

test('E-692: Transform\'s pose methods mark the entity moved, and not for the value it already has', () => {
  withMarks((w, moved, turned) => {
    assertMarks('moved', 1, 'setX', () => Transform.setX(1, 0.3), () => Transform.setX(1, 0.3));
    assertMarks('moved', 1, 'setY', () => Transform.setY(1, 0.7), () => Transform.setY(1, 0.7));
    assertMarks('turned', 1, 'setZ', () => Transform.setZ(1, 12.1), () => Transform.setZ(1, 12.1));
    assertMarks('moved', 2, 'setPosition', () => Transform.setPosition(2, 5.5, 6.6), () => Transform.setPosition(2, 5.5, 6.6));
    assertMarks('turned', 2, 'setRotation', () => Transform.setRotation(2, 0.4), () => Transform.setRotation(2, 0.4));
    assertMarks('turned', 3, 'setRotationCS', () => Transform.setRotationCS(3, 0.6, 0.8));
    assertMarks('moved', 3, 'moveBy', () => Transform.moveBy(3, 1, -1), () => Transform.moveBy(3, 0, 0));
    assert.equal(moved.reduce((a, b) => a + b, 0) + turned.reduce((a, b) => a + b, 0), 0, 'no other entity marked');
  });
});

test('E-692: with no link, no physics and no static type, setPosition and moveBy write their columns and the mark, nothing more', () => {
  withMarks((w, moved) => {
    bindCommandRing(null);
    bindStaticTypes([{ entityType: 0, isStatic: false }]);
    assertMarks('moved', 2, 'setPosition, plain', () => Transform.setPosition(2, 5.5, 6.6));
    // No compare on this path: the pose it has marks it again (a copy too many, never a frame missed).
    Transform.setPosition(2, 5.5, 6.6);
    assert.equal(moved[2], 1);
    assert.equal(Transform.x[2], 5.5);
    assert.equal(Transform.y[2], Math.fround(6.6));
    // moveBy the same way, x[i] += dx bit for bit; nothing for (0, 0).
    const ref = Float32Array.of(Transform.x[2], Transform.y[2]);
    for (const d of [0.1, 1e-7, -3.3]) {
      ref[0] += d;
      ref[1] -= d;
      moved.fill(0);
      Transform.moveBy(2, d, -d);
      assert.equal(Transform.x[2], ref[0], `x after += ${d}`);
      assert.equal(Transform.y[2], ref[1], `y after -= ${d}`);
      assert.equal(moved[2], 1, 'moveBy, plain, marks');
    }
    moved.fill(0);
    Transform.moveBy(2, 0, 0);
    assert.equal(moved[2], 0, 'moveBy(0, 0), plain, marks nothing');
    // A link in the scene: the whole work, which refuses a child's write.
    const warned = [];
    const hook = Transform._poseWriteIgnored;
    Transform._poseWriteIgnored = (i) => warned.push(i);
    try {
      Transform.writeLink(3, 1, 0);
      Transform.setPosition(3, 1, 1);
      Transform.moveBy(3, 1, 1);
      assert.equal(Transform.x[3], 0, 'a child\'s write refused');
      assert.deepEqual(warned, [3, 3]);
    } finally {
      Transform._poseWriteIgnored = hook;
      Transform.clearLink(3);
    }
    // A static type in the scene: the whole work, which bins a static entity again.
    bindStaticTypes([{ entityType: 0, isStatic: false }, { entityType: STATIC_TYPE, isStatic: true }]);
    Transform.entityType[1] = STATIC_TYPE;
    const gen = staticSceneryGen();
    Transform.setPosition(1, 7, 7);
    assert.equal(staticSceneryGen(), gen + 1);
    assert.equal(moved[1], 1);
  });
});

test('E-692: the entity\'s setters and entity.transform\'s mark it too', () => {
  withMarks(() => {
    const e = entity(1, { SpriteRenderer: true });
    assertMarks('moved', 1, 'entity.x', () => (e.x = 4.4), () => (e.x = 4.4));
    assertMarks('moved', 1, 'entity.y', () => (e.y = 4.4), () => (e.y = 4.4));
    assertMarks('turned', 1, 'entity.z', () => (e.z = 2.5), () => (e.z = 2.5));
    assertMarks('turned', 1, 'entity.rotation', () => (e.rotation = 1.1), () => (e.rotation = 1.1));
    assertMarks('moved', 1, 'entity.setPosition', () => e.setPosition(9, 8), () => e.setPosition(9, 8));
    assertMarks('turned', 1, 'entity.setRotationCS', () => e.setRotationCS(0, 1));
    const t = new Transform(2);
    assertMarks('moved', 2, 'entity.transform.x', () => (t.x = 3.3), () => (t.x = 3.3));
    assertMarks('moved', 2, 'entity.transform.y', () => (t.y = 3.3), () => (t.y = 3.3));
    assertMarks('turned', 2, 'entity.transform.z', () => (t.z = 1.5), () => (t.z = 1.5));
    assertMarks('turned', 2, 'entity.transform.rotation', () => (t.rotation = 0.9), () => (t.rotation = 0.9));
  });
});

test('E-692: entity.transform.x = v is entity.x = v: a body hears of it', () => {
  withMarks((w) => {
    Transform.entityType[1] = 0;
    // Type 0 as a class with a body (what a scene's registration notes).
    const body = entity(1, { RigidBody: true, Collider: true });
    body.x = 1; // the entity's own setter: one SET_TRANSFORM
    assert.equal(w.sent().transform.length, 1);
  });
});

test('E-692: moveBy is x[i] += dx, bit for bit, and a body hears of it', () => {
  withMarks((w, moved) => {
    const ref = new Float32Array(2);
    const steps = [0.1, 1e-7, -3.3, 1234.5678, 0.3];
    for (const d of steps) {
      ref[0] += d;
      ref[1] -= d;
      Transform.moveBy(1, d, -d);
      assert.equal(Transform.x[1], ref[0], `x after += ${d}`);
      assert.equal(Transform.y[1], ref[1], `y after -= ${d}`);
    }
    moved.fill(0);
    w.sent();
    // A static scenery entity: the counter moves, as for setPosition.
    Transform.entityType[2] = STATIC_TYPE;
    Transform.moveBy(2, nextFloat32(0), 0);
    assert.equal(moved[2], 1);
  });
});

test('E-692: a child\'s pose write is put back and marked; moveBy on a child is refused', () => {
  withMarks(() => {
    const warned = [];
    const hook = Transform._poseWriteIgnored;
    Transform._poseWriteIgnored = (i) => warned.push(i);
    try {
      Transform.writeLink(2, 1, 0);
      Transform.localX[2] = 10;
      Transform.setPosition(1, 100, 0);
      Transform.composeChildPose(2);
      assert.equal(Transform.x[2], 110);
      assertMarks('both', 2, 'the child walk\'s pose of it', () => Transform.composeChildPose(2));
      Transform.moveBy(2, 5, 5);
      assert.equal(Transform.x[2], 110, 'refused');
      assert.deepEqual(warned, [2]);
    } finally {
      Transform._poseWriteIgnored = hook;
      Transform.clearLink(2);
    }
  });
});

test('E-692: a tween\'s x and y mark the entity, immediate or eased', () => {
  withMarks(() => {
    assertMarks('moved', 1, 'a tween\'s x and y', () => Tween._applyImmediate(1, 1, { x: 50, y: 60 }));
    assert.equal(Transform.x[1], 50);
  });
});

test('E-692: a spawn marks its entity before it goes active, both groups', () => {
  withMarks((w, moved, turned) => {
    let markedWhenActive = -1;
    const active = new Uint8Array(N);
    Transform.active = new Proxy(active, {
      set(target, key, value) {
        if (key === '3' && value === 1) markedWhenActive = moved[3] & turned[3];
        target[key] = value;
        return true;
      },
      get(target, key) {
        const v = target[key];
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
    class Spawned {}
    try {
      GameObject._activateSpawn(Spawned, 3, {});
    } catch {
      // What runs after the activation needs more of a scene than this; the activation came first.
    }
    assert.equal(active[3], 1);
    assert.equal(markedWhenActive, 1, 'marked before active');
  });
});

test('E-692: entity.active = v marks both groups (an entity shown again is copied whole into every slot)', () => {
  withMarks((w, moved, turned) => {
    const e = entity(2, { SpriteRenderer: true });
    e.active = 1;
    assert.equal(Transform.active[2], 1);
    assert.equal(moved[2], 1, 'x and y\'s mark');
    assert.equal(turned[2], 1, 'the rotation and z\'s mark');
  });
});
