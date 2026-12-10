/* Particle list build (E-76 W13, E-80): buildActiveAndVisibleListBuffers and
   buildActiveAndVisibleListBuffersTurned (src/util/particleIntegrate.js) for the whole pool, with
   their arithmetic: each position widened to double and tested in double, as JS tests it, where the particle is
   drawn: `lift` screen px up the screen from its floor point for each px of its height (rise). The
   active column is read 16 slots at a time: a block with no live particle is skipped, a full block
   is tested two particles per operation (f64x2, the same doubles) and its flags and active indices
   are stored as vectors, and a partial block visits its live slots in order. Each list is u16
   [count, index, ...] and may hold one index past its count (the visible index is written before
   the test decides whether it counts). isItOnScreen is written for live particles only, as JS
   writes it. Pointers are byte offsets into the imported shared memory. */
#include <stdint.h>
#include <wasm_simd128.h>

#define INLINE static inline __attribute__((always_inline))

/* The 16-bit mask of the live slots in active[i .. i + 15]. */
INLINE uint32_t live_mask(const uint8_t *active, uint32_t i) {
  const v128_t a = wasm_v128_load(active + i);
  return wasm_i8x16_bitmask(wasm_i8x16_ne(a, wasm_i8x16_splat(0)));
}

/* CAMERA_TYPES.ZENITHAL: what emitZenithal leaves in viewMode, as preRenderEmit.c reads it. */
#define VIEW_ZENITHAL 1

/* The height particle k is drawn up by: none for a flat one, nor for a zenithal one (its height is its scale). */
INLINE float rise(const float *z, const uint8_t *flat, const uint8_t *view, uint32_t k) {
  return flat[k] || view[k] == VIEW_ZENITHAL ? 0.0f : z[k];
}

/* The 16-bit mask of the particles of the block at i that do not rise. A block is tested as a vector when all of it does
   or none of it: `rises` keeps its heights or clears them. One that mixes them goes particle by particle. */
INLINE uint32_t stay_mask(const uint8_t *flat, const uint8_t *view, uint32_t i) {
  const v128_t f = wasm_i8x16_ne(wasm_v128_load(flat + i), wasm_i8x16_splat(0));
  return wasm_i8x16_bitmask(wasm_v128_or(f, wasm_i8x16_eq(wasm_v128_load(view + i), wasm_i8x16_splat(VIEW_ZENITHAL))));
}

/* One live particle against the screen box. */
INLINE uint32_t on_box(const float *x, const float *y, float up, uint32_t k, double zoom, double offX, double offY,
                       double minX, double maxX, double minY, double maxY, double lift) {
  const double sx = (double)x[k] * zoom - offX;
  const double sy = (double)y[k] * zoom - offY - (double)up * lift;
  return (uint32_t)(sx > minX) & (uint32_t)(sx < maxX) & (uint32_t)(sy > minY) & (uint32_t)(sy < maxY);
}

/* One live particle in the turned view: (u, v) about the canvas centre against the view plus margin. */
INLINE uint32_t on_turned(const float *x, const float *y, float up, uint32_t k, double zoom, double offX, double offY,
                          double halfCw, double halfCh, double rc, double rs, double limW, double limH, double lift) {
  const double dx = (double)x[k] * zoom - offX - halfCw;
  const double dy = (double)y[k] * zoom - offY - halfCh;
  const double u = rc * dx - rs * dy;
  const double v = rs * dx + rc * dy - (double)up * lift;
  return (uint32_t)(u > -limW) & (uint32_t)(u < limW) & (uint32_t)(v > -limH) & (uint32_t)(v < limH);
}

/* The i32x4 lanes of two f64x2 masks (lanes 0 and 1 of each). */
INLINE v128_t narrow64(v128_t lo, v128_t hi) { return wasm_i32x4_shuffle(lo, hi, 0, 2, 4, 6); }

INLINE v128_t promote_hi(v128_t v) { return wasm_f64x2_promote_low_f32x4(wasm_i32x4_shuffle(v, v, 2, 3, 0, 1)); }

INLINE v128_t in_range(v128_t a, v128_t lo, v128_t hi) {
  return wasm_v128_and(wasm_f64x2_gt(a, lo), wasm_f64x2_lt(a, hi));
}

/* Four particles from k against the screen box: i32x4 lanes of 0 or -1. */
INLINE v128_t box_mask4(const float *x, const float *y, const float *z, uint32_t k, v128_t rises, v128_t zoom, v128_t offX, v128_t offY,
                        v128_t minX, v128_t maxX, v128_t minY, v128_t maxY, v128_t lift) {
  const v128_t x4 = wasm_v128_load(x + k), y4 = wasm_v128_load(y + k), z4 = wasm_v128_and(wasm_v128_load(z + k), rises);
  const v128_t sxl = wasm_f64x2_sub(wasm_f64x2_mul(wasm_f64x2_promote_low_f32x4(x4), zoom), offX);
  const v128_t sxh = wasm_f64x2_sub(wasm_f64x2_mul(promote_hi(x4), zoom), offX);
  const v128_t syl = wasm_f64x2_sub(wasm_f64x2_sub(wasm_f64x2_mul(wasm_f64x2_promote_low_f32x4(y4), zoom), offY),
                                    wasm_f64x2_mul(wasm_f64x2_promote_low_f32x4(z4), lift));
  const v128_t syh = wasm_f64x2_sub(wasm_f64x2_sub(wasm_f64x2_mul(promote_hi(y4), zoom), offY), wasm_f64x2_mul(promote_hi(z4), lift));
  return narrow64(wasm_v128_and(in_range(sxl, minX, maxX), in_range(syl, minY, maxY)),
                  wasm_v128_and(in_range(sxh, minX, maxX), in_range(syh, minY, maxY)));
}

