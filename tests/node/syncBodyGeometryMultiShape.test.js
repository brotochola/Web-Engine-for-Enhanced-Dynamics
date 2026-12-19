/**
 * B21. body_set_shape_* replaces one Box2D shape, or adds one to a shapeless body. Measured in the shipped WASM: a body
 * with three 10x10 squares weighed 216 after body_set_shape_polygon(4x4), not 16: the other two stayed. So a body going
 * from compound fixtures (or a chain's segments) back to a single shape kept invisible stale shapes. Single-shape bodies
 * must keep the in-place set: clearing would end and restart their contacts on every resize.
 *
 * The physics worker runs whole on the shipped WASM (bodySlotWorld.mjs), its bodies re-shaped by the engine's own
 * setters: what it asks of Box2D for an entity shows in the calls it makes (body_clear_shapes before the one shape set),
 * and a compound's stale piece in what a circle query finds where it was. A body counts as several shapes from the
 * create that made it so (a compound or a chain made at the scene's start, its lifecycle mark alone) or from the
 * geometry sync that did, and a slot's next life starts that count again.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { ShapeType } from '../../src/box2d/box2dConstants.js';
import { Collider } from '../../src/components/collider.js';
import { Transform } from '../../src/components/transform.js';
import { bootBodySlotWorld } from '../helpers/bodySlotWorld.mjs';

const ALL = 0xffffffff;
const Y = 100;
/** Three 20 px squares 60 px apart: the left one's centre is 60 px left of the entity. */
const THREE = [
  [-70, -10, -50, -10, -50, 10, -70, 10],
  [-10, -10, 10, -10, 10, 10, -10, 10],
  [50, -10, 70, -10, 70, 10, 50, 10],
];
const SQUARE = [-10, -10, 10, -10, 10, 10, -10, 10];
const BIGGER = [-15, -15, 15, -15, 15, 15, -15, 15];
/** An open chain: its first and last points are ghosts, so its three edges from -100 to 100 collide. */
const OUTLINE = new Float32Array([-150, 0, -100, 0, -50, 0, 50, 0, 100, 0, 150, 0]);

const SHAPE_CALLS = [
  'create_body', 'create_body_box', 'create_body_circle', 'create_body_polygon', 'destroy_body',
  'body_clear_shapes', 'body_set_shape_box', 'body_set_shape_circle', 'body_set_shape_polygon', 'body_add_shape_polygon',
  'body_set_chain',
];

/** The shape calls the worker made for entity e since `since` (an index into wasmCalls), by name. */
function shapeCalls(w, e, since) {
  const entity = (call) => {
    if (call[0] === 'create_body_polygon') return call.at(-2);
    return call[0].startsWith('create_body') ? call.at(-1) : call[1];
  };
  const made = w.wasmCalls.slice(since).filter((call) => SHAPE_CALLS.includes(call[0]) && entity(call) === e);
  return made.map((call) => call[0]);
}

/** A static collider (no RigidBody) at (x, Y), its shape left to `shape`. */
const placed = (x, shape) => (e) => {
  Transform.x[e] = x;
  Transform.y[e] = Y;
  Collider.active[e] = 1;
  Collider.collisionMask[e] = ALL;
  shape(e);
};

const box = (e) => {
  Collider.setShapeType(e, ShapeType.Box);
  Collider.setSize(e, 20, 20);
};

test('a compound back to one polygon loses its old pieces: the sync clears them first', async () => {
  const MADE = 0; // made compound at the scene's start
  const BECAME = 1; // a box re-shaped into a compound
  const x = { [MADE]: 200, [BECAME]: 600 };
  const w = bootBodySlotWorld(2, { fixtures: 16 });
  try {
    const flags = new Int32Array(w.init.buffers.bodyDirtyFlags);
    w.spawn(MADE, placed(x[MADE], (e) => {
      assert.ok(Collider.replacePolygons(e, THREE));
      flags[e] = 0; // its lifecycle mark alone
    }));
    w.spawn(BECAME, placed(x[BECAME], box));
    let since = w.wasmCalls.length;
    w.step();
    assert.deepEqual(shapeCalls(w, MADE, since), ['create_body', ...THREE.map(() => 'body_add_shape_polygon')]);
    assert.ok(Collider.replacePolygons(BECAME, THREE));
    since = w.wasmCalls.length;
    w.step();
    assert.deepEqual(shapeCalls(w, BECAME, since), ['body_clear_shapes', ...THREE.map(() => 'body_add_shape_polygon')]);
    for (const e of [MADE, BECAME]) assert.deepEqual(await w.overlap(x[e] - 60, Y, 4), [e], `${e}: its left piece`);

    for (const e of [MADE, BECAME]) assert.ok(Collider.makePolygon(e, SQUARE));
    since = w.wasmCalls.length;
    w.step();
    for (const e of [MADE, BECAME]) {
      assert.deepEqual(shapeCalls(w, e, since), ['body_clear_shapes', 'body_set_shape_polygon'], `${e}: cleared first`);
      assert.deepEqual(await w.overlap(x[e] - 60, Y, 4), [], `${e}: its left piece is gone`);
      assert.deepEqual(await w.overlap(x[e], Y, 4), [e], `${e}: its one square is there`);
    }

    // One shape now: resized in place.
    for (const e of [MADE, BECAME]) assert.ok(Collider.makePolygon(e, BIGGER));
    since = w.wasmCalls.length;
    w.step();
    for (const e of [MADE, BECAME]) assert.deepEqual(shapeCalls(w, e, since), ['body_set_shape_polygon'], `${e}`);
  } finally {
    w.release();
  }
});

