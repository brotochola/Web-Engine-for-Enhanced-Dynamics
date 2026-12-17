// Ray.js - Raycasting system using spatial grid
// Uses DDA (Digital Differential Analyzer) to traverse only cells the ray passes through
// Uses Grid class for spatial data and utils for geometric intersections

import { Transform } from '../components/transform.js';
import { Collider } from '../components/collider.js';
import { ColliderFixture } from './colliderFixture.js';
import { Grid } from './grid.js';
import { rayPolygonIntersect } from '../util/utils.js';
import { MAX_POLYGON_VERTICES, ShapeType } from '../util/configDefaults.js';
import { ChainPoints } from './chainPoints.js';
import { NORMAL, surfaceNormal } from './rayNormal.js';
import { onSceneReset, onSceneResetStatics } from '../util/sceneReset.js';

// The ray being traced, and the hits, live in typed arrays (E-85). _traverseGrid,
// _checkCellEntities and _shapeRayDistance are too big for TurboFan to inline, and a double passed
// to a call that is not inlined, returned from one, or stored in a shared object field became a
// heap number: per ray, per cell visited and per candidate, 272 MB/s in bulletStressScene. Their
// callers write the ray into RAY and pass only integers (entity, cell, mask) and objects.
// The public methods do the same at the game's boundary (E-90): each writes its doubles into RAY and
// calls a body that takes integers and objects, and is small enough to inline into the game code
// that calls it. Not inlined, every double argument of a call from game code was a heap number.
const RAY = new Float64Array(9);
const RAY_X = 0; // RAY_X to RAY_MAX are the kernel's order too (wasm/rayCast.c)
const RAY_Y = 1;
const RAY_DIR_X = 2; // unit direction
const RAY_DIR_Y = 3;
const RAY_LEN = 4;
const RAY_TO_X = 5; // where the traversal stops
const RAY_TO_Y = 6;
// _traverseGrid: farthest hit kept (Infinity: the ray's length bounds the shape tests, which meet a hit at its end, as Box2D's
// cast does: N-683); _checkCellEntities: the closest hit so far
const RAY_MAX = 7;
const RAY_SHAPE_MAX = 8; // the bound of one shape test
// Infinity for the branches that almost never run (an axis-aligned ray). The global `Infinity` in a
// branch that never ran is a load without feedback, and TurboFan then boxed the double the other
// branch computed into the same variable: four heap numbers per traversal (tMaxX, tDeltaX, ...).
const INF = Infinity;
// [entity, fixture] and the distance, per cell and per traversal; one shape's distance.
const CELL_HIT = new Int32Array(2);
const CELL_HIT_DIST = new Float64Array(1);
const TRAVERSE_HIT = new Int32Array(2);
const TRAVERSE_DIST = new Float64Array(1);
const SHAPE_DIST = new Float64Array(1);
const CIRCLE_CENTER = new Float64Array(2);
// A skinned polygon's test (_roundedPolygonRayDistance): the ray in the polygon's frame (origin x, y, direction x, y), the
// skin, the ray's length, written once an entity; the distance comes back in ROUND_HIT, a corner's in ROUND_ARC. No call
// on its way takes a double: the test is too big to inline, and a call TurboFan does not inline boxes each double.
const ROUND = new Float64Array(8);
const ROUND_HIT = 6;
const ROUND_ARC = 7;

/** hasLineOfSight's linecast writes here, not in the borrowed result a game may be reading. */
const SIGHT_RESULT = { blocked: false, entityIndex: -1, distance: Infinity };

/** castAll: the farthest of the hits it keeps, or -1 before the first. */
const TOP_FAR = new Float64Array(1);

/**
 * N-689: the query's own layers (Box2D's categoryBits, default 1: layer 0), written by each public method: a hit counts only
 * when the target's Collider.collisionMask takes one of them, as Box2D's queries test it (b2ShouldQueryCollide). Tested on
 * a hit, not on each candidate: the walks and the kernel load the target's mask only for a shape the ray meets.
 */
const QUERY_CATEGORY = new Int32Array(1);

/**
 * Ray - Static class for raycasting against entities in the spatial grid
 *
 * All methods accept an optional `mask` parameter (Uint32 bitmask, default 0xFFFFFFFF).
 * Only entities whose collisionLayer bit is set in the mask are considered. Each also takes, last, an optional `category`:
 * the query's own layers (Box2D's categoryBits, default 1, layer 0). A collider is hit only when its collisionMask takes one
 * of them, as Box2D's queries test both ways (N-689); 0 sees nothing, as a mask of 0 does.
 * Object/array-returning methods use borrowed static results by default; pass
 * the optional `out` argument when you need to keep a result across later Ray calls.
 *
 * Methods:
 *   - cast(x1, y1, x2, y2, maxDist, mask)              → entityIndex or -1
 *   - castDir(x, y, dirX, dirY, maxDist, mask)         → entityIndex or -1 (unit dir; skip sqrt)
 *   - castWithInfo(x1, y1, x2, y2, maxDist, mask, out, exclude)  → { hit, entityIndex, distance, hitX, hitY }
 *   - castAll(x1, y1, x2, y2, maxDist, maxHits, mask, out) → Array<{ entityIndex, distance, hitX, hitY }>
 *   - linecast(x1, y1, x2, y2, exclude, mask, out)      → { blocked, entityIndex, distance }
 *   - linecastDir(x1, y1, dirX, dirY, len, exclude, mask, out) → same; skip sqrt when dir is unit
 *   - linecastBetweenEntities(a, b, mask, out)           → { blocked, entityIndex, distance }
 *   - hasLineOfSight(a, b, mask)                         → boolean (true if clear)
 *   - getLineOfSightInfo(a, b, mask, out)                → { blocked, entityIndex, distance }
 *
 * @example Basic raycast
 *   const hit = Ray.cast(player.x, player.y, mouseX, mouseY);
 *   if (hit !== -1) damageEntity(hit);
 *
 * @example Raycast filtered by collision layer (only hit layers 2 and 4)
 *   const hit = Ray.cast(x, y, tx, ty, Infinity, (1 << 2) | (1 << 4));
 *
 * @example Line of sight ignoring bullets (layer 2)
 *   if (Ray.hasLineOfSight(enemy, player, ~(1 << 2))) {
 *     enemy.shoot(player);
 *   }
 *
 * @example Penetrating shot
 *   const hits = Ray.castAll(gun.x, gun.y, targetX, targetY);
 *   hits.forEach(h => spawnBulletHole(h.hitX, h.hitY));
 */

export class Ray {
  // Shape type constants (must match Collider.js / ShapeType enum)
  static SHAPE_BOX = ShapeType.Box;
  static SHAPE_CIRCLE = ShapeType.Circle;
  static SHAPE_POLYGON = ShapeType.Polygon;
  static SHAPE_CHAIN = ShapeType.Chain;

  // GC Optimization: Reusable objects to avoid GC pressure
  // The traced ray and the per-cell, per-traversal and per-shape results are the typed arrays at the
  // top of this file (E-85).
  static _tempHitInfo = {
    hit: false,
    entityIndex: -1,
    distance: Infinity,
    hitX: 0,
    hitY: 0,
    fixtureIndex: -1,
    normalX: 0,
    normalY: 0,
  };
  static _lastFixtureIndex = -1;
  static _tempLinecastResult = {
    blocked: false,
    entityIndex: -1,
    distance: Infinity,
  };
  // The kernels (wasm/rayCast.c), null where they are not connected (rayClient.js): whether two entities see each other,
  // and the closest hit on a ray. The byte of their column table, and the doubles this thread passes a ray in.
  static _sightKernel = null;
  static _castKernel = null;
  static _kernelTable = 0;
  static _kernelLane = new Float64Array(8);
  /**
   * Box2D's linear slop, px (0.005 m: physics.lengthUnitsPerMeter / 200; each worker sets it): its ray meets a polygon's
   * skin (Collider.radius) this far inside, never less far out than this from the polygon (b2ShapeCast's target).
   */
  static _skinSlop = 0.5;
  static _tempHitsArray = []; // Reusable array for castAll
  /** castAll's result objects, kept across calls (the borrowed array is cut to each call's count). */
  static _tempHitSlots = [];
  // H1: castAll keeps its closest hits (at most maxHits) in typed arrays, entity and distance: as
  // fields of hit objects the distances were heap numbers (E-85). Grown when maxHits is larger.
  static _topEntity = new Int32Array(16);
  static _topDist = new Float64Array(16);
  static _tempAllHitsCount = 0;
  // Per-cast generation stamp (skip entities already shape-tested this ray)
  static _rayGen = 1;
  static _rayGenStamp = new Uint32Array(0);

  static _beginRayGen() {
    let gen = (Ray._rayGen + 1) >>> 0;
    if (gen === 0) {
      Ray._rayGenStamp.fill(0);
      gen = 1;
    }
    Ray._rayGen = gen;
    const need = Transform.active ? Transform.active.length : 0;
    if (Ray._rayGenStamp.length < need) {
      Ray._rayGenStamp = new Uint32Array(Math.max(need, 256));
    }
    return gen;
  }

