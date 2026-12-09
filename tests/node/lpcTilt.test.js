// N-515: a `.lpc` frame's `tilt` (how far its pose has gone over away from the camera, in degrees, 90 lying flat; the
// generator's field since 2026-12-07, in place of `groundY`), from the file to the words the shadow programs read:
// animationClips.js lpcPieceAsset's frameTiltCos, the registry's copy for the workers, and each step's ground code in the
// clip table's count word (pieceClipTable.js), picked by the same clock as the step's layers; N-489's turned poses (the
// side falls, which have no tilt) beside them. A small document built here, so most tests do not depend on a fixture's
// data; one reads the fixture (the generator's tilt export) to prove the frames without a tilt pack as before. N-489,
// N-515: the sun's landings of a grounded layer in a JS twin of spriteIndexed.js PIECE_GROUND_GLSL and PIECE_SUN_GLSL,
// whose expressions tests/node/spriteIndexed.test.js finds in the programs.
import test from 'node:test';
import assert from 'node:assert/strict';

import { lpcPieceAsset, pieceClipFrame } from '../../src/core/animationClips.js';
import { AdobeAnimRegistry } from '../../src/core/adobeAnimRegistry.js';
import { packAnimClips } from '../../src/render/animClipTable.js';
import {
  PIECE_CLIP_TEXELS, PIECE_GROUND_NONE, PIECE_GROUND_SHIFT, PIECE_GROUND_ZERO, PIECE_POSITION_SCALE, PIECE_STEP_LAYERS,
  PIECE_STEP_TURNED_POSE, PIECE_TILT_STEPS, pieceStepGroundCodes, pieceStepTurnedPoses,
} from '../../src/render/pieceClipTable.js';
import { resetWarnOnce } from '../../src/util/dxWarn.js';
import { lpcFixtureDoc } from '../helpers/lpcFixture.mjs';

/**
 * A character of one piece: standing, kneeling (45 degrees) and lying (90) frames; frames of two layers at the clip's
 * ground, the whole pose turned (`tip`: a side fall), turned by whole turns (`round`), partly turned (`spin`: a baton);
 * frames lying with their layers turned (`flatTurned`, hurt_5 half a turn about the feet; `limbs`,
 * blast_land_down_1's legs swung); a tilt so small its cosine rounds to 1 (`slight`).
 * `groundY` (the old field) on some frames when asked; `tilt` left out when asked.
 */
function doc({ tilt = true, groundY = false } = {}) {
  const t = (deg) => (tilt ? { tilt: deg } : {});
  const g = (row) => (groundY ? { groundY: row } : {});
  return {
    format: 'lpc-extended',
    version: 3,
    pieces: { body: { rect: [0, 0, 16, 32], at: [24, 30], pivot: [8, 16] } },
    frames: {
      stand: { layers: [{ p: 'body' }], ...g(62) },
      kneel: { layers: [{ p: 'body' }], ...t(45), ...g(46.03) },
      lie: { layers: [{ p: 'body' }], ...t(90), ...g(30) },
      tip: { layers: [{ p: 'body', r: 55 }, { p: 'body', r: 55, sx: -1, x: 4, y: 3 }], ...g(62) },
      round: { layers: [{ p: 'body', r: 360 }, { p: 'body', r: 360, x: 4 }] },
      spin: { layers: [{ p: 'body' }, { p: 'body', r: 120, x: 4 }] },
      flatTurned: { layers: [{ p: 'body', r: 180, y: -35 }, { p: 'body', r: 180, x: 4, y: -35 }], ...t(90) },
      limbs: { layers: [{ p: 'body', r: -16 }, { p: 'body', r: 16, x: 4 }], ...t(90) },
      slight: { layers: [{ p: 'body' }], ...t(0.1) },
    },
    actions: {
      die: {
        loop: false,
        ground: { down: [32, 62], left: [34, 60] },
        directions: {
          down: [{ f: 'stand', t: 100 }, { f: 'kneel', t: 100 }, { f: 'lie', t: 200 }],
          left: [{ f: 'lie', t: 100 }],
        },
      },
      topple: {
        loop: false,
        directions: {
          down: [{ f: 'tip', t: 100 }, { f: 'round', t: 100 }, { f: 'spin', t: 100 }, { f: 'flatTurned', t: 100 }, { f: 'limbs', t: 100 }],
        },
      },
      idle: { loop: true, directions: { down: [{ f: 'slight', t: 100 }] } },
    },
  };
}

/** A tilt's code (pieceClipTable.js stepTiltCode) from its cosine as the asset holds it (a float32). */
const tiltCode = (deg) => 1 + Math.round(Math.fround(Math.cos((deg * Math.PI) / 180)) * PIECE_TILT_STEPS);
/** A turned pose's code: its lowest pivot row's offset from the clip's ground in 1/16 px. */
const rowCode = (row, ground) => PIECE_GROUND_ZERO + Math.round((row - ground) * PIECE_POSITION_SCALE);

test('lpcPieceAsset reads each frame\'s tilt as its cosine, once (1 where a frame has none; groundY is not read)', () => {
  const a = lpcPieceAsset('one', doc());
  const cos = (name) => a.frameTiltCos[a.frameNames.indexOf(name)];
  assert.ok(a.frameTiltCos instanceof Float32Array);
  assert.equal(a.frameTiltCos.length, a.frameNames.length);
  assert.equal(cos('stand'), 1);
  assert.equal(cos('kneel'), Math.fround(Math.SQRT1_2));
  assert.equal(cos('lie'), 0, '90 degrees: exactly 0');
  assert.equal(cos('flatTurned'), 0);
  assert.ok(cos('slight') < 1);
  const old = lpcPieceAsset('old', doc({ tilt: false, groundY: true }));
  assert.ok(old.frameTiltCos.every((c) => c === 1), 'groundY alone: every frame upright');
});

