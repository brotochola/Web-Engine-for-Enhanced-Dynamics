import test from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker, quietly } from '../bench/workerHarness.mjs';
import { Camera } from '../../src/core/camera.js';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';

// The follow is a mode, eased in one place: pre-render's latchCamera, once a drawn frame, toward where the followed
// entity is drawn (a body's latched pose, else the logic frame's Transform), by its smoothing on the time between drawn
// frames. Before, logic eased the camera on each followEntity call and pre-render snapped a body's camera to its pose
// (its smoothing never showed); a body-less entity followed by one call in onSpawned was eased once, then left behind
// (the owner's APC demo, 2026-12-19). These run pre-render's real latchCamera on a camera buffer logic's Camera writes.

const W = 1280;
const H = 720;
const N = 4;
const HULL = 1;
const FRAME_60 = 1000 / 60;
/** Where boot centres the view: away from the world's corner, which a position set never goes past (x, y >= 0). */
const O = 10000;

const pre = await quietly(() => loadWorker('preRenderWorker.js', 'preRenderWorker'));

/** A scene's camera at zoom 1 over an endless world, centred on (O, O); no body unless `body`, physics on unless not. */
function boot({ body = false, physics = true } = {}) {
  const data = new Float32Array(new SharedArrayBuffer(Camera.FLOAT_COUNT * 4));
  data[Camera.IDX_ZOOM] = 1;
  data[Camera.IDX_TARGET_ZOOM] = 1;
  data[Camera.IDX_FOLLOW_X] = Number.NaN;
  data[Camera.IDX_FOLLOW_Y] = Number.NaN;
  Camera.initialize(data, W, H);
  Camera._setWorldBounds(Infinity, Infinity);
  Transform.x = new Float32Array(N);
  Transform.y = new Float32Array(N);
  Transform.rotC = new Float32Array(N).fill(1);
  Transform.rotS = new Float32Array(N);
  Transform.active = new Uint8Array(N).fill(1);
  RigidBody.active = new Uint8Array(N);
  RigidBody.vx = physics ? new Float32Array(N) : null;
  RigidBody.vy = physics ? new Float32Array(N) : null;
  if (body) RigidBody.active[HULL] = 1;
  pre.cameraData = data;
  pre.canvasWidth = W;
  pre.canvasHeight = H;
  pre.renderQueueCamera = null;
  pre._heldFrame = 0;
  pre._captureCamera = new Float32Array(0);
  pre._captureSim = Number.NaN;
  // A body's pose: physics's published slot, which pre-render latched (_latchPose).
  pre._rbActive = physics ? RigidBody.active : null;
  pre._poseX = body ? new Float32Array(N) : null;
  pre._poseY = body ? new Float32Array(N) : null;
  pre._poseRotC = body ? new Float32Array(N).fill(1) : null;
  pre._poseRotS = body ? new Float32Array(N) : null;
  pre.interpolatePhysicsPose = false;
  Camera.centerOn(O, O);
  return data;
}

/** One drawn frame `ms` after the last: pre-render's latchCamera. The view's centre and zoom. */
function draw(ms) {
  pre.latchCamera(ms);
  const zoom = pre._frameCameraZoom;
  return { x: pre._frameCameraX + W / (2 * zoom), y: pre._frameCameraY + H / (2 * zoom), zoom };
}

/** The followed hull at (x, y): where pre-render draws it (its pose with a body, else Transform). */
function place(x, y) {
  if (pre._poseX) {
    pre._poseX[HULL] = x;
    pre._poseY[HULL] = y;
  } else {
    Transform.x[HULL] = x;
    Transform.y[HULL] = y;
  }
}

