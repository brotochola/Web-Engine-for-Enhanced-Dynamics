import test from 'node:test';
import assert from 'node:assert/strict';

import { AWAY, SEATS } from '../../src/core/network/networkPlayers.js';
import { netPair } from '../helpers/netPair.mjs';

// Units that are born, move and die on the host, and what its clients have of them, over a wire that delays and reorders
// (netWorker.js, netSpawns.js, wasm/netState.c).

const CLASSES = [{ name: 'Rock', count: 40, networkSync: false }, { name: 'Man', count: 300 }, { name: 'Tank', count: 60 }];

/** The two pages' create(): the same on both. */
function create(side) {
  for (let i = 0; i < 40; i++) side.spawn(i, { x: i * 3, y: 1 }, false);
  for (let i = 40; i < 240; i++) side.spawn(i, { x: 100 + (i % 20) * 50, y: 100 + Math.floor(i / 20) * 50, team: i & 1 });
  for (let i = 340; i < 370; i++) side.spawn(i, { x: 3000, y: i * 5, rotation: 1.25, name: `tank ${i}` });
}

function assertSame(host, client, what) {
  const [a, b] = [host.transform, client.transform];
  for (let i = 0; i < host.n; i++) {
    assert.equal(b.active[i], a.active[i], `${what}: ${i} alive`);
    if (a.active[i] === 0) continue;
    assert.deepEqual(client.given[i], host.given[i], `${what}: what ${i} was given`);
    const d = Math.sqrt((a.x[i] - b.x[i]) ** 2 + (a.y[i] - b.y[i]) ** 2);
    assert.ok(d < 1.2, `${what}: ${i} is ${d.toFixed(2)} px off`);
    assert.ok(a.rotC[i] * b.rotC[i] + a.rotS[i] * b.rotS[i] > 0.995, `${what}: the way ${i} faces`);
  }
}

/** A host's frame of births, deaths and walks. */
function live(pair, { births = 0.4, deaths = 0.4 } = {}) {
  const { host, rnd } = pair;
  const { transform: t } = host;
  // There and back: no further than the world's edge, past which a place is told at it.
  const way = Math.floor(pair.now / 3000) % 2 ? 1 : -1;
  for (let i = 40; i < host.n; i++) {
    if (t.active[i] === 0) continue;
    if ((i * 7) % 3 !== 0) {
      t.x[i] += ((i % 5) - 2) * 0.4 * way;
      t.y[i] += ((i % 7) - 3) * 0.3 * way;
    }
  }
  if (rnd() < deaths) {
    const i = 40 + Math.floor(rnd() * (host.n - 40));
    if (t.active[i] === 1) {
      host.despawn(i);
      // Its place is another's in the same frame, as a free list gives it.
      if (rnd() < 0.5) host.spawn(i, { x: rnd() * 4000, y: rnd() * 4000, again: true });
    }
  }
  if (rnd() < births) {
    const i = 40 + Math.floor(rnd() * (host.n - 40));
    if (t.active[i] === 0) host.spawn(i, { x: rnd() * 4000, y: rnd() * 4000, team: Math.floor(rnd() * 9), path: [1, 2, i] });
  }
}

test('what both pages made the same is not told: a scene that stands still costs nothing', async (t) => {
  const pair = await netPair(t, { classes: CLASSES });
  create(pair.host);
  pair.step(200);
  const client = await pair.client(create);
  pair.connect(client);
  pair.step(1000);
  const { units, born, gone } = pair.host.misc.report();
  assert.deepEqual([units, born, gone], [0, 0, 0]);
  assert.equal(client.born + client.ended, 0);
  assertSame(pair.host, client, 'at the start');
  // One takes a step: it goes, and no other.
  pair.host.transform.x[50] += 30;
  pair.step(600);
  assert.equal(pair.host.misc.report().units, 2, 'that it goes, and that it stands');
  assertSame(pair.host, client, 'after a step');
});

