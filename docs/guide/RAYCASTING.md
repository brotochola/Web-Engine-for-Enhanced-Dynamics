# Raycasting

`Ray` is a static class in `src/core/ray.js`. It casts rays against the spatial grid using DDA (Digital Differential Analyzer) traversal. Object and array return values are borrowed by default -- pre-allocated and reused for zero GC pressure.

All methods accept an optional `mask` parameter (Uint32 bitmask, default `0xFFFFFFFF`). Only entities whose `collisionLayer` bit is set in the mask are considered. Each also takes a last, optional `category` (default `1`, layer 0): the query's own layers, as Box2D's query filter has them; an entity whose `Collider.collisionMask` leaves them all out is passed over, as Box2D passes over a body that does not collide with the query. Rays do not use `collisionGroupIndex` (that filter is for entity–entity physics pairs only). See **Collision Filtering** in `bible_of_weed_js.md`.

If you need to keep a result after another `Ray` call, pass an optional `out` object/array (`castWithInfo`, `castAll`, `linecast`, `linecastDir`, `linecastBetweenEntities`, `getLineOfSightInfo`). Otherwise, consume the returned object immediately. `cast`, `castDir` and `hasLineOfSight` return a number or a boolean, so they have no `out`.

`maxDist` defaults to `Infinity` (no limit). `cast` and `castAll` clip the ray at `maxDist`. `castWithInfo` does not clip: if the distance from start to end is greater than `maxDist` it returns a miss without casting.

What a ray meets is what Box2D's casts meet on the same bodies (`tests/node/gridQueryParity.test.js` checks it):

- **A shape that holds the ray's start** is passed over by `cast`, `castDir`, `castWithInfo`, the linecasts and `hasLineOfSight`, which answer what lies beyond it (as `Box2d.castRayClosest`); `castAll` lists it first, at distance `0` (as `Box2d.castRayAll`). A shooter standing in a bush sees past the bush; a ray from inside a wall sees what is behind the wall.
- **A ray's end counts**: a shape whose surface is exactly at the end is hit.
- **Bodies outside the world rectangle** are found, from inside the world or from outside it: the spatial grid lists such a body in its border cells, and a ray's walk goes along them.
- **A polygon's skin** (`Collider.radius` on a polygon or a compound body, Box2D's rounded border) is part of the shape: a ray meets the rounded outline where Box2D's ray does, Box2D's linear slop (0.005 m, 0.5 px at the default 100 px a metre) inside the skin.
- A ray ending on a shape's edge, or grazing a corner, may land on either side in float32; the parity test holds those few apart.

---

## API

### `Ray.cast(xFrom, yFrom, xTo, yTo, maxDist?, mask?, category?)`

Returns the **entity index** of the first hit, or `-1`.

```javascript
const hit = Ray.cast(player.x, player.y, mouseX, mouseY);
if (hit !== -1) damageEntity(hit);

// Only hit enemies (layer 4)
const hit = Ray.cast(x, y, tx, ty, Infinity, 1 << 4);
```

---

### `Ray.castDir(x, y, dirX, dirY, maxDist, mask?, category?)`

Same as `cast`, but you give a **unit** direction and a finite `maxDist > 0` (skips a square root). Returns the entity index or `-1`. `maxDist` is required: `Infinity`, `0` or a missing value returns `-1`. With `Ray.assertRotCSUnit = true` a non-unit direction logs a warning.

```javascript
const hit = Ray.castDir(x, y, Math.cos(angle), Math.sin(angle), 500);
```

---

### `Ray.castWithInfo(xFrom, yFrom, xTo, yTo, maxDist?, mask?, out?, excludeEntity?, category?)`

`excludeEntity` (default `-1`, none) is one entity index to ignore, usually the shooter. Returns `{ hit, entityIndex, distance, hitX, hitY, fixtureIndex }`. On a miss: `hit` is `false`, `entityIndex` and `fixtureIndex` are `-1`, `distance` is `Infinity`, `hitX`/`hitY` are the end point `xTo`/`yTo`. `fixtureIndex` is the closest `ColliderFixture` slot, or `-1` if the hit is the primary collider shape (or a miss). Without `out`, the object is reused on the next `Ray.castWithInfo()` call. Compound bodies: the DDA still keys the **entity**; the fixture walk picks the closest extra polygon when `Collider.fixtureCount > 0`.

