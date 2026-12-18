// DX-GPUDECO (GPU_DECORATIONS_PLAN.md design 3): pre-render's writer of the parents list, on a real pre-render worker and
// the pool's attachment counts. The parents are listed again only when the pool's parents epoch moves; each frame those in
// view (the view grown by the cull margin and the attached reach) are written at the pose and key their sprite was drawn
// at, with their height and drawn scale. A parent out of view is not written but stays a parent; one without a sprite is
// written at its y's key and scale 1; an inactive one is not written; the zoom that hides the decorations empties the
// list; and the writer notes whether the buffer holds the list it held (the keyed header's SAME).
import test from 'node:test';
import assert from 'node:assert/strict';

import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { Transform } from '../../src/components/transform.js';
import { DecorationPool } from '../../src/core/decorationPool.js';
import { DECORATION_Y_SORT_SCALE } from '../../src/util/configDefaults.js';
import { PARENT_POSE, PARENT_POSE_FLOATS, bindParentPoseList } from '../../src/util/parentPoseList.js';
import { spriteYSortKey } from '../../src/util/sortIndexByKey.js';
import { cloneWorker, loadWorker } from '../bench/workerHarness.mjs';
import { buildPoolScene } from '../helpers/poolScene.mjs';

const N = 16;
const K = DECORATION_Y_SORT_SCALE;

/**
 * The pool's parents epoch and attached reach (decorationSpatial.js DECORATION_PARENTS_EPOCH and DECORATION_ATTACHED_REACH,
 * the pool's own words), held here so a test moves them when it says; put back after.
 */
function poolWords() {
  const words = { epoch: 1, reach: 0 };
  const saved = ['parentsEpoch', 'attachedReach'].map((name) => [name, Object.getOwnPropertyDescriptor(DecorationPool, name)]);
  DecorationPool.parentsEpoch = () => words.epoch;
  DecorationPool.attachedReach = () => words.reach;
  words.restore = () => {
    for (const [name, d] of saved) {
      if (d) Object.defineProperty(DecorationPool, name, d);
      else delete DecorationPool[name];
    }
  };
  return words;
}

/** A pre-render worker on the scene's lists, its view x 0..800, y 0..600 (zoom 1, no camera offset, no margin). */
async function setup() {
  const warn = console.warn;
  console.warn = () => {}; // the query system's notes on a scene with no queries
  let scene;
  try {
    scene = buildPoolScene({ entities: N, decorations: 64, maxAttached: 4 });
  } finally {
    console.warn = warn;
  }
  // loadWorker hands out one instance: a copy per test, its parents and sort columns not yet read.
  const pre = cloneWorker(await loadWorker('preRenderWorker.js', 'preRenderWorker'));
  pre._poseLists._parentsEpoch = NaN;
  pre._poseLists._parentCount = 0;
  pre._poseLists._parentView = new Float64Array(5);
  pre._spriteSortArrays = null;
  const cap = scene.buffers.parentPoseCapacity;
  const sabs = scene.buffers.parentPoseLists;
  pre._poseLists._parentPoseLists = [bindParentPoseList(sabs[0], cap), bindParentPoseList(sabs[1], cap)];
  pre._poseLists._parents = new Int32Array(cap);
  pre._poseLists._parentNone = new Uint8Array(N);
  pre.globalEntityCount = N;
  pre._queueBuf = 0;
  pre._decorationZoomAlpha = 1;
  pre._frameCameraBoundsValid = true;
  pre._frameCameraRot = 0;
  pre.skipCull = false;
  Object.assign(pre._cameraBounds, { zoom: 1, cameraOffsetX: 0, cameraOffsetY: 0, minX: 0, maxX: 800, minY: 0, maxY: 600 });
  // The pose columns physics would bind (no physics here).
  for (const key of ['x', 'y', 'rotC', 'rotS']) Transform[key] = new Float32Array(N);
  for (let e = 0; e < N; e++) {
    Transform.active[e] = 1;
    Transform.x[e] = 50 * e;
    Transform.y[e] = 30 * e + 10;
    Transform.z[e] = 0;
    Transform.rotC[e] = 1;
    Transform.rotS[e] = 0;
    SpriteRenderer.active[e] = 0;
    SpriteRenderer.anchorX[e] = 0.5;
    SpriteRenderer.anchorY[e] = 1;
    SpriteRenderer.scaleX[e] = 1;
    SpriteRenderer.scaleY[e] = 1;
    SpriteRenderer.zIndex[e] = 0;
  }
  DecorationPool._attachedDecorationCount.fill(0);
  return { scene, pre, list: () => pre._poseLists._parentPoseLists[pre._queueBuf] };
}

