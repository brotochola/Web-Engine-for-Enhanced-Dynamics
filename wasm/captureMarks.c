/* E-692, E-697, E-699: logic's capture by marks (src/util/logicCapture.js copyMarkedSpans), sixteen entities a block in
   SIMD.

   For the span [from, to) of a class without a body, into slot s: each block's marks taken (a mark's low bit only; the
   bytes read set cleared, every slot's pending bits set for them), then the entities whose pending bits for s are set
   copied into the slot and the bits cleared. E-699: two marks an entity, a byte column each, so an entity that only
   moved copies 8 of its 20 bytes: `moved` for x and y (pending bit s), `turned` for rotC, rotS and z (pending bit
   3 + s). A block is the sixteen entities from a multiple of 16: those of the block past the span are taken and copied
   with it (copying an entity that did not move is harmless; clearing a bit without copying it is not), up to the last
   entity n; the block that holds entity n goes an entity at a time. A chunk of CHUNK entities at a time (to the next
   multiple of CHUNK): its marks taken, a fence if one was cleared, then its copies if one of them is pending for s, so
   every cleared mark is seen by the other threads before a pose of the chunk is read (on x86 a load may pass an earlier
   store to another address: a mark another thread set again, cleared late, would be lost with its pose; Fable's review
   of E-697). A write the copy missed then leaves its mark for the next capture (logicCapture.js writeCapture). A block's
   four entities at a time are copied whole when all four are pending, merged with the slot's (bitselect) when some are:
   a copy without a branch an entity.
   E-701: `chunks`, a byte a chunk (Transform._posePendingChunks): bit s, an entity of the chunk may have a pending bit
   for slot s (either group). Set for every slot where a chunk's marks are taken (here and logicCapture.js takeMarks),
   cleared for slot s once a span covered the whole chunk (every entity's bits for s then clear). A chunk with none for
   s reads its marks alone (its own loop; a still world scans two bytes an entity, not three), the pending bits only
   under a mark; one that may have some goes as before.

   The pending column is the capture thread's alone; the marks are written by every thread (a byte each, plain stores of
   1): a mark byte is cleared only if it was read set, the whole vector only when all sixteen were. A group a byte, not a
   bit a group in one byte: a writer's |= of one group's bit read before this clear and stored after it would survive,
   but a writer's bit stored between this read and this clear would be cleared with the other group's, unseen.
   Every pointer is a byte offset into the memory; `col` the slot's column stride in bytes. */
#include <stdint.h>
#include <wasm_simd128.h>

#define INLINE static inline __attribute__((always_inline))

/* The pending bits a byte holds: x and y's, one a slot (bits 0..2); rotC, rotS and z's (E-699, bits 3..5). */
#define MOVED_BITS 7
#define TURNED_BITS 56
#define PENDING_BITS 63

/* Entities a chunk: its marks taken, a fence if any was, then its copies (a multiple of 16; its marks and pending
   bytes stay in L1 between the passes). E-701: a byte of the pending summary each (transformLayout.js
   PENDING_CHUNK_SHIFT). */
#define CHUNK_SHIFT 12
#define CHUNK (1 << CHUNK_SHIFT)

/* E-701: a chunk's summary, the slots its entities may be pending in. */
#define ALL_SLOTS 7

/* The cleared marks seen by every thread before any later load (atomic.fence: mfence on x86). */
#define FENCE() __atomic_thread_fence(__ATOMIC_SEQ_CST)

/* Four entities of one column, from the live column to the slot's: all four (mask all set) or those of `mask`. */
INLINE void copy4(const float *from, float *to, v128_t mask, int all) {
  const v128_t v = wasm_v128_load(from);
  if (all) {
    wasm_v128_store(to, v);
  } else {
    wasm_v128_store(to, wasm_v128_bitselect(v, wasm_v128_load(to), mask));
  }
}

/* A block's sixteen lanes of `need` (0xff a pending entity) widened to four masks of four 32-bit lanes. */
INLINE void widen16(v128_t need, v128_t q[4]) {
  const v128_t lo = wasm_i16x8_extend_low_i8x16(need);
  const v128_t hi = wasm_i16x8_extend_high_i8x16(need);
  q[0] = wasm_i32x4_extend_low_i16x8(lo);
  q[1] = wasm_i32x4_extend_high_i16x8(lo);
  q[2] = wasm_i32x4_extend_low_i16x8(hi);
  q[3] = wasm_i32x4_extend_high_i16x8(hi);
}

