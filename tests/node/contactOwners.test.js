import test from 'node:test';
import assert from 'node:assert/strict';

import { Transform } from '../../src/components/transform.js';
import { GameObject } from '../../src/core/gameObject.js';
import { collisionPairKey } from '../../src/util/utils.js';
import { begin, createContactWorkers, end } from '../bench/contactFlowHarness.mjs';

// E-726: what physics tells of two entities is told to each on the logic worker that owns it, which reads the event in
// its own time. So the first of the two may have ended itself in its own hook (a coin that is taken, a shell that
// bursts), and another entity may have its slot, when the other's worker gets to it. Real logic workers of one scene,
// each with its cursor on one contact ring, run here one after the other, in either order.

const LISTENS_WITH_EVERY_HOOK = 1 | 16 | 32 | 64;
/** Entity types: a player and a coin with every hook, and a gem with none. */
const [PLAYER, COIN, GEM] = [0, 1, 2];
const FLAGS = [LISTENS_WITH_EVERY_HOOK, LISTENS_WITH_EVERY_HOOK, 0];
const BOTH_ORDERS = [[0, 1], [1, 0]];

/** Two workers (or more) and `types.length` entities, entity i of types[i] on the worker owners[i]. */
async function world({ types, owners, workers = 2, stays = false }) {
  const logs = Array.from({ length: workers }, () => []);
  const w = await createContactWorkers({ n: types.length, totalWorkers: workers, owners, types, logs });
  for (const worker of w.workers) {
    worker.collisionListenerByType = Uint8Array.from(FLAGS);
    worker.collisionStayByType = Uint8Array.from(FLAGS, (flags) => (stays && flags !== 0 ? 1 : 0));
    worker.jointBreakListenerByType = new Uint8Array(FLAGS.length);
  }
  return {
    ...w,
    begin: (a, b) => begin(a, b, w.gen),
    end: (a, b) => end(a, b, w.gen),
    /** Entity i dies, as _despawnAt leaves its columns; born: the next one takes its slot. */
    die(i) {
      Transform.active[i] = 0;
      w.gen[i]++;
    },
    born(i) {
      w.gen[i]++;
      Transform.active[i] = 1;
    },
    /** The next entity of slot i is worker k's. */
    give: (i, k) => (GameObject._logicOwner[i] = k),
    /** Worker k's frame begins: what its entities heard. */
    drain(k) {
      logs[k].length = 0;
      w.workers[k].processCollisionCallbacks();
      return [...logs[k]].sort();
    },
    /** Each worker's frame, in that order: what each one's entities heard, by worker. */
    drainAll(order) {
      const heard = [];
      for (const k of order) heard[k] = this.drain(k);
      return heard;
    },
    /** Entity i does `act` in its own onCollisionEnter, onCollisionStay or onCollisionExit, after noting that it heard. */
    on(i, hook, act) {
      const word = { onCollisionEnter: 'enter', onCollisionStay: 'stay', onCollisionExit: 'exit' }[hook];
      w.workers[owners[i]].gameObjects[i][hook] = (other) => {
        logs[owners[i]].push(`${word} ${i} ${other}`);
        act(other);
      };
    },
    touching: (k, a, b) => w.workers[k].frameCollisions.has(collisionPairKey(Math.min(a, b), Math.max(a, b))),
    pairs: (k) => [w.workers[k]._pairCount, w.workers[k]._foreignCount, w.workers[k]._pairHashSize],
  };
}

