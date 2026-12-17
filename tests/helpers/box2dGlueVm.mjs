/**
 * The Box2D glue (src/box2d/box2dWasm.js) run whole in a worker scope, as the browser runs a source build's physics
 * worker: named `name` (the engine's 'physics pages=N'), at `scriptUrl`. What it asks for is recorded: `fetched`, the
 * URLs it fetches (the wasm), and `imported`, the scripts it hands importScripts (none is run). With `instantiate`, its
 * fetch answers and the glue instantiates the shipped module (compiled once a process) with the imports it made, in
 * the memory its pre-js made, then runs its runtime: `ready` settles once Module.onRuntimeInitialized is called.
 * Without, the fetch never answers. `Memory` stands in for WebAssembly.Memory (a recorder: nothing committed).
 */
import fs from 'node:fs';
import vm from 'node:vm';

const BOX2D_DIR = new URL('../../src/box2d/', import.meta.url);
let glueSource = null;
let compiled = null;

export function runBox2dGlue({
  name = 'physics pages=256',
  scriptUrl = 'http://game.test/src/box2d/box2dWasm.js',
  instantiate = false,
  Memory = WebAssembly.Memory,
} = {}) {
  glueSource ??= fs.readFileSync(new URL('box2dWasm.js', BOX2D_DIR), 'utf8');
  if (instantiate) compiled ??= new WebAssembly.Module(fs.readFileSync(new URL('box2dWasm.wasm', BOX2D_DIR)));
  const fetched = [];
  const imported = [];
  const instances = [];
  let onReady;
  const ready = new Promise((resolve) => (onReady = resolve));
  const quiet = () => {};
  const webAssembly = {
    Memory,
    Module: WebAssembly.Module,
    Instance: WebAssembly.Instance,
    RuntimeError: WebAssembly.RuntimeError,
    // No streaming in this scope (as with a wrong MIME type): the glue falls back to the bytes it fetched.
    instantiateStreaming: () => Promise.reject(new Error('no streaming here')),
    instantiate: async (bytes, imports) => {
      const instance = new WebAssembly.Instance(compiled, imports);
      instances.push({ instance, imports });
      return { module: compiled, instance };
    },
  };
  const Module = { onRuntimeInitialized: () => onReady() };
  const context = vm.createContext({
    name,
    location: { href: scriptUrl },
    URL,
    WorkerGlobalScope: function WorkerGlobalScope() {},
    WebAssembly: webAssembly,
    Module,
    console: { log: quiet, info: quiet, debug: quiet, warn: quiet, error: quiet },
    performance,
    setTimeout,
    clearTimeout,
    navigator: { hardwareConcurrency: 4 },
    TextDecoder,
    addEventListener: quiet,
    postMessage: quiet,
    importScripts: (...urls) => imported.push(...urls.map(String)),
    fetch: (url) => {
      fetched.push(String(url));
      if (!instantiate) return new Promise(() => {});
      return Promise.resolve({ ok: true, url: String(url), arrayBuffer: async () => new ArrayBuffer(0) });
    },
  });
  vm.runInContext('var self = globalThis;', context);
  vm.runInContext(glueSource, context, { filename: 'box2dWasm.js' });
  return { context, Module: context.Module, fetched, imported, instances, ready };
}
