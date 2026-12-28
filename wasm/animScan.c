/* WS-4: the animation-end pass's scan (src/workers/logicWorker.js _scanEnds, src/core/animScanClient.js). Of the ids
   ids[first..last) of a chunk of a type's list, the places (first..last) of those the pass must look at, written to `out`
   in list order; the count returned. An id is left out when the pass would do nothing for it: its play cannot end this
   frame because it loops, its clock is frozen (animationRate not > 0, NaN included: a still sprite's) or its play's end
   was told already (animationEndSeen == animationStart + 1). Every other id is kept, and the JavaScript decides it with
   its whole test (the loop's and _animationEndAt's, _adobeEndAt's, _lpcEndAt's). The kernel writes nothing but `out`.

   Its tests are part of its JavaScript loop's and of the first lines of its ..EndAt (the loop's others, Transform.active
   and SpriteRenderer.isAnimated or the clip component's active, pass for nearly all of a list: the kernel leaves them
   to the JavaScript and reads one byte column, not three):
     sprite_end_scan  (SpriteRenderer)                  loop != 1, rate > 0, not told
     clip_end_scan    (AdobeAnimComponent, LpcAnimComponent: the table names the component)
                                                         loop == 0, rate > 0, not told
   "Told" is JavaScript's seen === start + 1 in doubles: start + 1 does not wrap, so a start of 2^32 - 1 is never told.

   Sixteen ids at a time (scan_simd says how). Every pointer is a byte offset into the engine block, from the kind's
   table (ANIM_SCAN_SLOTS in src/wasm/kernelTables.js). */
#include <stdint.h>
#include <wasm_simd128.h>

#include "gen/animScanTable.h"
#include "gen/lpcEventTable.h"

#define PTR(T, c) ((T *)(uintptr_t)t[c])
#define INLINE static inline __attribute__((always_inline))

#include "animClock.h"

/* Whether entity e is kept (the tail's test); clip 0 a sprite's, 1 a clip's. */
INLINE uint32_t kept_one(const uint8_t *loop, const float *rate, const uint32_t *start, const uint32_t *seen, uint32_t e,
                         const int clip) {
  if (clip ? loop[e] != 0 : loop[e] == 1) return 0;
  if (!(rate[e] > 0.0f)) return 0;
  return (uint64_t)start[e] + 1u != (uint64_t)seen[e];
}

/* The clock's test of entity e alone. */
INLINE uint32_t clock_one(const float *rate, const uint32_t *start, const uint32_t *seen, uint32_t e) {
  return (rate[e] > 0.0f) & ((uint64_t)start[e] + 1u != (uint64_t)seen[e]);
}

/* The loop byte's test, lane by lane (i8x16): 0 or all ones. */
INLINE v128_t loop_pass8(v128_t l, const int clip) {
  return clip ? wasm_i8x16_eq(l, wasm_i8x16_splat(0)) : wasm_v128_not(wasm_i8x16_eq(l, wasm_i8x16_splat(1)));
}

/* The clock's test of four consecutive entities from e (a running clock, its end not told): a lane's bit each. */
INLINE uint32_t clock_pass4(const float *rate, const uint32_t *start, const uint32_t *seen, uint32_t e) {
  const v128_t s = wasm_v128_load(start + e);
  const v128_t told = wasm_v128_andnot(wasm_i32x4_eq(wasm_v128_load(seen + e), wasm_i32x4_add(s, wasm_i32x4_splat(1))),
                                       wasm_i32x4_eq(s, wasm_i32x4_splat(-1)));
  return (uint32_t)wasm_i32x4_bitmask(wasm_v128_andnot(wasm_f32x4_gt(wasm_v128_load(rate + e), wasm_f32x4_splat(0.0f)), told));
}

