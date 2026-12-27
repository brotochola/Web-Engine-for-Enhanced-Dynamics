/**
 * The physics worker as the browser starts it, in this realm: physicsHost.js and its bridge weedjsPost.js run whole, in
 * a worker scope of their own (workerScope.mjs), on the shipped Box2D WASM (box2dWasmInstance.mjs) as their Module.
 * What the worker posts is recorded; its timers and animation frames never fire, so a test drives its frames with
 * messages ('start' runs one frame, 'step' one manual step). Every call the worker makes through Module.cwrap is
 * recorded with its arguments.
 *
 * `context` is the worker as a test reaches into it: its bridge's entries (weedjsServiceQueries,
 * weedjsSnapshotLiquidFun…, each run in the worker's scope; one set here replaces the bridge's), `Module` and
 * `onmessage`. The ring and query modules are this realm's own (ES modules, one instance a process): a test that binds
 * one binds the worker's.
 */
import { instantiateBox2dWasm } from './box2dWasmInstance.mjs';
import { BOX2D_MEMORY_MB_DEFAULT } from '../../src/box2d/box2dMemory.js';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { startPhysicsHost } from '../../src/box2d/physicsHost.js';
import { createWeedjsPost } from '../../src/box2d/weedjsPost.js';
import { NO_MEMORY_WEBASSEMBLY, hostContext } from './physicsHostVm.mjs';
import { workerConsole, workerScope } from './workerScope.mjs';

/**
 * Loads the worker; no init message yet (a barrier, for one, needs none). `memory`: a shared memory of the engine's
 * default size to run Box2D on (one another thread holds too), else a new one.
 */
export function loadPhysicsWorker({ memory: given = null } = {}) {
  const { memory, fn, names, printed } = instantiateBox2dWasm([], given ? { memory: given } : {});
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
  const noop = () => {};
  const scope = workerScope({
    // The host checks the memory against the pages the scene asked for, in the worker's name.
    name: `physics pages=${BOX2D_MEMORY_MB_DEFAULT * 16}`,
    // Its own console: the host silences console.log unless debug.verboseWorkers. Errors are posted too.
    console: workerConsole(),
    navigator: { hardwareConcurrency: 8 },
    // The memory the host sizes from its name: a stand-in, the instance has its own.
    WebAssembly: NO_MEMORY_WEBASSEMBLY,
    // Cloned as a worker's message is.
    postMessage: (m) => posted.push(structuredClone(m)),
    setTimeout: () => 0,
    clearTimeout: noop,
    setInterval: () => 0,
    clearInterval: noop,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: noop,
  });
  const bridge = createWeedjsPost(Module);
  // The glue never comes: the instance is the module, its runtime up once the host is in.
  scope.run(() => startPhysicsHost(new Promise(() => {}), Module, [], bridge));
  Module.wasmMemory = memory;
  // What Emscripten calls once its runtime is up.
  scope.run(() => Module.onRuntimeInitialized());
  const context = hostContext(bridge, Module, scope);
  return { context, bridge, scope, memory, fn, wasmCalls, printed, posted, send: (data) => context.onmessage({ data }) };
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
