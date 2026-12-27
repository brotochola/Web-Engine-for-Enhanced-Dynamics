import test from 'node:test';
import assert from 'node:assert/strict';

import { Scene } from '../../src/core/scene.js';
import { GameNetwork } from '../../src/core/network/gameNetwork.js';
import { NETWORK_CLIENT, NETWORK_HOST, NO_NETWORK } from '../../src/core/network/sceneNetwork.js';

// scene.command and onCommand: the same call on a page alone, on the host's and on the client's, and one place that obeys.

class Orders extends Scene {
  heard = [];
  onCommand(player, order) {
    if (order === 'throw') throw new Error('a bad order');
    this.heard.push([player, order]);
  }
}

/** A scene with a role, its constructor (which needs an engine) passed over. */
function sceneAs(network, game = null) {
  const scene = Object.create(Orders.prototype);
  return Object.assign(scene, { network, game, heard: [], _commands: [] });
}

/** Two pages' game.network, each with a scene, on a wire that turns what goes into JSON and back. */
function pair() {
  const side = (role) => {
    const game = { currentScene: null };
    const network = new GameNetwork(game, { scenes: [Orders] });
    game.network = network;
    game.currentScene = sceneAs(role, game);
    network._load = 3;
    network._up = true;
    return { game, network, scene: game.currentScene };
  };
  const [host, client] = [side(NETWORK_HOST), side(NETWORK_CLIENT)];
  const wire = { isHost: false, isClient: true, peerIds: ['h'], hostId: 'h', send: (to, name, data) => {
    assert.deepEqual([to, name], ['h', 'command']);
    host.network._hearCommand(JSON.parse(JSON.stringify(data)));
  } };
  host.network._net = { isHost: true, isClient: false, peerIds: ['c'] };
  client.network._net = wire;
  return { host, client, wire };
}

test('a page alone obeys itself, on its next frame and in order', () => {
  const scene = sceneAs(NO_NETWORK);
  scene.command({ go: 1 });
  scene.command({ go: 2 });
  assert.deepEqual(scene.heard, []);
  scene._runCommands();
  scene._runCommands();
  assert.deepEqual(scene.heard, [[0, { go: 1 }], [0, { go: 2 }]]);
});

test("the client's orders are obeyed on the host, as player 1's, and nowhere else", () => {
  const { host, client } = pair();
  host.scene.command('mine');
  client.scene.command({ x: 5 });
  host.scene._runCommands();
  client.scene._runCommands();
  assert.deepEqual(host.scene.heard, [[0, 'mine'], [1, { x: 5 }]]);
  assert.deepEqual(client.scene.heard, []);
});

test('an order for a scene that is over, before this one is up, or after the host left, is nobody\'s', () => {
  const { host, client, wire } = pair();
  client.network._load = 2;
  client.scene.command('of the last scene');
  client.network._load = 3;
  host.network._up = false;
  client.scene.command('too soon');
  host.network._up = true;
  host.network._hearCommand(null);
  wire.peerIds = [];
  client.scene.command('to nobody');
  host.scene._runCommands();
  assert.deepEqual(host.scene.heard, []);
});

test('an onCommand that throws is said, and the orders after it are obeyed', (t) => {
  const said = t.mock.method(console, 'error', () => {});
  const scene = sceneAs(NO_NETWORK);
  scene.command('throw');
  scene.command('go');
  scene._runCommands();
  assert.deepEqual(scene.heard, [[0, 'go']]);
  assert.match(String(said.mock.calls[0].arguments[0]), /Orders\.onCommand threw at player 0's order/);
});
