#!/usr/bin/env node
/**
 * Kernel (DX-PARENT, N-722): pre-render's _placeChildren alone (preRenderWorker.js), the rows of the children it places in
 * the main collector: K children of one parent, turned four ways round it, as parentStress's rings are. Each call is a frame
 * whose parent drawn pose moved (its row's x, one way then back), so every child's row is placed again: its pose composed
 * on the parent's drawn one, compared with the row and written, its z and turn noted for the keyed header's POSE word
 * (E-687, E-688). The collect before it (the kernel, as shipped) indexes the rows; it is not timed.
 *
 *   node tests/bench/placeChildrenMicrobench.mjs [--children 12000] [--output path]
 */
import { isCli, parseArgs, timeIt, writeReport } from './microbenchHelpers.mjs';
import { loadWorker, quietly } from './workerHarness.mjs';
import { bindCollect, collectMemory } from './preRenderCollectKernel.mjs';
import { Query } from '../../src/core/query.js';
import { Layer } from '../../src/core/layer.js';
import { Transform, LINK_LIST_COUNT, LINK_LIST_SEQ, LINK_WORDS } from '../../src/components/transform.js';
import { entityIdNone } from '../../src/util/entityIdWidth.js';

const ARGS = parseArgs();
const K = Number(ARGS.children ?? 12000);
const PARENT = 1;

/** The worker after one collect of the parent and its K children (entities 2 .. K + 1), every child marked. */
export async function setupPlaceChildren(children = K) {
  const n = children + 2;
  Layer.reset();
  Layer.initializeFromConfig({}, { decals: {}, castedShadows: {}, entities: {}, lighting: {} }, true);
  const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  const m = collectMemory(pre, n, n);
  const v = m.views;
  for (let i = PARENT; i < n; i++) {
    v.tActive[i] = 1;
    v.rotC[i] = 1;
    v.sActive[i] = 1;
    v.sVisible[i] = 1;
    v.halfW[i] = 8;
    v.halfH[i] = 8;
    v.sheet[i] = 1;
    v.anchorX[i] = 0.5;
    v.anchorY[i] = 0.5;
    v.scaleX[i] = 1;
    v.scaleY[i] = 1;
    v.faceC[i] = 1;
  }
  Transform.parent = new Uint16Array(n).fill(entityIdNone);
  Transform.localX = new Float32Array(n);
  Transform.localY = new Float32Array(n);
  Transform.localRotation = new Float32Array(n);
  Transform.localZ = new Float32Array(n);
  const list = new Int32Array(children);
  for (let k = 0; k < children; k++) {
    const c = k + 2;
    Transform.parent[c] = PARENT;
    Transform.localX[c] = Math.cos(k) * 22;
    Transform.localY[c] = Math.sin(k) * 22;
    Transform.localRotation[c] = (k % 4) * (Math.PI / 2);
    list[k] = c;
  }
  Transform.links = new Int32Array(LINK_WORDS);
  Transform.childList = list;
  Transform.links[LINK_LIST_COUNT] = children;
  Transform.links[LINK_LIST_SEQ] = 2;
  Transform.x[PARENT] = 100;
  Transform.y[PARENT] = 100;
  Transform.rotC[PARENT] = Math.cos(0.3);
  Transform.rotS[PARENT] = Math.sin(0.3);
  pre._childMark = new Uint8Array(n);
  pre._childMarkedCount = 0;
  pre.cameraData = {};
  pre._querySpriteRenderer = null;
  pre.canvasWidth = 1280;
  pre.canvasHeight = 720;
  pre._skipCullMode = 1;
  pre.skipCull = true;
  pre._frameCameraZoom = 1;
  pre._frameCameraX = -640;
  pre._frameCameraY = -360;
  pre._frameCameraRot = 0;
  pre.renderQueueEnabled = true;
  pre._collectEntityGlow = () => {};
  pre.renderQueueX = v.oX;
  pre._poseX = null;
  pre._rbActive = null;
  pre._collectWasm = await bindCollect(m);
  const ids = Uint32Array.from({ length: n - 1 }, (_, i) => i + PARENT);
  const real = Query.queryActiveEntities;
  Query.queryActiveEntities = () => ids;
  try {
    pre._rowsIndexedTo = 0;
    pre._composeChildren();
    pre._renderableCount = 0;
    pre.visibleEntitiesCount = 0;
    pre.collectVisibleEntities();
  } finally {
    Query.queryActiveEntities = real;
  }
  if (pre._childMarkedCount !== children) throw new Error(`children marked: ${pre._childMarkedCount} of ${children}`);
  const parentRow = pre._spriteRowOf[PARENT];
  let step = 1;
  /** One frame's placement, the parent's drawn x a pixel over (then back). */
  const place = () => {
    pre._collectPx[parentRow] += step;
    step = -step;
    pre._placeChildren();
  };
  return { pre, place };
}

async function main() {
  const { place } = await quietly(() => setupPlaceChildren(K));
  for (let i = 0; i < 3000; i++) place();
  const cases = { place: timeIt(`preRender _placeChildren (${K} children)`, place, { iterations: 200, warmup: 3, reps: 7 }) };
  const report = { feature: 'preRender-place-children', functions: ['PreRenderWorker._placeChildren'], children: K, cases };
  if (ARGS.output) writeReport(String(ARGS.output), report);
  else console.log(`${cases.place.label}: ${(1e3 / cases.place.opsPerSec).toFixed(4)} ms`);
}

if (isCli(import.meta.url)) await main();
