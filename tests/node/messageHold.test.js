import test from 'node:test';
import assert from 'node:assert/strict';

import { drainMessages, MESSAGE_KIND_NUMBER } from '../../src/util/messageRing.js';
import { Messages, MESSAGE_HOLD_FRAMES, MESSAGE_STAMP_PENDING } from '../../src/core/messages.js';
import { GameObject } from '../../src/core/gameObject.js';
import { Scene } from '../../src/core/scene.js';
import { loadWorker } from '../bench/workerHarness.mjs';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { resetFreeList } from '../../src/util/atomicFreeList.js';

// N-507: a message sent to an entity whose spawn is not set up yet (the page's spawn, a custom worker's, one pinned to
// another logic worker) waits for it: delivered once the entity is active, dropped if it despawned first. Each slot's
// generation says free, reserved or live (mod 4); a sender stamps a reserved target with MESSAGE_STAMP_PENDING.

const N = 6;
Transform.initializeArrays(new SharedArrayBuffer(Transform.getBufferSize(N)), N);
Transform.x = new Float32Array(N); // pose fields live in the physics buffers
Transform.y = new Float32Array(N);
Transform.rotation = new Float32Array(N);
RigidBody.initializeArrays(new SharedArrayBuffer(RigidBody.getBufferSize(N)), N);

/** Every record in logic worker w's inbox: [target, stamp, kind, numbers]. */
function drain(w) {
  const got = [];
  drainMessages(Messages.inboxI32[w], Messages.inboxF64[w], Messages.views, (target, gen, kind, numbers) =>
    got.push([target, gen, kind, Array.from(numbers)])
  );
  return got;
}

/** Run fn with console.warn captured; returns the lines. */
function warnings(fn) {
  const original = console.warn;
  const lines = [];
  console.warn = (m) => lines.push(String(m));
  try {
    fn();
  } finally {
    console.warn = original;
  }
  return lines;
}

test('a slot\'s generation: free, reserved, live, free again, each a new value; a reserved target\'s stamp is marked', () => {
  Messages.bind(Messages.createBuffers(1, 64, N), true);
  try {
    const gen = Messages.spawnGen;
    assert.equal(gen[1], 0, 'free');
    Messages.reserveGeneration(1);
    assert.equal(gen[1], 1, 'reserved');
    assert.equal(Messages.isReserved(1), true);
    Messages.activateGeneration(1);
    assert.equal(gen[1], 2, 'live, the same life');
    assert.equal(Messages.isReserved(1), false);
    Messages.activateGeneration(1);
    assert.equal(gen[1], 2, 'live stays live');
    Messages.releaseGeneration(1);
    assert.equal(gen[1], 4, 'free: a new value');
    Messages.reserveGeneration(1);
    Messages.releaseGeneration(1);
    assert.equal(gen[1], 8, 'a spawn undone while reserved');
    Messages.activateGeneration(1);
    assert.equal(gen[1], 10, 'placed with no reservation (a hot restore): the next life, live');
    gen[2] = 65532;
    Messages.reserveGeneration(2);
    Messages.activateGeneration(2);
    assert.equal(gen[2], 65534);
    Messages.releaseGeneration(2);
    assert.equal(gen[2], 0, 'across the Uint16 wrap');
    gen[3] = 65535; // a value no transition makes: the next reserved one
    Messages.reserveGeneration(3);
    assert.equal(gen[3], 1);

    Messages.reserveGeneration(0);
    assert.equal(Messages.sendFast(0, 7), true, 'to a reserved target');
    assert.equal(Messages.sendFast(1, 8), true, 'to a live one');
    assert.equal(Messages.sendFast(4, 9), true, 'to a free one: dropped where it arrives, as before');
    assert.deepEqual(drain(0), [
      [0, 1 | MESSAGE_STAMP_PENDING, MESSAGE_KIND_NUMBER, [7]],
      [1, 10, MESSAGE_KIND_NUMBER, [8]],
      [4, 0, MESSAGE_KIND_NUMBER, [9]],
    ]);
  } finally {
    Messages.unbind();
  }
});

test('send takes an entity being spawned and refuses a free slot', () => {
  Messages.bind(Messages.createBuffers(1, 64, N), true);
  Messages.bindPorts(null, 0); // this realm is logic0: what it sends to its entities is queued here
  try {
    Transform.active.fill(0);
    assert.equal(GameObject.send('hello', 2), false, 'a free slot');
    Messages.reserveGeneration(2);
    assert.equal(GameObject.send('hello', 2), true, 'reserved: it will wait for the entity');
    assert.deepEqual(Messages.queue.map((e) => [e.target, e.gen, e.data]), [[2, 1 | MESSAGE_STAMP_PENDING, 'hello']]);
  } finally {
    Messages.unbind();
  }
});

