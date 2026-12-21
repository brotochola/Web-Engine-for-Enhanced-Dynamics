// WS-1: the facing pass through its scan kernel (wasm/facingScan.c, facingScanClient.js, logicWorker.js
// _scanDirections) draws, keeps and tells exactly what the JavaScript pass does. One seeded world in a shared wasm memory,
// as the engine block holds it (Transform, DirectionalSprite, LpcAnimComponent, RigidBody, the velocities, the
// logicScan region), 300 frames of walkers, standers, turns, manual and rotation sources, entities without a body,
// speeds of exactly 4 px/s, NaN velocities, despawns and respawns, setters by hand; three hook-less types (a list in
// order, a shuffled one, a decimated one's buckets), a .lpc type, and one that hears onDirectionChanged (its loops stay
// JavaScript's). Run twice: without the kernel and with it; every frame's facing
// columns, animations and flips, and the hooks heard, equal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { buildDirectionTable } from '../../src/core/spriteDirections.js';
import { DirectionalSprite, FACING_FROM } from '../../src/components/directionalSprite.js';
import { LpcAnimComponent } from '../../src/components/lpcAnimComponent.js';
import { HAS_DIRECTIONAL, HAS_SPRITE } from '../../src/core/entityTypes.js';
import { SpriteRenderer, flipBitAt, setAnimationStateAt } from '../../src/components/spriteRenderer.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Transform } from '../../src/components/transform.js';
import { LightEmitter } from '../../src/components/lightEmitter.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { AdobeAnimRegistry } from '../../src/core/adobeAnimRegistry.js';
import { lpcPieceAsset } from '../../src/core/animationClips.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { createStaticHookTables } from '../../src/core/entityHooks.js';
import { seededRandom } from '../../src/util/utils.js';
import { logicScanBytes, SCAN_CHUNK } from '../../src/core/logicScanLayout.js';
import { facingScanKernelOf } from '../../src/core/facingScanClient.js';
import { installAtlas } from '../helpers/atlas.mjs';
import { loadWorker } from '../bench/workerHarness.mjs';

const KERNEL = new WebAssembly.Module(readFileSync(new URL('../fixtures/wasm/facingScan.wasm', import.meta.url)));

/** The types' entities: two lists past a chunk each, a decimated type, a .lpc type, a type with the hook. */
const IN_ORDER = [0, 4500];
const SHUFFLED = [4500, 9000];
const BUCKETED = [9000, 10000];
const LPC = [10000, 10400];
const HEARING = [10400, 10600];
const N = 10600;
const FRAMES = 300;
const ANIMS = ['walk_up', 'walk_left', 'walk_down', 'walk_right', 'idle_up', 'idle_left', 'idle_down', 'idle_right', 'die'];
const BITS = HAS_SPRITE | HAS_DIRECTIONAL;

const isLpc = (i) => i >= LPC[0] && i < LPC[1];

function registerQuad() {
  AdobeAnimRegistry.clearForSceneUnload();
  const steps = [{ f: 'a', t: 100 }, { f: 'b', t: 100 }];
  const at = [32, 62];
  AdobeAnimRegistry.register('quad', lpcPieceAsset('quad', {
    format: 'lpc-extended', version: 4, meta: {}, pieces: {},
    frames: { a: { layers: [] }, b: { layers: [] } },
    actions: { walk: { loop: true, ground: { up: at, left: at, down: at, right: at }, directions: { up: steps, left: steps, down: steps, right: steps } } },
  }));
}

