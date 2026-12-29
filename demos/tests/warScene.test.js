import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import '../../tests/helpers/registerWebRoot.mjs';
import { bindLiving } from '../../tests/helpers/living.mjs';
import { decodeLpc } from '../../src/core/lpcFile.js';
import { SharedResource } from '../../src/core/sharedResource.js';

// Red Harvest: the map's layout, the numbers of the units and the buildings, and what the scene loads, as the game runs them.

const { FIELDS, GOLD_SPOTS, OIL_SPOTS, POOLS, STARTS, layOut } = await import('../warScene/map.js');
const { ARMORS, FIRST_BUILDING, FIRST_VEHICLE, FOOD, GOLD, GOODS, OIL, SOLDIERS, VEHICLES, VERSUS, WOOD } = await import('../warScene/units.js');
const { HULL, HULL_FLOOR, hullOnFloor } = await import('../warScene/units.js');
const { BUILDINGS, POWERS } = await import('../warScene/buildings.js');
const { BRIDGE, CROSSINGS, byRiver, onBlueBank } = await import('../warScene/river.js');
const { MISSIONS, Mission, clock, isOpen } = await import('../warScene/missions.js');
const { MOST_NODES, War } = await import('../warScene/war.js');
const { BLUE, CELL, RED, WORLD_H, WORLD_W } = await import('../warScene/params.js');
const { COLUMNS, Gates, ROWS, forgetGrid, isFree, treads, viaNear, wayTo } = await import('../warScene/nav.js');
const { Unit } = await import('../warScene/unit.js');
const { Commander, TRAINED, slots } = await import('../warScene/commander.js');
const { BaseState } = await import('../warScene/base.js');
const { LEVELS, PURSES, TRUCES } = await import('../warScene/levels.js');
const { NARROW, Walls, gateLine, gatePicture, pictureOf, wallLine } = await import('../warScene/walls.js');
const { KNOBS, Knobs, armOf, asText, fromText, heedKnobs, knobOf, knobsOf, onKnobs, publish, turn, turned } = await import('../warScene/knobs.js');
const { CROWD } = await import('../warScene/tuning.js');
const { WarScene } = await import('../warScene/warScene.js');
const { pick } = await import('../warScene/aim.js');
const { CELLS, Watch, showSteel } = await import('../warScene/watch.js');
const { ARMY, BlueSoldier, Man, RedSoldier } = await import('../warScene/soldier.js');
const { look, seen } = await import('../warScene/dodge.js');
const { GRAVITY, Thrown, Wreck, WreckState, between, flightSeconds, rowOf, soar } = await import('../warScene/wreck.js');
const { drawnBlast, throwFlames } = await import('../warScene/flames.js');
const { ROOM, ROOMS_X, ROOMS_Y, mazeWalls, roomAt } = await import('../warScene/maze.js');
const { PLANTS } = await import('../survivorsScene/crops.js');
const { decodePng } = await import('../lightBenchScene/tools/png.mjs');

const root = fileURLToPath(new URL('../../', import.meta.url));

test('the land is the same turned round: neither side starts better', () => {
  const { nodes } = layOut();
  const near = (side, good, reach) => nodes.filter((n) => n.good === good && (n.x - STARTS[side].x) ** 2 + (n.y - STARTS[side].y) ** 2 < reach * reach).length;
  for (const good of [FOOD, WOOD, GOLD, OIL]) {
    for (const reach of [900, 1600, 2600]) assert.equal(near(0, good, reach), near(1, good, reach), `${GOODS[good]} within ${reach}`);
    assert.ok(near(0, good, 900) > 0, `${GOODS[good]} by the base`);
  }
});

test('everything stands in the world and fits its pool', () => {
  const { nodes, trees, props } = layOut();
  assert.ok(nodes.length < MOST_NODES, `${nodes.length} nodes`);
  assert.ok(trees.length <= POOLS.trees, `${trees.length} trees`);
  assert.ok(props.length <= POOLS.props, `${props.length} props`);
  assert.equal(GOLD_SPOTS.length <= POOLS.deposits, true);
  for (const { x, y } of [...nodes, ...props]) assert.ok(x > 60 && y > 60 && x < WORLD_W - 60 && y < WORLD_H - 40, `${x}, ${y}`);
  for (const [k, node] of nodes.entries()) if (node.good === WOOD) assert.equal(trees[node.tree].x, node.x, `node ${k}`);
});

test('nothing solid stands where the bases begin, and every field has its plant', () => {
  const { trees, props } = layOut();
  for (const { x, y } of STARTS) {
    for (const thing of [...trees, ...props]) assert.ok((thing.x - x) ** 2 + (thing.y - y) ** 2 > 240 ** 2, `${thing.x}, ${thing.y}`);
  }
  for (const { plant } of FIELDS) assert.ok(PLANTS[plant], plant);
});

test('the river is the same turned round, lies between the bases, and has nothing in it', () => {
  for (let y = 100; y < WORLD_H - 100; y += 170) {
    let wet = 0;
    for (let x = 100; x < WORLD_W - 100; x += 40) {
      if (byRiver(x, y)) wet++;
      // On the very edge a line of points is not the same to the last px.
      if (byRiver(x, y, -4)) assert.ok(byRiver(WORLD_W - x, WORLD_H - y), `${x}, ${y}`);
    }
    assert.ok(wet > 0, `a gap at ${y}`);
  }
  assert.ok(onBlueBank(STARTS[0].x, STARTS[0].y) && !onBlueBank(STARTS[1].x, STARTS[1].y));
  assert.ok(CROSSINGS.length >= 3 && CROSSINGS.every(({ x, y }) => CROSSINGS.some((c) => Math.abs(c.x - (WORLD_W - x)) + Math.abs(c.y - (WORLD_H - y)) < 60)));
  assert.ok(byRiver(CROSSINGS[0].x, CROSSINGS[0].y) && !byRiver(CROSSINGS[0].x + BRIDGE.long / 2, CROSSINGS[0].y));
  const { nodes, trees, props } = layOut();
  for (const thing of [...nodes, ...trees, ...props]) assert.ok(!byRiver(thing.x, thing.y), `${thing.x}, ${thing.y}`);
});

