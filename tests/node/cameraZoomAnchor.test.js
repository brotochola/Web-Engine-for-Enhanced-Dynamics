import test from 'node:test';
import assert from 'node:assert/strict';

import { Camera, FOLLOW_INPUT_LENGTH } from '../../src/core/camera.js';
import { Mouse } from '../../src/core/mouse.js';
import { viewScreenToWorld, viewWorldToScreen } from '../../src/util/viewBounds.js';
import { drawCameraFrame } from '../helpers/drawnCamera.mjs';

// N-717: the zoom's anchor. A follow's zoom eases in the drawn camera (stepDrawnCamera) about a screen point, the anchor
// (two camera words: its offset from the canvas centre), so the world point under it stays under its pixel; the followed
// point is where the view's centre goes once the zoom is done. The free camera's wheel sets the anchor to the pointer and
// then only follows its point: no position or zoom set a frame.

const W = 800;
const H = 600;
const FRAME_60 = 1000 / 60;

function boot(cx, cy, rotation = 0) {
  const data = new Float32Array(new SharedArrayBuffer(Camera.FLOAT_COUNT * 4));
  data[Camera.IDX_ZOOM] = 1;
  data[Camera.IDX_TARGET_ZOOM] = 1;
  data[Camera.IDX_X] = cx - W / 2;
  data[Camera.IDX_Y] = cy - H / 2;
  data[Camera.IDX_FOLLOW_X] = Number.NaN;
  data[Camera.IDX_FOLLOW_Y] = Number.NaN;
  Camera.initialize(data, W, H);
  Camera._setWorldBounds(Infinity, Infinity);
  Camera.rotation = rotation;
  Mouse.initialize(new Float32Array(Mouse.BUFFER_SIZE / 4));
  Mouse.wheel = 0;
  return data;
}

/** Where the drawn camera `cam` ([zoom, x, y, rotation], doubles) draws the world point (x, y). */
function screenOf(cam, x, y) {
  return viewWorldToScreen(cam[1], cam[2], cam[0], cam[3], W, H, x, y, { x: 0, y: 0 });
}

/** The world point under the screen pixel (sx, sy) in the drawn camera `cam`. */
function worldUnder(cam, sx, sy) {
  return viewScreenToWorld(cam[1], cam[2], cam[0], cam[3], W, H, sx, sy, { x: 0, y: 0 });
}

for (const rotation of [0, 0.7]) {
  test(`the drawn camera keeps the anchor's world point under its pixel through the eased zoom (rotation ${rotation})`, () => {
    boot(1000, 1000, rotation);
    Camera.follow(1000, 1000, 0.15);
    let cam = drawCameraFrame(FRAME_60);
    const pixel = { x: 600, y: 150 };
    const anchor = worldUnder(cam, pixel.x, pixel.y);
    // Zoom 1 to 2 about the pixel: the centre once done is halfway from the view's centre to the anchor's world point.
    const endX = 1000 + (anchor.x - 1000) / 2;
    const endY = 1000 + (anchor.y - 1000) / 2;
    Camera._writeZoomAnchor(pixel.x - W / 2, pixel.y - H / 2);
    Camera.targetZoom = 2;
    Camera.follow(endX, endY, 0.15);
    let worst = 0;
    for (let f = 0; f < 240; f++) {
      cam = drawCameraFrame(FRAME_60);
      const at = screenOf(cam, anchor.x, anchor.y);
      worst = Math.max(worst, Math.abs(at.x - pixel.x), Math.abs(at.y - pixel.y));
    }
    assert.ok(worst < 1e-3, `the anchor's world point strayed ${worst} px from its pixel`);
    assert.ok(Math.abs(cam[0] - 2) < 1e-3, `zoomed to the target (${cam[0]})`);
    const centre = worldUnder(cam, W / 2, H / 2);
    assert.ok(Math.abs(centre.x - Math.fround(endX)) < 0.01 && Math.abs(centre.y - Math.fround(endY)) < 0.01,
      `the view's centre ends on the followed point (${centre.x}, ${centre.y})`);
    Camera._writeZoomAnchor(0, 0);
  });
}

