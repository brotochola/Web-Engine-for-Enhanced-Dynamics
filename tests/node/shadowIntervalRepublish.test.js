import test from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker } from '../bench/workerHarness.mjs';
import {
  GPU_CASTER_WAY_UPDATE_WORDS, GPU_KEYED_CASTER_FLOATS, GPU_KEYED_STAMP_FLOATS,
} from '../../src/render/gpuQueueLayout.js';
import {
  LIGHT_CAMERA_DOUBLES, LIGHT_FLAG_KEYED_CASTERS, LIGHT_HDR_CASTER_WAYS, LIGHT_HDR_FLAGS, LIGHT_HDR_FRAME, LIGHT_HDR_STAMP,
  LIGHT_HDR_SUN, LIGHT_HEADER_INTS, LIGHT_SLOT_NEWEST, LIGHT_STATE_WORDS, lightSlotSerial,
} from '../../src/render/lightSlots.js';
import { PIXI_KEYED_HEADER, PIXI_KEYED_HEADER_WORDS } from '../../src/util/wasmMemoryMap.js';
import { LightingControl } from '../../src/core/lightingControl.js';

/** lighting.updateInterval at n (LightingControl's word, which the lighting worker reads each step) while fn runs. */
async function atInterval(n, fn) {
  LightingControl.bind(new SharedArrayBuffer(LightingControl.BYTE_LENGTH));
  LightingControl.updateInterval = n;
  try {
    return await fn();
  } finally {
    LightingControl.unbind();
  }
}

// B29 (shadow republish with the shadow interval above 1, now DX-LIGHTTICK's lighting.updateInterval). On a skipped shadow
// frame pre-render reported the last pack's counts, but the GPU queue buffer
// alternates every frame: the buffer being published held rows from an older
// pack, or none (interval 2 always packs into the same buffer), so shadows
// drew garbage every other frame. A skipped frame then copied the last pack in.
// LW-3: the rows live in two light slots of their own; a skipped frame publishes nothing, and Pixi's pick for it is the
// slot of the last pack (no copy). LW-6: the lighting worker packs (its _packShadows, on the queue frame it steps on), and
// Pixi reads the newest slot it published. These tests check that slot.

/** A light slot's regions (lightSlots.js createLightSlotViews' names), small. */
function buffer() {
  return {
    header: new Int32Array(LIGHT_HEADER_INTS),
    camera: new Float64Array(LIGHT_CAMERA_DOUBLES),
    sun: new Float32Array(8 * GPU_KEYED_CASTER_FLOATS),
    stamp: new Float32Array(8 * GPU_KEYED_STAMP_FLOATS),
    stampLightIdx: new Uint16Array(8),
    // DX-ONEPATH item 4: the keyed scan's number and its casters' records' updates, after the keyed sun rows.
    sunWaysFrame: new Uint32Array(1),
    sunWays: new Uint32Array(4 * GPU_CASTER_WAY_UPDATE_WORDS),
  };
}

/** Both slots' regions in one SharedArrayBuffer, as the render-queue memory lays out light slots A and B. */
function sharedBuffers() {
  const sab = new SharedArrayBuffer(1 << 16);
  const at = (base) => {
    let o = base;
    const take = (Type, n) => {
      const v = new Type(sab, o, n);
      o += Math.ceil((n * Type.BYTES_PER_ELEMENT) / 16) * 16;
      return v;
    };
    return {
      header: take(Int32Array, LIGHT_HEADER_INTS),
      camera: take(Float64Array, LIGHT_CAMERA_DOUBLES),
      sun: take(Float32Array, 8 * GPU_KEYED_CASTER_FLOATS),
      stamp: take(Float32Array, 8 * GPU_KEYED_STAMP_FLOATS),
      stampLightIdx: take(Uint16Array, 8),
      sunWaysFrame: take(Uint32Array, 1),
      sunWays: take(Uint32Array, 4 * GPU_CASTER_WAY_UPDATE_WORDS),
    };
  };
  return [at(0), at(1 << 15)];
}

/** LW-3: the lighting worker's two light slots are `bufs`, its state word new (nothing published). */
function bindSlots(worker, bufs) {
  worker._lightSlotViews = bufs;
  worker._lightState = new Int32Array(LIGHT_STATE_WORDS);
  return bufs;
}

