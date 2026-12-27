/* The network's movement (docs/internal/MULTIPLAYER_PLAN.md; src/core/network/): on the host, which units are no longer
   where the client has them, and their packets; on the client, what a packet says of each unit, and where to draw it.

   The client carries a unit along its last velocity, and the host does the same sum on what it last sent (sentX, sentVx,
   sentAt: the values as the client reads them, after their rounding), so a unit that stands or walks straight needs
   nothing. Both sides compute in floats with the same operations: what the host thinks the client has is what it has.

   net_measure   host: each unit's mark, 0 or how far off it is and how long it waits, and how many of each mark
   net_pack      host: a packet's units, from the marks
   net_unpack    client: a packet's units into the path each one is on
   net_pose      client: each unit's pose at a time, into Transform, marked where it changed

   Times are the host's clock in eighths of a millisecond (i32). Every pointer is a byte offset into
   the engine block, from the side's table (NET_HOST_SLOTS, NET_CLIENT_SLOTS in src/wasm/kernelTables.js).
   tests/reference/netStateJs.mjs is the same arithmetic in JavaScript, one unit at a time. */
#include <stdint.h>
#include <wasm_simd128.h>

#include "fdlibmSincos.h"
#include "fdlibmAtan2.h"
#include "sincos4f.h"
#include "gen/netHostTable.h"
#include "gen/netHostArgs.h"
#include "gen/netResults.h"
#include "gen/netClientTable.h"
#include "gen/netClientArgs.h"

#define PTR(T, c) ((T *)(uintptr_t)t[c])
#define INLINE static inline __attribute__((always_inline))
#define EXPORT(name) __attribute__((export_name(name)))

/* The marks: two a doubling of the squared distance, 1 at the tolerance; the last one, NEW, a unit the client knows
   nothing of (src/core/network/netStateLayout.js NET_BUCKETS). */
#define BUCKETS 32
#define TURNED 128
/* A turn counts as this mark's distance (4 px at a tolerance of 1). When not every marked unit fits, the furthest off go
   first, so one a little off, or that only turned, could wait for good: its mark grows with the time since it was last
   sent, one each quarter of a second (eighths of a ms, as a shift): in 8 s it goes before anyone. */
#define TURN_MARK 5
#define AGE_SHIFT 11
#define AGE_MOST 31
/* A unit's least and most bytes: its place (1, or 4), x and y, the velocity, the direction. */
#define UNIT_MOST 12
#define MS 0.125f
#define PI_F 3.14159265358979323846f
#define TURN_F 6.28318530717958647692f
/* A new path begins at least this long (eighths of a ms) before it is reached: 60 ms. */
#define SHORTEST 480

/* The mark of a squared distance over the squared tolerance, more than 1 of it. */
INLINE uint32_t bucket_of(float ratio) {
  union { float f; uint32_t i; } u;
  u.f = ratio;
  const uint32_t b = (u.i >> 22) - 254u;
  return b > BUCKETS - 2 ? BUCKETS - 1 : b + 1;
}

/* A position is told within an eighth of the world outside it (place_of): past that a unit is told at the edge, standing,
   and is where it was told. Else it was off by more on every send, for good. */
INLINE float within(float v, float lo, float hi) { return v < lo ? lo : v > hi ? hi : v; }

/* Units [from, to): their marks, and the histogram's counts moved on. A unit that is not live is forgotten: whoever
   takes its place is new to the client. */
