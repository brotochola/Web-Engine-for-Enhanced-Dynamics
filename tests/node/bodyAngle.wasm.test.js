import test from 'node:test';
import assert from 'node:assert/strict';

import { instantiateBox2dWasm } from '../helpers/box2dWasmInstance.mjs';

// N-557. The module is built with -ffast-math, and the compiler cancelled the constant Box2D rounds an angle to whole
// turns with: every angle that went in came out 0. A body was born unturned and a slider went along x whatever its axis.

const BODY_DYNAMIC = 1;
const CH_ROT = 2;
/** Box2D's own sine and cosine are approximate: an angle that goes in is this near when it comes out. */
const ANGLE_ERROR = 0.003;

function makeWorld() {
  const { fn, memory } = instantiateBox2dWasm([], { pages: 1024 });
  const id = fn('create_world')(0, 0, 1, 30, 0.7, 3, 4000, 1);
  assert.ok(fn('bind_game_buffers')(64));
  fn('world_enable_sleeping')(id, 0);
  const state = fn('get_state_byte_offset')() >> 2;
  const capacity = fn('get_body_capacity')();
  return {
    fn,
    id,
    box(type, x, y, angle) {
      const slot = fn('create_body_box')(
        id, type, x, y, angle, 0.5, 0.5, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0xffffffff, 0, 0, -1,
      );
      assert.ok(slot >= 0);
      return slot;
    },
    step: () => fn('step_world')(id, 1 / 60, 4),
    read: (channel, slot) => new Float32Array(memory.buffer)[state + channel * capacity + slot],
  };
}

/** How far apart two angles are, whatever their whole turns. */
const apart = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

test('a body made at an angle stands at it', () => {
  const w = makeWorld();
  const angles = [0, 0.5, -0.5, 1.6, -2.4, 3, 2 * Math.PI + 0.7, -5 * Math.PI + 0.2];
  const slots = angles.map((angle, i) => w.box(BODY_DYNAMIC, i * 10, 0, angle));
  w.step();
  angles.forEach((angle, i) => {
    const got = w.read(CH_ROT, slots[i]);
    assert.ok(apart(got, angle) < ANGLE_ERROR, `made at ${angle}, stands at ${got}`);
  });
});