/** LW-6: the light slot Pixi reads (pixiWorker.js _takeLightSlot: the newest published), null before the first publish. */
function picked(worker) {
  const state = Atomics.load(worker._lightState, 0);
  return lightSlotSerial(state) === 0 ? null : worker._lightSlotViews[state & LIGHT_SLOT_NEWEST];
}

/**
 * LW-6: the lighting worker's step on queue frame `frame` (lockstep: the schedule's frame is the queue frame), its queue
 * standing in with rows `q`, never rewritten: the pack's result, or null when the step ran no pack (not its turn).
 */
function stepPack(worker, frame, q = {}) {
  const pack = worker._shadowPack;
  const run = pack.pack;
  let res = null;
  pack.pack = function packOnce() {
    res = run.call(this);
    return res;
  };
  worker._queue = { rows: () => q, torn: () => false };
  try {
    worker._packShadows(frame, frame, LightingControl.frameInterval, false, false, false);
  } finally {
    delete pack.pack;
  }
  return res;
}

/** The light slots' publish number (0: nothing published). */
const published = (worker) => lightSlotSerial(Atomics.load(worker._lightState, 0));

for (const [layout, makeBuffers] of [['two buffers', () => [buffer(), buffer()]], ['one memory', sharedBuffers]]) {
test(`every frame's light slot holds the rows its counts describe, a skipped frame's the last pack's (${layout})`, () => atInterval(2, async () => {
  const worker = await loadWorker('lightingWorker.js', 'lightingWorker');
  // LW-2: the pack is a ShadowPack; LW-6: the lighting worker's, whose _packShadows fills its inputs and runs it.
  const pre = worker._shadowPack;
  pre.shadowsEnabled = true;
  pre.gpuQueueCaps = { maxSun: 8, maxStamp: 8 };
  pre._shadowsPacked = false;
  pre._gpuShadowsResult = null;
  let frame = 0;
  pre._packGpuSun = (dst) => {
    pre._gpuSunKeyed = true;
    dst.sun.fill(frame + 1, 0, 3 * GPU_KEYED_CASTER_FLOATS);
    return 3;
  };
  pre._stampAgainstSun = (dst) => {
    dst.stamp.fill(frame + 1.5, 0, 2 * GPU_KEYED_STAMP_FLOATS);
    dst.stampLightIdx.fill(frame + 7, 0, 2);
    return 2;
  };

  bindSlots(worker, makeBuffers());
  for (frame = 0; frame < 6; frame++) {
    const before = published(worker);
    const res = stepPack(worker, frame + 2); // queue frame frame + 2
    const packedFrame = frame - (frame % 2); // interval 2: packs on even frame numbers (the renderer's maps' frames)
    const packs = frame % 2 === 0;
    assert.equal(res !== null && res.packed, packs, `frame ${frame}: packed on its turn only`);
    assert.equal(published(worker), before + (packs ? 1 : 0), `frame ${frame}: a slot published on a pack only`);
    if (packs) assert.equal(res.sun, 3);
    const dst = picked(worker);
    assert.equal(dst.header[LIGHT_HDR_FRAME], packedFrame + 2, `frame ${frame}: the pick is the last pack's slot`);
    assert.equal(dst.header[LIGHT_HDR_SUN], 3);
    assert.equal(dst.header[LIGHT_HDR_STAMP], 2);
    assert.equal(dst.sun[0], packedFrame + 1, `frame ${frame}: sun rows`);
    assert.equal(dst.sun[3 * GPU_KEYED_CASTER_FLOATS - 1], packedFrame + 1);
    assert.equal(dst.stamp[0], packedFrame + 1.5, `frame ${frame}: stamp rows`);
    assert.equal(dst.stampLightIdx[1], packedFrame + 7);
    assert.equal(dst.sun[3 * GPU_KEYED_CASTER_FLOATS], 0, 'nothing past the rows the counts describe');
    assert.equal(dst.stamp[2 * GPU_KEYED_STAMP_FLOATS], 0);
  }
}));
}

