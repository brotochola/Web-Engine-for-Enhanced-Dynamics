/**
 * E-595: renderer.atlasMipmapFilter, the whole atlas's mip filter. 'linear' reads two levels blended (trilinear),
 * 'nearest' the one level nearest a sprite's size; null (the default) is the atlas's scale mode's, as Pixi's style had
 * it before the key (trilinear on a linear atlas). It is the atlas's Pixi style, which every
 * atlas reader binds (sprites, pixel depth, the G-buffer, the unshaded pass, particles, fills), so no shader changes.
 * Each backend takes it from that style: on WebGL Pixi sets the texture's min filter from (minFilter, mipmapFilter) when
 * it makes the texture and again on the source's 'styleChange' (LINEAR_MIPMAP_NEAREST for 'linear', 'nearest'); on
 * WebGPU it makes the sampler from the style itself, one per style resource id. Live: a write to
 * Scene.config.renderer.atlasMipmapFilter while the scene runs restyles the atlas at the renderer's next frame.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker, cloneWorker } from '../bench/workerHarness.mjs';
import { GameObject } from '../../src/core/gameObject.js';
import { Scene } from '../../src/core/scene.js';
import { liveSceneConfig } from '../../src/core/sceneConfig.js';
import { RendererControl } from '../../src/core/rendererControl.js';
import { atlasPagesSource } from '../../src/render/atlasPages.js';
import { RENDERER_DEFAULTS } from '../../src/util/configDefaults.js';
import { ImageSource, Rectangle, Texture } from '../../src/vendor/pixi.min.js';

/** The scenery's copies of atlas frames draw the frame on an OffscreenCanvas, which Node lacks: a stand-in. */
globalThis.OffscreenCanvas ??= class {
  constructor(width, height) {
    this.width = width;
    this.height = height;
  }
  getContext() {
    return { drawImage() {} };
  }
  transferToImageBitmap() {
    return { width: this.width, height: this.height, close() {} };
  }
};

/** Two atlas pages (a page needs only its size to make the source). */
const PAGES = [
  { width: 64, height: 32 },
  { width: 16, height: 16 },
];

/**
 * The renderer's own copy, booted with `renderer` (its real _bootRenderer: Pixi's start and the shader fetch stubbed),
 * with an atlas, a loose texture and a scenery copy of an atlas frame, made by its real asset code.
 * @param {object} renderer the scene's config.renderer
 */
async function bootedRenderer(renderer) {
  const shared = await loadWorker('pixiWorker.js', 'pixiRenderer');
  const px = cloneWorker(shared);
  px._fetchEngineShaders = async () => {};
  px._startPixi = async () => { px.pixiApp = { renderer: {} }; };
  px._startLinksAhead = () => {};
  px._engineShaders = {};
  px.scenery = { initTilemapGidProgram() {} };
  px.assets.spritesheets = {};
  px.assets.textures = {};
  px.assets.standaloneTextures = new Map();
  px.assets.earlyAtlas = {};
  await px._bootRenderer({ config: { renderer }, canvas: { width: 128, height: 72 } });
  const atlas = px.assets._atlasSourceOf(PAGES);
  px.assets.spritesheets.bigAtlas = { textures: {}, animations: {}, source: atlas };
  px.assets.textures.floorTile = new Texture({ source: atlas, frame: new Rectangle(0, 0, 16, 8) });
  px.assets.loadTextures({ rock: { width: 8, height: 8, close() {} } });
  const copy = px.assets.standaloneTexture('floorTile');
  return { px, atlas, loose: px.assets.textures.rock.source, copy: copy.source };
}

/** The keys of a style each backend reads. */
function samplingOf(source) {
  const s = source.style;
  return { minFilter: s.minFilter, magFilter: s.magFilter, mipmapFilter: s.mipmapFilter, resourceId: s._resourceId };
}

