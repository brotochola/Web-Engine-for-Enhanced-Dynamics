/**
 * A real logic world (saveWorld.mjs) and the physics worker as shipped (physicsHost.js and weedjsPost.js on the shipped
 * Box2D WASM, physicsWorkerVm.mjs) in one thread, for what logic does while a physics step runs. Transform, RigidBody and
 * Collider are moved into Box2D's memory (what logic had written in them goes along), and logic is bound to the worker's
 * box2dReady (Box2D's columns and the command ring), as a scene's logic worker binds it. The test drives the steps, and
 * step()'s hooks run logic's writes at a point of one (HOOK_CALLS).
 */
import assert from 'node:assert/strict';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { bodyPoses } from './bodyPoses.mjs';
import { commandsQueued, commandsTaken } from './commandRingCounts.mjs';
import { physicsInit } from './physicsHostPayload.mjs';
import { loadPhysicsWorker } from './physicsWorkerVm.mjs';
import { buildSaveWorld } from './saveWorld.mjs';

/** Where logic's write lands in a step: before the step's first call to this Box2D function. */
const HOOK_CALLS = {
  // The walk of the body marks makes a body (a ball is a circle).
  walk: 'create_body_circle',
  // The command drain applies a velocity (each drain hooked here takes a velocity first).
  drain: 'body_set_linear_velocity',
  // Box2D steps the world, which ends by writing each moving body's pose and velocity over the columns.
  world: 'step_world',
};

/**
 * @param {Function} EntityClass the class of the world's entities
 * @param {{ pool?: number, gravityY?: number, physics?: object, buffers?: object, init?: object }} [options] physics: more
 *   of the physics config (sleeping is off unless given); buffers, init: more of the worker's init message
 */
export async function physicsBesideLogic(EntityClass, { pool = 4, gravityY = 0, physics = {}, buffers = {}, init = {} } = {}) {
  const { scene, logic } = await buildSaveWorld(
    [{ class: EntityClass, pool, live: 0 }],
    { config: { logic: { numberOfLogicWorkers: 1 } } },
  );
  const n = scene.totalEntityCount;
  const worker = loadPhysicsWorker();
  const hooks = new Map();
  // Every Box2D function the bridge wraps, with the hook set on it run before its first call.
  const Module = worker.context.Module;
  const cwrap = Module.cwrap;
  Module.cwrap = (name, ...types) => {
    const f = cwrap(name, ...types);
    return (...args) => {
      const hook = hooks.get(name);
      if (hook) {
        hooks.delete(name);
        hook();
      }
      return f(...args);
    };
  };
  const malloc = worker.fn('malloc');
  const at = {};
  for (const C of [Transform, RigidBody, Collider]) {
    const bytes = C.getBufferSize(n);
    at[C.name] = malloc(bytes);
    new Uint8Array(worker.memory.buffer, at[C.name], bytes).set(new Uint8Array(C.sharedBuffer, C.sharedBufferByte, bytes));
  }
  const { bodyDirtyFlags, bodyDirtyWords, bodyGeneration, bodyGenEpoch } = scene.buffers;
  worker.send(physicsInit(n, {
    at,
    buffer: worker.memory.buffer,
    physics: { gravity: { x: 0, y: gravityY }, sleeping: false, ...physics },
    buffers: { bodyDirtyFlags, bodyDirtyWords, bodyGeneration, bodyGenEpoch, ...buffers },
    ...init,
  }));
  const ready = worker.posted.find((m) => m.msg === 'box2dReady');
  assert.ok(ready, `the physics worker booted: ${JSON.stringify(worker.posted.filter((m) => m.msg === 'error'))}`);
  logic.reportReady = () => {}; // this world has no page to load
  // On the memory's own buffer, as a scene's workers take it (abstractWorker.js _box2dHeap): the kernels ask for it.
  logic.handleCustomMessage({ ...ready, sab: worker.memory.buffer });
  const cmdI32 = new Int32Array(ready.commandSab);
  let callsAt = 0;
  let stepId = 0;
  // N-701: the host gives each step of its loop the time of the logic frames it takes commands of, and a manual step none.
  let markLimit = 0;
  const { weedjsDoStep } = worker.context;
  worker.context.weedjsDoStep = (dt, subSteps, steps) => weedjsDoStep(dt, subSteps, steps, 0, markLimit);
  /** The entities whose body the last step made, or destroyed. */
  const bodies = (name) => worker.wasmCalls.slice(callsAt).filter((c) => c[0] === name).map((c) => c.at(-1));

  return {
    scene,
    logic,
    ready,
    worker,
    dirtyFlags: new Int32Array(bodyDirtyFlags),
    /**
     * One step of 1/60 s, with what logic does meanwhile; returns the commands it drained. `limit`: the commands of a
     * logic frame marked at that time (poseSlots.js poseTimeOf) or after wait for the next step.
     */
    step({ walk = null, drain = null, world = null, limit = 0 } = {}) {
      markLimit = limit;
      for (const [point, hook] of Object.entries({ walk, drain, world })) if (hook) hooks.set(HOOK_CALLS[point], hook);
      callsAt = worker.wasmCalls.length;
      const read = commandsTaken(cmdI32);
      worker.send({ msg: 'step', deltaTime: 1000 / 60, id: ++stepId });
      assert.deepEqual(worker.posted.filter((m) => m.msg === 'error'), [], 'the step ran through');
      assert.deepEqual([...hooks.keys()], [], "logic's writes ran");
      return (commandsTaken(cmdI32) - read) | 0;
    },
    made: () => bodies('create_body_circle'),
    destroyed: () => bodies('destroy_body'),
    /** Where Box2D has each body, by slot: the pose physics publishes and pre-render draws. */
    drawn: () => bodyPoses(worker.fn, worker.memory),
    /** Commands claimed that no drain has taken yet. */
    queued: () => commandsQueued(cmdI32),
  };
}
