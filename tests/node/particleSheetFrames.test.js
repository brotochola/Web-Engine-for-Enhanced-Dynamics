// A particle of one frame of a sheet (emit's spritesheet + animation + frame, a list of them cycled over its life, or a
// frame's own name as texture) is that frame on screen. Its textureId is the frame's id, past the animations' (the ids
// the decals number frames with), and what maps ids to pictures held the animations alone: pre-render drew nothing in
// its place, a GPU particle and a mesh neither. The atlas installed by the real Scene, with decals and without, emit's
// ids, and pre-render's own emit.
import test from 'node:test';
import assert from 'node:assert/strict';

import { bootEmitWorker } from '../helpers/preRenderEmitBoot.mjs';
import { loadWorker } from '../bench/workerHarness.mjs';
import { resolveMeshTextureId } from '../../src/components/meshRenderer.js';
import { ParticleComponent } from '../../src/components/particleComponent.js';
import { decalTexturesFrom } from '../../src/core/atlas/atlasFrames.js';
import { GpuParticles } from '../../src/core/gpuParticles.js';
import { Layer } from '../../src/core/layer.js';
import { ParticleEmitter } from '../../src/core/particleEmitter.js';
import { Scene } from '../../src/core/scene.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { atlasJson, installAtlas } from '../helpers/atlas.mjs';
import { _paint, bindMeshPaint } from '../../src/render/colliderFillBatch.js';
import { bindPublishedList, createPublishedList } from '../../src/util/publishedList.js';

const MAX = 8;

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

/** The frame names pre-render draws the live particles with, in slot order. */
async function drawn(meta, textureOf) {
  const visible = createPublishedList(MAX, 1);
  const emitted = Object.fromEntries(['active', 'textureId'].map((c) => [c, Array.from(ParticleComponent[c])]));
  const { worker: w } = await bootEmitWorker(4, { maxItems: MAX, particles: MAX, textureMetadata: meta, extra: { visibleParticlesData: visible } });
  const live = [];
  for (let i = 0; i < MAX; i++) {
    if (!emitted.active[i]) continue;
    live.push(i);
    ParticleComponent.active[i] = 1;
    ParticleComponent.textureId[i] = emitted.textureId[i];
    ParticleComponent.scaleX[i] = ParticleComponent.scaleY[i] = ParticleComponent.alpha[i] = 1;
    ParticleComponent.layerMask[i] = Layer.entitiesMask();
  }
  bindPublishedList(visible, MAX, 0, 1).copies[0].set([live.length, ...live]);
  w._renderableCount = 0;
  w._bindCollectPoses();
  w.collectVisibleParticles();
  w.buildRenderQueue(16);
  return Array.from({ length: w.renderQueueCount[0] }, (_, k) => textureOf[w.renderQueueTextureId[k]] ?? 'nothing').sort();
}

function bindPool() {
  ParticleComponent.initializeArrays(new SharedArrayBuffer(ParticleComponent.getBufferSize(MAX)), MAX);
  ParticleComponent.particleCount = MAX;
  ParticleEmitter.reset();
  ParticleEmitter.initialize(MAX);
  ParticleEmitter.initializeFreeList(new SharedArrayBuffer(MAX * 2), new SharedArrayBuffer(8));
  ParticleEmitter.resetFreeListInterleaved(1);
}

for (const decals of [true, false]) {
  test(`a particle of a sheet's frame is drawn with that frame, decals ${decals ? 'on' : 'off'}`, { concurrency: false }, async () => {
    Layer.reset();
    Layer.initializeFromConfig({}, { decals: {}, castedShadows: {}, entities: {}, lighting: {} }, true);
    const { meta, textureOf } = install(decals);
    bindPool();
    const base = { count: 1, x: 1, y: 1, lifespan: 1000 };
    ParticleEmitter.emit({ ...base, texture: 'rock1' });
    ParticleEmitter.emit({ ...base, spritesheet: 'civil1', animation: 'hurt', frame: 2 });
    ParticleEmitter.emit({ ...base, spritesheet: 'civil1', animation: 'walk' });
    ParticleEmitter.emit({ ...base, spritesheet: 'civil1', animation: 'walk', frame: -1 });
    ParticleEmitter.emit({ ...base, texture: 'civil1_hurt_3' });
    ParticleEmitter.emit({ ...base, spritesheet: 'civil1', animation: 'hurt', frame: [1, 0] });
    assert.deepEqual(await drawn(meta, textureOf), ['civil1_hurt_1', 'civil1_hurt_2', 'civil1_hurt_3', 'civil1_walk_0', 'civil1_walk_2', 'rock1']);
    Layer.reset();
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
