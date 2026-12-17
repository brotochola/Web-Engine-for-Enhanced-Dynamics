import test from 'node:test';
import assert from 'node:assert/strict';

import { Collider } from '../../src/components/collider.js';
import { Transform } from '../../src/components/transform.js';
import { ColliderFixture } from '../../src/core/colliderFixture.js';
import { Grid } from '../../src/core/grid.js';
import { Ray } from '../../src/core/ray.js';
import { mulberry32 } from '../bench/microbenchHelpers.mjs';
import { buildTwinWorlds, convexPoints } from '../helpers/queryParityWorld.mjs';

// DX-GRIDQUERY: are WeedJS's own queries (Ray and the Grid, which run in the calling worker over the spatial grid) as good
// as Box2D's (castRayClosest, castRayAll, overlapCircle, queryAABB), on the same bodies? One world of circles, boxes,
// turned polygons, compound bodies and chains, with offsets and layers, is built twice (tests/helpers/queryParityWorld.mjs)
// and every query asked of both.
//
// A case where WeedJS answers as Box2D does is a plain test. A case where it answers differently is a `todo` test: it
// asserts the parity it does not have yet, and its diagnostics give the measured difference. Each is a gap for the owner,
// not a failure of the suite. The rays here run Ray's JavaScript walk; in the logic workers a C kernel runs the same walk
// (rayWasm.test.js holds the two equal). The grid's lag behind physics (one or two frames) is outside this test.

/** Box2D works in float32: a hit point or a distance may differ from Ray's float64 by this much in a 1536 px world. */
const TOL = 0.02;
const WORLD_W = 1536;
const WORLD_H = 1024;
const f = Math.fround;

/** A jittered lattice of every shape kind, turned and offset, on layers 0..3, and two walls across many cells. */
function latticeWorld(seed) {
  const rng = mulberry32(seed);
  const between = (lo, hi) => lo + rng() * (hi - lo);
  const angle = () => between(-Math.PI, Math.PI);
  const kinds = ['circle', 'box', 'turnedBox', 'polygon', 'compound', 'openChain', 'loopChain', 'offsetCircle'];
  const specs = [];
  let k = 0;
  for (let row = 0; row < 5; row++) {
    for (let col = 0; col < 8; col++) {
      const base = {
        x: f(120 + col * 185 + between(-25, 25)),
        y: f(120 + row * 195 + between(-25, 25)),
        layer: (rng() * 4) | 0,
        group: [0, 0, -1, 3][(rng() * 4) | 0], // queries use no group, on either side
      };
      const kind = kinds[k++ % kinds.length];
      if (kind === 'circle') specs.push({ ...base, kind: 'circle', r: between(12, 60) });
      else if (kind === 'box') specs.push({ ...base, kind: 'box', w: between(20, 140), h: between(12, 70) });
      else if (kind === 'turnedBox') {
        specs.push({ ...base, kind: 'box', w: between(20, 140), h: between(12, 70), angle: angle(), ox: between(-25, 25), oy: between(-25, 25) });
      } else if (kind === 'polygon') {
        const points = convexPoints(3 + ((rng() * 6) | 0), between(20, 60), angle());
        specs.push({ ...base, kind: 'polygon', points, angle: angle(), ox: between(-20, 20), oy: between(-20, 20) });
      } else if (kind === 'compound') {
        // An L of two bars and a triangle inside its corner, around the body's origin.
        const polys = [
          [-35, -35, 35, -35, 35, -19, -35, -19],
          [-35, -19, -19, -19, -19, 35, -35, 35],
          [-12, -12, 28, -8, -8, 28],
        ];
        specs.push({ ...base, kind: 'compound', polys, angle: angle(), ox: between(-15, 15), oy: between(-15, 15) });
      } else if (kind === 'openChain') {
        // Ghost, five corners of a zigzag, ghost: four edges that collide from their right-hand side only.
        const points = [];
        for (let p = 0; p < 7; p++) points.push(-108 + p * 36, p % 2 ? between(15, 35) : -between(15, 35));
        specs.push({ ...base, kind: 'chain', points, loop: false, angle: angle(), ox: between(-15, 15), oy: between(-15, 15) });
      } else if (kind === 'loopChain') {
        // A concave star, counter-clockwise: hit from outside, passed through from inside.
        const points = [];
        for (let p = 0; p < 10; p++) {
          const a = (p * Math.PI) / 5;
          const r = p % 2 ? 32 : 64;
          points.push(r * Math.cos(a), r * Math.sin(a));
        }
        specs.push({ ...base, kind: 'chain', points, loop: true, angle: angle() });
      } else {
        specs.push({ ...base, kind: 'circle', r: between(10, 40), angle: angle(), ox: between(-40, 40), oy: between(-40, 40) });
      }
    }
  }
  specs.push({ kind: 'box', x: 768, y: 520, w: 700, h: 10, angle: 0.31, layer: 1 });
  specs.push({ kind: 'box', x: 400, y: 300, w: 12, h: 500, angle: -0.2, ox: 20, layer: 2 });
  return specs;
}

/**
 * Rays that start in no shape (Box2D's overlap at the origin is empty: a ray that starts inside one is its own case).
 * Most aim at an entity and go past it; some start outside the grid; some run along an axis.
 */
function freeRays(rng, world, count) {
  const rays = [];
  while (rays.length < count) {
    const outside = rng() < 0.15;
    let x0 = outside ? (rng() < 0.5 ? -rng() * 300 : WORLD_W + rng() * 300) : rng() * WORLD_W;
    let y0 = rng() * WORLD_H;
    if (outside && rng() < 0.5) [x0, y0] = [rng() * WORLD_W, rng() < 0.5 ? -rng() * 300 : WORLD_H + rng() * 300];
    x0 = f(x0);
    y0 = f(y0);
    if (world.box2d.overlapCircle(x0, y0, 1).length > 0) continue;
    let x1;
    let y1;
    if (rng() < 0.6) {
      const aim = world.specs[(rng() * world.n) | 0];
      const tx = aim.x + (rng() - 0.5) * 120;
      const ty = aim.y + (rng() - 0.5) * 120;
      const past = 1 + rng() * 0.8;
      x1 = x0 + (tx - x0) * past;
      y1 = y0 + (ty - y0) * past;
    } else {
      x1 = rng() * WORLD_W;
      y1 = rng() * WORLD_H;
    }
    const axis = rng();
    if (axis < 0.05) x1 = x0;
    else if (axis < 0.1) y1 = y0;
    x1 = f(x1);
    y1 = f(y1);
    if (x1 === x0 && y1 === y0) continue;
    rays.push([x0, y0, x1, y1]);
  }
  return rays;
}