test('a tilt is 0 to 90 degrees with no sign: anything else fails the load, naming the character and the frame', () => {
  const withTilt = (tilt) => {
    const d = doc();
    d.frames.kneel.tilt = tilt;
    return d;
  };
  for (const tilt of [-45, -0.5, 90.5, 180, NaN, Infinity, '45', null, true]) {
    assert.throws(() => lpcPieceAsset('bad', withTilt(tilt)), (e) => /bad frame "kneel" has tilt/.test(e.message)
      && /0 to 90 degrees, with no sign/.test(e.message), `tilt ${String(tilt)}`);
  }
  for (const tilt of [0, -0, 45, 90]) assert.doesNotThrow(() => lpcPieceAsset('good', withTilt(tilt)), `tilt ${tilt}`);
  const zero = lpcPieceAsset('zero', withTilt(0));
  assert.equal(zero.frameTiltCos[zero.frameNames.indexOf('kneel')], 1, 'tilt 0: upright');
});

test('a file whose frames carry groundY and no tilt loads with one warning naming tilt', (t) => {
  const said = [];
  t.mock.method(console, 'warn', (line) => said.push(line));
  resetWarnOnce();
  lpcPieceAsset('exportedBefore', doc({ tilt: false, groundY: true }));
  assert.equal(said.length, 1);
  assert.match(said[0], /^WeedJS: \.lpc character "exportedBefore" has frames with groundY/);
  assert.match(said[0], /frames carry tilt now/);
  lpcPieceAsset('exportedBefore', doc({ tilt: false, groundY: true }));
  assert.equal(said.length, 1, 'once');
  lpcPieceAsset('both', doc({ groundY: true }));
  lpcPieceAsset('plain', doc({ tilt: false }));
  lpcPieceAsset('current', doc());
  assert.equal(said.length, 1, 'a file with tilt, or with neither field: no warning');
  resetWarnOnce();
});

test('the workers\' copy of a .lpc asset carries frameTiltCos', () => {
  AdobeAnimRegistry.clearForSceneUnload();
  const a = lpcPieceAsset('one', doc());
  AdobeAnimRegistry.register('one', a);
  const copy = AdobeAnimRegistry.serialize().assets.one;
  assert.deepEqual([...copy.frameTiltCos], [...a.frameTiltCos]);
  AdobeAnimRegistry.clearForSceneUnload();
});

test('each step\'s ground code: a tilt\'s cosine; a turned pose\'s floor row and flag; none for a frame standing as drawn', () => {
  const a = lpcPieceAsset('one', doc());
  const codes = pieceStepGroundCodes(a);
  const flags = pieceStepTurnedPoses(a);
  const clip = (name) => a.clipNameToId[name];
  const of = (arr, name) => [...arr.subarray(a.clipFrameStart[clip(name)], a.clipFrameStart[clip(name)] + a.clipFrameCount[clip(name)])];
  // Standing: none; kneeling and lying: their tilt's code (1 lying flat), whatever the clip's ground.
  assert.deepEqual(of(codes, 'die/down'), [PIECE_GROUND_NONE, tiltCode(45), 1]);
  assert.equal(tiltCode(90), 1);
  assert.deepEqual(of(codes, 'die/left'), [1]);
  // N-489: without a tilt, the whole pose turned (every layer by the same turn, a mirrored one too) stands on its layers'
  // lowest pivot row (body pivots at rows 46 and 49: 49); turned by whole turns or partly turned, as drawn. N-515: a
  // tilted step lies by its tilt, its layers turned half a turn or each its own way: its tilt's code, never a turned pose.
  assert.deepEqual(of(codes, 'topple/down'), [rowCode(49, 62), PIECE_GROUND_NONE, PIECE_GROUND_NONE, 1, 1]);
  assert.deepEqual(of(flags, 'topple/down'), [1, 0, 0, 0, 0]);
  assert.deepEqual(of(flags, 'die/down'), [0, 0, 0]);
  // A cosine that rounds to 1, and a tilt that is no number: none.
  assert.deepEqual(of(codes, 'idle/down'), [PIECE_GROUND_NONE]);
  // A file without tilt: only its turned poses (the half-turned lying frame among them) have codes.
  const plain = lpcPieceAsset('one', doc({ tilt: false }));
  const plainCodes = pieceStepGroundCodes(plain);
  assert.deepEqual(of(plainCodes, 'die/down'), [PIECE_GROUND_NONE, PIECE_GROUND_NONE, PIECE_GROUND_NONE]);
  assert.deepEqual(of(plainCodes, 'topple/down').map((c) => c !== PIECE_GROUND_NONE), [true, false, false, true, false]);
  assert.deepEqual(of(pieceStepTurnedPoses(plain), 'topple/down'), [1, 0, 0, 1, 0]);
  // An Adobe asset (no frameTiltCos, no steps' frames): none everywhere.
  assert.ok(pieceStepGroundCodes({ clipFrameCount: Uint16Array.of(2), framePieceCount: Uint16Array.of(1, 1) }).every((c) => c === 0));
});

/** The step the table's clip row and LUT pick for global piece clip `g` after `units` (as the vertex shaders do). */
function tableStep(data, g, units) {
  const slots = new Uint16Array(data.buffer, data.byteOffset, data.length * 2);
  const row = (data[2] + g * PIECE_CLIP_TEXELS) * 4;
  const [lut, qWord, duration, loopStart, firstStep] = data.subarray(row, row + 5);
  const loop = (qWord & 0x10000) !== 0;
  let t = units;
  if (loop && t >= duration && duration > loopStart) t = loopStart + ((t - loopStart) % (duration - loopStart));
  else if (t > duration) t = duration;
  const frame = slots[lut + Math.floor(t / (qWord & 0xffff))];
  const word = data[(firstStep + frame) * 2 + 1];
  return { frame, count: word & PIECE_STEP_LAYERS, turned: (word & PIECE_STEP_TURNED_POSE) !== 0 ? 1 : 0, ground: word >>> PIECE_GROUND_SHIFT };
}

