/* The network's movement (docs/internal/MULTIPLAYER_PLAN.md; src/core/network/): on the host, which units are no longer
   where the client has them, and their packets; on the client, what a packet says of each unit, and where to draw it.

   The client carries a unit along its last velocity, and the host does the same sum on what it last sent (as the client
   reads it, after its rounding), so a unit that stands or walks straight needs nothing. Both sides compute in floats with
   the same operations: what the host thinks the client has is what it has.

   net_measure   host: each unit's mark, 0 or how far off it is and how long it waits
   net_rank      host: how many of each mark, when they do not all fit
   net_pack      host: a packet's units, from the marks
   net_new       host: the units the client knows nothing of
   net_tell      host: of those, where each is and which way it faces, for the packet that has its spawn
   net_gone      host: a packet of those the client was told of that are no more
   net_unpack    client: a packet's units into the path each one is on
   net_pose      client: the pose at a time of each unit that moves, into Transform, marked

   A record is the unit's place (its distance from the one before), x and y, and its velocity in 8 bits an axis; 7 bytes, and
   a direction where it turned. A near one has the last 8 bits of x and y and not 16: the client is off by less than half of
   what they go round, so the rest is what its own path says. That is only so when it has what the unit was last told,
   which it says (its acks): the packets come in any order. A near one of a unit that walks on as it was told has 12 bits an
   axis of velocity: 8 leave it a pixel off in half a second, and an army on the march was sent again and again for that.

   What each side keeps of its units is in blocks of four (NET_SENT_FIELDS, NET_PATH_FIELDS in src/wasm/kernelTables.js):
   one pointer, each field's four values in one load, a block's cache lines in their order. Times are the host's clock in
   eighths of a millisecond (i32). Every pointer is a byte offset into the engine block, from the side's table
   (NET_HOST_SLOTS, NET_CLIENT_SLOTS). tests/reference/netStateJs.mjs is the same arithmetic in JavaScript, one unit at a
   time, a column a field. */
#include <stdint.h>
#include <wasm_simd128.h>

#include "fdlibmSincos.h"
#include "fdlibmAtan2.h"
#include "gen/netHostTable.h"
#include "gen/netHostArgs.h"
#include "gen/netResults.h"
#include "gen/netSentFields.h"
#include "gen/netPathFields.h"
#include "gen/netClientTable.h"
#include "gen/netClientArgs.h"

#define PTR(T, c) ((T *)(uintptr_t)t[c])
#define INLINE static inline __attribute__((always_inline))
#define EXPORT(name) __attribute__((export_name(name)))

/* The marks: two a doubling of the squared distance, 1 at the tolerance (src/core/network/netStateLayout.js NET_BUCKETS). */
#define BUCKETS 31
#define RANK 31
#define FINE 32
#define NEAR 64
#define TURNED 128
/* Fine and not near is no other's: a unit the client knows nothing of, and one it was told of and has not said it has. */
#define NEW (BUCKETS | FINE)
#define YOUNG (TURNED | FINE)
/* A unit's key: its life, and how far the client is with it. */
#define SEEN 0
#define TOLD 1
#define THERE 2
#define NOBODY (-4) /* the key of a place nobody was seen in: no life's */
/* A record's kind (statePacket.js), in the order of the mark's bits. */
#define KIND_TURNS 1
#define KIND_NEAR 2
#define KIND_FINE 4 /* near, and without a direction */
#define KIND_YOUNG 8 /* as one that turned, in a packet that waits for the one it was told in */
/* What a velocity's bits name, up and down from 0. */
#define SPEEDS 127.0f
#define FINE_SPEEDS 2047.0f
/* A unit walks on as it was told while what it is off by is what a velocity's rounding makes of the time: half a step an axis
   is sqrt(speed * the most) / 127; this, squared, with the sum of the axes for the speed, and some room. */
#define STEADY (2.5f / 16129.0f)
/* A near record is for a unit within this many near steps, of the 127 there are: what is left is for the rounding. */
#define NEAR_MOST 120
/* A turn counts as this mark's distance (4 px at a tolerance of 1). When not every marked unit fits, the furthest off go
   first, so one a little off, or that only turned, could wait for good: its mark grows with the time since it was last
   sent, one each quarter of a second (eighths of a ms, as a shift): in 8 s it goes before anyone. */
#define TURN_MARK 5
#define AGE_SHIFT 11
#define AGE_MOST 31
/* When not all fit, one that the client does not look at waits as one this many marks less off: four times nearer. */
#define UNSEEN_MARKS 8
/* A unit's most bytes: its place (1, or 4), x and y, the velocity, the direction; and what a store of 8 runs past them. */
#define UNIT_MOST 14
#define MS 0.125f
#define PI_F 3.14159265358979323846f
#define TURN_F 6.28318530717958647692f
/* A new path begins at least this long (eighths of a ms) before it is reached: 60 ms. */
#define SHORTEST 480
/* A unit's state on the client: it is not yet, or never, where it stands; it turns. */
#define MOVES 1
#define TURNS 2

/* Field f of a block of four units: a vector, or one unit's value. */
#define FOUR(block, f) (wasm_v128_load((block) + (f)*4))
#define PUT4(block, f, v) (wasm_v128_store((block) + (f)*4, (v)))
#define OF(base, fields, e, f) ((base)[((e) >> 2) * ((fields)*4) + (f)*4 + ((e)&3)])

/* A value the compiler takes for no constant: made once, before a loop, and kept in a register. A v128.const goes where it
   is used, and V8 makes it again there, three instructions a time. */
INLINE v128_t held(v128_t v) {
  __asm__("" : "+r"(v));
  return v;
}

/* Four bytes, all ones in the lanes of those with a bit of `bit`: tested where they lie, not widened (which V8 does a lane
   at a time). */
INLINE v128_t with(uint32_t four, uint32_t bit) {
  const v128_t bits = wasm_u32x4_make(bit, bit << 8, bit << 16, bit << 24);
  return wasm_i32x4_ne(wasm_v128_and(wasm_i32x4_splat((int32_t)four), bits), wasm_i32x4_splat(0));
}
INLINE uint32_t bytes4(const uint8_t *p) {
  uint32_t four;
  __builtin_memcpy(&four, p, 4);
  return four;
}

