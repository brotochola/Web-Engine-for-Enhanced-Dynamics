import test from 'node:test';
import assert from 'node:assert/strict';

import { customLayerCollector, loadWorker } from '../bench/workerHarness.mjs';
import { mulberry32 } from '../bench/microbenchHelpers.mjs';
import {
  bindCollect, castShadows, collectMemory, fillCasters, rowIndexMismatches, staleRowIndex, useBodies, useFrameSizes, useSortY,
} from '../bench/preRenderCollectKernel.mjs';
import { collectVisibleEntitiesJs } from '../reference/preRenderCollectJs.mjs';
import { Query } from '../../src/core/query.js';
import { Layer } from '../../src/core/layer.js';
import { Transform } from '../../src/components/transform.js';

// E-76 W4b, the sprite collect kernel (wasm/preRenderCollect.c). On the same bytes, the worker's collect through
// the kernel must leave the main collector, a custom layer's collector, the visible count and the overflow warning
// exactly as the JS collect (tests/reference) leaves them: every sprite with no layer mask written by the
// kernel (with a body, its published pose; with Y-sort, its foot line), every masked one, and every one whose
// sort line needs a frame not resolved yet, through collectRenderable at its place in the walk.

const N = 3000;
const CULL_ANCHORS = [[0.5, 1], [0.5, 1], [0.5, 0.5], [0, 0], [1, 1], [0.45, 0.95], [-0.5, 1.5], [NaN, 0.25]];

function fill(m, seed, { masked }) {
  const rng = mulberry32(seed);
  const v = m.views;
  const odd = () => [0, -0, NaN][(rng() * 3) | 0];
  for (let i = 0; i < N; i++) {
    v.tActive[i] = rng() < 0.92 ? 1 : 0;
    v.x[i] = (rng() - 0.3) * 4000;
    v.y[i] = (rng() - 0.3) * 2600;
    v.rotC[i] = rng() < 0.05 ? odd() : Math.cos(rng() * 6.3);
    v.rotS[i] = rng() < 0.05 ? odd() : Math.sin(rng() * 6.3);
    v.sActive[i] = rng() < 0.95 ? 1 : 0;
    v.sVisible[i] = rng() < 0.95 ? 1 : 0;
    v.halfW[i] = rng() < 0.1 ? odd() : rng() * 60;
    v.halfH[i] = rng() < 0.1 ? odd() : rng() * 60;
    v.sheet[i] = rng() < 0.03 ? 0 : 1 + ((rng() * 3) | 0);
    if (v.visualRange) v.visualRange[i] = rng() < 0.3 ? odd() : rng() * 200;
    // N-140: the cull pads with the reach from the anchor: feet, centre, corners, outside the sprite, NaN.
    const [ax, ay] = CULL_ANCHORS[(rng() * CULL_ANCHORS.length) | 0];
    v.anchorX[i] = ax;
    v.anchorY[i] = ay;
    if (v.mask) v.mask[i] = 0;
  }
  // The bodies' two generations: unit rotations, a few never published (zeros), some unturned between them.
  const unit = (a) => [Math.cos(a), Math.sin(a)];
  for (let i = 0; i < N; i++) {
    v.rb[i] = rng() < 0.6 ? 1 : 0;
    const dead = rng() < 0.05;
    const [c, s] = unit(rng() * 6.3);
    v.px[i] = v.x[i] + (rng() - 0.5) * 8;
    v.py[i] = v.y[i] + (rng() - 0.5) * 8;
    v.pc[i] = dead ? 0 : c;
    v.ps[i] = dead ? 0 : s;
    const still = rng() < 0.3;
    const [c0, s0] = still ? [c, s] : unit(rng() * 6.3);
    const unborn = rng() < 0.05;
    v.qx[i] = v.px[i] + (rng() - 0.5) * 6;
    v.qy[i] = v.py[i] + (rng() - 0.5) * 6;
    v.qc[i] = unborn ? 0 : c0;
    v.qs[i] = unborn ? 0 : s0;
  }
  // The sort line: feet-anchored sprites and others, flipped ones, own facings, unresolved and unknown frames.
  const anchors = [[0.5, 1], [0.5, 0.5], [0.5, 0.98], [1, 0.5], [0, 0.66]];
  const frames = v.frameW.length;
  for (let f = 0; f < frames; f++) {
    v.frameW[f] = 1 + ((rng() * 200) | 0);
    v.frameH[f] = 1 + ((rng() * 200) | 0);
  }
  for (let i = 0; i < N; i++) {
    const [ax, ay] = anchors[(rng() * anchors.length) | 0];
    v.anchorX[i] = ax;
    v.anchorY[i] = ay;
    v.scaleX[i] = 0.3 + rng() * 2;
    v.scaleY[i] = (rng() < 0.2 ? -1 : 1) * (0.3 + rng() * 2);
    v.inherit[i] = rng() < 0.5 ? 1 : 0;
    const [fc, fs] = unit(rng() * 6.3);
    v.faceC[i] = fc;
    v.faceS[i] = fs;
    v.lastTexture[i] = rng() < 0.05 ? 0xFFFFFF : (rng() * (frames + 4)) | 0;
  }
  if (masked && v.mask) {
    for (let i = 0; i < N; i++) {
      if (rng() < 0.04) v.mask[i] = 1 << masked.fx;
      else if (rng() < 0.02) v.mask[i] = (1 << masked.fx) | Layer.entitiesMask();
    }
  }
  // DX-WORLD3D 1b: heights from their own stream (the rest stays as it was): flyers whose lift brings them on screen or
  // takes them off, a few below the floor, -0.
  const rz = mulberry32(seed ^ 0x2d3d);
  for (let i = 0; i < N; i++) {
    const p = rz();
    v.z[i] = p < 0.3 ? rz() * 900 : p < 0.35 ? -rz() * 120 : p < 0.37 ? -0 : 0;
  }
  fillCasters(m, mulberry32(seed ^ 0xca57));
}

