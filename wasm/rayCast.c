/* Ray's casts (src/core/ray.js) in one call a ray: the closest collider on it (E-614, ray_cast), and whether any is between
   two entities (E-607, line_of_sight, which stops at the first). The walk over the spatial grid's cells, the filters and the
   exact tests are the JavaScript's, in doubles (tests/node/rayWasm.test.js holds them equal); a shape that holds the ray's
   start is met at 0 and passed over, as Box2D's closest cast does (N-679), and a trigger is met like any collider. Before
   the exact tests an f32x4 screen drops, four at a time, the circles and boxes of a cell that are clearly off the ray
   (rayScreen.h): in a crowd, most.
   Every column is a byte offset into the engine block, from the table (src/core/rayClient.js). */

enum {
  G_INV_CELL, G_INV_CELL_HIGH, /* a value, f64: 1 / the cell's size */
  G_CELL, G_CELL_HIGH,         /* a value, f64: the cell's size */
  G_SKIN_SLOP, G_SKIN_SLOP_HIGH, /* a value, f64: Box2D's linear slop (Ray._skinSlop) */
  G_COLS, G_ROWS, G_CELL_BYTES, ENTITIES, /* values */
  G_GRID, /* the grid's first cell: [count:u8, pad:3, ids × maxEntitiesPerCell] per cell (u16, u32 with wideIds) */
  T_ACTIVE, T_X, T_Y, T_ROT_C, T_ROT_S,
  C_ACTIVE, C_SHAPE, C_LAYER, C_OFF_X, C_OFF_Y, C_RADIUS, C_WIDTH, C_HEIGHT,
  C_POLY_COUNT, C_FIXTURE_COUNT, C_PVX, C_PVY, C_PNX, C_PNY,
  F_ACTIVE, F_NEXT, F_VERT_COUNT, F_VX, F_VY, F_NX, F_NY, F_HEAD, F_MAX,
  P_XY, P_BEGIN, P_COUNT, P_LOOP,
  C_MASK, /* Collider.collisionMask (N-689) */
  SLOT_COUNT
};

#include "rayShapes.h"
#include "rayScreen.h"

/* Math.min and Math.max: these give NaN if either is, as the JavaScript's do. */
#define MIN __builtin_wasm_min_f64
#define MAX __builtin_wasm_max_f64

/* A shape's distance along the ray. Negative or NaN: a miss, as one farther than `max` is. */

/* Ray._circleRayDistance. */
INLINE double circle_distance(const uint32_t *t, uint32_t e, ray_t r, double max) {
  double circleX = PTR(const float, T_X)[e];
  double circleY = PTR(const float, T_Y)[e];
  const double ox = or0(PTR(const float, C_OFF_X)[e]);
  const double oy = or0(PTR(const float, C_OFF_Y)[e]);
  if (ox != 0 || oy != 0) {
    const double c = PTR(const float, T_ROT_C)[e];
    const double s = PTR(const float, T_ROT_S)[e];
    circleX = circleX + c * ox - s * oy;
    circleY = circleY + s * ox + c * oy;
  }
  const double radius = PTR(const float, C_RADIUS)[e];
  const double toX = circleX - r.x;
  const double toY = circleY - r.y;
  const double far = max + radius;
  if (toX * toX + toY * toY > far * far) return -1;
  const double radiusSq = radius * radius;
  const double projection = toX * r.dx + toY * r.dy;
  /* Behind the ray, or holding its start: 0. */
  if (projection < 0) return toX * toX + toY * toY < radiusSq ? 0 : -1;
  const double distX = circleX - (r.x + r.dx * projection);
  const double distY = circleY - (r.y + r.dy * projection);
  const double distSq = distX * distX + distY * distY;
  if (distSq > radiusSq) return -1;
  const double distance = projection - __builtin_sqrt(radiusSq - distSq);
  return distance > max ? -1 : distance < 0 ? 0 : distance;
}

