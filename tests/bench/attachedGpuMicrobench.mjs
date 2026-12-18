#!/usr/bin/env node
/**
 * DX-GPUDECO (docs/internal/GPU_DECORATIONS_PLAN.md, "Steps" 0 and "Risks"): the per-frame CPU kernels of the attached
 * decorations' GPU path, at P parents of D decorations each (default 1 000, 10 000 and 40 000 parents, 8 each: the
 * procedural tree has tens of thousands of visible leaves). Every case calls the shipped code with the arguments its
 * caller hands it, and checks its output after timing (a wrong setup throws instead of reporting a fast number).
 *
 * (a) pre-render, the parents list (src/util/parentPoseList.js), on a real PreRenderWorker over a pool scene of 2P
 *     entities, P of them parents (a random half, feet-anchored sprites, no body), the view 1920 x 1080 at zoom 1:
 *     a.listParents        PreRenderWorker._listParents: listParents over the pool's attachment counts (a frame whose
 *                          parents epoch moved: a parent took its first decoration or lost its last)
 *     a.write.steady.viewN PreRenderWorker._writeParentPoses (_parentsView, _parentColumns, writeParentPoseList with the
 *                          worker's own _storeParentPose), the queue buffers alternating as pre-render's do, nothing
 *                          moving: the writer finds the list its buffer held (SAME, returns 1)
 *     a.write.moving.viewN the same, every parent moved since the buffer's last frame (returns 0)
 *     viewN: N % of the parents in view (5 and 100); the rest far right of it. ns a parent walked.
 * (b) Pixi, the order and the merge (src/render/decorationRuns.js), as DecorationGpuDraw.takeParents and
 *     DecorationLayerDraw.gather call them, the P parents of the frame's list (in entity order, keys at their y in the
 *     view, spriteYSortKey's, so many share one) with D decorations each in random pool slots:
 *     b.sortParents.sorted|shuffled  the list's order by key: keys already ascending in list order, or at random
 *     b.expand.tree.sorted|shuffled  expandRuns, every rel 8 (the procedural tree's leaves: innerZ 8): the insertion pass
 *                                    finds nothing to move
 *     b.expand.innerZ.shuffled       expandRuns, innerZ at random in [-8, 8]: the decorations of the parents that share a
 *                                    key interleave, and the insertion pass sorts them (O(A^2) in a key's group)
 *     b.fullSort.tree|innerZ         reference, not shipped: the runs laid out in list order and the whole list
 *                                    radix-sorted by key (sortParents over every decoration), the plan's "full sort" to
 *                                    weigh sort-then-insert against (the same slots in the same order, checked)
 *     b.merge                        mergeDecorationLists: the attached list into as many world decorations in view
 *     b.runs.fileAll                 DecorationRuns.clear and every slot filed again at its innerZ rel (takeAll)
 *     ns a parent for the parents' sort, else ns a decoration.
 * (c) Pixi, the parents' rows into the decorations' copy (src/render/decorationGpuDraw.js, decorationCopy.js), a
 *     DecorationGpuDraw over a DecorationCopy of P·D slots and 2P entities, the GL upload stubbed (counted, not sent):
 *     c.takeParents.steady  the frame's list taken, the same as the last frame's: copied and compared, not sorted
 *     c.takeParents.moving  every key changed: copied and sorted (sortParents), parentsVersion moved
 *     c.writeParents.steady writeParents: no parent's words changed, nothing uploaded
 *     c.writeParents.moving every parent's row changed, then DecorationCopy.upload: one uploadSpan a parents texture row
 *     ns a parent; the moving case reports the upload calls and texels a frame.
 *
 *   node tests/bench/attachedGpuMicrobench.mjs [--parents 1000,10000,40000] [--per-parent 8] [--reps 5] [--only a,b,c]
 *     [--seed n] [--quick] [--output path]
 * --quick: the smallest size alone, 3 reps (a check that it runs, not a number).
 */
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { Transform } from '../../src/components/transform.js';
import { DecorationPool } from '../../src/core/decorationPool.js';
import { DECO_COPY_TEX_WIDTH, DecorationCopy } from '../../src/render/decorationCopy.js';
import { DecorationGpuDraw } from '../../src/render/decorationGpuDraw.js';
import {
  DecorationRuns, expandRuns, mergeDecorationLists, parentSortScratch, sortParents,
} from '../../src/render/decorationRuns.js';
import { DECORATION_Y_SORT_SCALE } from '../../src/util/configDefaults.js';
import {
  PARENT_POSE_FLOATS, bindParentPoseList, createParentPoseLists, parentPoseCapacity,
} from '../../src/util/parentPoseList.js';
import { spriteYSortKey } from '../../src/util/sortIndexByKey.js';
import { buildPoolScene } from '../helpers/poolScene.mjs';
import { checksumInts, isCli, mulberry32, parseArgs, timeIt, warmNormalCompile, writeReport } from './microbenchHelpers.mjs';
import { loadWorker } from './workerHarness.mjs';

