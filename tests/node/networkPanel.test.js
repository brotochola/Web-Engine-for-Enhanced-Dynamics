import test from 'node:test';
import assert from 'node:assert/strict';

import { networkText } from '../../src/core/debug/panels/networkPanel.js';
import { netPair } from '../helpers/netPair.mjs';

// The debug UI's Network tab: what it says of the counts that both sides' workers keep (netWorker.js report and stats).

const CLASSES = [{ name: 'Man', count: 50, fields: { Life: { hp: Uint8Array, rank: Uint16Array } }, networkSync: { Life: ['hp', 'rank'] } }];

test('what goes to each player and what it is made of, and what costs most', async (t) => {
  const pair = await netPair(t, { classes: CLASSES });
  const { host } = pair;
  const create = (side) => {
    for (let i = 0; i < 30; i++) side.spawn(i, { x: 100 + i, y: 100 });
  };
  create(host);
  pair.step(50);
  const client = await pair.client(create);
  pair.connect(client);
  pair.step(500);
  const copy = (value) => JSON.parse(JSON.stringify(value));
  const take = () => [{ channel: copy(host.misc.report()), puppets: null }, { channel: copy(client.misc.report()), puppets: copy(client.puppets.stats) }];
  const before = take();
  pair.step(2000, () => {
    for (let i = 0; i < 30; i++) {
      host.transform.x[i] += Math.sin(pair.now / 80 + i) * 3;
      host.parts.Life.hp[i] = (pair.now / 10) & 255;
    }
    if (pair.now % 500 === 0) host.spawn(30 + (pair.now / 500) % 20, { x: 5, y: 5 });
  });
  const after = take();
  const players = [{ playerId: 0, ping: 0, isMe: true }, { playerId: 1, ping: 63.4, isMe: false }, { playerId: 2, ping: NaN, isMe: false }];
  const hosts = networkText(after[0], before[0], 2, { isHost: true, players });
  assert.ok(hosts.bytes > 1000);
  assert.match(hosts.lines[0], /^To all: 0\.0\d Mbit\/s: poses \d+ %, births and deaths \d+ %, fields \d+ %$/);
  const parts = hosts.lines[0].match(/\d+ %/g).map(parseFloat);
  assert.ok(Math.abs(parts.reduce((a, b) => a + b, 0) - 100) <= 2 && parts.every((p) => p > 0), hosts.lines[0]);
  assert.equal(hosts.players[0], 'Player 0 (host, this page)');
  assert.match(hosts.players[1], /^Player 1: 63 ms, 0\.0\d Mbit\/s, \d+ units a send$/);
  assert.equal(hosts.players[2], 'Player 2: nothing sent yet');
  assert.deepEqual(hosts.fields.map((line) => line.replace(/[\d.]+ /, 'n ')), ['Life.hp: n kbit/s'], 'and not the one that does not change');

  const theirs = networkText(after[1], before[1], 2, { isHost: false, players: players.slice(0, 2).map((p) => ({ ...p, isMe: p.playerId === 1 })) });
  assert.match(theirs.lines[0], /^From the host: 0\.0\d Mbit\/s, \d+ packets and \d+ poses a second$/);
  assert.match(theirs.lines[2], /^Moving now: \d+; born [34], gone 0$/);
  assert.deepEqual(theirs.players, ['Player 0 (host): 0 ms', 'Player 1 (this page): 63 ms']);
});