// DX-LIGHTTICK: the shadows' pack (the lighting worker's since LW-6) packs the casters' rows on the frames the renderer draws the shadow maps on (a multiple of the
// interval: lightTick.js), on the first frame at a new interval, and on a frame N or more after the last pack; the frames
// between publish nothing (LW-3: the reader keeps the last pack's light slot).
test('lighting.updateInterval: the casters packed on its multiples, at a new interval, and N frames after the last pack', async () => {
  const worker = await loadWorker('lightingWorker.js', 'lightingWorker');
  // LW-2: the pack is a ShadowPack; LW-6: the lighting worker's, whose _packShadows fills its inputs and runs it.
  const pre = worker._shadowPack;
  pre.shadowsEnabled = true;
  pre.gpuQueueCaps = { maxSun: 8, maxStamp: 8 };
  pre._shadowsPacked = false;
  pre._gpuShadowsResult = null;
  pre._shadowPackInterval = 1;
  pre._shadowPackFrame = 0;
  const packed = [];
  pre._packGpuSun = (dst) => {
    packed.push(pre.input.frame);
    pre._gpuSunKeyed = true;
    dst.sun.fill(1, 0, GPU_KEYED_CASTER_FLOATS);
    return 1;
  };
  pre._stampAgainstSun = () => 0;
  bindSlots(worker, [buffer(), buffer()]);
  const run = (frames) => {
    for (const f of frames) stepPack(worker, f);
  };
  LightingControl.bind(new SharedArrayBuffer(LightingControl.BYTE_LENGTH));
  try {
    run([1, 2, 3]);
    assert.deepEqual(packed, [1, 2, 3], 'no buffer bound or interval 1: every frame');
    packed.length = 0;
    LightingControl.updateInterval = 3;
    run([4, 5, 6, 7, 8, 9, 10]);
    assert.deepEqual(packed, [4, 6, 9], 'the first frame at 3 (4), then the multiples of 3');
    packed.length = 0;
    run([12, 16, 17, 18]);
    assert.deepEqual(packed, [12, 16, 18], 'frames skipped: a pack N frames after the last (16), and the multiples');
    packed.length = 0;
    LightingControl.updateInterval = 1;
    run([19, 20]);
    assert.deepEqual(packed, [19, 20], 'back to 1: every frame');
    assert.equal(published(worker), 3 + 3 + 3 + 2, 'a light slot published on each pack, and on no other frame');
  } finally {
    LightingControl.unbind();
    delete pre._packGpuSun;
    delete pre._stampAgainstSun;
  }
});

