import test from 'node:test';
import assert from 'node:assert/strict';

import { coreComponentData, initWorker, loadWorker, postedMessages, quietly } from '../bench/workerHarness.mjs';
import { CustomWorker } from '../../src/core/customWorker.js';
import { CustomWorkerRoutes, customWorkerRoutes } from '../../src/core/customWorkerRoutes.js';
import { CUSTOM_STATS } from '../../src/util/workersUtils.js';
import { GameObject } from '../../src/core/gameObject.js';
import { SharedResource } from '../../src/core/sharedResource.js';
import { Scene } from '../../src/core/scene.js';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Messages, MESSAGE_STAMP_PENDING, SEND_ENVELOPE } from '../../src/core/messages.js';
import { SCENE_SEND_MSG } from '../../src/core/sceneCore.js';
import { Mouse } from '../../src/core/mouse.js';
import { Time } from '../../src/core/timeScale.js';
import { createWeedPosePayload } from '../../src/box2d/box2dHotFields.js';
import { STATE_CHANNEL_COUNT } from '../../src/box2d/box2dConstants.js';
import { bindCommandRing, createCommandRingSab, drainCommandRing } from '../../src/box2d/box2dCommandRing.js';
import { resetEntity } from '../../src/util/atomicFreeList.js';
import { EntityIdArray, entityIdBytes } from '../../src/util/entityIdWidth.js';
import { drainMessages } from '../../src/util/messageRing.js';
import { portsDeliver } from '../helpers/portsDeliver.mjs';

// DX-CUSTOMWORKER: the host (workers/customWorkerHost.js) runs one copy of a game's CustomWorker class. It is booted
// and initialized like every engine worker, finds the class by name, awaits its create() (after box2dReady when there
// is physics), and hands each send() to onMessage(data): at once once started, in order after a pause or the start.
// Its frames run at the declaration's pace; a class without update() gets none. The routes: customWorkerRoutes.test.js.

const N = 8;

class Dot extends GameObject {
  onMessage() {}
}

/** The scene module's Dot as the page's init describes it (sceneWorkerBootstrap.js buildRegisteredClassesInfo). */
const registeredClasses = [
  { name: 'Dot', poolSize: N, startIndex: 0, endIndex: N, entityType: 0, isStatic: false, tickInterval: 1, ticks: false, components: ['Transform'] },
];

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let shared = null;
/** A host of its own for each test (loadWorker hands out one instance). */
async function freshHost() {
  if (shared === null) shared = await loadWorker('customWorkerHost.js', 'customWorkerHost');
  return quietly(() => new shared.constructor(globalThis.self));
}

/** Box2D's box2dReady as the physics worker posts it: its pose channels and its command ring. */
function box2dReadyMessage() {
  return {
    msg: 'box2dReady',
    sab: new SharedArrayBuffer(N * STATE_CHANNEL_COUNT * 4),
    channelOffsets: Array.from({ length: STATE_CHANNEL_COUNT }, (_, k) => k * N),
    bodyCapacity: N,
    sleepingByteOffset: -1,
    commandSab: createCommandRingSab(64),
  };
}

/**
 * A copy of `GameClass` booted and initialized as sceneWorkerBootstrap.js does it, with a sender that plays the page
 * (its routes to the copy, counting as the page's do), logic0's end of the copy's ports, and the scene's message buffers.
 */
