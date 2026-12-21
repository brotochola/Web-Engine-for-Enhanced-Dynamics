import test from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker } from '../bench/workerHarness.mjs';
import { bindChildren, bindCollect, collectMemory, useBodies, useSortY } from '../bench/preRenderCollectKernel.mjs';
import { bindCaptureChildren, captureSources, writeCapture } from '../../src/util/logicCapture.js';
import { Query } from '../../src/core/query.js';
import { Layer } from '../../src/core/layer.js';
import { Transform, LINK_LIST_COUNT, LINK_LIST_SEQ } from '../../src/components/transform.js';
import { sincosInFloats } from '../reference/childWalk.mjs';

// WS-7: a still frame with children. Logic composes each body-less child in floats (wasm/childCompose.c, N-711: every
// operation rounded to a float in its order, its localRotation's cos and sin sincos4f's), and the collect draws the child
// at that pose (from the logic frame pre-render holds, or from Transform). Pre-render then places the child's row on its
// parent's drawn row again (_placeChildren, N-700, N-714). Where nothing moved, the placement must find the row the collect
// wrote and leave it, or the frame is never the one Pixi keeps (_collectSame). The worker runs as shipped (workerHarness),
// its collect and children kernels on the harness's memory (preRenderCollectKernel.mjs). Before WS-7 pre-render placed in
// doubles (Math.cos, one rounding at the store): half these children's rows came out a last bit off logic's, and both
// tests failed.

const N = 16;
const HULL = 1;
/** The children: [localX, localY, localRotation, localZ], turned and set off as parentStress's rings and the APC's turret. */
const LOCALS = [
  [10, -3, 0.25, 6],
  [22, 0, 0, 0],
  [-17.5, 9.25, 1.1, 0],
  [0, 22, Math.PI / 2, 2],
  [15.556, -15.556, -0.785, 0],
  [-3.3, -21.7, 2.9, 1.5],
  [7.125, 13.375, -1.9, 0],
  [-22, 0.5, Math.PI, 0],
];
const CHILDREN = LOCALS.map((_, k) => HULL + 1 + k);
const f = Math.fround;
const SINCOS = new Float32Array(2);

/** Logic's composition of a body-less child (wasm/childCompose.c, tests/reference/childWalk.mjs walkInFloats), into Transform. */
function logicCompose(c) {
  const p = Transform.parent[c];
  sincosInFloats(Transform.localRotation[c], SINCOS);
  const lc = SINCOS[0];
  const ls = SINCOS[1];
  const pc = Transform.rotC[p];
  const ps = Transform.rotS[p];
  const lx = Transform.localX[c];
  const ly = Transform.localY[c];
  Transform.x[c] = f(Transform.x[p] + f(pc * lx)) - f(ps * ly);
  Transform.y[c] = f(Transform.y[p] + f(ps * lx)) + f(pc * ly);
  Transform.rotC[c] = f(pc * lc) - f(ps * ls);
  Transform.rotS[c] = f(ps * lc) + f(pc * ls);
  Transform.z[c] = Transform.z[p] + Transform.localZ[c];
}

async function world({ capture = false } = {}) {
  Layer.reset();
  Layer.initializeFromConfig({}, { decals: {}, castedShadows: {}, entities: {}, lighting: {} }, true);
  const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  const m = collectMemory(pre, N, N, { capture });
  const v = m.views;
  for (const i of [HULL, ...CHILDREN]) {
    v.tActive[i] = 1;
    v.rotC[i] = 1;
    v.sActive[i] = 1;
    v.sVisible[i] = 1;
    v.halfW[i] = 16;
    v.halfH[i] = 16;
    v.sheet[i] = 1;
    v.anchorX[i] = 0.5;
    v.anchorY[i] = 0.5;
    v.scaleX[i] = 1;
    v.scaleY[i] = 1;
    v.faceC[i] = 1;
    v.lastTexture[i] = 0;
  }
  v.frameW.fill(32);
  v.frameH.fill(32);
  // Transform's link columns are the memory's (collectMemory), where the children passes' kernel reads them.
  CHILDREN.forEach((c, k) => {
    Transform.parent[c] = HULL;
    Transform.childList[k] = c;
  });
  Transform.links[LINK_LIST_COUNT] = CHILDREN.length;
  Transform.links[LINK_LIST_SEQ] = 2;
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
  // The collect writes into the queue itself (DX-ONEPATH), which is what lets a frame be kept.
  pre.renderQueueX = v.oX;
  pre._poseX = null;
  pre._rbActive = null;
  useSortY(pre, m, () => 0);
  pre._collectWasm = await bindCollect(m);
  await bindChildren(pre, m);
  return { pre, m };
}

