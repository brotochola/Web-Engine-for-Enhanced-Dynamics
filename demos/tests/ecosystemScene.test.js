import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import '../../tests/helpers/registerWebRoot.mjs';

// The ecosystem's land and soil: the same land for the same seed, closed by the sea, with room and soil for those that live on
// it; a plot that one plant holds; a soil that keeps what it is given; and species that are what their cards say.

const { CELL, FERTILE, FRESH, HEIGHT, Land, ROCK, SEA, WARM, WET, landMaker, makeLand, walkable } = await import('../ecosystemScene/land.js');
const { GENE_RULES } = await import('../ecosystemScene/rules.js');
const S = await import('../ecosystemScene/soil.js');
const { FIXING_SOURS, K, N, NUMBERS, OLD_K, OLD_N, OLD_P, P, PH, ROCK: ROCK_PH, age, freeP, take } = await import('../ecosystemScene/nutrients.js');
const G = await import('../ecosystemScene/genes.js');
const { FLORA } = await import('../ecosystemScene/herbarium.js');
const { GENES, bodyOf, mutate, typical } = await import('../ecosystemScene/species.js');
const { MOST_FRUITS, PICTURES, STAGES } = await import('../ecosystemScene/flora.js');
const { FAUNA, animalBody } = await import('../ecosystemScene/fauna.js');
const { DOES } = await import('../ecosystemScene/animal.js');
const PL = await import('../ecosystemScene/plant.js');
const { Clock } = await import('../ecosystemScene/clock.js');
const { groundOf, showsOn } = await import('../ecosystemScene/cover.js');
const { DRY, OPEN, SHALLOW, riversOf } = await import('../ecosystemScene/rivers.js');
const CH = await import('../ecosystemScene/changes.js');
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
    const view = new type(length ?? 1);
    Class[key] = !mailbox ? view : {
      view,
      load: (i = 0) => view[i],
      store: (v, i = 0) => { view[i] = v; },
      add: (v, i = 0) => { view[i] += v; },
      compareExchange: (was, now, i = 0) => {
        const had = view[i];
        if (had === was) view[i] = now;
        return had;
      },
    };
  }
}

test('one plant holds a plot, and the plot is found from where the plant stands', () => {
  bind(Land);
  bind(S.Soil);
  Land.cells.fill(150);
  const plot = S.plotAt(1000, 2000);
  assert.equal(S.takePlot(plot), true);
  assert.equal(S.takePlot(plot), false, 'another one took it');
  assert.equal(S.plantOn(plot), -1, 'nobody stands there yet');
  S.standOn(plot, 0);
  assert.equal(S.plantOn(plot), 0);
  S.leavePlot(plot);
  assert.equal(S.plantOn(plot), -1);
  for (let k = 0; k < S.PLOTS; k += 131) assert.equal(S.plotAt(S.plotX(k), S.plotY(k)), k);
  assert.equal(S.plotAt(-1, 5), -1);
});

const sum = (soil) => soil[N] + soil[OLD_N] + soil[P] + soil[OLD_P] + soil[K] + soil[OLD_K];

test('what rots goes to the soil: but for the little that the rain and the rock move, nothing is made or lost', () => {
  const soil = new Float32Array(NUMBERS);
  [soil[OLD_N], soil[OLD_P], soil[OLD_K], soil[PH], soil[ROCK_PH]] = [0.4, 0.3, 0.2, 6.5, 6.5];
  const before = sum(soil);
  for (let k = 0; k < 120; k++) age(soil, 0, 1 / 60, 0.5, 0);
  assert.ok(soil[N] > 0.25 && soil[P] > 0.2 && soil[K] > 0.13, `${soil}`);
  assert.ok(Math.abs(sum(soil) - before) < 0.09, `${before} became ${sum(soil)}`);
});

test('a plant gets what there is, and no more', () => {
  const soil = new Float32Array(NUMBERS);
  soil[P] = 0.1;
  assert.ok(Math.abs(take(soil, 0, P, 0.04) - 0.04) < 1e-6);
  assert.ok(Math.abs(take(soil, 0, P, 1) - 0.06) < 1e-6);
  assert.equal(take(soil, 0, P, 1), 0);
});

