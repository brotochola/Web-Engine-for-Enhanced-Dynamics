/* What the atlas needs to know of each frame's texels (E-605), in one pass over its sheet's pixels: the part that shows
   (the trim), what its alphas hold, how many are solid, its largest solid rectangle and its hash. Equal to the JavaScript
   it replaced (tests/reference/frameScan.mjs), value for value.

   A texel is a 32-bit word, its alpha the top byte, so one signed comparison tells the alphas apart: 1 to 127 are the
   words above 0x00ffffff, 128 to 254 those under 0xff000000. */
#include <stdint.h>
#include <wasm_simd128.h>

#define INLINE static inline __attribute__((always_inline))
/* No struct goes to one of these: it would pass through a stack, and a kernel has none. */
#define NOINLINE static __attribute__((noinline))
#define AT(type, byte) ((type *)(uintptr_t)(byte))

#define STEP 8
/* frameBase.js FRAME_SOFT and FRAME_HALF. */
#define SOFT 1u
#define HALF 2u

/* A frame in the pixels read; it may pass their edges, and what lies outside them is transparent. */
typedef struct { int32_t x, y, width, height; } Frame;

/* What is written of each (src/core/atlas/frameScan.js reads it). `trim` is from the frame's corner, its width 0 when
   nothing shows; `solid` is from the corner of the part packed: the trim, or the whole frame when nothing was cut. */
typedef struct {
  int32_t trimX, trimY, trimWidth, trimHeight;
  uint32_t kinds, solidTexels;
  int32_t solidX, solidY, solidWidth, solidHeight;
  uint32_t hash, unused;
} Scan;

/* The lanes whose alpha is over the threshold. */
INLINE v128_t shows4(const uint32_t *texels, v128_t threshold) {
  return wasm_i32x4_gt(wasm_u32x4_shr(wasm_v128_load(texels), 24), threshold);
}

INLINE uint32_t row_shows(const uint32_t *row, int32_t x0, int32_t x1, int32_t threshold) {
  const v128_t t = wasm_i32x4_splat(threshold);
  int32_t x = x0;
  for (; x + 4 <= x1; x += 4) if (wasm_v128_any_true(shows4(row + x, t))) return 1;
  for (; x < x1; x++) if ((int32_t)(row[x] >> 24) > threshold) return 1;
  return 0;
}

/* The box of the texels over the threshold between (x0, y0) and (x1, y1): each row is read only as far in as it can widen
   the box. The pixels have 32 bytes of room before and after. */
INLINE void trim(const uint32_t *pixels, uint32_t stride, int32_t x0, int32_t y0, int32_t x1, int32_t y1, int32_t threshold, Scan *out) {
  while (y0 < y1 && !row_shows(pixels + (uint32_t)y0 * stride, x0, x1, threshold)) y0++;
  while (y1 > y0 && !row_shows(pixels + (uint32_t)(y1 - 1) * stride, x0, x1, threshold)) y1--;
  if (y0 >= y1) {
    out->trimWidth = 0;
    return;
  }
  const v128_t t = wasm_i32x4_splat(threshold);
  int32_t left = x1;
  int32_t right = x0;
  for (int32_t y = y0; y < y1; y++) {
    const uint32_t *const row = pixels + (uint32_t)y * stride;
    for (int32_t x = x0; x < left; x += 4) {
      const uint32_t lanes = wasm_i32x4_bitmask(shows4(row + x, t));
      if (lanes == 0u) continue;
      const int32_t at = x + __builtin_ctz(lanes);
      if (at < left) left = at;
      break;
    }
    for (int32_t x = x1; x > right; x -= 4) {
      const uint32_t lanes = wasm_i32x4_bitmask(shows4(row + x - 4, t));
      if (lanes == 0u) continue;
      const int32_t end = x - 4 + 32 - __builtin_clz(lanes);
      if (end > right) right = end;
      break;
    }
  }
  out->trimX = left;
  out->trimY = y0;
  out->trimWidth = right - left;
  out->trimHeight = y1 - y0;
}

/* The largest rectangle under a row of columns' heights (the stack of a histogram's scan), kept in `out` when it is larger
   than the one there. `bottom` is the row after the last. */
