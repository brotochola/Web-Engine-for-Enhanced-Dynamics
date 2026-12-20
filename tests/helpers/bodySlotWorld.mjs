/**
 * The physics worker on the shipped WASM (physicsWorkerBodies.mjs) for the tests of how it makes, re-shapes and drains
 * bodies: with a fixture pool (compound colliders) and a chain pool when asked, the worker's warnings kept, and any
 * Box2D export a test stands in for wrapped where the worker cwraps it, before its init (a create that fails, a despawn
 * that lands while a body is being made). Each wrapper gets the export and returns what the worker calls instead.
 */
import { box2dOverlapCircleAsync } from '../../src/box2d/box2dOverlapCircle.js';
import { ChainPoints } from '../../src/core/chainPoints.js';
import { ColliderFixture } from '../../src/core/colliderFixture.js';
import { resetFreeList } from '../../src/util/atomicFreeList.js';
import { bootPhysicsBodies } from './physicsWorkerBodies.mjs';

/**
 * @param {number} n entities
 * @param {{ physics?: object, fixtures?: number, chainPoints?: number,
 *   wrap?: Record<string, (exported: Function) => Function>, onLoad?: (worker: object, options: object) => void }} [o]
 *   fixtures: the fixture pool's size (0: none); chainPoints: the chain pool's points (0: none); onLoad: more to do
 *   once the worker is loaded, before its init (it may add to the init's options)
 */
export function bootBodySlotWorld(n, { physics = {}, fixtures = 0, chainPoints = 0, wrap = {}, onLoad = null } = {}) {
  const options = { physics: { gravity: { x: 0, y: 0 }, ...physics } };
  if (fixtures > 0) {
    const data = new SharedArrayBuffer(ColliderFixture.getBufferSize(fixtures, n));
    ColliderFixture.initializeArrays(data, fixtures, n);
    const freeList = new Uint16Array(new SharedArrayBuffer(fixtures * 2));
    const freeListTop = new Int32Array(new SharedArrayBuffer(8));
    resetFreeList(freeListTop, freeList, fixtures, 1);
    ColliderFixture.initialize(fixtures);
    ColliderFixture.initializeFreeList(freeList.buffer, freeListTop.buffer);
    options.fixtures = {
      enabled: true, maxFixturePoolSize: fixtures, entityIdWidth: 16, entityCount: n, data, dataByte: 0,
    };
  }
  if (chainPoints > 0) {
    const data = new SharedArrayBuffer(ChainPoints.getBufferSize(chainPoints, n));
    ChainPoints.initializeArrays(data, chainPoints, n);
    options.chains = {
      enabled: true, maxChainPoints: chainPoints, entityCount: n, lengthUnitsPerMeter: 100, data, dataByte: 0,
    };
  }
  const w = bootPhysicsBodies(n, options, (worker) => {
    const Module = worker.context.Module;
    const cwrap = Module.cwrap;
    Module.cwrap = (name, ...rest) => {
      const exported = cwrap(name, ...rest);
      return wrap[name] ? wrap[name](exported) : exported;
    };
    if (onLoad) onLoad(worker, options);
  });
  const warnings = [];
  w.scope.globals.console.warn = (...args) => warnings.push(args);
  return {
    ...w,
    options,
    /** What the worker passed to console.warn, a list of arguments a call. */
    warnings,
    /** The calls of export `name` recorded from `since` (an index into wasmCalls) on, their arguments after the name. */
    calls: (name, since = 0) => w.wasmCalls.slice(since).filter((call) => call[0] === name).map((call) => call.slice(1)),
    /** The entities a circle query at (x, y) of radius r finds in the world now, asked as a logic worker asks. */
    async overlap(x, y, r) {
      const out = new Int32Array(64);
      const asked = box2dOverlapCircleAsync(x, y, r, out, { categoryBits: 0xffffffff, maskBits: 0xffffffff });
      w.context.weedjsServiceQueries();
      const count = await asked;
      return Array.from(out.subarray(0, Math.min(count, out.length))).sort((a, b) => a - b);
    },
  };
}