function camera(pre, { skipCull, rot }) {
  pre.cameraData = {};
  pre._querySpriteRenderer = null;
  pre.canvasWidth = 1280;
  pre.canvasHeight = 720;
  pre.cullingRatio = 0.05;
  pre._skipCullMode = skipCull ? 1 : 0;
  pre.skipCull = skipCull;
  pre._frameCameraZoom = 0.8;
  pre._frameCameraX = 600;
  pre._frameCameraY = 420;
  pre._frameCameraRot = rot;
  pre.renderQueueEnabled = true;
  pre._entitySortY = false;
  pre._collectEntityGlow = () => {};
  pre._poseX = null;
  pre._rbActive = null;
}

function reset(pre, m, fx) {
  m.views.oY.fill(0);
  m.views.oType.fill(0);
  m.views.oIndex.fill(0);
  for (const a of [m.views.oX, m.views.oPy, m.views.oRc, m.views.oRs, m.views.oZ]) a.fill(0);
  pre._renderableCount = 0;
  pre.visibleEntitiesCount = 0;
  pre._renderQueueOverflowWarned = false;
  pre._customLayerCollectors = {
    [fx]: customLayerCollector(N),
  };
}

function snapshot(pre, m, fx) {
  const n = pre._renderableCount;
  const bits = (a) => Array.from(new Uint32Array(a.buffer, a.byteOffset, n));
  const v = m.views;
  const c = pre._customLayerCollectors[fx];
  return {
    n,
    visible: pre.visibleEntitiesCount,
    warned: pre._renderQueueOverflowWarned,
    type: Array.from(v.oType.subarray(0, n)),
    index: Array.from(v.oIndex.subarray(0, n)),
    y: bits(v.oY), x: bits(v.oX), py: bits(v.oPy), rc: bits(v.oRc), rs: bits(v.oRs), z: bits(v.oZ),
    fx: { count: c.count, index: Array.from(c.index.subarray(0, c.count)), y: Array.from(c.y.subarray(0, c.count)) },
  };
}