/* Places pos..pos + 3 to out from n where `keep` has their bit; the new count. */
INLINE uint32_t put4(uint32_t *out, uint32_t n, uint32_t pos, uint32_t keep) {
  out[n] = pos;
  n += keep & 1;
  out[n] = pos + 1;
  n += (keep >> 1) & 1;
  out[n] = pos + 2;
  n += (keep >> 2) & 1;
  out[n] = pos + 3;
  n += keep >> 3;
  return n;
}

/* The places among ids[i..i + 16) whose bit is in `pass` (they passed the loop byte) and whose clock runs, its end not
   told, to out from n, one lane at a time (few pass). */
INLINE uint32_t clock_lanes(const uint32_t *ids, uint32_t i, uint32_t pass, uint32_t *out, uint32_t n, const float *rate,
                            const uint32_t *start, const uint32_t *seen) {
  while (pass != 0) {
    const uint32_t p = i + (uint32_t)__builtin_ctz(pass);
    pass &= pass - 1;
    out[n] = p;
    n += clock_one(rate, start, seen, ids[p]);
  }
  return n;
}

/* Sixteen bytes of a column for sixteen entities within 32 of each other: `at` the window's first entity, `lo` the lanes'
   places in it, `hi` those minus 16 (a place under 16 wraps past 15, which reads 0). */
INLINE v128_t near16(const uint8_t *column, uint32_t at, v128_t lo, v128_t hi) {
  return wasm_v128_or(wasm_i8x16_swizzle(wasm_v128_load(column + at), lo),
                      wasm_i8x16_swizzle(wasm_v128_load(column + at + 16), hi));
}

/* Sixteen ids at a time, their loop bytes first (most loop): sixteen consecutive entities (a list in spawn order) in one
   load, sixteen sorted within 32 (a list with a few despawned) in two loads and swizzles, others one lane at a time. Of
   the lanes that pass, the clock: four consecutive entities in loads, else lane by lane. */
