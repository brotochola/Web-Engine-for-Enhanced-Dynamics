import test from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker, quietly } from '../bench/workerHarness.mjs';
import { bindLogicOwners } from '../helpers/logicOwners.mjs';
import { buildPoolScene } from '../helpers/poolScene.mjs';
import { GameObject } from '../../src/core/gameObject.js';
import { Transform } from '../../src/components/transform.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { Camera } from '../../src/core/camera.js';
import { Messages } from '../../src/core/messages.js';
import { Tween, tweenBufferBytes } from '../../src/core/tween.js';
import { PARTICLE_EASE } from '../../src/util/configDefaults.js';
import { drainMessages } from '../../src/util/messageRing.js';
import { EntityIdArray } from '../../src/util/entityIdWidth.js';
import { resetFreeList } from '../../src/util/atomicFreeList.js';

// DX-TWEENEND: a tween's end is an entity hook, onTweenEnd(slot) or static onTweenEnd(i, slot), on the entity's logic
// worker before the ticks, once the tween's last cycle has ended (delay, repeat, yoyo). Not after Tween.cancel or a
// despawn, once for an xy + paint pair, never for Tween.toZoom. The worker that ticks a slot may not be the entity's:
// it leaves an engine record on the entity's inbox. Through the real logic worker: createGameObjectInstances reads which
// types listen, Tween.tick finds the end, the shipped message drain dispatches.

const PER_TYPE = 4;
const SLOTS = 16;
let heard = [];

class Fader extends GameObject {
  static components = [SpriteRenderer];
  onTweenEnd(slot) {
    heard.push(['method', this.index, slot, Tween.active[slot]]);
  }
}

class Ghost extends GameObject {
  static components = [SpriteRenderer];
  static onTweenEnd(i, slot) {
    heard.push(['static', this, i, slot, Tween.active[slot]]);
  }
}

/** No onTweenEnd. */
class Rock extends GameObject {
  static components = [SpriteRenderer];
}

class Blinker extends GameObject {
  static components = [SpriteRenderer];
  tick() {
    heard.push(['tick', this.index]);
  }
  onTweenEnd(slot) {
    heard.push(['end', this.index, slot]);
  }
}

/**
 * A logic worker with `classes` registered in PER_TYPE pools from index 0, every entity live with a sprite, `inboxes`
 * logic workers' inboxes (of two, the odd entities' owner is logic1) and a tween pool bound, nothing tweening.
 */
async function setup(classes, inboxes = 2) {
  const n = classes.length * PER_TYPE;
  buildPoolScene({ entities: n });
  Transform.x = new Float32Array(n);
  Transform.y = new Float32Array(n);
  Transform.rotation = new Float32Array(n);
  GameObject.forceProcessOnLogicWorker = null;
  GameObject.entityTypeHasForcedLogicWorker = null;
  const lw = await loadWorker('logicWorker.js', 'logicWorker');
  lw.globalEntityCount = n;
  lw.gameObjects = new Array(n).fill(null);
  lw.previousScreenVisibility = new Uint8Array(n);
  lw.totalLogicWorkers = 1;
  lw.workerIndex = 0;
  lw.nonDecimatedTypes = [];
  lw.decimatedTypes = [];
  lw.tickAllTypes = [];
  lw.tickAllBucketTypes = [];
  lw.directionalTypes = [];
  lw.screenTypes = [];
  lw._drainSpawnCommandRing = () => {};
  lw.processListUpdates = () => {};
  lw.sendListUpdatesToLogic0 = () => {};
  lw.registeredClasses = classes.map((C, t) => {
    globalThis.self[C.name] = C;
    C._activeList = new (EntityIdArray())(1 + PER_TYPE);
    return { name: C.name, poolSize: PER_TYPE, startIndex: t * PER_TYPE, endIndex: (t + 1) * PER_TYPE - 1, entityType: t };
  });
  await quietly(() => lw.createGameObjectInstances());
  for (let i = 0; i < n; i++) {
    Transform.active[i] = 1;
    SpriteRenderer.active[i] = 1;
    SpriteRenderer.alpha[i] = 1;
  }
  Messages.bind(Messages.createBuffers(inboxes, 64, n), false);
  bindLogicOwners(Array.from({ length: n }, (_, i) => i % inboxes));
  Tween.bind(new SharedArrayBuffer(tweenBufferBytes(SLOTS, n)), SLOTS, n);
  heard = [];
  return lw;
}

function teardown() {
  bindLogicOwners(null);
  Messages.unbind();
  Tween.unbind();
  Tween.endHookByType.fill(0);
  Transform.active.fill(0);
}

/** Deliver logic worker `w`'s inbox through the worker's own message callback; how many records it held. */
const drain = (lw, w) => drainMessages(Messages.inboxI32[w], Messages.inboxF64[w], Messages.views, lw._onMessageEvent);

/** Every record still in the inboxes, raw. */
function leftInInboxes() {
  const left = [];
  for (let w = 0; w < Messages.inboxI32.length; w++) {
    drainMessages(Messages.inboxI32[w], Messages.inboxF64[w], Messages.views, (t, gen, kind, nums) => left.push([w, t, gen, kind, ...nums]));
  }
  return left;
}