test('whatever is needed can be built, with no circle', () => {
  const keys = BUILDINGS.map((b) => b.key);
  const standing = new Set(['hq']);
  for (let turn = 0; turn < BUILDINGS.length; turn++) for (const b of BUILDINGS) if ((b.needs ?? []).every((k) => standing.has(k))) standing.add(b.key);
  assert.deepEqual(keys.filter((k) => !standing.has(k)), []);
  for (const it of TRAINED) {
    assert.ok(standing.has(it.line) && standing.has(it.needs), it.key);
    assert.equal(it.cost.length, GOODS.length);
  }
  for (const power of POWERS) assert.ok(standing.has(power.needs), power.key);
});

test('the kinds are numbered one after another, and each weapon hurts every skin some way', () => {
  assert.equal(FIRST_VEHICLE, SOLDIERS.length);
  assert.equal(FIRST_BUILDING, SOLDIERS.length + VEHICLES.length);
  for (const row of VERSUS) assert.equal(row.length, ARMORS);
  // The bazooka is for tanks and the rifle for people.
  assert.ok(VERSUS[2][2] > VERSUS[2][0]);
  assert.ok(VERSUS[0][0] > VERSUS[0][2]);
});

test('a soldier is of its class\'s side, whatever it is spawned with', () => {
  assert.deepEqual(ARMY.map((Soldier) => Soldier.side), [BLUE, RED]);
});

test('the missions open one after another, and say what to do', () => {
  assert.equal(new Set(MISSIONS.map((m) => m.key)).size, MISSIONS.length);
  for (const { key, name, about, brief, won, steps } of MISSIONS) {
    assert.ok(name && about && won && brief.length > 0, key);
    for (const goals of steps) {
      assert.ok(goals.some((goal) => !goal.keeps), `${key}: a step with nothing to do`);
      for (const { text, point } of goals) {
        assert.ok(text, key);
        if (point) assert.ok((BUILDINGS[point.build] ?? TRAINED[point.train]) !== undefined, `${key}: ${text}`);
      }
    }
  }
  assert.deepEqual(MISSIONS.map((_, k) => isOpen(k, {})), [true, false, false, false, false]);
  assert.deepEqual(MISSIONS.map((_, k) => isOpen(k, { harvest: 170, bridge: 420 })), [true, true, true, false, false]);
  assert.equal(clock(61200), '1:02');
});

test('a mission goes from step to step, and ends once', () => {
  const heads = [{ bases: [1] }, { bases: [] }];
  const done = [false, false];
  let started = 0;
  const mission = new Mission({ heads }, {
    begin() {},
    steps: [[{ text: 'a', done: () => done[0] }], [{ text: 'b', start: () => started++, done: () => done[1] }, { text: 'c', keeps: true, done: () => true }]],
  });
  mission.begin();
  assert.equal(mission.update(5000), '');
  done[0] = true;
  assert.equal(mission.update(16), 'step');
  assert.equal(started, 1);
  assert.deepEqual(mission.list().map((goal) => goal.done), [true, false, true]);
  done[1] = true;
  assert.equal(mission.update(16), 'won');
  assert.equal(mission.update(16), '');
  const lost = new Mission({ heads: [{ bases: [] }, { bases: [] }] }, { begin() {}, steps: [[{ text: 'a', done: () => false }]] });
  assert.equal(lost.update(5000), 'lost');
  assert.equal(lost.update(16), '');
});

test('a formation has a place for each, none on another', () => {
  for (const n of [1, 7, 60, 900]) {
    const spots = slots(n, 3000, 2400, 1, 0.4, 15);
    assert.equal(spots.length, n);
    const seen = new Set(spots.map(([x, y]) => `${Math.round(x / 6)},${Math.round(y / 6)}`));
    assert.equal(seen.size, n);
  }
});

/** Runs `body` on a world whose cells `solid` says are blocked, with no flow field ready. */
function onGrid(solid, body) {
  const { NavGrid } = WEED;
  const { getWalkabilityArray } = NavGrid;
  const kept = [Unit.onField, Unit.round, Unit.lost];
  const cells = Uint8Array.from({ length: COLUMNS * ROWS }, (_, k) => (solid(k % COLUMNS, Math.floor(k / COLUMNS)) ? 0 : 1));
  NavGrid.getWalkabilityArray = () => cells;
  forgetGrid();
  Unit.onField = new Uint8Array(4);
  Unit.round = new Int8Array(4);
  Unit.lost = new Uint8Array(4);
  try {
    body();
  } finally {
    NavGrid.getWalkabilityArray = getWalkabilityArray;
    forgetGrid();
    [Unit.onField, Unit.round, Unit.lost] = kept;
  }
}

test('with no field ready one walks round what is in the way, and out of what it stands in', () => {
  onGrid((c, r) => c >= 40 && c < 46 && r >= 28 && r < 35, () => {
    const out = [0, 0];
    for (const [fromX, fromY] of [[900, 1000], [900, 920], [900, 1090], [42 * CELL, 30 * CELL]]) {
      Unit.round.fill(0);
      let [x, y] = [fromX, fromY];
      let steps = 0;
      let d = Infinity;
      while (d > 12 && steps++ < 260) {
        d = wayTo(1, x, y, 1900, 1000, 1900, 1000, out);
        // Along what is solid, never into it.
        const [tx, ty] = [x + out[0] * 9, y + out[1] * 9];
        if (isFree(tx, ty) || !isFree(x, y)) [x, y] = [tx, ty];
        else if (isFree(tx, y)) x = tx;
        else if (isFree(x, ty)) y = ty;
      }
      assert.ok(d <= 12, `from ${fromX}, ${fromY}: ${d} px off after ${steps}`);
    }
  });
});

test('whoever goes near a place shares its field, unless something is between', () => {
  onGrid((c) => c === 33, () => {
    const via = (x, y) => {
      const out = [0, 0];
      viaNear(x, y, out);
      return out.join();
    };
    assert.equal(via(520, 520), via(750, 760));
    assert.notEqual(via(1040, 600), via(1150, 600));
    assert.ok(Number(via(1150, 600).split(',')[0]) > 34 * CELL);
  });
});

