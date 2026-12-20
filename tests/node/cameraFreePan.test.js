import test from 'node:test';
import assert from 'node:assert/strict';

import { Camera } from '../../src/core/camera.js';
import { Keyboard } from '../../src/core/keyboard.js';
import { Mouse } from '../../src/core/mouse.js';
import { drawCameraFrame } from '../helpers/drawnCamera.mjs';

const KEYS = { w: 0, a: 1, s: 2, d: 3 };
const FRAME_60 = 1000 / 60;

/** A frame of `ms` on both sides: the free camera's tick on the main thread, then the drawn frame that shows it. */
function frame(ms = FRAME_60) {
  Camera._updateFree(ms);
  drawCameraFrame(ms);
}

/** A free camera over a 4000 x 4000 world, centered on (cx, cy). Returns the keys' buffer (1 = held). */
function freeCamera(cx, cy, rotation = 0) {
  const data = new Float32Array(new SharedArrayBuffer(Camera.FLOAT_COUNT * 4));
  data[Camera.IDX_ZOOM] = 1;
  data[Camera.IDX_TARGET_ZOOM] = 1;
  data[Camera.IDX_FOLLOW_X] = Number.NaN;
  data[Camera.IDX_FOLLOW_Y] = Number.NaN;
  Camera.initialize(data, 800, 600);
  Camera._setWorldBounds(4000, 4000);
  const held = new Int32Array(16);
  Keyboard.initialize(held, KEYS);
  Mouse.initialize(new Float32Array(Mouse.BUFFER_SIZE / 4));
  Mouse.wheel = 0;
  Camera.rotation = rotation;
  Camera.setFree(true, { panSpeed: 10, smoothing: 1, zoomSensitivity: 0.001 });
  Camera.setFreeTarget(cx, cy);
  frame();
  return held;
}

test('a free camera pans as far in a second at 144 Hz as at 60', () => {
  const second = (hz) => {
    const held = freeCamera(1000, 1000);
    held[KEYS.d] = 1;
    for (let f = 0; f < hz; f++) frame(1000 / hz);
    return Camera.centerX - 1000;
  };
  const at60 = second(60);
  assert.equal(Math.round(at60), 600, 'panSpeed px a 60 Hz frame');
  // The ease trails the target by a few px more with short frames.
  assert.ok(Math.abs(second(144) - at60) < 10, `${second(144)} px at 144 Hz, ${at60} at 60`);
  Camera.setFree(false);
});

test('a free camera pans along the screen when the view is turned', () => {
  const held = freeCamera(1000, 1000, 0.7);
  const at = { x: 0, y: 0 };
  for (const [key, sx, sy] of [['d', 1, 0], ['a', -1, 0], ['s', 0, 1], ['w', 0, -1]]) {
    const before = { x: Camera.centerX, y: Camera.centerY };
    held[KEYS[key]] = 1;
    frame();
    held[KEYS[key]] = 0;
    // Where the old center is drawn now: it moved away from the key's side by panSpeed px, straight.
    Camera.worldToScreen(before.x, before.y, 0, at);
    assert.ok(Math.abs(at.x - (400 - sx * 10)) < 0.01 && Math.abs(at.y - (300 - sy * 10)) < 0.01,
      `${key}: the old center is at ${at.x}, ${at.y}`);
  }
  Camera.setFree(false);
});

test('the wheel does not push a turned free camera off the world\'s edge', () => {
  freeCamera(0, 0, Math.PI / 2);
  assert.deepEqual([Math.round(Camera.centerX), Math.round(Camera.centerY)], [0, 0]);
  Mouse.wheel = -100;
  Mouse.isPresent = true;
  Mouse.x = 0;
  Mouse.y = 0;
  frame();
  Mouse.wheel = 0;
  assert.ok(Camera.zoom > 1);
  assert.ok(Math.abs(Camera.centerX) < 1 && Math.abs(Camera.centerY) < 1, `the view jumped to ${Camera.centerX}, ${Camera.centerY}`);
  Camera.setFree(false);
});

