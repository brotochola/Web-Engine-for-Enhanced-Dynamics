// PlayerInput (src/components/playerInput.js): who drives an entity, said by its spawn and by nothing left in its slot, and what
// that player presses, wherever its keys come from.
import test from 'node:test';
import assert from 'node:assert/strict';

import { GameObject, Keyboard, PlayerInput, Transform } from '../../src/index.js';
import { Network } from '../../src/core/network/network.js';
import { SEATS, Seats, createSeats } from '../../src/core/network/networkPlayers.js';
import { resetFreeList } from '../../src/util/atomicFreeList.js';

function pool(EntityClass, n) {
  for (const name of ['active']) Transform[name] = new Uint8Array(n);
  for (const name of ['x', 'y', 'rotation']) Transform[name] = new Float32Array(n);
  GameObject.nextTick = null;
  PlayerInput.initializeArrays(new SharedArrayBuffer(PlayerInput.getBufferSize(n)), n);
  const top = new Int32Array(new SharedArrayBuffer(8));
  const links = new Uint16Array(n);
  resetFreeList(top, links, n);
  Object.assign(EntityClass, { startIndex: 0, poolSize: n, entityType: 0, freeList: links, freeListTop: top });
  GameObject._assignComponentClassMap(EntityClass);
  EntityClass.instances = Array.from({ length: n }, (_, i) => new EntityClass(i, undefined, null, { page: true }));
}

test('a spawn says who drives it, nobody when it does not, and onSpawned knows already', { concurrency: false }, (t) => {
  const seen = [];
  class Sheep extends GameObject {
    static components = [PlayerInput];
    onSpawned({ playerId }) {
      seen.push([playerId, this.playerInput.playerId]);
    }
  }
  pool(Sheep, 4);
  const mine = Sheep.spawn({ playerId: 2, x: 5, y: 6 });
  assert.equal(mine.playerInput.playerId, 2);
  assert.equal(PlayerInput.playerId[mine.index], 2, 'in shared memory: any worker reads it');
  const wild = Sheep.spawn({ x: 1, y: 1 });
  assert.equal(wild.playerInput.playerId, -1);
  assert.deepEqual(seen, [[2, 2], [undefined, -1]]);
  // The slot's last entity leaves nothing of its player.
  PlayerInput.playerId.fill(7);
  assert.equal(Sheep.spawn({ x: 1, y: 1 }).playerInput.playerId, -1);
  // A player where its id goes, as in an older script.
  const said = t.mock.method(console, 'warn', () => {});
  assert.equal(Sheep.spawn({ playerId: { id: 1 } }).playerInput.playerId, -1);
  assert.match(String(said.mock.calls[0].arguments[0]), /Sheep\.spawn\(\{ playerId \}\): a player's id, a number from 0 to 63/);
  mine.playerInput.playerId = 0; // it is another's from now on
  assert.equal(PlayerInput.playerId[mine.index], 0);
});

test("its keyboard is its player's: this computer's, another's as its page said, and nobody's has nothing pressed", { concurrency: false }, () => {
  class Hero extends GameObject {
    static components = [PlayerInput];
  }
  pool(Hero, 3);
  const keys = { w: 0, d: 1 };
  Keyboard.initialize(new Int32Array(new SharedArrayBuffer(4 * 4)), keys);
  Network._bind(createSeats(2, 4));
  const { ints } = Network._seats;
  assert.equal(ints[SEATS.ME], 0);
  const seats = new Seats({ sab: ints.buffer, keys: 2, players: 4 });
  seats.seat(0, true);
  seats.seat(1, true);
  const [mine, theirs, wild] = [0, 1, undefined].map((playerId) => Hero.spawn({ playerId }));
  Network._beginFrame(false, performance.timeOrigin + performance.now());
  const down = () => [mine, theirs, wild].map((hero) => [hero.playerInput.keyboard.w, hero.playerInput.keyboard.d]);
  assert.deepEqual(down(), [[false, false], [false, false], [false, false]]);
  Keyboard._inputData[1] = 1;
  assert.deepEqual(down(), [[false, true], [false, false], [false, false]]);
  ints[seats.put(1, 1, 0)] = 1; // player 1's page: its W
  seats.done(1, 1);
  Network._beginFrame(false, performance.timeOrigin + performance.now());
  assert.deepEqual(down(), [[false, true], [true, false], [false, false]]);
  assert.equal(theirs.playerInput.keyboard, Network.getPlayerInput(1).keyboard, 'the same object, by either way');
  assert.equal(theirs.playerInput.mouse, Network.getPlayerInput(1).mouse);
  assert.equal(theirs.playerInput.gamepad, Network.getPlayerInput(1).gamepad);
  const shapes = [mine, theirs, wild].map((hero) => Object.keys(hero.playerInput.keyboard).join());
  assert.equal(new Set(shapes).size, 1, 'one shape for everybody\'s: V8 reads the keys of any of them by one path');
  Network._bind(null);
});