  // Per-worker SAB stats (outermost public call only — nested Ray.* not double-counted)
  /** Set from worker init via config.debug.collectDetailedStats */
  static collectDetailedStats = false;
  /** Warn when linecastDir gets a non-unit dir (config.debug.assertRotCSUnit) */
  static assertRotCSUnit = false;
  static _statsMs = 0;
  static _statsCount = 0;
  static _statsDepth = 0;
  static _statsT0 = 0;
  static _statsOut = { ms: 0, count: 0 };

  static beginFrame() {
    this._statsMs = 0;
    this._statsCount = 0;
    this._statsDepth = 0;
  }

  /** @returns {{ ms: number, count: number }} borrowed — consume before next consumeStats */
  static consumeStats() {
    const out = this._statsOut;
    out.ms = this._statsMs;
    out.count = this._statsCount;
    this._statsMs = 0;
    this._statsCount = 0;
    this._statsDepth = 0;
    return out;
  }

  static _enterStats() {
    if (!this.collectDetailedStats) return;
    if (this._statsDepth++ === 0) this._statsT0 = performance.now();
  }

  static _leaveStats() {
    if (!this.collectDetailedStats) return;
    if (--this._statsDepth === 0) {
      this._statsMs += performance.now() - this._statsT0;
      this._statsCount++;
    }
  }

  /**
   * Cast a ray from (xFrom, yFrom) to (xTo, yTo)
   * Returns the index of the first entity hit, or -1 if no collision
   *
   * @param {number} xFrom - Ray start X
   * @param {number} yFrom - Ray start Y
   * @param {number} xTo - Ray end X
   * @param {number} yTo - Ray end Y
   * @param {number} maxDist - How far it looks: the ray stops there (optional)
   * @param {number} mask - Collision layer bitmask (default 0xFFFFFFFF = hit all layers)
   * @returns {number} Entity index or -1
   */
  static cast(xFrom, yFrom, xTo, yTo, maxDist = INF, mask = 0xFFFFFFFF, category = 1) {
    QUERY_CATEGORY[0] = category | 0;
    const ray = RAY;
    ray[RAY_X] = xFrom;
    ray[RAY_Y] = yFrom;
    ray[RAY_TO_X] = xTo;
    ray[RAY_TO_Y] = yTo;
    ray[RAY_MAX] = maxDist;
    return Ray.collectDetailedStats ? Ray._castTimed(mask | 0) : Ray._castImpl(mask | 0);
  }

  static _castTimed(mask) {
    Ray._enterStats();
    try {
      return Ray._castImpl(mask);
    } finally {
      Ray._leaveStats();
    }
  }

  /**
   * Cast with pre-normalized unit dir + length (skip sqrt).
   * @param {number} maxDist must be finite and > 0
   */
  static castDir(x, y, dirX, dirY, maxDist, mask = 0xFFFFFFFF, category = 1) {
    QUERY_CATEGORY[0] = category | 0;
    const ray = RAY;
    ray[RAY_X] = x;
    ray[RAY_Y] = y;
    ray[RAY_DIR_X] = dirX;
    ray[RAY_DIR_Y] = dirY;
    ray[RAY_LEN] = maxDist;
    return Ray.collectDetailedStats ? Ray._castDirTimed(mask | 0) : Ray._castDirImpl(mask | 0);
  }

  static _castDirTimed(mask) {
    Ray._enterStats();
    try {
      return Ray._castDirImpl(mask);
    } finally {
      Ray._leaveStats();
    }
  }

  /** castDir's ray in RAY: origin, unit direction, and the length in RAY_LEN. */
  static _castDirImpl(mask) {
    const ray = RAY;
    const maxDist = ray[RAY_LEN];
    if (!(maxDist > 0) || maxDist === INF) return -1;
    const x = ray[RAY_X];
    const y = ray[RAY_Y];
    const dirX = ray[RAY_DIR_X];
    const dirY = ray[RAY_DIR_Y];
    if (Ray.assertRotCSUnit) {
      const n = dirX * dirX + dirY * dirY;
      if (!(n > 0.998 && n < 1.002) || !Number.isFinite(dirX) || !Number.isFinite(dirY)) {
        console.warn('Ray.castDir: non-unit dir', dirX, dirY, 'normSq=', n);
      }
    }
    ray[RAY_TO_X] = x + dirX * maxDist;
    ray[RAY_TO_Y] = y + dirY * maxDist;
    return Ray._castUnitDir(mask);
  }

  /** cast's segment in RAY: X, Y, TO_X, TO_Y, and maxDist in RAY_MAX. */
  static _castImpl(mask) {
    const ray = RAY;
    const xFrom = ray[RAY_X];
    const yFrom = ray[RAY_Y];
    const xTo = ray[RAY_TO_X];
    const yTo = ray[RAY_TO_Y];
    const maxDist = ray[RAY_MAX];
    // Calculate ray direction and length
    const dx = xTo - xFrom;
    const dy = yTo - yFrom;
    const distSq = dx * dx + dy * dy;
    if (distSq === 0) return -1;

    const rayLength = Math.sqrt(distSq);

    // Normalize direction
    const dirX = dx / rayLength;
    const dirY = dy / rayLength;
    // A ray longer than maxDist stops there.
    const capped = maxDist < rayLength ? maxDist : rayLength;
    ray[RAY_DIR_X] = dirX;
    ray[RAY_DIR_Y] = dirY;
    ray[RAY_LEN] = capped;
    ray[RAY_TO_X] = capped < rayLength ? xFrom + dirX * capped : xTo;
    ray[RAY_TO_Y] = capped < rayLength ? yFrom + dirY * capped : yTo;
    return Ray._castUnitDir(mask);
  }

  /**
   * The first entity on the ray in RAY (origin, unit direction, length, end), or -1: _closestHit with no exclusions,
   * no farther hit kept than the ray's length, which each shape test holds to, inclusive (CR-25: the DDA walk written once).
   */
  static _castUnitDir(mask) {
    RAY[RAY_MAX] = INF;
    Ray._closestHit(null, mask, -1, -1);
    return TRAVERSE_HIT[0];
  }

  /**
   * Cast a ray and return detailed hit information
   * Like cast() but returns hit point coordinates and distance
   *
   * @param {number} xFrom - Ray start X
   * @param {number} yFrom - Ray start Y
   * @param {number} xTo - Ray end X
   * @param {number} yTo - Ray end Y
   * @param {number} maxDist - The longest ray it casts (optional): a longer one is a miss, not cut as cast's is
   * @param {number} mask - Collision layer bitmask (default 0xFFFFFFFF = hit all layers)
   * @param {Object} [out] - Optional stable output object. Defaults to a borrowed static object.
   * @param {number} [excludeEntity=-1] - Entity index to ignore (shooter).
   * @returns {Object} { hit, entityIndex, distance, hitX, hitY, fixtureIndex }
   *   fixtureIndex is the closest ColliderFixture, or -1 if the hit is the primary shape. The surface's normal at the hit:
   *   Ray.hitNormal(result).
   *   Borrowed by default: consume immediately or pass `out` if you need to store it.
   *
   * @example
   *   const result = Ray.castWithInfo(player.x, player.y, targetX, targetY);
   *   if (result.hit) {
   *     spawnBulletHole(result.hitX, result.hitY);
   *     damageEntity(result.entityIndex);
   *   }
   */
  static castWithInfo(xFrom, yFrom, xTo, yTo, maxDist = INF, mask = 0xFFFFFFFF, out = null, excludeEntity = -1, category = 1) {
    QUERY_CATEGORY[0] = category | 0;
    const ray = RAY;
    ray[RAY_X] = xFrom;
    ray[RAY_Y] = yFrom;
    ray[RAY_TO_X] = xTo;
    ray[RAY_TO_Y] = yTo;
    ray[RAY_MAX] = maxDist;
    return Ray.collectDetailedStats
      ? Ray._castWithInfoTimed(mask | 0, out, excludeEntity)
      : Ray._castWithInfoImpl(mask | 0, out, excludeEntity);
  }

  static _castWithInfoTimed(mask, out, excludeEntity) {
    Ray._enterStats();
    try {
      return Ray._castWithInfoImpl(mask, out, excludeEntity);
    } finally {
      Ray._leaveStats();
    }
  }

