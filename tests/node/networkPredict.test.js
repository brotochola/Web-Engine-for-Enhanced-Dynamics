import test from 'node:test';
import assert from 'node:assert/strict';

import { Keyboard } from '../../src/core/keyboard.js';
import { SEAT } from '../../src/core/network/networkPlayers.js';
import { netPair } from '../helpers/netPair.mjs';

// One's own character (netPredict.js): on the client it does what its keys say at once, and stays where the host has it, over a
// wire of 100 ms there and back that is never on time.

const KEYS = { d: 0, a: 1, s: 2, w: 3 };
const CLASSES = [{
  name: 'Miner', count: 8, fields: { PlayerInput: { playerId: Int8Array }, Drive: { hp: Uint8Array, aim: Float32Array } },
  networkSync: { Drive: { hp: true, aim: { smooth: 'angle' } } }, ticks: true,
}, { name: 'Tree', count: 40 }];
const SPEED = 0.2;

const spawned = (side, i, config) => {
  if (i >= 8) return;
  side.parts.PlayerInput.playerId[i] = config.playerId;
  side.parts.Drive.hp[i] = 100;
  side.parts.Drive.aim[i] = 0;
};

/** The tick of a miner, on whatever page: with these keys, and the walls that page knows. */
function tick(side, i, isDown, ms, wall = Infinity) {
  const { x, y } = side.transform;
  const dx = (isDown('d') ? 1 : 0) - (isDown('a') ? 1 : 0);
  const dy = (isDown('s') ? 1 : 0) - (isDown('w') ? 1 : 0);
  if (x[i] + dx * SPEED * ms < wall) x[i] += dx * SPEED * ms;
  y[i] += dy * SPEED * ms;
  side.parts.Drive.aim[i] += dx * 0.03;
}

async function game(t, options = {}) {
  Keyboard.initialize(new Int32Array(new SharedArrayBuffer(4 * 8)), KEYS);
  const pair = await netPair(t, { classes: CLASSES, spawned, seed: 3, late: (rnd) => 45 + rnd() * 15, ...options });
  const { host } = pair;
  for (let i = 8; i < 48; i++) host.spawn(i, { x: i * 9, y: 9 });
  host.spawn(0, { x: 500, y: 500, playerId: 0 });
  const client = await pair.client((side) => {
    for (let i = 8; i < 48; i++) side.spawn(i, { x: i * 9, y: 9 });
    side.spawn(0, { x: 500, y: 500, playerId: 0 });
  });
  pair.connect(client);
  host.spawn(3, { x: 1000, y: 1000, playerId: 1 });
  const keys = new Int32Array(client.data.buffers.inputData);
  const walls = { host: Infinity, client: Infinity };
  /** Every frame's distance between where the client has it and where the host will. */
  const trail = [];
  const player = host.players[1];
  const down = (key) => player.keyboard.isDown(key);
  let press = () => {};
  const hostGame = (now) => {
    press(now);
    if (host.transform.active[3] === 1) tick(host, 3, down, 10, walls.host);
    trail.push({ now, host: host.transform.x[3] });
  };
  const clientGame = (side) => {
    if (side.puppets.prediction.has(3)) tick(side, 3, (key) => keys[KEYS[key]] === 1, 10, walls.client);
    trail[trail.length - 1].client = side.transform.x[3];
  };
  return {
    pair, host, client, trail, walls,
    hold: (key, on) => {
      keys[KEYS[key]] = on ? 1 : 0;
      if (on) keys[4 + KEYS[key]]++;
    },
    step: (ms, during = () => {}) => {
      press = during;
      pair.step(ms, hostGame, clientGame);
    },
  };
}

test('it answers on the next frame and, with nothing in its way, is where the host has it after the same keys', async (t) => {
  const g = await game(t);
  const { host, client } = g;
  host.seats.floats[host.seats.at(1) + SEAT.PING] = 100;
  g.step(1500);
  assert.equal(client.transform.active[3], 1);
  assert.ok(client.puppets.prediction.has(3) && !client.puppets.prediction.has(0));
  assert.equal(client.transform.x[3], 1000);

  g.hold('d', true);
  g.step(10);
  assert.ok(Math.abs(client.transform.x[3] - 1002) < 1e-3, `at once: ${client.transform.x[3]}`);
  assert.equal(host.transform.x[3], 1000, 'and the host has heard nothing yet');
  const steps = [];
  let last = client.transform.x[3];
  g.step(1500, () => {
    steps.push(client.transform.x[3] - last);
    last = client.transform.x[3];
  });
  const uneven = steps.slice(1).map((s) => Math.abs(s - 2));
  assert.ok(Math.max(...uneven) < 0.25, `every frame its 2 px, within ${Math.max(...uneven).toFixed(2)}`);
  g.hold('d', false);
  g.step(1000);
  assert.ok(Math.abs(client.transform.x[3] - host.transform.x[3]) < 0.4, `${client.transform.x[3]} and ${host.transform.x[3]} at the end`);
  assert.equal(client.puppets.prediction.stats.snaps, 0);
});