test('one that lives off the air sours its soil, and it goes back to its rock once it is gone', () => {
  const soil = new Float32Array(NUMBERS);
  soil[PH] = soil[ROCK_PH] = 6.8;
  for (let k = 0; k < 240; k++) age(soil, 0, 1 / 60, 0.5, 0.7 * FIXING_SOURS);
  const sour = soil[PH];
  assert.ok(sour < 6 && sour > 3.8, `pH ${sour}`);
  for (let k = 0; k < 60 * 30; k++) age(soil, 0, 1 / 60, 0.5, 0);
  assert.ok(Math.abs(soil[PH] - 6.8) < 0.15, `pH ${soil[PH]}`);
});

test('a sour or a limy soil holds its phosphorus', () => {
  assert.ok(freeP(6.5) > 0.99);
  assert.ok(freeP(4.8) < 0.3 && freeP(8.2) < 0.3);
});

test('a seed lies on a plot its species can have, and waits there', () => {
  bind(S.Soil);
  Land.cells.fill(150);
  const reed = FLORA.findIndex(({ shore }) => shore);
  const grass = FLORA.findIndex(({ picture }) => picture === 'grass');
  const genes = new Uint8Array(GENES).fill(9);
  S.dropSeed(50, reed, genes, 0, 2, 3, () => 0.9);
  assert.equal(S.Soil.seed[50], 0, 'a reed far from the water');
  S.dropSeed(50, grass, genes, 0, 2, 3, () => 0.9);
  assert.equal(S.Soil.seed[50], grass + 1);
  assert.equal(S.Soil.seedLine[50], 3);
  assert.deepEqual([...S.Soil.seedGenes.subarray(50 * GENES, 51 * GENES)], [...genes]);
});

test('a tree shades the plots round it, and the shade goes when the tree does', () => {
  bind(S.Soil);
  const plot = 40 * S.PLOT_SIDE + 40;
  S.castShade(plot, 200);
  assert.equal(S.Soil.shade[plot], 0);
  assert.equal(S.Soil.shade[plot + 1], 200);
  assert.equal(S.Soil.shade[plot - S.PLOT_SIDE - 1], 200);
  for (let k = 0; k < 30; k++) S.dim(plot + 1);
  assert.equal(S.Soil.shade[plot + 1], 0);
});

test('every species has the same traits, in the order that mixes them, with the typical value between the least and the most', () => {
  for (const all of [FLORA, FAUNA]) {
    const names = Object.keys(all[0].traits);
    for (const { name, traits } of all) {
      assert.deepEqual(Object.keys(traits), names, name);
      for (const [trait, [middle, least, most]] of Object.entries(traits)) assert.ok(least <= middle && middle <= most, `${name}: ${trait}`);
    }
  }
});

test('mutations never take a plant or an animal off the card of its species', () => {
  const rng = Math.random;
  for (const species of [...FLORA, ...FAUNA]) {
    const genes = typical(new Uint8Array(species.genes ?? GENES));
    for (let k = 0; k < 200; k++) {
      const body = bodyOf(species, mutate(genes, 0.6, rng), 0, {});
      for (const [trait, [, least, most]] of Object.entries(species.traits)) {
        assert.ok(body[trait] >= least - 1e-6 && body[trait] <= most + 1e-6, `${species.name}: ${trait} ${body[trait]}`);
      }
    }
  }
});

test('a child has each gene from one parent or the other; two lines apart for long are too far to breed', () => {
  const all = new Uint8Array(GENES * 2);
  for (let g = 0; g < all.length; g++) all[g] = Math.floor(Math.random() * 256);
  const child = G.cross(all, 0, all, GENES, new Uint8Array(GENES));
  child.forEach((gene, g) => assert.ok(gene === all[g] || gene === all[GENES + g]));
  assert.equal(G.apart(all, 0, all, 0, GENES), 0);
  assert.ok(G.apart(all, 0, all, GENES, GENES) > GENE_RULES.apart);
});

test('there is a picture for each stage of each species, and for each number of fruits', () => {
  const { frames, animations } = JSON.parse(readFileSync(new URL('../ecosystemScene/img/flora.json', import.meta.url)));
  assert.equal(PICTURES.length, FLORA.length);
  for (const [k, names] of PICTURES.entries()) {
    // Those that shed their leaves have others for the autumn and for the winter.
    assert.equal(names.length, STAGES + MOST_FRUITS * 2 + (FLORA[k].sheds === undefined ? 0 : STAGES));
    for (const name of names) assert.ok(animations[name.replace('flora_', '')], name);
  }
  for (const { w, h } of Object.values(frames).map(({ frame }) => frame)) assert.ok(w > 0 && h > 0);
  for (const { hang, bears, name } of FLORA) assert.equal(bears === null ? 0 : hang.length, bears === null ? 0 : MOST_FRUITS, name);
  for (const { blossom = 'flower' } of FLORA) assert.ok(frames[blossom], blossom);
});

