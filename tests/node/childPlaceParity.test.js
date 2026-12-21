import test from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker } from '../bench/workerHarness.mjs';
import { bindChildren, collectMemory } from '../bench/preRenderCollectKernel.mjs';
import { Layer } from '../../src/core/layer.js';
import { Transform, LINK_LIST_COUNT, LINK_LIST_SEQ } from '../../src/components/transform.js';
import { DECORATION_Y_SORT_SCALE } from '../../src/util/configDefaults.js';
import { mulberry32 } from '../bench/benchMath.js';
import { ChildPassesInFloats, ChildPassesJs } from '../reference/childPlaceJs.mjs';
import { sincosInFloats } from '../reference/childWalk.mjs';

// WS-7: pre-render's children passes in the kernel (wasm/childPlace.c, through preRenderWorker.js _composeChildren and
// _placeChildren as shipped) against their JavaScript (tests/reference/childPlaceJs.mjs) on random worlds, frame after
// frame: trees up to four deep, fans of four children (consecutive entities or not, listed in order or shuffled), bodies
// at rest and moving (live, not live, interpolated), children given a body, logic frames held with and without the local
// poses copied, despawns, re-parenting, list entries that name nothing, local rotations of 0, -0, NaN, past the kernel's
// float range (8 192 rad: musl's) and past musl's (2^20 pi/2 rad: Math's, handed back), rows of sprites, piece roots and
// other types, rows a frame left stale, sprites whose frame is not resolved, the Y-sort on and off, 16- and 32-bit ids.
//
// Against ChildPassesInFloats (the kernel's arithmetic: logic's walk's, N-711): every mark, list, cache word, pose, row,
// sort key and flag the same, to the bit. Against ChildPassesJs (the passes as they were, in doubles): the same marks and
// lists, and every pose and row within float32's rounding (below); moved flags not compared (in doubles a child at rest
// came out a last bit off logic's row, the bug the kernel fixes: childStillFrame.test.js). And a body-less parent's
// children, composed from Transform with their live local pose, get the bits logic's walk gives them.

const N = 1200;
const ROOTS = 260;
const FRAMES = 40;
const INVALID = 0xffffff;
const K = DECORATION_Y_SORT_SCALE;
const f = Math.fround;
const SINCOS = new Float32Array(2);

/**
 * The tolerance against the doubles. The kernel rounds each operation to a float32 (x = (px + pc lx) - ps ly: three
 * roundings, each at most half an ulp of a value no larger than |px| + |lx| + |ly|) where the JavaScript rounded once at the
 * store; a level of the tree adds that again, through its parent's pose (its turn's error of a few 1e-7 times the arm,
 * under 1e-4 px for arms under 100 px). The local rotation's cos and sin: sincos4f's within 2 ulps of Math's, rounded. So
 * at depth d a coordinate is within about 2 d ulps of the magnitudes it was summed from: TOL_ULPS ulps of the largest
 * (|x| + 128 px of arms, at most 4 096 here: an ulp is 2^-11 px, 16 ulps 0.008 px), and a turn's cos or sin within
 * TOL_ULPS ulps of 1 (2e-6).
 */
const TOL_ULPS = 16;
const ulp = (v) => {
  const a = Math.abs(v);
  return a < 2 ** -126 ? 2 ** -149 : 2 ** (Math.floor(Math.log2(a)) - 23);
};

async function sides({ wide = false, sortY = true }) {
  Layer.reset();
  Layer.initializeFromConfig({}, { decals: {}, castedShadows: {}, entities: {}, lighting: {} }, true);
  const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  const m = collectMemory(pre, N, N, { capture: true, wide });
  await bindChildren(pre, m);
  const ref = new ChildPassesInFloats();
  ref.size(N);
  const js = new ChildPassesJs();
  js._childMark = new Uint8Array(N);
  const v = m.views;
  const resolve = (c) => (c % 5 === 0 ? INVALID : c % 64);
  for (const s of [pre, ref, js]) {
    s._renderableIndex = v.oIndex;
    s._renderableType = v.oType;
    s._spriteRowOf = v.rowOf;
    s._entitySortY = sortY;
    s.entityLastTextureId = v.lastTexture;
    s.frameWidth = v.frameW;
    s.frameHeight = v.frameH;
    s._resolveEntitySpriteTextureId = resolve;
    s._spriteSortArrays = null;
  }
  pre._emitWasm = { texturesReady: true, frameWidthByte: m.offsets.frameW, frameHeightByte: m.offsets.frameH, frames: v.frameW.length };
  // The reference sides place into rows of their own, copied from the memory's before each placement.
  for (const s of [ref, js]) {
    for (const key of ['_collectPx', '_collectPy', '_collectRotC', '_collectRotS', '_collectZ', '_renderableY']) {
      s[key] = new Float32Array(N);
    }
  }
  return { pre, ref, js, m, v };
}

