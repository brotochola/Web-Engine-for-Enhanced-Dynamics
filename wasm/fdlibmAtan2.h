/* Math.atan2 as V8 has it (ieee754::atan2) for engine kernels: visibilitySweep.c's port, shared with gpuPack.c
 * (DX-ONEPATH 4b). Needs fdlibmSincos.h (weed_bits, WEED_INLINE). fd_atan2 is out of line: scalars in and out (no
 * stack), one copy for every call site.
 */
#ifndef WEED_FDLIBM_ATAN2_H
#define WEED_FDLIBM_ATAN2_H
#include "fdlibmSincos.h"

#define WEED_OUTLINE static __attribute__((noinline))

/* musl's FreeBSD-derived atan, and atan2 as V8's ieee754::atan2 has it (FreeBSD e_atan2.c), as in
 * tests/bench/trigPremise/trigQ2.c, rewritten so they need no stack and no data: atan's atanhi/atanlo
 * tables are constants in the branch that picks them.
 *
 * ====================================================
 * Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.
 *
 * Developed at SunPro, a Sun Microsystems, Inc. business.
 * Permission to use, copy, modify, and distribute this
 * software is freely granted, provided that this notice
 * is preserved.
 * ====================================================
 * musl libc is MIT licensed. */

WEED_INLINE double fd_atan(double x) {
  const double aT0 = 3.33333333333329318027e-01, aT1 = -1.99999999998764832476e-01,
               aT2 = 1.42857142725034663711e-01, aT3 = -1.11111104054623557880e-01,
               aT4 = 9.09088713343650656196e-02, aT5 = -7.69187620504482999495e-02,
               aT6 = 6.66107313738753120669e-02, aT7 = -5.83357013379057348645e-02,
               aT8 = 4.97687799461593236017e-02, aT9 = -3.65315727442169155270e-02,
               aT10 = 1.62858201153657823623e-02;
  uint32_t ix = (uint32_t)(weed_bits(x) >> 32);
  const uint32_t sign = ix >> 31;
  ix &= 0x7fffffffu;
  double hi = 0, lo = 0, z, w, s1, s2;
  int reduced = 1;
  if (ix >= 0x44100000u) { /* |x| >= 2^66 */
    if (x != x) return x;
    z = 1.57079632679489655800e+00 + 0x1p-120f;
    return sign ? -z : z;
  }
  if (ix < 0x3fdc0000u) { /* |x| < 0.4375 */
    if (ix < 0x3e400000u) return x; /* |x| < 2^-27 */
    reduced = 0;
  } else {
    x = __builtin_fabs(x);
    if (ix < 0x3ff30000u) {   /* |x| < 1.1875 */
      if (ix < 0x3fe60000u) { /* 7/16 <= |x| < 11/16 */
        hi = 4.63647609000806093515e-01;
        lo = 2.26987774529616870924e-17;
        x = (2.0 * x - 1.0) / (2.0 + x);
      } else {                /* 11/16 <= |x| < 19/16 */
        hi = 7.85398163397448278999e-01;
        lo = 3.06161699786838301793e-17;
        x = (x - 1.0) / (x + 1.0);
      }
    } else {
      if (ix < 0x40038000u) { /* |x| < 2.4375 */
        hi = 9.82793723247329054082e-01;
        lo = 1.39033110312309984516e-17;
        x = (x - 1.5) / (1.0 + 1.5 * x);
      } else {                /* 2.4375 <= |x| < 2^66 */
        hi = 1.57079632679489655800e+00;
        lo = 6.12323399573676603587e-17;
        x = -1.0 / x;
      }
    }
  }
  z = x * x;
  w = z * z;
  s1 = z * (aT0 + w * (aT2 + w * (aT4 + w * (aT6 + w * (aT8 + w * aT10)))));
  s2 = w * (aT1 + w * (aT3 + w * (aT5 + w * (aT7 + w * aT9))));
  if (!reduced) return x - x * (s1 + s2);
  z = hi - (x * (s1 + s2) - lo - x);
  return sign ? -z : z;
}

WEED_OUTLINE double fd_atan2(double y, double x) {
  const double tiny = 1.0e-300, pi_o_4 = 7.8539816339744827900e-01, pi_o_2 = 1.5707963267948965580e+00,
               pi = 3.1415926535897931160e+00, pi_lo = 1.2246467991473531772e-16;
  const uint64_t bx = weed_bits(x);
  const uint64_t by = weed_bits(y);
  const int32_t hx = (int32_t)(uint32_t)(bx >> 32);
  const uint32_t lx = (uint32_t)bx;
  const int32_t ix = hx & 0x7fffffff;
  const int32_t hy = (int32_t)(uint32_t)(by >> 32);
  const uint32_t ly = (uint32_t)by;
  const int32_t iy = hy & 0x7fffffff;
  double z;
  int32_t k, m;
  if (((uint32_t)ix | ((lx | (0u - lx)) >> 31)) > 0x7ff00000u || ((uint32_t)iy | ((ly | (0u - ly)) >> 31)) > 0x7ff00000u)
    return x + y; /* x or y is NaN */
  if ((((uint32_t)hx - 0x3ff00000u) | lx) == 0) return fd_atan(y); /* x = 1.0 */
  m = ((hy >> 31) & 1) | ((hx >> 30) & 2); /* 2*sign(x)+sign(y) */
  /* The constant cases as selects, not switches: clang turns a switch of constants into a table in a data
     segment, which a kernel may not have. -(a + tiny) is -a - tiny, bit for bit. */
  if ((iy | (int32_t)ly) == 0) {
    if (!(m & 2)) return y;
    return (m & 1) ? -(pi + tiny) : pi + tiny;
  }
  if ((ix | (int32_t)lx) == 0) return (hy < 0) ? -pi_o_2 - tiny : pi_o_2 + tiny;
  if (ix == 0x7ff00000) {
    if (iy == 0x7ff00000) {
      const double v = (m & 2) ? 3.0 * pi_o_4 + tiny : pi_o_4 + tiny;
      return (m & 1) ? -v : v;
    }
    const double v = (m & 2) ? pi + tiny : 0.0;
    return (m & 1) ? -v : v;
  }
  if (iy == 0x7ff00000) return (hy < 0) ? -pi_o_2 - tiny : pi_o_2 + tiny;
  k = (iy - ix) >> 20;
  if (k > 60) { /* |y/x| > 2^60 */
    z = pi_o_2 + 0.5 * pi_lo;
    m &= 1;
  } else if (hx < 0 && k < -60) {
    z = 0.0; /* 0 > |y|/x > -2^-60 */
  } else {
    z = fd_atan(__builtin_fabs(y / x));
  }
  if (m == 0) return z;
  if (m == 1) return -z;
  if (m == 2) return pi - (z - pi_lo);
  return (z - pi_lo) - pi;
}

#endif
