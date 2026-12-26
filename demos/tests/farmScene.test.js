import test from 'node:test';
import assert from 'node:assert/strict';

// The farm (demos/farmScene) by its own code, with no browser: what each crop is good for and when, that the soil pays for what
// is taken of it and is paid back by what is left on it, and the bag, the weather and the notices.

const B = await import('./farmBench.mjs');
const { Farm, SLOTS, WAITING, ask, countOf, give, read, startBag, takeFrom } = await import('../farmScene/farm.js');
const I = await import('../farmScene/items.js');
const { GOALS, newOrder, wantsOf } = await import('../farmScene/goals.js');
const { rainAt, weatherOf } = await import('../farmScene/weather.js');
const { LAMPS, THINGS, plotOf, thingBy, within } = await import('../farmScene/place.js');
const { FarmScene } = await import('../farmScene/farmScene.js');
const { KINDS } = await import('../farmScene/beasts.js');

const { FLORA, PLOT_SIDE, PlantState, Soil, clock, nutrients, plants, soil, speciesOf } = B;
const { K, N, NUMBERS, PH } = nutrients;
const YEAR_HOURS = clock.YEAR_DAYS * 24;

/** Everybody's numbers, as the engine would make them. */
for (const [key, { type, length }] of Object.entries(Farm.schema)) Farm[key] ??= new type(length);
class Counter {
  n = 0;
  load() { return this.n; }
  store(n) { this.n = n; }
  add(n) { this.n += n; }
}
for (const key of ['asked', 'told', 'done']) Farm[key] = new Counter();

/** Some plots tended for years as a farmer would: watered every other day, sowed from the third day of the year until a while
 * into autumn, picked when ripe. Returns, for each year, the crops that a plot gave, and its soil at the end. */
function tend(crops, { straw = true, dress = null, water = 2, years = 2, many = 6 } = {}) {
  B.fresh();
  const plots = B.spots(many);
  const turn = new Map(plots.map((plot) => [plot, 0]));
  for (const plot of plots) B.lay(plot);
  const all = [];
  let crop = 0;
  const change = (i, plot) => {
    plants.uproot(i, straw);
    turn.set(plot, turn.get(plot) + 1);
  };
  for (let hour = 0; hour < years * YEAR_HOURS; hour++) {
    const day = clock.today() % clock.YEAR_DAYS;
    if (water > 0 && hour % (24 * water) === 1) for (const plot of plots) Soil.damp[plot] = Math.max(Soil.damp[plot], 0.8);
    B.hour(plots);
    for (const i of [...B.alive]) {
      const plot = PlantState.plot[i];
      const { name, once } = FLORA[PlantState.species[i]];
      if (name === 'Clover' && PlantState.age[i] * clock.YEAR_DAYS > 5) change(i, plot);
      else if (plants.offers(i)) {
        crop += plants.pick(i);
        if (!once) continue;
        change(i, plot);
        if (dress) soil.spread(plot, soil.LOADS[dress]);
      } else if (PlantState.dies[i] > 0) change(i, plot);
    }
    if (hour % 24 === 2 && day >= 2 && day < 25) for (const plot of plots) if (Soil.who[plot] === 0) B.sow(plot, crops[turn.get(plot) % crops.length]);
    if ((hour + 1) % YEAR_HOURS === 0) {
      const mean = (e) => plots.reduce((sum, plot) => sum + Soil.ground[plot * NUMBERS + e], 0) / many;
      all.push({ crop: crop / many, n: mean(N), k: mean(K), ph: mean(PH) });
      crop = 0;
    }
  }
  return all;
}

/** Days until a crop sowed on a day of the year gives its first fruit in good soil, or Infinity. */
function daysTo(name, day) {
  B.fresh({ day });
  const plots = B.spots(4);
  for (const plot of plots) {
    B.lay(plot, { n: 0.6, p: 0.6, k: 0.6 });
    B.sow(plot, name);
  }
  for (let hour = 1; hour < 24 * 20; hour++) {
    if (hour % 48 === 1) for (const plot of plots) Soil.damp[plot] = Math.max(Soil.damp[plot], 0.8);
    B.hour(plots);
    if ([...B.alive].some((i) => plants.offers(i))) return hour / 24;
  }
  return Infinity;
}