/* Ray._boxRayDistance: a turned box is straight for the ray turned back about its entity. */
INLINE double box_distance(const uint32_t *t, uint32_t e, ray_t r, double max) {
  const double c = PTR(const float, T_ROT_C)[e];
  const double x = PTR(const float, T_X)[e];
  const double y = PTR(const float, T_Y)[e];
  double rx = r.x, ry = r.y, dx = r.dx, dy = r.dy;
  if (c != 1) {
    const double s = PTR(const float, T_ROT_S)[e];
    const double relX = rx - x;
    const double relY = ry - y;
    rx = x + c * relX + s * relY;
    ry = y + c * relY - s * relX;
    dx = c * r.dx + s * r.dy;
    dy = c * r.dy - s * r.dx;
  }
  const double boxX = x + or0(PTR(const float, C_OFF_X)[e]);
  const double boxY = y + or0(PTR(const float, C_OFF_Y)[e]);
  const double halfW = (double)PTR(const float, C_WIDTH)[e] * 0.5;
  const double halfH = (double)PTR(const float, C_HEIGHT)[e] * 0.5;
  const double invX = dx != 0 ? 1 / dx : INF;
  const double invY = dy != 0 ? 1 / dy : INF;
  const double t1 = (boxX - halfW - rx) * invX;
  const double t2 = (boxX + halfW - rx) * invX;
  const double t3 = (boxY - halfH - ry) * invY;
  const double t4 = (boxY + halfH - ry) * invY;
  const double tmin = MAX(MIN(t1, t2), MIN(t3, t4));
  const double tmax = MIN(MAX(t1, t2), MAX(t3, t4));
  if (tmax < 0 || tmin > tmax) return -1;
  /* 0 from inside; NaN (a ray along an edge) a miss. */
  const double distance = tmin >= 0 ? tmin : tmax >= 0 ? 0 : -1;
  return distance > max ? -1 : distance;
}

/* rayCircleIntersect (src/util/utils.js) in a polygon's frame: a rounded polygon's corner. */
INLINE double corner_arc(double ox, double oy, double dx, double dy, double cx, double cy, double radius, double max) {
  const double toX = cx - ox;
  const double toY = cy - oy;
  const double toSq = toX * toX + toY * toY;
  const double far = max + radius;
  if (toSq > far * far) return -1;
  const double radiusSq = radius * radius;
  const double projection = toX * dx + toY * dy;
  if (projection < 0) return toSq < radiusSq ? 0 : -1;
  const double distX = cx - (ox + dx * projection);
  const double distY = cy - (oy + dy * projection);
  const double distSq = distX * distX + distY * distY;
  if (distSq > radiusSq) return -1;
  const double distance = projection - __builtin_sqrt(radiusSq - distSq);
  return distance > max ? -1 : distance < 0 ? 0 : distance;
}

/* roundedPolygonFromInside (tests/reference/roundedPolygonRay.mjs): a ray that starts inside the polygon with its sides moved out by the skin. */
static __attribute__((noinline)) double rounded_from_inside(double ox, double oy, double rdx, double rdy, const float *vx,
                                                            const float *vy, const float *nx, const float *ny,
                                                            uint32_t count, uint32_t base, double skin, double max) {
  double nearestSq = -1;
  for (uint32_t i = 0; i < count; i++) {
    const uint32_t i0 = base + i;
    const uint32_t i1 = base + (i + 1 < count ? i + 1 : 0);
    if ((ox - vx[i0]) * nx[i0] + (oy - vy[i0]) * ny[i0] <= 0) continue;
    const double ex = (double)vx[i1] - vx[i0];
    const double ey = (double)vy[i1] - vy[i0];
    const double lenSq = ex * ex + ey * ey;
    double u = lenSq > 0 ? ((ox - vx[i0]) * ex + (oy - vy[i0]) * ey) / lenSq : 0;
    u = u < 0 ? 0 : u > 1 ? 1 : u;
    const double px = ox - (vx[i0] + ex * u);
    const double py = oy - (vy[i0] + ey * u);
    const double dSq = px * px + py * py;
    if (nearestSq < 0 || dSq < nearestSq) nearestSq = dSq;
  }
  if (nearestSq <= skin * skin) return 0;
  double best = -1;
  for (uint32_t i = 0; i < count; i++) {
    const double d = corner_arc(ox, oy, rdx, rdy, vx[base + i], vy[base + i], skin, max);
    if (d >= 0 && (best < 0 || d < best)) best = d;
  }
  return best;
}

