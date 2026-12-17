import test from 'node:test';
import assert from 'node:assert/strict';

import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { ChainPoints } from '../../src/core/chainPoints.js';
import { bindBox2dHotFields } from '../../src/box2d/box2dHotFields.js';
import {
  BODY_DIRTY,
  advanceBodyGeneration,
  bindBodySyncBuffers,
  markBodyDirty,
} from '../../src/box2d/box2dBodySync.js';
import { loadPhysicsWorker } from '../helpers/physicsWorkerVm.mjs';
import { physicsInitInBox2d } from '../helpers/physicsHostPayload.mjs';

// The physics worker copies a chain's points into one block of Box2D's heap (8 bytes a point), sized to the scene's
// physics.maxChainPoints when the first chain is made. These run the worker on the shipped WASM and watch its
// malloc and free: the block grows with a bigger limit (the old one freed), is kept for a smaller one, and is freed
// when an init comes without chains.
test('the chain scratch grows from 8 points to 1024, frees the first block, and is freed by an init without chains', () => {
  const worker = loadPhysicsWorker();
  const { Module } = worker.context;
  const mallocs = [];
  const frees = [];
  const malloc = Module._malloc;
  const free = Module._free;
  Module._malloc = (bytes) => {
    const ptr = malloc(bytes);
    mallocs.push({ ptr, bytes });
    return ptr;
  };
  Module._free = (ptr) => {
    frees.push(ptr);
    return free(ptr);
  };
  const n = 4;
  let stepId = 0;
  /** An init with this chain limit (0: no chains), then one step that makes a chain body if there are chains. */
  const initAndStep = (maxChainPoints) => {
    let chains = null;
    if (maxChainPoints > 0) {
      const data = new SharedArrayBuffer(ChainPoints.getBufferSize(maxChainPoints, n));
      ChainPoints.initializeArrays(data, maxChainPoints, n);
      chains = { enabled: true, maxChainPoints, entityCount: n, lengthUnitsPerMeter: 100, data, dataByte: 0 };
    }
    worker.posted.length = 0;
    const init = physicsInitInBox2d(worker, n, { chains });
    frees.length = 0;
    worker.send(init);
    const ready = worker.posted.find((m) => m.msg === 'box2dReady');
    assert.ok(ready, `the worker booted with ${maxChainPoints} chain points`);
    if (maxChainPoints > 0) {
      bindBox2dHotFields(ready);
      bindBodySyncBuffers(init.buffers);
      advanceBodyGeneration(1);
      Transform.active[1] = 1;
      RigidBody.active[1] = 1;
      RigidBody.static[1] = 1;
      Collider.active[1] = 1;
      Collider.collisionMask[1] = 0xffffffff;
      assert.equal(Collider.setChain(1, new Float32Array([0, 0, 10, 0, 20, 0, 30, 0]), 4, false), true);
      markBodyDirty(1, BODY_DIRTY.LIFECYCLE);
      mallocs.length = 0;
      worker.send({ msg: 'step', deltaTime: 1000 / 60, id: ++stepId });
    }
    assert.deepEqual(worker.posted.filter((m) => m.msg === 'error'), []);
    // The step's block of maxChainPoints points, if it made one.
    return maxChainPoints > 0 ? mallocs.find((m) => m.bytes === maxChainPoints * 8)?.ptr ?? 0 : 0;
  };
  try {
    const small = initAndStep(8);
    assert.ok(small > 0, 'a block for 8 points');
    const big = initAndStep(1024);
    assert.ok(big > 0, 'a block for 1024 points');
    assert.ok(frees.includes(small), 'the 8-point block freed');
    assert.equal(initAndStep(32), 0, 'no new block for 32 points');
    assert.ok(!frees.includes(big), 'the 1024-point block kept');
    // The host keeps its chain views across inits, so the glue is handed one without them as a scene with no chains
    // would hand it.
    const shipped = worker.context.weedjsHandleInit;
    worker.context.weedjsHandleInit = (payload) => shipped({ ...payload, chainViews: null, maxChainPoints: 0 });
    initAndStep(0);
    assert.ok(frees.includes(big), 'an init without chains frees the block');
  } finally {
    bindBodySyncBuffers(null);
  }
});