/* Sixteen entities from e, the lanes of `need` (`bits` its bitmask): their x and y into the slot's first two columns. */
INLINE void copyMoved16(const float *x, const float *y, uint8_t *slot, int32_t col, int32_t e, v128_t need,
                        uint32_t bits) {
  float *sx = (float *)slot + e;
  float *sy = (float *)(slot + col) + e;
  v128_t q[4];
  widen16(need, q);
  for (int k = 0; k < 4; k++) {
    const uint32_t four = (bits >> (k * 4)) & 15;
    if (four == 0) continue;
    const int all = four == 15;
    const int at = e + k * 4;
    copy4(x + at, sx + k * 4, q[k], all);
    copy4(y + at, sy + k * 4, q[k], all);
  }
}

/* The same for rotC, rotS and z, the slot's third to fifth columns (E-699). */
INLINE void copyTurned16(const float *c, const float *s, const float *z, uint8_t *slot, int32_t col, int32_t e,
                         v128_t need, uint32_t bits) {
  float *sc = (float *)(slot + col * 2) + e;
  float *ss = (float *)(slot + col * 3) + e;
  float *sz = (float *)(slot + col * 4) + e;
  v128_t q[4];
  widen16(need, q);
  for (int k = 0; k < 4; k++) {
    const uint32_t four = (bits >> (k * 4)) & 15;
    if (four == 0) continue;
    const int all = four == 15;
    const int at = e + k * 4;
    copy4(c + at, sc + k * 4, q[k], all);
    copy4(s + at, ss + k * 4, q[k], all);
    copy4(z + at, sz + k * 4, q[k], all);
  }
}

/* One entity's marks taken into its pending bits, as a block's lane; 1 when one was cleared. */
INLINE int takeOne(uint8_t *moved, uint8_t *turned, uint8_t *pending, int32_t e) {
  const uint32_t m = moved[e];
  const uint32_t t = turned[e];
  if ((m | t) == 0) return 0;
  uint32_t q = pending[e] & PENDING_BITS;
  if (m != 0) {
    moved[e] = 0;
    if (m & 1) q |= MOVED_BITS;
  }
  if (t != 0) {
    turned[e] = 0;
    if (t & 1) q |= TURNED_BITS;
  }
  pending[e] = (uint8_t)q;
  return 1;
}

/* One entity's groups copied where their bit for the slot is pending (`bit` x and y's, `bit << 3` the rest's), as a
   block's lane. */
INLINE void copyOne(const float *x, const float *y, const float *c, const float *s, const float *z, uint8_t *slot,
                    int32_t col, uint8_t *pending, uint32_t bit, int32_t e) {
  const uint32_t p = pending[e] & PENDING_BITS;
  const uint32_t both = bit | (bit << 3);
  if ((p & both) == 0) return;
  pending[e] = (uint8_t)(p & ~both);
  /* As words: a NaN's bits as they are. */
  if (p & bit) {
    ((uint32_t *)slot)[e] = ((const uint32_t *)x)[e];
    ((uint32_t *)(slot + col))[e] = ((const uint32_t *)y)[e];
  }
  if (p & (bit << 3)) {
    ((uint32_t *)(slot + col * 2))[e] = ((const uint32_t *)c)[e];
    ((uint32_t *)(slot + col * 3))[e] = ((const uint32_t *)s)[e];
    ((uint32_t *)(slot + col * 4))[e] = ((const uint32_t *)z)[e];
  }
}

/* A block's marks `v` (as read from `marks + e`) cleared where they were set: the vector at once when all sixteen were,
   else byte by byte (a mark another thread set since in a clear byte stays for the next capture). */
INLINE void clear16(uint8_t *marks, int32_t e, v128_t v) {
  const uint32_t set = wasm_i8x16_bitmask(wasm_i8x16_ne(v, wasm_i8x16_splat(0)));
  if (set == 0xffff) {
    wasm_v128_store(marks + e, wasm_i8x16_splat(0));
  } else {
    for (uint32_t b = set; b != 0; b &= b - 1) marks[e + __builtin_ctz(b)] = 0;
  }
}

