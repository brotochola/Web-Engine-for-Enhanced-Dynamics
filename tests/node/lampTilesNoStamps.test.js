// OL-5: a lamp's tile in the lamps' map came from the ids pre-render publishes, and it published them only in a frame with
// a stamp row (a sprite caster stamped for some lamp). A scene whose only casters in the lamps' reach are volumes (a
// street of houses with nobody near) gave no lamp a tile, and the houses cast no lamp shadow at all. On real workers:
// the shadows' pack (pre-render's until LW-6, the lighting worker's since) names and orders the casting lamps without a
// stamp row; Pixi gives them tiles when a stamp row or a casting
// volume is there, and no tile with neither (an empty tile is read by every pixel of its lamp).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Transform } from '../../src/components/transform.js';
import { Collider } from '../../src/components/collider.js';
import { LightEmitter } from '../../src/components/lightEmitter.js';
import { Query } from '../../src/core/query.js';
import { gpuQueueCaps } from '../../src/render/gpuQueueLayout.js';
import {
  LIGHT_HDR_STAMP, LIGHT_HDR_STAMP_LIGHTS, computeLightSlotBytes, createLightSlotViews,
} from '../../src/render/lightSlots.js';
import { cameraFloorScaleY } from '../../src/util/cameraView.js';
import { loadWorker } from '../bench/workerHarness.mjs';

const N = 4;
const CAST_LIGHTS = 2;

/** Three raised lamps at 300, 40 and 150 px from the view's centre (400, 300), and an entity that is no light. */
function world() {
  LightEmitter.initializeArrays(new SharedArrayBuffer(LightEmitter.getBufferSize(N)), N);
  for (let i = 0; i < N; i++) {
    LightEmitter.brightness[i] = 1;
    LightEmitter.resetCone(i);
  }
  Transform.active = new Uint8Array(N).fill(1);
  Transform.x = new Float32Array([700, 440, 250, 0]);
  Transform.y = new Float32Array([300, 300, 300, 0]);
  Transform.z = new Float32Array(N);
  Transform.rotC = new Float32Array(N).fill(1);
  Transform.rotS = new Float32Array(N);
  Collider.visualRange = new Float32Array(N);
  LightEmitter.active.set([1, 1, 1, 0]);
  LightEmitter.radius.set([200, 200, 200, 0]);
  LightEmitter.castShadows.set([1, 1, 1, 0]);
  LightEmitter.elevation.set([80, 80, 80, 0]);
}

/** LW-3: a light slot (the shadow rows' place since they left the GPU queue) for this scene's caps. */
function queue() {
  const caps = gpuQueueCaps(64, { enabled: true, shadows: true, maxLights: 16, maxShadowCastingLights: CAST_LIGHTS });
  return { caps, views: createLightSlotViews(new SharedArrayBuffer(computeLightSlotBytes(caps)), caps, 0) };
}

/**
 * The lighting worker's shadows' pack (LW-2: a ShadowPack; pre-render's until LW-6) ready to choose its casting lamps: what
 * its bind gives it from a scene
 * with shadows (no lighting.shadowResolution: 0.25), and a frame's camera and canvas.
 */
async function preRender() {
  const worker = await loadWorker('lightingWorker.js', 'lightingWorker');
  const pre = worker._shadowPack;
  pre._floorScaleY = cameraFloorScaleY({ ...(worker.config || {}), lighting: {} });
  pre._shadowResolution = 0.25;
  pre._queryLightEmitter = 1;
  pre._stampLights = Array.from({ length: N }, () => ({
    id: 0, x: NaN, y: NaN, intensity: NaN, rangeSq: NaN, sqrtI: NaN, distSq: NaN, maxShadows: 0,
    coneDirX: NaN, coneDirYW: NaN, coneCos: NaN, coneInvSpan: NaN, invG2: NaN, shade: NaN, fade: NaN,
  }));
  pre.input.camera.set([1, 0, 0, 0]);
  pre.input.canvas[0] = 800;
  pre.input.canvas[1] = 600;
  pre.maxShadowCastingLights = CAST_LIGHTS;
  return pre;
}

async function withLights(run) {
  const savedActive = Query.queryActiveEntities;
  const savedFrame = Query.queryPublishedFrame;
  Query.queryActiveEntities = () => Uint32Array.from([0, 1, 2]);
  Query.queryPublishedFrame = () => 1;
  try {
    await run();
  } finally {
    Query.queryActiveEntities = savedActive;
    Query.queryPublishedFrame = savedFrame;
  }
}

test('OL-5: the shadows\' pack names the casting lamps in a frame with no stamp row, the nearest first', async () => {
  world();
  await withLights(async () => {
    const pre = await preRender();
    const { caps, views } = queue();
    pre.gpuQueueCaps = caps;
    // No sun caster: nothing to stamp.
    const stamped = pre._stampAgainstSun(views, views.sun, 0, 0, 0, 1);
    assert.equal(stamped, 0);
    const named = pre._writeStampLightIds(views, stamped);
    assert.equal(named, CAST_LIGHTS, 'as many as lighting.maxShadowCastingLights keeps');
    assert.deepEqual(Array.from(views.stampLightIds.subarray(0, named)), [1, 2], 'the two nearest the view\'s centre, in order');
    // N-212: the kept ones fade towards the first light left out (300 px away): the one at 150 px is whole, as the nearest.
    assert.equal(views.stampLightFade[0], 1);
    assert.equal(views.stampLightFade[1], 1);
  });
});