test('a big animal burns more than a small one, but less a kilo; and one that is better at all costs more to keep', () => {
  const [rabbit, fox] = FAUNA.map((card, kind) => animalBody(kind, typical(new Uint8Array(card.genes)), 0, {}));
  assert.ok(fox.burns > rabbit.burns);
  assert.ok(fox.burns / fox.weight < rabbit.burns / rabbit.weight);
  // With every gene in the middle it is the typical one.
  assert.ok(Math.abs(rabbit.weight - FAUNA[0].traits.weight[0]) < 0.05, `${rabbit.weight}`);
  assert.ok(Math.abs(rabbit.expense - 1) < 0.05, `${rabbit.expense}`);
  const bodies = Array.from({ length: 300 }, () => animalBody(0, mutate(typical(new Uint8Array(FAUNA[0].genes)), 0.6, Math.random), 0, {}));
  const cost = ({ speed, sight, digests }) => speed / 44 + sight / 104 + digests / 0.5;
  bodies.sort((a, b) => cost(a) - cost(b));
  const mean = (part) => part.reduce((sum, { expense }) => sum + expense, 0) / part.length;
  assert.ok(mean(bodies.slice(-100)) > mean(bodies.slice(0, 100)));
});

test('a bite takes leaves and what of the soil is in them, and leaves what the animal spares', () => {
  const { PlantState } = PL;
  const columns = { species: 0, adult: 0.35, size: 1, life: 1, holdsN: 0.4, holdsP: 0.2, holdsK: 0.1 };
  for (const [key, value] of Object.entries(columns)) PlantState[key] = Float32Array.of(value);
  const all = PL.leavesOf(0);
  assert.ok(Math.abs(PL.biteLeaves(0, all / 4, 0.2) - all / 4) < 1e-3);
  assert.ok(Math.abs(PlantState.life[0] - 0.75) < 1e-5);
  assert.ok(Math.abs(PlantState.holdsN[0] - 0.3) < 1e-5 && Math.abs(PL.bitten[0] - 0.1) < 1e-5);
  // As hungry as it is, it stops where it stops.
  PL.biteLeaves(0, all * 5, 0.2);
  assert.ok(Math.abs(PlantState.life[0] - 0.2) < 1e-5);
  assert.ok(PL.biteLeaves(0, all, 0.2) < 1e-3);
});

test('who gets to what: a grown tree is for those that reach it, and for them only its lowest leaves; heads of seeds, for those that peck', () => {
  const { PlantState } = PL;
  const index = (name) => FLORA.findIndex((card) => card.name === name);
  const by = (name) => FAUNA.find((card) => card.name === name).eats;
  const put = (columns) => { for (const [key, value] of Object.entries(columns)) PlantState[key] = Float32Array.of(value); };
  put({ species: index('Oak'), life: 1, hangs: 0, taken: 0, ripe: 0, dies: 0, poison: 0.8 });
  assert.equal(PL.outOfReach(0, by('Rabbit')), 1);
  assert.ok(PL.outOfReach(0, by('Deer')) < 1);
  put({ species: index('Grass'), hangs: 2, ripe: 1 });
  assert.equal(PL.outOfReach(0, by('Rabbit')), 0);
  assert.equal(PL.offers(0, by('Rabbit')), false);
  assert.equal(PL.offers(0, by('Thrush')), true);
  assert.ok(PL.digestible(0, by('Sheep')) > PL.digestible(0, by('Rabbit')));
  // The poison of a mushroom is in what is eaten of it.
  const inGrass = PL.fruitPoison(0);
  put({ species: index('Mushroom') });
  assert.ok(PL.fruitPoison(0) > inGrass * 3);
});

