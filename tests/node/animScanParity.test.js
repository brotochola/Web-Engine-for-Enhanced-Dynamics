// WS-4: the animation-end pass through its scan kernel (wasm/animScan.c, animScanClient.js, logicWorker.js _scanEnds)
// tells exactly the ends the JavaScript pass tells, in the same order, and leaves the same columns. One seeded world in a
// shared wasm memory, as the engine block holds it (Transform, SpriteRenderer, AdobeAnimComponent, LpcAnimComponent,
// the logicScan region): sprites in a list in order (two chunks), in a shuffled list and in a decimated type's buckets
// (one in order, every second id), Adobe clips in order, .lpc actions with step events shuffled and in order with gaps; 600 frames of plays once and looping, pauses, resumes, rate changes, loop
// flips, despawns and respawns into the same slot, and columns written by hand (a start of 2^32 - 1, a NaN rate, an end
// told reset). The game's onAnimationEnd acts on other entities of its group, later in the chunk too: it despawns one,
// starts one's play-once far in the past (it ends this frame if the pass has not reached it), resets one's told end,
// makes one loop, respawns one. Run without the kernel and with it: every frame's columns, and the ends and events
// heard, in order, equal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { Transform } from '../../src/components/transform.js';
import {
  DEFAULT_ANIMATION_SPEED, SpriteRenderer, setAnimationAt, setAnimationLoopAt, setAnimationSpeedAt,
} from '../../src/components/spriteRenderer.js';
import { AdobeAnimComponent } from '../../src/components/adobeAnimComponent.js';
import { LpcAnimComponent } from '../../src/components/lpcAnimComponent.js';
import { AdobeAnimRegistry } from '../../src/core/adobeAnimRegistry.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { lpcPieceAsset } from '../../src/core/animationClips.js';
import { buildDirectionTable } from '../../src/core/spriteDirections.js';
import { HAS_SPRITE } from '../../src/core/entityTypes.js';
import { SETTER_ARGS } from '../../src/core/setterArgs.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { createStaticHookTables } from '../../src/core/entityHooks.js';
import { seededRandom } from '../../src/util/utils.js';
import { logicScanBytes, SCAN_CHUNK } from '../../src/core/logicScanLayout.js';
import { animScanKernelOf } from '../../src/core/animScanClient.js';
import { installAtlas } from '../helpers/atlas.mjs';
import { loadWorker } from '../bench/workerHarness.mjs';

const KERNEL = new WebAssembly.Module(readFileSync(new URL('../fixtures/wasm/animScan.wasm', import.meta.url)));

/**
 * The groups: a sprite list in order past a chunk, a shuffled one, a decimated one's buckets (one in order, every second
 * id, one shuffled), Adobe in order, .lpc shuffled, and .lpc in order with gaps (ids never in the list: despawned).
 */
const SPRITE_ORDER = [0, 5000];
const SPRITE_SHUFFLED = [5000, 7000];
const SPRITE_BUCKETED = [7000, 8000];
const ADOBE = [8000, 10000];
const LPC = [10000, 12000];
const LPC_GAPS = [12000, 14000];
const N = 14000;
const FRAMES = 600;
const GROUPS = [SPRITE_ORDER, SPRITE_SHUFFLED, SPRITE_BUCKETED, ADOBE, LPC, LPC_GAPS];
const ANIMS = { hurt: 4, idle: 2, walk: 4, pose: 1 };

const groupOf = (i) => GROUPS.findIndex(([a, b]) => i >= a && i < b);
const kindOf = (i) => (i >= LPC[0] ? 2 : i >= ADOBE[0] ? 1 : 0);