test('a body-less entity followed by one call keeps being followed', () => {
  boot();
  Camera.followEntity(HULL, 0.2); // once, as in onSpawned
  let c = null;
  for (let f = 1; f <= 240; f++) {
    place(1000 + 4 * f, 500);
    c = draw(FRAME_60);
  }
  // 4 px a frame at smoothing 0.2 trails by 4 × 0.8 / 0.2 = 16 px, and goes on doing so.
  assert.ok(Math.abs(1000 + 4 * 240 - c.x - 16) < 1e-3, `the view trails the hull by ${1000 + 4 * 240 - c.x} px`);
  assert.ok(Math.abs(c.y - 500) < 1e-3, `y ${c.y}`);
});

test('physics off (no velocity columns): the follow and its look-ahead work', () => {
  boot({ physics: false });
  Camera.followEntity(HULL, 1, 0.5);
  let c = null;
  for (let f = 1; f <= 120; f++) {
    place(1000 + 4 * f, 500);
    c = draw(FRAME_60);
  }
  // Its drawn motion on this worker's own clock (no logic frame held): 240 px/s, 120 px ahead at 0.5 s.
  assert.ok(Math.abs(c.x - (1000 + 4 * 120 + 120)) < 1, `centre ${c.x}, hull ${1000 + 4 * 120}`);
});

test('smoothing closes the same share of the way a second at 60 Hz and at 144 Hz', () => {
  const second = (hz) => {
    boot();
    // The follow's first frame is on the hull at (O, O); then it moves 1000 px.
    place(O, O);
    Camera.followEntity(HULL, 0.1);
    draw(1000 / hz);
    place(O + 1000, O);
    let c = null;
    for (let f = 0; f < hz; f++) c = draw(1000 / hz);
    return c.x - O;
  };
  const at60 = second(60);
  const at144 = second(144);
  assert.ok(Math.abs(at60 - 1000 * (1 - 0.9 ** 60)) < 1e-6, `60 Hz: ${at60}`);
  assert.ok(Math.abs(at144 - at60) < 1e-6, `144 Hz ${at144}, 60 Hz ${at60}`);
});

test('smoothing 1 locks the view on the entity, whatever the frame gap', () => {
  boot();
  Camera.followEntity(HULL, 1);
  const gaps = [FRAME_60, 1000 / 144, 100, 0, 3];
  for (let f = 0; f < 50; f++) {
    place(1000 + 37 * f * f, -200 + 13 * f);
    const c = draw(gaps[f % gaps.length]);
    assert.equal(c.x, 1000 + 37 * f * f, `frame ${f}`);
    assert.equal(c.y, -200 + 13 * f);
  }
});

test('a body: the view eases toward its drawn pose (the smoothing shows), not its live Transform', () => {
  boot({ body: true });
  Transform.x[HULL] = 99999; // logic's Transform of a body is not what is drawn
  Camera.followEntity(HULL, 0.2);
  let c = null;
  for (let f = 1; f <= 240; f++) {
    place(1000 + 4 * f, 500);
    c = draw(FRAME_60);
  }
  assert.ok(Math.abs(1000 + 4 * 240 - c.x - 16) < 1e-3, `trails its pose by ${1000 + 4 * 240 - c.x} px`);
});

test('a body-less entity among bodies is followed where it is drawn (Transform), not to its empty pose slot', () => {
  boot({ body: true });
  RigidBody.active[HULL] = 0; // a puppet beside bodies: its pose slot is never published
  RigidBody.active[0] = 1;
  Camera.followEntity(HULL, 1);
  Transform.x[HULL] = O + 3000;
  Transform.y[HULL] = O + 2000;
  const c = draw(FRAME_60);
  assert.equal(c.x, O + 3000);
  assert.equal(c.y, O + 2000);
});

test('followEntity every tick draws the same as one call', () => {
  const run = (everyTick) => {
    boot();
    Camera.followEntity(HULL, 0.15, 0.2);
    const out = [];
    for (let f = 1; f <= 90; f++) {
      place(1000 + 5 * f, 300 + 2 * f);
      if (everyTick) Camera.followEntity(HULL, 0.15, 0.2);
      const c = draw(FRAME_60);
      out.push(c.x, c.y);
    }
    return out;
  };
  assert.deepEqual(run(true), run(false));
});