for (const rotation of [0, 0.7]) {
  test(`the free camera's wheel keeps the world point under the pointer, drawn a capture late (rotation ${rotation})`, () => {
    const data = boot(1000, 1000, rotation);
    Camera.setFree(true, { smoothing: 0.15, zoomSensitivity: 0.001 });
    Camera.setFreeTarget(1000, 1000);
    const follow = new Float64Array(FOLLOW_INPUT_LENGTH);
    const cam = new Float64Array(4);
    // A frame as the workers run it: logic's free camera, then its capture of the words; pre-render draws the capture
    // of the frame before (N-701), the anchor live.
    let capture = data.slice(0, 17);
    const frame = () => {
      Camera._updateFree(FRAME_60);
      const drawn = capture;
      capture = data.slice(0, 17);
      Camera.readDrawnWords(drawn);
      return Camera.stepDrawnCamera(FRAME_60, follow, cam);
    };
    for (let f = 0; f < 3; f++) frame();
    const pixel = { x: 170, y: 460 };
    const point = worldUnder(cam, pixel.x, pixel.y);
    Mouse.isPresent = true;
    Mouse.x = point.x;
    Mouse.y = point.y;
    const gens = [data[Camera.IDX_POSITION_GEN], data[Camera.IDX_ZOOM_GEN]];
    let worst = 0;
    for (let f = 0; f < 300; f++) {
      Mouse.wheel = f === 0 || f === 10 ? -100 : 0; // two notches, the second while the first still eases
      frame();
      const at = screenOf(cam, point.x, point.y);
      worst = Math.max(worst, Math.abs(at.x - pixel.x), Math.abs(at.y - pixel.y));
    }
    Mouse.wheel = 0;
    Mouse.isPresent = false;
    // At the zoom's end the anchor (live) leaves a capture before the point that takes its last offset: ~0.003 px.
    assert.ok(worst < 1e-2, `the point under the pointer strayed ${worst} px from it`);
    assert.ok(Math.abs(cam[0] - Camera.targetZoom) < 1e-3 && Camera.targetZoom > 1.2, `zoomed in (${cam[0]})`);
    assert.deepEqual([data[Camera.IDX_POSITION_GEN], data[Camera.IDX_ZOOM_GEN]], gens, 'no position or zoom set');
    assert.deepEqual([data[Camera.IDX_ZOOM_ANCHOR_X], data[Camera.IDX_ZOOM_ANCHOR_Y]], [0, 0], 'done: no anchor left');
    Camera.setFree(false);
  });
}

test('a notch with the pointer elsewhere, while a zoom still eases, keeps the new point under the pointer', () => {
  boot(1000, 1000);
  Camera.setFree(true, { smoothing: 0.15, zoomSensitivity: 0.001 });
  Camera.setFreeTarget(1000, 1000);
  Camera._updateFree(FRAME_60);
  let cam = drawCameraFrame(FRAME_60);
  Mouse.isPresent = true;
  const aim = (sx, sy) => {
    const p = worldUnder(cam, sx, sy);
    Mouse.x = p.x;
    Mouse.y = p.y;
    return p;
  };
  aim(650, 120);
  Mouse.wheel = -100;
  Camera._updateFree(FRAME_60);
  Mouse.wheel = 0;
  for (let f = 0; f < 8; f++) {
    cam = drawCameraFrame(FRAME_60);
    Camera._updateFree(FRAME_60);
  }
  cam = drawCameraFrame(FRAME_60);
  const pixel = { x: 140, y: 500 };
  const point = aim(pixel.x, pixel.y);
  Mouse.wheel = -100;
  let worst = 0;
  for (let f = 0; f < 240; f++) {
    Camera._updateFree(FRAME_60);
    Mouse.wheel = 0;
    cam = drawCameraFrame(FRAME_60);
    const at = screenOf(cam, point.x, point.y);
    worst = Math.max(worst, Math.abs(at.x - pixel.x), Math.abs(at.y - pixel.y));
  }
  Mouse.isPresent = false;
  assert.ok(worst < 1e-3, `the new point under the pointer strayed ${worst} px from it`);
  Camera.setFree(false);
});

test('a camera with no anchor zooms about the view\'s centre', () => {
  boot(1000, 1000);
  Camera.follow(1000, 1000, 0.15);
  drawCameraFrame(FRAME_60);
  Camera.targetZoom = 2;
  let cam = null;
  for (let f = 0; f < 240; f++) cam = drawCameraFrame(FRAME_60);
  const centre = worldUnder(cam, W / 2, H / 2);
  assert.ok(Math.abs(cam[0] - 2) < 1e-3);
  assert.ok(Math.abs(centre.x - 1000) < 1e-6 && Math.abs(centre.y - 1000) < 1e-6, `${centre.x}, ${centre.y}`);
});