async function startHost(GameClass, { fixedFps = 0, noLimitFPS = false, physics = false, extra = {}, buffers = {}, readyDuringInit = null } = {}) {
  const name = GameClass.name;
  const host = await freshHost();
  globalThis.self[name] = GameClass;
  globalThis.self.Dot = Dot;

  const counters = new SharedArrayBuffer(4);
  const table = { counters, scene: 'DotScene', rows: [{ name, count: 1, base: 0, fixedFps, noLimitFPS }] };
  const fromPage = new MessageChannel();
  const page = new CustomWorkerRoutes();
  page.bind(table, { [name]: [fromPage.port1] }, () => GameClass);

  // logic0's ends: the worker port (spawns by message) and the send port (an entity's send from the copy).
  const workerPort = new MessageChannel();
  const toLogic0 = [];
  workerPort.port2.onmessage = (e) => toLogic0.push(e.data);
  const messagePorts = Messages.createPorts(1, 1);
  const sentToEntities = [];
  messagePorts.logic[0].customs[0].onmessage = (e) => sentToEntities.push(e.data);
  const messageBuffers = Messages.createBuffers(1, 256, N);

  const freeList = new SharedArrayBuffer(N * entityIdBytes());
  const freeListTop = new SharedArrayBuffer(entityIdBytes() === 4 ? 16 : 8);
  resetEntity(new Int32Array(freeListTop), new (EntityIdArray())(freeList), N, 1);
  const customStats = new SharedArrayBuffer(CUSTOM_STATS.BUFFER_SIZE_PER_WORKER);
  const before = postedMessages().length;

  const init = initWorker(host, {
    config: { logic: { numberOfLogicWorkers: 1 }, physics: { enabled: physics } },
    globalEntityCount: N,
    buffers: {
      componentData: coreComponentData(N),
      customStats,
      entityFreeLists: { Dot: freeList },
      entityFreeListTops: { Dot: freeListTop },
      messageInboxes: messageBuffers.inboxes,
      messageSpawnGen: messageBuffers.spawnGen,
      ...buffers,
    },
    extra: {
      workerName: `${name}0`,
      registeredClasses,
      totalLogicWorkers: 1,
      messageListeners: true,
      workerPorts: { logic0: workerPort.port1 },
      messagePorts: messagePorts.custom[0],
      customWorkers: table,
      customWorkerPorts: { [name]: [null] },
      customWorkerHeard: [fromPage.port2],
      customWorker: { name, copy: 0, count: 1, statsIndex: 0 },
      ...(physics ? {} : { weedPose: createWeedPosePayload(N) }),
      ...extra,
    },
  });
  // Box2D's box2dReady can reach a copy while its init still waits (the page forwards it as physics posts it).
  if (readyDuringInit !== null) await quietly(() => host.handleMessage({ data: readyDuringInit }));
  await init;

  const view = new Int32Array(counters);
  return {
    host,
    game: host.game,
    /** What this copy posted to the page since its init began. */
    posted: () => postedMessages().slice(before),
    ready: () => postedMessages().slice(before).filter((m) => m.msg === 'workerReady').length,
    send: (data) => page.send(GameClass, data),
    unfinished: () => Atomics.load(view, 0),
    stats: new Float32Array(customStats),
    toLogic0,
    sentToEntities,
    message: (msg, more = {}) => quietly(() => host.handleMessage({ data: { msg, ...more } })),
    close() {
      host.pause();
      page.unbind();
      customWorkerRoutes.unbind();
      for (const port of [fromPage.port2, workerPort.port1, workerPort.port2, host.loopback.port2]) port.close();
      for (const port of [...messagePorts.page, ...messagePorts.custom[0], messagePorts.logic[0].page, ...messagePorts.logic[0].customs]) {
        port.close();
      }
      Messages.unbind();
    },
  };
}

class EchoWorker extends CustomWorker {
  constructor() {
    super();
    this.got = [];
    this.createdAs = '';
  }
  async create() {
    await delay(5);
    this.createdAs = `${this.workerIndex} of ${this.workerCount}`;
  }
  onMessage(data) {
    this.got.push(data);
  }
}