test('a year is four seasons of ten days', () => {
  assert.equal(clock.YEAR_DAYS, 40);
  assert.deepEqual([0, 9, 10, 29, 39, 40].map((day) => clock.seasonOf(day)), [0, 0, 1, 2, 3, 0]);
  assert.equal(clock.yearOf(40), 2);
});

test('each crop has its season, and its packet says about how long it takes', () => {
  const near = (days, from, to, what) => assert.ok(days >= from && days <= to, `${what}: ${days.toFixed(1)} days`);
  near(daysTo('Strawberry', 1), 4.5, 7.5, 'strawberry in spring');
  near(daysTo('Bean', 4), 4, 7, 'bean in spring');
  near(daysTo('Maize', 11), 6, 9, 'maize in summer');
  near(daysTo('Eggplant', 11), 6.5, 10, 'eggplant in summer');
  near(daysTo('Pumpkin', 16), 8, 12, 'pumpkin from summer to autumn');
  assert.ok(daysTo('Strawberry', 11) > 1.5 * daysTo('Strawberry', 1), 'strawberries like it mild');
  for (const name of ['Maize', 'Bean', 'Eggplant', 'Pumpkin']) assert.equal(daysTo(name, 31), Infinity, `${name} in winter`);
});

test('the soil pays for what is taken of it: maize after maize gives less each year, and what is left on it pays it back', () => {
  const [first, second] = tend(['Maize'], { straw: false });
  assert.ok(first.crop > 2, `a good first year, ${first.crop}`);
  assert.ok(second.crop < first.crop * 0.75, `${first.crop}, then ${second.crop}`);
  assert.ok(second.n < 0.2, `nitrogen left: ${second.n}`);
  const straw = tend(['Maize'])[1];
  assert.ok(straw.crop > second.crop && straw.n > second.n);
  const compost = tend(['Maize'], { dress: 'compost' })[1];
  assert.ok(compost.crop >= straw.crop && compost.n > straw.n + 0.1);
});

test('beans bring nitrogen and use up the rest, and sour the soil', () => {
  const [, last] = tend(['Bean']);
  assert.ok(last.n > 0.4, `nitrogen ${last.n}`);
  assert.ok(last.k < 0.25, `potassium ${last.k}`);
  assert.ok(last.ph < 6.3, `pH ${last.ph}`);
});

test('with no water there is next to no crop', () => {
  const dry = tend(['Maize'], { water: 0, years: 1 })[0];
  assert.ok(dry.crop < tend(['Maize'], { years: 1 })[0].crop * 0.7, `${dry.crop}`);
});

test('ash, lime and compost do what they say', () => {
  B.fresh();
  const [plot] = B.spots(1);
  const at = plot * NUMBERS;
  const after = (load) => {
    B.lay(plot);
    const before = [...Soil.ground.subarray(at, at + NUMBERS)];
    soil.spread(plot, soil.LOADS[load]);
    return [N, K, PH].map((e) => Soil.ground[at + e] - before[e]);
  };
  const [, ashK, ashPh] = after('ash');
  assert.ok(ashK > 0.05 && ashPh > 0);
  const [limeN, , limePh] = after('lime');
  assert.ok(limeN === 0 && limePh > ashPh);
  assert.ok(after('compost')[0] > 0);
});

test('the bag puts like with like, keeps what each is worth, and says what did not fit', () => {
  startBag();
  const berry = I.cropOf(speciesOf('Strawberry'));
  give(berry, 4, { worth: 200 });
  give(berry, 2, { grade: 2, worth: 150 });
  give(berry, 4, { worth: 160 });
  assert.equal(countOf(berry), 10);
  const plain = Farm.item.findIndex((item, k) => item === berry && Farm.grade[k] === 0);
  assert.equal(takeFrom(plain, 2), 90);
  assert.equal(Farm.worth[plain], 270);
  assert.equal(takeFrom(plain, 99), 270);
  assert.equal(Farm.item[plain], 0);
  for (let k = 0; k < SLOTS; k++) give(berry, 1, { strain: k + 1 });
  assert.equal(give(I.WOOL, 3), 3);
  startBag();
  assert.equal(countOf(berry), 0);
});

