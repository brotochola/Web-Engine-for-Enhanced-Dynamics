import assert from 'node:assert/strict';
import { test } from 'node:test';

import { variantVerdict } from '../bench/runKernelVariants.mjs';
import { verdictFor } from '../bench/runKernelsVsRev.mjs';

const feature = { kernel: {} };

test('a kernel wins or loses by its median and by nearly all of its rounds', () => {
  const base = [100, 101, 99];
  assert.equal(variantVerdict(base, [110, 108, 109]), 'WIN');
  assert.equal(variantVerdict(base, [92, 93, 91]), 'LOSS');
  assert.equal(verdictFor(feature, 100, 109, base, [110, 108, 109]), 'KEPT');
  assert.equal(verdictFor(feature, 100, 92, base, [92, 93, 91]), 'WORSE');
});

test('rounds of the same code that lie 6 % apart are a tie, whatever their medians say', () => {
  // The medians differ by 5 %, and four of nine comparisons go the other way.
  const base = [100, 106, 99];
  const same = [105, 98, 106];
  assert.equal(variantVerdict(base, same), 'TIE');
  assert.equal(verdictFor(feature, 100, 105, base, same), 'TIE');
});

test('a change under 3 % is a tie even when every round agrees', () => {
  assert.equal(variantVerdict([100, 100.2, 99.9], [102, 102.1, 101.9]), 'TIE');
});
