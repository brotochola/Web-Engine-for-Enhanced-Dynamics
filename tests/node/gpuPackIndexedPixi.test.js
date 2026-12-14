// E-162, wired: Pixi's entity batch on pre-render's queues. On WebGPU its statics go to a storage buffer, and a device
// that cannot bind it stops the batch, saying why. (Its frames are the keyed tests': gpuPackKeyedPixi and the rest.)
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Transform } from '../../src/components/transform.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { GameObject } from '../../src/core/gameObject.js';
import { Query } from '../../src/core/query.js';
import { createViews } from '../../src/render/renderQueueLayout.js';
import { createGpuQueueViews } from '../../src/render/gpuQueueLayout.js';
import { WASM_DEFAULTS } from '../../src/util/configDefaults.js';
import { createSceneSharedBuffers } from '../../src/util/sceneSharedBuffers.js';
import { loadWorker, quietly } from '../bench/workerHarness.mjs';
import { readEngineShader } from './engineShaderSources.mjs';

const MAX = 3000;

const GPU_SHADERS = { sprite: readEngineShader('instancedSprite.wgsl') };

class Thing extends GameObject {}
Thing.components = [SpriteRenderer];

function scene() {
  Query.reset();
  const s = {
    totalEntityCount: 64,
    nextComponentId: 2,
    registeredClasses: [{ class: Thing, count: 64, startIndex: 0, entityType: 0, components: Thing.components }],
    componentPools: {
      Transform: { ComponentClass: Transform },
      SpriteRenderer: { ComponentClass: SpriteRenderer },
    },
    config: {
      worldWidth: 4000,
      worldHeight: 4000,
      canvasWidth: 800,
      canvasHeight: 600,
      particle: { maxParticlesPerThread: 0 },
      decoration: { maxDecorations: 0 },
      bullet: { maxBullets: 0 },
      physics: { maxJoints: 0 },
      spatial: { cellSize: 100, maxNeighbors: 8, maxEntitiesPerCell: 64, rowsPerBlock: 2, numberOfSpatialWorkers: 1 },
      lighting: { enabled: false, maxLights: 10, shadows: false, maxFlashes: 0 },
      logic: { staggeredUpdates: false },
      debug: { maxDebugDrawEntries: 1 },
      navigation: { enabled: false },
      renderer: { maxVisibleRenderables: MAX, ySort: true, backend: 'webgl' },
      preRender: { packGpuSprites: 'preRender', sortSprites: 'preRender' },
      layers: {},
      wasm: { ...WASM_DEFAULTS },
    },
    buffers: { componentData: {} },
    views: {},
    camera: { zoom: 1, x: 0, y: 0 },
    inputBufferSize: 1,
    keyMap: {},
    updateKeyboardBuffer() {},
    preInitializeEntityTypeArrays() {},
    constructor: { queries: [] },
  };
  createSceneSharedBuffers(s);
  return s;
}

/** Pixi on WebGPU over the scene's queues, its device's storage binding size `maxStorageBytes`. */
async function bindPixi(px, s, maxStorageBytes) {
  const m = s.renderQueueMemory;
  const caps = s.gpuQueueCaps;
  px.config = s.config;
  px._ySort = false;
  px._packGpuSpritesOn = 'preRender';
  px._queueInterp = false;
  px._lightGlowAdd = false;
  px._useWebGpu = true;
  px._engineShaders = GPU_SHADERS;
  px.pixiApp = { renderer: { gpu: { device: { limits: { maxStorageBufferBindingSize: maxStorageBytes } } } } };
  px.renderQueueEnabled = true;
  px.renderQueueMaxItems = MAX;
  px.atlasScaleMode = 'linear';
  for (const b of [0, 1]) {
    const views = createViews(m.buffer, MAX, b ? m.layout.queueBByte : m.layout.queueAByte);
    px.renderQueueBuffers[b] = views;
    px._sortKeyU32ByBuf[b] = views.sortKeyU32;
    px.renderQueueCameraBuffers[b] = null;
    px.renderQueuePoseReadyBuffers[b] = null;
  }
  px.gpuQueueBuffers = [
    createGpuQueueViews(m.buffer, caps, m.layout.gpuAByte),
    createGpuQueueViews(m.buffer, caps, m.layout.gpuBByte),
  ];
  px.createEntitiesInstancedBatch(MAX);
}

test('on WebGPU a device that cannot bind the statics stops the entity batch, saying why', async () => {
  const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
  const s = await quietly(() => scene());
  await assert.rejects(() => quietly(() => bindPixi(px, s, 1024)), /storage buffer of \d+ bytes/);
});
