import test from 'node:test';
import assert from 'node:assert/strict';

import '../../tests/helpers/registerWebRoot.mjs';

// The ecosystem's land, as its workers make it: the same bytes whoever makes which rows, closed by the sea, with room and
// soil for the ones that live on it.

const { CELL, FERTILE, HEIGHT, ROCK, SEA, curveAt, makeLand } = await import('../ecosystemScene/land.js');
const { EcosystemScene } = await import('../ecosystemScene/ecosystemScene.js');

const SIDE = 512;
const whole = new Uint8Array(SIDE * SIDE * 4);
makeLand(whole, SIDE, 0, SIDE, 7);

test('the land is the same whoever makes which rows, and another seed makes another', () => {
  const inParts = new Uint8Array(whole.length);
  for (const [from, to] of [[300, SIDE], [0, 100], [100, 300]]) makeLand(inParts, SIDE, from, to, 7);
  assert.deepEqual(inParts, whole);
  const other = new Uint8Array(SIDE * 40 * 4);
  makeLand(other, SIDE, 0, 40, 8);
  assert.notDeepEqual(other, whole.slice(0, other.length));
});

test('the sea closes the world on every side', () => {
  for (let k = 0; k < SIDE; k++) {
    for (const cell of [k, (SIDE - 1) * SIDE + k, k * SIDE, k * SIDE + SIDE - 1]) {
      assert.ok(whole[cell * 4 + HEIGHT] < SEA, `cell ${cell} is dry`);
    }
  }
});

test('things grow on dry land only, and there is enough of it', () => {
  let dry = 0;
  let green = 0;
  for (let cell = 0; cell < SIDE * SIDE; cell++) {
    const height = whole[cell * 4 + HEIGHT];
    const stands = height >= SEA && height < ROCK;
    if (stands) dry++;
    if (whole[cell * 4 + FERTILE] > 80) green++;
    if (!stands) assert.equal(whole[cell * 4 + FERTILE], 0, `cell ${cell} is fertile under water or on rock`);
  }
  assert.ok(dry > SIDE * SIDE * 0.25, `${dry} dry cells`);
  assert.ok(green > SIDE * SIDE * 0.08, `${green} fertile cells`);
});

test('the curve gives every cell a place of its own, a square of cells after another', () => {
  const seen = new Set();
  for (let r = 0; r < 32; r++) for (let c = 0; c < 32; c++) seen.add(curveAt(c, r));
  assert.equal(seen.size, 32 * 32);
  assert.equal(Math.max(...seen), 32 * 32 - 1);
});

test('animals decide every 10 frames and plants every 20, and the scene lets them', () => {
  const intervals = Object.fromEntries(EcosystemScene.entities.map(([Class]) => [Class.name, Class.tickInterval]));
  assert.equal(intervals.Animal, 10);
  assert.equal(intervals.Plant, 20);
  assert.equal(EcosystemScene.config.logic.staggeredUpdates, true);
  assert.equal(EcosystemScene.config.worldWidth % CELL, 0);
});
