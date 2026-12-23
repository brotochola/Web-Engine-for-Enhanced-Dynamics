import test from 'node:test';
import assert from 'node:assert/strict';

import '../../tests/helpers/registerWebRoot.mjs';

// The ecosystem's land and soil: the same land for the same seed, closed by the sea, with room and soil for those that live
// on it; and a plot that one plant holds, spends and leaves to rest.

const { CELL, FERTILE, HEIGHT, Land, ROCK, SEA, makeLand } = await import('../ecosystemScene/land.js');
const { SOIL_RULES } = await import('../ecosystemScene/rules.js');
const { Soil, feed, leavePlot, plotAt, richness, setSpent, spentAt, takePlot } = await import('../ecosystemScene/soil.js');
const { EcosystemScene } = await import('../ecosystemScene/ecosystemScene.js');

const SIDE = 512;
const whole = new Uint8Array(SIDE * SIDE * 4);
makeLand(whole, SIDE, 7);

test('a seed makes the same land every time, and another seed another land', () => {
  const again = new Uint8Array(whole.length);
  makeLand(again, SIDE, 7);
  assert.deepEqual(again, whole);
  makeLand(again, SIDE, 8);
  assert.notDeepEqual(again, whole);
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

/** Binds the shared memory the scene would: plain arrays, and mailboxes over one. */
function bind(Class) {
  for (const [key, { type, length, mailbox }] of Object.entries(Class.schema)) {
    const view = new type(length);
    Class[key] = !mailbox ? view : {
      view,
      load: (i = 0) => view[i],
      store: (v, i = 0) => { view[i] = v; },
      compareExchange: (was, now, i = 0) => {
        const had = view[i];
        if (had === was) view[i] = now;
        return had;
      },
    };
  }
}

test('one plant holds a plot; bare, the plot rests and comes back, and the clock may go round', () => {
  bind(Land);
  bind(Soil);
  Land.cells.fill(255);
  const plot = plotAt(1000, 2000);
  assert.equal(richness(plot), 1);
  assert.equal(takePlot(plot, 10), true);
  assert.equal(takePlot(plot, 10), false, 'another one took it');
  setSpent(plot, 0.8, 100);
  assert.ok(Math.abs(spentAt(plot, 100 + SOIL_RULES.renewsIn) - 0.8) < 1e-3, 'it came back under a plant');
  feed(plot, 0.5, 100);
  assert.ok(Math.abs(spentAt(plot, 100) - 0.8) < 1e-3, 'dung fed a plot that is taken');
  leavePlot(plot);
  assert.ok(Math.abs(spentAt(plot, 100 + SOIL_RULES.renewsIn / 2) - 0.3) < 1e-3);
  assert.equal(spentAt(plot, 100 + SOIL_RULES.renewsIn), 0);
  feed(plot, 0.5, 100);
  assert.ok(Math.abs(spentAt(plot, 100) - 0.3) < 1e-3);
  // The second is kept in 16 bits.
  setSpent(plot, 0.8, 65530);
  assert.ok(spentAt(plot, 65536) > 0.7);
  assert.equal(plotAt(-1, 5), -1);
});

test('animals decide every 10 frames and plants every 200, and the scene lets them', () => {
  const classes = Object.fromEntries(EcosystemScene.entities.map(([Class]) => [Class.name, Class]));
  assert.equal(classes.Animal.tickInterval, 10);
  assert.equal(classes.Plant.tickInterval, 200);
  assert.equal(EcosystemScene.config.logic.staggeredUpdates, true);
  assert.equal(EcosystemScene.config.worldWidth % CELL, 0);
});
