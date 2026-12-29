import test from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker } from '../bench/workerHarness.mjs';
import { mulberry32 } from '../bench/microbenchHelpers.mjs';
import { bindCollect, castShadows, collectMemory, fillCasters, useFrameSizes } from '../bench/preRenderCollectKernel.mjs';
import { collectVisibleEntitiesJs } from '../reference/preRenderCollectJs.mjs';
import { Query } from '../../src/core/query.js';

// E-618, the cull's screen (wasm/collectScreen.h): four sprites of the list at a time, the ones clearly off the view are left
// out before the walk. It may only leave out what the walk would, so the rows are the ones of a walk of the whole list, also for
// sprites a float32 step from the view's edge, far from the world's origin, where its own arithmetic is coarsest.
// (preRenderCollectWasm.test.js compares the collect with the JS one.)

const N = 4096;
const CANVAS_W = 1280;
const CANVAS_H = 720;
const ulp = (v) => Math.max(Math.abs(Math.fround(v)) * 2 ** -23, 2 ** -60);

/**
 * Sprites round the view of `c`: a third strewn about it, the rest with a side of their reach, or of the shadow of their top
 * (a frame with a `land`), within a few float32 steps of the view's edge. Some off the floor, some without bounds, some with a
 * NaN.
 */
function strew(v, c, seed) {
  const rng = mulberry32(seed);
  const [sunX = 0, sunY = 0, , , top = 0, insetX = 0, insetY = 0] = c.land ?? [];
  const margin = 0.05 * Math.min(c.zoom, 1);
  const halfW = (CANVAS_W * (0.5 + margin)) / c.zoom;
  const halfH = (CANVAS_H * (0.5 + margin)) / c.zoom;
  const midX = c.x + CANVAS_W / 2 / c.zoom;
  const midY = c.y + CANVAS_H / 2 / c.zoom;
  const cos = Math.cos(c.rot);
  const sin = Math.sin(c.rot);
  for (let i = 0; i < N; i++) {
    v.tActive[i] = rng() < 0.97 ? 1 : 0;
    v.sActive[i] = 1;
    v.sVisible[i] = 1;
    v.sheet[i] = 1;
    v.mask[i] = 0;
    v.rotC[i] = 1;
    v.rotS[i] = 0;
    v.halfW[i] = rng() * 40;
    v.halfH[i] = rng() * 40;
    v.visualRange[i] = rng() * 80;
    v.anchorX[i] = rng() < 0.5 ? 0.5 : rng() * 1.5 - 0.2;
    v.anchorY[i] = rng() < 0.5 ? 1 : rng() * 1.5 - 0.2;
    v.z[i] = c.high && rng() < 0.4 ? (rng() - 0.3) * 600 : 0;
    const odd = rng();
    if (odd < 0.03) v.halfW[i] = v.halfH[i] = 0;
    else if (odd < 0.05) v.anchorX[i] = NaN;
    else if (odd < 0.06) v.halfH[i] = -3;
    // In the view's axes, from its middle; then into the world.
    let a = (rng() - 0.5) * 8 * halfW;
    let b = (rng() - 0.5) * 8 * halfH;
    if (i % 3) {
      const ax = Math.max(v.anchorX[i], 1 - v.anchorX[i]);
      const ay = Math.max(v.anchorY[i], 1 - v.anchorY[i]);
      const reach = 2 * Math.hypot(v.halfW[i] * ax, v.halfH[i] * ay) || v.visualRange[i];
      const side = rng() < 0.5 ? -1 : 1;
      // Of the shadow of its top: the view narrower by the insets, and the caster as far back as that lands.
      const shade = c.land !== undefined && i % 3 === 2;
      const w = shade ? halfW - insetX / c.zoom : halfW;
      const h = shade ? halfH - insetY / c.zoom : halfH;
      if (rng() < 0.5) {
        a = side * (w + reach);
        b = (rng() - 0.5) * 2 * h;
      } else {
        a = (rng() - 0.5) * 2 * w;
        b = side * (h + reach);
      }
      if (shade) {
        const up = v.z[i] + 2 * Math.max(v.halfH[i], 0) * v.castH[i] * Math.fround(top);
        a -= up * (cos * sunX - sin * sunY);
        b -= up * (sin * sunX + cos * sunY);
      }
    }
    const x = midX + cos * a + sin * b;
    const y = midY - sin * a + cos * b;
    v.x[i] = x + (((rng() * 7) | 0) - 3) * ulp(x);
    v.y[i] = y + (((rng() * 7) | 0) - 3) * ulp(y);
    if (odd > 0.995) v.x[i] = NaN;
  }
}