  /** castWithInfo's segment in RAY: X, Y, TO_X, TO_Y, and maxDist in RAY_MAX. */
  static _castWithInfoImpl(mask, out, excludeEntity) {
    const ray = RAY;
    const xFrom = ray[RAY_X];
    const yFrom = ray[RAY_Y];
    const xTo = ray[RAY_TO_X];
    const yTo = ray[RAY_TO_Y];
    const maxDist = ray[RAY_MAX];
    // Reset temp result
    const info = out || Ray._tempHitInfo;
    info.hit = false;
    info.entityIndex = -1;
    info.distance = INF;
    info.hitX = xTo;
    info.hitY = yTo;
    info.fixtureIndex = -1;

    // Calculate ray direction and length
    const dx = xTo - xFrom;
    const dy = yTo - yFrom;
    const distSq = dx * dx + dy * dy; // OPTIMIZED: Calculate distSq first for early exit check

    // Early exit if ray is too short or too long (avoid sqrt if possible)
    if (distSq === 0 || (maxDist !== INF && distSq > maxDist * maxDist)) {
      return info;
    }

    // Calculate length only if we pass the early exit (OPTIMIZED: avoid sqrt in early exit path)
    const rayLength = Math.sqrt(distSq);

    // Normalize direction
    const dirX = dx / rayLength;
    const dirY = dy / rayLength;

    // Use internal traversal (origin, end and RAY_MAX are in RAY already)
    ray[RAY_DIR_X] = dirX;
    ray[RAY_DIR_Y] = dirY;
    ray[RAY_LEN] = rayLength;
    ray[RAY_MAX] = INF; // not maxDist: a hit at its length (a ray as long as maxDist) is a hit
    Ray._closestHit(null, mask, excludeEntity ?? -1, -1);

    const hitE = TRAVERSE_HIT[0];
    if (hitE !== -1) {
      const distance = TRAVERSE_DIST[0];
      info.hit = true;
      info.entityIndex = hitE;
      info.distance = distance;
      info.hitX = xFrom + dirX * distance;
      info.hitY = yFrom + dirY * distance;
      info.fixtureIndex = TRAVERSE_HIT[1];
    }

    return info;
  }

  /**
   * The unit normal of the surface at a castWithInfo hit, pointing out of the shape, as Box2D's castRayClosest gives it (a
   * circle's radius, a box's or a polygon's side, a skin's rounded corner, a chain edge's outer side), into
   * hit.normalX, hit.normalY; 0, 0 on a miss. Asked of the hit, not given by castWithInfo: working it out in every cast
   * cost castWithInfo 16 to 24 % (DX-GRIDQUERY). Ask before the entity moves (the same tick).
   * @param {Object} hit a castWithInfo result (its entityIndex, fixtureIndex, hitX, hitY)
   * @returns {Object} hit, its normalX and normalY set
   *
   * @example
   *   const r = Ray.castWithInfo(gun.x, gun.y, targetX, targetY);
   *   if (r.hit) bounce(Ray.hitNormal(r).normalX, r.normalY);
   */
  static hitNormal(hit) {
    if (hit.hit) {
      NORMAL[0] = hit.hitX;
      NORMAL[1] = hit.hitY;
      surfaceNormal(hit.entityIndex, hit.fixtureIndex);
      hit.normalX = NORMAL[0];
      hit.normalY = NORMAL[1];
    } else {
      hit.normalX = 0;
      hit.normalY = 0;
    }
    return hit;
  }

  /**
   * Check if the path between two points is blocked.
   *
   * @param {number} x1 - Start point X
   * @param {number} y1 - Start point Y
   * @param {number} x2 - End point X
   * @param {number} y2 - End point Y
   * @param {Set<number>|Array<number>} excludeEntities - Optional entity indices to ignore
   * @param {number} mask - Collision layer bitmask (default 0xFFFFFFFF = hit all layers)
   * @param {Object} [out] - Optional stable output object. Defaults to a borrowed static object.
   * @returns {Object} { blocked: boolean, entityIndex: number (-1 if clear), distance: number }
   *   Borrowed by default: consume immediately or pass `out` if you need to store it.
   *
   * @example
   *   // Check if enemy can shoot player
   *   const los = Ray.linecast(enemy.x, enemy.y, player.x, player.y);
   *   if (!los.blocked) {
   *     // Clear shot!
   *     enemy.shoot(player);
   *   }
   */
  static linecast(x1, y1, x2, y2, excludeEntities = null, mask = 0xFFFFFFFF, out = null, category = 1) {
    QUERY_CATEGORY[0] = category | 0;
    const ray = RAY;
    ray[RAY_X] = x1;
    ray[RAY_Y] = y1;
    ray[RAY_TO_X] = x2;
    ray[RAY_TO_Y] = y2;
    return Ray.collectDetailedStats
      ? Ray._linecastTimed(excludeEntities, mask | 0, out)
      : Ray._linecastImpl(excludeEntities, mask | 0, out);
  }

  static _linecastTimed(excludeEntities, mask, out) {
    Ray._enterStats();
    try {
      return Ray._linecastImpl(excludeEntities, mask, out);
    } finally {
      Ray._leaveStats();
    }
  }

  /** linecast's segment in RAY: X, Y, TO_X, TO_Y. */
  static _linecastImpl(excludeEntities, mask, out) {
    const result = out || Ray._tempLinecastResult;
    result.blocked = false;
    result.entityIndex = -1;
    result.distance = INF;

    const ray = RAY;
    const dx = ray[RAY_TO_X] - ray[RAY_X];
    const dy = ray[RAY_TO_Y] - ray[RAY_Y];
    const distSq = dx * dx + dy * dy;

    if (distSq === 0) {
      return result;
    }

    const rayLength = Math.sqrt(distSq);
    ray[RAY_DIR_X] = dx / rayLength;
    ray[RAY_DIR_Y] = dy / rayLength;
    ray[RAY_LEN] = rayLength;
    return Ray._linecastFromRay(excludeEntities, mask, result, -1, -1);
  }

  /**
   * Linecast with pre-normalized unit dir + length (skip sqrt).
   * Caller must pass unit (dirX,dirY) and rayLength > 0.
   * `excludeEntities` may be a Set, an array, or a single entity index (number).
   */
  static linecastDir(x1, y1, dirX, dirY, rayLength, excludeEntities = null, mask = 0xFFFFFFFF, out = null, category = 1) {
    QUERY_CATEGORY[0] = category | 0;
    const ray = RAY;
    ray[RAY_X] = x1;
    ray[RAY_Y] = y1;
    ray[RAY_DIR_X] = dirX;
    ray[RAY_DIR_Y] = dirY;
    ray[RAY_LEN] = rayLength;
    return Ray.collectDetailedStats
      ? Ray._linecastDirTimed(excludeEntities, mask | 0, out)
      : Ray._linecastDirImpl(excludeEntities, mask | 0, out);
  }

  static _linecastDirTimed(excludeEntities, mask, out) {
    Ray._enterStats();
    try {
      return Ray._linecastDirImpl(excludeEntities, mask, out);
    } finally {
      Ray._leaveStats();
    }
  }

  /** linecastDir's ray in RAY: origin, unit direction, and the length in RAY_LEN. */
  static _linecastDirImpl(excludeEntities, mask, out) {
    const result = out || Ray._tempLinecastResult;
    result.blocked = false;
    result.entityIndex = -1;
    result.distance = INF;
    const ray = RAY;
    const rayLength = ray[RAY_LEN];
    if (!(rayLength > 0)) return result;
    const dirX = ray[RAY_DIR_X];
    const dirY = ray[RAY_DIR_Y];
    if (Ray.assertRotCSUnit) {
      const n = dirX * dirX + dirY * dirY;
      if (!(n > 0.998 && n < 1.002) || !Number.isFinite(dirX) || !Number.isFinite(dirY)) {
        console.warn('Ray.linecastDir: non-unit dir', dirX, dirY, 'normSq=', n);
      }
    }
    ray[RAY_TO_X] = ray[RAY_X] + dirX * rayLength;
    ray[RAY_TO_Y] = ray[RAY_Y] + dirY * rayLength;
    let excludeA = -1;
    let excludeObj = excludeEntities;
    if (typeof excludeEntities === 'number') {
      excludeA = excludeEntities;
      excludeObj = null;
    }
    return Ray._linecastFromRay(excludeObj, mask, result, excludeA, -1);
  }

  /**
   * The first hit on the ray in RAY (origin, unit direction, length, end) into `result`.
   * @private
   */
  static _linecastFromRay(excludeEntities, mask, result, excludeA, excludeB) {
    const ray = RAY;
    ray[RAY_MAX] = INF;
    Ray._closestHit(excludeEntities, mask, excludeA, excludeB);
    const hitE = TRAVERSE_HIT[0];
    if (hitE !== -1) {
      result.blocked = true;
      result.entityIndex = hitE;
      result.distance = TRAVERSE_DIST[0];
    }
    return result;
  }

