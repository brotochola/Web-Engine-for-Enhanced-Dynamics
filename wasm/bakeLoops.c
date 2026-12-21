/* WS-9: two of the atlas bake's pixel loops (src/render/spriteMaps.js fixOutline and normalsFromHeight) on the atlas
   kernels' own memory (src/core/atlas/atlasKernels.js): the client (src/core/atlas/bakeLoops.js) copies a frame's heights
   and opaque bytes in and the result out. Each value is the JavaScript's: doubles from the float32 heights, the same
   operations in the same order, stored as a Float32Array stores them (tests/node/bakeLoopsKernel.test.js holds the two
   to the bytes of spriteMaps.js).

   Every pointer is a byte offset into the memory. Nothing is read or written past the frame's pixels. */
#include <stdint.h>
#include <wasm_simd128.h>

#define INLINE static inline __attribute__((always_inline))
#define AT(type, byte) ((type *)(uintptr_t)(byte))

/* -------------------------------------------------------------------------------------------------------- fixOutline */

/* fixOutlineAt: one pixel of the frame's border, its neighbours past the frame left out; 1 when it raised it. */
static uint32_t outline_at(float *height, const float *src, const uint8_t *opaque, int32_t w, int32_t h, int32_t x,
                           int32_t y, double step) {
  const int32_t p = y * w + x;
  if (!opaque[p]) return 0;
  double lowest = __builtin_inf();
  int any = 0;
  for (int32_t dy = -1; dy <= 1; dy++) {
    const int32_t yy = y + dy;
    if (yy < 0 || yy >= h) continue;
    for (int32_t dx = -1; dx <= 1; dx++) {
      const int32_t xx = x + dx;
      if ((dx == 0 && dy == 0) || xx < 0 || xx >= w) continue;
      const int32_t q = yy * w + xx;
      if (!opaque[q]) continue;
      any = 1;
      if ((double)src[q] < lowest) lowest = src[q];
    }
  }
  if (any && (double)src[p] < lowest - step) {
    height[p] = (float)lowest;
    return 1;
  }
  const int emptyAbove = y == 0 || !opaque[p - w];
  if (emptyAbove && y + 1 < h && opaque[p + w] && (double)src[p + w] > (double)src[p] + step) {
    height[p] = src[p + w];
    return 1;
  }
  return 0;
}

/* The border's pixels (first and last rows and columns): all of a frame 2 px wide or high. */
static uint32_t outline_border(float *height, const float *src, const uint8_t *opaque, int32_t w, int32_t h,
                               double s) {
  uint32_t raised = 0;
  for (int32_t x = 0; x < w; x++) raised += outline_at(height, src, opaque, w, h, x, 0, s);
  if (h > 1) for (int32_t x = 0; x < w; x++) raised += outline_at(height, src, opaque, w, h, x, h - 1, s);
  for (int32_t y = 1; y < h - 1; y++) {
    raised += outline_at(height, src, opaque, w, h, 0, y, s);
    if (w > 1) raised += outline_at(height, src, opaque, w, h, w - 1, y, s);
  }
  return raised;
}

/* An opaque inside pixel p (x in 1 .. w - 2, y in 1 .. h - 2): the JavaScript's loop body. */
INLINE uint32_t outline_inside(float *height, const float *src, const uint8_t *opaque, int32_t w, int32_t p, double s) {
  const int32_t a = p - w;
  const int32_t b = p + w;
  const double here = src[p];
  if (!((opaque[a] && (double)src[a] - s <= here) || (opaque[b] && (double)src[b] - s <= here) ||
        (opaque[p - 1] && (double)src[p - 1] - s <= here) || (opaque[p + 1] && (double)src[p + 1] - s <= here) ||
        (opaque[a - 1] && (double)src[a - 1] - s <= here) || (opaque[a + 1] && (double)src[a + 1] - s <= here) ||
        (opaque[b - 1] && (double)src[b - 1] - s <= here) || (opaque[b + 1] && (double)src[b + 1] - s <= here))) {
    double lowest = __builtin_inf();
    int any = 0;
#define LOWEST(q)                                 \
  if (opaque[q]) {                                \
    any = 1;                                      \
    if ((double)src[q] < lowest) lowest = src[q]; \
  }
    LOWEST(a - 1)
    LOWEST(a)
    LOWEST(a + 1)
    LOWEST(p - 1)
    LOWEST(p + 1)
    LOWEST(b - 1)
    LOWEST(b)
    LOWEST(b + 1)
#undef LOWEST
    if (any && here < lowest - s) {
      height[p] = (float)lowest;
      return 1;
    }
  }
  if (!opaque[a] && opaque[b] && (double)src[b] > here + s) {
    height[p] = src[b];
    return 1;
  }
  return 0;
}