/* Four particles from k in the turned view. */
INLINE v128_t turned_mask4(const float *x, const float *y, const float *z, uint32_t k, v128_t rises, v128_t zoom, v128_t offX, v128_t offY,
                           v128_t halfCw, v128_t halfCh, v128_t rc, v128_t rs, v128_t limW, v128_t limH,
                           v128_t nlimW, v128_t nlimH, v128_t lift) {
  const v128_t x4 = wasm_v128_load(x + k), y4 = wasm_v128_load(y + k), z4 = wasm_v128_and(wasm_v128_load(z + k), rises);
  v128_t m[2];
  for (int h = 0; h < 2; h++) {
    const v128_t xs = h ? promote_hi(x4) : wasm_f64x2_promote_low_f32x4(x4);
    const v128_t ys = h ? promote_hi(y4) : wasm_f64x2_promote_low_f32x4(y4);
    const v128_t zs = h ? promote_hi(z4) : wasm_f64x2_promote_low_f32x4(z4);
    const v128_t dx = wasm_f64x2_sub(wasm_f64x2_sub(wasm_f64x2_mul(xs, zoom), offX), halfCw);
    const v128_t dy = wasm_f64x2_sub(wasm_f64x2_sub(wasm_f64x2_mul(ys, zoom), offY), halfCh);
    const v128_t u = wasm_f64x2_sub(wasm_f64x2_mul(rc, dx), wasm_f64x2_mul(rs, dy));
    const v128_t v = wasm_f64x2_sub(wasm_f64x2_add(wasm_f64x2_mul(rs, dx), wasm_f64x2_mul(rc, dy)), wasm_f64x2_mul(zs, lift));
    m[h] = wasm_v128_and(in_range(u, nlimW, limW), in_range(v, nlimH, limH));
  }
  return narrow64(m[0], m[1]);
}

INLINE v128_t to_m16(v128_t a, v128_t b, v128_t c, v128_t d) {
  return wasm_i8x16_narrow_i16x8(wasm_i16x8_narrow_i32x4(a, b), wasm_i16x8_narrow_i32x4(c, d));
}

/* A full block's lists and flags from its 16-lane mask (bytes of 0 or -1). E-184: particles from one emitter sit at
   neighbouring slots and on screen together, so a block is often all on screen (its visible entries are its active
   ones, two stores) or all off (none); the per-lane write without a branch is for the blocks in between. */
INLINE void emit_full_block(uint32_t i, v128_t m16, uint8_t *on, uint16_t *al, uint16_t *vl, uint32_t *ac,
                            uint32_t *vc) {
  wasm_v128_store(on + i, wasm_v128_and(m16, wasm_i8x16_splat(1)));
  const v128_t base = wasm_i16x8_splat((int16_t)i);
  const v128_t lo = wasm_i16x8_add(base, wasm_i16x8_make(0, 1, 2, 3, 4, 5, 6, 7));
  const v128_t hi = wasm_i16x8_add(base, wasm_i16x8_make(8, 9, 10, 11, 12, 13, 14, 15));
  wasm_v128_store(al + 1 + *ac, lo);
  wasm_v128_store(al + 1 + *ac + 8, hi);
  *ac += 16;
  const uint32_t vm = wasm_i8x16_bitmask(m16);
  uint32_t c = *vc;
  if (vm == 0xffffu) {
    wasm_v128_store(vl + 1 + c, lo);
    wasm_v128_store(vl + 1 + c + 8, hi);
    c += 16;
  } else if (vm != 0) {
    for (uint32_t j = 0; j < 16; j++) {
      vl[1 + c] = (uint16_t)(i + j);
      c += (vm >> j) & 1u;
    }
  }
  *vc = c;
}

/* buildActiveAndVisibleListBuffers. Returns the active count; lists are u16 [count, ...]. */
__attribute__((export_name("build_lists")))
uint32_t build_lists(uint32_t activeByte, uint32_t xByte, uint32_t yByte, uint32_t zByte, uint32_t flatByte, uint32_t viewByte,
                     uint32_t onScreenByte, uint32_t n,
                     uint32_t activeListByte, uint32_t visibleListByte, double zoom, double offX, double offY,
                     double minX, double maxX, double minY, double maxY, double lift) {
  const uint8_t *active = (const uint8_t *)activeByte;
  const float *x = (const float *)xByte;
  const float *y = (const float *)yByte;
  const float *z = (const float *)zByte;
  const uint8_t *flat = (const uint8_t *)flatByte, *view = (const uint8_t *)viewByte;
  uint8_t *on = (uint8_t *)onScreenByte;
  uint16_t *al = (uint16_t *)activeListByte;
  uint16_t *vl = (uint16_t *)visibleListByte;
  const v128_t Z = wasm_f64x2_splat(zoom), OX = wasm_f64x2_splat(offX), OY = wasm_f64x2_splat(offY);
  const v128_t X0 = wasm_f64x2_splat(minX), X1 = wasm_f64x2_splat(maxX);
  const v128_t Y0 = wasm_f64x2_splat(minY), Y1 = wasm_f64x2_splat(maxY), L = wasm_f64x2_splat(lift);
  uint32_t ac = 0, vc = 0, i = 0;
  for (; i + 16 <= n; i += 16) {
    uint32_t mask = live_mask(active, i);
    if (mask == 0) continue;
    const uint32_t stays = stay_mask(flat, view, i);
    if (mask == 0xffff && (stays == 0 || stays == 0xffff)) {
      const v128_t R = wasm_i32x4_splat(stays ? 0 : -1);
      const v128_t m16 = to_m16(box_mask4(x, y, z, i, R, Z, OX, OY, X0, X1, Y0, Y1, L),
                                box_mask4(x, y, z, i + 4, R, Z, OX, OY, X0, X1, Y0, Y1, L),
                                box_mask4(x, y, z, i + 8, R, Z, OX, OY, X0, X1, Y0, Y1, L),
                                box_mask4(x, y, z, i + 12, R, Z, OX, OY, X0, X1, Y0, Y1, L));
      emit_full_block(i, m16, on, al, vl, &ac, &vc);
      continue;
    }
    do {
      const uint32_t k = i + (uint32_t)__builtin_ctz(mask);
      mask &= mask - 1;
      const uint32_t v = on_box(x, y, rise(z, flat, view, k), k, zoom, offX, offY, minX, maxX, minY, maxY, lift);
      al[1 + ac++] = (uint16_t)k;
      on[k] = (uint8_t)v;
      vl[1 + vc] = (uint16_t)k;
      vc += v;
    } while (mask);
  }
  for (; i < n; i++) {
    if (!active[i]) continue;
    const uint32_t v = on_box(x, y, rise(z, flat, view, i), i, zoom, offX, offY, minX, maxX, minY, maxY, lift);
    al[1 + ac++] = (uint16_t)i;
    on[i] = (uint8_t)v;
    vl[1 + vc] = (uint16_t)i;
    vc += v;
  }
  al[0] = (uint16_t)ac;
  vl[0] = (uint16_t)vc;
  return ac;
}

