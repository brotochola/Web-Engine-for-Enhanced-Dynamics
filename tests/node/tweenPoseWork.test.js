import test from 'node:test';
import assert from 'node:assert/strict';

import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { noteEntityType } from '../../src/core/entityTypes.js';
import { bindStaticSceneryGen, bindStaticTypes, staticSceneryGen } from '../../src/core/staticScenery.js';
import { Tween, tweenBufferBytes } from '../../src/core/tween.js';
import { bindCommandRing, createCommandRingSab, drainCommandRing } from '../../src/box2d/box2dCommandRing.js';

// A tween of x or y writes Transform's columns. A static body's pose is Box2D's too, and static scenery is binned by
// pre-render when a counter moves: both were left where the tween began.

const N = 4;
const DOOR = 0; // a static RigidBody with a Collider
const WALL = 1; // a Collider alone: an implicit static body
const SIGN = 2; // static scenery, a sprite and no body
const GHOST = 3; // a sprite and no body

class Door { static components = [RigidBody, Collider]; }
class Wall { static components = [Collider]; }
class Sign { static components = [SpriteRenderer]; static isStatic = true; }
class Ghost { static components = [SpriteRenderer]; }
const TYPES = [Door, Wall, Sign, Ghost];
const TYPE_BASE = 2;

let ring = null;

function setup() {
  Transform.initializeArrays(new SharedArrayBuffer(Transform.getBufferSize(N)), N);
  RigidBody.initializeArrays(new SharedArrayBuffer(RigidBody.getBufferSize(N)), N);
  Transform.x = new Float32Array(N);
  Transform.y = new Float32Array(N).fill(50);
  Transform.rotC = new Float32Array(N).fill(1);
  Transform.rotS = new Float32Array(N);
  TYPES.forEach((C, i) => {
    noteEntityType(TYPE_BASE + i, C);
    Transform.entityType[i] = TYPE_BASE + i;
    Transform.active[i] = 1;
  });
  RigidBody.active[DOOR] = 1;
  RigidBody.static[DOOR] = 1;
  ring = createCommandRingSab(256);
  bindCommandRing(ring);
  bindStaticSceneryGen(new SharedArrayBuffer(4));
  bindStaticTypes(TYPES.map((C, i) => ({ entityType: TYPE_BASE + i, isStatic: C.isStatic === true })));
  Tween.bind(new SharedArrayBuffer(tweenBufferBytes(8, N)), 8, N);
}

/** The poses sent to Box2D since the last call, [entity, x, y]. */
function bodyPoses() {
  const out = [];
  drainCommandRing(new Int32Array(ring), new Float32Array(ring), {
    setTransform: (i, x, y) => out.push([i, x, y]),
  });
  return out;
}

function teardown() {
  Tween.unbind();
  bindCommandRing(null);
  bindStaticSceneryGen(null);
  bindStaticTypes(null);
}

test('a tween of a static body moves the body with the picture, each frame', () => {
  setup();
  Tween.to(DOOR, { x: 100 }, 100);
  Tween.to(WALL, { y: 150 }, 100);
  Tween.to(GHOST, { x: 100 }, 100);
  Tween.tick(50);
  assert.deepEqual(bodyPoses(), [[DOOR, 50, NaN], [WALL, NaN, 100]]);
  Tween.tick(50);
  assert.deepEqual(bodyPoses(), [[DOOR, 100, NaN], [WALL, NaN, 150]]);
  assert.equal(Transform.x[GHOST], 100);
  // With no time it is applied at once, to the body too.
  Tween.to(DOOR, { x: 7, y: 8 }, 0);
  assert.deepEqual(bodyPoses(), [[DOOR, 7, 8]]);
  teardown();
});

test('a tween of static scenery has it binned again as it moves', () => {
  setup();
  Tween.to(SIGN, { x: 100 }, 100);
  Tween.to(GHOST, { x: 100 }, 100);
  const before = staticSceneryGen();
  Tween.tick(50);
  assert.equal(staticSceneryGen(), before + 1);
  Tween.to(SIGN, { x: 3 }, 0);
  assert.equal(staticSceneryGen(), before + 2);
  teardown();
});
