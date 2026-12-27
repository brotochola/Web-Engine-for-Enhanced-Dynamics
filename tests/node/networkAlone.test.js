import test from 'node:test';
import assert from 'node:assert/strict';

import { Keyboard } from '../../src/core/keyboard.js';
import { Network } from '../../src/core/network/network.js';

// Network on a page alone: the same calls are a game for one.

/** What the page's frame does with the network, before the scene's update. */
const frame = () => {
  Network._beginFrame(false);
  Network._hear();
  Network._endFrame();
};

test.beforeEach(() => {
  Network._sceneEnds();
  Network._sceneBegins();
});

test('it is its own host, and its only player', () => {
  assert.equal(Network.isHost, true);
  assert.equal(Network.state, 'alone');
  assert.equal(Network.code, '');
  assert.equal(Network.inRoom, 1);
  assert.deepEqual(Network.players.map((p) => [p.id, p.isMe, p.connected]), [[0, true, true]]);
  assert.equal(Network.me, Network.players[0]);
  assert.equal(Network.getPlayer(0), Network.me);
  assert.equal(Network.getPlayer(1), undefined);
  assert.equal(Network.me.keyboard, Keyboard);
  assert.equal(Network.players, Network.players, 'the same list, made once');
});

test("'join' comes once for each who asks, on the next frame, whenever they ask", () => {
  const heard = [];
  Network.on('join', (player) => heard.push(['a', player.id]));
  assert.deepEqual(heard, []);
  frame();
  frame();
  Network.on('join', (player) => heard.push(['b', player.id]));
  frame();
  frame();
  assert.deepEqual(heard, [['a', 0], ['b', 0]]);
});

test('a message to oneself comes on the next frame, in its order, as a copy, from me', () => {
  const heard = [];
  Network.on('go', (data, player) => heard.push([data, player.id]));
  Network.on('tell', (data) => heard.push([data]));
  const data = { x: 1, list: [3, 4] };
  Network.send('go', data);
  data.x = 9;
  Network.broadcast('tell', 'all');
  Network.me.send('tell', 'you');
  Network.send('go');
  assert.deepEqual(heard, []);
  frame();
  assert.deepEqual(heard, [[{ x: 1, list: [3, 4] }, 0], ['all'], ['you'], [undefined, 0]]);
  frame();
  assert.equal(heard.length, 4);
});

test('what is sent while messages are heard comes on the frame after; one that throws stops none', (t) => {
  const said = t.mock.method(console, 'error', () => {});
  const heard = [];
  Network.on('ping', (n) => {
    if (n === 1) throw new Error('bad');
    heard.push(n);
    if (n < 4) Network.send('ping', n + 1);
  });
  Network.send('ping', 1);
  Network.send('ping', 3);
  frame();
  assert.deepEqual(heard, [3]);
  assert.match(String(said.mock.calls[0].arguments[0]), /Network\.on\('ping'\)/);
  frame();
  assert.deepEqual(heard, [3, 4]);
});

test('what a scene asks for goes with it; what the page asked for before stays', () => {
  const heard = [];
  Network._sceneEnds(); // no scene
  const stop = Network.on('x', () => heard.push('page'));
  Network._sceneBegins();
  Network.on('x', () => heard.push('scene'));
  Network.send('x');
  frame();
  Network.send('x'); // of a scene that ends before it is heard
  Network._sceneEnds();
  Network._sceneBegins();
  Network.send('x');
  frame();
  assert.deepEqual(heard, ['page', 'scene', 'page']);
  stop();
});

test('what cannot be is said where it is asked', (t) => {
  assert.throws(() => Network.send(''), /a message has a name/);
  assert.throws(() => Network.send('join'), /the engine's/);
  assert.throws(() => Network.broadcast('error', 1), /the engine's/);
  assert.throws(() => Network.on('x'), /\(data, player\)/);
  assert.throws(() => Network.host(), /made with no network/);
  assert.throws(() => Network.send('f', { cb() {} }), /data\.cb is a function/);
  const said = t.mock.method(console, 'warn', () => {});
  Network.send('nobody', 1);
  frame();
  assert.match(String(said.mock.calls[0].arguments[0]), /a 'nobody' came and nothing hears it/);
  for (let k = 0; k < 160; k++) Network.send('nobody', k);
  assert.match(String(said.mock.calls[1].arguments[0]), /150 'nobody' in a second/);
});