/**
 * A logic worker (one, logic0) and a pool of Crates at 0..N-1 whose messages it records. The spawns go through the
 * page's own code (Scene._spawnFromPage) and the worker's ('spawn' and 'despawn' messages).
 */
async function crateWorld() {
  const w = await loadWorker('logicWorker.js', 'logicWorker');
  const log = [];
  class Crate extends GameObject {}
  const top = new Int32Array(new SharedArrayBuffer(8));
  const links = new Uint16Array(N);
  resetFreeList(top, links, N, 1);
  Crate.startIndex = 0;
  Crate.endIndex = N;
  Crate.poolSize = N;
  Crate.entityType = 0;
  Crate.freeList = links;
  Crate.freeListTop = top;
  Crate._componentClassMap = {};
  Crate.instances = [];
  GameObject.classByType = [Crate];
  globalThis.self.Crate = Crate;
  Transform.active.fill(0);
  Transform.entityType.fill(0);

  const hooks = { onMessage: null };
  const recorder = (index) => ({
    index,
    onMessage(data) {
      log.push([index, data instanceof Float64Array ? Array.from(data) : data]);
      if (hooks.onMessage !== null) hooks.onMessage(index, data);
    },
  });
  w.gameObjects = Array.from({ length: N }, (_, i) => recorder(i));
  w.messageListenerByType = Uint8Array.of(1);
  w.nonDecimatedTypes = [];
  w.decimatedTypes = [];
  w.tickAllTypes = [];
  w.totalLogicWorkers = 1;
  w.workerIndex = 0;
  w.globalEntityCount = N;
  w._latchDisplayPose = () => {};
  w._drainSpawnCommandRing = () => {};
  w.processListUpdates = () => {};
  w.sendListUpdatesToLogic0 = () => {};
  w.queueSpawnListUpdate = () => {};
  w.queueDespawnListUpdate = () => {};
  Messages.bind(Messages.createBuffers(1, 1024, N), true);
  Messages.bindPorts(null, 0);

  // The page's spawn: its index taken there, the setup posted to logic0.
  const posted = [];
  const page = {
    _warnedNotInScene: new Set(),
    numberOfLogicWorkers: 1,
    _spawnBatchOpen: false,
    workers: { logicWorkers: [{ postMessage: (m) => posted.push(m) }] },
  };
  const spawnFromPage = (config) => Scene.prototype._spawnFromPage.call(page, Crate, config);
  // logic0 reads what the page posted: the spawns set up, in order.
  const setUp = () => {
    for (const m of posted.splice(0)) w.handleCustomMessage(m);
  };
  let frame = 0;
  const update = () => w.update(16.67, ++frame, false);
  return { w, log, hooks, Crate, spawnFromPage, setUp, update };
}

test('a spawn from the page, then send and sendFast at once: held until logic0 sets it up, then delivered in order', async () => {
  const { log, Crate, spawnFromPage, setUp, update } = await crateWorld();
  try {
    const i = spawnFromPage({ x: 1, y: 2 });
    assert.ok(i >= 0);
    assert.equal(Transform.active[i], 0, 'not set up yet');
    assert.equal(Crate.send({ order: 'open' }, i), true, 'send takes it');
    assert.equal(Crate.sendFast(5, i), true);
    assert.equal(Crate.sendFast([1, 2], i), true);
    update();
    assert.deepEqual(log, [], 'nothing while it is not active');
    setUp();
    assert.equal(Transform.active[i], 1);
    Crate.sendFast(6, i); // after the setup: the live road, behind the held ones
    Crate.send('after', i);
    update();
    assert.deepEqual(log, [[i, 5], [i, [1, 2]], [i, 6], [i, { order: 'open' }], [i, 'after']]);
    log.length = 0;
    update();
    assert.deepEqual(log, [], 'each once');
  } finally {
    Messages.unbind();
  }
});

test('a spawn from the page and a despawn before delivery: its messages are dropped, and do not reach the next one', async () => {
  const { w, log, Crate, spawnFromPage, setUp, update } = await crateWorld();
  try {
    const i = spawnFromPage({});
    Crate.send('first life', i);
    Crate.sendFast(1, i);
    update(); // held: not active yet
    setUp();
    w.handleCustomMessage({ msg: 'despawn', entityIndex: i }); // spawn, then despawn, in logic0's same frame
    assert.equal(Transform.active[i], 0);
    // The same slot spawned again: the next life's messages arrive, the first life's never do.
    let j = -1;
    for (let k = 0; k < N && j !== i; k++) j = spawnFromPage({});
    assert.equal(j, i, 'the slot came back');
    Crate.sendFast(2, i);
    Crate.send('second life', i);
    setUp();
    update();
    assert.deepEqual(log, [[i, 2], [i, 'second life']]);
  } finally {
    Messages.unbind();
  }
});

/**
 * Entity i spawned from the page, and its setup landing while logic0 delivers, between two of i's messages (as when
 * another worker sets it up): here k's message `trigger` runs it.
 */
