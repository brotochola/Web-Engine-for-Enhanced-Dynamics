// WS-6: the .lpc step-event pass through its scan kernel (wasm/animScan.c lpc_event_scan, animScanClient.js,
// logicWorker.js _scanEvents and _lpcEventsNext, LpcAnimComponent eventNext and the setters that reset it) tells exactly
// the events the JavaScript pass tells, in the same order, and leaves the same told state (eventStart, eventUnits) every
// frame. One seeded world in a shared wasm memory, as the engine block holds it (Transform, LpcAnimComponent, the
// logicScan region): characters of four assets (a footfall walk and its eventless twin; a walk with an intro and a shot
// played once; an action whose four directions differ in step times and events; m01 from demos/img/lpc), in a list in
// order, a shuffled one and a decimated type's buckets. 3 000 frames of a clock that steps 0, 1, 16, 17 or 33 ms and now
// and then jumps seconds; each frame some characters get one of: play (another action, the same, a loop flag or none),
// setFacing (a turn: the clip changes, the clock stays), pause, resume, setPlaybackRate (a change under 1/64 too, 0 and
// negative), setAsset (an action the character lacks too), a despawn and a respawn into the same slot, the component
// switched off and on. The game's onAnimationEvent does one of those to another character of its type, later in the
// list too. Run without the kernel and with it, by one logic worker (the plain form) and by two (the compare-exchange
// form; between their scans two entries of each list swap, so a character is seen by both or by none that frame).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { Transform } from '../../src/components/transform.js';
import { LpcAnimComponent } from '../../src/components/lpcAnimComponent.js';
import { AdobeAnimRegistry } from '../../src/core/adobeAnimRegistry.js';
import { lpcPieceAsset } from '../../src/core/animationClips.js';
import { decodeLpc } from '../../src/core/lpcFile.js';
import { resetSpawnRows } from '../../src/core/spawnRows.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { createStaticHookTables } from '../../src/core/entityHooks.js';
import { seededRandom } from '../../src/util/utils.js';
import { logicScanBytes } from '../../src/core/logicScanLayout.js';
import { animScanKernelOf } from '../../src/core/animScanClient.js';
import { loadWorker } from '../bench/workerHarness.mjs';

const KERNEL = new WebAssembly.Module(readFileSync(new URL('../fixtures/wasm/animScan.wasm', import.meta.url)));
const M01 = (await decodeLpc(readFileSync(new URL('../../demos/img/lpc/m01.lpc', import.meta.url)))).doc;

/** The types: a list in order, a shuffled list, a decimated type's two buckets (one in order, one shuffled). */
const ORDERED = [0, 48];
const SHUFFLED = [48, 80];
const BUCKETED = [80, 112];
const GROUPS = [ORDERED, SHUFFLED, BUCKETED];
const N = 112;
const FRAMES = 3000;

/** The actions each asset's characters are given. */
const ACTIONS = {
  walker: ['walk', 'stroll'],
  mini: ['walk', 'shoot'],
  turny: ['strike', 'guard'],
  m01: ['walk', 'm16_shoot', 'baton_strike', 'hands_up', 'die_shot_gut', 'shotgun_shoot', 'cower'],
};
const ASSETS = Object.keys(ACTIONS);

const four = (steps) => ({ up: steps, left: steps, down: steps, right: steps });

