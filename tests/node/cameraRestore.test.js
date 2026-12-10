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
  Camera.setWorldBounds(worldWidth, worldHeight);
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