test('renderer.atlasMipmapFilter: the default keeps the style the atlas always had, on both backends', async () => {
  assert.equal(RENDERER_DEFAULTS.atlasMipmapFilter, null);
  // The atlas's source as the engine made it before the key: no mipmapFilter given.
  const before = atlasPagesSource(PAGES, { scaleMode: 'linear', mipmaps: true });
  for (const backend of ['webgl', 'webgpu']) {
    // The scene's config resolved at load ('linear' on a linear atlas), and a worker that got none.
    for (const renderer of [{ backend, atlasMipmapFilter: 'linear' }, { backend }]) {
      const { px, atlas, loose, copy } = await bootedRenderer(renderer);
      assert.equal(px.atlasMipmapFilter, 'linear');
      assert.equal(px._useWebGpu, backend === 'webgpu');
      assert.equal(atlas.autoGenerateMipmaps, true, 'a linear atlas has mip levels');
      // The same style key: WebGL sets the same min filter, WebGPU takes the same sampler.
      assert.deepEqual(samplingOf(atlas), samplingOf(before), backend);
      assert.equal(atlas.style.mipmapFilter, 'linear');
      assert.equal(loose.style.mipmapFilter, 'linear');
      assert.equal(copy.style.mipmapFilter, 'linear');
    }
  }
  // A nearest atlas whose scene forces mip levels read them point-sampled (Pixi's scaleMode sets the mip filter too):
  // so it still does.
  const nearestBefore = atlasPagesSource(PAGES, { scaleMode: 'nearest', mipmaps: true });
  const { px, atlas, loose } = await bootedRenderer({ backend: 'webgl', atlasScaleMode: 'nearest', mipmaps: true });
  assert.equal(px.atlasMipmapFilter, 'nearest');
  assert.deepEqual(samplingOf(atlas), samplingOf(nearestBefore));
  assert.equal(loose.style.mipmapFilter, 'nearest');
});

test("renderer.atlasMipmapFilter: 'nearest' reaches the atlas's style at load, and every texture made with its sampling", async () => {
  const nearest = atlasPagesSource(PAGES, { scaleMode: 'linear', mipmaps: true, mipmapFilter: 'nearest' });
  for (const backend of ['webgl', 'webgpu']) {
    const { px, atlas, loose, copy } = await bootedRenderer({ backend, atlasMipmapFilter: 'nearest' });
    assert.equal(px.atlasMipmapFilter, 'nearest');
    // Bilinear within a level, the nearest level: WebGL's LINEAR_MIPMAP_NEAREST, WebGPU's mipmapFilter 'nearest'.
    assert.deepEqual(samplingOf(atlas), samplingOf(nearest), backend);
    assert.deepEqual([atlas.style.minFilter, atlas.style.mipmapFilter], ['linear', 'nearest']);
    assert.equal(loose.style.mipmapFilter, 'nearest', 'a loose texture');
    assert.equal(copy.style.mipmapFilter, 'nearest', "the scenery's copy of an atlas frame");
    assert.notEqual(atlas.style._resourceId, atlasPagesSource(PAGES, { scaleMode: 'linear', mipmaps: true }).style._resourceId);
  }
});

test('renderer.atlasMipmapFilter: resolved as the scene loads; anything but linear, nearest or null throws', () => {
  class Crate extends GameObject {}
  for (const bad of ['trilinear', 'Nearest', 0, true, '']) {
    class Bad extends Scene {
      static entities = [[Crate, 4]];
      static config = { worldWidth: 2000, worldHeight: 2000, renderer: { atlasMipmapFilter: bad } };
    }
    assert.throws(
      () => new Bad({}),
      (e) =>
        e instanceof RangeError &&
        /config\.renderer\.atlasMipmapFilter is 'linear' .*, 'nearest' .* or null .*; got /.test(e.message),
      `refuses ${String(bad)}`
    );
  }
  const resolved = (renderer) => {
    class Fine extends Scene {
      static entities = [[Crate, 4]];
      static config = { worldWidth: 2000, worldHeight: 2000, renderer };
    }
    return new Fine({}).config.renderer.atlasMipmapFilter;
  };
  assert.equal(resolved({}), 'linear', 'unset, on a linear atlas: trilinear');
  assert.equal(resolved({ atlasScaleMode: 'nearest' }), 'nearest', 'unset, on a nearest atlas');
  assert.equal(resolved({ atlasMipmapFilter: 'nearest' }), 'nearest');
  assert.equal(resolved({ atlasScaleMode: 'nearest', atlasMipmapFilter: 'linear' }), 'linear');
});