/* buildActiveAndVisibleListBuffersTurned: rc, rs, limW and limH as JS computes them. */
__attribute__((export_name("build_lists_turned")))
uint32_t build_lists_turned(uint32_t activeByte, uint32_t xByte, uint32_t yByte, uint32_t zByte, uint32_t flatByte, uint32_t viewByte,
                            uint32_t onScreenByte, uint32_t n,
                            uint32_t activeListByte, uint32_t visibleListByte, double zoom, double offX, double offY,
                            double halfCw, double halfCh, double rc, double rs, double limW, double limH, double lift) {
  const uint8_t *active = (const uint8_t *)activeByte;
  const float *x = (const float *)xByte;
  const float *y = (const float *)yByte;
  const float *z = (const float *)zByte;
  const uint8_t *flat = (const uint8_t *)flatByte, *view = (const uint8_t *)viewByte;
  uint8_t *on = (uint8_t *)onScreenByte;
  uint16_t *al = (uint16_t *)activeListByte;
  uint16_t *vl = (uint16_t *)visibleListByte;
  const v128_t Z = wasm_f64x2_splat(zoom), OX = wasm_f64x2_splat(offX), OY = wasm_f64x2_splat(offY);
  const v128_t HW = wasm_f64x2_splat(halfCw), HH = wasm_f64x2_splat(halfCh);
  const v128_t RC = wasm_f64x2_splat(rc), RS = wasm_f64x2_splat(rs);
  const v128_t LW = wasm_f64x2_splat(limW), LH = wasm_f64x2_splat(limH);
  const v128_t NW = wasm_f64x2_splat(-limW), NH = wasm_f64x2_splat(-limH), L = wasm_f64x2_splat(lift);
  uint32_t ac = 0, vc = 0, i = 0;
  for (; i + 16 <= n; i += 16) {
    uint32_t mask = live_mask(active, i);
    if (mask == 0) continue;
    const uint32_t stays = stay_mask(flat, view, i);
    if (mask == 0xffff && (stays == 0 || stays == 0xffff)) {
      const v128_t R = wasm_i32x4_splat(stays ? 0 : -1);
      const v128_t m16 = to_m16(turned_mask4(x, y, z, i, R, Z, OX, OY, HW, HH, RC, RS, LW, LH, NW, NH, L),
                                turned_mask4(x, y, z, i + 4, R, Z, OX, OY, HW, HH, RC, RS, LW, LH, NW, NH, L),
                                turned_mask4(x, y, z, i + 8, R, Z, OX, OY, HW, HH, RC, RS, LW, LH, NW, NH, L),
                                turned_mask4(x, y, z, i + 12, R, Z, OX, OY, HW, HH, RC, RS, LW, LH, NW, NH, L));
      emit_full_block(i, m16, on, al, vl, &ac, &vc);
      continue;
    }
    do {
      const uint32_t k = i + (uint32_t)__builtin_ctz(mask);
      mask &= mask - 1;
      const uint32_t v = on_turned(x, y, rise(z, flat, view, k), k, zoom, offX, offY, halfCw, halfCh, rc, rs, limW, limH, lift);
      al[1 + ac++] = (uint16_t)k;
      on[k] = (uint8_t)v;
      vl[1 + vc] = (uint16_t)k;
      vc += v;
    } while (mask);
  }
  for (; i < n; i++) {
    if (!active[i]) continue;
    const uint32_t v = on_turned(x, y, rise(z, flat, view, i), i, zoom, offX, offY, halfCw, halfCh, rc, rs, limW, limH, lift);
    al[1 + ac++] = (uint16_t)i;
    on[i] = (uint8_t)v;
    vl[1 + vc] = (uint16_t)i;
    vc += v;
  }
  al[0] = (uint16_t)ac;
  vl[0] = (uint16_t)vc;
  return ac;
}

/* buildActiveListBuffers (no camera yet): the active list only; the visible count is set to 0. */
__attribute__((export_name("build_active")))
uint32_t build_active(uint32_t activeByte, uint32_t n, uint32_t activeListByte, uint32_t visibleListByte) {
  const uint8_t *active = (const uint8_t *)activeByte;
  uint16_t *al = (uint16_t *)activeListByte;
  uint32_t ac = 0, i = 0;
  for (; i + 16 <= n; i += 16) {
    uint32_t mask = live_mask(active, i);
    while (mask) {
      al[1 + ac++] = (uint16_t)(i + (uint32_t)__builtin_ctz(mask));
      mask &= mask - 1;
    }
  }
  for (; i < n; i++) {
    if (active[i]) al[1 + ac++] = (uint16_t)i;
  }
  al[0] = (uint16_t)ac;
  ((uint16_t *)visibleListByte)[0] = 0;
  return ac;
}

