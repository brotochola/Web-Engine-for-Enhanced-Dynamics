// config.lighting.groundScaleY and LightEmitter.elevation on a real Pixi worker: what updateLighting uploads, read
// back through the lighting shader's formula, is I / (I + h² + dx² + (dy / groundScaleY)²) with I = (radius / 10)².
// brightness scales the colour.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Transform } from '../../src/components/transform.js';
import { Collider } from '../../src/components/collider.js';
import { LightEmitter } from '../../src/components/lightEmitter.js';
import { GROUND_SCALE_Y_MIN, resolveGroundScaleY } from '../../src/util/lightRadius.js';
import { lightDataTextureFloatCount } from '../../src/util/utils.js';
import { loadWorker } from '../bench/workerHarness.mjs';

const N = 8;
const MAX_LIGHTS = 4;
const DISTANCE_SCALE = 1 / 1024;

function bindComponents() {
  Transform.active = new Uint8Array(N);
  Transform.x = new Float32Array(N);
  Transform.y = new Float32Array(N);
  Transform.z = new Float32Array(N);
  Transform.rotC = new Float32Array(N).fill(1);
  Transform.rotS = new Float32Array(N);
  Collider.visualRange = new Float32Array(N);
  LightEmitter.active = new Uint8Array(N);
  LightEmitter.color = new Uint32Array(N);
  LightEmitter.radius = new Float32Array(N);
  LightEmitter.brightness = new Float32Array(N).fill(1);
  LightEmitter.elevation = new Float32Array(N);
  // DX-SPOT: no cone (coneCos below every cosine).
  LightEmitter.coneCos = new Float32Array(N).fill(-2);
  LightEmitter.coneInvSpan = new Float32Array(N);
  LightEmitter.dirC = new Float32Array(N).fill(1);
  LightEmitter.dirS = new Float32Array(N);
  LightEmitter.offsetX = new Float32Array(N);
  LightEmitter.offsetY = new Float32Array(N);
}

function light(e, x, y, radius, color, { offsetY = 0, elevation = 0, brightness = 1, z = 0 } = {}) {
  Transform.active[e] = 1;
  Transform.x[e] = x;
  Transform.y[e] = y;
  Transform.z[e] = z;
  LightEmitter.active[e] = 1;
  LightEmitter.color[e] = color;
  LightEmitter.radius[e] = radius;
  LightEmitter.brightness[e] = brightness;
  LightEmitter.elevation[e] = elevation;
  LightEmitter.offsetY[e] = offsetY;
}

/** A Pixi worker with just enough lighting state for updateLighting (no GPU: the upload is skipped). */
async function lightingWorker(groundScaleY, lights) {
  const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
  px.lightingEnabled = true;
  px._groundScaleY = resolveGroundScaleY(groundScaleY);
  px._groundInvScaleY = 1 / px._groundScaleY;
  px.maxLights = MAX_LIGHTS;
  px.lighting.lightDataFloats = new Float32Array(lightDataTextureFloatCount(MAX_LIGHTS));
  px.lighting.lightDataSource = null;
  px.lighting.visibleLightsAll = lights.map((entityId) => ({ entityId, distSq: 0 }));
  px.lighting.visibleLightsAllCount = lights.length;
  px.lighting._stampLightCamera = () => {};
  px.lighting.applyLightingViewport = () => {};
  px.lighting.lightingShader = { resources: { uniforms: { uniforms: {}, update() {} } } };
  return px;
}

/** lightingBasic's loop for one light and one fragment at world (wx, wy): the red channel it adds. */
function shadeRed(px, slot, wx, wy) {
  const d = px.lighting.lightDataFloats;
  const lx = d[slot * 4];
  const ly = d[slot * 4 + 1];
  const intensity = d[slot * 4 + 2];
  const red = d[MAX_LIGHTS * 4 + slot * 4];
  const fy = Math.fround(wy * Math.fround(px._groundInvScaleY)); // fragWorld.y *= uGroundInvScaleY
  const dx = (wx - lx) * DISTANCE_SCALE;
  const dy = (fy - ly) * DISTANCE_SCALE;
  const i = intensity * DISTANCE_SCALE * DISTANCE_SCALE;
  return red * (i / (i + dx * dx + dy * dy));
}

function expected(intensity, h, dx, dy, groundScaleY) {
  const fy = dy / groundScaleY;
  return intensity / (intensity + h * h + dx * dx + fy * fy);
}

test('groundScaleY: a positive number up to 1, clamped below; anything else is 1', () => {
  assert.equal(resolveGroundScaleY(undefined), 1);
  assert.equal(resolveGroundScaleY(null), 1);
  assert.equal(resolveGroundScaleY('iso'), 1);
  assert.equal(resolveGroundScaleY(0), 1);
  assert.equal(resolveGroundScaleY(-0.5), 1);
  assert.equal(resolveGroundScaleY(2), 1);
  assert.equal(resolveGroundScaleY(0.5), 0.5);
  assert.equal(resolveGroundScaleY('0.7'), 0.7);
  assert.equal(resolveGroundScaleY(0.001), GROUND_SCALE_Y_MIN);
});