test('init: the class is found by name and made; with physics its create() runs after box2dReady, then the copy is ready', async () => {
  const h = await startHost(EchoWorker, { physics: true });
  try {
    assert.ok(h.game instanceof EchoWorker);
    assert.equal(h.host.created, false);
    assert.equal(h.ready(), 0, 'not ready before Box2D is');
    assert.equal(EchoWorker.workerCount, 1, 'the class knows its copies');
    await h.message('box2dReady', box2dReadyMessage());
    await portsDeliver(() => h.ready() >= 1);
    assert.equal(h.game.createdAs, '0 of 1', 'create() ran, awaited, with workerIndex and workerCount set');
    assert.equal(h.host.created, true);
    assert.equal(h.ready(), 1);
  } finally {
    h.close();
  }
});

test(`a box2dReady that comes during the init: create() runs once at its end, on Box2D's pose`, async () => {
  const ready = box2dReadyMessage();
  const h = await startHost(EchoWorker, { physics: true, readyDuringInit: ready });
  try {
    await portsDeliver(() => h.ready() >= 1);
    assert.equal(h.host.created, true);
    assert.equal(h.game.createdAs, '0 of 1');
    assert.equal(h.ready(), 1, 'ready once');
    assert.equal(Transform.x.buffer, ready.sab, `the init's component views do not hide the pose Box2D bound`);
  } finally {
    h.close();
  }
});

test('messages before the start wait and arrive in order on it; then each arrives at once; the counter drops as each returns', async () => {
  const h = await startHost(EchoWorker);
  try {
    assert.equal(h.ready(), 1, 'no physics: create() ran in init');
    assert.equal(h.game.createdAs, '0 of 1');
    h.send('a');
    h.send({ cell: 3 });
    await portsDeliver(() => h.host.inbox.length >= 2);
    assert.deepEqual(h.game.got, [], 'not started');
    assert.equal(h.unfinished(), 2, 'unfinished until onMessage returns');
    await h.message('start');
    assert.deepEqual(h.game.got, ['a', { cell: 3 }]);
    assert.equal(h.unfinished(), 0);
    h.send('b');
    EchoWorker.send('to itself'); // this realm's routes are the copy's own: the loopback
    await portsDeliver(() => h.game.got.length >= 4);
    assert.deepEqual(h.game.got.slice(2).sort(), ['b', 'to itself']);
    assert.equal(h.unfinished(), 0);
    assert.equal(h.host.frameNumber, 0, 'a class without update() runs no frames');
    assert.equal(h.stats[CUSTOM_STATS.MESSAGES], 4, 'each message published as the copy\'s step');
    assert.equal(h.stats[CUSTOM_STATS.UNFINISHED], 0);
    assert.ok(h.stats[CUSTOM_STATS.STEP_MS] >= 0);
  } finally {
    h.close();
  }
});

test('a pause holds the messages; resume delivers them, and so does a lockstep step, which leaves the copy paused', async () => {
  const h = await startHost(EchoWorker);
  try {
    await h.message('start');
    await h.message('pause');
    h.send('held');
    await portsDeliver(() => h.host.inbox.length >= 1);
    assert.deepEqual(h.game.got, []);
    await h.message('resume');
    assert.deepEqual(h.game.got, ['held']);
    await h.message('pause');
    h.send('stepped');
    await portsDeliver(() => h.host.inbox.length >= 1);
    await h.message('step', { id: 7, deltaTime: 16 });
    assert.deepEqual(h.game.got, ['held', 'stepped']);
    assert.equal(h.host.isPaused, true);
    assert.ok(h.posted().some((m) => m.msg === 'stepDone' && m.id === 7));
    assert.equal(h.unfinished(), 0);
  } finally {
    h.close();
  }
});

test('in a game that opens paused, what create() sent waits for resume(), and no update() runs before it', async () => {
  class OpenPausedWorker extends EchoWorker {
    update() {
      this.got.push('update');
    }
  }
  const h = await startHost(OpenPausedWorker, { noLimitFPS: true });
  try {
    h.send('from create()');
    await portsDeliver(() => h.host.inbox.length >= 1);
    // As Scene.startAllWorkers posts them when create() paused the game.
    await h.message('start', { paused: true });
    await h.message('pause');
    assert.deepEqual(h.game.got, []);
    assert.equal(h.unfinished(), 1);
    await h.message('resume');
    assert.deepEqual(h.game.got.slice(0, 2), ['from create()', 'update']);
    assert.equal(h.unfinished(), 0);
  } finally {
    h.close();
  }
});

