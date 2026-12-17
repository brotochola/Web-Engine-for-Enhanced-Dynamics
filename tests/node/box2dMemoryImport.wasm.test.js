/**
 * The shipped Box2D build takes its memory from the engine (BM-5, docs/internal/BOX2D_MEMORY_PLAN.md):
 * the module imports a shared memory of 256 to 32768 pages; the physics host (physicsHost.js, its bm6-memory block)
 * creates it from the physics worker's name with initial === maximum, so it never grows, and hands it to the glue
 * (Module.wasmMemory, a build with -sIMPORTED_MEMORY). Not a speed claim.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readWasmStructure } from '../../scripts/wasmKernelRules.mjs';
import { instantiateBox2dWasm } from '../helpers/box2dWasmInstance.mjs';
import { startHostInNode } from '../helpers/physicsHostInNode.mjs';
import { loadPhysicsHost } from '../helpers/physicsHostPayload.mjs';
import { NO_MEMORY_WEBASSEMBLY } from '../helpers/physicsHostVm.mjs';
import createBox2dModule from '../../src/box2d/box2dWasm.js';

const BOX2D_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src/box2d');
const glue = fs.readFileSync(path.join(BOX2D_DIR, 'box2dWasm.js'), 'utf8');

test('the module imports one shared memory of 256 to 32768 pages', () => {
  const { imports } = readWasmStructure(fs.readFileSync(path.join(BOX2D_DIR, 'box2dWasm.wasm')));
  const memories = imports.filter((i) => i.kind === 'memory');
  assert.equal(memories.length, 1);
  assert.deepEqual(memories[0].limits, { min: 256, max: 32768, shared: true, memory64: false });
});

test('a 64 MB memory links, and a world boots and steps in it', () => {
  const { memory, fn } = instantiateBox2dWasm(['create_world', 'weedjs_memory_peak_bytes'], { pages: 1024 });
  assert.equal(memory.buffer.byteLength, 64 * 1024 * 1024);
  const worldId = fn('create_world')(0, 0, 1, 30, 0.7, 3, 4000, 1);
  assert.ok(worldId, 'create_world failed');
  assert.ok(fn('bind_game_buffers')(64), 'bind_game_buffers failed');
  const slot = fn('create_body_box')(
    worldId, 1, 0, 0, 0, 0.5, 0.5, 0, 0, 1, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 1, 0xffffffff, 0, 0, -1,
  );
  assert.ok(slot >= 0, `create_body_box failed: ${slot}`);
  fn('step_world')(worldId, 1 / 60, 4);
  const peak = fn('weedjs_memory_peak_bytes')() >>> 0;
  assert.ok(peak > 0 && peak <= memory.buffer.byteLength, `peak ${peak}`);
});

/**
 * The physics host started under worker name `name` (physicsHostPayload.mjs), its WebAssembly.Memory a recorder that
 * reserves nothing: what the host asked it for, and the host.
 */
function hostMemory(name, { memoryThrows = false } = {}) {
  const created = [];
  class FakeMemory {
    constructor(descriptor) {
      if (memoryThrows) throw new RangeError('WebAssembly.Memory(): could not allocate memory');
      this.descriptor = descriptor;
      created.push(descriptor);
    }
  }
  const host = loadPhysicsHost({ name, globals: { WebAssembly: { ...NO_MEMORY_WEBASSEMBLY, Memory: FakeMemory } } });
  return { created, host };
}

test('the host sizes the memory from the worker name, initial === maximum', () => {
  const { created, host } = hostMemory('physics pages=1024');
  assert.deepEqual(created, [{ initial: 1024, maximum: 1024, shared: true }]);
  assert.equal(host.Module.wasmMemory.descriptor, created[0], 'the glue is handed that memory');
  // Without pages in the name: 512 MB.
  for (const name of ['', 'physics']) assert.deepEqual(hostMemory(name).created, [{ initial: 8192, maximum: 8192, shared: true }]);
  // createPhysicsWorker's name since the out-of-memory message names the set size: pages= is still the memory.
  assert.deepEqual(hostMemory('physics pages=768 mb=16').created, [{ initial: 768, maximum: 768, shared: true }]);
});

test('the host hands the glue a shared memory of the size its name asks for, which cannot grow', () => {
  const { Module } = startHostInNode({ name: 'physics pages=256 mb=16' });
  assert.ok(Module.wasmMemory instanceof WebAssembly.Memory);
  assert.ok(Module.wasmMemory.buffer instanceof SharedArrayBuffer);
  assert.equal(Module.wasmMemory.buffer.byteLength, 16 * 1024 * 1024);
  assert.throws(() => Module.wasmMemory.grow(1), RangeError, 'its maximum is its initial size');
});

test('a size out of range, or a memory the browser refuses, stops the worker with the key named', async () => {
  for (const [name, message] of [
    ['physics pages=100', /100 pages is outside 256\.\.32768 \(physics\.wasmMemoryMB/],
    ['physics pages=40000', /outside 256\.\.32768/],
  ]) {
    let glueCalled = false;
    const { posted } = startHostInNode({ name, factory: Promise.resolve(() => (glueCalled = true)) });
    const errors = posted.filter((m) => m.msg === 'error');
    assert.equal(errors.length, 1, name);
    assert.equal(errors[0].title, 'Box2D memory');
    assert.match(errors[0].message, message);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(glueCalled, false, `${name}: Box2D started without its memory`);
  }
  const refused = hostMemory('physics pages=1024', { memoryThrows: true }).host.messages('error');
  assert.equal(refused.length, 1);
  assert.equal(refused[0].title, 'Box2D memory');
  assert.match(refused[0].message, /could not reserve 64 MB \(physics\.wasmMemoryMB\)/);
});

/** The glue's factory as the host calls it, the wasm instantiated by us: the imports it hands the module. */
async function glueImports(Module) {
  let imports = null;
  createBox2dModule({
    ...Module,
    printErr() {},
    instantiateWasm(given) {
      imports = given;
      return {};
    },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(imports, 'the glue never asked for its wasm');
  return imports;
}

/** The glue's name for each import (`b: _emscripten_get_now`: minified letters). */
const importLetter = Object.fromEntries([...glue.matchAll(/\/\*\* @export \*\/ (\w+): (\w+)/g)].map((m) => [m[2], m[1]]));

test('the glue takes Module.wasmMemory: it is the memory the module imports', async () => {
  const memory = new WebAssembly.Memory({ initial: 256, maximum: 256, shared: true });
  const imports = await glueImports({ wasmMemory: memory });
  const memories = Object.values(imports).flatMap((m) => Object.values(m)).filter((v) => v instanceof WebAssembly.Memory);
  assert.deepEqual(memories, [memory]);
});

test('running out aborts with "OOM" instead of returning NULL', async () => {
  const memory = new WebAssembly.Memory({ initial: 256, maximum: 256, shared: true });
  const aborts = [];
  const imports = await glueImports({ wasmMemory: memory, onAbort: (what) => aborts.push(what) });
  const resizeHeap = Object.values(imports)[0][importLetter._emscripten_resize_heap];
  assert.equal(typeof resizeHeap, 'function', 'no _emscripten_resize_heap import');
  // Box2D's malloc asks for 32 MB of a memory that cannot grow.
  assert.throws(() => resizeHeap(32 * 1024 * 1024), /Aborted\(OOM\)/);
  assert.deepEqual(aborts, ['OOM'], 'the host\'s onAbort hears it');
  assert.equal(memory.buffer.byteLength, 16 * 1024 * 1024);
});
