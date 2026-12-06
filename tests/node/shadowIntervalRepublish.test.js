import test from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker } from '../bench/workerHarness.mjs';
import {
  GPU_CASTER_WAY_UPDATE_WORDS, GPU_KEYED_CASTER_FLOATS, GPU_KEYED_STAMP_FLOATS,
} from '../../src/render/gpuQueueLayout.js';
import { PIXI_KEYED_HEADER, PIXI_KEYED_HEADER_WORDS } from '../../src/util/wasmMemoryMap.js';

// B29 (shadow republish with shadowUpdateInterval > 1). On a skipped shadow
// frame pre-render reported the last pack's counts, but the GPU queue buffer
// alternates every frame: the buffer being published held rows from an older
// pack, or none (interval 2 always packs into the same buffer), so shadows
// drew garbage every other frame. A skipped frame now copies the last pack in.

function buffer() {
  return {
    sun: new Float32Array(8 * GPU_KEYED_CASTER_FLOATS),
    stamp: new Float32Array(8 * GPU_KEYED_STAMP_FLOATS),
    stampLightIdx: new Uint16Array(8),
    // DX-ONEPATH item 4: the keyed scan's number and its casters' records' updates, after the keyed sun rows.
    sunWaysFrame: new Uint32Array(1),
    sunWays: new Uint32Array(4 * GPU_CASTER_WAY_UPDATE_WORDS),
  };
}

test('every published shadow buffer holds the rows its counts describe', async () => {
  const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  pre.shadowsEnabled = true;
  pre.gpuQueueCaps = { maxSun: 8, maxStamp: 8 };
  pre.shadowUpdateInterval = 2;
  pre._shadowUpdateTick = 0;
  pre._gpuShadowsFrom = null;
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

  const bufs = [buffer(), buffer()];
  for (frame = 0; frame < 6; frame++) {
    const dst = bufs[frame & 1];
    const res = pre._packGpuShadows(dst, {});
    const packedFrame = frame - (frame % 2); // interval 2: packs on even ticks
    assert.equal(res.sun, 3);
    assert.equal(dst.sun[0], packedFrame + 1, `frame ${frame}: sun rows`);
    assert.equal(dst.sun[3 * GPU_KEYED_CASTER_FLOATS - 1], packedFrame + 1);
    assert.equal(dst.stamp[0], packedFrame + 1.5, `frame ${frame}: stamp rows`);
    assert.equal(dst.stampLightIdx[1], packedFrame + 7);
  }
});

// E-191 step 2, DX-ONEPATH step 2: keyed caster rows once Pixi's shadow maps registered them (its keyed header's LIVE
// word, set at load and left set: however far behind the frame being written Pixi's last keyed upload is, a stretch of
// frames it kept included), republished with their own strides (DX-ONEPATH item 4: and their scan's casters' records).
// DX-ONEPATH item 4: a caster casting a frame of its own (N-188) keeps them keyed (its record goes by key). DX-ONEPATH 4b:
// no rows go full, so a skipped frame always republishes.
test('keyed caster rows follow the registered LIVE word, and a skipped frame republishes them', async () => {
  const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  const header = new Uint32Array(PIXI_KEYED_HEADER_WORDS);
  pre._keyedFrames = true;
  pre._keyedHeader = header;
  pre._keyedKeyBase = 100;
  pre._shadowFramesOn = false;
  pre.renderQueueFrame = 40; // writing frame 41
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
  pre.shadowUpdateInterval = 2;
  pre._shadowUpdateTick = 0;
  pre._gpuShadowsFrom = null;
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
  const bufs = [buffer(), buffer()];
  header[PIXI_KEYED_HEADER.LIVE] = 41;
  let res = pre._packGpuShadows(bufs[0], {});
  assert.equal(res.keyed, true);
  res = pre._packGpuShadows(bufs[1], {});
  assert.equal(packs, 1, 'the skipped frame republished');
  assert.equal(res.keyed, true);
  assert.equal(bufs[1].sun[3 * GPU_KEYED_CASTER_FLOATS - 1], 1, 'the keyed sun rows, all of them');
  assert.equal(bufs[1].sun[3 * GPU_KEYED_CASTER_FLOATS], 0, 'and no more');
  assert.equal(bufs[1].stamp[2 * GPU_KEYED_STAMP_FLOATS - 1], 1.5, 'the keyed stamp rows, all of them');
  assert.equal(bufs[1].stamp[2 * GPU_KEYED_STAMP_FLOATS], 0, 'and no more');
  assert.equal(res.ways, 2, 'the scan\'s casters\' records');
  assert.equal(bufs[1].sunWaysFrame[0], 101, 'under its scan\'s number, which Pixi takes once');
  assert.equal(bufs[1].sunWays[2 * GPU_CASTER_WAY_UPDATE_WORDS - 1], 1, 'the updates, all of them');
  assert.equal(bufs[1].sunWays[2 * GPU_CASTER_WAY_UPDATE_WORDS], 0, 'and no more');

  pre._shadowUpdateTick = 1; // the next frame skips
  header[PIXI_KEYED_HEADER.DRAWN] = 30; // Pixi kept its frames since 30: its casters are still registered
  res = pre._packGpuShadows(bufs[0], {});
  assert.equal(packs, 1, 'frames kept: the keyed rows republished');
  header[PIXI_KEYED_HEADER.LIVE] = 1;
});

