import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';

// E-78: the spatial candidate gather in WASM (wasm/spatialGather.c) must publish exactly what the JS gather it
// replaced publishes (tests/reference/spatialGather.mjs, on the workers in its place), frame after frame, with
// Predator's reuse settings and drift and with every list rebuilt every frame. Each side runs in
// its own thread: Grid is static state, one setup per thread. Since WS-10c the shipped gather tests the range in
// float32: it may keep or drop a candidate whose squared distance is within 2^-20 of its squared range where the double
// test did the other (tests/node/spatialGatherRangeBand.test.js). These two worlds have no pair that close, so its rows
// are the JS rows exactly; the 32-bit world below has one.

function run(workerData, thread = 'spatialGatherParityWorker') {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL(`../helpers/${thread}.mjs`, import.meta.url), { workerData });
    w.once('message', (m) => {
      w.terminate();
      resolve(m);
    });
    w.once('error', reject);
  });
}

const CONFIGS = {
  predator: {},
  rebuild: { neighborReuseSkin: 0, neighborTickInterval: 1 },
};

for (const [name, spatial] of Object.entries(CONFIGS)) {
  test(`WASM gather publishes what the JS gather publishes (${name})`, async () => {
    const base = { spatial, n: 4000, workers: 3, frames: 40 };
    const [js, wasm, ordered] = await Promise.all([
      run({ ...base, gather: false }),
      run({ ...base, gather: true }),
      // spatial.gatherCellOrder: the batch in home-cell order gathers and publishes the same rows.
      run({ ...base, spatial: { ...spatial, gatherCellOrder: true }, gather: true }),
    ]);
    assert.deepEqual(js.bound, [false, false, false], 'the JS side runs the reference gather');
    assert.deepEqual(wasm.bound, [true, true, true], 'the WASM gather is bound in every spatial worker');
    assert.ok(js.published > 0, 'neighbours are published');
    const first = js.sums.findIndex((s, i) => s !== wasm.sums[i]);
    assert.equal(first, -1, `rows or counters differ from frame ${first}`);
    const firstOrdered = js.sums.findIndex((s, i) => s !== ordered.sums[i]);
    assert.equal(firstOrdered, -1, `in cell order, rows or counters differ from frame ${firstOrdered}`);
  });
}

// W8b: past 65 535 entities the ids are 32-bit and the publish and the gather take the kernels' _u32 exports.
// Against the JS publish and gather the kernels replaced, frame after frame, with ids above the 16-bit range in
// every row. Detailed stats on: the JS publish counts the neighbours it finds, the WASM one only then (E-02). The
// gather's _u32 export there is the double one (wasm/test/spatialGatherDouble.c), the JS search's range test exactly;
// the shipped float32 one runs in lock step with it on the same input (tests/bench/spatialGatherTolerance.mjs): each
// row the same but for candidates on their range edge (this world has one such pair, at frame 5).
test('at 32-bit ids the WASM publish and gather publish what the JS path publishes', async () => {
  const base = {
    spatial: { maxNeighbors: 64, neighborReuseSkin: 0, neighborTickInterval: 1 },
    n: 70000,
    workers: 3,
    frames: 6,
    idWidth: 32,
    detailedStats: true,
  };
  const cellOrder = { ...base.spatial, gatherCellOrder: true };
  const lockBase = { spatial: base.spatial, n: base.n, workers: base.workers, frames: base.frames, idWidth: 32 };
  const lockstep = { variant: 'shipped', reference: 'double', keep: 'variant' };
  const [js, publish, gather, ordered, lock, lockOrdered] = await Promise.all([
    run({ ...base, plain: true, gather: false }),
    run({ ...base, gather: false }),
    run({ ...base, gather: true, gatherModule: 'double' }),
    run({ ...base, spatial: cellOrder, gather: true, gatherModule: 'double' }),
    run({ ...lockBase, ...lockstep }, 'spatialGatherF32Worker'),
    run({ ...lockBase, spatial: cellOrder, ...lockstep }, 'spatialGatherF32Worker'),
  ]);
  assert.deepEqual(js.publishBound, [false, false, false], 'that side runs the reference filter');
  assert.deepEqual(publish.publishBound, [true, true, true], 'the WASM publish is bound at 32-bit ids');
  assert.deepEqual(gather.bound, [true, true, true], 'the WASM gather is bound at 32-bit ids');
  assert.ok(js.published > 0, 'neighbours are published');
  for (const [name, r] of [['publish', publish], ['gather', gather], ['cell order', ordered]]) {
    const first = js.sums.findIndex((s, i) => s !== r.sums[i]);
    assert.equal(first, -1, `${name}: rows or counters differ from frame ${first}`);
  }
  for (const [name, r] of [['shipped gather', lock], ['shipped gather in cell order', lockOrdered]]) {
    assert.deepEqual(r.bound, [true, true, true], `${name}: bound at 32-bit ids`);
    assert.ok(r.stats.rows > 0, `${name}: rows compared`);
    assert.equal(r.stats.unexplained, 0, `${name}: ${r.stats.problems.join('; ')}`);
  }
});
