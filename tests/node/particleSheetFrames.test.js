// A frame of a sheet as a picture of its own (a particle's, a decoration's or a mesh's texture: emit's spritesheet +
// animation + frame, or the frame's own name) is that frame on screen. Its texture id is past the animations' (the ids the
// decals number frames with), and what maps ids to pictures once held the animations alone: pre-render drew nothing in its
// place, a GPU particle and a mesh neither. The atlas installed by the real Scene, with decals and without.
import test from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker } from '../bench/workerHarness.mjs';
import { resolveMeshTextureId } from '../../src/components/meshRenderer.js';
import { decalTexturesFrom } from '../../src/core/atlas/atlasFrames.js';
import { GpuParticles } from '../../src/core/gpuParticles.js';
import { Scene } from '../../src/core/scene.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { atlasJson, installAtlas } from '../helpers/atlas.mjs';
import { _paint, bindMeshPaint } from '../../src/render/colliderFillBatch.js';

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

for (const decals of [true, false]) {
  test(`pre-render's texture metadata maps a frame's id to that frame, decals ${decals ? 'on' : 'off'}`, { concurrency: false }, () => {
    const { meta, textureOf } = install(decals);
    for (const [name, frame] of [['rock1', 'rock1'], ['civil1_hurt_2', 'civil1_hurt_2'], ['civil1_hurt_3', 'civil1_hurt_3'], ['civil1_walk_0', 'civil1_walk_0'], ['civil1_walk', 'civil1_walk_0']]) {
      assert.equal(textureOf[meta.animationFrameStart[SpriteSheetRegistry.getTextureId(name)]], frame, name);
    }
  });
}

test('a GPU particle and a mesh of a frame take that frame\'s picture on the renderer', { concurrency: false }, async () => {
  globalThis.OffscreenCanvas ??= class { getContext() { return null; } };
  const shared = await loadWorker('pixiWorker.js', 'pixiRenderer');
  const { assets } = Object.assign(new shared.constructor({ postMessage() {}, onmessage: null }), {
    rebuildInstancedTextureLut() {}, _useWebGpu: true,
  });
  const { textureOf } = install(false);
  assets.loadAtlas({ imageBitmaps: [{ width: 64, height: 32 }], mapsBitmap: null });
  GpuParticles.layers[0] = {}; // a GPU layer in the scene: the table is made
  try {
    assets.rebuildGpuAnimStartLookup();
  } finally {
    GpuParticles.layers.length = 0;
  }
  for (const name of ['rock1', 'civil1_hurt_2', 'civil1_walk_1', 'civil1_hurt_0']) {
    const id = SpriteSheetRegistry.getTextureId(name);
    assert.equal(textureOf[assets.gpuAnimStartRgba[id * 4]], name, `a GPU particle of ${name}`);
    bindMeshPaint(0, { meshTextureId: [resolveMeshTextureId(name)], animationFrameStart: assets.textureIdStart });
    assert.equal(textureOf[_paint.texId], name, `a mesh of ${name}`);
  }
});
