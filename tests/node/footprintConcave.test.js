// N-568 (FOOTPRINT_COLLIDER_PLAN.md step 3): fitToFootprint({ concave: true }), a concave plan as convex pieces of one
// body. The pieces cover the outline exactly, without overlap (an L, a U, a comb, stars, the corner house's inferred plan),
// fewer than its triangles; the collider takes them from the pool, or keeps the convex polygon and says how many slots it
// needed; and in the shipped Box2D a box pushed along each wall of an L slides without catching at the seams.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { Collider } from '../../src/components/collider.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { Transform } from '../../src/components/transform.js';
import { ColliderFixture } from '../../src/core/colliderFixture.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { cleanOutline, convexPieces, twiceSignedArea } from '../../src/core/footprintCollider.js';
import { inferPrism } from '../../src/core/atlas/prismInference.js';
import { ShapeType } from '../../src/util/configDefaults.js';
import { resetFreeList } from '../../src/util/atomicFreeList.js';
import { decodePng } from '../../demos/lightBenchScene/tools/png.mjs';
import { installAtlasJson, atlasJson } from '../helpers/atlas.mjs';
import { instantiateBox2dWasm } from '../helpers/box2dWasmInstance.mjs';

const L = [[0, 0], [200, 0], [200, 60], [60, 60], [60, 200], [0, 200]];
const U = [[0, 0], [300, 0], [300, 200], [220, 200], [220, 60], [80, 60], [80, 200], [0, 200]];
const COMB = [[0, 0], [400, 0], [400, 40], [350, 40], [350, 150], [300, 150], [300, 40], [250, 40], [250, 150], [200, 150],
  [200, 40], [150, 40], [150, 150], [100, 150], [100, 40], [50, 40], [50, 150], [0, 150]];

/** A star of `n` points, radii alternating, turned `turn`. */
function star(n, inner, outer, turn = 0) {
  return Array.from({ length: n * 2 }, (_, k) => {
    const r = k % 2 === 0 ? outer : inner;
    const a = turn + (k * Math.PI) / n;
    return [r * Math.cos(a), r * Math.sin(a)];
  });
}

/** The corner house's plan as the engine infers it, in screen px (its bays: 16 vertices, concave). */
function cornerHouse() {
  const dir = new URL('../../demos/isometricPrismScene/assets/', import.meta.url);
  const { frames, meta } = JSON.parse(readFileSync(new URL('cornerHouse.json', dir), 'utf8'));
  const { width, height, data } = decodePng(readFileSync(new URL('cornerHouse.png', dir)));
  const spec = { anchorX: frames.cornerHouse.pivot.x, anchorY: frames.cornerHouse.pivot.y, ...meta.artCamera };
  const prism = inferPrism({ data, x: 0, y: 0, width, height }, { x: 0, y: 0, w: width, h: height }, null, spec);
  return prism.footprint.map(([x, y]) => [x, y * meta.artCamera.floorScaleY]);
}

function insidePolygon(poly, x, y) {
  let hit = false;
  for (let k = 0, l = poly.length - 1; k < poly.length; l = k++) {
    const [ax, ay] = poly[k];
    const [bx, by] = poly[l];
    if ((ay > y) !== (by > y) && x < ax + ((y - ay) / (by - ay)) * (bx - ax)) hit = !hit;
  }
  return hit;
}

/** The distance from (x, y) to a closed polygon's boundary. */
function toOutline(poly, x, y) {
  let best = Infinity;
  for (let k = 0; k < poly.length; k++) {
    const [ax, ay] = poly[k];
    const [bx, by] = poly[(k + 1) % poly.length];
    const dx = bx - ax;
    const dy = by - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
    best = Math.min(best, Math.sqrt((ax + t * dx - x) ** 2 + (ay + t * dy - y) ** 2));
  }
  return best;
}

/** The pieces as polygons of [x, y]. */
function piecesOf({ xy, counts, pieces }) {
  const out = [];
  let at = 0;
  for (let p = 0; p < pieces; p++) {
    const poly = [];
    for (let k = 0; k < counts[p]; k++, at += 2) poly.push([xy[at], xy[at + 1]]);
    out.push(poly);
  }
  return out;
}