test('the clip table: the clock that picks a step\'s layers picks its ground code; without tilt only tilted steps change', () => {
  const a = lpcPieceAsset('one', doc());
  const { data } = packAnimClips([], [], null, [null, a]);
  const codes = pieceStepGroundCodes(a);
  const flags = pieceStepTurnedPoses(a);
  for (const [c, name] of a.clipNames.entries()) {
    const loop = name.startsWith('idle');
    for (let units = 0; units < 900; units += 25) {
      const got = tableStep(data, c, units);
      const frame = pieceClipFrame(a, c, units, loop);
      assert.equal(got.frame, frame, `${name} at ${units}`);
      assert.equal(got.count, a.framePieceCount[a.clipFrameStart[c] + frame], 'the layer count stays in the low half');
      assert.equal(got.ground, codes[a.clipFrameStart[c] + frame], `${name} at ${units}: its step's code`);
      assert.equal(got.turned, flags[a.clipFrameStart[c] + frame], `${name} at ${units}: its step's turned-pose flag`);
    }
  }
  // The lying frame, held after the one-shot ends.
  assert.equal(tableStep(data, a.clipNameToId['die/down'], 100000).ground, 1);
  // Without the field the words differ only in the tilted steps' count words.
  const plainAsset = lpcPieceAsset('one', doc({ tilt: false }));
  const plain = packAnimClips([], [], null, [null, plainAsset]).data;
  const plainCodes = pieceStepGroundCodes(plainAsset);
  assert.equal(plain.length, data.length);
  let differing = 0;
  for (let w = 0; w < data.length; w++) {
    if (data[w] === plain[w]) continue;
    differing++;
    assert.equal(data[w] & PIECE_STEP_LAYERS, plain[w] & PIECE_STEP_LAYERS, `word ${w}: the same count`);
  }
  const tilted = codes.filter((c, s) => c !== plainCodes[s]).length;
  assert.equal(differing, tilted);
  assert.equal(tilted, 5, 'kneel, lie twice, flatTurned, limbs');
});

/**
 * Every step of the fixture whose frame has no tilt: its count word without the layer count (turned-pose flag, ground
 * code) by clip and step, as "action/direction/step:word" lines, sorted; their FNV-1a 32, how many and how many have a
 * code.
 */
function untiltedStepWords(d, a) {
  const codes = pieceStepGroundCodes(a);
  const flags = pieceStepTurnedPoses(a);
  const lines = [];
  let grounded = 0;
  for (const [action, act] of Object.entries(d.actions)) {
    if (action === 'get_up') continue; // newer than the reference export
    for (const [dir, steps] of Object.entries(act.directions || {})) {
      const clip = a.clipNameToId[`${action}/${dir}`];
      steps.forEach((step, i) => {
        if (d.frames[step.f].tilt) return;
        const s = a.clipFrameStart[clip] + i;
        if (codes[s] !== PIECE_GROUND_NONE) grounded++;
        lines.push(`${action}/${dir}/${i}:${((flags[s] << 15) | (codes[s] << 16)) >>> 0}`);
      });
    }
  }
  lines.sort();
  let h = 0x811c9dc5;
  for (const ch of lines.join('\n')) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return { steps: lines.length, grounded, fnv: h };
}

test('N-515 parity: the fixture\'s frames without a tilt pack exactly as main packed the groundY export', async () => {
  // The reference: main at d65c8b48 (N-489 v3, groundY) over the generator's groundY export of the same character
  // (2026-12-06), whose frames without a tilt in this export have the same layers step for step and groundY 62, the
  // clip's ground: the same count words, the turned poses' rows and flags among them (the side falls and the falls
  // facing away, turned in the screen's plane: 126 steps). The layer counts are left out: the generator's export of
  // 2026-12-08 01:34 (rati.lpc at ce0c6228) gave main's words with them (FNV 0xebd025d4), and the next one
  // (characters.lpc 2723b47be6: one head piece per direction, the legs apart in every pose) draws most frames with
  // more layers, 5.35 -> 6.57 a step, the same flags and ground codes step for step. Those words do not depend on the
  // character: the fixture became demos/img/lpc's w01 (characters.lpc 3575840c90, 2026-12-08) and gives the same ones,
  // get_up left out (an action the reference did not have). Exported again at c599a8148b, every fall ends with the body
  // lying over the anchor: the falls forward's turned poses (fall_forward's steps 2 to 5, and die_shot_gut, die_shot_spin
  // and blast_land, which reuse them: 40 steps) have their floor row 2 px higher, the rest step for step as before
  // (0x1b8a50d4 then).
  const d = await lpcFixtureDoc();
  const a = lpcPieceAsset('w01', d);
  assert.deepEqual(untiltedStepWords(d, a), { steps: 2337, grounded: 126, fnv: 0x385cac49 });
  // ... and its tilted frames, LPC's hurt (45, 90; the falls facing the camera end on it) and the blast's landing facing
  // the camera (90): their tilt's code, no flag.
  const codes = pieceStepGroundCodes(a);
  const flags = pieceStepTurnedPoses(a);
  const seen = {};
  for (const [action, act] of Object.entries(d.actions)) {
    for (const [dir, steps] of Object.entries(act.directions || {})) {
      const clip = a.clipNameToId[`${action}/${dir}`];
      steps.forEach((step, i) => {
        const deg = d.frames[step.f].tilt;
        if (!deg) return;
        const s = a.clipFrameStart[clip] + i;
        assert.equal(codes[s], tiltCode(deg), `${action}/${dir}/${i} (${step.f}, ${deg} degrees)`);
        assert.equal(flags[s], 0, `${action}/${dir}/${i}: no turned pose`);
        seen[step.f] = deg;
      });
    }
  }
  assert.deepEqual(seen, {
    hurt_4: 45, hurt_5: 90, blast_land_down_1: 90, blast_land_down_2: 90, blast_land_down_3: 90,
  });
});

// N-489, N-515: PIECE_SUN_GLSL's grounded branch in JS (no root turn, height 1). A layer is a w x h rectangle (mirrored
// across its width with `mirror`, its matrix R(turn) diag(-1, 1) as a mirrored .lpc layer's) turned by `turn` about its
// anchor on its bottom edge (`ax` of its width from the left, the middle unless given) at `foot` (screen px from the
// root's ground point, y down), as an .lpc frame places its pieces; `seamY` is its seam's row from that point and `seamX`
// the seam's x (its own pivot's in a turned pose, PIECE_STEP_TURNED_POSE; 0 unless given); `tilt` (degrees) a tilted
// step's, whose seam is the ground point.
const SLAB_ROWS = 2;
/** The sun's terms (sunMapTerms) for a sun at 28 degrees in front of the character to the left (south-west), its shadows
 * up and to the right; heightScaleY 1. */