  /**
   * Check if there's a clear line of sight between two entities
   * Automatically excludes both entities from the check
   *
   * @param {number} entityIndexA - First entity index
   * @param {number} entityIndexB - Second entity index
   * @param {number} mask - Collision layer bitmask (default 0xFFFFFFFF = hit all layers)
   * @param {Object} [out] - Optional stable output object. Defaults to a borrowed static object.
   * @returns {Object} { blocked: boolean, entityIndex: number (-1 if clear), distance: number }
   *   Borrowed by default: consume immediately or pass `out` if you need to store it.
   *
   * @example
   *   // Can predator see prey?
   *   const los = Ray.linecastBetweenEntities(predatorIdx, preyIdx);
   *   if (!los.blocked) {
   *     // Predator has line of sight to prey
   *     predator.chase(preyIdx);
   *   }
   */
  /**
   * Entity↔entity linecast without stats wrap. Scalar excludeA/B (no Set).
   * @private
   */
  static _linecastBetweenEntitiesImpl(entityIndexA, entityIndexB, mask, out) {
    const result = out || Ray._tempLinecastResult;
    result.blocked = false;
    result.entityIndex = -1;
    result.distance = Infinity;

    const x1 = Transform.x[entityIndexA];
    const y1 = Transform.y[entityIndexA];
    const x2 = Transform.x[entityIndexB];
    const y2 = Transform.y[entityIndexB];

    const dx = x2 - x1;
    const dy = y2 - y1;
    const distSq = dx * dx + dy * dy;
    if (distSq === 0) return result;

    const rayLength = Math.sqrt(distSq);
    const ray = RAY;
    ray[RAY_X] = x1;
    ray[RAY_Y] = y1;
    ray[RAY_DIR_X] = dx / rayLength;
    ray[RAY_DIR_Y] = dy / rayLength;
    ray[RAY_LEN] = rayLength;
    ray[RAY_TO_X] = x2;
    ray[RAY_TO_Y] = y2;
    ray[RAY_MAX] = INF;
    Ray._closestHit(null, mask, entityIndexA, entityIndexB);

    const hitE = TRAVERSE_HIT[0];
    if (hitE !== -1) {
      result.blocked = true;
      result.entityIndex = hitE;
      result.distance = TRAVERSE_DIST[0];
    }
    return result;
  }

  static linecastBetweenEntities(entityIndexA, entityIndexB, mask = 0xFFFFFFFF, out = null, category = 1) {
    QUERY_CATEGORY[0] = category | 0;
    // Small, like the casts (E-90): a try/finally here took inlining budget from the casts that
    // game code calls beside it.
    return Ray.collectDetailedStats
      ? Ray._linecastBetweenEntitiesTimed(entityIndexA, entityIndexB, mask | 0, out)
      : Ray._linecastBetweenEntitiesImpl(entityIndexA, entityIndexB, mask | 0, out);
  }

  static _linecastBetweenEntitiesTimed(entityIndexA, entityIndexB, mask, out) {
    Ray._enterStats();
    try {
      return Ray._linecastBetweenEntitiesImpl(entityIndexA, entityIndexB, mask, out);
    } finally {
      Ray._leaveStats();
    }
  }

  /**
   * Check if entity A has clear line of sight to entity B
   * Convenience method that returns just a boolean
   *
   * @param {number} entityIndexA - Source entity index
   * @param {number} entityIndexB - Target entity index
   * @returns {boolean} true if clear line of sight, false if blocked
   */
  static hasLineOfSight(entityIndexA, entityIndexB, mask = 0xFFFFFFFF, category = 1) {
    QUERY_CATEGORY[0] = category | 0;
    return Ray.collectDetailedStats
      ? Ray._hasLineOfSightTimed(entityIndexA, entityIndexB, mask | 0)
      : Ray._hasLineOfSightImpl(entityIndexA, entityIndexB, mask | 0);
  }

  static _hasLineOfSightTimed(entityIndexA, entityIndexB, mask) {
    Ray._enterStats();
    try {
      return Ray._hasLineOfSightImpl(entityIndexA, entityIndexB, mask);
    } finally {
      Ray._leaveStats();
    }
  }

  /**
   * hasLineOfSight's body: the kernel's answer (E-607, wasm/rayCast.c) where it is connected, in the logic workers and
   * the custom workers; the linecast's anywhere else (the page, a scene without a grid). They are the same answer
   * (rayWasm.test.js).
   * @private
   */
  static _hasLineOfSightImpl(entityIndexA, entityIndexB, mask) {
    const kernel = Ray._sightKernel;
    if (kernel !== null) return kernel(Ray._kernelTable, entityIndexA, entityIndexB, mask, QUERY_CATEGORY[0]) !== 0;
    return !Ray._linecastBetweenEntitiesImpl(entityIndexA, entityIndexB, mask, SIGHT_RESULT).blocked;
  }

  /**
   * Check line of sight and return blocker info (zero-allocation)
   * Useful when you need to know WHAT blocked the line of sight
   *
   * @param {number} entityIndexA - Source entity index
   * @param {number} entityIndexB - Target entity index
   * @param {number} mask - Collision layer bitmask (default 0xFFFFFFFF = hit all layers)
   * @param {Object} [out] - Optional stable output object. Defaults to a borrowed static object.
   * @returns {Object} { blocked: boolean, entityIndex: number (-1 if clear), distance: number }
   *   Borrowed by default: consume immediately or pass `out` if you need to store it.
   */
  static getLineOfSightInfo(entityIndexA, entityIndexB, mask = 0xFFFFFFFF, out = null, category = 1) {
    return Ray.linecastBetweenEntities(entityIndexA, entityIndexB, mask, out, category);
  }

  /**
   * Cast a ray and return ALL entities hit along the path (not just the first)
   * Useful for penetrating shots, showing bullet holes on all surfaces, etc.
   *
   * @param {number} xFrom - Ray start X
   * @param {number} yFrom - Ray start Y
   * @param {number} xTo - Ray end X
   * @param {number} yTo - Ray end Y
   * @param {number} maxDist - How far it looks: the ray stops there (optional)
   * @param {number} maxHits - Maximum number of hits to return (default: 10)
   * @param {number} mask - Collision layer bitmask (default 0xFFFFFFFF = hit all layers)
   * @param {Array} [out] - Optional stable output array. Defaults to a borrowed static array.
   * @returns {Array<{entityIndex: number, distance: number, hitX: number, hitY: number}>}
   *   Borrowed by default: returned array and hit objects are reused on the next call.
   *
   * @example
   *   // Penetrating railgun shot
   *   const hits = Ray.castAll(gun.x, gun.y, targetX, targetY, Infinity, 5);
   *   for (const hit of hits) {
   *     damageEntity(hit.entityIndex, railgunDamage * (1 - hit.distance / maxRange));
   *     spawnBulletHole(hit.hitX, hit.hitY);
   *   }
   */
  static castAll(xFrom, yFrom, xTo, yTo, maxDist = INF, maxHits = 10, mask = 0xFFFFFFFF, out = null, category = 1) {
    QUERY_CATEGORY[0] = category | 0;
    const ray = RAY;
    ray[RAY_X] = xFrom;
    ray[RAY_Y] = yFrom;
    ray[RAY_TO_X] = xTo;
    ray[RAY_TO_Y] = yTo;
    ray[RAY_MAX] = maxDist;
    return Ray.collectDetailedStats
      ? Ray._castAllTimed(maxHits, mask | 0, out)
      : Ray._castAllImpl(maxHits, mask | 0, out);
  }

  static _castAllTimed(maxHits, mask, out) {
    Ray._enterStats();
    try {
      return Ray._castAllImpl(maxHits, mask, out);
    } finally {
      Ray._leaveStats();
    }
  }

