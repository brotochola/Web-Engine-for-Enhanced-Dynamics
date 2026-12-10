/** What AdobeAnimCompiler makes of an Animate export: which frame of a nested symbol shows, at what size, and when. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { layerOf } from '../helpers/pieceLayers.mjs';
import { AdobeAnimCompiler } from '../../src/util/adobeAnimCompiler.js';

const at = (x = 0, scale = 1) => ({
  Position: { x, y: 0, z: 0 }, Rotation: { x: 0, y: 0, z: 0 }, Scaling: { x: scale, y: scale, z: 1 },
});
const sprite = (name, matrix = at()) => ({ ATLAS_SPRITE_instance: { name, DecomposedMatrix: matrix } });
const symbol = (name, more = {}) => ({
  SYMBOL_Instance: { SYMBOL_name: name, symbolType: 'graphic', firstFrame: 0, loop: 'loop', DecomposedMatrix: at(), ...more },
});
/** A layer out of [duration, element] pairs. */
const layer = (...keys) => {
  let index = 0;
  return {
    Frames: keys.map(([duration, ...elements]) => {
      const frame = { index, duration, elements };
      index += duration;
      return frame;
    }),
  };
};
/** The sprites the main clip draws, a frame at a time: "name", or "name*scale" when not at its size. */
function play(layers, symbols = {}) {
  const c = AdobeAnimCompiler.compile('hero', {
    ANIMATION: { SYMBOL_name: 'main', TIMELINE: { LAYERS: layers } },
    SYMBOL_DICTIONARY: {
      Symbols: Object.entries(symbols).map(([name, own]) => ({ SYMBOL_name: name, TIMELINE: { LAYERS: own } })),
    },
  }, { ATLAS: { SPRITES: ['a', 'b', 'c', 'body'].map((name) => ({ SPRITE: { name, x: 0, y: 0, w: 10, h: 10 } })) } });
  return Array.from({ length: c.clipFrameCount[0] }, (_, f) => {
    const start = c.framePieceStart[f];
    return Array.from({ length: c.framePieceCount[f] }, (_, p) => {
      const { sprite: name, scaleX } = layerOf(c, start + p);
      return name + (scaleX === 1 ? '' : `*${scaleX}`);
    }).join('+');
  });
}

/** Three poses, a frame each: a mouth, a hand. */
const poses = { poses: [layer([1, sprite('a')], [1, sprite('b')], [1, sprite('c')])] };

test('a graphic exported as "singleframe" holds its frame, and a "playonce" stops on its last', () => {
  assert.deepEqual(play([layer([4, symbol('poses', { loop: 'singleframe', firstFrame: 1 })])], poses), ['b', 'b', 'b', 'b']);
  assert.deepEqual(play([layer([5, symbol('poses', { loop: 'playonce' })])], poses), ['a', 'b', 'c', 'c', 'c']);
  assert.deepEqual(play([layer([5, symbol('poses', { loop: 'loop', firstFrame: 1 })])], poses), ['b', 'c', 'a', 'b', 'c']);
});

test('a piece scaled to nothing is drawn at no size, not at its full one', () => {
  assert.deepEqual(play([layer([1, sprite('a', at(0, 0))], [1, sprite('a', at(0, 0.5))], [1, sprite('a')])]), ['a*0', 'a*0.5', 'a']);
  const shrunk = { hand: [layer([1, sprite('a')])] };
  assert.deepEqual(play([layer([1, symbol('hand', { DecomposedMatrix: at(0, 0) })])], shrunk), ['a*0']);
});

test('a layer that ends before its timeline shows nothing after it', () => {
  // A flash of two frames over a body of four.
  assert.deepEqual(play([layer([2, sprite('b')]), layer([4, sprite('body')])]), ['body+b', 'body+b', 'body', 'body']);
  const nested = { hit: [layer([2, sprite('b')]), layer([4, sprite('body')])] };
  assert.deepEqual(play([layer([4, symbol('hit')])], nested), ['body+b', 'body+b', 'body', 'body']);
});

test('a one-frame timeline goes on while the symbol in it plays, and a layer that had ended stays ended', () => {
  assert.deepEqual(play([layer([1, symbol('poses')])], poses), ['a', 'b', 'c']);
  // Two frames of timeline, three of the symbol: the third is the timeline's last, held.
  assert.deepEqual(play([layer([1, sprite('body')]), layer([2, symbol('poses')])], poses), ['a+body', 'b', 'c']);
});

test('a piece fades with the colour effects Alpha and Advanced', () => {
  const faded = (color) => layerOf(AdobeAnimCompiler.compile('hero', {
    ANIMATION: { SYMBOL_name: 'main', TIMELINE: { LAYERS: [layer([1, symbol('hand', { color })])] } },
    SYMBOL_DICTIONARY: { Symbols: [{ SYMBOL_name: 'hand', TIMELINE: { LAYERS: [layer([1, sprite('a')])] } }] },
  }, { ATLAS: { SPRITES: [{ SPRITE: { name: 'a', x: 0, y: 0, w: 10, h: 10 } }] } }), 0).alpha;
  assert.equal(faded({ mode: 'Alpha', alphaMultiplier: 0.5 }), 0.5);
  assert.equal(faded({ mode: 'Advanced', RedMultiplier: 1, greenMultiplier: 1, blueMultiplier: 1, alphaMultiplier: 0.25, redOffset: 0 }), 0.25);
  assert.equal(faded({ mode: 'Brightness', brightness: 0.5 }), 1);
});
