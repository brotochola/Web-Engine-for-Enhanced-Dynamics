/**
 * DX-AUTOQUALITY on the real Pixi worker (workerHarness), its renderer not booted: renderer.renderScale and
 * renderer.autoQuality's keys (load and live), and the levers each quality level pulls. Every level's light target is
 * made again at its share and the one before is destroyed (none left behind after many trips down and up), the frame's
 * share goes through the canvas's resize path, the light's interval is the larger of the game's and the level's, and
 * level 0 puts every lever back to the game's own values.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Container, DOMAdapter, RenderTexture, Sprite, WebWorkerAdapter } from '../../src/vendor/pixi.min.js';
import { cloneWorker, loadWorker } from '../bench/workerHarness.mjs';
import { GameObject } from '../../src/core/gameObject.js';
import { Scene } from '../../src/core/scene.js';
import { liveSceneConfig } from '../../src/core/sceneConfig.js';
import { RendererControl } from '../../src/core/rendererControl.js';
import { LightingControl } from '../../src/core/lightingControl.js';
import { AutoQuality } from '../../src/core/autoQuality.js';
import { RENDERER_DEFAULTS } from '../../src/util/configDefaults.js';

globalThis.OffscreenCanvas ??= class {
  getContext() {
    return null;
  }
};

const shared = await loadWorker('pixiWorker.js', 'pixiRenderer');
DOMAdapter.set(WebWorkerAdapter);

/** The scene's two control buffers, as the page makes them and every worker binds them. */
function bindControls({ renderScale = 1, autoQuality = false, minFps = 55, updateInterval = 1 } = {}) {
  RendererControl.bind(new SharedArrayBuffer(RendererControl.BYTE_LENGTH));
  RendererControl.renderScale = renderScale;
  RendererControl.autoQuality = autoQuality;
  RendererControl.autoQualityMinFps = minFps;
  LightingControl.bind(new SharedArrayBuffer(LightingControl.BYTE_LENGTH));
  LightingControl.updateInterval = updateInterval;
}

function unbindControls() {
  RendererControl.unbind();
  LightingControl.unbind();
}

/**
 * A renderer with a light drawn into a target of its own at `lightResolution` of a 400 x 200 canvas, and a stand-in for
 * Pixi's renderer that records its resizes. Every light target the worker makes is collected.
 */
function litRenderer(lightResolution = 0.5) {
  const px = cloneWorker(shared);
  const made = [];
  const create = RenderTexture.create;
  RenderTexture.create = (opts) => {
    const rt = create.call(RenderTexture, opts);
    made.push(rt);
    return rt;
  };
  px._restoreCreate = () => {
    RenderTexture.create = create;
  };
  px.canvasWidth = 400;
  px.canvasHeight = 200;
  const resizes = [];
  px.pixiApp = { stage: new Container(), renderer: { resize: (w, h, r) => resizes.push([w, h, r]) } };
  px.canvasView = { width: 400, height: 200 };
  px._useWebGpu = false;
  px.lightingEnabled = true;
  px.lightingResolution = lightResolution;
  px._configLightingResolution = lightResolution;
  px.lighting.lightingRT = RenderTexture.create({ width: 400 * lightResolution, height: 200 * lightResolution });
  px.lighting.lightingDisplaySprite = new Sprite(px.lighting.lightingRT);
  px.scenery = { applyCoverTransforms() {} };
  return { px, made, resizes };
}

test('renderer.renderScale, autoQuality and autoQualityMinFps: defaults, checked as the scene loads', () => {
  assert.equal(RENDERER_DEFAULTS.renderScale, 1);
  assert.equal(RENDERER_DEFAULTS.autoQuality, false);
  assert.equal(RENDERER_DEFAULTS.autoQualityMinFps, 55);
  class Crate extends GameObject {}
  const load = (renderer) => {
    class S extends Scene {
      static entities = [[Crate, 4]];
      static config = { worldWidth: 2000, worldHeight: 2000, renderer };
    }
    return new S({}).config.renderer;
  };
  const fine = load({ renderScale: 0.5, autoQuality: true, autoQualityMinFps: 30 });
  assert.equal(fine.renderScale, 0.5);
  assert.equal(fine.autoQuality, true);
  assert.equal(fine.autoQualityMinFps, 30);
  assert.equal(load({}).renderScale, 1);
  for (const renderScale of [0, 0.1, 1.5, '1', null]) {
    assert.throws(() => load({ renderScale }), (e) => e instanceof RangeError && /renderer\.renderScale/.test(e.message));
  }
  for (const autoQuality of [1, 'yes', null]) {
    assert.throws(() => load({ autoQuality }), (e) => e instanceof TypeError && /renderer\.autoQuality /.test(e.message));
  }
  for (const autoQualityMinFps of [5, 300, NaN, '60']) {
    assert.throws(() => load({ autoQualityMinFps }), (e) => e instanceof RangeError && /autoQualityMinFps/.test(e.message));
  }
});

test('the three keys are live from any thread: a write reaches the word the renderer reads; a bad one changes nothing', () => {
  bindControls();
  try {
    const raw = { renderer: { ...RENDERER_DEFAULTS } };
    const page = liveSceneConfig(raw);
    const worker = liveSceneConfig({ renderer: { ...RENDERER_DEFAULTS } });
    worker.renderer.renderScale = 0.75;
    worker.renderer.autoQuality = true;
    worker.renderer.autoQualityMinFps = 40;
    assert.equal(page.renderer.renderScale, 0.75);
    assert.equal(page.renderer.autoQuality, true);
    assert.equal(page.renderer.autoQualityMinFps, 40);
    assert.equal(RendererControl.renderScale, 0.75);
    assert.throws(() => {
      page.renderer.renderScale = 2;
    }, RangeError);
    assert.throws(() => {
      page.renderer.autoQuality = 1;
    }, TypeError);
    assert.throws(() => {
      page.renderer.autoQualityMinFps = 1;
    }, RangeError);
    assert.equal(RendererControl.renderScale, 0.75);
    assert.equal(RendererControl.autoQuality, true);
    assert.equal(RendererControl.autoQualityMinFps, 40);
  } finally {
    unbindControls();
  }
});