/* rayRoundedPolygonIntersect (tests/reference/roundedPolygonRay.mjs): a polygon with its skin (Box2D's polygon radius), skin > 0. */
INLINE double ray_rounded_polygon(const ray_t *r, double polyX, double polyY, double cs, double sn, const float *vx,
                                  const float *vy, const float *nx, const float *ny, uint32_t count, uint32_t base,
                                  double skin, double maxDist) {
  if (count < 3) return -1;
  const double dx = r->x - polyX;
  const double dy = r->y - polyY;
  const double ox = cs * dx + sn * dy;
  const double oy = -sn * dx + cs * dy;
  const double rdx = cs * r->dx + sn * r->dy;
  const double rdy = -sn * r->dx + cs * r->dy;
  double tEnter = 0;
  double tExit = maxDist;
  int32_t side = -1;
  for (uint32_t i = 0; i < count; i++) {
    const double nnx = nx[base + i];
    const double nny = ny[base + i];
    const double denom = rdx * nnx + rdy * nny;
    const double numer = (ox - vx[base + i]) * nnx + (oy - vy[base + i]) * nny - skin;
    if (denom > 1e-12) {
      const double tt = -numer / denom;
      if (tt < tExit) tExit = tt;
    } else if (denom < -1e-12) {
      const double tt = -numer / denom;
      if (tt > tEnter) {
        tEnter = tt;
        side = (int32_t)i;
      }
    } else if (numer > 0) {
      return -1;
    }
    if (tEnter > tExit) return -1;
  }
  if (side < 0) return rounded_from_inside(ox, oy, rdx, rdy, vx, vy, nx, ny, count, base, skin, maxDist);
  const uint32_t i0 = base + (uint32_t)side;
  const uint32_t i1 = base + ((uint32_t)side + 1 < count ? (uint32_t)side + 1 : 0);
  const double ex = (double)vx[i1] - vx[i0];
  const double ey = (double)vy[i1] - vy[i0];
  const double along = (ox + rdx * tEnter - vx[i0]) * ex + (oy + rdy * tEnter - vy[i0]) * ey;
  if (along >= 0 && along <= ex * ex + ey * ey) return tEnter;
  const uint32_t corner = along < 0 ? i0 : i1;
  return corner_arc(ox, oy, rdx, rdy, vx[corner], vy[corner], skin, maxDist);
}

/* A compound polygon for Ray (Ray._polygonRayDistance): the nearest piece met past the start, a piece that holds the start
   (0) only when no other is met, as Box2D's closest cast passes each shape met at 0; each piece with the entity's skin.
   Not rayShapes.h's compound_distance, which the bullets keep. */
static __attribute__((noinline)) double pieces_distance(const uint32_t *t, uint32_t e, double x, double y, double dx,
                                                        double dy, double polyX, double polyY, double c, double s,
                                                        double skin, double maxDist) {
  const uint8_t *active = PTR(const uint8_t, F_ACTIVE);
  const uint16_t *next = PTR(const uint16_t, F_NEXT);
  const uint8_t *vertCount = PTR(const uint8_t, F_VERT_COUNT);
  const float *vx = PTR(const float, F_VX);
  const float *vy = PTR(const float, F_VY);
  const float *nx = PTR(const float, F_NX);
  const float *ny = PTR(const float, F_NY);
  const uint32_t max = t[F_MAX];
  const ray_t r = { x, y, dx, dy, maxDist, 0, 0 };
  double best = -1;
  uint32_t fi = PTR(const uint16_t, F_HEAD)[e];
  for (uint32_t guard = 0; fi != 0xffff && guard < max; guard++) {
    if (active[fi] && vertCount[fi] >= 3) {
      const uint32_t base = fi * MAX_POLYGON_VERTICES;
      const double d = skin > 0
                           ? ray_rounded_polygon(&r, polyX, polyY, c, s, vx, vy, nx, ny, vertCount[fi], base, skin, maxDist)
                           : ray_polygon(&r, polyX, polyY, c, s, vx, vy, nx, ny, vertCount[fi], base, maxDist);
      if (d > 0 ? best <= 0 || d < best : d == 0 && best < 0) best = d;
    }
    fi = next[fi];
  }
  return best;
}