EXPORT("net_measure") void net_measure(const uint32_t *t, uint32_t from, uint32_t to, int32_t now) {
  const float *args = PTR(float, H_ARGS);
  const float *x = PTR(float, H_NOW_X);
  const float *y = PTR(float, H_NOW_Y);
  const float *c = PTR(float, H_NOW_C);
  const float *s = PTR(float, H_NOW_S);
  const int32_t *life = PTR(int32_t, H_NOW_LIFE);
  const uint8_t *active = PTR(uint8_t, H_NOW_ACTIVE);
  const float *sx = PTR(float, H_SENT_X);
  const float *sy = PTR(float, H_SENT_Y);
  const float *svx = PTR(float, H_SENT_VX);
  const float *svy = PTR(float, H_SENT_VY);
  const float *sc = PTR(float, H_SENT_C);
  const float *ss = PTR(float, H_SENT_S);
  const int32_t *at = PTR(int32_t, H_SENT_AT);
  int32_t *key = PTR(int32_t, H_SENT_KEY);
  uint8_t *mark = PTR(uint8_t, H_MARK);
  uint32_t *histogram = PTR(uint32_t, H_HISTOGRAM);
  const float invTol2 = args[HA_INV_TOL2];
  const float cosTol = args[HA_COS_TOL];
  const float loX = args[HA_ORIGIN_X];
  const float loY = args[HA_ORIGIN_Y];
  const float hiX = loX + args[HA_STEP_X] * 65535.0f;
  const float hiY = loY + args[HA_STEP_Y] * 65535.0f;
  const v128_t vLoX = wasm_f32x4_splat(loX);
  const v128_t vLoY = wasm_f32x4_splat(loY);
  const v128_t vHiX = wasm_f32x4_splat(hiX);
  const v128_t vHiY = wasm_f32x4_splat(hiY);
  const v128_t vNow = wasm_i32x4_splat(now);
  const v128_t vMs = wasm_f32x4_splat(MS);
  const v128_t vInv = wasm_f32x4_splat(invTol2);
  const v128_t vOne = wasm_f32x4_splat(1.0f);
  const v128_t vCos = wasm_f32x4_splat(cosTol);
  const v128_t vBit = wasm_i32x4_splat(1);
  const v128_t vZero = wasm_i32x4_splat(0);
  for (uint32_t e = from; e < to; e += 4) {
    const uint32_t n = to - e < 4 ? to - e : 4;
    if (n == 4) {
      /* Four at a time while nobody needs a mark. */
      const v128_t live = wasm_i32x4_ne(
          wasm_u32x4_extend_low_u16x8(wasm_u16x8_extend_low_u8x16(wasm_v128_load32_zero(active + e))), vZero);
      const v128_t oldKey = wasm_v128_load(key + e);
      const v128_t newKey = wasm_v128_or(wasm_i32x4_shl(wasm_v128_load(life + e), 1), vBit);
      const v128_t dt = wasm_f32x4_mul(wasm_f32x4_convert_i32x4(wasm_i32x4_sub(vNow, wasm_v128_load(at + e))), vMs);
      const v128_t ex = wasm_f32x4_sub(wasm_f32x4_pmax(vLoX, wasm_f32x4_pmin(vHiX, wasm_v128_load(x + e))),
                                       wasm_f32x4_add(wasm_v128_load(sx + e), wasm_f32x4_mul(wasm_v128_load(svx + e), dt)));
      const v128_t ey = wasm_f32x4_sub(wasm_f32x4_pmax(vLoY, wasm_f32x4_pmin(vHiY, wasm_v128_load(y + e))),
                                       wasm_f32x4_add(wasm_v128_load(sy + e), wasm_f32x4_mul(wasm_v128_load(svy + e), dt)));
      const v128_t ratio = wasm_f32x4_mul(wasm_f32x4_add(wasm_f32x4_mul(ex, ex), wasm_f32x4_mul(ey, ey)), vInv);
      const v128_t dot = wasm_f32x4_add(wasm_f32x4_mul(wasm_v128_load(c + e), wasm_v128_load(sc + e)),
                                        wasm_f32x4_mul(wasm_v128_load(s + e), wasm_v128_load(ss + e)));
      const v128_t off = wasm_v128_or(wasm_i32x4_ne(oldKey, newKey),
                                      wasm_v128_or(wasm_f32x4_gt(ratio, vOne), wasm_f32x4_lt(dot, vCos)));
      if (!wasm_v128_any_true(wasm_v128_and(live, off))) {
        *(uint32_t *)(mark + e) = 0;
        wasm_v128_store(key + e, wasm_v128_and(oldKey, live));
        continue;
      }
    }
    for (uint32_t i = e; i < e + n; i++) {
      if (active[i] == 0) {
        mark[i] = 0;
        key[i] = 0;
        continue;
      }
      uint32_t m = 0;
      if (key[i] != (int32_t)(((uint32_t)life[i] << 1) | 1u)) {
        m = BUCKETS | (c[i] < cosTol ? TURNED : 0);
      } else {
        const int32_t since = (int32_t)((uint32_t)now - (uint32_t)at[i]);
        const float dt = (float)since * MS;
        const float ex = within(x[i], loX, hiX) - (sx[i] + svx[i] * dt);
        const float ey = within(y[i], loY, hiY) - (sy[i] + svy[i] * dt);
        const float ratio = (ex * ex + ey * ey) * invTol2;
        if (ratio > 1.0f) m = bucket_of(ratio);
        const uint32_t turns = c[i] * sc[i] + s[i] * ss[i] < cosTol;
        if (turns && m < TURN_MARK) m = TURN_MARK;
        if (m != 0) {
          const int32_t age = since >> AGE_SHIFT;
          m += (uint32_t)(age < 0 ? 0 : age > AGE_MOST ? AGE_MOST : age);
          if (m > BUCKETS - 1) m = BUCKETS - 1;
          if (turns) m |= TURNED;
        }
      }
      mark[i] = (uint8_t)m;
      if (m != 0) histogram[(m & 127) - 1]++;
    }
  }
}

