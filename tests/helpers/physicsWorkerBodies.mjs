/**
 * The physics worker on the shipped WASM (physicsWorkerVm.mjs) with entities a test spawns as a scene does: the
 * components in Box2D's memory, the positions written through the hot fields bound on box2dReady (Box2D's own
 * channels), and each new body published through box2dBodySync.js's dirty marks. `spawn(e, setup)` starts a new life on
 * slot e as GameObject's spawn does: it runs setup (which writes its components: what it asks of the body goes in the
 * body's making) and marks it; the next `step()` makes the body.
 * `release()` unbinds what this realm bound (the hot fields stay on the worker's memory until rebound).
 */
import { Transform } from '../../src/components/transform.js';
import { keepSpawnVelocity } from '../../src/components/rigidBody.js';
import { enterSpawnHere, leaveSpawnHere } from '../../src/core/spawningHere.js';
import { bindBox2dHotFields } from '../../src/box2d/box2dHotFields.js';
import {
  BODY_DIRTY,
  advanceBodyGeneration,
  bindBodySyncBuffers,
  markBodyDirty,
} from '../../src/box2d/box2dBodySync.js';
import { bindCommandRing } from '../../src/box2d/box2dCommandRing.js';
import { LiquidFun } from '../../src/core/liquidFun.js';
import { liquidFunRenderByteSize } from '../../src/render/liquidFunRender.js';
import { liquidFunGroupsByteSize } from '../../src/util/liquidFunGroups.js';
import { loadPhysicsWorker } from './physicsWorkerVm.mjs';
import { physicsInitInBox2d } from './physicsHostPayload.mjs';

/**
 * @param {number} n entities
 * @param {object} [options] physicsInit's (physics config, more buffers), and `memory`, loadPhysicsWorker's
 * @param {(worker: object) => void} [onLoad] runs once the worker is loaded, before its init (to watch its Module)
 */
export function bootPhysicsBodies(n, options = {}, onLoad = null) {
  const worker = loadPhysicsWorker({ memory: options.memory ?? null });
  if (onLoad) onLoad(worker);
  const { memory, ...initOptions } = options; // read here: onLoad may add to them
  const init = physicsInitInBox2d(worker, n, initOptions);
  worker.send(init);
  const failed = worker.posted.find((m) => m.msg === 'error');
  if (failed) throw new Error(`the physics worker did not boot: ${failed.message}`);
  const ready = worker.posted.find((m) => m.msg === 'box2dReady');
  if (!ready) throw new Error('the physics worker did not say box2dReady');
  const use = () => {
    // On this realm's handle of Box2D's memory, as a scene's workers bind them (abstractWorker.js _box2dHeap): the posted
    // SharedArrayBuffer is another object for the same memory, and a kernel on that memory (logic's child walk,
    // childKernel.mjs) reads a column only when its view is of the memory's own buffer.
    bindBox2dHotFields({ ...ready, sab: worker.memory.buffer });
    bindBodySyncBuffers(init.buffers);
    bindCommandRing(ready.commandSab, Transform.life);
  };
  use();
  let stepId = 0;
  return {
    ...worker,
    init,
    ready,
    /** Binds this realm's columns, dirty marks and command ring to this worker again (after another was booted). */
    use,
    spawn(e, setup) {
      if (Transform.active[e] === 1) Transform.endLife(e);
      const listed = enterSpawnHere(e);
      setup(e);
      keepSpawnVelocity(e, listed);
      leaveSpawnHere();
      advanceBodyGeneration(e);
      Transform.active[e] = 1;
      markBodyDirty(e, BODY_DIRTY.LIFECYCLE);
    },
    /** Marks entity e's body for the next step to read again (`flags`: BODY_DIRTY bits). */
    mark: (e, flags) => markBodyDirty(e, flags),
    step(deltaMs = 1000 / 60) {
      worker.send({ msg: 'step', deltaTime: deltaMs, id: ++stepId });
      const error = worker.posted.find((m) => m.msg === 'error');
      if (error) throw new Error(`the physics step failed: ${error.message}`);
    },
    release() {
      bindCommandRing(null);
      bindBodySyncBuffers(null);
    },
  };
}

/**
 * bootPhysicsBodies with LiquidFun on (no gravity unless `physics` gives one): the scene's render and group buffers
 * given, and this realm's LiquidFun bound to them and to box2dReady's heap pose, as the logic worker binds it.
 * @param {{ n?: number, maxCount?: number, radius?: number, physics?: object }} [options]
 */
export function bootLiquidFunWorker({ n = 4, maxCount = 200, radius = 10, physics = {} } = {}) {
  const render = new SharedArrayBuffer(liquidFunRenderByteSize(maxCount));
  const groups = new SharedArrayBuffer(liquidFunGroupsByteSize());
  const w = bootPhysicsBodies(n, {
    physics: { gravity: { x: 0, y: 0 }, ...physics, liquidFun: { enabled: true, maxCount, radius, ...physics.liquidFun } },
    buffers: { liquidFunRender: render, liquidFunGroups: groups },
  });
  const useLiquidFun = () => {
    LiquidFun.bindSabs({ groups, render, maxCount });
    LiquidFun.bindHeapPose(w.ready.liquidFunHeap);
  };
  useLiquidFun();
  const { use, release } = w;
  return {
    ...w,
    use() {
      use();
      useLiquidFun();
    },
    release() {
      LiquidFun.unbindSabs();
      release();
    },
  };
}