function registerAssets() {
  AdobeAnimRegistry.clearForSceneUnload();
  const bounds = (v) => Float32Array.from({ length: 2 }, () => v);
  AdobeAnimRegistry.register('hero', {
    clipNames: ['kick', 'stand'],
    clipNameToId: { kick: 0, stand: 1 },
    clipFrameCount: Uint16Array.of(10, 1),
    clipFrameRate: Float32Array.of(30, 10),
    clipBoundsMinX: bounds(-10), clipBoundsMinY: bounds(-20), clipBoundsMaxX: bounds(10), clipBoundsMaxY: bounds(5),
    clipBoundsHalfW: bounds(10), clipBoundsHalfH: bounds(12.5),
    assetBoundsMinX: -10, assetBoundsMinY: -20, assetBoundsMaxX: 10, assetBoundsMaxY: 5,
  });
  const walk = [{ f: 'a', t: 100, events: ['start'] }, { f: 'b', t: 100, events: ['step'] }, { f: 'c', t: 100 }];
  AdobeAnimRegistry.register('mini', lpcPieceAsset('mini', {
    format: 'lpc-extended', version: 3, meta: {}, pieces: {},
    frames: { a: { layers: [] }, b: { layers: [] }, c: { layers: [] } },
    actions: {
      shoot: { loop: false, ground: { down: [32, 62] }, directions: { down: [{ f: 'a', t: 100, events: ['fire'] }, { f: 'b', t: 50 }, { f: 'c', t: 50 }] } },
      walk: { loop: true, loopFrom: 1, ground: { down: [32, 62] }, directions: { down: walk } },
    },
  }));
  SpriteSheetRegistry.clearForSceneUnload();
  installAtlas({ sheets: { civil: { animations: ANIMS } } },
    { civil: { directions: buildDirectionTable('civil', undefined, Object.keys(ANIMS), []) } });
}

/** The world in a fresh shared memory; the logicScan region's byte. */
function world() {
  const sizes = [Transform, SpriteRenderer, AdobeAnimComponent, LpcAnimComponent].map((C) => C.getBufferSize(N));
  const total = sizes.reduce((a, b) => a + b, 0) + logicScanBytes(1) + 64 * 16;
  const pages = Math.ceil(total / 65536) + 1;
  const memory = new WebAssembly.Memory({ initial: pages, maximum: pages, shared: true });
  let at = 64;
  const place = (bytes) => {
    const byte = at;
    at = (at + bytes + 63) & ~63;
    return byte;
  };
  Transform.initializeArrays(memory.buffer, N, place(sizes[0]));
  SpriteRenderer.initializeArrays(memory.buffer, N, place(sizes[1]));
  AdobeAnimComponent.initializeArrays(memory.buffer, N, place(sizes[2]));
  LpcAnimComponent.initializeArrays(memory.buffer, N, place(sizes[3]));
  const scanByte = place(logicScanBytes(1));
  Transform.entityType.fill(0);
  Time.bind(new SharedArrayBuffer(CLOCK_BYTES));
  Time._setSimNow(1000);
  registerAssets();
  for (let i = 0; i < N; i++) spawn(i);
  return { memory, scanByte };
}

function speed(i, value) {
  SETTER_ARGS[0] = value;
  setAnimationSpeedAt(i, HAS_SPRITE);
}

/** Entity i as spawned: a looping play from now. */
function spawn(i) {
  Transform.active[i] = 1;
  const kind = kindOf(i);
  if (kind === 0) {
    SpriteRenderer.active[i] = 1;
    SpriteRenderer.spritesheetId[i] = SpriteSheetRegistry.getSpritesheetId('civil');
    SpriteRenderer.animationState[i] = 255;
    SpriteRenderer.isAnimated[i] = 1;
    SpriteRenderer.loop[i] = 1;
    SpriteRenderer.animationEndSeen[i] = 0;
    speed(i, DEFAULT_ANIMATION_SPEED);
    setAnimationAt(i, HAS_SPRITE, 'walk', true);
  } else if (kind === 1) {
    AdobeAnimComponent.active[i] = 1;
    AdobeAnimComponent.animationEndSeen[i] = 0;
    AdobeAnimComponent.setAsset(i, 'hero', 'kick', { loop: true });
  } else {
    LpcAnimComponent.active[i] = 1;
    LpcAnimComponent.animationEndSeen[i] = 0;
    LpcAnimComponent.setAsset(i, 'mini', 'walk');
  }
}

/** Entity i plays once, from now (`past`: its start far back, so it ends at the next scan that reaches it). */
function playOnce(i, rand, past) {
  const kind = kindOf(i);
  if (kind === 0) {
    setAnimationAt(i, HAS_SPRITE, ['hurt', 'idle', 'pose'][Math.floor(rand() * 3)], false);
    if (past) SpriteRenderer.animationStart[i] = 0;
  } else if (kind === 1) {
    AdobeAnimComponent.play(i, rand() < 0.8 ? 'kick' : 'stand', false);
    if (past) AdobeAnimComponent.animationStart[i] = 0;
  } else {
    LpcAnimComponent.play(i, 'shoot');
    if (past) LpcAnimComponent.animationStart[i] = 0;
  }
}

function playLoop(i) {
  const kind = kindOf(i);
  if (kind === 0) setAnimationAt(i, HAS_SPRITE, 'walk', true);
  else if (kind === 1) AdobeAnimComponent.play(i, 'kick', true);
  else LpcAnimComponent.play(i, 'walk');
}