const CASES = [
  { name: 'cull, a straight camera', skipCull: false, rot: 0, edges: true },
  { name: 'skipCull (BunnyMark)', skipCull: true, rot: 0, edges: true },
  { name: 'a turned camera', skipCull: false, rot: 0.6, edges: true },
  { name: 'masked sprites through collectRenderable', skipCull: false, rot: 0, masked: true, edges: true },
  { name: 'a full collector', skipCull: true, rot: 0, maxItems: 1000 },
  { name: 'the sprite query\'s list', skipCull: false, rot: 0.3, masked: true, list: true },
  { name: 'no layer mask and no visual range columns', skipCull: false, rot: 0, bare: true },
  { name: 'shadows from the air', skipCull: false, rot: 0, masked: true, land: [0.8, -0.5, 0, 0] },
  { name: 'shadows from the air, a turned camera, lamps', skipCull: false, rot: 0.6, masked: true, land: [-0.3, 1.4, 2.5, 320] },
  { name: 'shadows from the air, Y-sort and bodies, lamps alone', skipCull: false, rot: 0, sortY: true, bodies: {}, land: [0, 0, 0.7, 500] },
  { name: 'shadows from the air, Y-sort and bodies, a turned camera', skipCull: false, rot: -1.1, sortY: true, bodies: { interpolate: true, alpha: 0.4 }, land: [1.2, 0.4, 0, 0] },
  // Casters on the floor too, as tall as their pictures or their own frames: land's px of height a drawn px, and the insets.
  { name: 'shadows from the floor, a low sun', skipCull: false, rot: 0, masked: true, land: [2.1, -1.2, 0, 0, 1.4, 20, 10], frames: true },
  { name: 'shadows from the floor, a turned camera', skipCull: false, rot: 0.6, list: true, land: [-1.6, 0.9, 0, 0, 1, 36, 4], frames: true },
  { name: 'shadows from the floor, lamps', skipCull: false, rot: 0, land: [0, 0, 3, 260, 1.2, 12, 12], frames: true },
  { name: 'shadows from the floor, no frame sizes', skipCull: false, rot: 0, land: [1.7, 1.1, 1.5, 180, 1.1, 0, 0] },
  { name: 'shadows from the floor, Y-sort and bodies, runs of ids, a turned camera, lamps', skipCull: false, rot: -2.3, sortY: true, bodies: { interpolate: true, alpha: 0.4 }, runs: 0.93, land: [1.2, 0.4, 2, 300, 1.4, 20, 20] },
  { name: 'shadows from the floor, runs of ids, a low sun', skipCull: false, rot: 0, runs: 0.93, land: [-2.2, 0.3, 0, 0, 1.4, 25, 25], frames: true },
  { name: 'bodies, the latched pose', skipCull: false, rot: 0, bodies: {} },
  { name: 'bodies, interpolated', skipCull: false, rot: 0, bodies: { interpolate: true, alpha: 0.37 }, edges: true },
  { name: 'bodies, the first publish', skipCull: false, rot: 0, bodies: { interpolate: true, alpha: 0.6, prev: false } },
  { name: 'Y-sort, with frames handed back', skipCull: false, rot: 0, sortY: true },
  { name: 'Y-sort and bodies, a turned camera', skipCull: false, rot: 0.6, sortY: true, bodies: { interpolate: true, alpha: 0.81 } },
  { name: 'Y-sort and bodies, the list, masked', skipCull: false, rot: 0, masked: true, list: true, sortY: true, bodies: {} },
  { name: 'Y-sort, a full collector', skipCull: true, rot: 0, maxItems: 1000, sortY: true },
  { name: 'Y-sort on halves and negative zeros (Math.round)', skipCull: true, rot: 0, sortY: true, halves: true },
  { name: 'Y-sort before the emit kernel\'s texture tables (no frame sizes)', skipCull: false, rot: 0, sortY: true, noTables: true },
  // E-609: nothing culled and a list in order, so the kernel takes four consecutive ids at a time where it can.
  { name: 'runs of ids', skipCull: true, rot: 0, runs: 0.93 },
  { name: 'runs of ids, every sprite alike', skipCull: true, rot: 0, runs: 1, plain: true, edges: true },
  { name: 'runs of ids, masked sprites through collectRenderable', skipCull: true, rot: 0, masked: true, runs: 0.93 },
  { name: 'runs of ids, a full collector', skipCull: true, rot: 0, maxItems: 1002, runs: 0.93 },
  { name: 'runs of ids, no layer mask column', skipCull: true, rot: 0, bare: true, runs: 0.93 },
  { name: 'few runs of ids', skipCull: true, rot: 0, runs: 0.4 },
  { name: 'runs of ids under a cull', skipCull: false, rot: 0, runs: 0.93, edges: true },
  // E-618: the cull's screen before the walk, whose stops are places in the ids it kept.
  { name: 'runs of ids under a cull, masked, Y-sort and bodies', skipCull: false, rot: 0, runs: 0.93, masked: true, sortY: true, bodies: {} },
  { name: 'runs of ids, a turned camera, shadows from the air', skipCull: false, rot: 0.6, runs: 0.93, masked: true, land: [-0.3, 1.4, 2.5, 320] },
  { name: 'runs of ids with bodies and a Y-sort', skipCull: true, rot: 0, runs: 0.93, sortY: true, bodies: {} },
];

/** Sprites that are all the same to the collect but for their poses: every four ids are a run it takes. */
function plain(m) {
  for (const name of ['tActive', 'sActive', 'sVisible', 'sheet']) m.views[name].fill(1);
}

/** Y-sort with no texture metadata: the emit kernel holds no frame sizes, and the JS has none. */
function beforeTables(pre) {
  pre._emitWasm.texturesReady = false;
  pre._emitWasm.frames = 0;
  pre.frameWidth = null;
  pre.frameHeight = null;
}

// Feet-anchored sprites whose sort line is the pose itself, on the values Math.round treats apart.
const HALVES = [-0.5, -1.5, -2.5, -0.25, -0, 0, 0.5, 1.5, 2.5, -0.75, 8388607.5, -8388607.5, 1e-30, -1e-30];

function halves(m) {
  const v = m.views;
  for (let i = 0; i < N; i++) {
    if (i % 3) continue;
    v.y[i] = HALVES[(i / 3) % HALVES.length];
    v.anchorX[i] = 0.5;
    v.anchorY[i] = 1;
    v.rb[i] = 0;
  }
}

