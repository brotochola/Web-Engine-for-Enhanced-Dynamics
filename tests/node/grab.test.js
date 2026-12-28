import test, { afterEach } from 'node:test';
import { bitsOfFlags } from '../../src/core/entityTypes.js';
import assert from 'node:assert/strict';

import { GameObject } from '../../src/core/gameObject.js';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { Grab } from '../../src/components/grab.js';
import { GrabSystem } from '../../src/core/grabSystem.js';
import { pointInCollider } from '../../src/util/colliderUtils.js';
import { ShapeType } from '../../src/util/configDefaults.js';
import { Mouse } from '../../src/core/mouse.js';
import { Camera } from '../../src/core/camera.js';
import {
  createCommandRingSab,
  bindCommandRing,
  drainCommandRing,
} from '../../src/box2d/box2dCommandRing.js';
import { bindLiving } from '../helpers/living.mjs';

const N = 4;

function initSoA() {
  Transform.initializeArrays(new SharedArrayBuffer(Transform.getBufferSize(N)), N);
  Transform.x = new Float32Array(N);
  Transform.y = new Float32Array(N);
  Transform.rotC = new Float32Array(N);
  Transform.rotS = new Float32Array(N);
  Transform.rotC.fill(1);
  Transform.rotS.fill(0);

  Collider.initializeArrays(new SharedArrayBuffer(Collider.getBufferSize(N)), N);
  RigidBody.initializeArrays(new SharedArrayBuffer(RigidBody.getBufferSize(N)), N);
  RigidBody.vx = new Float32Array(N);
  RigidBody.vy = new Float32Array(N);
  RigidBody.angularVelocity = new Float32Array(N);
  RigidBody.sleeping = new Uint8Array(N);

  SpriteRenderer.initializeArrays(new SharedArrayBuffer(SpriteRenderer.getBufferSize(N)), N);
}

function boxAt(i, x, y, w, h) {
  Transform.active[i] = 1;
  Transform.x[i] = x;
  Transform.y[i] = y;
  Collider.active[i] = 1;
  Collider.shapeType[i] = ShapeType.Box;
  Collider.width[i] = w;
  Collider.height[i] = h;
}

class GrabBox extends GameObject {}
GrabBox.components = [RigidBody, Collider, Grab];

class OtherBox extends GameObject {}
OtherBox.components = [RigidBody, Collider];

class ColOnly extends GameObject {}
ColOnly.components = [Collider];

/** The first slots are GrabBox's, the one after them OtherBox's; the page's turn begins. */
function bindSlots(grabBoxes) {
  bindLiving([GrabBox, OtherBox], [
    { entityType: 0, startIndex: 0, poolSize: grabBoxes },
    { entityType: 1, startIndex: grabBoxes, poolSize: 1 },
  ]);
}

function makeScene(views) {
  GameObject._assignComponentClassMap(GrabBox);
  GameObject._assignComponentClassMap(OtherBox);
  GameObject._assignComponentClassMap(ColOnly);
  bindSlots(1);
  GameObject.instances = Object.assign([], views); // the page's instances, by index
  return {
    _anyGrabType: true,
    grabByType: [1, 0],
    registeredClasses: [
      { class: GrabBox, entityType: 0 },
      { class: OtherBox, entityType: 1 },
    ],
  };
}

function makeView(index, has) {
  const go = Object.create(GameObject.prototype);
  go.index = index;
  go._hasComponents = has;
  go._componentBits = bitsOfFlags(go._hasComponents);
  return go;
}

/** The button goes down on this frame, as the canvas's pointerdown and the frame's start leave it. */
function pressButton() {
  Mouse._setDown(0, true);
  Mouse.updateEdgeFlags();
}

afterEach(() => {
  GrabSystem.reset();
  Mouse.isDebugToolActive = false;
  bindCommandRing(null);
});

test('pointInCollider circle / rotated box / miss', () => {
  initSoA();
  Transform.active[0] = 1;
  Transform.x[0] = 0;
  Transform.y[0] = 0;
  Collider.active[0] = 1;
  Collider.shapeType[0] = ShapeType.Circle;
  Collider.radius[0] = 10;
  assert.equal(pointInCollider(0, 0, 0), true);
  assert.equal(pointInCollider(0, 6, 6), true);
  assert.equal(pointInCollider(0, 10, 10), false);

  Collider.shapeType[0] = ShapeType.Box;
  Collider.width[0] = 20;
  Collider.height[0] = 10;
  Transform.rotC[0] = 0;
  Transform.rotS[0] = 1;
  assert.equal(pointInCollider(0, 0, 8), true);
  assert.equal(pointInCollider(0, 8, 0), false);
});