```javascript
const r = Ray.castWithInfo(gun.x, gun.y, targetX, targetY);
if (r.hit) {
  spawnBulletHole(r.hitX, r.hitY);
  damageEntity(r.entityIndex);
  // A bounce: the ray's direction mirrored on the surface (Ray.hitNormal, below).
  Ray.hitNormal(r);
  const dx = targetX - gun.x;
  const dy = targetY - gun.y;
  const along = dx * r.normalX + dy * r.normalY;
  bounceTo(r.hitX + dx - 2 * along * r.normalX, r.hitY + dy - 2 * along * r.normalY);
}

// Result storage you reuse. Create it once (module scope or onSpawned), never inside
// tick(): a new object per call is the allocation `out` exists to avoid.
const out = { hit: false, entityIndex: -1, distance: Infinity, hitX: 0, hitY: 0, fixtureIndex: -1, normalX: 0, normalY: 0 };
Ray.castWithInfo(gun.x, gun.y, targetX, targetY, Infinity, 0xffffffff, out);
```

---

### `Ray.hitNormal(hit)`

The unit normal of the surface at a `castWithInfo` hit, pointing out of the shape, as Box2D's `castRayClosest` gives it: a circle's radius, a box's or a polygon's side, a skin's rounded corner, a chain edge's outer side. Written into `hit.normalX`, `hit.normalY` (`0, 0` on a miss); returns `hit`. `castWithInfo` does not work it out (it would cost every cast about a fifth more): ask for it when the game uses it, in the same tick as the cast, before the entity moves.

---

### `Ray.castAll(xFrom, yFrom, xTo, yTo, maxDist?, maxHits?, mask?, out?, category?)`

Returns the entities hit along the path, sorted by distance, at most `maxHits` of them (default `10`; the nearest are kept). Each element is `{ entityIndex, distance, hitX, hitY }` (no `fixtureIndex`). Without `out`, the returned array and hit objects are reused on the next `Ray.castAll()` call. With `out`, the hits are written into that array.

```javascript
const hits = Ray.castAll(gun.x, gun.y, targetX, targetY, Infinity, 5);
for (const h of hits) {
  damageEntity(h.entityIndex, dmg * (1 - h.distance / maxRange));
  spawnBulletHole(h.hitX, h.hitY);
}

// Create this array once (module scope or onSpawned), never inside tick():
const outHits = [];
Ray.castAll(gun.x, gun.y, targetX, targetY, Infinity, 5, 0xffffffff, outHits);
```

---

### `Ray.linecast(x1, y1, x2, y2, excludeEntities?, mask?, out?, category?)`

Checks if the path between two points is blocked. Returns `{ blocked, entityIndex, distance }`. Without `out`, the object is reused on the next linecast call.

`excludeEntities` can be a `Set<number>` or `Array<number>` of entity indices to skip, or `null`. When clear, the result is `{ blocked: false, entityIndex: -1, distance: Infinity }`.

```javascript
const los = Ray.linecast(enemy.x, enemy.y, player.x, player.y);
if (!los.blocked) enemy.shoot(player);
```

---

### `Ray.linecastDir(x1, y1, dirX, dirY, rayLength, excludeEntities?, mask?, out?, category?)`

`linecast` with a **unit** direction and a length (skips a square root). `rayLength <= 0` returns not blocked. Here `excludeEntities` may also be a single entity index (number).

```javascript
const los = Ray.linecastDir(x, y, dirX, dirY, 300, myIndex);
```

---

### `Ray.linecastBetweenEntities(entityIndexA, entityIndexB, mask?, out?, category?)`

Like `linecast` but takes two entity indices. Both entities are automatically excluded from the check. Returns `{ blocked, entityIndex, distance }`.

