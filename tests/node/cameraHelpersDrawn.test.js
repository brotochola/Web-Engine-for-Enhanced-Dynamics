import test from 'node:test';
import assert from 'node:assert/strict';

import { Camera } from '../../src/core/camera.js';
import { drawCameraFrame } from '../helpers/drawnCamera.mjs';

// N-13. isOnScreen / worldToScreen / screenToWorld / getViewportBounds answer "on the screen the player sees": the drawn
// camera, which a follow eases once a drawn frame (Camera.stepDrawnCamera) and the worker that draws publishes back. The
// helpers once used the logic camera, which trailed the drawn one, so CameraInOutListener fired late at the leading edge.

const W = 1280;
const H = 720;
const FRAME_60 = 1000 / 60;

function boot() {
  const data = new Float32Array(new SharedArrayBuffer(Camera.FLOAT_COUNT * 4));
  data[3] = Number.NaN;
  data[4] = Number.NaN;
  Camera.initialize(data, W, H);
  Camera._setWorldBounds(Infinity, Infinity);
  data[0] = 1;
  data[5] = 1;
  data[1] = 1000 - W / 2;
  data[2] = 500 - H / 2;
  return data;
}

/** Follow a point moving 10 px a frame, drawn each frame: the drawn view, where the last frame put it. */
function follow(frames) {
  let x = 1000;
  let cam = null;
  for (let f = 1; f <= frames; f++) {
    x += 10;
    Camera.follow(x, 500, 0.1);
    cam = drawCameraFrame(FRAME_60);
  }
  return { x, left: cam[1] };
}

test('the helpers answer for the drawn camera while following', () => {
  const data = boot();
  const { x, left } = follow(60);
  assert.ok(x - W / 2 - left > 80, `the follow trails the point by ~90 px (${x - W / 2 - left})`);
  assert.equal(data[1], 1000 - W / 2, 'logic\'s words keep the view it set');

  assert.equal(Camera.isOnScreen(left + W - 20, 500), true, 'leading edge is on screen');
  assert.equal(Camera.isOnScreen(left - 20, 500), false, 'trailing edge has left');

  const s = Camera.worldToScreen(left + W / 2, 500, 0, { x: 0, y: 0 });
  assert.ok(Math.abs(s.x - W / 2) < 1e-3 && Math.abs(s.y - H / 2) < 1e-3, `drawn centre at ${s.x}, ${s.y}`);

  const w = Camera.screenToWorld(W / 2, H / 2, { x: 0, y: 0 });
  assert.ok(Math.abs(w.x - (left + W / 2)) < 1e-3 && Math.abs(w.y - 500) < 1e-3, `center at ${w.x}, ${w.y}`);

  const v = Camera.getViewportBounds({});
  assert.ok(Math.abs(v.left - left) < 1e-3, `left ${v.left}`);
  assert.ok(Math.abs(Camera.x - left) < 1e-3, 'and so do x and y');
});

test('a camera write is seen at once, in the same frame', () => {
  boot();
  follow(10);
  Camera.setPosition(5000, 5000); // ends the follow
  assert.equal(Camera.isOnScreen(5000 + 10, 5000 + 10), true);
  assert.equal(Camera.getViewportBounds({}).left, 5000);
  Camera.zoom = 2;
  assert.equal(Camera.getViewportBounds({}).width, W / 2);
  Camera.setAngle(Math.PI / 2);
  assert.ok(Math.abs(Camera.getViewportBounds({}).width - H / 2) < 1e-3, 'the angle is seen too');
});

test('a drawn frame moves the view the helpers answer for, with no call from logic', () => {
  boot();
  const { left } = follow(20);
  const next = drawCameraFrame(FRAME_60)[1]; // the follow goes on toward the point
  assert.ok(next > left);
  const s = Camera.worldToScreen(next + W / 2, 500, 0, { x: 0, y: 0 });
  assert.ok(Math.abs(s.x - W / 2) < 1e-3, `the new drawn centre at the screen's (${s.x})`);
});

// DX-WORLD3D 1b: a point z px of height above its floor point draws z times heightScaleY higher on screen.
test('worldToScreen lifts a point above the floor by its height times heightScaleY', () => {
  const data = new Float32Array(new SharedArrayBuffer(Camera.FLOAT_COUNT * 4));
  Camera.initialize(data, W, H, 0.5);
  try {
    Camera._setWorldBounds(Infinity, Infinity);
    data[0] = 2;
    data[5] = 2;
    data[1] = 100;
    data[2] = 50;
    const floor = { ...Camera.worldToScreen(300, 200, 0, { x: 0, y: 0 }) };
    const up = Camera.worldToScreen(300, 200, 40, { x: 0, y: 0 });
    assert.equal(up.x, floor.x);
    assert.equal(floor.y - up.y, 40 * 0.5 * 2, 'z 40 at heightScaleY 0.5 and zoom 2: 40 screen px higher');
  } finally {
    Camera.initialize(data, W, H, 0);
  }
});
