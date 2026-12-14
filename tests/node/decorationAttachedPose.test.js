// DX-GPUDECO: an attached decoration placed from the GPU's copy (src/render/decorationGpuSway.js decoAttachedPose, the JS
// form of the shaders' weedDecoPose) where the CPU placed it until now: the particle worker's facing
// (resolveAttachedDecorations: the parent's turn times the base facing, then the sway) and pre-render's place
// (_decorationWorldXY: the parent's pose plus the local, turned or not, plus the offset), both ported below as they were
// at ab5851fb. The columns go through the real copy (DecorationCopy.writeRow and writeParent); the parent's scale is 1
// there, as the CPU had none. Then what the CPU never did: the parent's scale and flip (contract C1), against a scene
// graph where C1 says it is exact (a flip, a uniform scale, a decoration not turned against its parent), and C1's own
// rule where it is not (a turned decoration under a non-uniform scale: along its own axes, never sheared). The depth
// foot and the face follow the parent too.
import test from 'node:test';
import assert from 'node:assert/strict';

import { DecorationComponent } from '../../src/components/decorationComponent.js';
import { Decoration } from '../../src/core/decoration.js';
import { DecorationCopy } from '../../src/render/decorationCopy.js';
import { DECO_SWAY_REBASE_MS, decoAttachedPose, decoFaceMirrorX, decoSwayClocks, decoSwayRate } from '../../src/render/decorationGpuSway.js';
import { writeDecorationStatics } from '../../src/render/decorationStatics.js';
import { DEPTH_FOOT_BIAS, DEPTH_FOOT_UNITS } from '../../src/render/depthFootTerms.js';
import { decodeFaceNormal, encodeFaceNormal } from '../../src/render/faceMap.js';
import { GPU_KEYED_ROW_WORDS } from '../../src/render/gpuPackClient.js';
import { SWAY_IMPULSE, SWAY_LOOP, SWAY_LOOP_SKEW, SWAY_OFF, SWAY_SKEW_C } from '../../src/util/decorationSway.js';
import { buildPoolScene } from '../helpers/poolScene.mjs';

const D = DecorationComponent;
const fr = Math.fround;

/**
 * The tolerance against the CPU: the place within 2 float steps at |x| below 32 768 px (1/256 px: the GPU rounds the
 * parent's place, the turned local and the offset to float32 one sum at a time, the CPU added them in double and rounded
 * once); the facing within 2e-4, the E-203 sway's own (decorationGpuSway.test.js: the angle from float clocks).
 */
const TOL_PX = 1 / 256;
const TOL_FACING = 2e-4;
/** The parent's scale and flip against a scene graph: float steps at a few thousand px. */
const TOL_CORNER = 2e-3;

