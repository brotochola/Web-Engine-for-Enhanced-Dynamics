// N-486: a `.lpc` frame's `groundY` (the cell's row where the floor is in that pose), from the file to the words the
// shadow programs read: animationClips.js lpcPieceAsset's frameGroundY, the registry's copy for the workers, and each
// step's ground code in the clip table's count word (pieceClipTable.js), picked by the same clock as the step's layers.
// A small document built here, so the test does not depend on a fixture's data. N-489: the sun's landings of a grounded
// layer (each point from over the floor, its width across the sun as much as it stands) in a JS twin of spriteIndexed.js
// PIECE_GROUND_GLSL and PIECE_SUN_GLSL, whose expressions tests/node/spriteIndexed.test.js finds in the programs.
import test from 'node:test';
import assert from 'node:assert/strict';

import { lpcPieceAsset, pieceClipFrame } from '../../src/core/animationClips.js';
import { AdobeAnimRegistry } from '../../src/core/adobeAnimRegistry.js';
import { packAnimClips } from '../../src/render/animClipTable.js';
import {
  PIECE_CLIP_TEXELS, PIECE_GROUND_NONE, PIECE_GROUND_SHIFT, PIECE_GROUND_ZERO, PIECE_POSITION_SCALE, PIECE_STEP_LAYERS,
  PIECE_STEP_TURNED_POSE, pieceStepGroundCodes, pieceStepTurnedPoses,
} from '../../src/render/pieceClipTable.js';

/**
 * A character of one piece: standing, falling and lying frames (with a floor row each) and one without. N-489: and
 * frames of two layers at the clip's ground: the whole pose turned (`tip`), turned by whole turns (`round`), partly
 * turned (`spin`: a baton), and the whole pose turned on a raised row (`tipHigh`).
 */
function doc({ ground = true } = {}) {
  const g = (row) => (ground ? { groundY: row } : {});
  return {
    format: 'lpc-extended',
    version: 3,
    pieces: { body: { rect: [0, 0, 16, 32], at: [24, 30], pivot: [8, 16] } },
    frames: {
      stand: { layers: [{ p: 'body' }], ...g(62) },
      fall: { layers: [{ p: 'body', r: 45 }], ...g(46.03) },
      lie: { layers: [{ p: 'body', r: 90 }], ...g(30) },
      far: { layers: [{ p: 'body' }], ...g(5000) },
      old: { layers: [{ p: 'body' }] },
      tip: { layers: [{ p: 'body', r: 55 }, { p: 'body', r: 55, sx: -1, x: 4, y: 3 }], ...g(62) },
      round: { layers: [{ p: 'body', r: 360 }, { p: 'body', r: 360, x: 4 }], ...g(62) },
      spin: { layers: [{ p: 'body' }, { p: 'body', r: 120, x: 4 }], ...g(62) },
      tipHigh: { layers: [{ p: 'body', r: 55 }, { p: 'body', r: 55, x: 4 }], ...g(50) },
    },
    actions: {
      die: {
        loop: false,
        ground: { down: [32, 62], left: [34, 60] },
        directions: {
          down: [{ f: 'stand', t: 100 }, { f: 'fall', t: 100 }, { f: 'lie', t: 200 }],
          left: [{ f: 'lie', t: 100 }],
        },
      },
      idle: { loop: true, directions: { down: [{ f: 'old', t: 100 }, { f: 'far', t: 100 }] } },
      topple: {
        loop: false,
        directions: { down: [{ f: 'tip', t: 100 }, { f: 'round', t: 100 }, { f: 'spin', t: 100 }, { f: 'tipHigh', t: 100 }] },
      },
    },
  };
}

const code = (row, groundY) => PIECE_GROUND_ZERO + Math.round((row - groundY) * PIECE_POSITION_SCALE);

