import test from 'node:test';
import assert from 'node:assert/strict';

import { SoundManager } from '../../src/core/soundManager.js';
import { Camera } from '../../src/core/camera.js';

// N-13 follow-up. Sound pan and the off-screen falloff were taken along world x
// against the viewport box. Under a turned camera screen x is another world
// axis, so a sound on the right of the screen panned to the center.

const W = 1280;
const H = 720;

function bootCamera(rot) {
  const data = new Float32Array(new SharedArrayBuffer(Camera.FLOAT_COUNT * 4));
  Camera.initialize(data, W, H);
  Camera._setWorldBounds(Infinity, Infinity);
  data[0] = 1;
  data[5] = 1;
  data[1] = 1000 - W / 2;
  data[2] = 500 - H / 2;
  Camera.setAngle(rot);
  globalThis.Camera = Camera;
}

/**
 * A camera word written as the camera's own writes are, under its lock, so every reader's view of the camera sees it
 * (the screen helpers and the ear cache the view on the lock's count), without a setter's clamp or centre-keeping.
 */
function writeCameraWord(index, value) {
  Camera._followWriteBegin();
  Camera._data[index] = value;
  Camera._followWriteEnd();
}

/** SoundManager._computeSpatial at a world point (E-542: it reads PLAY_F[6], [7], [9], [11] and writes gain and pan). */
function spatialAt(x, y, { z = Number.NaN, radius = 3000 } = {}) {
  const f = SoundManager._playArgs;
  f[6] = x;
  f[7] = y;
  f[9] = z;
  f[11] = radius;
  const audible = SoundManager._computeSpatial();
  return { audible, gain: f[8], pan: f[2] };
}

/** AU-4's falloff at floor distance d (world px) for a sound of radius r: half at r / 5, nothing at r. */
function falloff(d, r = 3000) {
  const s2 = (r / 5) ** 2;
  const q = (d * d) / (r * r);
  return q >= 1 ? 0 : (s2 / (s2 + d * d)) * (1 - q * q) ** 2;
}

test('pan follows screen x under a turned camera', () => {
  bootCamera(Math.PI / 2);
  try {
    // At 90 degrees, screen right is world up: 300 px above the focus.
    const s = spatialAt(1000, 500 - 300);
    assert.ok(s.pan > 0.1, `pan ${s.pan}`);
    assert.equal(s.audible, 1);
    // World right of the focus is screen down at 90 degrees: centered pan.
    const d = spatialAt(1000 + 300, 500);
    assert.ok(Math.abs(d.pan) < 1e-6, `pan ${d.pan}`);
  } finally {
    delete globalThis.Camera;
  }
});

test('AU-4: the volume falls with the distance on the floor from the view centre, the same at any turn', () => {
  for (const rot of [0, Math.PI / 2, 1]) {
    bootCamera(rot);
    try {
      assert.equal(spatialAt(1000, 500).gain, 1, 'at the centre');
      for (const d of [100, 600, 1500, 2999]) {
        const s = spatialAt(1000 + d * 0.6, 500 + d * 0.8);
        assert.ok(Math.abs(s.gain - falloff(d)) < 1e-9, `turn ${rot}, d ${d}: ${s.gain} vs ${falloff(d)}`);
      }
      assert.ok(Math.abs(spatialAt(1000 + 600, 500).gain - 0.5 * (1 - 0.04 ** 2) ** 2) < 1e-9, 'half at a fifth');
      const far = spatialAt(1000 + 3000, 500);
      assert.equal(far.audible, 0);
      assert.equal(far.gain, 0, 'nothing at the radius');
    } finally {
      delete globalThis.Camera;
    }
  }
});

test('AU-4: the sound radius, its height and the zoom move the ear', () => {
  bootCamera(0);
  try {
    assert.ok(Math.abs(spatialAt(1000 + 100, 500, { radius: 500 }).gain - falloff(100, 500)) < 1e-9, 'its own radius');
    assert.ok(Math.abs(spatialAt(1000, 500, { z: 300 }).gain - falloff(300)) < 1e-9, 'its height counts');
    writeCameraWord(0, 0.5); // zoomed out: the ear rises (1 / 0.5 - 1) * H / 2
    const ear = H / 2;
    const centreX = Camera.centerX;
    const centreY = Camera.centerY;
    assert.ok(Math.abs(spatialAt(centreX, centreY).gain - falloff(ear)) < 1e-9, 'under the risen ear');
    assert.ok(Math.abs(spatialAt(centreX, centreY, { z: ear }).gain - 1) < 1e-9, 'at its height');
  } finally {
    delete globalThis.Camera;
  }
});

test('AU-4: distances are measured on the floor: a screen-squashed y counts for more', () => {
  bootCamera(0);
  const saved = SoundManager._floorScaleY;
  SoundManager._floorScaleY = 0.5;
  try {
    assert.ok(Math.abs(spatialAt(1000, 500 + 300).gain - falloff(600)) < 1e-9);
    assert.ok(Math.abs(spatialAt(1000 + 300, 500).gain - falloff(300)) < 1e-9);
  } finally {
    SoundManager._floorScaleY = saved;
    delete globalThis.Camera;
  }
});

test('AU-4: the pan is 0.7 at the screen edge, and a sound without a place is centred and full', () => {
  bootCamera(0);
  try {
    assert.ok(Math.abs(spatialAt(1000 + W / 2, 500).pan - 0.7) < 1e-9);
    assert.ok(Math.abs(spatialAt(1000 - W / 2, 500).pan + 0.7) < 1e-9);
    assert.equal(spatialAt(1000 + 10 * W, 500, { radius: 1e6 }).pan, 1, 'clamped');
    const none = spatialAt(Number.NaN, Number.NaN);
    assert.deepEqual([none.audible, none.gain, none.pan], [1, 1, 0]);
  } finally {
    delete globalThis.Camera;
  }
});