test('what the page asks for reaches the worker once, and in order', () => {
  const heard = [];
  ask(1, 2, 3);
  ask(4, 5);
  let upTo = read(Farm.asks, Farm.asked, 0, (...of) => heard.push(of.slice(0, 3)));
  upTo = read(Farm.asks, Farm.asked, upTo, () => heard.push('again'));
  assert.deepEqual(heard, [[1, 2, 3], [4, 5, 0]]);
  assert.equal(upTo, 2);
});

test('all that one can have has a name, and what is bought sells for more than it cost', () => {
  for (const item of [...Array.from({ length: 6 }, (_, k) => k + 1), ...Array.from({ length: 9 }, (_, k) => k + 10)]) {
    assert.ok(I.nameOf(item), `item ${item}`);
    assert.ok(I.tellOf(item), `item ${item}`);
  }
  for (const { species } of I.PACKETS) assert.ok(I.nameOf(I.seedsOf(species)) && I.nameOf(I.cropOf(species)));
  const worth = (name, many) => many * I.usualPrice(speciesOf(name));
  for (const [name, many] of [['Strawberry', 4], ['Bean', 5], ['Sunflower', 1], ['Maize', 2], ['Pumpkin', 2], ['Eggplant', 4]]) {
    const { price } = I.PACKETS.find(({ species }) => species === speciesOf(name));
    assert.ok(worth(name, many) > price * 1.5, `${name}: ${price} for ${worth(name, many)}`);
  }
});

test('the weather of a day is always the same, dry for the first two days and wet on the third', () => {
  assert.deepEqual([0, 1, 2].map((day) => weatherOf(day).rains), [false, false, true]);
  for (let day = 0; day < 120; day++) {
    assert.deepEqual(weatherOf(day), weatherOf(day));
    const { rains, from, to } = weatherOf(day);
    assert.equal(rainAt(day, (from + to) / 2) > 0, rains);
    if (clock.seasonOf(day) === 3) assert.equal(weatherOf(day).storm, false);
  }
});

test('the notices ask for what can be had, and pay more than the market', () => {
  for (let day = 0; day < 80; day++) {
    const order = newOrder(day, day % 3);
    assert.ok(order.many >= 2 && order.until > day);
    assert.ok(order.pays > order.many * I.usualPrice(order.species), `day ${day}`);
    assert.match(wantsOf(order), /^\d+ /);
  }
  assert.equal(new Set(GOALS.map(({ key }) => key)).size, GOALS.length);
});

test('one can reach each thing of the yard, and none stands on another or on a lamp', () => {
  const home = 120 * PLOT_SIDE + 120;
  THINGS.forEach(({ plots: [col, row, wide, tall], door, kind }, k) => {
    const x = ((home % PLOT_SIDE) + col + wide / 2) * 48;
    const y = (Math.floor(home / PLOT_SIDE) + row + tall) * 48 + 14;
    if (!door) assert.equal(thingBy(home, x, y, 45), k, kind);
    THINGS.forEach((other, q) => {
      if (q === k) return;
      for (let c = 0; c < wide; c++) for (let r = 0; r < tall; r++) assert.ok(!within(home, plotOf(home, col + c, row + r), other.plots), `${kind} on ${other.kind}`);
    });
  });
  assert.ok(LAMPS.length > 0);
  assert.equal(Farm.phase[0], WAITING);
});

test('the scene has room for every animal that can be bought', () => {
  const room = FarmScene.entities.find(([Class]) => Class.name === 'Beast')[1];
  assert.ok(room >= KINDS.reduce((sum, { most }) => sum + most, 0));
});
