// LW-7 (docs/internal/LIGHTING_WORKER_PLAN.md): Pixi's light preparation before its queue wait. On a copy of the real
// Pixi worker (tests/bench/workerHarness.mjs):
// - the light data packed apart from the light pass's uniforms (PixiLighting.prepareLightData, then
//   writeLightPassUniforms) is updateLighting's, bit for bit, and nothing goes to the GPU before the uniforms;
// - the lights' cull takes a margin (computeVisibleLights).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Collider } from '../../src/components/collider.js';
import { LightEmitter } from '../../src/components/lightEmitter.js';
import { Transform } from '../../src/components/transform.js';
import { Query } from '../../src/core/query.js';
import { lightDataTextureFloatCount } from '../../src/util/utils.js';
import { cloneWorker, loadWorker } from '../bench/workerHarness.mjs';

const N = 6;
const MAX_LIGHTS = 8;

/** Six lights: a cone among them, one raised, colours apart. */
function lights() {
  LightEmitter.initializeArrays(new SharedArrayBuffer(LightEmitter.getBufferSize(N)), N);
  Transform.active = new Uint8Array(N).fill(1);
  Transform.x = new Float32Array([100, 300, 520, 40, 700, 260]);
  Transform.y = new Float32Array([100, 300, 80, 410, 520, 600]);
  Transform.z = new Float32Array([0, 0, 12, 0, 0, 0]);
  Transform.rotC = new Float32Array([1, 0, 1, 1, 0.6, 1]);
  Transform.rotS = new Float32Array([0, 1, 0, 0, 0.8, 0]);
  Collider.visualRange = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    LightEmitter.active[i] = 1;
    LightEmitter.brightness[i] = 1;
    LightEmitter.resetCone(i);
    LightEmitter.radius[i] = 120 + 40 * i;
    LightEmitter.color[i] = 0x203040 * (i + 1);
  }
  LightEmitter.elevation[2] = 30;
  new LightEmitter(1).coneAngle = Math.PI / 3;
}

/**
 * A copy of Pixi's worker whose light pass is a uniform object: its camera, canvas and light data texture as the pass
 * keeps them, the uploads counted (columns sent), `visible` the lights in view.
 */
async function pixiLights(visible, lastLive = -1) {
  const px = cloneWorker(await loadWorker('pixiWorker.js', 'pixiRenderer'));
  px.lightingEnabled = true;
  px._groundScaleY = 0.5;
  px._groundInvScaleY = 2;
  px.maxLights = MAX_LIGHTS;
  px._renderZoom = 1.25;
  px._renderCameraX = 10;
  px._renderCameraY = 20;
  px._renderCameraRot = 0;
  px.canvasWidth = 800;
  px.canvasHeight = 600;
  px._sunMapOn = false;
  const l = px.lighting;
  l.lightDataFloats = new Float32Array(lightDataTextureFloatCount(MAX_LIGHTS)).fill(7);
  l.lightDataLive = lastLive;
  l.lightDataSource = {};
  l.lightConeCosSeen = new Float32Array(0);
  l.visibleLightsAll = visible.map((entityId) => ({ entityId, distSq: 0 }));
  l.visibleLightsAllCount = visible.length;
  const uploads = [];
  l._uploadLightDataTexture = (columns) => {
    uploads.push({ columns, data: l.lightDataFloats.slice() });
    return true;
  };
  const cameras = [];
  l._stampLightCamera = (u, x, y, zoom) => cameras.push([x, y, zoom]);
  l.applyLightingViewport = (w, h) => cameras.push([w, h]);
  l.lightingShader = { resources: { uniforms: { uniforms: { uConeCount: -1 }, update() {} } } };
  return { px, l, uploads, cameras };
}

test('LW-7: the light data packed apart from the pass\'s uniforms is updateLighting\'s, bit for bit; nothing goes up before the uniforms', async () => {
  lights();
  for (const [visible, lastLive] of [[[0, 1, 2, 3, 4, 5], -1], [[2, 1], 5], [[4, 0, 1], 3]]) {
    const whole = await pixiLights(visible, lastLive);
    whole.l.updateLighting(false);
    const halves = await pixiLights(visible, lastLive);
    halves.l.prepareLightData();
    assert.equal(halves.uploads.length, 0, 'packed: nothing sent up');
    assert.equal(halves.cameras.length, 0, 'nor the camera');
    assert.equal(halves.l.lightingShader.resources.uniforms.uniforms.uConeCount, -1, 'nor a uniform');
    assert.equal(halves.l.lightsPacked, visible.length);
    halves.l.writeLightPassUniforms(true);
    assert.equal(whole.uploads.length, 1, 'updateLighting sends it up once');
    assert.equal(whole.uploads[0].data[0], Transform.x[visible.includes(1) ? 1 : visible[0]], 'the first slot\'s light');
    assert.deepEqual(halves.l.lightDataFloats, whole.l.lightDataFloats, `lights ${visible}: the light data`);
    assert.deepEqual(halves.uploads, whole.uploads, 'the same columns sent, with the same bytes');
    assert.deepEqual(halves.cameras, whole.cameras, 'the camera and the viewport');
    assert.equal(halves.l.lightDataLive, whole.l.lightDataLive);
    assert.equal(halves.l.lightingShader.resources.uniforms.uniforms.uConeCount,
      whole.l.lightingShader.resources.uniforms.uniforms.uConeCount, 'the cone lights');
    assert.equal(whole.l.lightingShader.resources.uniforms.uniforms.uConeCount, visible.includes(1) ? 1 : 0);
  }
});

test('LW-7: the lights\' cull grows by its margin on each side', async () => {
  lights();
  const { px, l } = await pixiLights([]);
  // The view: x 10..650, y 20..500 (800 x 600 at zoom 1.25); the lights from the query (no list of Pixi's).
  px.lighting.visibleLightsData = null;
  const savedQuery = Query.queryActiveEntities;
  Query.queryActiveEntities = () => Uint32Array.of(0, 3, 5);
  try {
    // Lights 0 (reach 120), 3 (240) and 5 (320), each moved out of the view.
    Transform.x[3] = 10 - 240 - 20; // its reach ends 20 px left of the view
    Transform.y[5] = 500 + 320 + 40; // 40 px below it
    Transform.x[0] = 650 + 120 + 10; // 10 px right of it
    const ids = () => Array.from({ length: l.visibleLightsAllCount }, (_, i) => l.visibleLightsAll[i].entityId).sort();
    l.computeVisibleLights();
    assert.deepEqual(ids(), [], 'none in view');
    l.computeVisibleLights(32);
    assert.deepEqual(ids(), [0, 3], 'the two within 32 px');
    l.computeVisibleLights(48);
    assert.deepEqual(ids(), [0, 3, 5]);
  } finally {
    Query.queryActiveEntities = savedQuery;
  }
});
