import test from 'node:test';
import assert from 'node:assert/strict';

import { GPU_POSE_FLOATS, GPU_SPACE_SCREEN, GPU_SPACE_WORLD, GPU_SPRITE_FLOATS, GPU_STATIC_FLOATS, makePackContext } from '../../src/render/gpuQueueLayout.js';
import { packInstancedRows, packSplitRows } from '../reference/gpuPackJs.mjs';

// E-82b: the JS oracle packSplitRows (tests/reference/gpuPackJs.mjs) holds the 15-float row's terms bit for bit, split
// into a pose stream and a static stream. The keyed packs' tests compare with it (the split kernel it was the oracle of
// went in DX-ONEPATH step 3).

const N = 6000;
// Where each stream's float sits in the 15-float row (gpuQueueLayout.js packInstancedRows).
const POSE_FROM_ROW = [0, 1, 6, 7];
const STATIC_FROM_ROW = [2, 3, 4, 5, 8, 9, 10, 11, 12, 13, 14];

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function setup(seed) {
  const rng = mulberry32(seed);
  const f32 = () => new Float32Array(N);
  const q = {
    count: N, x: f32(), y: f32(), scaleX: f32(), scaleY: f32(), rotC: f32(), rotS: f32(), z: f32(), alpha: f32(),
    tint: new Uint32Array(N), textureId: new Uint32Array(N), anchorX: f32(), anchorY: f32(),
    repeatX: new Uint16Array(N), repeatY: new Uint16Array(N), tileMulX: f32(), tileMulY: f32(),
    tileOffsetU: new Uint32Array(N), tileOffsetV: new Uint32Array(N),
    shadowH: f32(), shadowOffX: f32(), shadowOffY: f32(), type: new Uint8Array(N),
  };
  for (let i = 0; i < N; i++) {
    q.x[i] = (rng() - 0.5) * 9000;
    q.y[i] = (rng() - 0.5) * 9000;
    q.scaleX[i] = rng() * 3;
    q.scaleY[i] = rng() * 3;
    q.rotC[i] = rng() * 2 - 1;
    q.rotS[i] = rng() * 2 - 1;
    const a = rng();
    q.alpha[i] = a < 0.05 ? NaN : a < 0.1 ? -0.5 : a < 0.15 ? 1.7 : rng();
    q.tint[i] = (rng() * 0xffffffff) >>> 0;
    q.textureId[i] = (rng() * 65535) | 0;
    q.anchorX[i] = rng();
    q.anchorY[i] = rng();
    q.tileMulX[i] = rng() < 0.5 ? 0 : rng() * 4;
    q.tileMulY[i] = rng() < 0.5 ? 0 : rng() * 4;
    q.tileOffsetU[i] = (rng() * 65535) | 0;
    q.tileOffsetV[i] = (rng() * 65535) | 0;
    q.type[i] = (rng() * 7) | 0;
  }
  const order = Array.from({ length: N }, (_, i) => i).sort(() => rng() - 0.5);
  return { q, order };
}

/** The 15-float rows packInstancedRows writes, split by hand into the two streams. */
function reference(q, opts, capacity) {
  const rows = new Float32Array(N * GPU_SPRITE_FLOATS);
  const rowsU32 = new Uint32Array(rows.buffer);
  const ctx = makePackContext(q, opts, capacity, {});
  const n = packInstancedRows(q, ctx, rows, rowsU32, GPU_SPRITE_FLOATS, capacity, false);
  const pose = new Uint32Array(n * GPU_POSE_FLOATS);
  const stat = new Uint32Array(n * GPU_STATIC_FLOATS);
  for (let k = 0; k < n; k++) {
    for (let j = 0; j < GPU_POSE_FLOATS; j++) pose[k * GPU_POSE_FLOATS + j] = rowsU32[k * GPU_SPRITE_FLOATS + POSE_FROM_ROW[j]];
    for (let j = 0; j < GPU_STATIC_FLOATS; j++) stat[k * GPU_STATIC_FLOATS + j] = rowsU32[k * GPU_SPRITE_FLOATS + STATIC_FROM_ROW[j]];
  }
  return { n, pose, stat, particles: ctx.particleCount };
}

function sameWords(want, got, label) {
  assert.equal(got.length, want.length, `${label}: length`);
  for (let k = 0; k < want.length; k++) {
    if (want[k] !== got[k]) assert.fail(`${label}: word ${k} ${want[k]} vs ${got[k]}`);
  }
}

const words = (f32, n) => new Uint32Array(f32.buffer, f32.byteOffset, n);

const CASES = (s) => [
  ['dense', { space: GPU_SPACE_WORLD, type: s.q.type }, N],
  ['indices', { space: GPU_SPACE_WORLD, indices: Uint32Array.from(s.order), indexCount: N, type: s.q.type }, N],
  ['short list', { space: GPU_SPACE_WORLD, indices: Uint32Array.from(s.order), indexCount: 777, type: s.q.type }, N],
  ['capacity under count', { space: GPU_SPACE_WORLD, indices: Uint32Array.from(s.order), indexCount: N, type: s.q.type }, 1234],
  ['depthDenom', { space: GPU_SPACE_WORLD, indices: Uint32Array.from(s.order), indexCount: 777, type: s.q.type, depthDenom: 5000 }, N],
  ['no type column', { space: GPU_SPACE_WORLD }, N],
];

test('the two streams take the bytes of a row', () => {
  assert.equal(GPU_POSE_FLOATS + GPU_STATIC_FLOATS, GPU_SPRITE_FLOATS);
});

test('packSplitRows holds the 15-float row\'s terms', () => {
  for (const seed of [1, 2]) {
    const s = setup(seed);
    for (const [label, opts, cap] of CASES(s)) {
      const ref = reference(s.q, opts, cap);
      const pose = new Float32Array(N * GPU_POSE_FLOATS);
      const stat = new Float32Array(N * GPU_STATIC_FLOATS);
      const ctx = makePackContext(s.q, opts, cap, {});
      const n = packSplitRows(s.q, ctx, pose, stat, new Uint32Array(stat.buffer), cap);
      assert.equal(n, ref.n, `${label}: rows`);
      assert.equal(ctx.particleCount, ref.particles, `${label}: particles`);
      sameWords(ref.pose, words(pose, n * GPU_POSE_FLOATS), `${label}: pose`);
      sameWords(ref.stat, words(stat, n * GPU_STATIC_FLOATS), `${label}: statics`);
    }
  }
});

test('the pose alone matches, and the oracle declines what the fast path does not take', () => {
  const s = setup(4);
  const { q } = s;
  const opts = { space: GPU_SPACE_WORLD, type: q.type };
  const ref = reference(q, opts, N);
  const pose = new Float32Array(N * GPU_POSE_FLOATS);
  const jsCtx = makePackContext(q, opts, N, {});
  assert.equal(packSplitRows(q, jsCtx, pose, null, null, N), ref.n);
  sameWords(ref.pose, words(pose, ref.n * GPU_POSE_FLOATS), 'pose');
  assert.equal(jsCtx.particleCount, ref.particles, 'particles');

  const declined = (o) => packSplitRows(q, makePackContext(q, o, N, {}), new Float32Array(N * 4), null, null, N);
  assert.equal(declined({ space: GPU_SPACE_SCREEN, zoom: 1 }), -1, 'screen space');
  assert.equal(declined({ space: GPU_SPACE_WORLD, type: q.type, includeType: 3 }), -1, 'type filter');
});
