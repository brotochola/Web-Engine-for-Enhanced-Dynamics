/**
 * E-608: LiquidFun's particles sorted by cell, in the shipped Box2D module. Its contacts, spring pairs and query hits are
 * compared with the plain search of tests/helpers/liquidFunReference.mjs, word for word and in order: they are solved in
 * that order, so another one is another simulation. The contacts are read where the module keeps them, in its memory.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { instantiateBox2dWasm } from '../helpers/box2dWasmInstance.mjs';
import { boxParticles, contactWords, findWords, nearPairs } from '../helpers/liquidFunReference.mjs';

const RADIUS = 8;
const DIAMETER = RADIUS * 2;
const SPRING = 1 << 6;
const f = Math.fround;

/** A world without gravity unless asked, its particles made by `fill(box)`. */
function makeWater(fill, { gravity = 0, capacity = 4000 } = {}) {
  const { fn, memory } = instantiateBox2dWasm();
  const world = fn('create_world')(0, gravity, 100, 30, 0.7, 3, 4000, 1);
  assert.ok(fn('bind_game_buffers')(16, 0));
  assert.ok(fn('create_particle_system')(world, RADIUS, 1.0, capacity, 0));
  fn('set_particle_sub_steps')(1);
  const wall = (x, y, halfW, halfH) =>
    fn('create_body_box')(world, 0, x, y, 0, halfW, halfH, 0, 0, 1, 0.6, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0xffffffff, 0, 0, -1);
  const box = (x0, y0, x1, y1, flags = 0, vx = 0, vy = 0) =>
    fn('create_particle_group_box')(x0, y0, x1, y1, 0, flags, 0.5, 0, 0, 0, 1, 1, 0, vx, vy, 0, 0, 0);
  fill(box, wall);
  const count = () => fn('get_particle_count')();
  const view = (axis) => new Float32Array(memory.buffer, fn(`get_particle_${axis}_byte_offset`)(), count());
  return {
    fn, memory, count, view,
    heap: new Int32Array(memory.buffer),
    step: () => fn('step_world')(world, 1 / 60, 1),
    hits: (n) => Array.from({ length: n }, (_, k) => fn('get_particle_query_hit')(k)),
  };
}

/** Particles far enough apart that cells share places in the table; `at` is inside the one body of water among them. */
const FAR = {
  fill(box) {
    box(-90000, -70000, -89800, -69800, 0, 40, 60);
    box(400000, 300000, 400150, 300150);
    for (let k = 0; k < 40; k++) box(-150000 + 7001 * k, 90000 - 3107 * k, -149970 + 7001 * k, 90030 - 3107 * k);
  },
  at: [-89900, -69900],
};

const WORLDS = {
  'a puddle that falls and settles': { fill(box, wall) { box(100, 0, 700, 300); wall(400, 500, 600, 40); }, gravity: 980 },
  'negative coordinates': { fill(box) { box(-700, -900, -350, -600, 0, 50, -30); box(-330, -900, -10, -600, 0, -50, 30); } },
  'particles very far apart': FAR,
  'a puddle and one drop a world away': { fill(box) { box(0, 0, 500, 300, 0, 20, 0); box(900000, -700000, 900002, -699998); } },
  'two jets through each other': { fill(box) { box(0, 0, 300, 100, 0, 300, 0); box(310, 10, 600, 110, 0, -300, 0); } },
};

for (const [name, { fill, gravity }] of Object.entries(WORLDS)) {
  test(`contacts, ${name}: every one, in order, to the bit`, () => {
    const water = makeWater(fill, { gravity });
    let most = 0;
    for (let s = 0; s < 90; s++) {
      const x = water.view('x').slice();
      const y = water.view('y').slice();
      water.step();
      if (s % 9 !== 0) continue;
      const want = contactWords(x, y, DIAMETER);
      assert.equal(water.fn('get_lf_particle_contact_count')(), want.length / 4, `step ${s}`);
      assert.ok(findWords(water.heap, want) >= 0, `step ${s}: the ${want.length / 4} contacts are not in the module's memory`);
      most = Math.max(most, want.length / 4);
    }
    assert.ok(most > 500, `only ${most} contacts`);
  });
}

