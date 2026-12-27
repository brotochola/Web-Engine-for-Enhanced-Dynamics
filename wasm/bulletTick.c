/* The bullet tick (E-76 W19): BulletPool.tick (src/core/bulletPool.js) in one call per frame. Each live bullet moves,
   casts its step through the spatial grid against the colliders there (circle, box, polygon, compound polygon, chain),
   and either hits (an impact record, the bullet off and left where it hit, its slot on the returned list for the JS's
   returnToPool) or stays (the active list). A bullet that hits when the frame's impacts are full stays too, where it
   was: it hits a frame later (N-734). A step that starts inside a shape hits it there, at distance 0. A trigger is never
   hit, nor a collider of a layer that is not among the bullet's own (B_HITS, E-725). A bullet with B_PIERCE goes through
   as many as that before the one that stops it, an impact each, none twice (pierce_step). Every column is a byte offset
   into one shared memory, from the table: the bullets, Transform, Collider, its fixtures and chain points and the grid are
   in the engine block. A scene without a spatial grid passes one of no cells: its bullets only fly.
   Arithmetic as Ray's JS does it (src/core/ray.js, src/core/chainPoints.js): doubles from float32 inputs, each value
   stored as the typed array stores it; tests/reference/bulletTickJs.mjs is the same tick in JS, bit for bit. The shipped
   lean variant also comes in 32-bit forms (close-out group B): _ids32 when entity ids are 32-bit (the grid's ids and the
   owners), _slots32 past 65 535 bullets (the active list), _u32 both. */

/* The column table: BULLET_TICK_SLOTS in src/wasm/kernelTables.js, each slot's meaning written there. */
#include "gen/bulletTickTable.h"

#include "rayShapes.h"
#include "rayScreen.h"

/* Math.min and Math.max: NaN if either is, and -0 below +0. */
INLINE double js_min(double a, double b) {
  if (a != a || b != b) return __builtin_nan("");
  if (a == b) return __builtin_signbit(a) ? a : b;
  return a < b ? a : b;
}
INLINE double js_max(double a, double b) {
  if (a != a || b != b) return __builtin_nan("");
  if (a == b) return __builtin_signbit(a) ? b : a;
  return a > b ? a : b;
}

typedef struct {
  uint32_t *t;
  const uint8_t *tActive;
  const int32_t *life;
  const float *x, *y, *rotC, *rotS;
  const uint8_t *cActive, *cShape, *cLayer, *cTrigger;
  const float *offX, *offY, *radius, *width, *height;
  const uint8_t *polyCount;
  const uint16_t *fixtureCount;
  const float *pvx, *pvy, *pnx, *pny;
  const uint8_t *grid;
  uint32_t *stamp;
  uint32_t hits; /* the bullet's: the collision layers it hits, a bit each */
  double invCellSize, cellSize;
  int32_t gridCols, gridRows;
  uint32_t cellByteSize;
} world_t;

/* The columns of the table; the grid's numbers and the bullet's layers are the caller's. */
INLINE world_t world_of(uint32_t *t) {
  world_t w = { 0 };
  w.t = t;
  w.tActive = PTR(const uint8_t, T_ACTIVE);
  w.life = PTR(const int32_t, T_LIFE);
  w.x = PTR(const float, T_X);
  w.y = PTR(const float, T_Y);
  w.rotC = PTR(const float, T_ROT_C);
  w.rotS = PTR(const float, T_ROT_S);
  w.cActive = PTR(const uint8_t, C_ACTIVE);
  w.cShape = PTR(const uint8_t, C_SHAPE);
  w.cLayer = PTR(const uint8_t, C_LAYER);
  w.cTrigger = PTR(const uint8_t, C_TRIGGER);
  w.offX = PTR(const float, C_OFF_X);
  w.offY = PTR(const float, C_OFF_Y);
  w.radius = PTR(const float, C_RADIUS);
  w.width = PTR(const float, C_WIDTH);
  w.height = PTR(const float, C_HEIGHT);
  w.polyCount = PTR(const uint8_t, C_POLY_COUNT);
  w.fixtureCount = PTR(const uint16_t, C_FIXTURE_COUNT);
  w.pvx = PTR(const float, C_PVX);
  w.pvy = PTR(const float, C_PVY);
  w.pnx = PTR(const float, C_PNX);
  w.pny = PTR(const float, C_PNY);
  w.grid = PTR(const uint8_t, G_GRID);
  w.stamp = PTR(uint32_t, G_STAMP);
  return w;
}

