import test from 'node:test';
import assert from 'node:assert/strict';

import { drainMessages, MESSAGE_KIND_NUMBER, MESSAGE_KIND_NUMBERS } from '../../src/util/messageRing.js';
import { Messages, SEND_ENVELOPE } from '../../src/core/messages.js';
import { GameObject } from '../../src/core/gameObject.js';
import { Scene } from '../../src/core/scene.js';
import { SCENE_SEND_MSG, bindWorkerSceneClass } from '../../src/core/sceneCore.js';
import { setDevChecks } from '../../src/core/debug/devChecks.js';
import { loadWorker, postedMessages } from '../bench/workerHarness.mjs';
import { bindLogicOwners } from '../helpers/logicOwners.mjs';
import { portsDeliver } from '../helpers/portsDeliver.mjs';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';

// DX-MESSAGES: one way to message anything. Type.sendFast(numbers, i) goes through the inbox ring of the logic worker
// that owns i, Type.send(data, i) through a MessagePort to it (a structuredClone queued locally when it runs here),
// MyScene.send(data) to the page; each arrives as onMessage(data). The ring itself: messageRing.test.js.

/** With two logic workers, the one that owns each of the eight entities. */
const OWNERS = [0, 0, 0, 1, 0, 1, 0, 1];

/** Every record in logic worker w's inbox: [target, gen, kind, numbers]. */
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

function closeAll(ports) {
  for (const port of ports.page) port.close();
  for (const { page, peers } of ports.logic) {
    page.close();
    for (const port of peers) if (port) port.close();
  }
}

test("sendFast: a number arrives as that number, numbers of any length up to 256 as theirs, in the inbox of the target's owner", () => {
  Messages.bind(Messages.createBuffers(2, 1024, 8), true);
  const restore = bindLogicOwners(OWNERS);
  try {
    assert.equal(Messages.sendFast(5, 7), true);
    assert.equal(Messages.sendFast(5, [1, 2.5, -3]), true);
    assert.equal(Messages.sendFast(4, Float32Array.of(0.5, 2)), true);
    assert.equal(Messages.sendFast(4, Int32Array.of(-9)), true);
    const big = new Uint8Array(256).fill(9);
    assert.equal(Messages.sendFast(4, big), true);
    assert.equal(Messages.sendFast(4, []), true, 'no numbers: an empty message');
    Messages.releaseGeneration(5); // 5 despawned: its next stamps carry generation 4 (the next free value)
    assert.equal(Messages.sendFast(5, 1), true);
    assert.deepEqual(drain(1), [
      [5, 0, MESSAGE_KIND_NUMBER, [7]],
      [5, 0, MESSAGE_KIND_NUMBERS, [1, 2.5, -3]],
      [5, 4, MESSAGE_KIND_NUMBER, [1]],
    ]);
    const even = drain(0);
    assert.deepEqual(even.slice(0, 2), [
      [4, 0, MESSAGE_KIND_NUMBERS, [0.5, 2]],
      [4, 0, MESSAGE_KIND_NUMBERS, [-9]],
    ]);
    assert.deepEqual(even[2][3], Array.from(big));
    assert.deepEqual(even[3], [4, 0, MESSAGE_KIND_NUMBERS, []]);
  } finally {
    restore();
    Messages.unbind();
  }
});

test('sendFast refuses what is not numbers, and more than 256, pointing to send', () => {
  Messages.bind(Messages.createBuffers(1, 64, 8), true);
  try {
    const toSend = (pattern) => (e) => e instanceof TypeError && pattern.test(e.message) && /send\(data, i\)/.test(e.message);
    assert.throws(() => Messages.sendFast(1, 'hit'), toSend(/got string/));
    assert.throws(() => Messages.sendFast(1, { hp: 3 }), toSend(/got object/));
    assert.throws(() => Messages.sendFast(1, [1, '2']), toSend(/got string/));
    assert.throws(() => Messages.sendFast(1, null), toSend(/got null/));
    assert.throws(() => Messages.sendFast(1, new BigInt64Array(2)), toSend(/got BigInt64Array/));
    assert.throws(() => Messages.sendFast(1, new DataView(new ArrayBuffer(8))), toSend(/got DataView/));
    assert.throws(
      () => Messages.sendFast(1, new Float64Array(257)),
      (e) => e instanceof RangeError && /up to 256 numbers/.test(e.message)
    );
    assert.deepEqual(drain(0), [], 'nothing was pushed');
  } finally {
    Messages.unbind();
  }
});