/* Which of the four units from e are in [from, to). */
INLINE v128_t inside(uint32_t e, uint32_t from, uint32_t to) {
  const v128_t i = wasm_i32x4_add(wasm_i32x4_splat((int32_t)e), wasm_i32x4_const(0, 1, 2, 3));
  return wasm_v128_and(wasm_u32x4_ge(i, wasm_i32x4_splat((int32_t)from)), wasm_u32x4_lt(i, wasm_i32x4_splat((int32_t)to)));
}

typedef struct {
  const float *x, *y, *c, *s;
  const int32_t *life;
  const uint8_t *active;
  float *keep;
  float *sent;
  uint8_t *mark;
  v128_t loX, hiX, loY, hiY, invTol2, cosTol, now, acked, nearX, nearY, steady;
  v128_t left, top, right, bottom, invOutTol2;
} Measure;

/* Four units: their marks, and how many have one. `lanes`: the ones that are the caller's (`all`: every one). */
INLINE uint32_t measure4(const Measure *m, uint32_t e, v128_t lanes, const int all) {
  const v128_t zero = wasm_i32x4_splat(0);
  const v128_t on = with(bytes4(m->active + e), 1);
  const v128_t live = all ? on : wasm_v128_and(on, lanes);
  const v128_t x = wasm_v128_load(m->x + e);
  const v128_t y = wasm_v128_load(m->y + e);
  float *keep = m->keep + e * 2;
  float *sent = m->sent + e * S_COUNT;
  wasm_v128_store(keep, all ? x : wasm_v128_bitselect(x, wasm_v128_load(keep), lanes));
  wasm_v128_store(keep + 4, all ? y : wasm_v128_bitselect(y, wasm_v128_load(keep + 4), lanes));
  const v128_t at = FOUR(sent, S_AT);
  const v128_t key = FOUR(sent, S_KEY);
  /* A life's own number is odd; one born since the slot's copy of them has the one before (logicCapture.js capturedLife). */
  const v128_t seen = wasm_i32x4_shl(wasm_v128_or(wasm_v128_load(m->life + e), wasm_i32x4_splat(1)), 2);
  const v128_t there = wasm_i32x4_eq(key, wasm_v128_or(seen, wasm_i32x4_splat(THERE)));
  const v128_t told = wasm_i32x4_eq(key, wasm_v128_or(seen, wasm_i32x4_splat(TOLD)));
  const v128_t known = wasm_v128_or(there, told);
  const v128_t since = wasm_i32x4_sub(m->now, at);
  const v128_t dt = wasm_f32x4_mul(wasm_f32x4_convert_i32x4(since), wasm_f32x4_splat(MS));
  /* A position is told within an eighth of the world outside it (place): past that a unit is told at the edge, standing, and
     is where it was told. Else it was off by more on every send, for good. */
  const v128_t ex = wasm_f32x4_sub(wasm_f32x4_pmax(m->loX, wasm_f32x4_pmin(m->hiX, x)),
                                   wasm_f32x4_add(FOUR(sent, S_X), wasm_f32x4_mul(FOUR(sent, S_VX), dt)));
  const v128_t ey = wasm_f32x4_sub(wasm_f32x4_pmax(m->loY, wasm_f32x4_pmin(m->hiY, y)),
                                   wasm_f32x4_add(FOUR(sent, S_Y), wasm_f32x4_mul(FOUR(sent, S_VY), dt)));
  const v128_t off2 = wasm_f32x4_add(wasm_f32x4_mul(ex, ex), wasm_f32x4_mul(ey, ey));
  /* What the client does not look at is told when it is further off, and not that it turned. */
  const v128_t view = wasm_v128_and(wasm_v128_and(wasm_f32x4_ge(x, m->left), wasm_f32x4_le(x, m->right)),
                                    wasm_v128_and(wasm_f32x4_ge(y, m->top), wasm_f32x4_le(y, m->bottom)));
  const v128_t ratio = wasm_f32x4_mul(off2, wasm_v128_bitselect(m->invTol2, m->invOutTol2, view));
  const v128_t far = wasm_f32x4_gt(ratio, wasm_f32x4_splat(1.0f));
  /* Most units face 0 and always did: the sines are read only where one does not. */
  const v128_t c = wasm_v128_load(m->c + e);
  const v128_t sc = FOUR(sent, S_C);
  v128_t turned = zero;
  if (!wasm_i32x4_all_true(wasm_v128_and(wasm_f32x4_eq(c, wasm_f32x4_splat(1.0f)), wasm_f32x4_eq(sc, wasm_f32x4_splat(1.0f))))) {
    const v128_t dot = wasm_f32x4_add(wasm_f32x4_mul(c, sc), wasm_f32x4_mul(wasm_v128_load(m->s + e), FOUR(sent, S_S)));
    turned = wasm_v128_and(wasm_v128_and(known, view), wasm_f32x4_lt(dot, m->cosTol));
  }
  const v128_t off = wasm_v128_and(live, wasm_v128_or(wasm_v128_not(known), wasm_v128_or(far, turned)));
  if (!wasm_v128_any_true(off)) {
    if (all) {
      __builtin_memset(m->mark + e, 0, 4);
      return 0;
    }
  }
  /* How far: ratio's exponent and the bit after it, from 1. */
  v128_t rank = wasm_i32x4_sub(wasm_u32x4_shr(ratio, 22), wasm_i32x4_splat(253));
  rank = wasm_i32x4_sub(wasm_i32x4_min(rank, wasm_i32x4_splat(BUCKETS - 1)), wasm_v128_andnot(wasm_i32x4_splat(UNSEEN_MARKS), view));
  rank = wasm_v128_and(wasm_i32x4_max(rank, wasm_i32x4_splat(1)), far);
  rank = wasm_i32x4_max(rank, wasm_v128_and(turned, wasm_i32x4_splat(TURN_MARK)));
  const v128_t age = wasm_i32x4_max(zero, wasm_i32x4_min(wasm_i32x4_shr(since, AGE_SHIFT), wasm_i32x4_splat(AGE_MOST)));
  rank = wasm_i32x4_min(wasm_i32x4_add(rank, age), wasm_i32x4_splat(BUCKETS - 1));
  const v128_t near = wasm_v128_and(wasm_v128_and(there, wasm_i32x4_le(at, m->acked)), wasm_v128_and(wasm_f32x4_le(wasm_f32x4_abs(ex), m->nearX),
                                                                             wasm_f32x4_le(wasm_f32x4_abs(ey), m->nearY)));
  const v128_t speed = wasm_f32x4_add(wasm_f32x4_abs(FOUR(sent, S_VX)), wasm_f32x4_abs(FOUR(sent, S_VY)));
  const v128_t steady = wasm_v128_andnot(
      wasm_f32x4_le(off2, wasm_f32x4_mul(wasm_f32x4_mul(speed, m->steady), wasm_f32x4_mul(dt, dt))), turned);
  rank = wasm_v128_or(rank, wasm_v128_and(near, wasm_v128_or(wasm_i32x4_splat(NEAR), wasm_v128_and(steady, wasm_i32x4_splat(FINE)))));
  rank = wasm_v128_or(rank, wasm_v128_bitselect(wasm_i32x4_splat(YOUNG), wasm_v128_and(turned, wasm_i32x4_splat(TURNED)), told));
  rank = wasm_v128_and(off, wasm_v128_bitselect(rank, wasm_i32x4_splat(NEW), known));
  const v128_t two = wasm_u16x8_narrow_i32x4(rank, rank);
  const uint32_t marks = (uint32_t)wasm_i32x4_extract_lane(wasm_u8x16_narrow_i16x8(two, two), 0);
  if (all) {
    __builtin_memcpy(m->mark + e, &marks, 4);
  } else {
    for (uint32_t i = 0; i < 4; i++) {
      if (((uint32_t)wasm_i32x4_bitmask(lanes) >> i) & 1) m->mark[e + i] = (uint8_t)(marks >> (i * 8));
    }
  }
  /* A unit first seen in this send has no velocity yet: its place is known from here on. */
  const v128_t first = wasm_v128_and(live, wasm_v128_andnot(wasm_i32x4_ne(key, seen), known));
  if (wasm_v128_any_true(first)) {
    PUT4(sent, S_KEY, wasm_v128_bitselect(seen, key, first));
    PUT4(sent, S_AT, wasm_v128_bitselect(m->now, at, first));
  }
  return (uint32_t)__builtin_popcount((uint32_t)wasm_i32x4_bitmask(off));
}

