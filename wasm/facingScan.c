/* WS-1: the facing pass's scan (src/workers/logicWorker.js _scanListDirections, src/core/facingScanClient.js). Of a
   chunk of a directional type's ids, the ones the pass must look at, written to `out` in list order; the count returned.
   An id is left out when the pass would do nothing for it: its entity is inactive (Transform.active 0), or it stands
   in the direction its game already heard of: it faces its velocity (facingFrom 1, FACING_FROM.VELOCITY), has a body
   (RigidBody.active), has a direction (not NO_DIRECTION), its speed is surely under FACING_MIN_SPEED (4 px/s) and that
   direction is the one onDirectionChanged last heard (notified). Every other id is kept, and the JavaScript decides it
   with the pass's own test.

   The speed test is a screen in floats: vx² + vy² <= 15.99 where the JavaScript's is !(vx² + vy² > 16) in doubles, so a
   float's rounding cannot leave out an entity the JavaScript would resolve; a NaN or an infinity is kept. The kernel
   writes nothing but `out`.

   Four ids at a time: when they are consecutive entities (a list in spawn order) each column's four in one load, else
   one lane at a time. Every pointer is a byte offset into the engine block, from the component's table
   (FACING_SCAN_SLOTS in src/wasm/kernelTables.js). */
#include <stdint.h>
#include <wasm_simd128.h>

#include "gen/facingScanTable.h"

#define PTR(T, c) ((T *)(uintptr_t)t[c])
#define INLINE static inline __attribute__((always_inline))

/* FACING_FROM.VELOCITY and NO_DIRECTION (src/core/facingColumns.js). */
#define VELOCITY 1
#define NO_DIRECTION 65535
/* The squared speed under which an entity surely stands, in floats (FACING_MIN_SPEED² is 16). */
#define STAND2 15.99f

/* Whether entity e is left out (the tail's test). */
INLINE uint32_t left_out(const uint8_t *active, const uint8_t *from, const uint8_t *body, const uint16_t *dir,
                         const uint16_t *heard, const float *vx, const float *vy, uint32_t e) {
  if (active[e] == 0) return 1;
  const float x = vx[e];
  const float y = vy[e];
  return from[e] == VELOCITY && body[e] != 0 && dir[e] != NO_DIRECTION && x * x + y * y <= STAND2 && dir[e] == heard[e];
}

/* Four bytes from p, one a lane. */
INLINE v128_t four8(const uint8_t *p) {
  return wasm_u32x4_extend_low_u16x8(wasm_u16x8_extend_low_u8x16(wasm_v128_load32_zero(p)));
}

/* Four u16 from p, one a lane. */
INLINE v128_t four16(const uint16_t *p) {
  return wasm_u32x4_extend_low_u16x8(wasm_v128_load64_zero(p));
}

/* Four ids at a time in SIMD (a scalar form, one id at a time, took 14 to 50 % longer in Chrome where entities stand: WS-1's record). */
__attribute__((export_name("facing_stand_scan"))) uint32_t facing_stand_scan(const uint32_t *t, uint32_t count) {
  const uint32_t *ids = PTR(uint32_t, F_IDS);
  uint32_t *out = PTR(uint32_t, F_OUT);
  const uint8_t *active = PTR(uint8_t, F_ACTIVE);
  const uint8_t *from = PTR(uint8_t, F_FACING_FROM);
  const uint8_t *body = PTR(uint8_t, F_BODY);
  const uint16_t *dir = PTR(uint16_t, F_DIRECTION_INDEX);
  const uint16_t *heard = PTR(uint16_t, F_NOTIFIED);
  const float *vx = PTR(float, F_VX);
  const float *vy = PTR(float, F_VY);
  const v128_t iota = wasm_i32x4_make(0, 1, 2, 3);
  const v128_t zero = wasm_i32x4_splat(0);
  const v128_t velocity = wasm_i32x4_splat(VELOCITY);
  const v128_t none = wasm_i32x4_splat(NO_DIRECTION);
  const v128_t stand2 = wasm_f32x4_splat(STAND2);
  uint32_t n = 0;
  uint32_t i = 0;
  for (; i + 4 <= count; i += 4) {
    const v128_t four = wasm_v128_load(ids + i);
    const uint32_t e0 = wasm_u32x4_extract_lane(four, 0);
    const uint32_t e1 = wasm_u32x4_extract_lane(four, 1);
    const uint32_t e2 = wasm_u32x4_extract_lane(four, 2);
    const uint32_t e3 = wasm_u32x4_extract_lane(four, 3);
    v128_t a, f, b, d, h, x, y;
    if (wasm_i32x4_all_true(wasm_i32x4_eq(four, wasm_i32x4_add(wasm_i32x4_splat((int32_t)e0), iota)))) {
      a = four8(active + e0);
      f = four8(from + e0);
      b = four8(body + e0);
      d = four16(dir + e0);
      h = four16(heard + e0);
      x = wasm_v128_load(vx + e0);
      y = wasm_v128_load(vy + e0);
    } else {
      a = wasm_i32x4_make(active[e0], active[e1], active[e2], active[e3]);
      f = wasm_i32x4_make(from[e0], from[e1], from[e2], from[e3]);
      b = wasm_i32x4_make(body[e0], body[e1], body[e2], body[e3]);
      d = wasm_i32x4_make(dir[e0], dir[e1], dir[e2], dir[e3]);
      h = wasm_i32x4_make(heard[e0], heard[e1], heard[e2], heard[e3]);
      x = wasm_f32x4_make(vx[e0], vx[e1], vx[e2], vx[e3]);
      y = wasm_f32x4_make(vy[e0], vy[e1], vy[e2], vy[e3]);
    }
    const v128_t speed2 = wasm_f32x4_add(wasm_f32x4_mul(x, x), wasm_f32x4_mul(y, y));
    v128_t stands = wasm_v128_and(wasm_i32x4_eq(f, velocity), wasm_i32x4_ne(b, zero));
    stands = wasm_v128_and(stands, wasm_i32x4_ne(d, none));
    stands = wasm_v128_and(stands, wasm_f32x4_le(speed2, stand2));
    stands = wasm_v128_and(stands, wasm_i32x4_eq(d, h));
    const uint32_t kept = ~(uint32_t)wasm_i32x4_bitmask(wasm_v128_or(wasm_i32x4_eq(a, zero), stands)) & 15;
    if (kept != 0) {
      out[n] = e0;
      n += kept & 1;
      out[n] = e1;
      n += (kept >> 1) & 1;
      out[n] = e2;
      n += (kept >> 2) & 1;
      out[n] = e3;
      n += kept >> 3;
    }
  }
  for (; i < count; i++) {
    const uint32_t e = ids[i];
    out[n] = e;
    n += left_out(active, from, body, dir, heard, vx, vy, e) ^ 1;
  }
  return n;
}
