import test from 'node:test';
import assert from 'node:assert/strict';

import { curveLoads, formatCurve, scalingCurve } from '../bench/runScalingCurve.mjs';

const point = (load, ms) => ({ load, entities: load, workers: Object.entries(ms).map(([id, meanMs]) => ({ id, meanMs })) });

test('E-224: the loads of a curve are geometric from --from to --to, snapped to the knob, and may start under its search floor', () => {
  assert.deepEqual(curveLoads({ from: 1000, to: 64000, points: 7 }, { min: 5000, max: 400000, step: 1000 }), [1000, 2000, 4000, 8000, 16000, 32000, 64000]);
  assert.deepEqual(curveLoads({ loads: ['8000', '2000', '2000'] }, { min: 5000, max: 400000, step: 1000 }), [2000, 8000]);
  assert.deepEqual(curveLoads({ from: 0.5, to: 2, points: 3 }, { min: 0.25, max: 5, step: 0.05 }), [0.5, 1, 2]);
});

test('E-224: a worker\'s cost per 1000 entities and its knee, where a step costs 1.5 times what the steps under it did', () => {
  const points = [
    point(1000, { spatial: 0.2, logic: 0.5, idle: 0.01 }),
    point(2000, { spatial: 0.3, logic: 1.0, idle: 0.01 }),
    point(4000, { spatial: 0.5, logic: 2.0, idle: 0.02 }),
    point(8000, { spatial: 1.7, logic: 4.0, idle: 0.02 }),
  ];
  const curve = scalingCurve(points);
  const spatial = curve.workers.find((w) => w.id === 'spatial');
  assert.deepEqual(spatial.steps.map((s) => s.per1000), [0.1, 0.1, 0.3]);
  assert.deepEqual({ from: spatial.knee.from, to: spatial.knee.to, ratio: spatial.knee.ratio }, { from: 4000, to: 8000, ratio: 3 });
  const logic = curve.workers.find((w) => w.id === 'logic');
  assert.equal(logic.knee, null, 'linear: no knee');
  assert.equal(logic.per1000Overall, 0.5);
  assert.equal(curve.workers.some((w) => w.id === 'idle'), false, 'under 0.05 ms everywhere');
  const text = formatCurve({ label: 'Test', knob: 'n' }, curve);
  assert.ok(text.includes('| spatial | 0.20 | 0.30 | 0.50 | 1.70 | 0.2143 | 4 000 -> 8 000: x3 |'), text);
});
