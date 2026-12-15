/**
 * DBG-1: the Layers panel's Vis box hides everything a layer draws, on every render path. The real Pixi worker in Node
 * (workerHarness), its GPU passes stubbed:
 *   - castedShadows hidden clears the sun's and the lamps' maps once (the light pass samples them), and the first frame
 *     shown again draws them whatever lighting.updateInterval is (DX-LIGHTTICK);
 *   - a hidden entities layer casts nothing: its sun and stamp rows are left out;
 *   - a hidden lighting layer hides the unshaded composite;
 *   - a MESH layer's textured rows (the uvFill mesh on the stage) follow the layer's visibility.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker, cloneWorker } from '../bench/workerHarness.mjs';
import { Layer } from '../../src/core/layer.js';
import { LightingControl } from '../../src/core/lightingControl.js';
import { LIGHT_HDR_STAMP, LIGHT_HDR_SUN, LIGHT_HEADER_INTS } from '../../src/render/lightSlots.js';

const IDS = { entities: 0, castedShadows: 1, lighting: 2, floor: 3 };

/** Layer's statics as a scene with these layers sets them, `hidden` names hidden; put back by the returned function. */
function withLayers(hidden) {
  const saved = { byName: Layer._byName, byId: Layer._byId, visible: Layer._visible, count: Layer.count, entitiesId: Layer.entitiesId };
  const byName = {};
  const byId = [];
  for (const [name, id] of Object.entries(IDS)) {
    byName[name] = { id, name };
    byId[id] = byName[name];
  }
  Layer._byName = byName;
  Layer._byId = byId;
  Layer._visible = new Uint8Array(Layer.MAX_LAYERS).fill(1);
  for (const name of hidden) Layer._visible[IDS[name]] = 0;
  Layer.count = Object.keys(IDS).length;
  Layer.entitiesId = IDS.entities;
  return {
    show(name) { Layer._visible[IDS[name]] = 1; },
    restore() {
      Layer._byName = saved.byName;
      Layer._byId = saved.byId;
      Layer._visible = saved.visible;
      Layer.count = saved.count;
      Layer.entitiesId = saved.entitiesId;
    },
  };
}

/** The worker's own copy for one test: the harness hands out one instance, and a stub put on it would outlive the test. */
async function pixi() {
  const shared = await loadWorker('pixiWorker.js', 'pixiRenderer');
  const px = cloneWorker(shared);
  px.submits = [];
  px._submitRender = function submit(opts) { this.submits.push(opts.target); };
  return px;
}

test('castedShadows hidden: the sun and lamp maps cleared once, drawn again the first frame shown', async () => {
  const px = await pixi();
  const draws = [];
  px.shadowsEnabled = true;
  px.sunMapRT = { name: 'sunMap' };
  px.lighting.lampMapRT = { name: 'lampMap' };
  px._sunMapOn = true;
  px._lampMapOn = true;
  // A light target, so lighting.updateInterval 3 draws the maps one frame of three (lightTick.js).
  px.lighting.lightingRT = { width: 64, source: { pixelWidth: 64, pixelHeight: 36 } };
  px._renderCameraX = 0;
  px._renderCameraY = 0;
  px._renderZoom = 1;
  px._renderCameraRot = 0;
  LightingControl.bind(new SharedArrayBuffer(LightingControl.BYTE_LENGTH));
  LightingControl.updateInterval = 3;
  px.shadowMaps._drawMaps = function draw() {
    draws.push(px.lastReadFrame);
    // What a drawn frame leaves: the maps hold shadows again.
    this.sunMapDrew = true;
    this.sunMapClear = false;
    px.lampMap.mapClear = false;
  };
  const frame = (n) => {
    px.lastReadFrame = n;
    px.lightTick.begin(n, false);
    px.shadowMaps.update(px.lightTick.drawMaps);
  };
  const layers = withLayers([]);
  try {
    frame(1);
    frame(2);
    assert.deepEqual(draws, [1], 'the first frame draws, the next waits its turn');
    Layer._visible[IDS.castedShadows] = 0;
    frame(3);
    frame(4);
    assert.deepEqual(px.submits.map((t) => t.name), ['sunMap', 'lampMap'], 'cleared once, not every frame');
    assert.deepEqual(draws, [1]);
    layers.show('castedShadows');
    frame(5);
    assert.deepEqual(draws, [1, 5], 'the first frame shown draws, though the interval is 3 and 5 is not its turn');
    frame(6);
    frame(7);
    assert.deepEqual(draws, [1, 5, 6], 'then one frame of three again');
  } finally {
    layers.restore();
    LightingControl.unbind();
  }
});