/**
 * A ray that grazes a corner or a tangent, or ends on a boundary, may fall either way in float32 and float64: Box2D's
 * answer for the ray moved 0.01 px to each side, or 0.01 px shorter or longer, is not the same.
 */
function grazes(box2d, [x0, y0, x1, y1], category, mask) {
  const len = Math.sqrt((x1 - x0) ** 2 + (y1 - y0) ** 2);
  const nx = (-(y1 - y0) / len) * 0.01;
  const ny = ((x1 - x0) / len) * 0.01;
  const ex = ((x1 - x0) / len) * 0.01;
  const ey = ((y1 - y0) / len) * 0.01;
  const key = (h) => (h ? h.entity : -1);
  const answers = new Set([
    key(box2d.closest(x0 + nx, y0 + ny, x1 + nx, y1 + ny, category, mask)),
    key(box2d.closest(x0 - nx, y0 - ny, x1 - nx, y1 - ny, category, mask)),
    key(box2d.closest(x0, y0, x1 - ex, y1 - ey, category, mask)),
    key(box2d.closest(x0, y0, x1 + ex, y1 + ey, category, mask)),
  ]);
  return answers.size > 1;
}

/** Ray's closest hit against Box2D's; returns '' when they agree, else what differs. */
function closestDiff(box2d, ray, mask = 0xffffffff, category = 1) {
  const [x0, y0, x1, y1] = ray;
  const want = box2d.closest(x0, y0, x1, y1, category, mask);
  const got = Ray.castWithInfo(x0, y0, x1, y1, Infinity, mask, null, -1, category);
  const cast = Ray.cast(x0, y0, x1, y1, Infinity, mask, category);
  const line = Ray.linecast(x0, y0, x1, y1, null, mask, null, category);
  if (!want) {
    if (got.hit || cast !== -1 || line.blocked) return `Box2D misses, Ray hits ${got.entityIndex} at ${got.distance}`;
    return '';
  }
  if (!got.hit) return `Box2D hits ${want.entity} at ${want.distance}, Ray misses`;
  if (got.entityIndex !== want.entity && Math.abs(got.distance - want.distance) > TOL) {
    return `Box2D hits ${want.entity} at ${want.distance}, Ray ${got.entityIndex} at ${got.distance}`;
  }
  if (Math.abs(got.distance - want.distance) > TOL) return `distance ${got.distance}, Box2D ${want.distance}`;
  const pointOff = Math.sqrt((got.hitX - want.x) ** 2 + (got.hitY - want.y) ** 2);
  if (pointOff > TOL) return `hit point ${got.hitX}, ${got.hitY}; Box2D ${want.x}, ${want.y}`;
  if (cast !== got.entityIndex || line.entityIndex !== got.entityIndex) {
    return `castWithInfo ${got.entityIndex}, cast ${cast}, linecast ${line.entityIndex}`;
  }
  return '';
}

/** Every ray: the answers that differ (grazing rays apart), how many hit, by kind, and the largest distance error. */
function runClosest(world, rays, mask = 0xffffffff, category = 1) {
  const differ = [];
  const hitKinds = {};
  let grazing = 0;
  let worst = 0;
  for (const ray of rays) {
    const diff = closestDiff(world.box2d, ray, mask, category);
    if (diff) {
      if (grazes(world.box2d, ray, category, mask)) grazing++;
      else differ.push(`ray ${ray.join(', ')}: ${diff}`);
      continue;
    }
    const want = world.box2d.closest(...ray, category, mask);
    if (!want) continue;
    const spec = world.specs[want.entity];
    const kind = spec.kind === 'box' && spec.angle ? 'turned box' : spec.kind === 'chain' ? (spec.loop ? 'loop chain' : 'open chain') : spec.kind;
    hitKinds[kind] = (hitKinds[kind] ?? 0) + 1;
    worst = Math.max(worst, Math.abs(Ray.castWithInfo(...ray, Infinity, mask, null, -1, category).distance - want.distance));
  }
  return { differ, hitKinds, grazing, worst };
}

test('closest hit: Ray.castWithInfo, cast and linecast answer as Box2D castRayClosest, every shape kind turned and offset', (t) => {
  for (const seed of [0x51ce, 0xb0c5]) {
    const world = buildTwinWorlds(latticeWorld(seed));
    const rays = freeRays(mulberry32(seed + 1), world, 4000);
    const { differ, hitKinds, grazing, worst } = runClosest(world, rays);
    t.diagnostic(`seed ${seed}: ${rays.length} rays, hits by kind ${JSON.stringify(hitKinds)}, grazing ${grazing}, largest distance error ${worst.toFixed(5)} px`);
    assert.deepEqual(differ.slice(0, 5), [], `${differ.length} rays differ`);
    assert.ok(grazing <= rays.length / 200, `${grazing} grazing rays`);
    for (const kind of ['circle', 'box', 'turned box', 'polygon', 'compound', 'open chain', 'loop chain']) {
      assert.ok((hitKinds[kind] ?? 0) > 40, `${kind}: ${hitKinds[kind] ?? 0} hits`);
    }
  }
});

