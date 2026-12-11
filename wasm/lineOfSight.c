/* Ray.hasLineOfSight (E-607, src/core/ray.js) in one call a ray: 1 when no collider crosses the segment from entity a to
   entity b (both left out), 0 at the first one that does. The walk over the spatial grid's cells, the filters and the
   exact tests are the JavaScript's, in doubles from float32 inputs (tests/reference/lineOfSightJs.mjs holds them equal);
   a ray that starts inside a circle or a polygon misses it, and a trigger blocks like any collider. Before them an f32x4
   screen drops, four at a time, the circles and boxes of a cell that are clearly off the segment: in a crowd, most.
   Every column is a byte offset into the engine block, from the table (src/core/lineOfSightClient.js). */

enum {
  G_INV_CELL, G_INV_CELL_HIGH, /* a value, f64: 1 / the cell's size */
  G_CELL, G_CELL_HIGH,         /* a value, f64: the cell's size */
  G_COLS, G_ROWS, G_CELL_BYTES, ENTITIES, /* values */
  G_GRID, /* the grid's first cell: [count:u8, pad:3, ids × maxEntitiesPerCell] per cell (u16, u32 with wideIds) */
  T_ACTIVE, T_X, T_Y, T_ROT_C, T_ROT_S,
  C_ACTIVE, C_SHAPE, C_LAYER, C_OFF_X, C_OFF_Y, C_RADIUS, C_WIDTH, C_HEIGHT,
  C_POLY_COUNT, C_FIXTURE_COUNT, C_PVX, C_PVY, C_PNX, C_PNY,
  F_ACTIVE, F_NEXT, F_VERT_COUNT, F_VX, F_VY, F_NX, F_NY, F_HEAD, F_MAX,
  P_XY, P_BEGIN, P_COUNT, P_LOOP,
  SLOT_COUNT
};

#include <wasm_simd128.h>
#include "rayShapes.h"

/* Math.min and Math.max: these give NaN if either is, as the JavaScript's do. */
#define MIN __builtin_wasm_min_f64
#define MAX __builtin_wasm_max_f64

/* A shape's distance along the ray (-1 or NaN: a miss) blocks the segment when it is inside it. */
INLINE int inside(double distance, double len) { return distance >= 0 && distance < len; }

/* Ray._circleRayDistance. */
INLINE int circle_blocks(const uint32_t *t, uint32_t e, ray_t r) {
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
  const double far = r.len + radius;
  if (toX * toX + toY * toY > far * far) return 0;
  const double radiusSq = radius * radius;
  const double projection = toX * r.dx + toY * r.dy;
  if (projection < 0) return 0;
  const double distX = circleX - (r.x + r.dx * projection);
  const double distY = circleY - (r.y + r.dy * projection);
  const double distSq = distX * distX + distY * distY;
  if (distSq > radiusSq) return 0;
  return inside(projection - __builtin_sqrt(radiusSq - distSq), r.len);
}

/* Ray._boxRayDistance: a turned box is straight for the ray turned back about its entity. */
INLINE int box_blocks(const uint32_t *t, uint32_t e, ray_t r) {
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
  if (tmax < 0 || tmin > tmax) return 0;
  return inside(tmin >= 0 ? tmin : tmax, r.len);
}

/* Ray._polygonRayDistance and Ray._chainRayDistance. Apart, and with the ray by value: the cells' loop compiles without
   them (rayShapes.h). */
static __attribute__((noinline)) int rare_blocks(const uint32_t *t, uint32_t e, uint32_t shape, double x, double y,
                                                 double dx, double dy, double len) {
  const double ox = or0(PTR(const float, C_OFF_X)[e]);
  const double oy = or0(PTR(const float, C_OFF_Y)[e]);
  const double c = PTR(const float, T_ROT_C)[e];
  const double s = PTR(const float, T_ROT_S)[e];
  const double atX = (double)PTR(const float, T_X)[e] + c * ox - s * oy;
  const double atY = (double)PTR(const float, T_Y)[e] + s * ox + c * oy;
  if (shape == SHAPE_CHAIN) return inside(chain_distance(t, e, x, y, dx, dy, atX, atY, c, s, len), len);
  if (PTR(const uint16_t, C_FIXTURE_COUNT)[e] > 0 && t[F_ACTIVE]) {
    return inside(compound_distance(t, e, x, y, dx, dy, atX, atY, c, s, len), len);
  }
  const ray_t r = { x, y, dx, dy, len, 0, 0 };
  return inside(ray_polygon(&r, atX, atY, c, s, PTR(const float, C_PVX), PTR(const float, C_PVY), PTR(const float, C_PNX),
                            PTR(const float, C_PNY), PTR(const uint8_t, C_POLY_COUNT)[e], e * MAX_POLYGON_VERTICES, len), len);
}