test('a mushroom makes what is dead round it rot sooner, and nothing is lost', () => {
  bind(S.Soil);
  const plot = 30 * S.PLOT_SIDE + 30;
  S.feed(plot, 0.2, 0.1, 0.1);
  S.feed(plot + 1, 0.2, 0, 0);
  S.feed(plot + 2, 0.2, 0, 0);
  const { ground } = S.Soil;
  assert.ok(Math.abs(S.recycle(plot, 0.5) - 0.6) < 1e-5);
  assert.ok(Math.abs(ground[plot * NUMBERS + N] - 0.1) < 1e-6 && Math.abs(ground[plot * NUMBERS + OLD_N] - 0.1) < 1e-6);
  assert.ok(Math.abs(ground[(plot + 1) * NUMBERS + N] - 0.1) < 1e-6);
  assert.equal(ground[(plot + 2) * NUMBERS + N], 0, 'two plots off is too far');
});

test('one that calls is heard by the nearest squares first, from as far as it is asked, and not by those it does not suit', async () => {
  const { Calls, call, heard } = await import('../ecosystemScene/calls.js');
  const { Transform } = WEED;
  bind(Calls);
  const was = [Transform.x, Transform.y, Transform.active];
  [Transform.x, Transform.y] = [Float32Array.of(5000, 6200, 9000), Float32Array.of(5000, 5000, 5000)];
  Transform.active = Uint8Array.of(1, 1, 1);
  for (const i of [0, 1, 2]) call(i, 3, Transform.x[i], Transform.y[i], true);
  const from = (rings, fits) => heard(Calls.courts, 3, 5000, 5000, rings, fits);
  assert.equal(from(7, (j) => j !== 0), 1);
  assert.equal(from(1, (j) => j !== 0), -1, 'too far');
  assert.equal(from(9, (j) => j === 2), 2);
  assert.equal(heard(Calls.courts, 4, 5000, 5000, 9, () => true), -1, 'of another species');
  Transform.active[1] = 0;
  assert.equal(from(9, (j) => j !== 0), 2, 'one that is gone');
  [Transform.x, Transform.y, Transform.active] = was;
});

const O = await import('../ecosystemScene/options.js');

test('every option starts within its limits, and so does every world the menu offers, by chance or not', () => {
  assert.equal(new Set(O.OPTIONS.map(({ key }) => key)).size, O.OPTIONS.length, 'two with one name');
  const within = (world, name) => O.OPTIONS.forEach(({ key, least, most }) => {
    assert.ok(world[key] >= least && world[key] <= most, `${name}: ${key} ${world[key]}`);
  });
  within(O.fromUrl(), 'as usual');
  for (const preset of O.PRESETS) {
    for (const key of Object.keys(preset.set ?? {})) assert.ok(O.OPTIONS.some((option) => option.key === key), `${preset.name}: ${key}`);
    for (let k = 0; k < (preset.any ? 40 : 1); k++) within(O.worldOf(preset, 3, Math.random), preset.name);
  }
});

test('the workers are told how many there are of each', () => {
  bind(O.Start);
  O.writeStart({ ...O.fromUrl(), bears: 7, 'apple-trees': 1, growth: 1.5 });
  assert.equal(O.Start.animals[FAUNA.findIndex(({ name }) => name === 'Bear')], 7);
  assert.equal(O.Start.plants[FLORA.findIndex(({ name }) => name === 'Apple tree')], 1);
  assert.equal(O.Start.growth[0], 1.5);
});

test('a higher sea leaves less land, and by parts or in a sketch it is the same land', () => {
  const dry = (cells) => cells.reduce((sum, v, k) => sum + (k % 4 === HEIGHT && v >= SEA ? 1 : 0), 0);
  const make = (options, every) => {
    const cells = new Uint8Array(whole.length);
    makeLand(cells, SIDE, 7, options, every);
    return cells;
  };
  assert.ok(dry(make({ water: 0.2 })) < dry(whole) * 0.95);
  const sketch = make({}, 4);
  for (const cell of [0, 200 * SIDE + 120, 300 * SIDE + 64]) assert.deepEqual([...sketch.subarray(cell * 4, cell * 4 + 4)], [...whole.subarray(cell * 4, cell * 4 + 4)]);
  assert.ok(Math.abs(dry(sketch) / dry(whole) - 1) < 0.05);
  const parts = new Uint8Array(whole.length);
  const maker = landMaker(parts, SIDE, 7);
  for (let r = 0; r < SIDE; r += 128) maker(r, r + 128);
  assert.deepEqual(parts, whole);
});