  /** castAll's segment in RAY: X, Y, TO_X, TO_Y, and maxDist in RAY_MAX. */
  static _castAllImpl(maxHits, mask, out) {
    const ray = RAY;
    const xFrom = ray[RAY_X];
    const yFrom = ray[RAY_Y];
    let xTo = ray[RAY_TO_X];
    let yTo = ray[RAY_TO_Y];
    const maxDist = ray[RAY_MAX];
    const outHits = out || Ray._tempHitsArray;
    Ray._tempAllHitsCount = 0;
    TOP_FAR[0] = -1;
    Ray._beginRayGen();

    const dx = xTo - xFrom;
    const dy = yTo - yFrom;
    const distSq = dx * dx + dy * dy;

    if (distSq === 0 || maxDist <= 0) {
      outHits.length = 0;
      return outHits;
    }

    let rayLength = Math.sqrt(distSq);
    const dirX = dx / rayLength;
    const dirY = dy / rayLength;
    if (maxDist < rayLength) {
      rayLength = maxDist;
      xTo = xFrom + dirX * maxDist;
      yTo = yFrom + dirY * maxDist;
    }
    const hitCap = maxHits > 0 ? maxHits : 1;
    if (Ray._topEntity.length < hitCap) {
      Ray._topEntity = new Int32Array(hitCap);
      Ray._topDist = new Float64Array(hitCap);
    }
    ray[RAY_DIR_X] = dirX;
    ray[RAY_DIR_Y] = dirY;
    ray[RAY_LEN] = rayLength;

    const invCellSize = Grid.invCellSize;
    const gridCols = Grid.gridWidth;
    const gridRows = Grid.gridHeight;
    const cellSize = Grid.cellSize;
    const lastCol = gridCols - 1;
    const lastRow = gridRows - 1;

    // The walk keeps to the grid, as _traverseGrid's (N-679).
    let currentCellX = Math.floor(xFrom * invCellSize);
    let currentCellY = Math.floor(yFrom * invCellSize);
    currentCellX = currentCellX > 0 ? (currentCellX < lastCol ? currentCellX : lastCol) : 0;
    currentCellY = currentCellY > 0 ? (currentCellY < lastRow ? currentCellY : lastRow) : 0;
    let endCellX = Math.floor(xTo * invCellSize);
    let endCellY = Math.floor(yTo * invCellSize);
    endCellX = endCellX > 0 ? (endCellX < lastCol ? endCellX : lastCol) : 0;
    endCellY = endCellY > 0 ? (endCellY < lastRow ? endCellY : lastRow) : 0;

    const stepX = dirX >= 0 ? 1 : -1;
    const stepY = dirY >= 0 ? 1 : -1;
    const lastX = stepX > 0 ? lastCol : 0;
    const lastY = stepY > 0 ? lastRow : 0;

    let tMaxX = INF;
    if (dirX !== 0 && currentCellX !== lastX) {
      const nextBoundaryX = (stepX > 0 ? currentCellX + 1 : currentCellX) * cellSize;
      tMaxX = Math.abs((nextBoundaryX - xFrom) / dirX);
    }
    let tMaxY = INF;
    if (dirY !== 0 && currentCellY !== lastY) {
      const nextBoundaryY = (stepY > 0 ? currentCellY + 1 : currentCellY) * cellSize;
      tMaxY = Math.abs((nextBoundaryY - yFrom) / dirY);
    }

    const tDeltaX = dirX !== 0 ? cellSize / Math.abs(dirX) : INF;
    const tDeltaY = dirY !== 0 ? cellSize / Math.abs(dirY) : INF;

    const maxSteps = gridCols + gridRows;
    let steps = 0;

    // H1: keep at most hitCap closest hits; stop DDA once farthest kept <= cell exit.
    while (steps++ < maxSteps) {
      Ray._collectCellHitsTopN(currentCellY * gridCols + currentCellX, mask, hitCap);

      const cellExit = tMaxX < tMaxY ? tMaxX : tMaxY;
      if (Ray._tempAllHitsCount >= hitCap && TOP_FAR[0] <= cellExit) {
        break;
      }

      if (currentCellX === endCellX && currentCellY === endCellY) {
        break;
      }
      // The grid's last cell that way on both axes: nothing past it.
      if (cellExit === INF) break;

      if (tMaxX < tMaxY) {
        currentCellX += stepX;
        tMaxX = currentCellX === lastX ? INF : tMaxX + tDeltaX;
      } else {
        currentCellY += stepY;
        tMaxY = currentCellY === lastY ? INF : tMaxY + tDeltaY;
      }
    }

    // The kept hits nearest first. Insertion sort: as stable as the Array sort it replaces, and
    // there are at most maxHits of them.
    const count = Ray._tempAllHitsCount;
    const topEntity = Ray._topEntity;
    const topDist = Ray._topDist;
    for (let i = 1; i < count; i++) {
      const e = topEntity[i];
      const d = topDist[i];
      let j = i - 1;
      while (j >= 0 && topDist[j] > d) {
        topEntity[j + 1] = topEntity[j];
        topDist[j + 1] = topDist[j];
        j--;
      }
      topEntity[j + 1] = e;
      topDist[j + 1] = d;
    }

    // Result objects are reused: the borrowed array's from the slot pool, a caller's `out` its own.
    const pool = out ? null : Ray._tempHitSlots;
    for (let i = 0; i < count; i++) {
      let slot = pool ? pool[i] : outHits[i];
      if (typeof slot !== 'object' || slot === null) {
        // Doubles from the start, so the fields never change representation.
        slot = { entityIndex: -1, distance: NaN, hitX: NaN, hitY: NaN };
        if (pool) pool[i] = slot;
      }
      const distance = topDist[i];
      slot.entityIndex = topEntity[i];
      slot.distance = distance;
      slot.hitX = xFrom + dirX * distance;
      slot.hitY = yFrom + dirY * distance;
      outHits[i] = slot;
    }
    outHits.length = count;

    return outHits;
  }

  /**
   * The closest hit on the ray in RAY (origin, unit direction, length, end, and RAY_MAX, the farthest one kept), to
   * TRAVERSE_HIT and TRAVERSE_DIST: by the kernel (E-614, wasm/rayCast.c) where it is connected, in the logic workers and
   * the custom workers; by the same walk in JavaScript on the page, in a scene without a grid, and for a ray that leaves
   * out a list of entities. The answers are the same (rayWasm.test.js).
   * @private
   */
  static _closestHit(excludeEntities, mask, excludeA, excludeB) {
    const kernel = Ray._castKernel;
    if (kernel === null || excludeEntities) {
      Ray._traverseGrid(excludeEntities, mask, excludeA, excludeB);
      return;
    }
    const lane = Ray._kernelLane;
    for (let k = 0; k <= RAY_MAX; k++) lane[k] = RAY[k];
    const hit = kernel(Ray._kernelTable, lane.byteOffset, mask, excludeA, excludeB, QUERY_CATEGORY[0]);
    TRAVERSE_HIT[0] = hit;
    TRAVERSE_DIST[0] = lane[RAY_MAX];
    TRAVERSE_HIT[1] = hit !== -1 && Collider.fixtureCount[hit] > 0 ? Ray._fixtureHit(hit) : -1;
  }

  /** The piece of a compound polygon that the ray in RAY meets first, or -1. @private */
  static _fixtureHit(entityIndex) {
    RAY[RAY_SHAPE_MAX] = RAY[RAY_LEN];
    Ray._shapeRayDistance(entityIndex);
    return Ray._lastFixtureIndex;
  }

  /**
   * Internal: Traverse grid and find first hit
   * Shared logic for castWithInfo and the linecasts. Traces the ray in RAY (origin, unit direction,
   * length, end, and RAY_MAX, the farthest hit kept); the hit goes to TRAVERSE_HIT and TRAVERSE_DIST.
   * @private
   */
  static _traverseGrid(excludeEntities = null, rayMask = 0xFFFFFFFF, excludeA = -1, excludeB = -1) {
    const ray = RAY;
    const xFrom = ray[RAY_X];
    const yFrom = ray[RAY_Y];
    const dirX = ray[RAY_DIR_X];
    const dirY = ray[RAY_DIR_Y];
    const xTo = ray[RAY_TO_X];
    const yTo = ray[RAY_TO_Y];
    const maxDist = ray[RAY_MAX];
    Ray._beginRayGen();
    const invCellSize = Grid.invCellSize;
    const gridCols = Grid.gridWidth;
    const gridRows = Grid.gridHeight;
    const cellSize = Grid.cellSize;
    const lastCol = gridCols - 1;
    const lastRow = gridRows - 1;

    // The walk keeps to the grid. A body outside the world rectangle is listed in the border cells its box is held to (the
    // spatial workers bin it so), so the cells of a ray's way held to the grid are the ones it can meet anything in: outside
    // the world the walk goes along the border cells, and finds such a body as Box2D's casts do (N-679). NaN is cell 0.
    let currentCellX = Math.floor(xFrom * invCellSize);
    let currentCellY = Math.floor(yFrom * invCellSize);
    currentCellX = currentCellX > 0 ? (currentCellX < lastCol ? currentCellX : lastCol) : 0;
    currentCellY = currentCellY > 0 ? (currentCellY < lastRow ? currentCellY : lastRow) : 0;
    let endCellX = Math.floor(xTo * invCellSize);
    let endCellY = Math.floor(yTo * invCellSize);
    endCellX = endCellX > 0 ? (endCellX < lastCol ? endCellX : lastCol) : 0;
    endCellY = endCellY > 0 ? (endCellY < lastRow ? endCellY : lastRow) : 0;

    const stepX = dirX >= 0 ? 1 : -1;
    const stepY = dirY >= 0 ? 1 : -1;
    // The grid's last column and row the way the ray goes: from there on that axis has no next cell (Infinity).
    const lastX = stepX > 0 ? lastCol : 0;
    const lastY = stepY > 0 ? lastRow : 0;

    let tMaxX = INF;
    if (dirX !== 0 && currentCellX !== lastX) {
      const nextBoundaryX = (stepX > 0 ? currentCellX + 1 : currentCellX) * cellSize;
      tMaxX = Math.abs((nextBoundaryX - xFrom) / dirX);
    }
    let tMaxY = INF;
    if (dirY !== 0 && currentCellY !== lastY) {
      const nextBoundaryY = (stepY > 0 ? currentCellY + 1 : currentCellY) * cellSize;
      tMaxY = Math.abs((nextBoundaryY - yFrom) / dirY);
    }

    const tDeltaX = dirX !== 0 ? cellSize / Math.abs(dirX) : INF;
    const tDeltaY = dirY !== 0 ? cellSize / Math.abs(dirY) : INF;

    let closestHit = -1;
    let closestDist = maxDist;
    let closestFi = -1;

    const maxSteps = gridCols + gridRows;
    let steps = 0;

    while (steps++ < maxSteps) {
      ray[RAY_MAX] = closestDist;
      Ray._checkCellEntities(currentCellY * gridCols + currentCellX, excludeEntities, rayMask, excludeA, excludeB);

      const hitE = CELL_HIT[0];
      if (hitE !== -1) {
        closestHit = hitE;
        closestDist = CELL_HIT_DIST[0];
        closestFi = CELL_HIT[1];
      }

      // EARLY-OUT: spatial workers insert entities into every cell their AABB
      // overlaps, so any hit at t < exit-of-current-cell is already found. In the grid's last cell both ways, the exit is
      // Infinity: nothing past it.
      if (closestDist <= (tMaxX < tMaxY ? tMaxX : tMaxY)) {
        break;
      }

      if (currentCellX === endCellX && currentCellY === endCellY) {
        break;
      }

      if (tMaxX < tMaxY) {
        currentCellX += stepX;
        tMaxX = currentCellX === lastX ? INF : tMaxX + tDeltaX;
      } else {
        currentCellY += stepY;
        tMaxY = currentCellY === lastY ? INF : tMaxY + tDeltaY;
      }
    }

    // Read at once by castWithInfo and the linecasts.
    TRAVERSE_HIT[0] = closestHit;
    TRAVERSE_HIT[1] = closestFi;
    TRAVERSE_DIST[0] = closestDist;
  }

