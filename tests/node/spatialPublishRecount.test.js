// E-02 parity test: the WASM neighbor-publish recount must be gated, and the
// statistic it feeds must still be exact whenever it is published.
//
// The change removes a second full pass over `neighborData` that ran every frame
// to fill a counter published only under `collectDetailedStats`. So there are two
// things to pin, and the second one matters more than the first:
//
//   1. The recount does not run when detailed stats are off.
//   2. When detailed stats are ON, NEIGHBOR_CHECKS is bit-identical to the sum of
//      the published row counts.
//
// (2) is the checksum. A gating optimisation that silently zeroes a published
// statistic is worse than the pass it removed, and NEIGHBOR_CHECKS is a probe key:
// `runPredatorAbab.mjs` uses counters like it to decide whether a hypothesis's own
// code path ran at all. A probe that reads 0 looks exactly like a probe that never
// fired, which is how a sitting gets written up as "rejected" when it was invalid.
//
// E-02 in docs/internal/EXECUTION_PLAN.md.

import test from 'node:test';
import assert from 'node:assert/strict';

import { cloneWorker, loadWorker } from '../bench/workerHarness.mjs';
import { decideAbab } from '../bench/runPredatorAbab.mjs';
import { Grid } from '../../src/core/grid.js';


/**
 * Stand-in for `Grid.neighborData` with Predator's geometry: a fixed stride of
 * `1 + maxNeighbors` uint16 elements per entity. This reproduces the property that
 * makes the recount expensive - rows are 2050 bytes apart, so n reads touch n * 2 KB
 * of address space - and lets the checksum be exact.
 */
function makeNeighborArray(entityCount, maxNeighbors) {
  const stride = 1 + maxNeighbors;
  const data = new Uint16Array(entityCount * stride);
  const counts = new Uint32Array(entityCount);
  // A deterministic, non-uniform count distribution: clamped at maxNeighbors, with
  // a mix of empty rows, short rows and saturated rows.
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let e = 0; e < entityCount; e++) {
    const r = rnd();
    const c = r < 0.15 ? 0 : r < 0.9 ? Math.floor(rnd() * 24) : maxNeighbors;
    counts[e] = c;
    data[e * stride] = c;
  }
  return { data, counts, stride, entityCount, maxNeighbors };
}

/** The publish queue: `n` distinct entities of `entityCount`, shuffled, as the stagger produces. */
function makeQueue(n, entityCount) {
  const list = new Uint16Array(n);
  let seed = 999;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const used = new Set();
  for (let i = 0; i < n; i++) {
    let e;
    do e = Math.floor(rnd() * entityCount);
    while (used.has(e));
    used.add(e);
    list[i] = e;
  }
  return list;
}

/**
 * The spatial worker's publish of the entities queued this frame (_flushWasmPublish), on a copy of the real worker:
 * the WASM publish a stand-in that notes its calls, `rows` the neighbour rows (Grid.neighborData), each element read
 * counted. Returns the publish's calls, the rows' elements read and the count the frame found.
 */
async function flushPublish(rows, list, collectDetailedStats) {
  const w = cloneWorker(await loadWorker('spatialWorker.js', 'spatialWorker'));
  const published = [];
  let reads = 0;
  const counted = new Proxy(rows.data, {
    get(target, key) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
      return Reflect.get(target, key);
    },
  });
  Object.assign(w, {
    collectDetailedStats,
    neighborsFoundThisFrame: 0,
    neighborsPublishedThisFrame: 0,
    _wasmPub: { queued: list.length, list, listByte: 0, aggByte: 0, vxByte: 0, vyByte: 0, publish: (...args) => published.push(args) },
    _wasmMeta: { posByte: 0, rangeByte: 0, candByte: 0, neighborByte: 0 },
    _wasmGather: null,
    // E-199's velocities taken as bound: nothing to bind this frame.
    _aggVelocityState: 1,
  });
  const saved = { _neighborData: Grid._neighborData, maxNeighbors: Grid.maxNeighbors };
  Object.assign(Grid, { _neighborData: counted, maxNeighbors: rows.maxNeighbors });
  try {
    w._flushWasmPublish();
  } finally {
    Object.assign(Grid, saved);
  }
  return { published, reads, found: w.neighborsFoundThisFrame };
}

const ROWS = makeNeighborArray(20000, 1024);
const QUEUE = makeQueue(1100, ROWS.entityCount);

test('the WASM publish runs every frame; the recount only under collectDetailedStats', async () => {
  // Only the counter read-back is optional. The publish is the engine's product; gating it would break neighbor
  // delivery, not just a statistic.
  for (const detailed of [false, true]) {
    const run = await flushPublish(ROWS, QUEUE, detailed);
    assert.deepEqual(run.published.map((args) => args[0]), [QUEUE.length], `detailed ${detailed}: one publish of the queue`);
    assert.equal(run.reads, detailed ? QUEUE.length : 0, `detailed ${detailed}: one row count read back per entity`);
  }
});

test('gating the recount leaves NEIGHBOR_CHECKS exact when it is published', async () => {
  // Cross-check against the row counts directly: the two must agree, which is the property the worker's counter
  // actually promises. Rows are 1 + maxNeighbors apart (2050 bytes here, E-02's premise): a wrong stride reads other
  // rows' slots and misses the sum.
  let direct = 0;
  for (let i = 0; i < QUEUE.length; i++) direct += ROWS.counts[QUEUE[i]];
  assert.ok(direct > 0);
  assert.equal((await flushPublish(ROWS, QUEUE, true)).found, direct, 'recount disagrees with the authoritative row counts');
  assert.equal((await flushPublish(ROWS, QUEUE, false)).found, 0, 'nothing counted without detailed stats');
});

// ---------------------------------------------------------------- consumers ---

// NEIGHBOR_CHECKS staying a detailed-stats-only stat (the gate is only sound while its consumer is gated the same way):
// workloadCountsAlways.test.js, 'spatial writes NEIGHBORS_REUSED with the detailed stats off'.

test('NEIGHBOR_CHECKS is not one of the A/B gate load keys', () => {
  // runPredatorAbab decides FAIL/KEPT from LOAD_KEYS. If this stat were gating a
  // verdict it would have to be un-gated, and the trade would be different.
  // Pairs whose NEIGHBOR_CHECKS moved fivefold and nothing else did: the gate does not see it.
  const side = (checks, entities = 1000) => ({ spatial_STEP_MS: 7, ENTITIES_PROCESSED: entities, NEIGHBOR_CHECKS: checks });
  const moved = decideAbab([0, 1, 2, 3].map(() => ({ A: side(1000), B: side(5000) })), 'spatial');
  assert.equal(moved.load.NEIGHBOR_CHECKS, undefined, 'NEIGHBOR_CHECKS became a gating load key');
  assert.notEqual(moved.verdict, 'FAIL (load)');
  // The entity count is one: doubled on B, it fails the sitting.
  const more = decideAbab([0, 1, 2, 3].map(() => ({ A: side(1000), B: side(1000, 2000) })), 'spatial');
  assert.ok(more.reasons.some((r) => r.startsWith('load ENTITIES_PROCESSED ')), 'the gate lost its entity-count key');
});