test('one who comes in the middle is told who came and who went since create(), and until then it is joining', async (t) => {
  const pair = await netPair(t, { classes: CLASSES, late: () => 30 });
  const { host } = pair;
  create(host);
  pair.step(100);
  // Of every block somebody goes; two places are another's; one is born.
  for (let i = 45; i < 240; i += 30) host.despawn(i);
  for (const i of [46, 200]) {
    host.despawn(i);
    host.spawn(i, { x: 900 + i, y: 77, team: 5 });
  }
  host.spawn(300, { x: 1, y: 2, team: 3 });
  host.transform.x[60] += 50;
  pair.step(3000);
  const client = await pair.client(create);
  const joining = () => Atomics.load(client.seats.ints, SEATS.CATCHING_UP);
  const during = [];
  const { spawn, despawn } = client;
  client.spawn = (...args) => during.push(joining()) && spawn.apply(client, args);
  client.despawn = (i) => during.push(joining()) && despawn.call(client, i);
  pair.connect(client);
  assert.equal(joining(), 1);
  pair.step(1000);
  assertSame(host, client, 'the late one');
  const { born, gone } = host.misc.report();
  assert.deepEqual([born, gone], [3, 7], 'only what is not as create() made it');
  assert.deepEqual([client.born, client.ended], [3, 9]);
  assert.ok(during.length === 12 && during.every((on) => on === 1), 'all of it while it joins');
  assert.equal(joining(), 0);
  host.despawn(61);
  pair.step(500);
  assert.equal(during.at(-1), 0, 'and this happened now');
});

test('with births, deaths and moves over a bad wire, every page ends with the same units', async (t) => {
  // Some packets come late, after others sent well after them.
  const pair = await netPair(t, { classes: CLASSES, players: 3, seed: 5, late: (rnd) => (rnd() < 0.15 ? 100 + rnd() * 400 : 20 + rnd() * 15) });
  create(pair.host);
  pair.step(100);
  const first = await pair.client(create);
  pair.connect(first);
  pair.step(20000, () => live(pair));
  // One that comes in the middle, whose create() made something else in places.
  const second = await pair.client((side) => {
    create(side);
    side.despawn(100);
    side.spawn(41, { x: 9, y: 9, wrong: true });
    side.spawn(300, { x: 9, y: 9, wrong: true });
  });
  pair.connect(second);
  pair.step(20000, () => live(pair));
  pair.step(2500);
  const report = pair.host.misc.report();
  assert.ok(first.born > 300 && first.ended > 300, `${first.born} born and ${first.ended} gone on the first`);
  assert.equal(first.puppets.stats.refused + second.puppets.stats.refused + first.misc.stats.refused + second.misc.stats.refused, 0);
  assertSame(pair.host, first, 'the first');
  assertSame(pair.host, second, 'the second');
  assert.ok(report.clients.length === 2 && report.born > 600);
});

test('a unit appears and goes when its moment is drawn, and one born and dead at once is seen', async (t) => {
  const pair = await netPair(t, { classes: [{ name: 'Man', count: 16 }] });
  const { host } = pair;
  host.spawn(0, { x: 5, y: 5 });
  const client = await pair.client((side) => side.spawn(0, { x: 5, y: 5 }));
  pair.connect(client);
  pair.step(1000);
  let from = NaN;
  let until = NaN;
  let bornAt = 0;
  const each = (now) => {
    if (now === 2000 + 30) {
      host.spawn(3, { x: 50, y: 60, boom: 1 });
      bornAt = now;
    }
    if (now === bornAt + 150) host.despawn(3);
    if (client.transform.active[3] === 1) {
      from = Number.isNaN(from) ? now - 10 : from;
      until = now;
      assert.deepEqual(client.given[3], { x: 50, y: 60, boom: 1 });
    }
  };
  pair.step(1200, each);
  // The client draws a moment behind: a send may hold it up to its period, and then it goes on for as long as it lived.
  assert.ok(from - bornAt >= 80 && from - bornAt < 230, `seen after ${from - bornAt} ms`);
  assert.ok(Math.abs(until - from - 150) <= 100, `for ${until - from} ms of its 150`);
  assert.deepEqual([client.born, client.ended], [1, 1]);
});