test('lpcPieceAsset reads each frame\'s groundY (NaN where a frame has none)', () => {
  const a = lpcPieceAsset('one', doc());
  const row = (name) => a.frameGroundY[a.frameNames.indexOf(name)];
  assert.equal(a.frameGroundY.length, a.frameNames.length);
  assert.equal(row('stand'), 62);
  assert.equal(row('fall'), Math.fround(46.03));
  assert.equal(row('lie'), 30);
  assert.ok(Number.isNaN(row('old')));
  const none = lpcPieceAsset('one', doc({ ground: false }));
  assert.ok(none.frameGroundY.every(Number.isNaN), 'a file without the field: every frame has none');
  // Not a number: none.
  const odd = doc();
  odd.frames.stand.groundY = '62';
  const oddAsset = lpcPieceAsset('one', odd);
  assert.ok(Number.isNaN(oddAsset.frameGroundY[oddAsset.frameNames.indexOf('stand')]));
});

test('the workers\' copy of a .lpc asset carries frameGroundY', () => {
  AdobeAnimRegistry.clearForSceneUnload();
  const a = lpcPieceAsset('one', doc());
  AdobeAnimRegistry.register('one', a);
  const copy = AdobeAnimRegistry.serialize().assets.one;
  assert.deepEqual([...copy.frameGroundY], [...a.frameGroundY]);
  AdobeAnimRegistry.clearForSceneUnload();
});