const entities = (L) => Array.from(L.entity.subarray(0, L.count[0]));
const row = (L, k) => Array.from(L.pose.subarray(k * PARENT_POSE_FLOATS, (k + 1) * PARENT_POSE_FLOATS));

test('a parent out of view is not written but stays a parent; in view again, it is written without a new list', async () => {
  const words = poolWords();
  try {
    const { pre, list } = await setup();
    const counts = DecorationPool._attachedDecorationCount;
    counts[2] = 1;
    counts[5] = 3;
    counts[14] = 1;
    // 14 is at x 700, y 430: in view. 5 goes out of it (x 2000).
    Transform.x[5] = 2000;
    pre._poseLists.writeParentPoses();
    assert.deepEqual(Array.from(pre._poseLists._parents.subarray(0, pre._poseLists._parentCount)), [2, 5, 14], 'the parents, in entity order');
    assert.deepEqual(entities(list()), [2, 14], 'written: those in view');
    Transform.x[5] = 250;
    counts[5] = 0; // not seen until the epoch moves: the parents are not read again
    counts[5] = 3;
    pre._poseLists.writeParentPoses();
    assert.deepEqual(entities(list()), [2, 5, 14], 'back in view, from the parents kept');
    // The attached reach grows the view: one 40 px past its right edge is in it with a reach of 50.
    Transform.x[14] = 840;
    pre._poseLists.writeParentPoses();
    assert.deepEqual(entities(list()), [2, 5]);
    words.reach = 50;
    pre._poseLists.writeParentPoses();
    assert.deepEqual(entities(list()), [2, 5, 14]);
  } finally {
    words.restore();
  }
});

test('a parent\'s row: its drawn pose, its sprite\'s key and sort line, its height and its drawn scale; scale 1 without a sprite', async () => {
  const words = poolWords();
  try {
    const { pre, list } = await setup();
    const counts = DecorationPool._attachedDecorationCount;
    counts[3] = 1;
    counts[4] = 1;
    // 3 draws a flipped, scaled sprite, feet-anchored, turned; 4 has no sprite and stands 20 px up.
    SpriteRenderer.active[3] = 1;
    SpriteRenderer.scaleX[3] = -2;
    SpriteRenderer.scaleY[3] = 1.5;
    Transform.rotC[3] = 0.6;
    Transform.rotS[3] = 0.8;
    Transform.z[4] = 20;
    pre._poseLists.writeParentPoses();
    assert.deepEqual(entities(list()), [3, 4]);
    const f = Math.fround;
    const P = PARENT_POSE;
    const a = row(list(), 0);
    assert.equal(a[P.KEY], f(spriteYSortKey(100, K)), 'the key its sprite sorts at');
    assert.deepEqual([a[P.X], a[P.Y], a[P.ROT_C], a[P.ROT_S]], [150, 100, f(0.6), f(0.8)], 'its drawn pose');
    assert.equal(a[P.Z], 0);
    assert.equal(a[P.FOOT], 100, 'its sort line');
    assert.deepEqual([a[P.SCALE_X], a[P.SCALE_Y]], [-2, 1.5], 'its drawn scale, the flip its sign');
    const b = row(list(), 1);
    assert.equal(b[P.KEY], f(spriteYSortKey(130, K)), 'without a sprite: its y\'s key');
    assert.equal(b[P.FOOT], 130);
    assert.equal(b[P.Z], 20, 'its height');
    assert.deepEqual([b[P.SCALE_X], b[P.SCALE_Y]], [1, 1], 'scale 1');
    // A hidden sprite or one on another layer is still drawn at its scale; its parent is listed all the same.
    SpriteRenderer.renderVisible[3] = 0;
    SpriteRenderer.layerMask[3] = 1 << 5;
    pre._poseLists.writeParentPoses();
    assert.deepEqual(entities(list()), [3, 4]);
  } finally {
    words.restore();
  }
});

