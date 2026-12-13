import test from 'node:test';
import assert from 'node:assert/strict';

import { Mouse } from '../../src/core/mouse.js';

// E-490: isButton0Down, isDownAt and isPresent read the table through module constants, not Mouse's static fields.
// They must read the words Mouse's layout names: each word set alone is seen by its getter and by no other.

test('the held-button and presence getters read the words Mouse.HEADER, STRIDE, _DOWN and _PRESENT name', () => {
  const saved = Mouse._data;
  try {
    Mouse._data = null;
    assert.equal(Mouse.isButton0Down, false);
    assert.equal(Mouse.isPresent, false);
    assert.equal(Mouse.isDownAt(0), false);
    const words = Mouse.HEADER + Mouse.MAX * Mouse.STRIDE;
    Mouse._data = new Float32Array(words);
    for (let w = 0; w < words; w++) {
      Mouse._data.fill(0);
      Mouse._data[w] = 1;
      assert.equal(Mouse.isPresent, w === Mouse._PRESENT, `isPresent, word ${w}`);
      assert.equal(Mouse.isButton0Down, w === Mouse.HEADER + Mouse._DOWN, `isButton0Down, word ${w}`);
      for (let i = -1; i <= Mouse.MAX; i++) {
        const own = i >= 0 && i < Mouse.MAX && w === Mouse.HEADER + i * Mouse.STRIDE + Mouse._DOWN;
        assert.equal(Mouse.isDownAt(i), own, `isDownAt(${i}), word ${w}`);
      }
    }
    Mouse._data.fill(0);
    Mouse.isButton0Down = true;
    assert.equal(Mouse.isButton0Down, true, 'the setter and the getter agree');
  } finally {
    Mouse._data = saved;
  }
});