test('look-ahead: a body leads by its velocity', () => {
  boot({ body: true });
  RigidBody.vx[HULL] = 240;
  RigidBody.vy[HULL] = -60;
  Camera.followEntity(HULL, 1, 0.5);
  place(2000, 1000);
  const c = draw(FRAME_60);
  assert.ok(Math.abs(c.x - 2120) < 1e-3 && Math.abs(c.y - 970) < 1e-3, `centre ${c.x}, ${c.y}`);
});

test('look-ahead of a body-less entity: its drawn motion on the logic frames\' clock, steady at 144 Hz', () => {
  const data = boot();
  Camera.followEntity(HULL, 1, 0.5);
  // Logic at 60 Hz, 4 px a frame (240 px/s), drawn at 144 Hz: each drawn frame holds the newest logic frame (N-701),
  // so a logic frame is drawn two or three times. Its clock says how far apart two frames are.
  pre._captureCamera = new Float32Array(17);
  const leads = [];
  for (let d = 0; d < 288; d++) {
    const nowMs = (d * 1000) / 144;
    const frame = Math.floor(nowMs / FRAME_60) + 1;
    pre._heldFrame = frame;
    pre._captureSim = frame * FRAME_60;
    for (let i = 0; i < 17; i++) pre._captureCamera[i] = data[i];
    place(1000 + 4 * frame, 500);
    const c = draw(1000 / 144);
    if (d >= 144) leads.push(c.x - (1000 + 4 * frame));
  }
  const min = Math.min(...leads);
  const max = Math.max(...leads);
  assert.ok(Math.abs(min - 120) < 0.5 && Math.abs(max - 120) < 0.5, `lead ${min}..${max} px (240 px/s × 0.5 s = 120)`);
});

test('the getters and screen helpers read the drawn camera; a position set is seen at once and ends the follow', () => {
  const data = boot();
  Camera.followEntity(HULL, 0.2);
  let c = null;
  for (let f = 1; f <= 60; f++) {
    place(1000 + 10 * f, 500);
    c = draw(FRAME_60);
  }
  assert.ok(Math.abs(Camera.centerX - c.x) < 1e-3 && Math.abs(Camera.centerY - c.y) < 1e-3, `${Camera.centerX} vs ${c.x}`);
  assert.ok(Math.abs(Camera.x - (c.x - W / 2)) < 1e-3);
  const s = Camera.worldToScreen(c.x, c.y, 0, { x: 0, y: 0 });
  assert.ok(Math.abs(s.x - W / 2) < 1e-3 && Math.abs(s.y - H / 2) < 1e-3, `the drawn centre at ${s.x}, ${s.y}`);
  assert.equal(Camera.isOnScreen(c.x + W / 2 - 5, 500), true, 'the leading edge is on screen');

  Camera.setPosition(5000, 5000);
  assert.equal(Camera.x, 5000, 'seen before the next drawn frame');
  assert.equal(Camera.getViewportBounds({}).left, 5000);
  assert.equal(data[Camera.IDX_FOLLOW_ENTITY], 0, 'the follow ended');
  place(0, 0);
  const after = draw(FRAME_60);
  assert.equal(after.x, 5000 + W / 2, 'drawn there, and it stays');
  assert.equal(draw(FRAME_60).x, 5000 + W / 2);
});

test('a new follow starts on its entity (no pan from wherever the view was), then eases', () => {
  boot();
  place(O + 1000, O + 300);
  Camera.followEntity(HULL, 0.1);
  let c = draw(FRAME_60);
  assert.deepEqual([c.x, c.y], [O + 1000, O + 300], 'the first drawn frame is on it');
  place(O + 1100, O + 300);
  c = draw(FRAME_60);
  assert.ok(Math.abs(c.x - (O + 1010)) < 1e-3, `then a tenth of the way a 60 Hz frame: ${c.x}`);
});

