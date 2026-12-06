// N-486: a `.lpc` frame's `groundY` (the cell's row where the floor is in that pose), from the file to the words the
// shadow programs read: animationClips.js lpcPieceAsset's frameGroundY, the registry's copy for the workers, and each
// step's ground code in the clip table's count word (pieceClipTable.js), picked by the same clock as the step's layers.
// A small document built here, so the test does not depend on a fixture's data. N-489: the sun's landings of a grounded
// layer (card, slab and the blend between) in a JS twin of spriteIndexed.js PIECE_SUN_GLSL, whose expressions
// tests/node/spriteIndexed.test.js finds in the programs.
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
// about its centre `c` (screen px from the root's ground point, y down); `seamY` is its frame's floor row from that point.
const SLAB_ROWS = 6;
/** The sun's terms (sunMapTerms) for a sun at 28 degrees, its shadows towards the lower left; heightScaleY 1. */
const SUN = { kx: -1.33, ky: 1.33, perpX: 0.707, perpY: 0.707, hs: 1, inv: 1 };

function layerPoint(L, q) {
  const lx = (q[0] - 0.5) * L.w;
  const ly = (q[1] - 0.5) * L.h;
  const c = Math.cos(L.turn);
  const s = Math.sin(L.turn);
  return [L.c[0] + c * lx - s * ly, L.c[1] + s * lx + c * ly];
}

/** weedPieceGroundTop, weedPieceCardShare and weedPieceGroundQuad. */
function groundTop(L) {
  return L.seamY - Math.min(...[[0, 0], [1, 0], [0, 1], [1, 1]].map((q) => layerPoint(L, q)[1]));
}
function cardShare(L) {
  const x = Math.min(Math.max(groundTop(L) / SLAB_ROWS - 1, 0), 1);
  return x * x;
}
function groundQuad(L, q0) {
  const q = [...q0];
  const h00 = L.seamY - layerPoint(L, [0, 0])[1];
  const du = L.seamY - layerPoint(L, [1, 0])[1] - h00;
  const dv = L.seamY - layerPoint(L, [0, 1])[1] - h00;
  const h = h00 + du * q[0] + dv * q[1];
  if (h >= 0) return q;
  if (Math.abs(dv) >= Math.abs(du)) {
    const far = h + dv * (1 - 2 * q[1]);
    if (far > 0) q[1] += (1 - 2 * q[1]) * (h / (h - far));
  } else {
    const far = h + du * (1 - 2 * q[0]);
    if (far > 0) q[0] += (1 - 2 * q[0]) * (h / (h - far));
  }
  return q;
}

/** A corner's landing on the floor (floor px) and the height it writes. */
function sunLanding(L, q) {
  const share = cardShare(L);
  const cut = groundQuad(L, q);
  const x0 = layerPoint(L, [0.5, 0.5])[0];
  const p = layerPoint(L, cut);
  const pt = [p[0] - x0, p[1] - L.seamY];
  const z = Math.max(-pt[1], 0) / SUN.hs;
  const card = [x0 + pt[0] * SUN.perpX - z * SUN.kx, L.seamY * SUN.inv + pt[0] * SUN.perpY - z * SUN.ky];
  const own = layerPoint(L, q);
  const zS = SLAB_ROWS / SUN.hs;
  const slab = [own[0] - zS * SUN.kx, own[1] * SUN.inv - zS * SUN.ky];
  const mix = (a, b) => a + (b - a) * share;
  return { x: mix(slab[0], card[0]), y: mix(slab[1], card[1]), z: mix(zS, z), share };
}

/** A body 10 x 40 px falling over about its foot on the floor row, 32 px above the root's ground: turned by `a`. */
function falling(a) {
  const half = 20;
  return { w: 10, h: 40, turn: a, c: [half * Math.sin(a), -32 - half * Math.cos(a)], seamY: -32 };
}

test('N-489: a lying layer casts its footprint lifted by the slab; a standing one its card; no step drops or jumps', () => {
  const corners = [[0, 0], [1, 0], [0, 1], [1, 1]];
  // Lying flat (turned 90 degrees, 5 px above the row): every corner where it is drawn, moved by the slab along the ray.
  const lying = falling(Math.PI / 2);
  assert.ok(groundTop(lying) <= SLAB_ROWS);
  for (const q of corners) {
    const at = sunLanding(lying, q);
    const own = layerPoint(lying, q);
    assert.ok(Math.abs(at.x - (own[0] - SLAB_ROWS * SUN.kx)) < 1e-9 && Math.abs(at.y - (own[1] - SLAB_ROWS * SUN.ky)) < 1e-9);
    assert.equal(at.z, SLAB_ROWS, 'the slab\'s top');
  }
  // Upright: the card alone (N-486's), its top corners as high as the layer.
  const upright = falling(0);
  assert.equal(cardShare(upright), 1);
  assert.equal(sunLanding(upright, [0, 0]).z, 40);
  // From nearly down (77 degrees, its top 14 px up: the card alone) to flat in 0.01 degree steps: no corner's landing
  // moves by more than half a px a step (the 2-row cut it replaces dropped the whole shadow in one), and the share runs
  // from the card to the slab. (Earlier, at 75.96 degrees here, N-486's cut moves a lying corner along its row instead
  // of its column, where the two are as steep: a jump in the card that is not N-489's.)
  let prev = null;
  let shares = 0;
  for (let deg = 77; deg <= 90; deg += 0.01) {
    const L = falling((deg * Math.PI) / 180);
    const now = corners.map((q) => sunLanding(L, q));
    if (now[0].share > 0 && now[0].share < 1) shares++;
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
  assert.equal(sunLanding(falling((77 * Math.PI) / 180), [0, 0]).share, 1, 'nearly down: the card still');
  assert.ok(shares > 100, 'the fall passes through the blend');
});
