import test from 'node:test';
import assert from 'node:assert/strict';

import { Layer } from '../../src/core/layer.js';

// More scene layers than the engine's tables hold (config.layers plus its own) is a load error, not a layer left out.

const layers = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`custom${i}`, {}]));

test('a scene with as many layers as the engine holds loads', () => {
  Layer.initializeFromConfig(layers(Layer.MAX_LAYERS - 2), { entities: {}, lighting: {} });
  assert.equal(Layer.count, Layer.MAX_LAYERS);
});

test('one layer past the most is a load error naming both counts', () => {
  assert.throws(() => Layer.initializeFromConfig(layers(Layer.MAX_LAYERS - 1), { entities: {}, lighting: {} }), (e) => {
    assert.ok(e.message.includes(`the scene has ${Layer.MAX_LAYERS + 1} layers (${Layer.MAX_LAYERS - 1} in config.layers plus the engine's own 2)`), e.message);
    assert.ok(e.message.includes(`more than the ${Layer.MAX_LAYERS} the engine holds`), e.message);
    return true;
  });
});
