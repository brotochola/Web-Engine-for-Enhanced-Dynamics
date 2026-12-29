// tickOnAllScreens() and its form for a crowd, static tickAllOnAllScreens: after every tick, each frame, on every page of a scene
// played over the network, a client's too, where the host thinks for the class. Through the real logic worker's update().
import test from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker, quietly } from '../bench/workerHarness.mjs';
import { buildPoolScene } from '../helpers/poolScene.mjs';
import { GameObject } from '../../src/core/gameObject.js';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { DirectionalSprite } from '../../src/components/directionalSprite.js';
import { bindNetworkTicks } from '../../src/core/network/netSync.js';
import { shapeChange } from '../../src/core/debug/hotSwap.js';
import { fillLogicOwners } from '../../src/util/logicOwner.js';
import { resetEngineModules } from '../../src/util/engineModuleReset.js';

const PER_TYPE = 4;
let heard = [];

async function setup(classes, { workers = 1, me = 0 } = {}) {
  const n = classes.length * PER_TYPE;
  const scene = buildPoolScene({ entities: n });
  DirectionalSprite.initializeArrays(new SharedArrayBuffer(DirectionalSprite.getBufferSize(n)), n);
  for (const name of ['x', 'y', 'rotation']) Transform[name] = new Float32Array(n);
  for (const name of ['ax', 'ay', 'angularAccel']) RigidBody[name] = new Float32Array(n);
  GameObject.nextTick = new Uint8Array(n).fill(1);
  const lw = await loadWorker('logicWorker.js', 'logicWorker');
  Object.assign(lw, {
    config: scene.config, globalEntityCount: n, gameObjects: new Array(n).fill(null), previousScreenVisibility: new Uint8Array(n),
    totalLogicWorkers: workers, workerIndex: me, nonDecimatedTypes: [], decimatedTypes: [], tickAllTypes: [], allScreensTypes: [],
    tickAllBucketTypes: [], directionalTypes: [], screenTypes: [], _drainSpawnCommandRing() {},
  });
  // Each slot's worker, and that they all live.
  GameObject._logicOwner = new Uint8Array(n);
  classes.forEach((_, t) => fillLogicOwners(GameObject._logicOwner, t * PER_TYPE, PER_TYPE, workers));
  GameObject._liveOwner = workers > 1 ? GameObject._logicOwner.map((w) => w + 1) : null;
  lw.registeredClasses = classes.map((C, t) => {
    globalThis.self[C.name] = C;
    return { name: C.name, poolSize: PER_TYPE, startIndex: t * PER_TYPE, endIndex: (t + 1) * PER_TYPE - 1, entityType: t };
  });
  await quietly(() => lw.createGameObjectInstances());
  Transform.active.fill(1);
  heard = [];
  let frame = 0;
  lw.run = () => {
    lw.frameNumber = ++frame;
    lw.accumulatedTime = frame * 16;
    lw.update(16, 0.96, false);
    const what = heard;
    heard = [];
    return what;
  };
  return lw;
}

test.afterEach(() => {
  Transform.active?.fill(0);
  resetEngineModules([], [], null);
  GameObject.nextTick = GameObject._logicOwner = GameObject._liveOwner = null;
});

class Lamp extends GameObject {
  tick() {
    heard.push(`tick ${this.index}`);
  }
  tickOnAllScreens(...args) {
    heard.push(`see ${this.index}`);
    this.args = args;
  }
}
/** Nothing to decide: only seen. */
class Smoke extends GameObject {
  static tickInterval = 0;
  tickOnAllScreens() {
    heard.push(`see ${this.index}`);
  }
}
class Crowd extends GameObject {
  static tickAll(list, count) {
    heard.push(`tickAll ${Array.from(list.subarray(0, count))}`);
  }
  static tickAllOnAllScreens(list, count, dtRatio) {
    heard.push(`seeAll ${Array.from(list.subarray(0, count))} ${dtRatio} ${this.name}`);
  }
}

test('after every tick, with its arguments, for a class with a tick, with a tickAll, and with neither', { concurrency: false }, async () => {
  const lw = await setup([Lamp, Smoke, Crowd]);
  const frame = ['tick 0', 'tick 1', 'tick 2', 'tick 3', 'tickAll 8,9,10,11', 'see 0', 'see 1', 'see 2', 'see 3', 'see 4', 'see 5', 'see 6', 'see 7', 'seeAll 8,9,10,11 0.96 Crowd'];
  assert.deepEqual(lw.run(), frame);
  assert.deepEqual(lw.run(), frame, 'every frame');
  assert.deepEqual(lw.gameObjects[2].args, [0.96, 16, 32, 2]);
  assert.ok(Crowd.instances.every((o) => o === null), 'and the crowd makes no instance');
  Transform.active[1] = Transform.active[9] = 0; // gone since the frame's list was made, or before it: the same
  assert.deepEqual(lw.run(), frame.filter((s) => !s.endsWith(' 1')).map((s) => s.replace('8,9,10', '8,10')));
});

