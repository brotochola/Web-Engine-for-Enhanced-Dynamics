import test from 'node:test';
import assert from 'node:assert/strict';

import { Camera } from '../../src/core/camera.js';
import { Mouse } from '../../src/core/mouse.js';
import { drawCameraFrame } from '../helpers/drawnCamera.mjs';

const FRAME_60 = 1000 / 60;

function setupCamera({ zoom = 1, cx = 400, cy = 300, canvasW = 800, canvasH = 600 } = {}) {
  const data = new Float32Array(new SharedArrayBuffer(Camera.FLOAT_COUNT * 4));
  data[0] = zoom;
  data[1] = cx - canvasW / (2 * zoom);
  data[2] = cy - canvasH / (2 * zoom);
  data[3] = Number.NaN;
  data[4] = Number.NaN;
  data[5] = zoom;
  Camera.initialize(data, canvasW, canvasH);
  Camera.worldWidth = Infinity;
  Camera.worldHeight = Infinity;
  return data;
}

test('the free camera\'s wheel sets targetZoom; the drawn frames ease the zoom (no setZoom snap)', () => {
  setupCamera({ zoom: 1, cx: 400, cy: 300 });
  Mouse.initialize(new Float32Array(Mouse.BUFFER_SIZE / 4));
  Mouse.wheel = 100; // one typical notch worth of deltaY

  Camera.setFree(true, { zoomSensitivity: 0.001, smoothing: 0.15 });
  Camera.setFreeTarget(400, 300);

  const zoomBefore = Camera.zoom;
  Camera._updateFree(FRAME_60);
  assert.notEqual(Camera.targetZoom, zoomBefore);
  assert.equal(Camera.zoom, zoomBefore, 'not snapped');

  const zoom = drawCameraFrame(FRAME_60)[0];
  assert.ok(Math.abs(zoom - zoomBefore) > 1e-6, `the drawn zoom moved (${zoom})`);
  assert.ok(Math.abs(zoom - Camera.targetZoom) > 1e-6, 'and did not jump to the target');
  assert.equal(Camera.zoom, Math.fround(zoom), 'the getter reads the drawn zoom (its float32 word)');

  Camera.setFree(false);
  Mouse.wheel = 0;
});

test('the free camera\'s one notch of zoom-in is ~1.1x (not near maxZoom)', () => {
  setupCamera({ zoom: 1, cx: 400, cy: 300 });
  Mouse.initialize(new Float32Array(Mouse.BUFFER_SIZE / 4));
  Mouse.wheel = -100;

  Camera.setFree(true, { zoomSensitivity: 0.001, smoothing: 0.15 });
  Camera.setFreeTarget(400, 300);
  Camera._updateFree(FRAME_60);

  // exp(0.1) ≈ 1.105; must not race toward maxZoom (50)
  assert.ok(Camera.targetZoom > 1.05 && Camera.targetZoom < 1.2);
  assert.ok(Camera.targetZoom < Camera.maxZoom * 0.5);

  Camera.setFree(false);
  Mouse.wheel = 0;
});

test('the free camera\'s wheel zooms toward the pointer, not the screen center', () => {
  setupCamera({ zoom: 1, cx: 400, cy: 300 });
  Mouse.initialize(new Float32Array(Mouse.BUFFER_SIZE / 4));
  Mouse.isPresent = true;
  Mouse.x = 120;
  Mouse.y = 80;

  Camera.setFree(true, { zoomSensitivity: 0.001, smoothing: 0.15 });
  Camera.setFreeTarget(400, 300);

  const anchorX = Mouse.x;
  const anchorY = Mouse.y;
  const screenX = (anchorX - Camera.x) * Camera.zoom;
  const screenY = (anchorY - Camera.y) * Camera.zoom;

  Mouse.wheel = -100;
  Camera._updateFree(FRAME_60);
  Mouse.wheel = 0;

  // The pointer zoom sets the view each frame; the drawn frames show it as it is.
  const at = () => {
    const cam = drawCameraFrame(FRAME_60);
    return { x: (anchorX - cam[1]) * cam[0], y: (anchorY - cam[2]) * cam[0] };
  };
  let screen = at();
  assert.ok(Math.abs(screen.x - screenX) < 1e-3);
  assert.ok(Math.abs(screen.y - screenY) < 1e-3);
  assert.ok(Math.abs(Camera.centerX - 400) > 1, 'view center moves when the pointer is off-center');

  for (let i = 0; i < 80 && Math.abs(Camera.zoom - Camera.targetZoom) > 1e-4; i++) {
    Camera._updateFree(FRAME_60);
    screen = at();
    assert.ok(Math.abs(screen.x - screenX) < 1e-2);
    assert.ok(Math.abs(screen.y - screenY) < 1e-2);
  }

  Camera.setFree(false);
  Mouse.wheel = 0;
  Mouse.isPresent = false;
});