const VIEW_W = 1920;
const VIEW_H = 1080;
const K = DECORATION_Y_SORT_SCALE;
/** The procedural tree's leaves: zIndex 8, no sortOffsetY. */
const TREE_REL = 8;
const INNER_Z = 8;
/** The layer the decorations are on (the entities', bit 0 here). */
const BIT = 1;
const NONE = -1;
/** Parents a short call walks (warmNormalCompile: a normal TurboFan compile before the long calls). */
const SHORT = 32;

function fail(msg) {
  throw new Error(`attachedGpuMicrobench: ${msg}`);
}

function permutation(n, rng) {
  const a = new Int32Array(n);
  for (let i = 0; i < n; i++) a[i] = i;
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = a[i];
    a[i] = a[j];
    a[j] = t;
  }
  return a;
}

/** P of `entities` entity ids at random, ascending (pre-render lists its parents in entity order). */
function pickParents(P, entities, rng) {
  return permutation(entities, rng).slice(0, P).sort();
}

function nonDecreasing(keys, from, n) {
  for (let i = from + 1; i < from + n; i++) if (keys[i - 1] > keys[i]) return false;
  return true;
}

/** order[0..n) is a permutation of 0..n-1, by key ascending and, at an equal key, by index (sortParents' contract). */
function checkOrder(order, keys, n, what) {
  const seen = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const j = order[i];
    if (j < 0 || j >= n || seen[j]) fail(`${what}: the order is not a permutation`);
    seen[j] = 1;
    if (i > 0) {
      const a = keys[order[i - 1]];
      const b = keys[j];
      if (a > b || (a === b && order[i - 1] > j)) fail(`${what}: the order is not by key (at ${i})`);
    }
  }
}

/**
 * (a) A pool scene of 2P entities, P of them parents, and a pre-render worker on it, as tests/node/parentPoseWriter.test.js
 * builds one, but the instance its constructor made rather than a copy (cloneWorker's copy has another shape: the writer
 * ran about twice as slow on it). Three pose sets for each view share (the moving case shows each buffer a set it did not
 * hold): Transform.x and Transform.y are swapped in, as physics would have moved them.
 */