test('a poor soil has what it is said to have, of what it would', () => {
  makeLand(Land.cells = new Uint8Array(S.PLOTS * 16), S.PLOT_SIDE * 2, 7);
  const usual = new Float32Array(S.PLOTS * NUMBERS);
  const poor = new Float32Array(S.PLOTS * NUMBERS);
  S.makeSoil(usual, 7);
  S.makeSoil(poor, 7, { nitrogen: 0.1, organic: 0 });
  const plot = Array.from({ length: S.PLOTS }, (_, k) => k).find((k) => S.grows(k) && usual[k * NUMBERS + N] > 0.2) * NUMBERS;
  assert.ok(Math.abs(poor[plot + N] - usual[plot + N] * 0.1) < 1e-6);
  assert.equal(poor[plot + OLD_N], 0);
  assert.equal(poor[plot + P], usual[plot + P]);
});

test('there is a picture for all that an animal does, every way it faces', () => {
  const { animations } = JSON.parse(readFileSync(new URL('../ecosystemScene/img/fauna.json', import.meta.url)));
  for (const { picture, sleeps } of FAUNA) {
    for (const act of ['Still', 'Eat', 'Go']) for (const view of ['Side', 'Down', 'Up']) assert.ok(animations[`${picture}${act}${view}`], `${picture}${act}${view}`);
    if (sleeps) assert.ok(animations[`${picture}Sleep`], picture);
    assert.ok(animations[`${picture}Dead`]);
  }
  assert.equal(DOES.at(-1), 'dead');
});

test('the plants never move and think once a second, and the scene lets them', () => {
  const classes = Object.fromEntries(EcosystemScene.entities.map(([Class]) => [Class.name, Class]));
  assert.equal(classes.Plant.isStatic, true);
  assert.equal(classes.Plant.tickInterval, 60);
  assert.equal(classes.Animal.tickInterval, 10);
  assert.equal(EcosystemScene.config.logic.staggeredUpdates, true);
  assert.equal(EcosystemScene.config.worldWidth % CELL, 0);
});

test('the rain goes down to the sea, more of it the farther down, and what fills a hollow is a lake', () => {
  const side = 256;
  // A slope to the sea on the left, a valley along the middle of it, and a hole in the valley.
  const height = (c, r) => {
    const hole = Math.sqrt((c - 150) ** 2 + (r - 128) ** 2) < 12 ? 8 : 0;
    return Math.min(190, 80 + c * 0.35 + Math.abs(r - 128) * 0.25 - hole);
  };
  const make = (much) => riversOf(side, height, () => 0.6, much, () => 0.5);
  const { water } = make(1);
  const plots = side / 2;
  const row = (c) => Array.from({ length: plots }, (_, r) => water[r * plots + c]);
  // From where the slope leaves the water to the hole, there is water in the valley.
  for (let c = 26; c < 70; c++) assert.ok(row(c).some((v) => v !== DRY), `no water at column ${c}`);
  assert.equal(water[64 * plots + 75], OPEN, 'the hole is a lake');
  const count = (all) => all.reduce((sum, v) => sum + (v === DRY ? 0 : 1), 0);
  assert.ok(count(make(3).water) > count(water));
  assert.equal(count(make(0).water), 0);
});

test('from wherever there is fresh water to be had, each step of the way is on dry land and nearer to it', () => {
  makeLand(Land.cells = new Uint8Array(S.PLOTS * 16), S.PLOT_SIDE * 2, 7);
  assert.equal(S.findWater(), true);
  let far = 0;
  for (let plot = 5; plot < S.PLOTS; plot += 211) {
    const off = S.Soil.waterFar[plot];
    if (S.Soil.toWater[plot] === 0 || off === 0) continue;
    far = Math.max(far, off);
    const next = S.towardsWater(plot, 1);
    assert.ok(S.Soil.waterFar[next] < off || off === 254, `${plot} goes to ${next}`);
    const there = S.towardsWater(plot, 400);
    assert.ok(off > 250 || S.freshAt(there), `${plot} ends at ${there}`);
  }
  assert.ok(far > 10);
});