/* A velocity as a signed byte: the square root of its share of the most, so the slow ones are the finest. */
INLINE int32_t speed_byte(float v, float invMax) {
  const float share = (v < 0.0f ? -v : v) * invMax;
  const int32_t q = (int32_t)__builtin_rintf(__builtin_sqrtf(share < 1.0f ? share : 1.0f) * 127.0f);
  return v < 0.0f ? -q : q;
}

INLINE float speed_of(int32_t q, float unit) {
  const float v = (float)(q * q) * unit;
  return q < 0 ? -v : v;
}

INLINE uint32_t place_of(float v, float origin, float invStep) {
  /* A NaN is a 0. */
  const float q = __builtin_rintf((v - origin) * invStep);
  return q >= 0.0f ? (q < 65535.0f ? (uint32_t)q : 65535u) : 0u;
}

INLINE uint32_t direction_byte(float c, float s) {
  const double a = fd_atan2((double)s, (double)c);
  return (uint32_t)(int32_t)__builtin_rint(a * (256.0 / 6.283185307179586476925)) & 255u;
}

INLINE float direction_of(uint32_t q) {
  /* -pi to pi. */
  return (float)(int32_t)(int8_t)q * (TURN_F / 256.0f);
}

/* The marked units of [from, to), those that turned (`turned` 1) or those that did not, into `out` until `end`: those of
   a mark over `least`, and of `least` itself as many as results[quota]. The index it stopped at, `to` when it took them
   all; results: the units, the first one's index, the bytes. What it wrote is what the client has from now on. */