function registerAssets() {
  AdobeAnimRegistry.clearForSceneUnload();
  const doc = (name, frameNames, actions) => lpcPieceAsset(name, {
    format: 'lpc-extended', version: 4, meta: {}, pieces: {},
    frames: Object.fromEntries(frameNames.map((f) => [f, { layers: [] }])), actions,
  });
  const walk = (events) => Array.from({ length: 8 }, (_, i) => ({ f: `w${i}`, t: 125, ...(events && (i === 1 || i === 5) ? { events: ['step'] } : {}) }));
  AdobeAnimRegistry.register('walker', doc('walker', ['w0', 'w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w7'], {
    walk: { loop: true, directions: four(walk(true)) },
    stroll: { loop: true, directions: four(walk(false)) },
  }));
  AdobeAnimRegistry.register('mini', doc('mini', ['a', 'b', 'c'], {
    walk: { loop: true, loopFrom: 1, directions: four([{ f: 'a', t: 100, events: ['start'] }, { f: 'b', t: 100, events: ['step'] }, { f: 'c', t: 100 }]) },
    shoot: { loop: false, directions: four([{ f: 'a', t: 100, events: ['fire'] }, { f: 'b', t: 50 }, { f: 'c', t: 50, events: ['eject'] }]) },
  }));
  // Four directions whose steps differ in times and events (as m01's baton_strike: 'hit' at 230 ms up, 270 ms left).
  AdobeAnimRegistry.register('turny', doc('turny', ['a', 'b', 'c'], {
    strike: {
      loop: false,
      directions: {
        up: [{ f: 'a', t: 100 }, { f: 'b', t: 130, events: ['hit'] }, { f: 'c', t: 100 }],
        left: [{ f: 'a', t: 100 }, { f: 'b', t: 170, events: ['hit'] }, { f: 'c', t: 60 }],
        down: [{ f: 'a', t: 90, events: ['wind'] }, { f: 'b', t: 140 }, { f: 'c', t: 100, events: ['hit'] }],
        right: [{ f: 'a', t: 200 }, { f: 'b', t: 30 }],
      },
    },
    guard: {
      loop: true,
      directions: {
        up: [{ f: 'a', t: 40, events: ['tap'] }, { f: 'b', t: 40 }],
        left: [{ f: 'a', t: 40 }, { f: 'b', t: 40 }],
        down: [{ f: 'a', t: 20 }, { f: 'b', t: 60, events: ['tap'] }, { f: 'c', t: 20, events: ['tock'] }],
        right: [{ f: 'a', t: 80, events: ['tap'] }],
      },
    },
  }));
  AdobeAnimRegistry.register('m01', lpcPieceAsset('m01', M01));
}

/** The world in a fresh shared memory (`workers` logicScan slices); the region's byte. */
function world(workers) {
  const sizes = [Transform, LpcAnimComponent].map((C) => C.getBufferSize(N));
  const total = sizes[0] + sizes[1] + logicScanBytes(workers) + 64 * 8;
  const pages = Math.ceil(total / 65536) + 1;
  const memory = new WebAssembly.Memory({ initial: pages, maximum: pages, shared: true });
  let at = 64;
  const place = (bytes) => {
    const byte = at;
    at = (at + bytes + 63) & ~63;
    return byte;
  };
  Transform.initializeArrays(memory.buffer, N, place(sizes[0]));
  // The pose physics binds (box2dHotFields.js), which the spawn's row reset writes.
  for (const k of ['x', 'y', 'rotation']) Transform[k] = new Float32Array(N);
  LpcAnimComponent.initializeArrays(memory.buffer, N, place(sizes[1]));
  const scanByte = place(logicScanBytes(workers));
  Transform.entityType.fill(0);
  Time.bind(new SharedArrayBuffer(CLOCK_BYTES));
  Time._setSimNow(1000);
  registerAssets();
  return { memory, scanByte };
}

const pick = (rand, list) => list[Math.floor(rand() * list.length)];

/** Entity i as spawned into its slot (the engine's row reset), a character playing one of its asset's actions. */
function spawn(i, rand) {
  resetSpawnRows(i, { lpcAnimComponent: true });
  Transform.active[i] = 1;
  const asset = pick(rand, ASSETS);
  LpcAnimComponent.setAsset(i, asset, pick(rand, ACTIONS[asset]), { playbackRate: 0.8 + rand() * 0.4 });
}

/** Characters whose rate is written by hand after the frame's scans (change); the next frame then keeps the clock. */
const handRate = [];

