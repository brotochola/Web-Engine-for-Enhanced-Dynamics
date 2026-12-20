import test from 'node:test';
import assert from 'node:assert/strict';

import { Camera } from '../../src/core/camera.js';
import { applyCameraGlobals, readCameraGlobals } from '../../src/core/save/entitySaveSnapshot.js';

/** A scene's camera: its own buffer, as a load makes one before it applies the save. */
function newScene(canvasWidth, canvasHeight, worldWidth, worldHeight) {
  const data = new Float32Array(new SharedArrayBuffer(Camera.FLOAT_COUNT * 4));
  data[Camera.IDX_ZOOM] = 1;
  data[Camera.IDX_TARGET_ZOOM] = 1;
  Camera.initialize(data, canvasWidth, canvasHeight);
  Camera._setWorldBounds(worldWidth, worldHeight);
}

test('a save taken after a shake does not shake the camera again when it loads', () => {
  newScene(800, 600, 2000, 2000);
  Camera.shake(20, 500);
  const saved = readCameraGlobals();

  newScene(800, 600, 2000, 2000);
  applyCameraGlobals(saved);
  const at = Camera.advanceShake(16);
  assert.deepEqual([at.x, at.y], [0, 0]);

  // And the next shake of the game still plays.
  Camera.shake(20, 500);
  assert.notEqual(Camera.advanceShake(16).x, 0);
});

test('a save loaded in a bigger window does not show past the world', () => {
  newScene(800, 600, 1000, 1000);
  Camera.setZoom(0.9);
  Camera.setPosition(100, 300);
  const saved = readCameraGlobals();

  newScene(1600, 900, 1000, 1000);
  applyCameraGlobals(saved);
  assert.ok(Camera.zoom >= Camera.minZoom, `zoom ${Camera.zoom}, the smallest here is ${Camera.minZoom}`);
  assert.ok(Camera.targetZoom >= Camera.minZoom);
  assert.ok(Camera.x + 1600 / Camera.zoom <= 1000 + 1e-3, `right edge at ${Camera.x + 1600 / Camera.zoom} of 1000`);
  assert.ok(Camera.y + 900 / Camera.zoom <= 1000 + 1e-3, `bottom edge at ${Camera.y + 900 / Camera.zoom} of 1000`);
  assert.equal(Camera._followSeq[0] & 1, 0, 'the write ended');
});
