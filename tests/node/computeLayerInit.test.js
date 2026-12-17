// N-692: a compute layer through Pixi's real init of the custom layers (customLayers.initialize), on a stand-in WebGPU
// device: the texture its look samples is the compute layer's own, which Pixi must not upload (its placeholder bytes are
// not a picture of its size) or collect; the compute pass writes it on the GPU.
import test from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker, quietly } from '../bench/workerHarness.mjs';
import { Layer } from '../../src/core/layer.js';

const BUILT_IN_LAYERS = { decals: {}, castedShadows: {}, entities: {}, lighting: {} };

/** A WebGPU device that makes empty objects and compiles any WGSL. */
function standInDevice() {
  globalThis.GPUBufferUsage = { UNIFORM: 1, COPY_DST: 2, STORAGE: 4 };
  globalThis.GPUTextureUsage = { TEXTURE_BINDING: 1, COPY_DST: 2, COPY_SRC: 4, STORAGE_BINDING: 8 };
  globalThis.GPUShaderStage = { COMPUTE: 1 };
  return {
    createBuffer: () => ({ destroy() {} }),
    createTexture: () => ({ destroy() {}, createView() { return {}; } }),
    createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createComputePipeline: () => ({}),
    createBindGroup: () => ({}),
    queue: { writeBuffer() {}, submit() {} },
  };
}

test('a compute layer\'s look samples the compute layer\'s texture, which Pixi neither uploads nor collects', async () => {
  const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
  try {
    Layer.reset();
    Layer.initializeFromConfig({ sim: { shader: { fragment: 'look', compute: 'sim', maxBodies: 8 } } }, BUILT_IN_LAYERS, true);
    const layerData = Layer.getSerializableData();
    // The loader puts each pass's WGSL in.
    const meta = layerData.metadata.layers.find((l) => l && l.name === 'sim');
    for (const pass of meta.compute.passes) pass.code = '@compute @workgroup_size(1) fn main() {}';
    px._useWebGpu = true;
    px.canvasWidth = 800;
    px.canvasHeight = 600;
    px.config = { layers: {}, canvasWidth: 800, canvasHeight: 600 };
    px.pixiApp = { stage: { addChild() {}, sortChildren() {} }, renderer: { gpu: { device: standInDevice() } } };
    // No look to compile in Node: the stand-in keeps the texture the look was given.
    let sampled = null;
    px.lookShaders.create = (fragment, source) => {
      sampled = source;
      return { resources: {} };
    };
    await quietly(() => px.customLayers.initialize({ config: px.config, layerData, customLayerRenderQueues: [] }));
    const cl = px.customLayers.byId[Layer.get('sim').id];
    assert.ok(cl.compute, 'the compute layer compiled');
    assert.ok(sampled !== null && sampled === cl.lookSource && cl.compute.lookSource === cl.lookSource,
      'the look samples what the compute layer writes');
    // 'external': Pixi's texture systems have no uploader by that name, so the placeholder's 4 bytes never go up as an
    // 8x8 texture (before the compute layer's first step binds its own texture to the source).
    assert.equal(cl.lookSource.uploadMethodId, 'external');
    assert.equal(cl.lookSource.autoGarbageCollect, false);
  } finally {
    Layer.reset();
  }
});