/** One frame of the renderer's real update, its passes stubbed (no GPU here). */
function frame(px) {
  px.presentationIsActive = () => true;
  px.gpuIsAvailable = () => true;
  px.decalTiles = { update() {} };
  px.consumeNextRenderQueue = () => false;
  px.releaseRenderQueueIfHeld = () => {};
  px.ensureCameraBeforeFirstFrame = () => {};
  px.updateCameraTransform = () => {};
  px.updateGpuParticleLayers = () => {};
  px.syncLayerAlphaFromSharedState = () => {};
  px.syncLayerPresentationFromSharedState = () => {};
  px.shouldDrawFrameLockedPasses = () => false;
  px.applyLayerVisibility = () => {};
  px.presentStage = () => {};
  px.update(16.67, 1, false);
}

test('renderer.atlasMipmapFilter is live: a write from any thread restyles the atlas at the next frame, once', async () => {
  const { px, atlas, loose, copy } = await bootedRenderer({ backend: 'webgl' });
  const linearId = atlas.style._resourceId;
  const nearestId = atlasPagesSource(PAGES, { scaleMode: 'linear', mipmaps: true, mipmapFilter: 'nearest' }).style._resourceId;
  const changes = new Map([atlas, loose, copy].map((s) => [s, 0]));
  for (const source of changes.keys()) source.on('styleChange', () => changes.set(source, changes.get(source) + 1));
  // The scene's buffer, as the page makes it and every worker binds it, with the config's value.
  RendererControl.bind(new SharedArrayBuffer(RendererControl.BYTE_LENGTH));
  try {
    RendererControl.atlasMipmapFilter = 'linear';
    const raw = { renderer: { ...RENDERER_DEFAULTS, atlasMipmapFilter: 'linear' } };
    const page = liveSceneConfig(raw);
    frame(px);
    assert.deepEqual([...changes.values()], [0, 0, 0], 'the word as the scene loaded: nothing to do');

    // A logic worker's entity writes it (its own view of the same buffer); the page reads it at once.
    liveSceneConfig({ renderer: { ...RENDERER_DEFAULTS, atlasMipmapFilter: 'linear' } }).renderer.atlasMipmapFilter = 'nearest';
    assert.equal(page.renderer.atlasMipmapFilter, 'nearest');
    assert.equal(atlas.style.mipmapFilter, 'linear', 'the renderer follows at its frame, not before');
    frame(px);
    assert.equal(px.atlasMipmapFilter, 'nearest');
    for (const [source, n] of changes) {
      assert.equal(source.style.mipmapFilter, 'nearest');
      assert.equal(n, 1, "one 'styleChange': WebGL sets the texture's min filter again");
    }
    assert.equal(atlas.style._resourceId, nearestId, "WebGPU's sampler: the one a 'nearest' atlas has from load");
    // A texture made after the write takes it too.
    assert.equal(px.assets._atlasSourceOf(PAGES).style.mipmapFilter, 'nearest');
    frame(px);
    assert.deepEqual([...changes.values()], [1, 1, 1], 'the next frames leave the style alone');

    page.renderer.atlasMipmapFilter = 'linear';
    frame(px);
    assert.equal(atlas.style.mipmapFilter, 'linear');
    assert.equal(atlas.style._resourceId, linearId, 'back to the sampler it had');
    assert.deepEqual([...changes.values()], [2, 2, 2]);

    for (const bad of ['trilinear', 1, undefined, null]) {
      assert.throws(
        () => {
          page.renderer.atlasMipmapFilter = bad;
        },
        (e) => e instanceof RangeError && /config\.renderer\.atlasMipmapFilter takes 'linear' .* or 'nearest' .* while the scene runs/.test(e.message)
      );
    }
    assert.equal(RendererControl.atlasMipmapFilter, 'linear', 'a refused value changes nothing');
    assert.equal(raw.renderer.atlasMipmapFilter, 'linear');
  } finally {
    RendererControl.unbind();
  }
  // No scene's buffer on this thread: the value is kept and read back, and the renderer keeps its own.
  const config = liveSceneConfig({ renderer: { ...RENDERER_DEFAULTS, atlasMipmapFilter: 'linear' } });
  config.renderer.atlasMipmapFilter = 'nearest';
  assert.equal(config.renderer.atlasMipmapFilter, 'nearest');
  frame(px);
  assert.equal(atlas.style.mipmapFilter, 'linear');
});