async function setUpMidDelivery(trigger) {
  const world = await crateWorld();
  const k = world.spawnFromPage({});
  world.setUp();
  const i = world.spawnFromPage({});
  world.hooks.onMessage = (index, data) => {
    if (index === k && data === trigger) world.setUp();
  };
  return { ...world, i, k };
}

test('sendFast: the target turns active between two of its messages in one delivery; the second waits behind', async () => {
  const { log, Crate, update, i, k } = await setUpMidDelivery(9);
  try {
    Crate.sendFast(1, i); // examined before the setup: held
    Crate.sendFast(9, k);
    Crate.sendFast([2, 3], i); // examined after it, the target active: behind 1
    update();
    assert.equal(Transform.active[i], 1);
    assert.deepEqual(log, [[k, 9]], 'nothing for i out of order');
    log.length = 0;
    update();
    assert.deepEqual(log, [[i, 1], [i, [2, 3]]]);
  } finally {
    Messages.unbind();
  }
});

test('send: the target turns active between two of its messages in one delivery; the second waits behind', async () => {
  const { log, Crate, update, i, k } = await setUpMidDelivery('set up');
  try {
    Crate.send('a', i);
    Crate.send('set up', k);
    Crate.send('b', i);
    update();
    assert.equal(Transform.active[i], 1);
    assert.deepEqual(log, [[k, 'set up']], 'nothing for i out of order');
    log.length = 0;
    update();
    assert.deepEqual(log, [[i, 'a'], [i, 'b']]);
  } finally {
    Messages.unbind();
  }
});

test('a message stamped before the setup and examined after it is delivered at once when nothing waits ahead', async () => {
  const { log, Crate, spawnFromPage, setUp, update } = await crateWorld();
  try {
    const i = spawnFromPage({});
    Crate.sendFast(1, i);
    Crate.send('a', i);
    setUp(); // set up before logic0 delivers: the reserved stamp is the target's own life, now live
    update();
    assert.deepEqual(log, [[i, 1], [i, 'a']]);
  } finally {
    Messages.unbind();
  }
});

test('a logic worker\'s own spawn is live at once (a message to it takes the usual road); its despawn frees the slot', async () => {
  const { w, log, Crate, update } = await crateWorld();
  try {
    const i = Crate.spawnIndex({});
    assert.equal(Transform.active[i], 1);
    assert.equal(Messages.spawnGen[i] & 3, 2, 'live');
    Crate.sendFast(4, i);
    update();
    assert.deepEqual(log, [[i, 4]]);
    assert.equal(Messages.heldFastCount, 0, 'nothing held');
    w.handleCustomMessage({ msg: 'despawn', entityIndex: i });
    assert.equal(Messages.spawnGen[i] & 3, 0, 'free');
    assert.equal(Crate.send('late', i), false);
  } finally {
    Messages.unbind();
  }
});

test(`an entity that never becomes active: its messages are dropped after ${MESSAGE_HOLD_FRAMES} frames, said once`, async () => {
  const { log, Crate, spawnFromPage, update } = await crateWorld();
  try {
    const i = spawnFromPage({}); // its setup never reaches logic0
    Crate.sendFast(1, i);
    Crate.send('lost', i);
    const lines = warnings(() => {
      for (let f = 0; f < MESSAGE_HOLD_FRAMES + 2; f++) update();
    });
    assert.deepEqual(log, []);
    assert.equal(lines.length, 1);
    assert.match(lines[0], new RegExp(`entity ${i} waited ${MESSAGE_HOLD_FRAMES} frames on logic0`));
    assert.equal(Messages.heldFastCount, 0);
    assert.equal(Messages.heldSends.length, 0);
    assert.equal(Messages.heldFastByTarget.size + Messages.heldSendByTarget.size, 0, 'nothing counted as held');
  } finally {
    Messages.unbind();
  }
});

test('the hold of sendFast messages is as large as the inbox: past it, one warning and drops', async () => {
  const { log, Crate, spawnFromPage, setUp, update } = await crateWorld();
  try {
    const i = spawnFromPage({});
    const big = new Float64Array(256).fill(3);
    let sent = 0;
    // Four records of 256 numbers fill a 1024-number inbox's ring; each frame moves them to the hold.
    const lines = warnings(() => {
      for (let f = 0; f < 3; f++) {
        while (Crate.sendFast(big, i)) sent++;
        update();
      }
    });
    assert.ok(Messages.heldFastCount > 0 && Messages.heldFastCount < sent, `${Messages.heldFastCount} of ${sent} held`);
    const holdFull = lines.filter((l) => /holds sendFast messages for entities that are not active yet/.test(l));
    assert.equal(holdFull.length, 1);
    const held = Messages.heldFastCount;
    setUp();
    update();
    assert.equal(log.length, held, 'the ones held arrive');
    assert.equal(Messages.heldFastCount, 0);
  } finally {
    Messages.unbind();
  }
});