test('every hit: Ray.castAll finds the entities Box2D castRayAll crosses, at the same distances, nearest first', (t) => {
  const world = buildTwinWorlds(latticeWorld(0xa11));
  const rays = freeRays(mulberry32(0xa12), world, 2000);
  const differ = [];
  let multi = 0;
  let unsorted = 0;
  let repeated = 0;
  let mostShapesOfOne = 0;
  let mostHits = 0;
  for (const ray of rays) {
    const raw = world.box2d.all(...ray);
    assert.ok(raw.length < world.box2d.rayCapacity, 'Box2D kept every hit');
    // Box2D reports a hit per shape crossed (a compound body or a chain once per piece), in its tree's order.
    const nearest = new Map();
    const shapes = new Map();
    for (const h of raw) {
      nearest.set(h.entity, Math.min(nearest.get(h.entity) ?? Infinity, h.distance));
      shapes.set(h.entity, (shapes.get(h.entity) ?? 0) + 1);
    }
    if (raw.length > 1) multi++;
    if (raw.some((h, k) => k > 0 && h.distance < raw[k - 1].distance)) unsorted++;
    if (nearest.size < raw.length) repeated++;
    mostShapesOfOne = Math.max(mostShapesOfOne, ...shapes.values(), 0);
    mostHits = Math.max(mostHits, nearest.size);
    const got = Ray.castAll(...ray, Infinity, 64);
    for (let k = 1; k < got.length; k++) assert.ok(got[k].distance >= got[k - 1].distance, 'Ray.castAll nearest first');
    const want = [...nearest].sort((a, b) => a[1] - b[1]);
    const same = got.length === want.length && want.every(([entity, d]) => {
      const hit = got.find((h) => h.entityIndex === entity);
      return hit && Math.abs(hit.distance - d) <= TOL;
    });
    if (!same) {
      const show = (list) => list.map(([e, d]) => `${e}@${d.toFixed(3)}`).join(' ');
      differ.push(`ray ${ray.join(', ')}: Box2D ${show(want)}; Ray ${show(got.map((h) => [h.entityIndex, h.distance]))}`);
    }
  }
  t.diagnostic(
    `${rays.length} rays, ${multi} with 2+ Box2D hits: ${unsorted} of those come unsorted, ${repeated} name an entity more ` +
    `than once (up to ${mostShapesOfOne} hits for one entity); up to ${mostHits} entities on one ray; ` +
    `Box2D keeps ${world.box2d.rayCapacity} hits a cast, Ray.castAll 10 unless maxHits says more`,
  );
  // Differences on grazing rays would show here too; with these rays there are none.
  assert.deepEqual(differ.slice(0, 5), [], `${differ.length} rays differ`);
});

test('layer filter: Ray\'s mask over collisionLayer picks what Box2D\'s query maskBits picks over the categories', (t) => {
  const world = buildTwinWorlds(latticeWorld(0xf17));
  const rays = freeRays(mulberry32(0xf18), world, 1500);
  for (const mask of [0b0001, 0b0110, 0b1010, 0b0111, 0xfffffffe]) {
    const { differ, hitKinds } = runClosest(world, rays, mask);
    const hits = Object.values(hitKinds).reduce((a, b) => a + b, 0);
    t.diagnostic(`mask ${mask.toString(2)}: ${hits} hits`);
    assert.deepEqual(differ.slice(0, 5), [], `mask ${mask}: ${differ.length} rays differ`);
    assert.ok(hits > 100, `mask ${mask}: ${hits} hits`);
  }
});

/**
 * One shape and a ray along an axis that ends exactly on its surface (every number is exact in float32 and in float64, so
 * the end is on the surface in both): in the middle of a cell, and on the line between two cells (the grid's cells are 128 px:
 * 512 and 256 are lines), where the walk's end cell is not the cell the shape is in.
 */
const END_CASES = {
  'a box side, inside a cell': { spec: { kind: 'box', x: 500, y: 300, w: 60, h: 60 }, ray: [100, 300, 470, 300] },
  'a box side on a cell line, from the left': { spec: { kind: 'box', x: 540, y: 300, w: 56, h: 60 }, ray: [100, 300, 512, 300] },
  'a box side on a cell line, from the right': { spec: { kind: 'box', x: 484, y: 300, w: 56, h: 60 }, ray: [900, 300, 512, 300] },
  'a box top on a cell line, going down': { spec: { kind: 'box', x: 500, y: 286, w: 60, h: 60 }, ray: [500, 100, 500, 256] },
  'a circle\'s edge, inside a cell': { spec: { kind: 'circle', x: 500, y: 300, r: 30 }, ray: [100, 300, 470, 300] },
  'a circle\'s edge on a cell line': { spec: { kind: 'circle', x: 540, y: 300, r: 28 }, ray: [100, 300, 512, 300] },
  'a polygon side, inside a cell': { spec: { kind: 'polygon', x: 500, y: 300, points: [-30, -30, 30, -30, 30, 30, -30, 30] }, ray: [100, 300, 470, 300] },
};

/** The ray's length, and the point `by` px along it from its end (negative: short of it). */
function alongRay([x0, y0, x1, y1], by) {
  const len = Math.sqrt((x1 - x0) ** 2 + (y1 - y0) ** 2);
  return [x0, y0, x1 + ((x1 - x0) / len) * by, y1 + ((y1 - y0) / len) * by];
}

/** Each of Ray's casts and Box2D's on one ray: the entity each hits, -1 for none. */
function endAnswers(world, ray) {
  const [x0, y0, x1, y1] = ray;
  const len = Math.sqrt((x1 - x0) ** 2 + (y1 - y0) ** 2);
  const [, , farX, farY] = alongRay(ray, len);
  const want = world.box2d.closest(...ray);
  return {
    box2d: want ? want.entity : -1,
    castWithInfo: Ray.castWithInfo(...ray).entityIndex,
    cast: Ray.cast(...ray),
    linecast: Ray.linecast(...ray).entityIndex,
    castAll: Ray.castAll(...ray).map((h) => h.entityIndex)[0] ?? -1,
    // The ray of that length by the way of maxDist: a longer one stops there (cast, castAll), a longer one is a miss (castWithInfo).
    'cast with maxDist': Ray.cast(x0, y0, farX, farY, len),
    'castAll with maxDist': Ray.castAll(x0, y0, farX, farY, len).map((h) => h.entityIndex)[0] ?? -1,
    'castWithInfo with maxDist': Ray.castWithInfo(x0, y0, x1, y1, len).entityIndex,
  };
}

test('a ray that ends exactly on a shape\'s surface: cast, linecast, castAll and castWithInfo hit it, as Box2D does', (t) => {
  // Box2D's end is inclusive (a hit at fraction 1). Before N-683's fix cast and linecast asked a hit to be nearer than the
  // ray's length, and the walk stopped at a cell's exit that the length reached: they missed every case below, castWithInfo
  // and castAll hit, and so did Ray.cast and castWithInfo with a maxDist that is the ray's length.
  const differ = [];
  for (const [name, { spec, ray }] of Object.entries(END_CASES)) {
    const answers = endAnswers(buildTwinWorlds([spec]), ray);
    t.diagnostic(`${name}: ${JSON.stringify(answers)}`);
    const missed = Object.entries(answers).filter(([, e]) => e !== 0).map(([cast]) => cast);
    if (missed.length) differ.push(`${name}: ${missed.join(', ')}`);
  }
  assert.deepEqual(differ, []);
});