/* Units [from, to): their marks. How many have one. `acked`: the client has what was sent until then. */
EXPORT("net_measure") uint32_t net_measure(const uint32_t *t, uint32_t from, uint32_t to, int32_t now, int32_t acked) {
  const float *args = PTR(float, H_ARGS);
  const float loX = args[HA_ORIGIN_X];
  const float loY = args[HA_ORIGIN_Y];
  const Measure m = {
      PTR(float, H_X), PTR(float, H_Y), PTR(float, H_C), PTR(float, H_S), PTR(int32_t, H_LIFE), PTR(uint8_t, H_ACTIVE),
      PTR(float, H_KEEP), PTR(float, H_SENT), PTR(uint8_t, H_MARK),
      wasm_f32x4_splat(loX), wasm_f32x4_splat(loX + args[HA_STEP_X] * 65535.0f),
      wasm_f32x4_splat(loY), wasm_f32x4_splat(loY + args[HA_STEP_Y] * 65535.0f),
      wasm_f32x4_splat(args[HA_INV_TOL2]), wasm_f32x4_splat(args[HA_COS_TOL]), wasm_i32x4_splat(now),
      wasm_i32x4_splat(acked), wasm_f32x4_splat(args[HA_NEAR_STEP_X] * NEAR_MOST), wasm_f32x4_splat(args[HA_NEAR_STEP_Y] * NEAR_MOST),
      wasm_f32x4_splat(args[HA_MAX_SPEED] * STEADY),
      wasm_f32x4_splat(args[HA_VIEW_LEFT]), wasm_f32x4_splat(args[HA_VIEW_TOP]), wasm_f32x4_splat(args[HA_VIEW_RIGHT]),
      wasm_f32x4_splat(args[HA_VIEW_BOTTOM]), wasm_f32x4_splat(args[HA_INV_OUT_TOL2])};
  uint32_t count = 0;
  uint32_t e = from & ~3u;
  const uint32_t last = to & ~3u;
  if (e < from) {
    count += measure4(&m, e, inside(e, from, to), 0);
    e += 4;
  }
  for (; e < last; e += 4) {
    /* An empty stretch of a pool. */
    if (bytes4(m.active + e) == 0) {
      __builtin_memset(m.mark + e, 0, 4);
      continue;
    }
    count += measure4(&m, e, m.now, 1);
  }
  if (e < to) count += measure4(&m, e, inside(e, from, to), 0);
  return count;
}

/* The marks of units [from, to) into the histogram (its first entry is mark 1's). */
EXPORT("net_rank") void net_rank(const uint32_t *t, uint32_t from, uint32_t to) {
  const uint8_t *mark = PTR(uint8_t, H_MARK);
  uint32_t *histogram = PTR(uint32_t, H_HISTOGRAM);
  for (uint32_t e = from; e < to; e++) {
    while (e + 16 <= to && !wasm_v128_any_true(wasm_v128_load(mark + e))) e += 16;
    if (e >= to) break;
    if (mark[e] != 0) histogram[(mark[e] & RANK) - 1]++;
  }
}

INLINE uint32_t direction_byte(float c, float s) {
  const double a = fd_atan2((double)s, (double)c);
  return (uint32_t)(int32_t)__builtin_rint(a * (256.0 / 6.283185307179586476925)) & 255u;
}

INLINE float direction_of(uint32_t q) {
  /* -pi to pi. */
  return (float)(int32_t)(int8_t)q * (TURN_F / 256.0f);
}

/* A record's place in its packet: 0 for the first, whose index the packet has, else how far it is from the one before. */
INLINE uint8_t *put_place(uint8_t *out, uint32_t e, uint32_t last, uint32_t count, int32_t *results) {
  if (count == 0) {
    results[R_FIRST] = (int32_t)e;
    *out = 0;
    return out + 1;
  }
  const uint32_t jump = e - last;
  if (jump < 255) {
    *out = (uint8_t)jump;
    return out + 1;
  }
  out[0] = 255;
  out[1] = (uint8_t)jump;
  out[2] = (uint8_t)(jump >> 8);
  out[3] = (uint8_t)(jump >> 16);
  return out + 4;
}

