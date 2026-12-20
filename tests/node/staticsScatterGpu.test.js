import test from 'node:test';
import assert from 'node:assert/strict';

import { GPU_KEYED_POSE_RECORD_WORDS, GPU_KEYED_ROW_WORDS } from '../../src/render/gpuPackClient.js';
import { createStaticsScatterGpu, scatterPosesGpu, scatterStaticsGpu } from '../../src/render/webgpu/staticsScatterGpu.js';

// E-187, DX-ONEPATH: the WebGPU statics and pose scatters (src/render/webgpu/staticsScatterGpu.js) on a fake device that
// logs the queue's timeline: each scatter writes its staging set and submits its own pass at once, so the next one's
// writes into the same set land after it.

const log = [];

function fakeDevice() {
  let groups = 0;
  return {
    groups: () => groups,
    queue: {
      writeBuffer: (buffer, offset, data, dataOffset, size) => log.push(`write ${buffer.label} ${size} B`),
      submit: (list) => list.forEach((cb) => log.push(`submit ${cb.ops.join(', ')}`)),
    },
    createShaderModule: () => ({}),
    createComputePipeline: (desc) => ({ label: desc.label, getBindGroupLayout: () => ({}) }),
    createBuffer: (desc) => ({ label: desc.label, size: desc.size, destroy: () => log.push(`destroy ${desc.label}`) }),
    createBindGroup: (desc) => ({ label: `${desc.entries[0].resource.buffer.label}+${desc.entries[1].resource.buffer.label}#${++groups}` }),
    createCommandEncoder: (desc) => {
      const ops = [desc.label];
      return {
        beginComputePass: () => ({
          setPipeline: (p) => ops.push(p.label),
          setBindGroup: (i, g) => ops.push(g.label),
          dispatchWorkgroups: (n) => ops.push(`x${n}`),
          end: () => {},
        }),
        finish: () => ({ ops }),
      };
    },
  };
}

test('a statics scatter writes its staging set and submits its own pass at once; its bind groups are made again only for another statics buffer or a grown update buffer', () => {
  const device = fakeDevice();
  const state = createStaticsScatterGpu(device);
  const statics = { label: 'statics' };
  const words = new Uint32Array(GPU_KEYED_ROW_WORDS * 32);
  log.length = 0;
  scatterStaticsGpu(state, statics, words, 2);
  scatterStaticsGpu(state, statics, words, 3, words, 1);
  assert.deepEqual(log, [
    'write weed-statics-updates 128 B',
    'write weed-statics-scatter-rows-params 16 B',
    'submit weed-statics-scatter, weed-statics-scatter-rows, statics+weed-statics-updates#1, x1',
    'write weed-statics-updates 192 B',
    'write weed-statics-scatter-rows-params 16 B',
    'write weed-statics-tex-updates 12 B',
    'write weed-statics-scatter-tex-params 16 B',
    'submit weed-statics-scatter, weed-statics-scatter-rows, statics+weed-statics-updates#1, x1, weed-statics-scatter-tex, statics+weed-statics-tex-updates#2, x1',
  ]);
  assert.equal(device.groups(), 3, 'the rows\', the texture words\' and the tints\' groups, made once');
  scatterStaticsGpu(state, { label: 'other' }, words, 1);
  assert.equal(device.groups(), 6, 'another statics buffer: the three again');
  log.length = 0;
  scatterStaticsGpu(state, statics, words, 32);
  assert.deepEqual(log.slice(0, 2), ['destroy weed-statics-updates', 'write weed-statics-updates 2048 B'], 'grown, the old buffer destroyed');
  assert.equal(device.groups(), 9);
});

test('a pose scatter writes its records and submits its own pass at once, its one staging set kept', () => {
  const device = fakeDevice();
  const state = createStaticsScatterGpu(device);
  const poses = { label: 'poses' };
  const records = new Uint32Array(256);
  log.length = 0;
  scatterPosesGpu(state, poses, records, 1, 16);
  scatterPosesGpu(state, poses, records, 2, 16);
  scatterPosesGpu(state, poses, records, 0, 16);
  const scatter = (n) => [
    `write weed-poses-records ${n * GPU_KEYED_POSE_RECORD_WORDS * 4} B`,
    'write weed-poses-scatter-params 16 B',
    'submit weed-poses-scatter, weed-poses-scatter, poses+weed-poses-records#1, x1',
  ];
  assert.deepEqual(log, [...scatter(1), ...scatter(2)], 'none for no record');
  assert.equal(device.groups(), 1);
});
