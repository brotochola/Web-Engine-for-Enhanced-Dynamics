// DX-LIGHTOFFSET on a real Pixi worker: a light's offset turns with its entity and lands in the light data. The
// kernel's glow rows are held to the JS by preRenderEmitWasm.test.js, offsets included.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Transform } from '../../src/components/transform.js';
import { LightEmitter } from '../../src/components/lightEmitter.js';
import { lightDataTextureFloatCount } from '../../src/util/utils.js';
import { loadWorker } from '../bench/workerHarness.mjs';
import { Collider } from '../../src/components/collider.js';
import { MESH_POSE_FLOATS, bindMeshPoseList, createMeshPoseLists } from '../../src/util/meshPoseList.js';

const N = 8;
const MAX_LIGHTS = 4;

function bind() {
  Transform.active = new Uint8Array(N);
  Transform.x = new Float32Array(N);
  Transform.y = new Float32Array(N);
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

function light(e, x, y, rotation, offsetX, offsetY) {
  Transform.active[e] = 1;
  Transform.x[e] = x;
  Transform.y[e] = y;
  Transform.rotC[e] = Math.cos(rotation);
  Transform.rotS[e] = Math.sin(rotation);
  LightEmitter.active[e] = 1;
  LightEmitter.color[e] = 0xffffff;
  LightEmitter.radius[e] = 320;
  LightEmitter.offsetX[e] = offsetX;
  LightEmitter.offsetY[e] = offsetY;
}

async function uploaded(lights) {
  const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
  px.lightingEnabled = true;
  px._groundScaleY = 1;
  px._groundInvScaleY = 1;
  px.maxLights = MAX_LIGHTS;
  px.lighting.lightDataFloats = new Float32Array(lightDataTextureFloatCount(MAX_LIGHTS));
  px.lighting.lightDataSource = null;
  px.lighting.visibleLightsAll = lights.map((entityId) => ({ entityId, distSq: 0 }));
  px.lighting.visibleLightsAllCount = lights.length;
  px.lighting._stampLightCamera = () => {};
  px.lighting.applyLightingViewport = () => {};
  px.lighting.lightingShader = { resources: { uniforms: { uniforms: {}, update() {} } } };
  px.lighting.updateLighting();
  return px.lighting.lightDataFloats;
}

test('an offset of (10, 0) on an entity turned 90 degrees lands 10 px down from it', async () => {
  bind();
  light(0, 100, 200, Math.PI / 2, 10, 0);
  const d = await uploaded([0]);
  assert.ok(Math.abs(d[0] - 100) < 1e-4);
  assert.ok(Math.abs(d[1] - 210) < 1e-4);
});

test('an offset of (0, 10) turns the other way', async () => {
  bind();
  light(0, 100, 200, Math.PI / 2, 0, 10);
  const d = await uploaded([0]);
  assert.ok(Math.abs(d[0] - 90) < 1e-4);
  assert.ok(Math.abs(d[1] - 200) < 1e-4);
});

test('offset 0 leaves the entity position exactly, whatever its rotation', async () => {
  bind();
  light(0, 100.25, 200.5, 1.2345, 0, 0);
  const d = await uploaded([0]);
  assert.equal(d[0], Math.fround(100.25));
  assert.equal(d[1], Math.fround(200.5));
});

test('an unturned entity adds the offset as it is', async () => {
  bind();
  light(0, 100, 200, 0, 12, -5);
  const d = await uploaded([0]);
  assert.equal(d[0], 112);
  assert.equal(d[1], 195);
});

test('N-687: a light listed with the queue frame drawn is centred where pre-render drew it; one not listed at its Transform', async () => {
  // Pre-render lists each light's drawn pose with the queue frame (preRenderWorker _writeLightPoses); logic has moved the
  // Transform on to its next frame by the time Pixi packs the light data. The pool must stand with the sprite.
  bind();
  light(0, 100, 200, 0, 10, 0);
  light(1, 500, 200, 0, 0, 0);
  const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
  const lists = createMeshPoseLists(N);
  px._lightPoseLists = [bindMeshPoseList(lists[0], N), bindMeshPoseList(lists[1], N)];
  px._lightQueueStamp = new Int32Array(N);
  px._lightQueuePose = new Float32Array(N * MESH_POSE_FLOATS);
  // Queue frame 3 (buffer 0): light 0 drawn at (80, 190), turned a quarter; light 1 not in it (it came after the collect).
  const list = px._lightPoseLists[0];
  list.entity[0] = 0;
  list.pose.set([80, 190, 0, 1], 0);
  list.count[0] = 1;
  px._takeLightPoses(3);
  px.lightingEnabled = true;
  px._groundScaleY = 1;
  px._groundInvScaleY = 1;
  px.maxLights = MAX_LIGHTS;
  px.lighting.lightDataFloats = new Float32Array(lightDataTextureFloatCount(MAX_LIGHTS));
  px.lighting.lightDataSource = null;
  px.lighting.visibleLightsAll = [0, 1].map((entityId) => ({ entityId, distSq: 0 }));
  px.lighting.visibleLightsAllCount = 2;
  px.lighting._stampLightCamera = () => {};
  px.lighting.applyLightingViewport = () => {};
  px.lighting.lightingShader = { resources: { uniforms: { uniforms: {}, update() {} } } };
  px.lighting.updateLighting();
  const d = px.lighting.lightDataFloats;
  assert.deepEqual([d[0], d[1]], [80, 200], 'light 0: its drawn pose, its offset turned with it (not its Transform, 110, 200)');
  assert.deepEqual([d[4], d[5]], [500, 200], 'light 1: its Transform');
  // The next queue frame lists nothing: both from their Transforms.
  px._lightPoseLists[1].count[0] = 0;
  px._takeLightPoses(4);
  px.lighting.updateLighting();
  assert.deepEqual([d[0], d[1], d[4], d[5]], [110, 200, 500, 200]);
});