/** The world's trees: roots, then children each under a node already made (a fan of four consecutive ones, or one). */
function trees(v, rng) {
  const parent = Transform.parent;
  const depth = new Int32Array(N);
  const made = [];
  for (let e = 0; e < ROOTS; e++) made.push(e);
  let e = ROOTS;
  while (e < N) {
    let p = made[Math.floor(rng() * made.length)];
    while (depth[p] >= 4) p = made[Math.floor(rng() * made.length)];
    const fan = rng() < 0.5 ? Math.min(4, N - e) : 1;
    for (let k = 0; k < fan; k++, e++) {
      parent[e] = p;
      depth[e] = depth[p] + 1;
      made.push(e);
    }
  }
  return depth;
}

/** The list logic publishes: children level by level, each level in entity order or shuffled, and a few odd entries. */
function publish(depth, rng, { shuffle, odd }) {
  const none = Transform.parent.BYTES_PER_ELEMENT === 4 ? 0xffffffff : 0xffff;
  const levels = [[], [], [], [], []];
  for (let e = 0; e < N; e++) if (Transform.parent[e] !== none) levels[depth[e]].push(e);
  const list = [];
  for (const level of levels) {
    if (shuffle) {
      for (let i = level.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [level[i], level[j]] = [level[j], level[i]];
      }
    }
    list.push(...level);
  }
  if (odd) {
    // An entry past the entities, a negative one, a root (no parent), a child twice.
    for (const bad of [N + 3, -1, 7, list[5]]) list.splice(Math.floor(rng() * list.length), 0, bad);
  }
  const at = Math.min(list.length, Transform.childList.length);
  Transform.childList.set(list.slice(0, at));
  Transform.links[LINK_LIST_COUNT] = at;
  Transform.links[LINK_LIST_SEQ] = 2;
}

const pick = (rng, values) => values[Math.floor(rng() * values.length)];

/** A local rotation: mostly an angle, sometimes one of the edges. */
function angle(rng) {
  const r = rng();
  if (r < 0.8) return (rng() * 2 - 1) * Math.PI;
  return pick(rng, [0, -0, NaN, 12345.678, -9000.5, 3e6, -4.5e6, Math.PI / 2]);
}

