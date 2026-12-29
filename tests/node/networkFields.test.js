import test from 'node:test';
import assert from 'node:assert/strict';

import { WordSpan, nextChange } from '../../src/util/changedWords.js';
import { netPair } from '../helpers/netPair.mjs';

// The fields that travel besides where a unit is (netFields.js): a component's and a SharedResource's, over a wire that delays
// and reorders.

const LATE = (rnd) => (rnd() < 0.15 ? 100 + rnd() * 400 : 20 + rnd() * 15);
const CLASSES = [
  { name: 'Man', count: 200, fields: { Health: { hp: Uint8Array, armor: Float32Array, deaths: Uint16Array }, Gun: { aim: Float32Array, ammo: Int16Array } },
    networkSync: { Health: ['hp', 'armor'], Gun: { aim: { smooth: 'angle' }, ammo: true } } },
  { name: 'Tree', count: 77, fields: { Health: { hp: Uint8Array, armor: Float32Array, deaths: Uint16Array } }, networkSync: { Health: ['hp'] } },
];
/** What an onSpawned does. */
const spawned = (side, i, config) => {
  const { Health, Gun } = side.parts;
  Health.hp[i] = config.hp ?? 100;
  Health.armor[i] = 1.5;
  Health.deaths[i] = 0;
  if (i < 200) {
    Gun.aim[i] = 0;
    Gun.ammo[i] = 30;
  }
};
const create = (side) => {
  for (let i = 0; i < 100; i++) side.spawn(i, { x: i * 10, y: 50 });
  for (let i = 200; i < 277; i++) side.spawn(i, { x: i * 10, y: 500, hp: 40 + (i % 9) });
};

function assertSame(host, client, what) {
  for (let i = 0; i < host.n; i++) {
    assert.equal(client.transform.active[i], host.transform.active[i], `${what}: ${i} alive`);
    if (host.transform.active[i] === 0) continue;
    const of = (side) => [side.parts.Health.hp[i], ...(i < 200 ? [side.parts.Health.armor[i], side.parts.Gun.aim[i], side.parts.Gun.ammo[i]] : [])];
    assert.deepEqual(of(client), of(host), `${what}: the fields of ${i}`);
  }
}

test('a field that changes is there on every page when its moment is drawn, and one that does not costs nothing', async (t) => {
  const pair = await netPair(t, { classes: CLASSES, spawned });
  const { host } = pair;
  create(host);
  pair.step(100);
  const client = await pair.client(create);
  pair.connect(client);
  pair.step(1000);
  assert.equal(host.misc.report().cells, 0, 'what both made is not told');
  host.parts.Health.hp[7] = 55;
  host.parts.Health.deaths[7] = 9; // not in networkSync
  host.transform.x[7] += 40;
  const at = pair.now;
  let seen = NaN;
  let moved = NaN;
  pair.step(600, (now) => {
    if (client.parts.Health.hp[7] === 55 && Number.isNaN(seen)) seen = now - at;
    if (client.transform.x[7] > 80 && Number.isNaN(moved)) moved = now - at;
  });
  assert.ok(seen > 90 && seen < 250, `after ${seen} ms`);
  assert.ok(Math.abs(seen - moved) <= 110, `with what else happened to it (it moved after ${moved})`);
  assert.equal(client.parts.Health.deaths[7], 0);
  const { cells } = host.misc.report();
  assert.ok(cells > 0 && cells < 8, `${cells} bytes for one cell`);
});

