// WS-5: the screen pass through its scan kernel (wasm/screenScan.c, screenScanClient.js, logicWorker.js
// _scanScreenList) tells exactly what the JavaScript pass tells. One seeded world in a shared wasm memory, as the engine
// block holds it (Transform, its pose, the seen bytes, the logicScan region), 600 frames of a camera that pans, zooms,
// leaps, turns and has no words for a while; listeners exactly on each edge of the view and a float either side, NaN
// positions, spawns on and off screen, despawns and despawning slots; three types: a list past a chunk in spawn order
// (static hooks), one with holes (the instance's methods), and a meddler whose hooks move other entities and the
// camera, despawn and spawn, take ids out of a list as they run (its version moves), turn the camera and throw. Run
// without the kernel and with it, by one logic worker and by two that share the seen bytes: every hook told, in order,
// every error reported, the entities visited, and the seen bytes each frame, equal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { Transform } from '../../src/components/transform.js';
import { Camera } from '../../src/core/camera.js';
import { GameObject } from '../../src/core/gameObject.js';
import { createStaticHookTables } from '../../src/core/entityHooks.js';
import { seededRandom } from '../../src/util/utils.js';
import { logicScanBytes } from '../../src/core/logicScanLayout.js';
import { screenScanKernelOf } from '../../src/core/screenScanClient.js';
import { loadWorker } from '../bench/workerHarness.mjs';

const KERNEL = new WebAssembly.Module(readFileSync(new URL('../fixtures/wasm/screenScan.wasm', import.meta.url)));

const N = 12000;
const FRAMES = 600;
const W = 800;
const H = 600;
/** The types: [entity type, first id, end]. The meddler's pass runs first, so its hooks reach the others' entities. */
const MEDDLER = [3, 10000, 12000];
const IN_ORDER = [1, 0, 5000];
const HOLES = [2, 5000, 10000];
const TYPES = [MEDDLER, IN_ORDER, HOLES];
const typeOf = (e) => (e < 5000 ? 1 : e < 10000 ? 2 : 3);
/** Slots of the type with holes that never live (its sorted list skips them). */
const isHole = (e) => e >= 5000 && e < 10000 && e % 7 < 2;

/** The world in a fresh shared memory: Transform, its pose, the seen bytes, the logicScan region. */
function world(workers) {
  const transformBytes = Transform.getBufferSize(N);
  const total = transformBytes + N * 9 + logicScanBytes(workers) + 64 * 16;
  const pages = Math.ceil(total / 65536) + 1;
  const memory = new WebAssembly.Memory({ initial: pages, maximum: pages, shared: true });
  let at = 64;
  const place = (bytes) => {
    const byte = at;
    at = (at + bytes + 63) & ~63;
    return byte;
  };
  Transform.initializeArrays(memory.buffer, N, place(transformBytes));
  Transform.x = new Float32Array(memory.buffer, place(N * 4), N);
  Transform.y = new Float32Array(memory.buffer, place(N * 4), N);
  const seen = new Uint8Array(memory.buffer, place(N), N);
  const scanByte = place(logicScanBytes(workers));
  const camera = new Float32Array(new SharedArrayBuffer(Camera.FLOAT_COUNT * 4));
  camera[Camera.IDX_ZOOM] = 1;
  Camera.initialize(camera, W, H);
  Camera.centerOn(2000, 1500);
  return { memory, seen, scanByte, camera };
}

/** The view isOnScreen reads now. */
function view() {
  const v = Camera._drawnView();
  return { zoom: v.zoom, x: v.x, y: v.y };
}

