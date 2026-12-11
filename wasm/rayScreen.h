/* A float32 screen before a ray's exact shape tests: of four entities of a cell, the ones the ray may meet. It only drops
   circles and boxes that are clearly off it, so the exact tests give the same answer with it or without. Its includer names,
   before the include, the column table's slots T_X, T_Y, C_SHAPE, C_RADIUS, C_WIDTH, C_HEIGHT, C_OFF_X and C_OFF_Y, and
   includes rayShapes.h. */
#include <wasm_simd128.h>

typedef struct {
  const float *x, *y, *radius, *width, *height, *offX, *offY;
  const uint8_t *shape;
} screen_columns_t;

INLINE screen_columns_t screen_columns(const uint32_t *t) {
  const screen_columns_t c = {
    PTR(const float, T_X), PTR(const float, T_Y), PTR(const float, C_RADIUS), PTR(const float, C_WIDTH),
    PTR(const float, C_HEIGHT), PTR(const float, C_OFF_X), PTR(const float, C_OFF_Y), PTR(const uint8_t, C_SHAPE),
  };
  return c;
}

typedef struct { v128_t fromX, fromY, dirX, dirY, slack; } screen_t;

/* A shape that the ray meets has its centre within `reach` of it (a circle's radius, half a box's width plus half its
   height however it is turned, plus its offset), so it is off when its centre is farther than that to the side, before the
   start or past the end. The screen must never drop one that the exact test takes, at any place of a world of any size.
   The ray's start is rounded to float32, and the slack has that rounding whole. A centre's place from it is one float32
   subtraction: its error is a share of that distance, not of the coordinates. That distance is at most len + reach for a
   shape that is met, and the products and sums below add up to four roundings (2^-24 each) of it: under
   2.5e-7 * (len + reach). The slack covers the part of len, four times over, with 0.05 px for the exact test's own
   rounding; the direction shortened by 2^-16 covers the part of reach, and a rotation or a direction that is that far from
   a unit pair. A direction farther from it than that (a game's own, castDir) drops nothing. */
INLINE screen_t screen_ray(double x, double y, double dx, double dy, double len) {
  const double SHORTER = 1 - 0x1p-16;
  const float fromX = (float)x;
  const float fromY = (float)y;
  const int unit = __builtin_fabs(dx * dx + dy * dy - 1) < 0x1p-17;
  const double slack = 0.05 + len * 1e-6 + __builtin_fabs(x - fromX) + __builtin_fabs(y - fromY);
  const screen_t s = {
    wasm_f32x4_splat(fromX), wasm_f32x4_splat(fromY), wasm_f32x4_splat((float)(dx * SHORTER)),
    wasm_f32x4_splat((float)(dy * SHORTER)), wasm_f32x4_splat(unit ? (float)slack : __builtin_inff()),
  };
  return s;
}

/* How far along the ray a shape's near side may be: `limit` is the farthest hit that counts. */
INLINE v128_t screen_past(const screen_t *s, double limit) { return wasm_f32x4_add(wasm_f32x4_splat((float)limit), s->slack); }

#define GATHER(col, e0, e1, e2, e3) \
  wasm_v128_load32_lane((col) + (e3), wasm_v128_load32_lane((col) + (e2), wasm_v128_load32_lane((col) + (e1), \
    wasm_v128_load32_zero((col) + (e0)), 1), 2), 3)

/* The ones to test exactly, a bit each. Polygons and chains always are; a NaN is not off, so it is too. */
INLINE uint32_t screen_kept(const screen_columns_t *c, const screen_t *s, v128_t past, uint32_t e0, uint32_t e1, uint32_t e2,
                            uint32_t e3) {
  const v128_t circles = wasm_i32x4_splat(SHAPE_CIRCLE);
  const v128_t kind = wasm_i32x4_make(c->shape[e0], c->shape[e1], c->shape[e2], c->shape[e3]);
  const v128_t circle = wasm_i32x4_eq(kind, circles);
  v128_t own = wasm_f32x4_abs(GATHER(c->radius, e0, e1, e2, e3));
  if (!wasm_i32x4_all_true(circle)) {
    const v128_t half = wasm_f32x4_mul(wasm_f32x4_add(wasm_f32x4_abs(GATHER(c->width, e0, e1, e2, e3)),
                                                      wasm_f32x4_abs(GATHER(c->height, e0, e1, e2, e3))),
                                       wasm_f32x4_splat(0.5f));
    own = wasm_v128_bitselect(own, half, circle);
  }
  const v128_t toX = wasm_f32x4_sub(GATHER(c->x, e0, e1, e2, e3), s->fromX);
  const v128_t toY = wasm_f32x4_sub(GATHER(c->y, e0, e1, e2, e3), s->fromY);
  const v128_t offset = wasm_f32x4_add(wasm_f32x4_abs(GATHER(c->offX, e0, e1, e2, e3)),
                                       wasm_f32x4_abs(GATHER(c->offY, e0, e1, e2, e3)));
  const v128_t reach = wasm_f32x4_add(wasm_f32x4_add(own, offset), s->slack);
  const v128_t side = wasm_f32x4_abs(wasm_f32x4_sub(wasm_f32x4_mul(toX, s->dirY), wasm_f32x4_mul(toY, s->dirX)));
  const v128_t along = wasm_f32x4_add(wasm_f32x4_mul(toX, s->dirX), wasm_f32x4_mul(toY, s->dirY));
  const v128_t off = wasm_v128_or(wasm_f32x4_gt(side, reach), wasm_v128_or(wasm_f32x4_lt(along, wasm_f32x4_neg(reach)),
                                                                           wasm_f32x4_gt(along, wasm_f32x4_add(past, reach))));
  return 15u & ~(uint32_t)wasm_i32x4_bitmask(wasm_v128_andnot(off, wasm_i32x4_gt(kind, circles)));
}