test('the free camera\'s equal wheel in then out restores targetZoom (log-symmetric)', () => {
  setupCamera({ zoom: 1, cx: 400, cy: 300 });
  Mouse.initialize(new Float32Array(Mouse.BUFFER_SIZE / 4));

  Camera.setFree(true, { zoomSensitivity: 0.001, smoothing: 0.15 });
  Camera.setFreeTarget(400, 300);
  const start = Camera.targetZoom;

  Mouse.wheel = -100;
  Camera._updateFree(FRAME_60);
  Mouse.wheel = 100;
  Camera._updateFree(FRAME_60);

  assert.ok(Math.abs(Camera.targetZoom - start) < 1e-5);

  Camera.setFree(false);
  Mouse.wheel = 0;
});

test('updateFree takes its frame time from its own calls (no argument)', () => {
  setupCamera({ zoom: 1, cx: 400, cy: 300 });
  const seen = [];
  const orig = Camera._updateFree;
  Camera._updateFree = (ms) => seen.push(ms);
  try {
    Camera._freeLastNow = Number.NaN;
    Camera.updateFree();
    Camera._freeLastNow = performance.now() - 40;
    Camera.updateFree();
    Camera._freeLastNow = performance.now() - 5000;
    Camera.updateFree();
  } finally {
    Camera._updateFree = orig;
  }
  assert.ok(Math.abs(seen[0] - FRAME_60) < 1e-9, `first call: a 60 Hz frame (${seen[0]})`);
  assert.ok(seen[1] >= 40 && seen[1] < 60, `then the time since the last call (${seen[1]})`);
  assert.equal(seen[2], 100, 'at most 100 ms (a tab back from the background)');
});

test('a wheel zoom that ends while the free camera pans does not jump the pan\'s lag', async () => {
  const { Keyboard } = await import('../../src/core/keyboard.js');
  const KEYS = { w: 0, a: 1, s: 2, d: 3 };
  setupCamera({ zoom: 1, cx: 1000, cy: 1000 });
  const held = new Int32Array(16);
  Keyboard.initialize(held, KEYS);
  Mouse.initialize(new Float32Array(Mouse.BUFFER_SIZE / 4));
  Mouse.isPresent = true;
  Mouse.x = 1100;
  Mouse.y = 1000;
  Camera.setFree(true, { panSpeed: 10, smoothing: 0.15, zoomSensitivity: 0.001 });
  Camera.setFreeTarget(1000, 1000);
  held[KEYS.d] = 1;
  const centres = [];
  for (let f = 0; f < 240; f++) {
    Mouse.wheel = f === 60 ? -100 : 0; // one notch, a second into the pan
    Camera._updateFree(FRAME_60);
    const [zoom, x] = drawCameraFrame(FRAME_60);
    centres.push(x + 800 / (2 * zoom));
  }
  let worst = 0;
  for (let f = 61; f < centres.length; f++) worst = Math.max(worst, Math.abs(centres[f] - centres[f - 1]));
  // The pan moves 10 screen px a frame (9 to 10 world px at these zooms); its lag behind the pan's point is ~57 px.
  assert.ok(worst < 15, `the largest step of the view, from the zoom on: ${worst.toFixed(1)} px`);
  Camera.setFree(false);
  Mouse.wheel = 0;
  held[KEYS.d] = 0;
});
