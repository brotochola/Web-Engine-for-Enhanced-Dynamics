// N-212: a lamp near the cut of maxShadowCastingLights fades its map shadow too. Pre-render publishes each stamp light's
// fade beside its id (a light slot's stampLightFade); a real Pixi worker reads it with the lamp's tile and writes it in
// the light data's fourth row (1 for every other light), which lightingBasic's lampVisibility takes.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Transform } from '../../src/components/transform.js';
import { Collider } from '../../src/components/collider.js';
import { LightEmitter } from '../../src/components/lightEmitter.js';
import { lightDataTextureFloatCount } from '../../src/util/utils.js';
import { gpuQueueCaps } from '../../src/render/gpuQueueLayout.js';
import {
  LIGHT_HDR_STAMP, LIGHT_HDR_STAMP_LIGHTS, computeLightSlotBytes, createLightSlotViews,
} from '../../src/render/lightSlots.js';
import { loadWorker } from '../bench/workerHarness.mjs';
import { LAMP_SPAN_SPARE, lampRectCode, lampSpan, lampSpanStep } from '../../src/render/lampShadowMap.js';

const N = 4;
const MAX_LIGHTS = 4;

function world() {
  LightEmitter.initializeArrays(new SharedArrayBuffer(LightEmitter.getBufferSize(N)), N);
  for (let i = 0; i < N; i++) {
    LightEmitter.brightness[i] = 1;
    LightEmitter.resetCone(i);
  }
  Transform.active = new Uint8Array(N).fill(1);
  Transform.x = new Float32Array([100, 300, 0, 0]);
  Transform.y = new Float32Array([100, 300, 0, 0]);
  Transform.rotC = new Float32Array([1, 1, 1, 1]);
  Transform.rotS = new Float32Array(N);
  Transform.z = new Float32Array(N);
  Collider.visualRange = new Float32Array(N);
  LightEmitter.active.fill(1);
  LightEmitter.radius.set([400, 400, 0, 0]);
  LightEmitter.color.set([0xffffff, 0xffffff, 0, 0]);
  // Both raised (a lamp needs a height for a tile's tag).
  LightEmitter.elevation.set([80, 80, 0, 0]);
}

// LW-3: the stamp lights' ids and fades left the GPU queue with the rest of the shadow rows, for a light slot.
test('N-212: a light slot holds a fade a stamp light, after every other region', () => {
  const caps = gpuQueueCaps(64, { enabled: true, shadows: true, maxLights: 16, maxShadowCastingLights: 8 });
  const bytes = computeLightSlotBytes(caps);
  const views = createLightSlotViews(new SharedArrayBuffer(bytes), caps, 0);
  assert.equal(views.stampLightFade.length, 8);
  assert.equal(bytes, (views.byteLength + 63) & ~63, 'the slot\'s regions, on whole cache lines');
  const fadeEnd = views.stampLightFade.byteOffset + views.stampLightFade.byteLength;
  assert.equal(fadeEnd, views.byteLength, 'last, so the regions before it stay where they were');
});

