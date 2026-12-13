import test from 'node:test';
import assert from 'node:assert/strict';

import { Collider } from '../../src/components/collider.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Transform } from '../../src/components/transform.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { ColliderFixture } from '../../src/core/colliderFixture.js';
import { PhysicsDebugRenderer } from '../../src/core/debug/rendering/physicsDebugRenderer.js';
import { ShapeType } from '../../src/util/configDefaults.js';
import { resetFreeList } from '../../src/util/atomicFreeList.js';

const N = 4;

function initSoA(maxFixtures = 16) {
  Transform.initializeArrays(new SharedArrayBuffer(Transform.getBufferSize(N)), N);
  Transform.x = new Float32Array(N);
  Transform.y = new Float32Array(N);
  Transform.rotC = new Float32Array(N);
  Transform.rotS = new Float32Array(N);
  Transform.rotC.fill(1);
  Transform.rotS.fill(0);

  Collider.initializeArrays(new SharedArrayBuffer(Collider.getBufferSize(N)), N);
  RigidBody.initializeArrays(new SharedArrayBuffer(RigidBody.getBufferSize(N)), N);
  SpriteRenderer.initializeArrays(new SharedArrayBuffer(SpriteRenderer.getBufferSize(N)), N);

  const fSize = ColliderFixture.getBufferSize(maxFixtures, N);
  ColliderFixture.initializeArrays(new SharedArrayBuffer(fSize), maxFixtures, N);
  const freeList = new Uint16Array(new SharedArrayBuffer(maxFixtures * 2));
  const freeListTop = new Int32Array(new SharedArrayBuffer(8));
  resetFreeList(freeListTop, freeList, maxFixtures, 1);
  ColliderFixture.initialize(maxFixtures);
  ColliderFixture.initializeFreeList(freeList.buffer, freeListTop.buffer);

  Transform.active[0] = 1;
  Collider.active[0] = 1;
  RigidBody.active[0] = 1;
}

function mockCtx() {
  let strokes = 0;
  return {
    get strokes() { return strokes; },
    lastRect: null,
    beginPath() {},
    points: [],
    moveTo(x, y) { this.points.push(x, y); },
    lineTo(x, y) { this.points.push(x, y); },
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    closePath() {},
    stroke() { strokes++; },
    strokeRect(x, y, w, h) { this.lastRect = { x, y, w, h }; },
    fillRect() {},
    fillText() {},
    measureText() { return { width: 10 }; },
    fill() {},
    arc() {},
    lineWidth: 1,
    strokeStyle: '',
    fillStyle: '',
    font: '',
    textAlign: '',
    textBaseline: '',
  };
}

test('collider debug cull uses fixture AABB when SpriteRenderer.isItOnScreen is 0', () => {
  initSoA();
  const dbg = new PhysicsDebugRenderer();
  Collider.width[0] = 800;
  Collider.height[0] = 800;
  Collider.polyCentroidX[0] = 400;
  Collider.polyCentroidY[0] = 400;
  SpriteRenderer.isItOnScreen[0] = 0;

  // Origin 0,0; camera looks at 400,400 (200×200). Old origin±100 cull misses.
  assert.equal(dbg._colliderDebugInView(0, 0, 0, 300, 700, 300, 700), true);
  Collider.width[0] = 10;
  Collider.height[0] = 10;
  Collider.polyCentroidX[0] = 0;
  Collider.polyCentroidY[0] = 0;
  assert.equal(dbg._colliderDebugInView(0, 0, 0, 300, 700, 300, 700), false);
  SpriteRenderer.isItOnScreen[0] = 1;
  assert.equal(dbg._colliderDebugInView(0, 0, 0, 300, 700, 300, 700), true);
});