/* What the records of a kind share: held in registers through a packet. */
typedef struct {
  const float *keep, *kept, *c, *s;
  float *sent;
  int32_t now;
  float most2;
  v128_t origin, scale, step, most, speeds, sign, vSpeeds, invDt;
} Teller;

INLINE Teller teller(const uint32_t *t, int32_t now, const uint32_t near, const uint32_t fine) {
  const float *args = PTR(float, H_ARGS);
  const float maxSpeed = args[HA_MAX_SPEED];
  const float invMax = 1.0f / maxSpeed;
  const float unit = maxSpeed / (fine ? FINE_SPEEDS * FINE_SPEEDS : SPEEDS * SPEEDS);
  return (Teller){
      PTR(float, H_KEEP), PTR(float, H_KEPT), PTR(float, H_C), PTR(float, H_S), PTR(float, H_SENT), now,
      maxSpeed * 2.0f * (maxSpeed * 2.0f),
      wasm_f32x4_make(args[HA_ORIGIN_X], args[HA_ORIGIN_Y], 0.0f, 0.0f),
      wasm_f32x4_make(args[near ? HA_INV_NEAR_X : HA_INV_STEP_X], args[near ? HA_INV_NEAR_Y : HA_INV_STEP_Y], invMax, invMax),
      wasm_f32x4_make(args[near ? HA_NEAR_STEP_X : HA_STEP_X], args[near ? HA_NEAR_STEP_Y : HA_STEP_Y], unit, unit),
      near ? wasm_f32x4_make(args[HA_NEAR_MOST_X], args[HA_NEAR_MOST_Y], 1.0f, 1.0f)
           : held(wasm_f32x4_const(65535.0f, 65535.0f, 1.0f, 1.0f)),
      held(wasm_i32x4_const(0, 0, -1, -1)),
      held(wasm_i32x4_const(0, 0, (int32_t)0x80000000, (int32_t)0x80000000)),
      held(wasm_f32x4_splat(fine ? FINE_SPEEDS : SPEEDS)),
      wasm_f32x4_splat(args[HA_INV_DT])};
}

/* Unit e's record after its place, and what the client has of it from then on. `fresh`: it may be first seen in this send. */
INLINE uint8_t *tell(const Teller *m, uint32_t e, uint8_t *out, const uint32_t turned, const uint32_t near, const uint32_t fine,
                     const uint32_t fresh) {
  float *block = m->sent + (e & ~3u) * S_COUNT + (e & 3);
  int32_t *at = (int32_t *)block + S_AT * 4;
  const uint32_t k = (e & ~3u) * 2 + (e & 3);
  /* x, y, and its velocity since the send before: none for one first seen in this send, nor for one that jumped. */
  const v128_t p = wasm_v128_load32_lane(m->keep + k + 4, wasm_v128_load32_zero(m->keep + k), 1);
  const v128_t q = wasm_v128_load32_lane(m->kept + k + 4, wasm_v128_load32_zero(m->kept + k), 1);
  const v128_t v = wasm_f32x4_mul(wasm_f32x4_sub(p, q), m->invDt);
  const v128_t v2 = wasm_f32x4_mul(v, v);
  const uint32_t still = (fresh && *at == m->now) | !(wasm_f32x4_extract_lane(v2, 0) + wasm_f32x4_extract_lane(v2, 1) <= m->most2);
  const v128_t raw = wasm_i32x4_shuffle(p, still ? wasm_i32x4_splat(0) : v, 0, 1, 4, 5);
  /* A position: its steps from the origin, 0 to 65535 (a NaN is a 0). A speed: the square root of its share of the most,
     in 127ths (2047ths), so the slow ones are the finest. */
  const v128_t part = wasm_f32x4_mul(wasm_v128_andnot(wasm_f32x4_sub(raw, m->origin), m->sign), m->scale);
  const v128_t share = wasm_f32x4_pmin(m->most, wasm_f32x4_pmax(wasm_f32x4_splat(0.0f), part));
  v128_t base = wasm_i32x4_splat(0);
  if (near) {
    /* The steps the client has it at: its path, as net_unpack has it. */
    const v128_t was = wasm_v128_load32_lane(block + S_Y * 4, wasm_v128_load32_zero(block + S_X * 4), 1);
    const v128_t went = wasm_v128_load32_lane(block + S_VY * 4, wasm_v128_load32_zero(block + S_VX * 4), 1);
    const v128_t dt = wasm_f32x4_splat((float)(m->now - *at) * MS);
    base = wasm_i32x4_trunc_sat_f32x4(wasm_f32x4_nearest(
        wasm_f32x4_mul(wasm_f32x4_sub(wasm_f32x4_add(was, wasm_f32x4_mul(went, dt)), m->origin), m->scale)));
  }
  const v128_t root = wasm_f32x4_mul(wasm_f32x4_sqrt(share), m->vSpeeds);
  v128_t steps = wasm_f32x4_nearest(wasm_v128_bitselect(root, share, m->speeds));
  /* Told at the edge: standing on that axis. */
  const v128_t edge = wasm_v128_or(wasm_f32x4_eq(steps, wasm_f32x4_splat(0.0f)), wasm_f32x4_eq(steps, m->most));
  steps = wasm_v128_andnot(steps, wasm_v128_and(wasm_i32x4_shuffle(edge, edge, 0, 1, 0, 1), m->speeds));
  /* As the client reads it. */
  const v128_t size = wasm_v128_bitselect(wasm_f32x4_mul(steps, steps), steps, m->speeds);
  const v128_t signs = wasm_v128_and(raw, m->sign);
  const v128_t told = wasm_f32x4_add(m->origin, wasm_v128_or(wasm_f32x4_mul(size, m->step), signs));
  wasm_v128_store32_lane(block + S_X * 4, told, 0);
  wasm_v128_store32_lane(block + S_Y * 4, told, 1);
  wasm_v128_store32_lane(block + S_VX * 4, told, 2);
  wasm_v128_store32_lane(block + S_VY * 4, told, 3);
  const v128_t whole = wasm_i32x4_trunc_sat_f32x4(wasm_v128_or(steps, signs));
  if (near) {
    /* `base` has nothing in the speeds' lanes that a byte of theirs keeps: they are not subtracted from. */
    const v128_t off = wasm_i32x4_sub(whole, wasm_v128_andnot(base, m->speeds));
    if (fine) {
      const uint32_t both = ((uint32_t)wasm_i32x4_extract_lane(whole, 2) & 0xfffu) | (uint32_t)wasm_i32x4_extract_lane(whole, 3) << 12;
      const uint32_t place = ((uint32_t)wasm_i32x4_extract_lane(off, 0) & 255u) | ((uint32_t)wasm_i32x4_extract_lane(off, 1) & 255u) << 8;
      const uint64_t record = place | (uint64_t)(both & 0xffffffu) << 16;
      __builtin_memcpy(out, &record, 8);
      out += 5;
    } else {
      wasm_v128_store32_lane(out, wasm_i8x16_shuffle(off, off, 0, 4, 8, 12, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0), 0);
      out += 4;
    }
  } else {
    wasm_v128_store64_lane(out, wasm_i8x16_shuffle(whole, whole, 0, 1, 4, 5, 8, 12, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0), 0);
    out += 6;
  }
  if (turned) {
    const uint32_t d = direction_byte(m->c[e], m->s[e]);
    *out++ = (uint8_t)d;
    double sn;
    double cs;
    weed_sincos((double)direction_of(d), &sn, &cs);
    block[S_C * 4] = (float)cs;
    block[S_S * 4] = (float)sn;
  }
  *at = m->now;
  return out;
}

