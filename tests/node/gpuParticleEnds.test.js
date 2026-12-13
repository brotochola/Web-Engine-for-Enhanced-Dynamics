// DX-GPUBULLETS: the bullets' ends, from the particle worker's table (bulletEnds.js) to the GPU (gpuParticleEnds.js):
// what a frame sends, and that the texture goes with it.
import test from 'node:test';
import assert from 'node:assert/strict';

import { GpuParticleEnds } from '../../src/render/gpuParticleEnds.js';
import {
  BULLET_ENDS, bindBulletEnds, bulletEndSlots, createBulletEnds, publishBulletEnds, writeBulletEnd,
} from '../../src/util/bulletEnds.js';
import { GPU_ENDS } from '../../src/util/gpuParticleLayout.js';
import { fakeRingTextures } from '../helpers/fakeRingTextures.mjs';

test('the table holds a power of two of slots, two words each, every one of generation 0', () => {
  assert.equal(bulletEndSlots(2048), 2048);
  assert.equal(bulletEndSlots(2049), 4096);
  const ends = bindBulletEnds(createBulletEnds(100));
  assert.equal(ends.table.length, 128 * GPU_ENDS.WORDS);
  assert.ok(ends.table.every((w) => w === 0));
});

test('a bullet\'s end is its generation and its ms, listed for the renderer once published', () => {
  const ends = bindBulletEnds(createBulletEnds(16));
  writeBulletEnd(ends, 3, 7, 250.5);
  assert.equal(Atomics.load(ends.header, BULLET_ENDS.WRITTEN), 0, 'not seen before it is published');
  publishBulletEnds(ends);
  assert.equal(Atomics.load(ends.header, BULLET_ENDS.WRITTEN), 1);
  assert.equal(ends.table[3 * 2 + GPU_ENDS.GENERATION], 7);
  assert.equal(ends.tableFloats[3 * 2 + GPU_ENDS.END_F], 250.5);
  assert.equal(ends.ring[0], 3);
});

test('a frame sends the span of the slots written since the last, all of them when the ring was lapped', () => {
  const sab = createBulletEnds(2048);
  const writer = bindBulletEnds(sab);
  const textures = fakeRingTextures();
  const gpu = new GpuParticleEnds(sab, textures);
  try {
    assert.deepEqual(textures.sent, [['ends', 0, 2048]], 'the whole table once, with its storage');
    textures.sent.length = 0;
    gpu.update();
    assert.deepEqual(textures.sent, [], 'nothing new, nothing sent');
    writeBulletEnd(writer, 700, 1, 10);
    writeBulletEnd(writer, 5, 1, 20);
    publishBulletEnds(writer);
    gpu.update();
    assert.deepEqual(textures.sent, [['ends', 5, 696]]);
    textures.sent.length = 0;
    for (let k = 0; k <= BULLET_ENDS.RING_SLOTS; k++) writeBulletEnd(writer, k & 15, 2, 30);
    publishBulletEnds(writer);
    gpu.update();
    assert.deepEqual(textures.sent, [['ends', 0, 2048]], 'more than the ring holds: the whole table');
  } finally {
    gpu.destroy();
  }
  assert.ok(textures.made.length === 1 && textures.made[0].destroyed, 'the texture goes with it');
});

test('a scene without bullets binds a table of one slot, a buffer on WebGPU', () => {
  const gpu = new GpuParticleEnds(null, null);
  assert.equal(gpu.source.data.length, GPU_ENDS.WORDS);
  gpu.update();
  gpu.destroy();
  assert.ok(gpu.source.destroyed);
});
