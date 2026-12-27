import test from 'node:test';
import assert from 'node:assert/strict';

import { Gamepad } from '../../src/core/gamepad.js';
import { Keyboard } from '../../src/core/keyboard.js';
import { Mouse } from '../../src/core/mouse.js';
import { ControlsSender, heardPacket, takeControls } from '../../src/core/network/netControls.js';
import { CONTROLS, NetworkPlayer, SEAT, SEATS, Seats, createSeats } from '../../src/core/network/networkPlayers.js';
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
  const player = new NetworkPlayer(1, false, seats, () => {});
  return { seats, player };
}

/** A client whose packets wait in `wire`. */
function clientSide(input) {
  const seats = new Seats(createSeats(N, 3));
  Atomics.store(seats.ints, SEATS.ME, 1);
  const wire = [];
  const sender = new ControlsSender(seats, input.buffers, 60);
  let now = 0;
  return {
    seats, sender, wire,
    frame() {
      now += 1000 / 60;
      sender.frame(now, { send: (packet) => wire.push(packet.slice().buffer) }, 1);
    },
    hear(host) {
      sender.hear(new DataView(heardPacket(1, host.seats.ints[SEATS.WANTED], host.seats.ints[host.seats.at(1) + SEAT.HEARD])));
    },
  };
}

test('a page alone: its player is Keyboard, Mouse and Gamepad themselves', () => {
  const me = new NetworkPlayer(0, true, null, () => {});
  assert.equal(me.keyboard, Keyboard);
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
  assert.equal(takeControls(client.wire.shift(), host.seats, 1), true);
  player._beginFrame(false);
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
  player._beginFrame(false);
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
  takeControls(third, host.seats, 1);
  takeControls(second, host.seats, 1); // late: w is not down again
  player._beginFrame(false);
  assert.equal(player.keyboard.isPressed('a'), true, "the lost packet's press came with the next");
  assert.equal(player.keyboard.isPressed('w'), true);
  assert.equal(player.keyboard.isPressed('s'), true);
  assert.deepEqual([player.keyboard.a, player.keyboard.w, player.keyboard.s], [false, false, true]);

  // Once the host says so, what it has goes no more.
  client.hear(host);
  client.wire.length = 0;
  input.letGo('s');
  client.frame();
  assert.equal(client.wire[0].byteLength, 8 + 6);
});

test('who sits down after another finds nothing of theirs pressed, on every thread', () => {
  const input = pageInput();
  const host = hostSide();
  const { seats, player } = host;
  const other = new NetworkPlayer(1, false, seats, () => {}); // another thread's
  const client = clientSide(input);
  assert.equal(player.keyboard.w || other.keyboard.w || player.mouse.isButton0Down, false);
  client.hear(host);
  input.press('w');
  input.click();
  client.frame();
  takeControls(client.wire[0], seats, 1);
  player._beginFrame(false);
  assert.equal(player.keyboard.isPressed('w'), true);

  seats.seat(1, false);
  assert.equal(player.connected, false);
  assert.equal(player.keyboard.w, false);
  player._seated();
  assert.equal(player.keyboard.isPressed('w'), false);
  assert.equal(player.mouse.isButton0Pressed, false);
  seats.seat(1, true); // another one, which has pressed nothing
  for (const p of [player, other]) {
    p._seated();
    p._beginFrame(false);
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
  takeControls(client.wire[0], seats, 1);
  player._beginFrame(true);
  assert.equal(player.keyboard.w, true);
  assert.equal(player.keyboard.isPressed('w'), false);
  assert.equal(player.mouse.isButton0Pressed, false);
});

test('a packet that is not one changes nothing', () => {
  const { seats } = hostSide();
  const bad = new DataView(new ArrayBuffer(14));
  bad.setUint8(0, STATE_PACKET.CONTROLS);
  bad.setUint16(2, 9, true);
  bad.setUint32(4, 7, true);
  assert.equal(takeControls(bad.buffer, seats, 1), false);
  assert.equal(seats.ints[seats.at(1) + SEAT.HEARD], 0);
  // A word past the last is of no table.
  bad.setUint16(2, 1, true);
  bad.setUint16(8, 60000, true);
  bad.setInt32(10, -1, true);
  const before = seats.ints.slice();
  assert.equal(takeControls(bad.buffer, seats, 1), true);
  before[seats.at(1) + SEAT.HEARD] = 7;
  assert.deepEqual(seats.ints, before);
});