/* _shapeRayDistance for one entity: the distance, or -1 for a miss. */
INLINE double shape_distance(const world_t *w, const ray_t *r, uint32_t e, double maxDist, const int hoist) {
  const uint32_t shape = w->cShape[e];
  if (shape == SHAPE_CIRCLE) {
    const double ox = or0(w->offX[e]);
    const double oy = or0(w->offY[e]);
    double circleX = (double)w->x[e] + ox;
    double circleY = (double)w->y[e] + oy;
    if ((ox != 0 || oy != 0) && w->rotC) {
      /* The offset turns with the body (Ray._circleRayDistance). */
      const double c = w->rotC[e];
      const double s = w->rotS[e];
      circleX = (double)w->x[e] + c * ox - s * oy;
      circleY = (double)w->y[e] + s * ox + c * oy;
    }
    const double radius = w->radius[e];
    const double toX = circleX - r->x;
    const double toY = circleY - r->y;
    const double distSq0 = toX * toX + toY * toY;
    const double maxPossible = maxDist + radius;
    if (distSq0 > maxPossible * maxPossible) return -1;
    const double radiusSq = radius * radius;
    const double projection = toX * r->dx + toY * r->dy;
    if (projection < 0) return distSq0 < radiusSq ? 0 : -1;
    const double closestX = r->x + r->dx * projection;
    const double closestY = r->y + r->dy * projection;
    const double distX = circleX - closestX;
    const double distY = circleY - closestY;
    const double distSq = distX * distX + distY * distY;
    if (distSq > radiusSq) return -1;
    const double distance = projection - __builtin_sqrt(radiusSq - distSq);
    if (distance > maxDist) return -1;
    return distance < 0 ? 0 : distance;
  }
  if (shape == SHAPE_BOX) {
    double rx = r->x, ry = r->y, dx = r->dx, dy = r->dy;
    double invDirX = hoist ? r->invX : (dx != 0 ? 1 / dx : INF);
    double invDirY = hoist ? r->invY : (dy != 0 ? 1 / dy : INF);
    const double c = w->rotC ? (double)w->rotC[e] : 1;
    if (c != 1) {
      /* A turned box: the ray turned back about the entity (Ray._boxRayDistance). */
      const double s = w->rotS[e];
      const double x = w->x[e];
      const double y = w->y[e];
      const double relX = rx - x;
      const double relY = ry - y;
      rx = x + c * relX + s * relY;
      ry = y + c * relY - s * relX;
      dx = c * r->dx + s * r->dy;
      dy = c * r->dy - s * r->dx;
      invDirX = dx != 0 ? 1 / dx : INF;
      invDirY = dy != 0 ? 1 / dy : INF;
    }
    const double boxX = (double)w->x[e] + or0(w->offX[e]);
    const double boxY = (double)w->y[e] + or0(w->offY[e]);
    const double halfW = (double)w->width[e] * 0.5;
    const double halfH = (double)w->height[e] * 0.5;
    const double minX = boxX - halfW;
    const double maxX = boxX + halfW;
    const double minY = boxY - halfH;
    const double maxY = boxY + halfH;
    const double t1 = (minX - rx) * invDirX;
    const double t2 = (maxX - rx) * invDirX;
    const double t3 = (minY - ry) * invDirY;
    const double t4 = (maxY - ry) * invDirY;
    const double tmin = js_max(js_min(t1, t2), js_min(t3, t4));
    const double tmax = js_min(js_max(t1, t2), js_max(t3, t4));
    if (tmax < 0 || tmin > tmax) return -1;
    if (tmin < 0) return 0;
    /* NaN (a ray along an edge) is returned, and is no hit. */
    if (tmin > maxDist) return -1;
    return tmin;
  }
  if (shape == SHAPE_POLYGON || shape == SHAPE_CHAIN) {
    const double ox = or0(w->offX[e]);
    const double oy = or0(w->offY[e]);
    const double c = w->rotC ? (double)w->rotC[e] : 1;
    const double s = w->rotS ? (double)w->rotS[e] : 0;
    const double entityX = (double)w->x[e] + c * ox - s * oy;
    const double entityY = (double)w->y[e] + s * ox + c * oy;
    if (shape == SHAPE_CHAIN) {
      return chain_distance(w->t, e, r->x, r->y, r->dx, r->dy, entityX, entityY, c, s, maxDist);
    }
    if (w->fixtureCount && w->fixtureCount[e] > 0 && w->t[F_ACTIVE]) {
      return compound_distance(w->t, e, r->x, r->y, r->dx, r->dy, entityX, entityY, c, s, maxDist);
    }
    return ray_polygon(r, entityX, entityY, c, s, w->pvx, w->pvy, w->pnx, w->pny, w->polyCount[e],
                       e * MAX_POLYGON_VERTICES, maxDist);
  }
  return -1;
}

/* Whether a bullet may hit entity e of a cell, before its shape. */
INLINE int can_hit(const world_t *w, uint32_t e, int32_t excludeA, uint32_t excludeLife) {
  /* The shooter, unless it died since: its slot may be another entity's by now. */
  if ((int32_t)e == excludeA && (uint16_t)w->life[e] == excludeLife) return 0;
  if (w->tActive[e] != 1) return 0; /* nor one whose despawn is running */
  if (!w->cActive[e]) return 0;
  return ((1u << (w->cLayer[e] & 31)) & w->hits) != 0;
}

