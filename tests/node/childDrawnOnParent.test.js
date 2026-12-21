import test from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker } from '../bench/workerHarness.mjs';
import { bindChildren, bindCollect, collectMemory, useBodies, useSortY } from '../bench/preRenderCollectKernel.mjs';
import { bindCaptureChildren, captureSources, writeCapture } from '../../src/util/logicCapture.js';
import { Query } from '../../src/core/query.js';
import { Layer } from '../../src/core/layer.js';
import { Transform, LINK_LIST_COUNT, LINK_LIST_SEQ } from '../../src/components/transform.js';
import { sincosInFloats } from '../reference/childWalk.mjs';

// N-700: a body-less child (the APC demo's turret on its hull) is drawn where its parent's row was collected this frame,
// through the sprite collect kernel, not at its own Transform. That Transform is composed elsewhere from the parent's
// pose at that moment (by physics after its step until N-711, by logic at the end of its frame since); logic and physics
// run beside pre-render's frame (E-661), so a body-less parent the collect reads after logic's next tick stood a tick
// ahead of its child: the turret shook on the moving hull.
// The worker runs as shipped (workerHarness), its kernels on the harness's memory (preRenderCollectKernel.mjs).

const N = 8;
const HULL = 1;
const TURRET = 2;
const BARREL = 3;

const f = Math.fround;
const SINCOS = new Float32Array(2);

/**
 * A pose composed as logic's walk (wasm/childCompose.c, N-711) and pre-render's children kernel (wasm/childPlace.c, WS-7)
 * compose it: parent (x, y, rotC, rotS, z) as float32 words, each operation rounded to a float in its order, the local
 * rotation's cos and sin sincos4f's (tests/reference/childWalk.mjs sincosInFloats).
 */
function composeInFloats(x, y, pc, ps, z, [lx, ly, lr, lz]) {
  sincosInFloats(lr, SINCOS);
  const lc = SINCOS[0];
  const ls = SINCOS[1];
  return {
    x: f(f(x + f(pc * lx)) - f(ps * ly)),
    y: f(f(y + f(ps * lx)) + f(pc * ly)),
    c: f(f(pc * lc) - f(ps * ls)),
    s: f(f(ps * lc) + f(pc * ls)),
    z: f(z + lz),
  };
}

/** The child walk's composition of a body-less child (wasm/childCompose.c; tests/reference/childWalk.mjs), into its float32 Transform. */
function walkCompose(c) {
  const p = Transform.parent[c];
  const pose = composeInFloats(Transform.x[p], Transform.y[p], Transform.rotC[p], Transform.rotS[p], Transform.z[p], localOf(c));
  Transform.x[c] = pose.x;
  Transform.y[c] = pose.y;
  Transform.rotC[c] = pose.c;
  Transform.rotS[c] = pose.s;
  Transform.z[c] = pose.z;
}

/** The hull at (x, y) turned by angle, as logic's tick writes it. */
function moveHull(x, y, angle) {
  Transform.x[HULL] = x;
  Transform.y[HULL] = y;
  Transform.rotC[HULL] = Math.cos(angle);
  Transform.rotS[HULL] = Math.sin(angle);
}