NOINLINE void largest_under(uint16_t *run, int32_t width, int32_t bottom, int32_t *stack, Scan *out) {
  int32_t best = out->solidWidth * out->solidHeight;
  int32_t top = 0;
  run[width] = 0;
  for (int32_t x = 0; x <= width; x++) {
    const int32_t tall = run[x];
    while (top > 0 && run[stack[top - 1]] >= tall) {
      const int32_t height = run[stack[--top]];
      const int32_t left = top > 0 ? stack[top - 1] + 1 : 0;
      if (height * (x - left) > best) {
        best = height * (x - left);
        out->solidX = left;
        out->solidY = bottom - height;
        out->solidWidth = x - left;
        out->solidHeight = height;
      }
    }
    stack[top++] = x;
  }
}

/* The kinds, the solid texels and the largest solid rectangle of width x height texels. Each column's run of solid texels
   is kept, eight a step. A rectangle is looked for only where one can end for good and beat the best: at a row under which
   some run stops (a rectangle that goes on is larger further down), and whose runs together are more than the best. */
INLINE void scan_part(const uint32_t *texels, uint32_t stride, int32_t width, int32_t height, uint8_t *scratch, Scan *out) {
  uint16_t *run = AT(uint16_t, scratch);
  uint16_t *next = run + width + 2 * STEP;
  int32_t *const stack = AT(int32_t, next + width + 2 * STEP);
  for (int32_t x = 0; x < width; x += STEP) wasm_v128_store(run + x, wasm_i32x4_splat(0));
  const int32_t rest = width % STEP;
  const v128_t inLow = rest == 0 ? wasm_i32x4_splat(-1) : wasm_i32x4_lt(wasm_i32x4_const(0, 1, 2, 3), wasm_i32x4_splat(rest));
  const v128_t inHigh = rest == 0 ? wasm_i32x4_splat(-1) : wasm_i32x4_lt(wasm_i32x4_const(4, 5, 6, 7), wasm_i32x4_splat(rest));
  const v128_t clear = wasm_i32x4_splat(0x00ffffff);
  const v128_t solid = wasm_i32x4_splat((int32_t)0xff000000u);
  v128_t soft = wasm_i32x4_splat(0);
  v128_t half = wasm_i32x4_splat(0);
  uint32_t solids = 0;
  uint32_t area = 0; /* the runs together */
  for (int32_t y = 0; y < height; y++) {
    const uint32_t *const row = texels + (uint32_t)y * stride;
    v128_t stops = wasm_i32x4_splat(0);
    v128_t areas = wasm_i32x4_splat(0);
    for (int32_t x = 0; x < width; x += STEP) {
      v128_t a = wasm_v128_load(row + x);
      v128_t b = wasm_v128_load(row + x + 4);
      if (x + STEP > width) {
        a = wasm_v128_and(a, inLow);
        b = wasm_v128_and(b, inHigh);
      }
      soft = wasm_v128_or(soft, wasm_v128_or(wasm_i32x4_gt(a, clear), wasm_i32x4_gt(b, clear)));
      half = wasm_v128_or(half, wasm_v128_or(wasm_i32x4_lt(a, solid), wasm_i32x4_lt(b, solid)));
      const v128_t full = wasm_i16x8_narrow_i32x4(wasm_i32x4_eq(wasm_i32x4_shr(a, 24), wasm_i32x4_splat(-1)),
                                                  wasm_i32x4_eq(wasm_i32x4_shr(b, 24), wasm_i32x4_splat(-1)));
      solids += (uint32_t)__builtin_popcount(wasm_i16x8_bitmask(full));
      const v128_t before = wasm_v128_load(run + x);
      const v128_t after = wasm_v128_and(wasm_i16x8_sub(before, full), full);
      stops = wasm_v128_or(stops, wasm_v128_andnot(before, full));
      areas = wasm_i32x4_add(areas, wasm_u32x4_extadd_pairwise_u16x8(after));
      wasm_v128_store(next + x, after);
    }
    if (area > (uint32_t)(out->solidWidth * out->solidHeight) && wasm_v128_any_true(stops)) largest_under(run, width, y, stack, out);
    area = (uint32_t)(wasm_i32x4_extract_lane(areas, 0) + wasm_i32x4_extract_lane(areas, 1) + wasm_i32x4_extract_lane(areas, 2)
                      + wasm_i32x4_extract_lane(areas, 3));
    uint16_t *const was = run;
    run = next;
    next = was;
  }
  if (area > (uint32_t)(out->solidWidth * out->solidHeight)) largest_under(run, width, height, stack, out);
  out->kinds = (wasm_v128_any_true(soft) ? SOFT : 0u) | (wasm_v128_any_true(half) ? HALF : 0u);
  out->solidTexels = solids;
}

