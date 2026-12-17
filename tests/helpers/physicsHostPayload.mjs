/**
 * The physics host (src/box2d/physicsHostImpl.js) run whole in a vm, as the glue runs it, with Box2D stood in for:
 * weedjsPost.js loads first, whole (so the constants, physics config and ring modules the host uses are the shipped
 * ones, loaded through its own importScripts), then the entries of it the host calls are replaced by recorders.
 * weedjsHandleInit keeps the payload the host built for Box2D (the views it hands over) and says Box2D is ready;
 * weedjsDoStep, weedjsPrime and weedjsSyncPaused record their calls. The Module is a heap of a size (what the host
 * compares with the worker's name) and Box2D's body slot count. The test plays the scene: `send` hands the host a
 * message, `posted` holds what it posted back; `loaded` lists the scripts run, in order. Nothing is cut out of a file.
 *
 * physicsWorkerVm.mjs runs the same two files on the shipped WASM; physicsHostVm.mjs runs the host alone, booted.
 */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';

const BOX2D_DIR = new URL('../../src/box2d/', import.meta.url);
const sources = new Map();
function script(file) {
  if (!sources.has(file)) sources.set(file, readFileSync(new URL(file, BOX2D_DIR), 'utf8'));
  return sources.get(file);
}

/**
 * @param {object} [options]
 * @param {number} [options.pages] the memory the worker's name asks for, in 64 KB pages
 * @param {string} [options.name] the worker's name (default 'physics pages=<pages>', as createPhysicsWorker names it)
 * @param {number} [options.heapBytes] the heap the module has (default: what the name asks for)
 * @param {number} [options.maxBodySlots] Box2D's body slots (wasm_wrapper.c get_max_body_slots)
 * @param {object} [options.stubs] more globals set before the host loads (over weedjsPost.js's)
 */
export function loadPhysicsHost({
  pages = 1024,
  name = `physics pages=${pages}`,
  heapBytes = pages * 65536,
  maxBodySlots = 1048575,
  stubs = {},
} = {}) {
  const Module = { HEAPF32: { buffer: { byteLength: heapBytes } }, _get_max_body_slots: () => maxBodySlots };
  const posted = [];
  const payloads = [];
  const steps = [];
  const primes = [];
  const loaded = [];
  const quiet = () => {};
  const context = vm.createContext({
    name,
    Module,
    console: { log: quiet, info: quiet, debug: quiet, warn: quiet, error: quiet },
    performance: { now: () => 1000, timeOrigin: 1 },
    navigator: { hardwareConcurrency: 8 },
    // The loop's frames and timers never come: a test that steps sends 'step'.
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: quiet,
    setTimeout: () => 1,
    clearTimeout: quiet,
    // A copy made in this realm: the vm context has its own Object.prototype.
    postMessage: (message) => posted.push({ ...message }),
  });
  vm.runInContext('var self = globalThis;', context);
  context.importScripts = (...files) => {
    for (const file of files) {
      loaded.push(file);
      vm.runInContext(script(file), context, { filename: file });
    }
  };
  context.importScripts('weedjsPost.js');
  Object.assign(context, {
    weedjsWhenModuleReady: (fn) => fn(),
    weedjsHandleInit(payload) {
      payloads.push(payload);
      context.weedjsOnReady({ bodyCapacity: payload.maxBodies });
    },
    weedjsDoStep: (dt, subSteps, count) => steps.push({ dt, subSteps, steps: count }),
    weedjsSyncPaused() {},
    weedjsApplyConfig() {},
    weedjsPrime: (final) => primes.push(final),
    ...stubs,
  });
  context.importScripts('physicsHostImpl.js');
  return {
    context,
    Module,
    posted,
    loaded,
    payloads,
    steps,
    primes,
    send: (data) => context.onmessage({ data }),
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
 * malloc'd, as a scene places them (Phase 4; weedjsPost.js refuses RigidBody columns outside that memory).
 * @param {{ fn: (name: string) => Function, memory: WebAssembly.Memory }} worker
 * @param {number} n
 * @param {object} [options] as physicsInit's
 */
export function physicsInitInBox2d(worker, n, options = {}) {
  const malloc = worker.fn('malloc');
  const at = {
    Transform: malloc(Transform.getBufferSize(n)),
    RigidBody: malloc(RigidBody.getBufferSize(n)),
    Collider: malloc(Collider.getBufferSize(n)),
  };
  return physicsInit(n, { ...options, at, buffer: worker.memory.buffer });
}