const SUN = { kx: -1.33, ky: 1.33, perpX: 0.707, perpY: 0.707, hs: 1, inv: 1 };
/** The same sun behind the character: its shadows straight down the screen, across them the screen's x, never mirrored. */
const SUN_BEHIND = { kx: 0, ky: -1.88, perpX: 1, perpY: 0, hs: 1, inv: 1 };
/** lpcDeathScene's sun (angle 135): behind the character and to the right (north-east), its shadows down and to the left. */
const SUN_135 = { kx: 1.33, ky: -1.33, perpX: 0.707, perpY: 0.707, hs: 1, inv: 1 };
const CORNERS = [[0, 0], [1, 0], [0, 1], [1, 1]];

/** Corner q's offset from the anchor (`ax` of its width from the left, the middle, and `ay` of its height from the top,
 * the bottom edge, unless given), unscaled and unturned. */
function layerLocal(L, q) {
  return [(q[0] - (L.ax ?? 0.5)) * L.w, (q[1] - (L.ay ?? 1)) * L.h];
}
/** The layer's matrix (M00, M01, M10, M11): R(turn) diag(-1 mirrored or 1, 1). */
function layerMatrix(L) {
  const c = Math.cos(L.turn);
  const s = Math.sin(L.turn);
  const m = L.mirror ? -1 : 1;
  return [c * m, -s, s * m, c];
}
/** Where corner q is drawn. */
function layerPoint(L, q) {
  const [lx, ly] = layerLocal(L, q);
  const [m00, m01, m10, m11] = layerMatrix(L);
  return [L.foot[0] + m00 * lx + m01 * ly, L.foot[1] + m10 * lx + m11 * ly];
}
/**
 * The layer's turn as weedPieceRead splits its matrix. A mirrored layer reads as turned half a turn (its y scale
 * negative), which the landing does not see: each of its terms is even in t.
 */
function layerTurn(L) {
  const [m00, , m10] = layerMatrix(L);
  const sx = Math.sqrt(m00 * m00 + m10 * m10);
  return [m00 / sx, m10 / sx];
}
/** weedPieceTiltK (1 without a tilt, as the code packs it) and weedPieceTip (a tilted step's: the root's turn, none). */
const tiltK = (L) => (L.tilt ? (tiltCode(L.tilt) - 1) / PIECE_TILT_STEPS : 1);
const layerTip = (L) => (L.tilt ? [1, 0] : layerTurn(L));

/** weedPieceGroundTop, weedPieceStandShare, weedPieceGroundPoint and weedPieceBaseShare. */
function groundTop(L) {
  return (L.seamY - Math.min(...CORNERS.map((q) => layerPoint(L, q)[1]))) * tiltK(L);
}
function standShare(L) {
  const x = Math.min(Math.max(groundTop(L) / SLAB_ROWS - 1, 0), 1);
  return x * x;
}
/** PIECE_TURNED_LEAST_SPAN: a standing untilted layer's least across extent, a share of its width. */
const LEAST_SPAN = 0.75;
/** The layer's x edge in u (weedPieceGroundPoint's du): corner (1, y) less corner (0, y), along its tip. */
function layerSpanU(L) {
  const [tx, ty] = layerTip(L);
  const a = layerPoint(L, [1, 0]);
  const b = layerPoint(L, [0, 0]);
  return tx * (a[0] - b[0]) + ty * (a[1] - b[1]);
}
/** `spread` false: the terms without the least span (what N-489 and N-515's parity compare). */
function groundPoint(L, q, stand, across, spread = true) {
  const p = layerPoint(L, q);
  const [tx, ty] = layerTip(L);
  const k = tiltK(L);
  const dx = p[0] - (L.seamX ?? 0);
  const dy = p[1] - L.seamY;
  const u = tx * dx + ty * dy;
  const v = ty * dx - tx * dy;
  const h = v * tx;
  const lean = ty * ty * ty * ty;
  const cw = lean * tx + (1 - lean) * Math.sign(tx);
  const wide = stand * u * cw;
  const slab = SLAB_ROWS * (1 - stand * Math.abs(tx));
  const facing = Math.min(Math.max(Math.sign(tx) * (across[0] * tx + across[1] * ty) * 5, -1), 1);
  const fw = 1 + (facing - 1) * lean ** 3;
  let w = wide * fw;
  if (spread) {
    const du = layerSpanU(L);
    const span = (across[0] * cw * (1 - stand) + across[1] * lean * ty + stand * cw * fw) * du;
    const least = L.tilt ? 0 : LEAST_SPAN * stand * (1 - lean ** 8) * Math.abs(du);
    w += (q[0] - 0.5) * (span < 0 ? -1 : 1) * Math.max(least - Math.abs(span), 0);
  }
  return [
    (L.seamX ?? 0) + lean * v * ty + u * cw - wide,
    L.seamY + Math.max(-h, 0) - (1 - k) * Math.max(h, 0) + lean * u * ty,
    Math.max(slab, k * h),
    w,
  ];
}
function baseShare(L) {
  const k = tiltK(L);
  const s = L.tilt ? 1 - k * k : layerTip(L)[1] ** 2;
  return 1 - s * s;
}

/** N-489's weedPieceGroundPoint before N-515 (no tilt): the reference the untilted landings must equal exactly. */
function groundPointN489(L, q, stand, across) {
  const p = layerPoint(L, q);
  const [tx, ty] = layerTurn(L);
  const dx = p[0] - (L.seamX ?? 0);
  const dy = p[1] - L.seamY;
  const u = tx * dx + ty * dy;
  const v = ty * dx - tx * dy;
  const lean = ty * ty * ty * ty;
  const cw = lean * tx + (1 - lean) * Math.sign(tx);
  const wide = stand * u * cw;
  const slab = SLAB_ROWS * (1 - stand * Math.abs(tx));
  const facing = Math.min(Math.max(Math.sign(tx) * (across[0] * tx + across[1] * ty) * 5, -1), 1);
  return [(L.seamX ?? 0) + lean * v * ty + u * cw - wide, L.seamY + Math.max(-v * tx, 0) + lean * u * ty, Math.max(slab, v * tx), wide * (1 + (facing - 1) * lean ** 3)];
}

