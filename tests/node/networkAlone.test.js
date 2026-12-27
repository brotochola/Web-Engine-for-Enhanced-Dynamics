import test from 'node:test';
import assert from 'node:assert/strict';

import { Gamepad } from '../../src/core/gamepad.js';
import { Keyboard } from '../../src/core/keyboard.js';
import { Mouse } from '../../src/core/mouse.js';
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
  assert.equal(Network.connectionState, 'alone');
  assert.equal(Network.roomCode, '');
  assert.equal(Network.playerCountInRoom, 1);
  assert.equal(Network.myPlayerId, 0);
  assert.deepEqual(Network.playerIds, [0]);
  assert.equal(Network.playerIds, Network.playerIds, 'the same list, made once');
  assert.deepEqual([Network.isPlayerConnected(0), Network.isPlayerAway(0), Network.getPlayerPing(0)], [true, false, 0]);
});

test('its input is the Keyboard, the Mouse and the Gamepad of its page', () => {
  const table = new Int32Array(8);
  Keyboard.initialize(table, { w: 0, d: 1 });
  Network._bind(null);
  const { playerId, keyboard, mouse, gamepad } = Network.getPlayerInput(0);
  assert.equal(playerId, 0);
  assert.equal(mouse, Mouse);
  assert.equal(gamepad, Gamepad);
  assert.equal(Network.getPlayerInput(0).keyboard, keyboard, 'the same object every time');
  assert.equal(keyboard.w, false);
  table[0] = 1; // down
  table[2 + 0]++; // pressed once
  assert.equal(keyboard.w, true);
  assert.equal(keyboard.isDown('W'), true);
  assert.equal(keyboard.isPressed('w'), false, 'not before the frame that sees it');
  Keyboard.updateEdgeFlags();
  assert.deepEqual([keyboard.isPressed('w'), Keyboard.isPressed('w')], [true, true]);
  Keyboard.updateEdgeFlags();
  assert.deepEqual([keyboard.isPressed('w'), Keyboard.isPressed('w')], [false, false]);
});

test('of a player who is not there, and of nobody, nothing is pressed', () => {
  Keyboard.initialize(Int32Array.of(1, 1, 5, 5), { w: 0, d: 1 });
  Network._bind(null);
  for (const playerId of [-1, 1, 63, 1000, undefined, NaN]) {
    const { keyboard, mouse, gamepad } = Network.getPlayerInput(playerId);
    assert.deepEqual([keyboard.w, keyboard.isPressed('w'), mouse.isButton0Down, mouse.x, gamepad.leftX], [false, false, false, 0, 0], String(playerId));
    assert.equal(Network.isPlayerConnected(playerId), false);
    assert.ok(Number.isNaN(Network.getPlayerPing(playerId)));
  }
  assert.equal(Network.getPlayerInput(-1), Network.getPlayerInput(7), 'one object for all of them');
});

test("onPlayerJoined is told once for each who asks, on the next frame, whenever they ask", () => {
  const heard = [];
  Network.onPlayerJoined((playerId) => heard.push(['a', playerId]));
  assert.deepEqual(heard, []);
  frame();
  frame();
  Network.onPlayerJoined((playerId) => heard.push(['b', playerId]));
  frame();
  frame();
  assert.deepEqual(heard, [['a', 0], ['b', 0]]);
});

test('a message to oneself comes on the next frame, in its order, as a copy, from me', () => {
  const heard = [];
  Network.onMessage('go', (data, playerId) => heard.push([data, playerId]));
  Network.onMessage('tell', (data) => heard.push([data]));
  const data = { x: 1, list: [3, 4] };
  Network.sendToHost('go', data);
  data.x = 9;
  Network.sendToAllPlayers('tell', 'all');
  Network.sendToPlayer(0, 'tell', 'you');
  Network.sendToHost('go');
  assert.deepEqual(heard, []);
  frame();
  assert.deepEqual(heard, [[{ x: 1, list: [3, 4] }, 0], ['all'], ['you'], [undefined, 0]]);
  frame();
  assert.equal(heard.length, 4);
});

test('what is sent while messages are heard comes on the frame after; one that throws stops none', (t) => {
  const said = t.mock.method(console, 'error', () => {});
  const heard = [];
  Network.onMessage('ping', (n) => {
    if (n === 1) throw new Error('bad');
    heard.push(n);
    if (n < 4) Network.sendToHost('ping', n + 1);
  });
  Network.sendToHost('ping', 1);
  Network.sendToHost('ping', 3);
  frame();
  assert.deepEqual(heard, [3]);
  assert.match(String(said.mock.calls[0].arguments[0]), /Network\.onMessage\('ping'\)/);
  frame();
  assert.deepEqual(heard, [3, 4]);
});

test('what a scene asks for goes with it; what the page asked for before stays', () => {
  const heard = [];
  Network._sceneEnds(); // no scene
  const stop = Network.onMessage('x', () => heard.push('page'));
  Network._sceneBegins();
  Network.onMessage('x', () => heard.push('scene'));
  Network.sendToHost('x');
  frame();
  Network.sendToHost('x'); // of a scene that ends before it is heard
  Network._sceneEnds();
  Network._sceneBegins();
  Network.sendToHost('x');
  frame();
  assert.deepEqual(heard, ['page', 'scene', 'page']);
  stop();
});

test('what cannot be is said where it is asked', (t) => {
  assert.throws(() => Network.sendToHost(''), /a message has a name/);
  assert.throws(() => Network.onMessage('x'), /Network\.onMessage\('x', \(data, playerId\) => \{\}\)/);
  assert.throws(() => Network.onPlayerJoined(), /Network\.onPlayerJoined\(\(playerId\) => \{\}\)/);
  assert.throws(() => Network.sendToPlayer('hello', 1), /a player's id/);
  assert.throws(() => Network.createRoom(), /made with no network/);
  assert.throws(() => Network.sendToHost('f', { cb() {} }), /data\.cb is a function/);
  const said = t.mock.method(console, 'warn', () => {});
  Network.sendToHost('nobody', 1);
  frame();
  assert.match(String(said.mock.calls[0].arguments[0]), /a 'nobody' came and nothing hears it/);
  for (let k = 0; k < 160; k++) Network.sendToHost('nobody', k);
  assert.match(String(said.mock.calls[1].arguments[0]), /150 'nobody' in a second/);
});
