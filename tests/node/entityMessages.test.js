import test from 'node:test';
import assert from 'node:assert/strict';

import { drainMessages } from '../../src/util/messageRing.js';
import { Messages } from '../../src/core/messages.js';
import { loadWorker, postedMessages } from '../bench/workerHarness.mjs';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';

// DX 4.1. Entities had no way to talk to each other except shared component
// fields. sendTo(other, name, a, b, c, d) → other.onMessage(name, from, …) on
// the worker that owns `other`, next frame, before its tick.

// The ring itself: messageRing.test.js.

test('Messages: names map to ids, an unknown name says how to fix it, routing is target % workers', () => {
  const buffers = Messages.createBuffers(2, 64, 8);
  Messages.bind(buffers, ['hit', 'heal']);
  try {
    assert.equal(Messages.send(5, 'heal', 1, 10), true);
    assert.throws(() => Messages.send(5, 'boom', 1), /'boom' is not declared.*static messages = \['hit', 'heal', 'boom'\]/);
    const got = [];
    drainMessages(Messages.inboxI32[1], Messages.inboxF64[1], Messages.views, (t, gen, kind, nums) => got.push([t, gen, ...nums]));
    assert.deepEqual(got, [[5, 0, 1, 1, 10, 0, 0, 0]], 'entity 5 belongs to logic1: name id 1, from 1, then the numbers');
    Messages.bumpGeneration(5);
    Messages.send(5, 'hit', 0);
    drainMessages(Messages.inboxI32[1], Messages.inboxF64[1], Messages.views, (t, gen) => assert.equal(gen, 1));
  } finally {
    Messages.unbind();
  }
});

test('Messages: without a listener in the scene, sending warns once and returns false', () => {
  Messages.unbind();
  const original = console.warn;
  const lines = [];
  console.warn = (m) => lines.push(m);
  try {
    assert.equal(Messages.send(1, 'hit', 0), false);
    assert.equal(Messages.send(1, 'hit', 0), false);
  } finally {
    console.warn = original;
  }
  assert.equal(lines.length, 1);
  assert.match(lines[0], /no entity type in this scene defines onMessage/);
});

test('the logic worker delivers before tick, drops a recycled target, reports a throw', async () => {
  const N = 4;
  Transform.initializeArrays(new SharedArrayBuffer(Transform.getBufferSize(N)), N);
  RigidBody.initializeArrays(new SharedArrayBuffer(RigidBody.getBufferSize(N)), N);
  const w = await loadWorker('logicWorker.js', 'logicWorker');
  const log = [];
  class Box {
    constructor(index) {
      this.index = index;
    }
    onMessage(name, from, a) {
      if (name === 'boom') throw new Error('box broke');
      log.push(`${this.index}:${name}:${from}:${a}`);
    }
    tick() {
      log.push(`${this.index}:tick`);
    }
  }
  w.gameObjects = [new Box(0), new Box(1), new Box(2)];
  for (let i = 0; i < 3; i++) Transform.active[i] = 1;
  w.messageListenerByType = Uint8Array.of(1);
  w.nonDecimatedTypes = [{ activeList: Uint16Array.of(3, 0, 1, 2), needsScreenCallbacks: false, entityType: 0 }];
  w.decimatedTypes = [];
  w.tickAllTypes = [];
  w.totalLogicWorkers = 1;
  w.workerIndex = 0;
  w._latchDisplayPose = () => {};
  w._drainSpawnCommandRing = () => {};
  w.processListUpdates = () => {};
  w.sendListUpdatesToLogic0 = () => {};
  Messages.bind(Messages.createBuffers(1, 64, N), ['hit', 'boom']);
  try {
    Messages.send(1, 'hit', 0, 7);
    Messages.send(2, 'hit', 0, 8);
    Messages.bumpGeneration(2); // entity 2 despawned and came back: its message is stale
    Messages.send(0, 'boom', 1);
    const before = postedMessages().length;
    const original = console.error;
    console.error = () => {};
    try {
      w.update(16.67, 1, false);
    } finally {
      console.error = original;
    }
    assert.deepEqual(log, ['1:hit:0:7', '0:tick', '1:tick', '2:tick']);
    const errs = postedMessages().slice(before).filter((m) => m.msg === 'entityError');
    assert.equal(errs.length, 1);
    assert.equal(errs[0].phase, 'onMessage');
    assert.equal(errs[0].entityIndex, 0);
  } finally {
    Messages.unbind();
  }
});

test('emit reaches scene.on listeners with the sender', async () => {
  const { Scene } = await import('../../src/core/scene.js');
  const { SceneBridge } = await import('../../src/core/sceneBridge.js');
  await loadWorker('particleWorker.js', 'particleWorker'); // a worker-like self
  const before = postedMessages().length;
  SceneBridge.emitToScene('died', { score: 40 }, 3, 'Player');
  const posted = postedMessages().slice(before);
  assert.equal(posted.length, 1);

  const scene = Object.create(Scene.prototype);
  scene._eventListeners = new Map();
  const heard = [];
  const off = scene.on('died', (data, index, className) => heard.push([data.score, index, className]));
  scene.handleMessageFromWorker({ data: posted[0], currentTarget: { name: 'logic0' } });
  off();
  scene.handleMessageFromWorker({ data: posted[0], currentTarget: { name: 'logic0' } });
  assert.deepEqual(heard, [[40, 3, 'Player']]);
});