// E-191 step 2, DX-ONEPATH step 2: keyed caster rows once Pixi's shadow maps registered them (its keyed header's LIVE
// word, set at load and left set: however far behind the frame being written Pixi's last keyed upload is, a stretch of
// frames it kept included), with their own strides (DX-ONEPATH item 4: and their scan's casters' records).
// DX-ONEPATH item 4: a caster casting a frame of its own (N-188) keeps them keyed (its record goes by key). DX-ONEPATH 4b:
// no rows go full. LW-3: a skipped frame publishes nothing, and its pick is the keyed pack's slot, whole.
test('keyed caster rows follow the registered LIVE word, and a skipped frame\'s pick is their pack', () => atInterval(2, async () => {
  const worker = await loadWorker('lightingWorker.js', 'lightingWorker');
  // LW-2: the pack is a ShadowPack; LW-6: the lighting worker's, whose _packShadows fills its inputs and runs it.
  const pre = worker._shadowPack;
  const header = new Uint32Array(PIXI_KEYED_HEADER_WORDS);
  pre._keyedFrames = true;
  pre._keyedHeader = header;
  pre._keyedKeyBase = 100;
  pre._shadowFramesOn = false;
  const live = (w) => {
    header[PIXI_KEYED_HEADER.LIVE] = w;
    return pre._keyedCastersLive();
  };
  assert.equal(live(0), false, 'not registered');
  assert.equal(live(1), true, 'registered');
  header[PIXI_KEYED_HEADER.DRAWN] = 30;
  assert.equal(pre._keyedCastersLive(), true, 'Pixi\'s last keyed frame ten behind (frames kept): still keyed rows');
  pre._keyedKeyBase = 0;
  assert.equal(live(1), false, 'no entity keys');
  pre._keyedKeyBase = 100;
  pre._shadowFramesOn = true;
  assert.equal(live(1), true, 'a caster casting a frame of its own: still keyed rows');
  pre._shadowFramesOn = false;

  pre.shadowsEnabled = true;
  pre.gpuQueueCaps = { maxSun: 8, maxStamp: 8 };
  pre._shadowsPacked = false;
  pre._gpuShadowsResult = null;
  let packs = 0;
  pre._packGpuSun = (dst) => {
    packs++;
    pre._gpuSunKeyed = true;
    dst.sun.fill(packs, 0, 3 * GPU_KEYED_CASTER_FLOATS);
    dst.sunWaysFrame[0] = 100 + packs;
    dst.sunWays.fill(packs, 0, 2 * GPU_CASTER_WAY_UPDATE_WORDS);
    pre._gpuSunWays = 2;
    return 3;
  };
  pre._stampAgainstSun = (dst) => {
    dst.stamp.fill(packs + 0.5, 0, 2 * GPU_KEYED_STAMP_FLOATS);
    return 2;
  };
  bindSlots(worker, [buffer(), buffer()]);
  header[PIXI_KEYED_HEADER.LIVE] = 41;
  const res = stepPack(worker, 41);
  assert.equal(res.keyed, true);
  assert.equal(published(worker), 1);
  assert.equal(stepPack(worker, 41), null, 'the skipped frame ran no pack');
  assert.equal(packs, 1, 'the skipped frame packed nothing');
  assert.equal(published(worker), 1, 'and published nothing');
  const dst = picked(worker);
  assert.equal(dst.header[LIGHT_HDR_FLAGS] & LIGHT_FLAG_KEYED_CASTERS, LIGHT_FLAG_KEYED_CASTERS, 'the pick: the keyed pack');
  assert.equal(dst.sun[3 * GPU_KEYED_CASTER_FLOATS - 1], 1, 'the keyed sun rows, all of them');
  assert.equal(dst.sun[3 * GPU_KEYED_CASTER_FLOATS], 0, 'and no more');
  assert.equal(dst.stamp[2 * GPU_KEYED_STAMP_FLOATS - 1], 1.5, 'the keyed stamp rows, all of them');
  assert.equal(dst.stamp[2 * GPU_KEYED_STAMP_FLOATS], 0, 'and no more');
  assert.equal(res.ways, 2, 'the scan\'s casters\' records');
  assert.equal(dst.header[LIGHT_HDR_CASTER_WAYS], 2);
  assert.equal(dst.sunWaysFrame[0], 101, 'under its scan\'s number, which Pixi takes once');
  assert.equal(dst.sunWays[2 * GPU_CASTER_WAY_UPDATE_WORDS - 1], 1, 'the updates, all of them');
  assert.equal(dst.sunWays[2 * GPU_CASTER_WAY_UPDATE_WORDS], 0, 'and no more');

  // Frame 41 again (interval 2, packed on it): not its turn, so it publishes nothing.
  header[PIXI_KEYED_HEADER.DRAWN] = 30; // Pixi kept its frames since 30: its casters are still registered
  assert.equal(stepPack(worker, 41), null);
  assert.equal(packs, 1, 'frames kept: the keyed pack stands');
  assert.equal(published(worker), 1);
  assert.equal(picked(worker), dst);
  header[PIXI_KEYED_HEADER.LIVE] = 1;
}));