test('each level is harder than the one before it, and its truce can be picked', () => {
  for (let k = 1; k < LEVELS.length; k++) {
    const [easier, harder] = [LEVELS[k - 1], LEVELS[k]];
    for (const key of ['pace', 'workers', 'first', 'most', 'guard', 'tanks', 'buildings', 'takes', 'foes']) assert.ok(harder[key] >= easier[key], `${harder.name}: ${key}`);
    for (const key of ['truce', 'restS', 'thinkMs', 'goods', 'time']) assert.ok(harder[key] <= easier[key], `${harder.name}: ${key}`);
  }
  for (const { name, truce } of LEVELS) assert.ok(TRUCES.includes(truce), name);
  for (const { name, goods } of PURSES) assert.equal(goods.length, GOODS.length, name);
});

test('a line of walls goes cell by cell, side by side, round one corner', () => {
  for (const [x0, y0, x1, y1] of [[1000, 1000, 1700, 1000], [1000, 1000, 1000, 400], [1700, 1300, 1100, 1010], [900, 500, 1010, 1300], [640, 640, 650, 650]]) {
    const line = wallLine(x0, y0, x1, y1);
    const at = (x, y) => Math.floor(y / CELL) * COLUMNS + Math.floor(x / CELL);
    assert.equal(line[0].cell, at(x0, y0));
    assert.equal(line[line.length - 1].cell, at(x1, y1));
    assert.equal(new Set(line.map(({ cell }) => cell)).size, line.length);
    for (let k = 1; k < line.length; k++) assert.equal(Math.abs(line[k].x - line[k - 1].x) + Math.abs(line[k].y - line[k - 1].y), CELL, `${k}`);
  }
});

test('a gate is a row a tank goes through, round the place, the way of the wall there or of the drag', () => {
  const kept = Walls.of;
  Walls.of = new Uint8Array(COLUMNS * ROWS);
  try {
    const at = (x, y) => Math.floor(y / CELL) * COLUMNS + Math.floor(x / CELL);
    const cells = ({ line }) => line.map(({ cell }) => cell);
    const here = at(1000, 1000);
    const alone = gateLine(0, 1000, 1000, 1000, 1000);
    assert.equal(alone.upward, 0);
    assert.deepEqual(cells(alone), [here - 1, here, here + 1]);
    assert.ok(NARROW * CELL >= 2 * 17 * Math.max(...VEHICLES.map((v) => v.size)), 'the widest tank');
    // In its own wall that goes up the screen, it goes up too; in the other side's, it does not care.
    Walls.of[here - COLUMNS] = Walls.of[here + COLUMNS] = 1;
    const upward = gateLine(0, 1000, 1000, 1000, 1000);
    assert.equal(upward.upward, 1);
    assert.deepEqual(cells(upward), [here - COLUMNS, here, here + COLUMNS]);
    assert.equal(gateLine(1, 1000, 1000, 1000, 1000).upward, 0);
    // The drag says which way, from its start; never longer than a gate can be.
    assert.deepEqual(cells(gateLine(0, 1000, 1000, 1000 + CELL, 1000)), [here, here + 1, here + 2]);
    assert.deepEqual(cells(gateLine(0, 1000, 1000, 1000, 1000 - 3 * CELL)), [3, 2, 1, 0].map((k) => here - k * COLUMNS));
    assert.equal(gateLine(0, 1000, 1000, 3000, 1000).line.length, 6);
    // At the edge of the land it is whole.
    assert.equal(gateLine(0, 2, 2, 2, 2).line.length, NARROW);
  } finally {
    Walls.of = kept;
  }
});

test('nobody treads on the other side\'s gate, and its own do', () => {
  const kept = [Gates.of, Gates.entity];
  Gates.of = new Uint8Array(COLUMNS * ROWS);
  Gates.entity = new Int32Array(COLUMNS * ROWS).fill(-1);
  try {
    const cell = Math.floor(1000 / CELL) * COLUMNS + Math.floor(1000 / CELL);
    assert.ok(treads(0, 1000, 1000) && treads(1, 1000, 1000));
    Gates.of[cell] = 1;
    Gates.entity[cell] = 7;
    assert.ok(treads(0, 1000, 1000));
    assert.ok(!treads(1, 1000, 1000));
    assert.ok(treads(1, 1000 + CELL, 1000));
  } finally {
    [Gates.of, Gates.entity] = kept;
  }
});

/** A side with two barracks up, whose squads go nowhere, and `food`. Returns it, and what it is paid with. */
function barracks(food, body) {
  const kept = [BaseState.makes, Unit.alive, Unit.side, War.stock, War.power];
  const purse = [food, 0, 0, 0];
  BaseState.makes = new Float32Array(4);
  Unit.alive = new Uint8Array(4).fill(1);
  Unit.side = new Uint8Array(4);
  War.stock = { load: (k) => purse[k], add: (n, k) => { purse[k] += n; } };
  War.power = new Int32Array(4);
  const head = new Commander(0);
  head.bases = [1, 2].map((i) => ({ i, key: 'barracks', up: true }));
  head.look = () => {};
  head.room = () => true;
  head.out = [];
  head.deliver = (kind, from) => head.out.push(from.i);
  try {
    body(head, purse);
  } finally {
    [BaseState.makes, Unit.alive, Unit.side, War.stock, War.power] = kept;
  }
}
const RIFLES = 1;

test('two barracks make a squad each at once, and what is over and over is paid as it begins', () => {
  barracks(1000, (head, purse) => {
    const { cost: [price], train } = TRAINED[RIFLES];
    assert.equal(head.train(RIFLES), '');
    assert.equal(head.train(RIFLES), '');
    assert.equal(purse[0], 1000 - 2 * price);
    head.update(train * 500);
    assert.equal(head.works.size, 2);
    assert.ok(BaseState.makes[1] > 0.4 && BaseState.makes[2] > 0.4);
    head.update(train * 500);
    assert.deepEqual(head.out.sort(), [1, 2]);
    // With no end: till the food is.
    assert.equal(head.loop(RIFLES), '');
    for (let k = 0; k < 20; k++) head.update(train * 1000);
    assert.equal(purse[0], (1000 - 2 * price) % price);
    assert.equal(head.out.length, 2 + Math.floor((1000 - 2 * price) / price));
    // One less is no more of them.
    assert.ok(head.untrain(RIFLES));
    assert.equal(head.loops(RIFLES), false);
  });
});

