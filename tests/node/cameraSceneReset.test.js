import test from 'node:test';
import assert from 'node:assert/strict';

import { Camera } from '../../src/core/camera.js';
import { Scene } from '../../src/core/scene.js';

// The page's Camera outlives a scene; the workers' are new in each. What a scene set on it must not reach the next one.
test('a scene\'s camera settings end with it', async () => {
  const fresh = [Camera.maxZoom, Camera.smoothing, Camera.freeArrows, Camera._freePanSpeed, Camera._freeSmoothing, Camera._freeZoomSensitivity];

  const first = new Scene({});
  Camera._setWorldBounds(500, 500);
  Camera.maxZoom = 2;
  Camera.smoothing = 1;
  Camera.setFree(true, { panSpeed: 40, smoothing: 0.5, zoomSensitivity: 0.01, arrows: false, maxZoom: 2 });
  await first.destroy();

  assert.deepEqual(
    [Camera.maxZoom, Camera.smoothing, Camera.freeArrows, Camera._freePanSpeed, Camera._freeSmoothing, Camera._freeZoomSensitivity],
    fresh
  );
  assert.equal(Camera._free, false);

  // The next scene opens at its own zoom, in a world without bounds.
  const data = new Float32Array(new SharedArrayBuffer(Camera.FLOAT_COUNT * 4));
  data[Camera.IDX_ZOOM] = 1;
  Camera.initialize(data, 800, 600);
  Camera.setZoom(4);
  Camera.setPosition(3000, 3000);
  assert.deepEqual([Camera.zoom, Camera.x, Camera.y], [4, 3000, 3000]);
});
