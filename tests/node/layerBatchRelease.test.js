// N-703: resource lifetime of a custom layer's batches beside its sprite batch (spriteBatchRelease.test.js): a MESH layer's
// collider fill and UV fill batches let go of every GPU resource they made, never what they were given, and the renderer
// lets them go where their layer goes (the custom layers made again, the scene's end before Pixi's application). Checked
// on real batches by what their fields reach.
import test from 'node:test';
import assert from 'node:assert/strict';

import { Buffer, Container, DOMAdapter, Geometry, Shader, TextureSource, WebWorkerAdapter } from '../../src/vendor/pixi.min.js';
import { ColliderFillBatch } from '../../src/render/colliderFillBatch.js';
import { MeshUvFillBatch } from '../../src/render/meshUvFillBatch.js';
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
}

test("the renderer lets a MESH layer's fill batches go where the layer goes: the layers made again, the scene's end before Pixi's application", async () => {
  const order = [];
  const batch = (label) => ({ destroy: () => order.push(label) });
  const px = cloneWorker(shared);
  px.customLayers.list = [
    { batch: null, fillBatch: batch('fill a'), uvFillBatch: batch('uv a') },
    { batch: batch('sprites b'), fillBatch: null, uvFillBatch: null },
    { batch: null, fillBatch: batch('fill c'), uvFillBatch: null },
  ];
  px.pixiApp = { destroy: () => order.push('application') };
  await px.releaseSceneResources();
  assert.deepEqual(order, ['sprites b', 'fill a', 'uv a', 'fill c', 'application']);

  const fresh = cloneWorker(shared);
  order.length = 0;
  fresh.customLayers.list = [{ batch: null, fillBatch: batch('old fill'), uvFillBatch: batch('old uv') }];
  await fresh.customLayers.initialize({}, true);
  assert.deepEqual(order, ['old fill', 'old uv']);
});