test('N-212: Pixi writes a lamp\'s fade in its fourth row, 1 for a light without a tile', async () => {
  world();
  const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
  px.lightingEnabled = true;
  px._groundScaleY = 1;
  px._groundInvScaleY = 1;
  px.maxLights = MAX_LIGHTS;
  px.lighting.faceIdsOn = false;
  // Pre-render's stamp lights this frame: light 1 has tile 0 and fades at 0.25.
  const caps = gpuQueueCaps(64, { enabled: true, shadows: true, maxLights: 16, maxShadowCastingLights: 4 });
  const slot = createLightSlotViews(new SharedArrayBuffer(computeLightSlotBytes(caps)), caps, 0);
  slot.stampLightIds[0] = 1;
  slot.stampLightFade[0] = 0.25;
  slot.header[LIGHT_HDR_STAMP_LIGHTS] = 1;
  // A caster stamped for it (OL-5: without a stamp row or a volume a lamp takes no tile).
  slot.header[LIGHT_HDR_STAMP] = 1;
  px._lightRead = slot;
  px.lampMap._uploadTiles = () => {};
  px.lampMap.readTiles();
  assert.equal(px.lighting.lampTileOf[1], 0);
  assert.equal(px.lighting.lampFadeOf[1], 0.25);
  assert.equal(px.lighting.lampFadeOf[0], 1);

  px.lighting.lightDataFloats = new Float32Array(lightDataTextureFloatCount(MAX_LIGHTS));
  px.lighting.lightDataSource = null;
  px.lighting.visibleLightsAll = [{ entityId: 0, distSq: 0 }, { entityId: 1, distSq: 0 }];
  px.lighting.visibleLightsAllCount = 2;
  px.lighting._stampLightCamera = () => {};
  px.lighting.applyLightingViewport = () => {};
  px.lighting.lightingShader = { resources: { uniforms: { uniforms: { uConeCount: 0 }, update() {} } } };
  px.lighting.updateLighting();
  const d = px.lighting.lightDataFloats;
  const slotOf = (x) => (d[0] === x ? 0 : 1);
  const lamp = slotOf(300);
  const plain = 1 - lamp;
  // E-551: the tag carries the tile's rect (lampRectCode): tile 0 at the atlas's corner, 256 texels a half.
  assert.equal(d[lamp * 4 + 3], -(lampRectCode(0, 0, 256) + 1), 'the lamp\'s tag: -(its rect\'s code + 1)');
  assert.equal(d[MAX_LIGHTS * 12 + lamp * 4], 0.25, 'its fade in the fourth row');
  assert.equal(d[MAX_LIGHTS * 12 + plain * 4], 1, 'a light without a tile: 1');
  // E-409: its shadows' reach in the fourth row's y, minus its radius (no shadowRange under it); 0 for a light without a
  // tile (the light pass reads it for a lamp with a tile only).
  assert.equal(d[MAX_LIGHTS * 12 + lamp * 4 + 1], -400, 'minus its radius');
  assert.equal(d[MAX_LIGHTS * 12 + plain * 4 + 1], 0);
  // A shadowRange under its radius: that range, positive (its shadows fade out over its last fifth).
  LightEmitter.shadowRange[1] = 150;
  px.lighting.updateLighting();
  assert.equal(d[MAX_LIGHTS * 12 + lamp * 4 + 1], 150);
  LightEmitter.shadowRange[1] = 0;

  // The next frame, the lamp out of the cut's band: back to 1.
  slot.stampLightFade[0] = 1;
  px.lampMap.readTiles();
  px.lighting.updateLighting();
  assert.equal(d[MAX_LIGHTS * 12 + lamp * 4], 1);

  // lighting.lampShadowAlpha: its shadows take out that share of its light (the fade times it); a light without a tile
  // keeps 1.
  px.lighting.lampShadowAlpha = 0.6;
  slot.stampLightFade[0] = 0.5;
  px.lampMap.readTiles();
  px.lighting.updateLighting();
  assert.equal(d[MAX_LIGHTS * 12 + lamp * 4], Math.fround(0.5 * 0.6));
  assert.equal(d[MAX_LIGHTS * 12 + plain * 4], 1);
});

test('N-212: a light that loses its tile goes back to fade 1', async () => {
  world();
  const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
  const caps = gpuQueueCaps(64, { enabled: true, shadows: true, maxLights: 16, maxShadowCastingLights: 4 });
  const slot = createLightSlotViews(new SharedArrayBuffer(computeLightSlotBytes(caps)), caps, 0);
  slot.stampLightIds[0] = 1;
  slot.stampLightFade[0] = 0.5;
  slot.header[LIGHT_HDR_STAMP_LIGHTS] = 1;
  slot.header[LIGHT_HDR_STAMP] = 1;
  px._lightRead = slot;
  px.lampMap._uploadTiles = () => {};
  px.lampMap.readTiles();
  assert.equal(px.lighting.lampFadeOf[1], 0.5);
  slot.stampLightIds[0] = 0;
  slot.stampLightFade[0] = 0.75;
  px.lampMap.readTiles();
  assert.equal(px.lighting.lampTileOf[1], -1);
  assert.equal(px.lighting.lampFadeOf[1], 1);
  assert.equal(px.lighting.lampFadeOf[0], 0.75);
});

