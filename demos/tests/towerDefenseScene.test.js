import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import '../../tests/helpers/registerWebRoot.mjs';

// Hold the Barn: the road's tables, the waves, the towers' numbers and the field's layout, as the game runs them.

const R = await import('../towerDefenseScene/route.js');
const T = await import('../towerDefenseScene/towers.js');
const W = await import('../towerDefenseScene/waves.js');
const { FIELDS, POOLS, fits, layOut } = await import('../towerDefenseScene/field.js');
const { TowerDefenseScene } = await import('../towerDefenseScene/towerDefenseScene.js');
const { TREE_KINDS } = await import('../survivorsScene/treeKinds.js');
const { PLANTS } = await import('../survivorsScene/crops.js');
const { OBJECTS } = await import('../img/objetos/index.js');

/** Walks the tables alone from (x, y), a step of 4 px at a time: the steps it took to get in, or -1. */
function walk(x, y) {
  for (let step = 0; step < 6000; step++) {
    const cell = R.cellAt(x, y);
    if (R.LEFT[cell] < R.BARN_REACH) return step;
    x = Math.max(2, x + R.WAY_X[cell] * 4);
    y += R.WAY_Y[cell] * 4;
  }
  return -1;
}

test('whoever comes in by either road gets to the barn, from any side of the road', () => {
  R.LINES.forEach((line, road) => {
    for (const off of [-0.88, -0.4, 0, 0.4, 0.88]) {
      const steps = walk(6, line[0].y + off * R.ROAD_HALF);
      assert.ok(steps > 0, `road ${road}, ${off} off its middle`);
      const px = steps * 4;
      assert.ok(Math.abs(px - R.LENGTHS[road]) < R.LENGTHS[road] * 0.16, `${px} px on a road of ${R.LENGTHS[road]}`);
    }
  });
});

test('whoever is thrown off the road finds the way back', () => {
  for (let y = 40; y < R.WORLD_H; y += 130) {
    for (let x = 40; x < R.WORLD_W; x += 130) assert.ok(walk(x, y) >= 0, `lost at ${x}, ${y}`);
  }
});

test('the ways are unit vectors, and the second road is the short one', () => {
  for (let k = 0; k < R.WAY_X.length; k++) assert.ok(Math.abs(Math.hypot(R.WAY_X[k], R.WAY_Y[k]) - 1) < 1e-5);
  assert.ok(R.LENGTHS[1] < R.LENGTHS[0] / 2);
});

test('the road has room for the whole crowd', () => {
  let cells = 0;
  for (const off of R.OFF) if (off < R.ROAD_HALF) cells++;
  // Each keeps about 10.4 px from the next: 93 px² of floor.
  assert.ok((cells * R.CELL * R.CELL) / 93 > 15000);
});

test('each wave is bigger, longer in coming and tougher, a wave of one kind aside', () => {
  let before = null;
  for (let n = 1; n <= 30; n++) {
    const wave = W.waveOf(n);
    assert.ok(wave.tough >= (before?.tough ?? 1));
    assert.ok(wave.count / wave.seconds <= wave.perSecond + 1e-9, `wave ${n} comes in faster than the roads let it`);
    if (wave.kind >= 0) {
      assert.ok(wave.text, `wave ${n} is of one kind and says nothing`);
      continue;
    }
    if (before) assert.ok(wave.count > before.count, `wave ${n}`);
    before = wave;
  }
  assert.equal(W.waveOf(1).road2, 0);
  assert.ok(W.waveOf(W.SECOND_ROAD).road2 > 0 && W.waveOf(W.SECOND_ROAD).text);
  assert.ok(W.waveOf(24).count > 15000, 'the field fills up in the end');
});

test('the kinds come by turns', () => {
  const kinds = (n) => new Set(Array.from({ length: 1000 }, (_, k) => W.kindOf(n, k / 1000)));
  assert.deepEqual([...kinds(1)], [W.KIND.BEAT]);
  assert.ok(kinds(4).has(W.KIND.FAST) && !kinds(4).has(W.KIND.RIOT));
  assert.equal(kinds(8).size, 3);
});