// DX-ONEPATH 4b: a keyed scan that declines (a caster without an entity key: no full rows take the frame any more) keeps
// last frame's shadows, and says so once. LW-3: it publishes nothing; the pick is last frame's slot.
test('a frame whose keyed caster scan declines keeps last frame\'s shadows, said once', async () => {
  const worker = await loadWorker('lightingWorker.js', 'lightingWorker');
  // LW-2: the pack is a ShadowPack; LW-6: the lighting worker's, whose _packShadows fills its inputs and runs it.
  const pre = worker._shadowPack;
  delete pre._packGpuSun;
  delete pre._stampAgainstSun;
  const header = new Uint32Array(PIXI_KEYED_HEADER_WORDS);
  header[PIXI_KEYED_HEADER.LIVE] = 1;
  Object.assign(pre, { _keyedFrames: true, _keyedHeader: header, _keyedKeyBase: 100, shadowsEnabled: true,
    gpuQueueCaps: { maxSun: 8, maxStamp: 8 }, _shadowsPacked: false,
    _gpuShadowsResult: null, _casterScanTick: 1e9, _keyedScanDeclinedWarned: false, _gpuSunWays: 0 });
  const savedPack = pre._gpuPackWasm;
  pre._gpuPackWasm = null;
  let scans = 0;
  pre._keyedSunFrames = () => null;
  pre._casterWaysFor = () => null;
  pre._stampAgainstSun = () => 1;
  pre._writeStampLightIds = () => 0;
  bindSlots(worker, [buffer(), buffer()]);
  const realPack = pre._packGpuSun;
  // The first frame packs two keyed rows (the scan stood in for), the second declines.
  pre._packGpuSun = function (dst, q) {
    scans++;
    if (scans === 1) {
      this._gpuSunKeyed = true;
      dst.sun.fill(4, 0, 2 * GPU_KEYED_CASTER_FLOATS);
      dst.stamp.fill(5, 0, GPU_KEYED_STAMP_FLOATS);
      return 2;
    }
    return realPack.call(this, dst, q);
  };
  const errors = [];
  const error = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  try {
    const q = { count: 3, type: new Uint8Array(3), shadowH: Float32Array.of(5, 6, 7) };
    let res = stepPack(worker, 41, q);
    assert.equal(res.sun, 2);
    assert.equal(published(worker), 1);
    // No key column: the scan declines.
    res = stepPack(worker, 42, q);
    assert.equal(res.packed, false);
    assert.equal(published(worker), 1, 'nothing published');
    assert.equal(res.sun, 2, 'last frame\'s counts');
    assert.equal(res.keyed, true);
    const dst = picked(worker);
    assert.equal(dst.header[LIGHT_HDR_SUN], 2, 'the pick: last frame\'s slot');
    assert.equal(dst.sun[2 * GPU_KEYED_CASTER_FLOATS - 1], 4, 'last frame\'s rows');
    assert.equal(dst.stamp[GPU_KEYED_STAMP_FLOATS - 1], 5);
    stepPack(worker, 43, q);
  } finally {
    console.error = error;
    delete pre._packGpuSun;
    delete pre._stampAgainstSun;
    delete pre._keyedSunFrames;
    delete pre._casterWaysFor;
    delete pre._writeStampLightIds;
    pre._gpuPackWasm = savedPack;
  }
  assert.equal(errors.length, 1, 'said once');
  assert.match(errors[0], /declined a frame/);
});

// E-191 step 2: the sun's keyed rows read the main queue's keys through the GPU pack's view of it; without them every
// frame fell back to the full rows.
test('the GPU pack\'s view of the main queue carries its keys', async () => {
  const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  const key = new Uint32Array(4);
  const q = pre._spritePack._gpuSoAFromViews({ count: new Int32Array([3]), key, shadowH: new Float32Array(4), type: new Uint8Array(4) });
  assert.equal(q.count, 3);
  assert.equal(q.key, key);
  pre.renderQueueKey = key;
  assert.equal(pre._spritePack._gpuSoAFromBound().key, key);
});

// DX-ONEPATH 4b: until Pixi's shadow maps register the keyed casters (LIVE 0: at load, before the workers start, so no
// scene's frame meets it), a frame waits: no caster rows, not the full rows (the lamps' lights are still gathered).
test('a frame before Pixi registers the keyed casters sends no caster rows', async () => {
  const worker = await loadWorker('lightingWorker.js', 'lightingWorker');
  // LW-2: the pack is a ShadowPack; LW-6: the lighting worker's, whose _packShadows fills its inputs and runs it.
  const pre = worker._shadowPack;
  delete pre._packGpuSun; // the tests above stood in for it
  const header = new Uint32Array(PIXI_KEYED_HEADER_WORDS);
  Object.assign(pre, {
    _keyedFrames: true,
    _keyedHeader: header,
    _keyedKeyBase: 100,
    shadowsEnabled: true,
    gpuQueueCaps: { maxSun: 8, maxStamp: 8 },
    _shadowsPacked: false,
    _gpuShadowsResult: null,
    _casterScanTick: 1e9,
  });
  let stamped = -1;
  pre._stampAgainstSun = (dst, sun, sunN) => {
    stamped = sunN;
    return 0;
  };
  const q = { count: 3, type: new Uint8Array(3), shadowH: Float32Array.of(5, 6, 7), key: Uint32Array.of(0, 1, 2) };
  const slots = bindSlots(worker, [buffer(), buffer()]);
  for (const slot of slots) slot.sun.fill(-1);
  const res = stepPack(worker, 41, q);
  assert.equal(res.sun, 0, 'no sun rows');
  assert.equal(res.keyed, false);
  assert.equal(stamped, 0, 'the stamp still gathers the lamps\' lights, with no caster');
  assert.ok(slots.every((slot) => slot.sun.every((v) => v === -1)), 'nothing written');
  assert.equal(picked(worker).header[LIGHT_HDR_SUN], 0, 'a slot with no sun rows published');
});