function assertExactCover(name, outline) {
  const clean = cleanOutline(outline.flat(), outline.length);
  const result = convexPieces(clean, clean.length / 2);
  assert.ok(result !== null, `${name}: pieces`);
  const pieces = piecesOf(result);
  const whole = Math.abs(twiceSignedArea(outline.flat(), outline.length)) / 2;
  let sum = 0;
  for (const poly of pieces) {
    assert.ok(poly.length >= 3 && poly.length <= 8, `${name}: a piece of ${poly.length}`);
    const a = twiceSignedArea(poly.flat(), poly.length) / 2;
    assert.ok(a > 0, `${name}: positive winding`);
    sum += a;
    for (let k = 0; k < poly.length; k++) {
      const [px, py] = poly[(k + poly.length - 1) % poly.length];
      const [cx, cy] = poly[k];
      const [qx, qy] = poly[(k + 1) % poly.length];
      assert.ok((cx - px) * (qy - py) - (cy - py) * (qx - px) > 0, `${name}: a convex piece`);
    }
  }
  assert.ok(Math.abs(sum - whole) <= 1e-4 * whole, `${name}: pieces ${sum} against the outline's ${whole}`);
  // Off the edges, a point of the outline lies in exactly one piece, and one outside in none.
  const xs = outline.map((p) => p[0]);
  const ys = outline.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  let checked = 0;
  for (let j = 0; j <= 40; j++) {
    for (let i = 0; i <= 40; i++) {
      const x = x0 + ((x1 - x0) * (i + 0.37)) / 40;
      const y = y0 + ((y1 - y0) * (j + 0.61)) / 40;
      if (toOutline(outline, x, y) < 0.05 || pieces.some((poly) => toOutline(poly, x, y) < 0.05)) continue;
      const inPieces = pieces.filter((poly) => insidePolygon(poly, x, y)).length;
      assert.equal(inPieces, insidePolygon(outline, x, y) ? 1 : 0, `${name}: (${x.toFixed(1)}, ${y.toFixed(1)})`);
      checked++;
    }
  }
  assert.ok(checked > 1000);
  return result;
}

test('convex pieces cover an L, a U, a comb, stars and the corner house exactly, without overlap, either winding', () => {
  const shapes = { L, U, COMB, star5: star(5, 40, 100), star7: star(7, 60, 90, 0.3), cornerHouse: cornerHouse() };
  for (const [name, outline] of Object.entries(shapes)) {
    assertExactCover(name, outline);
    assertExactCover(`${name} turned round`, outline.slice().reverse());
  }
});

test('merging saves slots: the corner house is 4 pieces, not 14 triangles; an L 2, a U 3, a convex plan 1', () => {
  const count = (outline) => {
    const clean = cleanOutline(outline.flat(), outline.length);
    return convexPieces(clean, clean.length / 2);
  };
  const house = count(cornerHouse());
  assert.equal(house.triangles, 14);
  assert.equal(house.pieces, 4);
  assert.equal(count(L).pieces, 2);
  assert.equal(count(U).pieces, 3);
  assert.equal(count([[0, 0], [10, 0], [10, 10], [5, 10], [0, 10]]).pieces, 1, 'a collinear vertex is no corner');
  assert.equal(convexPieces(Float64Array.from([0, 0, 10, 10, 10, 0, 0, 10]), 4), null, 'a bow tie crosses itself');
});

// The collider, through the pool (as replacePolygonsFlat.test.js sets it up) and a sheet whose frame has the L as its footprint.
function setup(maxFixtures) {
  const N = 4;
  for (const C of [Transform, SpriteRenderer, Collider, RigidBody]) C.initializeArrays(new SharedArrayBuffer(C.getBufferSize(N)), N);
  for (let i = 0; i < N; i++) {
    SpriteRenderer.active[i] = 1;
    SpriteRenderer.scaleX[i] = 1;
    SpriteRenderer.scaleY[i] = 1;
    Collider.active[i] = 1;
    RigidBody.active[i] = 1;
    Transform.active[i] = 1;
  }
  if (maxFixtures > 0) {
    ColliderFixture.initializeArrays(new SharedArrayBuffer(ColliderFixture.getBufferSize(maxFixtures, N)), maxFixtures, N);
    const freeList = new Uint16Array(new SharedArrayBuffer(maxFixtures * 2));
    const freeListTop = new Int32Array(new SharedArrayBuffer(8));
    resetFreeList(freeListTop, freeList, maxFixtures, 1);
    ColliderFixture.initialize(maxFixtures);
    ColliderFixture.initializeFreeList(freeList.buffer, freeListTop.buffer);
  } else {
    // physics.maxFixturePoolSize 0, the default: a scene resets the pool and makes none (sceneSharedBuffers.js).
    ColliderFixture.reset();
  }
  // The L as a render's footprint on a flat floor, around the sprite's anchor.
  installAtlasJson(atlasJson({
    sheets: { l: { animations: { plan: ['l_plan'] } } },
    frames: { l_plan: { frame: { x: 0, y: 0, w: 220, h: 220 }, base: { contact: 200, heightPerRow: 1, artFloor: 1 }, footprint: L } },
  }));
  SpriteRenderer.spritesheetId[0] = SpriteSheetRegistry.spritesheetNameToId.get('l');
  SpriteRenderer.animationState[0] = 0;
}

function withWarnings(fn) {
  const seen = [];
  const warn = console.warn;
  console.warn = (m) => seen.push(String(m));
  try {
    fn();
  } finally {
    console.warn = warn;
    SpriteSheetRegistry.clearForSceneUnload();
  }
  return seen;
}

