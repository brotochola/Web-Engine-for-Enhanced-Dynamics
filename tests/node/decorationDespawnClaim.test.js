// Two threads despawn the same decorations at once (two logic workers whose blasts reach the same tufts, or the same
// house's windows). Each slot must go back to the pool once: one freed twice is handed to two decorations later, for the
// rest of the scene. Every round fills the pool, lets both threads loose on it, and reads what they left.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker, isMainThread, workerData } from 'node:worker_threads';

import { DecorationComponent } from '../../src/components/decorationComponent.js';
import { DecorationPool } from '../../src/core/decorationPool.js';
import { DecorationSpatial } from '../../src/core/decorationSpatial.js';
import { getFreeListCount, resetFreeList } from '../../src/util/atomicFreeList.js';

const N = 4096;
const PER_PARENT = 16;
const PARENTS = N / PER_PARENT;
const GRID = 64;
const THREADS = 2;
const ROUNDS = 12;
// The gate's words: the round (the threads wait on it), the threads ready, the ones done, what the calls said they took,
// and the job.
const ROUND = 0;
const READY = 1;
const DONE = 2;
const TOOK = 3;
const JOB = 4;

function bind(s, first) {
  DecorationComponent.initializeArrays(s.columns, N);
  DecorationComponent.decorationCount = N;
  DecorationPool.reset();
  DecorationPool.initialize(N);
  DecorationPool.initializeFreeList(s.links, s.top);
  DecorationPool.initializeActiveList(s.list, s.lock);
  DecorationPool.initializeAttachmentSlots(s.attachedCount, s.attached, PARENTS, PER_PARENT);
  DecorationSpatial.initialize({ head: s.head, next: s.next, prev: s.prev, cellOf: s.cellOf, lock: s.gridLock },
    { cellSize: 100, gridWidth: GRID, gridHeight: GRID, maxDecorations: N }, first);
}

/** What thread `me` does in a round, over the pool's ids (`ids`: parent p's are at p * PER_PARENT). Returns how many it took. */
const JOBS = {
  despawn(ids) {
    let took = 0;
    for (let k = 0; k < N; k++) if (DecorationPool.despawn(ids[k])) took++;
    return took;
  },
  despawnMany: (ids) => DecorationPool.despawnMany(ids),
  /** Every other decoration of each parent: both threads take ids out of the same rows. */
  halves(ids, me) {
    let took = 0;
    for (let k = me; k < N; k += THREADS) if (DecorationPool.despawn(ids[k])) took++;
    return took;
  },
  /** One thread despawns the parents, the other their decorations. */
  parents(ids, me) {
    if (me === 0) for (let p = 0; p < PARENTS; p++) DecorationPool.clearAttachedAndDespawnAll(p);
    else for (let k = 0; k < N; k++) DecorationPool.despawn(ids[k]);
    return 0;
  },
};
const JOB_NAMES = Object.keys(JOBS);

if (!isMainThread) {
  bind(workerData.shared, false);
  const gate = new Int32Array(workerData.shared.gate);
  const ids = new Int32Array(workerData.shared.ids);
  Atomics.add(gate, READY, 1);
  for (let seen = 0; ;) {
    Atomics.wait(gate, ROUND, seen);
    seen = Atomics.load(gate, ROUND);
    if (seen < 0) break;
    Atomics.add(gate, TOOK, JOBS[JOB_NAMES[Atomics.load(gate, JOB)]](ids, workerData.me));
    Atomics.add(gate, DONE, 1);
    Atomics.notify(gate, DONE);
  }
} else {
  const sab = (bytes) => new SharedArrayBuffer(bytes);
  const shared = {
    columns: sab(DecorationComponent.getBufferSize(N)), links: sab(N * 2), top: sab(8), list: sab((1 + N) * 2), lock: sab(64),
    attachedCount: sab(PARENTS), attached: sab(N * 2), head: sab(GRID * GRID * 2), next: sab(N * 2), prev: sab(N * 2),
    cellOf: sab(N * 4), gridLock: sab(4), gate: sab(32), ids: sab(N * 4),
  };
  const gate = new Int32Array(shared.gate);
  const ids = new Int32Array(shared.ids);
  const top = new Int32Array(shared.top);
  const emptyPool = () => resetFreeList(top, new Uint16Array(shared.links), N);

  test('a decoration two threads despawn at once goes back to the pool once', async (t) => {
    emptyPool();
    bind(shared, true);
    const threads = [];
    for (let me = 0; me < THREADS; me++) threads.push(new Worker(new URL(import.meta.url), { workerData: { shared, me } }));
    while (Atomics.load(gate, READY) < THREADS) await new Promise((r) => setTimeout(r, 5));

    let round = 0;
    /** One round of `job` over a full pool (attached: PER_PARENT a parent). What is wrong with what it left, '' if nothing. */
    const play = (job, attached) => {
      for (let k = 0; k < N; k++) {
        const p = (k / PER_PARENT) | 0;
        const config = attached ? { parent: p, localX: k % PER_PARENT, localY: 0 } : { x: (k % GRID) * 100 + 5, y: ((k / GRID) | 0) * 100 + 5 };
        ids[k] = DecorationPool.spawn(config);
      }
      Atomics.store(gate, TOOK, 0);
      Atomics.store(gate, DONE, 0);
      Atomics.store(gate, JOB, JOB_NAMES.indexOf(job));
      Atomics.store(gate, ROUND, ++round);
      Atomics.notify(gate, ROUND);
      for (let done = 0; (done = Atomics.load(gate, DONE)) < THREADS;) Atomics.wait(gate, DONE, done, 1000);

      const wrong = [];
      const took = Atomics.load(gate, TOOK);
      if (job !== 'parents' && took !== N) wrong.push(`the calls say they took ${took} of ${N}`);
      if (DecorationPool.activeDecorationsData[0] !== 0) wrong.push(`${DecorationPool.activeDecorationsData[0]} still listed`);
      const rows = DecorationPool._attachedDecorationCount.reduce((sum, c) => sum + c, 0);
      if (rows !== 0) wrong.push(`${rows} still in their parents' rows`);
      const free = getFreeListCount(top);
      const slots = new Set();
      for (let k = 0; k < N; k++) slots.add(DecorationPool.acquireIndex());
      slots.delete(-1);
      if (free !== N || slots.size !== N) wrong.push(`${free} free slots, ${slots.size} of them different, of ${N}`);
      // The next round starts from a whole pool whatever this one left.
      emptyPool();
      DecorationPool.despawnAll();
      emptyPool();
      return wrong.join(', ');
    };

    try {
      for (const [job, attached] of [['despawn', false], ['despawnMany', false], ['despawn', true], ['despawnMany', true], ['halves', true], ['parents', true]]) {
        await t.test(`${job}, ${attached ? 'attached' : 'on the floor'}`, () => {
          const wrong = [];
          for (let r = 0; r < ROUNDS; r++) {
            const what = play(job, attached);
            if (what !== '') wrong.push(what);
          }
          assert.equal(wrong.length, 0, `${wrong.length} of ${ROUNDS} rounds: ${wrong[0]}`);
        });
      }
    } finally {
      Atomics.store(gate, ROUND, -1);
      Atomics.notify(gate, ROUND);
      await Promise.all(threads.map((w) => w.terminate()));
    }
  });
}