/** A place for entity e: anywhere around the view, or exactly on one of its edges, or a float either side, or NaN. */
function place(rand, e) {
  const v = view();
  const r = rand();
  const right = Math.fround(v.x + W / v.zoom);
  const bottom = Math.fround(v.y + H / v.zoom);
  const near = (a) => {
    const b = Math.floor(rand() * 3);
    if (b === 0) return a;
    const f = new Float32Array([a]);
    const u = new Int32Array(f.buffer);
    u[0] += (a >= 0) === (b === 1) ? 1 : -1;
    return f[0];
  };
  if (r < 0.6) {
    Transform.x[e] = v.x - W / v.zoom + rand() * 3 * W / v.zoom;
    Transform.y[e] = v.y - H / v.zoom + rand() * 3 * H / v.zoom;
  } else if (r < 0.97) {
    const edge = Math.floor(rand() * 4);
    Transform.x[e] = edge === 0 ? near(Math.fround(v.x)) : edge === 1 ? near(right) : v.x + rand() * W / v.zoom;
    Transform.y[e] = edge === 2 ? near(Math.fround(v.y)) : edge === 3 ? near(bottom) : v.y + rand() * H / v.zoom;
  } else {
    Transform.x[e] = rand() < 0.5 ? NaN : Infinity;
  }
}

/**
 * The scenario with the kernel (`kernel` true) or without, by `workers` logic workers (each its slice): every hook told
 * and error reported in order, and per frame the entities visited and the seen bytes' hash.
 */