/** A point's landing on the floor (floor px), the height it writes, and its floor point (gx, gy) and width share. */
function sunLanding(L, q, sun = SUN) {
  const stand = standShare(L);
  const [gx, gy, gz, wide] = groundPoint(L, q, stand, [sun.perpX, sun.perpY]);
  const z = gz / sun.hs;
  return { x: gx + wide * sun.perpX - z * sun.kx, y: gy * sun.inv + wide * sun.perpY - z * sun.ky, z, stand, gx, gy, wide };
}

/** A body 10 x 40 px falling over about its foot on the floor row, 32 px above the root's ground: turned by `a`. */
function falling(a, footX = 0) {
  // Turned, its one layer is a whole-turned pose: the seam under its pivot.
  return { w: 10, h: 40, turn: a, foot: [footX, -32], seamX: a !== 0 ? footX : 0, seamY: -32 };
}

/**
 * A side-view pose as the generator draws a fall: a body 12 x 44 px and a head 14 x 14 px on it, every layer anchored on
 * the point the pose turns about (the middle of the feet, 6 px left of the clip's ground point), turned whole by `a` and
 * lifted mid-fall (fall_forward_right_2: 55 degrees, 14 px up). It has no tilt, so pieceStepGroundCodes stands it on its
 * layers' lowest pivot row, and as a turned pose its layers tip about their pivot's x: the seam is the lifted feet.
 */
function pose(a, mirror = false) {
  const lift = (-14 * Math.abs(Math.sin(2 * a))) / Math.sin(rad(110));
  const foot = [-6, lift];
  return [
    { w: 12, h: 44, turn: a, mirror, foot, seamX: foot[0], seamY: lift },
    { w: 14, h: 14, ay: 58 / 14, turn: a, mirror, foot, seamX: foot[0], seamY: lift },
  ];
}

/**
 * A body 12 x 47 px standing on the clip's ground point, gone over away from the camera by `tilt` degrees, its drawing
 * `1 - 0.25 sin²(tilt)` of its height (a pose drawn shorter as it goes over), its seam the ground point. `turn`: its
 * layer turned as drawn (blast_land_down_1's legs, hurt_5 half a turn).
 */
function goneOver(tilt, turn = 0) {
  const s = Math.sin(rad(tilt));
  return { w: 12, h: 47 * (1 - 0.25 * s * s), turn, foot: [0, 0], seamX: 0, seamY: 0, tilt };
}

const rad = (deg) => (deg * Math.PI) / 180;

test('N-515: without a tilt every landing term is N-489\'s exactly (a product by 1, a difference less 0)', () => {
  // The least span (the owner's 2026-12-08 look) is a term of its own, added after these: compared without it.
  let compared = 0;
  for (let deg = -180; deg <= 180; deg += 0.37) {
    for (const L of [falling(rad(deg)), falling(rad(deg), 3), ...pose(rad(deg)), ...pose(rad(deg), true)]) {
      for (const sun of [SUN, SUN_BEHIND, SUN_135]) {
        const stand = standShare(L);
        for (const q of [...CORNERS, [0.5, 0], [0.3, 0.7]]) {
          assert.deepEqual(groundPoint(L, q, stand, [sun.perpX, sun.perpY], false), groundPointN489(L, q, stand, [sun.perpX, sun.perpY]));
          compared++;
        }
      }
      const s = layerTurn(L)[1] * layerTurn(L)[1];
      assert.equal(baseShare(L), 1 - s * s, 'N-487\'s base share');
    }
  }
  assert.ok(compared > 50000);
});

test('N-515: a tilted layer is its drawing gone over about the ground row: up cos(tilt) high, straight under itself', () => {
  // On all fours (hurt_4, 45 degrees): each corner drawn h above the row stands h cos 45 high, on the floor point drawn
  // h cos 45 below it (straight under: its x as drawn, but for the width's share the card turns across the light).
  const kneel = goneOver(45);
  const k = tiltK(kneel);
  assert.ok(Math.abs(k - Math.SQRT1_2) < 1e-4);
  assert.equal(standShare(kneel), 1, 'its top still well above two slabs: it stands');
  for (const q of [...CORNERS, [0.5, 0.25]]) {
    const p = layerPoint(kneel, q);
    const h = -p[1];
    const at = sunLanding(kneel, q);
    assert.ok(Math.abs(at.z - Math.max(0, k * h)) < 1e-9, 'its height: h cos(tilt)');
    assert.ok(Math.abs(at.gy - (p[1] + k * h)) < 1e-9, 'its floor point: straight under where it is drawn');
    assert.ok(Math.abs(at.gx + at.wide - p[0]) < 1e-9, 'its x as drawn, its width across the light');
  }
  // Lying flat (hurt_5, 90 degrees), its layers as drawn or turned (blast_land_down_1's legs at 16 degrees,
  // hurt_5 half a turn): every corner lies on the floor where it is drawn, and casts the slab's
  // height along the ray: a short shadow hugging it, not none.
  for (const L of [goneOver(90), goneOver(90, rad(16)), goneOver(90, rad(-16)), goneOver(90, Math.PI)]) {
    assert.equal(standShare(L), 0);
    assert.equal(baseShare(L), 0, 'no base: its footprint stays under it');
    for (const q of CORNERS) {
      const p = layerPoint(L, q);
      const at = sunLanding(L, q);
      assert.ok(Math.abs(at.gx - p[0]) < 1e-9 && Math.abs(at.gy - p[1]) < 1e-9, 'on the floor where it is drawn');
      assert.equal(at.z, SLAB_ROWS, 'the slab\'s top');
      assert.ok(Math.abs(at.x - (p[0] - SLAB_ROWS * SUN.kx)) < 1e-9 && Math.abs(at.y - (p[1] - SLAB_ROWS * SUN.ky)) < 1e-9);
    }
  }
  // Below the row a tilted corner lies where it is drawn.
  const low = { ...goneOver(45), foot: [0, 10] };
  const atLow = sunLanding(low, [0, 1]);
  assert.ok(Math.abs(atLow.gy - 10) < 1e-9);
  // The base's share: all of it standing, none lying, 1 - sin^4 between.
  assert.ok(Math.abs(baseShare(goneOver(45)) - 0.75) < 1e-4);
});

