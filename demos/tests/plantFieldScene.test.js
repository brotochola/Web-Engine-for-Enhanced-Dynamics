import test from 'node:test';
import assert from 'node:assert/strict';

import '../../tests/helpers/registerWebRoot.mjs';

// The Plant Field demo: its plots, and a soil that keeps what it is given.

const { K, N, OLD_K, OLD_N, OLD_P, P, PH, SOIL_NUMBERS, age, freeP, take } = await import('../plantFieldScene/soil.js');
const F = await import('../plantFieldScene/field.js');

const sum = (soil) => soil[N] + soil[OLD_N] + soil[P] + soil[OLD_P] + soil[K] + soil[OLD_K];

test('what rots goes to the soil: but for the little that the rain and the rock move, nothing is made or lost', () => {
  const soil = new Float32Array(SOIL_NUMBERS);
  [soil[OLD_N], soil[OLD_P], soil[OLD_K], soil[PH]] = [0.4, 0.3, 0.2, 6.5];
  const before = sum(soil);
  for (let k = 0; k < 120; k++) age(soil, 0, 1 / 60, 6.5, 0);
  assert.ok(soil[N] > 0.25 && soil[P] > 0.2 && soil[K] > 0.13, `${soil}`);
  assert.ok(Math.abs(sum(soil) - before) < 0.09, `${before} became ${sum(soil)}`);
});

test('a plant gets what there is, and no more', () => {
  const soil = new Float32Array(SOIL_NUMBERS);
  soil[P] = 0.1;
  assert.ok(Math.abs(take(soil, 0, P, 0.04) - 0.04) < 1e-6);
  assert.ok(Math.abs(take(soil, 0, P, 1) - 0.06) < 1e-6);
  assert.ok(Math.abs(soil[P]) < 1e-6);
  assert.equal(take(soil, 0, P, 1), 0);
});

test('beans sour their soil, and it goes back to its rock once they are gone', () => {
  const soil = new Float32Array(SOIL_NUMBERS);
  soil[PH] = 6.8;
  for (let k = 0; k < 240; k++) age(soil, 0, 1 / 60, 6.8, 0.7);
  const sour = soil[PH];
  assert.ok(sour < 6 && sour > 3.8, `pH ${sour}`);
  for (let k = 0; k < 60 * 30; k++) age(soil, 0, 1 / 60, 6.8, 0);
  assert.ok(Math.abs(soil[PH] - 6.8) < 0.15, `pH ${soil[PH]}`);
});

test('a sour or a limy soil holds its phosphorus', () => {
  assert.ok(freeP(6.5) > 0.99);
  assert.ok(freeP(4.8) < 0.3 && freeP(8.2) < 0.3);
});

test('each plot is found from where its plant stands', () => {
  for (let plot = 0; plot < F.PLOTS; plot += 97) assert.equal(F.plotAt(F.plotX(plot), F.plotY(plot)), plot);
  assert.equal(F.plotAt(-5, 100), -1);
  assert.equal(F.plotAt(100, F.WORLD_H + 5), -1);
});

test('a seed stays on the field', () => {
  for (let k = 0; k < 2000; k++) {
    const to = F.near(k % F.PLOTS, 3, Math.random);
    assert.ok(to >= -1 && to < F.PLOTS);
  }
});