/** One frame of pre-render's: the children composed at its start, the collect, the placement. */
function frame(pre) {
  pre._rowsIndexedTo = 0;
  pre._composeChildren();
  const real = Query.queryActiveEntities;
  Query.queryActiveEntities = () => Uint32Array.of(HULL, ...CHILDREN);
  try {
    pre._renderableCount = 0;
    pre.visibleEntitiesCount = 0;
    pre.collectVisibleEntities();
  } finally {
    Query.queryActiveEntities = real;
  }
}

test('a still frame: children under a resting body, with a logic frame held, leave the rows the collect wrote', async () => {
  const { pre, m } = await world({ capture: true });
  const v = m.views;
  // The hull has a body at rest: physics' latched pose is the pose logic composed its children from (Transform's pose
  // is Box2D's own with physics).
  v.rb[HULL] = 1;
  useBodies(pre, m, { prev: false });
  v.px[HULL] = Transform.x[HULL] = 230.37;
  v.py[HULL] = Transform.y[HULL] = 290.81;
  v.pc[HULL] = Transform.rotC[HULL] = Math.cos(0.7);
  v.ps[HULL] = Transform.rotS[HULL] = Math.sin(0.7);
  const capture = m.capture;
  const sources = captureSources(capture, Transform);
  bindCaptureChildren(capture, Transform, v.rb);
  // Logic's frame: the local poses through Transform's setters (which tell the capture to copy them), the trees composed,
  // the frame captured.
  CHILDREN.forEach((c, k) => {
    const t = new Transform(c);
    [t.localX, t.localY, t.localRotation, t.localZ] = LOCALS[k];
    logicCompose(c);
  });
  assert.equal(writeCapture(capture, sources, 0, Float64Array.of(0), null, null, 0, null, 0, 0, 0), true);
  pre._capture = capture;
  try {
    for (let i = 0; i < 2; i++) {
      pre._latchCapture();
      try {
        assert.equal(pre._heldFrame, 1, 'logic\'s frame held');
        frame(pre);
      } finally {
        pre._releaseCapture();
      }
      assert.equal(pre._childMarkedCount, CHILDREN.length, 'every child under the body composed here');
    }
  } finally {
    pre._capture = null;
    pre._rbActive = null;
    pre._poseX = null;
  }
  assert.equal(pre._collectSame, true, 'nothing moved: the second frame is the one Pixi keeps');
});

test('a still frame: children of a body-less parent at rest leave the rows the collect wrote', async () => {
  const { pre } = await world();
  Transform.x[HULL] = 230.37;
  Transform.y[HULL] = 290.81;
  Transform.rotC[HULL] = Math.cos(0.7);
  Transform.rotS[HULL] = Math.sin(0.7);
  CHILDREN.forEach((c, k) => {
    [Transform.localX[c], Transform.localY[c], Transform.localRotation[c], Transform.localZ[c]] = LOCALS[k];
    logicCompose(c);
  });
  frame(pre);
  frame(pre);
  assert.equal(pre._childMarkedCount, CHILDREN.length, 'every child composed here');
  assert.equal(pre._collectSame, true, 'nothing moved: the second frame is the one Pixi keeps');
});