test('N-515: going over from standing to flat, no corner jumps, the reach shortens to the slab, and tilt 0 is the card', (t) => {
  // From a tilt of 0.01 degrees to flat in 0.01 degree steps: no corner's landing moves by more than half a px a step.
  let prev = null;
  let worst = 0;
  let worstAt = '';
  let blends = 0;
  for (let i = 1; i <= 9000; i++) {
    const deg = i / 100;
    const L = { ...goneOver(0), tilt: deg };
    const now = CORNERS.map((q) => sunLanding(L, q));
    if (now[0].stand > 0 && now[0].stand < 1) blends++;
    if (prev) {
      for (let c = 0; c < now.length; c++) {
        const step = Math.sqrt((now[c].x - prev[c].x) ** 2 + (now[c].y - prev[c].y) ** 2);
        if (step > worst) {
          worst = step;
          worstAt = `${deg.toFixed(2)} degrees, corner ${c}`;
        }
        assert.ok(step < 0.5, `${deg.toFixed(2)} degrees, corner ${c}: its landing moved ${step.toFixed(2)} px`);
      }
    }
    prev = now;
  }
  t.diagnostic(`the sweep's worst step: ${worst.toFixed(3)} px (${worstAt})`);
  assert.ok(blends > 100, 'it passes from standing to lying');
  // Barely tilted, it casts the standing card a frame without a tilt casts (PIECE_SUN_GLSL's piece branch: its x across
  // the sun from the anchor's, its height above the ground): no jump from the frame before the fall.
  const barely = { ...goneOver(0), tilt: 0.01 };
  for (const q of CORNERS) {
    const p = layerPoint(barely, q);
    const h = Math.max(-p[1], 0);
    const at = sunLanding(barely, q);
    assert.ok(Math.abs(at.x - (p[0] * SUN.perpX - h * SUN.kx)) < 0.01 && Math.abs(at.y - (p[0] * SUN.perpY - h * SUN.ky)) < 0.01);
  }
  // A pose going over by 25, 55, 80 and 90 degrees (drawn shorter as it goes): its reach along the ray (its highest
  // point) comes down, to the slab lying.
  let last = Infinity;
  for (const deg of [25, 55, 80, 90]) {
    const z = Math.max(...CORNERS.map((q) => sunLanding(goneOver(deg), q).z));
    assert.ok(z < last, `${deg} degrees: its reach (${z.toFixed(2)}) shorter than before (${last.toFixed(2)})`);
    last = z;
  }
  assert.equal(last, SLAB_ROWS);
});

test('N-489: a grounded layer is a tipping card: lying, its footprint where drawn; upright, the card about the seam; no jump', (t) => {
  // Lying flat (turned 90 degrees, its half width, 5 px, above the row: more than the slab, but no width share is left
  // lying, cos 90 being 0): every corner on the floor where it is drawn, moved by the slab along the ray.
  const lying = falling(Math.PI / 2);
  assert.ok(Math.abs(groundTop(lying) - 5) < 1e-9);
  for (const q of CORNERS) {
    const at = sunLanding(lying, q);
    const own = layerPoint(lying, q);
    assert.ok(Math.abs(at.x - (own[0] - SLAB_ROWS * SUN.kx)) < 1e-9 && Math.abs(at.y - (own[1] - SLAB_ROWS * SUN.ky)) < 1e-9);
    assert.ok(Math.abs(at.z - SLAB_ROWS) < 1e-9, 'the slab\'s top');
  }
  // Upright on its row, its foot on the anchor or 3 px right of it (a part held off the pivot): the standing card about
  // the seam, as a frame standing as drawn casts (its x from the anchor's across the sun), its top 40 px up, its base on
  // the floor.
  for (const footX of [0, 3]) {
    const upright = falling(0, footX);
    assert.equal(standShare(upright), 1);
    for (const q of CORNERS) {
      const at = sunLanding(upright, q);
      const p = layerPoint(upright, q);
      const h = upright.seamY - p[1];
      assert.ok(Math.abs(at.x - (p[0] * SUN.perpX - h * SUN.kx)) < 1e-9, 'across the sun, as the standing card');
      assert.ok(Math.abs(at.y - (upright.seamY + p[0] * SUN.perpY - h * SUN.ky)) < 1e-9);
    }
    assert.equal(sunLanding(upright, [0, 0]).z, 40);
    assert.equal(sunLanding(upright, [0, 1]).z, 0, 'its base touches the floor');
  }
  // Turned 45 degrees: the middle of its top edge (nothing across the layer) stands at its height, over the row a
  // quarter of the way (sin^4) from the seam to straight under itself.
  const turned = falling(Math.PI / 4);
  const top = layerPoint(turned, [0.5, 0]);
  const atTop = sunLanding(turned, [0.5, 0]);
  assert.ok(Math.abs(atTop.z - (turned.seamY - top[1])) < 1e-9);
  assert.ok(Math.abs(atTop.x - (0.25 * top[0] - atTop.z * SUN.kx)) < 1e-9 && Math.abs(atTop.y - (turned.seamY - atTop.z * SUN.ky)) < 1e-9);
  // From upright to flat in 0.01 degree steps (the body on its foot, and the whole pose about a lifted pivot): no
  // corner's landing moves by more than half a px a step (N-486's cut jumped 20.6 px at 75.96 degrees here, where it
  // moved a lying corner along its row instead of its column), and the fall passes from standing to lying.
  let prev = null;
  let blends = 0;
  let worst = 0;
  let worstAt = '';
  for (let k = 0; k <= 9000; k++) {
    const deg = k / 100;
    // A limb 3 px thick last: lying, it reaches less than two slabs above its row, so its fall blends from standing to
    // lying (a 10 px body stays on the standing side: its width share is what goes, by cos).
    const layers = [falling(rad(deg)), ...pose(rad(deg)), { ...falling(rad(deg)), w: 3 }];
    const now = layers.flatMap((L) => CORNERS.map((q) => sunLanding(L, q)));
    const limb = now[now.length - 1];
    if (limb.stand > 0 && limb.stand < 1) blends++;
    if (prev) {
      for (let i = 0; i < now.length; i++) {
        const dx = now[i].x - prev[i].x;
        const dy = now[i].y - prev[i].y;
        const step = Math.sqrt(dx * dx + dy * dy);
        if (step > worst) {
          worst = step;
          worstAt = `${deg.toFixed(2)} degrees, corner ${i}`;
        }
        assert.ok(step < 0.5, `${deg.toFixed(2)} degrees, corner ${i}: its landing moved ${step.toFixed(2)} px`);
      }
    }
    prev = now;
  }
  t.diagnostic(`the sweep's worst step: ${worst.toFixed(3)} px (${worstAt})`);
  assert.ok(blends > 100, 'the limb\'s fall passes from standing to lying');
});