test('pointInCollider convex polygon', () => {
  initSoA();
  Transform.active[0] = 1;
  Collider.active[0] = 1;
  Collider.shapeType[0] = ShapeType.Polygon;
  Collider.polyCount[0] = 3;
  const base = 0;
  Collider.polyVertexX[base] = 0;
  Collider.polyVertexY[base] = 0;
  Collider.polyVertexX[base + 1] = 10;
  Collider.polyVertexY[base + 1] = 0;
  Collider.polyVertexX[base + 2] = 0;
  Collider.polyVertexY[base + 2] = 10;
  assert.equal(pointInCollider(0, 2, 2), true);
  assert.equal(pointInCollider(0, 20, 20), false);
});

test('grabber picks only grabByType indices', () => {
  initSoA();
  Mouse.initialize(new Float32Array(Mouse.BUFFER_SIZE / 4));
  boxAt(0, 0, 0, 40, 40);
  boxAt(1, 0, 0, 40, 40);
  RigidBody.active[0] = 1;
  RigidBody.active[1] = 1;
  Mouse.x = 0;
  Mouse.y = 0;
  pressButton();

  const views = {
    0: makeView(0, { RigidBody: true, Collider: true }),
    1: makeView(1, { RigidBody: true, Collider: true }),
  };
  GrabSystem.update(makeScene(views));
  assert.equal(GrabSystem._dragIdx, 0);
});

test('RigidBody.static skipped', () => {
  initSoA();
  Mouse.initialize(new Float32Array(Mouse.BUFFER_SIZE / 4));
  boxAt(0, 0, 0, 40, 40);
  RigidBody.active[0] = 1;
  RigidBody.static[0] = 1;
  Mouse.x = 0;
  Mouse.y = 0;
  pressButton();
  GrabSystem.update(makeScene({ 0: makeView(0, { RigidBody: true, Collider: true }) }));
  assert.equal(GrabSystem._dragIdx, null);
});

test('collider-only: Transform moves; no toss', () => {
  initSoA();
  Mouse.initialize(new Float32Array(Mouse.BUFFER_SIZE / 4));
  boxAt(0, 0, 0, 40, 40);
  RigidBody.active[0] = 0;
  Mouse.x = 0;
  Mouse.y = 0;
  pressButton();
  const view = makeView(0, { Collider: true });
  const scene = makeScene({ 0: view });
  GrabSystem.update(scene);
  assert.equal(GrabSystem._dragIdx, 0);

  Mouse.x = 50;
  Mouse.y = 10;
  GrabSystem.update(scene);
  assert.equal(Transform.x[0], 50);
  assert.equal(Transform.y[0], 10);

  Mouse.isButton0Down = false;
  GrabSystem.update(scene);
  assert.equal(GrabSystem._dragIdx, null);
  assert.equal(RigidBody.vx[0], 0);
  assert.equal(RigidBody.vy[0], 0);
});

test('dynamic RB+Collider: release writes vx/vy', () => {
  initSoA();
  Mouse.initialize(new Float32Array(Mouse.BUFFER_SIZE / 4));
  boxAt(0, 0, 0, 40, 40);
  RigidBody.active[0] = 1;
  RigidBody.static[0] = 0;
  Mouse.x = 0;
  Mouse.y = 0;
  pressButton();
  const view = makeView(0, { RigidBody: true, Collider: true });
  const scene = makeScene({ 0: view });
  GrabSystem.update(scene);
  assert.equal(GrabSystem._dragIdx, 0);

  Mouse.x = 30;
  Mouse.y = 0;
  GrabSystem.update(scene);
  Mouse.isButton0Down = false;
  GrabSystem.update(scene);
  assert.equal(GrabSystem._dragIdx, null);
  assert.equal(RigidBody.vx[0], 1800);
  assert.equal(RigidBody.vy[0], 0);
});

test('a button held since somewhere else grabs nothing the cursor passes over; a press on it does', () => {
  initSoA();
  Mouse.initialize(new Float32Array(Mouse.BUFFER_SIZE / 4));
  boxAt(0, 0, 0, 40, 40);
  RigidBody.active[0] = 1;
  const scene = makeScene({ 0: makeView(0, { RigidBody: true, Collider: true }) });
  Mouse.x = 300;
  pressButton();
  GrabSystem.update(scene);
  Mouse.updateEdgeFlags(); // the next frame: held
  Mouse.x = 0;
  GrabSystem.update(scene);
  assert.equal(GrabSystem._dragIdx, null);
  Mouse._setDown(0, false);
  Mouse.updateEdgeFlags();
  GrabSystem.update(scene);
  pressButton();
  GrabSystem.update(scene);
  assert.equal(GrabSystem._dragIdx, 0);
});

