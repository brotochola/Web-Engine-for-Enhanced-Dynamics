// DX-GPUDECO: an alpha or a tint set alone reaches the GPU as the slot's tint word (DecorationMarks.markTint), not as a
// copy row, a refiling and a statics row. The renderer's draw (DecorationGpuDraw.takeTints, flushStatics) sends a tint-
// marked slot's word, the key and decorationTintWord's, and leaves it to the row when the slot is owed its row too; a
// batch with no tint updates' copy takes rows instead. The batch's statics (KeyedStatics.writeTints) drop a word
// their held words hold already and scatter the others, as many at a time as their copy holds.
import test from 'node:test';
import assert from 'node:assert/strict';

import { DecorationComponent } from '../../src/components/decorationComponent.js';
import { Decoration } from '../../src/core/decoration.js';
import { DecorationCopy } from '../../src/render/decorationCopy.js';
import { DecorationGpuDraw } from '../../src/render/decorationGpuDraw.js';
import { decorationTintWord } from '../../src/render/decorationStatics.js';
import { GPU_KEYED_HELD_WORDS, GPU_KEYED_KEY_WORD, GPU_KEYED_ROW_WORDS } from '../../src/render/gpuPackClient.js';
import { KeyedStatics } from '../../src/render/batch/keyedStatics.js';
import { buildPoolScene } from '../helpers/poolScene.mjs';

const D = DecorationComponent;
const KEY_BASE = 100;
const TERMS = { keyBase: KEY_BASE, frameStart: new Int32Array(4), faces: false, feet: false, ySort: false, gbuf: false, entities: KEY_BASE };

/** A batch's side of the flush: the rows' keys and the tint pairs it was handed, each call apart. */
function fakeBatch(takesTints = true) {
  return {
    rows: [],
    tints: [],
    writeDecorationStatics(u, r) {
      const keys = [];
      for (let k = 0; k < r; k++) keys.push(u[k * GPU_KEYED_ROW_WORDS + GPU_KEYED_KEY_WORD]);
      this.rows.push(keys);
    },
    writeDecorationTints(words, r) {
      if (!takesTints) return false;
      this.tints.push(Array.from(words.subarray(0, 2 * r)));
      return true;
    },
  };
}

/** Tint pairs [key, word, …] as [[key, word], …] in key order: the draw sends them in its marks' order (slot order). */
function byKey(words) {
  const pairs = [];
  for (let k = 0; k < words.length; k += 2) pairs.push([words[k], words[k + 1]]);
  return pairs.sort((x, y) => x[0] - y[0]);
}

/** The pool, its copy and the renderer's draw, every slot owed its row once (the first flush). */
function scene(batch) {
  buildPoolScene({ decorations: 64, world: [4000, 3000] });
  const copy = new DecorationCopy(64);
  const draw = new DecorationGpuDraw(copy, 4000, 3000, KEY_BASE, 1, 0);
  const a = Decoration.spawn({ x: 100, y: 100 });
  const b = Decoration.spawn({ x: 200, y: 100 });
  const take = () => {
    copy.takeMarks(1000);
    draw.takeChanged();
    draw.takeTints();
  };
  const frame = () => {
    take();
    draw.flushStatics(batch, TERMS);
  };
  frame();
  batch.rows.length = 0;
  batch.tints.length = 0;
  return { a, b, take, frame };
}

test('an alpha or a tint set alone sends the slot\'s tint word; a slot owed its row takes its tint with it', () => {
  const batch = fakeBatch();
  const { a, b, frame } = scene(batch);
  Decoration.setAlpha(a, 0.5);
  Decoration.get(b).tint = 0x336699;
  frame();
  assert.deepEqual(batch.rows, [], 'no row');
  assert.equal(batch.tints.length, 1);
  assert.deepEqual(byKey(batch.tints[0]), byKey([KEY_BASE + a, decorationTintWord(a), KEY_BASE + b, decorationTintWord(b)]));
  assert.equal(decorationTintWord(a) >>> 24, 128);
  assert.equal(decorationTintWord(b) & 0xffffff, 0x336699);
  batch.tints.length = 0;
  // Both marks on a: its row goes, with the new alpha in it; b's tint alone.
  Decoration.setAlpha(a, 0.25);
  Decoration.setScaleX(a, 2);
  Decoration.setTint(b, 0x112233);
  frame();
  assert.deepEqual(batch.rows, [[KEY_BASE + a]]);
  assert.deepEqual(batch.tints, [[KEY_BASE + b, decorationTintWord(b)]]);
  batch.rows.length = 0;
  batch.tints.length = 0;
  // A despawned slot's tint mark sends nothing: its row clears it.
  Decoration.setAlpha(b, 0.75);
  Decoration.despawn(b);
  frame();
  assert.deepEqual(batch.tints, []);
  assert.equal(D.active[b], 0);
});

test('what several frames mark before a flush goes in it, each slot once', () => {
  const batch = fakeBatch();
  const { a, b, take, frame } = scene(batch);
  const c = Decoration.spawn({ x: 300, y: 100 });
  const d = Decoration.spawn({ x: 400, y: 100 });
  frame();
  batch.rows.length = 0;
  Decoration.setScaleX(a, 2);
  Decoration.setAlpha(c, 0.5);
  take();
  Decoration.setScaleX(a, 3);
  Decoration.setScaleX(b, 3);
  Decoration.setAlpha(c, 0.25);
  Decoration.setAlpha(d, 0.25);
  frame();
  assert.deepEqual(batch.rows, [[KEY_BASE + a, KEY_BASE + b]]);
  assert.deepEqual(batch.tints, [[KEY_BASE + c, decorationTintWord(c), KEY_BASE + d, decorationTintWord(d)]]);
});

test('a batch with no tint updates\' copy takes the tint-marked slots\' rows', () => {
  const batch = fakeBatch(false);
  const { a, frame } = scene(batch);
  Decoration.setAlpha(a, 0.5);
  frame();
  assert.deepEqual(batch.rows, [[KEY_BASE + a]]);
});

test('the batch drops a tint word its held words hold, and scatters the rest a copy\'s worth at a time', () => {
  const heldKeys = 8;
  const scattered = [];
  const fake = Object.assign(Object.create(KeyedStatics.prototype), {
    _tintUpdates: new Uint32Array(2 * 2),
    _heldWords: new Float32Array(heldKeys * GPU_KEYED_HELD_WORDS),
    _scatterTints(m) {
      scattered.push(Array.from(this._tintUpdates.subarray(0, 2 * m)));
    },
  });
  fake._heldU32 = new Uint32Array(fake._heldWords.buffer);
  const write = (pairs) => KeyedStatics.prototype.writeTints.call(fake, Uint32Array.from(pairs), pairs.length / 2);
  fake._heldU32[3 * GPU_KEYED_HELD_WORDS + 5] = 0x80ffffff;
  assert.equal(write([3, 0x80ffffff, 4, 0x40112233, 5, 0xff000000, 20, 7]), true);
  assert.deepEqual(scattered, [[4, 0x40112233, 5, 0xff000000], [20, 7]], 'key 3 held already; key 20 past the held words');
  assert.equal(fake._heldU32[4 * GPU_KEYED_HELD_WORDS + 5], 0x40112233);
  scattered.length = 0;
  assert.equal(write([4, 0x40112233]), true);
  assert.deepEqual(scattered, [], 'held now');
  fake._tintUpdates = new Uint32Array(0);
  assert.equal(write([4, 1]), false, 'no tint updates\' copy');
});