/** One change to entity i: what a game's tick or hook does to a character. */
function change(i, rand) {
  const L = LpcAnimComponent;
  const asset = AdobeAnimRegistry.getAsset(L.assetId[i]);
  const actions = asset !== null ? ACTIONS[asset.name] : ACTIONS.walker;
  const r = rand();
  if (r < 0.22) {
    const loop = rand();
    L.play(i, pick(rand, actions), loop < 0.5 ? undefined : loop < 0.75);
  } else if (r < 0.3) {
    // The action it plays, again (a game that calls play every tick), now and then with a loop flag.
    const name = asset !== null && asset.lpcActions ? asset.lpcActions[L.actionId[i]] : undefined;
    if (name !== undefined) L.play(i, name, rand() < 0.5 ? undefined : rand() < 0.5);
  } else if (r < 0.5) L.setFacing(i, rand() * Math.PI * 2);
  else if (r < 0.56) L.pause(i);
  else if (r < 0.62) L.resume(i);
  else if (r < 0.72) L.setPlaybackRate(i, pick(rand, [1, 0.5, 2, 1.005, 0.999, 0, -1, 1.3]));
  else if (r < 0.82) {
    const name = pick(rand, ASSETS);
    L.setAsset(i, name, rand() < 0.1 ? 'no_such_action' : pick(rand, ACTIONS[name]), { playbackRate: 0.8 + rand() * 0.4 });
  } else if (r < 0.88) {
    if (Transform.active[i] === 0) spawn(i, rand);
    else Transform.active[i] = 0;
  } else if (r < 0.92) L.active[i] = L.active[i] ? 0 : 1;
  else if (r < 0.95) {
    L.play(i, pick(rand, actions), true);
  } else if (r < 0.97) {
    // A rate written by hand past any the setters make: its clock reads the last unit, and NaN (0 · Infinity) at its
    // start. Now (a fresh one), or after the frame's scans (a settled one: the next frame comes at the same ms).
    L.play(i, pick(rand, actions));
    if (rand() < 0.5) L.animationRate[i] = Infinity;
    else handRate.push(i);
  } else if (Transform.active[i] === 0) spawn(i, rand);
}

/** The step between frames: 0, 1, 16, 17 or 33 ms, now and then 1 to 5 s. */
function clockStep(rand) {
  const r = rand();
  if (r < 0.1) return 0;
  if (r < 0.18) return 1;
  if (r < 0.6) return 16;
  if (r < 0.9) return 17;
  if (r < 0.985) return 33;
  return 1000 + Math.floor(rand() * 4000);
}

/** FNV-1a of a typed array's bytes. */
function hash(view) {
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 0x01000193);
  return h >>> 0;
}

/** Two long lists equal, or the first place they differ. */
function sameList(got, want, what) {
  const n = Math.max(got.length, want.length);
  let i = 0;
  while (i < n && got[i] === want[i]) i++;
  assert.ok(i === n, `${what}: first difference at ${i} of ${want.length}: ${JSON.stringify(got.slice(i, i + 3))} against ${JSON.stringify(want.slice(i, i + 3))}`);
}

const range = ([a, b]) => Array.from({ length: b - a }, (_, k) => a + k);