async function preRenderCases(P, D, rng) {
  const E = 2 * P;
  const warn = console.warn;
  console.warn = () => {}; // the query system's notes on a scene with no queries
  let scene;
  try {
    scene = buildPoolScene({ entities: E, decorations: E, maxAttached: D });
  } finally {
    console.warn = warn;
  }
  const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  const cap = scene.buffers.parentPoseCapacity;
  const sabs = scene.buffers.parentPoseLists;
  pre._poseLists._parentPoseLists = [bindParentPoseList(sabs[0], cap), bindParentPoseList(sabs[1], cap)];
  pre._poseLists._parents = new Int32Array(cap);
  pre._poseLists._parentCount = 0;
  pre._poseLists._parentsEpoch = NaN;
  pre._poseLists._parentView = new Float64Array(6);
  pre._poseLists._parentNone = new Uint8Array(E);
  pre._childMark = new Uint8Array(E);
  pre._rbActive = null;
  pre._spriteSortArrays = null;
  pre.globalEntityCount = E;
  pre._queueBuf = 0;
  pre._decorationZoomAlpha = 1;
  pre._frameCameraBoundsValid = true;
  pre._frameCameraRot = 0;
  pre.skipCull = false;
  Object.assign(pre._cameraBounds, { zoom: 1, cameraOffsetX: 0, cameraOffsetY: 0, minX: 0, maxX: VIEW_W, minY: 0, maxY: VIEW_H });
  Transform.rotC = new Float32Array(E).fill(1);
  Transform.rotS = new Float32Array(E);
  for (let e = 0; e < E; e++) {
    Transform.active[e] = 1;
    Transform.z[e] = 0;
    SpriteRenderer.active[e] = 1;
    SpriteRenderer.anchorX[e] = 0.5;
    SpriteRenderer.anchorY[e] = 1;
    SpriteRenderer.scaleX[e] = 1;
    SpriteRenderer.scaleY[e] = 1;
    SpriteRenderer.zIndex[e] = 0;
  }
  const counts = DecorationPool._attachedDecorationCount;
  if (!counts || counts.length < E) fail('the pool has no attachment counts');
  counts.fill(0);
  const parents = pickParents(P, E, rng);
  for (let k = 0; k < P; k++) counts[parents[k]] = D;
  const isParent = new Uint8Array(E);
  for (let k = 0; k < P; k++) isParent[parents[k]] = 1;
  // A view share's three pose sets: in view 16 px inside its edges (a move of 2 px stays in), or far right of it.
  const layout = (share) => {
    const x0 = new Float32Array(E);
    const y0 = new Float32Array(E);
    let inView = 0;
    for (let e = 0; e < E; e++) {
      const inside = isParent[e] === 1 ? rng() < share : false;
      if (inside) inView++;
      x0[e] = inside ? 16 + rng() * (VIEW_W - 36) : VIEW_W + 64 + rng() * VIEW_W * 18;
      y0[e] = 16 + rng() * (VIEW_H - 36);
    }
    const sets = [0, 1, 2].map((m) => ({ x: x0.map((v) => v + m), y: y0.map((v) => v + m) }));
    return { sets, inView };
  };
  const epoch = DecorationPool.parentsEpoch();
  let frame = 0;
  const writeCase = (share, moving) => {
    const { sets, inView } = layout(share);
    const tag = `${moving ? 'moving' : 'steady'}.view${Math.round(share * 100)}`;
    const run = () => {
      const s = sets[moving ? frame % 3 : 0];
      Transform.x = s.x;
      Transform.y = s.y;
      pre._queueBuf = frame & 1;
      frame++;
      pre._poseLists.writeParentPoses();
    };
    return {
      name: `a.write.${tag}`,
      items: P,
      item: 'parent',
      run,
      short: () => {
        pre._poseLists._parentCount = SHORT;
        run();
        pre._poseLists._parentCount = P;
      },
      check: () => {
        let h = 0;
        for (let i = 0; i < 4; i++) {
          run();
          if (pre._poseLists.parentsSame !== !moving) fail(`${tag}: the writer said SAME ${pre._poseLists.parentsSame}`);
          const list = pre._poseLists._parentPoseLists[pre._queueBuf];
          const n = list.count[0];
          if (n !== inView) fail(`${tag}: ${n} parents written, ${inView} in view`);
          for (let k = 1; k < n; k++) if (list.entity[k - 1] >= list.entity[k]) fail(`${tag}: not in entity order`);
          // The poses of a moving list are the pose set of the frame the timing ended on: its parents alone.
          h = (moving ? 0 : checksumInts(list.bits, n * PARENT_POSE_FLOATS)) ^ checksumInts(list.entity, n);
        }
        return h >>> 0;
      },
    };
  };
  const listCase = {
    name: 'a.listParents',
    items: E,
    item: 'entity',
    run: () => pre._poseLists._listParents(epoch),
    short: () => {
      pre.globalEntityCount = SHORT * 4;
      pre._poseLists._listParents(epoch);
      pre.globalEntityCount = E;
    },
    check: () => {
      pre._poseLists._listParents(epoch);
      if (pre._poseLists._parentCount !== P) fail(`listParents found ${pre._poseLists._parentCount} parents of ${P}`);
      for (let k = 0; k < P; k++) if (pre._poseLists._parents[k] !== parents[k]) fail(`listParents: parent ${k} is ${pre._poseLists._parents[k]}`);
      return checksumInts(pre._poseLists._parents, P);
    },
  };
  // The list's first relist (the epoch moved from NaN), as a scene's first frame.
  pre._poseLists._listParents(epoch);
  return [listCase, writeCase(0.05, false), writeCase(0.05, true), writeCase(1, false), writeCase(1, true)];
}