test('without onMessage in the scene both sends warn once and return false; a full inbox warns once and drops', () => {
  Messages.unbind();
  const lines = warnings(() => {
    assert.equal(Messages.sendFast(1, 3), false);
    assert.equal(Messages.send(1, { hp: 3 }), false);
  });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /no entity type in this scene defines onMessage/);

  Messages.bind(Messages.createBuffers(1, 512, 8), true);
  try {
    const full = new Float64Array(256);
    let sent = 0;
    const lines2 = warnings(() => {
      while (Messages.sendFast(1, full)) sent++;
      assert.equal(Messages.sendFast(1, full), false);
    });
    assert.ok(sent >= 2, `${sent} records of 256 numbers fit`);
    assert.equal(lines2.length, 1);
    assert.match(lines2[0], /logic0's message inbox is full \(logic\.messageInboxNumbers = 512\)/);
    assert.equal(drain(0).length, sent);
  } finally {
    Messages.unbind();
  }
});

test('send: a target on this logic worker gets a copy queued here; one on another worker goes through its port', async () => {
  Messages.bind(Messages.createBuffers(2, 64, 8), true);
  const restore = bindLogicOwners(OWNERS);
  const ports = Messages.createPorts(2);
  Messages.bindPorts(ports.logic[0], 0); // this realm is logic0
  const atLogic1 = [];
  ports.logic[1].peers[0].onmessage = (e) => atLogic1.push(e.data);
  try {
    const data = { quest: 'rescue', reward: 50 };
    assert.equal(Messages.send(4, data), true); // logic0's: here
    data.reward = 0;
    assert.deepEqual(Messages.queue, [{ msg: SEND_ENVELOPE, target: 4, gen: 0, data: { quest: 'rescue', reward: 50 } }]);
    Messages.releaseGeneration(5);
    assert.equal(Messages.send(5, data), true); // logic1: its port, stamped with 5's generation
    // What logic1 and the page send this worker lands in its queue; anything else on the ports is not a send.
    ports.logic[1].peers[0].postMessage({ msg: SEND_ENVELOPE, target: 6, gen: 0, data: [1, 2] });
    ports.page[0].postMessage({ msg: SEND_ENVELOPE, target: 2, gen: 0, data: 'from the page' });
    ports.page[0].postMessage({ msg: 'somethingElse' });
    await portsDeliver(() => atLogic1.length >= 1 && Messages.queue.length >= 3);
    assert.deepEqual(atLogic1, [{ msg: SEND_ENVELOPE, target: 5, gen: 4, data: { quest: 'rescue', reward: 0 } }]);
    const [own, ...arrived] = Messages.queue.map((e) => [e.target, e.data]);
    assert.deepEqual(own, [4, { quest: 'rescue', reward: 50 }], 'its own first: queued at the call');
    // Two ports deliver in no order between them (Linux ARM: the page's first, N-517), so by target.
    assert.deepEqual(arrived.sort((a, b) => a[0] - b[0]), [[2, 'from the page'], [6, [1, 2]]]);
  } finally {
    restore();
    Messages.unbind();
    closeAll(ports);
  }
  assert.deepEqual(Messages.queue, [], 'unbind empties the queue');
});

test('send from the page goes through its port to each logic worker; a thread with no ports warns once', async () => {
  Messages.bind(Messages.createBuffers(2, 64, 8), true);
  const restore = bindLogicOwners(OWNERS);
  const ports = Messages.createPorts(2);
  Messages.bindPorts(ports.page, -1);
  const heard = [[], []];
  ports.logic[0].page.onmessage = (e) => heard[0].push(e.data.target);
  ports.logic[1].page.onmessage = (e) => heard[1].push(e.data.target);
  try {
    Messages.send(3, 'a');
    Messages.send(2, 'b');
    Messages.send(7, 'c');
    await portsDeliver(() => heard[0].length + heard[1].length >= 3);
    assert.deepEqual(heard, [[2], [3, 7]]);
  } finally {
    restore();
    Messages.unbind();
    closeAll(ports);
  }

  Messages.bind(Messages.createBuffers(2, 64, 8), true);
  Messages.bindPorts(null, -1); // a worker that is not a logic worker
  try {
    const lines = warnings(() => {
      assert.equal(Messages.send(3, 'a'), false);
      assert.equal(Messages.send(3, 'a'), false);
    });
    assert.equal(lines.length, 1);
    assert.match(lines[0], /works from the page, the logic workers and the custom workers/);
    assert.equal(Messages.sendFast(3, 1), true, 'sendFast works from any thread');
  } finally {
    Messages.unbind();
  }
});

