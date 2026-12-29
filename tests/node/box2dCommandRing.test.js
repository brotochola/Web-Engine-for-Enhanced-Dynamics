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

const __filename = fileURLToPath(import.meta.url);

if (!isMainThread) {
  const { sab, count, entityBase } = workerData;
  bindCommandRing(sab);
  let ok = 0;
  for (let i = 0; i < count; i++) {
    if (enqueueSetVelocity(entityBase + i, i, -i)) ok++;
  }
  parentPort.postMessage({ ok });
} else {
  test('command ring MPSC: multi-writer no lost slots under capacity', async () => {
    const writers = 4;
    const perWriter = 200;
    const capacity = writers * perWriter;
    const sab = createCommandRingSab(capacity);
    const i32 = new Int32Array(sab);
    const f32 = new Float32Array(sab);

    const workers = [];
    for (let w = 0; w < writers; w++) {
      workers.push(
        new Worker(__filename, {
          workerData: { sab, count: perWriter, entityBase: w * 10000 },
        }),
      );
    }
    const results = await Promise.all(
      workers.map(
        (worker) =>
          new Promise((resolve, reject) => {
            worker.on('message', resolve);
            worker.on('error', reject);
            worker.on('exit', (code) => {
              if (code !== 0) reject(new Error(`worker exit ${code}`));
            });
          }),
      ),
    );
    const enqueued = results.reduce((sum, r) => sum + r.ok, 0);
    assert.equal(enqueued, capacity);
    assert.equal(Atomics.load(i32, 3), 0);

    const seen = new Set();
    let drained = 0;
    drained += drainCommandRing(i32, f32, {
      setVelocity(entity, vx, vy) {
        assert.equal(vy, -vx);
        assert.ok(!seen.has(entity), `dup entity ${entity}`);
        seen.add(entity);
      },
    });
    // Drain may need a second pass if publish races with first drain start — single consumer after join is enough.
    assert.equal(drained, capacity);
    assert.equal(seen.size, capacity);
  });

  test('command ring MPSC: overflow increments and drain stays consistent', () => {
    const capacity = 64; // createCommandRingSab floors at 64
    const sab = createCommandRingSab(capacity);
    bindCommandRing(sab);
    const i32 = new Int32Array(sab);
    let ok = 0;
    for (let i = 0; i < capacity + 20; i++) {
      if (enqueueSetVelocity(i, 1, 2)) ok++;
    }
    assert.equal(ok, capacity);
    assert.ok(Atomics.load(i32, 3) >= 20);

    let n = 0;
    drainCommandRing(i32, f32View(sab), {
      setVelocity() {
        n++;
      },
    });
    assert.equal(n, capacity);

    ok = 0;
    for (let i = 0; i < capacity; i++) {
      if (enqueueSetVelocity(1000 + i, 3, 4)) ok++;
    }
    assert.equal(ok, capacity);
  });

  test('a full ring has room again while its drain runs: the slots are freed every 32 commands', () => {
    const capacity = 64;
    const sab = createCommandRingSab(capacity);
    bindCommandRing(sab);
    for (let i = 0; i < capacity; i++) enqueueSetVelocity(i, 0, 0);
    const taken = [];
    const found = [];
    const drained = drainCommandRing(new Int32Array(sab), f32View(sab), {
      setVelocity(entity) {
        taken.push(entity);
        // Logic, on its thread, asks for one more as physics takes the 11th, the 41st and the 42nd.
        if (entity === 10 || entity === 40 || entity === 41) found.push(enqueueSetVelocity(100 + entity, 0, 0));
      },
    });
    assert.deepEqual(found, [false, true, true]);
    assert.equal(drained, capacity + 2);
    assert.deepEqual(taken, [...Array(capacity).keys(), 140, 141], 'and those are taken in their turn');
    assert.equal(drainCommandRing(new Int32Array(sab), f32View(sab), {}), 0, 'once');
  });

  test('a drain of an empty ring writes nothing, one of 100 commands four times', () => {
    const sab = createCommandRingSab(128);
    bindCommandRing(sab);
    const i32 = new Int32Array(sab);
    const store = Atomics.store;
    let stores = 0;
    const drain = () => {
      stores = 0;
      Atomics.store = (array, at, value) => {
        stores++;
        return store(array, at, value);
      };
      try {
        return drainCommandRing(i32, f32View(sab), {});
      } finally {
        Atomics.store = store;
      }
    };
    // READ is in the line where the writers take their counts: on ARM a thread that wrote it on every look kept two
    // writers from getting one, for seconds.
    assert.equal(drain(), 0);
    assert.equal(stores, 0);
    for (let i = 0; i < 100; i++) enqueueSetVelocity(i, 0, 0);
    assert.equal(drain(), 100);
    assert.equal(stores, 4, 'at the 32nd, the 64th, the 96th and the end');
    assert.equal(drain(), 0);
    assert.equal(stores, 0);
  });
}

function f32View(sab) {
  return new Float32Array(sab);
}