/* Whom a bullet has gone through (pierce_step), who is not hit again: in this step, the first `n` impacts from `own`; before
   it, `before`, which is B_THROUGH and stays as it was until the step is over: the keys of the last seven, the last first,
   then a bit for each one before them that still held the bullet a step ago. Every cast of the step is from its start, where
   they may all be yet, however many more it goes through on the way. met: the bits of those found there. */
typedef struct {
  const float *own;
  int32_t n;
  const uint32_t *before;
  uint32_t *met;
} gone_t;

/* An entity in one of its lives: a slot used again is somebody else. Ids are of 20 bits, the life's low 12 above them.
   An atomic load, which stays before the loads of can_hit: a despawn takes the state away before it moves the life, so one
   that is dying is never taken for the next in its slot. */
INLINE uint32_t target_key(const world_t *w, uint32_t e) {
  return e | (uint32_t)__atomic_load_n(w->life + e, __ATOMIC_ACQUIRE) << 20;
}

/* How far ahead of a step's start the bits count, px. Whoever was gone through that long ago is behind the bullet or holds
   it, but the place where it waits is a float32: one that was entered there can be a hair ahead of it. */
#define A_HAIR 0.0625

/* Whether entity e, of that key, met at distance d, is one of them. The bits are for the big target that holds the bullet
   while it goes through many small ones, and for a heap of them all in one place. As the ids with the same last five bits
   share one, somebody never hit that comes over the bullet then can be flown through: 1 in 1 000, past the seventh that a
   bullet goes through, in a crowd that overlaps. */
INLINE int gone_through(const gone_t *g, uint32_t e, uint32_t key, double d) {
  for (int32_t k = 0; k < g->n; k++) {
    if ((uint32_t)g->own[k * 6] == e) return 1;
  }
  const v128_t it = wasm_i32x4_splat((int32_t)key);
  if (wasm_i32x4_bitmask(wasm_i32x4_eq(wasm_v128_load(g->before), it)) ||
      (wasm_i32x4_bitmask(wasm_i32x4_eq(wasm_v128_load(g->before + 4), it)) & 7)) {
    return 1;
  }
  const uint32_t bit = g->before[7] & 1u << (key & 31);
  if (!bit || d > A_HAIR) return 0;
  *g->met |= bit;
  return 1;
}

/* The entity hit nearer than `closest` in a cell (-1: none) and its distance, two doubles, by the float32 screen
   (rayScreen.h). through: whoever the bullet has gone through is left out. */
INLINE v128_t screened_cell(uint32_t *t, const uint8_t *cell, double x, double y, double dx, double dy, double len,
                            double closest, int32_t excludeA, uint32_t excludeLife, uint32_t hits, int32_t wideIds,
                            const int through, const gone_t *gone) {
  world_t w = world_of(t);
  w.hits = hits;
  const ray_t r = { x, y, dx, dy, len, dx != 0 ? 1 / dx : INF, dy != 0 ? 1 / dy : INF };
  const screen_columns_t columns = screen_columns(t);
  const screen_t screen = screen_ray(x, y, dx, dy, len);
  v128_t past = screen_past(&screen, closest);
  const uint32_t count = cell[0];
  int32_t hit = -1;
#define ID(k) (wideIds ? ((const uint32_t *)(cell + 4))[k] : (uint32_t)((const uint16_t *)(cell + 4))[k])
  for (uint32_t k = 0; k < count; k += 4) {
    /* Four at a time; the last one to three go straight to the exact test. */
    uint32_t kept = k + 4 <= count ? screen_kept(&columns, &screen, past, ID(k), ID(k + 1), ID(k + 2), ID(k + 3))
                                   : (1u << (count - k)) - 1;
    for (; kept; kept &= kept - 1) {
      const uint32_t e = ID(k + (uint32_t)__builtin_ctz(kept));
      const uint32_t key = through ? target_key(&w, e) : 0;
      if (!can_hit(&w, e, excludeA, excludeLife)) continue;
      const double d = shape_distance(&w, &r, e, closest, 1);
      /* A trigger blocks nothing: the bullet flies through it. */
      if (!(d >= 0 && d < closest) || w.cTrigger[e]) continue;
      if (through && gone_through(gone, e, key, d)) continue;
      hit = (int32_t)e;
      closest = d;
      past = screen_past(&screen, d);
    }
  }
#undef ID
  return wasm_f64x2_make(hit, closest);
}

/* A cell of four ids or more, the only one that the screen pays in. Apart, so a sparse world's cells compile without it. */
static __attribute__((noinline)) v128_t crowded_cell(uint32_t *t, const uint8_t *cell, double x, double y, double dx,
                                                      double dy, double len, double closest, int32_t excludeA,
                                                      uint32_t excludeLife, uint32_t hits, int32_t wideIds) {
  return screened_cell(t, cell, x, y, dx, dy, len, closest, excludeA, excludeLife, hits, wideIds, 0, 0);
}

