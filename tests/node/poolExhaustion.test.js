import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';

import { GameObject } from '../../src/core/gameObject.js';
import { Transform } from '../../src/components/transform.js';
import { Joint } from '../../src/core/joint.js';
import { resetFreeList } from '../../src/util/atomicFreeList.js';
import {
  bindPoolExhaustion,
  droppedJoints,
  poolExhaustionBytes,
  unbindPoolExhaustion,
} from '../../src/util/poolExhaustion.js';

// A spawn into a full pool warned on every call from every thread, so a game
// that kept spawning flooded the console. One warning per type per scene now,
// from whichever thread finds the pool empty first; the rest are counted.

function captureWarnings(fn) {
  const original = console.warn;
  const lines = [];
  console.warn = (...args) => lines.push(args.join(' '));
  try {
    fn();
  } finally {
    console.warn = original;
  }
  return lines;
}

class Crate extends GameObject {}

function bindEmptyCratePool() {
  Transform.initializeArrays(new SharedArrayBuffer(Transform.getBufferSize(4)), 4);
  Crate.entityType = 1;
  Crate.startIndex = 0;
  Crate.endIndex = 2;
  Crate.poolSize = 2;
  Crate.instances = [];
  Crate.freeList = new Uint16Array(new SharedArrayBuffer(4));
  Crate.freeListTop = new Int32Array(new SharedArrayBuffer(8));
  resetFreeList(Crate.freeListTop, Crate.freeList, 0);
}

test('spawning into a full pool warns once and counts every failed spawn', () => {
  bindPoolExhaustion(new SharedArrayBuffer(poolExhaustionBytes(3)));
  bindEmptyCratePool();
  try {
    const lines = captureWarnings(() => {
      for (let k = 0; k < 500; k++) assert.equal(Crate.spawn({ x: k }), null);
    });
    assert.equal(lines.length, 1);
    assert.match(lines[0], /the Crate pool is full \(2 slots\)/);
    assert.match(lines[0], /Raise its count in static entities \(\[Crate, N\]\)/);
    assert.equal(GameObject.getPoolStats(Crate).dropped, 500);
  } finally {
    unbindPoolExhaustion();
  }
});

test('a pool a config key sizes (Flash: lighting.maxFlashes) names that key, not static entities', () => {
  bindPoolExhaustion(new SharedArrayBuffer(poolExhaustionBytes(3)));
  bindEmptyCratePool();
  Crate.poolSizeKey = 'lighting.maxFlashes';
  try {
    const lines = captureWarnings(() => assert.equal(Crate.spawn({ x: 0 }), null));
    assert.equal(lines.length, 1);
    assert.match(lines[0], /Raise lighting\.maxFlashes\. Further failed spawns/);
    assert.doesNotMatch(lines[0], /static entities/);
  } finally {
    delete Crate.poolSizeKey;
    unbindPoolExhaustion();
  }
});

// E-588: once a pool's warning is out, a failed spawn counts itself and reads the flag: no compare-exchange, which
// would take the flag's cache line from the other threads on every failure (a fight's shots into a full Flash pool).
// The one warning and the count are as before; the three-thread test below holds them across threads.
test('after the warning, a failed spawn is counted with no compare-exchange', () => {
  bindPoolExhaustion(new SharedArrayBuffer(poolExhaustionBytes(3)));
  bindEmptyCratePool();
  const realExchange = Atomics.compareExchange;
  let exchanges = 0;
  Atomics.compareExchange = (...args) => {
    exchanges++;
    return realExchange(...args);
  };
  let afterFirst = -1;
  let lines;
  try {
    lines = captureWarnings(() => {
      assert.equal(Crate.spawnIndex({ x: 0 }), -1);
      afterFirst = exchanges;
      for (let k = 0; k < 300; k++) assert.equal(Crate.spawnIndex({ x: k }), -1);
    });
  } finally {
    Atomics.compareExchange = realExchange;
  }
  try {
    assert.equal(afterFirst, 1, 'the first failure claims the warning');
    assert.equal(exchanges, afterFirst, 'no exchange once warned');
    assert.equal(lines.length, 1);
    assert.equal(GameObject.getPoolStats(Crate).dropped, 301);
  } finally {
    unbindPoolExhaustion();
  }
});

test('a full joint pool warns once too', () => {
  bindPoolExhaustion(new SharedArrayBuffer(poolExhaustionBytes(1)));
  try {
    const realAcquire = Joint.acquireIndex;
    Joint.acquireIndex = () => -1;
    try {
      const lines = captureWarnings(() => {
        for (let k = 0; k < 100; k++) assert.equal(Joint._acquireOrWarn(), -1);
      });
      assert.equal(lines.length, 1);
      assert.match(lines[0], /joint pool is full/);
      assert.equal(droppedJoints(), 100);
    } finally {
      Joint.acquireIndex = realAcquire;
    }
  } finally {
    unbindPoolExhaustion();
  }
});

test('three threads hitting the same full pool print one warning between them', async () => {
  const sab = new SharedArrayBuffer(poolExhaustionBytes(4));
  const url = new URL('../../src/util/poolExhaustion.js', import.meta.url).href;
  const code = `
    const { workerData, parentPort } = require('node:worker_threads');
    import(workerData.url).then((m) => {
      m.bindPoolExhaustion(workerData.sab);
      let warnings = 0;
      console.warn = () => { warnings++; };
      const Bullet = { name: 'Bullet', entityType: 2, poolSize: 64 };
      for (let k = 0; k < 1000; k++) m.reportPoolExhausted(Bullet);
      parentPort.postMessage(warnings);
    });
  `;
  const counts = await Promise.all(
    [0, 1, 2].map(
      () =>
        new Promise((resolve, reject) => {
          const w = new Worker(code, { eval: true, workerData: { sab, url } });
          w.once('message', resolve);
          w.once('error', reject);
        })
    )
  );
  assert.equal(counts.reduce((a, b) => a + b, 0), 1);
  bindPoolExhaustion(sab);
  try {
    assert.equal(GameObject.getPoolStats({ entityType: 2, startIndex: 0, poolSize: 64, endIndex: 64 }).dropped, 3000);
  } finally {
    unbindPoolExhaustion();
  }
});
