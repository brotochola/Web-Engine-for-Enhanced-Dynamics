/**
 * CR-39: the physics worker's entry (src/box2d/physicsWorker.js), run as shipped in a stand-in worker scope with the
 * real physics host behind it and a stand-in glue. Messages that come before the host is in are held and reach it in
 * order. From source the glue is box2dWasm.js beside the script, with the script's query; in the single-file bundle it
 * is the text in front of the script (self.__weedBox2dGlue), run from a blob, and the Module the host hands it
 * instantiates the wasm from the gzipped bytes there (self.__weedBox2dWasm).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ENTRY = new URL('../../src/box2d/physicsWorker.js', import.meta.url).href;
const BOX2D_DIR = fileURLToPath(new URL('../../src/box2d/', import.meta.url));

/** A glue that records the URL it ran from and the Module the host called it with; Box2D never comes. */
const FAKE_GLUE = `export default function createBox2dModule(Module) {
  globalThis.__fakeGlueCalls.push({ url: import.meta.url, Module });
  return new Promise(() => {});
}
`;

// The folder the worker's script is served from in these runs: the stand-in glue as box2dWasm.js beside it.
const servedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'weed-physics-entry-'));
fs.writeFileSync(path.join(servedDir, 'package.json'), '{"type":"module"}');
fs.writeFileSync(path.join(servedDir, 'box2dWasm.js'), FAKE_GLUE);
test.after(() => fs.rmSync(servedDir, { recursive: true, force: true }));
const SCRIPT_URL = `${pathToFileURL(path.join(servedDir, 'physicsWorker.js')).href}?v=7`;

const settle = async () => {
  for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve));
};

/**
 * Until `done()` holds, at most 5 s, then settle: the host and the glue are imported from disk, and on a cold runner
 * that takes longer than 50 turns of the loop (Linux CI, 2026-12-20: no barrier answered, the glue not yet called, and
 * a later run counting the earlier runs' glue calls as they landed).
 */
const settleUntil = async (done) => {
  const until = Date.now() + 5000;
  while (!done() && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 1));
  await settle();
};

let runs = 0;

/**
 * The entry evaluated afresh in a worker scope of its own (self): `early` messages arrive the moment it starts to
 * listen, before it has asked for the host. `glueText` and `wasmGzipB64` are what the single-file bundle puts in front
 * of the script; a blob made of the glue's text is a data: URL here (Node imports no blob:).
 */
async function startEntry({ early = [], glueText, wasmGzipB64 } = {}) {
  const scope = new EventTarget();
  const posted = [];
  const blobs = [];
  Object.assign(scope, {
    name: 'physics pages=256 mb=16',
    location: { href: SCRIPT_URL, search: '?v=7' },
    onmessage: null,
    postMessage: (message) => posted.push(message),
  });
  if (glueText !== undefined) scope.__weedBox2dGlue = glueText;
  if (wasmGzipB64 !== undefined) scope.__weedBox2dWasm = wasmGzipB64;
  // A message reaches onmessage, as in a worker (the host sets it), beside any listener.
  scope.addEventListener('message', (event) => scope.onmessage?.(event));
  const listen = scope.addEventListener.bind(scope);
  scope.addEventListener = (type, listener) => {
    listen(type, listener);
    if (type === 'message') for (const data of early.splice(0)) scope.dispatchEvent(new MessageEvent('message', { data }));
  };
  const calls = [];
  globalThis.__fakeGlueCalls = calls;
  globalThis.self = scope;
  const RealBlob = globalThis.Blob;
  const realCreateObjectURL = URL.createObjectURL;
  globalThis.Blob = class {
    constructor(parts, options) {
      this.text = parts.join('');
      this.type = options?.type;
    }
  };
  URL.createObjectURL = (blob) => {
    blobs.push(blob);
    return `data:text/javascript;base64,${Buffer.from(blob.text).toString('base64')}`;
  };
  try {
    // Its top level runs here: the glue's and the host's imports are asked for before this returns.
    await import(`${ENTRY}?run=${++runs}`);
  } finally {
    globalThis.Blob = RealBlob;
    URL.createObjectURL = realCreateObjectURL;
  }
  const send = (data) => scope.dispatchEvent(new MessageEvent('message', { data }));
  return { posted, blobs, calls, send };
}

test('messages that come before the host is in reach it in order, each once', async () => {
  const w = await startEntry({ early: [{ msg: 'barrier', id: 1 }, { msg: 'barrier', id: 2 }] });
  w.send({ msg: 'barrier', id: 3 });
  await settleUntil(() => w.calls.length > 0 && w.posted.some((m) => m.msg === 'barrierDone' && m.id === 3));
  w.send({ msg: 'barrier', id: 4 });
  assert.deepEqual(w.posted.filter((m) => m.msg === 'barrierDone').map((m) => m.id), [1, 2, 3, 4]);
  assert.equal(w.posted.filter((m) => m.msg === 'log' && m.message === 'physics_host loaded').length, 1, 'one host');
  // The entry's load marks open the host's list (posted with the prime's answer).
  w.send({ msg: 'prime', id: 5 });
  const marks = w.posted.find((m) => m.msg === 'primeDone').loadMarks.filter((x) => typeof x === 'string');
  assert.deepEqual(marks.slice(0, 4), ['worker origin', 'entry evaluated', 'host imported', 'host started']);
});

test('from source, the glue is box2dWasm.js beside the script, with its query, called with the host\'s Module', async () => {
  const w = await startEntry();
  await settleUntil(() => w.calls.length > 0);
  assert.equal(w.calls.length, 1, 'the glue called once');
  const [{ url, Module }] = w.calls;
  assert.equal(url, pathToFileURL(path.join(servedDir, 'box2dWasm.js')).href + '?v=7');
  assert.ok(fs.readdirSync(BOX2D_DIR).includes('box2dWasm.js'), 'the shipped glue has that name, its case included');
  assert.equal(w.blobs.length, 0, 'no blob');
  // The host's memory, sized from the worker's name, and its abort handler; the glue streams its own wasm.
  assert.ok(Module.wasmMemory instanceof WebAssembly.Memory);
  assert.equal(Module.wasmMemory.buffer.byteLength, 256 * 65536);
  assert.equal(typeof Module.onAbort, 'function');
  assert.equal(Module.instantiateWasm, undefined);
});

test('in the single-file bundle the glue runs from a blob of its text, and the wasm comes from the gzipped bytes', async () => {
  const tinyWasm = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
  const w = await startEntry({ glueText: FAKE_GLUE, wasmGzipB64: zlib.gzipSync(tinyWasm).toString('base64') });
  await settleUntil(() => w.calls.length > 0);
  assert.deepEqual(w.blobs.map((b) => [b.text, b.type]), [[FAKE_GLUE, 'text/javascript']]);
  assert.equal(w.calls.length, 1, 'the glue called once, and not the file beside the script');
  const [{ url, Module }] = w.calls;
  assert.match(url, /^data:text\/javascript;base64,/);
  assert.equal(typeof Module.instantiateWasm, 'function');
  const imports = {};
  const received = await new Promise((resolve) => {
    assert.deepEqual(Module.instantiateWasm(imports, (instance, module) => resolve({ instance, module })), {});
  });
  assert.ok(received.instance instanceof WebAssembly.Instance);
  assert.ok(received.module instanceof WebAssembly.Module);
});