/* The float32 builds (E-76 W13, the float32 pass; the client binds them when wasm.particleListsF32 is on):
   build_lists_f32x4 and build_lists_turned_f32x4 take build_lists' and build_lists_turned's arguments and
   write what they write: the same u16 lists [count, index, ...] (each may hold one index past its count), the
   same isItOnScreen bytes for live particles, nothing else. The active column is read 16 slots at a time as
   above, and an empty block is skipped. What changes is the screen test: the camera terms are rounded to
   float once per call and each position is tested in float32 (x * zoom - offX, and the turned view's
   rotation, in the JS order) where the double builds widen it to double; a full block takes four particles
   per f32x4 operation (the double builds take two per f64x2), a partial block and the tail one at a time with
   the same float operations. So a particle can only change sides when its double coordinate is within a few
   float32 steps of a bound of the box (the bound tests/node/particleListsF32.test.js states); the box has the
   cull margin around the view, so such a particle is drawn outside the canvas either way. */

/* The camera of one call, in float. */
typedef struct {
  float zoom, offX, offY, minX, maxX, minY, maxY, lift;
} BoxF32;

typedef struct {
  float zoom, offX, offY, halfCw, halfCh, rc, rs, limW, limH, lift;
} TurnedF32;

/* One particle against the screen box, in float32. */
INLINE uint32_t on_box_f32(const float *x, const float *y, float up, uint32_t k, BoxF32 c) {
  const float sx = x[k] * c.zoom - c.offX;
  const float sy = y[k] * c.zoom - c.offY - up * c.lift;
  return (uint32_t)(sx > c.minX) & (uint32_t)(sx < c.maxX) & (uint32_t)(sy > c.minY) & (uint32_t)(sy < c.maxY);
}

/* One particle in the turned view, in float32. */
INLINE uint32_t on_turned_f32(const float *x, const float *y, float up, uint32_t k, TurnedF32 c) {
  const float dx = x[k] * c.zoom - c.offX - c.halfCw;
  const float dy = y[k] * c.zoom - c.offY - c.halfCh;
  const float u = c.rc * dx - c.rs * dy;
  const float v = c.rs * dx + c.rc * dy - up * c.lift;
  return (uint32_t)(u > -c.limW) & (uint32_t)(u < c.limW) & (uint32_t)(v > -c.limH) & (uint32_t)(v < c.limH);
}

INLINE v128_t in_range_f32(v128_t a, v128_t lo, v128_t hi) {
  return wasm_v128_and(wasm_f32x4_gt(a, lo), wasm_f32x4_lt(a, hi));
}

/* Four particles from k against the screen box, in f32x4: i32x4 lanes of 0 or -1. */
INLINE v128_t box_mask4_f32(const float *x, const float *y, const float *z, uint32_t k, v128_t rises, v128_t zoom, v128_t offX, v128_t offY,
                            v128_t minX, v128_t maxX, v128_t minY, v128_t maxY, v128_t lift) {
  const v128_t sx = wasm_f32x4_sub(wasm_f32x4_mul(wasm_v128_load(x + k), zoom), offX);
  const v128_t sy = wasm_f32x4_sub(wasm_f32x4_sub(wasm_f32x4_mul(wasm_v128_load(y + k), zoom), offY),
                                   wasm_f32x4_mul(wasm_v128_and(wasm_v128_load(z + k), rises), lift));
  return wasm_v128_and(in_range_f32(sx, minX, maxX), in_range_f32(sy, minY, maxY));
}

/* Four particles from k in the turned view, in f32x4. */
INLINE v128_t turned_mask4_f32(const float *x, const float *y, const float *z, uint32_t k, v128_t rises, v128_t zoom, v128_t offX, v128_t offY,
                               v128_t halfCw, v128_t halfCh, v128_t rc, v128_t rs, v128_t limW, v128_t limH,
                               v128_t nlimW, v128_t nlimH, v128_t lift) {
  const v128_t dx = wasm_f32x4_sub(wasm_f32x4_sub(wasm_f32x4_mul(wasm_v128_load(x + k), zoom), offX), halfCw);
  const v128_t dy = wasm_f32x4_sub(wasm_f32x4_sub(wasm_f32x4_mul(wasm_v128_load(y + k), zoom), offY), halfCh);
  const v128_t u = wasm_f32x4_sub(wasm_f32x4_mul(rc, dx), wasm_f32x4_mul(rs, dy));
  const v128_t v = wasm_f32x4_sub(wasm_f32x4_add(wasm_f32x4_mul(rs, dx), wasm_f32x4_mul(rc, dy)),
                                  wasm_f32x4_mul(wasm_v128_and(wasm_v128_load(z + k), rises), lift));
  return wasm_v128_and(in_range_f32(u, nlimW, limW), in_range_f32(v, nlimH, limH));
}