/**
 * The frame's parents as Pixi takes them: P of 2P entities in entity order, each at a y in the view and its key there
 * (float32, spriteYSortKey's: many parents share one). `sorted`: the keys ascend in list order.
 */
function frameParents(P, rng) {
  const entity = pickParents(P, 2 * P, rng);
  const y = new Float64Array(P);
  for (let k = 0; k < P; k++) y[k] = rng() * VIEW_H;
  const keysOf = (ys) => Float32Array.from(ys, (v) => spriteYSortKey(v, K));
  const shuffled = keysOf(y);
  const sorted = keysOf(Float64Array.from(y).sort());
  return { entity, y, shuffled, sorted };
}

/** The reference full sort (not shipped): the runs laid out in list order, every decoration radix-sorted by key. */
function fullSortRuns(runs, mask, bit, entity, keys, count, laid, outSlots, outKeys) {
  const head = runs.head;
  const next = runs.next;
  const rel = runs.rel;
  const laidSlots = laid.slots;
  const laidKeys = laid.keys;
  let n = 0;
  for (let p = 0; p < count; p++) {
    const key = keys[p];
    for (let s = head[entity[p]]; s !== NONE; s = next[s]) {
      laidSlots[n] = s;
      laidKeys[n] = key + rel[s];
      n += (mask[s] & bit) !== 0 ? 1 : 0;
    }
  }
  const order = laid.order;
  sortParents(laid.bits, n, order, laid.scratch);
  for (let i = 0; i < n; i++) {
    const j = order[i];
    outSlots[i] = laidSlots[j];
    outKeys[i] = laidKeys[j];
  }
  return n;
}