/* The lanes (bits 0 to 3) whose byte of four is not 0. */
INLINE uint32_t nonzero4(const uint8_t *bytes) {
  const v128_t v = wasm_v128_load32_zero(bytes);
  return (uint32_t)wasm_i8x16_bitmask(wasm_i8x16_ne(v, wasm_i8x16_splat(0))) & 15u;
}

/* fixOutline: `height` (w·h floats) raised in place, `src` the kernel's copy of it, `opaque` w·h bytes; how many pixels
   it raised. The border first, then the inside four pixels of a row at a time: a pixel is left as it is when it is
   transparent, or when its upper neighbour is opaque and no more than `step` above it (the first raise is ruled out by
   that neighbour, the second by its being opaque: the common case inside a surface), tested in doubles as the
   JavaScript does; the others take the JavaScript's body. */
__attribute__((export_name("bake_fix_outline")))
uint32_t bake_fix_outline(uint32_t heightByte, uint32_t srcByte, uint32_t opaqueByte, int32_t w, int32_t h,
                          double step) {
  float *height = AT(float, heightByte);
  float *src = AT(float, srcByte);
  const uint8_t *opaque = AT(const uint8_t, opaqueByte);
  if (w <= 0 || h <= 0) return 0;
  __builtin_memcpy(src, height, (uint32_t)w * (uint32_t)h * 4u);
  const double s = step;
  uint32_t raised = outline_border(height, src, opaque, w, h, s);
  if (w < 3 || h < 3) return raised;
  const v128_t s2 = wasm_f64x2_splat(s);
  for (int32_t y = 1; y < h - 1; y++) {
    const int32_t row = y * w;
    int32_t x = 1;
    for (; x + 4 <= w - 1; x += 4) {
      const int32_t p = row + x;
      const uint32_t lanes = nonzero4(opaque + p);
      if (lanes == 0) continue;
      const v128_t here = wasm_v128_load(src + p);
      const v128_t up = wasm_v128_load(src + p - w);
      /* src[a] - s <= here, in doubles: lanes 0 and 1, then 2 and 3. */
      const v128_t lo = wasm_f64x2_le(wasm_f64x2_sub(wasm_f64x2_promote_low_f32x4(up), s2),
                                      wasm_f64x2_promote_low_f32x4(here));
      const v128_t hi = wasm_f64x2_le(
          wasm_f64x2_sub(wasm_f64x2_promote_low_f32x4(wasm_i32x4_shuffle(up, up, 2, 3, 2, 3)), s2),
          wasm_f64x2_promote_low_f32x4(wasm_i32x4_shuffle(here, here, 2, 3, 2, 3)));
      const uint32_t within = (uint32_t)wasm_i64x2_bitmask(lo) | ((uint32_t)wasm_i64x2_bitmask(hi) << 2);
      uint32_t work = lanes & ~(nonzero4(opaque + p - w) & within) & 15u;
      for (; work; work &= work - 1) raised += outline_inside(height, src, opaque, w, p + (int32_t)__builtin_ctz(work), s);
    }
    for (; x < w - 1; x++) {
      const int32_t p = row + x;
      if (opaque[p]) raised += outline_inside(height, src, opaque, w, p, s);
    }
  }
  return raised;
}

/* ------------------------------------------------------------------------------------------------- normalsFromHeight */

/* normalAt's neighbour: the pixel itself (`here`) past the frame or where transparent. */
INLINE double height_or_here(const float *height, const uint8_t *opaque, int32_t w, int32_t h, int32_t x, int32_t y,
                             double here) {
  if (x < 0 || y < 0 || x >= w || y >= h) return here;
  const int32_t q = y * w + x;
  return opaque[q] ? (double)height[q] : here;
}

/* The normal from the eight neighbours' heights (tl t tr / l r / bl b br): normalAt's sums in its order. */
INLINE void sobel(double tl, double t, double tr, double l, double r, double bl, double bc, double br, double k,
                  float *out) {
  const double gx = (tr + 2 * r + br - tl - 2 * l - bl) / 8;
  const double gy = (bl + 2 * bc + br - tl - 2 * t - tr) / 8;
  const double nx = -gx * k;
  const double ny = gy * k;
  const double len = __builtin_sqrt(nx * nx + ny * ny + 1);
  out[0] = (float)(nx / len);
  out[1] = (float)(ny / len);
  out[2] = (float)(1 / len);
}