INLINE uint32_t scan_simd(const uint32_t *t, uint32_t first, uint32_t last, const int clip) {
  const uint32_t *ids = PTR(uint32_t, A_IDS);
  uint32_t *out = PTR(uint32_t, A_OUT);
  const uint8_t *loop = PTR(uint8_t, A_LOOP);
  const float *rate = PTR(float, A_RATE);
  const uint32_t *start = PTR(uint32_t, A_START);
  const uint32_t *seen = PTR(uint32_t, A_SEEN);
  const v128_t iota = wasm_i32x4_make(0, 1, 2, 3);
  const v128_t four = wasm_i32x4_splat(4);
  const v128_t sixteen = wasm_i8x16_splat(16);
  uint32_t n = 0;
  uint32_t i = first;
  for (; i + 16 <= last; i += 16) {
    const v128_t v0 = wasm_v128_load(ids + i);
    const v128_t v1 = wasm_v128_load(ids + i + 4);
    const v128_t v2 = wasm_v128_load(ids + i + 8);
    const v128_t v3 = wasm_v128_load(ids + i + 12);
    const uint32_t e0 = wasm_u32x4_extract_lane(v0, 0);
    const v128_t b0 = wasm_i32x4_add(wasm_i32x4_splat((int32_t)e0), iota);
    const v128_t b1 = wasm_i32x4_add(b0, four);
    const v128_t b2 = wasm_i32x4_add(b1, four);
    const v128_t b3 = wasm_i32x4_add(b2, four);
    const v128_t same = wasm_v128_and(wasm_v128_and(wasm_i32x4_eq(v0, b0), wasm_i32x4_eq(v1, b1)),
                                      wasm_v128_and(wasm_i32x4_eq(v2, b2), wasm_i32x4_eq(v3, b3)));
    if (wasm_i32x4_all_true(same)) {
      const uint32_t pass = (uint32_t)wasm_i8x16_bitmask(loop_pass8(wasm_v128_load(loop + e0), clip));
      if (pass == 0) continue;
      for (uint32_t q = 0; q < 16; q += 4) {
        const uint32_t lanes = (pass >> q) & 15;
        if (lanes != 0) n = put4(out, n, i + q, lanes & clock_pass4(rate, start, seen, e0 + q));
      }
      continue;
    }
    const uint32_t e15 = wasm_u32x4_extract_lane(v3, 3);
    uint32_t pass;
    if (e15 >= 31) {
      const v128_t at = wasm_i32x4_splat((int32_t)(e15 - 31));
      const v128_t p0 = wasm_i32x4_sub(v0, at);
      const v128_t p1 = wasm_i32x4_sub(v1, at);
      const v128_t p2 = wasm_i32x4_sub(v2, at);
      const v128_t p3 = wasm_i32x4_sub(v3, at);
      const v128_t most = wasm_u32x4_max(wasm_u32x4_max(p0, p1), wasm_u32x4_max(p2, p3));
      if (wasm_i32x4_all_true(wasm_u32x4_le(most, wasm_i32x4_splat(31)))) {
        const v128_t lo = wasm_u8x16_narrow_i16x8(wasm_u16x8_narrow_i32x4(p0, p1), wasm_u16x8_narrow_i32x4(p2, p3));
        pass = (uint32_t)wasm_i8x16_bitmask(loop_pass8(near16(loop, e15 - 31, lo, wasm_i8x16_sub(lo, sixteen)), clip));
        if (pass != 0) n = clock_lanes(ids, i, pass, out, n, rate, start, seen);
        continue;
      }
    }
    const v128_t l = wasm_u8x16_make(loop[ids[i]], loop[ids[i + 1]], loop[ids[i + 2]], loop[ids[i + 3]], loop[ids[i + 4]],
                                     loop[ids[i + 5]], loop[ids[i + 6]], loop[ids[i + 7]], loop[ids[i + 8]], loop[ids[i + 9]],
                                     loop[ids[i + 10]], loop[ids[i + 11]], loop[ids[i + 12]], loop[ids[i + 13]],
                                     loop[ids[i + 14]], loop[ids[i + 15]]);
    pass = (uint32_t)wasm_i8x16_bitmask(loop_pass8(l, clip));
    if (pass != 0) n = clock_lanes(ids, i, pass, out, n, rate, start, seen);
  }
  for (; i < last; i++) {
    out[n] = i;
    n += kept_one(loop, rate, start, seen, ids[i], clip);
  }
  return n;
}

__attribute__((export_name("sprite_end_scan"))) uint32_t sprite_end_scan(const uint32_t *t, uint32_t first, uint32_t last) {
  return scan_simd(t, first, last, 0);
}

__attribute__((export_name("clip_end_scan"))) uint32_t clip_end_scan(const uint32_t *t, uint32_t first, uint32_t last) {
  return scan_simd(t, first, last, 1);
}

/* WS-6: the .lpc step-event pass's scan (logicWorker.js _scanEvents). Of the ids ids[first..last) of a chunk of a type's
   list, in order, each character is one of three, as logicWorker.js _lpcEventsAt would find it now:
     skipped   its entity or its component inactive, or its clock frozen (rate not > 0): nothing (the list loop's test);
     settled   its play's told range carried on (not fresh: eventStart == animationStart + 1) and its clock short of
               the next step with an event (units < eventNext, LpcAnimComponent eventNext): _lpcEventsAt would tell
               nothing and move the told range on, eventUnits = units + 1 when units >= eventUnits, which the kernel
               does;
     a survivor anything else (a fresh play, a step with an event reached, eventNext 0: not known): the kernel stops
               and returns its place, before it decides anything past it, so the JavaScript runs _lpcEventsAt on it
               (whose hook may change any character) and calls again from the next place. Each character is decided
               after everything before it in the list, as the JavaScript loop decides it.
   Returns the first survivor's place, or `last` when none. "Fresh" is JavaScript's eventStart !== start + 1 in doubles
   (a start of 2^32 - 1 is always fresh); the clock is animationClock.js clockUnits (animClock.h), lane by lane.
   lpc_event_scan is the one logic worker's form (a plain store: nobody else writes eventUnits meanwhile);
   lpc_event_scan_shared, several workers', moves eventUnits by a compare-exchange from the value it read, as
   _lpcEventsAt's Atomics.compareExchange: the character is its owner's alone, but any entity's code may set its speed, on
   its own worker, and the told range that setter carries over to the new clock (lpcAnimComponent.js) must stay. */