// E-687, E-688: the main collector's rows [0, n) as a snapshot holds them, their z and turn words or-ed as the worker's
// _poseSeen bits (2: a z that is not +0, 4: a turn that is not (1, +0)).
function poseSeenOf(s) {
  let seen = 0;
  for (let r = 0; r < s.n; r++) {
    if (s.z[r] !== 0) seen |= 2;
    if (s.rc[r] !== 0x3f800000 || s.rs[r] !== 0) seen |= 4;
  }
  return seen;
}

// N-722: the collect keeps the words it or-s in fewer registers (a run of four narrows its rows' z and turn words into one
// vector, a row's go into one 64-bit word): the word must say what the rows hold whichever bits they hold, at every lane of
// a run of four (rows 0 .. 3) and alone. z: -0, the least denormal, denormals with bits in one 16-bit half alone, the
// largest, 2 and -2, the infinities, NaN, 1 and +0. Turns: a rotS of -0 or NaN (written +0), a rotC a bit off 1, a quarter,
// NaN, a rotS of a denormal (its lowest bit, a high-half bit, negative), the half turn, the quarter turn from -0, (1, +0).
const EDGE_F32 = new Float32Array(1);
const EDGE_U32 = new Uint32Array(EDGE_F32.buffer);
const edgeOf = (bits) => {
  EDGE_U32[0] = bits;
  return EDGE_F32[0];
};
const edgeWord = (x) => {
  EDGE_F32[0] = x;
  return EDGE_U32[0];
};
const Z_EDGES = [-0, edgeOf(1), edgeOf(0x8000), edgeOf(0x10000), edgeOf(0x7fffff), 2, -2, Infinity, -Infinity, NaN, 1, 0];
const TURN_EDGES = [
  [1, -0], [1, NaN], [edgeOf(0x3f800001), 0], [edgeOf(0x3f810000), 0], [0.25, 0], [NaN, 0], [1, edgeOf(1)],
  [1, edgeOf(0x10000)], [1, edgeOf(0x80000001)], [-1, -0], [-1, 0], [-0, 1], [1, 0],
];

/**
 * Each edge word in one sprite's pose at a time, at rows 0 .. 3, the middle and the last: `seen` checks the worker's bits
 * against the rows; without bodies (the pose is the transform's, its rotS through or0) they are what the value says.
 */
function edgeWords(c, pre, v, flat, seen) {
  const rows = [0, 1, 2, 3, flat.n >> 1, flat.n - 1].filter((r) => r < flat.n);
  for (const r of rows) {
    const i = flat.index[r];
    for (const z of Z_EDGES) {
      v.z[i] = z;
      const queued = seen().index.includes(i);
      if (!c.bodies) {
        assert.equal(pre._poseSeen, queued && edgeWord(z) !== 0 ? 2 : 0, `row ${r}: z ${Object.is(z, -0) ? '-0' : z}`);
      }
    }
    v.z[i] = 0;
    for (const [rc, rs] of TURN_EDGES) {
      v.rotC[i] = v.pc[i] = v.qc[i] = rc;
      v.rotS[i] = v.ps[i] = v.qs[i] = rs;
      const queued = seen().index.includes(i);
      const written = (edgeWord(rc) ^ 0x3f800000) | edgeWord(rs === 0 || rs !== rs ? 0 : rs);
      if (!c.bodies) assert.equal(pre._poseSeen, queued && written !== 0 ? 4 : 0, `row ${r}: the turn (${rc}, ${rs})`);
    }
    v.rotC[i] = v.pc[i] = v.qc[i] = 1;
    v.rotS[i] = v.ps[i] = v.qs[i] = 0;
  }
}

/** Every pose upright and on the floor: no z, rotation (1, 0) on the transforms and on both body generations. */
function upright(m) {
  const v = m.views;
  v.z.fill(0);
  v.rotC.fill(1);
  v.rotS.fill(0);
  for (const name of ['pc', 'qc']) v[name].fill(1);
  for (const name of ['ps', 'qs']) v[name].fill(0);
}

