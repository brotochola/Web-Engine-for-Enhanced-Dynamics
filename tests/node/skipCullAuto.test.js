// preRender.skipCull: null (the default) skips the sprites' viewport test while the unturned camera's cull box holds the
// world's four corners; true always skips, false always culls (preRenderWorker.calculateCameraBounds).
import test from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker } from '../bench/workerHarness.mjs';

async function worker() {
  const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  pre.cameraData = {};
  pre.canvasWidth = 1280;
  pre.canvasHeight = 720;
  pre.cullingRatio = 0.1;
  pre.config = { worldWidth: 1280, worldHeight: 720 };
  pre._frameCameraZoom = 1;
  pre._frameCameraX = 0;
  pre._frameCameraY = 0;
  pre._frameCameraRot = 0;
  return pre;
}

test('automatic: the world is the window, so the test is skipped; a camera that sees less of it, or a turned one, tests', async () => {
  const pre = await worker();
  assert.equal(pre._skipCullMode, -1, 'the default is automatic');
  pre.calculateCameraBounds();
  assert.equal(pre.skipCull, true, 'the cull box (the view and its margin) holds the world');
  pre._frameCameraX = 200;
  pre.calculateCameraBounds();
  assert.equal(pre.skipCull, false, 'the camera moved: a corner is outside the box');
  pre._frameCameraX = 0;
  pre._frameCameraZoom = 2;
  pre.calculateCameraBounds();
  assert.equal(pre.skipCull, false, 'zoomed in: the world is bigger than the view');
  pre._frameCameraZoom = 1;
  pre._frameCameraRot = 0.3;
  pre.calculateCameraBounds();
  assert.equal(pre.skipCull, false, 'a turned camera tests');
  pre._frameCameraRot = 0;
  pre.config = { worldWidth: 0, worldHeight: 0 };
  pre.calculateCameraBounds();
  assert.equal(pre.skipCull, false, 'no world: no automatic skip');
});

test('true always skips, false always culls', async () => {
  const pre = await worker();
  pre._frameCameraZoom = 2;
  pre._skipCullMode = 1;
  pre.calculateCameraBounds();
  assert.equal(pre.skipCull, true);
  pre._frameCameraZoom = 1;
  pre._skipCullMode = 0;
  pre.calculateCameraBounds();
  assert.equal(pre.skipCull, false, 'the world is the window, and the key says cull');
});
