import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import '../../tests/helpers/registerWebRoot.mjs';

// Cops & Crops: the rules of its level ups and its crowd, and the farm's layout, as the game runs them.

const C = await import('../survivorsScene/catalog.js');
const W = await import('../survivorsScene/waves.js');
const { layOut, seeded, FARM_POOLS } = await import('../survivorsScene/farm.js');
const { FIELDS, PLANTS, inField } = await import('../survivorsScene/crops.js');
const { EDGE, WORLD_H, WORLD_W } = await import('../survivorsScene/params.js');
const { mistAt, SurvivorsScene } = await import('../survivorsScene/survivorsScene.js');
const { OBJECTS } = await import('../img/objetos/index.js');

const none = () => [new Uint8Array(C.WEAPONS.length), new Uint8Array(C.UPGRADES.length)];
const nobody = C.heroStats(new Uint8Array(C.UPGRADES.length));

test('every weapon has a level up for each level, and evolves with an upgrade that exists', () => {
  for (const weapon of C.WEAPONS) {
    assert.equal(weapon.ups.length, C.MAX_LEVEL - 1, weapon.key);
    assert.ok(C.upgradeIndex(weapon.evolve.with) >= 0, `${weapon.key} evolves with ${weapon.evolve.with}`);
    for (const up of [...weapon.ups, weapon.evolve.change]) {
      for (const [key, value] of Object.entries(up)) {
        assert.ok(key in weapon.base, `${weapon.key}: ${key}`);
        assert.ok(Number.isFinite(value) && value > 0);
      }
    }
  }
});

test('each level of a weapon hits harder than the one before', () => {
  // What a second of it does to a crowd: its damage, its count, how many it goes through, how wide and how long.
  const worth = (n) => (n.damage * n.count * (1 + n.pierce) * n.area ** 1.2 * n.range ** 0.5 * (1 + n.lastMs / 1000)) / n.everyMs;
  for (let k = 0; k < C.WEAPONS.length; k++) {
    let before = 0;
    for (let level = 1; level <= C.EVOLVED; level++) {
      const now = worth(C.weaponStats(k, level, nobody));
      assert.ok(now > before, `${C.WEAPONS[k].key} at level ${level}`);
      before = now;
    }
  }
});

test('a level up offers different things, only what fits, and an evolution first', () => {
  const random = seeded(7);
  const [weapons, upgrades] = none();
  weapons[C.weaponIndex('laser')] = 1;
  for (let round = 0; round < 400; round++) {
    const cards = C.offers(weapons, upgrades, random, 3);
    // With nothing left to learn there are only the sandwich and the cash.
    assert.ok(cards.length === 3 || (cards.length === 2 && C.candidates(weapons, upgrades).length === 0));
    assert.equal(new Set(cards.map((c) => `${c.kind}${c.k}`)).size, cards.length);
    for (const card of cards) {
      const { title, about } = C.cardText(card);
      assert.ok(title && about);
    }
    const evolves = cards.findIndex((c) => c.kind === 'evolve');
    assert.ok(evolves <= 0);
    C.take(cards[Math.floor(random() * cards.length)], weapons, upgrades);
    assert.ok(weapons.filter((l) => l > 0).length <= C.SLOTS);
    assert.ok(upgrades.filter((l) => l > 0).length <= C.SLOTS);
  }
  // 400 levels on, everything it has is at its last level, and there is still something on offer.
  assert.ok(weapons.every((level) => level === 0 || level >= C.MAX_LEVEL));
  assert.deepEqual(C.offers(weapons, upgrades, random, 2).map((c) => c.kind).sort(), ['heal', 'money']);
});

test('a weapon at its last level evolves only with its upgrade', () => {
  const [weapons, upgrades] = none();
  const laser = C.weaponIndex('laser');
  weapons[laser] = C.MAX_LEVEL;
  assert.ok(!C.candidates(weapons, upgrades).some((c) => c.k === laser && c.kind !== 'upgrade'));
  upgrades[C.upgradeIndex(C.WEAPONS[laser].evolve.with)] = 1;
  assert.deepEqual(C.candidates(weapons, upgrades).filter((c) => c.kind === 'evolve'), [{ kind: 'evolve', k: laser, level: C.EVOLVED }]);
});