test('the logic worker delivers the ring, then the sends, before its ticks; drops a recycled target; reports a throw', async () => {
  const N = 5;
  Transform.initializeArrays(new SharedArrayBuffer(Transform.getBufferSize(N)), N);
  RigidBody.initializeArrays(new SharedArrayBuffer(RigidBody.getBufferSize(N)), N);
  const w = await loadWorker('logicWorker.js', 'logicWorker');
  const log = [];
  class Box {
    constructor(index) {
      this.index = index;
    }
    onMessage(data) {
      if (data === 'boom') throw new Error('box broke');
      if (data === 'echo') Messages.send(this.index, 'echoed'); // sent during delivery: the next frame's
      log.push([this.index, data instanceof Float64Array ? Array.from(data) : data]);
    }
    tick() {
      log.push([this.index, 'tick']);
    }
  }
  w.gameObjects = [new Box(0), new Box(1), new Box(2), new Box(3)];
  for (let i = 0; i < 4; i++) Transform.active[i] = 1;
  w.messageListenerByType = Uint8Array.of(1);
  w.nonDecimatedTypes = [{ activeList: Uint16Array.of(4, 0, 1, 2, 3), needsScreenCallbacks: false, entityType: 0 }];
  w.decimatedTypes = [];
  w.tickAllTypes = [];
  w.totalLogicWorkers = 1;
  w.workerIndex = 0;
  w._drainSpawnCommandRing = () => {};
  w.processListUpdates = () => {};
  w.sendListUpdatesToLogic0 = () => {};
  Messages.bind(Messages.createBuffers(1, 64, N), true);
  Messages.bindPorts(null, 0); // this realm is logic0: a send to its entities is queued here
  try {
    Messages.send(2, 'echo');
    Messages.sendFast(1, 7);
    Messages.sendFast(1, [1, 2]);
    Messages.sendFast(3, 9);
    Messages.send(3, { stale: true });
    Messages.releaseGeneration(3); // entity 3 despawned and came back: both its messages are stale
    Messages.send(0, 'boom');
    const before = postedMessages().length;
    const original = console.error;
    console.error = () => {};
    try {
      w.update(16.67, 1, false);
      assert.deepEqual(log, [[1, 7], [1, [1, 2]], [2, 'echo'], [0, 'tick'], [1, 'tick'], [2, 'tick'], [3, 'tick']]);
      log.length = 0;
      w.update(16.67, 2, false);
      assert.deepEqual(log, [[2, 'echoed'], [0, 'tick'], [1, 'tick'], [2, 'tick'], [3, 'tick']]);
    } finally {
      console.error = original;
    }
    const errs = postedMessages().slice(before).filter((m) => m.msg === 'entityError');
    assert.equal(errs.length, 1);
    assert.equal(errs[0].phase, 'onMessage');
    assert.equal(errs[0].entityIndex, 0);
  } finally {
    Messages.unbind();
    Transform.active.fill(0);
  }
});