test('a siege begun later has the money of the waves it skipped', () => {
  assert.equal(W.earnedBy(1), W.PURSE);
  let before = 0;
  for (const wave of W.BEGINNINGS) {
    assert.ok(W.earnedBy(wave) > before);
    before = W.earnedBy(wave);
  }
});

test('the first money buys more than one tower, and every level is worth its price', () => {
  assert.ok(T.priceOf(0, 0) + T.priceOf(0, 1) + T.priceOf(1, 0) <= W.PURSE);
  T.TOWERS.forEach((tower, k) => {
    assert.equal(tower.count.length, T.MAX_LEVEL, tower.key);
    let before = 0;
    for (let level = 1; level <= T.MAX_LEVEL; level++) {
      const n = T.towerStats(k, level);
      const worth = (n.damage * n.count * n.range) / n.everyMs;
      assert.ok(worth > before * 1.5, `${tower.key} at level ${level}`);
      before = worth;
      if (level < T.MAX_LEVEL) assert.ok(T.upgradePrice(k, level) > 0);
    }
    assert.ok(T.priceOf(k, 5) > T.priceOf(k, 0));
    assert.ok(T.sellPrice(T.priceOf(k, 0)) < T.priceOf(k, 0), 'nobody gets rich selling');
  });
});

test('the field is the same every time, fits its pools and leaves the road clear', () => {
  const field = layOut();
  assert.deepEqual(layOut(), field);
  assert.ok(field.things.length <= POOLS.things);
  assert.ok(field.trees.length <= POOLS.trees && field.trees.length > 90, `${field.trees.length} trees`);
  assert.ok(field.props.length <= POOLS.props && field.props.length > 40, `${field.props.length} props`);
  for (const { kind } of field.trees) assert.ok(TREE_KINDS[kind]);
  for (const { name } of [...field.props, ...field.litter]) assert.ok(name === 'bale' || OBJECTS[name], name);
  const barn = field.things[0];
  for (const { x, y } of [...field.things, ...field.props, ...field.trees]) {
    if (x === barn.x && y === barn.y) continue;
    assert.ok(R.offRoad(x, y) > R.ROAD_HALF - 6, `something stands on the road, at ${x}, ${y}`);
  }
  for (const { plant, x, y, w, h } of FIELDS) {
    assert.ok(PLANTS[plant]);
    for (let px = x - w / 2; px <= x + w / 2; px += 20) {
      for (let py = y - h / 2; py <= y + h / 2; py += 20) assert.ok(R.offRoad(px, py) > R.ROAD_HALF, `${plant} on the road, at ${px}, ${py}`);
    }
  }
});

test('there is room for a hundred towers by the road, none on it nor on one another', () => {
  const { taken } = layOut();
  const towers = [];
  for (let y = 100; y < R.WORLD_H; y += 12) {
    for (let x = 60; x < R.WORLD_W; x += 12) if (R.offRoad(x, y) < R.ROAD_HALF + 200 && fits(x, y, towers, taken)) towers.push({ x, y });
  }
  assert.ok(towers.length > 100, `${towers.length} towers`);
  for (const [k, a] of towers.entries()) {
    assert.ok(R.offRoad(a.x, a.y) >= R.ROAD_HALF + T.FROM_ROAD);
    for (const b of towers.slice(k + 1)) assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= T.APART);
  }
});

test('every file the scene loads is in the repo', () => {
  const missing = [];
  const look = (value) => {
    if (typeof value === 'string') {
      if (value.startsWith('/demos/') && !existsSync(fileURLToPath(new URL(`../..${value}`, import.meta.url)))) missing.push(value);
    } else if (value && typeof value === 'object') Object.values(value).forEach(look);
  };
  look(TowerDefenseScene.assets);
  look(TowerDefenseScene.audios);
  look(['/demos/towerDefenseScene/img/splash.webp']);
  assert.deepEqual(missing, []);
});
