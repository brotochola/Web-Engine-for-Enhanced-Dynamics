// E-660: a GPU particle ring's storage buffer on WebGPU, made at its first bind by Pixi's real GpuBufferSystem
// (scripts/buildPixi.mjs patchPixiSentRange): unmapped, with only the bytes the ring sent, not its whole array mapped and
// copied (18 MB of recipes at a layer's first emit); a buffer nobody tracks is still made Pixi's way.
import test from 'node:test';
import assert from 'node:assert/strict';

import { GpuParticleEnds } from '../../src/render/gpuParticleEnds.js';
import { GpuRingArray, RECIPES_SHAPE } from '../../src/render/gpuRingArray.js';
import { createBulletEnds, bindBulletEnds, writeBulletEnd } from '../../src/util/bulletEnds.js';
import { GPU_RECIPE_WORDS } from '../../src/util/gpuParticleLayout.js';
import { Buffer, BufferUsage, GpuBufferSystem } from '../../src/vendor/pixi.min.js';

const ITEMS = 1024;
const ITEM_BYTES = GPU_RECIPE_WORDS * 4;

/** A device that keeps each buffer's bytes, what it was made with and every write. */
function fakeDevice() {
  const made = [];
  const writes = [];
  const device = {
    createBuffer(descriptor) {
      const gpuBuffer = {
        bytes: new Uint8Array(descriptor.size),
        mapped: descriptor.mappedAtCreation,
        destroyed: false,
        getMappedRange() {
          if (!this.mapped) throw new Error('getMappedRange on a buffer made unmapped');
          return this.bytes.buffer;
        },
        unmap() { this.mapped = false; },
        destroy() { this.destroyed = true; },
      };
      made.push({ mappedAtCreation: descriptor.mappedAtCreation, size: descriptor.size, gpuBuffer });
      return gpuBuffer;
    },
    queue: {
      writeBuffer(gpuBuffer, offset, data, dataOffset, size) {
        writes.push([offset, size]);
        gpuBuffer.bytes.set(new Uint8Array(data, dataOffset, size), offset);
      },
    },
  };
  return { device, made, writes };
}

/** Pixi's GpuBufferSystem over `device`, as a WebGPU renderer holds it. */
function bufferSystem(device) {
  const system = new GpuBufferSystem({ uid: 7, gc: { now: 0, addResourceHash() {} } });
  system.contextChange({ device });
  return system;
}

/** A recipes ring of ITEMS items, every word garbage until written; `fill(item)` writes an item's words. */
function recipesRing() {
  const bits = new Uint32Array(ITEMS * GPU_RECIPE_WORDS).fill(0xdeadbeef);
  const ring = new GpuRingArray(bits, RECIPES_SHAPE, 'ring-recipes', null);
  const fill = (from, n) => {
    for (let i = from; i < from + n; i++) bits.fill(i + 1, i * GPU_RECIPE_WORDS, (i + 1) * GPU_RECIPE_WORDS);
  };
  return { bits, ring, fill };
}

/** The GPU copy's items [from, from + n), as words. */
function gpuItems(gpuBuffer, from, n) {
  return new Uint32Array(gpuBuffer.bytes.buffer, from * ITEM_BYTES, n * GPU_RECIPE_WORDS);
}