/** Everything a frame may change: poses, bodies, local poses, the held frame, sprites. */
function scatter(v, rng, frame, { bodies, still }) {
  for (let e = 0; e < N; e++) {
    const root = e < ROOTS;
    v.tActive[e] = rng() < 0.97 ? 1 : 0;
    if (root || rng() < 0.3) {
      const a = (rng() * 2 - 1) * Math.PI;
      v.x[e] = (rng() * 2 - 1) * 3000;
      v.y[e] = (rng() * 2 - 1) * 2000;
      v.rotC[e] = rng() < 0.97 ? Math.cos(a) : NaN;
      v.rotS[e] = rng() < 0.97 ? Math.sin(a) : pick(rng, [0, -0, NaN]);
      v.z[e] = rng() < 0.7 ? 0 : rng() * 40;
    }
    v.rb[e] = bodies && (root ? rng() < 0.6 : rng() < 0.02) ? 1 : 0;
    if (v.rb[e]) {
      const a = (rng() * 2 - 1) * Math.PI;
      const b = still ? a : a + (rng() - 0.5) * 0.2;
      v.px[e] = v.x[e] + (still ? 0 : rng() * 4 - 2);
      v.py[e] = v.y[e] + (still ? 0 : rng() * 4 - 2);
      v.pc[e] = rng() < 0.95 ? Math.cos(a) : 0;
      v.ps[e] = rng() < 0.95 ? Math.sin(a) : 0;
      v.qx[e] = v.px[e] - (still ? 0 : rng() * 3);
      v.qy[e] = v.py[e] - (still ? 0 : rng() * 3);
      v.qc[e] = rng() < 0.5 ? v.pc[e] : Math.cos(b);
      v.qs[e] = rng() < 0.5 ? v.ps[e] : Math.sin(b);
    }
    if (!root && (frame === 0 || rng() < 0.2)) {
      Transform.localX[e] = rng() < 0.1 ? 0 : (rng() * 2 - 1) * 80;
      Transform.localY[e] = rng() < 0.1 ? 0 : (rng() * 2 - 1) * 80;
      Transform.localRotation[e] = angle(rng);
      Transform.localZ[e] = rng() < 0.6 ? 0 : (rng() * 2 - 1) * 12;
    }
    // The sprite: feet-anchored, centred or anywhere; scaled, turned with its entity or not; its frame known or not.
    const anchor = rng();
    v.anchorX[e] = anchor < 0.3 ? 0.5 : anchor < 0.6 ? 0.5 : rng();
    v.anchorY[e] = anchor < 0.3 ? 1 : anchor < 0.6 ? 0.5 : rng();
    v.scaleX[e] = rng() < 0.9 ? 0.5 + rng() : -1;
    v.scaleY[e] = 0.5 + rng();
    v.inherit[e] = rng() < 0.5 ? 1 : 0;
    const face = rng() * 6;
    v.faceC[e] = Math.cos(face);
    v.faceS[e] = Math.sin(face);
    v.lastTexture[e] = pick(rng, [0, 3, 17, 63, 100, INVALID]);
  }
  for (let t = 0; t < v.frameW.length; t++) {
    v.frameW[t] = 8 + Math.floor(rng() * 200);
    v.frameH[t] = 8 + Math.floor(rng() * 200);
  }
}

/** Logic's walk of the body-less children (wasm/childCompose.c's arithmetic), parents first, into Transform. */
function logicWalk(v) {
  const list = Transform.childList;
  for (let k = 0; k < Transform.links[LINK_LIST_COUNT]; k++) {
    const c = list[k];
    if (!(c >= 0 && c < N) || v.rb[c]) continue;
    const p = Transform.parent[c];
    if (!(p < N)) continue;
    sincosInFloats(Transform.localRotation[c], SINCOS);
    const pc = v.rotC[p];
    const ps = v.rotS[p];
    const lx = Transform.localX[c];
    const ly = Transform.localY[c];
    v.x[c] = f(v.x[p] + f(pc * lx)) - f(ps * ly);
    v.y[c] = f(v.y[p] + f(ps * lx)) + f(pc * ly);
    v.rotC[c] = f(pc * SINCOS[0]) - f(ps * SINCOS[1]);
    v.rotS[c] = f(ps * SINCOS[0]) + f(pc * SINCOS[1]);
    v.z[c] = v.z[p] + Transform.localZ[c];
  }
}

/** The held frame: copied local poses (logic's of a frame before: some moved on since) for some children, or none held. */
function hold(sides3, m, rng, frame, held) {
  const slot = m.capture.slots[0];
  for (let e = 0; e < N; e++) {
    const copied = rng() < 0.5;
    slot.localFrame[e] = copied ? frame : frame - 1;
    slot.localX[e] = Transform.localX[e] + (rng() < 0.5 ? 0 : rng() - 0.5);
    slot.localY[e] = Transform.localY[e];
    slot.localRotation[e] = rng() < 0.5 ? Transform.localRotation[e] : angle(rng);
    slot.localZ[e] = Transform.localZ[e];
  }
  for (const s of sides3) {
    s._captureBound = held;
    s._heldFrame = frame;
    s._heldLocalX = slot.localX;
    s._heldLocalY = slot.localY;
    s._heldLocalRot = slot.localRotation;
    s._heldLocalZ = slot.localZ;
    s._heldLocalFrame = slot.localFrame;
  }
}