test('a place taken again and again in a frame has the last one, whatever comes first', async (t) => {
  let k = 0;
  // Every other packet waits half a second: the lives of a place come in any order.
  const pair = await netPair(t, { classes: [{ name: 'Man', count: 8 }], late: () => (k++ % 2 === 0 ? 500 : 10) });
  const { host } = pair;
  const client = await pair.client();
  pair.connect(client);
  let life = 0;
  pair.step(6000, (now) => {
    if (now % 70 !== 0) return;
    if (host.transform.active[2] === 1) host.despawn(2);
    if (life % 4 !== 3) host.spawn(2, { x: life, y: 1, life });
    life++;
  });
  if (host.transform.active[2] === 0) host.spawn(2, { x: 1, y: 1, life: -1 });
  pair.step(1500);
  assertSame(host, client, 'the last');
  assert.equal(client.puppets.stats.refused, 0);
});

test('with little room the new ones go first and none is left out for good; the old ones go on being told', async (t) => {
  const pair = await netPair(t, { classes: [{ name: 'Man', count: 3000 }], network: { maxKbps: 200 } });
  const { host } = pair;
  for (let i = 0; i < 1000; i++) host.spawn(i, { x: i, y: 10, kind: i % 3 });
  const client = await pair.client();
  pair.connect(client);
  pair.step(12000, () => {
    for (let i = 0; i < 1000; i++) host.transform.y[i] += 0.3;
  });
  for (let i = 1000; i < 3000; i++) host.spawn(i, { x: i, y: 500, kind: i % 3 });
  pair.step(1000, () => {
    for (let i = 0; i < 1000; i++) host.transform.y[i] += i % 2 ? 0.5 : -0.5;
  });
  assert.ok(client.born > 1100 && client.born < 3000, `${client.born} by now`);
  pair.step(25000);
  assertSame(host, client, 'at the end');
  assert.ok(host.misc.report().bytes / (pair.now / 1000) < 40000, 'inside its cap');
});

test('a client that leaves is told no more, and the next one in its seat hears it all', async (t) => {
  const pair = await netPair(t, { classes: CLASSES });
  create(pair.host);
  pair.step(100);
  const client = await pair.client(create);
  pair.connect(client);
  pair.step(500);
  pair.host.misc.detach(1);
  const sent = client.channel.sent;
  pair.step(1000, () => live(pair));
  assert.equal(client.channel.sent, sent);
  pair.clients.length = 0;
  const next = await pair.client(create);
  pair.connect(next);
  pair.step(1500);
  assertSame(pair.host, next, 'the next');
});

test('a page out of reach is away on the host, and waits for it; one that is hidden is told nothing until it is back', async (t) => {
  let cut = false;
  const pair = await netPair(t, { classes: CLASSES, late: () => (cut ? 1e9 : 20) });
  const { host } = pair;
  create(host);
  pair.step(100);
  const client = await pair.client(create);
  pair.connect(client);
  pair.step(3000, () => live(pair));
  const silent = () => Atomics.load(client.seats.ints, SEATS.SILENT);
  assert.deepEqual([host.seats.isAway(1), silent()], [false, 0]);
  cut = true;
  pair.step(1000, () => live(pair));
  assert.deepEqual([host.seats.isAway(1), silent()], [false, 0], 'a second is nothing');
  pair.step(1000);
  assert.deepEqual([host.seats.isAway(1, AWAY.SILENT), silent()], [true, 1]);

  // Another, whose page is hidden: not a packet, and then all that is not as it has it.
  const other = await netPair(t, { classes: CLASSES, seed: 8, late: () => 20 });
  create(other.host);
  other.step(100);
  const page = await other.client(create);
  other.connect(page);
  other.step(1000, () => live(other));
  other.host.seats.setAway(1, AWAY.HIDDEN, true);
  other.step(100);
  const { bytes } = other.host.misc.report();
  other.step(20000, () => live(other));
  assert.equal(other.host.misc.report().bytes, bytes);
  assert.equal(other.host.seats.isAway(1, AWAY.SILENT), false, 'that it is hidden is no silence');
  other.host.seats.setAway(1, AWAY.HIDDEN, false);
  other.step(1500);
  assertSame(other.host, page, 'back');
  assert.equal(other.host.seats.isAway(1), false);
});