INLINE uint32_t pack(const uint32_t *t, uint32_t from, uint32_t to, int32_t now, uint8_t *out, const uint8_t *end,
                     uint32_t least, const uint32_t kind) {
  const uint32_t young = kind & KIND_YOUNG;
  const uint32_t turned = young ? 1 : kind & KIND_TURNS;
  const uint32_t near = kind & KIND_NEAR;
  const uint32_t fine = kind & KIND_FINE;
  const Teller m = teller(t, now, near, fine);
  uint8_t *mark = PTR(uint8_t, H_MARK);
  int32_t *results = PTR(int32_t, H_RESULTS);
  const v128_t vKind = wasm_i8x16_splat((int8_t)(young ? YOUNG : (turned ? TURNED : 0) | (near ? NEAR : 0) | (fine ? FINE : 0)));
  const v128_t vLeast = wasm_i8x16_splat((int8_t)least);
  const uint8_t *begin = out;
  int32_t quota = results[R_QUOTA];
  uint32_t count = 0;
  uint32_t last = 0;
  uint32_t stop = to;
  for (uint32_t base = from & ~15u; base < to; base += 16) {
    /* Of sixteen, the ones this call takes: a bit each, so what goes and what does not costs no guess an entity. */
    const v128_t marks = wasm_v128_load(mark + base);
    const v128_t mine = wasm_i8x16_eq(wasm_v128_and(marks, wasm_i8x16_splat((int8_t)(TURNED | NEAR | FINE))), vKind);
    uint32_t bits = (uint32_t)wasm_i8x16_bitmask(
        wasm_v128_and(mine, wasm_i8x16_ge(wasm_v128_and(marks, wasm_i8x16_splat(RANK)), vLeast)));
    if (base < from) bits &= 0xffffffffu << (from - base);
    if (to - base < 16) bits &= (1u << (to - base)) - 1;
    while (bits != 0) {
      const uint32_t e = base + (uint32_t)__builtin_ctz(bits);
      bits &= bits - 1;
      if ((mark[e] & RANK) == least && quota-- <= 0) continue;
      if (out + UNIT_MOST > end) {
        if ((mark[e] & RANK) == least) quota++;
        stop = e;
        goto full;
      }
      out = put_place(out, e, last, count, results);
      last = e;
      count++;
      mark[e] = 0;
      out = tell(&m, e, out, turned, near, fine, 0);
    }
  }
full:
  results[R_COUNT] = (int32_t)count;
  results[R_BYTES] = (int32_t)(out - begin);
  results[R_QUOTA] = quota < 0 ? 0 : quota;
  return stop;
}

/* The units of [from, to) with a NEW mark into `out`, `most` at most. How many. */
EXPORT("net_new") uint32_t net_new(const uint32_t *t, uint32_t from, uint32_t to, int32_t *out, uint32_t most) {
  const uint8_t *mark = PTR(uint8_t, H_MARK);
  uint32_t count = 0;
  for (uint32_t base = from & ~15u; base < to; base += 16) {
    uint32_t bits = (uint32_t)wasm_i8x16_bitmask(wasm_i8x16_eq(wasm_v128_load(mark + base), wasm_i8x16_splat(NEW)));
    if (base < from) bits &= 0xffffffffu << (from - base);
    if (to - base < 16) bits &= (1u << (to - base)) - 1;
    while (bits != 0) {
      if (count == most) return count;
      out[count++] = (int32_t)(base + (uint32_t)__builtin_ctz(bits));
      bits &= bits - 1;
    }
  }
  return count;
}

/* The `count` units of `list`, NEW and in their order, into `out`: each its place, x, y, its velocity and its direction. They
   are TOLD from now on. The bytes; results[first] the first one's index. */
EXPORT("net_tell") uint32_t net_tell(const uint32_t *t, const int32_t *list, uint32_t count, int32_t now, uint8_t *out) {
  const Teller m = teller(t, now, 0, 0);
  int32_t *keys = PTR(int32_t, H_SENT);
  uint8_t *known = PTR(uint8_t, H_KNOWN);
  uint8_t *mark = PTR(uint8_t, H_MARK);
  int32_t *results = PTR(int32_t, H_RESULTS);
  const uint8_t *begin = out;
  uint32_t last = 0;
  for (uint32_t k = 0; k < count; k++) {
    const uint32_t e = (uint32_t)list[k];
    out = put_place(out, e, last, k, results);
    last = e;
    out = tell(&m, e, out, 1, 0, 0, 1);
    OF(keys, S_COUNT, e, S_KEY) |= TOLD;
    known[e] = 1;
    mark[e] = 0;
  }
  return (uint32_t)(out - begin);
}