for (const c of CASES) {
  test(`the collect kernel leaves the collectors as the JS does: ${c.name}`, async () => {
    Layer.reset();
    Layer.initializeFromConfig({ fx: {} }, { decals: {}, castedShadows: {}, entities: {}, lighting: {} }, true);
    const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
    const realQuery = Query.queryActiveEntities;
    try {
      const m = collectMemory(pre, N, c.maxItems ?? N, c.bare ? { mask: false, visualRange: false } : {});
      const fx = Layer.get('fx').id;
      fill(m, 1234 + CASES.indexOf(c), { masked: c.masked ? { fx } : null });
      camera(pre, c);
      if (c.bodies) useBodies(pre, m, c.bodies);
      if (c.sortY) useSortY(pre, m, (i) => (i * 7) % m.views.frameW.length);
      if (c.noTables) beforeTables(pre);
      if (c.halves) halves(m);
      if (c.list) {
        const rng = mulberry32(99);
        const ids = Uint16Array.from({ length: N }, (_, i) => i).filter(() => rng() < 0.7).sort(() => rng() - 0.5);
        Query.queryActiveEntities = () => ids;
      }
      if (c.plain) plain(m);
      if (c.runs) {
        // A query's list, as a type's active entities give it: in order, the dead ones left out.
        const rng = mulberry32(55);
        const ids = Uint32Array.from({ length: N }, (_, i) => i).filter(() => rng() < c.runs);
        Query.queryActiveEntities = () => ids;
      }
      if (c.frames) useFrameSizes(pre, m);
      else if (!c.sortY) pre._emitWasm = null; // the worker is every case's
      castShadows(pre, c.land);
      const kernel = await bindCollect(m);
      let calls = 0;
      const wrap = (fn) => (...a) => { calls++; return fn(...a); };
      for (const name of c.land ? ['collectSpritesCasting', 'collectSpritesTurnedCasting'] : ['collectSprites', 'collectSpritesTurned']) {
        kernel[name] = wrap(kernel[name]);
      }

      reset(pre, m, fx);
      const warn = console.warn;
      console.warn = () => {};
      collectVisibleEntitiesJs(pre);
      const js = snapshot(pre, m, fx);

      reset(pre, m, fx);
      pre._poseSeen = 0;
      // E-702: a frame after one that asked a drawn pose, the row index as an earlier frame left it.
      staleRowIndex(pre, N);
      pre._rowIndexAsked = true;
      pre._collectWasm = kernel;
      pre.collectVisibleEntities();
      pre._collectWasm = null;
      console.warn = warn;
      const wasm = snapshot(pre, m, fx);
      // The row index the kernel stores beside its rows (and the JS beside the ones it wrote), which _drawnPose reads.
      assert.equal(pre._rowIndexByKernel, true, 'E-702: the kernel indexed the rows');
      assert.deepEqual(rowIndexMismatches(pre, N), [], 'E-702: each entity indexed at its row, drawn at it');
      assert.equal(pre._poseSeen, poseSeenOf(wasm), 'E-687, E-688: the z and turn words the rows hold');

      assert.ok(calls > 0, 'the collect took the kernel');
      if (c.sortY && !c.maxItems) assert.ok(calls > 3, `unresolved frames went back to the JS (${calls} calls)`);
      assert.ok(js.n > 100, `the case queues sprites (${js.n})`);
      if (c.masked) assert.ok(js.fx.count > 10, 'masked sprites reached the fx collector');
      if (c.maxItems) assert.equal(js.warned, true, 'the collector filled');
      assert.deepEqual(wasm, js);
      if (c.land) {
        castShadows(pre);
        reset(pre, m, fx);
        console.warn = () => {};
        collectVisibleEntitiesJs(pre);
        console.warn = warn;
        assert.ok(js.n > pre._renderableCount + 10, `${js.n - pre._renderableCount} are there for their shadows alone`);
        castShadows(pre, c.land);
      }

      // E-702: the first frame that asks a drawn pose after one that asked none: the kernel leaves the index, and
      // _drawnPose builds it from the rows (N-678's _indexRows).
      reset(pre, m, fx);
      staleRowIndex(pre, N);
      pre._rowIndexAsked = false;
      pre._rowsIndexedTo = 0;
      console.warn = () => {};
      pre._collectWasm = kernel;
      pre.collectVisibleEntities();
      pre._collectWasm = null;
      console.warn = warn;
      assert.equal(pre._rowIndexByKernel, false);
      assert.deepEqual(snapshot(pre, m, fx), js, 'the same rows');
      assert.deepEqual(rowIndexMismatches(pre, N), [], 'E-702: built from the rows, each entity drawn at its row');

      // E-687, E-688: every pose upright on the floor, the frame says neither; one sprite's z or turn, the one bit.
      upright(m);
      const seen = () => {
        reset(pre, m, fx);
        pre._poseSeen = 0;
        pre._collectWasm = kernel;
        console.warn = () => {};
        pre.collectVisibleEntities();
        console.warn = warn;
        pre._collectWasm = null;
        const s = snapshot(pre, m, fx);
        assert.equal(pre._poseSeen, poseSeenOf(s), 'the words the rows hold');
        return s;
      };
      const flat = seen();
      assert.equal(pre._poseSeen, 0, 'upright on the floor');
      const v = m.views;
      const rows = [0, flat.n >> 1, flat.n - 1];
      if (c.masked) {
        // A masked sprite the main collector holds too: written by the JS (collectRenderable, _notePose).
        const r = flat.index.findIndex((i) => v.mask[i] !== 0);
        assert.ok(r >= 0, 'a masked sprite in the main collector');
        rows.push(r);
      }
      for (const r of rows) {
        const i = flat.index[r];
        for (const z of [-0, 1e-30, NaN]) {
          v.z[i] = z;
          // A NaN height may take the sprite out of the view (the lift's test): then no row holds it.
          const queued = seen().index.includes(i);
          if (!Number.isNaN(z)) assert.ok(queued, `row ${r}: still queued`);
          assert.equal(pre._poseSeen, queued ? 2 : 0, `row ${r}: z ${Object.is(z, -0) ? '-0' : z}`);
        }
        v.z[i] = 0;
        for (const [rc, rs] of [[1, 1e-7], [0.99999994, 0], [-1, 0]]) {
          v.rotC[i] = rc;
          v.rotS[i] = rs;
          v.pc[i] = v.qc[i] = rc;
          v.ps[i] = v.qs[i] = rs;
          seen();
          assert.equal(pre._poseSeen, 4, `row ${r}: the turn (${rc}, ${rs})`);
        }
        v.rotC[i] = v.pc[i] = v.qc[i] = 1;
        v.rotS[i] = v.ps[i] = v.qs[i] = 0;
      }
      if (c.edges) edgeWords(c, pre, v, flat, seen);
    } finally {
      Query.queryActiveEntities = realQuery;
      Layer.reset();
    }
  });
}

