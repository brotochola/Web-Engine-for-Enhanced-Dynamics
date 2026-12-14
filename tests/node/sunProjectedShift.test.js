// N-468: a sunProjected layer (the volumes' layer, without shadow maps) moves a vertex where the sun's map lands it, so a
// volume's shadow is as long on its layer as with lighting.shadows, under any camera. Real code on both sides: the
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
const CAMERAS = [{}, { pitch: 0.82 }, { pitch: Math.PI / 6 }, { floorScaleY: 0.7 }, { floorScaleY: 0.736, heightScaleY: 0.752 }];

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
  sunProjectedShift(Math.PI / 4, 1, 0, 1, 1, 2, out);
  close(out[0], 1);
  close(out[1], 0);
  // Pitch 47: a screen px of height is 1 / cos 47 px of height, so the shadow along the screen is that much longer...
  const hs = Math.cos(47 * DEG);
  const g = Math.sin(47 * DEG);
  sunProjectedShift(Math.PI / 4, 1, 0, g, hs, 2, out);
  close(out[0], 1 / hs);
  close(out[1], 0);
  // ...and towards the camera, the floor's y drawn g tall.
  sunProjectedShift(Math.PI / 4, 0, 1, g, hs, 2, out);
  close(out[0], 0);
  close(out[1], g / hs);
  // At noon a vertex stays over its foot; near the horizon the shadow stops at the longest it is given.
  sunProjectedShift(Math.PI / 2, 0, 1, 1, 1, 2, out);
  close(out[0], 0);
  close(out[1], 0);
  sunProjectedShift(2 * DEG, 1, 0, 1, hs, 2, out);
  close(out[0], 2 / hs, 1e-5);
});

test("N-468: Sun.shadowLengthRatio is the length the sun's map draws, and the layer's shift without a camera", () => {
  for (const shadowMaxLengthRatio of [2, 1.5]) {
    bootSun({ shadowMaxLengthRatio });
    const lighting = new PixiLighting({ _groundScaleY: 1 });
    const flat = new PixiCustomLayers({ config: {} });
    let capped = 0;
    for (let hour = 5; hour <= 19; hour += 0.25) {
      Sun.setTimeOfDay(hour);
      lighting.writeFaceSun();
      const terms = sunMapTerms(lighting.faceSun, new Float32Array(4), Sun.shadowMaxLengthRatio);
      const map = Math.sqrt(terms[0] * terms[0] + terms[1] * terms[1]);
      const ratio = Sun.shadowLengthRatio;
      close(ratio, map, 1e-6 * Math.max(1, map));
      const [x, y] = flat._sunProjectedShift();
      close(Math.sqrt(x * x + y * y), ratio, 1e-6 * Math.max(1, map));
      if (ratio === Math.fround(shadowMaxLengthRatio)) capped++;
    }
    assert.ok(capped > 0, 'a low sun casts the longest shadow it is given');
    Sun.setTimeOfDay(12);
    close(Sun.shadowLengthRatio, 0);
    Sun.elevation = Math.PI / 4;
    close(Sun.shadowLengthRatio, 1);
    Sun.elevation = Math.PI / 3;
    close(Sun.shadowLengthRatio, 1 / Math.tan(Math.PI / 3));
    Sun.unbind();
  }
});

test('before the sun is bound, the layer moves nothing', () => {
  const shift = new PixiCustomLayers({ config: { camera: { pitch: 0.82 } } })._sunProjectedShift();
  assert.deepEqual(Array.from(shift), [0, 0]);
});
