import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { functionSizes, INLINE_LIMIT } from '../bench/functionSizes.mjs';

// N-548. These run once per entity (or per ray) and are called from a hot loop: over TurboFan's limit each one becomes a
// call that boxes its doubles, and the pictures and the numbers stay the same, so no other test says so. The facing pass
// went out that way in v0.18.0. Too long: send the rare case to a function of its own.
const HOT = {
  'core/facingCore.js': ['resolveFacing'],
  'components/directionalSprite.js': ['resolve', 'tableOf'],
  'components/transform.js': ['composeChildPose'],
  'components/spriteRenderer.js': ['setAnimationAt', 'setScaleAt'],
  'core/ray.js': ['_circleRayDistance'],
};

test('what a hot loop calls per entity stays within the bytecode V8 inlines', () => {
  const src = fileURLToPath(new URL('../../src', import.meta.url));
  const sizes = functionSizes(src, Object.keys(HOT));
  for (const [file, names] of Object.entries(HOT)) {
    for (const name of names) {
      const size = sizes.get(`${file}#${name}`);
      assert.ok(size > 0, `${file}: no function ${name} (renamed?)`);
      assert.ok(size <= INLINE_LIMIT, `${file} ${name}: ${size} bytes of bytecode, over the ${INLINE_LIMIT} V8 inlines`);
    }
  }
});
