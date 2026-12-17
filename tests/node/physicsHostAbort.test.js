import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// BM-8 (docs/internal/BOX2D_MEMORY_PLAN.md). When Box2D runs out of memory (the memory never grows),
// the glue aborts with "OOM" and calls Module.onAbort. The physics host turns that into the scene's
// fatal error, naming physics.wasmMemoryMB, stops its loop, and stops calling into the dead module.

const host = readFileSync(new URL('../../src/box2d/physicsHostImpl.js', import.meta.url), 'utf8');
const constants = readFileSync(new URL('../../src/box2d/box2dConstantsImpl.js', import.meta.url), 'utf8');

/** The fatal error's text when the glue aborts with `what` in a worker named `name` with a heap of `heapMB`. */
function abortMessage(what, { name, heapMB }) {
  const { context, posted } = loadHost({ name, heapMB });
  context.Module.onAbort(what);
  const errors = posted().filter((m) => m.msg === 'error');
  assert.equal(errors.length, 1);
  return errors[0].message;
}

test('the message names the key and the size for "OOM", and passes other aborts through', () => {
  assert.match(abortMessage('OOM', { name: 'physics pages=1024', heapMB: 64 }),
    /^Box2D ran out of memory: physics\.wasmMemoryMB is 64 MB\. Raise/);
  // Phase 4: the memory holds the engine's block too, so it names the value the scene set (the worker's mb=).
  assert.match(abortMessage('OOM', { name: 'physics pages=768 mb=16', heapMB: 48 }),
    /^Box2D ran out of memory: physics\.wasmMemoryMB is 16 MB \(48 MB with the engine's block in the same memory\)\. Raise/);
  assert.match(abortMessage('OOM', { name: 'physics pages=1024 mb=64', heapMB: 64 }), /physics\.wasmMemoryMB is 64 MB\. Raise/);
  assert.equal(abortMessage('Assertion failed', { name: 'physics pages=1024', heapMB: 64 }), 'Box2D aborted: Assertion failed');
});

function loadHost({ name = 'physics pages=1024', heapMB = 64 } = {}) {
  const posted = [];
  let steps = 0;
  const context = vm.createContext({
    name,
    Module: { HEAPF32: { buffer: { byteLength: heapMB * 1048576 } } },
    weedjsEnableHostMode() {},
    weedjsDoStep() {
      steps++;
    },
    WeedPhysicsConfig: { PHYSICS_SIM_DEFAULTS: {}, validatePhysicsConfig: (current, next) => next },
    // A copy made in this realm: the vm context has its own Object.prototype.
    postMessage: (message) => posted.push({ ...message }),
    console,
    performance,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  });
  vm.runInContext('var self = globalThis;', context);
  // The constants (PHYSICS_STATS among them) the physics worker loads before the host (weedjsPost.js, CR-20).
  vm.runInContext(constants, context);
  vm.runInContext(host, context);
  return { context, posted: () => posted.filter((m) => m.msg !== 'log'), steps: () => steps };
}

test('onAbort is set when the host loads, so helper threads started later proxy theirs to it', () => {
  const { context } = loadHost();
  assert.equal(typeof context.Module.onAbort, 'function');
  assert.ok(Object.keys(context.Module).includes('onAbort'), 'Emscripten passes only enumerable handlers');
});

test('an out-of-memory abort posts one fatal error and the host stops calling Box2D', () => {
  const { context, posted, steps } = loadHost();
  context.Module.onAbort('OOM');
  context.Module.onAbort('OOM');
  const errors = posted().filter((m) => m.msg === 'error');
  assert.equal(errors.length, 1);
  assert.equal(errors[0].title, 'Box2D stopped');
  assert.match(errors[0].message, /physics\.wasmMemoryMB is 64 MB/);

  context.onmessage({ data: { msg: 'start' } });
  context.onmessage({ data: { msg: 'step', deltaTime: 16, id: 3 } });
  assert.equal(steps(), 0, 'the dead module was stepped');
  context.onmessage({ data: { msg: 'barrier', id: 7 } });
  assert.deepEqual(
    posted().filter((m) => m.msg !== 'error'),
    [{ msg: 'barrierDone', id: 7 }],
  );
});

test('with the engine block in Box2D\'s memory, the fatal error names physics.wasmMemoryMB as the scene set it', () => {
  // createPhysicsWorker's name for wasmMemoryMB 16 grown by a 31 MB block: 48 MB of memory.
  const { context, posted } = loadHost({ name: 'physics pages=768 mb=16', heapMB: 48 });
  context.Module.onAbort('OOM');
  const errors = posted().filter((m) => m.msg === 'error');
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /physics\.wasmMemoryMB is 16 MB \(48 MB with the engine's block/);
});
