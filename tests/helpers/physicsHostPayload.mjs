/**
 * The physics host (src/box2d/physicsHost.js) started whole in this realm, in a worker scope of its own
 * (workerScope.mjs), with Box2D stood in for: its bridge is the shipped weedjsPost.js (createWeedjsPost) with the entries
 * the host calls into Box2D replaced by recorders. weedjsHandleInit keeps the payload the host built for Box2D (the
 * views it hands over) and says Box2D is ready; weedjsDoStep, weedjsPrime and weedjsSyncPaused record their calls. The
 * Module is a heap of a size (what the host compares with the worker's name) and Box2D's body slot count; the memory
 * the host sizes from its name reserves nothing. The test plays the scene: `send` hands the host a message, `posted`
 * holds what it posted back.
 *
 * physicsWorkerVm.mjs runs the same host and bridge on the shipped WASM; physicsHostVm.mjs runs the host alone, booted.
 */
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { startPhysicsHost } from '../../src/box2d/physicsHost.js';
import { createWeedjsPost } from '../../src/box2d/weedjsPost.js';
import { NO_MEMORY_WEBASSEMBLY, hostContext } from './physicsHostVm.mjs';
import { workerConsole, workerScope } from './workerScope.mjs';

/**
 * @param {object} [options]
 * @param {number} [options.pages] the memory the worker's name asks for, in 64 KB pages
 * @param {string} [options.name] the worker's name (default 'physics pages=<pages>', as createPhysicsWorker names it)
 * @param {number} [options.heapBytes] the heap the module has (default: what the name asks for)
 * @param {number} [options.maxBodySlots] Box2D's body slots (wasm_wrapper.c get_max_body_slots)
 * @param {object} [options.bridge] more bridge entries (over the recorders)
 * @param {object} [options.globals] more names in the worker's scope (performance, requestAnimationFrame…)
 */
export function loadPhysicsHost({
  pages = 1024,
  name = `physics pages=${pages}`,
  heapBytes = pages * 65536,
  maxBodySlots = 1048575,
  bridge: more = {},
  globals = {},
} = {}) {
  const Module = { HEAPF32: { buffer: { byteLength: heapBytes } }, _get_max_body_slots: () => maxBodySlots };
  const posted = [];
  const payloads = [];
  const steps = [];
  const primes = [];
  const scope = workerScope({
    name,
    console: workerConsole(),
    performance: { now: () => 1000, timeOrigin: 1 },
    navigator: { hardwareConcurrency: 8 },
    WebAssembly: NO_MEMORY_WEBASSEMBLY,
    // The loop's frames and timers never come: a test that steps sends 'step'.
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    setTimeout: () => 1,
    clearTimeout() {},
    // A copy: the host may reuse what it posts.
    postMessage: (message) => posted.push({ ...message }),
    ...globals,
  });
  const bridge = createWeedjsPost(Module);
  Object.assign(bridge, {
    weedjsWhenModuleReady: (fn) => fn(),
    weedjsHandleInit(payload) {
      payloads.push(payload);
      bridge.hooks.onReady({ bodyCapacity: payload.maxBodies });
    },
    weedjsDoStep: (dt, subSteps, count) => steps.push({ dt, subSteps, steps: count }),
    weedjsSyncPaused() {},
    weedjsApplyConfig() {},
    weedjsPrime: (final) => primes.push(final),
    ...more,
  });
  // The glue never comes: the recorders are Box2D.
  scope.run(() => startPhysicsHost(new Promise(() => {}), Module, [], bridge));
  return {
    context: hostContext(bridge, Module, scope),
    Module,
    bridge,
    scope,
    posted,
    payloads,
    steps,
    primes,
    send: (data) => scope.run(() => scope.globals.onmessage({ data })),
    /** The messages posted with this msg. */
    messages: (msg) => posted.filter((m) => m.msg === msg),
  };
}

/**
 * The scene's 'init' for the physics worker, n entities: Transform, RigidBody and Collider laid out by the engine's own
 * components (bound in this realm, so the test reads and writes the engine's columns), each in a buffer of its own or,
 * with `at`, all in one buffer (`buffer`, or a new one), each at its byte: on the shipped WASM, Box2D's memory at bytes
 * it malloc'd, as a scene places them (Phase 4). The body dirty buffers; the scene's config with one Box2D thread.
 * @param {number} n
 * @param {{ at?: { Transform: number, RigidBody: number, Collider: number }, buffer?: SharedArrayBuffer,
 *   physics?: object, buffers?: object }} [options]
 */
export function physicsInit(n, { at = null, buffer = null, physics = {}, buffers = {}, ...extra } = {}) {
  const parts = { Transform, RigidBody, Collider };
  const componentData = {};
  let componentDataByte = null;
  if (at) {
    const end = Math.max(...Object.entries(parts).map(([key, C]) => at[key] + C.getBufferSize(n)));
    const sab = buffer || new SharedArrayBuffer(end);
    for (const [key, C] of Object.entries(parts)) {
      C.initializeArrays(sab, n, at[key]);
      componentData[key] = sab;
    }
    componentDataByte = { ...at };
  } else {
    for (const [key, C] of Object.entries(parts)) {
      componentData[key] = new SharedArrayBuffer(C.getBufferSize(n));
      C.initializeArrays(componentData[key], n);
    }
  }
  return {
    msg: 'init',
    globalEntityCount: n,
    config: { worldWidth: 2048, worldHeight: 2048, physics: { numberOfPhysicsWorkers: 1, ...physics } },
    buffers: {
      componentData,
      componentDataByte,
      bodyDirtyFlags: new SharedArrayBuffer(n * 4),
      bodyDirtyWords: new SharedArrayBuffer(Math.ceil(n / 32) * 4),
      bodyGeneration: new SharedArrayBuffer(n * 4),
      ...buffers,
    },
    ...extra,
  };
}

/**
 * physicsInit for physicsWorkerVm.mjs's worker (the shipped WASM): the components in Box2D's memory at bytes it
 * malloc'd, as a scene places them (Phase 4; weedjsPost.js refuses RigidBody columns outside that memory), zeroed as
 * the scene's block is (physicsHost's engineBlock): a malloc can hand back bytes the heap used before (a Collider.active
 * of 40 made a body-less child a bodied one).
 * @param {{ fn: (name: string) => Function, memory: WebAssembly.Memory }} worker
 * @param {number} n
 * @param {object} [options] as physicsInit's
 */
export function physicsInitInBox2d(worker, n, options = {}) {
  const malloc = worker.fn('malloc');
  const parts = { Transform, RigidBody, Collider };
  const at = {};
  for (const [key, C] of Object.entries(parts)) {
    const bytes = C.getBufferSize(n);
    at[key] = malloc(bytes);
    new Uint8Array(worker.memory.buffer, at[key], bytes).fill(0);
  }
  return physicsInit(n, { ...options, at, buffer: worker.memory.buffer });
}