test('an inactive parent is not written; the epoch lists the parents again', async () => {
  const words = poolWords();
  try {
    const { pre, list } = await setup();
    const counts = DecorationPool._attachedDecorationCount;
    counts[1] = 1;
    counts[6] = 2;
    pre._poseLists.writeParentPoses();
    assert.deepEqual(entities(list()), [1, 6]);
    Transform.active[6] = 0;
    pre._poseLists.writeParentPoses();
    assert.deepEqual(entities(list()), [1], 'inactive: not written');
    Transform.active[6] = 1;
    // A new parent, and one that lost its last decoration: neither is seen before the epoch moves.
    counts[9] = 1;
    counts[1] = 0;
    pre._poseLists.writeParentPoses();
    assert.deepEqual(entities(list()), [1, 6]);
    words.epoch++;
    pre._poseLists.writeParentPoses();
    assert.deepEqual(entities(list()), [6, 9], 'listed again at the new epoch');
    assert.equal(pre._poseLists._parentsEpoch, words.epoch);
    // The words scan four counts at a time; the last few entities are read one by one.
    counts.fill(0);
    counts[0] = 1;
    counts[13] = 1;
    counts[15] = 1;
    words.epoch++;
    pre._poseLists.writeParentPoses();
    assert.deepEqual(Array.from(pre._poseLists._parents.subarray(0, pre._poseLists._parentCount)), [0, 13, 15]);
  } finally {
    words.restore();
  }
});

test('no list while the zoom hides the decorations, or with no camera; SAME follows the list of each buffer', async () => {
  const words = poolWords();
  try {
    const { pre, list } = await setup();
    const counts = DecorationPool._attachedDecorationCount;
    counts[2] = 1;
    counts[3] = 1;
    pre._poseLists.writeParentPoses();
    assert.equal(pre._poseLists.parentsSame, false, 'a new list');
    pre._poseLists.writeParentPoses();
    assert.equal(pre._poseLists.parentsSame, true, 'the same list in the same buffer');
    pre._queueBuf = 1;
    pre._poseLists.writeParentPoses();
    assert.equal(pre._poseLists.parentsSame, false, 'the other buffer held none');
    pre._poseLists.writeParentPoses();
    assert.equal(pre._poseLists.parentsSame, true);
    Transform.x[3] += 0.25;
    pre._poseLists.writeParentPoses();
    assert.equal(pre._poseLists.parentsSame, false, 'a parent moved');
    pre._decorationZoomAlpha = 0;
    pre._poseLists.writeParentPoses();
    assert.equal(list().count[0], 0, 'the zoom hides the decorations: no list');
    assert.equal(pre._poseLists.parentsSame, false);
    pre._poseLists.writeParentPoses();
    assert.equal(pre._poseLists.parentsSame, true, 'empty as it was');
    pre._decorationZoomAlpha = 0.5;
    pre._poseLists.writeParentPoses();
    assert.deepEqual(entities(list()), [2, 3], 'fading: listed');
    pre._frameCameraBoundsValid = false;
    pre._poseLists.writeParentPoses();
    assert.equal(list().count[0], 0, 'no camera: nothing drawn');
    // A scene where no entity can hold a decoration has no list, and its frames are never told apart by one.
    pre._poseLists._parentPoseLists = [];
    pre._poseLists.parentsSame = false;
    pre._poseLists.writeParentPoses();
    assert.equal(pre._poseLists.parentsSame, true);
  } finally {
    words.restore();
  }
});

test('the cull box of a turned camera, and none while the cull is off', async () => {
  const words = poolWords();
  try {
    const { pre, list } = await setup();
    const counts = DecorationPool._attachedDecorationCount;
    counts[1] = 1;
    Transform.x[1] = 5000;
    Transform.y[1] = 5000;
    pre._poseLists.writeParentPoses();
    assert.equal(list().count[0], 0);
    pre.skipCull = true;
    pre._poseLists.writeParentPoses();
    assert.deepEqual(entities(list()), [1], 'the cull off: every parent');
    pre.skipCull = false;
    // A quarter turn: the box turned back into the world still holds the view's centre and not a point far off.
    pre._frameCameraRot = Math.PI / 2;
    pre.canvasWidth = 800;
    pre.canvasHeight = 600;
    pre.cullingRatio = 0;
    Transform.x[1] = 400;
    Transform.y[1] = 300;
    pre._poseLists.writeParentPoses();
    assert.deepEqual(entities(list()), [1]);
    const v = pre._poseLists._parentView;
    assert.ok(v[2] - v[0] >= 600 && v[3] - v[1] >= 800, 'the turned view\'s sides swap');
  } finally {
    words.restore();
  }
});