test('an onMessage that throws is reported and the counter still drops; a class without onMessage warns once', async () => {
  class FaultyWorker extends CustomWorker {
    onMessage(data) {
      throw new Error(`bad cell ${data}`);
    }
  }
  const h = await startHost(FaultyWorker);
  try {
    await h.message('start');
    const errors = console.error;
    console.error = () => {};
    try {
      h.send(4);
      await portsDeliver(() => h.host.messagesHandled >= 1);
    } finally {
      console.error = errors;
    }
    assert.equal(h.unfinished(), 0);
    const report = h.posted().find((m) => m.msg === 'entityError');
    assert.ok(report, 'reported to the page');
    assert.equal(report.className, 'FaultyWorker');
    assert.equal(report.phase, 'onMessage');
    assert.equal(report.message, 'bad cell 4');
  } finally {
    h.close();
  }

  class SilentWorker extends CustomWorker {}
  const s = await startHost(SilentWorker);
  try {
    await s.message('start');
    const warn = console.warn;
    const lines = [];
    console.warn = (m) => lines.push(String(m));
    try {
      s.send(1);
      s.send(2);
      await portsDeliver(() => s.host.messagesHandled >= 2);
    } finally {
      console.warn = warn;
    }
    assert.equal(lines.length, 1);
    assert.match(lines[0], /SilentWorker got a message and defines no onMessage\(data\)/);
    assert.equal(s.unfinished(), 0);
  } finally {
    s.close();
  }
});

class TickWorker extends CustomWorker {
  constructor() {
    super();
    this.steps = [];
  }
  update(dtRatio, deltaTime) {
    this.steps.push(deltaTime);
  }
}

test('fixedFps paces update(): each step is 1000 / fixedFps ms, the next one a period later; 0.5 waits two seconds', async () => {
  const h = await startHost(TickWorker, { fixedFps: 50 });
  try {
    assert.equal(h.host.fixedFps, 50, 'the declaration\'s pace, not a config section\'s');
    assert.equal(h.host.usesCustomScheduler, false);
    await h.message('start');
    await delay(200);
    await h.message('pause');
    const steps = h.game.steps.length;
    // 200 ms at 50 a second: about 10, fewer on a busy machine, never many more.
    assert.ok(steps >= 3 && steps <= 13, `${steps} steps in 200 ms`);
    assert.ok(h.game.steps.every((dt) => dt === Time.scaleSimMs(20)), 'the declared step, not the wall clock');
    assert.equal(h.host.timeoutId, null, 'a pause leaves no frame pending');
    assert.ok(h.stats[CUSTOM_STATS.FPS] > 0, 'the frames publish the copy\'s meters');
  } finally {
    h.close();
  }

  class SlowTickWorker extends TickWorker {}
  const slow = await startHost(SlowTickWorker, { fixedFps: 0.5 });
  try {
    await slow.message('start');
    assert.equal(slow.game.steps.length, 1, 'the first step at the start');
    assert.equal(slow.game.steps[0], Time.scaleSimMs(2000));
    assert.notEqual(slow.host.timeoutId, null);
    const wait = slow.host._fixedNextAt - performance.now();
    assert.ok(wait > 1900 && wait <= 2000, `the next one in ${wait} ms`);
  } finally {
    slow.close();
  }
});

class ClickWorker extends CustomWorker {
  constructor() {
    super();
    this.frames = [];
  }
  update() {
    this.frames.push([Mouse.isButton0Down, Mouse.isButton0Pressed, Mouse.isButton0Released, Mouse.x - Mouse.prevX]);
  }
}