test('each level pulls its lever, cheapest first; level 0 puts back the game\'s values', () => {
  bindControls({ updateInterval: 1 });
  const { px, resizes } = litRenderer(0.5);
  try {
    const q = px.renderQuality;
    q.frame(0, true);
    assert.equal(AutoQuality.maxLevel, 4, 'light resolution, light interval, 3/4 and 1/2 of the frame');
    assert.equal(AutoQuality.level, 0);
    assert.deepEqual(resizes, [], 'level 0 at renderScale 1: nothing to do');

    q.apply(1);
    assert.equal(px.lightingResolution, 0.25);
    assert.deepEqual([px.lighting.lightingRT.width, px.lighting.lightingRT.height], [100, 50]);
    assert.equal(LightingControl.frameInterval, 1);

    q.apply(2);
    assert.equal(LightingControl.frameInterval, 2, 'the light every other frame');
    assert.equal(LightingControl.updateInterval, 1, "the game's own interval is not touched");
    // A game's interval above the level's wins.
    LightingControl.updateInterval = 4;
    assert.equal(LightingControl.frameInterval, 4);
    LightingControl.updateInterval = 1;

    q.apply(3);
    assert.equal(px._renderScale, 0.75);
    assert.deepEqual(resizes.at(-1), [400, 200, 0.75], "Pixi's resolution; the game's size stays the canvas's");
    assert.deepEqual([px.canvasView.width, px.canvasView.height], [300, 150]);
    q.apply(4);
    assert.deepEqual(resizes.at(-1), [400, 200, 0.5]);
    assert.deepEqual([px.canvasView.width, px.canvasView.height], [200, 100]);
    assert.deepEqual([px.lighting.lightingRT.width, px.lighting.lightingRT.height], [100, 50], 'the light keeps its share');

    q.apply(0);
    assert.equal(px.lightingResolution, 0.5);
    assert.deepEqual([px.lighting.lightingRT.width, px.lighting.lightingRT.height], [200, 100]);
    assert.equal(LightingControl.frameInterval, 1);
    assert.equal(px._renderScale, 1);
    assert.deepEqual([px.canvasView.width, px.canvasView.height], [400, 200]);
    assert.equal(AutoQuality.level, 0);

    // The game's renderScale is the base the levels take their share of, and applies at level 0 too.
    RendererControl.renderScale = 0.5;
    q.apply(0);
    assert.deepEqual(resizes.at(-1), [400, 200, 0.5]);
    q.apply(4);
    assert.deepEqual(resizes.at(-1), [400, 200, 0.25], 'half of 0.5, at the floor');
  } finally {
    px._restoreCreate();
    unbindControls();
  }
});

test('released: every light target a level made is destroyed when the next one comes, after many trips down and up', () => {
  bindControls();
  const { px, made } = litRenderer(0.5);
  try {
    const q = px.renderQuality;
    q.frame(0, true);
    const first = px.lighting.lightingRT;
    for (let trip = 0; trip < 20; trip++) {
      for (let level = 1; level <= 4; level++) q.apply(level);
      for (let level = 3; level >= 0; level--) q.apply(level);
    }
    const current = px.lighting.lightingRT;
    assert.equal(first.destroyed, true);
    const alive = made.filter((rt) => !rt.destroyed);
    assert.deepEqual(alive, [current], 'one light target alive: the one the light draws into');
    assert.equal(px.lighting.lightingDisplaySprite.texture, current, 'the light is shown from it');
    assert.equal(made.length, 41, 'one at the start, one a change of the light\'s share (two a trip), none for the frame\'s');
  } finally {
    px._restoreCreate();
    unbindControls();
  }
});

test('the governor drives the levels from the frames\' intervals; off goes back to 0', () => {
  bindControls({ autoQuality: true, minFps: 55 });
  const { px } = litRenderer(0.5);
  try {
    const q = px.renderQuality;
    let t = 0;
    const frames = (ms, interval) => {
      for (const end = t + ms; t < end; ) {
        t += interval;
        q.frame(t, false);
      }
    };
    frames(10000, 1000 / 30);
    assert.equal(AutoQuality.level, 4, 'slow frames: down to the last level');
    assert.equal(px._renderScale, 0.5);
    frames(60000, 1000 / 60);
    assert.equal(AutoQuality.level, 0, 'the rate back for long enough: up to the first');
    frames(10000, 1000 / 30);
    assert.ok(AutoQuality.level > 0);
    RendererControl.autoQuality = false;
    frames(100, 1000 / 30);
    assert.equal(AutoQuality.level, 0, 'off: level 0 at the next frame');
    assert.equal(px._renderScale, 1);
    assert.equal(px.lightingResolution, 0.5);
    assert.equal(LightingControl.frameInterval, 1);
  } finally {
    px._restoreCreate();
    unbindControls();
  }
});

test('a scene without a light target has the frame\'s two levels only', () => {
  bindControls();
  const px = cloneWorker(shared);
  px.lightingEnabled = false;
  px.pixiApp = null;
  try {
    px.renderQuality.reset();
    px.renderQuality.frame(0, true);
    assert.equal(AutoQuality.maxLevel, 2);
    px.renderQuality.apply(1);
    assert.equal(px._renderScale, 0.75);
    assert.equal(LightingControl.frameInterval, 1);
  } finally {
    unbindControls();
  }
});