test('each step\'s ground code: its frame\'s row from its clip\'s ground in 1/16 px, none for a frame without one', () => {
  const a = lpcPieceAsset('one', doc());
  const codes = pieceStepGroundCodes(a);
  const clip = (name) => a.clipNameToId[name];
  const steps = (name) => [...codes.subarray(a.clipFrameStart[clip(name)], a.clipFrameStart[clip(name)] + a.clipFrameCount[clip(name)])];
  // A standing frame's row is its clip's ground: it casts as a frame without one.
  assert.deepEqual(steps('die/down'), [PIECE_GROUND_NONE, code(46.03, 62), code(30, 62)]);
  assert.equal(code(46.03, 62), PIECE_GROUND_ZERO - 256, 'rounded to 1/16 px');
  // The frame `lie` in a clip of another ground: its own code there.
  assert.deepEqual(steps('die/left'), [code(30, 60)]);
  // No row: none; a row out of the code's reach: held at its edge, never read as none.
  assert.deepEqual(steps('idle/down'), [PIECE_GROUND_NONE, 0xffff]);
  // N-489: at the clip's ground, the whole pose turned (every layer by the same turn, a mirrored one too) stands on its
  // layers' lowest pivot row (body pivots at rows 46 and 49: 49); turned by whole turns or partly turned, it stands as a
  // frame without a row; on a raised row, its own code.
  assert.deepEqual(steps('topple/down'), [code(49, 62), PIECE_GROUND_NONE, PIECE_GROUND_NONE, code(50, 62)]);
  // ... and a whole-turned step with a code is a turned pose (its layers tip about their pivots), on the ground or not.
  const flags = pieceStepTurnedPoses(a);
  const turned = (name) => [...flags.subarray(a.clipFrameStart[clip(name)], a.clipFrameStart[clip(name)] + a.clipFrameCount[clip(name)])];
  assert.deepEqual(turned('topple/down'), [1, 0, 0, 1]);
  assert.deepEqual(turned('die/down'), [0, 1, 1], 'standing: none; fall and lie, one layer turned 45 and 90 degrees');
  assert.deepEqual(turned('idle/down'), [0, 0]);
  assert.ok(pieceStepTurnedPoses(lpcPieceAsset('one', doc({ ground: false }))).every((f) => f === 0), 'no code, no flag');
  // An Adobe asset (no timing rows, no frameGroundY) and a file without the field: none everywhere.
  assert.ok(pieceStepGroundCodes(lpcPieceAsset('one', doc({ ground: false }))).every((c) => c === PIECE_GROUND_NONE));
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

test('the clip table: the clock that picks a step\'s layers picks its ground code; a file without groundY packs as before', () => {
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
  assert.equal(tableStep(data, a.clipNameToId['die/down'], 100000).ground, code(30, 62));
  // Without the field the words differ only in those high halves and turned-pose bits, which are 0.
  const plain = packAnimClips([], [], null, [null, lpcPieceAsset('one', doc({ ground: false }))]).data;
  assert.equal(plain.length, data.length);
  let differing = 0;
  for (let w = 0; w < data.length; w++) {
    if (data[w] === plain[w]) continue;
    differing++;
    assert.equal(data[w] & PIECE_STEP_LAYERS, plain[w], `word ${w}: the same count`);
    assert.equal(plain[w] >>> 15, 0, `word ${w}: no code, no flag`);
  }
  assert.equal(differing, codes.filter((c) => c !== PIECE_GROUND_NONE).length);
});

// N-489: PIECE_SUN_GLSL's grounded branch in JS (no root turn, height 1). A layer is a w x h rectangle (mirrored across
// its width with `mirror`, its matrix R(turn) diag(-1, 1) as a mirrored .lpc layer's) turned by `turn` about its anchor
// on its bottom edge (`ax` of its width from the left, the middle unless given) at `foot` (screen px from the root's
// ground point, y down), as an .lpc fall turns its pieces; `seamY` is its frame's floor row from that point and `seamX`
// the seam's x (its own pivot's in a turned pose, PIECE_STEP_TURNED_POSE; 0 unless given), no root turn.
const SLAB_ROWS = 6;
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
 * The layer's tip (weedPieceGroundPoint's t): its turn as weedPieceRead splits its matrix. A mirrored layer reads as turned
 * half a turn (its y scale negative), which the landing does not see: each of its terms is even in t.
 */
function layerTip(L) {
  const [m00, , m10] = layerMatrix(L);
  const sx = Math.sqrt(m00 * m00 + m10 * m10);
  return [m00 / sx, m10 / sx];
}

/** weedPieceGroundTop, weedPieceStandShare and weedPieceGroundPoint. */
function groundTop(L) {
  return L.seamY - Math.min(...CORNERS.map((q) => layerPoint(L, q)[1]));
}
function standShare(L) {
  const x = Math.min(Math.max(groundTop(L) / SLAB_ROWS - 1, 0), 1);
  return x * x;
}
function groundPoint(L, q, stand, across) {
  const p = layerPoint(L, q);
  const [tx, ty] = layerTip(L);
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
 * lifted mid-fall (fall_forward_right_2: 55 degrees, 14 px up). Its frame's row is the clip's ground, so
 * pieceStepGroundCodes stands it on its layers' lowest pivot row, and as a turned pose its layers tip about their pivot's
 * x: the seam is the lifted feet.
 */
function pose(a, mirror = false) {
  const lift = (-14 * Math.abs(Math.sin(2 * a))) / Math.sin(rad(110));
  const foot = [-6, lift];
  return [
    { w: 12, h: 44, turn: a, mirror, foot, seamX: foot[0], seamY: lift },
    { w: 14, h: 14, ay: 58 / 14, turn: a, mirror, foot, seamX: foot[0], seamY: lift },
  ];
}

const rad = (deg) => (deg * Math.PI) / 180;

test('N-489: a grounded layer is a tipping card: lying, its footprint where drawn; upright, the card about the seam; no jump', (t) => {
  // Lying flat (turned 90 degrees, 5 px above the row at most): every corner on the floor where it is drawn, moved by
  // the slab along the ray.
  const lying = falling(Math.PI / 2);
  assert.ok(groundTop(lying) <= SLAB_ROWS);
  for (const q of CORNERS) {
    const at = sunLanding(lying, q);
    const own = layerPoint(lying, q);
    assert.ok(Math.abs(at.x - (own[0] - SLAB_ROWS * SUN.kx)) < 1e-9 && Math.abs(at.y - (own[1] - SLAB_ROWS * SUN.ky)) < 1e-9);
    assert.equal(at.z, SLAB_ROWS, 'the slab\'s top');
  }
  // Upright on its row, its foot on the anchor or 3 px right of it (a part held off the pivot): the standing card about
  // the seam, as a frame without a row casts (its x from the anchor's across the sun), its top 40 px up, its base on the
  // floor.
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
  // Tilted 45 degrees: the middle of its top edge (nothing across the layer) stands at its height, over the row a
  // quarter of the way (sin^4) from the seam to straight under itself.
  const tilted = falling(Math.PI / 4);
  const top = layerPoint(tilted, [0.5, 0]);
  const atTop = sunLanding(tilted, [0.5, 0]);
  assert.ok(Math.abs(atTop.z - (tilted.seamY - top[1])) < 1e-9);
  assert.ok(Math.abs(atTop.x - (0.25 * top[0] - atTop.z * SUN.kx)) < 1e-9 && Math.abs(atTop.y - (tilted.seamY - atTop.z * SUN.ky)) < 1e-9);
  // From upright to flat in 0.01 degree steps (the body on its foot, and the whole pose about a lifted pivot): no
  // corner's landing moves by more than half a px a step (N-486's cut jumped 20.6 px at 75.96 degrees here, where it
  // moved a lying corner along its row instead of its column), and the fall passes from standing to lying.
  let prev = null;
  let blends = 0;
  let worst = 0;
  let worstAt = '';
  for (let k = 0; k <= 9000; k++) {
    const deg = k / 100;
    const layers = [falling(rad(deg)), ...pose(rad(deg))];
    const now = layers.flatMap((L) => CORNERS.map((q) => sunLanding(L, q)));
    if (now[0].stand > 0 && now[0].stand < 1) blends++;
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
  assert.ok(blends > 100, 'the fall passes from standing to lying');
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
    for (const L of [...pose(rad(deg)), ...pose(rad(-deg), true), falling(rad(deg), 3)]) {
      for (const q of [...CORNERS, [0.5, 0]]) {
        const at = sunLanding(L, q, SUN_BEHIND);
        assert.ok(Math.abs(at.x - layerPoint(L, q)[0]) < 1e-9, `${deg} degrees: under its drawn x`);
      }
    }
  }
  // Upright, the corner right of the anchor lands right of the left one (turned across a mirrored perp, it lay left).
  const upright = falling(0);
  assert.ok(sunLanding(upright, [1, 0], SUN_BEHIND).x - sunLanding(upright, [0, 0], SUN_BEHIND).x > 9);
  // A mirrored layer (fall_forward_up_2's: mirrored, turned -55 degrees) casts as the same rectangle unmirrored, its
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
  // lpcDeathScene's sun (135), the pose turned the other way (fall_backward_down's -30, -70, -90; fall_forward_up's -25,
  // -55, -80; fall_backward_right's -45): its drawn front (its x axis) turns away from the never-mirrored across, which
  // its width's sense follows standing and leaves for the drawing's own as it lies down (facing, by lean^3). Some tilt
  // in between is edge on to the light (a card turning from facing it to facing away); here about 62 degrees, between
  // the generator's 55 and 70. At each of those angles the body's width across the ray (its left and right edges at mid
  // height) keeps at least 40 % of its 12 px; the never-mirrored sense alone kept 3 % at 70 degrees.
  const k = Math.sqrt(SUN_135.kx * SUN_135.kx + SUN_135.ky * SUN_135.ky);
  const acrossRay = (a, b) => Math.abs((b.x - a.x) * SUN_135.ky - (b.y - a.y) * SUN_135.kx) / k;
  for (const deg of [-25, -30, -45, -55, -70, -80]) {
    const body = pose(rad(deg))[0];
    const width = acrossRay(sunLanding(body, [0, 0.5], SUN_135), sunLanding(body, [1, 0.5], SUN_135));
    t.diagnostic(`${deg} degrees: ${width.toFixed(1)} px across the ray`);
    assert.ok(width >= 0.4 * body.w, `${deg} degrees: ${width.toFixed(2)} px across the ray`);
  }
});