test('each of the two hears a contact, its stays, a hit and its end once, on the worker that owns it', async () => {
  // Pair 0-1 has a worker each, 0-2 and 1-3 are both on one, and 4 is a third worker's and touches 0.
  const w = await world({ types: [PLAYER, PLAYER, PLAYER, PLAYER, PLAYER], owners: [0, 1, 0, 1, 2], workers: 3, stays: true });
  const pairs = [[1, 0], [0, 2], [3, 1], [4, 0]];
  const heard = (word) => [
    [`${word} 0 1`, `${word} 0 2`, `${word} 0 4`, `${word} 2 0`],
    [`${word} 1 0`, `${word} 1 3`, `${word} 3 1`],
    [`${word} 4 0`],
  ];
  const all = [0, 1, 2];
  for (const [a, b] of pairs) w.begin(a, b);
  assert.deepEqual(w.drainAll(all), heard('enter'));
  assert.deepEqual(w.drainAll(all), heard('stay'));
  for (const k of all) for (const [a, b] of pairs) assert.ok(w.touching(k, a, b), `worker ${k} knows that ${a} and ${b} touch`);
  const hits = [];
  for (const k of all) {
    for (const object of w.workers[k].gameObjects) object.onCollisionHit = (other) => hits.push(`${k}: ${object.index} ${other}`);
    w.workers[k]._onHitRingEvent(1, 0, w.gen[1], w.gen[0], 5, 5, 1, 0, 100);
  }
  assert.deepEqual(hits, ['0: 0 1', '1: 1 0']);
  for (const [a, b] of pairs) w.end(a, b);
  assert.deepEqual(w.drainAll(all), heard('exit'));
  for (const k of all) for (const [a, b] of pairs) assert.ok(!w.touching(k, a, b));
  assert.deepEqual(w.drainAll(all), [[], [], []]);
});

for (const order of BOTH_ORDERS) {
  const first = `worker ${order[0]} first`;

  test(`a coin that ends itself in its own hook: the player hears of it too (${first})`, async () => {
    const w = await world({ types: [PLAYER, COIN], owners: [0, 1] });
    w.on(1, 'onCollisionEnter', () => w.die(1));
    w.begin(0, 1);
    assert.deepEqual(w.drainAll(order), [['enter 0 1'], ['enter 1 0']]);
    w.end(0, 1); // of the body that went with it
    assert.deepEqual(w.drainAll(order), [[], []], 'once, and no exit from the dead');
    assert.ok(!w.touching(0, 0, 1) && !w.touching(1, 0, 1), 'and they no longer touch');
  });

  test(`and when the next coin has its slot already, that one hears nothing (${first})`, async () => {
    const w = await world({ types: [PLAYER, COIN], owners: [0, 1] });
    w.on(1, 'onCollisionEnter', () => {
      w.die(1);
      w.born(1);
    });
    w.begin(0, 1);
    assert.deepEqual(w.drainAll(order), [['enter 0 1'], ['enter 1 0']]);
    assert.deepEqual(w.drainAll(order), [[], []]);
    w.begin(1, 0); // the new one is touched in its turn
    assert.deepEqual(w.drainAll(order), [['enter 0 1'], ['enter 1 0']]);
  });

  test(`two shapes of the coin touch the player: each hears one contact (${first})`, async () => {
    const w = await world({ types: [PLAYER, COIN], owners: [0, 1] });
    w.on(1, 'onCollisionEnter', () => w.die(1));
    w.begin(0, 1);
    w.begin(1, 0);
    assert.deepEqual(w.drainAll(order), [['enter 0 1'], ['enter 1 0']]);
  });

  for (const stays of [false, true]) {
    test(`they part, and one ends itself as it hears it: the other hears it too (${first}${stays ? ', with stays' : ''})`, async () => {
      const w = await world({ types: [PLAYER, COIN], owners: [0, 1], stays });
      w.on(1, 'onCollisionExit', () => w.die(1));
      w.begin(0, 1);
      w.drainAll(order);
      w.end(0, 1);
      assert.deepEqual(w.drainAll(order), [['exit 0 1'], ['exit 1 0']]);
      assert.deepEqual(w.drainAll(order), [[], []]);
    });
  }
}