/* Those of [from, to) that the client was told of and that are no more, into `out` until `end`: each its place, as in the
   other records, and the two last bytes of its life. The index it stopped at; results as net_pack's. */
EXPORT("net_gone") uint32_t net_gone(const uint32_t *t, uint32_t from, uint32_t to, uint8_t *out, const uint8_t *end) {
  uint8_t *known = PTR(uint8_t, H_KNOWN);
  const uint8_t *active = PTR(uint8_t, H_ACTIVE);
  int32_t *keys = PTR(int32_t, H_SENT);
  int32_t *results = PTR(int32_t, H_RESULTS);
  const uint8_t *begin = out;
  uint32_t count = 0;
  uint32_t last = 0;
  uint32_t stop = to;
  const v128_t one = wasm_i8x16_splat(1);
  for (uint32_t base = from & ~15u; base < to; base += 16) {
    uint32_t bits = (uint32_t)wasm_i8x16_bitmask(wasm_v128_andnot(wasm_i8x16_eq(wasm_v128_load(known + base), one),
                                                                  wasm_i8x16_eq(wasm_v128_load(active + base), one)));
    if (base < from) bits &= 0xffffffffu << (from - base);
    if (to - base < 16) bits &= (1u << (to - base)) - 1;
    while (bits != 0) {
      const uint32_t e = base + (uint32_t)__builtin_ctz(bits);
      bits &= bits - 1;
      if (out + 6 > end) {
        stop = e;
        goto full;
      }
      out = put_place(out, e, last, count, results);
      last = e;
      count++;
      int32_t *key = &OF(keys, S_COUNT, e, S_KEY);
      const uint32_t life = (uint32_t)*key >> 2;
      out[0] = (uint8_t)life;
      out[1] = (uint8_t)(life >> 8);
      out += 2;
      *key = NOBODY;
      known[e] = 0;
    }
  }
full:
  results[R_COUNT] = (int32_t)count;
  results[R_BYTES] = (int32_t)(out - begin);
  return stop;
}

/* The marked units of [from, to) whose record is of `kind` into `out` until `end`: those of
   a mark over `least`, and of `least` itself as many as results[quota]. The index it stopped at, `to` when it took them
   all; results: the units, the first one's index, the bytes. What it wrote is what the client has from now on. */
EXPORT("net_pack") uint32_t net_pack(const uint32_t *t, uint32_t from, uint32_t to, int32_t now, uint8_t *out,
                                     const uint8_t *end, uint32_t least, uint32_t kind) {
  switch (kind) {
    case 0: return pack(t, from, to, now, out, end, least, 0);
    case KIND_TURNS: return pack(t, from, to, now, out, end, least, KIND_TURNS);
    case KIND_NEAR: return pack(t, from, to, now, out, end, least, KIND_NEAR);
    case KIND_NEAR | KIND_FINE: return pack(t, from, to, now, out, end, least, KIND_NEAR | KIND_FINE);
    case KIND_YOUNG: return pack(t, from, to, now, out, end, least, KIND_YOUNG);
    default: return pack(t, from, to, now, out, end, least, KIND_NEAR | KIND_TURNS);
  }
}

INLINE float speed_of(int32_t q, float unit) {
  const float v = (float)(q * q) * unit;
  return q < 0 ? -v : v;
}