test('spring pairs, near and far: every pair within a diameter and a half, in order', () => {
  for (const [x0, y0] of [[0, 0], [-5000, -3000], [700000, -400000]]) {
    const water = makeWater((box) => { box(0, 0, 60, 60); box(x0, y0, x0 + 200, y0 + 150, SPRING); });
    const { fn, memory } = water;
    const x = water.view('x').slice();
    const y = water.view('y').slice();
    const want = nearPairs(x, y, DIAMETER, f(DIAMETER * 1.5), 2, fn('get_particle_group_first_index')(1));
    assert.ok(want.length > 300);
    const n = fn('get_particle_pair_count')();
    assert.equal(n, want.length);
    const at = fn('malloc')(n * 16);
    fn('copy_particle_pairs')(at, at + n * 2, at + n * 4, at + n * 8, at + n * 12, n);
    const a = new Uint16Array(memory.buffer, at, n);
    const b = new Uint16Array(memory.buffer, at + n * 2, n);
    const distance = new Float32Array(memory.buffer, at + n * 8, n);
    want.forEach(([i, j, , , d], k) => {
      assert.deepEqual([a[k], b[k], distance[k]], [i, j, f(Math.sqrt(d))], `pair ${k}`);
    });
  }
});

/** The hits of a box query by the plain search: the particles that touch the box, in the order of the cells. */
const boxHits = (x, y, [x0, y0, x1, y1]) => boxParticles(x, y, DIAMETER, x0 - RADIUS, y0 - RADIUS, x1 + RADIUS, y1 + RADIUS)
  .filter((i) => !(f(x[i] + RADIUS) < x0 || f(x[i] - RADIUS) > x1 || f(y[i] + RADIUS) < y0 || f(y[i] - RADIUS) > y1));

test('box queries: the hits of the plain search, in order, whatever the size of the box', () => {
  for (const { fill } of [WORLDS['negative coordinates'], FAR, WORLDS['a puddle and one drop a world away']]) {
    const water = makeWater(fill);
    for (let s = 0; s < 20; s++) water.step();
    const x = water.view('x').slice();
    const y = water.view('y').slice();
    const boxes = [];
    for (let i = 0; i < x.length; i += 97) {
      for (const r of [0, 5, 40, 900]) boxes.push([x[i] - r, y[i] - r * 2, x[i] + r, y[i] + r]);
    }
    boxes.push([1e6, 1e6, 1e6 + 50, 1e6 + 50], [x[0], y[0], x[0] - 100, y[0] + 100]);
    let total = 0;
    for (const box of boxes.map((b) => b.map(f))) {
      const got = water.hits(water.fn('particle_query_aabb')(...box));
      assert.deepEqual(got, boxHits(x, y, box), `[${box}]`);
      total += got.length;
    }
    assert.ok(total > 1000, `only ${total} hits`);
  }
});

test('queries between steps see every move: a step, a write through the shared view, a new particle', () => {
  const water = makeWater((box) => box(0, 0, 300, 200, 0, 40, 0));
  const query = water.fn('particle_query_aabb');
  const area = [40, 30, 220, 150];
  const check = (when) => {
    const want = boxHits(water.view('x'), water.view('y'), area);
    assert.ok(want.length > 0, when);
    assert.deepEqual(water.hits(query(...area)), want, when);
    assert.deepEqual(water.hits(query(...area)), want, `${when}, asked again`);
  };
  check('at the start');
  water.step();
  check('after a step');
  const [inside] = water.hits(query(...area));
  water.view('x')[inside] += 5000;
  check('a particle taken away through the view');
  assert.ok(!water.hits(query(...area)).includes(inside));
  water.view('y')[inside] = 90;
  water.view('x')[inside] = 130;
  check('and put back');
  assert.ok(water.hits(query(...area)).includes(inside));
  water.fn('create_particle')(100, 100, 0, 0, 0, 0);
  check('one more particle');
});