test('what a building was making when it fell, or what is not wanted, is paid back', () => {
  barracks(1000, (head, purse) => {
    head.train(RIFLES);
    head.train(RIFLES);
    head.train(RIFLES);
    head.update(100);
    assert.equal(head.queued(RIFLES), 3);
    assert.ok(head.untrain(RIFLES));
    assert.equal(head.queued(RIFLES), 2);
    head.bases.pop();
    head.update(100);
    assert.equal(head.queued(RIFLES), 1);
    assert.equal(purse[0], 1000 - TRAINED[RIFLES].cost[0]);
    assert.ok(head.untrain(RIFLES));
    assert.equal(purse[0], 1000);
    assert.equal(head.untrain(RIFLES), false);
  });
});

test('the layers fit in the sixteen of the engine, four of them its own', () => {
  assert.ok(Object.keys(WarScene.config.layers).length + 4 <= 16);
});

test('every picture, sound and character the scene names is there', () => {
  const { spritesheets, textures, LpcCharacters } = WarScene.assets;
  const files = [
    ...Object.values(spritesheets).flatMap((s) => [s.json, s.png]),
    ...Object.values(textures),
    ...Object.values(LpcCharacters).map((c) => c.url),
    ...Object.values(WarScene.audios).flatMap((a) => a.src),
    ...['blue', 'red'].map((side) => `/demos/warScene/img/cameos_${side}.webp`),
    ...GOODS.map((good) => `/demos/warScene/img/good_${good}.png`),
    '/demos/warScene/img/splash.webp',
  ];
  for (const file of files) assert.ok(existsSync(root + file.slice(1)), file);
});

test('a soldier is one picture a frame, and still comes apart', async () => {
  for (const { url } of Object.values(WarScene.assets.LpcCharacters)) {
    const { doc } = await decodeLpc(readFileSync(root + url.slice(1)));
    for (const [name, { layers }] of Object.entries(doc.frames)) assert.equal(layers.length, 1, `${url} ${name}`);
    for (const direction of ['up', 'left', 'down', 'right']) assert.ok(Object.keys(doc.parts.blown[direction]).length > 5, `${url} ${direction}`);
  }
});

test('every piece of wall is drawn, whole and broken, for each way it can be joined', () => {
  const { frames, animations } = JSON.parse(readFileSync(`${root}demos/warScene/img/walls.json`, 'utf8'));
  for (const { wall } of BUILDINGS.filter((b) => b.wall)) {
    for (const look of [wall, `${wall}_broken`]) for (let mask = 0; mask < 16; mask++) assert.ok(frames[animations[`${look}_${mask}`]?.[0]], `${look}_${mask}`);
    for (const upward of [0, 1]) for (let ends = 0; ends < 4; ends++) for (let step = 0; step < 5; step++) {
      const name = pictureOf(wall, gatePicture(upward, ends, step));
      assert.equal(name, `${wall}_gate_${upward}_${ends}_${step}`);
      assert.ok(frames[animations[name]?.[0]], name);
    }
  }
  // What each casts is worked out from the floor it takes and its heights.
  for (const [name, { footprint }] of Object.entries(frames)) assert.ok(footprint.length >= 4 && footprint.length <= 16, name);
  for (const side of ['blue', 'red']) {
    const { heightMap, directions } = WarScene.assets.spritesheets[`walls_${side}`];
    assert.ok(existsSync(root + heightMap.slice(1)));
    for (let k = 0; k < directions.joined.count; k++) assert.ok(animations[directions.joined.anims.replace('{i}', k)], `${k}`);
  }
});

test('every tank has its turret, both know how high each of their pixels is, and the turret is over the hull whichever way they point', () => {
  const { spritesheets } = WarScene.assets;
  for (const { turret } of [...VEHICLES, ...BUILDINGS.filter((b) => b.turret)]) for (const side of ['blue', 'red']) assert.ok(spritesheets[`turret_${turret}_${side}`], `${turret} ${side}`);
  const CELL_PX = 144;
  /** By pixel of a cell: the lowest and the highest that any picture of the sheet has there; every one that is drawn has a height. */
  const measure = (name) => {
    const { png, heightMap } = spritesheets[name];
    const { width, height, data } = decodePng(readFileSync(root + png));
    const map = decodePng(readFileSync(root + heightMap));
    assert.deepEqual([map.width, map.height], [width, height], name);
    const low = new Float32Array(CELL_PX * CELL_PX).fill(Infinity);
    const high = new Float32Array(CELL_PX * CELL_PX).fill(-Infinity);
    let bare = 0;
    for (let p = 0; p < width * height; p++) {
      if (data[p * 4 + 3] < 128) continue;
      const up = (map.data[p * 4] * 256 + map.data[p * 4 + 1]) / 64;
      const at = (Math.floor(p / width) % CELL_PX) * CELL_PX + (p % width) % CELL_PX;
      low[at] = Math.min(low[at], up);
      high[at] = Math.max(high[at], up);
      if (up === 0) bare++;
    }
    return { low, high, bare };
  };
  const hull = measure('apc_blue');
  // Only the wheels touch the floor.
  assert.ok(hull.bare < 128 * 60, `${hull.bare} on the floor`);
  for (const { turret } of VEHICLES) {
    const { low, bare } = measure(`turret_${turret}_blue`);
    assert.equal(bare, 0, turret);
    assert.ok(low.every((up, at) => !Number.isFinite(up) || !Number.isFinite(hull.high[at]) || up > hull.high[at] + 1), turret);
  }
});

test('whoever mends has its hands for it', async () => {
  for (const [name, action] of [['medic', 'spellcast'], ['mechanic', 'mend'], ['engineer', 'mend']]) {
    for (const side of ['blue', 'red']) {
      const { doc } = await decodeLpc(readFileSync(`${root}demos/warScene/lpc/${side}-${name}.lpc`));
      for (const direction of ['up', 'left', 'down', 'right']) assert.ok(doc.actions[action].directions[direction].length >= 5, `${side} ${name} ${direction}`);
    }
  }
});

