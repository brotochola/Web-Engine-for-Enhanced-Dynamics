// N-712: a body logic moves by its pose setters every tick (a teleport each frame, no velocity) is never written back
// by physics: its step's export, and its falling asleep, leave the pose columns logic writes alone. Physics wrote the
// last pose over the value logic had written since, and a game moving it by this.x = this.x + ... read the old one and
// stood still a frame: when it turned (Box2D normalized its rotation again, an ulp off: 156 steps in 1000, 541 with an
// off-center shape) and every 0.5 s (it fell asleep and was woken by the next teleport). Here on the shipped Box2D.
import test from 'node:test';
import assert from 'node:assert/strict';
import { instantiateBox2dWasm } from '../helpers/box2dWasmInstance.mjs';
import { STATE_CHANNELS } from '../../src/box2d/box2dConstants.js';

const BODY_DYNAMIC = 1;
const FRAMES = 1000;

/** The frames, of FRAMES, whose step wrote body e's x or rotC, teleported (and woken, as weedjsPost.js does) each frame. */
function framesWritten({ sleep, offsetX, offsetY, turning }) {
  const { memory, fn } = instantiateBox2dWasm(['create_body_box', 'body_teleport', 'body_set_awake']);
  const worldId = fn('create_world')(0, 0, 1, 30, 0.7, 3, 4000, 1);
  assert.ok(fn('bind_game_buffers')(64));
  fn('world_enable_sleeping')(worldId, sleep ? 1 : 0);
  const capacity = fn('get_body_capacity')();
  const first = fn('get_state_byte_offset')() / 4;
  const channel = (k) => new Float32Array(memory.buffer, (first + k * capacity) * 4, capacity);
  const x = channel(STATE_CHANNELS.X);
  const rotC = channel(STATE_CHANNELS.ROT_C);
  const e = 3;
  fn('create_body_box')(worldId, BODY_DYNAMIC, 2400, 2400, 0, 30, 20, offsetX, offsetY, 1, 0.8, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0xffffffff, 0, 0, e);
  let written = 0;
  for (let f = 0; f < FRAMES; f++) {
    const a = turning ? f * 0.0137 : 0;
    fn('body_teleport')(e, Math.fround(2400 + 600 * Math.cos(f * 0.01)), Math.fround(2400 + 600 * Math.sin(f * 0.01)), Math.fround(Math.cos(a)), Math.fround(Math.sin(a)));
    fn('body_set_awake')(e, 1);
    // Logic's next value, as if it had written it while the step ran: the step must leave it.
    x[e] = NaN;
    rotC[e] = NaN;
    fn('step_world')(worldId, 1 / 60, 4);
    if (x[e] === x[e] || rotC[e] === rotC[e]) written++;
  }
  return written;
}

test('a body teleported every frame at rest, turning, is never written back by its step (N-712)', () => {
  assert.equal(framesWritten({ sleep: false, offsetX: 0, offsetY: 0, turning: true }), 0, 'centered');
  assert.equal(framesWritten({ sleep: false, offsetX: 5, offsetY: 3, turning: true }), 0, 'an off-center shape');
});

test('a body teleported every frame at rest is not written back when it falls asleep (N-712)', () => {
  assert.equal(framesWritten({ sleep: true, offsetX: 0, offsetY: 0, turning: false }), 0, 'still');
  assert.equal(framesWritten({ sleep: true, offsetX: 5, offsetY: 3, turning: true }), 0, 'turning, off-center');
});