/* A block's marks `m` and `t` (one set at least, as read from e), its pending bits `p`: the marks taken (a mark's low
   bit; the bytes read set cleared), each group's into its own bits; the pending bits after. */
INLINE v128_t takeSet16(uint8_t *moved, uint8_t *turned, uint8_t *pending, int32_t e, v128_t m, v128_t t, v128_t p) {
  const v128_t one8 = wasm_i8x16_splat(1);
  v128_t q = p;
  if (wasm_v128_any_true(m)) {
    clear16(moved, e, m);
    q = wasm_v128_or(q, wasm_v128_and(wasm_i8x16_eq(wasm_v128_and(m, one8), one8), wasm_i8x16_splat(MOVED_BITS)));
  }
  if (wasm_v128_any_true(t)) {
    clear16(turned, e, t);
    q = wasm_v128_or(q, wasm_v128_and(wasm_i8x16_eq(wasm_v128_and(t, one8), one8), wasm_i8x16_splat(TURNED_BITS)));
  }
  wasm_v128_store(pending + e, q);
  return q;
}

/* Sixteen entities' marks from e taken into their pending bits (takeSet16); their pending bits after, `*took` set when
   a mark was cleared. */
INLINE v128_t take16(uint8_t *moved, uint8_t *turned, uint8_t *pending, int32_t e, int *took) {
  const v128_t pendingBits = wasm_i8x16_splat(PENDING_BITS);
  const v128_t m = wasm_v128_load(moved + e);
  const v128_t t = wasm_v128_load(turned + e);
  const v128_t p = wasm_v128_and(wasm_v128_load(pending + e), pendingBits);
  if (!wasm_v128_any_true(wasm_v128_or(m, t))) return p;
  *took = 1;
  return takeSet16(moved, turned, pending, e, m, t, p);
}

/* E-701: the same in a chunk with nothing pending for the slot: the pending bits read only under a mark; 1 when one was
   cleared. */
INLINE int takeMarks16(uint8_t *moved, uint8_t *turned, uint8_t *pending, int32_t e) {
  const v128_t m = wasm_v128_load(moved + e);
  const v128_t t = wasm_v128_load(turned + e);
  if (!wasm_v128_any_true(wasm_v128_or(m, t))) return 0;
  takeSet16(moved, turned, pending, e, m, t, wasm_v128_and(wasm_v128_load(pending + e), wasm_i8x16_splat(PENDING_BITS)));
  return 1;
}

