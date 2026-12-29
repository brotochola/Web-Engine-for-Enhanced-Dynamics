import test from 'node:test';
import assert from 'node:assert/strict';

import '../../tests/helpers/registerWebRoot.mjs';
import { SharedResource } from '../../src/core/sharedResource.js';

// Red Harvest for two (demos/warScene/room.js): what the other page is told is there to be told, it decides nothing by itself, and
// what it asks is given to its own units alone.

const { War, Nodes, PHASE } = await import('../warScene/war.js');
const { ORDER, TOLD, Unit, hurt, learn, leave, leaves, mend } = await import('../warScene/unit.js');
const { ARMY, Man } = await import('../warScene/soldier.js');
const { Vehicle, Wheels } = await import('../warScene/vehicle.js');
const { FIRST_BUILDING, FIRST_VEHICLE } = await import('../warScene/units.js');
const { BLUE, RED, WORLD_W } = await import('../warScene/params.js');
const { Room } = await import('../warScene/room.js');
const { WarScene } = await import('../warScene/warScene.js');
const { LooseTurret, Piece, Wreck, chance } = await import('../warScene/wreck.js');

const { GameObject, Network, SpriteRenderer, Transform } = WEED;

const MOST = 8;
/** The columns of `components`, with `n` places each. */
const lay = (components, n) => {
  for (const C of components) for (const [field, Type] of Object.entries(C.ARRAY_SCHEMA)) C[field] = new Type(new SharedArrayBuffer(n * Type.BYTES_PER_ELEMENT));
};
const allocate = (C) => C.initialize(new SharedArrayBuffer(SharedResource.getBufferSize(C.schema)), C.schema);

/** Who this page is, for as long as the test lasts. */
function asPage(t, { isHost = true, playerIds = [0, 1] } = {}) {
  t.mock.getter(Network, 'isHost', () => isHost);
  t.mock.getter(Network, 'playerIds', () => playerIds);
}

/** Two of blue, then a blue APC, two of red and a red APC, and a red building; all alive. */
const [BLUE_MAN, , BLUE_CAR, RED_MAN, RED_MATE, RED_CAR, RED_BASE] = [0, 1, 2, 3, 4, 5, 6];
function field() {
  allocate(War);
  allocate(Nodes);
  lay([Unit, Man, Wheels], MOST);
  Transform.x = new Float32Array(MOST);
  Transform.y = new Float32Array(MOST);
  Unit.side.set([BLUE, BLUE, BLUE, RED, RED, RED, RED]);
  Unit.kind.set([1, 1, FIRST_VEHICLE, 1, 1, FIRST_VEHICLE, FIRST_BUILDING]);
  Unit.alive.fill(1, 0, 7);
  Unit.health.fill(10000, 0, 7);
  Unit.full.fill(10000, 0, 7);
  War.phase[0] = PHASE.PLAYING;
  War.takes.fill(1);
  Nodes.count[0] = 3;
}
const roomFor = (side, scene = {}) => Object.assign(Object.create(Room.prototype), { side, scene, round: 0 });
const asks = () => [...Unit.ask];

test('what the other page is told of are fields that there are, and never how the host thinks', () => {
  for (const field of TOLD) assert.ok(field in Unit.ARRAY_SCHEMA, field);
  for (const field of War.networkSync) assert.ok(field in War.schema, field);
  for (const field of Nodes.networkSync) assert.ok(field in Nodes.schema, field);
  for (const C of [...ARMY, Vehicle]) {
    assert.equal(C.networkSync.Unit, TOLD, C.name);
    assert.equal(typeof C.tickAllOnAllScreens, 'function', C.name);
  }
  assert.ok(!TOLD.includes('chosen') && !TOLD.includes('group'), 'what a page has selected is its own');
  // Whatever else is shared says what it is: told, or each page's.
  for (const [C] of WarScene.entities) assert.ok(C.networkSync === undefined || [...ARMY, Vehicle, Wreck].includes(C), C.name);
});

