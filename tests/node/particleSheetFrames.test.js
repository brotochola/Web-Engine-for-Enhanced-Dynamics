// A frame of a sheet as a picture of its own (a particle's, a decoration's or a mesh's texture: emit's spritesheet +
// animation + frame, a list of them cycled over its life, or the frame's own name) is that frame on screen. Its texture id
// is past the animations' (the ids the decals number frames with), and what maps ids to pictures once held the animations
// alone: a particle drew nothing in its place, a mesh neither. The atlas installed by the real Scene, with decals and
// without: the ids emit writes, the renderer's table from an id to its picture, and pre-render's.
import test from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker } from '../bench/workerHarness.mjs';
import { resolveMeshTextureId } from '../../src/components/meshRenderer.js';
import { decalTexturesFrom } from '../../src/core/atlas/atlasFrames.js';
import { GpuParticles } from '../../src/core/gpuParticles.js';
import { Layer } from '../../src/core/layer.js';
import { ParticleEmitter } from '../../src/core/particleEmitter.js';
import { Scene, loadScenePage } from '../../src/core/scene.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { GPU_RECIPE, GPU_RECIPE_WORDS } from '../../src/util/gpuParticleLayout.js';
import { atlasJson, installAtlas } from '../helpers/atlas.mjs';
import { _paint, bindMeshPaint } from '../../src/render/colliderFillBatch.js';
// SST-14: the page's side of a Scene (Scene.init loads it; these tests call its methods without an init).
await loadScenePage();

/** Textures, then a sheet of two animations; the frames are listed in another order than the animations are. */
function atlasSpec() {
  const spec = {
    animations: { _empty: 1, rock1: 1, _bulletTrail: 1, _lightHalo: 1, _whiteCircle: 1 },
    sheets: { civil1: { animations: { walk: 3, hurt: 4 } } },
  };
  const frameNames = Object.values(atlasJson(spec).animations).flat().reverse();
  return { ...spec, frames: Object.fromEntries(frameNames.map((name) => [name, { w: 4, h: 4 }])) };
}

/** The atlas installed by the scene, its texture metadata, and the frame (its name) each texture draws. */
function install(decals) {
  const atlas = installAtlas(atlasSpec());
  const scene = Object.create(Scene.prototype);
  Object.assign(scene, { config: { particle: { decals } }, loadedSpritesheets: {}, imageUrls: {}, loadedAdobeAnimateAssets: {} });
  scene._installBigAtlas({
    atlas, characters: {}, imageBitmaps: [], decals: decals ? decalTexturesFrom(atlas, (x, y, w, h) => new Uint8ClampedArray(w * h * 4)) : null,
  });
  return { meta: scene.buildTextureMetadata(), textureOf: Array.from(atlas.textureFrame, (frame) => atlas.fullFrameName(frame)) };
}

/** The renderer's table from a texture id to its picture, for the atlas installed. */
async function rendererAssets() {
  globalThis.OffscreenCanvas ??= class { getContext() { return null; } };
  const shared = await loadWorker('pixiWorker.js', 'pixiRenderer');
  const { assets } = Object.assign(new shared.constructor({ postMessage() {}, onmessage: null }), {
    rebuildInstancedTextureLut() {}, _useWebGpu: true,
  });
  assets.loadAtlas({ imageBitmaps: [{ width: 64, height: 32 }], mapsBitmap: null });
  assets.rebuildGpuAnimStartLookup();
  return assets;
}

for (const decals of [true, false]) {
  test(`a particle of a sheet's frame is drawn with that frame, decals ${decals ? 'on' : 'off'}`, { concurrency: false }, async () => {
    Layer.reset();
    Layer.initializeFromConfig({}, { decals: {}, castedShadows: {}, entities: {}, lighting: {} }, true);
    GpuParticles.initializeFromConfig({ layers: {}, particle: { maxParticlesPerThread: 64 } });
    GpuParticles.writerSlot = 0;
    try {
      const { textureOf } = install(decals);
      const assets = await rendererAssets();
      const ring = GpuParticles.layerOf().rings[0];
      const cases = [
        [{ texture: 'rock1' }, ['rock1']],
        [{ spritesheet: 'civil1', animation: 'hurt', frame: 2 }, ['civil1_hurt_2']],
        [{ spritesheet: 'civil1', animation: 'walk' }, ['civil1_walk_0']],
        [{ spritesheet: 'civil1', animation: 'walk', frame: -1 }, ['civil1_walk_2']],
        [{ texture: 'civil1_hurt_3' }, ['civil1_hurt_3']],
        [{ spritesheet: 'civil1', animation: 'hurt', frame: [1, 0] }, ['civil1_hurt_1', 'civil1_hurt_0']],
      ];
      cases.forEach(([config, names], row) => {
        assert.equal(ParticleEmitter.emit(config), 1);
        const b = row * GPU_RECIPE_WORDS;
        const ids = [ring.recipeBits[b + GPU_RECIPE.FRAME_0_HAS] & 0xffff, ring.recipeBits[b + GPU_RECIPE.FRAME_1]];
        assert.deepEqual(names.map((_, f) => textureOf[assets.gpuAnimStartRgba[ids[f] * 4]]), names);
      });
    } finally {
      GpuParticles.reset();
      Layer.reset();
    }
  });

  test(`pre-render's texture metadata maps a frame's id to that frame, decals ${decals ? 'on' : 'off'}`, { concurrency: false }, () => {
    const { meta, textureOf } = install(decals);
    for (const [name, frame] of [['rock1', 'rock1'], ['civil1_hurt_2', 'civil1_hurt_2'], ['civil1_hurt_3', 'civil1_hurt_3'], ['civil1_walk_0', 'civil1_walk_0'], ['civil1_walk', 'civil1_walk_0']]) {
      assert.equal(textureOf[meta.animationFrameStart[SpriteSheetRegistry.getTextureId(name)]], frame, name);
    }
  });
}

test('a mesh of a frame takes that frame\'s picture on the renderer', { concurrency: false }, async () => {
  const { textureOf } = install(false);
  const assets = await rendererAssets();
  for (const name of ['rock1', 'civil1_hurt_2', 'civil1_walk_1', 'civil1_hurt_0']) {
    bindMeshPaint(0, { meshTextureId: [resolveMeshTextureId(name)], animationFrameStart: assets.textureIdStart });
    assert.equal(textureOf[_paint.texId], name, `a mesh of ${name}`);
  }
});
