import test from 'node:test';
import assert from 'node:assert/strict';

import { Gamepad } from '../../src/core/gamepad.js';
import { Keyboard } from '../../src/core/keyboard.js';
import { Mouse } from '../../src/core/mouse.js';
import { ControlsSender, ControlsTaker, ControlsUsed, ControlsWatcher, controlsUsedAt, heardPacket } from '../../src/core/network/netControls.js';
import { AWAY, CONTROLS, NetworkPlayer, nobody, SEAT, SEATS, Seats, createSeats } from '../../src/core/network/networkPlayers.js';
import { STATE_PACKET } from '../../src/core/network/statePacket.js';

// The players: what the host reads of a client's keyboard, mouse and gamepads, through the tables, the packets and a wire that
// loses and reorders.

const KEYS = { w: 0, a: 1, s: 2, d: 3, ' ': 4, enter: 5 };
const N = Object.keys(KEYS).length;

/** One page's own input tables. */
function pageInput() {
  const inputData = new SharedArrayBuffer(N * 2 * 4);
  const mouseData = new SharedArrayBuffer(Mouse.BUFFER_SIZE);
  const gamepadData = new SharedArrayBuffer(Gamepad.BUFFER_SIZE);
  const keys = new Int32Array(inputData);
  const mouse = new Float32Array(mouseData);
  const pads = new Float32Array(gamepadData);
  return {
    buffers: { inputData, mouseData, gamepadData },
    press(key) {
      keys[KEYS[key]] = 1;
      keys[N + KEYS[key]]++;
    },
    letGo(key) {
      keys[KEYS[key]] = 0;
    },
    move(x, y) {
      mouse[Mouse.HEADER + Mouse._SX] = x;
      mouse[Mouse.HEADER + Mouse._SY] = y;
    },
    click() {
      mouse[Mouse.HEADER + Mouse._DOWN] = 1;
      mouse[Mouse.HEADER + Mouse._PRESS]++;
    },
    unclick() {
      mouse[Mouse.HEADER + Mouse._DOWN] = 0;
      mouse[Mouse.HEADER + Mouse._RELEASE]++;
    },
    scroll(by) {
      mouse[Mouse._WHEEL] += by;
    },
    stick(axis, v) {
      pads[Gamepad._CONNECTED] = 1;
      pads[Gamepad._AXIS0 + axis] = v;
    },
    button(b, down) {
      pads[Gamepad._BUTTON0 + b] = down ? 1 : 0;
      if (down) pads[Gamepad._PRESS0 + b]++;
    },
  };
}

/** The host's seats with player 1 in, and its side of player 1. */
function hostSide() {
  Keyboard.initialize(new Int32Array(new SharedArrayBuffer(N * 2 * 4)), KEYS);
  const seats = new Seats(createSeats(N, 3));
  seats.seat(0, true);
  seats.seat(1, true);
  const player = new NetworkPlayer(1, false, seats);
  const taker = new ControlsTaker(seats, 1, false);
  return { seats, player, take: (packet) => taker.take(packet, 0) };
}

/** A client whose packets wait in `wire`. */
function clientSide(input) {
  const seats = new Seats(createSeats(N, 3));
  Atomics.store(seats.ints, SEATS.ME, 1);
  const wire = [];
  const watcher = new ControlsWatcher(seats, input.buffers);
  const sender = new ControlsSender(seats, 60);
  let now = 0;
  return {
    seats, sender, wire,
    frame() {
      now += 1000 / 60;
      watcher.frame(now);
      sender.frame(now, { send: (packet) => wire.push(packet.slice().buffer) }, 1);
    },
    hear(host) {
      sender.hear(new DataView(heardPacket(1, host.seats.ints[SEATS.WANTED], host.seats.ints[host.seats.at(1) + SEAT.HEARD])));
      watcher.frame(now); // a frame of its game: what is pressed from here on counts
    },
  };
}

test("a page alone: its player's are this computer's, and its keyboard of the shape of everybody's", () => {
  const me = new NetworkPlayer(0, true, null);
  assert.equal(Object.getPrototypeOf(me.keyboard), Keyboard);
  assert.deepEqual(Object.keys(me.keyboard), Object.keys(nobody(null).keyboard));
  assert.equal(me.keyboard._inputData, Keyboard._inputData);
  assert.equal(me.mouse, Mouse);
  assert.equal(me.gamepad, Gamepad);
  assert.equal(me.connected, true);
  assert.equal(me.ping, 0);
});