```javascript
const los = Ray.linecastBetweenEntities(predatorIdx, preyIdx);
if (!los.blocked) predator.chase(preyIdx);
```

---

### `Ray.hasLineOfSight(entityIndexA, entityIndexB, mask?, category?)`

Returns `true` if the path is clear (nothing blocking), `false` if blocked.

```javascript
if (Ray.hasLineOfSight(enemy, player)) {
  enemy.shoot(player);
}

// Ignore bullets (layer 2) when checking line of sight
if (Ray.hasLineOfSight(enemy, player, ~(1 << 2))) { ... }
```

---

### `Ray.getLineOfSightInfo(entityIndexA, entityIndexB, mask?, out?, category?)`

Same as `linecastBetweenEntities` -- returns `{ blocked, entityIndex, distance }`. Use when you need to know **what** blocked the line of sight.

---

### Other statics

- `Ray.SHAPE_BOX`, `Ray.SHAPE_CIRCLE`, `Ray.SHAPE_POLYGON`, `Ray.SHAPE_CHAIN`: the `ShapeType` values.
- `Ray.assertRotCSUnit` (default `false`): warn when `castDir` / `linecastDir` get a non-unit direction.
- `Ray.collectDetailedStats`, `Ray.beginFrame()`, `Ray.consumeStats()`: engine timing. `consumeStats()` returns a borrowed `{ ms, count }`.

---

## Area queries on the grid (`Grid.queryAABB`, `Grid.overlapCircle`)

`Ray`'s siblings for areas: they read the spatial grid on the calling thread, as `Ray` does, and wait for no worker. They
take `Box2d.queryAABB`'s and `Box2d.overlapCircle`'s form (an `Int32Array` the caller keeps, a count back), so a query
moves between Box2D and the grid by one word.

| Call | Returns |
| --- | --- |
| `Grid.queryAABB(x0, y0, x1, y1, out, mask?, category?)` | How many entities touch the box (its corners in either order) |
| `Grid.overlapCircle(x, y, radius, out, mask?, category?)` | How many entities touch the circle |

```javascript
import { GameObject, Grid, layerMask } from '@weed.js/engine';

const ENEMIES = layerMask([2]);

export class Mine extends GameObject {
  onSpawned() {
    this.near = new Int32Array(32);
  }

  tick() {
    const count = Grid.overlapCircle(this.x, this.y, 40, this.near, ENEMIES);
    if (count > 0) this.despawn();
  }
}
```

- Each entity is listed once. The count may exceed `out.length`; the first `out.length` are written. Nothing is allocated.
- A collider is tested by its **shape**, as Box2D's overlap tests it (`tests/node/gridQueryParity.test.js` checks the two
  give the same list): a circle, a turned box, a polygon with its skin (`Collider.radius`), each piece of a compound body,
  a chain's segments. Touching counts; a shape within 0.05 px of the edge (Box2D's tolerance) may go either way. An entity
  without an active collider (a sprite, a boid) is tested by its position.