test('the coin ends itself on hearing they parted while the player\'s worker walks its pairs: the player hears it next frame', async () => {
  // Players 0 and 2 touch, which gives worker 0 a stay to call; coin 1 leaves player 0 in the middle of that walk.
  const w = await world({ types: [PLAYER, COIN, PLAYER], owners: [0, 1, 0], stays: true });
  w.begin(0, 2);
  w.begin(0, 1);
  w.drainAll([0, 1]);
  w.on(1, 'onCollisionExit', () => w.die(1));
  let parted = false;
  w.on(0, 'onCollisionStay', () => {
    if (parted) return;
    parted = true;
    w.end(0, 1);
    assert.deepEqual(w.drain(1), ['exit 1 0']);
    assert.ok(!w.touching(0, 0, 1), 'asked now: the coin is gone');
  });
  assert.deepEqual(w.drain(0), ['stay 0 2', 'stay 2 0'], 'the walk finds the coin gone');
  assert.deepEqual(w.drain(0), ['exit 0 1', 'stay 0 2', 'stay 2 0']);
  assert.deepEqual(w.pairs(0), [1, 0, 1], 'the players\' pair is left');
});

test('a pair whose end never comes goes at the second walk that finds one of the two gone', async () => {
  const w = await world({ types: [PLAYER, COIN], owners: [0, 1], stays: true });
  w.begin(0, 1);
  w.drainAll([0, 1]);
  w.die(1);
  assert.deepEqual([w.drain(0), w.pairs(0)], [[], [1, 0, 1]]);
  assert.deepEqual([w.drain(0), w.pairs(0)], [[], [0, 0, 0]]);
});

test('a gem with no hook of its own, which one player took: the other player, later, does not hear of it', async () => {
  const w = await world({ types: [PLAYER, PLAYER, GEM], owners: [0, 1, 0] });
  w.on(0, 'onCollisionEnter', (gem) => {
    w.die(gem);
    w.born(gem); // the next gem, in its slot: the other player must not take that one
  });
  w.begin(0, 2);
  w.begin(1, 2);
  assert.deepEqual(w.drainAll([0, 1]), [['enter 0 2'], []]);
});

test('an entity that died since hears nothing, and of two that did nobody hears', async () => {
  const w = await world({ types: [PLAYER, COIN, COIN], owners: [0, 1, 0] });
  w.begin(0, 1);
  w.begin(1, 2);
  w.die(1);
  w.die(2);
  assert.deepEqual(w.drainAll([0, 1]), [['enter 0 1'], []]);
});

test("a slot's next entity may be another worker's: the pair follows", async () => {
  const w = await world({ types: [PLAYER, PLAYER], owners: [1, 1] });
  const both = [0, 1];
  w.begin(0, 1);
  assert.deepEqual(w.drainAll(both), [[], ['enter 0 1', 'enter 1 0']]);
  assert.deepEqual(both.map(w.pairs), [[0, 1, 1], [1, 0, 1]]);
  // The one in slot 1 dies; the next one there is pinned to worker 0.
  w.die(1);
  w.give(1, 0);
  w.born(1);
  w.begin(0, 1);
  assert.deepEqual(w.drainAll(both), [['enter 1 0'], ['enter 0 1']]);
  assert.deepEqual(both.map(w.pairs), [[1, 0, 1], [1, 0, 1]]);
  // And back.
  w.die(1);
  w.give(1, 1);
  w.born(1);
  w.begin(0, 1);
  assert.deepEqual(w.drainAll(both), [[], ['enter 0 1', 'enter 1 0']]);
  assert.deepEqual(both.map(w.pairs), [[0, 1, 1], [1, 0, 1]]);
});

test('with one worker both of the two are told there, whatever the owners say, and nobody of a contact with the dead', async () => {
  const w = await world({ types: [PLAYER, COIN, COIN], owners: [0, 0, 0], workers: 1 });
  w.begin(0, 1);
  w.begin(0, 2);
  w.die(2);
  assert.deepEqual(w.drain(0), ['enter 0 1', 'enter 1 0']);
});