test('onTweenEnd runs once, on the entity\'s worker, after the last cycle of a repeat and yoyo or a delay; method and static forms', { concurrency: false }, async () => {
  const lw = await setup([Fader, Ghost]);
  try {
    assert.deepEqual(Array.from(Tween.endHookByType.subarray(0, 3)), [1, 1, 0], 'read when the types were registered');
    const fade = Tween.to(1, { alpha: 0 }, 100, PARTICLE_EASE.LERP, { repeat: 1, yoyo: true }); // Fader 1: logic1's
    const ghost = Tween.to(4, { alpha: 0 }, 100, PARTICLE_EASE.LERP, { delay: 50 }); // Ghost 4: logic0's
    assert.deepEqual([fade, ghost], [0, 1]);
    // Two logic workers tick the pool in blocks: slot 0 (entity 1's) is logic0's, slot 1 (entity 4's) logic1's, so each
    // end is found on the worker that does not run the entity.
    const tickBoth = (dt) => {
      Tween.tick(dt, 0, 2);
      Tween.tick(dt, 1, 2);
    };
    tickBoth(100); // the fade's first cycle; the ghost's delay and half its tween
    assert.deepEqual(leftInInboxes(), [], 'nothing before the last cycle');
    tickBoth(100);
    assert.equal(SpriteRenderer.alpha[1], 1, 'the yoyo came back');
    assert.equal(drain(lw, 0), 1);
    assert.deepEqual(heard, [['static', Ghost, 4, ghost, 0]], 'logic0 runs Ghost 4, its slot already free');
    heard = [];
    assert.equal(drain(lw, 1), 1);
    assert.deepEqual(heard, [['method', 1, fade, 0]], 'logic1 runs Fader 1');
    tickBoth(100);
    assert.deepEqual(leftInInboxes(), [], 'once');
    assert.ok(Ghost.instances.every((o) => o === null), 'the static form made no instance');
  } finally {
    teardown();
  }
});

test('no onTweenEnd after Tween.cancel or a despawn, nor for a type without the hook; a despawn drops an end not yet delivered', { concurrency: false }, async () => {
  const lw = await setup([Fader, Rock]);
  try {
    const top = new Int32Array(new SharedArrayBuffer(8));
    const links = new (EntityIdArray())(PER_TYPE);
    resetFreeList(top, links, PER_TYPE);
    Fader.freeList = links;
    Fader.freeListTop = top;

    Tween.to(0, { alpha: 0 }, 100);
    Tween.cancel(0);
    Tween.to(2, { alpha: 0 }, 100, PARTICLE_EASE.LERP, { repeat: 2 });
    assert.equal(Fader.despawn(2), true);
    Tween.to(5, { alpha: 0 }, 100); // a Rock
    Tween.tick(400);
    assert.deepEqual(leftInInboxes(), [], 'a cancel, a despawn and a type without the hook send nothing');

    // An end found before its entity despawned, delivered after: the record names the old spawn and is dropped.
    Tween.to(3, { alpha: 0 }, 100);
    Tween.tick(100);
    assert.equal(Fader.despawn(3), true);
    assert.equal(drain(lw, 1), 1, 'the record was there');
    assert.deepEqual(heard, []);
  } finally {
    teardown();
  }
});

test('one onTweenEnd for an xy + paint pair, with the slot Tween.to returned; none for Tween.toZoom', { concurrency: false }, async () => {
  const lw = await setup([Ghost, Fader]);
  const savedCamera = Camera._data;
  try {
    Camera.initialize(new Float32Array(Camera.FLOAT_COUNT), 800, 600);
    const pair = Tween.to(2, { x: 50, alpha: 0 }, 100);
    assert.equal(Tween.entityTweens[2], 2, 'two slots');
    Tween.toZoom(2, 100); // its slot's entity is 0, a Ghost, which listens
    Tween.tick(100);
    assert.equal(Transform.x[2], 50);
    assert.equal(Camera.targetZoom, 2);
    assert.equal(drain(lw, 0), 1, 'one record');
    assert.deepEqual(heard, [['static', Ghost, 2, pair, 0]]);
  } finally {
    Camera._data = savedCamera;
    teardown();
  }
});

test('on a frame: the tween ends in its worker\'s Tween.tick and the hook runs after it, before the ticks', { concurrency: false }, async () => {
  const lw = await setup([Blinker], 1);
  try {
    const list = Blinker._activeList;
    list[0] = PER_TYPE;
    for (let k = 0; k < PER_TYPE; k++) list[1 + k] = k;
    const slot = Tween.to(2, { alpha: 0 }, 10);
    lw.frameNumber = 1;
    lw.update(16.67, 1, false);
    assert.deepEqual(heard, [['end', 2, slot], ['tick', 0], ['tick', 1], ['tick', 2], ['tick', 3]]);
    assert.equal(SpriteRenderer.alpha[2], 0);
  } finally {
    teardown();
  }
});