test('a follow of another entity, or after a position set, starts on its entity again; one not drawn yet, when it is', () => {
  boot();
  const OTHER = 2;
  place(O + 1000, O);
  Camera.followEntity(HULL, 0.1);
  draw(FRAME_60);
  Transform.x[OTHER] = O - 2000;
  Transform.y[OTHER] = O + 700;
  Camera.followEntity(OTHER, 0.1);
  let c = draw(FRAME_60);
  assert.deepEqual([c.x, c.y], [O - 2000, O + 700], 'another entity: on it');
  // centerOn and followEntity in one tick: the follow made after the set is new.
  Camera.centerOn(O + 500, O);
  Camera.followEntity(HULL, 0.1);
  c = draw(FRAME_60);
  assert.deepEqual([c.x, c.y], [O + 1000, O], 'after a position set: on it');
  // Not in the drawn frame yet (spawned this tick): the view holds, then is on it at its first drawn frame.
  Camera.centerOn(O, O);
  Transform.active[OTHER] = 0;
  Camera.followEntity(OTHER, 0.1);
  c = draw(FRAME_60);
  assert.deepEqual([c.x, c.y], [O, O], 'not drawn yet: the view holds');
  Transform.active[OTHER] = 1;
  c = draw(FRAME_60);
  assert.deepEqual([c.x, c.y], [O - 2000, O + 700], 'its first drawn frame: on it');
});

test('a point followed starts on it, then eases as it moves', () => {
  boot();
  Camera.follow(O + 400, O - 400, 0.5);
  let c = draw(FRAME_60);
  assert.deepEqual([c.x, c.y], [O + 400, O - 400]);
  Camera.follow(O + 500, O - 400, 0.5);
  c = draw(FRAME_60);
  assert.ok(Math.abs(c.x - (O + 450)) < 1e-3, `half the way: ${c.x}`);
});

test('setZoom while following keeps the follow and zooms about the view\'s centre', () => {
  boot();
  place(800, 400);
  Camera.followEntity(HULL, 1);
  draw(FRAME_60);
  Camera.setZoom(2);
  assert.equal(Camera.zoom, 2);
  assert.ok(Math.abs(Camera.centerX - 800) < 1e-3, `centre ${Camera.centerX} before the next drawn frame`);
  place(900, 400);
  const c = draw(FRAME_60);
  assert.equal(c.zoom, 2);
  assert.ok(Math.abs(c.x - 900) < 1e-3, `still following: ${c.x}`);
});

test('a follow eases zoom toward targetZoom about the view\'s centre', () => {
  boot();
  place(O, O);
  Camera.followEntity(HULL, 0.15);
  Camera.targetZoom = 2;
  const c = draw(FRAME_60);
  assert.ok(c.zoom > 1 && c.zoom < 2, `zoom ${c.zoom}`);
  assert.ok(Math.abs(c.x - O) < 1e-3 && Math.abs(c.y - O) < 1e-3, `centre ${c.x}, ${c.y}`);
  let z = c.zoom;
  for (let f = 0; f < 200; f++) z = draw(FRAME_60).zoom;
  assert.ok(Math.abs(z - 2) < 1e-3, `zoom ${z}`);
});

test('Camera.follow on a point eases there and stays; clearFollowTarget leaves the view where it is drawn', () => {
  const data = boot();
  // The follow's first frame is on the point (O, O); then the point moves 1000 px on.
  Camera.follow(O, O + 300, 0.2);
  draw(FRAME_60);
  Camera.follow(O + 1000, O + 300, 0.2);
  let c = null;
  for (let f = 0; f < 30; f++) c = draw(FRAME_60);
  const expected = O + 1000 * (1 - 0.8 ** 30);
  assert.ok(Math.abs(c.x - expected) < 1e-6, `centre ${c.x}, expected ${expected}`);
  Camera.clearFollowTarget();
  assert.ok(Number.isNaN(data[Camera.IDX_FOLLOW_X]) && data[Camera.IDX_FOLLOW_ENTITY] === 0);
  // The view set where it was drawn, in the camera's float32 words.
  const held = draw(FRAME_60);
  assert.ok(Math.abs(held.x - c.x) < 1e-2, `held at ${held.x}`);
  assert.equal(draw(FRAME_60).x, held.x);
});