test('only the host hurts, mends and promotes', (t) => {
  field();
  asPage(t, { isHost: false });
  hurt(RED_MAN, 50, 0, 10, 10, 0);
  Unit.health[RED_MATE] = 5000;
  mend(RED_MATE, 20);
  assert.equal(learn(RED_MATE, 1e9), false);
  assert.deepEqual([Unit.health[RED_MAN], Unit.kickX[RED_MAN], Unit.health[RED_MATE], Unit.rank[RED_MATE], Unit.fought[RED_MATE]], [10000, 0, 5000, 0, 0]);
  t.mock.reset();
  asPage(t);
  hurt(RED_MAN, 50, 0, 10, 10, 0);
  mend(RED_MATE, 20);
  assert.ok(Unit.health[RED_MAN] < 10000 && Unit.kickX[RED_MAN] === 10);
  assert.equal(Unit.health[RED_MATE], 7000);
  assert.equal(learn(RED_MATE, 1e9), true);
});

test('one that is gone keeps its place a moment, out of sight, only if somebody else has to hear of it', (t) => {
  field();
  const gone = t.mock.method(GameObject, 'despawn', () => {});
  const seen = t.mock.method(SpriteRenderer, 'setVisible', () => {});
  asPage(t, { playerIds: [0] });
  leave(RED_MAN);
  assert.deepEqual([gone.mock.callCount(), seen.mock.callCount()], [1, 0], 'alone: at once');
  t.mock.getter(Network, 'playerIds', () => [0, 1]);
  leave(RED_MATE);
  assert.deepEqual(seen.mock.calls.at(-1).arguments, [RED_MATE, false]);
  for (let ms = 0; ms < 850; ms += 17) leaves(RED_MATE, 17);
  assert.equal(gone.mock.callCount(), 1, 'the other page may not have heard yet');
  for (let ms = 0; ms < 150; ms += 17) leaves(RED_MATE, 17);
  assert.equal(gone.mock.callCount(), 2, 'and once, no more');
});

test('a wreck is where the host has it, and the turret of a tank flies the same way on every page', () => {
  assert.equal(Wreck.networkSync, true);
  assert.equal(Object.hasOwn(Wreck, 'tickAll'), false, 'its fire is seen on every page');
  for (const C of [LooseTurret, Piece]) assert.equal(C.networkSync, undefined, C.name);
  // From the tank's index alone, and one tank's is not the next one's.
  const all = Array.from({ length: 400 }, (_, tank) => chance(tank, 0));
  assert.deepEqual(all, Array.from({ length: 400 }, (_, tank) => chance(tank, 0)));
  assert.ok(all.every((v) => v >= 0 && v < 1) && new Set(all).size === 400);
  for (let k = 0; k < 4; k++) {
    const share = all.filter((v) => Math.floor(v * 4) === k).length / 400;
    assert.ok(share > 0.17 && share < 0.33, `every way about as often: ${share} in quarter ${k}`);
  }
});

test('an order of the other player is given to its own that are alive, and to nobody else', (t) => {
  field();
  asPage(t);
  const { obey } = Room.prototype;
  const room = roomFor(BLUE);
  Unit.alive[RED_MATE] = 0;
  const units = Int32Array.of(BLUE_MAN, RED_MAN, RED_MAN, RED_MATE, RED_CAR, RED_BASE, -1, 99);
  obey.call(room, { units, order: ORDER.HUNT, x: 900, y: 700, aim: -1 }, 1);
  assert.deepEqual(asks(), [0, 0, 0, 1, 0, 1, 0, 0]);
  assert.equal(Unit.askOrder[RED_MAN], ORDER.HUNT);
  // Out of the world: at its edge.
  obey.call(room, { units: Int32Array.of(RED_CAR), order: ORDER.MOVE, x: 1e9, y: -5, aim: -1 }, 1);
  assert.ok(Unit.askX[RED_CAR] <= WORLD_W && Unit.askY[RED_CAR] >= 0);
});