function shuffled(ids, rand) {
  const a = ids.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function activeList(ids) {
  const list = new Uint32Array(ids.length + 1);
  list[0] = ids.length;
  list.set(ids, 1);
  return list;
}

/**
 * The scenario by `workers` logic workers (1 or 2), with the kernel or without: every frame's told state, the events
 * heard in order, the kernel's calls.
 */
async function run(workers, withKernel) {
  const logic = await loadWorker('logicWorker.js', 'logicWorker');
  const { memory, scanByte } = world(workers);
  const rand = seededRandom(21, 'ws6');
  const hookRand = seededRandom(22, 'ws6-hook');
  const order = seededRandom(23, 'ws6-order');
  const swaps = seededRandom(24, 'ws6-swaps');
  const warn = console.warn;
  console.warn = () => {};
  try {
    for (let i = 0; i < N; i++) spawn(i, rand);
    const bucketIds = range(BUCKETED);
    const decimated = {
      tickInterval: 2,
      _bucketFrame: -1,
      _buckets: [Uint32Array.from(bucketIds.filter((_, k) => k % 2 === 0)), Uint32Array.from(shuffled(bucketIds.filter((_, k) => k % 2 === 1), order))],
      _bucketCounts: Int32Array.of(Math.ceil(bucketIds.length / 2), Math.floor(bucketIds.length / 2)),
    };
    const type = (ids, dec = null) => ({
      activeList: activeList(ids), entityType: 0, decimated: dec, adobe: false, lpc: true, end: false, events: true,
      scanSkip: 0, scanWait: 1,
    });
    const types = [type(range(ORDERED)), type(shuffled(range(SHUFFLED), order)), type([], decimated)];
    const heard = [];
    let frame = 0;
    const counts = { calls: 0, survivors: 0, shared: 0 };
    const instance = withKernel ? new WebAssembly.Instance(KERNEL, { env: { memory } }) : null;
    const objects = Array.from({ length: N }, (_, i) => ({
      onAnimationEvent: (name) => {
        heard.push(`${frame}:${i}:${name}`);
        // The game's code changes another character of the type: one event in three.
        if (hookRand() < 0.35) {
          const [a, b] = GROUPS.find(([lo, hi]) => i >= lo && i < hi);
          change(a + Math.floor(hookRand() * (b - a)), hookRand);
        }
      },
    }));
    const fakes = [];
    for (let w = 0; w < workers; w++) {
      const fake = Object.create(Object.getPrototypeOf(logic));
      let kernel = null;
      if (withKernel) {
        kernel = animScanKernelOf(instance.exports, memory, { logicScanByte: scanByte, entities: N }, w);
        for (const key of ['eventScan', 'eventScanShared']) {
          const scan = kernel[key];
          kernel[key] = (table, first, last, now) => {
            const at = scan(table, first, last, now);
            counts.calls++;
            if (at < last) counts.survivors++;
            if (key === 'eventScanShared') counts.shared++;
            return at;
          };
        }
      }
      Object.assign(fake, {
        animEndTypes: types,
        animEndListenerByType: Uint8Array.of(0),
        totalLogicWorkers: workers,
        workerIndex: w,
        gameObjects: objects,
        staticHooks: createStaticHookTables(256),
        _entityClassByType: [],
        _entityThrew: (error) => assert.fail(error),
        _animScan: kernel,
        _animScanTables: new Int32Array([-1, -1, -1, -1]),
        _animScanActive: new Uint8Array(0),
        _animScanSprite: new Uint8Array(0),
        _animScanAdobe: new Uint8Array(0),
        _animScanLpc: new Uint8Array(0),
      });
      fakes.push(fake);
    }
    const frames = [];
    handRate.length = 0;
    let holdClock = false;
    let now = 1000;
    for (let f = 0; f < FRAMES; f++) {
      frame = f;
      now += holdClock ? 0 : clockStep(rand);
      Time._setSimNow(now);
      for (let i = 0; i < N; i++) if (rand() < 0.015) change(i, rand);
      decimated._bucketFrame = f;
      fakes[0]._scanAnimationEnds(f);
      for (let w = 1; w < workers; w++) {
        // Between the workers' scans, two entries of each list swap: one the first worker scanned, one it did not.
        for (const t of types) {
          const list = t.activeList;
          const count = list[0];
          const half = count >> 1;
          if (half === 0) continue;
          const a = 1 + Math.floor(swaps() * half);
          const b = 1 + half + Math.floor(swaps() * (count - half));
          [list[a], list[b]] = [list[b], list[a]];
        }
        fakes[w]._scanAnimationEnds(f);
      }
      for (const i of handRate) LpcAnimComponent.animationRate[i] = Infinity;
      holdClock = handRate.length > 0;
      handRate.length = 0;
      frames.push([hash(LpcAnimComponent.eventStart), hash(LpcAnimComponent.eventUnits)]);
    }
    return { frames, heard, counts, tables: Array.from(fakes[0]._animScanTables) };
  } finally {
    console.warn = warn;
  }
}

for (const workers of [1, 2]) {
  test(`WS-6: the step-event pass through the scan kernel tells what the JavaScript pass tells and leaves its state (${workers} logic worker${workers > 1 ? 's' : ''})`, async () => {
    const js = await run(workers, false);
    assert.ok(js.heard.length > 3000, `events told (${js.heard.length})`);
    const wasm = await run(workers, true);
    assert.ok(wasm.tables[3] >= 0, `the event table written (${wasm.tables})`);
    assert.ok(wasm.counts.calls > FRAMES, `the kernel scanned (${wasm.counts.calls} calls)`);
    assert.ok(wasm.counts.survivors < wasm.counts.calls, `some calls ended without a survivor (${wasm.counts.survivors} of ${wasm.counts.calls})`);
    if (workers > 1) assert.equal(wasm.counts.shared, wasm.counts.calls, 'two workers scan with the compare-exchange form');
    else assert.equal(wasm.counts.shared, 0, 'one worker scans with the plain form');
    sameList(wasm.heard, js.heard, 'the events heard, in order');
    for (let f = 0; f < FRAMES; f++) {
      assert.deepEqual(wasm.frames[f], js.frames[f], `frame ${f}: eventStart and eventUnits hashes`);
    }
  });
}