  /**
   * Ray vs one collider shape: the ray in RAY, bounded by RAY_SHAPE_MAX. The distance along the
   * ray, or -1 for a miss, goes to SHAPE_DIST[0]; a compound polygon's fixture to _lastFixtureIndex.
   * One function per shape, each called with the entity alone: whichever of them TurboFan inlines
   * here (or into _checkCellEntities), no call on the way passes a double. Inlined together, the
   * tests overran the inlining budget and the one left out boxed its nine doubles per candidate.
   * @private
   */
  static _shapeRayDistance(entityIndex) {
    Ray._lastFixtureIndex = -1;
    const shapeType = Collider.shapeType[entityIndex];
    if (shapeType === Ray.SHAPE_CIRCLE) Ray._circleRayDistance(entityIndex);
    else if (shapeType === Ray.SHAPE_BOX) Ray._boxRayDistance(entityIndex);
    else if (shapeType === Ray.SHAPE_POLYGON) Ray._polygonRayDistance(entityIndex);
    else if (shapeType === Ray.SHAPE_CHAIN) Ray._chainRayDistance(entityIndex);
    else SHAPE_DIST[0] = -1;
  }

  /**
   * _shapeRayDistance for a circle: rayCircleIntersect (util/utils.js) on the ray in RAY, its math
   * copied here so no call takes the ray's doubles (rayShapeParity.test.js holds them equal). A ray that starts inside
   * meets the circle at 0, as every shape test: Box2D's initial overlap, which the closest casts pass over (N-679).
   * @private
   */
  static _circleRayDistance(entityIndex) {
    const ray = RAY;
    const rayX = ray[RAY_X];
    const rayY = ray[RAY_Y];
    const dirX = ray[RAY_DIR_X];
    const dirY = ray[RAY_DIR_Y];
    const maxDist = ray[RAY_SHAPE_MAX];
    let circleX = Transform.x[entityIndex];
    let circleY = Transform.y[entityIndex];
    if (Collider.offsetX[entityIndex] || Collider.offsetY[entityIndex]) {
      Ray._offsetCircleCenter(entityIndex);
      circleX = CIRCLE_CENTER[0];
      circleY = CIRCLE_CENTER[1];
    }
    const radius = Collider.radius[entityIndex];
    SHAPE_DIST[0] = -1;

    const toCircleX = circleX - rayX;
    const toCircleY = circleY - rayY;
    const distToCircleSq = toCircleX * toCircleX + toCircleY * toCircleY;
    const maxPossibleDist = maxDist + radius;
    if (distToCircleSq > maxPossibleDist * maxPossibleDist) return;

    const radiusSq = radius * radius;
    const projection = toCircleX * dirX + toCircleY * dirY;
    if (projection < 0) {
      if (distToCircleSq < radiusSq) SHAPE_DIST[0] = 0;
      return;
    }

    const closestX = rayX + dirX * projection;
    const closestY = rayY + dirY * projection;
    const distX = circleX - closestX;
    const distY = circleY - closestY;
    const distSq = distX * distX + distY * distY;
    if (distSq > radiusSq) return;

    const distance = projection - Math.sqrt(radiusSq - distSq);
    if (distance > maxDist) return;
    SHAPE_DIST[0] = distance < 0 ? 0 : distance;
  }

  /**
   * The centre of a circle with an offset, into CIRCLE_CENTER: the offset turns with the body, as Box2D's shape does.
   * Apart from _circleRayDistance, which it would take past the 460 bytes TurboFan inlines (most circles have none).
   * @private
   */
  static _offsetCircleCenter(entityIndex) {
    const ox = Collider.offsetX[entityIndex] || 0;
    const oy = Collider.offsetY[entityIndex] || 0;
    const c = Transform.rotC ? Transform.rotC[entityIndex] : 1;
    const s = Transform.rotS ? Transform.rotS[entityIndex] : 0;
    CIRCLE_CENTER[0] = Transform.x[entityIndex] + c * ox - s * oy;
    CIRCLE_CENTER[1] = Transform.y[entityIndex] + s * ox + c * oy;
  }

  /**
   * _shapeRayDistance for a box: rayBoxIntersect (util/utils.js) on the ray in RAY, copied for the same reason as
   * _circleRayDistance. A turned box (and its offset) turns with its body in the physics and in the grid: the ray is
   * turned back about the entity instead, where the box is straight, and its distances are the same.
   * @private
   */
  static _boxRayDistance(entityIndex) {
    const ray = RAY;
    let rayX = ray[RAY_X];
    let rayY = ray[RAY_Y];
    let dirX = ray[RAY_DIR_X];
    let dirY = ray[RAY_DIR_Y];
    const maxDist = ray[RAY_SHAPE_MAX];
    const c = Transform.rotC ? Transform.rotC[entityIndex] : 1;
    if (c !== 1) {
      const s = Transform.rotS[entityIndex];
      const x = Transform.x[entityIndex];
      const y = Transform.y[entityIndex];
      const relX = rayX - x;
      const relY = rayY - y;
      rayX = x + c * relX + s * relY;
      rayY = y + c * relY - s * relX;
      const worldDirX = dirX;
      dirX = c * worldDirX + s * dirY;
      dirY = c * dirY - s * worldDirX;
    }
    const boxX = Transform.x[entityIndex] + (Collider.offsetX[entityIndex] || 0);
    const boxY = Transform.y[entityIndex] + (Collider.offsetY[entityIndex] || 0);
    const halfW = Collider.width[entityIndex] * 0.5;
    const halfH = Collider.height[entityIndex] * 0.5;
    SHAPE_DIST[0] = -1;

    const minX = boxX - halfW;
    const maxX = boxX + halfW;
    const minY = boxY - halfH;
    const maxY = boxY + halfH;
    const invDirX = dirX !== 0 ? 1 / dirX : INF;
    const invDirY = dirY !== 0 ? 1 / dirY : INF;
    const t1 = (minX - rayX) * invDirX;
    const t2 = (maxX - rayX) * invDirX;
    const t3 = (minY - rayY) * invDirY;
    const t4 = (maxY - rayY) * invDirY;
    const tmin = Math.max(Math.min(t1, t2), Math.min(t3, t4));
    const tmax = Math.min(Math.max(t1, t2), Math.max(t3, t4));
    if (tmax < 0 || tmin > tmax) return;

    // 0 from inside; NaN (a ray along an edge) is neither: a miss.
    const distance = tmin >= 0 ? tmin : tmax >= 0 ? 0 : -1;
    if (distance > maxDist || distance < 0) return;
    SHAPE_DIST[0] = distance;
  }

  /** @private _shapeRayDistance for a chain. */
  static _chainRayDistance(entityIndex) {
    const ray = RAY;
    SHAPE_DIST[0] = ChainPoints.rayDistance(
      entityIndex, ray[RAY_X], ray[RAY_Y], ray[RAY_DIR_X], ray[RAY_DIR_Y], ray[RAY_SHAPE_MAX]
    );
  }