test('N-489: mid-fall, a whole-turned pose casts along the light as standing, shorter as it tips, coming under its body', () => {
  // 55 degrees, lifted 14 px (fall_forward_right_2).
  const lean = Math.sin(rad(55)) ** 4;
  for (const L of pose(rad(55))) {
    const stand = standShare(L);
    const [tx, ty] = layerTip(L);
    const slab = SLAB_ROWS * (1 - stand * Math.abs(tx));
    let highest = 0;
    for (const q of [...CORNERS, [0.5, 0], [0.5, 1]]) {
      const p = layerPoint(L, q);
      const at = sunLanding(L, q);
      // Its height is how far it stands above the row as the layer would stand, tipped (v cos) ...
      const v = ty * (p[0] - L.seamX) - tx * (p[1] - L.seamY);
      assert.ok(Math.abs(at.z - Math.max(slab, v * tx)) < 1e-9, 'its height: v cos, the slab at least');
      // ... its floor point lean (sin^4) of the way from the seam's to under the drawn point, but for its width's share
      // (its width u's whole length, leaning to its drawn x share u cos by lean) ...
      const u = tx * (p[0] - L.seamX) + ty * (p[1] - L.seamY);
      const cw = lean * tx + (1 - lean) * Math.sign(tx);
      assert.ok(Math.abs(at.gx - (L.seamX + lean * v * ty + u * cw - at.wide)) < 1e-9, 'floor x: the seam\'s, leaning by lean');
      assert.ok(Math.abs(at.gy - (L.seamY + Math.max(-v * tx, 0) + lean * u * ty)) < 1e-9, 'floor y: the row, deep by lean');
      const h = at.z;
      highest = Math.max(highest, h);
      // ... and from there it lands along the light's ray (-k), nowhere else.
      const rx = at.x - (at.gx + at.wide * SUN.perpX);
      const ry = at.y - (at.gy + at.wide * SUN.perpY);
      assert.ok(Math.abs(rx * SUN.ky - ry * SUN.kx) < 1e-9 && -(rx * SUN.kx + ry * SUN.ky) >= 0, 'along -k');
    }
    assert.ok(highest > 2 * SLAB_ROWS, 'its top still stands well above the floor: its shadow goes along the light');
  }
  // The sun from behind and to the right (lpcDeathScene's 135: shadows down-left), the pose tipping right: the far end
  // of its shadow lands down-left of the feet, along the light as the standing body's, not towards the body's side.
  const k = Math.sqrt(SUN_135.kx * SUN_135.kx + SUN_135.ky * SUN_135.ky);
  for (const deg of [25, 55]) {
    const head = pose(rad(deg))[1];
    const feet = sunLanding(pose(rad(deg))[0], [0.5, 1], SUN_135);
    const far = sunLanding(head, [0.5, 0], SUN_135);
    const dx = far.x - feet.x;
    const dy = far.y - feet.y;
    assert.ok(dx < 0 && dy > 0, `${deg} degrees: down-left of the feet (${dx.toFixed(1)}, ${dy.toFixed(1)})`);
    const along = -(dx * SUN_135.kx + dy * SUN_135.ky) / k;
    const across = Math.abs(dx * SUN_135.ky - dy * SUN_135.kx) / k;
    assert.ok(along > 2 * across, `${deg} degrees: along the light more than across it (${along.toFixed(1)}, ${across.toFixed(1)})`);
  }
  // Coming down, the floor point reaches under the drawn body: at 80 degrees the head's is within 7 % of its drawn x.
  const head80 = pose(rad(80))[1];
  const p80 = layerPoint(head80, [0.5, 0.5]);
  const g80 = sunLanding(head80, [0.5, 0.5]);
  assert.ok(Math.abs(g80.gx + g80.wide - p80[0]) < 0.07 * Math.abs(p80[0]), 'at 80 degrees, nearly under its drawn x');
  // Shorter as it tips: the pose's highest point (how far its shadow reaches along the ray) comes down, to the slab lying.
  let last = Infinity;
  for (const deg of [0, 30, 55, 80, 90]) {
    const z = Math.max(...pose(rad(deg)).flatMap((L) => CORNERS.map((q) => sunLanding(L, q).z)));
    assert.ok(z < last, `${deg} degrees: its reach (${z.toFixed(2)}) shorter than before (${last.toFixed(2)})`);
    last = z;
  }
  assert.ok(Math.abs(last - SLAB_ROWS) < 1e-9, 'lying: the slab');
});