async function run(kernel, workers, versioned = true) {
  const proto = Object.getPrototypeOf(await loadWorker('logicWorker.js', 'logicWorker'));
  const { memory, seen, scanByte } = world(workers);
  const rand = seededRandom(11, 'ws5');
  const told = [];
  const counts = { calls: 0, longestWait: 0, listChanges: 0 };
  let frame = 0;
  const lists = new Map();
  const member = new Uint8Array(N);
  /** The sorted lists from who is a member (logic's processListUpdates at the frame's start), each version moved. */
  const rebuild = () => {
    for (const [type, from, to] of TYPES) {
      const ids = [];
      for (let e = from; e < to; e++) if (member[e]) ids.push(e);
      const list = lists.get(type);
      list[0] = ids.length;
      list.set(ids, 1);
      if (GameObject.typeListVersions) GameObject.typeListVersions[type]++;
    }
  };
  for (const [type, from, to] of TYPES) lists.set(type, new Uint32Array(to - from + 1));
  const spawn = (e) => {
    Transform.active[e] = 1;
    seen[e] = 0; // a spawn's: not seen on screen yet
    member[e] = 1;
    place(rand, e);
  };
  // The meddler's hooks: each draws what it does from the shared random stream (the same calls in the same order on
  // both sides, or the test fails anyway).
  const meddle = (e, kind) => {
    told.push([frame, kind, e]);
    const r = rand();
    if (r < 0.3) {
      place(rand, Math.floor(rand() * N));
    } else if (r < 0.38) {
      const victim = Math.floor(rand() * N);
      Transform.active[victim] = rand() < 0.5 ? 0 : 2;
      member[victim] = 0;
    } else if (r < 0.43) {
      // Out of its type's list at once (binary search and shift, as GameObject._removeFromTypeActiveList), version moved.
      const victim = MEDDLER[1] + Math.floor(rand() * (MEDDLER[2] - MEDDLER[1]));
      const list = lists.get(typeOf(victim));
      const count = list[0];
      let pos = -1;
      for (let k = 1; k <= count; k++) if (list[k] === victim) pos = k;
      if (pos > 0) {
        list.copyWithin(pos, pos + 1, count + 1);
        list[0] = count - 1;
        member[victim] = 0;
        Transform.active[victim] = 0;
        if (GameObject.typeListVersions) GameObject.typeListVersions[typeOf(victim)]++;
        counts.listChanges++;
      }
    } else if (r < 0.5) {
      const v = view();
      Camera.centerOn(v.x + W / (2 * v.zoom) + (rand() - 0.5) * 40, v.y + H / (2 * v.zoom) + (rand() - 0.5) * 40);
    } else if (r < 0.55) {
      const slot = Math.floor(rand() * N);
      if (!Transform.active[slot] && !isHole(slot)) spawn(slot);
    } else if (r < 0.57) {
      // A turn for the rest of the pass, one frame in 25 (else the pass would rarely reach the kernel).
      if (frame % 25 === 0) Camera.rotation = 0.25;
    } else if (r < 0.6) {
      throw new Error(`meddler ${e}`);
    }
  };
  class Meddler {
    static onScreenEnter(e) {
      meddle(e, 'enter');
    }

    static onScreenExit(e) {
      meddle(e, 'exit');
    }
  }
  class InOrder {
    static onScreenEnter(e) {
      told.push([frame, 'enter', e]);
    }

    static onScreenExit(e) {
      told.push([frame, 'exit', e]);
    }
  }
  const staticHooks = createStaticHookTables(8);
  staticHooks.onScreenEnter[1] = InOrder.onScreenEnter;
  staticHooks.onScreenExit[1] = InOrder.onScreenExit;
  staticHooks.onScreenEnter[3] = Meddler.onScreenEnter;
  staticHooks.onScreenExit[3] = Meddler.onScreenExit;
  const gameObjects = Array.from({ length: N }, (_, e) => ({
    onScreenEnter: () => told.push([frame, 'method enter', e]),
    onScreenExit: () => told.push([frame, 'method exit', e]),
  }));
  GameObject.forceProcessOnLogicWorker = null;
  GameObject.entityTypeHasForcedLogicWorker = null;
  GameObject.typeListVersions = versioned ? new Int32Array(8) : null;
  for (let e = 0; e < N; e++) {
    Transform.entityType[e] = typeOf(e);
    if (!isHole(e)) spawn(e);
  }
  rebuild();
  const instance = kernel ? new WebAssembly.Instance(KERNEL, { env: { memory } }) : null;
  const logic = Array.from({ length: workers }, (_, w) => {
    const fake = Object.create(proto);
    let k = null;
    if (instance) {
      k = screenScanKernelOf(instance.exports, memory, { logicScanByte: scanByte, entities: N }, w);
      const scan = k.scan;
      k.scan = (...args) => {
        counts.calls++;
        return scan(...args);
      };
    }
    return Object.assign(fake, {
      screenTypes: TYPES.map(([type]) => ({ activeList: lists.get(type), entityType: type, countsVisits: true, scanSkip: 0, scanWait: 1 })),
      totalLogicWorkers: workers,
      workerIndex: w,
      previousScreenVisibility: seen,
      staticHooks,
      _entityClassByType: [null, InOrder, null, Meddler],
      gameObjects,
      _makeInstance: () => assert.fail('an instance asked for'),
      _entityThrew: (error, e, where) => told.push([frame, 'threw', e, error.message, where]),
      _screenScan: k,
      _screenScanTable: -1,
      _screenScanActive: new Uint8Array(0),
      _screenScanX: new Float32Array(0),
      _screenScanY: new Float32Array(0),
      _screenScanSeen: new Uint8Array(0),
    });
  });
  const camera = Camera._data;
  const frames = [];
  for (frame = 0; frame < FRAMES; frame++) {
    // The frame's start: the lists as logic's list updates leave them, the camera's move.
    rebuild();
    Camera._data = camera;
    Camera.rotation = frame % 97 === 50 ? 0.5 : 0;
    const v = view();
    if (frame >= 200 && frame < 230) {
      // A stretch of leaps, between a view far out that holds every listener and one far away: the in-order type
      // crosses whole every frame (the scan's back-off).
      Camera.setZoom(frame & 1 ? 0.1 : 1);
      Camera.centerOn(frame & 1 ? 2000 : 1e6, 1500);
    } else if (frame === 230) {
      Camera.setZoom(1);
      Camera.centerOn(2000, 1500);
    } else {
      Camera.centerOn(v.x + W / (2 * v.zoom) + (rand() - 0.5) * 60, v.y + H / (2 * v.zoom) + (rand() - 0.5) * 60);
      if (frame % 40 === 7) Camera.setZoom(0.5 + rand() * 1.5);
    }
    for (let e = 0; e < N; e++) {
      if (isHole(e)) continue;
      const r = rand();
      if (r < 0.03) place(rand, e);
      else if (r < 0.034) {
        if (Transform.active[e]) {
          Transform.active[e] = rand() < 0.8 ? 0 : 2;
          member[e] = rand() < 0.5 ? 0 : 1; // a slot dead or despawning still in the list for a frame
        } else {
          spawn(e);
        }
      }
    }
    // A few frames without the camera's words: every entity on screen (isOnScreen), no kernel.
    if (frame % 150 === 100) Camera._data = null;
    let visited = 0;
    for (const w of logic) visited += w._runScreenTypes(Transform.active);
    let h = 0x811c9dc5;
    for (let e = 0; e < N; e++) h = Math.imul(h ^ seen[e], 0x01000193);
    frames.push([visited, h >>> 0]);
    counts.longestWait = Math.max(counts.longestWait, ...logic.map((w) => w.screenTypes[1].scanWait));
  }
  Camera._data = camera;
  return { told, frames, counts, tables: logic.map((w) => w._screenScanTable) };
}