test('nobody walks on a deep river, but over its ice', () => {
  bind(Clock);
  Land.cells.fill(150);
  Clock.warmer[0] = 0;
  const at = 4 * (40 * S.PLOT_SIDE * 2 + 40);
  Land.cells[at + HEIGHT] = SEA - 1;
  Land.cells[at + WET] = FRESH;
  Land.cells[at + WARM] = 100;
  const [x, y] = [40.5 * CELL, 40.5 * CELL];
  assert.equal(walkable(x, y), false);
  Clock.warmer[0] = -0.3;
  assert.equal(walkable(x, y), true);
  Clock.warmer[0] = 0;
  Land.cells[at + HEIGHT] = SEA;
  assert.equal(walkable(x, y), true, 'shallow');
});

test('a coat like the ground hides who wears it: white on the snow, and there only', () => {
  Land.cells.fill(150);
  const like = (ground) => [...ground].reduce((all, c) => all * 256 + Math.min(255, Math.round(c * 320)), 0);
  Clock.warmer[0] = -1;
  const white = 0xf6f7fb;
  const snow = showsOn(3000, white);
  Clock.warmer[0] = 0;
  assert.ok(snow < showsOn(3000, white) * 0.7, 'white shows where there is no snow');
  const same = showsOn(3000, like(groundOf(3000)));
  assert.ok(same < 0.35, `${same}`);
  Clock.warmer[0] = -1;
  assert.ok(showsOn(3000, 0x5a4030) > snow * 1.5);
  Clock.warmer[0] = 0;
});

test('of what has changed in a species, the panel tells the most of it first', () => {
  const [{ card, traits }] = CH.KINDS;
  const usual = { traits: Object.fromEntries(Object.keys(traits).map((t) => [t, card.traits[t][0]])) };
  const now = { traits: { ...usual.traits, weight: card.traits.weight[2], coat: card.traits.coat[0] - 0.05 } };
  const [first, second, third] = CH.changes(0, usual, now);
  assert.equal(first.words, 'bigger');
  assert.equal(first.is, '3.6 kg');
  assert.equal(second.words, 'thinner coats');
  assert.equal(third.much, 0);
  // Every species has all the traits that are told of it.
  for (const { card: { name, traits: has }, traits: told } of CH.KINDS) for (const t in told) assert.ok(has[t], `${name}: ${t}`);
});

test('a land of another size keeps how many there are of the plants that were chosen', () => {
  globalThis.location = { href: 'http://here/demos/?scene=ecosystem' };
  const world = O.worldOf(O.PRESETS.find(({ name }) => name === 'One tree'), 7, Math.random);
  const url = new URL(O.urlOf(world, [1, 2], 2048));
  assert.equal(url.searchParams.get('apple-trees'), '1');
  assert.equal(url.searchParams.get('oaks'), '0');
  assert.equal(new URL(O.urlOf(O.worldOf({ set: {} }, 7, Math.random), null, 2048)).searchParams.has('oaks'), false);
  delete globalThis.location;
});

test('a species is two kinds when it falls in two groups that hardly breed with each other, and not before', async () => {
  const { split } = await import('../ecosystemScene/kinds.js');
  // Each one a place on a line: how far apart two are is how far their genomes are.
  const at = (places) => (a, b) => Math.abs(places[a] - places[b]);
  const spread = (from, many) => Array.from({ length: many }, (_, k) => from + (k % 5) * 0.02);
  const two = [...spread(0, 20), ...spread(0.4, 12)];
  const group = split(two.length, at(two), 0.17);
  assert.deepEqual(group.map((g) => g === group[0]), two.map((v) => v < 0.2));
  // One alike, one that goes little by little from an end to the other, and one with a few odd ones.
  for (const one of [spread(0, 30), Array.from({ length: 40 }, (_, k) => k * 0.01), [...spread(0, 30), 0.5, 0.5]]) assert.equal(split(one.length, at(one), 0.17), null);
});