/* Ray._polygonRayDistance and Ray._chainRayDistance. Apart, and with the ray by value: the cells' loop compiles without
   them (rayShapes.h). */
static __attribute__((noinline)) double rare_distance(const uint32_t *t, uint32_t e, uint32_t shape, double x, double y,
                                                      double dx, double dy, double max) {
  const double ox = or0(PTR(const float, C_OFF_X)[e]);
  const double oy = or0(PTR(const float, C_OFF_Y)[e]);
  const double c = PTR(const float, T_ROT_C)[e];
  const double s = PTR(const float, T_ROT_S)[e];
  const double atX = (double)PTR(const float, T_X)[e] + c * ox - s * oy;
  const double atY = (double)PTR(const float, T_Y)[e] + s * ox + c * oy;
  if (shape == SHAPE_CHAIN) return chain_distance(t, e, x, y, dx, dy, atX, atY, c, s, max);
  /* The skin as Box2D's ray meets it: its linear slop inside, never less than the slop out (b2ShapeCast's target). */
  const double radius = PTR(const float, C_RADIUS)[e];
  const double slop = *(const double *)(t + G_SKIN_SLOP);
  const double skin = radius > 0 ? (radius - slop > slop ? radius - slop : slop) : 0;
  if (PTR(const uint16_t, C_FIXTURE_COUNT)[e] > 0 && t[F_ACTIVE]) {
    return pieces_distance(t, e, x, y, dx, dy, atX, atY, c, s, skin, max);
  }
  const ray_t r = { x, y, dx, dy, max, 0, 0 };
  if (skin > 0) {
    return ray_rounded_polygon(&r, atX, atY, c, s, PTR(const float, C_PVX), PTR(const float, C_PVY),
                               PTR(const float, C_PNX), PTR(const float, C_PNY), PTR(const uint8_t, C_POLY_COUNT)[e],
                               e * MAX_POLYGON_VERTICES, skin, max);
  }
  return ray_polygon(&r, atX, atY, c, s, PTR(const float, C_PVX), PTR(const float, C_PVY), PTR(const float, C_PNX),
                     PTR(const float, C_PNY), PTR(const uint8_t, C_POLY_COUNT)[e], e * MAX_POLYGON_VERTICES, max);
}

/* Entity e of a cell: its distance along the ray when it passes the filters (a and b left out), else a miss. */
INLINE double entity_distance(const uint32_t *t, uint32_t e, ray_t r, uint32_t a, uint32_t b, uint32_t mask, double max) {
  if (e == a || e == b) return -1;
  if (!PTR(const uint8_t, T_ACTIVE)[e]) return -1;
  if (!PTR(const uint8_t, C_ACTIVE)[e]) return -1;
  if (!((1u << (PTR(const uint8_t, C_LAYER)[e] & 31)) & mask)) return -1;
  const uint32_t shape = PTR(const uint8_t, C_SHAPE)[e];
  if (shape == SHAPE_CIRCLE) return circle_distance(t, e, r, max);
  if (shape == SHAPE_BOX) return box_distance(t, e, r, max);
  if (shape == SHAPE_POLYGON || shape == SHAPE_CHAIN) return rare_distance(t, e, shape, r.x, r.y, r.dx, r.dy, max);
  return -1;
}

/* The cell, of `count`, that holds `at`, held to the grid: a body outside the world rectangle is listed in the border cells
   its box is held to (the spatial workers'), so a ray outside the world walks the border cells along its way and meets it
   there, as Box2D's casts do (N-679). NaN is cell 0. */
INLINE int32_t cell_held(double at, double inv, int32_t count) {
  const double cell = __builtin_floor(at * inv);
  if (!(cell > 0)) return 0;
  return cell < count - 1 ? (int32_t)cell : count - 1;
}

