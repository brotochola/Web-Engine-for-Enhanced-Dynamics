import test from 'node:test';
import assert from 'node:assert/strict';

import { customLayerCollector, loadWorker } from '../bench/workerHarness.mjs';
import { mulberry32 } from '../bench/microbenchHelpers.mjs';
import { bindCollect, castShadows, collectMemory, fillCasters, rootComponent, rowIndexMismatches, staleRowIndex, useBodies } from '../bench/preRenderCollectKernel.mjs';
import { collectPieceRootsJs } from '../reference/preRenderRootsJs.mjs';
import { AdobeAnimComponent } from '../../src/components/adobeAnimComponent.js';
import { LpcAnimComponent } from '../../src/components/lpcAnimComponent.js';
import { Layer } from '../../src/core/layer.js';

// E-598, the collect of the characters of pieces (wasm/preRenderCollect.c collect_roots). On the same bytes the worker's
// _collectPieceRoots must leave the main collector, a custom layer's, the visible count and the overflow warning as the JS
// loop it replaced leaves them (tests/reference/preRenderRootsJs.mjs): every character written by the kernel, and the ones
// a custom layer takes handed back at their place in the walk.

const N = 3000;
const W = 1280;
const H = 720;

function fill(m, C, seed, fx) {
  const rng = mulberry32(seed);
  const v = m.views;
  const odd = () => [0, -0, NaN][(rng() * 3) | 0];
  for (let i = 0; i < N; i++) {
    v.tActive[i] = rng() < 0.92 ? 1 : 0;
    v.x[i] = (rng() - 0.3) * 4000;
    v.y[i] = rng() < 0.1 ? Math.round(rng() * 800) - 0.5 : (rng() - 0.3) * 2600;
    v.z[i] = rng() < 0.3 ? rng() * 900 : rng() < 0.05 ? -rng() * 120 : rng() < 0.02 ? -0 : 0;
    v.casts[i] = i % 5 ? 1 : 0;
    const a = rng() * 6.3;
    v.rotC[i] = Math.cos(a);
    v.rotS[i] = rng() < 0.05 ? odd() : Math.sin(a);
    C.active[i] = rng() < 0.95 ? 1 : 0;
    C.renderVisible[i] = rng() < 0.95 ? 1 : 0;
    // Never NaN, nor is z: the kernel takes a character whose pivot is in view without reading them.
    C.boundsHalfW[i] = rng() < 0.04 ? 0 : rng() * 90;
    C.boundsHalfH[i] = rng() < 0.04 ? 0 : rng() * 140;
    C.scaleX[i] = (rng() < 0.4 ? -1 : 1) * (0.3 + rng() * 2);
    C.scaleY[i] = (rng() < 0.1 ? -1 : 1) * (0.3 + rng() * 2);
    C.layerMask[i] = rng() < 0.5 ? 0 : Layer.entitiesMask();
    if (fx && rng() < 0.05) C.layerMask[i] = rng() < 0.5 ? 1 << fx : (1 << fx) | Layer.entitiesMask();
    // A bit no layer queues goes nowhere else.
    else if (rng() < 0.02) C.layerMask[i] = 0x8000;
    v.rb[i] = rng() < 0.6 ? 1 : 0;
    v.px[i] = v.x[i] + (rng() - 0.5) * 8;
    v.py[i] = v.y[i] + (rng() - 0.5) * 8;
    v.pc[i] = Math.cos(a + 0.1);
    v.ps[i] = Math.sin(a + 0.1);
    v.qx[i] = v.px[i] + (rng() - 0.5) * 6;
    v.qy[i] = v.py[i] + (rng() - 0.5) * 6;
    v.qc[i] = Math.cos(a);
    v.qs[i] = Math.sin(a);
  }
}

const CASES = [
  { name: 'the cull' },
  { name: 'skipCull', skipCull: true },
  { name: 'a camera turned to the side', rot: 0.6 },
  { name: 'a camera with height (pitch)', pitch: 0.82 },
  { name: 'shadows from the air, the sun', land: [0.8, -0.5, 0, 0], pitch: 0.82 },
  { name: 'shadows from the air, lamps', land: [0.1, 0.2, 2.5, 320] },
  { name: 'shadows from the floor, a low sun', land: [1.9, -1.1, 0, 0, 1.4, 20, 10], pitch: 0.82 },
  { name: 'shadows from the floor, a turned camera, lamps', land: [-0.4, 0.6, 3, 280, 1, 12, 12], rot: 0.6 },
  { name: 'characters of a custom layer', fx: true },
  { name: 'a full collector', skipCull: true, maxItems: 1000 },
  { name: 'a full collector and a custom layer', skipCull: true, maxItems: 1000, fx: true },
  { name: 'bodies, the latched pose', bodies: {} },
  { name: 'bodies, interpolated, some sprites before them in the collector', bodies: { interpolate: true, alpha: 0.37 }, sprites: true },
];