  /**
   * _shapeRayDistance for a polygon, single or compound (one convex ColliderFixture each), with its skin (Collider.radius:
   * Box2D's rounded border, which Box2D's ray meets its linear slop inside: _skinSlop). A compound body's piece that holds
   * the ray's start is passed over for a farther piece, as Box2D's closest cast passes each shape met at 0 (N-679).
   * @private
   */
  static _polygonRayDistance(entityIndex) {
    if (Collider.radius[entityIndex] > 0) {
      Ray._roundedPolygonRayDistance(entityIndex);
      return;
    }
    const ray = RAY;
    const rayX = ray[RAY_X];
    const rayY = ray[RAY_Y];
    const dirX = ray[RAY_DIR_X];
    const dirY = ray[RAY_DIR_Y];
    const rayLength = ray[RAY_SHAPE_MAX];
    const out = SHAPE_DIST;
    const ox = Collider.offsetX[entityIndex] || 0;
    const oy = Collider.offsetY[entityIndex] || 0;
    const c = Transform.rotC ? Transform.rotC[entityIndex] : 1;
    const s = Transform.rotS ? Transform.rotS[entityIndex] : 0;
    const entityX = Transform.x[entityIndex] + c * ox - s * oy;
    const entityY = Transform.y[entityIndex] + s * ox + c * oy;
    const fixtureCount = Collider.fixtureCount ? Collider.fixtureCount[entityIndex] : 0;
    if (fixtureCount > 0 && ColliderFixture.active) {
      let best = -1;
      let bestFi = -1;
      const fxActive = ColliderFixture.active;
      const fxNext = ColliderFixture.next;
      const fxVertCount = ColliderFixture.vertCount;
      const vx = ColliderFixture.vertexX;
      const vy = ColliderFixture.vertexY;
      const nx = ColliderFixture.normalX;
      const ny = ColliderFixture.normalY;
      const fxMax = ColliderFixture.maxCount | 0;
      let fi = ColliderFixture.headOf(entityIndex);
      let guard = 0;
      while (fi !== 0xffff && guard++ < fxMax) {
        if (fxActive[fi]) {
          const count = fxVertCount[fi] | 0;
          if (count >= 3) {
            const base = fi * MAX_POLYGON_VERTICES;
            const d = rayPolygonIntersect(
              rayX, rayY, dirX, dirY,
              entityX, entityY, c, s,
              vx, vy, nx, ny,
              count, base, rayLength
            );
            // The nearest piece met past the start; a piece that holds the start (0) only when no other is met.
            if (d > 0 ? best <= 0 || d < best : d === 0 && best < 0) {
              best = d;
              bestFi = fi;
            }
          }
        }
        fi = fxNext[fi];
      }
      Ray._lastFixtureIndex = bestFi;
      out[0] = best;
      return;
    }
    const count = Collider.polyCount[entityIndex];
    if (count < 3) {
      out[0] = -1;
      return;
    }
    const base = entityIndex * MAX_POLYGON_VERTICES;
    out[0] = rayPolygonIntersect(
      rayX, rayY, dirX, dirY,
      entityX, entityY, c, s,
      Collider.polyVertexX, Collider.polyVertexY,
      Collider.polyNormalX, Collider.polyNormalY,
      count, base, rayLength
    );
  }
  /**
   * _polygonRayDistance for a polygon with a skin (Collider.radius: Box2D's rounded border), its own copy so the plain
   * polygons' test stays as small as it was (N-679). Box2D's ray meets the border at max(slop, radius - slop) from the
   * core (its shape cast's target), slop its linear slop (Ray._skinSlop).
   * @private
   */
  static _roundedPolygonRayDistance(entityIndex) {
    const ray = RAY;
    const rayX = ray[RAY_X];
    const rayY = ray[RAY_Y];
    const dirX = ray[RAY_DIR_X];
    const dirY = ray[RAY_DIR_Y];
    const rayLength = ray[RAY_SHAPE_MAX];
    const out = SHAPE_DIST;
    const ox = Collider.offsetX[entityIndex] || 0;
    const oy = Collider.offsetY[entityIndex] || 0;
    const c = Transform.rotC ? Transform.rotC[entityIndex] : 1;
    const s = Transform.rotS ? Transform.rotS[entityIndex] : 0;
    const entityX = Transform.x[entityIndex] + c * ox - s * oy;
    const entityY = Transform.y[entityIndex] + s * ox + c * oy;
    const radius = Collider.radius[entityIndex];
    const slop = Ray._skinSlop;
    // The ray in the polygon's frame, as rayRoundedPolygonIntersect (tests/reference/roundedPolygonRay.mjs) turns it: the same arithmetic, so the
    // same distances (rayShapeParity.test.js).
    const round = ROUND;
    const dx = rayX - entityX;
    const dy = rayY - entityY;
    round[0] = c * dx + s * dy;
    round[1] = -s * dx + c * dy;
    round[2] = c * dirX + s * dirY;
    round[3] = -s * dirX + c * dirY;
    round[4] = radius - slop > slop ? radius - slop : slop;
    round[5] = rayLength;
    const fixtureCount = Collider.fixtureCount ? Collider.fixtureCount[entityIndex] : 0;
    if (fixtureCount > 0 && ColliderFixture.active) {
      let best = -1;
      let bestFi = -1;
      const fxActive = ColliderFixture.active;
      const fxNext = ColliderFixture.next;
      const fxVertCount = ColliderFixture.vertCount;
      const vx = ColliderFixture.vertexX;
      const vy = ColliderFixture.vertexY;
      const nx = ColliderFixture.normalX;
      const ny = ColliderFixture.normalY;
      const fxMax = ColliderFixture.maxCount | 0;
      let fi = ColliderFixture.headOf(entityIndex);
      let guard = 0;
      while (fi !== 0xffff && guard++ < fxMax) {
        if (fxActive[fi]) {
          const count = fxVertCount[fi] | 0;
          if (count >= 3) {
            Ray._roundedPieceDistance(vx, vy, nx, ny, count, fi * MAX_POLYGON_VERTICES);
            const d = round[ROUND_HIT];
            // The nearest piece met past the start; a piece that holds the start (0) only when no other is met.
            if (d > 0 ? best <= 0 || d < best : d === 0 && best < 0) {
              best = d;
              bestFi = fi;
            }
          }
        }
        fi = fxNext[fi];
      }
      Ray._lastFixtureIndex = bestFi;
      out[0] = best;
      return;
    }
    const count = Collider.polyCount[entityIndex];
    if (count < 3) {
      out[0] = -1;
      return;
    }
    Ray._roundedPieceDistance(
      Collider.polyVertexX, Collider.polyVertexY, Collider.polyNormalX, Collider.polyNormalY,
      count, entityIndex * MAX_POLYGON_VERTICES
    );
    out[0] = round[ROUND_HIT];
  }

  /**
   * rayRoundedPolygonIntersect (tests/reference/roundedPolygonRay.mjs) on the ray in ROUND (the polygon's frame), its math copied: one convex
   * piece (count >= 3 corners from base) with the skin, the distance to ROUND_HIT (-1: a miss).
   * @private
   */
  static _roundedPieceDistance(vx, vy, nx, ny, count, base) {
    const round = ROUND;
    const ox = round[0];
    const oy = round[1];
    const rdx = round[2];
    const rdy = round[3];
    const skin = round[4];
    let tEnter = 0;
    let tExit = round[5];
    let side = -1;
    for (let i = 0; i < count; i++) {
      const nnx = nx[base + i];
      const nny = ny[base + i];
      const denom = rdx * nnx + rdy * nny;
      const numer = (ox - vx[base + i]) * nnx + (oy - vy[base + i]) * nny - skin;
      if (denom > 1e-12) {
        const t = -numer / denom;
        if (t < tExit) tExit = t;
      } else if (denom < -1e-12) {
        const t = -numer / denom;
        if (t > tEnter) {
          tEnter = t;
          side = i;
        }
      } else if (numer > 0) {
        round[ROUND_HIT] = -1;
        return;
      }
      if (tEnter > tExit) {
        round[ROUND_HIT] = -1;
        return;
      }
    }
    if (side < 0) {
      Ray._roundedFromInside(vx, vy, nx, ny, count, base);
      return;
    }
    const i0 = base + side;
    const i1 = base + (side + 1 < count ? side + 1 : 0);
    const ex = vx[i1] - vx[i0];
    const ey = vy[i1] - vy[i0];
    const along = (ox + rdx * tEnter - vx[i0]) * ex + (oy + rdy * tEnter - vy[i0]) * ey;
    if (along >= 0 && along <= ex * ex + ey * ey) {
      round[ROUND_HIT] = tEnter;
      return;
    }
    Ray._roundedCorner(vx, vy, along < 0 ? i0 : i1);
    round[ROUND_HIT] = round[ROUND_ARC];
  }