test('fitToFootprint({ concave: true }): the L as two pieces of the pool; the default keeps one convex polygon', () => {
  setup(8);
  const seen = withWarnings(() => {
    assert.equal(Collider.fitToFootprint(0, { concave: true }), true);
    assert.equal(Collider.fixtureCount[0], 2);
    assert.equal(Collider.polyCount[0], 0);
    assert.equal(Collider.shapeType[0], ShapeType.Polygon);
    // Back to one polygon: the pieces go back to the pool.
    assert.equal(Collider.fitToFootprint(0), true);
    assert.equal(Collider.fixtureCount[0], 0);
    assert.equal(Collider.polyCount[0], 5, 'the L\'s hull');
    assert.equal(Collider.fitToFootprint(0, { concave: true }), true, 'the pool has its slots again');
  });
  assert.deepEqual(seen, []);
});

test('fitToFootprint({ concave: true }) with no room in the pool keeps the convex polygon and says how many slots it needed', () => {
  for (const pool of [0, 1]) {
    setup(pool);
    const seen = withWarnings(() => {
      assert.equal(Collider.fitToFootprint(0, { concave: true }), true);
      assert.equal(Collider.fixtureCount[0], 0);
      assert.equal(Collider.polyCount[0], 5);
    });
    assert.equal(seen.length, 1, `a pool of ${pool}: ${seen.join('\n')}`);
    assert.match(seen[0], /needs 2 slots of physics\.maxFixturePoolSize/);
  }
});

test('in the shipped Box2D, a box pushed along each wall of an L slides past the seams without catching', () => {
  const clean = cleanOutline(L.map(([x, y]) => [x * 2, y * 2]).flat(), L.length);
  const pieces = convexPieces(clean, clean.length / 2);
  const { fn, memory } = instantiateBox2dWasm([], { pages: 1024 });
  const world = fn('create_world')(0, 0, 100, 30, 0.7, 3, 4000, 1);
  assert.ok(fn('bind_game_buffers')(64));
  const X = 1000;
  const Y = 1000;
  // The L as one static body of its pieces, as the physics host makes a compound one.
  const vertices = fn('malloc')(64);
  const heap = new Float32Array(memory.buffer, vertices, 16);
  const rest = [0, 0, 1, 0.6, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0xffffffff, 0, 0, 0];
  let at = 0;
  heap.set(pieces.xy.subarray(0, pieces.counts[0] * 2));
  const wall = fn('create_body_polygon')(world, 0, X, Y, 0, vertices, pieces.counts[0], ...rest, 0);
  assert.ok(wall >= 0);
  at = pieces.counts[0] * 2;
  for (let p = 1; p < pieces.pieces; p++) {
    heap.fill(0);
    heap.set(pieces.xy.subarray(at, at + pieces.counts[p] * 2));
    // The first piece's material and filter (rest): friction 0.6, restitution 0, solid, category 1, every mask bit.
    fn('body_add_shape_polygon')(wall, vertices, pieces.counts[p], 0, 0, 0, 0.6, 0, 0, 0, 1, 0xffffffff, 0);
    at += pieces.counts[p] * 2;
  }
  // Each outer wall of the L (in its own px, twice the L's), walked from end to end 6 px out, pushed into it at 40 px/s.
  const walls = [
    { from: [20, -6], to: [380, -6], into: [0, 1] },
    { from: [406, 20], to: [406, 100], into: [-1, 0] },
    { from: [-6, 380], to: [-6, 20], into: [1, 0] },
    { from: [380, 126], to: [140, 126], into: [0, -1] },
  ];
  const half = 5;
  const box = fn('malloc')(32);
  new Float32Array(memory.buffer, box, 8).set([-half, -half, half, -half, half, half, -half, half]);
  const speed = 200;
  const cap = fn('get_body_capacity')();
  walls.forEach(({ from, to, into }, w) => {
    const len = Math.sqrt((to[0] - from[0]) ** 2 + (to[1] - from[1]) ** 2);
    const dx = (to[0] - from[0]) / len;
    const dy = (to[1] - from[1]) / len;
    const sx = X + from[0] - into[0] * half;
    const sy = Y + from[1] - into[1] * half;
    const slot = fn('create_body_polygon')(world, 1, sx, sy, 0, box, 4, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0xffffffff, 0, 0, w + 1, 0);
    assert.ok(slot >= 0);
    fn('body_set_fixed_rotation')(slot, 1);
    const steps = Math.ceil((len / speed) * 60);
    let slowest = Infinity;
    for (let s = 0; s < steps; s++) {
      fn('body_set_linear_velocity')(slot, dx * speed + into[0] * 40, dy * speed + into[1] * 40);
      fn('step_world')(world, 1 / 60, 4);
      const state = new Float32Array(memory.buffer, fn('get_state_byte_offset')(), cap * 6);
      const along = state[3 * cap + slot] * dx + state[4 * cap + slot] * dy;
      if (s > 2) slowest = Math.min(slowest, along);
    }
    const state = new Float32Array(memory.buffer, fn('get_state_byte_offset')(), cap * 6);
    const went = (state[slot] - sx) * dx + (state[cap + slot] - sy) * dy;
    assert.ok(went > 0.95 * steps * (speed / 60), `wall ${w}: went ${went.toFixed(1)} of ${(steps * speed / 60).toFixed(1)} px`);
    assert.ok(slowest > 0.9 * speed, `wall ${w}: slowed to ${slowest.toFixed(1)} px/s along it`);
    fn('destroy_body')(slot);
  });
});