test('E-593: a lamp\'s tile spans its reach by steps of 1 / sqrt(2), the smallest that holds the farthest floor in view', () => {
  assert.equal(lampSpanStep(400, 900, 0), 0, 'a reach that ends within the view is whole');
  assert.equal(lampSpan(400, 0), 400);
  assert.equal(lampSpanStep(0, 900, 0), 0);
  assert.equal(lampSpanStep(400, NaN, 0), 0, 'no camera yet');
  for (const reach of [1300, 2400, 20000]) {
    const step = lampSpanStep(reach, 900, 0);
    const span = lampSpan(reach, step);
    assert.ok(span >= 900 * LAMP_SPAN_SPARE - 1e-9, `reach ${reach}: the span ${span} holds the view with its spare`);
    assert.ok(span < 900 * LAMP_SPAN_SPARE * Math.SQRT2 + 1e-9 || step === 0, `reach ${reach}: and no more than a step past it`);
  }
  // A camera that moves a little back and forth over an edge keeps the step; one that needs more floor takes it at once.
  const step = lampSpanStep(2400, 900, 0);
  const edge = lampSpan(2400, step);
  assert.equal(lampSpanStep(2400, edge - 1, step), step, 'still holds it: kept');
  assert.equal(lampSpanStep(2400, edge + 1, step), step - 1, 'no longer: a wider one at once');
  assert.equal(lampSpanStep(2400, edge - 1, step - 1), step - 1, 'just within the smaller one: not yet');
  assert.equal(lampSpanStep(2400, edge / LAMP_SPAN_SPARE - 1, step - 1), step, 'with its spare: taken');
});

test('E-593: a lamp whose reach is much wider than the view spans the floor in view, and its fourth row says by how much', async () => {
  world();
  LightEmitter.radius[1] = 20000;
  const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
  px.canvasWidth = 800;
  px.canvasHeight = 600;
  px._renderZoom = 1;
  px._renderCameraX = 0;
  px._renderCameraY = 0;
  px._groundInvScaleY = 1;
  const caps = gpuQueueCaps(64, { enabled: true, shadows: true, maxLights: 16, maxShadowCastingLights: 4 });
  const slot = createLightSlotViews(new SharedArrayBuffer(computeLightSlotBytes(caps)), caps, 0);
  slot.stampLightIds.set([1, 0]);
  slot.stampLightFade.set([0.5, 1]);
  slot.header[LIGHT_HDR_STAMP_LIGHTS] = 2;
  slot.header[LIGHT_HDR_STAMP] = 1;
  px._lightRead = slot;
  px.lampMap._uploadTiles = () => {};
  px.lampMap.readTiles();
  const step = px.lighting.lampSpanOf[1];
  const span = px.lampMap.tileData[3];
  assert.ok(step > 0);
  assert.equal(span, Math.fround(lampSpan(20000, step)));
  // The farthest corner of the view from the lamp at (300, 300).
  assert.ok(span > Math.hypot(500, 300) && span < 1500, `the span ${span}`);
  assert.equal(px.lampMap.tileData[7], 400, 'the lamp whose reach ends within the view: its reach');
  assert.equal(px.lighting.lampSpanOf[0], 0);

  px.lighting.lampShadowAlpha = 1;
  const data = new Float32Array(lightDataTextureFloatCount(MAX_LIGHTS));
  px.lighting.packLightData(2, [{ entityId: 0 }, { entityId: 1 }], new Float32Array(2).fill(-2), 0, data,
    MAX_LIGHTS * 4, MAX_LIGHTS * 8, 1, null);
  const row3 = MAX_LIGHTS * 12;
  assert.equal(data[row3], 1, 'a whole reach: its fade alone');
  assert.equal(data[row3 + 4], 0.5 + 2 * step, 'its fade plus twice its step');
  assert.equal(data[row3 + 5], -20000, 'the shadows still end at the reach');
});