/** The world in a fresh shared memory; the logicScan region's byte. */
function world() {
  const sizes = [Transform, DirectionalSprite, LpcAnimComponent, RigidBody].map((C) => C.getBufferSize(N));
  const total = sizes.reduce((a, b) => a + b, 0) + N * 8 + logicScanBytes(1) + 64 * 16;
  const pages = Math.ceil(total / 65536) + 1;
  const memory = new WebAssembly.Memory({ initial: pages, maximum: pages, shared: true });
  let at = 64;
  const place = (bytes) => {
    const byte = at;
    at = (at + bytes + 63) & ~63;
    return byte;
  };
  Transform.initializeArrays(memory.buffer, N, place(sizes[0]));
  DirectionalSprite.initializeArrays(memory.buffer, N, place(sizes[1]));
  LpcAnimComponent.initializeArrays(memory.buffer, N, place(sizes[2]));
  RigidBody.initializeArrays(memory.buffer, N, place(sizes[3]));
  RigidBody.vx = new Float32Array(memory.buffer, place(N * 4), N);
  RigidBody.vy = new Float32Array(memory.buffer, place(N * 4), N);
  const scanByte = place(logicScanBytes(1));
  SpriteRenderer.initializeArrays(new SharedArrayBuffer(SpriteRenderer.getBufferSize(N)), N);
  for (const k of ['x', 'y', 'rotC', 'rotS']) Transform[k] = new Float32Array(N);
  Transform.rotC.fill(1);
  LightEmitter.clearArrays();
  Time.bind(new SharedArrayBuffer(CLOCK_BYTES));
  Time._setSimNow(1000);
  registerQuad();
  SpriteSheetRegistry.clearForSceneUnload();
  DirectionalSprite._tables = [];
  const spec = {
    walk: { right: 'walk_right', down: 'walk_down', left: { anim: 'walk_right', flipX: true }, up: 'walk_up' },
    idle: { right: 'idle_right', down: 'idle_down', left: { anim: 'idle_right', flipX: true }, up: 'idle_up' },
  };
  installAtlas({ animations: {}, sheets: { civil: { animations: Object.fromEntries(ANIMS.map((n) => [n, 1])) } } },
    { civil: { directions: buildDirectionTable('civil', spec, ANIMS) } });
  for (let i = 0; i < N; i++) spawn(i);
  return { memory, scanByte };
}

/** Entity i as spawned: most face their velocity with a body; some without one, some by rotation, some by hand. */
function spawn(i) {
  Transform.active[i] = 1;
  const kind = i % 10;
  RigidBody.active[i] = kind === 6 ? 0 : 1;
  RigidBody.vx[i] = 0;
  RigidBody.vy[i] = 0;
  const from = kind === 8 ? 'manual' : kind === 7 ? 'rotation' : 'velocity';
  if (isLpc(i)) {
    LpcAnimComponent.active[i] = 1;
    LpcAnimComponent.setAsset(i, 'quad', 'walk');
    LpcAnimComponent.setFacingFrom(i, from);
    return;
  }
  const id = SpriteSheetRegistry.getSpritesheetId('civil');
  SpriteRenderer.active[i] = 1;
  SpriteRenderer.scaleX[i] = 1;
  SpriteRenderer.scaleY[i] = 1;
  SpriteRenderer.spritesheetId[i] = id;
  SpriteRenderer.animationState[i] = 255;
  DirectionalSprite.resetRow(i);
  DirectionalSprite.facingFrom[i] = from === 'manual' ? FACING_FROM.MANUAL : from === 'rotation' ? FACING_FROM.ROTATION : FACING_FROM.VELOCITY;
  DirectionalSprite.setGroup(i, 'walk');
}