EXPORT("net_pack") uint32_t net_pack(const uint32_t *t, uint32_t from, uint32_t to, int32_t now, uint8_t *out,
                                     const uint8_t *end, uint32_t least, uint32_t turned) {
  const float *args = PTR(float, H_ARGS);
  const float *x = PTR(float, H_NOW_X);
  const float *y = PTR(float, H_NOW_Y);
  const float *c = PTR(float, H_NOW_C);
  const float *s = PTR(float, H_NOW_S);
  const int32_t *life = PTR(int32_t, H_NOW_LIFE);
  const float *px = PTR(float, H_PREV_X);
  const float *py = PTR(float, H_PREV_Y);
  const int32_t *prevLife = PTR(int32_t, H_PREV_LIFE);
  const uint8_t *prevActive = PTR(uint8_t, H_PREV_ACTIVE);
  float *sx = PTR(float, H_SENT_X);
  float *sy = PTR(float, H_SENT_Y);
  float *svx = PTR(float, H_SENT_VX);
  float *svy = PTR(float, H_SENT_VY);
  float *sc = PTR(float, H_SENT_C);
  float *ss = PTR(float, H_SENT_S);
  int32_t *at = PTR(int32_t, H_SENT_AT);
  int32_t *key = PTR(int32_t, H_SENT_KEY);
  uint8_t *mark = PTR(uint8_t, H_MARK);
  int32_t *results = PTR(int32_t, H_RESULTS);
  const float ox = args[HA_ORIGIN_X];
  const float oy = args[HA_ORIGIN_Y];
  const float stepX = args[HA_STEP_X];
  const float stepY = args[HA_STEP_Y];
  const float invX = args[HA_INV_STEP_X];
  const float invY = args[HA_INV_STEP_Y];
  const float maxSpeed = args[HA_MAX_SPEED];
  const float invMax = 1.0f / maxSpeed;
  const float unit = maxSpeed / 16129.0f;
  const float invDt = args[HA_INV_DT];
  const uint8_t *begin = out;
  int32_t quota = results[R_QUOTA];
  uint32_t count = 0;
  uint32_t last = 0;
  uint32_t e = from;
  for (; e < to; e++) {
    /* Sixteen with no mark at once. */
    while (e + 16 <= to && !wasm_v128_any_true(wasm_v128_load(mark + e))) e += 16;
    if (e >= to) break;
    const uint32_t m = mark[e];
    if (m == 0 || (m >> 7) != turned) continue;
    const uint32_t rank = m & 127;
    if (rank < least) continue;
    if (rank == least && quota <= 0) continue;
    if (out + UNIT_MOST > end) break;
    if (rank == least) quota--;
    if (count == 0) {
      results[R_FIRST] = (int32_t)e;
      *out++ = 0;
    } else {
      const uint32_t jump = e - last;
      if (jump < 255) {
        *out++ = (uint8_t)jump;
      } else {
        out[0] = 255;
        out[1] = (uint8_t)jump;
        out[2] = (uint8_t)(jump >> 8);
        out[3] = (uint8_t)(jump >> 16);
        out += 4;
      }
    }
    last = e;
    count++;
    const int32_t k = (int32_t)(((uint32_t)life[e] << 1) | 1u);
    /* Its velocity since the send before, none for one that was not there; one that jumped has none either. */
    float vx = 0.0f;
    float vy = 0.0f;
    if (prevActive[e] != 0 && prevLife[e] == life[e]) {
      vx = (x[e] - px[e]) * invDt;
      vy = (y[e] - py[e]) * invDt;
      const float most = maxSpeed * 2.0f;
      if (!(vx * vx + vy * vy <= most * most)) vx = vy = 0.0f;
    }
    const uint32_t qx = place_of(x[e], ox, invX);
    const uint32_t qy = place_of(y[e], oy, invY);
    if (qx == 0 || qx == 65535) vx = 0.0f;
    if (qy == 0 || qy == 65535) vy = 0.0f;
    const int32_t qvx = speed_byte(vx, invMax);
    const int32_t qvy = speed_byte(vy, invMax);
    out[0] = (uint8_t)qx;
    out[1] = (uint8_t)(qx >> 8);
    out[2] = (uint8_t)qy;
    out[3] = (uint8_t)(qy >> 8);
    out[4] = (uint8_t)qvx;
    out[5] = (uint8_t)qvy;
    out += 6;
    sx[e] = ox + (float)qx * stepX;
    sy[e] = oy + (float)qy * stepY;
    svx[e] = speed_of(qvx, unit);
    svy[e] = speed_of(qvy, unit);
    at[e] = now;
    if (turned) {
      const uint32_t q = direction_byte(c[e], s[e]);
      *out++ = (uint8_t)q;
      double sn;
      double cs;
      weed_sincos((double)direction_of(q), &sn, &cs);
      sc[e] = (float)cs;
      ss[e] = (float)sn;
    } else if (key[e] != k) {
      /* New to the client and facing 0, as the client makes it. */
      sc[e] = 1.0f;
      ss[e] = 0.0f;
    }
    key[e] = k;
    mark[e] = 0;
  }
  results[R_COUNT] = (int32_t)count;
  results[R_BYTES] = (int32_t)(out - begin);
  results[R_QUOTA] = quota;
  return e;
}

/* How much of the way from a to b a unit has gone at `now`. */
INLINE float way(int32_t now, int32_t t0, int32_t te) {
  const int32_t span = te - t0;
  if (span <= 0 || now >= te) return 1.0f;
  if (now <= t0) return 0.0f;
  return (float)(now - t0) / (float)span;
}

INLINE float half_turn(float a) {
  /* Of two angles within -pi and pi, their difference the short way. */
  if (a > PI_F) return a - TURN_F;
  if (a < -PI_F) return a + TURN_F;
  return a;
}