/** The bodies' latched poses on every side (bodies off: none). */
function poses(sides3, v, { bodies, interpolate, alpha }) {
  for (const s of sides3) {
    s._rbActive = bodies ? v.rb : null;
    s._poseX = bodies ? v.px : null;
    s._poseY = bodies ? v.py : null;
    s._poseRotC = bodies ? v.pc : null;
    s._poseRotS = bodies ? v.ps : null;
    s._prevPoseX = bodies && interpolate ? v.qx : null;
    s._prevPoseY = bodies && interpolate ? v.qy : null;
    s._prevPoseRotC = bodies && interpolate ? v.qc : null;
    s._prevPoseRotS = bodies && interpolate ? v.qs : null;
    s.interpolatePhysicsPose = interpolate;
    s._poseAlpha = alpha;
  }
}

/**
 * The collect's rows: most entities, in a random order, as sprites (most), piece roots or another type, at Transform's
 * pose, at the pose the compose gave the child, or anywhere; the others' row index entries left stale.
 */
function rows(sides3, v, rng, pre) {
  const order = Array.from({ length: N }, (_, e) => e).filter(() => rng() < 0.85);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  for (let e = 0; e < N; e++) v.rowOf[e] = pick(rng, [-1, Math.floor(rng() * order.length), N + 5]);
  order.forEach((e, r) => {
    v.oIndex[r] = e;
    v.oType[r] = pick(rng, [0, 0, 0, 0, 0, 0, 0, 6, 3]);
    const at = rng();
    const composed = at < 0.4 && pre._childMark[e] === 1;
    v.oX[r] = composed ? pre._childPoseX[e] : at < 0.8 ? v.x[e] : rng() * 100;
    v.oPy[r] = composed ? pre._childPoseY[e] : v.y[e];
    v.oRc[r] = composed ? pre._childPoseC[e] : v.rotC[e];
    v.oRs[r] = composed ? pre._childPoseS[e] : v.rotS[e];
    v.oZ[r] = v.z[e];
    v.oY[r] = rng() * 1000;
    v.rowOf[e] = r;
  });
  for (const s of sides3) {
    s._renderableCount = order.length;
    s._rowIndexByKernel = true;
    s._collectSame = true;
    s._poseSeen = 0;
  }
  for (const s of sides3.slice(1)) {
    s._collectPx.set(v.oX);
    s._collectPy.set(v.oPy);
    s._collectRotC.set(v.oRc);
    s._collectRotS.set(v.oRs);
    s._collectZ.set(v.oZ);
    s._renderableY.set(v.oY);
  }
}

/** Where `got` and `want` disagree beyond `tol(value)` (NaN only with NaN), the first few. */
function apart(got, want, n, tol, what) {
  const out = [];
  for (let i = 0; i < n && out.length < 5; i++) {
    const a = got[i];
    const b = want[i];
    if (Number.isNaN(a) || Number.isNaN(b)) {
      if (Number.isNaN(a) !== Number.isNaN(b)) out.push(`${what}[${i}] ${a} vs ${b}`);
      continue;
    }
    if (Math.abs(a - b) > tol(a, b, i)) out.push(`${what}[${i}] ${a} vs ${b}`);
  }
  return out;
}
const exact = () => 0;
/** Object.is on each entry (the sign of a zero counts; NaN equals NaN). */
function same(got, want, n, what) {
  const out = [];
  for (let i = 0; i < n && out.length < 5; i++) if (!Object.is(got[i], want[i])) out.push(`${what}[${i}] ${got[i]} vs ${want[i]}`);
  return out;
}