test('the workers have a tool for each thing, in the hand and at work', async () => {
  for (const [name, { url }] of Object.entries(WarScene.assets.LpcCharacters)) {
    if (!name.includes('-work')) continue;
    const { doc } = await decodeLpc(readFileSync(root + url.slice(1)));
    for (const action of ['dig', 'chop', 'reap', 'dig_walk', 'chop_walk', 'reap_walk', 'bag_walk']) {
      for (const direction of ['up', 'left', 'down', 'right']) assert.ok(doc.actions[action]?.directions[direction].length >= 5, `${name} ${action} ${direction}`);
    }
  }
});

test('every knob of the debug panel is a number of the game, within its slider', () => {
  assert.equal(new Set(KNOBS.map(({ key }) => key)).size, KNOBS.length);
  assert.equal(Knobs.schema.values.length, KNOBS.length);
  for (const { key, of, prop, first, min, max, step, name } of KNOBS) {
    assert.ok(Number.isFinite(first) && of[prop] === first, key);
    assert.ok(name && first >= min && first <= max && step > 0 && step < max - min, `${key}: ${first} in ${min} to ${max} by ${step}`);
  }
  // Whoever is made has its own, and whoever has a weapon, what it does to each skin.
  [...SOLDIERS, ...VEHICLES, ...BUILDINGS].forEach(({ key, weapon }, kind) => {
    assert.equal(knobsOf(`kind${kind}`)[0].key, `${key}.health`);
    assert.equal(knobsOf(armOf(kind)).length, weapon ? ARMORS : 0, key);
  });
});

/** So many soldiers of blue and of red on the field, blue's at the first indices. Returns what takes them off. */
function onTheField([blue, red]) {
  const { Transform } = WEED;
  const kept = Transform.active;
  Transform.active = new Uint8Array(blue + red).fill(1);
  const unbind = bindLiving(ARMY, [{ entityType: 0, startIndex: 0, poolSize: blue }, { entityType: 1, startIndex: blue, poolSize: red }]);
  return () => {
    unbind();
    Transform.active = kept;
  };
}

test('what is turned is told to whoever looks, with what is worked out from it, and goes into a link and back', () => {
  Knobs.initialize(new SharedArrayBuffer(SharedResource.getBufferSize(Knobs.schema)), Knobs.schema);
  // Nobody is on the field.
  const unbind = onTheField([0, 0]);
  try {
    const rifle = SOLDIERS[RIFLES];
    const { damage } = rifle.weapon;
    const veteran = rifle.weapon.ranks[2].damage / damage;
    assert.equal(asText(), '');
    assert.equal(fromText('rifle.weapon.damage:20,rifle.train:3,crowd.leash:500,no.such:4,rifle.speed:,rifle.health:x'), 3);
    assert.equal(asText(), 'rifle.train:3,rifle.weapon.damage:20,crowd.leash:500'.split(',').sort((a, b) => knobOf(a.split(':')[0]).at - knobOf(b.split(':')[0]).at).join(','));
    let told = 0;
    onKnobs(() => told++);
    publish();
    assert.equal(told, 1);
    assert.ok(Math.abs(rifle.weapon.ranks[2].damage - 20 * veteran) < 1e-9);
    assert.equal(TRAINED[RIFLES].train, 3);
    // A worker, whose tables are still as they come: it takes them once, and looks no further until the next.
    for (const { of, prop, first } of turned()) of[prop] = first;
    heedKnobs();
    assert.deepEqual([rifle.weapon.damage, CROWD.leash, told], [20, 500, 2]);
    heedKnobs();
    assert.equal(told, 2);
    for (const one of turned()) turn(one, one.first);
    publish();
    assert.deepEqual([asText(), rifle.weapon.damage, rifle.weapon.ranks[2].damage], ['', damage, damage * veteran]);
  } finally {
    unbind();
    Knobs.reset();
  }
});

test('a soldier on the field sees as far as its reach that was turned; one that dies or rides goes on seeing nothing', () => {
  const { Collider } = WEED;
  const kept = [Collider.visualRange, Unit.kind];
  const unbind = onTheField([3, 1]);
  Knobs.initialize(new SharedArrayBuffer(SharedResource.getBufferSize(Knobs.schema)), Knobs.schema);
  const reach = knobOf('rifle.weapon.range');
  const past = 50;
  try {
    // Two riflemen, one of them dying, and a medic; and theirs.
    const medic = SOLDIERS.findIndex(({ weapon }) => !weapon);
    Unit.kind = Uint8Array.of(RIFLES, RIFLES, medic, RIFLES);
    Collider.visualRange = Float32Array.of(reach.first + past, 0, 215, reach.first + past);
    turn(reach, 230);
    publish();
    assert.deepEqual([...Collider.visualRange], [230 + past, 0, 215, 230 + past]);
    turn(reach, reach.first);
    publish();
    assert.deepEqual([...Collider.visualRange], [reach.first + past, 0, 215, reach.first + past]);
  } finally {
    turn(reach, reach.first);
    unbind();
    [Collider.visualRange, Unit.kind] = kept;
    Knobs.reset();
  }
});

test('on the debug panel\'s word a side pays nothing, needs nothing and is quick', () => {
  barracks(0, (head, purse) => {
    assert.notEqual(head.train(RIFLES), '');
    head.free = true;
    assert.equal(head.train(RIFLES), '');
    assert.deepEqual([purse[0], head.lacks(['lab'])], [0, []]);
    head.quick = 1000;
    head.update(TRAINED[RIFLES].train + 1);
    assert.equal(head.out.length, 1);
  });
});

