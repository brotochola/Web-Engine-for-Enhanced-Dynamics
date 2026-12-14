import test from 'node:test';
import assert from 'node:assert/strict';

import { buildSaveWorld, liveIndicesOf } from '../helpers/saveWorld.mjs';
import { GameObject } from '../../src/core/gameObject.js';
import { Transform } from '../../src/components/transform.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { captureSavePayload, applySavePayloadToScene, encodeSave, decodeSave } from '../../src/core/save/saveGame.js';

// A spawn's config pins its entity to a logic worker (forceProcessOnLogicWorker), or undoes its class's pin (-1). A
// player's save lost it: after a load the entity went where its class puts it, so a writer that must be the only one
// ran on every worker. Here logic0 is the real worker and the test plays the others: each sets up the spawns it is
// sent, then answers the load's barrier.

class Loose extends GameObject {
  static serializable = true;
  static components = [SpriteRenderer];
}

class Owned extends GameObject {
  static serializable = true;
  static forceProcessOnLogicWorker = 1;
  static components = [SpriteRenderer];
}

const WORKERS = 3;
const { scene, logic } = await buildSaveWorld(
  [
    { class: Loose, pool: 16, live: 2 },
    { class: Owned, pool: 8, live: 1 },
  ],
  { config: { logic: { numberOfLogicWorkers: WORKERS } } },
);
// Each at an x of its own, by which it is found after a load (its index may change).
logic.totalLogicWorkers = WORKERS;
const spawned = [
  [Loose, 100, 0], [Loose, 110, 1], [Loose, 120, 2], [Loose, 130, undefined],
  [Owned, 200, 2], [Owned, 210, -1], [Owned, 220, undefined],
];
for (const [C, x, pin] of spawned) {
  const config = { x, y: 5, _hotRestore: true };
  if (pin !== undefined) config.forceProcessOnLogicWorker = pin;
  assert.ok(GameObject._spawnAt(C, config, -1, false) >= 0);
}
logic.processListUpdates();
const SPAWNED_X = new Set(spawned.map(([, x]) => x));
const payload = await decodeSave(await encodeSave(await captureSavePayload(scene)));

/** Load `saved` on a page with `workers` logic workers: each entity's pin and the worker that set it up, by its x. */
async function load(saved, workers) {
  scene.config.logic.numberOfLogicWorkers = logic.totalLogicWorkers = workers;
  const ports = new Map();
  const setUpBy = new Map();
  const play = (w) => {
    logic.workerIndex = w;
    try {
      for (const m of ports.get(w) || []) {
        logic._mainThreadSpawn(m);
        setUpBy.set(m.entityIndex, w);
      }
    } finally {
      logic.workerIndex = 0;
      ports.delete(w);
    }
  };
  const send = logic.sendDataToWorker;
  logic.sendDataToWorker = (to, msg) => {
    const w = Number(to.slice('logic'.length));
    assert.ok(w > 0 && w < workers, `${to} is a worker of this page`);
    const m = structuredClone(msg);
    if (m.msg === 'spawn') ports.set(w, [...(ports.get(w) || []), m]);
    else setImmediate(() => {
      play(w);
      logic.handleCustomMessage({ msg: 'restoreBarrierAck', id: m.id, _fromWorker: to });
    });
    return true;
  };
  try {
    const { restored, failed } = await applySavePayloadToScene(scene, saved);
    assert.equal(restored, 10);
    assert.equal(failed, 0);
  } finally {
    logic.sendDataToWorker = send;
  }
  logic.processListUpdates();
  const out = {};
  for (const i of [...liveIndicesOf(Loose), ...liveIndicesOf(Owned)]) {
    const x = Transform.x[i];
    // By the exact x of a spawn here: the world's own live entities have seeded x values, which a range could catch.
    if (SPAWNED_X.has(x)) out[x] = [GameObject.forceProcessOnLogicWorker[i], setUpBy.get(i) ?? 0];
  }
  return out;
}

test('a load pins each entity where its spawn pinned it, and that worker sets it up', async () => {
  assert.deepEqual(await load(payload, 3), {
    100: [0, 0], 110: [1, 1], 120: [2, 2], 130: [-1, 0],
    200: [2, 2], 210: [-1, 0], 220: [1, 1],
  });
});

test('with fewer logic workers a saved pin wraps as a spawn\'s does, and with one nothing is pinned', async () => {
  assert.deepEqual(await load(payload, 2), {
    100: [0, 0], 110: [1, 1], 120: [0, 0], 130: [-1, 0],
    200: [0, 0], 210: [-1, 0], 220: [1, 1],
  });
  const alone = await load(payload, 1);
  for (const x in alone) assert.deepEqual(alone[x], [-1, 0]);
});

test('a save made with one logic worker, where nothing is pinned, leaves the class\'s pin to the next page', async () => {
  await load(payload, 1);
  const saved = await decodeSave(await encodeSave(await captureSavePayload(scene)));
  assert.equal(saved.spawnPins, null);
  const back = await load(saved, 2);
  assert.deepEqual(back[220], [1, 1], 'Owned: logic1, as its class says');
  assert.deepEqual(back[110], [-1, 0], 'Loose: no worker of its own');
});
