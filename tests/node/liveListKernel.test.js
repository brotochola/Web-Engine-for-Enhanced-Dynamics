// E-726: the scan of the living in WebAssembly (wasm/liveList.c) against its JavaScript (src/util/liveList.js), and the
// lists that go through it (livingList.js), each in its thread's slice of the engine block (liveListLayout.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { Transform } from '../../src/components/transform.js';
import { GameObject } from '../../src/core/gameObject.js';
import { bindLivingLists, livingEntities, livingOf, newLivingFrame, useLivingKernel, useLivingRoom } from '../../src/core/livingList.js';
import { livingKernelOf } from '../../src/core/liveListClient.js';
import { fillOffsets, liveListBytes, liveListSlice, logicSlice, preRenderSlice, spatialSlice } from '../../src/core/liveListLayout.js';
import { bindEntityIdWidth } from '../../src/util/entityIdWidth.js';
import { listLive, wordsOf } from '../../src/util/liveList.js';
import { mulberry32 } from '../bench/microbenchHelpers.mjs';

const KERNEL = new WebAssembly.Module(readFileSync(new URL('../fixtures/wasm/liveList.wasm', import.meta.url)));
const [BYTES_AT, IDS_AT, REGION_AT] = [1 << 16, 1 << 17, 1 << 18];

function kernelMemory() {
  const memory = new WebAssembly.Memory({ initial: 16, maximum: 16, shared: true });
  const { exports } = new WebAssembly.Instance(KERNEL, { env: { memory } });
  fillOffsets(memory.buffer, REGION_AT);
  return { memory, kernel: livingKernelOf(exports, memory, REGION_AT) };
}

for (const Ids of [Uint16Array, Uint32Array]) {
  test(`the kernel lists what the JavaScript lists, and writes no further than the stretch could (${Ids.name})`, () => {
    const { memory, kernel } = kernelMemory();
    const list = Ids === Uint32Array ? kernel.wide : kernel.narrow;
    const rng = mulberry32(0x726);
    const under = (n) => Math.floor(rng() * n);
    for (let round = 0; round < 1500; round++) {
      const slots = 1 + under(300);
      const bytes = new Uint8Array(memory.buffer, BYTES_AT, 304);
      const share = [0, 0.03, 0.5, 0.97, 1][round % 5];
      const solid = round % 3 === 0 ? under(slots) : 0; // nobody before it, as a pool that hands its slots from the last down
      for (let e = 0; e < 304; e++) bytes[e] = e < solid ? 0 : rng() < share ? 1 + under(3) : 0;
      const value = 1 + under(3);
      const from = under(slots);
      const to = from + under(slots - from + 1);
      const before = under(5); // ids of the types before this one
      const room = 1 + before + (to - from);
      const mine = new Ids(memory.buffer, IDS_AT, room + 16).fill(0xabcd);
      const twin = new Ids(room + 16).fill(0xabcd);
      const n = list(bytes.byteOffset, value, from, to, mine.byteOffset, before, kernel.offsets);
      assert.equal(n, listLive(bytes, wordsOf(bytes), value, from, to, twin, before));
      assert.deepEqual(mine.subarray(1 + before, 1 + n), twin.subarray(1 + before, 1 + n), `${from}..${to} of ${value}, ${share}`);
      assert.deepEqual([...mine.subarray(0, 1 + before)], new Array(1 + before).fill(0xabcd), 'what was there stays');
      assert.ok(mine.subarray(room).every((v) => v === 0xabcd), 'nothing past the room of the stretch');
    }
  });
}

test('each thread has a slice of its own, with room for a list of every type', () => {
  const spec = { entities: 1000, types: 5, idBytes: 4, logicWorkers: 3, spatialWorkers: 2 };
  const slices = [0, 1, 2].map((w) => logicSlice(spec, w)).concat([0, 1].map((w) => spatialSlice(spec, w)), preRenderSlice(spec));
  assert.deepEqual(slices, [0, 1, 2, 3, 4, 5]);
  let end = REGION_AT + 2048;
  for (const slice of slices) {
    const { from, to } = liveListSlice(REGION_AT, spec, slice);
    assert.ok(from % 64 === 0 && from >= end && to - from >= (1000 + 5) * 4 + 5 * 63);
    end = to;
  }
  assert.ok(end <= REGION_AT + liveListBytes(spec));
});

for (const width of [16, 32]) {
  test(`a thread's lists are in its slice and the same with the kernel, ids of ${width} bits`, (t) => {
    bindEntityIdWidth(width);
    const { memory, kernel } = kernelMemory();
    const TYPES = [[0, 0, 130], [1, 130, 70], [2, 200, 200]].map(([entityType, startIndex, poolSize]) => ({ entityType, startIndex, poolSize }));
    const saved = [Transform.active, GameObject.typeListVersions];
    t.after(() => {
      [Transform.active, GameObject.typeListVersions] = saved;
      useLivingRoom(null, 0, 0);
      useLivingKernel(null);
      bindLivingLists([]);
      bindEntityIdWidth(16);
    });
    Transform.active = new Uint8Array(memory.buffer, BYTES_AT, 400).fill(0);
    GameObject.typeListVersions = new Int32Array(new SharedArrayBuffer(12));
    const spec = { entities: 400, types: 3, idBytes: width / 8, logicWorkers: 1, spatialWorkers: 1 };
    const { from, to } = liveListSlice(REGION_AT, spec, preRenderSlice(spec));
    let calls = 0;
    const counted = (scan) => (...args) => {
      calls++;
      return scan(...args);
    };
    useLivingKernel({ ...kernel, narrow: counted(kernel.narrow), wide: counted(kernel.wide) });
    const rng = mulberry32(width);
    for (let scene = 0; scene < 2; scene++) {
      useLivingRoom(memory.buffer, from, to);
      bindLivingLists(TYPES);
      for (let frame = 0; frame < 40; frame++) {
        for (let k = 0; k < 30; k++) {
          const i = Math.floor(rng() * 400);
          Transform.active[i] ^= 1;
          GameObject._typeListChanged({ entityType: i < 130 ? 0 : i < 200 ? 1 : 2 });
        }
        newLivingFrame();
        const alive = (first, slots) => Array.from({ length: slots }, (_, k) => first + k).filter((i) => Transform.active[i] === 1);
        for (const { entityType, startIndex, poolSize } of TYPES) {
          const { ids, view } = livingOf(entityType).look();
          assert.deepEqual([...view], alive(startIndex, poolSize));
          assert.equal(ids.buffer, memory.buffer, 'the second scene has the room of the first');
          assert.ok(ids.byteOffset >= from && ids.byteOffset + ids.byteLength <= to);
        }
        const everyone = livingEntities().look();
        assert.deepEqual([...everyone.view], alive(0, 400));
        assert.notEqual(everyone.ids.buffer, memory.buffer, 'no room left for it: an array of its own, and the JavaScript');
      }
    }
    assert.ok(calls > 200, `${calls} scans by the kernel`);
  });
}