test('update() reads the mouse as a tick does: a press and a release on their frame, the movement since the last one', async () => {
  const mouseData = new SharedArrayBuffer(Mouse.BUFFER_SIZE);
  const h = await startHost(ClickWorker, { fixedFps: 50, buffers: { mouseData } });
  try {
    const page = new Float32Array(mouseData); // the page's pointer events write slot 0: down, x, y, press, release
    const slot = Mouse.HEADER;
    page[slot + 1] = 10;
    await h.message('step', { deltaTime: 20 });
    page[slot] = 1;
    page[slot + 3]++;
    page[slot + 1] = 25;
    await h.message('step', { deltaTime: 20 });
    await h.message('step', { deltaTime: 20 });
    page[slot] = 0;
    page[slot + 4]++;
    await h.message('step', { deltaTime: 20 });
    assert.deepEqual(h.game.frames.slice(1), [
      [true, true, false, 15],
      [true, false, false, 0],
      [false, false, true, 0],
    ]);
  } finally {
    h.close();
    Mouse._data = null;
  }
});

test('the way back: an entity\'s send and sendFast, the scene\'s send; GameObject.get(i) makes the entity\'s instance here', async () => {
  class ReplyWorker extends CustomWorker {
    onMessage(data) {
      Transform.active[data.dot] = 1;
      this.seen = GameObject.get(data.dot);
      Dot.send({ copy: this.workerIndex }, data.dot);
      Dot.sendFast(this.workerIndex + 10, data.dot);
      Scene.send({ answered: data.dot });
    }
  }
  const h = await startHost(ReplyWorker);
  try {
    Transform.entityType.fill(0); // every slot's type, as the logic workers write it at their boot
    await h.message('start');
    h.send({ dot: 5 });
    await portsDeliver(() => h.host.messagesHandled >= 1 && h.sentToEntities.length >= 1);
    assert.ok(h.game.seen instanceof Dot, 'made on first use');
    assert.equal(h.game.seen.index, 5);
    assert.equal(GameObject.get(5), h.game.seen, 'once');
    assert.deepEqual(h.sentToEntities, [{ msg: SEND_ENVELOPE, target: 5, gen: 0, data: { copy: 0 } }], 'to logic0\'s port');
    const fast = [];
    drainMessages(Messages.inboxI32[0], Messages.inboxF64[0], Messages.views, (target, gen, kind, numbers) =>
      fast.push([target, Array.from(numbers)]),
    );
    assert.deepEqual(fast, [[5, [10]]], 'through logic0\'s inbox ring');
    assert.ok(h.posted().some((m) => m.msg === SCENE_SEND_MSG && m.data.answered === 5), 'to the page');
  } finally {
    h.close();
  }
});

test('a SharedResource the custom worker writes is the memory every worker reads', async () => {
  class HeatGrid extends SharedResource {}
  const schema = { heat: { type: Float32Array, length: 4 }, warmest: Int32Array };
  const sab = new SharedArrayBuffer(SharedResource.getBufferSize(schema));
  class HeatWorker extends CustomWorker {
    update() {
      for (let c = 0; c < 4; c++) HeatGrid.heat[c] = c * 0.25;
      HeatGrid.warmest[0] = 3;
    }
  }
  globalThis.self.HeatGrid = HeatGrid;
  const h = await startHost(HeatWorker, {
    extra: { sharedResources: [{ name: 'HeatGrid', sab, schema: SharedResource.serializeSchema(schema), scriptUrl: null }] },
  });
  try {
    await h.message('step', { id: 1, deltaTime: 100 });
    // A logic worker binds the same buffer by the same schema: what it reads is what the copy wrote.
    class LogicSideHeatGrid extends SharedResource {}
    LogicSideHeatGrid.initialize(sab, SharedResource.serializeSchema(schema));
    assert.deepEqual(Array.from(LogicSideHeatGrid.heat), [0, 0.25, 0.5, 0.75]);
    assert.equal(LogicSideHeatGrid.warmest[0], 3);
  } finally {
    h.close();
  }
});