/* A transparent pixel's normal: 0, 0, 0. */
INLINE void no_normal(float *out) {
  out[0] = 0;
  out[1] = 0;
  out[2] = 0;
}

/* normalAt: one pixel of the frame's border, a neighbour past the frame read as the pixel itself. */
static void normal_at(const float *height, const uint8_t *opaque, int32_t w, int32_t h, int32_t x, int32_t y, double k,
                      float *out) {
  const int32_t p = y * w + x;
  if (!opaque[p]) {
    no_normal(out + p * 3);
    return;
  }
  const double c = height[p];
#define H(dx, dy) height_or_here(height, opaque, w, h, x + (dx), y + (dy), c)
  sobel(H(-1, -1), H(0, -1), H(1, -1), H(-1, 0), H(1, 0), H(-1, 1), H(0, 1), H(1, 1), k, out + p * 3);
#undef H
}

/* An inside pixel, opaque or not: the JavaScript's loop body. */
INLINE void normal_inside(const float *height, const uint8_t *opaque, int32_t w, int32_t p, double k, float *out) {
  if (!opaque[p]) {
    no_normal(out + p * 3);
    return;
  }
  const double c = height[p];
  const int32_t a = p - w;
  const int32_t b = p + w;
#define N(q) (opaque[q] ? (double)height[q] : c)
  sobel(N(a - 1), N(a), N(a + 1), N(p - 1), N(p + 1), N(b - 1), N(b), N(b + 1), k, out + p * 3);
#undef N
}

/* All ones in the lanes (four 32-bit) whose byte of four is not 0. */
INLINE v128_t opaque4(const uint8_t *bytes) {
  const v128_t ne = wasm_i8x16_ne(wasm_v128_load32_zero(bytes), wasm_i8x16_splat(0));
  return wasm_i32x4_extend_low_i16x8(wasm_i16x8_extend_low_i8x16(ne));
}

/* Four pixels' neighbour at `q` (heights and opaque bytes at q .. q + 3): the height where opaque, else the pixel's. */
INLINE v128_t pick4(const float *height, const uint8_t *opaque, int32_t q, v128_t c) {
  return wasm_v128_bitselect(wasm_v128_load(height + q), c, opaque4(opaque + q));
}

/* The doubles of lanes 0, 1 (lo) and 2, 3 (hi) of four floats. */
INLINE v128_t lo2(v128_t v) { return wasm_f64x2_promote_low_f32x4(v); }
INLINE v128_t hi2(v128_t v) { return wasm_f64x2_promote_low_f32x4(wasm_i32x4_shuffle(v, v, 2, 3, 2, 3)); }

/* sobel on two pixels in doubles, the same operations in the same order (2·v as v + v and /8 as ·0.125: both exact). */
INLINE void sobel2(v128_t tl, v128_t t, v128_t tr, v128_t l, v128_t r, v128_t bl, v128_t bc, v128_t br, v128_t k,
                   v128_t *x, v128_t *y, v128_t *z) {
  const v128_t eighth = wasm_f64x2_splat(0.125);
  const v128_t one = wasm_f64x2_splat(1);
  const v128_t gx = wasm_f64x2_mul(
      wasm_f64x2_sub(wasm_f64x2_sub(wasm_f64x2_sub(wasm_f64x2_add(wasm_f64x2_add(tr, wasm_f64x2_add(r, r)), br), tl),
                                    wasm_f64x2_add(l, l)),
                     bl),
      eighth);
  const v128_t gy = wasm_f64x2_mul(
      wasm_f64x2_sub(wasm_f64x2_sub(wasm_f64x2_sub(wasm_f64x2_add(wasm_f64x2_add(bl, wasm_f64x2_add(bc, bc)), br), tl),
                                    wasm_f64x2_add(t, t)),
                     tr),
      eighth);
  const v128_t nx = wasm_f64x2_mul(wasm_f64x2_neg(gx), k);
  const v128_t ny = wasm_f64x2_mul(gy, k);
  const v128_t len = wasm_f64x2_sqrt(wasm_f64x2_add(wasm_f64x2_add(wasm_f64x2_mul(nx, nx), wasm_f64x2_mul(ny, ny)), one));
  *x = wasm_f64x2_div(nx, len);
  *y = wasm_f64x2_div(ny, len);
  *z = wasm_f64x2_div(one, len);
}

