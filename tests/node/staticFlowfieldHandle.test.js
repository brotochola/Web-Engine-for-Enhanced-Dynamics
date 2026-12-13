import test from 'node:test';
import assert from 'node:assert/strict';
import { NavGrid } from '../../src/core/navGrid.js';

// E-489: a static flowfield sampled by handle gives the by-name call's numbers, and the handle's lifetime.

function field(w, h, cell, seed) {
  let s = seed;
  const vectors = new Int8Array(w * h * 2);
  for (let i = 0; i < vectors.length; i++) {
    s = (s * 1103515245 + 12345) >>> 0;
    vectors[i] = ((s >>> 16) % 255) - 127;
  }
  return { gridWidth: w, gridHeight: h, cellSize: cell, vectors };
}

test('sampleStaticFlowfield answers what requestVectorFromStaticFlowfield answers, inside, on edges and outside', () => {
  NavGrid.reset();
  NavGrid.registerStaticFlowfield('roads', field(13, 9, 24, 3));
  NavGrid.registerStaticFlowfield('walks', field(7, 11, 10, 5));
  const out = new Float64Array(2);
  const vec = { x: 0, y: 0 };
  for (const name of ['roads', 'walks', 'missing']) {
    const handle = NavGrid.getStaticFlowfieldHandle(name);
    if (name === 'missing') assert.equal(handle, -1);
    for (let y = -30; y < 340; y += 3.7) {
      for (let x = -30; x < 340; x += 2.9) {
        NavGrid.requestVectorFromStaticFlowfield(name, x, y, vec);
        out[0] = 9;
        out[1] = 9;
        NavGrid.sampleStaticFlowfield(handle, x, y, out);
        assert.equal(out[0], vec.x);
        assert.equal(out[1], vec.y);
      }
    }
  }
  NavGrid.sampleStaticFlowfield(NavGrid.getStaticFlowfieldHandle('roads'), 24 * 2, 24 * 3, out);
  const v = field(13, 9, 24, 3).vectors;
  assert.equal(out[0], v[(3 * 13 + 2) * 2] / 127);
  assert.equal(out[1], v[(3 * 13 + 2) * 2 + 1] / 127);
  NavGrid.reset();
});

test('a name registered again keeps its handle; reset forgets every handle', () => {
  NavGrid.reset();
  NavGrid.registerStaticFlowfield('a', field(4, 4, 8, 1));
  NavGrid.registerStaticFlowfield('b', field(4, 4, 8, 2));
  const a = NavGrid.getStaticFlowfieldHandle('a');
  const b = NavGrid.getStaticFlowfieldHandle('b');
  assert.notEqual(a, b);
  const next = field(4, 4, 8, 9);
  NavGrid.registerStaticFlowfield('a', next);
  assert.equal(NavGrid.getStaticFlowfieldHandle('a'), a);
  const out = new Float32Array(2);
  NavGrid.sampleStaticFlowfield(a, 1, 1, out);
  assert.equal(out[0], Math.fround(next.vectors[0] / 127));
  NavGrid.reset();
  assert.equal(NavGrid.getStaticFlowfieldHandle('a'), -1);
  NavGrid.sampleStaticFlowfield(a, 1, 1, out);
  assert.deepEqual([...out], [0, 0]);
});
