/**
 * N-475: a render target the renderer makes again leaves every bind group that holds it first. Pixi's BindGroup warns
 * ("a 'textureSource' was destroyed while still bound to a shader") when a source it holds is destroyed, and empties the
 * slot: a draw before it is set again has nothing there. On the real Pixi worker (workerHarness), its renderer not booted.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { RENDER_VIEW } from '../../src/render/renderViews.js';
import { createWorldRectCache, WORLD_RECT_STRIP_FLOATS } from '../../src/render/worldRectCache.js';
import { createWorldRectStripMesh } from '../../src/render/worldTextureMesh.js';
import { BindGroup, Container, DOMAdapter, GlProgram, RenderTexture, Shader, Sprite, Texture, WebWorkerAdapter } from '../../src/vendor/pixi.min.js';
import { cloneWorker, loadWorker } from '../bench/workerHarness.mjs';

// GlProgram probes shader precision on a canvas; Node has none, and a context of null is enough.
globalThis.OffscreenCanvas ??= class {
  getContext() {
    return null;
  }
};

const shared = await loadWorker('pixiWorker.js', 'pixiRenderer');
DOMAdapter.set(WebWorkerAdapter);

/** The warnings Pixi logs while `fn` runs. */
function pixiWarnings(fn) {
  const seen = [];
  const warn = console.warn;
  console.warn = (...args) => {
    const text = args.join(' ');
    if (text.includes('PixiJS')) seen.push(text);
    else warn(...args);
  };
  try {
    fn();
  } finally {
    console.warn = warn;
  }
  return seen;
}

/** A sprite batch's bind group over `rt`, as WebGPU's batcher makes one (each texture's source and style), cached by Pixi. */
const batchGroupOver = (rt) => new BindGroup({ 0: rt.source, 1: rt.source.style });

test('the sun map made again (a refit as the sun moves, a resize): the light pass holds the new one before the old goes', () => {
  const px = cloneWorker(shared);
  const lightPass = new Shader({
    glProgram: GlProgram.from({ vertex: 'void main() {}', fragment: 'void main() { /* n475 light */ }', name: 'n475-light' }),
    resources: { uSunMap: Texture.EMPTY.source },
  });
  px.lighting.lightingShader = lightPass;
  px.sunMapRT = null;
  // DBG-5: the sun map's render view shows it too.
  px.pixiApp = { stage: new Container() };
  px._renderViewMesh = null;
  let first = null;
  let view = null;
  const warnings = pixiWarnings(() => {
    px.shadowMaps.createSunMap(64, 32);
    first = px.sunMapRT.source;
    assert.equal(lightPass.resources.uSunMap, first);
    px._setRenderView(RENDER_VIEW.SUN_MAP, 1);
    px._syncRenderView();
    view = px._renderViewMesh.shader.resources;
    assert.equal(view.uTex, first);
    px.shadowMaps.createSunMap(80, 48);
  });
  assert.deepEqual(warnings, []);
  assert.equal(first.destroyed, true, 'the old map is destroyed');
  assert.equal(lightPass.resources.uSunMap, px.sunMapRT.source);
  assert.equal(px.sunMapRT.source.destroyed, false);
  px._syncRenderView();
  assert.equal(view.uTex, px.sunMapRT.source, 'the next present shows the new map');
});

