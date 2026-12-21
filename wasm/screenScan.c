/* WS-5: the screen pass's scan (src/workers/logicWorker.js _scanScreenList, src/core/screenScanClient.js). Of a chunk of
   a listener type's ids, from position `from`, the first whose entity crossed the view's edge since onScreenEnter /
   onScreenExit last told it: active (Transform.active 1) and on screen where its seen byte says off, or off where it
   says on. Its position is returned (`count`: none), the table's `on` word gets whether it is on screen now, and its
   `visited` word how many ids from `from` up to it, it included, are active (Transform.active not 0: the pass's count of
   the entities it visited).

   On screen exactly as Camera.isOnScreen (margin 0) decides it, in doubles: sx = (x - camX) * zoom, sy likewise, on
   when sx >= 0 && sx <= canvasW && sy >= 0 && sy <= canvasH (a NaN is off). x and y are floats (Transform's pose),
   promoted exactly; the build has -ffp-contract=off, so no fused multiply-add changes a rounding.

   The first one only: the pass then tells the game's hook, which may move entities, spawn or despawn them, move the
   camera or change the list, and calls again from the next position with what the hook left. Every id is read after
   the hooks of the ids before it, as the JavaScript's loop reads it, so the same entities are told in the same order.

   Four ids at a time: when they are consecutive entities (a list in spawn order) each column's four in one load, else
   one lane at a time; the four positions in doubles two lanes at a time. (A scalar form, one id at a time, took 2.5 to
   3 times as long in Chrome where few cross: WS-5's record.) Every pointer is a byte offset into the engine
   block, from the table (SCREEN_SCAN_SLOTS in src/wasm/kernelTables.js). The kernel writes nothing but `visited` and
   `on`. */
#include <stdint.h>
#include <wasm_simd128.h>

#include "gen/screenScanTable.h"

#define PTR(T, c) ((T *)(uintptr_t)t[c])
#define INLINE static inline __attribute__((always_inline))

/* Camera.isOnScreen's test of one position (the tail's). */
INLINE uint32_t on_screen(float x, float y, double zoom, double camX, double camY, double w, double h) {
  const double sx = ((double)x - camX) * zoom;
  const double sy = ((double)y - camY) * zoom;
  return sx >= 0.0 && sx <= w && sy >= 0.0 && sy <= h;
}

/* Four bytes from p, one a lane. */
INLINE v128_t four8(const uint8_t *p) {
  return wasm_u32x4_extend_low_u16x8(wasm_u16x8_extend_low_u8x16(wasm_v128_load32_zero(p)));
}

/* Lanes 0 and 1's i64 masks (low) and lanes 2 and 3's (high) as four i32 masks. */
INLINE v128_t narrow_masks(v128_t low, v128_t high) {
  return wasm_i32x4_shuffle(low, high, 0, 2, 4, 6);
}

/* Two positions on screen, as i64 masks. */
INLINE v128_t on_screen2(v128_t x, v128_t y, v128_t zoom, v128_t camX, v128_t camY, v128_t w, v128_t h, v128_t zero) {
  const v128_t sx = wasm_f64x2_mul(wasm_f64x2_sub(x, camX), zoom);
  const v128_t sy = wasm_f64x2_mul(wasm_f64x2_sub(y, camY), zoom);
  const v128_t inX = wasm_v128_and(wasm_f64x2_ge(sx, zero), wasm_f64x2_le(sx, w));
  const v128_t inY = wasm_v128_and(wasm_f64x2_ge(sy, zero), wasm_f64x2_le(sy, h));
  return wasm_v128_and(inX, inY);
}