__attribute__((export_name("capture_marked_span"))) void capture_marked_span(
    int32_t from, int32_t to, int32_t slotIndex, int32_t n, uint8_t *slot, int32_t col, const float *x, const float *y,
    const float *c, const float *s, const float *z, uint8_t *moved, uint8_t *turned, uint8_t *pending,
    uint8_t *chunks) {
  const uint32_t bit = 1u << slotIndex;
  const v128_t zero = wasm_i8x16_splat(0);
  const v128_t pendingBits = wasm_i8x16_splat(PENDING_BITS);
  const v128_t movedBit = wasm_i8x16_splat((int8_t)bit);
  const v128_t turnedBit = wasm_i8x16_splat((int8_t)(bit << 3));
  const v128_t bothBits = wasm_v128_or(movedBit, turnedBit);
  /* The blocks wholly under n; then the block that holds n, an entity at a time. */
  const int32_t last = n & ~15;
  const int32_t end = to < n ? to : n;
  const int32_t vecEnd = end < last ? end : last;
  const int32_t start = from & ~15;
  for (int32_t e = start, stop; e < vecEnd; e = stop) {
    const int32_t next = (e | (CHUNK - 1)) + 1;
    stop = next < vecEnd ? next : vecEnd;
    /* E-701: the span covers the chunk (from its first entity to its last, or n: the tail below goes after). */
    const int covered = (e & (CHUNK - 1)) == 0 && end >= (next < n ? next : n);
    uint8_t *summary = chunks + (e >> CHUNK_SHIFT);
    uint32_t sum = *summary & ALL_SLOTS;
    if ((sum & bit) == 0) {
      /* Nothing pending for s: the marks alone; none, nothing to order or copy. */
      int took = 0;
      for (int32_t b = e; b < stop; b += 16) took |= takeMarks16(moved, turned, pending, b);
      if (!took) continue;
      FENCE();
      sum = ALL_SLOTS;
    } else {
      int took = 0;
      v128_t any = zero;
      for (int32_t b = e; b < stop; b += 16) any = wasm_v128_or(any, take16(moved, turned, pending, b, &took));
      /* Nothing cleared in this chunk, nothing to order; nothing pending for slot s, nothing to copy. */
      if (took) {
        FENCE();
        sum = ALL_SLOTS;
      }
      if (!wasm_v128_any_true(wasm_v128_and(any, bothBits))) {
        *summary = (uint8_t)(covered ? sum & ~bit : sum);
        continue;
      }
    }
    for (int32_t b = e; b < stop; b += 16) {
      const v128_t p = wasm_v128_and(wasm_v128_load(pending + b), pendingBits);
      if (!wasm_v128_any_true(wasm_v128_and(p, bothBits))) continue;
      wasm_v128_store(pending + b, wasm_v128_andnot(p, bothBits));
      const v128_t needMoved = wasm_i8x16_ne(wasm_v128_and(p, movedBit), zero);
      const uint32_t bitsMoved = wasm_i8x16_bitmask(needMoved);
      if (bitsMoved != 0) copyMoved16(x, y, slot, col, b, needMoved, bitsMoved);
      const v128_t needTurned = wasm_i8x16_ne(wasm_v128_and(p, turnedBit), zero);
      const uint32_t bitsTurned = wasm_i8x16_bitmask(needTurned);
      if (bitsTurned != 0) copyTurned16(c, s, z, slot, col, b, needTurned, bitsTurned);
    }
    *summary = (uint8_t)(covered ? sum & ~bit : sum);
  }
  /* The tail, in the block that holds n: from where the blocks stopped, or from the span's own block. */
  const int32_t tail = start > vecEnd ? start : vecEnd;
  if (tail < end) {
    int took = 0;
    for (int32_t k = tail; k < end; k++) took |= takeOne(moved, turned, pending, k);
    /* E-701: what it took pending in every slot but s (copied just below). */
    if (took) {
      FENCE();
      chunks[tail >> CHUNK_SHIFT] |= (uint8_t)(ALL_SLOTS & ~bit);
    }
    for (int32_t k = tail; k < end; k++) copyOne(x, y, c, s, z, slot, col, pending, bit, k);
  }
}

/* Pre-render's side (src/util/logicCapture.js dropGoneEntities): the held slot's `active` cleared for the entities gone
   since: no longer active, or another life in the slot (its number's low bit aside). Sixteen entities a step; a step with
   none active in the slot reads no more of it, and one with none gone writes nothing. */
__attribute__((export_name("drop_gone"))) void drop_gone(uint8_t *active, const uint32_t *life, const uint8_t *liveActive,
                                                         const uint32_t *liveLife, uint32_t n) {
  const v128_t zero = wasm_i32x4_splat(0);
  const v128_t low = wasm_i32x4_splat(1);
  uint32_t e = 0;
  for (; e + 16 <= n; e += 16) {
    const v128_t held = wasm_v128_load(active + e);
    if (!wasm_v128_any_true(held)) continue;
    v128_t other[4];
    for (uint32_t k = 0; k < 4; k++) {
      const v128_t moved = wasm_v128_xor(wasm_v128_load(life + e + k * 4), wasm_v128_load(liveLife + e + k * 4));
      other[k] = wasm_i32x4_ne(wasm_v128_andnot(moved, low), zero);
    }
    /* All ones or none a word, so saturation keeps them so. */
    const v128_t born = wasm_i8x16_narrow_i16x8(wasm_i16x8_narrow_i32x4(other[0], other[1]), wasm_i16x8_narrow_i32x4(other[2], other[3]));
    const v128_t gone = wasm_v128_or(born, wasm_i8x16_eq(wasm_v128_load(liveActive + e), zero));
    if (wasm_v128_any_true(wasm_v128_and(held, gone))) wasm_v128_store(active + e, wasm_v128_andnot(held, gone));
  }
  for (; e < n; e++) {
    if (active[e] != 0 && (liveActive[e] == 0 || ((life[e] ^ liveLife[e]) & ~1u) != 0)) active[e] = 0;
  }
}
