// F13: the command rings' writers no longer wait for a slot of the last lap (none can be taken: a writer claims count W
// only while W - READ < capacity, and the consumer frees a slot before it moves READ past it), and the stamp ring's
// drain no longer spins on a stamp claimed and not yet published: it stops there and takes it on its next drain.
// Real threads write while this thread drains, through many laps of a small ring: every command arrives once, in its
// writer's order, whole.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

import {
  createCommandRingSab,
  bindCommandRing,
  enqueueSetVelocity,
  drainCommandRing,
} from '../../src/box2d/box2dCommandRing.js';
import {
  createSpawnCommandRingSab,
  bindSpawnCommandRing,
  tryPushSpawn,
  drainSpawnCommands,
} from '../../src/util/spawnCommandRing.js';
import { Decal, STAMP_OUT } from '../../src/core/decal.js';
import { enqueueStamp } from '../helpers/enqueueStamp.mjs';

const __filename = fileURLToPath(import.meta.url);
const WRITERS = 4;
const PER_WRITER = 20000;
/** The smallest ring each kind makes: 64 slots, so the writers go round it hundreds of times. */
const CAPACITY = 64;
const DEADLINE_MS = 60000;

/** A writer's command `i`: one that a full ring refuses is sent again until it goes. */
function produce(kind, sab, writer) {
  if (kind === 'box2d') bindCommandRing(sab);
  else if (kind === 'spawn') bindSpawnCommandRing(sab);
  else Decal.bindStampRing(sab);
  let refused = 0;
  for (let i = 0; i < PER_WRITER; i++) {
    for (;;) {
      let ok;
      if (kind === 'box2d') ok = enqueueSetVelocity(writer, i, -i);
      else if (kind === 'spawn') ok = tryPushSpawn(writer, i, i, -i);
      else ok = enqueueStamp(i, -i, writer, 1, 1, 0, 1, 0);
      if (ok) break;
      refused++;
    }
  }
  return refused;
}

if (!isMainThread) {
  console.warn = () => {}; // the stamp ring's "full" warning, once a writer
  parentPort.postMessage(produce(workerData.kind, workerData.sab, workerData.writer));
} else {
  for (const kind of ['box2d', 'spawn', 'stamp']) {
    test(`${kind} ring: ${WRITERS} writers through hundreds of laps while this thread drains: every command once, in order, whole`, async () => {
      let sab;
      if (kind === 'box2d') sab = createCommandRingSab(CAPACITY);
      else if (kind === 'spawn') sab = createSpawnCommandRingSab(CAPACITY);
      else sab = Decal.createStampRingSab(CAPACITY);
      const i32 = new Int32Array(sab);
      const f32 = new Float32Array(sab);
      if (kind === 'spawn') bindSpawnCommandRing(sab);
      else if (kind === 'stamp') Decal.bindStampRing(sab);
      const next = new Int32Array(WRITERS);
      let received = 0;
      let bad = '';
      const take = (writer, i, check) => {
        if (bad) return;
        if (writer < 0 || writer >= WRITERS || i !== next[writer] || !check)
          bad = `writer ${writer} sent ${i}, expected ${next[writer]}`;
        else next[writer]++;
        received++;
      };
      const handlers = { setVelocity: (entity, vx, vy) => take(entity, vx, vy === -vx) };
      const workers = [];
      const done = [];
      for (let w = 0; w < WRITERS; w++) {
        const worker = new Worker(__filename, { workerData: { kind, sab, writer: w } });
        workers.push(worker);
        done.push(
          new Promise((resolve, reject) => {
            worker.on('message', resolve);
            worker.on('error', reject);
          }),
        );
      }
      const total = WRITERS * PER_WRITER;
      const until = performance.now() + DEADLINE_MS;
      // The writers start while this loop drains; a Node thread's messages wait for the loop to yield, so it runs
      // until every command came, then gathers the writers' counts.
      while (received < total && !bad) {
        assert.ok(performance.now() < until, `${received} of ${total} commands after ${DEADLINE_MS} ms`);
        if (kind === 'box2d') drainCommandRing(i32, f32, handlers);
        else if (kind === 'spawn')
          drainSpawnCommands((k, typeId, entityIndex, x, y) =>
            take(typeId, entityIndex, x === entityIndex && y === -x),
          );
        else drainStampRing();
        await new Promise((resolve) => setImmediate(resolve));
      }
      const refused = (await Promise.all(done)).reduce((a, b) => a + b, 0);
      await Promise.all(workers.map((w) => w.terminate()));
      if (kind === 'stamp') Decal.bindStampRing(null);
      else if (kind === 'spawn') bindSpawnCommandRing(null);
      assert.equal(bad, '');
      assert.equal(received, total);
      assert.deepEqual(Array.from(next), new Array(WRITERS).fill(PER_WRITER));
      // A ring refused some (the writers outran the drain); the count is for the reader, not a condition.
      if (refused === 0) console.log(`  ${kind}: no writer met a full ring this run`);

      function drainStampRing() {
        Decal.drainStampRing((tint, textureId) => take(textureId, STAMP_OUT[0], STAMP_OUT[1] === -STAMP_OUT[0]));
      }
    });
  }

  test('the stamp drain stops at a stamp claimed and not yet published, and takes it on the next drain', () => {
    const sab = Decal.createStampRingSab(CAPACITY);
    Decal.bindStampRing(sab);
    const i32 = new Int32Array(sab);
    try {
      assert.ok(enqueueStamp(1, 2, 7, 1, 1, 0, 1, 0));
      // A writer that claimed the next slot (WRITE moved) and was descheduled before its publish.
      const header = 4; // decal.js STAMP_HEADER_I32
      const stride = (i32.length - header) / CAPACITY; // STAMP_STRIDE_I32
      Atomics.add(i32, 0, 1);
      const seen = [];
      const drain = () => Decal.drainStampRing((tint, textureId) => seen.push(textureId));
      assert.equal(drain(), 1, 'the published stamp, then a stop (no spin) at the claimed one');
      assert.deepEqual(seen, [7]);
      assert.equal(drain(), 0, 'still unpublished: nothing, at once');
      // The late writer publishes its slot (sequence = claim + 1).
      i32[header + 1 * stride + 1] = 9; // its textureId
      Atomics.store(i32, header + 1 * stride, 2);
      assert.equal(drain(), 1);
      assert.deepEqual(seen, [7, 9]);
    } finally {
      Decal.bindStampRing(null);
    }
  });
}