test('a soldier fights whom the engine names to it, alive and in sight; a tank asks the grid; and tanks are seen by both', () => {
  const { Grid, NeighborAggregates, Transform } = WEED;
  assert.equal(BlueSoldier.neighborAggregates.nearest.ofType, RedSoldier);
  assert.equal(RedSoldier.neighborAggregates.nearest.ofType, BlueSoldier);
  const kept = [Unit.kind, Unit.side, Unit.alive, Unit.radius, Unit.armor, Transform.x, Transform.y, Watch.steel, Watch.steelCount, Watch.steelList];
  const row = [NeighborAggregates.nearestCount, NeighborAggregates.nearestIndex, NeighborAggregates.nearestSlots];
  const { overlapCircle } = Grid;
  const rifle = SOLDIERS.findIndex((is) => is.key === 'rifle');
  const { weapon } = SOLDIERS[rifle];
  try {
    // 0: ours. 1 to 3: theirs, in sight, dead, and too far. 4: their tank.
    Unit.kind = Uint8Array.of(rifle, rifle, rifle, rifle, FIRST_VEHICLE + 1);
    Unit.side = Uint8Array.of(0, 1, 1, 1, 1);
    Unit.alive = Uint8Array.of(1, 1, 0, 1, 1);
    Unit.radius = Float32Array.of(5, 5, 5, 5, 25);
    Unit.armor = Uint8Array.of(0, 0, 0, 0, 2);
    Transform.x = Float32Array.of(1000, 1150, 1020, 1400, 1060);
    Transform.y = new Float32Array(5).fill(1000);
    Watch.steel = new Uint8Array(2 * CELLS);
    Watch.steelCount = Int32Array.of(0, 0);
    Watch.steelList = new Int32Array(2 * (Watch.schema.steelList.length / 2));
    NeighborAggregates.nearestSlots = 4;
    NeighborAggregates.nearestCount = Uint16Array.of(3, 0, 0, 0, 0);
    NeighborAggregates.nearestIndex = Int32Array.of(2, 1, 3, 0, ...new Array(16).fill(0));
    assert.equal(pick(0, weapon, 228), 1);
    Unit.alive[1] = 0;
    assert.equal(pick(0, weapon, 228), -1);
    // Their tank is by it.
    showSteel(1, Transform.x[4], Transform.y[4]);
    Watch.steelCount[1] = 1;
    Watch.steelList[Watch.steelList.length / 2] = 4;
    assert.equal(pick(0, weapon, 228), 4);
    // And the tank shoots at whom the grid finds.
    Grid.overlapCircle = (x, y, reach, out) => {
      assert.deepEqual([x, y, reach], [1060, 1000, 290]);
      out[0] = 0;
      return 1;
    };
    assert.equal(pick(4, VEHICLES[1].weapon, 290), 0);
  } finally {
    Grid.overlapCircle = overlapCircle;
    [Unit.kind, Unit.side, Unit.alive, Unit.radius, Unit.armor, Transform.x, Transform.y, Watch.steel, Watch.steelCount, Watch.steelList] = kept;
    [NeighborAggregates.nearestCount, NeighborAggregates.nearestIndex, NeighborAggregates.nearestSlots] = row;
  }
});

test('a soldier keeps to its right of who comes, goes round who stands, asks its own to step aside, and does not turn into a wall', () => {
  const { Grid, RigidBody, Transform } = WEED;
  const { overlapCircle } = Grid;
  const columns = { Unit: ['side', 'kind', 'alive', 'order', 'viaX', 'viaY'], Man: ['wayX', 'wayY', 'fights', 'phase', 'aside', 'yieldX', 'yieldY', 'yieldMs'], RigidBody: ['vx', 'vy'], Transform: ['x', 'y'] };
  const of = { Unit, Man, RigidBody, Transform };
  const kept = Object.entries(columns).flatMap(([name, keys]) => keys.map((key) => [of[name], key, of[name][key]]));
  // 0 goes east; 1 is the other.
  const meet = (other, solid = () => false) => {
    for (const [name, keys] of Object.entries(columns)) for (const key of keys) of[name][key] = new Float32Array(2);
    Unit.kind.fill(RIFLES);
    Unit.alive.fill(1);
    Man.aside.fill(1);
    Transform.x.set([1000, 1000 + other.dx]);
    Transform.y.set([1000, 1000 + other.dy]);
    Man.wayX[0] = 1;
    Man.wayX[1] = other.wayX ?? 0;
    RigidBody.vx[1] = 60 * (other.wayX ?? 0);
    Unit.viaX.set([5000, other.viaX ?? 0]);
    Unit.order[1] = other.order ?? 0;
    Man.fights[1] = other.fights ?? 0;
    onGrid(solid, () => look(0, 1000, 1000, 1, 0, 60));
    return { ...seen, asked: Man.yieldMs[1] > 0 ? Math.sign(Man.yieldY[1]) : 0 };
  };
  try {
    Grid.overlapCircle = (x, y, reach, out) => {
      out.set([0, 1]);
      return 2;
    };
    const comes = meet({ dx: 20, dy: 0, wayX: -1 });
    assert.ok(comes.comes && comes.wayX > 0 && comes.wayY > 0.3, 'to its right, which is down the screen');
    const walled = meet({ dx: 20, dy: 0, wayX: -1 }, (c, r) => r === 31);
    assert.deepEqual([walled.wayX, walled.wayY], [1, 0], 'a wall on that side: straight on');
    // Who stands to its right is passed by the left, and steps to its own right.
    const stands = meet({ dx: 14, dy: 5 });
    assert.ok(stands.wayY < -0.3 && !stands.comes);
    assert.equal(stands.asked, 1);
    assert.equal(meet({ dx: 14, dy: 5, fights: 1 }).asked, 0, 'who fires is not asked');
    assert.equal(meet({ dx: 14, dy: 5, viaX: 5000 }).arrived, true, 'who was sent to the same place stands there already');
    // Behind somebody it does not turn; beside somebody neither.
    assert.deepEqual([meet({ dx: 16, dy: 0, wayX: 1 }).wayY, meet({ dx: 8, dy: 16 }).wayY], [0, 0]);
  } finally {
    Grid.overlapCircle = overlapCircle;
    for (const [component, key, column] of kept) component[key] = column;
  }
});