/** (b) Pixi's order, expansion and merge. */
function pixiOrderCases(P, D, rng) {
  const E = 2 * P;
  const A = P * D;
  const { entity, shuffled, sorted } = frameParents(P, rng);
  const bitsOf = (keys) => new Uint32Array(keys.buffer);
  const scratch = parentSortScratch(P);
  const orderSorted = new Int32Array(P);
  const orderShuffled = new Int32Array(P);
  sortParents(bitsOf(sorted), P, orderSorted, scratch);
  sortParents(bitsOf(shuffled), P, orderShuffled, scratch);
  // Each parent's D decorations in random pool slots (a pool some time after its first spawns), filed as the copy's marks
  // file them: at rel = sortOffsetY · 128 + innerZ.
  const slotOf = permutation(A, rng);
  const innerZ = new Float64Array(A);
  for (let i = 0; i < A; i++) innerZ[i] = Math.floor(rng() * (2 * INNER_Z + 1)) - INNER_Z;
  const runsTree = new DecorationRuns(A, E);
  const runsZ = new DecorationRuns(A, E);
  for (let p = 0; p < P; p++) {
    for (let j = 0; j < D; j++) {
      const i = p * D + j;
      runsTree.file(slotOf[i], entity[p], TREE_REL);
      runsZ.file(slotOf[i], entity[p], innerZ[i]);
    }
  }
  const mask = new Uint32Array(A).fill(BIT);
  // The batch's room: the attached ones and as many world ones.
  const cap = 2 * A;
  const outSlots = new Uint32Array(cap);
  const outKeys = new Float32Array(cap);
  const laidKeys = new Float32Array(A);
  const laid = {
    slots: new Uint32Array(A), keys: laidKeys, bits: new Uint32Array(laidKeys.buffer), order: new Int32Array(A),
    scratch: parentSortScratch(A),
  };
  const refSlots = new Uint32Array(A);
  const refKeys = new Float32Array(A);
  // The world decorations in view, gathered in key order, after them in the merge's buffer the merged list.
  const W = A;
  const slotsBuf = new Uint32Array(2 * cap);
  const keysBuf = new Float32Array(2 * cap);
  const worldKeys = new Float32Array(W);
  for (let i = 0; i < W; i++) worldKeys[i] = spriteYSortKey(rng() * VIEW_H, K) + Math.floor(rng() * 17) - 8;
  worldKeys.sort();
  for (let i = 0; i < W; i++) {
    slotsBuf[i] = A + i;
    keysBuf[i] = worldKeys[i];
  }
  const att = new Uint32Array(cap);
  const attKeys = new Float32Array(cap);
  const a = expandRuns(runsTree, mask, BIT, entity, shuffled, orderShuffled, P, att, attKeys, cap);
  if (a !== A) fail(`expandRuns laid ${a} of ${A}`);
  const runsFile = new DecorationRuns(A, E);

  const sortCase = (tag, keys, order) => {
    const bits = bitsOf(keys);
    return {
      name: `b.sortParents.${tag}`,
      items: P,
      item: 'parent',
      run: () => sortParents(bits, P, order, scratch),
      short: () => sortParents(bits, SHORT, order, scratch),
      check: () => {
        sortParents(bits, P, order, scratch);
        checkOrder(order, keys, P, `sortParents.${tag}`);
        return checksumInts(order, P);
      },
    };
  };
  const expandCase = (tag, runs, keys, order, rel) => ({
    name: `b.expand.${rel}.${tag}`,
    items: A,
    item: 'decoration',
    run: () => expandRuns(runs, mask, BIT, entity, keys, order, P, outSlots, outKeys, cap),
    short: () => expandRuns(runs, mask, BIT, entity, keys, order, SHORT, outSlots, outKeys, cap),
    check: () => {
      const n = expandRuns(runs, mask, BIT, entity, keys, order, P, outSlots, outKeys, cap);
      if (n !== A) fail(`expand.${rel}.${tag}: ${n} laid of ${P} x ${D}`);
      if (!nonDecreasing(outKeys, 0, n)) fail(`expand.${rel}.${tag}: not in key order`);
      // The same slots in the same order as the full sort's (an equal key in list order, then run order).
      fullSortRuns(runs, mask, BIT, entity, keys, P, laid, refSlots, refKeys);
      for (let i = 0; i < n; i++) {
        if (refSlots[i] !== outSlots[i]) fail(`expand.${rel}.${tag}: slot ${i} is ${outSlots[i]}, the full sort's ${refSlots[i]}`);
      }
      return checksumInts(outSlots, n);
    },
  });
  const fullCase = (rel, runs) => ({
    name: `b.fullSort.${rel}`,
    items: A,
    item: 'decoration',
    run: () => fullSortRuns(runs, mask, BIT, entity, shuffled, P, laid, refSlots, refKeys),
    short: () => fullSortRuns(runs, mask, BIT, entity, shuffled, SHORT, laid, refSlots, refKeys),
    check: () => {
      const n = fullSortRuns(runs, mask, BIT, entity, shuffled, P, laid, refSlots, refKeys);
      if (n !== A || !nonDecreasing(refKeys, 0, n)) fail(`fullSort.${rel}: ${n} of ${A}, or not in key order`);
      return checksumInts(refSlots, n);
    },
  });
  const mergeCase = {
    name: 'b.merge',
    items: A + W,
    item: 'decoration',
    run: () => mergeDecorationLists(slotsBuf, keysBuf, cap, W, att, attKeys, a),
    short: () => mergeDecorationLists(slotsBuf, keysBuf, cap, SHORT * D, att, attKeys, SHORT * D),
    check: () => {
      const n = mergeDecorationLists(slotsBuf, keysBuf, cap, W, att, attKeys, a);
      if (n !== A + W) fail(`merge: ${n} of ${A} + ${W}`);
      if (!nonDecreasing(keysBuf, cap, n)) fail('merge: not in key order');
      return checksumInts(slotsBuf.subarray(cap, cap + n));
    },
  };
  const fileAll = () => {
    runsFile.clear();
    for (let p = 0; p < P; p++) {
      const e = entity[p];
      for (let j = 0; j < D; j++) {
        const i = p * D + j;
        runsFile.file(slotOf[i], e, innerZ[i]);
      }
    }
  };
  const fileCase = {
    name: 'b.runs.fileAll',
    items: A,
    item: 'decoration',
    run: fileAll,
    check: () => {
      fileAll();
      if (runsFile.count !== A) fail(`runs.fileAll: ${runsFile.count} filed of ${A}`);
      const e = entity[orderShuffled[0]];
      let n = 0;
      let last = -Infinity;
      for (let s = runsFile.head[e]; s !== NONE; s = runsFile.next[s]) {
        if (runsFile.rel[s] < last) fail('runs.fileAll: a run out of rel order');
        last = runsFile.rel[s];
        n++;
      }
      if (n !== D) fail(`runs.fileAll: a run of ${n}`);
      return checksumInts(runsFile.next);
    },
  };
  return [
    sortCase('sorted', sorted, orderSorted),
    sortCase('shuffled', shuffled, orderShuffled),
    expandCase('sorted', runsTree, sorted, orderSorted, 'tree'),
    expandCase('shuffled', runsTree, shuffled, orderShuffled, 'tree'),
    expandCase('shuffled', runsZ, shuffled, orderShuffled, 'innerZ'),
    fullCase('tree', runsTree),
    fullCase('innerZ', runsZ),
    mergeCase,
    fileCase,
  ];
}