/* The same for a bullet that has gone through somebody, a cell of any count. */
static __attribute__((noinline)) v128_t pierced_cell(uint32_t *t, const uint8_t *cell, double x, double y, double dx,
                                                     double dy, double len, double closest, int32_t excludeA,
                                                     uint32_t excludeLife, uint32_t hits, int32_t wideIds,
                                                     const float *own, int32_t n, const uint32_t *before,
                                                     uint32_t *met) {
  const gone_t gone = { own, n, before, met };
  return screened_cell(t, cell, x, y, dx, dy, len, closest, excludeA, excludeLife, hits, wideIds, 1, &gone);
}

/* _traverseGrid with _checkCellEntities: the closest hit's entity (-1 for none) and its distance in *dist. through: whoever
   is in `gone` is left out. */
INLINE int32_t cast(const world_t *w, const ray_t *r, int32_t excludeA, uint32_t excludeLife, double *dist,
                    const int hoist, const int wideIds, const int stamps, const int through, const gone_t *gone) {
  uint32_t gen = 0;
  if (stamps) {
    gen = w->t[G_GEN] + 1;
    /* Ray._beginRayGen's wrap: the stamps are cleared by the client before a call that would wrap. */
    if (gen == 0) gen = 1;
    w->t[G_GEN] = gen;
  }
  const double xTo = r->x + r->dx * r->len;
  const double yTo = r->y + r->dy * r->len;
  const double inv = w->invCellSize;
  const double cell = w->cellSize;
  const int32_t cols = w->gridCols;
  const int32_t rows = w->gridRows;
  const double fx = __builtin_floor(r->x * inv);
  const double fy = __builtin_floor(r->y * inv);
  const double ex = __builtin_floor(xTo * inv);
  const double ey = __builtin_floor(yTo * inv);
  const int32_t stepX = r->dx >= 0 ? 1 : -1;
  const int32_t stepY = r->dy >= 0 ? 1 : -1;
  double tMaxX = INF, tMaxY = INF, tDeltaX = INF, tDeltaY = INF;
  /* A step that stays in one cell looks for no border: no divisions. */
  if (fx != ex || fy != ey) {
    if (r->dx != 0) {
      const double nb = (stepX > 0 ? fx + 1 : fx) * cell;
      tMaxX = __builtin_fabs((nb - r->x) / r->dx);
      tDeltaX = cell / __builtin_fabs(r->dx);
    }
    if (r->dy != 0) {
      const double nb = (stepY > 0 ? fy + 1 : fy) * cell;
      tMaxY = __builtin_fabs((nb - r->y) / r->dy);
      tDeltaY = cell / __builtin_fabs(r->dy);
    }
  }
  /* The cell coordinates as doubles, as the JS keeps them (they can sit outside the grid, or past 2^31). */
  double cx = fx;
  double cy = fy;
  int32_t closestHit = -1;
  double closestDist = r->len;
  const int32_t maxSteps = cols + rows;
  int32_t steps = 0;
  while (steps++ < maxSteps) {
    if (cx >= 0 && cx < cols && cy >= 0 && cy < rows) {
      const uint32_t cellIndex = (uint32_t)cy * (uint32_t)cols + (uint32_t)cx;
      const uint8_t *c = w->grid + (uintptr_t)cellIndex * w->cellByteSize;
      const uint32_t count = c[0];
      const uint16_t *ids16 = (const uint16_t *)(c + 4);
      const uint32_t *ids32 = (const uint32_t *)(c + 4);
      int32_t cellHit = -1;
      double cellDist = closestDist;
      if (through) {
        if (count) {
          const v128_t found = pierced_cell(w->t, c, r->x, r->y, r->dx, r->dy, r->len, cellDist, excludeA, excludeLife,
                                            w->hits, wideIds, gone->own, gone->n, gone->before, gone->met);
          cellHit = (int32_t)wasm_f64x2_extract_lane(found, 0);
          cellDist = wasm_f64x2_extract_lane(found, 1);
        }
      } else if (count >= 4) {
        const v128_t found = crowded_cell(w->t, c, r->x, r->y, r->dx, r->dy, r->len, cellDist, excludeA, excludeLife,
                                          w->hits, wideIds);
        cellHit = (int32_t)wasm_f64x2_extract_lane(found, 0);
        cellDist = wasm_f64x2_extract_lane(found, 1);
      } else {
        for (uint32_t k = 0; k < count; k++) {
          const uint32_t e = wideIds ? ids32[k] : (uint32_t)ids16[k];
          /* The stamps only skip a test: a repeated test gives the same distance, which is not closer. */
          if (stamps) {
            if (w->stamp[e] == gen) continue;
            w->stamp[e] = gen;
          }
          if (!can_hit(w, e, excludeA, excludeLife)) continue;
          const double shapeMax = cellDist < r->len ? cellDist : r->len;
          const double d = shape_distance(w, r, e, shapeMax, hoist);
          /* A trigger blocks nothing: the bullet flies through it. */
          if (d >= 0 && d < cellDist && !w->cTrigger[e]) {
            cellDist = d;
            cellHit = (int32_t)e;
          }
        }
      }
      if (cellHit != -1) {
        closestHit = cellHit;
        closestDist = cellDist;
      }
    }
    if (closestDist <= (tMaxX < tMaxY ? tMaxX : tMaxY)) break;
    if (cx == ex && cy == ey) break;
    if (tMaxX < tMaxY) {
      cx += stepX;
      tMaxX += tDeltaX;
    } else {
      cy += stepY;
      tMaxY += tDeltaY;
    }
  }
  *dist = closestDist;
  return closestHit;
}