// Close-out group B: the collect runs only in its kernel. A frame it cannot take (no collect regions, as in a memory
// made by hand; a column outside the memory) collects no sprite, and pre-render says why once.
test('a frame the collect kernel cannot take collects no sprite, and says so once', async () => {
  Layer.reset();
  Layer.initializeFromConfig({ fx: {} }, { decals: {}, castedShadows: {}, entities: {}, lighting: {} }, true);
  const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  const errors = [];
  const error = console.error;
  console.error = (msg) => errors.push(String(msg));
  try {
    const m = collectMemory(pre, N, N);
    const fx = Layer.get('fx').id;
    fill(m, 77, { masked: null });
    camera(pre, { skipCull: true, rot: 0 });
    const kernel = await bindCollect(m);
    pre._collectRefusedWarned = false;
    reset(pre, m, fx);
    pre._collectWasm = null;
    pre.collectVisibleEntities();
    pre.collectVisibleEntities();
    assert.equal(pre._renderableCount, 0, 'no kernel: nothing collected');
    assert.equal(errors.filter((e) => e.includes('no collect regions')).length, 1, 'said once');

    pre._collectRefusedWarned = false;
    const x = Transform.x;
    Transform.x = new Float32Array(N);
    reset(pre, m, fx);
    pre._collectWasm = kernel;
    pre.collectVisibleEntities();
    Transform.x = x;
    assert.equal(pre._renderableCount, 0, 'a column outside the memory: nothing collected');
    assert.equal(errors.filter((e) => e.includes('outside the render-queue memory')).length, 1);

    reset(pre, m, fx);
    pre.collectVisibleEntities();
    pre._collectWasm = null;
    assert.ok(pre._renderableCount > 100, `the column back, the kernel collects (${pre._renderableCount})`);
  } finally {
    console.error = error;
    Layer.reset();
  }
});

// A game's menu (no sprite alive yet, a pool of hundreds of thousands of slots): the query's empty list says so. The scan of
// every slot is for a scene made by hand, which has no queries.
test('an empty sprite list collects nothing; without queries every slot is looked at', async () => {
  Layer.reset();
  Layer.initializeFromConfig({ fx: {} }, { decals: {}, castedShadows: {}, entities: {}, lighting: {} }, true);
  const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  const system = Query._system;
  try {
    const m = collectMemory(pre, N, N);
    const fx = Layer.get('fx').id;
    fill(m, 78, { masked: null });
    camera(pre, { skipCull: true, rot: 0 });
    pre._collectWasm = await bindCollect(m);
    const collected = (queries, collect) => {
      Query.bindSystem(queries);
      reset(pre, m, fx);
      collect();
      return pre._renderableCount;
    };
    const none = { queryActiveEntities: () => new Uint16Array(0) };
    for (const [who, collect] of [['the kernel', () => pre.collectVisibleEntities()], ['the JS reference', () => collectVisibleEntitiesJs(pre)]]) {
      assert.ok(collected(null, collect) > 100, `${who}: no queries, every slot`);
      assert.equal(collected(none, collect), 0, `${who}: the list is empty`);
    }
    pre._collectWasm = null;
  } finally {
    Query.bindSystem(system);
    Layer.reset();
  }
});

