// networkPage.js: which scenes a room plays, by their names in GameEngine's `scenes`, and how many players it takes. The connection is
// a double: what the page says through it, and what it hears.
import test from 'node:test';
import assert from 'node:assert/strict';

import { GameObject } from '../../src/core/gameObject.js';
import { Network } from '../../src/core/network/network.js';
import { NetworkPage, isPlayedByAll } from '../../src/core/network/networkPage.js';
import { NET_ROLE } from '../../src/core/network/netStateLayout.js';
import { Scene } from '../../src/core/scene.js';
import { setSceneParams } from '../../src/core/sceneParams.js';
import { SharedResource } from '../../src/core/sharedResource.js';
import { sceneEntries } from '../../src/util/sceneScript.js';

globalThis.location ??= { origin: 'http://here' };

class Tank extends GameObject {
  static networkSync = true;
}
class Bird extends GameObject {}
class Ground extends SharedResource {
  static networkSync = { left: { width: 8 } };
}
class Sky extends SharedResource {
  static networkSync = false;
}
class Battle extends Scene {
  static entities = [[Bird, 9], [Tank, 4]];
}
class Mine extends Scene {
  static sharedResources = [[Ground, { left: { type: Uint8Array, length: 64 } }]];
}
class Boids extends Scene {
  static entities = [[Bird, 9]];
  static sharedResources = [[Sky, { left: { type: Uint8Array, length: 64 } }]];
}
class Chess extends Scene {
  static config = { network: {} };
}

/** A page in no room, or in one as `role`: what it says goes to `said`. */
function pageOf(scenes, role = null) {
  const said = [];
  const loads = [];
  const game = {
    scenes: sceneEntries(scenes),
    currentScene: null,
    _loadEntry: async (entry, options) => {
      loads.push([entry.name, options]);
      return true;
    },
  };
  const page = new NetworkPage(game, { signaling: 'local' });
  const net = {
    role: null,
    state: 'idle',
    peerIds: [],
    get isHost() { return this.role === 'host'; },
    get isClient() { return this.role === 'client'; },
    hostId: 'host',
    async host(options) {
      if (this.role !== null) throw new Error('in a room already');
      this.role = 'host';
      this.state = 'hosting';
      said.push(['host', options]);
      return 'K7F2-Q9MX';
    },
    broadcast: (name, data) => said.push([name, data]),
    send: (to, name, data) => said.push([name, data, to]),
    drop: (id) => said.push(['drop', id]),
  };
  page._connection = async () => net;
  if (role !== null) {
    page._net = net;
    if (role === 'client') net.role = role;
  }
  return { page, net, said, loads, game };
}

test('a scene is the whole room\'s when something of it travels, or its config has a network', () => {
  assert.equal(isPlayedByAll(Battle), true, 'a class with networkSync');
  assert.equal(isPlayedByAll(Mine), true, 'a SharedResource with it');
  assert.equal(isPlayedByAll(Chess), true, 'messages alone, said in its config');
  assert.equal(isPlayedByAll(class extends Chess {}), true, 'its parent said it');
  assert.equal(isPlayedByAll(Boids), false);
  assert.equal(isPlayedByAll(class Empty extends Scene {}), false);
});

test('a network with no scenes is said when the game is made', () => {
  assert.throws(() => pageOf([]), /says its scenes, the same on every page/);
});

test('createRoom says how many play: 4, or from 2 to 64; a second room does not touch the first one\'s seats', async () => {
  const { page, said } = pageOf([Battle], 'host');
  for (const maxPlayers of [1, 65, 2.5, '3', null]) await assert.rejects(Network.createRoom({ maxPlayers }), /from 2 to 64/, String(maxPlayers));
  assert.equal(await Network.createRoom({ maxPlayers: 6, roomCode: 'K7F2-Q9MX' }), 'K7F2-Q9MX');
  assert.deepEqual(said, [['host', { code: 'K7F2-Q9MX', maxPeers: 5 + 4 }]], 'four more are let in to be told that it is full');
  assert.equal(page._sitters.length, 6);
  await assert.rejects(Network.createRoom({ maxPlayers: 2 }), /in a room already/);
  assert.equal(page.maxPlayers, 6);

  const other = pageOf([Battle], 'host');
  await Network.createRoom();
  assert.equal(other.page.maxPlayers, 4);
});

