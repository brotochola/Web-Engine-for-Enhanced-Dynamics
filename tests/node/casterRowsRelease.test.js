// N-703: resource lifetime of the shadow maps' keyed caster rows (KeyedCasterRows, the renderer's gpuCasterBatch): destroy
// lets go of each ring slot's geometries and buffers, the piece rows' too, never what they were given; the renderer lets
// them go where they go (the casters made again, the scene's end before Pixi's application). Checked on real rows by what
// their fields reach.
import test from 'node:test';
import assert from 'node:assert/strict';

import { Buffer, DOMAdapter, Geometry, TextureSource, WebWorkerAdapter } from '../../src/vendor/pixi.min.js';
import { KeyedCasterRows } from '../../src/render/keyedCasterRows.js';
import {
  GPU_KEYED_CASTER_FLOATS, GPU_KEYED_STAMP_FLOATS, PIECE_CAST_LAYER0, PIECE_CAST_ROOT_STEP, frameWordFloat,
} from '../../src/render/gpuQueueLayout.js';
import { cloneWorker, loadWorker } from '../bench/workerHarness.mjs';
import { assertAllDestroyed, assertNoneDestroyed, pixiObjects } from './pixiResourceWalk.mjs';

globalThis.OffscreenCanvas ??= class {
  getContext() {
    return null;
  }
};

const shared = await loadWorker('pixiWorker.js', 'pixiRenderer');
DOMAdapter.set(WebWorkerAdapter);

for (const useWebGpu of [false, true]) {
  const backend = useWebGpu ? 'WebGPU' : 'WebGL';
  test(`${backend}: keyed caster rows let go of every ring slot's geometries and buffers, the piece rows' too, not what they were given`, () => {
    const atlas = new TextureSource({ width: 8, height: 8, label: 'atlas' });
    const lut = new TextureSource({ width: 8, height: 1, label: 'lut' });
    const casters = new KeyedCasterRows({ capacity: 8, useWebGpu, atlasSource: atlas, lutSource: lut });
    const rows = new Float32Array(4 * GPU_KEYED_STAMP_FLOATS);
    // Both ring slots' sun and stamp rows, and a piece root's rows (its layers expanded into rows of their own).
    for (let f = 0; f < 2; f++) {
      assert.ok(casters.commit(rows, 4, GPU_KEYED_STAMP_FLOATS) !== null);
      assert.ok(casters.commit(rows, 4, GPU_KEYED_CASTER_FLOATS) !== null);
    }
    rows[3] = frameWordFloat(PIECE_CAST_LAYER0 + PIECE_CAST_ROOT_STEP * 3);
    for (let f = 0; f < 2; f++) assert.ok(casters.commit(rows, 4, GPU_KEYED_STAMP_FLOATS, null, true) !== null);
    const made = pixiObjects(casters, [atlas, lut]);
    assert.equal([...made].filter((o) => o instanceof Geometry).length, 8, 'two ring slots of sun and stamp rows, plain and pieces');
    assert.ok([...made].filter((o) => o instanceof Buffer).length >= 4, 'the ring buffers');
    casters.destroy();
    assertAllDestroyed(made, 'the caster rows');
    assertNoneDestroyed(new Set([atlas, lut]), 'what they were given');
    casters.destroy();
  });
}

test("the renderer lets the casters' rows go where they go: made again, and at the scene's end before Pixi's application", async () => {
  const px = cloneWorker(shared);
  px.config = { lighting: {} };
  px.renderQueueMaxItems = 16;
  px.shadowMaps.create();
  const first = px.gpuCasterBatch;
  assert.ok(first instanceof KeyedCasterRows);
  first.commit(new Float32Array(2 * GPU_KEYED_STAMP_FLOATS), 2, GPU_KEYED_STAMP_FLOATS);
  const given = Object.values(first.resources);
  const firstMade = pixiObjects(first, given);
  px.shadowMaps.create();
  assert.notEqual(px.gpuCasterBatch, first);
  assertAllDestroyed(firstMade, 'the casters made again: the first');
  assertNoneDestroyed(new Set(given.filter((o) => o instanceof TextureSource)), 'the atlas and the LUT they were given');

  const order = [];
  px.gpuCasterBatch = { destroy: () => order.push('casters') };
  px.pixiApp = { destroy: () => order.push('application') };
  await px.releaseSceneResources();
  assert.deepEqual(order, ['casters', 'application']);
  assert.equal(px.gpuCasterBatch, null);
});