test('SHOW_COLLIDERS strokes ColliderFixture polys even if shapeType is Box', () => {
  initSoA();
  const dbg = new PhysicsDebugRenderer();
  assert.ok(Collider.replacePolygons(0, [
    [{ x: 0, y: 0 }, { x: 800, y: 0 }, { x: 0, y: 800 }],
    [{ x: 800, y: 0 }, { x: 800, y: 800 }, { x: 0, y: 800 }],
  ]));
  Collider.shapeType[0] = ShapeType.Box;
  const ctx = mockCtx();
  const canvas = { width: 200, height: 200 };
  // Origin 0,0; look at the far half of the island (old origin±100 cull drops this).
  const camera = { x: 400, y: 400 };
  dbg.drawColliders(ctx, canvas, camera, 1, null, null);
  assert.equal(ctx.strokes, 2);
});

test('drawSelectedEntity strokes the oriented collider quad, not the sprite fallback', () => {
  initSoA();
  const dbg = new PhysicsDebugRenderer();
  assert.ok(Collider.replacePolygons(0, [
    [{ x: 0, y: 0 }, { x: 800, y: 0 }, { x: 0, y: 800 }],
    [{ x: 800, y: 0 }, { x: 800, y: 800 }, { x: 0, y: 800 }],
  ]));
  const ctx = mockCtx();
  const flags = { getSelectedEntity() { return 0; } };
  dbg.drawSelectedEntity(ctx, { width: 900, height: 900 }, { x: 0, y: 0 }, 1, flags, null);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < ctx.points.length; i += 2) {
    const x = ctx.points[i];
    const y = ctx.points[i + 1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  assert.ok(maxX - minX > 100, `quad width should follow fixtures, got ${maxX - minX}`);
  assert.ok(maxY - minY > 100, `quad height should follow fixtures, got ${maxY - minY}`);
});

test('collider debug uses Transform when pose SAB is still zeros', () => {
  initSoA();
  const dbg = new PhysicsDebugRenderer();
  Transform.x[0] = 400;
  Transform.y[0] = 400;
  const pose = {
    x: new Float32Array(N),
    y: new Float32Array(N),
    rotC: new Float32Array(N),
    rotS: new Float32Array(N),
  };
  const out = { x: 0, y: 0 };
  dbg._worldXY(0, pose, out);
  assert.equal(out.x, 400);
  assert.equal(out.y, 400);
  pose.rotC[0] = 1;
  pose.x[0] = 12;
  pose.y[0] = 34;
  dbg._worldXY(0, pose, out);
  assert.equal(out.x, 12);
  assert.equal(out.y, 34);
});

// N-303: velocity and acceleration draw through one vector stroke; the paths stay as they were.
test('velocity and acceleration vectors: one segment an entity, scaled, capped at 80 px, none under 0.01', () => {
  initSoA();
  const dbg = new PhysicsDebugRenderer();
  Transform.active[1] = 1;
  Transform.active[2] = 1;
  Transform.x[1] = 10;
  Transform.y[1] = 20;
  Transform.x[2] = 30;
  RigidBody.vx = new Float32Array(N);
  RigidBody.vy = new Float32Array(N);
  RigidBody.ax = new Float32Array(N);
  RigidBody.ay = new Float32Array(N);
  RigidBody.vx[0] = 100; // 100 * 0.05 = 5 px
  RigidBody.vy[1] = -4000; // 200 px, capped to 80
  RigidBody.vx[2] = 0.005; // under 0.01: none
  RigidBody.ax[0] = 0.25; // 0.25 * 50 = 12.5 px
  RigidBody.ay[1] = 0.125;
  const canvas = { width: 400, height: 400 };
  const camera = { x: 0, y: 0 };
  const vel = mockCtx();
  vel.setLineDash = () => {};
  dbg.drawVelocityVectors(vel, canvas, camera, 1, null, null);
  assert.deepEqual(vel.points, [0, 0, 5, 0, 10, 20, 10, -60]);
  assert.equal(vel.strokeStyle, 'rgba(0, 136, 255, 0.9)');
  const acc = mockCtx();
  acc.setLineDash = () => {};
  dbg.drawAccelerationVectors(acc, canvas, camera, 1, null, null);
  assert.deepEqual(acc.points, [0, 0, 12.5, 0, 10, 20, 10, 26.25]);
  assert.equal(acc.strokeStyle, 'rgba(255, 0, 68, 0.9)');
  assert.equal(acc.lineWidth, 2);
});