/** (c) The parents' rows into the copy: takeParents, writeParents and the spans DecorationCopy.upload sends. */
function pixiRowCases(P, D, rng) {
  const E = 2 * P;
  const A = P * D;
  const { entity, y } = frameParents(P, rng);
  // WebGL's ops, stubbed: the first send makes the copy, a frame's parents rows go as spans (counted).
  const sent = { calls: 0, texels: 0 };
  const ops = {
    make: () => ({}),
    upload: () => {},
    uploadSpan: (source, bits, width, rows, row, x0, texels) => {
      sent.calls++;
      sent.texels += texels;
    },
  };
  const copy = new DecorationCopy(A, E, ops);
  copy.upload();
  const draw = new DecorationGpuDraw(copy, VIEW_W, VIEW_H, E, BIT, 0);
  // Pre-render's lists, three of them (each frame's differs from the one before when the parents move).
  const cap = parentPoseCapacity(E, A);
  const sabs = [...createParentPoseLists(cap), ...createParentPoseLists(cap)].slice(0, 3);
  const lists = sabs.map((sab, m) => {
    const list = bindParentPoseList(sab, cap);
    list.count[0] = P;
    for (let k = 0; k < P; k++) {
      list.entity[k] = entity[k];
      const o = k * PARENT_POSE_FLOATS;
      const py = y[k] + m;
      list.pose.set([spriteYSortKey(py, K), 100 + (k % VIEW_W) + m * 0.5, py, 1, 0, 0, py, 1, 1], o);
    }
    return list;
  });
  // Each list's poses as takeParents copies them, for the moving writeParents (swapped in as the frame's).
  const poses = lists.map((list) => {
    draw.takeParents(list);
    return draw.parentPose.slice();
  });
  const ownPose = draw.parentPose;
  const touched = new Set();
  for (let k = 0; k < P; k++) touched.add(Math.floor(copy.parentWordAt(entity[k]) / 4 / DECO_COPY_TEX_WIDTH));
  const rowsTouched = touched.size;
  let frame = 0;
  const takeCase = (moving) => {
    const run = () => draw.takeParents(lists[moving ? frame++ % 3 : 0]);
    return {
      name: `c.takeParents.${moving ? 'moving' : 'steady'}`,
      items: P,
      item: 'parent',
      run,
      short: () => {
        const list = lists[moving ? frame % 3 : 0];
        list.count[0] = SHORT;
        run();
        list.count[0] = P;
      },
      check: () => {
        for (let i = 0; i < 3; i++) {
          const v = draw.parentsVersion;
          run();
          if ((draw.parentsVersion !== v) !== moving) fail(`takeParents: parentsVersion ${v} -> ${draw.parentsVersion}`);
        }
        if (draw.parentCount !== P) fail(`takeParents: ${draw.parentCount} of ${P}`);
        checkOrder(draw.parentOrder, draw.parentKey, P, 'takeParents');
        // The order of the first list (the timing ended on any of the three).
        draw.takeParents(lists[0]);
        return checksumInts(draw.parentOrder, P);
      },
    };
  };
  const writeCase = (moving) => {
    let written = 0;
    const run = () => {
      if (moving) draw.parentPose = poses[frame++ % 3];
      written = draw.writeParents(copy, 1);
      if (written > 0) copy.upload();
    };
    return {
      name: `c.writeParents.${moving ? 'moving' : 'steady'}`,
      items: P,
      item: 'parent',
      run,
      short: () => {
        draw.parentCount = SHORT;
        run();
        draw.parentCount = P;
      },
      prime: () => {
        draw.parentPose = ownPose;
        draw.takeParents(lists[0]);
      },
      check: () => {
        for (let i = 0; i < 3; i++) {
          const calls = sent.calls;
          run();
          if (written !== (moving ? P : 0)) fail(`writeParents: ${written} rows changed`);
          if (sent.calls - calls !== (moving ? rowsTouched : 0)) {
            fail(`writeParents: ${sent.calls - calls} spans sent, ${rowsTouched} parents rows touched`);
          }
        }
        // The parents region at the first list's poses (the timing ended on any of the three).
        draw.parentPose = ownPose;
        draw.takeParents(lists[0]);
        draw.writeParents(copy, 1);
        return checksumInts(copy.u.subarray(copy.parentsAt * 4));
      },
    };
  };
  const moving = writeCase(true);
  const at = { calls: 0, texels: 0, frames: 0 };
  const movingRun = moving.run;
  moving.run = () => {
    const c = sent.calls;
    const t = sent.texels;
    movingRun();
    at.calls += sent.calls - c;
    at.texels += sent.texels - t;
    at.frames++;
  };
  moving.extra = () => ({
    uploadCallsPerFrame: at.frames ? at.calls / at.frames : 0,
    texelsPerFrame: at.frames ? at.texels / at.frames : 0,
  });
  return [takeCase(false), takeCase(true), writeCase(false), moving];
}

