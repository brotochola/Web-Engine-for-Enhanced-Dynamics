import test from 'node:test';
import assert from 'node:assert/strict';
import { rgba32FloatSource } from '../../src/render/dataTexture.js';

// N-303 (CR-17): the one maker of the engine's rgba32float data textures (the texture lookup, footprints, lathes, maps
// table, GPU particles' animation lookup, light data, wall rows, lamp tiles, the fill batches' pose table).
test('rgba32FloatSource makes a nearest, clamped, unmipmapped rgba32float source the engine uploads itself', () => {
  const data = new Float32Array(3 * 2 * 4);
  for (const [useWebGpu, method] of [[true, 'external'], [false, 'unknown']]) {
    const source = rgba32FloatSource(data, 3, 2, useWebGpu);
    assert.equal(source.format, 'rgba32float');
    assert.equal(source.width, 3);
    assert.equal(source.height, 2);
    assert.equal(source.resource, data);
    assert.equal(source.scaleMode, 'nearest');
    assert.equal(source.addressMode, 'clamp-to-edge');
    assert.equal(source.autoGenerateMipmaps, false);
    assert.equal(source.uploadMethodId, method);
  }
});

test('rgba32FloatSource keeps the default label unless given one', () => {
  const data = new Float32Array(4);
  const plain = rgba32FloatSource(data, 1, 1, true);
  const labelled = rgba32FloatSource(data, 1, 1, true, 'weed-wall-rows');
  assert.equal(labelled.label, 'weed-wall-rows');
  assert.notEqual(plain.label, 'weed-wall-rows');
});
