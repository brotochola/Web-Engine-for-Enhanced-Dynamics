import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { buildBox2dWorkerSource } from '../../scripts/buildBundle.js';
import { LiquidFun } from '../../src/core/liquidFun.js';
import { bindCommandRing } from '../../src/box2d/box2dCommandRing.js';
import { liquidFunRenderByteSize } from '../../src/render/liquidFunRender.js';
import { liquidFunGroupsByteSize } from '../../src/util/liquidFunGroups.js';
import { loadPhysicsHost, physicsInitInBox2d } from '../helpers/physicsHostPayload.mjs';
import { loadPhysicsWorker } from '../helpers/physicsWorkerVm.mjs';
import { runBox2dGlue } from '../helpers/box2dGlueVm.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const box2dDir = join(root, 'src', 'box2d');

// A server with case-sensitive paths 404s a name that only matches in another case; Windows and Node's fs do not.
function assertExactCaseFiles(dir, names, label) {
  const listed = new Set(readdirSync(dir));
  for (const name of names) {
    const similar = [...listed].filter((n) => n.toLowerCase() === name.toLowerCase());
    assert.ok(
      listed.has(name),
      `${label} importScripts("${name}") — no exact-case file in src/box2d (similar: ${similar.join(', ') || 'none'})`,
    );
  }
}

test('weedjsPost.js loads its siblings by their exact-case names', () => {
  const { loaded } = loadPhysicsHost();
  const siblings = loaded.slice(1, loaded.indexOf('physicsHostImpl.js'));
  assert.ok(siblings.includes('box2dRayCastImpl.js'), 'the ray cast service loads');
  assert.ok(siblings.includes('liquidFunQueryImpl.js'), 'the LiquidFun query service loads');
  assertExactCaseFiles(box2dDir, loaded, 'weedjsPost.js');
});

test('the bundled physics worker runs the scripts the source worker runs, from its own strings, requesting none', () => {
  // A sibling the build does not embed would be fetched by URL from a blob worker, which has no folder (the drift bug).
  const blobs = new Map();
  const ran = [];
  const requested = [];
  class FakeURL extends URL {
    static createObjectURL(blob) {
      const url = `blob:https://game.test/${blobs.size}`;
      blobs.set(url, blob.text);
      return url;
    }
  }
  const quiet = () => {};
  const webAssembly = Object.create(WebAssembly);
  webAssembly.instantiateStreaming = () => new Promise(() => {});
  webAssembly.instantiate = () => new Promise(() => {});
  const context = vm.createContext({
    name: 'physics pages=256',
    location: { href: 'https://game.test/dist/files/x/box2d/box2dWasm.js' },
    WorkerGlobalScope: function WorkerGlobalScope() {},
    WebAssembly: webAssembly,
    URL: FakeURL,
    Blob: class {
      constructor(parts) {
        this.text = parts.join('');
      }
    },
    fetch: () => new Promise(() => {}),
    console: { log: quiet, info: quiet, warn: quiet, error: quiet, debug: quiet },
    performance,
    navigator: { hardwareConcurrency: 4 },
    TextDecoder,
    addEventListener: quiet,
    postMessage: quiet,
  });
  context.self = context;
  context.importScripts = (...urls) => {
    for (const url of urls) {
      if (!blobs.has(url)) {
        requested.push(url);
        continue;
      }
      ran.push(blobs.get(url));
      vm.runInContext(blobs.get(url), context);
    }
  };
  vm.runInContext(buildBox2dWorkerSource({ embedWasm: false }), context);
  assert.deepEqual(requested, []);
  const { loaded } = loadPhysicsHost();
  assert.equal(ran.length, loaded.length);
  ran.forEach((text, i) => assert.ok(text === readFileSync(join(box2dDir, loaded[i]), 'utf8'), `script ${i} is ${loaded[i]}`));
  assert.equal(typeof context.onmessage, 'function', 'the host listens');
});

test("box2dReady's liquidFunHeap lets the scene read each particle's group, user data and colour", () => {
  const worker = loadPhysicsWorker();
  const maxCount = 2000;
  worker.send(physicsInitInBox2d(worker, 4, {
    physics: { gravity: { x: 0, y: 0 }, liquidFun: { enabled: true, maxCount, radius: 10 } },
    buffers: {
      liquidFunRender: new SharedArrayBuffer(liquidFunRenderByteSize(maxCount)),
      liquidFunGroups: new SharedArrayBuffer(liquidFunGroupsByteSize()),
    },
  }));
  const ready = worker.posted.find((m) => m.msg === 'box2dReady');
  assert.ok(ready?.liquidFunHeap, 'the worker booted with LiquidFun');
  try {
    bindCommandRing(ready.commandSab);
    LiquidFun.bindHeapPose(ready.liquidFunHeap);
    LiquidFun.createParticleBox({
      posX: 100, posY: 200, halfWidth: 20, halfHeight: 20, trackGroup: true, userData: 0xabc, color: 0x11223344,
    });
    worker.send({ msg: 'step', deltaTime: 1000 / 60, id: 1 });
    const views = LiquidFun.getViews();
    const count = views.count[0];
    assert.ok(count > 0, 'particles were made');
    assert.ok(views.groupIndex[0] >= 0, 'the box is a group');
    for (let i = 0; i < count; i++) {
      assert.equal(views.userData[i], 0xabc);
      assert.equal(views.color[i], 0x11223344);
      assert.equal(views.groupIndex[i], views.groupIndex[0]);
    }
  } finally {
    LiquidFun.unbindSabs();
    bindCommandRing(null);
  }
});

test('box2dWasm.js loads exact-case siblings and its wasm from beside the script', () => {
  const listed = readdirSync(box2dDir);
  assert.ok(listed.includes('box2dWasm.js'), 'missing box2dWasm.js');
  assert.equal(
    listed.includes('box2d_wasm.js'),
    false,
    'leftover box2d_wasm.js — C Weed build must emit box2dWasm.js only',
  );
  const scriptUrl = 'http://game.test/src/box2d/box2dWasm.js';
  const { imported, fetched } = runBox2dGlue({ scriptUrl });
  assert.deepEqual(imported, ['weedjsPost.js', 'physicsHostImpl.js']);
  assertExactCaseFiles(box2dDir, imported, 'box2dWasm.js');
  assert.deepEqual(fetched, [new URL('box2dWasm.wasm', scriptUrl).href]);
  assertExactCaseFiles(box2dDir, ['box2dWasm.wasm'], 'box2dWasm.js');
});
