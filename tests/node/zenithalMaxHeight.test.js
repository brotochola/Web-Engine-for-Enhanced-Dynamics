import test from 'node:test';
import assert from 'node:assert/strict';

import { PARTICLE_DEFAULTS, resolveZenithalMaxHeight } from '../../src/util/configDefaults.js';

// Review R8: an explicit 0 would divide the particles' heights by zero (an infinite scale, every particle faded out).

test('a zenithal height of 0, negative or unset takes the default', () => {
  for (const cfg of [undefined, null, {}, { zenithalMaxHeight: 0 }, { zenithalMaxHeight: -10 }, { zenithalMaxHeight: NaN }]) {
    assert.equal(resolveZenithalMaxHeight(cfg), PARTICLE_DEFAULTS.zenithalMaxHeight, JSON.stringify(cfg));
  }
  assert.equal(resolveZenithalMaxHeight({ zenithalMaxHeight: 80 }), 80);
});