/* build_lists with the screen test in float32. */
__attribute__((export_name("build_lists_f32x4")))
uint32_t build_lists_f32x4(uint32_t activeByte, uint32_t xByte, uint32_t yByte, uint32_t zByte, uint32_t flatByte, uint32_t viewByte,
                           uint32_t onScreenByte, uint32_t n,
                           uint32_t activeListByte, uint32_t visibleListByte, double zoom, double offX, double offY,
                           double minX, double maxX, double minY, double maxY, double lift) {
  const uint8_t *active = (const uint8_t *)activeByte;
  const float *x = (const float *)xByte;
  const float *y = (const float *)yByte;
  const float *z = (const float *)zByte;
  const uint8_t *flat = (const uint8_t *)flatByte, *view = (const uint8_t *)viewByte;
  uint8_t *on = (uint8_t *)onScreenByte;
  uint16_t *al = (uint16_t *)activeListByte;
  uint16_t *vl = (uint16_t *)visibleListByte;
  const BoxF32 c = { (float)zoom, (float)offX, (float)offY, (float)minX, (float)maxX, (float)minY, (float)maxY, (float)lift };
  const v128_t Z = wasm_f32x4_splat(c.zoom), OX = wasm_f32x4_splat(c.offX), OY = wasm_f32x4_splat(c.offY);
  const v128_t X0 = wasm_f32x4_splat(c.minX), X1 = wasm_f32x4_splat(c.maxX);
  const v128_t Y0 = wasm_f32x4_splat(c.minY), Y1 = wasm_f32x4_splat(c.maxY), L = wasm_f32x4_splat(c.lift);
  uint32_t ac = 0, vc = 0, i = 0;
  for (; i + 16 <= n; i += 16) {
    uint32_t mask = live_mask(active, i);
    if (mask == 0) continue;
    const uint32_t stays = stay_mask(flat, view, i);
    if (mask == 0xffff && (stays == 0 || stays == 0xffff)) {
      const v128_t R = wasm_i32x4_splat(stays ? 0 : -1);
      const v128_t m16 = to_m16(box_mask4_f32(x, y, z, i, R, Z, OX, OY, X0, X1, Y0, Y1, L),
                                box_mask4_f32(x, y, z, i + 4, R, Z, OX, OY, X0, X1, Y0, Y1, L),
                                box_mask4_f32(x, y, z, i + 8, R, Z, OX, OY, X0, X1, Y0, Y1, L),
                                box_mask4_f32(x, y, z, i + 12, R, Z, OX, OY, X0, X1, Y0, Y1, L));
      emit_full_block(i, m16, on, al, vl, &ac, &vc);
      continue;
    }
    do {
      const uint32_t k = i + (uint32_t)__builtin_ctz(mask);
      mask &= mask - 1;
      const uint32_t v = on_box_f32(x, y, rise(z, flat, view, k), k, c);
      al[1 + ac++] = (uint16_t)k;
      on[k] = (uint8_t)v;
      vl[1 + vc] = (uint16_t)k;
      vc += v;
    } while (mask);
  }
  for (; i < n; i++) {
    if (!active[i]) continue;
    const uint32_t v = on_box_f32(x, y, rise(z, flat, view, i), i, c);
    al[1 + ac++] = (uint16_t)i;
    on[i] = (uint8_t)v;
    vl[1 + vc] = (uint16_t)i;
    vc += v;
  }
  al[0] = (uint16_t)ac;
  vl[0] = (uint16_t)vc;
  return ac;
}

/* build_lists_turned with the screen test in float32. */
__attribute__((export_name("build_lists_turned_f32x4")))
uint32_t build_lists_turned_f32x4(uint32_t activeByte, uint32_t xByte, uint32_t yByte, uint32_t zByte, uint32_t flatByte, uint32_t viewByte,
                                  uint32_t onScreenByte, uint32_t n,
                                  uint32_t activeListByte, uint32_t visibleListByte, double zoom, double offX, double offY,
                                  double halfCw, double halfCh, double rc, double rs, double limW, double limH, double lift) {
  const uint8_t *active = (const uint8_t *)activeByte;
  const float *x = (const float *)xByte;
  const float *y = (const float *)yByte;
  const float *z = (const float *)zByte;
  const uint8_t *flat = (const uint8_t *)flatByte, *view = (const uint8_t *)viewByte;
  uint8_t *on = (uint8_t *)onScreenByte;
  uint16_t *al = (uint16_t *)activeListByte;
  uint16_t *vl = (uint16_t *)visibleListByte;
  const TurnedF32 c = { (float)zoom, (float)offX, (float)offY, (float)halfCw, (float)halfCh, (float)rc, (float)rs,
                        (float)limW, (float)limH, (float)lift };
  const v128_t Z = wasm_f32x4_splat(c.zoom), OX = wasm_f32x4_splat(c.offX), OY = wasm_f32x4_splat(c.offY);
  const v128_t HW = wasm_f32x4_splat(c.halfCw), HH = wasm_f32x4_splat(c.halfCh);
  const v128_t RC = wasm_f32x4_splat(c.rc), RS = wasm_f32x4_splat(c.rs);
  const v128_t LW = wasm_f32x4_splat(c.limW), LH = wasm_f32x4_splat(c.limH);
  const v128_t NW = wasm_f32x4_splat(-c.limW), NH = wasm_f32x4_splat(-c.limH), L = wasm_f32x4_splat(c.lift);
  uint32_t ac = 0, vc = 0, i = 0;
  for (; i + 16 <= n; i += 16) {
    uint32_t mask = live_mask(active, i);
    if (mask == 0) continue;
    const uint32_t stays = stay_mask(flat, view, i);
    if (mask == 0xffff && (stays == 0 || stays == 0xffff)) {
      const v128_t R = wasm_i32x4_splat(stays ? 0 : -1);
      const v128_t m16 = to_m16(turned_mask4_f32(x, y, z, i, R, Z, OX, OY, HW, HH, RC, RS, LW, LH, NW, NH, L),
                                turned_mask4_f32(x, y, z, i + 4, R, Z, OX, OY, HW, HH, RC, RS, LW, LH, NW, NH, L),
                                turned_mask4_f32(x, y, z, i + 8, R, Z, OX, OY, HW, HH, RC, RS, LW, LH, NW, NH, L),
                                turned_mask4_f32(x, y, z, i + 12, R, Z, OX, OY, HW, HH, RC, RS, LW, LH, NW, NH, L));
      emit_full_block(i, m16, on, al, vl, &ac, &vc);
      continue;
    }
    do {
      const uint32_t k = i + (uint32_t)__builtin_ctz(mask);
      mask &= mask - 1;
      const uint32_t v = on_turned_f32(x, y, rise(z, flat, view, k), k, c);
      al[1 + ac++] = (uint16_t)k;
      on[k] = (uint8_t)v;
      vl[1 + vc] = (uint16_t)k;
      vc += v;
    } while (mask);
  }
  for (; i < n; i++) {
    if (!active[i]) continue;
    const uint32_t v = on_turned_f32(x, y, rise(z, flat, view, i), i, c);
    al[1 + ac++] = (uint16_t)i;
    on[i] = (uint8_t)v;
    vl[1 + vc] = (uint16_t)i;
    vc += v;
  }
  al[0] = (uint16_t)ac;
  vl[0] = (uint16_t)vc;
  return ac;
}