test('Type.send and sendFast need an index; in debug mode one of another class throws and names it', () => {
  const N = 8;
  Transform.initializeArrays(new SharedArrayBuffer(Transform.getBufferSize(N)), N);
  class Soldier extends GameObject {}
  class Sniper extends Soldier {}
  class Crate extends GameObject {}
  const savedTypes = GameObject.classByType;
  GameObject.classByType = [null, Soldier, Sniper, Crate];
  Transform.entityType.set([1, 2, 3]);
  Transform.active.fill(1, 0, 3);
  Messages.bind(Messages.createBuffers(1, 64, N), true);
  Messages.bindPorts(null, 0);
  setDevChecks(true);
  try {
    assert.equal(Soldier.sendFast(1, 0), true);
    assert.equal(Soldier.sendFast(1, 1), true, 'a subclass is one');
    assert.equal(Soldier.send({ go: 1 }, 1), true);
    assert.throws(() => Soldier.sendFast(1, 2), /Soldier\.sendFast\(…, 2\): entity 2 is a Crate, not a Soldier/);
    assert.throws(() => Sniper.send({}, 0), /Sniper\.send\(…, 0\): entity 0 is a Soldier, not a Sniper/);
    assert.equal(GameObject.sendFast(1, 2), true, 'GameObject takes any entity');
    assert.equal(GameObject.send('any', 2), true);

    assert.throws(() => Soldier.send({ go: 1 }), (e) => e instanceof TypeError && /needs the entity's index/.test(e.message));
    assert.throws(() => Soldier.sendFast(1, Object.create(Soldier.prototype)), /pass its \.index/);
    assert.throws(() => Soldier.sendFast(1, -1), TypeError);
    assert.throws(() => Soldier.sendFast(1, 1.5), TypeError);

    Transform.active[0] = 0;
    assert.equal(Soldier.send({ go: 1 }, 0), false, 'send: not a live entity');
    assert.equal(Messages.queue.filter((e) => e.target === 0).length, 0);

    setDevChecks(false);
    assert.equal(Soldier.sendFast(1, 2), true, 'outside debug mode the class is not checked');
  } finally {
    setDevChecks(false);
    Messages.unbind();
    GameObject.classByType = savedTypes;
    Transform.active.fill(0);
    Transform.entityType.fill(0);
  }
});

test('Scene.send from a worker posts to the page, whose scene runs onMessage and reports a throw with its class', async () => {
  await loadWorker('miscWorker.js', 'miscWorker'); // a worker-like self that records what it posts
  class Arena extends Scene {}
  class Menu extends Scene {}
  bindWorkerSceneClass(Arena);
  setDevChecks(true);
  const before = postedMessages().length;
  try {
    assert.equal(Arena.send({ wave: 3 }), true);
    assert.equal(Scene.send('any scene'), true);
    assert.throws(() => Menu.send({}), /Menu\.send\(data\): the running scene is a Arena, not a Menu/);
  } finally {
    setDevChecks(false);
    bindWorkerSceneClass(null);
  }
  const posted = postedMessages().slice(before);
  assert.deepEqual(posted, [
    { msg: SCENE_SEND_MSG, data: { wave: 3 } },
    { msg: SCENE_SEND_MSG, data: 'any scene' },
  ]);

  const heard = [];
  const scene = Object.create(Arena.prototype);
  scene.onMessage = (data) => {
    if (data === 'any scene') throw new Error('hud broke');
    heard.push(data);
  };
  const errors = [];
  const original = console.error;
  console.error = (m) => errors.push(String(m));
  try {
    for (const data of posted) scene.handleMessageFromWorker({ data, currentTarget: { name: 'logic0' } });
  } finally {
    console.error = original;
  }
  assert.deepEqual(heard, [{ wave: 3 }]);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /Arena\.onMessage threw/);
});

test('Scene.send on the page gives the running scene its own copy, in a microtask', async () => {
  class Arena extends Scene {}
  const heard = [];
  const scene = Object.create(Arena.prototype);
  scene.onMessage = (data) => heard.push(data);
  const previous = globalThis.window;
  globalThis.window = { scene };
  try {
    const data = { score: 40 };
    assert.equal(Arena.send(data), true);
    data.score = 0;
    assert.deepEqual(heard, [], 'not at once');
    await Promise.resolve();
    assert.deepEqual(heard, [{ score: 40 }]);
    assert.notEqual(heard[0], data);
    // A scene that is gone by then hears nothing.
    Arena.send({ late: true });
    globalThis.window.scene = Object.create(Arena.prototype);
    globalThis.window.scene.onMessage = () => heard.push('the next scene');
    await Promise.resolve();
    assert.equal(heard.length, 1);
    globalThis.window.scene = null;
    assert.equal(Arena.send({}), false, 'no scene runs');
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
});