test('a ray 1 px short of a shape misses it and one 1 px past it hits it, in every cast, as Box2D does', () => {
  for (const [name, { spec, ray }] of Object.entries(END_CASES)) {
    const world = buildTwinWorlds([spec]);
    for (const [by, entity] of [[-1, -1], [1, 0]]) {
      const answers = endAnswers(world, alongRay(ray, by));
      assert.deepEqual(Object.entries(answers).filter(([, e]) => e !== entity), [], `${name}, ${by} px`);
    }
  }
});

// ---- The gaps: WeedJS answers differently, or has no query to answer with. ----

/** A shape at (300, 300) and a wall beyond it at x 500; the ray starts at the shape's centre and goes right. */
const INSIDE_CASES = {
  circle: { kind: 'circle', r: 40 },
  'turned box': { kind: 'box', w: 80, h: 60, angle: 0.4 },
  polygon: { kind: 'polygon', points: convexPoints(6, 40) },
  compound: { kind: 'compound', polys: [[-40, -40, 40, -40, 40, -10, -40, -10], [-40, -10, 40, -10, 40, 40, -40, 40]] },
};

test('a ray that starts inside a shape: the closest casts pass over it, castAll lists it at 0, as Box2D does', (t) => {
  // Box2D meets a shape that holds the ray's start at fraction 0 (its initial overlap): castRayClosest passes over it,
  // castRayAll lists it there. Before N-679's fix Ray stopped at a turned box's far side (43.4 px), at 0 on a polygon or a
  // compound (and Ray.cast then answered -1, the wall behind never seen), and passed over a circle that castAll left out.
  const differ = [];
  for (const [name, shape] of Object.entries(INSIDE_CASES)) {
    const world = buildTwinWorlds([
      { ...shape, x: 300, y: 300 },
      { kind: 'box', x: 500, y: 300, w: 20, h: 200 },
    ]);
    const ray = [300, 300, 700, 300];
    const closest = world.box2d.closest(...ray);
    const all = world.box2d.all(...ray).sort((a, b) => a.distance - b.distance).map((h) => `${h.entity}@${h.distance.toFixed(2)}`).join(' ');
    const info = Ray.castWithInfo(...ray);
    const cast = Ray.cast(...ray);
    const castAll = Ray.castAll(...ray).map((h) => `${h.entityIndex}@${h.distance.toFixed(2)}`).join(' ');
    t.diagnostic(
      `${name}: Box2D closest ${closest.entity}@${closest.distance.toFixed(2)}, all [${all}]; ` +
      `Ray castWithInfo ${info.entityIndex}@${info.distance.toFixed(2)}, cast ${cast}, castAll [${castAll}]`,
    );
    if (info.entityIndex !== closest.entity || cast !== closest.entity || castAll !== all) {
      differ.push(`${name}: Box2D ${closest.entity} [${all}], castWithInfo ${info.entityIndex}, cast ${cast}, castAll [${castAll}]`);
    }
  }
  assert.deepEqual(differ, []);
});

/** Entity e's convex pieces (a polygon's one, a compound's each), as world-frame corner lists. */
function corePieces(e) {
  const c = Transform.rotC[e];
  const s = Transform.rotS[e];
  const px = Transform.x[e] + c * Collider.offsetX[e] - s * Collider.offsetY[e];
  const py = Transform.y[e] + s * Collider.offsetX[e] + c * Collider.offsetY[e];
  const corners = (vx, vy, count, base) => Array.from({ length: count }, (_, k) => {
    const [x, y] = [vx[base + k], vy[base + k]];
    return [px + c * x - s * y, py + s * x + c * y];
  });
  if (!(Collider.fixtureCount[e] > 0)) return [corners(Collider.polyVertexX, Collider.polyVertexY, Collider.polyCount[e], e * 8)];
  const pieces = [];
  for (let fi = ColliderFixture.headOf(e); fi !== 0xffff; fi = ColliderFixture.next[fi]) {
    pieces.push(corners(ColliderFixture.vertexX, ColliderFixture.vertexY, ColliderFixture.vertCount[fi], fi * 8));
  }
  return pieces;
}