test('the one too many is told so, and the ones who come hear how many play', async () => {
  const { page, said } = pageOf([Battle], 'host');
  await Network.createRoom({ maxPlayers: 2 });
  said.length = 0;
  page._peerJoined('a');
  page._peerJoined('b');
  assert.deepEqual(said.filter(([name]) => name !== 'room'), [['welcome', { seat: 1, maxPlayers: 2 }, 'a'], ['refused', 'the room is full', 'b'], ['drop', 'b']]);
});

test('the host\'s load tells the others the scene\'s name, its data and its params, once its class is known', async () => {
  const { page, said } = pageOf([Boids, { name: 'The war', class: Battle }], 'host');
  await Network.createRoom({ maxPlayers: 3 });
  said.length = 0;
  setSceneParams({ units: 40 });
  page._loadBegins(Battle, null, { data: { level: 2 } });
  assert.deepEqual(said, [['scene', { name: 'The war', load: 1, data: { level: 2 }, params: 'units=40' }]]);
  assert.equal(page.sceneRole, NET_ROLE.HOST);
  assert.equal(page.scenePlayers, 3);
  setSceneParams();
});

test('a scene with nothing for the others is the page\'s alone: they are told nothing, and the page is', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const { page, said } = pageOf([Boids, Battle], 'host');
  await Network.createRoom();
  page._loadBegins(Boids, null, {});
  assert.equal(warn.mock.callCount(), 0, 'nobody else is here');
  page._peerJoined('a');
  said.length = 0;
  page._loadBegins(Boids, null, {});
  assert.deepEqual(said, []);
  assert.equal(page.sceneRole, 0);
  assert.equal(page.scenePlayers, 1);
  assert.match(String(warn.mock.calls[0].arguments.join(' ')), /Boids.*this page's alone/);
});

test('a scene for all that is not in the list is an error, and the one that runs stays the room\'s', async () => {
  const { page } = pageOf([Battle], 'host');
  await Network.createRoom();
  page._loadBegins(Battle, null, {});
  const told = page._told;
  assert.throws(() => page._loadBegins(Mine, null, {}), /new GameEngine\(\{ scenes: \[Mine\] \}\)/);
  assert.equal(page._told, told);
  assert.equal(page.sceneRole, NET_ROLE.HOST);
});

test('out of a room any scene loads, in the list or not, for one', () => {
  const { page } = pageOf([Battle]);
  page._loadBegins(Mine, null, {});
  assert.equal(page.sceneRole, 0);
  assert.equal(page.sceneIsPlayedByAll, true, 'its networkSync is checked all the same');
});

test('a client loads what the host says, by its name in its own list, and nothing of the room\'s by itself', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { page, loads, said } = pageOf([Boids, { name: 'The war', class: Battle }], 'client');
  page._sync = { sceneFingerprint: () => [] };
  await page._hearScene({ name: 'The war', load: 7, data: null, params: 'units=40' });
  assert.deepEqual(loads, [['The war', { data: undefined, params: 'units=40', _told: true }]]);
  assert.deepEqual(said, [['ready', { load: 7, fingerprint: [] }, 'host']]);

  page._loadBegins(Battle, null, { _told: true });
  assert.equal(page.sceneRole, NET_ROLE.CLIENT);
  assert.throws(() => page._loadBegins(Battle, null, {}), /on a client the host's scenes load by themselves/);
  page._loadBegins(Boids, null, {});
  assert.equal(page.sceneRole, 0, 'a scene of its own is its own');

  const errors = [];
  const stop = Network.onError((error) => errors.push(error.message));
  await page._hearScene({ name: 'Another game', load: 8 });
  await page._hearScene(undefined);
  stop();
  assert.equal(loads.length, 1);
  assert.match(errors[0], /the host plays Another game, and this page's game has no scene with that name/);
});