__attribute__((export_name("screen_change_scan"))) uint32_t screen_change_scan(uint32_t *t, uint32_t from, uint32_t count,
                                                                             double zoom, double camX, double camY,
                                                                             double canvasW, double canvasH) {
  const uint32_t *ids = PTR(uint32_t, S_IDS);
  const uint8_t *active = PTR(uint8_t, S_ACTIVE);
  const float *xs = PTR(float, S_X);
  const float *ys = PTR(float, S_Y);
  const uint8_t *seen = PTR(uint8_t, S_SEEN);
  const v128_t iota = wasm_i32x4_make(0, 1, 2, 3);
  const v128_t zero = wasm_i32x4_splat(0);
  const v128_t one = wasm_i32x4_splat(1);
  const v128_t zoom2 = wasm_f64x2_splat(zoom);
  const v128_t camX2 = wasm_f64x2_splat(camX);
  const v128_t camY2 = wasm_f64x2_splat(camY);
  const v128_t w2 = wasm_f64x2_splat(canvasW);
  const v128_t h2 = wasm_f64x2_splat(canvasH);
  const v128_t zero2 = wasm_f64x2_splat(0.0);
  uint32_t visited = 0;
  uint32_t i = from;
  for (; i + 4 <= count; i += 4) {
    const v128_t four = wasm_v128_load(ids + i);
    const uint32_t e0 = wasm_u32x4_extract_lane(four, 0);
    v128_t a, s, x, y;
    if (wasm_i32x4_all_true(wasm_i32x4_eq(four, wasm_i32x4_add(wasm_i32x4_splat((int32_t)e0), iota)))) {
      a = four8(active + e0);
      s = four8(seen + e0);
      x = wasm_v128_load(xs + e0);
      y = wasm_v128_load(ys + e0);
    } else {
      const uint32_t e1 = wasm_u32x4_extract_lane(four, 1);
      const uint32_t e2 = wasm_u32x4_extract_lane(four, 2);
      const uint32_t e3 = wasm_u32x4_extract_lane(four, 3);
      a = wasm_i32x4_make(active[e0], active[e1], active[e2], active[e3]);
      s = wasm_i32x4_make(seen[e0], seen[e1], seen[e2], seen[e3]);
      x = wasm_f32x4_make(xs[e0], xs[e1], xs[e2], xs[e3]);
      y = wasm_f32x4_make(ys[e0], ys[e1], ys[e2], ys[e3]);
    }
    const v128_t xHigh = wasm_i32x4_shuffle(x, x, 2, 3, 2, 3);
    const v128_t yHigh = wasm_i32x4_shuffle(y, y, 2, 3, 2, 3);
    const v128_t onLow = on_screen2(wasm_f64x2_promote_low_f32x4(x), wasm_f64x2_promote_low_f32x4(y), zoom2, camX2, camY2,
                                    w2, h2, zero2);
    const v128_t onHigh = on_screen2(wasm_f64x2_promote_low_f32x4(xHigh), wasm_f64x2_promote_low_f32x4(yHigh), zoom2, camX2,
                                     camY2, w2, h2, zero2);
    const v128_t onMask = narrow_masks(onLow, onHigh);
    const v128_t crossed = wasm_v128_and(wasm_i32x4_eq(a, one), wasm_i32x4_ne(wasm_v128_and(onMask, one), s));
    const uint32_t live = (uint32_t)wasm_i32x4_bitmask(wasm_i32x4_ne(a, zero));
    const uint32_t hit = (uint32_t)wasm_i32x4_bitmask(crossed);
    if (hit != 0) {
      const uint32_t lane = (uint32_t)__builtin_ctz(hit);
      visited += (uint32_t)__builtin_popcount(live & ((2u << lane) - 1u));
      t[S_VISITED] = visited;
      t[S_ON] = ((uint32_t)wasm_i32x4_bitmask(onMask) >> lane) & 1u;
      return i + lane;
    }
    visited += (uint32_t)__builtin_popcount(live);
  }
  for (; i < count; i++) {
    const uint32_t e = ids[i];
    const uint32_t alive = active[e];
    visited += alive != 0;
    const uint32_t on = on_screen(xs[e], ys[e], zoom, camX, camY, canvasW, canvasH);
    if (alive == 1 && on != seen[e]) {
      t[S_VISITED] = visited;
      t[S_ON] = on;
      return i;
    }
  }
  t[S_VISITED] = visited;
  return count;
}