test("the lamps' map made again (a plan of another size): the light pass and a render view showing it let go of the old one first", () => {
  const px = cloneWorker(shared);
  const lightPass = new Shader({
    glProgram: GlProgram.from({ vertex: 'void main() {}', fragment: 'void main() { /* n477 light */ }', name: 'n477-light' }),
    resources: { uLampMap: Texture.EMPTY.source },
  });
  px.lighting.lightingShader = lightPass;
  px.lighting.lampMapRT = null;
  px.lighting.lampAtlas = new Float32Array(4);
  // DBG-5: the lamps' map's render view shows it too.
  px.pixiApp = { stage: new Container() };
  px._renderViewMesh = null;
  const lm = px.lampMap;
  /** _planLayout's (or _planPacked's) plan for this frame: the atlas's size and a tile's side. */
  const plan = (width, height) => Object.assign(lm, { planLights: 4, planSize: 64, planPerRow: 1, planWidth: width, planHeight: height });
  let first = null;
  let view = null;
  const warnings = pixiWarnings(() => {
    plan(256, 64);
    assert.equal(lm._ensureMap(null), true);
    first = px.lighting.lampMapRT.source;
    assert.equal(lightPass.resources.uLampMap, first);
    px._setRenderView(RENDER_VIEW.LAMP_MAP, 1);
    px._syncRenderView();
    view = px._renderViewMesh.shader.resources;
    assert.equal(view.uTex, first);
    plan(512, 128);
    assert.equal(lm._ensureMap(null), true);
  });
  assert.deepEqual(warnings, []);
  assert.equal(first.destroyed, true, 'the old map is destroyed');
  assert.equal(px.lighting.lampMapRT.width, 512);
  assert.equal(lightPass.resources.uLampMap, px.lighting.lampMapRT.source);
  assert.equal(px.lighting.lampMapRT.source.destroyed, false);
  px._syncRenderView();
  assert.equal(view.uTex, px.lighting.lampMapRT.source, 'the next present shows the new map');
});

test("a cached tilemap's target made again at a new canvas size: its sprite's batch groups let go of the old one first", () => {
  const px = cloneWorker(shared);
  px.canvasWidth = 64;
  px.canvasHeight = 32;
  px._submitRender = () => true;
  const tm = { pages: [], holder: new Container(), container: new Container(), cache: null, cacheRt: null, cacheSprite: null };
  px.scenery._buildTilemapCache(tm);
  const old = tm.cacheRt.source;
  const group = batchGroupOver(tm.cacheRt);
  px.canvasWidth = 80;
  px.canvasHeight = 48;
  const warnings = pixiWarnings(() => px.scenery._stepTilemapCache(tm, 1, 0, 0, 0));
  assert.deepEqual(warnings, []);
  assert.equal(old.destroyed, true, 'the old target is destroyed');
  assert.equal(group.resources, null, "the old target's batch group is gone with it");
  assert.equal(tm.cacheSprite.texture, tm.cacheRt);
  assert.equal(tm.cacheRt.width, 80);
});

test("a cached worldRect layer's target made again at a new canvas size: its sprite's batch groups let go of the old one first", () => {
  const px = cloneWorker(shared);
  px.canvasWidth = 64;
  px.canvasHeight = 32;
  px._submitRender = () => true;
  px._placeWorldCamera = () => {};
  const rt = RenderTexture.create({ width: 64, height: 32 });
  const cl = {
    worldCache: createWorldRectCache(),
    worldEveryFrame: false,
    worldMesh: new Container(),
    worldPaintMesh: new Container(),
    worldRoot: new Container(),
    displaySprite: new Sprite(rt),
    worldRt: rt,
    worldRtSpare: null,
    worldScrollSprite: null,
    worldScrollRoot: null,
    worldStrips: null,
  };
  const old = rt.source;
  const group = batchGroupOver(rt);
  px.canvasWidth = 80;
  px.canvasHeight = 48;
  const warnings = pixiWarnings(() => px.customLayers._drawWorldRectCache(cl, false, 0));
  assert.deepEqual(warnings, []);
  assert.equal(old.destroyed, true, 'the old target is destroyed');
  assert.equal(group.resources, null, "the old target's batch group is gone with it");
  assert.equal(cl.displaySprite.texture, cl.worldRt);
  assert.equal(cl.worldRt.width, 80);
});

