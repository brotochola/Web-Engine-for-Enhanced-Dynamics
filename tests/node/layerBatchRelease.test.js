// N-703: resource lifetime of a custom layer's batches beside its sprite batch (spriteBatchRelease.test.js): a MESH layer's
// collider fill and UV fill batches and a LiquidFun layer's splat let go of every GPU resource they made, never what they
// were given, and the renderer lets them go where their layer goes (the custom layers made again, the scene's end before
// Pixi's application); so does the light's LiquidFun splat. Checked on real batches by what their fields reach.
import test from 'node:test';
import assert from 'node:assert/strict';

import { Buffer, Container, DOMAdapter, Geometry, Shader, TextureSource, WebWorkerAdapter } from '../../src/vendor/pixi.min.js';
import { ColliderFillBatch } from '../../src/render/colliderFillBatch.js';
import { MeshUvFillBatch } from '../../src/render/meshUvFillBatch.js';
import { LiquidFunDensitySplat } from '../../src/render/liquidFunDensitySplat.js';
import { readEngineShader } from './engineShaderSources.mjs';
import { cloneWorker, loadWorker } from '../bench/workerHarness.mjs';
import { assertAllDestroyed, assertNoneDestroyed, pixiObjects } from './pixiResourceWalk.mjs';

// GlProgram probes shader precision on a canvas; Node has none, and a context of null is enough.
globalThis.OffscreenCanvas ??= class {
  getContext() {
    return null;
  }
};

const shared = await loadWorker('pixiWorker.js', 'pixiRenderer');
DOMAdapter.set(WebWorkerAdapter);

const shaders = {
  colliderFill: readEngineShader('colliderFill.wgsl'),
  meshUvFill: readEngineShader('meshUvFill.wgsl'),
  colliderFillVert: readEngineShader('colliderFill.vert.glsl'),
  colliderFillFrag: readEngineShader('colliderFill.frag.glsl'),
  meshUvFillVert: readEngineShader('meshUvFill.vert.glsl'),
  meshUvFillFrag: readEngineShader('meshUvFill.frag.glsl'),
  lfSplat: readEngineShader('lfSplat.wgsl'),
  lfSplatVert: readEngineShader('lfSplat.vert.glsl'),
  lfSplatFrag: readEngineShader('lfSplat.frag.glsl'),
  lfLightSplat: readEngineShader('lfLightSplat.wgsl'),
  lfLightSplatVert: readEngineShader('lfLightSplat.vert.glsl'),
  lfLightSplatFrag: readEngineShader('lfLightSplat.frag.glsl'),
};

for (const useWebGpu of [false, true]) {
  const backend = useWebGpu ? 'WebGPU' : 'WebGL';
  const makers = [
    ['collider fill', (opts) => new ColliderFillBatch({ capacity: 8, ...opts })],
    ['UV fill', (opts) => new MeshUvFillBatch({ capacity: 8, indexCapacity: 12, entities: 4, ...opts })],
  ];
  for (const [what, make] of makers) {
    test(`${backend}: a MESH layer's ${what} batch lets go of what it made, not what it was given`, () => {
      const atlas = new TextureSource({ width: 8, height: 8, label: 'atlas' });
      const lut = new TextureSource({ width: 8, height: 1, label: 'lut' });
      const batch = make({ useWebGpu, shaders, atlasSource: atlas, lutSource: lut, label: what });
      const stage = new Container();
      stage.addChild(batch.mesh);
      const made = pixiObjects(batch, [atlas, lut]);
      for (const C of [Buffer, Geometry, Shader, Container, TextureSource]) {
        assert.ok([...made].some((o) => o instanceof C), `${what}: a ${C.name} of its own`);
      }
      batch.destroy();
      assertAllDestroyed(made, what);
      assert.equal(batch.mesh.parent, null, 'off the stage');
      assertNoneDestroyed(new Set([atlas, lut]), 'what it was given');
      batch.destroy();
    });
  }

  test(`${backend}: a LiquidFun layer's splat and the light's (in its RGB-only host) let go of what they made: the light's made again, the scene's end`, async () => {
    const px = cloneWorker(shared);
    px._useWebGpu = useWebGpu;
    px._engineShaders = shaders;
    const layerSplat = new LiquidFunDensitySplat({ capacity: 16, label: 'lf-splat-water', useWebGpu, shaders });
    px.customLayers.list = [{ batch: null, fillBatch: null, uvFillBatch: null, splatBatch: layerSplat }];
    px.lighting.createLiquidFunLightSplat(16);
    const first = px.lighting.lfLightSplat;
    assert.ok(first !== null && first.lightHost !== null, 'the light splat in its host');
    const layerMade = pixiObjects(layerSplat, []);
    const firstMade = pixiObjects(first, []);
    for (const C of [Buffer, Geometry, Shader, Container]) {
      assert.ok([...layerMade].some((o) => o instanceof C) && [...firstMade].some((o) => o instanceof C), `a ${C.name} of each's own`);
    }
    px.lighting.createLiquidFunLightSplat(16);
    assertAllDestroyed(firstMade, 'the light splat made again: the first');
    const second = px.lighting.lfLightSplat;
    const secondMade = pixiObjects(second, []);
    assertNoneDestroyed(secondMade, 'the light splat made again: the new one');
    assertNoneDestroyed(layerMade, "the layer's splat meanwhile");
    px.pixiApp = { destroy() {} };
    await px.releaseSceneResources();
    assertAllDestroyed(layerMade, "the scene's end: the layer's splat");
    assertAllDestroyed(secondMade, "the scene's end: the light's");
    assert.equal(px.lighting.lfLightSplat, null);
  });
}

test("the renderer lets a layer's fill batches and splat go where the layer goes (the layers made again, the scene's end), the light's splat at the scene's end, before Pixi's application", async () => {
  const order = [];
  const batch = (label) => ({ destroy: () => order.push(label) });
  const px = cloneWorker(shared);
  px.customLayers.list = [
    { batch: null, fillBatch: batch('fill a'), uvFillBatch: batch('uv a'), splatBatch: null },
    { batch: batch('sprites b'), fillBatch: null, uvFillBatch: null, splatBatch: null },
    { batch: null, fillBatch: batch('fill c'), uvFillBatch: null, splatBatch: null },
    { batch: null, fillBatch: null, uvFillBatch: null, splatBatch: batch('splat d') },
  ];
  px.lighting.lfLightSplat = batch('light splat');
  px.pixiApp = { destroy: () => order.push('application') };
  await px.releaseSceneResources();
  assert.deepEqual(order, ['sprites b', 'fill a', 'uv a', 'fill c', 'splat d', 'light splat', 'application']);

  const fresh = cloneWorker(shared);
  order.length = 0;
  fresh.customLayers.list = [{ batch: null, fillBatch: batch('old fill'), uvFillBatch: batch('old uv'), splatBatch: batch('old splat') }];
  await fresh.customLayers.initialize({}, true);
  assert.deepEqual(order, ['old fill', 'old uv', 'old splat']);
});