- `queryAABB` lists the shapes in the box, as Box2D's `overlap_box` does. `Box2d.queryAABB` lists the bodies whose
  bounding box (with Box2D's margin) touches it: those and a few more.
- `mask` is `Ray`'s layer mask (bit `collisionLayer`, default every layer). A mask of `0` sees nothing, as in Box2D's own
  filter and `Box2d`'s queries (`maskBits: 0`).
- `category` is the query's own layers (default `1`, layer 0): a collider whose `collisionMask` leaves them all out is
  passed over, as Box2D's filter does (`gridQueryParity.test.js` checks it on both sides); an entity without an active
  collider is not. The grid lags physics by one or two frames.

---

## Box2D ray and overlap queries (`Box2d`)

These ask the physics worker (Box2D fixtures), not the spatial grid. The sync forms block with `Atomics.wait` and run on logic workers; the `Async` forms return a Promise and run on the main thread (the Scene) and on logic workers. Physics steps while logic runs, so a sync call that lands mid-step waits for the step to end: up to about one physics step a frame (a LiquidFun stress scene's logic waited 5.34 ms a frame for its queries, against 1.28 ms in v0.20.0). With many casts a frame, or a heavy physics step, use `castRayClosestBatch` (one wait for up to 4096 rays), an `Async` form (no wait; the hit comes in a later tick), a `NextFrame` form (no wait and nothing allocated: the hit comes to the entity's `onPhysicsQuery` the next frame, [Physics](./PHYSICS.md#queries-answered-next-frame-onphysicsquery)) or `Ray` above, which waits for no worker. [Physics](./PHYSICS.md#gameplay-queryaabb) has the rules, among them one form per query on a worker. `dx, dy` is a **displacement** from the origin, not an end point. `filter` is `{ categoryBits?, maskBits? }` (default `1` and `0xFFFFFFFF`; a `0` in either sees nothing, as Box2D reads it); it is **not** the `Ray` layer `mask`.

| Call | Returns |
| --- | --- |
| `Box2d.castRayClosest(ox, oy, dx, dy, out?, filter?)` | `out` (or a new object): `{ hit, entityIndex, fraction, hitX, hitY }`. On a miss `hit` is `false`, `entityIndex` is `-1`. `fraction` is the hit point along the displacement |
| `Box2d.castRayClosestAsync(...)` | Promise of the same |
| `Box2d.castRayClosestBatch(count, rays, entities, filter?)` | Casts `count` rays (at most 4096); `rays` is interleaved `ox, oy, dx, dy`; `entities[i]` gets the hit id or `-1`; returns how many were cast |
| `Box2d.castRayAll(ox, oy, dx, dy, out?, filter?)` | `out` (an array, or a new one) filled with `{ entityIndex, fraction, hitX, hitY }`, one per shape crossed; objects already in `out` are reused |
| `Box2d.castRayAllAsync(...)` | Promise of the same |
| `Box2d.castRayClosestNextFrame(entity, id, ox, oy, dx, dy, filter?)` | No wait: 0 or 1 hit to the entity's `onPhysicsQuery(id, count, hits)` next frame (`hits.index`, `fraction`, `x`, `y`) |
| `Box2d.castRayAllNextFrame(entity, id, ox, oy, dx, dy, filter?)` | The same, one hit per shape crossed |
| `Box2d.queryAABB(x0, y0, x1, y1, out, filter?)` | Number of entities found; `out` must be an `Int32Array` |
| `Box2d.overlapCircle(cx, cy, radius, out, filter?)` | Number of entities found; `out` must be an `Int32Array` |

A `castRayAll` `out` that is not an array throws. See [Physics](./PHYSICS.md) for the single-flight rules and limits.

```javascript
const out = { hit: false, entityIndex: -1, fraction: 0, hitX: 0, hitY: 0 };
const r = Box2d.castRayClosest(x, y, 200, 0, out);
if (r.hit) damageEntity(r.entityIndex);
```

The same cast without the wait, on a worker that does not also call `castRayClosest` or `castRayClosestBatch`:

```javascript
const out = { hit: false, entityIndex: -1, fraction: 0, hitX: 0, hitY: 0 };
Box2d.castRayClosestAsync(x, y, 200, 0, out).then((r) => {
  if (r.hit) damageEntity(r.entityIndex);
});
```

---

## Collision Layer Filtering

All methods default to `mask = 0xFFFFFFFF` (hit everything). Pass a bitmask to restrict which layers the ray can hit:

```javascript
import { layerMask } from '@weed.js/engine';

// Only hit terrain (0) and enemies (4)
Ray.cast(x, y, tx, ty, Infinity, layerMask([0, 4]));

// Hit everything except bullets (2) and pickups (5)
Ray.hasLineOfSight(a, b, ~layerMask([2, 5]));

// Bitwise shorthand (no import needed)
Ray.cast(x, y, tx, ty, Infinity, (1 << 0) | (1 << 4));
```

The ray checks `(1 << (entity.collisionLayer & 31)) & mask` per entity -- one bitwise AND, no allocations.

---

## Internals

- **DDA grid traversal**: rays step through spatial grid cells, only testing entities in cells the ray actually crosses. The cells are held to the grid: outside the world rectangle the walk goes along the border cells, where the spatial workers list the bodies outside it.
- **Every shape test meets a shape that holds the ray's start at 0** (Box2D's initial overlap, and the bullets' rule): the closest casts take only hits past 0, `castAll` keeps them. A compound body's piece that holds the start is passed over for a farther piece of the same body.
- **Cell-exit early-out**: once the closest hit distance is not past the current cell's DDA exit boundary (`min(tMaxX, tMaxY)`), traversal stops. Valid because spatial workers insert each entity into **every** cell its AABB overlaps — a closer hit cannot appear in a later cell. Used in `_traverseGrid` and the inlined `cast` loop.
- **Two internal functions**: `_checkCellEntities` (finds closest hit per cell) and `_collectCellHitsTopN` (keeps the closest `maxHits` hits for `castAll`).
- **The casts run in WebAssembly** in the logic workers and the custom workers (`wasm/rayCast.c`, connected by `src/core/rayClient.js`): the same walk, filters and shape tests, and before them a test that discards the circles and boxes that are clearly off the ray four at a time. `hasLineOfSight` stops at the first blocker, so it answers as `!linecastBetweenEntities(a, b, mask).blocked` does, sooner. JavaScript still walks the grid for `castAll`, for a `linecast` that leaves out a list of entities, on the page, and in a scene without a spatial grid; the answers are the same.
- `_traverseGrid`: shared DDA loop used by `castWithInfo` and the linecasts. It writes the hit into typed arrays its callers read at once.
- **No double crosses a call** inside a cast: the caller writes the ray (origin, direction, length, end, bounds) into one module `Float64Array`, and the traversal, cell and shape functions read it there and pass only integers. TurboFan does not inline them all, and a double passed to a function it did not inline, or returned from one, became a heap number per ray, cell and candidate (E-85). Circles and boxes are tested by Ray's own copies of `rayCircleIntersect` and `rayBoxIntersect` for the same reason; `tests/node/rayShapeParity.test.js` holds them equal.
- `cast` and `castAll` have their own inlined DDA loops for performance.
- The result objects (`_tempHitInfo`, `_tempLinecastResult`, `_tempHitsArray`) are static and reused across calls unless you pass an explicit `out`.

---

## Performance Notes

- Zero allocations in hot path (results are pre-allocated static objects by default, or caller-owned `out` objects/arrays).
- Layer mask filter is one bitwise AND per entity -- evaluated before any shape intersection math.
- `linecastBetweenEntities` uses scalar excludeA/B (no Set).
- `castAll` reuses a pool of hit objects; only allocates new ones if the pool grows (one-time cost).
- Correctness + throughput regression: `node tests/bench/rayMicrobench.mjs` (20k brute-force comparisons + timed workloads).
- WeedJS vs Box2D kernel A/B (idle Node): `pnpm bench:micro:ray-vs-box2d`. Soft hit/miss agreement only — filters/math differ.
- Busy-physics hyp (logic DDA vs physics-thread SAB cast): `pnpm bench:feature:ray-vs-box2d:weedjs:busy` vs `…:box2d:busy`. Read WeedJS `RAYCAST_MS` or Box2D `BOX2D_RAYCAST_MS` + physics `STEP_MS`/`BOX2D_MS`. WeedJS ray is **logic-thread DDA**, not a dedicated ray worker. `serviceRayCast` inside physics is still `STEP_MS`.
- Public sync API for Box2D closest ray: `Box2d.castRayClosest(ox, oy, dx, dy, out?, filter?)` (SAB, single-flight; same pattern as QueryAABB). Main thread: `Box2d.castRayClosestAsync`. All hits: `Box2d.castRayAll` / `castRayAllAsync` (borrowed `{ entityIndex, fraction, hitX, hitY }[]`).
- Optimization hypotheses + headless L1/L2/L3 campaign: `[RAY_HYPOTHESES.md](../internal/reports/RAY_HYPOTHESES.md)`.
- Production Ray path includes tournament champion **H6+H1** (stamp dedup + `castAll` top-N early-out).
