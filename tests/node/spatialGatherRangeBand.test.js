// WS-10c: the shipped gather (wasm/spatialGather.c: the range test in float32, one id at a time in a cell of fewer
// than eight, four at a time in a larger one) against the double gather it replaced
// (tests/fixtures/wasm/spatialGatherDouble.wasm), on real spatial workers in WASM mode with spatialGatherWasm.test.js's
// Predator mix, in lock step (tests/bench/spatialGatherTolerance.mjs): each gather call runs both on the same input and
// compares every row.
//
// The band. Rows, their order, the truncation flags and the cells checked must be the double ones, except a pair whose
// squared distance d2 lies within EDGE_REL = 2^-20 of its squared range e2 (|d2 - e2| <= 2^-20 e2, in double): there
// one side may keep it and the other not. Why that band holds every disagreement: the inputs (positions, half extents)
// are float32 in both tests, and double computes d2 and e2 from them within a few 2^-53. Float32 rounds the search
// range once (1 rounding), dx and dy (1 each), their squares (1 each) and the sum (1): d2 within (1 +/- u)^4 of d2, and
// the effective range (1 more) and its square (1 more): e2 within (1 +/- u)^5 of e2, u = 2^-24. So while
// |d2 - e2| > 9u e2 (plus u^2 terms) both tests give the same answer, and 9u < 16u = 2^-20. (Below about 1e-19 px a
// square underflows; no world here has a range or a gap near it.) The search range itself (the setup: the home
// cell, the radius in cells) stays in double, so the cells walked and counted are the double gather's.
// A truncated row (it hit maxNeighbors) may end on other candidates when an edge pair flipped before the cut: no more
// of them than it has flips (the lock step's rule).
//
// Shown here: in six worlds (Predator's reuse settings; every list rebuilt every frame; rows truncating at 6; cells
// of 256 px, most holding eight ids or more, so the four-wide path; those with rows truncating at 40; and cells of
// 20 px, Boids' regime, most holding fewer than eight, so the one-at-a-time path) every difference from the double
// rows is an edge pair; the shipped gather writes, bit for bit, the rows of the scalar float32 test gather
// (gather_batch_f32), so its two paths decide a pair alike; and it publishes the double gather's frames while no pair
// flipped. On frames built on range edges (entities moved onto another's edge, one float32 step in, out or none)
// pairs do flip, every one inside the band, also where rows truncate. Mutants (a search range 2^-13 wider) are caught
// on both paths.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';

import { EDGE_REL } from '../bench/spatialGatherTolerance.mjs';

function run(workerData) {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('../helpers/spatialGatherF32Worker.mjs', import.meta.url), { workerData });
    w.once('message', (m) => {
      w.terminate();
      resolve(m);
    });
    w.once('error', reject);
  });
}

const REBUILD = { neighborReuseSkin: 0, neighborTickInterval: 1 };
const CONFIGS = {
  predator: {},
  rebuild: REBUILD,
  truncate: { ...REBUILD, maxNeighbors: 6 },
  dense: { ...REBUILD, cellSize: 256 },
  denseTruncate: { ...REBUILD, cellSize: 256, maxNeighbors: 40 },
  small: { ...REBUILD, cellSize: 20, maxEntitiesPerCell: 20, maxNeighbors: 128 },
};

const tally = (s) => {
  const { problems, ...rest } = s;
  return JSON.stringify(rest);
};