// DX-ONEPATH: the kernel compares each pose it writes with the word it overwrites (preRenderCollect.c put_pose), and the
// worker says a frame wrote every row's pose into the queue itself, through the kernel alone, each the word there
// (_collectSame): the collect's half of the keyed header's SAME (preRenderWorker.js emitSpriteQueue).
test('DX-ONEPATH: the collect says when every pose it wrote into the queue was the word there', async () => {
  Layer.reset();
  Layer.initializeFromConfig({ fx: {} }, { decals: {}, castedShadows: {}, entities: {}, lighting: {} }, true);
  const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  try {
    const m = collectMemory(pre, N, N, {});
    const fx = Layer.get('fx').id;
    fill(m, 77, { masked: null });
    camera(pre, { skipCull: true, rot: 0 });
    const kernel = await bindCollect(m);
    // The poses go into the queue itself (E-98d): the collector's pose columns are the queue's.
    pre.renderQueueX = pre._collectPx;
    const frame = () => {
      pre._renderableCount = 0;
      pre.visibleEntitiesCount = 0;
      pre._customLayerCollectors = { [fx]: customLayerCollector(N) };
      pre._collectWasm = kernel;
      pre.collectVisibleEntities();
      pre._collectWasm = null;
      return pre._collectSame;
    };
    assert.equal(pre._collectPx, m.views.oX, 'the collector\'s x column');
    assert.equal(frame(), false, 'the first frame writes poses over zeros');
    assert.equal(frame(), true, 'the same poses again');
    m.views.x[17] += 0.5;
    m.views.tActive[17] = 1;
    assert.equal(frame(), false, 'a sprite moved');
    assert.equal(frame(), true, 'and stayed');
    m.views.rotS[40] = -m.views.rotS[40] || 0.25;
    m.views.tActive[40] = 1;
    assert.equal(frame(), false, 'a sprite turned');
    // Poses into a stash (a frame with piece roots): no word of the queue's compared.
    frame();
    pre.renderQueueX = new Float32Array(1);
    assert.equal(frame(), false, 'not the queue\'s columns');
  } finally {
    Layer.reset();
  }
});

// E-609: the same word for the rows a run writes: each pose column, in each of the four lanes, by its bits.
test('the collect sees one changed pose word in any lane of a run, by its bits', async () => {
  Layer.reset();
  Layer.initializeFromConfig({ fx: {} }, { decals: {}, castedShadows: {}, entities: {}, lighting: {} }, true);
  const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  const realQuery = Query.queryActiveEntities;
  try {
    const m = collectMemory(pre, N, N, {});
    const v = m.views;
    const fx = Layer.get('fx').id;
    fill(m, 78, { masked: null });
    plain(m);
    v.z.fill(0);
    camera(pre, { skipCull: true, rot: 0 });
    const ids = Uint32Array.from({ length: N }, (_, i) => i);
    Query.queryActiveEntities = () => ids;
    const kernel = await bindCollect(m);
    pre.renderQueueX = pre._collectPx;
    const same = () => {
      pre._renderableCount = 0;
      pre.visibleEntitiesCount = 0;
      pre._customLayerCollectors = { [fx]: customLayerCollector(N) };
      pre._collectWasm = kernel;
      pre.collectVisibleEntities();
      pre._collectWasm = null;
      assert.equal(pre._renderableCount, N);
      return pre._collectSame;
    };
    same();
    assert.equal(same(), true);
    for (const [k, name] of ['x', 'y', 'rotC', 'rotS', 'z'].entries()) {
      for (let lane = 0; lane < 4; lane++) {
        const i = 400 + 16 * k + lane;
        v[name][i] = 0.625 + lane;
        assert.equal(same(), false, `${name}, lane ${lane}: changed`);
        assert.equal(same(), true, `${name}, lane ${lane}: stayed`);
      }
    }
    // -0 over 0 is another word in every column but the rotation's sine, which is queued as 0 for both (and for NaN).
    v.z[800] = -0;
    assert.equal(same(), false, 'z: -0');
    v.rotS[801] = 0;
    same();
    for (const zero of [-0, NaN]) {
      v.rotS[801] = zero;
      assert.equal(same(), true, `the sine ${Object.is(zero, -0) ? '-0' : zero}`);
    }
    v.x[802] = NaN;
    assert.equal(same(), false, 'x: NaN');
    assert.equal(same(), true, 'x: the same NaN');
  } finally {
    Query.queryActiveEntities = realQuery;
    Layer.reset();
  }
});