/* A near record's position: `off` its steps past the ones the client has it at, `has`. */
INLINE float near_place(uint8_t off, float has, float origin, float inverse, float step) {
  const int32_t base = __builtin_wasm_trunc_saturate_s_i32_f32(__builtin_nearbyintf((has - origin) * inverse));
  return origin + (float)(base + (int8_t)off) * step;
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

/* A packet's `count` units from `src` (its bytes until `end`), the first at `first`: number `seq`, of the host's time
   `then`, while the client draws `now`. Each goes from the path it is drawn on to the one told, which it reaches when the
   client draws `then`. A unit's older news is passed over. The units taken, or -1 for a packet that is not one: past its
   bytes or `entities`, of a class that is not synced, or near a place that was never told (what came before stays taken). */
EXPORT("net_unpack") int32_t net_unpack(const uint32_t *t, const uint8_t *src, const uint8_t *end, uint32_t first,
                                        uint32_t count, uint32_t kind, uint32_t seq, int32_t then, int32_t now,
                                        uint32_t entities) {
  const float *args = PTR(float, C_ARGS);
  const uint8_t *synced = PTR(uint8_t, C_SYNCED);
  uint8_t *state = PTR(uint8_t, C_STATE);
  float *path = PTR(float, C_PATH);
  const float ox = args[CA_ORIGIN_X];
  const float oy = args[CA_ORIGIN_Y];
  const float stepX = args[CA_STEP_X];
  const float stepY = args[CA_STEP_Y];
  const uint32_t fine = kind & KIND_FINE;
  const float unit = args[CA_MAX_SPEED] / (fine ? FINE_SPEEDS * FINE_SPEEDS : SPEEDS * SPEEDS);
  const float snap2 = args[CA_SNAP2];
  const uint32_t turned = kind & KIND_YOUNG ? 1 : kind & KIND_TURNS;
  const uint32_t near = kind & KIND_NEAR;
  const uint32_t size = (near ? 4 : 6) + turned + (fine ? 1 : 0);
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
    float *p = path + (e & ~3u) * P_COUNT + (e & 3);
    int32_t *pi = (int32_t *)p;
    const uint32_t seen = (uint32_t)pi[P_SEQ * 4];
    if (seen != 0 && (int32_t)(seq - seen) <= 0) continue;
    float x;
    float y;
    if (near) {
      if (seen == 0) return -1;
      const float dt = (float)(then - pi[P_TB * 4]) * MS;
      x = near_place(u[0], p[P_BX * 4] + p[P_BVX * 4] * dt, ox, args[CA_INV_NEAR_X], args[CA_NEAR_STEP_X]);
      y = near_place(u[1], p[P_BY * 4] + p[P_BVY * 4] * dt, oy, args[CA_INV_NEAR_Y], args[CA_NEAR_STEP_Y]);
      u += 2;
    } else {
      x = ox + (float)((uint32_t)u[0] | (uint32_t)u[1] << 8) * stepX;
      y = oy + (float)((uint32_t)u[2] | (uint32_t)u[3] << 8) * stepY;
      u += 4;
    }
    /* 8 bits an axis, or 12. */
    const uint32_t both = fine ? (uint32_t)u[0] | (uint32_t)u[1] << 8 | (uint32_t)u[2] << 16 : 0;
    const float vx = speed_of(fine ? (int32_t)(both << 20) >> 20 : (int8_t)u[0], unit);
    const float vy = speed_of(fine ? (int32_t)(both << 8) >> 20 : (int8_t)u[1], unit);
    float *aRot = PTR(float, C_A_ROT) + e;
    float *dRot = PTR(float, C_D_ROT) + e;
    uint32_t does = state[e] | MOVES;
    if (seen == 0) {
      p[P_AX * 4] = x;
      p[P_AY * 4] = y;
      p[P_AVX * 4] = vx;
      p[P_AVY * 4] = vy;
      pi[P_T0 * 4] = pi[P_TE * 4] = then;
      *aRot = turned ? direction_of(u[2]) : PTR(float, C_ROTATION)[e];
      *dRot = 0.0f;
      if (turned) does |= TURNS;
    } else {
      /* Where it is drawn now and how fast it goes there, which the new path starts from. */
      const int32_t t0 = pi[P_T0 * 4];
      const int32_t te = pi[P_TE * 4];
      const float w = way(now, t0, te);
      const float db = (float)(now - pi[P_TB * 4]) * MS;
      const float qx = p[P_BX * 4] + p[P_BVX * 4] * db;
      const float qy = p[P_BY * 4] + p[P_BVY * 4] * db;
      float px = qx;
      float py = qy;
      float pvx = p[P_BVX * 4];
      float pvy = p[P_BVY * 4];
      if (w < 1.0f) {
        const float da = (float)(now - t0) * MS;
        const float fx = p[P_AX * 4] + p[P_AVX * 4] * da;
        const float fy = p[P_AY * 4] + p[P_AVY * 4] * da;
        const float gx = qx - fx;
        const float gy = qy - fy;
        const float rate = 1.0f / ((float)(te - t0) * MS);
        px = fx + gx * w;
        py = fy + gy * w;
        pvx = p[P_AVX * 4] + (pvx - p[P_AVX * 4]) * w + gx * rate;
        pvy = p[P_AVY * 4] + (pvy - p[P_AVY * 4]) * w + gy * rate;
      }
      const float dn = (float)(now - then) * MS;
      const float jx = x + vx * dn - px;
      const float jy = y + vy * dn - py;
      const uint32_t jumps = jx * jx + jy * jy > snap2;
      p[P_AX * 4] = jumps ? x : px;
      p[P_AY * 4] = jumps ? y : py;
      p[P_AVX * 4] = jumps ? vx : pvx;
      p[P_AVY * 4] = jumps ? vy : pvy;
      pi[P_T0 * 4] = now;
      pi[P_TE * 4] = jumps ? now : then - now > SHORTEST ? then : now + SHORTEST;
      if (turned || (does & TURNS)) {
        const float angle = half_turn(*aRot + *dRot * w);
        const float to = turned ? direction_of(u[2]) : half_turn(*aRot + *dRot);
        *aRot = angle;
        *dRot = half_turn(to - angle);
        does |= TURNS;
      }
    }
    p[P_BX * 4] = x;
    p[P_BY * 4] = y;
    p[P_BVX * 4] = vx;
    p[P_BVY * 4] = vy;
    pi[P_TB * 4] = then;
    pi[P_SEQ * 4] = (int32_t)seq;
    state[e] = (uint8_t)does;
    if (t[C_BODY_VX] != 0) {
      PTR(float, C_BODY_VX)[e] = vx * 1000.0f;
      PTR(float, C_BODY_VY)[e] = vy * 1000.0f;
      PTR(float, C_BODY_SPEED)[e] = __builtin_sqrtf(vx * vx + vy * vy) * 1000.0f;
    }
    taken++;
  }
  return taken;
}

/* The angles of units [from, to) that turn. */
static __attribute__((noinline)) void turn_units(const uint32_t *t, uint32_t from, uint32_t to, int32_t now) {
  uint8_t *state = PTR(uint8_t, C_STATE);
  const float *path = PTR(float, C_PATH);
  const uint8_t *active = PTR(uint8_t, C_ACTIVE);
  for (uint32_t e = from; e < to; e++) {
    if ((state[e] & TURNS) == 0 || active[e] == 0) continue;
    const int32_t *pi = (const int32_t *)path + (e & ~3u) * P_COUNT + (e & 3);
    float *aRot = PTR(float, C_A_ROT) + e;
    float *dRot = PTR(float, C_D_ROT) + e;
    const float w = way(now, pi[P_T0 * 4], pi[P_TE * 4]);
    const float a = half_turn(*aRot + *dRot * w);
    if (w >= 1.0f) {
      *aRot = a;
      *dRot = 0.0f;
      state[e] &= (uint8_t)~TURNS;
    }
    double sn;
    double cs;
    weed_sincos((double)a, &sn, &cs);
    PTR(float, C_ROTATION)[e] = a;
    PTR(float, C_ROT_C)[e] = (float)cs;
    PTR(float, C_ROT_S)[e] = (float)sn;
    PTR(uint8_t, C_TURNED)[e] = 1;
  }
}

typedef struct {
  uint8_t *state;
  const float *path;
  const uint8_t *active;
  float *x, *y;
  uint8_t *moved;
  v128_t now, ms;
} Pose;