function checkCompose(pre, ref, js, label) {
  const m = pre._childMarkedCount;
  assert.equal(m, ref._childMarkedCount, `${label}: marked (floats)`);
  assert.equal(m, js._childMarkedCount, `${label}: marked (doubles)`);
  assert.deepEqual(Array.from(pre._childMarked.subarray(0, m)), Array.from(ref._childMarked.subarray(0, m)), `${label}: list`);
  assert.deepEqual(Array.from(pre._childMark), Array.from(ref._childMark), `${label}: marks (floats)`);
  assert.deepEqual(Array.from(pre._childMark), Array.from(js._childMark), `${label}: marks (doubles)`);
  const r = pre._childPlace.region;
  const listed = Array.from(pre._childMarked.subarray(0, m));
  const pick4 = (a) => listed.map((c) => a[c]);
  const bad = [
    ...same(pick4(r.poseX), pick4(ref._childPoseX), m, 'poseX'), ...same(pick4(r.poseY), pick4(ref._childPoseY), m, 'poseY'),
    ...same(pick4(r.poseC), pick4(ref._childPoseC), m, 'poseC'), ...same(pick4(r.poseS), pick4(ref._childPoseS), m, 'poseS'),
    ...same(pick4(r.turn), pick4(ref._childTurn), m, 'turn'), ...same(pick4(r.cos), pick4(ref._childCos), m, 'cos'),
    ...same(pick4(r.sin), pick4(ref._childSin), m, 'sin'), ...same(pick4(r.locX), pick4(ref._childLocX), m, 'locX'),
    ...same(pick4(r.locY), pick4(ref._childLocY), m, 'locY'), ...same(pick4(r.locZ), pick4(ref._childLocZ), m, 'locZ'),
  ];
  assert.deepEqual(bad, [], `${label}: the compose's columns, bit for bit`);
  const cp = js._childPose;
  const xy = (k) => (a, b, i) => TOL_ULPS * ulp(Math.max(Math.abs(cp[listed[i] * 4 + k]), 4096));
  const turn = () => TOL_ULPS * ulp(1);
  const far = [
    ...apart(pick4(r.poseX), listed.map((c) => cp[c * 4]), m, xy(0), 'x'),
    ...apart(pick4(r.poseY), listed.map((c) => cp[c * 4 + 1]), m, xy(1), 'y'),
    ...apart(pick4(r.poseC), listed.map((c) => cp[c * 4 + 2]), m, turn, 'rotC'),
    ...apart(pick4(r.poseS), listed.map((c) => cp[c * 4 + 3]), m, turn, 'rotS'),
  ];
  assert.deepEqual(far, [], `${label}: the compose within float32's rounding of the doubles`);
}

function checkPlace(pre, ref, js, v, keys, label) {
  const n = pre._renderableCount;
  const bad = [
    ...same(v.oX, ref._collectPx, n, 'oX'), ...same(v.oPy, ref._collectPy, n, 'oPy'), ...same(v.oRc, ref._collectRotC, n, 'oRc'),
    ...same(v.oRs, ref._collectRotS, n, 'oRs'), ...same(v.oZ, ref._collectZ, n, 'oZ'), ...same(v.oY, ref._renderableY, n, 'oY'),
  ];
  assert.deepEqual(bad, [], `${label}: the rows, bit for bit`);
  assert.equal(pre._collectSame, ref._collectSame, `${label}: _collectSame`);
  assert.equal(pre._poseSeen, ref._poseSeen, `${label}: _poseSeen`);
  const m = pre._childMarkedCount;
  const listed = Array.from(pre._childMarked.subarray(0, m));
  const r = pre._childPlace.region;
  const pick4 = (a) => listed.map((c) => a[c]);
  assert.deepEqual([
    ...same(pick4(r.poseX), pick4(ref._childPoseX), m, 'poseX'), ...same(pick4(r.poseY), pick4(ref._childPoseY), m, 'poseY'),
    ...same(pick4(r.poseC), pick4(ref._childPoseC), m, 'poseC'), ...same(pick4(r.poseS), pick4(ref._childPoseS), m, 'poseS'),
  ], [], `${label}: the placed poses, bit for bit`);
  const xy = (a, b) => TOL_ULPS * ulp(Math.max(Math.abs(b), 4096));
  const turn = () => TOL_ULPS * ulp(1);
  // A sort key is Math.round of a foot line times K: where the line lies within the rounding of a half, a step of K. Only
  // the keys both sides wrote: the doubles rewrote rows the kernel found equal (the rows' own keys are random here).
  const both = [];
  for (let i = 0; i < n; i++) if (!Object.is(v.oY[i], keys[i]) && !Object.is(js._renderableY[i], keys[i])) both.push(i);
  const key = () => K;
  const far = [
    ...apart(v.oX, js._collectPx, n, xy, 'oX'), ...apart(v.oPy, js._collectPy, n, xy, 'oPy'),
    ...apart(v.oRc, js._collectRotC, n, turn, 'oRc'), ...apart(v.oRs, js._collectRotS, n, turn, 'oRs'),
    ...apart(v.oZ, js._collectZ, n, xy, 'oZ'),
    ...apart(both.map((i) => v.oY[i]), both.map((i) => js._renderableY[i]), both.length, key, 'oY'),
  ];
  assert.deepEqual(far, [], `${label}: the rows within float32's rounding of the doubles`);
}