test('who swims and who climbs go where the rest do not, and the rest leave them alone there', async () => {
  const { climbable, swimmable } = await import('../ecosystemScene/land.js');
  Land.cells.fill(150);
  const side = S.PLOT_SIDE * 2;
  const put = (col, row, height, wet) => {
    for (const [c, r] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const at = ((row * 2 + r) * side + col * 2 + c) * 4;
      Land.cells[at + HEIGHT] = height;
      Land.cells[at + WET] = wet;
    }
    return row * S.PLOT_SIDE + col;
  };
  const middle = (plot) => [((plot % S.PLOT_SIDE) + 0.5) * S.PLOT, (Math.floor(plot / S.PLOT_SIDE) + 0.5) * S.PLOT];
  const lake = put(30, 30, SEA - 1, FRESH);
  const top = put(50, 30, ROCK + 4, 120);
  assert.deepEqual([walkable, swimmable, climbable].map((can) => can(...middle(lake))), [false, true, false]);
  assert.deepEqual([walkable, swimmable, climbable].map((can) => can(...middle(top))), [false, false, true]);
  assert.deepEqual([S.placeOf(lake), S.placeOf(top), S.placeOf(lake + 9)], [S.DEEP, S.STEEP, S.LEVEL]);
  const lives = Object.fromEntries(FLORA.map((card) => [card.name, [lake, top, lake + 9].map((plot) => S.has(card, plot))]));
  assert.deepEqual(lives['Water lily'], [true, false, false]);
  assert.deepEqual(lives.Juniper, [false, true, false]);
  assert.deepEqual(lives.Grass.slice(2), [true]);
});

test('the panel says what a species eats and dies of, the most of it first', async () => {
  const C = await import('../ecosystemScene/census.js');
  bind(C.Web);
  const before = CH.webNow();
  const [fox, rabbit] = ['Fox', 'Rabbit'].map((name) => FAUNA.findIndex((card) => card.name === name));
  C.eats(rabbit, C.foodOf.plant(FLORA.findIndex(({ name }) => name === 'Grass')), 300);
  C.eats(rabbit, C.foodOf.grubs, 100);
  for (let k = 0; k < 3; k++) C.ends(rabbit, fox);
  C.ends(rabbit, C.HUNGER);
  assert.deepEqual(CH.livesOff(rabbit, before, CH.webNow()), [['Eats', 'grass 75 %, worms and grubs 25 %'], ['Dies of', 'foxes 75 %, hunger 25 %']]);
  assert.deepEqual(CH.livesOff(fox, before, CH.webNow()), []);
});

test('a soil is tired of a species where there is more of it round, and where it was the last to stand', () => {
  bind(S.Soil);
  const plot = 40 * S.PLOT_SIDE + 40;
  const speciesOf = [2, 2, 5];
  assert.equal(S.tiredOf(plot, 2, speciesOf), 0);
  S.takePlot(plot + 1);
  S.standOn(plot + 1, 0);
  const one = S.tiredOf(plot, 2, speciesOf);
  S.takePlot(plot - S.PLOT_SIDE);
  S.standOn(plot - S.PLOT_SIDE, 1);
  const two = S.tiredOf(plot, 2, speciesOf);
  assert.ok(one > 0 && two > one && two < 0.5);
  assert.equal(S.tiredOf(plot, 5, speciesOf), 0, 'others do well there');
  S.Soil.was[plot] = 3;
  assert.ok(S.tiredOf(plot, 2, speciesOf) > two);
});

test('from the rock there is a way down to the water, and nobody else\'s way goes over the rock', () => {
  Land.cells.fill(150);
  const side = S.PLOT_SIDE * 2;
  const put = (plot, height, wet) => {
    const [c, r] = [(plot % S.PLOT_SIDE) * 2, Math.floor(plot / S.PLOT_SIDE) * 2];
    for (const [dc, dr] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const at = ((r + dr) * side + c + dc) * 4;
      Land.cells[at + HEIGHT] = height;
      Land.cells[at + WET] = wet;
    }
  };
  const water = 60 * S.PLOT_SIDE + 60;
  put(water, SEA + 1, FRESH);
  // A wall of rock five wide, between the water and who is thirsty.
  for (let r = 50; r <= 70; r++) for (let c = 64; c <= 68; c++) put(r * S.PLOT_SIDE + c, ROCK + 5, 120);
  assert.equal(S.findWater(), true);
  const top = 60 * S.PLOT_SIDE + 66;
  assert.equal(S.towardsWater(top, 300), water, 'from the top');
  const behind = 60 * S.PLOT_SIDE + 72;
  for (let steps = 0; steps < 60; steps++) assert.equal(S.placeOf(S.towardsWater(behind, steps)), S.LEVEL, `step ${steps} is on the rock`);
  assert.equal(S.towardsWater(behind, 300), water);
});