// The follow target reads 0, 0 until something follows: a scene that centered its camera and then freed it opened on the
// world's corner (proceduralTreeScene), and a centerOn on a free camera was undone by its next frames.
test('a free camera starts where the camera is, and centerOn moves it for good', () => {
  const data = new Float32Array(Camera.FLOAT_COUNT);
  data[Camera.IDX_ZOOM] = 1;
  data[Camera.IDX_FOLLOW_X] = Number.NaN;
  data[Camera.IDX_FOLLOW_Y] = Number.NaN;
  Camera.initialize(data, 800, 600);
  Camera._setWorldBounds(4000, 4000);
  Keyboard.initialize(new Int32Array(16), KEYS);
  Mouse.initialize(new Float32Array(Mouse.BUFFER_SIZE / 4));
  const centerAfter = (frames) => {
    for (let f = 0; f < frames; f++) frame();
    return [Math.round(Camera.centerX), Math.round(Camera.centerY)];
  };
  Camera.centerOn(1500, 2000);
  Camera.setFree(true);
  assert.deepEqual(centerAfter(60), [1500, 2000], 'centered, then freed');
  Camera.centerOn(900, 1200);
  assert.deepEqual(centerAfter(60), [900, 1200], 'centered while free');
  Camera.setFree(false);
});

// Every position set holds a free camera where it put the view; they used to be undone at the next frame, centerOn aside.
test('setPosition and the x / y setters move a free camera for good', () => {
  freeCamera(1500, 2000);
  const centerAfter = (frames) => {
    for (let f = 0; f < frames; f++) frame();
    return [Math.round(Camera.centerX), Math.round(Camera.centerY)];
  };
  Camera.setPosition(500, 600);
  assert.deepEqual(centerAfter(60), [900, 900], 'setPosition');
  Camera.x = 1100;
  assert.deepEqual(centerAfter(60), [1500, 900], 'x');
  Camera.y = 1700;
  assert.deepEqual(centerAfter(60), [1500, 2000], 'y');
  // A set past the world's edge holds the clamped view: the first pan back moves it.
  Camera.setPosition(-500, -500);
  assert.deepEqual(centerAfter(1), [400, 300], 'clamped');
  assert.deepEqual([Camera._freeFollowX, Camera._freeFollowY], [400, 300], 'its point at the clamped centre');
  Camera.setFree(false);
});

test('setFreeTarget eases a free camera there, and WASD pans on from it', () => {
  const held = freeCamera(1500, 2000);
  Camera.setFree(true, { smoothing: 0.15 });
  Camera.setFreeTarget(900, 1200);
  frame();
  assert.ok(Camera.centerX < 1490 && Camera.centerX > 910, `eased, not jumped: ${Camera.centerX}`);
  assert.ok(Camera.centerY < 1990 && Camera.centerY > 1210, `eased, not jumped: ${Camera.centerY}`);
  for (let f = 0; f < 120; f++) frame();
  assert.deepEqual([Math.round(Camera.centerX), Math.round(Camera.centerY)], [900, 1200]);
  held[KEYS.d] = 1;
  for (let f = 0; f < 10; f++) frame();
  held[KEYS.d] = 0;
  for (let f = 0; f < 120; f++) frame();
  assert.deepEqual([Math.round(Camera.centerX), Math.round(Camera.centerY)], [1000, 1200], 'panSpeed 10 px × 10 frames');
  Camera.setFree(false);
});

// While on, the free camera follows its own point every frame: a follow the game makes lasts until its next frame.
test('a follow made while the free camera is on lasts one frame', () => {
  freeCamera(1500, 2000);
  Camera.follow(100, 100, 1);
  frame();
  assert.deepEqual({ ...Camera.getFollowTarget({}) }, { x: 1500, y: 2000 });
  Camera.setFree(false);
  Camera.follow(100, 100, 1);
  frame();
  assert.deepEqual({ ...Camera.getFollowTarget({}) }, { x: 100, y: 100 }, 'off: the game\'s follow stays');
});