/* WS-3: a step that stays in one cell (cast's first and last cells, the same floors) that is empty or outside the grid.
   cast would test no entity on it and find nothing. Two thirds of bulletStormScene's steps. */
INLINE int quiet_step(const world_t *w, double x, double y, double dx, double dy, double len) {
  const double inv = w->invCellSize;
  const double fx = __builtin_floor(x * inv);
  const double fy = __builtin_floor(y * inv);
  if (fx != __builtin_floor((x + dx * len) * inv) || fy != __builtin_floor((y + dy * len) * inv)) return 0;
  if (!(fx >= 0 && fx < w->gridCols && fy >= 0 && fy < w->gridRows)) return 1;
  const uint32_t cellIndex = (uint32_t)fy * (uint32_t)w->gridCols + (uint32_t)fx;
  return w->grid[(uintptr_t)cellIndex * w->cellByteSize] == 0;
}

/* An impact record (O_IMPACTS), as onGotShot is told of it (src/util/impactRing.js): whom, the damage, where, who shot (-1:
   nobody, or somebody who died since), and the shooter's type under the low 16 bits of the target's life. That is its life
   now: read any later, an entity born in its slot meanwhile would be told of the hit. One whose despawn has begun since the
   cast is told a life that is over: its own may have moved by then, to that of the next in the slot. */
INLINE void write_impact(const world_t *w, float *o, int32_t hit, float damage, float x, float y, uint32_t owner,
                         uint32_t shooter, uint32_t ownerLife, const int wideIds) {
  const uint32_t nobody = wideIds ? 0xffffffffu : 0xffffu;
  uint32_t life = (uint32_t)__atomic_load_n(w->life + hit, __ATOMIC_ACQUIRE);
  life -= w->tActive[hit] != 1;
  o[0] = (float)hit;
  o[1] = damage;
  o[2] = x;
  o[3] = y;
  o[4] = owner != nobody && (uint16_t)w->life[owner] == ownerLife ? (float)owner : -1;
  o[5] = (float)(shooter | (uint32_t)(uint16_t)life << 8);
}

/* What a bullet never goes through: a chain, and what the physics holds still (a static body, a collider with no body). */
INLINE int is_wall(const world_t *w, uint32_t e) {
  if (w->cShape[e] == SHAPE_CHAIN) return 1;
  uint32_t *t = w->t;
  if (!t[R_STATIC]) return 0; /* no physics: nothing says what stands still */
  return PTR(const uint8_t, R_STATIC)[e] || !PTR(const uint8_t, R_ACTIVE)[e];
}

/* B_PIERCE: how many the bullet can still go through, whether it has gone through somebody, and whether it waits for the
   room of an impact (while B_PREV is where it is: one that has moved since waits no more). */
enum { PIERCE_LEFT = 0xff, PIERCED = 0x100, WAITS = 0x200 };
enum { NOT_CAST = -2 };
#define NOBODY 0xffffffffu

/* The step of a bullet that goes through what it hits, from `hit`, the nearest on its way, at `distance`: an impact for each
   target, nearest first, until a wall or the one that stops it (the bullet is off, there), or nobody else is on the way (it
   flies on). With no room left for an impact it waits at the last of the step's hits, or where it was. Every cast is of the
   whole step, so two targets at one distance are both hit, in the walk's order. `hit` NOT_CAST: nobody has looked who is
   there, for any bullet of a full frame. Scalars only, as the module has no stack. Returns the frame's impacts so far. */
