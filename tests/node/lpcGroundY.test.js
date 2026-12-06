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
  PIECE_CLIP_TEXELS, PIECE_GROUND_NONE, PIECE_GROUND_SHIFT, PIECE_GROUND_ZERO, PIECE_POSITION_SCALE, pieceStepGroundCodes,
} from '../../src/render/pieceClipTable.js';

/** A character of one piece: standing, falling and lying frames (with a floor row each) and one without. */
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
  return { frame, count: word & 0xffff, ground: word >>> PIECE_GROUND_SHIFT };
}

test('the clip table: the clock that picks a step\'s layers picks its ground code; a file without groundY packs as before', () => {
  const a = lpcPieceAsset('one', doc());
  const { data } = packAnimClips([], [], null, [null, a]);
  const codes = pieceStepGroundCodes(a);
  for (const [c, name] of a.clipNames.entries()) {
    const loop = name.startsWith('idle');
    for (let units = 0; units < 900; units += 25) {
      const got = tableStep(data, c, units);
      const frame = pieceClipFrame(a, c, units, loop);
      assert.equal(got.frame, frame, `${name} at ${units}`);
      assert.equal(got.count, 1, 'the layer count stays in the low half');
      assert.equal(got.ground, codes[a.clipFrameStart[c] + frame], `${name} at ${units}: its step's code`);
    }
  }
  // The lying frame, held after the one-shot ends.
  assert.equal(tableStep(data, a.clipNameToId['die/down'], 100000).ground, code(30, 62));
  // Without the field the words differ only in those high halves, which are 0.
  const plain = packAnimClips([], [], null, [null, lpcPieceAsset('one', doc({ ground: false }))]).data;
  assert.equal(plain.length, data.length);
  let differing = 0;
  for (let w = 0; w < data.length; w++) {
    if (data[w] === plain[w]) continue;
    differing++;
    assert.equal(data[w] & 0xffff, plain[w], `word ${w}: the same count`);
    assert.equal(plain[w] >>> 16, 0, `word ${w}: no code`);
  }
  assert.equal(differing, codes.filter((c) => c !== PIECE_GROUND_NONE).length);
});

// N-489: PIECE_SUN_GLSL's grounded branch in JS (no root turn, height 1). A layer is a w x h rectangle turned by `turn`
// about its anchor on its bottom edge (`ax` of its width from the left, the middle unless given) at `foot` (screen px
// from the root's ground point, y down), as an .lpc fall turns its pieces about the feet; `seamY` is its frame's floor
// row from that point.
const SLAB_ROWS = 6;
/** The sun's terms (sunMapTerms) for a sun at 28 degrees, its shadows towards the lower left; heightScaleY 1. */
const SUN = { kx: -1.33, ky: 1.33, perpX: 0.707, perpY: 0.707, hs: 1, inv: 1 };
/** The same sun behind the character: its shadows straight down the screen, across them the screen's x mirrored. */
const SUN_BEHIND = { kx: 0, ky: -1.88, perpX: -1, perpY: 0, hs: 1, inv: 1 };

/** Corner q's offset from the anchor, unturned (weedPieceGroundPoint's l), and where it is drawn. */
function layerLocal(L, q) {
  return [(q[0] - (L.ax ?? 0.5)) * L.w, (q[1] - 1) * L.h];
}
function layerPoint(L, q) {
  const [lx, ly] = layerLocal(L, q);
  const c = Math.cos(L.turn);
  const s = Math.sin(L.turn);
  return [L.foot[0] + c * lx - s * ly, L.foot[1] + s * lx + c * ly];
}

/** weedPieceGroundTop, weedPieceStandShare and weedPieceGroundPoint. */
function groundTop(L) {
  return L.seamY - Math.min(...[[0, 0], [1, 0], [0, 1], [1, 1]].map((q) => layerPoint(L, q)[1]));
}
function standShare(L) {
  const x = Math.min(Math.max(groundTop(L) / SLAB_ROWS - 1, 0), 1);
  return x * x;
}
function groundPoint(L, q, stand) {
  const p = layerPoint(L, q);
  const c = Math.cos(L.turn);
  const wide = stand * c * (q[0] - 0.5) * L.w;
  const slab = SLAB_ROWS * (1 - stand * Math.abs(c));
  return [p[0] - wide, Math.max(p[1], L.seamY), Math.max(slab, L.seamY - p[1]), wide];
}

/** A point's landing on the floor (floor px) and the height it writes. */
function sunLanding(L, q, sun = SUN) {
  const stand = standShare(L);
  const [gx, gy, gz, wide] = groundPoint(L, q, stand);
  const z = gz / sun.hs;
  return { x: gx + wide * sun.perpX - z * sun.kx, y: gy * sun.inv + wide * sun.perpY - z * sun.ky, z, stand };
}

