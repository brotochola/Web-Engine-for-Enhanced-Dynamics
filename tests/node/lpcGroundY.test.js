// N-486: a `.lpc` frame's `groundY` (the cell's row where the floor is in that pose), from the file to the words the
// shadow programs read: animationClips.js lpcPieceAsset's frameGroundY, the registry's copy for the workers, and each
// step's ground code in the clip table's count word (pieceClipTable.js), picked by the same clock as the step's layers.
// A small document built here, so the test does not depend on a fixture's data.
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