test('of a type that ticks every few frames it is every frame', { concurrency: false }, async () => {
  class Slow extends Lamp {
    static tickInterval = 4;
  }
  const lw = await setup([Slow]);
  let [ticks, seen] = [0, 0];
  for (let k = 0; k < 8; k++) {
    for (const what of lw.run()) {
      if (what.startsWith('tick')) ticks++;
      else seen++;
    }
  }
  assert.deepEqual([ticks, seen], [2 * PER_TYPE, 8 * PER_TYPE]);
});

test("what a tick asked of physics stands, and one that despawns another is not run for it", { concurrency: false }, async () => {
  class Car extends GameObject {
    static components = [RigidBody];
    tick() {
      RigidBody.ax[this.index] = 5;
    }
    tickOnAllScreens() {
      heard.push([this.index, RigidBody.ax[this.index]]);
      if (this.index === 1) Transform.active[2] = 0;
    }
  }
  const lw = await setup([Car]);
  assert.deepEqual(lw.run(), [[0, 5], [1, 5], [3, 5]]);
});

test('one that throws is said, with its entity, and the rest go on', { concurrency: false }, async (t) => {
  class Bad extends GameObject {
    tickOnAllScreens() {
      heard.push(this.index);
      if (this.index === 1) throw new Error('no');
    }
  }
  class BadAll extends GameObject {
    static tickAllOnAllScreens() {
      throw new Error('none');
    }
  }
  const lw = await setup([Bad, BadAll, Smoke]);
  const said = t.mock.method(console, 'error', () => {});
  assert.deepEqual(lw.run(), [0, 1, 2, 3, 'see 8', 'see 9', 'see 10', 'see 11']);
  const texts = said.mock.calls.map((c) => c.arguments.map(String).join(' ')).join('\n');
  assert.match(texts, /Bad #1 .*tickOnAllScreens/);
});

test('each logic worker has its part of them', { concurrency: false }, async () => {
  const seen = [];
  for (const me of [0, 1]) {
    const lw = await setup([Smoke, Crowd], { workers: 2, me });
    seen.push(lw.run().filter((s) => s.startsWith('see')));
  }
  assert.deepEqual(seen, [['see 0', 'see 1', 'seeAll 4,5 0.96 Crowd'], ['see 2', 'see 3', 'seeAll 6,7 0.96 Crowd']]);
});

test("a slot that went to another logic worker in the frame is that one's", { concurrency: false }, async () => {
  class Flare extends GameObject {
    tickOnAllScreens() {
      heard.push(this.index);
      if (this.index === 0) GameObject._liveOwner[1] = 2; // it died, and the slot was given to a spawn pinned to the other
    }
  }
  const lw = await setup([Flare], { workers: 2 });
  assert.deepEqual(lw.run(), [0]);
});

test('on a client the host thinks for a synced class, and it is seen there all the same', { concurrency: false }, async () => {
  class Tank extends Lamp {
    static networkSync = true;
  }
  class Army extends Crowd {
    static networkSync = true;
  }
  bindNetworkTicks([Tank, Army, Lamp], {});
  const lw = await setup([Tank, Army, Lamp]);
  assert.deepEqual(lw.run(), ['tick 8', 'tick 9', 'tick 10', 'tick 11', 'see 0', 'see 1', 'see 2', 'see 3', 'seeAll 4,5,6,7 0.96 Army', 'see 8', 'see 9', 'see 10', 'see 11']);
});

test('a hot swap that adds one or takes it out needs a reload; one that changes it does not', () => {
  const plain = class Lamp2 extends GameObject {};
  const each = class Lamp2 extends GameObject {
    tickOnAllScreens() {}
  };
  const all = class Lamp2 extends GameObject {
    static tickAllOnAllScreens() {}
  };
  assert.match(shapeChange(plain, each), /tickOnAllScreens\(\) was added/);
  assert.match(shapeChange(all, plain), /tickAllOnAllScreens was added or removed/);
  assert.equal(shapeChange(each, class Lamp2 extends GameObject {
    tickOnAllScreens() {
      return 1;
    }
  }), null);
});