/* E-129: the same builds for a pool past 65 535 slots, whose lists are u32 [count, index, ...] (the particle
   memory lays them out at 4 bytes a slot; the client binds these exports when it does). Copies of the 16-bit
   builds above with the list type widened: the same tests, the same writes, each list entry a uint32. A full
   block's 16 active indices go out as four i32x4 stores. */

/* A full block's lists and flags from its 16-lane mask, into u32 lists. */
INLINE void emit_full_block_u32(uint32_t i, v128_t m16, uint8_t *on, uint32_t *al, uint32_t *vl, uint32_t *ac,
                                uint32_t *vc) {
  wasm_v128_store(on + i, wasm_v128_and(m16, wasm_i8x16_splat(1)));
  const v128_t base = wasm_i32x4_splat((int32_t)i);
  const v128_t q0 = wasm_i32x4_add(base, wasm_i32x4_make(0, 1, 2, 3));
  const v128_t q1 = wasm_i32x4_add(base, wasm_i32x4_make(4, 5, 6, 7));
  const v128_t q2 = wasm_i32x4_add(base, wasm_i32x4_make(8, 9, 10, 11));
  const v128_t q3 = wasm_i32x4_add(base, wasm_i32x4_make(12, 13, 14, 15));
  uint32_t *a = al + 1 + *ac;
  wasm_v128_store(a, q0);
  wasm_v128_store(a + 4, q1);
  wasm_v128_store(a + 8, q2);
  wasm_v128_store(a + 12, q3);
  *ac += 16;
  const uint32_t vm = wasm_i8x16_bitmask(m16);
  uint32_t c = *vc;
  /* E-184: as emit_full_block, a block all on screen or all off without the per-lane loop. */
  if (vm == 0xffffu) {
    uint32_t *v = vl + 1 + c;
    wasm_v128_store(v, q0);
    wasm_v128_store(v + 4, q1);
    wasm_v128_store(v + 8, q2);
    wasm_v128_store(v + 12, q3);
    c += 16;
  } else if (vm != 0) {
    for (uint32_t j = 0; j < 16; j++) {
      vl[1 + c] = i + j;
      c += (vm >> j) & 1u;
    }
  }
  *vc = c;
}

/* build_lists into u32 lists. */
__attribute__((export_name("build_lists_u32")))
uint32_t build_lists_u32(uint32_t activeByte, uint32_t xByte, uint32_t yByte, uint32_t zByte, uint32_t flatByte, uint32_t viewByte,
                         uint32_t onScreenByte, uint32_t n,
                         uint32_t activeListByte, uint32_t visibleListByte, double zoom, double offX, double offY,
                         double minX, double maxX, double minY, double maxY, double lift) {
  const uint8_t *active = (const uint8_t *)activeByte;
  const float *x = (const float *)xByte;
  const float *y = (const float *)yByte;
  const float *z = (const float *)zByte;
  const uint8_t *flat = (const uint8_t *)flatByte, *view = (const uint8_t *)viewByte;
  uint8_t *on = (uint8_t *)onScreenByte;
  uint32_t *al = (uint32_t *)activeListByte;
  uint32_t *vl = (uint32_t *)visibleListByte;
  const v128_t Z = wasm_f64x2_splat(zoom), OX = wasm_f64x2_splat(offX), OY = wasm_f64x2_splat(offY);
  const v128_t X0 = wasm_f64x2_splat(minX), X1 = wasm_f64x2_splat(maxX);
  const v128_t Y0 = wasm_f64x2_splat(minY), Y1 = wasm_f64x2_splat(maxY), L = wasm_f64x2_splat(lift);
  uint32_t ac = 0, vc = 0, i = 0;
  for (; i + 16 <= n; i += 16) {
    uint32_t mask = live_mask(active, i);
    if (mask == 0) continue;
    const uint32_t stays = stay_mask(flat, view, i);
    if (mask == 0xffff && (stays == 0 || stays == 0xffff)) {
      const v128_t R = wasm_i32x4_splat(stays ? 0 : -1);
      const v128_t m16 = to_m16(box_mask4(x, y, z, i, R, Z, OX, OY, X0, X1, Y0, Y1, L),
                                box_mask4(x, y, z, i + 4, R, Z, OX, OY, X0, X1, Y0, Y1, L),
                                box_mask4(x, y, z, i + 8, R, Z, OX, OY, X0, X1, Y0, Y1, L),
                                box_mask4(x, y, z, i + 12, R, Z, OX, OY, X0, X1, Y0, Y1, L));
      emit_full_block_u32(i, m16, on, al, vl, &ac, &vc);
      continue;
    }
    do {
      const uint32_t k = i + (uint32_t)__builtin_ctz(mask);
      mask &= mask - 1;
      const uint32_t v = on_box(x, y, rise(z, flat, view, k), k, zoom, offX, offY, minX, maxX, minY, maxY, lift);
      al[1 + ac++] = k;
      on[k] = (uint8_t)v;
      vl[1 + vc] = k;
      vc += v;
    } while (mask);
  }
  for (; i < n; i++) {
    if (!active[i]) continue;
    const uint32_t v = on_box(x, y, rise(z, flat, view, i), i, zoom, offX, offY, minX, maxX, minY, maxY, lift);
    al[1 + ac++] = i;
    on[i] = (uint8_t)v;
    vl[1 + vc] = i;
    vc += v;
  }
  al[0] = ac;
  vl[0] = vc;
  return ac;
}

