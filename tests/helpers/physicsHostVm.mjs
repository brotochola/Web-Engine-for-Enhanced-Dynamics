/**
 * The physics host (src/box2d/physicsHost.js) started whole in this realm, as a scene's physics worker starts it: the
 * real file, constants, physics config and ring modules, its messages sent through its own onmessage, in a worker scope
 * of its own (workerScope.mjs). Its bridge to Box2D (weedjsPost.js) is a stand-in: weedjsDoStep records each step, the
 * module is ready at once and its init makes Box2D ready. Its clock, display frames and timers are the test's:
 * `clock.advance(ms)` moves performance.now, `frames.vsync()` runs the frame it asked for, `timers.fire()` the timer it
 * set. Box2D's memory is a stand-in too (nothing is reserved).
 */
import { coreComponentData } from '../bench/workerHarness.mjs';
import { PHYSICS_STATS } from '../../src/util/workersUtils.js';
import { startPhysicsHost } from '../../src/box2d/physicsHost.js';
import { workerConsole, workerScope } from './workerScope.mjs';

/** WebAssembly with a Memory that reserves nothing: the host sizes Box2D's memory from its name at start. */
export const NO_MEMORY_WEBASSEMBLY = {
  ...Object.fromEntries(Object.getOwnPropertyNames(WebAssembly).map((key) => [key, WebAssembly[key]])),
  Memory: class StandInMemory {
    constructor({ initial }) {
      this.buffer = { byteLength: initial * 65536 };
    }
  },
};

/**
 * @param {{ physics?: object, entities?: number, clockScale?: number, stepMs?: number }} [options] `physics`: the scene's
 *   physics config; `clockScale`: a time-scale word bound as the scene binds Time's (none: real time); `stepMs`: the fake
 *   ms each weedjsDoStep takes.
 */
export function bootPhysicsHost({ physics = {}, entities = 4, clockScale, stepMs = 0 } = {}) {
  const clock = {
    t: 1000,
    advance(ms) {
      this.t += ms;
    },
  };
  const pendingFrames = new Map();
  let nextFrame = 1;
  const pendingTimers = new Map();
  let nextTimer = 1;
  const steps = [];
  const posted = [];
  const scope = workerScope({
    name: 'physics pages=1024',
    // A copy: the host may reuse what it posts.
    postMessage: (message) => posted.push({ ...message }),
    console: workerConsole(),
    performance: { now: () => clock.t, timeOrigin: 0 },
    navigator: { hardwareConcurrency: 8 },
    WebAssembly: NO_MEMORY_WEBASSEMBLY,
    requestAnimationFrame(fn) {
      const id = nextFrame++;
      pendingFrames.set(id, fn);
      return id;
    },
    cancelAnimationFrame(id) {
      pendingFrames.delete(id);
    },
    setTimeout(fn, delay) {
      const id = nextTimer++;
      pendingTimers.set(id, { fn, delay });
      return id;
    },
    clearTimeout(id) {
      pendingTimers.delete(id);
    },
    setInterval() {
      throw new Error('the physics host scheduled setInterval');
    },
    clearInterval() {},
  });
  const frames = {
    get pending() {
      return pendingFrames.size;
    },
    /** One display frame: the callbacks pending now run once. @returns {number} how many ran */
    vsync() {
      const due = [...pendingFrames.values()];
      pendingFrames.clear();
      scope.run(() => {
        for (const fn of due) fn(clock.t);
      });
      return due.length;
    },
  };
  const timers = {
    get pending() {
      return [...pendingTimers.values()];
    },
    /** Run the timer set first (the test moves the clock). */
    fire() {
      const [id, timer] = pendingTimers.entries().next().value;
      pendingTimers.delete(id);
      scope.run(() => timer.fn());
    },
  };
  const Module = { HEAPF32: { buffer: { byteLength: 64 * 1048576 } }, _get_max_body_slots: () => 1 << 20 };
  const bridge = {
    hooks: { onReady: null, onLiquidFunHeap: null, onLiquidFunCleared: null },
    weedjsDoStep(dt, subSteps, count) {
      steps.push({ dt, subSteps, steps: count, at: clock.t });
      clock.advance(stepMs);
    },
    weedjsSyncPaused() {
      steps.push({ dt: 0, paused: true, at: clock.t });
    },
    weedjsWhenModuleReady: (fn) => fn(),
    weedjsHandleInit() {
      bridge.hooks.onReady({});
    },
    weedjsApplyConfig() {},
    weedjsPrime() {},
    weedjsServiceQueries() {},
    weedjsServiceQueryRings() {},
    weedjsSnapshotLiquidFun: () => null,
    weedjsRestoreLiquidFun: () => null,
  };
  // The glue never comes: the stand-in bridge is ready at once.
  scope.run(() => startPhysicsHost(new Promise(() => {}), Module, [], bridge));

  const stats = new SharedArrayBuffer(PHYSICS_STATS.BUFFER_SIZE);
  const buffers = { componentData: coreComponentData(entities), physicsStats: stats };
  if (clockScale !== undefined) {
    buffers.clockData = new SharedArrayBuffer(4);
    new Float32Array(buffers.clockData)[0] = clockScale;
  }
  const send = (msg, data = {}) => scope.run(() => scope.globals.onmessage({ data: { msg, ...data } }));
  send('init', { config: { physics }, globalEntityCount: entities, buffers });
  if (!posted.some((m) => m.msg === 'workerReady')) {
    throw new Error(`the physics host did not get ready: ${JSON.stringify(posted.filter((m) => m.msg === 'error'))}`);
  }
  return { send, clock, frames, timers, steps, posted, stats: new Float32Array(stats) };
}

/**
 * The worker as a test reaches into it: its bridge's entries (weedjsServiceQueries, weedjsSnapshotLiquidFun…, each run
 * in the worker's scope; one set here replaces the bridge's, which the host calls through), `Module` (its functions run
 * in the worker's scope too) and `onmessage`.
 */
export function hostContext(bridge, Module, scope) {
  const onmessage = (event) => scope.run(() => scope.globals.onmessage(event));
  // Each function read through it runs in the worker's scope (the glue calls Module.onAbort there).
  const inScope = (target) => new Proxy(target, {
    get(object, key) {
      if (object === bridge && key === 'Module') return module;
      if (object === bridge && key === 'onmessage') return onmessage;
      const value = object[key];
      return typeof value === 'function' ? (...args) => scope.run(() => value.apply(object, args)) : value;
    },
  });
  const module = inScope(Module);
  return inScope(bridge);
}
