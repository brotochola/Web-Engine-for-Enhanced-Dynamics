/**
 * The physics host (src/box2d/physicsHostImpl.js, a classic worker script) run whole in a vm, as a scene's physics worker
 * runs it: the real file, constants and physics config, its messages sent through its own onmessage. What it calls of
 * weedjsPost.js, its ring modules and the glue are stand-ins: weedjsDoStep records each step, the module is ready at
 * once and its init makes Box2D ready. Its clock, display frames and timers are the test's: `clock.advance(ms)` moves
 * performance.now, `frames.vsync()` runs the frame it asked for, `timers.fire()` the timer it set.
 */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

import { coreComponentData } from '../bench/workerHarness.mjs';
import { PHYSICS_STATS } from '../../src/util/workersUtils.js';

const HOST = readFileSync(new URL('../../src/box2d/physicsHostImpl.js', import.meta.url), 'utf8');
const CONSTANTS = readFileSync(new URL('../../src/box2d/box2dConstantsImpl.js', import.meta.url), 'utf8');
const CONFIG = readFileSync(new URL('../../src/box2d/physicsConfigImpl.js', import.meta.url), 'utf8');

/** A classic sibling module (Box2dCommandRing, Box2dQueryAabb, …) whose every member is a function returning null. */
const nullModule = () => new Proxy({}, { get: () => () => null });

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
  const frames = {
    get pending() {
      return pendingFrames.size;
    },
    /** One display frame: the callbacks pending now run once. @returns {number} how many ran */
    vsync() {
      const due = [...pendingFrames.values()];
      pendingFrames.clear();
      for (const fn of due) fn(clock.t);
      return due.length;
    },
  };
  const pendingTimers = new Map();
  let nextTimer = 1;
  const timers = {
    get pending() {
      return [...pendingTimers.values()];
    },
    /** Run the timer set first (the test moves the clock). */
    fire() {
      const [id, timer] = pendingTimers.entries().next().value;
      pendingTimers.delete(id);
      timer.fn();
    },
  };
  const steps = [];
  const posted = [];
  const context = vm.createContext({
    name: 'physics pages=1024',
    Module: { HEAPF32: { buffer: { byteLength: 64 * 1048576 } }, _get_max_body_slots: () => 1 << 20 },
    weedjsEnableHostMode() {},
    weedjsDoStep(dt, subSteps, count) {
      steps.push({ dt, subSteps, steps: count, at: clock.t });
      clock.advance(stepMs);
    },
    weedjsSyncPaused() {
      steps.push({ dt: 0, paused: true, at: clock.t });
    },
    weedjsWhenModuleReady: (fn) => fn(),
    weedjsHandleInit() {
      context.weedjsOnReady({});
    },
    weedjsApplyConfig() {},
    Box2dCommandRing: nullModule(),
    Box2dQueryAabb: nullModule(),
    Box2dOverlapCircle: nullModule(),
    Box2dRayCast: nullModule(),
    Box2dCastRayAll: nullModule(),
    LiquidFunQuery: nullModule(),
    LiquidFunExtract: nullModule(),
    LiquidFunUserDataList: nullModule(),
    Box2dContactRing: nullModule(),
    Box2dMovedBodies: nullModule(),
    Box2dContactHitRing: nullModule(),
    Box2dJointBreakRing: nullModule(),
    Box2dQueryRing: nullModule(),
    // A copy made in this realm: the vm context has its own Object.prototype.
    postMessage: (message) => posted.push({ ...message }),
    // Its own console: the host silences console.log at init.
    console: Object.create(console),
    performance: { now: () => clock.t, timeOrigin: 0 },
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
  vm.runInContext('var self = globalThis;', context);
  // The constants (PHYSICS_STATS among them) and the config the physics worker loads before the host (weedjsPost.js, CR-20).
  vm.runInContext(CONSTANTS, context);
  vm.runInContext(CONFIG, context);
  vm.runInContext(HOST, context);

  const stats = new SharedArrayBuffer(PHYSICS_STATS.BUFFER_SIZE);
  const buffers = { componentData: coreComponentData(entities), physicsStats: stats };
  if (clockScale !== undefined) {
    buffers.clockData = new SharedArrayBuffer(4);
    new Float32Array(buffers.clockData)[0] = clockScale;
  }
  const send = (msg, data = {}) => context.onmessage({ data: { msg, ...data } });
  send('init', { config: { physics }, globalEntityCount: entities, buffers });
  if (!posted.some((m) => m.msg === 'workerReady')) {
    throw new Error(`the physics host did not get ready: ${JSON.stringify(posted.filter((m) => m.msg === 'error'))}`);
  }
  return { send, clock, frames, timers, steps, posted, stats: new Float32Array(stats) };
}