/* build_lists_turned into u32 lists. */
__attribute__((export_name("build_lists_turned_u32")))
uint32_t build_lists_turned_u32(uint32_t activeByte, uint32_t xByte, uint32_t yByte, uint32_t zByte, uint32_t flatByte, uint32_t viewByte,
                                uint32_t onScreenByte, uint32_t n,
                                uint32_t activeListByte, uint32_t visibleListByte, double zoom, double offX, double offY,
                                double halfCw, double halfCh, double rc, double rs, double limW, double limH, double lift) {
  const uint8_t *active = (const uint8_t *)activeByte;
  const float *x = (const float *)xByte;
  const float *y = (const float *)yByte;
  const float *z = (const float *)zByte;
  const uint8_t *flat = (const uint8_t *)flatByte, *view = (const uint8_t *)viewByte;
  uint8_t *on = (uint8_t *)onScreenByte;
  uint32_t *al = (uint32_t *)activeListByte;
  uint32_t *vl = (uint32_t *)visibleListByte;
  const v128_t Z = wasm_f64x2_splat(zoom), OX = wasm_f64x2_splat(offX), OY = wasm_f64x2_splat(offY);
  const v128_t HW = wasm_f64x2_splat(halfCw), HH = wasm_f64x2_splat(halfCh);
  const v128_t RC = wasm_f64x2_splat(rc), RS = wasm_f64x2_splat(rs);
  const v128_t LW = wasm_f64x2_splat(limW), LH = wasm_f64x2_splat(limH);
  const v128_t NW = wasm_f64x2_splat(-limW), NH = wasm_f64x2_splat(-limH), L = wasm_f64x2_splat(lift);
  uint32_t ac = 0, vc = 0, i = 0;
  for (; i + 16 <= n; i += 16) {
    uint32_t mask = live_mask(active, i);
    if (mask == 0) continue;
    const uint32_t stays = stay_mask(flat, view, i);
    if (mask == 0xffff && (stays == 0 || stays == 0xffff)) {
      const v128_t R = wasm_i32x4_splat(stays ? 0 : -1);
      const v128_t m16 = to_m16(turned_mask4(x, y, z, i, R, Z, OX, OY, HW, HH, RC, RS, LW, LH, NW, NH, L),
                                turned_mask4(x, y, z, i + 4, R, Z, OX, OY, HW, HH, RC, RS, LW, LH, NW, NH, L),
                                turned_mask4(x, y, z, i + 8, R, Z, OX, OY, HW, HH, RC, RS, LW, LH, NW, NH, L),
                                turned_mask4(x, y, z, i + 12, R, Z, OX, OY, HW, HH, RC, RS, LW, LH, NW, NH, L));
      emit_full_block_u32(i, m16, on, al, vl, &ac, &vc);
      continue;
    }
    do {
      const uint32_t k = i + (uint32_t)__builtin_ctz(mask);
      mask &= mask - 1;
      const uint32_t v = on_turned(x, y, rise(z, flat, view, k), k, zoom, offX, offY, halfCw, halfCh, rc, rs, limW, limH, lift);
      al[1 + ac++] = k;
      on[k] = (uint8_t)v;
      vl[1 + vc] = k;
      vc += v;
    } while (mask);
  }
  for (; i < n; i++) {
    if (!active[i]) continue;
    const uint32_t v = on_turned(x, y, rise(z, flat, view, i), i, zoom, offX, offY, halfCw, halfCh, rc, rs, limW, limH, lift);
    al[1 + ac++] = i;
    on[i] = (uint8_t)v;
    vl[1 + vc] = i;
    vc += v;
  }
  al[0] = ac;
  vl[0] = vc;
  return ac;
}

/* build_active into a u32 list. */
__attribute__((export_name("build_active_u32")))
uint32_t build_active_u32(uint32_t activeByte, uint32_t n, uint32_t activeListByte, uint32_t visibleListByte) {
  const uint8_t *active = (const uint8_t *)activeByte;
  uint32_t *al = (uint32_t *)activeListByte;
  uint32_t ac = 0, i = 0;
  for (; i + 16 <= n; i += 16) {
    uint32_t mask = live_mask(active, i);
    while (mask) {
      al[1 + ac++] = i + (uint32_t)__builtin_ctz(mask);
      mask &= mask - 1;
    }
  }
  for (; i < n; i++) {
    if (active[i]) al[1 + ac++] = i;
  }
  al[0] = ac;
  ((uint32_t *)visibleListByte)[0] = 0;
  return ac;
}