function setLoop(i, loop) {
  const kind = kindOf(i);
  if (kind === 0) setAnimationLoopAt(i, HAS_SPRITE, loop);
  else if (kind === 1) AdobeAnimComponent.loop[i] = loop ? 1 : 0;
  else LpcAnimComponent.play(i, loop ? 'walk' : 'shoot', loop);
}

const COMPONENTS = [SpriteRenderer, AdobeAnimComponent, LpcAnimComponent];

/** One frame's changes before the pass. */
function step(rand, f) {
  Time._setSimNow(1000 + f * 16);
  for (let i = 0; i < N; i++) {
    const r = rand();
    if (r >= 0.02) continue;
    const C = COMPONENTS[kindOf(i)];
    if (r < 0.006) playOnce(i, rand, false);
    else if (r < 0.008) playLoop(i);
    else if (r < 0.009) {
      if (C === SpriteRenderer) speed(i, 0);
      else C.pause(i);
    } else if (r < 0.010) {
      if (C === SpriteRenderer) speed(i, DEFAULT_ANIMATION_SPEED);
      else C.resume(i);
    } else if (r < 0.011) {
      if (C === SpriteRenderer) speed(i, DEFAULT_ANIMATION_SPEED * (rand() < 0.5 ? 0.5 : 2));
      else C.setPlaybackRate(i, rand() < 0.5 ? 0.5 : 2);
    } else if (r < 0.012) setLoop(i, rand() < 0.5);
    else if (r < 0.014) Transform.active[i] = 0;
    else if (r < 0.016) {
      if (Transform.active[i] === 0) spawn(i);
    } else if (r < 0.017) {
      // By hand: a start of 2^32 - 1 (start + 1 does not wrap in JavaScript), with an end "told" of 0.
      C.animationStart[i] = 0xffffffff;
      C.animationEndSeen[i] = 0;
    } else if (r < 0.018) C.animationRate[i] = rand() < 0.5 ? NaN : -1;
    else if (r < 0.019) C.animationEndSeen[i] = 0;
    else if (C === SpriteRenderer) SpriteRenderer.isAnimated[i] = SpriteRenderer.isAnimated[i] ? 0 : 1;
    else C.active[i] = C.active[i] ? 0 : 1;
  }
}

/** What the game's hook does to entity `j` (another of the group). */
function act(j, rand) {
  const C = COMPONENTS[kindOf(j)];
  const a = Math.floor(rand() * 6);
  if (a === 0) Transform.active[j] = 0;
  else if (a === 1) playOnce(j, rand, true);
  else if (a === 2) C.animationEndSeen[j] = 0;
  else if (a === 3) setLoop(j, true);
  else if (a === 4) {
    if (Transform.active[j] === 0) spawn(j);
  } else C.animationRate[j] = 0;
}

/** FNV-1a of a typed array's bytes. */
function hash(view) {
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 0x01000193);
  return h >>> 0;
}

function snapshot() {
  const out = [hash(Transform.active)];
  for (const C of COMPONENTS) {
    for (const k of ['active', 'loop', 'animationStart', 'animationRate', 'animationEndSeen']) out.push(hash(C[k]));
  }
  out.push(hash(SpriteRenderer.isAnimated), hash(SpriteRenderer.animationState), hash(LpcAnimComponent.eventUnits));
  return out;
}

/** Two long lists equal, or the first place they differ (assert's own diff of thousands of lines takes gigabytes). */
function sameList(got, want, what) {
  const n = Math.max(got.length, want.length);
  let i = 0;
  while (i < n && got[i] === want[i]) i++;
  assert.ok(i === n, `${what}: first difference at ${i} of ${want.length}: ${JSON.stringify(got.slice(i, i + 3))} against ${JSON.stringify(want.slice(i, i + 3))}`);
}

function range([a, b]) {
  return Array.from({ length: b - a }, (_, k) => a + k);
}

/** A seeded shuffle of `ids`. */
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
 * The scenario without the kernel or with it (`withKernel`): every frame's
 * snapshot, the ends and events heard, the scan's calls.
 */