test('an entity not in the drawn frame holds the view', () => {
  boot();
  place(1000, 0);
  Camera.followEntity(HULL, 0.5);
  const c = draw(FRAME_60);
  Transform.active[HULL] = 0;
  place(9000, 9000);
  assert.equal(draw(FRAME_60).x, c.x);
  Transform.active[HULL] = 1;
  assert.ok(draw(FRAME_60).x > c.x, 'back in the frame: followed again');
});

test('the drawn view is held to the world, and the deadzone holds it while the entity stays inside', () => {
  boot();
  Camera._setWorldBounds(4000, 3000);
  place(100, 100);
  Camera.followEntity(HULL, 1);
  const c = draw(FRAME_60);
  assert.deepEqual([c.x, c.y], [W / 2, H / 2], 'clamped at the corner');

  place(2000, 1500);
  draw(FRAME_60);
  Camera.setDeadzone(80, 60);
  place(2050, 1450);
  const inside = draw(FRAME_60);
  assert.deepEqual([inside.x, inside.y], [2000, 1500], 'inside the box: no move');
  place(2100, 1500);
  const out = draw(FRAME_60);
  assert.deepEqual([out.x, out.y], [2020, 1500], 'outside: to the edge');
});

test('the shake is added to the drawn camera, not to the follow', () => {
  boot();
  place(1000, 0);
  Camera.followEntity(HULL, 1);
  draw(FRAME_60);
  Camera.shake(10, 100);
  pre.latchCamera(0);
  assert.equal(pre._frameCameraX, 1000 - W / 2 + 10);
  assert.equal(Camera.centerX, 1000, 'the getters leave the shake out');
});

test('a followed entity\'s despawn ends the follow where the view is drawn: the next entity in its slot is not followed', () => {
  const data = boot();
  place(O + 1000, O);
  Camera.followEntity(HULL, 0.2);
  let c = null;
  for (let f = 0; f < 5; f++) c = draw(FRAME_60);
  // GameObject's slot release, then another entity spawned into the slot far away.
  Camera._followedEntityGone(HULL);
  assert.equal(data[Camera.IDX_FOLLOW_ENTITY], 0, 'the follow ended');
  place(O - 5000, O - 5000);
  const held = draw(FRAME_60);
  assert.ok(Math.abs(held.x - c.x) < 1e-2 && Math.abs(held.y - c.y) < 1e-2, `held at (${held.x}, ${held.y})`);
  // Another entity's despawn changes nothing.
  Camera.followEntity(HULL, 0.2);
  draw(FRAME_60);
  Camera._followedEntityGone(HULL + 1);
  assert.equal(data[Camera.IDX_FOLLOW_ENTITY], HULL + 1, 'still following');
});

test('a write under a zoom set not drawn yet starts from the drawn centre, not from where the follow began', () => {
  const data = boot();
  place(O + 1000, O);
  Camera.followEntity(HULL, 0.2);
  let c = null;
  for (let f = 0; f < 5; f++) c = draw(FRAME_60);
  // A zoom set on another thread raced the drawn frame: the words' zoom and its generation ahead of the drawn camera,
  // their x and y still where the follow began.
  data[Camera.IDX_ZOOM] = 2;
  data[Camera.IDX_ZOOM_GEN] += 1;
  Camera.clearFollowTarget();
  const held = draw(FRAME_60);
  assert.equal(held.zoom, 2);
  assert.ok(Math.abs(held.x - c.x) < 1e-2, `centre ${held.x}, drawn ${c.x}`);
});
