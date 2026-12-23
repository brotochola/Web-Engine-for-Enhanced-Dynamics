import test from 'node:test';
import assert from 'node:assert/strict';

import '../../tests/helpers/registerWebRoot.mjs';

// The ecosystem's land and soil: the same land for the same seed, closed by the sea, with room and soil for those that live
// on it; a plot that one plant holds, spends and leaves to rest; and what genes make of a body.

const { CELL, FERTILE, HEIGHT, Land, ROCK, SEA, makeLand } = await import('../ecosystemScene/land.js');
const { GENE_RULES, SOIL_RULES } = await import('../ecosystemScene/rules.js');
const { Soil, feed, leavePlot, plotAt, richness, setSpent, spentAt, takePlot } = await import('../ecosystemScene/soil.js');
const G = await import('../ecosystemScene/genes.js');
const { animalBody, animalFounder } = await import('../ecosystemScene/animalBody.js');
const { plantBody, suits } = await import('../ecosystemScene/plantBody.js');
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

/** `count` genomes of `genes` numbers, one after another. */
function genomes(count, genes) {
  const all = new Uint8Array(count * genes);
  const one = new Uint8Array(genes);
  for (let k = 0; k < count; k++) all.set(G.founder(k, 3, one), k * genes);
  return all;
}

test('the same genome makes the same body, wherever it is kept; and near genomes make near bodies', () => {
  const all = genomes(400, G.ANIMAL_GENES);
  let near = 0;
  let far = 0;
  for (let k = 0; k < 399; k++) {
    const row = k * G.ANIMAL_GENES;
    const mine = { ...animalBody(all, row, {}) };
    const copy = all.slice(row, row + G.ANIMAL_GENES);
    assert.deepEqual({ ...animalBody(copy, 0, {}) }, mine);
    copy[k % G.ANIMAL_GENES] = Math.min(255, copy[k % G.ANIMAL_GENES] + 12);
    near += Math.abs(animalBody(copy, 0, {}).speed - mine.speed);
    far += Math.abs(animalBody(all, row + G.ANIMAL_GENES, {}).speed - mine.speed);
  }
  assert.ok(near * 8 < far, `${near} against ${far}`);
});

test('no animal is good at everything: what they share is one budget', () => {
  const all = genomes(2000, G.ANIMAL_GENES);
  for (let k = 0; k < 2000; k++) {
    const body = animalBody(all, k * G.ANIMAL_GENES, {});
    const good = [(body.digests - 0.35) / 0.65, body.resists, body.old / 260 - 0.5];
    assert.ok(good.reduce((a, b) => a + b) <= 3 + 1e-6);
    assert.ok(body.radius >= 3.5 && body.radius <= 11 && body.speed > 5 && body.speed < 91, JSON.stringify(body));
  }
});

test('leaves or meat: nobody lives well on both, and the start has some of each', () => {
  const all = genomes(2000, G.ANIMAL_GENES);
  let hunters = 0;
  for (let k = 0; k < 2000; k++) {
    const { leaves, meat, digests, hunts } = animalBody(all, k * G.ANIMAL_GENES, {});
    assert.ok(leaves + meat <= digests + 1e-6, `${leaves} of leaves and ${meat} of meat`);
    hunters += hunts;
  }
  assert.ok(hunters > 100 && hunters < 1900, `${hunters} hunters of 2000`);
  const genome = new Uint8Array(G.ANIMAL_GENES);
  for (let kind = 0; kind < GENE_RULES.animals; kind++) {
    const { hunts } = animalBody(animalFounder(kind, genome), 0, {});
    assert.equal(hunts, kind < GENE_RULES.hunters ? 1 : 0, `species ${kind}`);
    const first = genome.slice();
    assert.deepEqual(animalFounder(kind, genome.fill(0)), first);
  }
});

test('a child has each gene from one parent or the other, and stays of their species', () => {
  const all = genomes(2, G.PLANT_GENES);
  const child = G.cross(all, 0, all, G.PLANT_GENES, new Uint8Array(G.PLANT_GENES));
  child.forEach((gene, g) => assert.ok(gene === all[g] || gene === all[G.PLANT_GENES + g]));
  assert.equal(G.apart(all, 0, all, 0, G.PLANT_GENES), 0);
  assert.ok(G.apart(all, 0, all, G.PLANT_GENES, G.PLANT_GENES) > GENE_RULES.species);
  for (let k = 0; k < 200; k++) {
    const young = G.mutate(all.slice(0, G.PLANT_GENES));
    assert.ok(G.apart(young, 0, all, 0, G.PLANT_GENES) < GENE_RULES.species);
  }
});

test('a plant grows best in its own climate, and one that stands many is never at its best', () => {
  Land.cells.fill(128);
  const at = { wet: 128 / 255, warm: 128 / 255 };
  const narrow = { ...at, breadth: 0.08, best: 1.38 };
  const wide = { ...at, breadth: 0.32, best: 0.62 };
  assert.ok(suits(narrow, 100, 100) > suits(wide, 100, 100));
  Land.cells.fill(200);
  assert.ok(suits(narrow, 100, 100) < suits(wide, 100, 100));
  const body = plantBody(genomes(1, G.PLANT_GENES), 0, {});
  assert.ok(body.seeds >= 1 && body.seeds <= 4 && body.seedLife > 0);
});

test('animals decide every 10 frames and plants every 200, and the scene lets them', () => {
  const classes = Object.fromEntries(EcosystemScene.entities.map(([Class]) => [Class.name, Class]));
  assert.equal(classes.Animal.tickInterval, 10);
  assert.equal(classes.Plant.tickInterval, 200);
  assert.equal(EcosystemScene.config.logic.staggeredUpdates, true);
  assert.equal(EcosystemScene.config.worldWidth % CELL, 0);
});
