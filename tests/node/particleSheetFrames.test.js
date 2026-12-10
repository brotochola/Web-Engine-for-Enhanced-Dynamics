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
import { _paint, bindMeshPaint } from '../../src/render/colliderFillBatch.js';
import { bindPublishedList, createPublishedList } from '../../src/util/publishedList.js';

const MAX = 8;

/** Textures, then a sheet of two animations; the json lists its frames in another order than the animations do. */
function atlasJson() {
  const animations = {};
  for (const name of ['_empty', 'rock1', '_bulletTrail', '_lightHalo', '_whiteCircle']) animations[name] = [name];
  const proxy = { isProxy: true, targetSheet: 'bigAtlas', prefix: 'civil1_', animations: {}, indexToName: {} };
  Object.entries({ walk: 3, hurt: 4 }).forEach(([anim, count], index) => {
    const prefixedName = `civil1_${anim}`;
    animations[prefixedName] = Array.from({ length: count }, (_, f) => `${prefixedName}_${f}`);
    proxy.animations[anim] = { originalName: anim, prefixedName, index };
    proxy.indexToName[index] = anim;
  });
  const frames = {};
  for (const name of Object.values(animations).flat().reverse()) {
    frames[name] = { frame: { x: 0, y: 0, w: 4, h: 4 }, sourceSize: { w: 4, h: 4 } };
  }
  return { animations, frames, meta: { proxySheets: { civil1: proxy } } };
}

/** The atlas installed by the scene, its texture metadata, and the texture (its place in the flat list) of each frame. */
function install(decals) {
  const json = atlasJson();
  SpriteSheetRegistry.clearForSceneUnload();
  const scene = Object.create(Scene.prototype);
  Object.assign(scene, { config: { particle: { decals } }, loadedSpritesheets: {}, imageUrls: {}, loadedAdobeAnimateAssets: {} });
  scene._installBigAtlas({
    json, imageBitmaps: [], decals: decals ? decalTexturesFrom(json, (x, y, w, h) => new Uint8ClampedArray(w * h * 4)) : null,
  });
  return { meta: scene.buildTextureMetadata(), textureOf: Object.values(json.animations).flat() };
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
  install(false);
  const json = atlasJson();
  assets.loadSpritesheets({ bigAtlas: { imageBitmaps: [{ width: 64, height: 32 }], json } });
  GpuParticles.layers[0] = {}; // a GPU layer in the scene: the table is made
  try {
    assets.rebuildGpuAnimStartLookup();
  } finally {
    GpuParticles.layers.length = 0;
  }
  for (const name of ['rock1', 'civil1_hurt_2', 'civil1_walk_1', 'civil1_hurt_0']) {
    const id = SpriteSheetRegistry.getTextureId(name);
    const picture = assets.textures[name];
    assert.equal(assets.flatTextures[assets.gpuAnimStartRgba[id * 4]], picture, `a GPU particle of ${name}`);
    bindMeshPaint(0, { meshTextureId: [resolveMeshTextureId(name)], animationFrameStart: assets.textureIdStart });
    assert.equal(assets.flatTextures[_paint.texId], picture, `a mesh of ${name}`);
  }
});
