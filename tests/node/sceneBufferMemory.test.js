import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildSceneMemoryUsageReport,
  buildMemoryUsageSummary,
  formatBytes,
  getSharedBufferSize,
} from '../../src/util/sceneBufferMemory.js';
import { PHYSICS_STATS } from '../../src/util/workersUtils.js';
import { BulletComponent } from '../../src/components/bulletComponent.js';
import { DecorationComponent } from '../../src/components/decorationComponent.js';

test('buildMemoryUsageSummary summarizes nested SharedArrayBuffer trees', () => {
  const buffers = {
    inputData: new SharedArrayBuffer(64),
    workerData: {
      frameRate: new SharedArrayBuffer(128),
      nested: [null, new SharedArrayBuffer(32)],
    },
    ignored: {
      value: 123,
      child: null,
    },
  };

  const summary = buildMemoryUsageSummary(buffers);

  assert.equal(summary.totalBytes, 224);
  assert.equal(summary.totalFormatted, '224.00 B');
  assert.equal(summary.bufferCount, 3);
  assert.deepEqual(summary.flatBreakdown, {
    inputData: 64,
    'workerData.frameRate': 128,
    'workerData.nested.1': 32,
  });
  assert.equal(summary.categories.inputData.totalBytes, 64);
  assert.equal(summary.categories.workerData.totalBytes, 160);
  assert.equal(summary.categories.workerData.children.frameRate.totalBytes, 128);
  assert.equal(summary.categories.workerData.children.nested.children['1'].totalBytes, 32);
  assert.equal(summary.categories.inputData.children, null);
});

test('buildMemoryUsageSummary counts a buffer held under several keys once', () => {
  // The spatial memory is the neighbour, position and grid buffer at once (E-78).
  const memory = new SharedArrayBuffer(4096);
  const summary = buildMemoryUsageSummary({
    neighborData: memory,
    gridBuffer: memory,
    componentData: { Decoration: new SharedArrayBuffer(64), Alias: memory },
  });
  assert.equal(summary.totalBytes, 4096 + 64);
  assert.equal(summary.bufferCount, 2);
  assert.deepEqual(summary.flatBreakdown, { neighborData: 4096, 'componentData.Decoration': 64 });
});

test('buildMemoryUsageSummary returns the empty summary for missing buffers', () => {
  assert.deepEqual(buildMemoryUsageSummary(null), {
    totalBytes: 0,
    totalFormatted: '0 B',
    bufferCount: 0,
    categories: {},
    flatBreakdown: {},
  });
});

test('getSharedBufferSize returns either total bytes or full breakdown', () => {
  const buffers = {
    a: new SharedArrayBuffer(16),
    group: {
      b: new SharedArrayBuffer(48),
    },
  };

  assert.equal(getSharedBufferSize(buffers), 64);
  assert.deepEqual(getSharedBufferSize(buffers, true), {
    total: 64,
    totalFormatted: '64.00 B',
    breakdown: {
      a: 16,
      'group.b': 48,
    },
    categories: {
      a: {
        totalBytes: 16,
        totalFormatted: '16.00 B',
        bufferCount: 1,
        children: null,
      },
      group: {
        totalBytes: 48,
        totalFormatted: '48.00 B',
        bufferCount: 1,
        children: {
          b: {
            totalBytes: 48,
            totalFormatted: '48.00 B',
            bufferCount: 1,
            children: null,
          },
        },
      },
    },
    bufferCount: 2,
  });
});

test('formatBytes preserves the existing scene formatting', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(1024), '1.00 KB');
  assert.equal(formatBytes(1536), '1.50 KB');
});