test("the toss has the hand's speed in px/s at any display rate", () => {
  for (const hz of [30, 60, 144]) {
    initSoA();
    GrabSystem.reset();
    Mouse.initialize(new Float32Array(Mouse.BUFFER_SIZE / 4));
    bindCommandRing(createCommandRingSab(8));
    boxAt(0, 0, 0, 40, 40);
    RigidBody.active[0] = 1;
    const scene = makeScene({ 0: makeView(0, { RigidBody: true, Collider: true }) });
    const frameMs = 1000 / hz;
    Mouse.x = 0;
    Mouse.y = 0;
    pressButton();
    GrabSystem.update(scene, frameMs);
    for (let f = 1; f <= 5; f++) {
      Mouse.x = (600 * f) / hz; // a hand at 600 px/s
      GrabSystem.update(scene, frameMs);
    }
    Mouse.isButton0Down = false;
    GrabSystem.update(scene, frameMs);
    assert.ok(Math.abs(RigidBody.vx[0] - 600) < 1, `${hz} Hz: tossed at ${RigidBody.vx[0]} px/s`);
  }
});

test("a grabbed entity that died is let go: the next entity in its slot neither follows the cursor nor is tossed", () => {
  initSoA();
  Mouse.initialize(new Float32Array(Mouse.BUFFER_SIZE / 4));
  boxAt(0, 0, 0, 40, 40);
  RigidBody.active[0] = 1;
  Mouse.x = 0;
  Mouse.y = 0;
  pressButton();
  const scene = makeScene({ 0: makeView(0, { RigidBody: true, Collider: true }) });
  GrabSystem.update(scene);
  assert.equal(GrabSystem._dragIdx, 0);

  // Between two frames of the page it despawns and its class spawns another: the free list hands back the same slot.
  Transform.endLife(0);
  boxAt(0, 500, 500, 40, 40);
  Mouse.x = 30;
  GrabSystem.update(scene);
  assert.equal(GrabSystem._dragIdx, null);
  assert.deepEqual([Transform.x[0], Transform.y[0]], [500, 500], 'it stays where it spawned');
  assert.equal(RigidBody.vx[0], 0);
});

test('collider-only setPosition enqueues SET_TRANSFORM', () => {
  initSoA();
  const sab = createCommandRingSab(64);
  bindCommandRing(sab);
  GameObject._assignComponentClassMap(ColOnly);
  const go = new ColOnly(0, {}, null, { page: true });
  Transform.x[0] = 0;
  Transform.y[0] = 0;
  go.setPosition(12, 34);
  assert.equal(Transform.x[0], 12);
  assert.equal(Transform.y[0], 34);

  const i32 = new Int32Array(sab);
  const f32 = new Float32Array(sab);
  let seen = 0;
  drainCommandRing(i32, f32, {
    setTransform(entity, x, y) {
      seen++;
      assert.equal(entity, 0);
      assert.equal(x, 12);
      assert.equal(y, 34);
    },
  });
  assert.equal(seen, 1);
});

// DX-WORLD3D 1b: an entity z px of height up draws z times heightScaleY higher; the cursor's floor point grabs it there.
test('an entity above the floor is grabbed where it is drawn, not at its floor point', () => {
  Camera.initialize(new Float32Array(Camera.FLOAT_COUNT), 800, 600, 0.5);
  try {
    const at = (my) => {
      initSoA();
      Mouse.initialize(new Float32Array(Mouse.BUFFER_SIZE / 4));
      boxAt(0, 0, 0, 40, 40);
      RigidBody.active[0] = 1;
      Transform.z[0] = 100;
      Mouse.x = 0;
      Mouse.y = my;
      pressButton();
      GrabSystem.update(makeScene({ 0: makeView(0, { RigidBody: true, Collider: true }) }));
      const grabbed = GrabSystem._dragIdx;
      GrabSystem.reset();
      return grabbed;
    };
    assert.equal(at(-50), 0, 'drawn 50 px up: grabbed there');
    assert.equal(at(0), null, 'its floor point is 50 px under the box (20 px half height)');

    // Two under the cursor: the nearer as drawn, not by its floor point (0 is drawn at the cursor, 1 stands 15 px off).
    initSoA();
    Mouse.initialize(new Float32Array(Mouse.BUFFER_SIZE / 4));
    boxAt(0, 0, 0, 40, 40);
    boxAt(1, 0, -35, 40, 40);
    RigidBody.active[0] = RigidBody.active[1] = 1;
    Transform.z[0] = 100;
    Mouse.y = -50;
    pressButton();
    const scene = makeScene({ 0: makeView(0, { RigidBody: true, Collider: true }), 1: makeView(1, { RigidBody: true, Collider: true }) });
    bindSlots(2);
    GrabSystem.update(scene);
    assert.equal(GrabSystem._dragIdx, 0);
    GrabSystem.reset();
  } finally {
    Camera.initialize(null, 0, 0, 0);
  }
});