/* Ray._traverseGrid: the ray from its start to (xTo, yTo), over the cells it crosses. Returns the closest entity on it
   nearer than *closest, and its distance there; -1 for none. With `any`, the first one found. N-689: a hit counts only when
   the target's collisionMask takes the query's category (Box2D's b2ShouldQueryCollide), tested on the hit: the mask is
   loaded only for a shape the ray meets. */
INLINE int32_t walk(const uint32_t *t, ray_t r, double xTo, double yTo, uint32_t a, uint32_t b, uint32_t mask,
                    uint32_t category, double *closest, const int wideIds, const int any) {
  /* The cell, the cell of the end, and how far along the ray the next column and row are. */
  const double inv = *(const double *)(t + G_INV_CELL);
  const double cell = *(const double *)(t + G_CELL);
  const int32_t cols = (int32_t)t[G_COLS];
  const int32_t rows = (int32_t)t[G_ROWS];
  int32_t cx = cell_held(r.x, inv, cols);
  int32_t cy = cell_held(r.y, inv, rows);
  const int32_t endX = cell_held(xTo, inv, cols);
  const int32_t endY = cell_held(yTo, inv, rows);
  const int32_t stepX = r.dx >= 0 ? 1 : -1;
  const int32_t stepY = r.dy >= 0 ? 1 : -1;
  /* The grid's last column and row the way the ray goes: from there on that axis has no next cell (infinity). */
  const int32_t lastX = stepX > 0 ? cols - 1 : 0;
  const int32_t lastY = stepY > 0 ? rows - 1 : 0;
  double nextX = INF, nextY = INF, deltaX = INF, deltaY = INF;
  if (r.dx != 0) {
    if (cx != lastX) nextX = __builtin_fabs(((stepX > 0 ? cx + 1 : cx) * cell - r.x) / r.dx);
    deltaX = cell / __builtin_fabs(r.dx);
  }
  if (r.dy != 0) {
    if (cy != lastY) nextY = __builtin_fabs(((stepY > 0 ? cy + 1 : cy) * cell - r.y) / r.dy);
    deltaY = cell / __builtin_fabs(r.dy);
  }

  /* How far a shape test looks: to the closest hit, never past the ray's end. */
  double limit = *closest < r.len ? *closest : r.len;
  const screen_columns_t columns = screen_columns(t);
  const screen_t screen = screen_ray(r.x, r.y, r.dx, r.dy, r.len);
  v128_t past = screen_past(&screen, limit);
  const uint8_t *grid = PTR(const uint8_t, G_GRID);
  const uint32_t *targetMask = PTR(const uint32_t, C_MASK);
  const uint32_t cellBytes = t[G_CELL_BYTES];
  int32_t hit = -1;

  for (;;) {
    const uint8_t *here = grid + (uintptr_t)((uint32_t)cy * (uint32_t)cols + (uint32_t)cx) * cellBytes;
    const uint32_t count = here[0];
    const uint16_t *ids16 = (const uint16_t *)(here + 4);
    const uint32_t *ids32 = (const uint32_t *)(here + 4);
#define ID(k) (wideIds ? ids32[k] : (uint32_t)ids16[k])
    /* Four at a time through the screen; the cell's last one to three go straight to the exact test, in a loop of their
       own: in one loop with the others, rays took 10 % more on ARM. */
    uint32_t k = 0;
    for (; k + 4 <= count; k += 4) {
      uint32_t kept = screen_kept(&columns, &screen, past, ID(k), ID(k + 1), ID(k + 2), ID(k + 3));
      for (; kept; kept &= kept - 1) {
        const uint32_t e = ID(k + (uint32_t)__builtin_ctz(kept));
        const double distance = entity_distance(t, e, r, a, b, mask, limit);
        /* A shape met at 0 holds the ray's start: passed over. */
        if (!(distance > 0 && distance < *closest)) continue;
        if (!(targetMask[e] & category)) continue;
        hit = (int32_t)e;
        if (any) return hit;
        *closest = limit = distance;
        past = screen_past(&screen, limit);
      }
    }
    for (; k < count; k++) {
      const uint32_t e = ID(k);
      const double distance = entity_distance(t, e, r, a, b, mask, limit);
      if (!(distance > 0 && distance < *closest)) continue;
      if (!(targetMask[e] & category)) continue;
      hit = (int32_t)e;
      if (any) return hit;
      *closest = limit = distance;
    }
#undef ID
    /* Every collider is in all the cells it covers: one farther on is past this cell's end. In the grid's last cell both
       ways the end is infinity: nothing past it. */
    if (*closest <= (nextX < nextY ? nextX : nextY)) return hit;
    if (cx == endX && cy == endY) return hit;
    if (nextX < nextY) {
      cx += stepX;
      nextX = cx == lastX ? INF : nextX + deltaX;
    } else {
      cy += stepY;
      nextY = cy == lastY ? INF : nextY + deltaY;
    }
  }
}

