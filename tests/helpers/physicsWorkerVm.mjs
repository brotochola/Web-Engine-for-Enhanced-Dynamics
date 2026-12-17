/**
 * The physics worker as the browser loads it, in a Node vm context: weedjsPost.js and physicsHostImpl.js run whole
 * (with the sibling classic scripts weedjsPost.js importScripts), on the shipped Box2D WASM (box2dWasmInstance.mjs) as
 * its Module. What the worker posts is recorded; its timers and animation frames never fire, so a test drives its frames
 * with messages ('start' runs one frame, 'step' one manual step). Every call the worker makes through Module.cwrap is
 * recorded with its arguments.
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { instantiateBox2dWasm } from './box2dWasmInstance.mjs';
import { BOX2D_MEMORY_MB_DEFAULT } from '../../src/box2d/box2dMemory.js';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';

const BOX2D_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src/box2d');
const quiet = () => {};

/** Loads the worker; no init message yet (a barrier, for one, needs none). */
export function loadPhysicsWorker() {
  const { memory, fn, names } = instantiateBox2dWasm();
  const wasmCalls = [];
  const Module = {
    HEAPF32: new Float32Array(memory.buffer),
    HEAP32: new Int32Array(memory.buffer),
    HEAPU8: new Uint8Array(memory.buffer),
    cwrap: (name) => {
      const f = fn(name);
      return (...args) => {
        wasmCalls.push([name, ...args]);
        return f(...args);
      };
    },
  };
  for (const name of Object.keys(names)) Module[`_${name}`] = fn(name);
  const posted = [];
  const context = {
    // The host checks the memory against the pages the scene asked for, in the worker's name.
    name: `physics pages=${BOX2D_MEMORY_MB_DEFAULT * 16}`,
    Module,
    performance,
    // Its own console: the host silences console.log unless debug.verboseWorkers. Errors are posted too.
    console: { log: quiet, info: quiet, debug: quiet, warn: quiet, error: quiet },
    navigator: { hardwareConcurrency: 8 },
    // Cloned as a worker's message is, into this realm's objects.
    postMessage: (m) => posted.push(structuredClone(m)),
    setTimeout: () => 0,
    clearTimeout: quiet,
    setInterval: () => 0,
    clearInterval: quiet,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: quiet,
  };
  context.self = context;
  context.importScripts = (...files) => {
    for (const file of files) vm.runInContext(fs.readFileSync(path.join(BOX2D_DIR, file), 'utf8'), context, { filename: file });
  };
  vm.createContext(context);
  context.importScripts('weedjsPost.js', 'physicsHostImpl.js');
  // What Emscripten calls once its runtime is up.
  Module.onRuntimeInitialized();
  return { context, memory, fn, wasmCalls, posted, send: (data) => context.onmessage({ data }) };
}

/**
 * Loads the worker and sends it the scene's init for `entities` entities and `config`, the components placed in Box2D's
 * memory as a scene places them. `clockScale` is the time scale the host reads (the scene's clockData).
 */
export function bootPhysicsWorker({ entities = 8, config = {}, clockScale = 1 } = {}) {
  const worker = loadPhysicsWorker();
  const { fn, memory } = worker;
  const componentDataByte = {};
  for (const [name, C] of Object.entries({ Transform, RigidBody, Collider })) componentDataByte[name] = fn('malloc')(C.getBufferSize(entities));
  const clockData = new SharedArrayBuffer(4);
  new Float32Array(clockData)[0] = clockScale;
  worker.send({
    msg: 'init',
    globalEntityCount: entities,
    config,
    buffers: {
      componentData: { Transform: memory.buffer, RigidBody: memory.buffer, Collider: memory.buffer },
      componentDataByte,
      bodyDirtyFlags: new SharedArrayBuffer(entities * 4),
      bodyDirtyWords: new SharedArrayBuffer(((entities + 31) >> 5) * 4),
      bodyGeneration: new SharedArrayBuffer(entities * 4),
      bodyGenEpoch: new SharedArrayBuffer(4),
      clockData,
    },
  });
  const failed = worker.posted.find((m) => m.msg === 'error');
  if (failed) throw new Error(`the physics worker did not boot: ${failed.message}`);
  if (!worker.posted.some((m) => m.msg === 'box2dReady')) throw new Error('the physics worker did not say box2dReady');
  return worker;
}
