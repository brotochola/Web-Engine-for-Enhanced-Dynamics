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