test('each load of a special costs a little more than the last', () => {
  for (const [k, special] of C.SPECIALS.entries()) {
    assert.ok(special.load > 0 && special.everyMs > 0);
    assert.equal(C.priceOf(k, 0), special.price);
    for (let bought = 1; bought < 12; bought++) assert.ok(C.priceOf(k, bought) > C.priceOf(k, bought - 1));
  }
});

test('the crowd only grows, up to its cap, with no kind bigger than the others by much', () => {
  let before = 0;
  for (let minute = 0; minute < 60; minute += 0.25) {
    const now = W.copsWanted(minute, 10000);
    assert.ok(now >= before && now <= 10000);
    assert.ok(W.copsWanted(minute, 10000, 1) >= now, 'more by night');
    before = now;
  }
  assert.equal(before, 10000);
  assert.ok(W.copsWanted(1, 10000) < 300, 'it starts gently');
  const radii = W.KINDS.map((kind) => kind.radius);
  assert.ok(Math.max(...radii) / Math.min(...radii) < 1.25, 'no giants');
});

test('the riot police come from minute 6 and the beat cops never stop', () => {
  const kinds = (minute) => new Set(Array.from({ length: 1000 }, (_, k) => W.pickKind(minute, k / 1000)));
  assert.deepEqual([...kinds(0)], [W.KIND.BEAT]);
  assert.ok(kinds(3).has(W.KIND.FAST) && !kinds(3).has(W.KIND.RIOT));
  assert.equal(kinds(8).size, 3);
  assert.equal(kinds(90).size, 3);
});

test('the farm is the same every time, fits its pools and leaves the yard clear', () => {
  const farm = layOut();
  assert.deepEqual(layOut(), farm);
  assert.ok(farm.things.length <= FARM_POOLS.things && farm.things.length > 40, `${farm.things.length} things`);
  assert.ok(farm.trees.length <= FARM_POOLS.trees && farm.trees.length > 200, `${farm.trees.length} trees`);
  assert.ok(farm.props.length <= FARM_POOLS.props && farm.props.length > 100, `${farm.props.length} props`);
  for (const { name } of [...farm.props, ...farm.litter]) assert.ok(name === 'bale' || OBJECTS[name], name);
  for (const { x, y } of [...farm.things, ...farm.props, ...farm.trees]) {
    assert.ok(Math.hypot(x - 2600, y - 1920) > 90, `something stands in the yard, at ${x}, ${y}`);
    assert.ok(x > 0 && y > 0 && x < WORLD_W && y < WORLD_H);
  }
  assert.equal(farm.things.filter((t) => t.thing === 'granero').length, 1);
});

test('the fields lie inside the farm, apart from each other', () => {
  for (const [k, f] of FIELDS.entries()) {
    assert.ok(PLANTS[f.plant], f.plant);
    assert.ok(f.x - f.w / 2 > EDGE && f.x + f.w / 2 < WORLD_W - EDGE && f.y - f.h / 2 > EDGE && f.y + f.h / 2 < WORLD_H - EDGE);
    for (const g of FIELDS.slice(k + 1)) assert.ok(Math.abs(f.x - g.x) > (f.w + g.w) / 2 || Math.abs(f.y - g.y) > (f.h + g.h) / 2);
  }
  assert.ok(inField(FIELDS[0].x, FIELDS[0].y));
  assert.ok(!inField(2600, 1920), 'the yard is not planted');
});

test('the mist lies before the morning and is gone by day', () => {
  assert.ok(mistAt(5.5) === 1);
  for (const hour of [0, 10, 14, 23]) assert.equal(mistAt(hour), 0, `at ${hour}`);
});

test('every file the scene loads is in the repo', () => {
  const missing = [];
  const look = (value) => {
    if (typeof value === 'string') {
      if (value.startsWith('/demos/') && !existsSync(fileURLToPath(new URL(`../..${value}`, import.meta.url)))) missing.push(value);
    } else if (value && typeof value === 'object') Object.values(value).forEach(look);
  };
  look(SurvivorsScene.assets);
  look(SurvivorsScene.audios);
  assert.deepEqual(missing, []);
});
