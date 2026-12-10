// An onDespawned that throws in a worker: reported as any hook's error is, and the entity despawned all the same. The
// throw left its slot half way (Transform.active 2): drawn and solid, never ticked again, and no later despawn took it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSaveWorld, liveIndicesOf } from '../helpers/saveWorld.mjs';
import { GameObject } from '../../src/core/gameObject.js';
import { Transform } from '../../src/components/transform.js';

const POOL = 4;

/** Run fn with what the worker reports collected (console.error silenced): the messages of kind entityError. */
function reportsOf(fn) {
  const { error } = console;
  const post = globalThis.self.postMessage;
  const reports = [];
  console.error = () => {};
  globalThis.self.postMessage = (m) => reports.push(m);
  try {
    fn();
  } finally {
    console.error = error;
    globalThis.self.postMessage = post;
  }
  return reports;
}

for (const form of ['method', 'static']) {
  test(`an onDespawned (${form}) that throws: the entity goes, by despawn and by despawnAll`, async () => {
    class Crate extends GameObject {
      onDespawned() {
        throw new Error('loot table missing');
      }
    }
    class StaticCrate extends GameObject {
      static onDespawned() {
        throw new Error('loot table missing');
      }
    }
    const C = form === 'static' ? StaticCrate : Crate;
    const { logic } = await buildSaveWorld([{ class: C, pool: POOL, live: 3 }], { config: { logic: { numberOfLogicWorkers: 1 } } });
    const [first, ...others] = liveIndicesOf(C);

    const reports = reportsOf(() => C.despawn(first));
    assert.equal(Transform.active[first], 0);
    assert.match(JSON.stringify(reports), /loot table missing/, 'the author still hears of it');
    logic.processListUpdates();
    assert.deepEqual(liveIndicesOf(C), others);

    reportsOf(() => assert.equal(C.despawnAll(), 2));
    assert.deepEqual(others.map((i) => Transform.active[i]), [0, 0]);
    assert.equal(GameObject.getPoolStats(C).available, POOL);
  });
}