test('a query of the whole plane, and one of nothing, end', () => {
  const water = makeWater(WORLDS['negative coordinates'].fill);
  assert.equal(water.fn('particle_query_aabb')(-1e30, -1e30, 1e30, 1e30), water.count());
  assert.equal(water.fn('particle_query_aabb')(NaN, NaN, NaN, NaN), 0);
});

/** What a ray reports: in the grid's order, each particle it meets no farther than the last one reported. */
function rayHits(x, y, [x0, y0, x1, y1]) {
  const vx = x1 - x0;
  const vy = y1 - y0;
  const v2 = vx * vx + vy * vy;
  const inBox = boxParticles(x, y, DIAMETER, Math.min(x0, x1) - RADIUS, Math.min(y0, y1) - RADIUS, Math.max(x0, x1) + RADIUS, Math.max(y0, y1) + RADIUS);
  let fraction = 1;
  return inBox.filter((i) => {
    const px = x0 - x[i];
    const py = y0 - y[i];
    const p2 = px * px + py * py;
    if (p2 <= DIAMETER * DIAMETER) return false;
    const pv = px * vx + py * vy;
    const determinant = pv * pv - v2 * (p2 - DIAMETER * DIAMETER);
    if (determinant < 0) return false;
    const t = (-pv - Math.sqrt(determinant)) / v2;
    if (t < 0 || t > fraction) return false;
    fraction = t;
    return true;
  });
}

test('rays: the particles of the plain search, in order', () => {
  for (const [{ fill }, [x, y]] of [[WORLDS['a puddle and one drop a world away'], [250, 150]], [WORLDS['negative coordinates'], [-345, -750]], [FAR, FAR.at]]) {
    const water = makeWater(fill);
    for (let s = 0; s < 5; s++) water.step();
    let total = 0;
    for (let k = 0; k < 24; k++) {
      const angle = k * 0.37;
      const [dx, dy] = [Math.cos(angle) * 420, Math.sin(angle) * 420];
      const ray = [x - dx, y - dy, x + dx, y + dy].map(f);
      const want = rayHits(water.view('x'), water.view('y'), ray);
      assert.deepEqual(water.hits(water.fn('particle_ray_cast')(...ray)), want, `ray ${k}`);
      total += want.length;
    }
    assert.ok(total > 40, `only ${total} hits`);
  }
});

test('a particle whose position is not a number touches nothing and breaks nothing', () => {
  for (const { fill } of [WORLDS['negative coordinates'], FAR]) {
    const water = makeWater(fill);
    const x = water.view('x');
    const y = water.view('y');
    x[3] = NaN;
    y[4] = NaN;
    x[5] = Infinity;
    y[6] = -Infinity;
    x[7] = 3e38;
    const want = contactWords(x.slice(), y.slice(), DIAMETER);
    water.step();
    assert.equal(water.fn('get_lf_particle_contact_count')(), want.length / 4);
    assert.ok(findWords(water.heap, want) >= 0);
  }
});

test('a particle system gives back all it took', () => {
  const { fn } = instantiateBox2dWasm();
  const world = fn('create_world')(0, 0, 100, 30, 0.7, 3, 4000, 1);
  assert.ok(fn('bind_game_buffers')(16, 0));
  const used = [];
  for (let k = 0; k < 6; k++) {
    assert.ok(fn('create_particle_system')(world, RADIUS, 1.0, 20000, 0));
    fn('create_particle_group_box')(0, 0, 900, 900, 0, SPRING, 0.5, 0, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0);
    for (let s = 0; s < 3; s++) fn('step_world')(world, 1 / 60, 1);
    fn('destroy_particle_system')();
    used.push(fn('weedjs_heap_bytes_used')());
  }
  assert.deepEqual(used, new Array(6).fill(used[0]));
});
