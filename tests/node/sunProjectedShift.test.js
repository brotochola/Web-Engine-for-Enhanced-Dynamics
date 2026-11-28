// N-468: a sunProjected layer (the volumes' layer, without shadow maps) moves a vertex where the sun's map lands it, so a
// volume's shadow is as long on its layer as with lighting.shadowsEnabled, under any camera. Real code on both sides: the
// layer's shift (PixiCustomLayers), and the map's (PixiLighting.writeFaceSun, sunMapTerms as _drawSunMap calls it, the
// volumes' terms as _drawVolumesInSunMap writes them).
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { Sun } from '../../src/core/sun.js';
import { PixiCustomLayers } from '../../src/render/pixi/customLayers.js';
import { PixiLighting } from '../../src/render/pixi/lighting.js';
import { sunMapTerms, sunProjectedShift, volumeShiftFromTerms } from '../../src/render/sunShadowMap.js';
import { cameraFloorScaleY, cameraHeightScaleY } from '../../src/util/cameraView.js';
import { SUN_DEFAULTS } from '../../src/util/configDefaults.js';

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);
const DEG = Math.PI / 180;

function bootSun(config = {}) {
  Sun.initializeStaged(new SharedArrayBuffer(Sun.BYTE_LENGTH));
  Sun.initFromConfig({ ...SUN_DEFAULTS, enabled: true, ...config });
}

beforeEach(() => Sun.unbind());
afterEach(() => Sun.unbind());

/** No camera, oblique by pitch, a floor alone (headlights), and two scales of their own (the LPC art's). */
const CAMERAS = [{}, { pitch: 47 }, { pitch: 30 }, { floorScaleY: 0.7 }, { floorScaleY: 0.736, heightScaleY: 0.752 }];

test("the layer moves a vertex by the shift the sun's map lands it by, at every hour and camera", () => {
  bootSun();
  for (const camera of CAMERAS) {
    const config = { camera };
    const g = cameraFloorScaleY(config);
    const hs = cameraHeightScaleY(config);
    const layers = new PixiCustomLayers({ config });
    const lighting = new PixiLighting({ _groundScaleY: g });
    for (let hour = 5; hour <= 19; hour += 0.25) {
      Sun.setTimeOfDay(hour);
      const layer = Array.from(layers._sunProjectedShift());
      lighting.writeFaceSun();
      const terms = sunMapTerms(lighting.faceSun, new Float32Array(4), Sun.shadowMaxLengthRatio);
      const map = Array.from(volumeShiftFromTerms(terms, hs, g, new Float32Array(4)).subarray(0, 2));
      assert.deepEqual(layer, map, `${JSON.stringify(camera)} at ${hour} h`);
    }
  }
});

test("a px of height lands as far as the sun's real elevation says, over the camera's heightScaleY", () => {
  const out = new Float32Array(2);
  // A flat floor at 45°: one px along the shadow a px of height.
  sunProjectedShift(45, 1, 0, 1, 1, 2, out);
  close(out[0], 1);
  close(out[1], 0);
  // Pitch 47: a screen px of height is 1 / cos 47 px of height, so the shadow along the screen is that much longer...
  const hs = Math.cos(47 * DEG);
  const g = Math.sin(47 * DEG);
  sunProjectedShift(45, 1, 0, g, hs, 2, out);
  close(out[0], 1 / hs);
  close(out[1], 0);
  // ...and towards the camera, the floor's y drawn g tall.
  sunProjectedShift(45, 0, 1, g, hs, 2, out);
  close(out[0], 0);
  close(out[1], g / hs);
  // At noon a vertex stays over its foot; near the horizon the shadow stops at the longest it is given.
  sunProjectedShift(90, 0, 1, 1, 1, 2, out);
  close(out[0], 0);
  close(out[1], 0);
  sunProjectedShift(2, 1, 0, 1, hs, 2, out);
  close(out[0], 2 / hs, 1e-5);
});

test("N-468: at 16 h and pitch 47 the layer's shadow is about 1.2 times what Sun.shadowLengthRatio made it", () => {
  bootSun();
  Sun.setTimeOfDay(16);
  const layers = new PixiCustomLayers({ config: { camera: { pitch: 47 } } });
  const [x, y] = layers._sunProjectedShift();
  const old = Sun.shadowLengthRatio; // the old shift's length (the direction is a unit vector)
  const ratio = Math.sqrt(x * x + y * y) / old;
  assert.ok(ratio > 1.18 && ratio < 1.23, `ratio ${ratio}`);
  // Along the same line on the screen as the old shift.
  close(x * Sun.shadowDirY - y * Sun.shadowDirX, 0, 1e-5);
  // Without a camera the two models nearly agree (cot 45° = 1 against the old 1.1).
  const flat = new PixiCustomLayers({ config: {} })._sunProjectedShift();
  close(Math.sqrt(flat[0] * flat[0] + flat[1] * flat[1]) / old, 1 / 1.1, 1e-3);
});

test('before the sun is bound, the layer moves nothing', () => {
  const shift = new PixiCustomLayers({ config: { camera: { pitch: 47 } } })._sunProjectedShift();
  assert.deepEqual(Array.from(shift), [0, 0]);
});