test('N-489: with the sun behind, the shadow is not mirrored: upright and lying, each point lands at the x it is drawn at', () => {
  for (const deg of [0, 90]) {
    const L4 = deg ? [goneOver(deg)] : [];
    for (const L of [...pose(rad(deg)), ...pose(rad(-deg), true), falling(rad(deg), 3), ...L4]) {
      for (const q of [...CORNERS, [0.5, 0]]) {
        const at = sunLanding(L, q, SUN_BEHIND);
        assert.ok(Math.abs(at.x - layerPoint(L, q)[0]) < 1e-9, `${deg} degrees: under its drawn x`);
      }
    }
  }
  // Upright, the corner right of the anchor lands right of the left one (turned across a mirrored perp, it lay left).
  const upright = falling(0);
  assert.ok(sunLanding(upright, [1, 0], SUN_BEHIND).x - sunLanding(upright, [0, 0], SUN_BEHIND).x > 9);
  // A mirrored layer (a turned pose's: mirrored, turned -55 degrees) casts as the same rectangle unmirrored, its
  // corners swapped across its width, under either sun.
  for (const sun of [SUN, SUN_BEHIND]) {
    const plain = pose(rad(-55));
    const mirrored = pose(rad(-55), true);
    for (let i = 0; i < plain.length; i++) {
      for (const q of CORNERS) {
        const m = sunLanding(mirrored[i], q, sun);
        const p = sunLanding(plain[i], [1 - q[0], q[1]], sun);
        assert.ok(Math.abs(m.x - p.x) < 1e-9 && Math.abs(m.y - p.y) < 1e-9 && Math.abs(m.z - p.z) < 1e-9);
      }
    }
  }
});

test('N-489: tipping against the across, a pose keeps its width across the light at the generator\'s angles', (t) => {
  // lpcDeathScene's sun (135), the pose turned the other way (fall_backward_down's -30, -70, -90; fall_backward_right's
  // -45; the old forward fall facing away's -25, -55, -80): its drawn front (its x axis) turns away from the
  // never-mirrored across, which its width's sense follows standing and leaves for the drawing's own as it lies down
  // (facing, by lean^3). Some tilt in between is edge on to the light (a card turning from facing it to facing away);
  // here about 62 degrees, between the generator's 55 and 70. At each of those angles the body's width across the ray
  // (its left and right edges at mid height) keeps at least 40 % of its 12 px; the never-mirrored sense alone kept 3 % at
  // 70 degrees.
  const k = Math.sqrt(SUN_135.kx * SUN_135.kx + SUN_135.ky * SUN_135.ky);
  const acrossRay = (a, b) => Math.abs((b.x - a.x) * SUN_135.ky - (b.y - a.y) * SUN_135.kx) / k;
  for (const deg of [-25, -30, -45, -55, -70, -80]) {
    const body = pose(rad(deg))[0];
    const width = acrossRay(sunLanding(body, [0, 0.5], SUN_135), sunLanding(body, [1, 0.5], SUN_135));
    t.diagnostic(`${deg} degrees: ${width.toFixed(1)} px across the ray`);
    assert.ok(width >= 0.4 * body.w, `${deg} degrees: ${width.toFixed(2)} px across the ray`);
  }
});

test('The owner, 2026-12-08: a turned layer\'s shadow keeps three quarters of its width across the light while it stands, fading as it lies; no jump', (t) => {
  // The old forward fall facing away from the camera (the generator's again since that day): shoot_up_2's body, 21 x 48,
  // its pivot 13 px from its left on its bottom row, mirrored, turned about its feet 3 px right of and 3 px above the
  // ground point. Without the least span its shadow's top edge went down to 0.1 px across the ray at 62 degrees under
  // lpcDeathScene's sun (a stick); the never-mirrored sun, one behind and one beside the character, and one from its
  // other side as well.
  const SUN_SIDE = { kx: 1.88, ky: 0, perpX: 0, perpY: 1, hs: 1, inv: 1 };
  const SUN_225 = { kx: 1.33, ky: 1.33, perpX: -0.707, perpY: 0.707, hs: 1, inv: 1 };
  const body = (deg, mirror) => ({ w: 21, h: 48, ax: 13 / 21, turn: rad(deg), mirror, foot: [3, -3], seamX: 3, seamY: -3 });
  const topEnds = (L, sun) => [[0, 0], [1, 0]].map((q) => {
    const at = sunLanding(L, q, sun);
    return at.x * sun.perpX + at.y * sun.perpY;
  }).sort((a, b) => a - b);
  let thinnest = Infinity;
  let worstStep = 0;
  for (const sun of [SUN_135, SUN, SUN_BEHIND, SUN_SIDE, SUN_225]) {
    for (const mirror of [true, false]) {
      for (const sense of [-1, 1]) {
        let prev = null;
        for (let k = 20; k <= 360; k++) {
          const deg = k / 4;
          const L = body(sense * deg, mirror);
          const ends = topEnds(L, sun);
          const lean = Math.sin(rad(deg)) ** 4;
          const least = LEAST_SPAN * standShare(L) * (1 - lean ** 8) * L.w;
          // (The test suns' across, 0.707 a side, is 0.9997 long, as much short of the least as that.)
          assert.ok(ends[1] - ends[0] >= least * 0.999 - 1e-9, `${deg} degrees: ${(ends[1] - ends[0]).toFixed(2)} px across, ${least.toFixed(2)} at least`);
          // Past 72 degrees the body nears the floor (its shadow short) and the least fades towards the drawn footprint.
          if (deg <= 72) thinnest = Math.min(thinnest, ends[1] - ends[0]);
          // The top edge as a set (its ends sorted): where the span's sense turns its corners swap, the edge does not move.
          if (prev) worstStep = Math.max(worstStep, Math.abs(ends[0] - prev[0]), Math.abs(ends[1] - prev[1]));
          prev = ends;
        }
      }
    }
  }
  t.diagnostic(`thinnest top edge to 72 degrees: ${thinnest.toFixed(1)} px of 21; worst step ${worstStep.toFixed(2)} px a quarter degree`);
  assert.ok(thinnest > 0.55 * 21, 'never a stick');
  assert.ok(worstStep < 0.5, 'no jump');
  // Lying (lean 1) nothing is added: the footprint is the drawn one. A tilted layer is never spread.
  for (const L of [body(90, true), body(-90, false), goneOver(45), goneOver(80), goneOver(90, Math.PI)]) {
    for (const sun of [SUN_135, SUN_SIDE]) {
      for (const q of CORNERS) {
        const stand = standShare(L);
        const a = groundPoint(L, q, stand, [sun.perpX, sun.perpY]);
        const b = groundPoint(L, q, stand, [sun.perpX, sun.perpY], false);
        assert.ok(a.every((v, i) => Math.abs(v - b[i]) < 1e-9), 'lying or tilted: no spread');
      }
    }
  }
});