test('through a minute of turns it is never far from what the host makes of the same keys', async (t) => {
  const g = await game(t);
  const { host, client } = g;
  g.step(1000);
  const { rnd } = g.pair;
  let until = 0;
  let worst = 0;
  const { was } = client.puppets.prediction;
  client.puppets.prediction.was = function (i, x, y, angle) {
    const own = this.own.get(i);
    const at = own?.at(this._then);
    if (at) worst = Math.max(worst, Math.abs(own.of(own.x, at) - x), Math.abs(own.of(own.y, at) - y));
    was.call(this, i, x, y, angle);
  };
  g.step(60000, (now) => {
    if (now < until) return;
    until = now + 60 + rnd() * 500;
    for (const key of Object.keys(KEYS)) g.hold(key, rnd() < 0.35);
  });
  for (const key of Object.keys(KEYS)) g.hold(key, false);
  // A key is held here for as long as there but for the part of a frame: 2 px each way.
  assert.ok(worst < 4.1, `${worst.toFixed(1)} px at most`);
  g.step(1500);
  assert.ok(Math.abs(client.transform.x[3] - host.transform.x[3]) < 0.4 && Math.abs(client.transform.y[3] - host.transform.y[3]) < 0.4);
  assert.ok(Math.abs(client.parts.Drive.aim[3] - host.parts.Drive.aim[3]) < 0.25, 'its own fields are its own too');
});

test('what happens to it on the host alone is taken off little by little, and a jump at once', async (t) => {
  const g = await game(t);
  const { host, client } = g;
  g.step(1000);
  // Somebody pushes it.
  host.transform.y[3] += 30;
  let most = 0;
  let last = client.transform.y[3];
  g.step(900, () => {
    most = Math.max(most, Math.abs(client.transform.y[3] - last));
    last = client.transform.y[3];
  });
  assert.ok(Math.abs(client.transform.y[3] - 1030) < 0.4, `${client.transform.y[3]}`);
  assert.ok(most < 6, `${most.toFixed(1)} px a frame at most`);
  assert.equal(client.puppets.prediction.stats.snaps, 0);
  // A wall that this page does not know.
  g.walls.host = 1100;
  g.hold('d', true);
  g.step(3000);
  g.hold('d', false);
  g.step(1500);
  assert.ok(Math.abs(client.transform.x[3] - host.transform.x[3]) < 0.4 && host.transform.x[3] < 1100, `${client.transform.x[3]} and ${host.transform.x[3]}`);
  host.transform.x[3] = 3000;
  g.step(250);
  assert.ok(Math.abs(client.transform.x[3] - 3000) < 0.4, 'a door');
  assert.equal(client.puppets.prediction.stats.snaps, 1);
});

test('its wounds are the host\'s to say, and the fields its own tick writes are not undone', async (t) => {
  const g = await game(t);
  const { host, client } = g;
  g.step(1000);
  host.parts.Drive.hp[3] = 60;
  let after = NaN;
  const from = g.pair.now;
  g.step(500, (now) => {
    if (Number.isNaN(after) && client.parts.Drive.hp[3] === 60) after = now - from;
  });
  assert.ok(after < 190, `heard after ${after} ms, with no moment behind`);
  g.hold('d', true);
  let back = 0;
  let last = client.parts.Drive.aim[3];
  g.step(1200, () => {
    back = Math.min(back, client.parts.Drive.aim[3] - last);
    last = client.parts.Drive.aim[3];
  });
  assert.ok(back > -1e-6, `its aim never goes back (${back.toFixed(3)})`);
  host.parts.Drive.hp[3] = 100;
  g.step(500);
  assert.equal(client.parts.Drive.hp[3], 100);
});

test('one that is another\'s from now on goes where the host has it, and one that is mine goes by itself', async (t) => {
  const g = await game(t);
  const { host, client } = g;
  g.step(1000);
  g.hold('d', true);
  g.step(500);
  // It gets out of one and into another: said on the host alone, it is the client's news as any field is.
  host.parts.PlayerInput.playerId[3] = 0;
  let most = 0;
  let last = client.transform.x[3];
  g.step(800, () => {
    most = Math.max(most, Math.abs(client.transform.x[3] - last));
    last = client.transform.x[3];
  });
  assert.equal(client.parts.PlayerInput.playerId[3], 0);
  assert.equal(client.puppets.prediction.has(3), false);
  assert.ok(most < 12, `${most.toFixed(1)} px in a frame at most`);
  g.hold('d', false);
  g.step(500);
  assert.ok(Math.abs(client.transform.x[3] - host.transform.x[3]) < 1.2);
  // And back: it goes by itself here again.
  host.parts.PlayerInput.playerId[3] = 1;
  g.step(800);
  assert.equal(client.puppets.prediction.has(3), true);
  g.hold('d', true);
  const at = client.transform.x[3];
  g.step(10);
  assert.ok(Math.abs(client.transform.x[3] - at - 2) < 0.3, 'at once');
});