for (const [c, seed] of CASES.map((one, k) => [one, 0x598a + k])) {
  test(`collect_roots is the JS loop: ${c.name}`, async () => {
    Layer.reset();
    Layer.initializeFromConfig(c.fx ? { fx: {} } : {}, { decals: {}, castedShadows: {}, entities: {}, lighting: {} }, true);
    const fx = c.fx ? Layer.get('fx').id : 0;
    const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
    const m = collectMemory(pre, N, c.maxItems ?? N);
    const v = m.views;
    const C = rootComponent(m);
    fill(m, C, seed, fx);
    if (c.sprites) for (let i = 0; i < N; i += 7) { v.sActive[i] = 1; v.sVisible[i] = 1; v.sheet[i] = 1; }
    Object.assign(pre, {
      config: { camera: c.pitch ? { pitch: c.pitch } : undefined }, cameraData: {}, _querySpriteRenderer: null,
      canvasWidth: W, canvasHeight: H, cullingRatio: 0.05, _skipCullMode: c.skipCull ? 1 : 0, skipCull: Boolean(c.skipCull),
      _frameCameraZoom: 0.8, _frameCameraX: 600, _frameCameraY: 420, _frameCameraRot: c.rot ?? 0,
      renderQueueEnabled: true, _entitySortY: false, _collectEntityGlow: () => {}, _poseX: null, _rbActive: null,
      _collectWasm: await bindCollect(m),
    });
    fillCasters(m, mulberry32(seed ^ 0xca57));
    castShadows(pre, c.land);
    if (c.bodies) useBodies(pre, m, c.bodies);
    const ids = Uint16Array.from({ length: N }, (_, i) => (i * 7) % N);
    const run = (roots) => {
      for (const a of [v.oY, v.oX, v.oPy, v.oRc, v.oRs, v.oZ, v.oType, v.oIndex]) a.fill(0);
      pre._poseSeen = 0;
      pre._renderableCount = 0;
      pre.visibleEntitiesCount = 0;
      pre._renderQueueOverflowWarned = false;
      pre._customLayerCollectors = fx ? { [fx]: customLayerCollector(N) } : null;
      // E-702: the row index as an earlier frame left it, which this frame's rows replace (the kernel's: a drawn pose was
      // asked the frame before).
      staleRowIndex(pre, N);
      pre._rowIndexAsked = true;
      pre.collectVisibleEntities();
      const sprites = pre._renderableCount;
      roots();
      const n = pre._renderableCount;
      const bits = (a) => Array.from(new Uint32Array(a.buffer, a.byteOffset, n));
      const custom = fx ? pre._customLayerCollectors[fx] : null;
      return {
        n, sprites, visible: pre.visibleEntitiesCount, warned: pre._renderQueueOverflowWarned,
        type: Array.from(v.oType.subarray(0, n)), index: Array.from(v.oIndex.subarray(0, n)),
        y: bits(v.oY), x: bits(v.oX), py: bits(v.oPy), rc: bits(v.oRc), rs: bits(v.oRs), z: bits(v.oZ),
        fx: custom && { index: Array.from(custom.index.subarray(0, custom.count)), x: Array.from(custom.stashX.subarray(0, custom.count)) },
      };
    };
    const js = run(() => collectPieceRootsJs(pre, C, ids));
    const wasm = run(() => pre._collectPieceRoots(C, ids));
    assert.deepEqual(wasm, js);
    assert.equal(pre._rowIndexByKernel, true);
    assert.deepEqual(rowIndexMismatches(pre, N), [], 'E-702: each root indexed at its row, drawn at it');
    assert.equal(pre._poseSeen, poseSeenOf(wasm), 'E-687, E-688: the z and turn words the rows hold');
    assert.ok(js.n - js.sprites > 200, `${js.n - js.sprites} roots collected`);
    assert.equal(js.sprites > 0, Boolean(c.sprites));
    if (fx) assert.ok(js.fx.index.length > 20, `${js.fx.index.length} to the custom layer`);
    if (c.maxItems) assert.equal(js.warned, true);

    // E-687, E-688: every pose upright on the floor, the frame says neither; one character's z or turn, the one bit.
    v.z.fill(0);
    for (const name of ['rotC', 'pc', 'qc']) v[name].fill(1);
    for (const name of ['rotS', 'ps', 'qs']) v[name].fill(0);
    const seen = () => {
      const s = run(() => pre._collectPieceRoots(C, ids));
      assert.equal(pre._poseSeen, poseSeenOf(s), 'the words the rows hold');
      return s;
    };
    const flat = seen();
    assert.equal(pre._poseSeen, 0, 'upright on the floor');
    for (const r of [flat.sprites, flat.n - 1]) {
      const i = flat.index[r];
      v.z[i] = -0;
      seen();
      assert.equal(pre._poseSeen, 2, `root row ${r}: z -0`);
      v.z[i] = 0;
      v.rotS[i] = v.ps[i] = v.qs[i] = 1e-7;
      seen();
      assert.equal(pre._poseSeen, 4, `root row ${r}: turned`);
      v.rotS[i] = v.ps[i] = v.qs[i] = 0;
    }
  });
}

// E-687, E-688: rows [0, n)'s z and turn words or-ed as the worker's _poseSeen bits (2: a z not +0, 4: a turn not (1, +0)).
function poseSeenOf(s) {
  let seen = 0;
  for (let r = 0; r < s.n; r++) {
    if (s.z[r] !== 0) seen |= 2;
    if (s.rc[r] !== 0x3f800000 || s.rs[r] !== 0) seen |= 4;
  }
  return seen;
}

test('the columns of the parity cases have the types of both piece components', () => {
  const C = rootComponent(collectMemory({}, 16, 16));
  for (const P of [AdobeAnimComponent, LpcAnimComponent]) {
    for (const name of ['renderVisible', 'boundsHalfW', 'boundsHalfH', 'scaleX', 'scaleY', 'layerMask']) {
      assert.equal(P.ARRAY_SCHEMA[name], C[name].constructor, `${P.name}.${name}`);
    }
  }
});
