// A MESH layer's paths the fill packs (colliderFillPack.test.js) do not see: its look on the stage, in Pixi's real MESH
// layer pass (meshLayerScene.mjs), and what a new life of a MeshRenderer slot starts from (GameObject._spawnAt).
import test from 'node:test';
import assert from 'node:assert/strict';

import { quietly } from '../bench/workerHarness.mjs';
import { buildMeshLayerScene } from '../helpers/meshLayerScene.mjs';
import { buildSaveWorld } from '../helpers/saveWorld.mjs';
import { MeshRenderer, MESH_NO_TEXTURE } from '../../src/components/meshRenderer.js';
import { GameObject } from '../../src/core/gameObject.js';
import { Layer } from '../../src/core/layer.js';
import { meshLookFullscreenUvs } from '../../src/render/meshLookUv.js';
import { SPRITE_TILE_MODE } from '../../src/util/configDefaults.js';

/** `fn` with console.warn silenced (the helper's scene has components no query numbered). */
async function silently(fn) {
  const warn = console.warn;
  console.warn = () => {};
  try {
    return await quietly(fn);
  } finally {
    console.warn = warn;
  }
}

test('a look on a plain MESH layer samples the fill RT on the stage (no second RT), its V flipped on WebGL only', async () => {
  const { px } = await silently(() => buildMeshLayerScene({ count: 2, layers: ['shade'] }));
  px.canvasWidth = 800;
  px.canvasHeight = 600;
  const cl = px.customLayers.byId[Layer.get('shade').id];
  // No look to compile in Node: the fill batch's program stands in, and a look's mesh gives it back when it goes.
  const look = cl.fillBatch.shader;
  px.lookShaders.create = () => look;
  const destroy = px._destroyCustomLayerPostProcess;
  px._destroyCustomLayerPostProcess = function (layer) {
    if (layer.shaderMesh) layer.shaderMesh.shader = null;
    return destroy.call(this, layer);
  };
  try {
    for (const webgpu of [true, false]) {
      px._useWebGpu = webgpu;
      await quietly(() => px.lookShaders.setLayerShader('shade', 'look', 'look'));
      assert.equal(cl.rtOut, null, 'the look reads the layer\'s RT directly');
      assert.equal(px._layerRuntime.shade, cl.shaderMesh);
      // A WebGL target is top-origin, so the look on the stage flips V; WebGPU's matches NDC and must not.
      assert.deepEqual(Array.from(cl.shaderMesh.geometry.attributes.aUV.buffer.data), Array.from(meshLookFullscreenUvs(!webgpu)),
        webgpu ? 'WebGPU' : 'WebGL');
    }
  } finally {
    px._useWebGpu = true;
  }
});

test('a look set in a MESH layer\'s config at init gets the stage look\'s V flip where the backend needs it (N-692)', async () => {
  for (const flip of [true, false]) {
    const { px } = await silently(() => buildMeshLayerScene({
      count: 2,
      layers: ['shade'],
      layerConfig: { shader: { fragment: 'look' } },
      beforeInit(worker) {
        worker.canvasWidth = 800;
        worker.canvasHeight = 600;
        // No look to compile in Node; the backend's flip stands in for WebGL's (true) and WebGPU's (false).
        worker.lookShaders.create = () => ({ resources: {} });
        worker.meshLayers.lookFlipV = () => flip;
      },
    }));
    const cl = px.customLayers.byId[Layer.get('shade').id];
    assert.equal(cl.meshLook, true, 'the look composes the MESH layer');
    assert.deepEqual(Array.from(cl.shaderMesh.geometry.attributes.aUV.buffer.data), Array.from(meshLookFullscreenUvs(flip)),
      flip ? 'flipped (WebGL)' : 'not flipped (WebGPU)');
  }
});

class Slab extends GameObject {}
Slab.components = [MeshRenderer];

test('a spawn resets the slot\'s mesh texture, tiling and outset, and repaints', async () => {
  await buildSaveWorld([{ class: Slab, pool: 2, live: 0 }]);
  // What the slot's last life left.
  for (let i = 0; i < 2; i++) {
    MeshRenderer.textureId[i] = 7;
    MeshRenderer.tileMode[i] = SPRITE_TILE_MODE.WORLD;
    MeshRenderer.repeatX[i] = 3;
    MeshRenderer.repeatY[i] = 2;
    MeshRenderer.tileOffsetU[i] = 9;
    MeshRenderer.tileOffsetV[i] = 4;
    MeshRenderer.visualOutset[i] = 5;
    MeshRenderer.renderDirty[i] = 0;
  }
  const epoch = MeshRenderer.paintEpoch[0];
  const i = GameObject._spawnAt(Slab, { x: 0, y: 0, _hotRestore: true }, -1, false);
  assert.ok(i >= 0);
  assert.equal(MESH_NO_TEXTURE, 0xffff);
  assert.equal(MeshRenderer.textureId[i], MESH_NO_TEXTURE, 'no texture');
  assert.deepEqual(
    [MeshRenderer.tileMode[i], MeshRenderer.repeatX[i], MeshRenderer.repeatY[i], MeshRenderer.tileOffsetU[i], MeshRenderer.tileOffsetV[i]],
    [0, 0, 0, 0, 0],
  );
  assert.equal(MeshRenderer.visualOutset[i], 0);
  assert.equal(MeshRenderer.renderDirty[i], 1);
  assert.equal(MeshRenderer.paintEpoch[0], (epoch + 1) >>> 0, 'the MESH layers repack');
});