test('through births, deaths and a bad wire, every page ends with the same fields', async (t) => {
  const pair = await netPair(t, { classes: CLASSES, spawned, players: 3, seed: 9, late: LATE });
  const { host, rnd } = pair;
  create(host);
  pair.step(100);
  const first = await pair.client(create);
  pair.connect(first);
  const live = () => {
    const { Health, Gun } = host.parts;
    for (let k = 0; k < 6; k++) {
      const i = Math.floor(rnd() * host.n);
      if (host.transform.active[i] === 0) continue;
      const r = rnd();
      if (r < 0.4) Health.hp[i] = Math.floor(rnd() * 256);
      else if (r < 0.6) Health.armor[i] = rnd() * 3;
      else if (i < 200) Gun.ammo[i] = Math.floor(rnd() * 60000 - 30000);
      if (i < 200) Gun.aim[i] = (rnd() - 0.5) * 6.2;
      if (r > 0.93) {
        host.despawn(i);
        if (rnd() < 0.7) host.spawn(i, { x: rnd() * 4000, y: 9, hp: Math.floor(rnd() * 200) });
      }
    }
    const i = Math.floor(rnd() * host.n);
    if (host.transform.active[i] === 0 && rnd() < 0.3) host.spawn(i, { x: 5, y: 9 });
  };
  pair.step(8000, live);
  const second = await pair.client((side) => {
    create(side);
    side.parts.Health.hp[30] = 1; // its own
  });
  pair.connect(second);
  pair.step(8000, live);
  pair.step(2500);
  assertSame(host, first, 'the first');
  assertSame(host, second, 'the second');
  assert.equal(first.puppets.stats.refused + second.puppets.stats.refused, 0);
});

test('a smooth one goes to its new value over the time between sends, an angle by the short way', async (t) => {
  const pair = await netPair(t, { classes: CLASSES, spawned });
  const { host } = pair;
  create(host);
  host.parts.Gun.aim[3] = 3;
  const client = await pair.client((side) => {
    create(side);
    side.parts.Gun.aim[3] = 3;
  });
  pair.connect(client);
  pair.step(600);
  let worst = 0;
  let last = 3;
  pair.step(3000, () => {
    // 2 radians a second: past pi and round.
    host.parts.Gun.aim[3] = ((host.parts.Gun.aim[3] + 0.02 + Math.PI) % (2 * Math.PI)) - Math.PI;
    const aim = client.parts.Gun.aim[3];
    const step = Math.abs(Math.atan2(Math.sin(aim - last), Math.cos(aim - last)));
    worst = Math.max(worst, step);
    last = aim;
  });
  assert.ok(worst < 0.09, `at most ${worst.toFixed(3)} radians in a frame of 0.02`);
  assert.ok(Math.abs(last - 3) > 0.5);
  pair.step(500);
  assert.equal(client.parts.Gun.aim[3], host.parts.Gun.aim[3]);
});

const COLS = 128;
const ROWS = 100;
const GRID = [{
  name: 'Soil',
  schema: { amount: { type: Float32Array, length: COLS * ROWS }, material: { type: Uint8Array, length: COLS * ROWS }, scratch: { type: Float32Array, length: 10 } },
  networkSync: { amount: { width: COLS, tolerance: 0.02 }, material: { width: COLS } },
}];
const sow = (side) => {
  side.spawn(0, { x: 1, y: 1 });
  for (let c = 0; c < COLS * ROWS; c++) {
    side.Soil.amount[c] = Math.fround(Math.sin(c) * 0.5 + 0.5);
    side.Soil.material[c] = c % 7;
  }
};
/** A hole of radius `r`, as an explosion's. */
function dig(side, x, y, r) {
  let cells = 0;
  for (let j = Math.max(0, y - r); j < Math.min(ROWS, y + r); j++) {
    for (let i = Math.max(0, x - r); i < Math.min(COLS, x + r); i++) {
      if ((i - x) ** 2 + (j - y) ** 2 >= r * r) continue;
      side.Soil.amount[j * COLS + i] = 0;
      side.Soil.material[j * COLS + i] = 0;
      cells++;
    }
  }
  return cells;
}
function assertSoil(host, client, what) {
  let worst = 0;
  for (let c = 0; c < COLS * ROWS; c++) worst = Math.max(worst, Math.abs(host.Soil.amount[c] - client.Soil.amount[c]));
  assert.ok(worst <= 0.0201, `${what}: ${worst} off at most`);
  assert.deepEqual(client.Soil.material, host.Soil.material, what);
}