/* A packet's `count` units from `src` (its bytes until `end`), the first at `first`: send `seq`, of the host's time
   `then`, while the client draws `now`. Each goes from the path it is drawn on to the one told, which it reaches when the
   client draws `then`. A unit's older news is passed over. The units taken, or -1 for a packet that is not one: past its
   bytes or `entities`, or of a class that is not synced (what came before stays taken). */
EXPORT("net_unpack") int32_t net_unpack(const uint32_t *t, const uint8_t *src, const uint8_t *end, uint32_t first,
                                        uint32_t count, uint32_t turned, uint32_t seq, int32_t then, int32_t now,
                                        uint32_t entities) {
  const float *args = PTR(float, C_ARGS);
  const uint8_t *synced = PTR(uint8_t, C_SYNCED);
  float *ax = PTR(float, C_AX);
  float *ay = PTR(float, C_AY);
  float *avx = PTR(float, C_AVX);
  float *avy = PTR(float, C_AVY);
  float *bx = PTR(float, C_BX);
  float *by = PTR(float, C_BY);
  float *bvx = PTR(float, C_BVX);
  float *bvy = PTR(float, C_BVY);
  int32_t *t0 = PTR(int32_t, C_T0);
  int32_t *tb = PTR(int32_t, C_TB);
  int32_t *te = PTR(int32_t, C_TE);
  float *aRot = PTR(float, C_A_ROT);
  float *dRot = PTR(float, C_D_ROT);
  uint8_t *turning = PTR(uint8_t, C_TURNING);
  uint32_t *seen = PTR(uint32_t, C_SEQ);
  float *bodyVx = PTR(float, C_BODY_VX);
  float *bodyVy = PTR(float, C_BODY_VY);
  float *bodySpeed = PTR(float, C_BODY_SPEED);
  const float *rotation = PTR(float, C_ROTATION);
  const float ox = args[CA_ORIGIN_X];
  const float oy = args[CA_ORIGIN_Y];
  const float stepX = args[CA_STEP_X];
  const float stepY = args[CA_STEP_Y];
  const float unit = args[CA_MAX_SPEED] / 16129.0f;
  const float snap2 = args[CA_SNAP2];
  const uint32_t size = 6 + turned;
  uint32_t e = first;
  int32_t taken = 0;
  for (uint32_t k = 0; k < count; k++) {
    if (src + 1 > end) return -1;
    uint32_t jump = *src++;
    if (jump == 255) {
      if (src + 3 > end) return -1;
      jump = (uint32_t)src[0] | (uint32_t)src[1] << 8 | (uint32_t)src[2] << 16;
      src += 3;
    }
    e += jump;
    if (src + size > end || e >= entities || synced[e] == 0) return -1;
    const uint8_t *u = src;
    src += size;
    if (seen[e] != 0 && (int32_t)(seq - seen[e]) <= 0) continue;
    const float x = ox + (float)((uint32_t)u[0] | (uint32_t)u[1] << 8) * stepX;
    const float y = oy + (float)((uint32_t)u[2] | (uint32_t)u[3] << 8) * stepY;
    const float vx = speed_of((int8_t)u[4], unit);
    const float vy = speed_of((int8_t)u[5], unit);
    const float w = way(now, t0[e], te[e]);
    if (seen[e] == 0) {
      ax[e] = x;
      ay[e] = y;
      avx[e] = vx;
      avy[e] = vy;
      t0[e] = te[e] = then;
      if (turned) {
        aRot[e] = direction_of(u[6]);
        dRot[e] = 0.0f;
        turning[e] = 1;
      } else {
        aRot[e] = rotation[e];
        dRot[e] = 0.0f;
      }
    } else {
      /* Where it is drawn now and how fast it goes there, which the new path starts from. */
      const float da = (float)(now - t0[e]) * MS;
      const float db = (float)(now - tb[e]) * MS;
      const float qx = bx[e] + bvx[e] * db;
      const float qy = by[e] + bvy[e] * db;
      float px = qx;
      float py = qy;
      float pvx = bvx[e];
      float pvy = bvy[e];
      if (w < 1.0f) {
        const float gx = qx - (ax[e] + avx[e] * da);
        const float gy = qy - (ay[e] + avy[e] * da);
        const float rate = 1.0f / ((float)(te[e] - t0[e]) * MS);
        px = ax[e] + avx[e] * da + gx * w;
        py = ay[e] + avy[e] * da + gy * w;
        pvx = avx[e] + (bvx[e] - avx[e]) * w + gx * rate;
        pvy = avy[e] + (bvy[e] - avy[e]) * w + gy * rate;
      }
      const float dn = (float)(now - then) * MS;
      const float jx = x + vx * dn - px;
      const float jy = y + vy * dn - py;
      const float angle = aRot[e] + dRot[e] * w;
      if (jx * jx + jy * jy > snap2) {
        ax[e] = x;
        ay[e] = y;
        avx[e] = vx;
        avy[e] = vy;
        t0[e] = te[e] = now;
      } else {
        ax[e] = px;
        ay[e] = py;
        avx[e] = pvx;
        avy[e] = pvy;
        t0[e] = now;
        te[e] = then - now > SHORTEST ? then : now + SHORTEST;
      }
      const float to = turned ? direction_of(u[6]) : half_turn(aRot[e] + dRot[e]);
      aRot[e] = half_turn(angle);
      dRot[e] = half_turn(to - aRot[e]);
      if (turned) turning[e] = 1;
    }
    bx[e] = x;
    by[e] = y;
    bvx[e] = vx;
    bvy[e] = vy;
    tb[e] = then;
    seen[e] = seq;
    bodyVx[e] = vx * 1000.0f;
    bodyVy[e] = vy * 1000.0f;
    bodySpeed[e] = __builtin_sqrtf(vx * vx + vy * vy) * 1000.0f;
    taken++;
  }
  return taken;
}

