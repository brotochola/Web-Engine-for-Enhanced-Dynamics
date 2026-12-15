import test from 'node:test';
import assert from 'node:assert/strict';

import { VisibleLights } from '../../src/render/visibleLights.js';
import { ShadowPack } from '../../src/render/shadowPack.js';
import { Transform } from '../../src/components/transform.js';
import { mulberry32 } from '../bench/benchMath.js';

// E-66. The light sorts' comparators returned `a - b`, a double that is boxed on
// its way back to the sort (a heap number per comparison in Chrome). They now
// return ±1, or the difference itself when it is ±0 or NaN. Same sign for every
// pair, so the order is the same, NaN keys and ties included, through
// Array.prototype.sort and through PrefixSort.sort's insertion and merge paths (pre-render's _lightSort; LW-2 moved the
// stamp lights' order to its ShadowPack, LW-6 the y order to VisibleLights, the list of lights in view Pixi and the
// lighting worker make).

const oldY = (a, b) => Transform.y[a] - Transform.y[b];
const oldStamp = (a, b) => a.distSq - b.distSq || a.id - b.id;

function key(rng) {
  const r = rng();
  if (r < 0.05) return NaN;
  if (r < 0.1) return -0;
  if (r < 0.15) return 0;
  if (r < 0.4) return Math.round(rng() * 20);
  return (rng() - 0.5) * 2000;
}

test('the light Y order sorts exactly as the old comparator', async () => {
  const lights = new VisibleLights();
  const rng = mulberry32(0xe66);
  Transform.y = new Float32Array(4096);
  for (const n of [2, 5, 40, 64, 65, 200, 900]) {
    for (let trial = 0; trial < 6; trial++) {
      for (let i = 0; i < Transform.y.length; i++) Transform.y[i] = key(rng);
      const ids = Array.from({ length: n }, () => (rng() * 4096) | 0);
      // A full array goes to Array.prototype.sort; a prefix of a pooled one to
      // the insertion or merge sort.
      for (const pooled of [false, true]) {
        const a = pooled ? [...ids, -1, -2] : [...ids];
        const b = [...a];
        lights._sort.sort(a, n, lights._yOrder);
        lights._sort.sort(b, n, oldY);
        assert.deepEqual(a, b, `n ${n} trial ${trial} pooled ${pooled}`);
      }
    }
  }
});

test('the stamp light order sorts exactly as the old comparator', async () => {
  const pack = new ShadowPack();
  const rng = mulberry32(0x66e);
  for (const n of [2, 7, 64, 65, 300]) {
    for (let trial = 0; trial < 6; trial++) {
      const lights = Array.from({ length: n }, (_, id) => ({ id, distSq: key(rng) }));
      for (const pooled of [false, true]) {
        const a = pooled ? [...lights, { id: -1, distSq: 0 }] : [...lights];
        const b = [...a];
        pack._stampSort.sort(a, n, pack._stampLightCmp);
        pack._stampSort.sort(b, n, oldStamp);
        assert.deepEqual(a.map((l) => l.id), b.map((l) => l.id), `n ${n} trial ${trial} pooled ${pooled}`);
      }
    }
  }
});

test('the light orders return small integers for distinct keys', async () => {
  const lights = new VisibleLights();
  const pack = new ShadowPack();
  Transform.y = Float32Array.of(1.25, 3.5, 3.5);
  assert.equal(lights._yOrder(0, 1), -1);
  assert.equal(lights._yOrder(1, 0), 1);
  assert.equal(lights._yOrder(1, 2), 0);
  assert.equal(pack._stampLightCmp({ id: 4, distSq: 2.5 }, { id: 1, distSq: 0.75 }), 1);
  assert.equal(pack._stampLightCmp({ id: 4, distSq: 2.5 }, { id: 1, distSq: 2.5 }), 3);
});