test('a floor light uploads I = (radius / 10)² and its colour untouched; offsetY -30 raises it 30 px', async () => {
  bindComponents();
  light(0, 100, 200, 1400, 0xff8040, { offsetY: -30 });
  const px = await lightingWorker(undefined, [0]);
  px.lighting.updateLighting();
  const d = px.lighting.lightDataFloats;
  assert.deepEqual(Array.from(d.subarray(0, 3)), [100, 170, 19600]);
  assert.deepEqual(Array.from(d.subarray(MAX_LIGHTS * 4, MAX_LIGHTS * 4 + 3)), [1, Math.fround(0x80 / 255), Math.fround(0x40 / 255)]);
});

test('the uploaded light shades I / (I + h² + dx² + (dy / groundScaleY)²) through the lighting shader', async () => {
  bindComponents();
  light(0, 300, 400, 1400, 0xff0000, { elevation: 110 });
  light(1, -50, 80, 950, 0xff0000, { offsetY: -25 });
  const g = 0.5;
  const px = await lightingWorker(g, [0, 1]);
  px.lighting.updateLighting();
  for (const [slot, e] of [[0, 0], [1, 1]]) {
    const lx = Transform.x[e];
    const ly = Transform.y[e] + LightEmitter.offsetY[e];
    const I = (LightEmitter.radius[e] * LightEmitter.radius[e]) / 100;
    const h = LightEmitter.elevation[e];
    for (const [dx, dy] of [[0, 0], [120, 0], [0, 60], [-200, -35], [500, 250]]) {
      const got = shadeRed(px, slot, lx + dx, ly + dy);
      const want = expected(I, h, dx, dy, g);
      assert.ok(Math.abs(got - want) < 2e-5, `light ${e} at (${dx}, ${dy}): ${got} vs ${want}`);
    }
  }
});

test('DX-WORLD3D 1d: a light shines from its elevation over its entity\'s z: elevation 40 at z 70 uploads what 110 at z 0 does', async () => {
  bindComponents();
  light(0, 300, 400, 1400, 0xff0000, { elevation: 110 });
  const flat = await lightingWorker(0.5, [0]);
  flat.lighting.updateLighting();
  const want = Array.from(flat.lighting.lightDataFloats);
  bindComponents();
  light(0, 300, 400, 1400, 0xff0000, { elevation: 40, z: 70 });
  const raised = await lightingWorker(0.5, [0]);
  raised.lighting.updateLighting();
  assert.deepEqual(Array.from(raised.lighting.lightDataFloats), want);
});

test('the pool is an ellipse: R across matches R * groundScaleY up and down', async () => {
  bindComponents();
  light(0, 0, 0, 1000, 0xff0000);
  const g = 0.6;
  const px = await lightingWorker(g, [0]);
  px.lighting.updateLighting();
  const across = shadeRed(px, 0, 250, 0);
  const down = shadeRed(px, 0, 0, 250 * g);
  const up = shadeRed(px, 0, 0, -250 * g);
  assert.ok(Math.abs(across - down) < 1e-6 && Math.abs(across - up) < 1e-6, `${across} ${down} ${up}`);
  assert.ok(shadeRed(px, 0, 0, 250) < across, 'R straight down is farther away on the floor');
});

test('elevation lowers the peak to I / (I + h²) and keeps the far field', async () => {
  bindComponents();
  light(0, 0, 0, 1400, 0xff0000, { elevation: 110 });
  light(1, 0, 0, 1400, 0xff0000);
  const px = await lightingWorker(1, [0, 1]);
  px.lighting.updateLighting();
  const raisedPeak = shadeRed(px, 0, 0, 0);
  assert.ok(Math.abs(raisedPeak - 19600 / (19600 + 110 * 110)) < 1e-6);
  assert.ok(Math.abs(shadeRed(px, 1, 0, 0) - 1) < 1e-6, 'a floor light peaks at 1');
  const far = 1000;
  const ratio = shadeRed(px, 0, far, 0) / shadeRed(px, 1, far, 0);
  assert.ok(ratio > 0.98 && ratio < 1, `far away the two match (${ratio})`);
});

test('brightness scales the uploaded colour and nothing else', async () => {
  bindComponents();
  light(0, 100, 200, 1000, 0xff8040, { brightness: 0.5 });
  light(1, 100, 200, 1000, 0xff8040);
  const px = await lightingWorker(undefined, [0, 1]);
  px.lighting.updateLighting();
  const d = px.lighting.lightDataFloats;
  assert.deepEqual(Array.from(d.subarray(0, 3)), Array.from(d.subarray(4, 7)), 'position and I');
  for (let c = 0; c < 3; c++) {
    assert.equal(d[MAX_LIGHTS * 4 + c], Math.fround(d[MAX_LIGHTS * 4 + 4 + c] * 0.5));
  }
});