/* Two pairs of doubles as four floats. */
INLINE v128_t floats4(v128_t lo, v128_t hi) {
  return wasm_i32x4_shuffle(wasm_f32x4_demote_f64x2_zero(lo), wasm_f32x4_demote_f64x2_zero(hi), 0, 1, 4, 5);
}

/* normalsFromHeight: x, y, z a pixel into `out` (w·h·3 floats, every one written: 0 where transparent, as the
   JavaScript leaves it) from `height` and `opaque`. The border first, then the inside four pixels of a row at a time,
   two to a pair of doubles. */
__attribute__((export_name("bake_normals_from_height")))
void bake_normals_from_height(uint32_t heightByte, uint32_t opaqueByte, uint32_t outByte, int32_t w, int32_t h,
                              double strength) {
  const float *height = AT(const float, heightByte);
  const uint8_t *opaque = AT(const uint8_t, opaqueByte);
  float *out = AT(float, outByte);
  if (w <= 0 || h <= 0) return;
  const double k = strength;
  for (int32_t x = 0; x < w; x++) normal_at(height, opaque, w, h, x, 0, k, out);
  if (h > 1) for (int32_t x = 0; x < w; x++) normal_at(height, opaque, w, h, x, h - 1, k, out);
  for (int32_t y = 1; y < h - 1; y++) {
    normal_at(height, opaque, w, h, 0, y, k, out);
    if (w > 1) normal_at(height, opaque, w, h, w - 1, y, k, out);
  }
  if (w < 3 || h < 3) return;
  const v128_t k2 = wasm_f64x2_splat(k);
  for (int32_t y = 1; y < h - 1; y++) {
    const int32_t row = y * w;
    int32_t x = 1;
    for (; x + 4 <= w - 1; x += 4) {
      const int32_t p = row + x;
      const v128_t mine = opaque4(opaque + p);
      float *o = out + p * 3;
      if (!wasm_v128_any_true(mine)) {
        const v128_t zero = wasm_f32x4_splat(0);
        wasm_v128_store(o, zero);
        wasm_v128_store(o + 4, zero);
        wasm_v128_store(o + 8, zero);
        continue;
      }
      const int32_t a = p - w;
      const int32_t b = p + w;
      const v128_t c = wasm_v128_load(height + p);
      const v128_t tl = pick4(height, opaque, a - 1, c), t = pick4(height, opaque, a, c), tr = pick4(height, opaque, a + 1, c);
      const v128_t l = pick4(height, opaque, p - 1, c), r = pick4(height, opaque, p + 1, c);
      const v128_t bl = pick4(height, opaque, b - 1, c), bc = pick4(height, opaque, b, c), br = pick4(height, opaque, b + 1, c);
      v128_t xl, yl, zl, xh, yh, zh;
      sobel2(lo2(tl), lo2(t), lo2(tr), lo2(l), lo2(r), lo2(bl), lo2(bc), lo2(br), k2, &xl, &yl, &zl);
      sobel2(hi2(tl), hi2(t), hi2(tr), hi2(l), hi2(r), hi2(bl), hi2(bc), hi2(br), k2, &xh, &yh, &zh);
      const v128_t X = wasm_v128_and(floats4(xl, xh), mine);
      const v128_t Y = wasm_v128_and(floats4(yl, yh), mine);
      const v128_t Z = wasm_v128_and(floats4(zl, zh), mine);
      /* x0 y0 z0 x1 | y1 z1 x2 y2 | z2 x3 y3 z3 */
      wasm_v128_store(o, wasm_i32x4_shuffle(wasm_i32x4_shuffle(X, Y, 0, 4, 1, 5), Z, 0, 1, 4, 2));
      wasm_v128_store(o + 4, wasm_i32x4_shuffle(wasm_i32x4_shuffle(Y, Z, 1, 5, 2, 6), X, 0, 1, 6, 2));
      wasm_v128_store(o + 8, wasm_i32x4_shuffle(Z, wasm_i32x4_shuffle(X, Y, 3, 7, 3, 7), 2, 4, 5, 3));
    }
    for (; x < w - 1; x++) normal_inside(height, opaque, w, row + x, k, out);
  }
}