async function setup(c, seed) {
  const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  const m = collectMemory(pre, N, N);
  fillCasters(m, mulberry32(seed ^ 0xca57));
  strew(m.views, c, seed);
  pre.cameraData = {};
  pre._querySpriteRenderer = null;
  pre.canvasWidth = CANVAS_W;
  pre.canvasHeight = CANVAS_H;
  pre.cullingRatio = 0.05;
  pre._skipCullMode = 0;
  pre.skipCull = false;
  pre._frameCameraZoom = c.zoom;
  pre._frameCameraX = c.x;
  pre._frameCameraY = c.y;
  pre._frameCameraRot = c.rot;
  pre.renderQueueEnabled = true;
  pre._entitySortY = false;
  pre._collectEntityGlow = () => {};
  pre._poseX = null;
  pre._rbActive = null;
  useFrameSizes(pre, m);
  castShadows(pre, c.land);
  return { pre, m, kernel: await bindCollect(m) };
}

/** This frame's rows: the ids queued, in order. */
function rows(pre, m, collect) {
  pre._renderableCount = 0;
  pre.visibleEntitiesCount = 0;
  collect();
  assert.equal(pre.visibleEntitiesCount, pre._renderableCount);
  return Array.from(m.views.oIndex.subarray(0, pre._renderableCount));
}

async function withList(ids, body) {
  const real = Query.queryActiveEntities;
  Query.queryActiveEntities = () => ids;
  try {
    await body();
  } finally {
    Query.queryActiveEntities = real;
  }
}

const everyId = Uint32Array.from({ length: N }, (_, i) => i);
const LISTS = {
  'every id': everyId,
  'a few dead': everyId.filter((i) => i % 13 !== 5),
  'no two in a row': everyId.filter((i) => i % 2 === 0),
  'in no order, and not a multiple of four': everyId.map((i) => (i * 1021) % N).subarray(0, N - 3),
};
const LANDS = [undefined, [0.8, -0.5, 0, 0], [-0.3, 1.4, 2.5, 320], [1.9, -1.1, 0, 0, 1.4, 30, 12], [0, 0, 3, 400, 1, 16, 16]];
const CAMERAS = [];
for (const [x, y] of [[-200, -100], [61234.5, 40321.25], [-3.1e6, 2.7e6]]) {
  for (const zoom of [0.3, 1, 2.7]) for (const rot of [0, 0.7, -Math.PI / 2, Math.PI]) CAMERAS.push({ x, y, zoom, rot });
}

for (const [l, [name, ids]] of Object.entries(LISTS).entries()) {
  test(`the collect queues the same sprites with its list screened and not: ${name}`, async () => {
    await withList(ids, async () => {
      let k = 0;
      for (const camera of CAMERAS) {
        const c = { ...camera, high: k % 2 === 1, land: LANDS[(k + l) % LANDS.length] };
        const { pre, m, kernel } = await setup(c, 77 + k++);
        let listed = 0;
        let kept = 0;
        const screen = kernel.collectScreen;
        kernel.collectScreen = (...a) => {
          listed += a[1];
          const n = screen(...a);
          kept += n;
          return n;
        };
        pre._collectWasm = kernel;
        const collect = () => rows(pre, m, () => pre.collectVisibleEntities());
        const screened = collect();
        kernel.keptByte = 0;
        const walked = collect();
        const at = JSON.stringify(c);
        assert.ok(walked.length > ids.length / 20, `${at}: sprites in the view (${walked.length})`);
        assert.ok(walked.length < ids.length * 0.9, `${at}: sprites off the view`);
        assert.equal(listed, ids.length, `${at}: the screen ran`);
        assert.ok(kept < listed * 0.95, `${at}: it left sprites out (${kept} of ${listed} kept)`);
        assert.deepEqual(screened, walked, at);
      }
    });
  });
}

test('a frame that leaves few sprites out pauses the screen, and it is tried again', async () => {
  await withList(everyId, async () => {
    const { pre, m, kernel } = await setup({ x: 0, y: 0, zoom: 1, rot: 0 }, 5);
    for (let i = 0; i < N; i++) {
      m.views.x[i] = 10 + (i % 1200);
      m.views.y[i] = 10 + (i % 700);
    }
    let screened = 0;
    const screen = kernel.collectScreen;
    kernel.collectScreen = (...a) => {
      screened++;
      return screen(...a);
    };
    pre._collectWasm = kernel;
    const js = rows(pre, m, () => collectVisibleEntitiesJs(pre));
    const frames = (n) => { for (let i = 0; i < n; i++) assert.deepEqual(rows(pre, m, () => pre.collectVisibleEntities()), js); };
    frames(33);
    assert.equal(screened, 1, 'one frame of screen, then a pause');
    frames(1);
    assert.equal(screened, 2);
    // The sprites leave the view: from the next try on it runs every frame, and the rows are right before it too.
    for (let i = 0; i < N; i++) if (i % 4) m.views.x[i] += 1e5;
    const few = rows(pre, m, () => collectVisibleEntitiesJs(pre));
    for (let i = 0; i < 36; i++) assert.deepEqual(rows(pre, m, () => pre.collectVisibleEntities()), few);
    assert.equal(screened, 6);
  });
});