/**
 * A Pixi worker whose shadow pass runs with lamp maps on and sun off, with these sun and stamp rows (LW-3: in the light
 * slot it picked) and lamp tiles.
 */
async function shadowPass(counts) {
  const px = await pixi();
  const lampDraws = [];
  const header = new Int32Array(LIGHT_HEADER_INTS);
  header[LIGHT_HDR_SUN] = counts.sun;
  header[LIGHT_HDR_STAMP] = counts.stamp;
  px._lightRead = { header, sun: null, stamp: null };
  px.gpuCasterBatch = {};
  px._useWebGpu = false;
  px._engineShaders = { shadowVert: 'void main() {}' };
  px.lighting.lampMapRT = { name: 'lampMap' };
  px._lampMapOn = true;
  px._sunMapOn = false;
  px.lampMap.tileCount = counts.tiles;
  px.lighting.shadowPixelScale = () => 1;
  px.lampMap.draw = (gpu, n) => { lampDraws.push(n); return true; };
  return { px, lampDraws };
}

test('entities shown: their stamp rows go to the lamps\' map, and their counts are reported', async () => {
  const layers = withLayers([]);
  try {
    const { px, lampDraws } = await shadowPass({ sun: 40, stamp: 12, tiles: 3 });
    px.shadowMaps._drawMaps();
    assert.deepEqual(lampDraws, [12]);
    assert.equal(px._gpuCastersThisFrame, 40);
    assert.equal(px._gpuShadowLightsThisFrame, 3);
  } finally {
    layers.restore();
  }
});

test('entities hidden: no caster row is drawn, and the lamps\' map is cleared instead', async () => {
  const layers = withLayers(['entities']);
  try {
    const { px, lampDraws } = await shadowPass({ sun: 40, stamp: 12, tiles: 0 });
    px.shadowMaps._drawMaps();
    assert.deepEqual(lampDraws, []);
    assert.equal(px._gpuCastersThisFrame, 0);
    assert.equal(px._gpuShadowLightsThisFrame, 0);
    assert.ok(px.submits.some((t) => t && t.name === 'lampMap'), 'the lamps\' map cleared');
  } finally {
    layers.restore();
  }
});

test('lighting hidden: the unshaded composite is hidden with it', async () => {
  const px = await pixi();
  px.lighting.lightingRT = {};
  px.lighting.lightingMesh = {};
  px.lighting.unshadedOn = true;
  px.lighting.unshadedComposite = { visible: true };
  px.lighting.unshadedShown = true;
  let unshadedRenders = 0;
  px.lighting._renderUnshaded = () => { unshadedRenders++; };
  const layers = withLayers(['lighting']);
  try {
    px.lighting.renderLightingToTexture();
    assert.equal(px.lighting.unshadedComposite.visible, false);
    assert.equal(px.lighting.unshadedShown, false);
    assert.equal(unshadedRenders, 0);
  } finally {
    layers.restore();
  }
});

test('a MESH layer on the stage: its uvFill mesh follows Vis, and stays hidden while it has no triangles', async () => {
  const px = await pixi();
  const fill = { visible: true };
  const uvMesh = { visible: true, geometry: { instanceCount: 1 } };
  px._layerRuntime = { floor: fill };
  px.customLayers.byId = { [IDS.floor]: { uvFillBatch: { mesh: uvMesh }, rt: null, meshLook: false } };
  const layers = withLayers(['floor']);
  try {
    px._applyLayerVisibility();
    assert.equal(fill.visible, false);
    assert.equal(uvMesh.visible, false, 'hidden with the layer');
    layers.show('floor');
    px._applyLayerVisibility();
    assert.equal(uvMesh.visible, true, 'shown again');
    uvMesh.geometry.instanceCount = 0;
    px._applyLayerVisibility();
    assert.equal(uvMesh.visible, false, 'an empty uvFill mesh stays hidden');
  } finally {
    layers.restore();
  }
});
