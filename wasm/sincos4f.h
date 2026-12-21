/* cos and sin of four floats, in floats (N-711): logic's child walk (wasm/childCompose.c) and pre-render's children passes
   (wasm/childPlace.c, WS-7) turn a child's localRotation with these, so a child composed in either has the same bits.
   tests/reference/childWalk.mjs sincosInFloats is the same operations in JavaScript. */
#ifndef WEED_SINCOS4F_H
#define WEED_SINCOS4F_H
#include <wasm_simd128.h>

/* Past this many radians a localRotation's cos and sin are musl's, in doubles (fdlibmSincos.h weed_sincos, one entry at
   a time); up to it, sincos4f's. */
#define SINCOS_F_MAX 8192.0f

/* cos and sin of four floats, in floats: x less q pi/2 in three parts (q = x 2/pi to the nearest, at most 13 bits up to
   SINCOS_F_MAX, so q times the first two parts, of 8 and 11 bits, is exact), then Cephes' sinf and cosf polynomials on
   [-pi/4, pi/4], swapped and signed by q's quadrant. About an ulp from cos and sin; NaN and the infinities give NaN. */
static inline __attribute__((always_inline)) void sincos4f(v128_t x, v128_t *sinOut, v128_t *cosOut) {
  const v128_t q = wasm_f32x4_nearest(wasm_f32x4_mul(x, wasm_f32x4_splat(0.636619772367581343076f)));
  v128_t r = wasm_f32x4_sub(x, wasm_f32x4_mul(q, wasm_f32x4_splat(1.5703125f)));
  r = wasm_f32x4_sub(r, wasm_f32x4_mul(q, wasm_f32x4_splat(4.837512969970703125e-4f)));
  r = wasm_f32x4_sub(r, wasm_f32x4_mul(q, wasm_f32x4_splat(7.54978995489188216e-8f)));
  const v128_t z = wasm_f32x4_mul(r, r);
  v128_t sp = wasm_f32x4_add(wasm_f32x4_mul(wasm_f32x4_splat(-1.9515295891e-4f), z), wasm_f32x4_splat(8.3321608736e-3f));
  sp = wasm_f32x4_add(wasm_f32x4_mul(sp, z), wasm_f32x4_splat(-1.6666654611e-1f));
  sp = wasm_f32x4_add(wasm_f32x4_mul(wasm_f32x4_mul(sp, z), r), r);
  v128_t cp = wasm_f32x4_add(wasm_f32x4_mul(wasm_f32x4_splat(2.443315711809948e-5f), z), wasm_f32x4_splat(-1.388731625493765e-3f));
  cp = wasm_f32x4_add(wasm_f32x4_mul(cp, z), wasm_f32x4_splat(4.166664568298827e-2f));
  cp = wasm_f32x4_add(wasm_f32x4_sub(wasm_f32x4_mul(wasm_f32x4_mul(cp, z), z), wasm_f32x4_mul(wasm_f32x4_splat(0.5f), z)),
                      wasm_f32x4_splat(1.0f));
  /* Quadrant n: an odd one swaps the two; sin is negative in 2 and 3, cos in 1 and 2. */
  const v128_t n = wasm_i32x4_trunc_sat_f32x4(q);
  const v128_t odd = wasm_i32x4_eq(wasm_v128_and(n, wasm_i32x4_splat(1)), wasm_i32x4_splat(1));
  const v128_t sinSign = wasm_i32x4_shl(wasm_v128_and(n, wasm_i32x4_splat(2)), 30);
  const v128_t cosSign = wasm_i32x4_shl(wasm_v128_and(wasm_i32x4_add(n, wasm_i32x4_splat(1)), wasm_i32x4_splat(2)), 30);
  *sinOut = wasm_v128_xor(wasm_v128_bitselect(cp, sp, odd), sinSign);
  *cosOut = wasm_v128_xor(wasm_v128_bitselect(sp, cp, odd), cosSign);
}

#endif