for (const [name, spatial] of Object.entries(CONFIGS)) {
  test(`the shipped gather differs from the double rows only on the range edge (${name})`, async (t) => {
    const base = { spatial, n: 4000, workers: 3, frames: 30 };
    const [double, lock, alone, asF32] = await Promise.all([
      run({ ...base, alone: 'double' }),
      // In lock step, the double rows standing: the frames are the double gather's.
      run({ ...base, variant: 'shipped' }),
      // Its own rows standing, as a scene runs it.
      run({ ...base, variant: 'shipped', keep: 'variant' }),
      // Against the scalar float32 test gather, any difference a failure.
      run({ ...base, variant: 'shipped', reference: 'f32', keep: 'variant' }),
    ]);
    assert.deepEqual(double.bound, [true, true, true], 'the WASM gather is bound in every spatial worker');
    assert.ok(double.published > 0, 'neighbours are published');
    for (const [label, r] of Object.entries({ lock, alone, asF32 })) {
      assert.equal(r.stats.unexplained, 0, `${label}: ${r.stats.problems.join('; ')}`);
      assert.ok(r.stats.calls >= 2 * base.frames && r.stats.rows > 1000, `${label}: the lock step ran (${r.stats.calls} calls, ${r.stats.rows} rows)`);
      assert.ok(r.stats.worstRelGap <= EDGE_REL, `${label}: worst flip ${r.stats.worstRelGap}`);
    }
    assert.equal(asF32.stats.identicalRows, asF32.stats.rows, 'the scalar float32 rows, bit for bit');
    const first = double.sums.findIndex((s, i) => s !== lock.sums[i]);
    assert.equal(first, -1, `in lock step: rows or counters differ from frame ${first}`);
    // Away from built edges a flip is rare; without one the shipped gather publishes the double gather's frames.
    assert.ok(lock.stats.flips <= Math.max(2, lock.stats.pairs * 1e-6), `flips ${lock.stats.flips} of ${lock.stats.pairs}`);
    const firstAlone = double.sums.findIndex((s, i) => s !== alone.sums[i]);
    if (alone.stats.flips === 0) assert.equal(firstAlone, -1, `alone: rows or counters differ from frame ${firstAlone}`);
    t.diagnostic(`lock ${tally(lock.stats)}; alone, the first frame that differs: ${firstAlone}`);
  });
}

test('on frames built on range edges the shipped gather flips only edge pairs, also where rows truncate', async (t) => {
  const worlds = ['rebuild', 'truncate', 'dense', 'denseTruncate', 'small'];
  const runs = await Promise.all(worlds.flatMap((w) => {
    const base = { spatial: CONFIGS[w], n: 4000, workers: 3, frames: 2, edge: true };
    return [run({ ...base, variant: 'shipped' }), run({ ...base, variant: 'shipped', reference: 'f32' })];
  }));
  let flips = 0;
  let cutFlips = 0;
  for (let i = 0; i < worlds.length; i++) {
    const [vsShipped, vsF32] = [runs[2 * i], runs[2 * i + 1]];
    const label = worlds[i];
    assert.ok(vsShipped.placed > 500, `${label}: ${vsShipped.placed} entities on an edge`);
    assert.equal(vsShipped.stats.unexplained, 0, `${label}: ${vsShipped.stats.problems.join('; ')}`);
    assert.ok(vsShipped.stats.worstRelGap <= EDGE_REL, `${label}: worst flip ${vsShipped.stats.worstRelGap}`);
    assert.ok(vsShipped.stats.flips < vsShipped.stats.pairs * 1e-3, `${label}: few flips, ${vsShipped.stats.flips} of ${vsShipped.stats.pairs} pairs`);
    assert.equal(vsF32.stats.unexplained, 0, `${label} against float32: ${vsF32.stats.problems.join('; ')}`);
    assert.equal(vsF32.stats.identicalRows, vsF32.stats.rows, `${label}: the scalar float32 rows, bit for bit`);
    flips += vsShipped.stats.flips;
    if (vsShipped.stats.truncatedRows > 0) cutFlips += vsShipped.stats.flips;
    t.diagnostic(`${label} (${vsShipped.placed} placed): ${tally(vsShipped.stats)}`);
  }
  assert.ok(flips > 0, 'pairs on the edge flip (the comparison is exercised)');
  assert.ok(cutFlips > 0, 'flips in rows that truncate');
});

test('a search range 2^-13 wider is caught, in the four-wide cells and in the small ones', async () => {
  const [dense, small] = await Promise.all([
    run({ spatial: CONFIGS.dense, n: 4000, workers: 3, frames: 2, edge: true, variant: 'shipped', mutant: true }),
    run({ spatial: CONFIGS.small, n: 4000, workers: 3, frames: 2, edge: true, variant: 'shipped', mutant: true }),
  ]);
  assert.ok(dense.stats.unexplained > 0, 'four-wide cells');
  assert.ok(small.stats.unexplained > 0, 'small cells');
});