test('what is left of a tank is its own hull and turret, burnt, pointing the same way, and has the picture that its stamp looks for', () => {
  const { spritesheets } = WarScene.assets;
  const read = (name) => JSON.parse(readFileSync(root + spritesheets[name].json.slice(1), 'utf8'));
  const [hull, burnt, turrets, turret] = [read('apc_blue'), read('apc_burnt'), read('turrets_burnt'), read('turret_heavy_blue')];
  // Without heights it would be drawn behind the dust that the unburnt one is before.
  for (const name of ['apc_burnt', 'turrets_burnt']) assert.ok(existsSync(root + spritesheets[name].heightMap.slice(1)), name);
  assert.equal(Object.keys(burnt.directions.burnt).length, 16);
  for (const [angle, picture] of Object.entries(burnt.directions.burnt)) {
    const row = rowOf(Number(angle));
    assert.deepEqual([picture, hull.directions.move[angle], turret.directions.aim[angle]], [`burnt_${row}`, `hull_${row}`, `aim_${row}`]);
    assert.ok(burnt.frames[burnt.animations[picture][0]], picture);
    for (const { turret: name } of VEHICLES) assert.ok(turrets.frames[turrets.animations[`${name}_${row}`]?.[0]], `${name} ${row}`);
    for (const { turret: name } of VEHICLES) assert.equal(turrets.directions[name][angle], `${name}_${row}`);
  }
  const [was, is, tops] = ['apc_blue', 'apc_burnt', 'turrets_burnt'].map((name) => decodePng(readFileSync(root + spritesheets[name].png)));
  const alpha = ({ data, width }, x, y) => data[(y * width + x) * 4 + 3];
  // The same outline as the hull it was.
  for (let y = 0; y < is.height; y++) for (let x = 0; x < is.width; x++) assert.equal(alpha(is, x, y), alpha(was, x, y), `${x}, ${y}`);
  // A turret's stamp goes by the middle of what is drawn: the point it spins about, or it would not lie under the one that burns.
  const CELL_PX = 144;
  for (const [sheet, atX, atY] of [[tops, 70, 57]]) {
    for (let cy = 0; cy < sheet.height; cy += CELL_PX) for (let cx = 0; cx < sheet.width; cx += CELL_PX) {
      const [xs, ys] = [[], []];
      for (let y = 0; y < CELL_PX; y++) for (let x = 0; x < CELL_PX; x++) if (alpha(sheet, cx + x, cy + y) > 0) {
        xs.push(x);
        ys.push(y);
      }
      const middle = (all) => (all.reduce((a, b) => Math.min(a, b)) + all.reduce((a, b) => Math.max(a, b)) + 1) / 2;
      assert.deepEqual([middle(xs), middle(ys)], [atX, atY], `${cx}, ${cy}`);
    }
  }
});

test('a hull and its wreck take the floor they are drawn on, whichever way they point, as a shape the physics takes', () => {
  const long = HULL[0][0] - HULL[3][0];
  for (const heading of [0, 0.4, 1.2, Math.PI / 2, 2.5, -2]) {
    const flat = hullOnFloor(Math.cos(heading), Math.sin(heading), 1.2);
    const corners = HULL.map((_, k) => [flat[k * 2], flat[k * 2 + 1]]);
    // Convex, and its corners the way round that makePolygon asks for.
    for (const [k, [x, y]] of corners.entries()) {
      const [ax, ay] = corners[(k + 1) % corners.length];
      const [bx, by] = corners[(k + 2) % corners.length];
      assert.ok((ax - x) * (by - ay) - (ay - y) * (bx - ax) > 0, `${heading} ${k}`);
    }
    // As long as it is seen that way.
    const reach = Math.max(...corners.map(([x, y]) => x * Math.cos(heading) + (y / HULL_FLOOR) * Math.sin(heading)));
    assert.ok(Math.abs(reach - (long / 2) * 1.2) < 1e-9, `${heading}: ${reach}`);
  }
});

test('what a blast throws goes up, comes down when it should and lies on the floor, not under it', () => {
  const { SpriteRenderer, Transform } = WEED;
  const kept = [Transform.x, Transform.y, Transform.z, Transform.setPosition, Transform.setZ, SpriteRenderer.setSpriteRotation];
  const thrown = ['vx', 'vy', 'vz', 'tilt', 'tumbles'].map((key) => [key, Thrown[key]]);
  try {
    [Transform.x, Transform.y, Transform.z] = [Float32Array.of(100), Float32Array.of(100), Float32Array.of(0)];
    Transform.setPosition = (i, x, y) => {
      Transform.x[i] = x;
      Transform.y[i] = y;
    };
    Transform.setZ = (i, z) => {
      Transform.z[i] = z;
    };
    SpriteRenderer.setSpriteRotation = () => {};
    for (const [key] of thrown) Thrown[key] = new Float32Array(1);
    Thrown.vx[0] = 30;
    Thrown.vz[0] = 560;
    let seconds = 0;
    let highest = 0;
    for (;;) {
      seconds += 1 / 60;
      const down = soar(0, 1 / 60);
      highest = Math.max(highest, Transform.z[0]);
      if (down) break;
      assert.ok(seconds < 10, 'it never comes down');
    }
    assert.ok(Math.abs(seconds - (2 * 560) / GRAVITY) < 0.05, `${seconds} s`);
    // What a turret goes by to turn over once, and come down upright.
    assert.ok(Math.abs(seconds - flightSeconds(0, 560)) < 0.05 && flightSeconds(30, 560) > flightSeconds(0, 560));
    assert.ok(Math.abs(highest - 560 ** 2 / (2 * GRAVITY)) < 8, `${highest} px`);
    assert.equal(Transform.z[0], 0);
    assert.ok(Math.abs(Transform.x[0] - 100 - 30 * seconds) < 0.1);
  } finally {
    [Transform.x, Transform.y, Transform.z, Transform.setPosition, Transform.setZ, SpriteRenderer.setSpriteRotation] = kept;
    for (const [key, column] of thrown) Thrown[key] = column;
  }
});