async function run(withKernel) {
  const logic = await loadWorker('logicWorker.js', 'logicWorker');
  const { memory, scanByte } = world();
  const rand = seededRandom(11, 'ws4');
  const hookRand = seededRandom(12, 'ws4-hook');
  const order = seededRandom(13, 'ws4-order');
  const bucketIds = range(SPRITE_BUCKETED);
  const decimated = {
    tickInterval: 2,
    _bucketFrame: -1,
    _buckets: [Uint32Array.from(bucketIds.filter((_, k) => k % 2 === 0)), Uint32Array.from(shuffled(bucketIds.filter((_, k) => k % 2 === 1), order))],
    _bucketCounts: Int32Array.of(Math.ceil(bucketIds.length / 2), Math.floor(bucketIds.length / 2)),
  };
  const heard = [];
  let frame = 0;
  const type = (ids, kind, dec = null) => ({
    activeList: activeList(ids), entityType: 0, decimated: dec, adobe: kind === 1, lpc: kind === 2, end: true,
    events: kind === 2, scanSkip: 0, scanWait: 1,
  });
  const fake = Object.create(Object.getPrototypeOf(logic));
  const counts = { calls: 0, tested: 0, kept: 0, again: 0, thick: 0 };
  let kernel = null;
  if (withKernel) {
    const instance = new WebAssembly.Instance(KERNEL, { env: { memory } });
    kernel = animScanKernelOf(instance.exports, memory, { logicScanByte: scanByte, entities: N }, 0);
    for (const key of ['spriteScan', 'clipScan']) {
      const scan = kernel[key];
      kernel[key] = (table, first, last) => {
        const kept = scan(table, first, last);
        counts.calls++;
        counts.tested += last - first;
        counts.kept += kept;
        if (first > 0) counts.again++;
        return kept;
      };
    }
  }
  const hook = (i, name) => {
    heard.push(`${frame}:${i}:${name}`);
    // The game's code acts on others of the group: one in three ends.
    if (hookRand() < 0.35) {
      const [a, b] = GROUPS[groupOf(i)];
      act(a + Math.floor(hookRand() * (b - a)), hookRand);
    }
  };
  const objects = Array.from({ length: N }, (_, i) => ({
    onAnimationEnd: (name) => hook(i, name),
    onAnimationEvent: (name) => heard.push(`${frame}:${i}:${name}!`),
  }));
  Object.assign(fake, {
    animEndTypes: [
      type(range(SPRITE_ORDER), 0),
      type(shuffled(range(SPRITE_SHUFFLED), order), 0),
      type([], 0, decimated),
      type(range(ADOBE), 1),
      type(shuffled(range(LPC), order), 2),
      type(range(LPC_GAPS).filter(() => order() >= 0.15), 2),
    ],
    animEndListenerByType: Uint8Array.of(1),
    totalLogicWorkers: 1,
    workerIndex: 0,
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
  if (kernel !== null) {
    // A chunk whose ends came too thick finishes in the JavaScript loop, on the chunk's ids.
    for (const name of ['_scanBucketAnimationEnds', '_scanBucketAdobeEnds', '_scanBucketLpcEnds']) {
      const loop = fake[name];
      fake[name] = function (ids, from, to, now) {
        if (ids === kernel.ids) counts.thick++;
        return loop.call(this, ids, from, to, now);
      };
    }
  }
  const frames = [];
  let longestWait = 0;
  for (let f = 0; f < FRAMES; f++) {
    frame = f;
    step(rand, f);
    decimated._bucketFrame = f;
    fake._scanAnimationEnds(f);
    frames.push(snapshot());
    for (const t of fake.animEndTypes) longestWait = Math.max(longestWait, t.scanWait);
  }
  return { frames, heard, counts, longestWait, tables: Array.from(fake._animScanTables) };
}

test('WS-4: the animation-end pass through the scan kernel tells and writes what the JavaScript pass does', async () => {
  const js = await run(false);
  const ends = js.heard.filter((h) => !h.endsWith('!'));
  assert.ok(ends.length > 2000, `ends told (${ends.length})`);
  const wasm = await run(true);
  assert.ok(wasm.tables.every((t) => t >= 0), `the kinds' end tables and the .lpc event table written (${wasm.tables})`);
  assert.ok(wasm.counts.calls >= FRAMES * 4, `the kernel scanned (${wasm.counts.calls} calls)`);
  assert.ok(wasm.counts.kept < wasm.counts.tested * 0.2, `it left most out (${wasm.counts.kept} of ${wasm.counts.tested})`);
  assert.ok(wasm.counts.again > 100, `chunks scanned again after an end (${wasm.counts.again})`);
  assert.ok(wasm.counts.thick > 0, `chunks whose ends came too thick finished without it (${wasm.counts.thick})`);
  sameList(wasm.heard, js.heard, 'the ends and events heard, in order');
  for (let f = 0; f < FRAMES; f++) assert.deepEqual(wasm.frames[f], js.frames[f], `frame ${f}`);
});

test('WS-4: a crowd that plays once goes without the kernel for a while (its back-off), and tells the same', async () => {
  // Every sprite of the ordered list plays once, its end far ahead: the kernel would keep them all.
  const runs = [];
  for (const form of [null, '']) {
    const logic = await loadWorker('logicWorker.js', 'logicWorker');
    const { memory, scanByte } = world();
    for (let i = SPRITE_ORDER[0]; i < SPRITE_ORDER[1]; i++) {
      setAnimationAt(i, HAS_SPRITE, 'hurt', false);
      speed(i, DEFAULT_ANIMATION_SPEED / 64);
    }
    const heard = [];
    const fake = Object.create(Object.getPrototypeOf(logic));
    let calls = 0;
    let kernel = null;
    if (form !== null) {
      const instance = new WebAssembly.Instance(KERNEL, { env: { memory } });
      kernel = animScanKernelOf(instance.exports, memory, { logicScanByte: scanByte, entities: N }, 0);
      const scan = kernel.spriteScan;
      kernel.spriteScan = (table, first, last) => {
        calls++;
        return scan(table, first, last);
      };
    }
    const type = { activeList: activeList(range(SPRITE_ORDER)), entityType: 0, decimated: null, adobe: false, lpc: false, end: true, events: false, scanSkip: 0, scanWait: 1 };
    Object.assign(fake, {
      animEndTypes: [type],
      animEndListenerByType: Uint8Array.of(1),
      totalLogicWorkers: 1,
      workerIndex: 0,
      gameObjects: Array.from({ length: N }, (_, i) => ({ onAnimationEnd: (name) => heard.push(`${i}:${name}`) })),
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
    let longestWait = 0;
    for (let f = 0; f < 200; f++) {
      Time._setSimNow(1000 + f * 160);
      fake._scanAnimationEnds(f);
      longestWait = Math.max(longestWait, type.scanWait);
    }
    runs.push({ heard, calls, longestWait, seen: hash(SpriteRenderer.animationEndSeen) });
  }
  const [js, wasm] = runs;
  assert.ok(js.heard.length === SPRITE_ORDER[1] - SPRITE_ORDER[0], `every one ended (${js.heard.length})`);
  assert.ok(wasm.longestWait >= 8, `its chunks went without the kernel (wait ${wasm.longestWait})`);
  assert.ok(wasm.calls < 200 * 2, `fewer calls than chunks (${wasm.calls})`);
  sameList(wasm.heard, js.heard, 'the ends heard');
  assert.equal(wasm.seen, js.seen);
});

test('WS-4: a component outside the kernel\'s memory leaves its kind to the JavaScript loops', async () => {
  const logic = await loadWorker('logicWorker.js', 'logicWorker');
  const { memory, scanByte } = world();
  const instance = new WebAssembly.Instance(KERNEL, { env: { memory } });
  const fake = Object.create(Object.getPrototypeOf(logic));
  Object.assign(fake, {
    _animScan: animScanKernelOf(instance.exports, memory, { logicScanByte: scanByte, entities: N }, 0),
    _animScanTables: new Int32Array([-1, -1, -1, -1]),
    _animScanActive: new Uint8Array(0),
    _animScanSprite: new Uint8Array(0),
    _animScanAdobe: new Uint8Array(0),
    _animScanLpc: new Uint8Array(0),
  });
  fake._bindAnimScan();
  assert.ok(Array.from(fake._animScanTables).every((t) => t >= 0));
  // Adobe's block in a buffer of its own: its kind goes to the loops, the others keep their tables.
  AdobeAnimComponent.initializeArrays(new SharedArrayBuffer(AdobeAnimComponent.getBufferSize(N)), N);
  fake._bindAnimScan();
  const t = Array.from(fake._animScanTables);
  assert.ok(t[0] >= 0 && t[1] === -1 && t[2] >= 0 && t[3] >= 0, `${t}`);
  // WS-6: .lpc's too: its end scan and its event scan go to the loops.
  LpcAnimComponent.initializeArrays(new SharedArrayBuffer(LpcAnimComponent.getBufferSize(N)), N);
  fake._bindAnimScan();
  const u = Array.from(fake._animScanTables);
  assert.ok(u[0] >= 0 && u[1] === -1 && u[2] === -1 && u[3] === -1, `${u}`);
  assert.equal(SCAN_CHUNK, 4096);
});