test('E-660: a ring\'s buffer is made unmapped at its first bind, with only the items sent before it; later sends are their own writes', () => {
  const { device, made, writes } = fakeDevice();
  const system = bufferSystem(device);
  const { bits, ring, fill } = recipesRing();
  fill(10, 10);
  ring.send(10, 10);
  fill(30, 5);
  ring.send(30, 5);

  const gpuBuffer = system.getGPUBuffer(ring.source);
  assert.equal(made.length, 1);
  assert.equal(made[0].mappedAtCreation, false, 'made unmapped: no mapped copy of the whole array');
  assert.equal(made[0].size, bits.byteLength);
  assert.deepEqual(writes, [[10 * ITEM_BYTES, 25 * ITEM_BYTES]], 'one write, from the first byte sent to the last');
  assert.deepEqual(gpuItems(gpuBuffer, 10, 25), bits.subarray(10 * GPU_RECIPE_WORDS, 35 * GPU_RECIPE_WORDS));
  assert.ok(gpuItems(gpuBuffer, 0, 10).every((w) => w === 0), 'what was never sent is not copied');
  assert.ok(gpuItems(gpuBuffer, 35, ITEMS - 35).every((w) => w === 0));

  writes.length = 0;
  assert.equal(system.updateBuffer(ring.source), gpuBuffer, 'the bind\'s update finds nothing more to send');
  assert.deepEqual(writes, []);

  fill(ITEMS - 4, 4);
  fill(0, 3);
  ring.send(ITEMS - 4, 7);
  assert.deepEqual(writes, [[(ITEMS - 4) * ITEM_BYTES, 4 * ITEM_BYTES], [0, 3 * ITEM_BYTES]], 'two pieces across the end');
  assert.deepEqual(gpuItems(gpuBuffer, ITEMS - 4, 4), bits.subarray((ITEMS - 4) * GPU_RECIPE_WORDS));
  assert.deepEqual(gpuItems(gpuBuffer, 0, 3), bits.subarray(0, 3 * GPU_RECIPE_WORDS));
  assert.equal(made.length, 1);

  ring.destroy();
  assert.equal(gpuBuffer.destroyed, true);
});

test('E-660: nothing sent before the first bind: the buffer is made unmapped and nothing is written', () => {
  const { device, made, writes } = fakeDevice();
  const { ring } = recipesRing();
  const gpuBuffer = bufferSystem(device).getGPUBuffer(ring.source);
  assert.equal(made[0].mappedAtCreation, false);
  assert.deepEqual(writes, []);
  assert.ok(gpuBuffer.bytes.every((b) => b === 0));
  ring.destroy();
});

test('E-660: a buffer made again (a new device) gets everything the ring sent before', () => {
  const { device, made, writes } = fakeDevice();
  const system = bufferSystem(device);
  const { bits, ring, fill } = recipesRing();
  fill(100, 8);
  ring.send(100, 8);
  const first = system.getGPUBuffer(ring.source);
  fill(4, 2);
  ring.send(4, 2);

  system.contextChange({ device });
  assert.equal(first.destroyed, true);
  writes.length = 0;
  const again = system.getGPUBuffer(ring.source);
  assert.equal(made.length, 2);
  assert.equal(made[1].mappedAtCreation, false);
  assert.deepEqual(writes, [[4 * ITEM_BYTES, 104 * ITEM_BYTES]]);
  assert.deepEqual(gpuItems(again, 4, 2), bits.subarray(4 * GPU_RECIPE_WORDS, 6 * GPU_RECIPE_WORDS));
  assert.deepEqual(gpuItems(again, 100, 8), bits.subarray(100 * GPU_RECIPE_WORDS, 108 * GPU_RECIPE_WORDS));
  ring.destroy();
});

test('E-660: a buffer nobody tracks is still made mapped with its whole array (Pixi\'s way)', () => {
  const { device, made, writes } = fakeDevice();
  const data = new Float32Array([1, 2, 3, 4, 5, 6, 7, 8]);
  const buffer = new Buffer({ data, usage: BufferUsage.VERTEX | BufferUsage.COPY_DST });
  assert.equal(buffer.weedSent.length, 0);
  const gpuBuffer = bufferSystem(device).getGPUBuffer(buffer);
  assert.equal(made[0].mappedAtCreation, true);
  assert.equal(gpuBuffer.mapped, false, 'unmapped after the copy');
  assert.deepEqual(writes, []);
  assert.deepEqual(new Float32Array(gpuBuffer.bytes.buffer), data);
  buffer.destroy();
});

test('E-660: the bullets\' ends table reaches the WebGPU buffer as it was when the renderer made it', () => {
  const { device } = fakeDevice();
  const sab = createBulletEnds(16);
  const table = bindBulletEnds(sab);
  writeBulletEnd(table, 3, 7, 250.5);
  writeBulletEnd(table, 15, 2, 10);
  const ends = new GpuParticleEnds(sab, null);
  const gpuBuffer = bufferSystem(device).getGPUBuffer(ends.source);
  assert.deepEqual(new Uint32Array(gpuBuffer.bytes.buffer), table.table);
  ends.destroy();
});