test('a terrain made from the seed is not told; a hole costs its cells; one who comes late gets the holes', async (t) => {
  const pair = await netPair(t, { classes: [{ name: 'Man', count: 16 }], resources: GRID, players: 3, late: LATE });
  const { host } = pair;
  sow(host);
  pair.step(100);
  const first = await pair.client(sow);
  pair.connect(first);
  pair.step(1000);
  assert.equal(host.misc.report().cells, 0);
  const cells = dig(host, 40, 40, 12);
  host.Soil.scratch.fill(7); // nobody's business
  pair.step(1000);
  assertSoil(host, first, 'the first');
  const { cells: bytes } = host.misc.report();
  assert.ok(bytes < cells * 5.6, `${bytes} bytes for ${cells} cells of 5 bytes`);
  assert.equal(first.Soil.scratch[0], 0);
  // Less than its tolerance goes nowhere, however often; what adds up to more does.
  for (let k = 0; k < 40; k++) {
    for (let c = 0; c < 3000; c++) host.Soil.amount[c] += k % 2 ? 0.008 : -0.008;
    pair.step(20);
  }
  assert.ok(host.misc.report().cells - bytes < 4000 * 6, 'a hair up and down');
  const late = await pair.client(sow);
  pair.connect(late);
  const sent = late.channel.sent;
  pair.step(1500);
  assertSoil(host, late, 'the late one');
  assert.ok(late.channel.sent - sent < 3000 * 5 + cells * 8, `${late.channel.sent - sent} bytes of the ${COLS * ROWS * 5} there are`);
  dig(host, 100, 80, 15);
  pair.step(1500);
  assertSoil(host, first, 'the first, at the end');
  assertSoil(host, late, 'the late one, at the end');
});

test('a grid that changes whole on every frame shares the link with the units, and is whole when it stops', async (t) => {
  const pair = await netPair(t, { classes: [{ name: 'Man', count: 1000 }], resources: GRID, network: { maxKbps: 400 } });
  const { host } = pair;
  sow(host);
  for (let i = 1; i < 500; i++) host.spawn(i, { x: i * 5, y: 300 });
  const client = await pair.client((side) => {
    sow(side);
    for (let i = 1; i < 500; i++) side.spawn(i, { x: i * 5, y: 300 });
  });
  pair.connect(client);
  pair.step(4000, (now) => {
    for (let c = now % 3; c < COLS * ROWS; c += 3) host.Soil.amount[c] = ((c * 7 + now) % 100) / 100;
    for (let i = 1; i < 500; i++) host.transform.y[i] = 300 + Math.sin(now / 300 + i) * 40;
  });
  const { units, cells } = host.misc.report();
  assert.ok(units > 4000 && cells > 40000, `${units} moves and ${cells} bytes of soil`);
  pair.step(6000);
  assertSoil(host, client, 'at the end');
});

test('words compared as they lie, whatever the cells and where they begin', () => {
  const sab = new SharedArrayBuffer(4096);
  for (const [Type, offset, first, end] of [[Uint8Array, 5, 3, 500], [Uint16Array, 6, 1, 99], [Float32Array, 12, 2, 77], [Float64Array, 24, 1, 50], [Uint8Array, 0, 0, 1]]) {
    const live = new Type(sab, offset, end + 4);
    live.fill(1);
    const span = new WordSpan(live, first, end);
    const copy = span.copy();
    assert.equal(nextChange(span.words, copy.words, 0, span.words.length), span.words.length);
    for (const c of [first, first + ((end - first) >> 1), end - 1]) {
      assert.equal(copy.cells[c - span.base], 1);
      live[c] = 2;
      const w = nextChange(span.words, copy.words, 0, span.words.length);
      assert.ok(w < span.words.length, `${Type.name} ${c}`);
      const from = span.cellOf(w);
      assert.ok(from <= c && c < from + Math.max(1, 4 / Type.BYTES_PER_ELEMENT), `${Type.name}: cell ${c} is in word ${w}, of ${from}`);
      live[c] = 1;
    }
  }
});