test('buildSceneMemoryUsageReport includes component allocation metadata', () => {
  class ReportTransform {}
  class ReportRigidBody {}

  const scene = {
    totalEntityCount: 12,
    config: {
      decoration: { maxDecorations: 20 },
      bullet: { maxBullets: 0 },
    },
    registeredClasses: [
      { count: 5, components: [ReportTransform, ReportRigidBody] },
      { count: 7, components: [ReportTransform] },
    ],
    buffers: {
      componentData: {
        ReportTransform: new SharedArrayBuffer(48),
        ReportRigidBody: new SharedArrayBuffer(96),
        DecorationComponent: new SharedArrayBuffer(160),
      },
      neighborData: new SharedArrayBuffer(24),
    },
  };

  const report = buildSceneMemoryUsageReport(scene);

  assert.equal(report.totalBytes, 328);
  assert.equal(report.componentAllocations.ReportTransform.bytes, 48);
  assert.equal(report.componentAllocations.ReportTransform.capacity, 12);
  assert.equal(report.componentAllocations.ReportTransform.entityTypeCount, 2);
  assert.equal(report.componentAllocations.ReportTransform.entityPoolSlots, 12);
  assert.equal(report.componentAllocations.ReportTransform.estimatedUnusedSlots, 0);
  assert.equal(report.componentAllocations.ReportTransform.estimatedUnusedBytes, 0);

  assert.equal(report.componentAllocations.ReportRigidBody.bytes, 96);
  assert.equal(report.componentAllocations.ReportRigidBody.capacity, 12);
  assert.equal(report.componentAllocations.ReportRigidBody.entityTypeCount, 1);
  assert.equal(report.componentAllocations.ReportRigidBody.entityPoolSlots, 5);
  assert.equal(report.componentAllocations.ReportRigidBody.bytesPerSlot, 8);
  assert.equal(report.componentAllocations.ReportRigidBody.estimatedUsedSlots, 5);
  assert.equal(report.componentAllocations.ReportRigidBody.estimatedUnusedSlots, 7);
  assert.equal(report.componentAllocations.ReportRigidBody.estimatedUnusedBytes, 56);
  assert.equal(report.componentAllocations.ReportRigidBody.estimatedUnusedFormatted, '56.00 B');
  assert.equal(report.componentAllocations.ReportRigidBody.dedicatedPool, false);

  assert.equal(report.componentAllocations.DecorationComponent.bytes, 160);
  assert.equal(report.componentAllocations.DecorationComponent.capacity, 20);
  assert.equal(report.componentAllocations.DecorationComponent.entityTypeCount, 0);
  assert.equal(report.componentAllocations.DecorationComponent.entityPoolSlots, 0);
  assert.equal(report.componentAllocations.DecorationComponent.estimatedUsedSlots, 20);
  assert.equal(report.componentAllocations.DecorationComponent.estimatedUnusedSlots, 0);
  assert.equal(report.componentAllocations.DecorationComponent.dedicatedPool, true);
});

test('N-733: a pool laid in the render-queue memory is charged its own block, not the whole memory', () => {
  // Decorations and bullets sit at a byte of one shared memory (componentDataByte). The bullets were charged all of it.
  const memory = new SharedArrayBuffer(16 * 1024 * 1024);
  const report = buildSceneMemoryUsageReport({
    totalEntityCount: 10,
    config: { decoration: { maxDecorations: 1000 }, bullet: { maxBullets: 2000 } },
    registeredClasses: [],
    buffers: {
      renderQueue: memory,
      componentData: { DecorationComponent: memory, BulletComponent: memory },
      componentDataByte: { DecorationComponent: 4096, BulletComponent: 2 * 1024 * 1024 },
    },
  });
  const { DecorationComponent: decorations, BulletComponent: bullets } = report.componentAllocations;
  assert.equal(decorations.bytes, DecorationComponent.getBufferSize(1000));
  assert.equal(bullets.bytes, BulletComponent.getBufferSize(2000));
  assert.ok(bullets.bytesPerSlot < 200, `${bullets.bytesPerSlot} bytes a bullet`);
  assert.equal(bullets.dedicatedPool, true);
  assert.equal(bullets.estimatedUnusedSlots, 0);
});

test('buildSceneMemoryUsageReport reads Box2D HEAP used from physics stats', () => {
  const physicsStats = new SharedArrayBuffer(PHYSICS_STATS.BUFFER_SIZE);
  const f32 = new Float32Array(physicsStats);
  f32[PHYSICS_STATS.HEAP_USED_KB] = 48 * 1024; // 48 MB
  f32[PHYSICS_STATS.HEAP_HIGH_WATER_KB] = 64 * 1024; // 64 MB
  f32[PHYSICS_STATS.MEMORY_PEAK_KB] = 2048 * 1024; // 2 GB, past int32

  const sab = new SharedArrayBuffer(64 * 1024);
  const report = buildSceneMemoryUsageReport({
    totalEntityCount: 0,
    config: {},
    registeredClasses: [],
    buffers: { physicsStats },
    box2dHotFields: { sab, bodyCapacity: 1000, channelOffsets: {} },
  });

  assert.equal(report.box2dHeap.ready, true);
  assert.equal(report.box2dHeap.reservedBytes, sab.byteLength);
  assert.equal(report.box2dHeap.usedBytes, 48 * 1024 * 1024);
  assert.equal(report.box2dHeap.highWaterBytes, 64 * 1024 * 1024);
  assert.equal(report.box2dHeap.peakBytes, 2048 * 1024 * 1024);
});