INLINE uint32_t turned(uint32_t v) { return (v << 13) | (v >> 19); }

/* atlasDedup.js hashTexels. */
INLINE uint32_t hash_texels(const uint32_t *texels, uint32_t stride, uint32_t width, uint32_t height) {
  uint32_t a = (width * 0x9e3779b1u) ^ height;
  uint32_t b = 0x27d4eb2fu;
  for (uint32_t y = 0; y < height; y++) {
    const uint32_t *const row = texels + y * stride;
    uint32_t x = 0;
    for (; x + 1u < width; x += 2u) {
      a = turned((a ^ row[x]) * 0x9e3779b1u);
      b = turned((b ^ row[x + 1u]) * 0x85ebca77u);
    }
    if (x < width) a = turned((a ^ row[x]) * 0xc2b2ae3du);
  }
  uint32_t hash = a ^ (b * 0x165667b1u);
  hash ^= hash >> 16;
  hash *= 0x85ebca6bu;
  hash ^= hash >> 13;
  hash *= 0xc2b2ae35u;
  return hash ^ (hash >> 16);
}

INLINE int32_t least(int32_t a, int32_t b) { return a < b ? a : b; }
INLINE int32_t most(int32_t a, int32_t b) { return a > b ? a : b; }

NOINLINE void scan_frame(const uint32_t *pixels, uint32_t stride, uint32_t rows, const Frame *f, Scan *out, int32_t threshold, uint8_t *scratch) {
  __builtin_memset(out, 0, sizeof(Scan));
  const int32_t x0 = most(f->x, 0);
  const int32_t y0 = most(f->y, 0);
  const int32_t x1 = least(f->x + f->width, (int32_t)stride);
  const int32_t y1 = least(f->y + f->height, (int32_t)rows);
  int32_t x = f->x;
  int32_t y = f->y;
  int32_t w = f->width;
  int32_t h = f->height;
  if (threshold >= 0 && x0 < x1 && y0 < y1) {
    trim(pixels, stride, x0, y0, x1, y1, threshold, out);
    if (out->trimWidth > 0) {
      if (out->trimWidth < w || out->trimHeight < h) {
        x = out->trimX;
        y = out->trimY;
        w = out->trimWidth;
        h = out->trimHeight;
      }
      out->trimX -= f->x;
      out->trimY -= f->y;
    }
    /* The packed part within the pixels read. */
    const int32_t left = most(x, 0);
    const int32_t top = most(y, 0);
    scan_part(pixels + (uint32_t)top * stride + left, stride, least(x + w, x1) - left, least(y + h, y1) - top, scratch, out);
    if (out->solidWidth > 0) {
      out->solidX += left - x;
      out->solidY += top - y;
    }
  }
  if (x >= 0 && y >= 0 && x + w <= (int32_t)stride && y + h <= (int32_t)rows && w > 0 && h > 0) {
    out->hash = hash_texels(pixels + (uint32_t)y * stride + x, stride, (uint32_t)w, (uint32_t)h);
  }
}

/* `count` frames of one sheet's pixels (`rows` of `stride` texels). Threshold: the alpha a texel must pass to show; -1 for
   no trim (the hash alone, of the whole frame). Scratch: 8 * (stride + 24) bytes, 16 aligned. */
__attribute__((export_name("atlas_scan_frames")))
void atlas_scan_frames(uint32_t pixels, uint32_t stride, uint32_t rows, uint32_t frames, uint32_t out, uint32_t count, int32_t threshold, uint32_t scratch) {
  for (uint32_t k = 0; k < count; k++) {
    scan_frame(AT(const uint32_t, pixels), stride, rows, AT(const Frame, frames) + k, AT(Scan, out) + k, threshold, AT(uint8_t, scratch));
  }
}
