import test from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker } from '../bench/workerHarness.mjs';
import { bindLogicOwners } from '../helpers/logicOwners.mjs';
import { Transform } from '../../src/components/transform.js';
import { Messages } from '../../src/core/messages.js';
import { drainMessages } from '../../src/util/messageRing.js';
import {
  createContactRingSab,
  bindContactRing,
  initialContactCursor,
  BOX2D_CONTACT_KIND,
} from '../../src/box2d/box2dContactRing.js';
import { contactStep } from '../helpers/physicsEvents.mjs';

// Everything an entity hears runs on the logic worker that owns it (GameObject._logicOwner: the one it is pinned to, when
// it is), as its tick does. So a pinned class's SharedResource has one writer, and an entity's state too. contactOwners
// has what happens when one of two that touch is gone before the other's worker reads it.

const N = 8;
Transform.initializeArrays(new SharedArrayBuffer(Transform.getBufferSize(N)), N);

test("a message goes to its target's owner, and to its next owner once a spawn pins the slot elsewhere", () => {
  Messages.bind(Messages.createBuffers(2, 16, N), true);
  const restore = bindLogicOwners([0, 0, 0, 1, 0, 1, 0, 0]);
  try {
    Messages.sendFast(5, 1);
    Messages.owners[5] = 0;
    Messages.sendFast(5, 2);
    Messages.sendFast(3, 3);
    const got = [0, 1].map((w) => {
      const out = [];
      drainMessages(Messages.inboxI32[w], Messages.inboxF64[w], Messages.views, (target, gen, kind, nums) => out.push(`${target}:${nums[0]}`));
      return out;
    });
    assert.deepEqual(got, [['5:2'], ['5:1', '3:3']]);
  } finally {
    Messages.unbind();
    restore();
  }
});

test('collision callbacks run each entity of a pair on its own worker, both on one when it owns both', async () => {
  const w = await loadWorker('logicWorker.js', 'logicWorker');
  const restore = bindLogicOwners([0, 0, 0, 0, 0, 1, 0, 0]); // 5 is logic1's
  Transform.active.fill(1);
  Transform.entityType.fill(0);
  const log = [];
  class Body {
    constructor(index) {
      this.index = index;
    }
    onCollisionEnter(o) { log.push(`${this.index}>enter ${o}`); }
    onCollisionStay(o) { log.push(`${this.index}>stay ${o}`); }
    onCollisionExit(o) { log.push(`${this.index}>exit ${o}`); }
    onCollisionHit(o) { log.push(`${this.index}>hit ${o}`); }
  }
  w.gameObjects = Array.from({ length: N }, (_, i) => new Body(i));
  w.collisionListenerByType = Uint8Array.of(1 | 16 | 32 | 64); // listens, with its own enter, exit and hit methods
  w.collisionStayByType = Uint8Array.of(1); // the class defines onCollisionStay
  w.totalLogicWorkers = 2;
  w.bodyGeneration = null;
  w.useBox2dContacts = true;

  const frames = (workerIndex) => {
    w.workerIndex = workerIndex;
    w._clearContactState(null);
    const sab = createContactRingSab(64);
    bindContactRing(sab);
    w.box2dContactRingI32 = new Int32Array(sab);
    w.box2dContactCursor = initialContactCursor(w.box2dContactRingI32);
    log.length = 0;
    const K = BOX2D_CONTACT_KIND;
    contactStep(K.CONTACT_BEGIN, 5, 2, 0, 0); // a worker each
    contactStep(K.CONTACT_BEGIN, 4, 2, 0, 0); // both logic0's
    w._processBox2dCollisionCallbacks();
    w._processBox2dCollisionCallbacks(); // a frame of stay
    contactStep(K.CONTACT_END, 5, 2, 0, 0);
    w._processBox2dCollisionCallbacks();
    w._onHitRingEvent(2, 5, 0, 0, 0, 0, 1, 0, 100);
    return log.slice();
  };

  try {
    assert.deepEqual(frames(0), [
      '2>enter 5',
      '4>enter 2', '2>enter 4', // enter follows the event's order (4, 2)
      '2>stay 5',
      '2>stay 4', '4>stay 2',
      '2>exit 5',
      '2>stay 4', '4>stay 2',
      '2>hit 5',
    ]);
    assert.deepEqual(frames(1), ['5>enter 2', '5>stay 2', '5>exit 2', '5>hit 2']);
  } finally {
    bindContactRing(null);
    restore();
  }
});