async function run(options) {
  const { pre, ref, js, m, v } = await sides(options);
  const rng = mulberry32(options.seed);
  const depth = trees(v, rng);
  const sides3 = [pre, ref, js];
  let reparented = 0;
  for (let frame = 1; frame <= FRAMES; frame++) {
    const label = `${options.name}, frame ${frame}`;
    // Re-parenting now and then: a few children to a root (logic publishes a new list).
    if (frame % 7 === 0) {
      for (let k = 0; k < 20; k++) {
        const c = ROOTS + Math.floor(rng() * (N - ROOTS));
        if (depth[c] === 1 || rng() < 0.5) {
          Transform.parent[c] = Math.floor(rng() * ROOTS);
          reparented++;
        }
      }
      // A parent's id is below its child's (trees), so one pass in id order.
      for (let e = ROOTS; e < N; e++) depth[e] = depth[Transform.parent[e]] + 1;
    }
    scatter(v, rng, frame, options);
    publish(depth, rng, { shuffle: options.shuffle ?? frame % 3 === 0, odd: frame % 4 === 1 });
    logicWalk(v);
    if (frame % 11 === 0) Transform.links[LINK_LIST_SEQ] = 3; // logic writing the list: nothing composed, marks cleared
    hold(sides3, m, rng, frame, options.held ?? frame % 2 === 0);
    poses(sides3, v, { bodies: options.bodies, interpolate: options.interpolate, alpha: rng() });
    for (const s of sides3) s._composeChildren();
    checkCompose(pre, ref, js, label);
    rows(sides3, v, rng, pre);
    const keys = v.oY.slice();
    for (const s of sides3) if (s._childMarkedCount !== 0) s._placeChildren();
    checkPlace(pre, ref, js, v, keys, label);
  }
  assert.ok(reparented > 0, 'children re-parented');
}

for (const options of [
  { name: 'bodies, 16-bit ids, Y-sort', seed: 0x71, bodies: true },
  { name: 'bodies interpolated, 32-bit ids', seed: 0x72, bodies: true, interpolate: true, wide: true },
  { name: 'bodies at rest, no Y-sort', seed: 0x73, bodies: true, still: true, sortY: false },
  { name: 'no bodies, lists shuffled', seed: 0x74, bodies: false, shuffle: true },
  { name: 'no bodies, a frame held, lists in order', seed: 0x75, bodies: false, held: true, shuffle: false },
]) {
  test(`WS-7 parity: ${options.name}`, async () => {
    await run(options);
  });
}

test('WS-7: a body-less parent\'s children, composed from Transform with their live local pose, get logic\'s bits', async () => {
  const { pre, v } = await sides({});
  const rng = mulberry32(0x76);
  const depth = trees(v, rng);
  scatter(v, rng, 0, { bodies: false, still: true });
  for (let e = 0; e < N; e++) {
    v.tActive[e] = 1;
    // A parent's rotS as pre-render reads Transform's (`|| 0`) and logic's walk does: the same where it is not 0, -0 or NaN.
    if (!(v.rotS[e] !== 0 && v.rotS[e] === v.rotS[e])) v.rotS[e] = 0.5;
    if (Number.isNaN(Transform.localRotation[e]) || Math.abs(Transform.localRotation[e]) > 8192) Transform.localRotation[e] = 1;
  }
  publish(depth, rng, { shuffle: false, odd: false });
  logicWalk(v);
  pre._captureBound = false;
  pre._rbActive = null;
  pre._poseX = null;
  pre._composeChildren();
  const m = pre._childMarkedCount;
  assert.ok(m > N / 2, 'the children composed');
  const r = pre._childPlace.region;
  const bad = [];
  for (const c of pre._childMarked.subarray(0, m)) {
    const want = [v.x[c], v.y[c], v.rotC[c], v.rotS[c]];
    const got = [r.poseX[c], r.poseY[c], r.poseC[c], r.poseS[c]];
    if (!got.every((g, k) => Object.is(g, want[k]))) bad.push(`${c}: ${got} vs ${want}`);
  }
  assert.deepEqual(bad.slice(0, 5), [], 'pre-render\'s pose is logic\'s, to the bit');
});