test("E-703: a cached worldRect layer's scroll makes a spare target, lets it go at a new canvas size and makes it again; dropping the cache lets go of the spare and the strips", () => {
  const px = cloneWorker(shared);
  px.canvasWidth = 64;
  px.canvasHeight = 32;
  const targets = [];
  px._submitRender = (o) => {
    targets.push(o.target);
    return true;
  };
  px._placeWorldCamera = () => {};
  px._renderZoom = 1;
  px._renderCameraX = 0;
  px._renderCameraY = 0;
  px._renderCameraRot = 0;
  px.pixiApp = { stage: new Container() };
  px._registerLayerDisplayObject = () => {};
  const shader = new Shader({
    glProgram: GlProgram.from({ vertex: 'void main() {}', fragment: 'void main() { /* e703 floor */ }', name: 'e703-floor' }),
    resources: {},
  });
  const rt = RenderTexture.create({ width: 64, height: 32 });
  const worldMesh = new Container();
  const holder = new Container();
  holder.addChild(worldMesh);
  px.pixiApp.stage.addChild(holder);
  const strips = createWorldRectStripMesh(shader, WORLD_RECT_STRIP_FLOATS);
  const scrollSprite = new Sprite(rt);
  const scrollRoot = new Container();
  scrollRoot.addChild(scrollSprite);
  scrollRoot.addChild(strips.mesh);
  const cl = {
    layerName: 'floor',
    containerBlendSet: false,
    worldCache: createWorldRectCache(),
    worldEveryFrame: false,
    worldMesh,
    worldHolder: holder,
    worldPaintMesh: new Container(),
    worldRoot: new Container(),
    displaySprite: new Sprite(rt),
    worldRt: rt,
    worldRtSpare: null,
    worldScrollSprite: scrollSprite,
    worldScrollRoot: scrollRoot,
    worldStrips: strips,
  };
  const layers = px.customLayers;
  const scrolls = layers.worldRectScrolls;
  const warnings = pixiWarnings(() => {
    layers._drawWorldRectCache(cl, false, 0); // the first frame paints
    px._renderCameraX = 3; // a pan of 3 px: the target shifts into the spare
    layers._drawWorldRectCache(cl, false, 0);
  });
  assert.deepEqual(warnings, []);
  assert.equal(layers.worldRectScrolls, scrolls + 1, 'the pan scrolled');
  const spare = cl.worldRtSpare;
  assert.equal(spare, rt, 'the old target is the spare');
  assert.notEqual(cl.worldRt, rt);
  assert.equal(targets.at(-1), cl.worldRt, 'the scroll drew into the target now shown');
  assert.equal(cl.displaySprite.texture, cl.worldRt);
  // A new canvas size: the target made again, the spare let go (its batch group first) until the next scroll.
  const spareSource = spare.source;
  const group = batchGroupOver(spare);
  px.canvasWidth = 80;
  px.canvasHeight = 48;
  const resized = pixiWarnings(() => layers._drawWorldRectCache(cl, false, 0));
  assert.deepEqual(resized, []);
  assert.equal(spareSource.destroyed, true, 'the spare is destroyed');
  assert.equal(group.resources, null, "the spare's batch group is gone with it");
  assert.equal(cl.worldRtSpare, null);
  assert.equal(cl.worldRt.width, 80);
  px._renderCameraX = 5;
  pixiWarnings(() => layers._drawWorldRectCache(cl, false, 0));
  assert.equal(cl.worldRtSpare.width, 80, 'the next scroll makes the spare again, at the new size');
  // The cache dropped (N-292): the spare, the scroll sprite and root and the strips' mesh go with it.
  const lastSpare = cl.worldRtSpare.source;
  const dropped = pixiWarnings(() => layers._dropWorldRectCache(cl));
  assert.deepEqual(dropped, []);
  assert.equal(lastSpare.destroyed, true);
  assert.equal(cl.worldRtSpare, null);
  assert.equal(cl.worldStrips, null);
  assert.equal(cl.worldScrollSprite, null);
  assert.equal(cl.worldScrollRoot, null);
  assert.equal(strips.buffer.destroyed, true, "the strips' buffer is destroyed");
});