// The rows of the buffer known to hold no turn and no z (_collectFlatRows): a run whose sprites have none either leaves the
// three columns be, unread; a turned or lifted one is written, and so is every row past them.
test('the collect leaves a flat row of a flat buffer as it is, and writes every other', async () => {
  Layer.reset();
  Layer.initializeFromConfig({ fx: {} }, { decals: {}, castedShadows: {}, entities: {}, lighting: {} }, true);
  const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  const realQuery = Query.queryActiveEntities;
  try {
    const m = collectMemory(pre, N, N, {});
    const v = m.views;
    fill(m, 79, { masked: null });
    plain(m);
    v.z.fill(0);
    v.rotC.fill(1);
    v.rotS.fill(0);
    camera(pre, { skipCull: true, rot: 0 });
    const ids = Uint32Array.from({ length: N }, (_, i) => i);
    Query.queryActiveEntities = () => ids;
    const kernel = await bindCollect(m);
    pre.renderQueueX = pre._collectPx;
    const collect = (flatRows) => {
      pre._collectFlatRows = flatRows;
      pre._renderableCount = 0;
      pre.visibleEntitiesCount = 0;
      pre._collectWasm = kernel;
      pre.collectVisibleEntities();
      pre._collectWasm = null;
      assert.equal(pre._renderableCount, N);
    };
    const poses = () => ['oRc', 'oRs', 'oZ'].map((c) => [...v[c].subarray(0, N)]);
    collect(0);
    collect(N);
    assert.deepEqual(poses(), [Array(N).fill(1), Array(N).fill(0), Array(N).fill(0)]);
    assert.equal(pre._collectSame, true, 'the same poses');
    // Marks in the rows say which were left alone.
    for (const c of ['oRc', 'oRs', 'oZ']) v[c].fill(9);
    v.z[21] = 4;
    v.rotC[42] = 0.6;
    v.rotS[42] = 0.8;
    const known = 402;
    collect(known);
    assert.equal(pre._collectSame, false);
    const [c, s, z] = poses();
    for (let i = 0; i < N; i++) {
      const run = i & ~3;
      const left = run !== 20 && run !== 40 && run + 4 <= known;
      assert.deepEqual([c[i], s[i], z[i]], left ? [9, 9, 9] : [Math.fround(v.rotC[i]), Math.fround(v.rotS[i]), v.z[i]], `row ${i}`);
    }
  } finally {
    Query.queryActiveEntities = realQuery;
    Layer.reset();
  }
});

// DX-DUALPATH: preRender.skipCull picks the collect's path (the viewport test, or every sprite queued). On the same world
// the two paths queue the same sprites wherever the test keeps one: the culled frame's rows are the skipping frame's rows
// of the same entities, in the same order, word for word; the rows only the skipping frame has are sprites the test
// dropped. With every sprite inside the view, both frames are the same.
test('DX-DUALPATH: skipCull true and false queue the same rows for the sprites the viewport test keeps', async () => {
  Layer.reset();
  Layer.initializeFromConfig({ fx: {} }, { decals: {}, castedShadows: {}, entities: {}, lighting: {} }, true);
  const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  try {
    const m = collectMemory(pre, N, N, {});
    const fx = Layer.get('fx').id;
    const kernel = await bindCollect(m);
    const run = (skipCull, rot) => {
      camera(pre, { skipCull, rot });
      reset(pre, m, fx);
      pre._collectWasm = kernel;
      pre.collectVisibleEntities();
      pre._collectWasm = null;
      return snapshot(pre, m, fx);
    };
    const COLS = ['type', 'y', 'x', 'py', 'rc', 'rs', 'z'];
    for (const rot of [0, 0.6]) {
      fill(m, 0xd0a1, { masked: null });
      const culled = run(false, rot);
      const all = run(true, rot);
      assert.ok(culled.n > 100 && all.n > culled.n, `rot ${rot}: the test drops some sprites (${culled.n} of ${all.n})`);
      const at = new Map(all.index.map((e, r) => [e, r]));
      for (let r = 0; r < culled.n; r++) {
        const s = at.get(culled.index[r]);
        assert.ok(s !== undefined, `rot ${rot}: entity ${culled.index[r]} queued only by the cull`);
        if (r > 0) assert.ok(s > at.get(culled.index[r - 1]), `rot ${rot}: row ${r} out of the skipping frame's order`);
        for (const c of COLS) assert.equal(culled[c][r], all[c][s], `rot ${rot}: entity ${culled.index[r]} ${c}`);
      }
    }
    // Every sprite in the middle half of the view (the world under the cull box, from the camera's own bounds): one
    // frame either way.
    camera(pre, { skipCull: false, rot: 0 });
    const bo = pre.calculateCameraBounds();
    const wx0 = (bo.minX + bo.cameraOffsetX) / bo.zoom;
    const wx1 = (bo.maxX + bo.cameraOffsetX) / bo.zoom;
    const wy0 = (bo.minY + bo.cameraOffsetY) / bo.zoom;
    const wy1 = (bo.maxY + bo.cameraOffsetY) / bo.zoom;
    assert.ok(wx1 - wx0 > 400 && wy1 - wy0 > 300, 'a view of some size');
    fill(m, 0xd0a2, { masked: null });
    const v = m.views;
    for (let i = 0; i < N; i++) {
      v.x[i] = wx0 + (wx1 - wx0) * (0.25 + 0.5 * (((i * 37) % 1000) / 1000));
      v.y[i] = wy0 + (wy1 - wy0) * (0.25 + 0.5 * (((i * 53) % 600) / 600));
      v.px[i] = v.qx[i] = v.x[i];
      v.py[i] = v.qy[i] = v.y[i];
      v.halfW[i] = v.halfH[i] = 8;
      v.z[i] = 0;
    }
    const culled = run(false, 0);
    const all = run(true, 0);
    assert.ok(all.n > 100, `sprites queued (${all.n})`);
    assert.deepEqual(culled, all, 'every sprite in view: the same frame with and without the test');
  } finally {
    Layer.reset();
  }
});