for (const [workers, versioned] of [[1, true], [2, true], [1, false]]) {
  const what = `${workers} logic worker${workers > 1 ? 's' : ''}${versioned ? '' : ', no list versions'}`;
  test(`WS-5: the screen pass through the scan kernel tells what the JavaScript pass tells (${what})`, async () => {
    const js = await run(false, workers, versioned);
    const kinds = new Set(js.told.map((t) => t[1]));
    for (const kind of ['enter', 'exit', 'method enter', 'method exit', 'threw']) assert.ok(kinds.has(kind), `told ${kind}`);
    assert.ok(js.told.length > 2000, `hooks told (${js.told.length})`);
    assert.ok(js.counts.listChanges > 3, `lists changed inside hooks (${js.counts.listChanges})`);
    const wasm = await run(true, workers, versioned);
    assert.ok(wasm.tables.every((t) => t >= 0), `the tables written (${wasm.tables})`);
    assert.ok(wasm.counts.calls > FRAMES * 3, `the kernel scanned (${wasm.counts.calls} calls)`);
    assert.ok(wasm.counts.longestWait >= 4, `a leaping camera's chunks went through the loop (wait ${wasm.counts.longestWait})`);
    assert.equal(wasm.told.length, js.told.length, 'as many hooks told');
    for (let i = 0; i < js.told.length; i++) assert.deepEqual(wasm.told[i], js.told[i], `hook ${i}`);
    for (let f = 0; f < FRAMES; f++) assert.deepEqual(wasm.frames[f], js.frames[f], `frame ${f}: visited, seen`);
  });
}

test('WS-5: a column outside the kernel\'s memory leaves the JavaScript loop, and the table is written again when back', async () => {
  const proto = Object.getPrototypeOf(await loadWorker('logicWorker.js', 'logicWorker'));
  const { memory, seen, scanByte } = world(1);
  const instance = new WebAssembly.Instance(KERNEL, { env: { memory } });
  const fake = Object.assign(Object.create(proto), {
    previousScreenVisibility: seen,
    _screenScan: screenScanKernelOf(instance.exports, memory, { logicScanByte: scanByte, entities: N }, 0),
    _screenScanTable: -1,
    _screenScanActive: new Uint8Array(0),
    _screenScanX: new Float32Array(0),
    _screenScanY: new Float32Array(0),
    _screenScanSeen: new Uint8Array(0),
  });
  fake._bindScreenScan();
  assert.ok(fake._screenScanTable >= 0);
  const x = Transform.x;
  Transform.x = new Float32Array(N); // the pose before box2dReady binds it on Box2D's memory
  fake._bindScreenScan();
  assert.equal(fake._screenScanTable, -1, 'x in a buffer of its own');
  Transform.x = x;
  fake._bindScreenScan();
  assert.ok(fake._screenScanTable >= 0, 'bound again in the memory');
  fake.previousScreenVisibility = new Uint8Array(new SharedArrayBuffer(N));
  fake._bindScreenScan();
  assert.equal(fake._screenScanTable, -1, 'the seen bytes in a buffer of their own (no block region)');
});