async function world({ turretFrameKnown = true, capture = false } = {}) {
  Layer.reset();
  Layer.initializeFromConfig({}, { decals: {}, castedShadows: {}, entities: {}, lighting: {} }, true);
  const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  const m = collectMemory(pre, N, N, { capture });
  const v = m.views;
  for (const i of [HULL, TURRET, BARREL]) {
    v.tActive[i] = 1;
    v.rotC[i] = 1;
    v.sActive[i] = 1;
    v.sVisible[i] = 1;
    v.halfW[i] = 72;
    v.halfH[i] = 72;
    v.sheet[i] = 1;
    // Not feet-anchored: the sort line takes the frame's size, as the APC's sprites do.
    v.anchorX[i] = 70 / 144;
    v.anchorY[i] = 84 / 144;
    v.scaleX[i] = 1;
    v.scaleY[i] = 1;
    v.faceC[i] = 1;
    v.lastTexture[i] = 0;
  }
  v.frameW.fill(144);
  v.frameH.fill(144);
  if (!turretFrameKnown) v.lastTexture[TURRET] = 0xFFFFFF;
  // The links: the turret on the hull, a barrel on the turret (a grandchild), as logic publishes them, in the memory's
  // columns (collectMemory), where the children kernel reads them.
  Transform.parent[TURRET] = HULL;
  Transform.localX[TURRET] = 10;
  Transform.localY[TURRET] = -3;
  Transform.localRotation[TURRET] = 0.25;
  Transform.localZ[TURRET] = 6;
  Transform.parent[BARREL] = TURRET;
  Transform.localX[BARREL] = 20;
  Transform.childList.set([TURRET, BARREL]);
  Transform.links[LINK_LIST_COUNT] = 2;
  Transform.links[LINK_LIST_SEQ] = 2;
  // The camera on the hull, the cull off; Y-sort on (the APC demo's renderer).
  pre.cameraData = {};
  pre._querySpriteRenderer = null;
  pre.canvasWidth = 1280;
  pre.canvasHeight = 720;
  pre._skipCullMode = 1;
  pre.skipCull = true;
  pre._frameCameraZoom = 2;
  pre._frameCameraX = -320;
  pre._frameCameraY = -180;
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

/** One frame of pre-render's: the children composed at its start, then logic's tick (between), then the collect. */
function frame(pre, m, tick) {
  pre._rowsIndexedTo = 0;
  pre._composeChildren();
  tick?.();
  const real = Query.queryActiveEntities;
  Query.queryActiveEntities = () => Uint32Array.of(HULL, TURRET, BARREL);
  try {
    pre._renderableCount = 0;
    pre.visibleEntitiesCount = 0;
    pre.collectVisibleEntities();
  } finally {
    Query.queryActiveEntities = real;
  }
  const v = m.views;
  const rows = {};
  for (let r = 0; r < pre._renderableCount; r++) {
    rows[v.oIndex[r]] = { x: v.oX[r], y: v.oPy[r], c: v.oRc[r], s: v.oRs[r], z: v.oZ[r], key: v.oY[r] };
  }
  return rows;
}

/** Child c's local pose as Transform holds it now: [localX, localY, localRotation, localZ]. */
function localOf(c) {
  return [Transform.localX[c], Transform.localY[c], Transform.localRotation[c], Transform.localZ[c]];
}

/** A child's row composed from its parent's row (float32 words, as the queue holds them), with `local` (localOf). */
function composedOn(parentRow, c, local = localOf(c)) {
  const { x, y, c: pc, s: ps, z } = parentRow;
  return composeInFloats(x, y, pc, ps, z, local);
}

function assertOn(rows, c, p, what, local) {
  const want = composedOn(rows[p], c, local);
  const got = rows[c];
  for (const k of ['x', 'y', 'c', 's', 'z']) assert.equal(got[k], want[k], `${what}: ${k}`);
}

/** The sort key the kernel gives a sprite at that row's pose (the same row moved there by the kernel itself). */
function keyAt(pre, c, row) {
  const pose = Float64Array.of(row.x, row.y, row.c, row.s);
  const out = new Float32Array(1);
  pre._storeEntitySortY(0, c, pose, out, 0);
  return out[0];
}

test('a body-less child is drawn on its parent\'s row when logic ticked between the compose and the collect', async () => {
  const { pre, m } = await world();
  moveHull(200, 300, 0.5);
  walkCompose(TURRET);
  walkCompose(BARREL);
  // Logic's next tick moves and turns the hull after pre-render's frame began; the turret is not composed from it yet
  // (that comes at the end of logic's frame).
  const rows = frame(pre, m, () => moveHull(208, 296, 0.6));
  assert.equal(rows[HULL].x, 208, 'the hull is drawn where the tick left it');
  assertOn(rows, TURRET, HULL, 'the turret on the drawn hull');
  assertOn(rows, BARREL, TURRET, 'the barrel on the drawn turret');
  assert.equal(rows[TURRET].key, keyAt(pre, TURRET, rows[TURRET]), 'its sort line from where it is drawn');
  const drawn = new Float64Array(5);
  pre._drawnPose(TURRET, drawn);
  assert.equal(Math.fround(drawn[0]), rows[TURRET].x, 'what is drawn with it (_drawnPose) agrees');
  const display = new Float64Array(4);
  pre._displayPose(BARREL, display);
  assert.equal(Math.fround(display[0]), rows[BARREL].x, '_displayPose gives the drawn pose to what comes later (an Adobe root)');
  assert.equal(pre._collectSame, false, 'a moved row: not the frame Pixi kept');
});

test('a child the collect hands to the JS (its frame unknown) is placed the same', async () => {
  const { pre, m } = await world({ turretFrameKnown: false });
  moveHull(200, 300, 0);
  walkCompose(TURRET);
  walkCompose(BARREL);
  const rows = frame(pre, m, () => moveHull(204, 300, 0));
  assertOn(rows, TURRET, HULL, 'the turret on the drawn hull');
  assertOn(rows, BARREL, TURRET, 'the barrel on the drawn turret');
});

test('at rest the placed rows equal what the kernel wrote, so a still frame stays the one Pixi keeps', async () => {
  const { pre, m } = await world();
  moveHull(200, 300, 0.5);
  walkCompose(TURRET);
  walkCompose(BARREL);
  // Two frames fill both words of each row the kernel compares against; the third finds nothing changed.
  frame(pre, m);
  frame(pre, m);
  const rows = frame(pre, m);
  assertOn(rows, TURRET, HULL, 'the turret on the hull');
  assert.equal(pre._collectSame, true, 'nothing moved: the keyed frame is kept');
});

test('a parent the collect leaves out (no sprite) still places its child from its display pose', async () => {
  const { pre, m } = await world();
  m.views.sVisible[HULL] = 0;
  moveHull(200, 300, 0.5);
  walkCompose(TURRET);
  walkCompose(BARREL);
  const rows = frame(pre, m, () => moveHull(212, 300, 0.5));
  assert.equal(rows[HULL], undefined, 'the hull draws nothing');
  const hull = { x: Math.fround(212), y: Math.fround(300), c: Transform.rotC[HULL], s: Transform.rotS[HULL], z: 0 };
  assertOn({ ...rows, [HULL]: hull }, TURRET, HULL, 'the turret on the hull\'s pose as the collect read it');
});

test('N-701: with a logic frame held, a body-less child is drawn at the pose logic composed in it, though its local pose moved on since', async () => {
  const { pre, m } = await world();
  moveHull(200, 300, 0.5);
  walkCompose(TURRET);
  walkCompose(BARREL);
  // Transform's columns are the held frame's copy (_latchCapture); logic has since animated the turret's local pose.
  const turret = [Transform.x[TURRET], Transform.y[TURRET], Transform.rotC[TURRET], Transform.rotS[TURRET]];
  const barrel = [Transform.x[BARREL], Transform.y[BARREL], Transform.rotC[BARREL], Transform.rotS[BARREL]];
  Transform.localX[TURRET] = 14;
  Transform.localRotation[TURRET] = 0.9;
  pre._captureBound = true;
  let rows;
  try {
    rows = frame(pre, m);
  } finally {
    pre._captureBound = false;
  }
  assert.equal(pre._childMarkedCount, 0, 'none composed again here');
  assert.deepEqual([rows[TURRET].x, rows[TURRET].y, rows[TURRET].c, rows[TURRET].s], turret, 'the turret as logic composed it');
  assert.deepEqual([rows[BARREL].x, rows[BARREL].y, rows[BARREL].c, rows[BARREL].s], barrel, 'and its barrel');
});

test('N-701: with a logic frame held, a child under a body still follows its parent\'s drawn pose, and its own child too', async () => {
  const { pre, m } = await world();
  moveHull(200, 300, 0.5);
  walkCompose(TURRET);
  walkCompose(BARREL);
  // RigidBody.active in the memory (the kernel's).
  const rb = m.views.rb;
  rb[HULL] = 1;
  pre._rbActive = rb;
  pre._captureBound = true;
  let rows;
  try {
    rows = frame(pre, m, () => moveHull(208, 296, 0.6));
  } finally {
    pre._captureBound = false;
    pre._rbActive = null;
  }
  assert.equal(pre._childMarkedCount, 2, 'the turret on the body, the barrel on the turret');
  assertOn(rows, TURRET, HULL, 'the turret on the drawn hull');
  assertOn(rows, BARREL, TURRET, 'the barrel on the drawn turret');
});

// N-714: logic animates the turret's local pose every tick (parentFollowScene ?local=animated&body=1). With a body, the
// hull is drawn at physics' latched pose, so pre-render composes the turret itself; with the live local pose, which
// logic had moved on since the frame pre-render draws, the turret stood one or two ticks ahead of its hull (2.4 px). The
// frame carries the local pose of each child under a body (logicCapture.js), logic's capture and pre-render's latch as
// shipped, on one memory.
test('N-714: with a logic frame held, a child under a body is drawn on its parent\'s drawn pose with that frame\'s local pose, and its own child too', async () => {
  const { pre, m } = await world({ capture: true });
  const v = m.views;
  // The hull has a body: drawn at physics' latched pose, not at the pose logic's frame holds for it.
  v.rb[HULL] = 1;
  useBodies(pre, m, { prev: false });
  v.px[HULL] = 230;
  v.py[HULL] = 290;
  v.pc[HULL] = Math.cos(0.7);
  v.ps[HULL] = Math.sin(0.7);
  const capture = m.capture;
  const sources = captureSources(capture, Transform);
  assert.ok(sources, 'Transform\'s columns in the capture\'s memory');
  bindCaptureChildren(capture, Transform, v.rb);
  // Logic's frame 1: the hull, the local poses of that tick (through Transform's setters, which tell the capture), the
  // trees composed, the frame captured.
  const turret = new Transform(TURRET);
  const barrel = new Transform(BARREL);
  moveHull(200, 300, 0.5);
  turret.localRotation = 0.25;
  barrel.localX = 20;
  walkCompose(TURRET);
  walkCompose(BARREL);
  assert.equal(writeCapture(capture, sources, 0, Float64Array.of(0), null, null, 0, null, 0, 0, 0), true);
  const turretThen = localOf(TURRET);
  const barrelThen = localOf(BARREL);
  // Logic's next tick turns and moves both local poses (and composes them), a frame pre-render does not draw.
  turret.localX = 14;
  turret.localY = 2;
  turret.localRotation = 0.9;
  turret.localZ = 3;
  barrel.localX = 26;
  barrel.localRotation = -0.4;
  moveHull(204, 300, 0.5);
  walkCompose(TURRET);
  walkCompose(BARREL);
  pre._capture = capture;
  pre._latchCapture();
  let rows;
  try {
    assert.equal(pre._heldFrame, 1, 'logic\'s frame 1 held');
    rows = frame(pre, m);
  } finally {
    pre._releaseCapture();
    pre._capture = null;
    useBodies(pre, m, { prev: false });
    pre._rbActive = null;
    pre._poseX = null;
  }
  assert.equal(rows[HULL].x, Math.fround(230), 'the hull at its body\'s pose');
  assertOn(rows, TURRET, HULL, 'the turret on the drawn hull, with frame 1\'s local pose', turretThen);
  assertOn(rows, BARREL, TURRET, 'the barrel on the drawn turret, with frame 1\'s local pose', barrelThen);
  const display = new Float64Array(4);
  pre._displayPose(TURRET, display);
  assert.equal(Math.fround(display[0]), rows[TURRET].x, 'what is drawn with it later (_displayPose) agrees');
});

// E-687, E-688: a row a child is placed in (_placeChildren) notes its z and turn in _poseSeen as the collect notes the poses
// it writes: pre-render tells Pixi that no row has a z (or a turn) only when none was written.
test('the rows children are placed in note their z and turn for the keyed header\'s pose word', async () => {
  const { pre, m } = await world();
  Transform.localRotation[TURRET] = 0;
  Transform.localZ[TURRET] = 0;
  moveHull(200, 300, 0);
  walkCompose(TURRET);
  walkCompose(BARREL);
  const seen = (tick) => {
    pre._poseSeen = 0;
    const rows = frame(pre, m, tick);
    return { rows, seen: pre._poseSeen };
  };
  assert.equal(seen(() => moveHull(204, 300, 0)).seen, 0, 'upright on the floor');
  // Logic moved the turret's local pose since it composed it: the collect writes the pose composed then (flat, upright),
  // the placement the drawn one.
  Transform.localZ[TURRET] = 6;
  let got = seen(() => moveHull(208, 300, 0));
  assert.equal(got.rows[TURRET].z, 6, 'the turret placed in the air');
  assert.equal(got.seen, 2, 'a z noted');
  Transform.localZ[TURRET] = 0;
  Transform.localRotation[TURRET] = 0.25;
  got = seen(() => moveHull(212, 300, 0));
  assert.notEqual(got.rows[TURRET].s, 0, 'the turret placed turned');
  assert.equal(got.seen, 4, 'a turn noted');
  // N-722: the words as the float32 rows hold them (the placement reads its bits back): a z that rounds to +0 is none, one
  // that rounds to a denormal is one, and one that rounds to -0 is what the row holds (the placement leaves a row whose
  // pose compares equal, +0 to -0); a turn too small for rotC (1 in float32) still turns rotS.
  const zWord = (z) => new Uint32Array(Float32Array.of(z).buffer)[0];
  Transform.localRotation[TURRET] = 0;
  let x = 216;
  for (const [localZ, want] of [[1e-46, 0], [1e-40, 2], [-1e-46, null], [-0, 0]]) {
    Transform.localZ[TURRET] = localZ;
    got = seen(() => moveHull(x += 4, 300, 0));
    const name = `localZ ${Object.is(localZ, -0) ? '-0' : localZ}`;
    assert.equal(got.seen, zWord(got.rows[TURRET].z) !== 0 ? 2 : 0, `${name}: the row's z word`);
    if (want !== null) assert.equal(got.seen, want, name);
  }
  Transform.localZ[TURRET] = 0;
  Transform.localRotation[TURRET] = 1e-8;
  got = seen(() => moveHull(x += 4, 300, 0));
  assert.equal(got.rows[TURRET].c, 1, 'rotC rounds to 1');
  assert.equal(got.seen, 4, 'a turn in rotS alone noted');
});