/** The distance from (x, y) to a counter-clockwise convex corner list: 0 inside. */
function convexDistance(corners, x, y) {
  let inside = true;
  let nearest = Infinity;
  for (let k = 0; k < corners.length; k++) {
    const [ax, ay] = corners[k];
    const [bx, by] = corners[(k + 1) % corners.length];
    const [ex, ey] = [bx - ax, by - ay];
    if (ex * (y - ay) - ey * (x - ax) < 0) inside = false;
    const u = Math.min(1, Math.max(0, ((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey)));
    nearest = Math.min(nearest, Math.sqrt((x - ax - ex * u) ** 2 + (y - ay - ey * u) ** 2));
  }
  return inside ? 0 : nearest;
}

/** The nearest a ray comes to one piece over [from, to] along it (the distance is convex along a line: a ternary search). */
function nearestApproach(corners, [x0, y0, x1, y1], from, to) {
  const len = Math.sqrt((x1 - x0) ** 2 + (y1 - y0) ** 2);
  const at = (t) => convexDistance(corners, x0 + ((x1 - x0) / len) * t, y0 + ((y1 - y0) / len) * t);
  let [lo, hi] = [from, to];
  for (let k = 0; k < 100; k++) {
    const a = lo + (hi - lo) / 3;
    const b = hi - (hi - lo) / 3;
    if (at(a) <= at(b)) hi = b;
    else lo = a;
  }
  return Math.min(at(from), at(to), at((lo + hi) / 2));
}

test('a polygon\'s skin (Collider.radius on a polygon: Box2D\'s rounded border): Ray meets it where Box2D\'s ray does', (t) => {
  // Box2D casts a ray at a polygon with a skin by its shape cast (b2ShapeCast): it stops where the ray comes nearer the
  // polygon than its target, the skin less the linear slop (0.005 m: 0.5 px at 100 px a metre, and never under the slop),
  // within a quarter of the slop. Ray meets the rounded shape of that target exactly. So a ray hits on both sides with
  // Box2D's point within its tolerance before Ray's, and one side alone hits only a ray that grazes the shape within that
  // tolerance. Before N-679's fix Ray tested the polygon without its skin: with 6 px, 31 of 41 rays hit up to 5.5 px late
  // and 4 that Box2D hits were missed.
  const SLOP = 0.5;
  const BAND = 0.25 * SLOP;
  const EPS = 0.01;
  const shapes = {
    'a turned, offset pentagon': { kind: 'polygon', x: 300, y: 300, points: convexPoints(5, 40, 0.3), angle: 0.7, ox: 5, oy: -3 },
    'a turned L of two pieces': {
      kind: 'compound', x: 300, y: 300, angle: 0.4, polys: [[-40, -40, 40, -40, 40, -10, -40, -10], [-40, -10, -10, -10, -10, 40, -40, 40]],
    },
  };
  const differ = [];
  for (const skin of [0.3, 2, 6, 15]) {
    const target = Math.max(SLOP, skin - SLOP);
    for (const [name, shape] of Object.entries(shapes)) {
      const world = buildTwinWorlds([{ ...shape, skin }]);
      const pieces = corePieces(0);
      const near = (ray, from, to) => Math.min(...pieces.map((p) => nearestApproach(p, ray, from, to)));
      const along = ([x0, y0, x1, y1], d) => {
        const len = Math.sqrt((x1 - x0) ** 2 + (y1 - y0) ** 2);
        return Math.min(...pieces.map((p) => convexDistance(p, x0 + ((x1 - x0) / len) * d, y0 + ((y1 - y0) / len) * d)));
      };
      const rng = mulberry32(skin * 1000 + name.length);
      let agree = 0;
      let grazing = 0;
      for (let k = 0; k < 1500; k++) {
        const a = rng() * 2 * Math.PI;
        const x0 = f(300 + Math.cos(a) * 200);
        const y0 = f(300 + Math.sin(a) * 200);
        const ray = [x0, y0, f(600 - x0 + (rng() - 0.5) * 150), f(600 - y0 + (rng() - 0.5) * 150)];
        const len = Math.sqrt((ray[2] - x0) ** 2 + (ray[3] - y0) ** 2);
        const want = world.box2d.closest(...ray);
        const got = Ray.castWithInfo(...ray);
        if (!want && !got.hit) continue;
        if (want && got.hit) {
          const atGot = along(ray, got.distance);
          const atWant = along(ray, want.distance);
          const ok = Math.abs(atGot - target) < EPS && near(ray, 0, Math.max(0, got.distance - EPS)) > target - EPS
            && atWant > target - EPS && atWant < target + BAND + EPS && want.distance <= got.distance + TOL;
          if (ok) {
            agree++;
            continue;
          }
        }
        const nearest = near(ray, 0, len);
        if (nearest > target - EPS && nearest < target + BAND + EPS) {
          grazing++;
          continue;
        }
        differ.push(`skin ${skin}, ${name}, ray ${ray.join(', ')}: Box2D ${want ? want.distance : 'misses'}, Ray ${got.hit ? got.distance : 'misses'}`);
      }
      t.diagnostic(`skin ${skin} px, ${name}: ${agree} rays hit on both sides within Box2D's tolerance, ${grazing} graze it`);
      assert.ok(agree > 500, `skin ${skin}, ${name}: ${agree} agree`);
      assert.ok(grazing < 30, `skin ${skin}, ${name}: ${grazing} grazing`);
    }
  }
  assert.deepEqual(differ.slice(0, 5), [], `${differ.length} rays differ`);
});

test('a trigger (Collider.isTrigger, a Box2D sensor shape) stops a ray on both sides', () => {
  // This Box2D build's casts and overlaps report sensor shapes; Ray has no trigger test, and hits it as a solid.
  const world = buildTwinWorlds([
    { kind: 'box', x: 300, y: 300, w: 60, h: 60, sensor: true },
    { kind: 'box', x: 500, y: 300, w: 20, h: 200 },
  ]);
  const ray = [100, 300, 700, 300];
  assert.equal(closestDiff(world.box2d, ray), '');
  assert.equal(world.box2d.closest(...ray).entity, 0);
  assert.deepEqual(world.box2d.overlapCircle(300, 300, 10), [0]);
});

test('a body whose collisionMask leaves out the query\'s category is passed over by Ray and the Grid, as by Box2D (N-689)', (t) => {
  // Box2D's query filter tests both ways: the shape's category against the query's mask, and the query's category
  // against the shape's mask. A third of the bodies take only some layers (none, for a mask of 0).
  const TARGET_MASKS = [0xfffffffe, 0b10, 0, 0b101];
  const CATEGORIES = [1, 2, 4, 0b110];
  const specs = latticeWorld(0xc47).map((s, i) => (i % 3 === 0 ? { ...s, mask: TARGET_MASKS[(i / 3) % 4] } : s));
  const world = buildTwinWorlds(specs);
  const rays = freeRays(mulberry32(0xc48), world, 1500);
  for (const category of CATEGORIES) {
    const { differ } = runClosest(world, rays, 0xffffffff, category);
    t.diagnostic(`category ${category}: ${differ.length} of ${rays.length} rays differ`);
    assert.deepEqual(differ.slice(0, 3), []);
  }
  const rng = mulberry32(0xc49);
  const tally = { queries: 0, listed: 0, grazing: 0, differ: [] };
  for (let q = 0; q < 1200; q++) {
    const category = CATEGORIES[q % 4];
    const cx = f(rng() * WORLD_W);
    const cy = f(rng() * WORLD_H);
    const radius = f(20 + rng() * 200);
    if (q % 2) {
      compareOverlap(world, `circle ${cx}, ${cy}, ${radius}, category ${category}`,
        () => Grid.overlapCircle(cx, cy, radius, QUERY_OUT, 0xffffffff, category),
        () => world.box2d.overlapCircle(cx, cy, radius, category),
        () => world.box2d.overlapCircle(cx, cy, radius + GRAZE, category),
        () => world.box2d.overlapCircle(cx, cy, radius - GRAZE, category),
        tally,
      );
    } else {
      compareOverlap(world, `box around ${cx}, ${cy}, ${radius}, category ${category}`,
        () => Grid.queryAABB(cx - radius, cy - radius, cx + radius, cy + radius, QUERY_OUT, 0xffffffff, category),
        () => world.box2d.overlapBox(cx, cy, radius, radius, 0, category),
        () => world.box2d.overlapBox(cx, cy, radius + GRAZE, radius + GRAZE, 0, category),
        () => world.box2d.overlapBox(cx, cy, radius - GRAZE, radius - GRAZE, 0, category),
        tally,
      );
    }
  }
  t.diagnostic(`${tally.queries} queries with a category, Box2D listed ${tally.listed}, ${tally.grazing} grazing, ${tally.differ.length} differ`);
  assert.deepEqual(tally.differ.slice(0, 5), []);
  assert.ok(tally.listed > 1000);
});

test('a query mask of 0 sees no layer on both sides (N-688)', (t) => {
  // Box2D's wasm wrapper read a query's maskBits 0 as the default (every layer) until N-688; Ray's mask 0 hits nothing.
  const world = buildTwinWorlds(latticeWorld(0x0));
  const rays = freeRays(mulberry32(0x1), world, 500);
  const { differ } = runClosest(world, rays, 0);
  t.diagnostic(`${differ.length} of ${rays.length} rays differ`);
  assert.deepEqual(differ.slice(0, 3), []);
  assert.equal(rays.filter((r) => world.box2d.closest(...r, 1, 0)).length, 0, 'Box2D hits nothing with mask 0');
  assert.deepEqual(world.box2d.overlapCircle(WORLD_W / 2, WORLD_H / 2, 400, 1, 0), []);
  assert.deepEqual(world.box2d.overlapAabb(0, 0, WORLD_W, WORLD_H, 1, 0), []);
  assert.equal(Grid.queryAABB(0, 0, WORLD_W, WORLD_H, new Int32Array(64), 0), 0);
  assert.equal(Grid.overlapCircle(WORLD_W / 2, WORLD_H / 2, 400, new Int32Array(64), 0), 0);
});

/**
 * A box left of the world rectangle and a circle below it (the spatial workers list each in the border cells its box
 * clamps to), and six rays by them: each ray's answer from Box2D and from each of Ray's casts (the entity, -1 for none).
 */
function outsideAnswers(t) {
  const world = buildTwinWorlds([
    { kind: 'box', x: -80, y: 300, w: 40, h: 40 },
    { kind: 'circle', x: 800, y: WORLD_H + 60, r: 30 },
  ]);
  const rays = {
    'left, toward the world, ending before it': [-300, 300, -10, 300],
    'left, along the world\'s edge': [-80, 100, -80, 500],
    'left, away from the world': [-10, 300, -300, 300],
    'below, toward the world, ending before it': [800, WORLD_H + 300, 800, WORLD_H + 5],
    'below, along the world\'s edge': [600, WORLD_H + 60, 1000, WORLD_H + 60],
    'left, into the world past the box': [-300, 300, 200, 300],
  };
  return Object.entries(rays).map(([name, ray]) => {
    const want = world.box2d.closest(...ray);
    const answers = {
      box2d: want ? want.entity : -1,
      castWithInfo: Ray.castWithInfo(...ray).entityIndex,
      cast: Ray.cast(...ray),
      linecast: Ray.linecast(...ray).entityIndex,
      castAll: Ray.castAll(...ray).map((h) => h.entityIndex)[0] ?? -1,
    };
    t.diagnostic(`${name}: ${JSON.stringify(answers)}`);
    return [name, answers];
  });
}

test('bodies outside the world rectangle: cast, linecast, castAll and castWithInfo give one answer', (t) => {
  // Before N-679's fix castWithInfo entered the grid by its maxDist (Infinity by default) where the others enter by the
  // ray's length: it hit the body on the 2 rays that end before the world, which they miss.
  const differ = outsideAnswers(t)
    .filter(([, a]) => a.castWithInfo !== a.cast || a.linecast !== a.cast || a.castAll !== a.cast)
    .map(([name]) => name);
  assert.deepEqual(differ, []);
});

test('bodies outside the world rectangle: every cast finds them as Box2D does', (t) => {
  // The spatial workers list a body outside the world rectangle in the border cells its box is held to; Ray's walk keeps to
  // the grid the same way (N-679). Before the fix it walked the grid's cells only: a ray that does not cross the grid within
  // its length missed such a body, in every cast (5 of these 6 rays, which Box2D hits).
  const differ = outsideAnswers(t).filter(([, a]) => Object.values(a).some((e) => e !== a.box2d)).map(([name]) => name);
  assert.deepEqual(differ, []);
});

test('bodies all round the world rectangle, rays from anywhere: Ray answers as Box2D castRayClosest', (t) => {
  // Every shape kind, out to 300 px past each side (and some inside), rays from out to 400 px past each side.
  const rng = mulberry32(0x0c7);
  const lattice = latticeWorld(0x0c8);
  const specs = lattice.map((s) => {
    const side = (rng() * 5) | 0;
    if (side === 4) return s;
    const along = side < 2 ? rng() * WORLD_H : rng() * WORLD_W;
    const out = 40 + rng() * 260;
    const [x, y] = [[-out, along], [WORLD_W + out, along], [along, -out], [along, WORLD_H + out]][side];
    return { ...s, x: f(x), y: f(y) };
  });
  const world = buildTwinWorlds(specs);
  const rays = [];
  while (rays.length < 3000) {
    const pick = () => [f(rng() * (WORLD_W + 800) - 400), f(rng() * (WORLD_H + 800) - 400)];
    const [x0, y0] = pick();
    if (world.box2d.overlapCircle(x0, y0, 1).length > 0) continue;
    const [x1, y1] = rng() < 0.5 ? pick() : [f(x0 + (rng() - 0.5) * 600), f(y0 + (rng() - 0.5) * 600)];
    if (x1 !== x0 || y1 !== y0) rays.push([x0, y0, x1, y1]);
  }
  const { differ, hitKinds, grazing, worst } = runClosest(world, rays);
  t.diagnostic(`${rays.length} rays, hits by kind ${JSON.stringify(hitKinds)}, grazing ${grazing}, largest distance error ${worst.toFixed(5)} px`);
  assert.deepEqual(differ.slice(0, 5), [], `${differ.length} rays differ`);
  assert.ok(Object.values(hitKinds).reduce((a, b) => a + b, 0) > 1000);
});

/** Box2D's overlap counts a shape within 0.1 of its linear slop (0.05 px); a shape that near the edge may go either way. */
const GRAZE = 0.1;
const QUERY_OUT = new Int32Array(512);

/**
 * One query asked of the Grid and of Box2D: what they list alike, what differs. An entity listed by one side only is
 * grazing when the query grown by GRAZE lists it on Box2D's side and the query shrunk by GRAZE does not: it is within
 * Box2D's own tolerance of the query's edge.
 */
function compareOverlap(world, what, grid, box2d, grown, shrunk, tally) {
  const count = grid();
  assert.ok(count <= QUERY_OUT.length, 'the test\'s out array holds every answer');
  const mine = new Set(QUERY_OUT.subarray(0, count));
  assert.equal(mine.size, count, 'each entity listed once');
  const theirs = new Set(box2d());
  tally.listed += theirs.size;
  let wide = null;
  let narrow = null;
  for (const e of new Set([...mine, ...theirs])) {
    if (mine.has(e) === theirs.has(e)) continue;
    wide ??= new Set(grown());
    narrow ??= new Set(shrunk());
    if (wide.has(e) && !narrow.has(e)) tally.grazing++;
    else tally.differ.push(`entity ${e} (${world.specs[e].kind}) listed by ${mine.has(e) ? 'the Grid' : 'Box2D'} only: ${what}`);
  }
  tally.queries++;
}

test('Grid.overlapCircle lists the entities Box2D overlapCircle lists, every shape kind turned and offset', (t) => {
  const world = buildTwinWorlds(latticeWorld(0x6e1d));
  const rng = mulberry32(0x6e1e);
  const tally = { queries: 0, listed: 0, grazing: 0, differ: [] };
  for (let q = 0; q < 3000; q++) {
    const cx = f(rng() * (WORLD_W + 200) - 100);
    const cy = f(rng() * (WORLD_H + 200) - 100);
    const radius = f(q % 3 === 0 ? 1 + rng() * 20 : 20 + rng() * 240);
    compareOverlap(world, `circle ${cx}, ${cy}, ${radius}`,
      () => Grid.overlapCircle(cx, cy, radius, QUERY_OUT),
      () => world.box2d.overlapCircle(cx, cy, radius),
      () => world.box2d.overlapCircle(cx, cy, radius + GRAZE),
      () => world.box2d.overlapCircle(cx, cy, radius > GRAZE ? radius - GRAZE : radius / 2),
      tally,
    );
  }
  t.diagnostic(`${tally.queries} circles, Box2D listed ${tally.listed}, ${tally.grazing} grazing, ${tally.differ.length} differ`);
  assert.deepEqual(tally.differ.slice(0, 5), []);
  assert.ok(tally.grazing < 10);
  assert.ok(tally.listed > 3000);
});

test('Grid.queryAABB lists the entities Box2D overlap_box lists (shapes in the box), all of them in Box2D queryAABB\'s list', (t) => {
  // Box2D has two box queries: queryAABB lists the bodies whose bounding box (with Box2D's margin) touches the box,
  // overlap_box the ones whose shape does. The Grid's is the second, by shape.
  const world = buildTwinWorlds(latticeWorld(0xaabb));
  const rng = mulberry32(0xaabc);
  const tally = { queries: 0, listed: 0, grazing: 0, differ: [] };
  let bounds = 0;
  for (let q = 0; q < 3000; q++) {
    const x0 = f(rng() * (WORLD_W + 200) - 100);
    const y0 = f(rng() * (WORLD_H + 200) - 100);
    const x1 = f(x0 + 1 + rng() * (q % 3 === 0 ? 20 : 300));
    const y1 = f(y0 + 1 + rng() * (q % 3 === 0 ? 20 : 300));
    const hx = (x1 - x0) / 2;
    const hy = (y1 - y0) / 2;
    const cx = x0 + hx;
    const cy = y0 + hy;
    const box = (grow) => world.box2d.overlapBox(cx, cy, hx + grow, hy + grow, 0);
    // Either corner first: the Grid sorts them.
    const flip = q % 2 === 1;
    compareOverlap(world, `box ${x0}, ${y0}, ${x1}, ${y1}`,
      () => (flip ? Grid.queryAABB(x1, y1, x0, y0, QUERY_OUT) : Grid.queryAABB(x0, y0, x1, y1, QUERY_OUT)),
      () => box(0),
      () => box(GRAZE),
      () => box(-Math.min(GRAZE, hx / 2, hy / 2)),
      tally,
    );
    const fat = new Set(world.box2d.overlapAabb(x0, y0, x1, y1));
    const count = Grid.queryAABB(x0, y0, x1, y1, QUERY_OUT);
    for (let k = 0; k < count; k++) assert.ok(fat.has(QUERY_OUT[k]), 'Box2D queryAABB lists every entity the Grid lists');
    bounds += fat.size;
  }
  t.diagnostic(
    `${tally.queries} boxes: Box2D overlap_box listed ${tally.listed} (queryAABB ${bounds}), ${tally.grazing} grazing, ` +
    `${tally.differ.length} differ`,
  );
  assert.deepEqual(tally.differ.slice(0, 5), []);
  assert.ok(tally.grazing < 10);
  assert.ok(tally.listed > 1500);
});

test('the Grid\'s queries and a polygon\'s skin: Box2D\'s rounded border counts in full', (t) => {
  const rng = mulberry32(0x5c1);
  const specs = [];
  for (let k = 0; k < 60; k++) {
    const x = f(100 + (k % 10) * 140 + rng() * 30);
    const y = f(120 + Math.floor(k / 10) * 140 + rng() * 30);
    const skin = [0.3, 2, 6, 15][k % 4];
    const angle = rng() * 2 * Math.PI;
    if (k % 2) specs.push({ kind: 'polygon', x, y, points: convexPoints(5, 30, 0.4), skin, angle, ox: 6, oy: -4 });
    else {
      const polys = [[-35, -35, 35, -35, 35, -19, -35, -19], [-35, -19, -19, -19, -19, 35, -35, 35]];
      specs.push({ kind: 'compound', x, y, polys, skin, angle });
    }
  }
  const world = buildTwinWorlds(specs);
  const tally = { queries: 0, listed: 0, grazing: 0, differ: [] };
  for (let q = 0; q < 4000; q++) {
    const cx = f(rng() * WORLD_W);
    const cy = f(rng() * WORLD_H);
    const radius = f(1 + rng() * 40);
    if (q % 2) {
      compareOverlap(world, `circle ${cx}, ${cy}, ${radius}`,
        () => Grid.overlapCircle(cx, cy, radius, QUERY_OUT),
        () => world.box2d.overlapCircle(cx, cy, radius),
        () => world.box2d.overlapCircle(cx, cy, radius + GRAZE),
        () => world.box2d.overlapCircle(cx, cy, radius > 2 * GRAZE ? radius - GRAZE : radius / 2),
        tally,
      );
    } else {
      const h = radius / 2;
      compareOverlap(world, `box ${cx - h}, ${cy - h}, ${cx + h}, ${cy + h}`,
        () => Grid.queryAABB(cx - h, cy - h, cx + h, cy + h, QUERY_OUT),
        () => world.box2d.overlapBox(cx, cy, h, h, 0),
        () => world.box2d.overlapBox(cx, cy, h + GRAZE, h + GRAZE, 0),
        () => world.box2d.overlapBox(cx, cy, h - Math.min(GRAZE, h / 2), h - Math.min(GRAZE, h / 2), 0),
        tally,
      );
    }
  }
  t.diagnostic(`${tally.queries} queries by skinned shapes, Box2D listed ${tally.listed}, ${tally.grazing} grazing, ${tally.differ.length} differ`);
  assert.deepEqual(tally.differ.slice(0, 5), []);
  assert.ok(tally.grazing < 10);
  assert.ok(tally.listed > 1000);
});

test('the Grid\'s queries and the layer mask: Box2D\'s query maskBits over the categories', (t) => {
  const world = buildTwinWorlds(latticeWorld(0x1a7));
  const rng = mulberry32(0x1a8);
  const tally = { queries: 0, listed: 0, grazing: 0, differ: [] };
  for (let q = 0; q < 1500; q++) {
    const mask = [0b1, 0b10, 0b101, 0b1110][q % 4];
    const cx = f(rng() * WORLD_W);
    const cy = f(rng() * WORLD_H);
    const radius = f(20 + rng() * 200);
    if (q % 2) {
      compareOverlap(world, `circle ${cx}, ${cy}, ${radius}, mask ${mask}`,
        () => Grid.overlapCircle(cx, cy, radius, QUERY_OUT, mask),
        () => world.box2d.overlapCircle(cx, cy, radius, 1, mask),
        () => world.box2d.overlapCircle(cx, cy, radius + GRAZE, 1, mask),
        () => world.box2d.overlapCircle(cx, cy, radius - GRAZE, 1, mask),
        tally,
      );
    } else {
      compareOverlap(world, `box around ${cx}, ${cy}, ${radius}, mask ${mask}`,
        () => Grid.queryAABB(cx - radius, cy - radius, cx + radius, cy + radius, QUERY_OUT, mask),
        () => world.box2d.overlapBox(cx, cy, radius, radius, 0, 1, mask),
        () => world.box2d.overlapBox(cx, cy, radius + GRAZE, radius + GRAZE, 0, 1, mask),
        () => world.box2d.overlapBox(cx, cy, radius - GRAZE, radius - GRAZE, 0, 1, mask),
        tally,
      );
    }
  }
  t.diagnostic(`${tally.queries} queries with a mask, Box2D listed ${tally.listed}, ${tally.grazing} grazing, ${tally.differ.length} differ`);
  assert.deepEqual(tally.differ.slice(0, 5), []);
  assert.ok(tally.listed > 1000);
});

test('the hit\'s surface normal: Ray.hitNormal on a castWithInfo hit is Box2D castRayClosest\'s, every shape kind and a skin', (t) => {
  // A ray that meets a corner (or a skin's rounded corner where it joins a side) has a normal on either side of it,
  // in float32 and float64 alike: those are told apart by the normal of the ray moved 0.01 px to each side.
  const skinned = latticeWorld(0x40a1).map((s, i) => (s.kind === 'polygon' || s.kind === 'compound' ? { ...s, skin: [0, 1, 4, 9][i % 4] } : s));
  const tally = { rays: 0, compared: 0, corner: 0, differ: [] };
  for (const [seed, specs] of [[0x40a2, latticeWorld(0x40a0)], [0x40a3, skinned]]) {
    const world = buildTwinWorlds(specs);
    for (const ray of freeRays(mulberry32(seed), world, 3000)) {
      tally.rays++;
      const want = world.box2d.closest(...ray);
      const got = Ray.castWithInfo(...ray);
      if (!want || !got.hit || want.entity !== got.entityIndex || Math.abs(got.distance - want.distance) > TOL) continue;
      Ray.hitNormal(got);
      tally.compared++;
      assert.ok(Math.abs(got.normalX * got.normalX + got.normalY * got.normalY - 1) < 1e-5, 'a unit normal (the turn is float32)');
      const off = (a) => Math.sqrt((a.nx - got.normalX) ** 2 + (a.ny - got.normalY) ** 2);
      if (off(want) < 1e-3) continue;
      const [x0, y0, x1, y1] = ray;
      const len = Math.sqrt((x1 - x0) ** 2 + (y1 - y0) ** 2);
      const sx = (-(y1 - y0) / len) * 0.01;
      const sy = ((x1 - x0) / len) * 0.01;
      const sides = [world.box2d.closest(x0 + sx, y0 + sy, x1 + sx, y1 + sy), world.box2d.closest(x0 - sx, y0 - sy, x1 - sx, y1 - sy)];
      if (sides.some((h) => h && Math.sqrt((h.nx - want.nx) ** 2 + (h.ny - want.ny) ** 2) > 1e-3)) tally.corner++;
      else tally.differ.push(`ray ${ray.join(', ')} on ${world.specs[want.entity].kind}: (${got.normalX}, ${got.normalY}), Box2D (${want.nx}, ${want.ny})`);
    }
  }
  t.diagnostic(`${tally.rays} rays, ${tally.compared} hits compared, ${tally.corner} on a corner, ${tally.differ.length} differ`);
  assert.deepEqual(tally.differ.slice(0, 5), []);
  assert.ok(tally.compared > 2000);
  assert.ok(tally.corner < tally.compared / 50);
});