static __attribute__((noinline)) int32_t pierce_step(uint32_t *t, uint32_t i, double dt, double invCellSize,
                                                     double cellSize, int32_t gridCols, int32_t gridRows,
                                                     uint32_t cellByteSize, int32_t impactWrite, int32_t impactCap,
                                                     int32_t hit, double distance, int32_t wideIds) {
  float *x = PTR(float, B_X) + i;
  float *y = PTR(float, B_Y) + i;
  uint16_t *pierce = PTR(uint16_t, B_PIERCE) + i;
  uint32_t *through = PTR(uint32_t, B_THROUGH) + i * 8;
  const double px = *x;
  const double py = *y;
  const double dx = (double)PTR(const float, B_VX)[i] * dt;
  const double dy = (double)PTR(const float, B_VY)[i] * dt;
  const double len = (double)PTR(const float, B_SPEED)[i] * dt;
  const double rdx = PTR(const float, B_ROT_C)[i];
  const double rdy = PTR(const float, B_ROT_S)[i];
  const float damage = PTR(const float, B_DAMAGE)[i];
  const uint32_t owner = wideIds ? PTR(const uint32_t, B_OWNER)[i] : (uint32_t)PTR(const uint16_t, B_OWNER)[i];
  const uint32_t shooter = PTR(const uint8_t, B_SHOOTER)[i];
  const uint32_t ownerLife = PTR(const uint16_t, B_OWNER_LIFE)[i];
  world_t w = world_of(t);
  w.hits = PTR(const uint32_t, B_HITS)[i];
  w.invCellSize = invCellSize;
  w.cellSize = cellSize;
  w.gridCols = gridCols;
  w.gridRows = gridRows;
  w.cellByteSize = cellByteSize;
  const ray_t r = { px, py, rdx, rdy, len, 0, 0 };
  float *impacts = PTR(float, O_IMPACTS);
  uint32_t state = *pierce & ~WAITS;
  if (!(state & PIERCED)) {
    wasm_v128_store(through, wasm_i32x4_splat((int32_t)NOBODY));
    wasm_v128_store(through + 4, wasm_i32x4_make((int32_t)NOBODY, (int32_t)NOBODY, (int32_t)NOBODY, 0));
  }
  /* B_THROUGH as it will be. */
  v128_t newer = wasm_v128_load(through);
  v128_t older = wasm_v128_load(through + 4);
  uint32_t bits = 0;
  gone_t gone = { impacts + impactWrite * 6, 0, through, PTR(uint32_t, RESULTS) + 5 };
  *gone.met = 0;
  double toX = px;
  double toY = py;
  /* The first is the common cast's, which leaves nobody out: it stands unless the bullet has gone through that one, or its
     despawn has begun since: its life has moved by then, and it would pass for the next in its slot. */
  int again = hit == NOT_CAST || gone_through(&gone, (uint32_t)hit, target_key(&w, (uint32_t)hit), distance) ||
              w.tActive[hit] != 1;
  for (;;) {
    if (again) hit = cast(&w, &r, (int32_t)owner, ownerLife, &distance, 1, wideIds, 0, 1, &gone);
    if (hit < 0) break;
    if (impactWrite >= impactCap) {
      state |= WAITS;
      break;
    }
    again = 1;
    const double tt = js_min(distance / len, 1);
    toX = px + dx * tt;
    toY = py + dy * tt;
    write_impact(&w, impacts + impactWrite * 6, hit, damage, (float)toX, (float)toY, owner, shooter, ownerLife, wideIds);
    impactWrite++;
    gone.n++;
    if (!(state & PIERCE_LEFT) || is_wall(&w, (uint32_t)hit)) {
      PTR(uint8_t, B_ACTIVE)[i] = 0;
      break;
    }
    state = (state - 1) | PIERCED;
    const uint32_t seventh = (uint32_t)wasm_i32x4_extract_lane(older, 2);
    if (seventh != NOBODY) bits |= 1u << (seventh & 31);
    older = wasm_i32x4_shuffle(newer, older, 3, 4, 5, 6);
    newer = wasm_i32x4_shuffle(wasm_i32x4_splat((int32_t)target_key(&w, (uint32_t)hit)), newer, 0, 4, 5, 6);
  }
  /* A bullet that flies on has seen who holds it still. One that waits has not: whoever stops it there hid the rest. */
  bits |= through[7] & (hit < 0 ? gone.met[0] : ~0u);
  wasm_v128_store(through, newer);
  wasm_v128_store(through + 4, wasm_i32x4_replace_lane(older, 3, (int32_t)bits));
  *pierce = (uint16_t)state;
  *x = (float)(hit < 0 ? px + dx : toX);
  *y = (float)(hit < 0 ? py + dy : toY);
  return impactWrite;
}

/* The tick's loop, over the pool's slots from i to count. dt is dtRatio / 60 as the JS computes it. hoist: the box test's
   reciprocals once per ray; stamps: skip an entity a ray already tested (Ray._rayGenStamp); quiet: a quiet step
   (quiet_step) casts nothing, without the ray's divisions (WS-3; the stamping variants keep their ray count). Every variant
   writes the same bytes. Returns where it stopped: count, or a bullet that goes through what it hits, with its hit in
   RESULTS, for tick to go on with (the call in here took the loop's registers: 4 to 16 % of every bullet's time); or the
   slot after the impact that filled the frame, whose rest is full_frame's. */
