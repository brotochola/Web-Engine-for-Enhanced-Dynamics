import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeYSort,
  ySortEnabled,
  assertSceneRendererConfig,
  errorYSortInvalid,
} from '../../src/render/rendererBackend.js';

test('normalizeYSort: false / true', () => {
  assert.equal(normalizeYSort(false), false);
  assert.equal(normalizeYSort(undefined), false);
  assert.equal(normalizeYSort(''), false);
  assert.equal(normalizeYSort(true), true);
});

test('normalizeYSort: anything but true and false throws the WeedJS error (the old "cpu" included)', () => {
  for (const value of ['radix', 'cpu', 'bitonic', 'unknown', 1]) {
    assert.throws(() => normalizeYSort(value), { message: errorYSortInvalid(value) });
  }
});

test('ySortEnabled', () => {
  assert.equal(ySortEnabled(false), false);
  assert.equal(ySortEnabled(true), true);
  assert.equal(ySortEnabled('cpu'), false);
  assert.equal(ySortEnabled('bitonic'), false);
});

test('assertSceneRendererConfig writes resolved ySort', () => {
  const cfg = { renderer: { backend: 'webgl', ySort: true } };
  assert.equal(assertSceneRendererConfig(cfg), 'webgl');
  assert.equal(cfg.renderer.ySort, true);
});
