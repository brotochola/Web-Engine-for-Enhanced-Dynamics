import test from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker } from '../bench/workerHarness.mjs';
import { Camera } from '../../src/core/camera.js';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';

// N-11. Pre-render culls, packs and hands the lighting worker one camera: the one it draws (latchCamera, which eases the
// follow: Camera.stepDrawnCamera), the one it publishes back for every other thread's getters and screen helpers. A cull
// against another camera (the logic camera once trailed the drawn one by v(1−s)/s, 90 world px at 10 px a frame and
// smoothing 0.1) dropped the leading edge while it was on screen.

const W = 1920;
const H = 1080;
const N = 4;
const FRAME_60 = 1000 / 60;

function setupCamera() {
  const data = new Float32Array(new SharedArrayBuffer(Camera.FLOAT_COUNT * 4));
  data[3] = Number.NaN;
  data[4] = Number.NaN;
  Camera.initialize(data, W, H);
  Camera._setWorldBounds(Infinity, Infinity);
  data[0] = 1;
  data[5] = 1;
  return data;
}

async function preRender(data) {
  const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  pre.cameraData = data;
  pre.canvasWidth = W;
  pre.canvasHeight = H;
  pre._poseX = null;
  pre._poseY = null;
  pre._rbActive = null;
  pre._heldFrame = 0;
  pre.renderQueueCamera = new Float32Array(4);
  return pre;
}

test('pre-render packs the camera it eased, and publishes that one for the getters', async () => {
  const data = setupCamera();
  Camera.centerOn(5000, 500);
  Transform.x = new Float32Array(N);
  Transform.y = new Float32Array(N);
  Transform.active = new Uint8Array(N).fill(1);
  RigidBody.active = new Uint8Array(N);
  const pre = await preRender(data);
  Camera.followEntity(0, 0.1);
  for (let f = 1; f <= 60; f++) {
    Transform.x[0] = 5000 + 10 * f;
    Transform.y[0] = 500;
    pre.latchCamera(FRAME_60);
  }
  const left = pre._frameCameraX;
  assert.ok(5600 - W / 2 - left > 80, `the follow trails by ~90 px (${5600 - W / 2 - left})`);
  assert.equal(pre.renderQueueCamera[1], Math.fround(left), 'packed as drawn');
  assert.ok(Math.abs(Camera.x - left) < 1e-2, `the getters read it (${Camera.x} vs ${left})`);
  assert.equal(Camera.isOnScreen(left + W - 20, 500), true, 'the leading edge is on screen');
});

test('the drawn camera holds an unrotated view to the world and leaves a rotated one', async () => {
  const data = setupCamera();
  Camera._setWorldBounds(4000, 3000);
  const pre = await preRender(data);
  // Words written past the world's edge (no setter clamps them), as a save from a bigger world could leave them.
  data[0] = 2;
  data[1] = 3500; // past maxX = 4000 - 1920 / 2
  data[2] = -40;
  data[9] = 0;
  pre.latchCamera(0);
  assert.deepEqual([pre._frameCameraZoom, pre._frameCameraX, pre._frameCameraY, pre._frameCameraRot], [2, 4000 - W / 2, 0, 0]);

  data[9] = 0.25;
  pre.latchCamera(0);
  assert.equal(pre._frameCameraX, 3500);
  assert.equal(pre._frameCameraY, -40);
  assert.ok(Math.abs(pre._frameCameraRot - 0.25) < 1e-7);
});