  /**
   * roundedPolygonFromInside (tests/reference/roundedPolygonRay.mjs) on the ray in ROUND, its math copied: the start is inside the piece with its
   * sides moved out by the skin; 0 within the skin of the piece, else the nearest corner's arc ahead, to ROUND_HIT.
   * @private
   */
  static _roundedFromInside(vx, vy, nx, ny, count, base) {
    const round = ROUND;
    const ox = round[0];
    const oy = round[1];
    const skin = round[4];
    let nearestSq = -1;
    for (let i = 0; i < count; i++) {
      const i0 = base + i;
      const i1 = base + (i + 1 < count ? i + 1 : 0);
      if ((ox - vx[i0]) * nx[i0] + (oy - vy[i0]) * ny[i0] <= 0) continue;
      const ex = vx[i1] - vx[i0];
      const ey = vy[i1] - vy[i0];
      const lenSq = ex * ex + ey * ey;
      let u = lenSq > 0 ? ((ox - vx[i0]) * ex + (oy - vy[i0]) * ey) / lenSq : 0;
      u = u < 0 ? 0 : u > 1 ? 1 : u;
      const px = ox - (vx[i0] + ex * u);
      const py = oy - (vy[i0] + ey * u);
      const dSq = px * px + py * py;
      if (nearestSq < 0 || dSq < nearestSq) nearestSq = dSq;
    }
    if (nearestSq <= skin * skin) {
      round[ROUND_HIT] = 0;
      return;
    }
    let best = -1;
    for (let i = 0; i < count; i++) {
      Ray._roundedCorner(vx, vy, base + i);
      const d = round[ROUND_ARC];
      if (d >= 0 && (best < 0 || d < best)) best = d;
    }
    round[ROUND_HIT] = best;
  }

  /**
   * rayCircleIntersect (util/utils.js) on the ray in ROUND against the corner (vx[i], vy[i]) rounded by the skin, its
   * math copied, to ROUND_ARC.
   * @private
   */
  static _roundedCorner(vx, vy, i) {
    const round = ROUND;
    const rayX = round[0];
    const rayY = round[1];
    const dirX = round[2];
    const dirY = round[3];
    const radius = round[4];
    const maxDist = round[5];
    const circleX = vx[i];
    const circleY = vy[i];
    const toCircleX = circleX - rayX;
    const toCircleY = circleY - rayY;
    const distToCircleSq = toCircleX * toCircleX + toCircleY * toCircleY;
    const maxPossibleDist = maxDist + radius;
    if (distToCircleSq > maxPossibleDist * maxPossibleDist) {
      round[ROUND_ARC] = -1;
      return;
    }
    const projection = toCircleX * dirX + toCircleY * dirY;
    const radiusSq = radius * radius;
    if (projection < 0) {
      round[ROUND_ARC] = distToCircleSq < radiusSq ? 0 : -1;
      return;
    }
    const distX = circleX - (rayX + dirX * projection);
    const distY = circleY - (rayY + dirY * projection);
    const distSq = distX * distX + distY * distY;
    if (distSq > radiusSq) {
      round[ROUND_ARC] = -1;
      return;
    }
    const distance = projection - Math.sqrt(radiusSq - distSq);
    round[ROUND_ARC] = distance > maxDist ? -1 : distance < 0 ? 0 : distance;
  }

  /**
   * H1: Collect hits into the top-N buffer (_topEntity, _topDist: closest maxHits only), deduped
   * via generation stamp. The farthest kept hit is TOP_FAR[0].
   * @private
   */
  static _collectCellHitsTopN(cellIndex, rayMask, maxHits) {
    const count = Grid.getCellCount(cellIndex);
    if (count === 0) return;

    const ray = RAY;
    const rayLength = ray[RAY_LEN];
    const cellBase = Grid.getCellBase(cellIndex);
    const gridEntities = Grid._gridEntities;
    const active = Transform.active;
    const colliderActive = Collider.active;
    const cCollisionLayer = Collider.collisionLayer;
    const cCollisionMask = Collider.collisionMask;
    const category = QUERY_CATEGORY[0];
    const stamp = Ray._rayGenStamp;
    const gen = Ray._rayGen;
    const topEntity = Ray._topEntity;
    const topDist = Ray._topDist;
    const far = TOP_FAR;

    for (let i = 0; i < count; i++) {
      const entityIndex = gridEntities[cellBase + i];

      if (stamp[entityIndex] === gen) continue;
      stamp[entityIndex] = gen;

      if (!active[entityIndex]) continue;
      if (!colliderActive[entityIndex]) continue;
      if (!((1 << (cCollisionLayer[entityIndex] & 31)) & rayMask)) continue;

      const kept = Ray._tempAllHitsCount;
      ray[RAY_SHAPE_MAX] = kept >= maxHits && far[0] >= 0 ? far[0] : rayLength;
      Ray._shapeRayDistance(entityIndex);
      const distance = SHAPE_DIST[0];
      // NaN too: a ray along a box's side (0 times infinity), a miss for the other casts.
      if (!(distance >= 0)) continue;
      if (!(cCollisionMask[entityIndex] & category)) continue;

      if (kept < maxHits) {
        topEntity[kept] = entityIndex;
        topDist[kept] = distance;
        Ray._tempAllHitsCount = kept + 1;
        if (distance > far[0]) far[0] = distance;
      } else if (distance < far[0]) {
        let worst = 0;
        let worstDist = topDist[0];
        for (let h = 1; h < maxHits; h++) {
          const d = topDist[h];
          if (d > worstDist) {
            worstDist = d;
            worst = h;
          }
        }
        topEntity[worst] = entityIndex;
        topDist[worst] = distance;
        let farthest = topDist[0];
        for (let h = 1; h < maxHits; h++) {
          const d = topDist[h];
          if (d > farthest) farthest = d;
        }
        far[0] = farthest;
      }
    }
  }

  /**
   * Check all entities in a cell for ray collision: the ray in RAY, a hit counting only when it is
   * closer than RAY_MAX. Writes the closest hit into CELL_HIT ([entity, fixture]) and CELL_HIT_DIST,
   * or -1 and Infinity
   * @private
   */
  static _checkCellEntities(cellIndex, excludeEntities = null, rayMask = 0xFFFFFFFF, excludeA = -1, excludeB = -1) {
    const ray = RAY;
    const rayLength = ray[RAY_LEN];
    const currentClosest = ray[RAY_MAX];
    const cellHit = CELL_HIT;
    cellHit[0] = -1;
    cellHit[1] = -1;
    CELL_HIT_DIST[0] = Infinity;

    const count = Grid.getCellCount(cellIndex);
    if (count === 0) {
      return;
    }

    const cellBase = Grid.getCellBase(cellIndex);
    const gridEntities = Grid._gridEntities;

    const active = Transform.active;
    const colliderActive = Collider.active;
    const cCollisionLayer = Collider.collisionLayer;
    const cCollisionMask = Collider.collisionMask;
    const category = QUERY_CATEGORY[0];

    let closestIndex = -1;
    let closestDist = currentClosest;
    let closestFi = -1;

    const useScalarExclude = excludeA >= 0 || excludeB >= 0;
    let excludeSet = null;
    let excludeArr = null;
    if (!useScalarExclude && excludeEntities) {
      if (excludeEntities instanceof Set) excludeSet = excludeEntities;
      else if (Array.isArray(excludeEntities)) excludeArr = excludeEntities;
    }

    const stamp = Ray._rayGenStamp;
    const gen = Ray._rayGen;

    for (let i = 0; i < count; i++) {
      const entityIndex = gridEntities[cellBase + i];

      if (stamp[entityIndex] === gen) continue;
      stamp[entityIndex] = gen;

      if (useScalarExclude) {
        if (entityIndex === excludeA || entityIndex === excludeB) continue;
      } else if (excludeSet) {
        if (excludeSet.has(entityIndex)) continue;
      } else if (excludeArr) {
        if (excludeArr.includes(entityIndex)) continue;
      }

      if (!active[entityIndex]) continue;
      if (!colliderActive[entityIndex]) continue;
      if (!((1 << (cCollisionLayer[entityIndex] & 31)) & rayMask)) continue;

      // Tighten shape maxDist to running closest so later candidates early-out
      ray[RAY_SHAPE_MAX] = closestDist < rayLength ? closestDist : rayLength;
      Ray._shapeRayDistance(entityIndex);
      const distance = SHAPE_DIST[0];

      // Track closest hit in this cell. A shape met at 0 holds the ray's start: passed over, as Box2D's closest cast does
      // (castAll lists it).
      if (distance > 0 && distance < closestDist && (cCollisionMask[entityIndex] & category) !== 0) {
        closestDist = distance;
        closestIndex = entityIndex;
        closestFi = Ray._lastFixtureIndex;
      }
    }

    cellHit[0] = closestIndex;
    cellHit[1] = closestFi;
    CELL_HIT_DIST[0] = closestDist;
  }
}

// The scene ends: its kernels (on its engine memory), their lane, its stamps, debug views and stats go with it.
onSceneResetStatics(Ray);
onSceneReset(() => {
  Ray.debugFlags = null;
  Ray.debugBuffer = null;
});
