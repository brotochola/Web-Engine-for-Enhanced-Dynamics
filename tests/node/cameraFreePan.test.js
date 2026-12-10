import test from 'node:test';
import assert from 'node:assert/strict';

import { Camera } from '../../src/core/camera.js';
import { Keyboard } from '../../src/core/keyboard.js';
import { Mouse } from '../../src/core/mouse.js';

const KEYS = { w: 0, a: 1, s: 2, d: 3 };

/** A free camera over a 4000 x 4000 world, centered on (cx, cy). Returns the keys' buffer (1 = held). */
function freeCamera(cx, cy, rotation = 0) {
  const data = new Float32Array(new SharedArrayBuffer(Camera.FLOAT_COUNT * 4));
  data[Camera.IDX_ZOOM] = 1;
  data[Camera.IDX_TARGET_ZOOM] = 1;
  Camera.initialize(data, 800, 600);
  Camera.setWorldBounds(4000, 4000);
  const held = new Int32Array(16);
  Keyboard.initialize(held, KEYS);
  Mouse.initialize(new Float32Array(Mouse.BUFFER_SIZE / 4));
  Mouse.wheel = 0;
  Camera.rotation = rotation;
  Camera.setFree(true, { panSpeed: 10, smoothing: 1, zoomSensitivity: 0.001 });
  Camera.setFreeTarget(cx, cy);
  Camera.updateFree(1);
  return held;
}

test('a free camera pans as far in a second at 144 Hz as at 60', () => {
  const second = (hz) => {
    const held = freeCamera(1000, 1000);
    held[KEYS.d] = 1;
    for (let f = 0; f < hz; f++) Camera.updateFree(60 / hz);
    return Camera.centerX - 1000;
  };
  const at60 = second(60);
  assert.equal(Math.round(at60), 600, 'panSpeed px a 60 Hz frame');
  // The ease trails the target by a few px more with short frames.
  assert.ok(Math.abs(second(144) - at60) < 10, `${second(144)} px at 144 Hz, ${at60} at 60`);
  Camera.setFree(false);
});