INLINE uint32_t walk(uint32_t *t, uint32_t i, uint32_t count, double dt, double invCellSize, double cellSize,
                     int32_t gridCols, int32_t gridRows, uint32_t cellByteSize, const int hoist, const int stamps,
                     const int wideIds, const int wideSlots, const int quiet) {
  uint8_t *active = PTR(uint8_t, B_ACTIVE);
  float *x = PTR(float, B_X);
  float *y = PTR(float, B_Y);
  float *prevX = PTR(float, B_PREV_X);
  float *prevY = PTR(float, B_PREV_Y);
  const float *vx = PTR(const float, B_VX);
  const float *vy = PTR(const float, B_VY);
  const float *speed = PTR(const float, B_SPEED);
  const float *rotC = PTR(const float, B_ROT_C);
  const float *rotS = PTR(const float, B_ROT_S);
  const float *damage = PTR(const float, B_DAMAGE);
  const uint16_t *owner16 = PTR(const uint16_t, B_OWNER);
  const uint32_t *owner32 = PTR(const uint32_t, B_OWNER);
  /* Read where the 16-bit tick always read it, so that tick compiles as it did. */
#define OWNER(i) (wideIds ? owner32[i] : (uint32_t)owner16[i])
  const uint8_t *shooter = PTR(const uint8_t, B_SHOOTER);
  const uint16_t *ownerLife = PTR(const uint16_t, B_OWNER_LIFE);
  const uint32_t *hits = PTR(const uint32_t, B_HITS);
  uint16_t *activeOut16 = PTR(uint16_t, O_ACTIVE);
  uint32_t *activeOut32 = PTR(uint32_t, O_ACTIVE);
  float *impacts = PTR(float, O_IMPACTS);
  uint32_t *returned = PTR(uint32_t, O_RETURNED);
  int32_t *res = PTR(int32_t, RESULTS);
  world_t w = world_of(t);
  w.invCellSize = invCellSize;
  w.cellSize = cellSize;
  w.gridCols = gridCols;
  w.gridRows = gridRows;
  w.cellByteSize = cellByteSize;
  int32_t activeWrite = res[0];
  int32_t impactWrite = res[1];
  const int32_t impactCap = res[2];
  int32_t back = res[3];
  for (; i < count; i++) {
    if (!active[i]) {
      /* Most of a pool is idle, in long runs: sixteen slots at a time. */
      if (!(i & 15) && i + 16 <= count && !wasm_v128_any_true(wasm_v128_load(active + i))) i += 15;
      continue;
    }
    const double px = x[i];
    const double py = y[i];
    const double dx = (double)vx[i] * dt;
    const double dy = (double)vy[i] * dt;
    const double len = (double)speed[i] * dt;
    int32_t hit = -1;
    double distance = INF;
    if (len > 1e-6) {
      const double rdx = rotC[i];
      const double rdy = rotS[i];
      if (!quiet || !quiet_step(&w, px, py, rdx, rdy, len)) {
        ray_t r = { px, py, rdx, rdy, len, 0, 0 };
        if (hoist) {
          r.invX = rdx != 0 ? 1 / rdx : INF;
          r.invY = rdy != 0 ? 1 / rdy : INF;
        }
        w.hits = hits[i];
        hit = cast(&w, &r, (int32_t)OWNER(i), ownerLife[i], &distance, hoist, wideIds, stamps, 0, 0);
      }
    }
    prevX[i] = (float)px;
    prevY[i] = (float)py;
    if (hit < 0) {
      x[i] = (float)(px + dx);
      y[i] = (float)(py + dy);
    } else if (impactCap > 0 && (PTR(const uint16_t, B_PIERCE)[i] & (PIERCE_LEFT | PIERCED))) {
      res[4] = hit;
      *(double *)(res + 6) = distance;
      break;
    } else {
      const double tt = js_min(distance / len, 1);
      const float hitX = (float)(px + dx * tt);
      const float hitY = (float)(py + dy * tt);
      /* A cap of 0: nobody is told of a hit. */
      if (impactCap > 0) {
        write_impact(&w, impacts + impactWrite * 6, hit, damage[i], hitX, hitY, OWNER(i), shooter[i], ownerLife[i], wideIds);
        impactWrite++;
      }
      x[i] = hitX;
      y[i] = hitY;
      active[i] = 0;
      returned[back++] = i;
      if (impactCap > 0 && impactWrite == impactCap) {
        i++;
        break;
      }
      continue;
    }
    if (wideSlots) activeOut32[activeWrite++] = i;
    else activeOut16[activeWrite++] = (uint16_t)i;
  }
  res[0] = activeWrite;
  res[1] = impactWrite;
  res[3] = back;
  return i;
}

/* The rest of the pool, from slot i, once the frame's impacts are full: who hits waits where it is, and hits a frame later.
   One that waited already is not cast again while somebody is near its step, whoever that is by now: a volley past the cap
   would pay its casts in every frame of its wait. */