/* Whether entity e of a cell blocks the ray from a to b: the filters, then its shape's exact test. */
INLINE int blocks(const uint32_t *t, uint32_t e, ray_t r, uint32_t a, uint32_t b, uint32_t mask) {
  if (e == a || e == b) return 0;
  if (!PTR(const uint8_t, T_ACTIVE)[e]) return 0;
  if (!PTR(const uint8_t, C_ACTIVE)[e]) return 0;
  if (!((1u << (PTR(const uint8_t, C_LAYER)[e] & 31)) & mask)) return 0;
  const uint32_t shape = PTR(const uint8_t, C_SHAPE)[e];
  if (shape == SHAPE_CIRCLE) return circle_blocks(t, e, r);
  if (shape == SHAPE_BOX) return box_blocks(t, e, r);
  if (shape == SHAPE_POLYGON || shape == SHAPE_CHAIN) return rare_blocks(t, e, shape, r.x, r.y, r.dx, r.dy, r.len);
  return 0;
}

/* Ray._enterGrid: how far along its way a ray that starts outside the grid (0, 0)..(right, bottom) enters it; -1 when it
   ends before it or passes it by. */
static __attribute__((noinline)) double entry_distance(double x, double y, double dx, double dy, double len, double right,
                                                       double bottom) {
  double near = 0;
  double far = len;
  if (dx != 0) {
    near = MAX(near, (dx > 0 ? -x : right - x) / dx);
    far = MIN(far, (dx > 0 ? right - x : -x) / dx);
  } else if (x < 0 || x >= right) {
    return -1;
  }
  if (dy != 0) {
    near = MAX(near, (dy > 0 ? -y : bottom - y) / dy);
    far = MIN(far, (dy > 0 ? bottom - y : -y) / dy);
  } else if (y < 0 || y >= bottom) {
    return -1;
  }
  return near > far ? -1 : near;
}

/* The cell, of `count`, that holds `at`: held to the grid, at whose edge the rounding may fall on either side. */
INLINE int32_t cell_held(double at, double inv, int32_t count) {
  const double cell = __builtin_floor(at * inv);
  if (!(cell > 0)) return 0;
  return cell < count - 1 ? (int32_t)cell : count - 1;
}

/* An end cell can be anywhere: past an i32 it is the farthest one, which no walk reaches. */
INLINE int32_t cell_of(double at, double inv) { return __builtin_wasm_trunc_saturate_s_i32_f64(__builtin_floor(at * inv)); }

#define GATHER(col, e0, e1, e2, e3) \
  wasm_v128_load32_lane((col) + (e3), wasm_v128_load32_lane((col) + (e2), wasm_v128_load32_lane((col) + (e1), \
    wasm_v128_load32_zero((col) + (e0)), 1), 2), 3)