function rng(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The particle worker's facing for attached decoration i under a parent turned (pc, ps), at sim time `now` (ms), as
 * resolveAttachedDecorations worked it out (at ab5851fb), stored as float32 (DecorationComponent.rotC and rotS). Its loop
 * angle is now · 0.002 · frequency; here at decoSwayRate(frequency), the float the row holds (as decorationGpuSway.test.js
 * takes it: 1e-7 off, which the clock bases keep from growing). Its impulse phase, which it advanced frame by frame from
 * the start, is here in closed form: (now − start) · rate.
 * @returns {[number, number, number]} c, s and the sway angle
 */
function cpuFacing(i, pc, ps, now) {
  const bc = D.baseRotC[i];
  const bs = D.baseRotS[i];
  let wc = bc;
  let ws = bs;
  if (D.inheritParentRotation[i]) {
    wc = pc * bc - ps * bs;
    ws = ps * bc + pc * bs;
  }
  const mode = D.sway[i];
  const rate = decoSwayRate(D.swayFrequency[i]);
  let delta = 0;
  if (mode === SWAY_LOOP || mode === SWAY_LOOP_SKEW) delta = Math.sin(now * rate + i * 0.1) * D.swayAmplitude[i];
  else if (mode === SWAY_IMPULSE) {
    const p = (now - D.swayStart[i]) * rate;
    delta = p >= 0 && p < Math.PI ? Math.sin(p) * D.swayAmplitude[i] : 0;
  }
  if (mode === SWAY_LOOP_SKEW) return [fr(SWAY_SKEW_C), fr(delta), delta];
  if (delta === 0) return [fr(wc), fr(ws), 0];
  const ad = delta < 0 ? -delta : delta;
  const dc = ad < 0.08 ? 1 : Math.cos(delta);
  const ds = ad < 0.08 ? delta : Math.sin(delta);
  return [fr(wc * dc - ws * ds), fr(ws * dc + wc * ds), delta];
}

/** Pre-render's place for attached decoration i on a parent at (px, py) turned (pc, ps) (_decorationWorldXY), as float32. */
function cpuPlace(i, px, py, pc, ps) {
  const lx = D.localX[i];
  const ly = D.localY[i];
  const ox = D.offsetX[i];
  const oy = D.offsetY[i];
  let x = px;
  let y = py;
  if (D.inheritParentRotation[i]) {
    x += pc * lx - ps * ly + ox;
    y += ps * lx + pc * ly + oy;
  } else {
    x += lx + ox;
    y += ly + oy;
  }
  return [fr(x), fr(y)];
}

/** A pool and its copy at clock base `base`: `slots` slots, 16 entities. */
function attachedScene(slots, base) {
  buildPoolScene({ decorations: slots, entities: 16, maxAttached: slots });
  const copy = new DecorationCopy(slots, 16);
  copy.takeMarks(base);
  return copy;
}

test('an attached decoration\'s place and facing from the copy are the CPU\'s, every sway mode, turned or not', () => {
  const r = rng(0x6dec0);
  const base = 3.6e6 + 0.25;
  const copy = attachedScene(64, base);
  const clocks = new Float32Array(2);
  const out = new Float64Array(8);
  let worstPx = 0;
  let worstFacing = 0;
  let nearSmallAngle = 0;
  const seen = new Set();
  for (let k = 0; k < 6000; k++) {
    const kind = k % 5; // off, loop, impulse, loop shear, sheared
    const inherit = kind === 4 ? false : (k & 8) !== 0;
    const config = {
      parent: (k * 7) & 15,
      localX: r() * 800 - 400,
      localY: r() * 800 - 400,
      offsetX: r() * 120 - 60,
      offsetY: r() * 120 - 60,
      rotation: r() * 2 * Math.PI - Math.PI,
      inheritParentRotation: inherit,
      sway: kind === 1,
      swaySkew: kind === 3,
      swayAmplitude: 0.01 + r() * 0.3,
      swayFrequency: 0.5 + r() * 3,
      ...(kind === 4 ? { skewX: r() * 1.6 - 0.8, skewY: r() * 1.6 - 0.8 } : null),
    };
    const i = Decoration.spawn(config);
    const now = base + r() * (DECO_SWAY_REBASE_MS - 1);
    if (kind === 2) {
      // Before it starts nothing; then the half sine; past its end nothing.
      D.sway[i] = SWAY_IMPULSE;
      D.swayStart[i] = Math.floor(now - r() * 3500);
    }
    copy.writeRow(i);
    const px = fr(r() * 40000 - 20000);
    const py = fr(r() * 40000 - 20000);
    const a = r() * 2 * Math.PI;
    const pc = fr(Math.cos(a));
    const ps = fr(Math.sin(a));
    const lift = fr(r() * 50);
    const foot = fr(py + r() * 30);
    copy.writeParent(config.parent, px, py, pc, ps, lift, foot, 1, 1);
    decoSwayClocks(now, copy.bases[0], copy.bases[1], clocks);
    decoAttachedPose(copy.u, copy.f, i, clocks, out);

    const [wx, wy] = cpuPlace(i, px, py, pc, ps);
    const [wc, ws, delta] = cpuFacing(i, pc, ps, now);
    const errPx = Math.max(Math.abs(out[0] - wx), Math.abs(out[1] - wy));
    worstPx = Math.max(worstPx, errPx);
    assert.ok(errPx <= TOL_PX, `kind ${kind} inherit ${inherit}: place ${out[0]}, ${out[1]} against ${wx}, ${wy}`);
    // Where the sway crosses SMALL_ANGLE (0.08) the two forms may take its two sides (a step of 1 − cos 0.08 in c).
    const ad = Math.abs(delta);
    if (kind !== 3 && Math.abs(ad - 0.08) < 1e-3) nearSmallAngle++;
    else {
      const errFacing = Math.max(Math.abs(out[2] - wc), Math.abs(out[3] - ws));
      worstFacing = Math.max(worstFacing, errFacing);
      assert.ok(errFacing <= TOL_FACING, `kind ${kind} inherit ${inherit} at ${now}: facing ${out[2]}, ${out[3]} against ${wc}, ${ws}`);
    }
    assert.equal(out[4], lift, 'the parent\'s lift');
    assert.equal(out[5], foot, 'the parent\'s foot');
    assert.deepEqual([out[6], out[7]], [1, 1], 'the parent\'s scale');
    seen.add(`${kind}${inherit}${delta !== 0}`);
    Decoration.despawn(i);
  }
  assert.ok(nearSmallAngle < 60, `few cases at the small angle (${nearSmallAngle})`);
  assert.ok(worstPx > 0 && worstFacing > 0, 'the float forms are not the double ones');
  for (const want of ['0true' + false, '1true' + true, '1false' + true, '2true' + true, '2true' + false, '3true' + true, '4false' + false]) {
    assert.ok(seen.has(want), `a case ${want}`);
  }
});

test('a world decoration\'s pose is its row\'s: its place, its sway facing, lift 0, its foot its y, scale 1', () => {
  const copy = attachedScene(8, 1000);
  const i = Decoration.spawn({ x: 1234.5, y: -77.25, offsetX: 3, offsetY: 4, rotation: 0.5, sway: true, swayAmplitude: 0.2 });
  copy.writeRow(i);
  const out = new Float64Array(8);
  const clocks = decoSwayClocks(1500, copy.bases[0], copy.bases[1], new Float32Array(2));
  decoAttachedPose(copy.u, copy.f, i, clocks, out);
  const [c, s] = cpuFacing(i, 1, 0, 1500);
  assert.deepEqual([out[0], out[1], out[4], out[5], out[6], out[7]], [1237.5, -73.25, 0, -73.25, 1, 1]);
  assert.ok(Math.abs(out[2] - c) <= TOL_FACING && Math.abs(out[3] - s) <= TOL_FACING);
});

/**
 * Where a corner of decoration i's picture is drawn from pose `out` (decoAttachedPose): the corner (cx, cy) px from its
 * anchor, scaled by its own scale times its parent's (the shaders' aInstScale), turned by its drawn facing.
 */
function drawnCorner(out, ownSx, ownSy, cx, cy) {
  const x = cx * ownSx * out[6];
  const y = cy * ownSy * out[7];
  return [out[0] + out[2] * x - out[3] * y, out[1] + out[3] * x + out[2] * y];
}

/** A scene graph's corner: parent place P, turn (pc, ps), scale (sx, sy); local L, offset O; own facing (c, s), scale. */
function sceneGraphCorner(P, pc, ps, sx, sy, L, O, c, s, ownSx, ownSy, cx, cy) {
  const qx = cx * ownSx;
  const qy = cy * ownSy;
  const lx = (L[0] + c * qx - s * qy) * sx;
  const ly = (L[1] + s * qx + c * qy) * sy;
  return [P[0] + pc * lx - ps * ly + O[0], P[1] + ps * lx + pc * ly + O[1]];
}

const CORNERS = [[-20, -64], [20, -64], [20, 0], [-20, 0], [7, -31]];

function assertCornersMatch(got, want, label) {
  for (let k = 0; k < CORNERS.length; k++) {
    const err = Math.max(Math.abs(got[k][0] - want[k][0]), Math.abs(got[k][1] - want[k][1]));
    assert.ok(err <= TOL_CORNER, `${label}: corner ${CORNERS[k]} at ${got[k]}, wanted ${want[k]}`);
  }
}

test('a parent\'s flip and uniform scale reach its decorations as in a scene graph; a non-uniform one when unturned', () => {
  const r = rng(0xf11b);
  const copy = attachedScene(16, 5000);
  const clocks = decoSwayClocks(5600, copy.bases[0], copy.bases[1], new Float32Array(2));
  const out = new Float64Array(8);
  const own = new Float64Array(8);
  for (let k = 0; k < 400; k++) {
    const unturned = k % 4 === 3;
    const config = {
      parent: 2,
      localX: r() * 200 - 100,
      localY: r() * 200 - 100,
      offsetX: r() * 20 - 10,
      offsetY: r() * 20 - 10,
      rotation: unturned ? 0 : r() * 2 * Math.PI - Math.PI,
      sway: !unturned && (k & 1) === 1,
      swayAmplitude: 0.2,
      inheritParentRotation: true,
    };
    const i = Decoration.spawn(config);
    copy.writeRow(i);
    // Its own facing: the pose under an unturned, unscaled parent.
    copy.writeParent(2, 0, 0, 1, 0, 0, 0, 1, 1);
    decoAttachedPose(copy.u, copy.f, i, clocks, own);
    const P = [fr(r() * 4000 - 2000), fr(r() * 4000 - 2000)];
    const a = r() * 2 * Math.PI;
    const pc = fr(Math.cos(a));
    const ps = fr(Math.sin(a));
    const m = 0.3 + r() * 2;
    const scales = unturned
      ? [[m, 0.4 + r()], [-m, 0.4 + r()], [m, -(0.4 + r())], [-m, -(0.4 + r())]]
      : [[m, m], [-m, m], [m, -m], [-m, -m], [-1, 1], [1, -1]];
    const ownSx = 0.5 + r();
    const ownSy = 0.5 + r();
    for (const [sx, sy] of scales) {
      copy.writeParent(2, P[0], P[1], pc, ps, 0, 0, sx, sy);
      decoAttachedPose(copy.u, copy.f, i, clocks, out);
      const got = CORNERS.map(([cx, cy]) => drawnCorner(out, ownSx, ownSy, cx, cy));
      const want = CORNERS.map(([cx, cy]) => sceneGraphCorner(P, pc, ps, sx, sy, [D.localX[i], D.localY[i]],
        [D.offsetX[i], D.offsetY[i]], own[2], own[3], ownSx, ownSy, cx, cy));
      assertCornersMatch(got, want, `scale ${sx}, ${sy}`);
    }
    Decoration.despawn(i);
  }
});

test('a flipped parent keeps its decoration at the mirrored place, with the mirrored picture', () => {
  const copy = attachedScene(4, 0);
  const clocks = decoSwayClocks(0, copy.bases[0], copy.bases[1], new Float32Array(2));
  const i = Decoration.spawn({ parent: 1, localX: 30, localY: -10, rotation: 0.4 });
  copy.writeRow(i);
  const out = new Float64Array(8);
  copy.writeParent(1, 500, 400, 1, 0, 0, 0, 1, 1);
  decoAttachedPose(copy.u, copy.f, i, clocks, out);
  const plain = CORNERS.map(([cx, cy]) => drawnCorner(out, 1, 2, cx, cy));
  assert.deepEqual([out[0], out[1]], [530, 390]);
  copy.writeParent(1, 500, 400, 1, 0, 0, 0, -1, 1);
  decoAttachedPose(copy.u, copy.f, i, clocks, out);
  assert.deepEqual([out[0], out[1]], [470, 390], 'its place mirrored about the parent');
  const flipped = CORNERS.map(([cx, cy]) => drawnCorner(out, 1, 2, cx, cy));
  assertCornersMatch(flipped, plain.map(([x, y]) => [1000 - x, y]), 'the picture mirrored');
});

test('contract C1: a decoration turned against a non-uniformly scaled parent is scaled along its own axes, not sheared', () => {
  // Buenos Aires' tree branches (lane L5): the trunk is drawn at about 0.66 × 0.55 and its branches turn up to ±0.57 rad
  // against it. The loader divides the trunk's drawn scale (a flip its sign) out of each branch's local place and scale
  // (and, under a flip in x, takes the branch's turn the other way, as the flip turns the facing's sine). C1 then draws
  // each branch as it was drawn with the scale baked in: today's picture.
  const copy = attachedScene(4, 0);
  const clocks = decoSwayClocks(0, copy.bases[0], copy.bases[1], new Float32Array(2));
  const out = new Float64Array(8);
  const P = [812.5, 433.25];
  const pc = fr(Math.cos(0.37));
  const ps = fr(Math.sin(0.37));
  const L = [40, -120];
  const S = [1.2, 0.9];
  const turn = 0.57;
  const baked = Decoration.spawn({ parent: 0, localX: L[0], localY: L[1], offsetX: 3, offsetY: -4, rotation: turn });
  copy.writeRow(baked);
  copy.writeParent(0, P[0], P[1], pc, ps, 0, 0, 1, 1);
  decoAttachedPose(copy.u, copy.f, baked, clocks, out);
  const today = CORNERS.map(([cx, cy]) => drawnCorner(out, S[0], S[1], cx, cy));
  for (const [sx, sy] of [[0.66, 0.55], [-0.66, 0.55]]) {
    const i = Decoration.spawn({
      parent: 1, localX: L[0] / sx, localY: L[1] / sy, offsetX: 3, offsetY: -4, rotation: sx * sy < 0 ? -turn : turn,
    });
    copy.writeRow(i);
    copy.writeParent(1, P[0], P[1], pc, ps, 0, 0, sx, sy);
    decoAttachedPose(copy.u, copy.f, i, clocks, out);
    const c1 = CORNERS.map(([cx, cy]) => drawnCorner(out, S[0] / sx, S[1] / sy, cx, cy));
    assertCornersMatch(c1, today, `C1 under ${sx}, ${sy}`);
    if (sx > 0) {
      // A scene graph's order (the parent's scale after the decoration's own turn) would shear the branch.
      const sg = CORNERS.map(([cx, cy]) => sceneGraphCorner(P, pc, ps, sx, sy, [L[0] / sx, L[1] / sy], [3, -4],
        Math.cos(turn), Math.sin(turn), S[0] / sx, S[1] / sy, cx, cy));
      const apart = Math.max(...sg.map((p, k) => Math.abs(p[0] - today[k][0]) + Math.abs(p[1] - today[k][1])));
      assert.ok(apart > 1, `a scene graph's order moves a corner ${apart} px`);
    }
    Decoration.despawn(i);
  }
});

test('an attached decoration\'s depth foot stands on its parent\'s foot, where the CPU stood it', () => {
  const r = rng(0xf007);
  const copy = attachedScene(16, 0);
  const clocks = decoSwayClocks(0, copy.bases[0], copy.bases[1], new Float32Array(2));
  const out = new Float64Array(8);
  const u = new Uint32Array(GPU_KEYED_ROW_WORDS);
  const f = new Float32Array(u.buffer);
  const terms = { keyBase: 16, frameStart: [0], faces: false, feet: true, ySort: true, gbuf: false, entities: 16 };
  for (let k = 0; k < 500; k++) {
    const so = k % 10 === 0 ? 0 : r() * 200 - 100;
    const i = Decoration.spawn({ parent: 4, localX: r() * 300 - 150, localY: r() * 300 - 150, offsetY: r() * 40 - 20, sortOffsetY: so });
    copy.writeRow(i);
    const px = fr(r() * 8000);
    const py = fr(r() * 8000);
    const a = r() * 6.28;
    const line = fr(py + r() * 20);
    copy.writeParent(4, px, py, fr(Math.cos(a)), fr(Math.sin(a)), 0, line, 1, 1);
    decoAttachedPose(copy.u, copy.f, i, clocks, out);
    writeDecorationStatics(i, u, f, 0, terms);
    const code = Math.floor(f[10] * 65536 + 0.5);
    assert.notEqual(code, 0, 'an attached row always carries its foot, 0 px from its parent\'s too');
    // The shaders: the parent's foot plus the code (pixelDepth.js DEPTH_FOOT_GLSL as spriteIndexed.js edits it).
    const gpuFoot = out[5] + (code - DEPTH_FOOT_BIAS) / DEPTH_FOOT_UNITS;
    // Pre-render until now: the parent's line plus sortOffsetY, as a code from the drawn y.
    const drawnY = cpuPlace(i, px, py, fr(Math.cos(a)), fr(Math.sin(a)))[1];
    const dy = fr(fr(line + D.sortOffsetY[i]) - drawnY);
    const cpuFoot = drawnY + Math.floor(dy * DEPTH_FOOT_UNITS + 0.5) / DEPTH_FOOT_UNITS;
    assert.ok(Math.abs(gpuFoot - cpuFoot) <= 1 / DEPTH_FOOT_UNITS + TOL_PX, `foot ${gpuFoot} against ${cpuFoot}`);
    Decoration.despawn(i);
  }
});

test('a face mirrored in x swaps east and west; no face stays none', () => {
  const r = rng(0xfacE);
  const n = [0, 0, 0];
  const m = [0, 0, 0];
  assert.equal(decoFaceMirrorX(0), 0);
  for (let k = 0; k < 2000; k++) {
    const nx = r() * 2 - 1;
    const ny = r() * 2 - 1;
    const nz = r() * 2 - 1;
    const code = encodeFaceNormal(nx, ny, nz);
    if (code === 0) continue;
    const mirrored = decoFaceMirrorX(code);
    assert.ok(mirrored >= 4096 && mirrored < 1 << 24, 'a face code');
    assert.equal(decoFaceMirrorX(mirrored), code, 'twice is none');
    decodeFaceNormal(code, n);
    decodeFaceNormal(mirrored, m);
    assert.ok(Math.abs(m[0] + n[0]) < 2e-3 && Math.abs(m[1] - n[1]) < 2e-3 && Math.abs(m[2] - n[2]) < 2e-3,
      `${n} mirrored ${m}`);
  }
});