/** A body 10 x 40 px falling over about its foot on the floor row, 32 px above the root's ground: turned by `a`. */
function falling(a) {
  return { w: 10, h: 40, turn: a, foot: [0, -32], seamY: -32 };
}

test('N-489: a grounded layer casts each point from over the floor; lying, its footprint; upright, the card; no jump', () => {
  const corners = [[0, 0], [1, 0], [0, 1], [1, 1]];
  // Lying flat (turned 90 degrees, 5 px above the row): every corner at its own x, on the floor where it is drawn (or on
  // the row above it), moved by the slab along the ray.
  const lying = falling(Math.PI / 2);
  assert.ok(groundTop(lying) <= SLAB_ROWS);
  for (const q of corners) {
    const at = sunLanding(lying, q);
    const own = layerPoint(lying, q);
    const floorY = Math.max(own[1], lying.seamY);
    assert.ok(Math.abs(at.x - (own[0] - SLAB_ROWS * SUN.kx)) < 1e-9 && Math.abs(at.y - (floorY - SLAB_ROWS * SUN.ky)) < 1e-9);
    assert.equal(at.z, SLAB_ROWS, 'the slab\'s top');
  }
  // Upright on its row: the standing card, its width across the sun from the foot, its top 40 px up, its base on the floor.
  const upright = falling(0);
  assert.equal(standShare(upright), 1);
  for (const q of corners) {
    const at = sunLanding(upright, q);
    const p = layerPoint(upright, q);
    const h = upright.seamY - p[1];
    assert.ok(Math.abs(at.x - (p[0] * SUN.perpX - h * SUN.kx)) < 1e-9, 'across the sun, as the standing card');
    assert.ok(Math.abs(at.y - (upright.seamY + p[0] * SUN.perpY - h * SUN.ky)) < 1e-9);
  }
  assert.equal(sunLanding(upright, [0, 0]).z, 40);
  assert.equal(sunLanding(upright, [0, 1]).z, 0, 'its base touches the floor');
  // Tilted 45 degrees: the middle of its top edge (no width) stands over the row straight under itself, at its height.
  const tilted = falling(Math.PI / 4);
  const top = layerPoint(tilted, [0.5, 0]);
  const atTop = sunLanding(tilted, [0.5, 0]);
  assert.ok(Math.abs(atTop.z - (tilted.seamY - top[1])) < 1e-9);
  assert.ok(Math.abs(atTop.x - (top[0] - atTop.z * SUN.kx)) < 1e-9 && Math.abs(atTop.y - (tilted.seamY - atTop.z * SUN.ky)) < 1e-9);
  // A part held off the pivot (a head leaning forward in the pose's art: its middle 0.3 of its width right of the
  // pivot), tilted 55 degrees, the sun behind: its middle casts from straight under itself, and its width turns about
  // that middle, so its shadow stays under it (turned about the pivot, the sun's mirror threw it to the other side).
  const head = { w: 20, h: 16, ax: 0.2, turn: (55 * Math.PI) / 180, foot: [0, -30], seamY: -32 };
  const mid = layerPoint(head, [0.5, 0]);
  const atMid = sunLanding(head, [0.5, 0], SUN_BEHIND);
  assert.ok(mid[1] < head.seamY && atMid.z >= head.seamY - mid[1], 'over the row, at its height or the slab\'s');
  assert.ok(Math.abs(atMid.x - mid[0]) < 1e-9 && Math.abs(atMid.y - (head.seamY - atMid.z * SUN_BEHIND.ky)) < 1e-9);
  const left = sunLanding(head, [0, 0], SUN_BEHIND);
  const right = sunLanding(head, [1, 0], SUN_BEHIND);
  assert.ok(Math.abs((left.x + right.x) / 2 - atMid.x) < 1e-9, 'its width about its own middle');
  // From upright to flat in 0.01 degree steps: no corner's landing moves by more than half a px a step (N-486's cut
  // jumped 20.6 px at 75.96 degrees here, where it moved a lying corner along its row instead of its column), and the
  // fall passes from standing to lying.
  let prev = null;
  let blends = 0;
  for (let deg = 0; deg <= 90; deg += 0.01) {
    const L = falling((deg * Math.PI) / 180);
    const now = corners.map((q) => sunLanding(L, q));
    if (now[0].stand > 0 && now[0].stand < 1) blends++;
    if (prev) {
      for (let k = 0; k < 4; k++) {
        const dx = now[k].x - prev[k].x;
        const dy = now[k].y - prev[k].y;
        const step = Math.sqrt(dx * dx + dy * dy);
        assert.ok(step < 0.5, `${deg.toFixed(2)} degrees, corner ${k}: its landing moved ${step.toFixed(2)} px`);
      }
    }
    prev = now;
  }
  assert.ok(blends > 100, 'the fall passes from standing to lying');
});