test('a spawn from a custom worker takes the index here and has logic0 set it up; a RigidBody command reaches Box2D\'s ring', async () => {
  class SpawnerWorker extends CustomWorker {
    onMessage(data) {
      if (data === 'spawn') {
        this.spawned = Dot.spawn({ x: 40, y: 50, tint: 0xff0000 });
        // N-507: sent at once, before logic0 sets it up: taken, to wait for the entity there.
        this.sent = Dot.send({ hello: 1 }, this.spawned.index);
      } else {
        RigidBody.applyImpulse(data.dot, 5, -6);
      }
    }
  }
  const h = await startHost(SpawnerWorker, { physics: true });
  const ready = box2dReadyMessage();
  try {
    await h.message('box2dReady', ready);
    await portsDeliver(() => h.ready() >= 1);
    Transform.entityType.fill(0);
    await h.message('start');
    h.send('spawn');
    await portsDeliver(() => h.game.spawned !== undefined && h.toLogic0.length >= 1 && h.sentToEntities.length >= 1);
    const spawned = h.game.spawned;
    assert.ok(spawned instanceof Dot);
    assert.equal(Transform.x[spawned.index], 40);
    assert.equal(Transform.y[spawned.index], 50);
    assert.deepEqual(h.toLogic0, [{ msg: 'spawn', className: 'Dot', spawnConfig: { x: 40, y: 50, tint: 0xff0000 }, entityIndex: spawned.index }]);
    assert.equal(Messages.isReserved(spawned.index), true, 'reserved until logic0 sets it up');
    assert.equal(h.game.sent, true);
    assert.deepEqual(
      h.sentToEntities.map((e) => [e.target, e.gen >= MESSAGE_STAMP_PENDING, e.data]),
      [[spawned.index, true, { hello: 1 }]],
      'stamped as sent to a reserved target'
    );

    h.send({ dot: 2 });
    await portsDeliver(() => h.host.messagesHandled >= 2);
    const calls = [];
    drainCommandRing(new Int32Array(ready.commandSab), new Float32Array(ready.commandSab), {
      applyImpulse: (e, ix, iy) => calls.push([e, ix, iy]),
    });
    assert.deepEqual(calls, [[2, 5, -6]]);
  } finally {
    bindCommandRing(null);
    h.close();
  }
});

test('a class not found in the worker fails the init, naming the declaration and the import', async () => {
  class Missing extends CustomWorker {}
  const name = 'NotImportedWorker';
  Object.defineProperty(Missing, 'name', { value: name });
  await assert.rejects(
    (async () => {
      const host = await freshHost();
      await initWorker(host, {
        config: { logic: { numberOfLogicWorkers: 1 } },
        globalEntityCount: N,
        buffers: { componentData: coreComponentData(N) },
        extra: {
          customWorkers: { counters: new SharedArrayBuffer(4), scene: 'DotScene', rows: [{ name, count: 1, base: 0, fixedFps: 0, noLimitFPS: false }] },
          customWorker: { name, copy: 0, count: 1, statsIndex: 0 },
          weedPose: createWeedPosePayload(N),
        },
      });
    })(),
    /custom worker NotImportedWorker was not found in its worker\. List it in the scene's static customWorkers and import it/,
  );
  customWorkerRoutes.unbind();
});

test('the envelope is the routes\' own: anything else on a copy\'s port is not a message for the game', async () => {
  const h = await startHost(EchoWorker);
  try {
    await h.message('start');
    h.host._arrived({ msg: 'other', data: 1 });
    h.host._arrived(null);
    h.host._arrived({ msg: SEND_ENVELOPE, target: 0, gen: 0, data: 'an entity\'s' });
    assert.deepEqual(h.game.got, []);
    h.send('mine');
    await portsDeliver(() => h.game.got.length >= 1);
    assert.deepEqual(h.game.got, ['mine']);
    assert.equal(h.unfinished(), 0);
  } finally {
    h.close();
  }
});