test('the rivers are the same whether the land was seen in a sketch before or not, and the warmth does not move them', () => {
  const cells = (options, every) => {
    const made = new Uint8Array(whole.length);
    makeLand(made, SIDE, 7, options, every);
    return made;
  };
  cells({ warmth: 0.3 }, 4);
  assert.deepEqual(cells(), whole);
  const wet = (made) => made.reduce((sum, v, k) => sum + (k % 4 === WET && v === FRESH ? 1 : 0), 0);
  assert.equal(wet(cells({ warmth: 0.3 })), wet(whole));
  assert.ok(wet(cells({ rivers: 2.5 })) > wet(whole));
  assert.equal(wet(cells({ rivers: 0 })), 0);
});

test('after a save everybody has their own genes in their new place, their plot, and whom they had in mind', async () => {
  const { Animal, AnimalState } = await import('../ecosystemScene/animal.js');
  const { Calls } = await import('../ecosystemScene/calls.js');
  const { comeBack } = await import('../ecosystemScene/comeBack.js');
  const { Plant, PlantState } = PL;
  for (const Class of [S.Soil, Calls, G.Genomes]) bind(Class);
  // Plants in places 0 to 9 and animals in 10 to 19. In each place there is somebody now who sat in another, `from`.
  const was = [Plant, Animal].map((Class) => [Class, Object.getOwnPropertyDescriptors(Class)]);
  const from = [3, 0, 7, 1, 15, 10, 11, 19];
  const places = [[0, 1, 2, 3], [10, 11, 12, 13]];
  [Plant.startIndex, Plant.endIndex, Animal.startIndex, Animal.endIndex] = [0, 10, 10, 20];
  [Plant.getAllActive, Animal.getAllActive] = places.map((all) => () => Int32Array.from(all));
  const { plants, animals, seeds } = G.Genomes;
  for (let row = 0; row < 10; row++) {
    plants.fill(row, row * G.PLANT_GENES, (row + 1) * G.PLANT_GENES);
    animals.fill(row + 10, row * G.ANIMAL_GENES, (row + 1) * G.ANIMAL_GENES);
    seeds.fill(row + 100, row * G.PLANT_GENES, (row + 1) * G.PLANT_GENES);
  }
  for (const State of [PlantState, AnimalState]) State.seat = new Int32Array(20);
  places.flat().forEach((i, k) => { (i < 10 ? PlantState : AnimalState).seat[i] = from[k]; });
  PlantState.plot = Int32Array.from({ length: 20 }, (_, i) => 100 + i);
  PlantState.look = new Uint8Array(20).fill(3);
  [AnimalState.mother, AnimalState.foe, AnimalState.food] = [0, 1, 2].map(() => new Int32Array(20).fill(-1));
  // The one now in 10 was the child of the one that sat in 19, was struck by one that is gone, and goes for the plant that sat in 7.
  [AnimalState.mother[10], AnimalState.foe[10], AnimalState.food[10]] = [19, 14, 7];
  S.standOn(500, 8);
  Calls.is[4] = 12;

  comeBack();
  places[0].forEach((i, k) => {
    assert.equal(plants[i * G.PLANT_GENES + 5], from[k], `the genes of plant ${i}`);
    assert.equal(S.plantOn(100 + i), i);
  });
  places[1].forEach((i, k) => {
    assert.equal(animals[(i - 10) * G.ANIMAL_GENES + 5], from[k + 4], `the genes of animal ${i}`);
    assert.equal(seeds[(i - 10) * G.PLANT_GENES + 5], from[k + 4] + 90, `the seeds of animal ${i}`);
  });
  assert.deepEqual([AnimalState.mother[10], AnimalState.foe[10], AnimalState.food[10], AnimalState.food[11]], [13, -1, 2, -1]);
  assert.equal(S.plantOn(500), -1, 'nobody is where nobody stands');
  assert.equal(Calls.is[4], 0);
  assert.equal(PlantState.look[2], 0, 'its fruits are to be hung');
  assert.deepEqual([...PlantState.seat.subarray(0, 4)], [0, 1, 2, 3], 'ready for the next save');
  for (const [Class, { startIndex, endIndex }] of was) {
    delete Class.getAllActive;
    for (const [key, own] of Object.entries({ startIndex, endIndex })) if (own) Object.defineProperty(Class, key, own); else delete Class[key];
  }
});

test('a save has all that lives, and not those that only make the world go round', () => {
  const saved = EcosystemScene.entities.filter(([Class]) => Class.serializable === true).map(([Class]) => Class.name);
  assert.deepEqual(saved.sort(), ['Animal', 'Plant']);
});
