// DX-GPUDECO: the renderer makes the decorations' copy with the entity count (its parents' rows), and refuses at load a copy
// taller than the GPU binds: MAX_TEXTURE_SIZE rows on WebGL, maxStorageBufferBindingSize / DECO_COPY_ROW_BYTES on WebGPU.
import test from 'node:test';
import assert from 'node:assert/strict';

import { DECO_COPY_ROW_BYTES, decorationCopyTexRows } from '../../src/render/decorationCopy.js';
import { cloneWorker, loadWorker } from '../bench/workerHarness.mjs';

const SLOTS = 5000;
const ENTITIES = 3000;

async function renderer(webgpu, limit) {
  const px = cloneWorker(await loadWorker('pixiWorker.js', 'pixiRenderer'));
  px._useWebGpu = webgpu;
  px._decoCopy = null;
  px.maxDecorations = 0;
  px.globalEntityCount = ENTITIES;
  px.pixiApp = webgpu
    ? { renderer: { gpu: { device: { limits: { maxStorageBufferBindingSize: limit * DECO_COPY_ROW_BYTES } } } } }
    : { renderer: { gl: { MAX_TEXTURE_SIZE: 0x0d33, getParameter: () => limit } } };
  return px;
}

test('a copy taller than the GPU binds is a load error, on WebGL and on WebGPU', async () => {
  const rows = decorationCopyTexRows(SLOTS, ENTITIES);
  for (const webgpu of [false, true]) {
    const px = await renderer(webgpu, rows - 1);
    px.maxDecorations = SLOTS;
    assert.throws(() => px._decorationCopy(), /decorations' copy needs/, webgpu ? 'WebGPU' : 'WebGL');
    assert.equal(px._decoCopy, null);
  }
});

test('the copy holds a parent row for every entity', async () => {
  const px = await renderer(true, 1 << 20);
  // No device in Node: a buffer write goes nowhere.
  px.gpuRecording.writeRangeGpu = () => {};
  const copy = px._decorationCopy();
  assert.equal(copy.entities, ENTITIES);
  assert.equal(copy.texRows, decorationCopyTexRows(0, ENTITIES));
});