test('nothing that cannot be is taken: another aim, another word, a war that is over', (t) => {
  field();
  asPage(t);
  const room = roomFor(BLUE);
  const units = Int32Array.of(RED_MAN);
  const before = asks();
  const no = [
    undefined, {}, { units }, { units: [RED_MAN], order: ORDER.MOVE, x: 1, y: 1, aim: -1 }, { units, order: 77, x: 1, y: 1, aim: -1 },
    { units, order: ORDER.MOVE, x: NaN, y: 1, aim: -1 }, { units, order: ORDER.MOVE, x: '5', y: 1, aim: -1 }, { units, order: ORDER.MOVE, x: 1, y: 1, aim: 3 },
    { units, order: ORDER.ATTACK, x: 1, y: 1, aim: RED_CAR }, { units, order: ORDER.ATTACK, x: 1, y: 1, aim: 99 }, { units, order: ORDER.ATTACK, x: 1, y: 1, aim: 0.5 },
    { units, order: ORDER.BOARD, x: 1, y: 1, aim: BLUE_CAR }, { units, order: ORDER.BOARD, x: 1, y: 1, aim: RED_MATE },
    { units, order: ORDER.GATHER, x: 1, y: 1, aim: 3 }, { units, order: ORDER.GATHER, x: 1, y: 1, aim: -1 },
  ];
  for (const order of no) {
    room.obey(order, 1);
    assert.deepEqual(asks(), before, JSON.stringify(order));
  }
  room.unload('all', 1);
  War.phase[0] = PHASE.OVER;
  room.obey({ units, order: ORDER.MOVE, x: 1, y: 1, aim: -1 }, 1);
  assert.deepEqual(asks(), before, 'it is over');
  War.phase[0] = PHASE.PLAYING;
  room.obey({ units, order: ORDER.ATTACK, x: 1, y: 1, aim: BLUE_CAR }, 1);
  assert.deepEqual([Unit.ask[RED_MAN], Unit.askAim[RED_MAN]], [1, BLUE_CAR]);
});

test('its carriers open their doors, and only its own', (t) => {
  field();
  asPage(t);
  roomFor(BLUE).unload(Int32Array.of(BLUE_CAR, RED_CAR, RED_MAN), 1);
  assert.deepEqual([Wheels.opens[BLUE_CAR], Wheels.opens[RED_CAR], Wheels.opens[RED_MAN]], [0, 1, 0]);
});

test('the machine leads the red while the other player is not there', (t) => {
  field();
  asPage(t);
  t.mock.method(Network, 'sendToPlayer', () => {});
  const rivals = [{ asleep: false }];
  const said = [];
  const room = roomFor(BLUE, { rivals, hud: { say: (what) => said.push(what) } });
  room.comes(1);
  assert.equal(rivals[0].asleep, true);
  room.goes();
  assert.equal(rivals[0].asleep, false);
  assert.equal(said.length, 2);
});

test('the other page goes into each war once, and shows its end though the host has left it behind', (t) => {
  field();
  asPage(t, { isHost: false });
  const joined = [];
  const room = roomFor(RED, { join: (side) => joined.push(side) });
  War.round[0] = 1;
  room.follow();
  room.follow();
  War.phase[0] = PHASE.OVER;
  War.round[0] = 2;
  room.follow();
  War.phase[0] = PHASE.PLAYING;
  room.follow();
  assert.deepEqual(joined, [RED, RED]);
  // The end: the war is OVER by the time this page looks.
  const ends = [];
  const scene = Object.assign(Object.create(WarScene.prototype), { head: { side: RED }, _overAt: 0, endBattle: (won) => ends.push(won) });
  War.phase[0] = PHASE.OVER;
  War.won[0] = RED + 1;
  scene.judge();
  War.won[0] = BLUE + 1;
  scene.judge();
  War.won[0] = 0;
  scene.judge();
  assert.deepEqual(ends, [true, false]);
});