// DX-ONEPATH 4b: a keyed scan that declines (a caster without an entity key: no full rows take the frame any more) keeps
// last frame's shadows, and says so once.
test('a frame whose keyed caster scan declines keeps last frame\'s shadows, said once', async () => {
  const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  delete pre._packGpuSun;
  delete pre._stampAgainstSun;
  const header = new Uint32Array(PIXI_KEYED_HEADER_WORDS);
  header[PIXI_KEYED_HEADER.LIVE] = 1;
  Object.assign(pre, { _keyedFrames: true, _keyedHeader: header, _keyedKeyBase: 100, shadowsEnabled: true,
    gpuQueueCaps: { maxSun: 8, maxStamp: 8 }, shadowUpdateInterval: 1, _shadowUpdateTick: 0, _gpuShadowsFrom: null,
    _gpuShadowsResult: null, _casterScanTick: 1e9, _keyedScanDeclinedWarned: false, _gpuSunWays: 0 });
  const savedPack = pre._gpuPackWasm;
  pre._gpuPackWasm = null;
  let scans = 0;
  pre._keyedSunFrames = () => null;
  pre._casterWaysFor = () => null;
  pre._stampAgainstSun = () => 1;
  pre._writeStampLightIds = () => 0;
  const bufs = [buffer(), buffer()];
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
    let res = pre._packGpuShadows(bufs[0], { count: 3, type: new Uint8Array(3), shadowH: Float32Array.of(5, 6, 7) });
    assert.equal(res.sun, 2);
    // No key column: the scan declines.
    res = pre._packGpuShadows(bufs[1], { count: 3, type: new Uint8Array(3), shadowH: Float32Array.of(5, 6, 7) });
    assert.equal(res.sun, 2, 'last frame\'s counts');
    assert.equal(res.keyed, true);
    assert.equal(bufs[1].sun[2 * GPU_KEYED_CASTER_FLOATS - 1], 4, 'last frame\'s rows copied in');
    assert.equal(bufs[1].stamp[GPU_KEYED_STAMP_FLOATS - 1], 5);
    pre._packGpuShadows(bufs[0], { count: 3, type: new Uint8Array(3), shadowH: Float32Array.of(5, 6, 7) });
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
  const q = pre._gpuSoAFromViews({ count: new Int32Array([3]), key, shadowH: new Float32Array(4), type: new Uint8Array(4) });
  assert.equal(q.count, 3);
  assert.equal(q.key, key);
  pre.renderQueueKey = key;
  assert.equal(pre._gpuSoAFromBound().key, key);
});

// DX-ONEPATH 4b: until Pixi's shadow maps register the keyed casters (LIVE 0: at load, before the workers start, so no
// scene's frame meets it), a frame waits: no caster rows, not the full rows (the lamps' lights are still gathered).
test('a frame before Pixi registers the keyed casters sends no caster rows', async () => {
  const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  delete pre._packGpuSun; // the tests above stood in for it
  const header = new Uint32Array(PIXI_KEYED_HEADER_WORDS);
  Object.assign(pre, {
    _keyedFrames: true,
    _keyedHeader: header,
    _keyedKeyBase: 100,
    shadowsEnabled: true,
    gpuQueueCaps: { maxSun: 8, maxStamp: 8 },
    shadowUpdateInterval: 1,
    _shadowUpdateTick: 0,
    _gpuShadowsFrom: null,
    _gpuShadowsResult: null,
    _casterScanTick: 1e9,
  });
  let stamped = -1;
  pre._stampAgainstSun = (dst, sun, sunN) => {
    stamped = sunN;
    return 0;
  };
  const q = { count: 3, type: new Uint8Array(3), shadowH: Float32Array.of(5, 6, 7), key: Uint32Array.of(0, 1, 2) };
  const dst = buffer();
  dst.sun.fill(-1);
  const res = pre._packGpuShadows(dst, q);
  assert.equal(res.sun, 0, 'no sun rows');
  assert.equal(res.keyed, false);
  assert.equal(stamped, 0, 'the stamp still gathers the lamps\' lights, with no caster');
  assert.ok(dst.sun.every((v) => v === -1), 'nothing written');
});