static __attribute__((noinline)) void full_frame(uint32_t *t, uint32_t i, uint32_t count, double dt, double invCellSize,
                                                 double cellSize, int32_t gridCols, int32_t gridRows,
                                                 uint32_t cellByteSize, int32_t wideIds, int32_t wideSlots) {
  const uint8_t *active = PTR(const uint8_t, B_ACTIVE);
  float *x = PTR(float, B_X);
  float *y = PTR(float, B_Y);
  float *prevX = PTR(float, B_PREV_X);
  float *prevY = PTR(float, B_PREV_Y);
  const uint16_t *pierce = PTR(const uint16_t, B_PIERCE);
  int32_t *res = PTR(int32_t, RESULTS);
  world_t w = { 0 }; /* the grid alone, for quiet_step */
  w.grid = PTR(const uint8_t, G_GRID);
  w.invCellSize = invCellSize;
  w.gridCols = gridCols;
  w.gridRows = gridRows;
  w.cellByteSize = cellByteSize;
  for (; i < count; i++) {
    if (!active[i]) continue;
    const int waited = (pierce[i] & WAITS) && prevX[i] == x[i] && prevY[i] == y[i];
    const double px = x[i];
    const double py = y[i];
    const double len = (double)PTR(const float, B_SPEED)[i] * dt;
    prevX[i] = (float)px;
    prevY[i] = (float)py;
    if (!(len > 1e-6) || quiet_step(&w, px, py, PTR(const float, B_ROT_C)[i], PTR(const float, B_ROT_S)[i], len)) {
      x[i] = (float)(px + (double)PTR(const float, B_VX)[i] * dt);
      y[i] = (float)(py + (double)PTR(const float, B_VY)[i] * dt);
    } else if (!waited) {
      pierce_step(t, i, dt, invCellSize, cellSize, gridCols, gridRows, cellByteSize, res[1], res[2], NOT_CAST, 0, wideIds);
    }
    if (wideSlots) PTR(uint32_t, O_ACTIVE)[res[0]++] = i;
    else PTR(uint16_t, O_ACTIVE)[res[0]++] = (uint16_t)i;
  }
}

/* The pool's first `count` slots, by `walk`, one of the forms below. */
typedef uint32_t walk_t(uint32_t *t, uint32_t i, uint32_t count, double dt, double invCellSize, double cellSize,
                        int32_t gridCols, int32_t gridRows, uint32_t cellByteSize);
INLINE void tick(uint32_t table, uint32_t count, double dt, double invCellSize, double cellSize, int32_t gridCols,
                 int32_t gridRows, uint32_t cellByteSize, walk_t *const walk, const int wideIds, const int wideSlots) {
  uint32_t *t = (uint32_t *)(uintptr_t)table;
  int32_t *res = PTR(int32_t, RESULTS);
  uint32_t i = 0;
  while ((i = walk(t, i, count, dt, invCellSize, cellSize, gridCols, gridRows, cellByteSize)) < count) {
    if (res[1] != res[2]) {
      res[1] = pierce_step(t, i, dt, invCellSize, cellSize, gridCols, gridRows, cellByteSize, res[1], res[2], res[4],
                           *(double *)(res + 6), wideIds);
      if (!PTR(const uint8_t, B_ACTIVE)[i]) PTR(uint32_t, O_RETURNED)[res[3]++] = i;
      else if (wideSlots) PTR(uint32_t, O_ACTIVE)[res[0]++] = i;
      else PTR(uint16_t, O_ACTIVE)[res[0]++] = (uint16_t)i;
      i++;
      if (res[1] != res[2]) continue;
    }
    full_frame(t, i, count, dt, invCellSize, cellSize, gridCols, gridRows, cellByteSize, wideIds, wideSlots);
    return;
  }
}

#define BULLET_TICK(name, hoist, stamps, wideIds, wideSlots, quiet)                                                \
  static __attribute__((noinline)) uint32_t name##_walk(uint32_t *t, uint32_t i, uint32_t count, double dt,        \
                                                        double invCellSize, double cellSize, int32_t gridCols,     \
                                                        int32_t gridRows, uint32_t cellByteSize) {                 \
    return walk(t, i, count, dt, invCellSize, cellSize, gridCols, gridRows, cellByteSize, hoist, stamps, wideIds,  \
                wideSlots, quiet);                                                                                 \
  }                                                                                                                \
  __attribute__((export_name(#name))) void name(uint32_t table, uint32_t count, double dt, double invCellSize,     \
                                                double cellSize, int32_t gridCols, int32_t gridRows,               \
                                                uint32_t cellByteSize) {                                           \
    tick(table, count, dt, invCellSize, cellSize, gridCols, gridRows, cellByteSize, name##_walk, wideIds,          \
         wideSlots);                                                                                               \
  }

/* The shipped tick (hoisted, no stamps, quiet steps cast nothing) and its 32-bit forms. The variants it beat (stamps, no
   hoist) are a test module, wasm/test/bulletTickVariants.c (N-303 CR-11). WS-3 (E-708): quiet steps four live slots at
   a time in lanes lost to this scalar test (Chrome, storm64: 699 against 771 ops/s; a test that stops at the first cell
   it leaves beats lanes that finish it). */
BULLET_TICK(bullet_tick_lean, 1, 0, 0, 0, 1)
BULLET_TICK(bullet_tick_lean_ids32, 1, 0, 1, 0, 1)
BULLET_TICK(bullet_tick_lean_slots32, 1, 0, 0, 1, 1)
BULLET_TICK(bullet_tick_lean_u32, 1, 0, 1, 1, 1)