/* Units [from, to) at `now`: Transform's x and y, and its angle while it turns, written where they change, and marked
   for logic's capture. The units moved. */
EXPORT("net_pose") uint32_t net_pose(const uint32_t *t, uint32_t from, uint32_t to, int32_t now) {
  const float *ax = PTR(float, C_AX);
  const float *ay = PTR(float, C_AY);
  const float *avx = PTR(float, C_AVX);
  const float *avy = PTR(float, C_AVY);
  const float *bx = PTR(float, C_BX);
  const float *by = PTR(float, C_BY);
  const float *bvx = PTR(float, C_BVX);
  const float *bvy = PTR(float, C_BVY);
  const int32_t *t0 = PTR(int32_t, C_T0);
  const int32_t *tb = PTR(int32_t, C_TB);
  const int32_t *te = PTR(int32_t, C_TE);
  float *aRot = PTR(float, C_A_ROT);
  float *dRot = PTR(float, C_D_ROT);
  uint8_t *turning = PTR(uint8_t, C_TURNING);
  const uint32_t *seen = PTR(uint32_t, C_SEQ);
  float *x = PTR(float, C_X);
  float *y = PTR(float, C_Y);
  float *rotation = PTR(float, C_ROTATION);
  float *rotC = PTR(float, C_ROT_C);
  float *rotS = PTR(float, C_ROT_S);
  const uint8_t *active = PTR(uint8_t, C_ACTIVE);
  uint8_t *moved = PTR(uint8_t, C_MOVED);
  uint8_t *turnedMark = PTR(uint8_t, C_TURNED);
  const v128_t vNow = wasm_i32x4_splat(now);
  const v128_t vMs = wasm_f32x4_splat(MS);
  const v128_t vZero = wasm_i32x4_splat(0);
  uint32_t count = 0;
  uint32_t e = from;
  for (; e + 4 <= to; e += 4) {
    const v128_t live = wasm_v128_and(
        wasm_i32x4_ne(wasm_u32x4_extend_low_u16x8(wasm_u16x8_extend_low_u8x16(wasm_v128_load32_zero(active + e))), vZero),
        wasm_i32x4_ne(wasm_v128_load(seen + e), vZero));
    if (!wasm_v128_any_true(live)) continue;
    const v128_t at0 = wasm_v128_load(t0 + e);
    const v128_t ate = wasm_v128_load(te + e);
    const v128_t db = wasm_f32x4_mul(wasm_f32x4_convert_i32x4(wasm_i32x4_sub(vNow, wasm_v128_load(tb + e))), vMs);
    const v128_t qx = wasm_f32x4_add(wasm_v128_load(bx + e), wasm_f32x4_mul(wasm_v128_load(bvx + e), db));
    const v128_t qy = wasm_f32x4_add(wasm_v128_load(by + e), wasm_f32x4_mul(wasm_v128_load(bvy + e), db));
    /* way(): there when now >= te, else (now - t0) / (te - t0), 0 before t0. */
    const v128_t there = wasm_v128_or(wasm_i32x4_ge(vNow, ate), wasm_i32x4_le(ate, at0));
    v128_t px = qx;
    v128_t py = qy;
    if (!wasm_i32x4_all_true(wasm_v128_or(there, wasm_v128_not(live)))) {
      const v128_t since = wasm_i32x4_max(wasm_i32x4_sub(vNow, at0), vZero);
      const v128_t part = wasm_f32x4_div(wasm_f32x4_convert_i32x4(since), wasm_f32x4_convert_i32x4(wasm_i32x4_sub(ate, at0)));
      const v128_t da = wasm_f32x4_mul(wasm_f32x4_convert_i32x4(wasm_i32x4_sub(vNow, at0)), vMs);
      const v128_t fx = wasm_f32x4_add(wasm_v128_load(ax + e), wasm_f32x4_mul(wasm_v128_load(avx + e), da));
      const v128_t fy = wasm_f32x4_add(wasm_v128_load(ay + e), wasm_f32x4_mul(wasm_v128_load(avy + e), da));
      px = wasm_v128_bitselect(qx, wasm_f32x4_add(fx, wasm_f32x4_mul(wasm_f32x4_sub(qx, fx), part)), there);
      py = wasm_v128_bitselect(qy, wasm_f32x4_add(fy, wasm_f32x4_mul(wasm_f32x4_sub(qy, fy), part)), there);
    }
    const v128_t wasX = wasm_v128_load(x + e);
    const v128_t wasY = wasm_v128_load(y + e);
    const v128_t go = wasm_v128_and(live, wasm_v128_or(wasm_f32x4_ne(px, wasX), wasm_f32x4_ne(py, wasY)));
    const uint32_t bits = (uint32_t)wasm_i32x4_bitmask(go);
    if (bits != 0) {
      wasm_v128_store(x + e, wasm_v128_bitselect(px, wasX, go));
      wasm_v128_store(y + e, wasm_v128_bitselect(py, wasY, go));
      for (uint32_t i = 0; i < 4; i++) {
        if (bits >> i & 1) moved[e + i] = 1;
      }
      count += (uint32_t)__builtin_popcount(bits);
    }
  }
  for (; e < to; e++) {
    if (active[e] == 0 || seen[e] == 0) continue;
    const float db = (float)(now - tb[e]) * MS;
    float px = bx[e] + bvx[e] * db;
    float py = by[e] + bvy[e] * db;
    const float w = way(now, t0[e], te[e]);
    if (w < 1.0f) {
      const float da = (float)(now - t0[e]) * MS;
      const float fx = ax[e] + avx[e] * da;
      const float fy = ay[e] + avy[e] * da;
      px = fx + (px - fx) * w;
      py = fy + (py - fy) * w;
    }
    if (px != x[e] || py != y[e]) {
      x[e] = px;
      y[e] = py;
      moved[e] = 1;
      count++;
    }
  }
  /* The angles, of the few that turn. */
  for (e = from; e < to; e++) {
    while (e + 16 <= to && !wasm_v128_any_true(wasm_v128_load(turning + e))) e += 16;
    if (e >= to) break;
    if (turning[e] == 0 || active[e] == 0 || seen[e] == 0) continue;
    const float w = way(now, t0[e], te[e]);
    const float a = half_turn(aRot[e] + dRot[e] * w);
    if (w >= 1.0f) {
      aRot[e] = a;
      dRot[e] = 0.0f;
      turning[e] = 0;
    }
    double sn;
    double cs;
    weed_sincos((double)a, &sn, &cs);
    rotation[e] = a;
    rotC[e] = (float)cs;
    rotS[e] = (float)sn;
    turnedMark[e] = 1;
  }
  return count;
}