/* The clock of four characters (clock_units lane by lane: a NaN or a product past the last unit is the last unit). */
INLINE v128_t clock_units4(uint32_t now, v128_t start, v128_t rate) {
  const v128_t mask = wasm_i32x4_splat((int32_t)CLOCK_MASK);
  const v128_t ran = wasm_v128_and(wasm_i32x4_sub(wasm_i32x4_splat((int32_t)now), start), mask);
  const v128_t ahead = wasm_u32x4_gt(ran, wasm_i32x4_splat((int32_t)(CLOCK_MASK - CLOCK_AHEAD_MS)));
  const v128_t u = wasm_f32x4_mul(wasm_f32x4_convert_u32x4(wasm_v128_andnot(ran, ahead)), rate);
  return wasm_v128_bitselect(wasm_u32x4_trunc_sat_f32x4(u), wasm_i32x4_splat((int32_t)CLOCK_UNITS_MAX),
                             wasm_f32x4_lt(u, wasm_f32x4_splat(CLOCK_UNITS_MAX)));
}

/* A told range moved on from the value read, unless a setter on another worker wrote it since (Atomics.compareExchange). */
INLINE void move_from(uint32_t *units, uint32_t was, const uint32_t to) {
  __atomic_compare_exchange_n(units, &was, to, 0, __ATOMIC_SEQ_CST, __ATOMIC_SEQ_CST);
}

/* One character, lane by lane (the tail, scattered ids): 1 a survivor, else 0 with its told range moved on. */
INLINE uint32_t event_one(const uint8_t *active, const uint8_t *lpc, const float *rate, const uint32_t *start,
                          const uint32_t *eventStart, uint32_t *eventUnits, const uint32_t *eventNext, uint32_t e,
                          uint32_t now, const int shared) {
  const float r = rate[e];
  if (active[e] == 0 || lpc[e] == 0 || !(r > 0.0f)) return 0;
  const uint32_t s = start[e];
  const uint32_t units = clock_units(now, s, r);
  if ((uint64_t)s + 1u != (uint64_t)eventStart[e] || units >= eventNext[e]) return 1;
  const uint32_t told = eventUnits[e];
  if (units < told) return 0;
  if (shared) move_from(eventUnits + e, told, units + 1u);
  else eventUnits[e] = units + 1u;
  return 0;
}