test("another's controls are read as this page's, from its own table, and only once the game reads them do they go", () => {
  const input = pageInput();
  const host = hostSide();
  const client = clientSide(input);
  const { player } = host;
  input.press('w'); // before anyone asks: none of the host's
  client.hear(host);
  client.frame();
  assert.equal(client.wire.length, 0, 'a game that reads no controls has none sent');

  assert.equal(player.keyboard.w, false);
  assert.equal(host.seats.ints[SEATS.WANTED], CONTROLS.KEYBOARD);
  assert.equal(player.mouse.x, 0);
  assert.equal(player.gamepad.leftX, 0);
  assert.equal(host.seats.ints[SEATS.WANTED], CONTROLS.KEYBOARD | CONTROLS.MOUSE | CONTROLS.GAMEPAD);
  client.hear(host);

  input.press('d');
  input.move(120.5, -8);
  input.click();
  input.scroll(100);
  input.stick(0, 0.75);
  input.button(Gamepad.A, true);
  client.frame();
  assert.equal(client.wire.length, 1);
  assert.ok(client.wire[0].byteLength < 120, `${client.wire[0].byteLength} bytes`);
  assert.equal(host.take(client.wire.shift()), true);
  player._beginFrame(false, 0);
  assert.equal(player.keyboard.w, true, 'held since before');
  assert.equal(player.keyboard.isPressed('w'), false, 'and not pressed now');
  assert.equal(player.keyboard.d, true);
  assert.equal(player.keyboard.D, true);
  assert.equal(player.keyboard.isDown('d'), true);
  assert.equal(player.keyboard.isPressed('d'), true);
  assert.deepEqual([player.mouse.x, player.mouse.y], [120.5, -8]);
  assert.equal(player.mouse.isButton0Down, true);
  assert.equal(player.mouse.isButton0Pressed, true);
  assert.equal(player.mouse.wheel, 100);
  assert.equal(player.gamepad.leftX, 0.75);
  assert.equal(player.gamepad.isADown, true);
  assert.equal(player.gamepad.isAPressed, true);
  assert.equal(Keyboard.d, false, "the host's own is its own");
  player._endFrame();

  client.frame();
  assert.equal(client.wire.length, 0, 'nothing changed, nothing goes');
  player._beginFrame(false, 0);
  assert.equal(player.keyboard.isPressed('d'), false, 'one press, one frame');
  assert.equal(player.mouse.isButton0Pressed, false);
  assert.equal(player.mouse.wheel, 0);
  assert.equal(player.mouse.prevX, 120.5);
  assert.equal(player.gamepad.isAPressed, false);
  assert.equal(player.keyboard.d, true);
});

test('a press made and let go between two packets is a press; ones the wire loses or brings late are not lost nor undone', () => {
  const input = pageInput();
  const host = hostSide();
  const client = clientSide(input);
  const { player } = host;
  assert.equal(player.keyboard.w, false);
  client.hear(host);

  input.press('a');
  input.letGo('a');
  client.frame(); // lost
  input.press('w');
  client.frame();
  input.letGo('w');
  input.press('s');
  client.frame();
  const [, second, third] = client.wire;
  host.take(third);
  host.take(second); // late: w is not down again
  player._beginFrame(false, 0);
  assert.equal(player.keyboard.isPressed('a'), true, "the lost packet's press came with the next");
  assert.equal(player.keyboard.isPressed('w'), true);
  assert.equal(player.keyboard.isPressed('s'), true);
  assert.deepEqual([player.keyboard.a, player.keyboard.w, player.keyboard.s], [false, false, true]);

  // Once the host says so, what it has goes no more.
  client.hear(host);
  client.wire.length = 0;
  input.letGo('s');
  client.frame();
  assert.equal(client.wire[0].byteLength, 12 + 6);
});

test('who sits down after another finds nothing of theirs pressed, on every thread', () => {
  const input = pageInput();
  const host = hostSide();
  const { seats, player } = host;
  const other = new NetworkPlayer(1, false, seats); // another thread's
  const client = clientSide(input);
  assert.equal(player.keyboard.w || other.keyboard.w || player.mouse.isButton0Down, false);
  client.hear(host);
  input.press('w');
  input.click();
  client.frame();
  host.take(client.wire[0]);
  player._beginFrame(false, 0);
  assert.equal(player.keyboard.isPressed('w'), true);

  seats.seat(1, false);
  assert.equal(player.connected, false);
  player._seated(); // the start of the next frame
  assert.equal(player.keyboard.w, false);
  assert.equal(player.keyboard.isPressed('w'), false);
  assert.equal(player.mouse.isButton0Pressed, false);
  seats.seat(1, true); // another one, which has pressed nothing
  for (const p of [player, other]) {
    p._seated();
    p._beginFrame(false, 0);
    assert.equal(p.connected, true);
    assert.equal(p.keyboard.isPressed('w'), false);
    assert.equal(p.mouse.isButton0Pressed, false);
  }
  assert.equal(seats.ints[seats.at(1) + SEAT.HEARD], 0);
});

test('a frame after a pause starts from the controls as they are', () => {
  const input = pageInput();
  const host = hostSide();
  const { player, seats } = host;
  const client = clientSide(input);
  assert.equal(player.keyboard.w || player.mouse.isButton0Down, false);
  client.hear(host);
  input.press('w');
  input.click();
  client.frame();
  host.take(client.wire[0]);
  player._beginFrame(true, 0);
  assert.equal(player.keyboard.w, true);
  assert.equal(player.keyboard.isPressed('w'), false);
  assert.equal(player.mouse.isButton0Pressed, false);
});