test('a chain back to a box loses its segments: the sync clears them first', async () => {
  // The wrapper's body_set_shape_* also drops a slot's chain (destroy_slot_chain), so the query would miss a stale
  // segment even without the clear: here the clear shows in the calls.
  const MADE = 0; // made a chain at the scene's start
  const BECAME = 1; // a box re-shaped into a chain
  const x = { [MADE]: 300, [BECAME]: 800 };
  const w = bootBodySlotWorld(2, { chainPoints: 16 });
  try {
    const flags = new Int32Array(w.init.buffers.bodyDirtyFlags);
    w.spawn(MADE, placed(x[MADE], (e) => {
      assert.ok(Collider.setChain(e, OUTLINE, 6, false));
      flags[e] = 0; // its lifecycle mark alone
    }));
    w.spawn(BECAME, placed(x[BECAME], box));
    let since = w.wasmCalls.length;
    w.step();
    assert.deepEqual(shapeCalls(w, MADE, since), ['create_body', 'body_set_chain']);
    assert.ok(Collider.setChain(BECAME, OUTLINE, 6, false));
    since = w.wasmCalls.length;
    w.step();
    assert.deepEqual(shapeCalls(w, BECAME, since), ['body_set_chain']);
    for (const e of [MADE, BECAME]) {
      for (const dx of [-75, 75]) assert.deepEqual(await w.overlap(x[e] + dx, Y, 4), [e], `${e}: its chain at ${dx}`);
    }

    for (const e of [MADE, BECAME]) {
      Collider.clearChain(e);
      box(e);
    }
    since = w.wasmCalls.length;
    w.step();
    for (const e of [MADE, BECAME]) {
      assert.deepEqual(shapeCalls(w, e, since), ['body_clear_shapes', 'body_set_shape_box'], `${e}: cleared, then set`);
      for (const dx of [-75, 75]) assert.deepEqual(await w.overlap(x[e] + dx, Y, 4), [], `${e}: no chain at ${dx}`);
      assert.deepEqual(await w.overlap(x[e], Y, 4), [e], `${e}: its box is there`);
    }
  } finally {
    w.release();
  }
});

test('a single-shape body is resized in place, never cleared', () => {
  const E = 0;
  const w = bootBodySlotWorld(1);
  try {
    const since = w.wasmCalls.length;
    w.spawn(E, placed(100, (e) => Collider.setRadius(e, 5)));
    w.step();
    const made = w.wasmCalls.length;
    Collider.setRadius(E, 7);
    w.step();
    Collider.setSize(E, 30, 30); // a box now
    w.step();
    assert.deepEqual(shapeCalls(w, E, made), ['body_set_shape_circle', 'body_set_shape_box']);
    assert.ok(!shapeCalls(w, E, since).includes('body_clear_shapes'));
  } finally {
    w.release();
  }
});

test('a slot\'s next life of one shape is resized in place: the shapes of its last life are not counted', () => {
  const E = 0;
  const w = bootBodySlotWorld(1, { chainPoints: 16 });
  try {
    w.spawn(E, placed(300, (e) => assert.ok(Collider.setChain(e, OUTLINE, 6, false))));
    w.step();
    // The slot's next life: one box.
    let since = w.wasmCalls.length;
    w.spawn(E, placed(300, (e) => {
      Collider.clearChain(e);
      box(e);
    }));
    w.step();
    assert.deepEqual(shapeCalls(w, E, since), ['destroy_body', 'create_body_box', 'body_set_shape_box']);
    since = w.wasmCalls.length;
    Collider.setSize(E, 30, 10);
    w.step();
    assert.deepEqual(shapeCalls(w, E, since), ['body_set_shape_box']);
  } finally {
    w.release();
  }
});