/** One frame of the world: who walks, who stands, the borders, despawns, setters. */
function step(rand, f) {
  Time._setSimNow(1000 + f * 16);
  for (let i = 0; i < N; i++) {
    const r = rand();
    // Frames 100 to 129: the ordered list's crowd walks (the scan keeps it all: its back-off).
    if (f >= 100 && f < 130 && i < IN_ORDER[1] && r < 0.9) {
      const a = rand() * Math.PI * 2;
      RigidBody.vx[i] = Math.cos(a) * 60;
      RigidBody.vy[i] = Math.sin(a) * 60;
    } else if (r < 0.03) {
      const a = rand() * Math.PI * 2;
      RigidBody.vx[i] = Math.cos(a) * 60;
      RigidBody.vy[i] = Math.sin(a) * 60;
      Transform.x[i] += RigidBody.vx[i] / 60;
      Transform.y[i] += RigidBody.vy[i] / 60;
    } else if (r < 0.45) {
      RigidBody.vx[i] = (rand() - 0.5) * 4;
      RigidBody.vy[i] = (rand() - 0.5) * 4;
    } else if (r < 0.47) {
      // Exactly 4 px/s (the border: it stands), and its float neighbours.
      const b = Math.floor(rand() * 4);
      RigidBody.vx[i] = b === 0 ? 4 : b === 1 ? Math.fround(4 + 2 ** -21) : b === 2 ? 2.8284270763397217 : 0;
      RigidBody.vy[i] = b === 2 ? 2.8284270763397217 : b === 3 ? -4 : 0;
    } else if (r < 0.475) {
      RigidBody.vx[i] = rand() < 0.5 ? NaN : Infinity;
    }
    const a = Math.floor(rand() * 500);
    if (a === 0) {
      Transform.active[i] = Transform.active[i] ? 0 : 1;
      if (Transform.active[i]) spawn(i);
    } else if (isLpc(i)) {
      if (a === 1) LpcAnimComponent.setFacingFrom(i, rand() < 0.5 ? 'velocity' : 'manual');
    } else if (a === 1) setAnimationStateAt(i, BITS, ANIMS.indexOf('die'));
    else if (a === 2) flipBitAt(i, BITS, 1, rand() < 0.5);
    else if (a === 3) DirectionalSprite.setGroup(i, rand() < 0.5 ? 'walk' : 'idle');
    else if (a === 4) DirectionalSprite.pin(i, ANIMS.indexOf('die'));
    else if (a === 5) DirectionalSprite.unpin(i);
    else if (a === 6) DirectionalSprite.setFacing(i, rand() * Math.PI * 2);
    else if (a === 7) Transform.rotC[i] = Math.cos(rand() * 7);
    else if (a === 8) RigidBody.active[i] = RigidBody.active[i] ? 0 : 1;
  }
}

/** FNV-1a of a typed array's bytes. */
function hash(view) {
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 0x01000193);
  return h >>> 0;
}

