import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bindBodySyncBuffers,
  bumpBodyGeneration,
  poseRotationLive,
} from '../../src/box2d/box2dBodySync.js';

test('spawn bump drops the previous pose in every buffer of the ring', () => {
  const n = 4;
  const bytes = n * 16;
  const dataA = new SharedArrayBuffer(bytes);
  const dataB = new SharedArrayBuffer(bytes);
  const dataC = new SharedArrayBuffer(bytes);
  const dataD = new SharedArrayBuffer(bytes);
  const rotD = new Float32Array(dataD, n * 8, n);
  rotD[2] = 1;
  const rotA = new Float32Array(dataA, n * 8, n);
  const rotB = new Float32Array(dataB, n * 8, n);
  const sinA = new Float32Array(dataA, n * 12, n);
  const sinB = new Float32Array(dataB, n * 12, n);
  rotA[2] = 1;
  rotB[2] = 1;
  sinA[2] = 0.2;
  sinB[2] = 0.2;
  bindBodySyncBuffers({
    bodyDirtyFlags: new SharedArrayBuffer(n * 4),
    bodyDirtyWords: new SharedArrayBuffer(4),
    bodyGeneration: new SharedArrayBuffer(n * 4),
    poseData: [dataA, dataB, dataC, dataD],
    poseDataByte: [0, 0, 0, 0],
  });
  assert.equal(poseRotationLive(rotA[2], sinA[2]), true);
  bumpBodyGeneration(2);
  assert.equal(rotA[2], 0);
  assert.equal(rotB[2], 0);
  assert.equal(rotD[2], 0);
  assert.equal(sinA[2], 0);
  assert.equal(sinB[2], 0);
  assert.equal(poseRotationLive(0, 0), false);
  assert.equal(poseRotationLive(1, 0), true);
  bindBodySyncBuffers(null);
});

test('bumpBodyGeneration increments the shared epoch', () => {
  const n = 4;
  const buffers = {
    bodyDirtyFlags: new SharedArrayBuffer(n * 4),
    bodyDirtyWords: new SharedArrayBuffer(4),
    bodyGeneration: new SharedArrayBuffer(n * 4),
    bodyGenEpoch: new SharedArrayBuffer(4),
  };
  bindBodySyncBuffers(buffers);
  const epoch = new Int32Array(buffers.bodyGenEpoch);
  const gen = new Int32Array(buffers.bodyGeneration);
  assert.equal(epoch[0], 0);
  assert.equal(bumpBodyGeneration(1), 1);
  assert.equal(Atomics.load(gen, 1), 1);
  assert.equal(Atomics.load(epoch, 0), 1);
  bumpBodyGeneration(1);
  assert.equal(Atomics.load(epoch, 0), 2);
  bindBodySyncBuffers(null);
});