test('a packet that is not one changes nothing', () => {
  const host = hostSide();
  const { seats } = host;
  const bad = new DataView(new ArrayBuffer(18));
  bad.setUint8(0, STATE_PACKET.CONTROLS);
  bad.setUint16(2, 9, true);
  bad.setUint32(4, 7, true);
  assert.equal(host.take(bad.buffer), false);
  assert.equal(seats.ints[seats.at(1) + SEAT.HEARD], 0);
  // A word past the last is of no table.
  bad.setUint16(2, 1, true);
  bad.setUint16(12, 60000, true);
  bad.setInt32(14, -1, true);
  const before = seats.ints.slice();
  assert.equal(host.take(bad.buffer), true);
  before[seats.at(1) + SEAT.HEARD] = 7;
  before[seats.stateAt(1, 7)] = 7;
  assert.deepEqual(seats.ints, before);
});

test('what each frame of the host read of the controls, and since when; and nothing changes in the middle of one', () => {
  const input = pageInput();
  const host = hostSide();
  const client = clientSide(input);
  const { player, seats } = host;
  const used = new ControlsUsed(seats);
  assert.equal(player.keyboard.w, false);
  client.hear(host);
  used.frame(100);
  input.press('w');
  client.frame();
  player._beginFrame(false, 0);
  host.take(client.wire[0]);
  assert.equal(player.keyboard.w, false, 'it came after this frame began');
  assert.deepEqual(controlsUsedAt(seats, 1, 100), { number: 0, since: 0 });
  used.frame(116);
  player._beginFrame(false, 0);
  assert.equal(player.keyboard.w, true);
  used.frame(133);
  assert.deepEqual(controlsUsedAt(seats, 1, 133), { number: 1, since: 116 });
  assert.equal(client.seats.saidAt[1], 1000 / 60, 'and when it was first read here');
  for (let k = 0; k < 5; k++) used.frame(150 + k * 16);
  assert.equal(controlsUsedAt(seats, 1, 133), null, 'long ago');
});

test('a scene with prediction: a key is down here for as long as there, however late its packets were', () => {
  const input = pageInput();
  const { seats, player } = hostSide();
  const client = clientSide(input);
  const taker = new ControlsTaker(seats, 1, true);
  const MS = 16;
  // The client's clock is 5 s behind; a frame of either is 16 2/3 ms.
  const apart = 5000;
  assert.equal(player.keyboard.w, false);
  client.hear({ seats });
  let seed = 9;
  const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const arrivals = [];
  const held = [];
  let since = NaN;
  for (let k = 1; k < 6000; k++) {
    const there = (k * 1000) / 60;
    if (k % 40 === 5) input.press('w');
    if (k % 40 === 17) input.letGo('w');
    client.frame();
    for (const data of client.wire.splice(0)) arrivals.push({ at: there + apart + 30 + rnd() * 10, data });
    const now = there + apart;
    for (let a = arrivals.length - 1; a >= 0; a--) if (arrivals[a].at <= now) taker.take(arrivals.splice(a, 1)[0].data, Math.round(now * MS));
    const was = player.keyboard.w;
    player._beginFrame(false, Math.round(now * MS));
    if (player.keyboard.w && !was) since = k;
    if (!player.keyboard.w && was) held.push(k - since);
  }
  const wrong = held.slice(20).filter((n) => n !== 12).length;
  assert.ok(held.length > 140);
  assert.ok(wrong <= held.length * 0.04, `${wrong} of ${held.length} were not 12 frames`);
});

test('who is away holds nothing down, and has where its mouse was and what it had pressed', () => {
  const input = pageInput();
  const host = hostSide();
  const client = clientSide(input);
  const { player, seats } = host;
  assert.equal(player.keyboard.w || player.mouse.isButton0Down || player.gamepad.isADown, false);
  client.hear(host);
  input.press('w');
  input.click();
  input.move(40, 50);
  input.stick(0, 1);
  input.button(Gamepad.A, true);
  client.frame();
  host.take(client.wire[0]);
  player._beginFrame(false, 0);
  assert.deepEqual([player.keyboard.w, player.mouse.isButton0Down, player.gamepad.leftX, player.gamepad.isADown, player.isAway], [true, true, 1, true, false]);
  for (const why of [AWAY.HIDDEN, AWAY.SILENT]) {
    seats.setAway(1, why, true);
    player._beginFrame(false, 0);
    assert.deepEqual([player.keyboard.w, player.mouse.isButton0Down, player.gamepad.leftX, player.gamepad.isADown, player.isAway], [false, false, 0, false, true]);
    assert.deepEqual([player.mouse.x, player.mouse.y, player.connected], [40, 50, true]);
    seats.setAway(1, why === AWAY.HIDDEN ? AWAY.SILENT : AWAY.HIDDEN, false);
    assert.equal(player.isAway, true, 'for that other reason still');
    seats.setAway(1, why, false);
    player._beginFrame(false, 0);
    assert.deepEqual([player.keyboard.w, player.isAway], [true, false], 'as it was, when it is back');
    assert.equal(player.keyboard.isPressed('w'), false, 'and that is no press');
  }
  seats.setAway(1, AWAY.HIDDEN, true);
  seats.seat(1, false);
  seats.seat(1, true);
  assert.equal(player.isAway, false, 'another one');
});