function timeCase(c, reps) {
  if (c.prime) c.prime();
  if (c.short) warmNormalCompile(c.short, 2000);
  if (c.prime) c.prime();
  for (let i = 0; i < 4; i++) c.run();
  const t = timeIt(c.name, c.run, { reps, silent: true });
  const checksum = c.check();
  const microsPerFrame = (t.ms * 1000) / t.iterations;
  return {
    opsPerSec: t.opsPerSec,
    microsPerFrame,
    nanosPerItem: (microsPerFrame * 1000) / c.items,
    items: c.items,
    item: c.item,
    iterations: t.iterations,
    ...(c.extra ? c.extra() : null),
    checksum,
  };
}

export async function run(opts = {}) {
  const D = Number(opts.perParent ?? 8);
  let sizes = String(opts.parents ?? '1000,10000,40000').split(',').map(Number).filter((n) => n > 0);
  if (opts.quick) sizes = [Math.min(...sizes)];
  const reps = Number(opts.reps ?? (opts.quick ? 3 : 5));
  const only = String(opts.only ?? 'a,b,c').split(',');
  const seed = Number(opts.seed ?? 0xa77ac4);
  const sections = [
    ['a', preRenderCases],
    ['b', pixiOrderCases],
    ['c', pixiRowCases],
  ].filter(([id]) => only.includes(id));
  const cases = {};
  let checksum = 2166136261;
  for (const [id, build] of sections) {
    for (const P of sizes) {
      const list = await build(P, D, mulberry32(seed ^ P));
      for (const c of list) {
        const name = `${c.name}.p${P}`;
        const r = timeCase(c, reps);
        cases[name] = r;
        checksum = Math.imul(checksum ^ r.checksum, 16777619) >>> 0;
        const more = r.uploadCallsPerFrame !== undefined
          ? `   ${r.uploadCallsPerFrame.toFixed(1)} upload calls${r.texelsPerFrame !== undefined ? `, ${Math.round(r.texelsPerFrame)} texels` : ''} a frame`
          : '';
        console.log(`${name.padEnd(36)} ${r.microsPerFrame.toFixed(2).padStart(10)} us a frame ${r.nanosPerItem.toFixed(2).padStart(8)} ns a ${r.item}${more}`);
      }
      const z = (k) => cases[`${k}.p${P}`];
      if (id === 'b') {
        const insert = z('b.sortParents.shuffled').microsPerFrame + z('b.expand.innerZ.shuffled').microsPerFrame;
        console.log(`  p${P}, innerZ: sort-then-insert (sortParents + expandRuns) ${insert.toFixed(1)} us, `
          + `full sort ${z('b.fullSort.innerZ').microsPerFrame.toFixed(1)} us`);
      }
    }
  }
  return { cases, checksum, config: { parents: sizes, perParent: D, view: [VIEW_W, VIEW_H], reps, seed, quick: !!opts.quick } };
}

if (isCli(import.meta.url)) {
  const args = parseArgs();
  const result = await run({
    parents: args.parents, perParent: args['per-parent'], reps: args.reps, only: args.only, seed: args.seed, quick: !!args.quick,
  });
  console.log(`checksum ${result.checksum}`);
  if (args.output) writeReport(String(args.output), { kernel: 'attachedGpu', ...result });
}