test('OL-5: a lamp near the cut fades in a frame with no stamp row too', async () => {
  world();
  // The second nearest at 280 px, the first left out at 300: inside the band of 60 px before the cut.
  Transform.x[2] = 120;
  await withLights(async () => {
    const pre = await preRender();
    const { caps, views } = queue();
    pre.gpuQueueCaps = caps;
    const named = pre._writeStampLightIds(views, pre._stampAgainstSun(views, views.sun, 0, 0, 0, 1));
    assert.equal(named, CAST_LIGHTS);
    assert.deepEqual(Array.from(views.stampLightIds.subarray(0, named)), [1, 2]);
    assert.equal(views.stampLightFade[0], 1);
    assert.ok(Math.abs(views.stampLightFade[1] - 20 / 60) < 1e-5, `fade ${views.stampLightFade[1]}`);
  });
});

test('OL-5: Pixi gives the named lamps tiles for a stamp row or a casting volume, and none with neither', async () => {
  world();
  const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
  const { views: slot } = queue();
  slot.stampLightIds[0] = 1;
  slot.stampLightIds[1] = 2;
  slot.stampLightFade[0] = 1;
  slot.stampLightFade[1] = 1;
  slot.header[LIGHT_HDR_STAMP_LIGHTS] = 2;
  px._lightRead = slot;
  px._groundInvScaleY = 1;
  px.lampMap._uploadTiles = () => {};

  // No stamp row and no volume: nothing would be drawn into a tile.
  px.lampMap.readTiles();
  assert.equal(px.lampMap.tileCount, 0);
  assert.equal(px.lighting.lampTileOf[1], -1);
  assert.equal(px.lighting.lampTileOf[2], -1);

  // A volumes' layer with triangles (a house): each named lamp takes its tile, in the shadows' pack's order.
  const volumes = { sunProjected: true, uvFillBatch: { geometry: { instanceCount: 1 } } };
  px.customLayers.list = [volumes];
  px.lampMap.readTiles();
  assert.equal(px.lampMap.tileCount, 2);
  assert.equal(px.lighting.lampTileOf[1], 0);
  assert.equal(px.lighting.lampTileOf[2], 1);
  assert.equal(px.lighting.lampTileOf[0], -1, 'the lamp past the cut has none');

  // The layer empty again (the houses left the view): the tiles go.
  volumes.uvFillBatch.geometry.instanceCount = 0;
  px.lampMap.readTiles();
  assert.equal(px.lampMap.tileCount, 0);
  assert.equal(px.lighting.lampTileOf[1], -1);

  // A stamp row alone, as ever.
  slot.header[LIGHT_HDR_STAMP] = 3;
  px.lampMap.readTiles();
  assert.equal(px.lampMap.tileCount, 2);
  assert.equal(px.lighting.lampTileOf[2], 1);
  assert.equal(px.lampMap.tileData[1 * 4 + 2], 80, 'its tile says its height');

  // DX-WORLD3D 1d: the height is the elevation over the entity's z.
  LightEmitter.elevation[2] = 30;
  Transform.z[2] = 50;
  px.lampMap.readTiles();
  assert.equal(px.lampMap.tileData[1 * 4 + 2], 80, 'elevation 30 on an entity 50 px up');
});

test('N-413: zoomed out each casting lamp keeps fewer casters, 5 % of its pool in shadow texels (the kernel fades the cut)', async () => {
  world();
  await withLights(async () => {
    const pre = await preRender();
    const { caps, views } = queue();
    pre.gpuQueueCaps = caps;
    pre.maxShadowsPerLight = 512;
    pre._shadowResolution = 0.5;
    // At zoom 1 (0.5 texels a px) the lamps keep maxShadowsPerLight.
    pre._stampAgainstSun(views, views.sun, 0, 0, 0, 1);
    assert.deepEqual(pre._stampLights.slice(0, CAST_LIGHTS).map((L) => L.maxShadows), [0, 0]);
    // At zoom 0.25 (0.125 texels a px): a pool of 200 px keeps round(pi 200² 0.125² 0.05) = 98.
    pre.input.camera[0] = 0.25;
    pre._stampAgainstSun(views, views.sun, 0, 0, 0, 1);
    assert.deepEqual(pre._stampLights.slice(0, CAST_LIGHTS).map((L) => L.maxShadows), [98, 98]);
    // Never under 16, never over maxShadowsPerLight.
    pre.input.camera[0] = 0.05;
    pre._stampAgainstSun(views, views.sun, 0, 0, 0, 1);
    assert.deepEqual(pre._stampLights.slice(0, CAST_LIGHTS).map((L) => L.maxShadows), [16, 16]);
    pre.maxShadowsPerLight = 40;
    pre.input.camera[0] = 0.25;
    pre._stampAgainstSun(views, views.sun, 0, 0, 0, 1);
    assert.deepEqual(pre._stampLights.slice(0, CAST_LIGHTS).map((L) => L.maxShadows), [40, 40]);
  });
});