/* 1 when no collider crosses the segment from entity a to entity b (both left out), 0 when one does. */
INLINE int32_t sees(const uint32_t *t, uint32_t a, uint32_t b, uint32_t mask, uint32_t category, const int wideIds) {
  if (a >= t[ENTITIES] || b >= t[ENTITIES]) return 1;
  ray_t r = { PTR(const float, T_X)[a], PTR(const float, T_Y)[a], 0, 0, 0, 0, 0 };
  const double xTo = PTR(const float, T_X)[b];
  const double yTo = PTR(const float, T_Y)[b];
  const double wayX = xTo - r.x;
  const double wayY = yTo - r.y;
  const double lenSq = wayX * wayX + wayY * wayY;
  /* Two entities on one point see each other; so do two with no place (NaN, infinity), which nothing is between. */
  if (!(lenSq > 0 && lenSq < INF)) return 1;
  r.len = __builtin_sqrt(lenSq);
  r.dx = wayX / r.len;
  r.dy = wayY / r.len;
  /* No farther than the segment's length: the shape tests hold to it, inclusive, so a collider at the end blocks. */
  double closest = INF;
  return walk(t, r, xTo, yTo, a, b, mask, category, &closest, wideIds, 1) < 0;
}

/* The closest entity on the ray that its caller wrote in `lane`, eight doubles in the order of Ray's RAY (its start, its
   direction, its length, its end, and the distance a hit must be nearer than: infinity for none beyond the ray's length, which
   the shape tests hold to, inclusive), entities a and b left out (-1: none); -1
   when there is none. The hit's distance goes to the last of them. Each worker has a lane of its own. */
INLINE int32_t cast(const uint32_t *t, double *lane, uint32_t mask, uint32_t a, uint32_t b, uint32_t category,
                     const int wideIds) {
  const ray_t r = { lane[0], lane[1], lane[2], lane[3], lane[4], 0, 0 };
  double closest = lane[7];
  const int32_t hit = walk(t, r, lane[5], lane[6], a, b, mask, category, &closest, wideIds, 0);
  lane[7] = closest;
  return hit;
}

#define LINE_OF_SIGHT(name, wideIds)                                                                                   \
  __attribute__((export_name(#name))) int32_t name(uint32_t table, uint32_t a, uint32_t b, uint32_t mask,              \
                                                   uint32_t category) {                                                \
    return sees((const uint32_t *)(uintptr_t)table, a, b, mask, category, wideIds);                                    \
  }
#define RAY_CAST(name, wideIds)                                                                                        \
  __attribute__((export_name(#name))) int32_t name(uint32_t table, uint32_t lane, uint32_t mask, uint32_t a,           \
                                                   uint32_t b, uint32_t category) {                                    \
    return cast((const uint32_t *)(uintptr_t)table, (double *)(uintptr_t)lane, mask, a, b, category, wideIds);         \
  }

/* Each for the grid's entity ids of 16 bits, and of 32. */
LINE_OF_SIGHT(line_of_sight, 0)
LINE_OF_SIGHT(line_of_sight_u32, 1)
RAY_CAST(ray_cast, 0)
RAY_CAST(ray_cast_u32, 1)