function snapshot() {
  const out = [];
  for (const C of [DirectionalSprite, LpcAnimComponent]) {
    for (const k of ['facing', 'facingFrom', 'aimX', 'aimY', 'directionIndex', 'notified', 'lastX', 'lastY']) {
      assert.ok(C[k], `${C.name}.${k}`);
      out.push(hash(C[k]));
    }
  }
  out.push(hash(DirectionalSprite.mode), hash(DirectionalSprite.animation), hash(LpcAnimComponent.clipId));
  out.push(hash(SpriteRenderer.animationState), hash(SpriteRenderer.flip));
  return out;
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
 * The scenario with `form` (null: no kernel; else the kernel's export to scan with): every frame's snapshot, the hooks
 * heard, the scan's calls and the ids it kept.
 */
async function run(form) {
  const logic = await loadWorker('logicWorker.js', 'logicWorker');
  const { memory, scanByte } = world();
  const rand = seededRandom(7, 'ws1');
  const order = seededRandom(8, 'ws1-order');
  const bucketIds = shuffled(range(BUCKETED), order);
  const decimated = {
    tickInterval: 2,
    _bucketFrame: -1,
    _buckets: [Uint32Array.from(bucketIds.filter((_, k) => k % 2 === 0)), Uint32Array.from(bucketIds.filter((_, k) => k % 2 === 1))],
    _bucketCounts: Int32Array.of(Math.ceil(bucketIds.length / 2), Math.floor(bucketIds.length / 2)),
  };
  const heard = [];
  const type = (ids, component, hook, dec = null) => ({
    activeList: activeList(ids), entityType: 0, component, hook, decimated: dec, scanSkip: 0, scanWait: 1,
  });
  const fake = Object.create(Object.getPrototypeOf(logic));
  const counts = { calls: 0, tested: 0, kept: 0 };
  let kernel = null;
  if (form !== null) {
    const instance = new WebAssembly.Instance(KERNEL, { env: { memory } });
    kernel = facingScanKernelOf(instance.exports, memory, { logicScanByte: scanByte, entities: N }, 0, form);
    const scan = kernel.scan;
    kernel.scan = (table, n) => {
      const kept = scan(table, n);
      counts.calls++;
      counts.tested += n;
      counts.kept += kept;
      return kept;
    };
  }
  Object.assign(fake, {
    directionalTypes: [
      type(range(IN_ORDER), DirectionalSprite, false),
      type(shuffled(range(SHUFFLED), order), DirectionalSprite, false),
      type([], DirectionalSprite, false, decimated),
      type(shuffled(range(LPC), order), LpcAnimComponent, false),
      type(range(HEARING), DirectionalSprite, true),
    ],
    totalLogicWorkers: 1,
    workerIndex: 0,
    gameObjects: Array.from({ length: N }, (_, i) => ({ onDirectionChanged: (d) => heard.push([i, d]) })),
    staticHooks: createStaticHookTables(256),
    _entityClassByType: [],
    _entityThrew: () => assert.fail('threw'),
    _facingScan: kernel,
    _facingScanTables: new Int32Array([-1, -1]),
    _facingScanActive: new Uint8Array(0),
    _facingScanBody: new Uint8Array(0),
    _facingScanVx: new Float32Array(0),
    _facingScanDs: new Uint8Array(0),
    _facingScanLpc: new Uint8Array(0),
  });
  const frames = [];
  let longestWait = 0;
  for (let f = 0; f < FRAMES; f++) {
    step(rand, f);
    decimated._bucketFrame = f;
    fake._resolveDirections(f);
    frames.push(snapshot());
    longestWait = Math.max(longestWait, fake.directionalTypes[0].scanWait);
  }
  return { frames, heard, counts, longestWait, tables: Array.from(fake._facingScanTables) };
}

test('WS-1: the facing pass through the scan kernel draws and tells what the JavaScript pass does', async () => {
  const js = await run(null);
  assert.ok(js.heard.length > 20, `the hearing type turns (${js.heard.length} heard)`);
  for (const form of ['facing_stand_scan']) {
    const wasm = await run(form);
    assert.ok(wasm.tables[0] >= 0 && wasm.tables[1] >= 0, `${form}: both components' tables written (${wasm.tables})`);
    // Two lists of two chunks or more, one bucket a frame, the .lpc list.
    assert.ok(wasm.counts.calls >= FRAMES * 4, `${form}: the kernel scanned (${wasm.counts.calls} calls)`);
    assert.ok(wasm.counts.kept < wasm.counts.tested * 0.6, `${form}: it left most out (${wasm.counts.kept} of ${wasm.counts.tested})`);
    assert.ok(wasm.counts.kept > 0, `${form}: it kept some`);
    assert.ok(wasm.longestWait >= 4, `${form}: a walking crowd's chunks went without the kernel (wait ${wasm.longestWait})`);
    assert.deepEqual(wasm.heard, js.heard, `${form}: the hooks heard`);
    for (let f = 0; f < FRAMES; f++) assert.deepEqual(wasm.frames[f], js.frames[f], `${form}: frame ${f}`);
  }
});

test('WS-1: a column outside the kernel\'s memory (no physics: no velocities there) leaves the JavaScript loops', async () => {
  const logic = await loadWorker('logicWorker.js', 'logicWorker');
  const { memory, scanByte } = world();
  const instance = new WebAssembly.Instance(KERNEL, { env: { memory } });
  const fake = Object.create(Object.getPrototypeOf(logic));
  Object.assign(fake, {
    _facingScan: facingScanKernelOf(instance.exports, memory, { logicScanByte: scanByte, entities: N }, 0),
    _facingScanTables: new Int32Array([-1, -1]),
    _facingScanActive: new Uint8Array(0),
    _facingScanBody: new Uint8Array(0),
    _facingScanVx: new Float32Array(0),
    _facingScanDs: new Uint8Array(0),
    _facingScanLpc: new Uint8Array(0),
  });
  fake._bindFacingScan();
  assert.ok(fake._facingScanTables[0] >= 0);
  const vx = RigidBody.vx;
  RigidBody.vx = new Float32Array(N);
  fake._bindFacingScan();
  assert.deepEqual(Array.from(fake._facingScanTables), [-1, -1], 'velocities in a buffer of their own');
  RigidBody.vx = null;
  fake._bindFacingScan();
  assert.deepEqual(Array.from(fake._facingScanTables), [-1, -1], 'no velocities');
  RigidBody.vx = vx;
  fake._bindFacingScan();
  assert.ok(fake._facingScanTables[0] >= 0, 'bound again in the memory: the tables written again');
  assert.equal(SCAN_CHUNK, 4096);
});
