import test from 'node:test';
import assert from 'node:assert/strict';

import '../../tests/helpers/registerWebRoot.mjs';

// The One Plant demo: a species' card says what its genes can make of it, and no more.

const { bean, eggplant } = await import('../ecosystemScene/herbarium.js');
const { GENES, bodyOf, mutate, typical } = await import('../ecosystemScene/species.js');

const names = Object.keys(eggplant.traits);

test('with every gene in the middle it is the typical one', () => {
  const body = bodyOf(eggplant, typical(new Uint8Array(GENES)), 0, {});
  for (const name of names) {
    const [middle, least, most] = eggplant.traits[name];
    assert.ok(Math.abs(body[name] - middle) <= 0.02 * (most - least), `${name}: ${body[name]}, not ${middle}`);
  }
});

test('mutations change every trait, and none takes it off its card', () => {
  let s = 1;
  const rng = () => ((s = (s * 48271) % 2147483647) / 2147483647);
  const seen = Object.fromEntries(names.map((name) => [name, [Infinity, -Infinity]]));
  for (let line = 0; line < 40; line++) {
    const genes = typical(new Uint8Array(GENES));
    for (let k = 0; k < 60; k++) {
      const body = bodyOf(eggplant, mutate(genes, 0.5, rng), 0, {});
      for (const name of names) {
        const [, least, most] = eggplant.traits[name];
        assert.ok(body[name] >= least - 1e-6 && body[name] <= most + 1e-6, `${name}: ${body[name]}`);
        seen[name] = [Math.min(seen[name][0], body[name]), Math.max(seen[name][1], body[name])];
      }
    }
  }
  for (const name of names) {
    const [, least, most] = eggplant.traits[name];
    if (least === most) continue;
    assert.ok(seen[name][1] - seen[name][0] > 0.5 * (most - least), `${name} hardly changes`);
  }
});

test('a bean is on its own card, with the same traits: it lives off the air, and an eggplant cannot', () => {
  assert.deepEqual(Object.keys(bean.traits).sort(), [...names].sort());
  for (const [middle, least, most] of Object.values(bean.traits)) assert.ok(least <= middle && middle <= most);
  const genes = new Uint8Array(GENES).fill(255);
  assert.ok(bodyOf(bean, genes, 0, {}).fixes > 0.1);
  assert.equal(bodyOf(eggplant, genes, 0, {}).fixes, 0);
});

test('no mutation, no change', () => {
  const genes = typical(new Uint8Array(GENES));
  assert.deepEqual(mutate(genes, 0, Math.random), typical(new Uint8Array(GENES)));
});