INLINE int32_t line_of_sight_walk(const uint32_t *t, uint32_t a, uint32_t b, uint32_t mask, const int wideIds) {
  if (a >= t[ENTITIES] || b >= t[ENTITIES]) return 1;
  const float *posX = PTR(const float, T_X);
  const float *posY = PTR(const float, T_Y);
  const double xTo = posX[b];
  const double yTo = posY[b];
  ray_t r = { posX[a], posY[a], 0, 0, 0, 0, 0 };
  const double wayX = xTo - r.x;
  const double wayY = yTo - r.y;
  const double lenSq = wayX * wayX + wayY * wayY;
  /* Two entities on one point see each other; so do two with no place (NaN, infinity), which nothing is between. */
  if (!(lenSq > 0 && lenSq < INF)) return 1;
  r.len = __builtin_sqrt(lenSq);
  r.dx = wayX / r.len;
  r.dy = wayY / r.len;

  /* The walk (Ray._traverseGrid): the cell, the cell of the end, and how far along the ray the next column and row are. */
  const double inv = *(const double *)(t + G_INV_CELL);
  const double cell = *(const double *)(t + G_CELL);
  const int32_t cols = (int32_t)t[G_COLS];
  const int32_t rows = (int32_t)t[G_ROWS];
  int32_t cx = cell_of(r.x, inv);
  int32_t cy = cell_of(r.y, inv);
  if ((uint32_t)cx >= (uint32_t)cols || (uint32_t)cy >= (uint32_t)rows) {
    const double near = entry_distance(r.x, r.y, r.dx, r.dy, r.len, cols * cell, rows * cell);
    if (near < 0) return 1;
    cx = cell_held(r.x + r.dx * near, inv, cols);
    cy = cell_held(r.y + r.dy * near, inv, rows);
  }
  const int32_t endX = cell_of(xTo, inv);
  const int32_t endY = cell_of(yTo, inv);
  const int32_t stepX = r.dx >= 0 ? 1 : -1;
  const int32_t stepY = r.dy >= 0 ? 1 : -1;
  double nextX = INF, nextY = INF, deltaX = INF, deltaY = INF;
  if (r.dx != 0) {
    nextX = __builtin_fabs(((stepX > 0 ? cx + 1 : cx) * cell - r.x) / r.dx);
    deltaX = cell / __builtin_fabs(r.dx);
  }
  if (r.dy != 0) {
    nextY = __builtin_fabs(((stepY > 0 ? cy + 1 : cy) * cell - r.y) / r.dy);
    deltaY = cell / __builtin_fabs(r.dy);
  }

  /* The screen. A shape that the segment meets has its centre within `reach` of it (a circle's radius, half a box's width
     plus half its height however it is turned, plus its offset), so it is off when its centre is farther than that to the
     side, before the start or past the end. It must never drop one that the exact test takes, at any place of a world of
     any size. The ray starts at a float32 point, so a centre's place from it is one float32 subtraction: its error is a
     share of that distance, not of the coordinates. That distance is at most len + reach for a shape that is met, and the
     products and sums below add up to four roundings (2^-24 each) of it: under 2.5e-7 * (len + reach). The slack covers
     the part of len, four times over, with 0.05 px for the exact test's own rounding; the direction shortened by 2^-16
     covers the part of reach, and a rotation whose cosine and sine are that far from a unit pair. */
  const float slack = 0.05f + (float)r.len * 1e-6f;
  const double SHORTER = 1 - 0x1p-16;
  const v128_t fromX = wasm_f32x4_splat((float)r.x);
  const v128_t fromY = wasm_f32x4_splat((float)r.y);
  const v128_t dirX = wasm_f32x4_splat((float)(r.dx * SHORTER));
  const v128_t dirY = wasm_f32x4_splat((float)(r.dy * SHORTER));
  const v128_t slacks = wasm_f32x4_splat(slack);
  const v128_t past = wasm_f32x4_splat((float)r.len + slack);
  const v128_t circles = wasm_i32x4_splat(SHAPE_CIRCLE);
  const uint8_t *shapes = PTR(const uint8_t, C_SHAPE);
  const float *radii = PTR(const float, C_RADIUS);
  const float *widths = PTR(const float, C_WIDTH);
  const float *heights = PTR(const float, C_HEIGHT);
  const float *offX = PTR(const float, C_OFF_X);
  const float *offY = PTR(const float, C_OFF_Y);
  const uint8_t *grid = PTR(const uint8_t, G_GRID);
  const uint32_t cellBytes = t[G_CELL_BYTES];

  for (;;) {
    const uint8_t *here = grid + (uintptr_t)((uint32_t)cy * (uint32_t)cols + (uint32_t)cx) * cellBytes;
    const uint32_t count = here[0];
    const uint16_t *ids16 = (const uint16_t *)(here + 4);
    const uint32_t *ids32 = (const uint32_t *)(here + 4);
#define ID(k) (wideIds ? ids32[k] : (uint32_t)ids16[k])
    uint32_t k = 0;
    for (; k + 4 <= count; k += 4) {
      const uint32_t e0 = ID(k), e1 = ID(k + 1), e2 = ID(k + 2), e3 = ID(k + 3);
      const v128_t kind = wasm_i32x4_make(shapes[e0], shapes[e1], shapes[e2], shapes[e3]);
      const v128_t circle = wasm_i32x4_eq(kind, circles);
      v128_t own = wasm_f32x4_abs(GATHER(radii, e0, e1, e2, e3));
      if (!wasm_i32x4_all_true(circle)) {
        const v128_t half = wasm_f32x4_mul(wasm_f32x4_add(wasm_f32x4_abs(GATHER(widths, e0, e1, e2, e3)),
                                                          wasm_f32x4_abs(GATHER(heights, e0, e1, e2, e3))),
                                           wasm_f32x4_splat(0.5f));
        own = wasm_v128_bitselect(own, half, circle);
      }
      const v128_t toX = wasm_f32x4_sub(GATHER(posX, e0, e1, e2, e3), fromX);
      const v128_t toY = wasm_f32x4_sub(GATHER(posY, e0, e1, e2, e3), fromY);
      const v128_t offset = wasm_f32x4_add(wasm_f32x4_abs(GATHER(offX, e0, e1, e2, e3)),
                                           wasm_f32x4_abs(GATHER(offY, e0, e1, e2, e3)));
      const v128_t reach = wasm_f32x4_add(wasm_f32x4_add(own, offset), slacks);
      const v128_t side = wasm_f32x4_abs(wasm_f32x4_sub(wasm_f32x4_mul(toX, dirY), wasm_f32x4_mul(toY, dirX)));
      const v128_t along = wasm_f32x4_add(wasm_f32x4_mul(toX, dirX), wasm_f32x4_mul(toY, dirY));
      const v128_t off = wasm_v128_or(wasm_f32x4_gt(side, reach),
                                      wasm_v128_or(wasm_f32x4_lt(along, wasm_f32x4_neg(reach)),
                                                   wasm_f32x4_gt(along, wasm_f32x4_add(past, reach))));
      /* Polygons and chains always take the exact test; a NaN is not off, so it does too. */
      const v128_t dropped = wasm_v128_andnot(off, wasm_i32x4_gt(kind, circles));
      uint32_t kept = 15u & ~(uint32_t)wasm_i32x4_bitmask(dropped);
      while (kept) {
        if (blocks(t, ID(k + (uint32_t)__builtin_ctz(kept)), r, a, b, mask)) return 0;
        kept &= kept - 1;
      }
    }
    for (; k < count; k++) {
      if (blocks(t, ID(k), r, a, b, mask)) return 0;
    }
#undef ID
    /* The segment ends in this cell. */
    if (r.len <= (nextX < nextY ? nextX : nextY)) return 1;
    if (cx == endX && cy == endY) return 1;
    /* A walk that leaves the grid does not come back to it. */
    if (nextX < nextY) {
      cx += stepX;
      if ((uint32_t)cx >= (uint32_t)cols) return 1;
      nextX += deltaX;
    } else {
      cy += stepY;
      if ((uint32_t)cy >= (uint32_t)rows) return 1;
      nextY += deltaY;
    }
  }
}

/* The grid's entity ids of 16 bits, and of 32. */
__attribute__((export_name("line_of_sight"))) int32_t line_of_sight(uint32_t table, uint32_t a, uint32_t b, uint32_t mask) {
  return line_of_sight_walk((const uint32_t *)(uintptr_t)table, a, b, mask, 0);
}
__attribute__((export_name("line_of_sight_u32"))) int32_t line_of_sight_u32(uint32_t table, uint32_t a, uint32_t b,
                                                                            uint32_t mask) {
  return line_of_sight_walk((const uint32_t *)(uintptr_t)table, a, b, mask, 1);
}