/* build_lists_f32x4 into u32 lists. */
__attribute__((export_name("build_lists_f32x4_u32")))
uint32_t build_lists_f32x4_u32(uint32_t activeByte, uint32_t xByte, uint32_t yByte, uint32_t zByte, uint32_t flatByte, uint32_t viewByte,
                               uint32_t onScreenByte, uint32_t n,
                               uint32_t activeListByte, uint32_t visibleListByte, double zoom, double offX, double offY,
                               double minX, double maxX, double minY, double maxY, double lift) {
  const uint8_t *active = (const uint8_t *)activeByte;
  const float *x = (const float *)xByte;
  const float *y = (const float *)yByte;
  const float *z = (const float *)zByte;
  const uint8_t *flat = (const uint8_t *)flatByte, *view = (const uint8_t *)viewByte;
  uint8_t *on = (uint8_t *)onScreenByte;
  uint32_t *al = (uint32_t *)activeListByte;
  uint32_t *vl = (uint32_t *)visibleListByte;
  const BoxF32 c = { (float)zoom, (float)offX, (float)offY, (float)minX, (float)maxX, (float)minY, (float)maxY, (float)lift };
  const v128_t Z = wasm_f32x4_splat(c.zoom), OX = wasm_f32x4_splat(c.offX), OY = wasm_f32x4_splat(c.offY);
  const v128_t X0 = wasm_f32x4_splat(c.minX), X1 = wasm_f32x4_splat(c.maxX);
  const v128_t Y0 = wasm_f32x4_splat(c.minY), Y1 = wasm_f32x4_splat(c.maxY), L = wasm_f32x4_splat(c.lift);
  uint32_t ac = 0, vc = 0, i = 0;
  for (; i + 16 <= n; i += 16) {
    uint32_t mask = live_mask(active, i);
    if (mask == 0) continue;
    const uint32_t stays = stay_mask(flat, view, i);
    if (mask == 0xffff && (stays == 0 || stays == 0xffff)) {
      const v128_t R = wasm_i32x4_splat(stays ? 0 : -1);
      const v128_t m16 = to_m16(box_mask4_f32(x, y, z, i, R, Z, OX, OY, X0, X1, Y0, Y1, L),
                                box_mask4_f32(x, y, z, i + 4, R, Z, OX, OY, X0, X1, Y0, Y1, L),
                                box_mask4_f32(x, y, z, i + 8, R, Z, OX, OY, X0, X1, Y0, Y1, L),
                                box_mask4_f32(x, y, z, i + 12, R, Z, OX, OY, X0, X1, Y0, Y1, L));
      emit_full_block_u32(i, m16, on, al, vl, &ac, &vc);
      continue;
    }
    do {
      const uint32_t k = i + (uint32_t)__builtin_ctz(mask);
      mask &= mask - 1;
      const uint32_t v = on_box_f32(x, y, rise(z, flat, view, k), k, c);
      al[1 + ac++] = k;
      on[k] = (uint8_t)v;
      vl[1 + vc] = k;
      vc += v;
    } while (mask);
  }
  for (; i < n; i++) {
    if (!active[i]) continue;
    const uint32_t v = on_box_f32(x, y, rise(z, flat, view, i), i, c);
    al[1 + ac++] = i;
    on[i] = (uint8_t)v;
    vl[1 + vc] = i;
    vc += v;
  }
  al[0] = ac;
  vl[0] = vc;
  return ac;
}

/* build_lists_turned_f32x4 into u32 lists. */
__attribute__((export_name("build_lists_turned_f32x4_u32")))
uint32_t build_lists_turned_f32x4_u32(uint32_t activeByte, uint32_t xByte, uint32_t yByte, uint32_t zByte, uint32_t flatByte, uint32_t viewByte,
                                      uint32_t onScreenByte, uint32_t n,
                                      uint32_t activeListByte, uint32_t visibleListByte, double zoom, double offX, double offY,
                                      double halfCw, double halfCh, double rc, double rs, double limW, double limH, double lift) {
  const uint8_t *active = (const uint8_t *)activeByte;
  const float *x = (const float *)xByte;
  const float *y = (const float *)yByte;
  const float *z = (const float *)zByte;
  const uint8_t *flat = (const uint8_t *)flatByte, *view = (const uint8_t *)viewByte;
  uint8_t *on = (uint8_t *)onScreenByte;
  uint32_t *al = (uint32_t *)activeListByte;
  uint32_t *vl = (uint32_t *)visibleListByte;
  const TurnedF32 c = { (float)zoom, (float)offX, (float)offY, (float)halfCw, (float)halfCh, (float)rc, (float)rs,
                        (float)limW, (float)limH, (float)lift };
  const v128_t Z = wasm_f32x4_splat(c.zoom), OX = wasm_f32x4_splat(c.offX), OY = wasm_f32x4_splat(c.offY);
  const v128_t HW = wasm_f32x4_splat(c.halfCw), HH = wasm_f32x4_splat(c.halfCh);
  const v128_t RC = wasm_f32x4_splat(c.rc), RS = wasm_f32x4_splat(c.rs);
  const v128_t LW = wasm_f32x4_splat(c.limW), LH = wasm_f32x4_splat(c.limH);
  const v128_t NW = wasm_f32x4_splat(-c.limW), NH = wasm_f32x4_splat(-c.limH), L = wasm_f32x4_splat(c.lift);
  uint32_t ac = 0, vc = 0, i = 0;
  for (; i + 16 <= n; i += 16) {
    uint32_t mask = live_mask(active, i);
    if (mask == 0) continue;
    const uint32_t stays = stay_mask(flat, view, i);
    if (mask == 0xffff && (stays == 0 || stays == 0xffff)) {
      const v128_t R = wasm_i32x4_splat(stays ? 0 : -1);
      const v128_t m16 = to_m16(turned_mask4_f32(x, y, z, i, R, Z, OX, OY, HW, HH, RC, RS, LW, LH, NW, NH, L),
                                turned_mask4_f32(x, y, z, i + 4, R, Z, OX, OY, HW, HH, RC, RS, LW, LH, NW, NH, L),
                                turned_mask4_f32(x, y, z, i + 8, R, Z, OX, OY, HW, HH, RC, RS, LW, LH, NW, NH, L),
                                turned_mask4_f32(x, y, z, i + 12, R, Z, OX, OY, HW, HH, RC, RS, LW, LH, NW, NH, L));
      emit_full_block_u32(i, m16, on, al, vl, &ac, &vc);
      continue;
    }
    do {
      const uint32_t k = i + (uint32_t)__builtin_ctz(mask);
      mask &= mask - 1;
      const uint32_t v = on_turned_f32(x, y, rise(z, flat, view, k), k, c);
      al[1 + ac++] = k;
      on[k] = (uint8_t)v;
      vl[1 + vc] = k;
      vc += v;
    } while (mask);
  }
  for (; i < n; i++) {
    if (!active[i]) continue;
    const uint32_t v = on_turned_f32(x, y, rise(z, flat, view, i), i, c);
    al[1 + ac++] = i;
    on[i] = (uint8_t)v;
    vl[1 + vc] = i;
    vc += v;
  }
  al[0] = ac;
  vl[0] = vc;
  return ac;
}