INLINE uint32_t event_scan(const uint32_t *t, uint32_t first, uint32_t last, uint32_t now, const int shared) {
  const uint32_t *ids = PTR(uint32_t, V_IDS);
  const uint8_t *active = PTR(uint8_t, V_ACTIVE);
  const uint8_t *lpc = PTR(uint8_t, V_LPC);
  const float *rate = PTR(float, V_RATE);
  const uint32_t *start = PTR(uint32_t, V_START);
  const uint32_t *eventStart = PTR(uint32_t, V_EVENT_START);
  uint32_t *eventUnits = PTR(uint32_t, V_EVENT_UNITS);
  const uint32_t *eventNext = PTR(uint32_t, V_EVENT_NEXT);
  const v128_t iota = wasm_i32x4_make(0, 1, 2, 3);
  const v128_t zero = wasm_i32x4_splat(0);
  const v128_t one = wasm_i32x4_splat(1);
  uint32_t i = first;
  for (; i + 4 <= last; i += 4) {
    const uint32_t e0 = ids[i];
    if (!wasm_i32x4_all_true(wasm_i32x4_eq(wasm_v128_load(ids + i), wasm_i32x4_add(wasm_i32x4_splat((int32_t)e0), iota)))) {
      // Four scattered ids (a bucket, a shuffled list): one at a time.
      for (uint32_t q = i; q < i + 4; q++) {
        if (event_one(active, lpc, rate, start, eventStart, eventUnits, eventNext, ids[q], now, shared)) return q;
      }
      continue;
    }
    // Four consecutive entities: each column's four in one load.
    const v128_t a = wasm_u32x4_extend_low_u16x8(wasm_u16x8_extend_low_u8x16(wasm_v128_load32_zero(active + e0)));
    const v128_t l = wasm_u32x4_extend_low_u16x8(wasm_u16x8_extend_low_u8x16(wasm_v128_load32_zero(lpc + e0)));
    const v128_t r = wasm_v128_load(rate + e0);
    const v128_t s = wasm_v128_load(start + e0);
    const v128_t told = wasm_v128_load(eventUnits + e0);
    const v128_t run = wasm_v128_and(wasm_v128_andnot(wasm_f32x4_gt(r, wasm_f32x4_splat(0.0f)), wasm_i32x4_eq(a, zero)),
                                     wasm_i32x4_ne(l, zero));
    const v128_t units = clock_units4(now, s, r);
    const v128_t fresh = wasm_v128_or(wasm_i32x4_ne(wasm_v128_load(eventStart + e0), wasm_i32x4_add(s, one)),
                                      wasm_i32x4_eq(s, wasm_i32x4_splat(-1)));
    const v128_t reached = wasm_v128_not(wasm_u32x4_lt(units, wasm_v128_load(eventNext + e0)));
    const v128_t survive = wasm_v128_and(run, wasm_v128_or(fresh, reached));
    // Settled ones whose clock reached the told range: moved on, up to the first survivor.
    v128_t move = wasm_v128_andnot(wasm_v128_andnot(run, survive), wasm_u32x4_lt(units, told));
    const uint32_t first_survivor = (uint32_t)__builtin_ctz((uint32_t)wasm_i32x4_bitmask(survive) | 16u);
    move = wasm_v128_and(move, wasm_u32x4_lt(iota, wasm_i32x4_splat((int32_t)first_survivor)));
    const v128_t next = wasm_i32x4_add(units, one);
    if (shared) {
      // Each from the value it read (another worker may have moved it since: then it stays), its lanes taken out one
      // by one in registers: an array of them would be a stack frame, and a kernel owns no memory (wasmMemoryMap.js).
      const uint32_t lanes = (uint32_t)wasm_i32x4_bitmask(move);
      if (lanes & 1u) move_from(eventUnits + e0, wasm_u32x4_extract_lane(told, 0), wasm_u32x4_extract_lane(next, 0));
      if (lanes & 2u) move_from(eventUnits + e0 + 1, wasm_u32x4_extract_lane(told, 1), wasm_u32x4_extract_lane(next, 1));
      if (lanes & 4u) move_from(eventUnits + e0 + 2, wasm_u32x4_extract_lane(told, 2), wasm_u32x4_extract_lane(next, 2));
      if (lanes & 8u) move_from(eventUnits + e0 + 3, wasm_u32x4_extract_lane(told, 3), wasm_u32x4_extract_lane(next, 3));
    } else {
      wasm_v128_store(eventUnits + e0, wasm_v128_bitselect(next, told, move));
    }
    if (first_survivor < 4) return i + first_survivor;
  }
  for (; i < last; i++) {
    if (event_one(active, lpc, rate, start, eventStart, eventUnits, eventNext, ids[i], now, shared)) return i;
  }
  return last;
}

__attribute__((export_name("lpc_event_scan"))) uint32_t lpc_event_scan(const uint32_t *t, uint32_t first, uint32_t last,
                                                                     uint32_t now) {
  return event_scan(t, first, last, now, 0);
}

__attribute__((export_name("lpc_event_scan_shared"))) uint32_t lpc_event_scan_shared(const uint32_t *t, uint32_t first,
                                                                                   uint32_t last, uint32_t now) {
  return event_scan(t, first, last, now, 1);
}