/* Four units of which some move. How many. `all`: the four are the caller's, else those of `lanes`. */
INLINE uint32_t pose4(const Pose *m, uint32_t e, uint32_t four, v128_t lanes, const int all) {
  const v128_t zero = wasm_i32x4_splat(0);
  const float *p = m->path + e * P_COUNT;
  const v128_t te = FOUR(p, P_TE);
  const v128_t t0 = FOUR(p, P_T0);
  const v128_t bvx = FOUR(p, P_BVX);
  const v128_t bvy = FOUR(p, P_BVY);
  const v128_t db = wasm_f32x4_mul(wasm_f32x4_convert_i32x4(wasm_i32x4_sub(m->now, FOUR(p, P_TB))), m->ms);
  v128_t px = wasm_f32x4_add(FOUR(p, P_BX), wasm_f32x4_mul(bvx, db));
  v128_t py = wasm_f32x4_add(FOUR(p, P_BY), wasm_f32x4_mul(bvy, db));
  /* way(): there when now >= te, else (now - t0) / (te - t0), 0 before t0. */
  const v128_t there = wasm_v128_or(wasm_i32x4_ge(m->now, te), wasm_i32x4_le(te, t0));
  if (!wasm_i32x4_all_true(there)) {
    const v128_t gone = wasm_i32x4_sub(m->now, t0);
    const v128_t part = wasm_f32x4_div(wasm_f32x4_convert_i32x4(wasm_i32x4_max(gone, zero)),
                                       wasm_f32x4_convert_i32x4(wasm_i32x4_sub(te, t0)));
    const v128_t da = wasm_f32x4_mul(wasm_f32x4_convert_i32x4(gone), m->ms);
    const v128_t fx = wasm_f32x4_add(FOUR(p, P_AX), wasm_f32x4_mul(FOUR(p, P_AVX), da));
    const v128_t fy = wasm_f32x4_add(FOUR(p, P_AY), wasm_f32x4_mul(FOUR(p, P_AVY), da));
    px = wasm_v128_bitselect(px, wasm_f32x4_add(fx, wasm_f32x4_mul(wasm_f32x4_sub(px, fx), part)), there);
    py = wasm_v128_bitselect(py, wasm_f32x4_add(fy, wasm_f32x4_mul(wasm_f32x4_sub(py, fy), part)), there);
  }
  /* There, and told to stand: its state's bit goes, with its last pose. */
  const v128_t rests = wasm_v128_and(there, wasm_v128_and(wasm_f32x4_eq(bvx, zero), wasm_f32x4_eq(bvy, zero)));
  const uint32_t on = bytes4(m->active + e);
  if (all && (four & on & 0x01010101u) == 0x01010101u) {
    /* The four move: the most of a marching army. */
    wasm_v128_store(m->x + e, px);
    wasm_v128_store(m->y + e, py);
    __builtin_memset(m->moved + e, 1, 4);
    if (wasm_v128_any_true(rests)) {
      const v128_t left = wasm_v128_andnot(wasm_i32x4_splat((int32_t)four), wasm_v128_and(rests, wasm_u32x4_const(MOVES, MOVES << 8, MOVES << 16, MOVES << 24)));
      /* A lane has its own unit's byte cleared: the four together. */
      const uint32_t lo = (uint32_t)wasm_i32x4_extract_lane(left, 0) & (uint32_t)wasm_i32x4_extract_lane(left, 1);
      const uint32_t hi = (uint32_t)wasm_i32x4_extract_lane(left, 2) & (uint32_t)wasm_i32x4_extract_lane(left, 3);
      const uint32_t kept = lo & hi;
      __builtin_memcpy(m->state + e, &kept, 4);
    }
    return 4;
  }
  v128_t live = wasm_v128_and(with(four, MOVES), with(on, 1));
  if (!all) live = wasm_v128_and(live, lanes);
  const uint32_t bits = (uint32_t)wasm_i32x4_bitmask(live);
  if (bits == 0) return 0;
  if (all) {
    wasm_v128_store(m->x + e, wasm_v128_bitselect(px, wasm_v128_load(m->x + e), live));
    wasm_v128_store(m->y + e, wasm_v128_bitselect(py, wasm_v128_load(m->y + e), live));
    /* All four: a mark too many is a copy too many, and a store of one's own mark alone waits on a guess each. */
    __builtin_memset(m->moved + e, 1, 4);
  } else {
    /* At a span's edge the others are another class's, which another thread may be moving. */
    for (uint32_t i = 0; i < 4; i++) {
      if (bits >> i & 1) {
        wasm_v128_store32_lane(m->x + e + i, px, 0);
        wasm_v128_store32_lane(m->y + e + i, py, 0);
        m->moved[e + i] = 1;
      }
      px = wasm_i32x4_shuffle(px, px, 1, 2, 3, 0);
      py = wasm_i32x4_shuffle(py, py, 1, 2, 3, 0);
    }
  }
  const uint32_t rest = (uint32_t)wasm_i32x4_bitmask(rests) & bits;
  if (rest != 0) {
    for (uint32_t i = 0; i < 4; i++) {
      if (rest >> i & 1) m->state[e + i] &= (uint8_t)~MOVES;
    }
  }
  return (uint32_t)__builtin_popcount(bits);
}

/* Units [from, to) at `now`: Transform's x and y, and its angle while it turns, marked for logic's capture. The units
   that move. One that stands where it is drawn is passed over, sixteen at a time, until a packet speaks of it. */
EXPORT("net_pose") uint32_t net_pose(const uint32_t *t, uint32_t from, uint32_t to, int32_t now) {
  const Pose m = {PTR(uint8_t, C_STATE), PTR(float, C_PATH), PTR(uint8_t, C_ACTIVE), PTR(float, C_X), PTR(float, C_Y),
                  PTR(uint8_t, C_MOVED), wasm_i32x4_splat(now), held(wasm_f32x4_splat(MS))};
  uint32_t count = 0;
  uint32_t turns = 0;
  uint32_t e = from & ~3u;
  const uint32_t last = to & ~3u;
  if (e < from) {
    const uint32_t four = bytes4(m.state + e);
    turns |= four;
    if ((four & 0x01010101u) != 0) count += pose4(&m, e, four, inside(e, from, to), 0);
    e += 4;
  }
  while (e < last) {
    if ((e & 15) == 0) {
      while (e + 16 <= last && !wasm_v128_any_true(wasm_v128_load(m.state + e))) e += 16;
      if (e >= last) break;
    }
    const uint32_t four = bytes4(m.state + e);
    turns |= four;
    if ((four & 0x01010101u) != 0) count += pose4(&m, e, four, m.now, 1);
    e += 4;
  }
  if (e < to) {
    const uint32_t four = bytes4(m.state + e);
    turns |= four;
    if ((four & 0x01010101u) != 0) count += pose4(&m, e, four, inside(e, from, to), 0);
  }
  if ((turns & (0x01010101u * TURNS)) != 0) turn_units(t, from, to, now);
  return count;
}