test('each tongue of flame and each ball of fire has the eight pictures of its life, whole, and its middle does not move from one to the next', () => {
  const { json, png } = WarScene.assets.spritesheets.flames;
  const { frames, animations } = JSON.parse(readFileSync(root + json.slice(1), 'utf8'));
  const { data, width } = decodePng(readFileSync(root + png.slice(1)));
  assert.deepEqual(Object.keys(animations), [...[0, 1, 2, 3, 4].map((k) => `flame_${k}`), ...[0, 1, 2].map((k) => `ball_${k}`)]);
  for (const names of Object.values(animations)) {
    assert.equal(names.length, 8);
    for (const name of names) {
      const { x, y, w, h } = frames[name].frame;
      const alpha = (px, py) => data[((y + py) * width + x + px) * 4 + 3];
      // A particle goes by the middle of what is drawn: these two keep it at the cell's.
      assert.ok(alpha(0, 0) > 0 && alpha(w - 1, h - 1) > 0, name);
      let edge = 0;
      for (let px = 0; px < w; px++) edge = Math.max(edge, alpha(px, 0), alpha(px, h - 1));
      for (let py = 0; py < h; py++) edge = Math.max(edge, alpha(0, py), alpha(w - 1, py));
      assert.ok(edge < 12, `${name} is cut by its cell: ${edge}`);
    }
  }
});

/** What `draw` emits: a list of [x, y, z, count, dirX, dirY]. */
function emitsOf(draw) {
  const { ParticleEmitter } = WEED;
  const calls = [];
  const both = [ParticleEmitter, ParticleEmitter.withScaleFactor(1)]; // the emitter, and the chain its with* return
  const kept = both.map((one) => one.emitPreset);
  for (const one of both) one.emitPreset = (preset, ...where) => calls.push(where);
  try {
    draw();
  } finally {
    both.forEach((one, k) => (one.emitPreset = kept[k]));
  }
  return calls;
}

test('a drawn blast stands on the floor, as wide as its fireball, in a few dozen particles whatever its size', () => {
  for (const radius of [10, 22, 38, 125]) {
    const calls = emitsOf(() => drawnBlast(1000, 800, radius));
    const particles = calls.reduce((sum, [, , , count]) => sum + count, 0);
    assert.ok(particles > 10 && particles < 120, `${radius} px: ${particles} particles`);
    for (const [x, y, z] of calls) {
      assert.ok(Math.abs(x - 1000) <= radius && z >= 0, `${radius} px: (${x}, ${y}), ${z} up`);
      assert.ok(y >= 800 && y < 800 + 15 + radius * 0.3, `${radius} px: ${y - 800} px nearer than the blast`);
    }
  }
});

test("a frame of a flamethrower's jet is two or three particles that fly where it points", () => {
  for (let k = 0; k < 20; k++) {
    const calls = emitsOf(() => throwFlames(100, 200, 17, 0.6, -0.8));
    assert.ok(calls.length === 2 || calls.length === 3);
    for (const [, , , count, dirX, dirY] of calls) assert.deepEqual([count, dirX, dirY], [1, 0.6, -0.8]);
  }
});

test('a turret that burns on the floor goes from its color to black', () => {
  assert.deepEqual([between(0x26211e, 0x7c6e66, 1), between(0x26211e, 0x7c6e66, 0), between(0x000000, 0x806040, 0.5)], [0x7c6e66, 0x26211e, 0x403020]);
});

test('a soldier goes round a wreck by its nearer end', () => {
  const { Grid, Transform } = WEED;
  const { overlapCircle } = Grid;
  const kept = [Unit.side, Unit.kind, Unit.alive, Man.aside, WreckState.vehicle, WreckState.pointsC, WreckState.pointsS, Transform.x, Transform.y, Wreck.startIndex, Wreck.poolSize];
  try {
    Grid.overlapCircle = (x, y, reach, out) => {
      out[0] = 1;
      return 1;
    };
    [Unit.side, Unit.kind, Unit.alive] = [new Uint8Array(2), new Uint8Array(2), Uint8Array.of(1, 0)];
    Man.aside = Int8Array.of(1, 1);
    WreckState.vehicle = new Uint8Array(2);
    [Wreck.startIndex, Wreck.poolSize] = [1, 1];
    Transform.x = Float32Array.of(1000, 1040);
    // It lies across the way.
    [WreckState.pointsC, WreckState.pointsS] = [Float32Array.of(1, 0), Float32Array.of(0, 1)];
    for (const [dy, way] of [[12, -1], [-12, 1]]) {
      Transform.y = Float32Array.of(1000, 1000 + dy);
      onGrid(() => false, () => look(0, 1000, 1000, 1, 0, 60));
      assert.equal(Math.sign(seen.wayY), way);
    }
  } finally {
    Grid.overlapCircle = overlapCircle;
    [Unit.side, Unit.kind, Unit.alive, Man.aside, WreckState.vehicle, WreckState.pointsC, WreckState.pointsS, Transform.x, Transform.y, Wreck.startIndex, Wreck.poolSize] = kept;
  }
});

test('in the maze every room can be reached, a tank fits in each hall, and it is the same one each time', () => {
  const numbers = () => {
    let seed = 7;
    return () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  };
  const walls = mazeWalls(numbers());
  assert.deepEqual(mazeWalls(numbers()), walls);
  const solid = new Set(walls.map(({ cell }) => cell));
  assert.equal(solid.size, walls.length);
  for (const { cell, x, y } of walls) assert.equal(Math.floor(y / CELL) * COLUMNS + Math.floor(x / CELL), cell);
  // From one room, all the others: and four cells free each way in every one of them.
  const cellAt = ({ x, y }) => Math.floor(y / CELL) * COLUMNS + Math.floor(x / CELL);
  const reached = new Set([cellAt(roomAt(0, 0))]);
  for (const cell of reached) for (const next of [cell - 1, cell + 1, cell - COLUMNS, cell + COLUMNS]) if (!solid.has(next)) reached.add(next);
  for (let r = 0; r < ROOMS_Y; r++) {
    for (let c = 0; c < ROOMS_X; c++) {
      const room = roomAt(roomAt(0, 0).x + c * ROOM, roomAt(0, 0).y + r * ROOM);
      assert.ok(reached.has(cellAt(room)), `room ${c}, ${r}`);
      for (const [dx, dy] of [[-2, -2], [1, -2], [-2, 1], [1, 1]]) assert.ok(!solid.has(cellAt(room) + dx + dy * COLUMNS), `room ${c}, ${r}: ${dx}, ${dy}`);
    }
  }
  // It is shut: nobody walks out of it.
  assert.ok(!reached.has(0));
});
