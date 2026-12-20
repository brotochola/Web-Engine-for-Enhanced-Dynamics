/* E-692, E-697: logic's capture by marks (src/util/logicCapture.js copyMarkedSpans), sixteen entities a block in SIMD.

   For the span [from, to) of a class without a body, into slot s: each block's marks taken (a mark's low bit only; the
   bytes read set cleared, every slot's pending bit set for them), then the entities whose pending bit s is set copied
   into the slot (x, y, rotC, rotS and z) and the bit cleared. A block is the sixteen entities from a multiple of 16:
   those of the block past the span are taken and copied with it (copying an entity that did not move is harmless;
   clearing a bit without copying it is not), up to the last entity n; the block that holds entity n goes an entity at
   a time. A block's marks are cleared before its poses are read, so a write the copy missed leaves its mark for the
   next capture (logicCapture.js writeCapture). A block's four entities at a time are copied whole when all four are
   pending, merged with the slot's (bitselect) when some are: a copy without a branch an entity.

   The pending column is the capture thread's alone; the marks are written by every thread (a byte each, plain stores):
   a mark byte is cleared only if it was read set, the whole vector only when all sixteen were.
   Every pointer is a byte offset into the memory; `col` the slot's column stride in bytes. */
#include <stdint.h>
#include <wasm_simd128.h>

#define INLINE static inline __attribute__((always_inline))

/* The pending bits a byte holds: one a slot, three slots. */
#define PENDING_BITS 7

/* No load of a pose moves above the stores that cleared its marks. */
#define ORDER() __asm__ __volatile__("" ::: "memory")

/* Four entities of one column, from the live column to the slot's: all four (mask all set) or those of `mask`. */
INLINE void copy4(const float *from, float *to, v128_t mask, int all) {
  const v128_t v = wasm_v128_load(from);
  if (all) {
    wasm_v128_store(to, v);
  } else {
    wasm_v128_store(to, wasm_v128_bitselect(v, wasm_v128_load(to), mask));
  }
}

/* Sixteen entities from e, the lanes of `need` (0xff a pending entity), into the slot's five columns. */
INLINE void copy16(const float *x, const float *y, const float *c, const float *s, const float *z, uint8_t *slot,
                   int32_t col, int32_t e, v128_t need, uint32_t bits) {
  float *sx = (float *)slot + e;
  float *sy = (float *)(slot + col) + e;
  float *sc = (float *)(slot + col * 2) + e;
  float *ss = (float *)(slot + col * 3) + e;
  float *sz = (float *)(slot + col * 4) + e;
  const v128_t lo = wasm_i16x8_extend_low_i8x16(need);
  const v128_t hi = wasm_i16x8_extend_high_i8x16(need);
  const v128_t q[4] = {wasm_i32x4_extend_low_i16x8(lo), wasm_i32x4_extend_high_i16x8(lo), wasm_i32x4_extend_low_i16x8(hi),
                       wasm_i32x4_extend_high_i16x8(hi)};
  for (int k = 0; k < 4; k++) {
    const uint32_t four = (bits >> (k * 4)) & 15;
    if (four == 0) continue;
    const int all = four == 15;
    const int at = e + k * 4;
    copy4(x + at, sx + k * 4, q[k], all);
    copy4(y + at, sy + k * 4, q[k], all);
    copy4(c + at, sc + k * 4, q[k], all);
    copy4(s + at, ss + k * 4, q[k], all);
    copy4(z + at, sz + k * 4, q[k], all);
  }
}

/* One entity, as a block's lane: its mark taken, its pose copied when its bit s is pending. */
INLINE void one(const float *x, const float *y, const float *c, const float *s, const float *z, uint8_t *slot,
                int32_t col, uint8_t *moved, uint8_t *pending, uint32_t bit, int32_t e) {
  const uint32_t m = moved[e];
  uint32_t p = pending[e] & PENDING_BITS;
  if (m != 0) {
    moved[e] = 0;
    if (m & 1) p = PENDING_BITS;
  }
  ORDER();
  if ((p & bit) == 0) {
    if (m != 0) pending[e] = (uint8_t)p;
    return;
  }
  pending[e] = (uint8_t)(p & ~bit);
  /* As words: a NaN's bits as they are. */
  ((uint32_t *)slot)[e] = ((const uint32_t *)x)[e];
  ((uint32_t *)(slot + col))[e] = ((const uint32_t *)y)[e];
  ((uint32_t *)(slot + col * 2))[e] = ((const uint32_t *)c)[e];
  ((uint32_t *)(slot + col * 3))[e] = ((const uint32_t *)s)[e];
  ((uint32_t *)(slot + col * 4))[e] = ((const uint32_t *)z)[e];
}

__attribute__((export_name("capture_marked_span"))) void capture_marked_span(
    int32_t from, int32_t to, int32_t slotIndex, int32_t n, uint8_t *slot, int32_t col, const float *x, const float *y,
    const float *c, const float *s, const float *z, uint8_t *moved, uint8_t *pending) {
  const uint32_t bit = 1u << slotIndex;
  const v128_t zero = wasm_i8x16_splat(0);
  const v128_t one8 = wasm_i8x16_splat(1);
  const v128_t pendingBits = wasm_i8x16_splat(PENDING_BITS);
  const v128_t bit8 = wasm_i8x16_splat((int8_t)bit);
  /* The blocks wholly under n; then the block that holds n, an entity at a time. */
  const int32_t last = n & ~15;
  int32_t e = from & ~15;
  const int32_t end = to < n ? to : n;
  for (; e < end && e < last; e += 16) {
    const v128_t m = wasm_v128_load(moved + e);
    v128_t p = wasm_v128_and(wasm_v128_load(pending + e), pendingBits);
    const int marked = wasm_v128_any_true(m);
    if (marked) {
      const uint32_t set = wasm_i8x16_bitmask(wasm_i8x16_ne(m, zero));
      if (set == 0xffff) {
        wasm_v128_store(moved + e, zero);
      } else {
        for (uint32_t b = set; b != 0; b &= b - 1) moved[e + __builtin_ctz(b)] = 0;
      }
      p = wasm_v128_or(p, wasm_v128_and(wasm_i8x16_eq(wasm_v128_and(m, one8), one8), pendingBits));
    }
    ORDER();
    const v128_t need = wasm_i8x16_ne(wasm_v128_and(p, bit8), zero);
    const uint32_t bits = wasm_i8x16_bitmask(need);
    if (bits == 0) {
      if (marked) wasm_v128_store(pending + e, p);
      continue;
    }
    wasm_v128_store(pending + e, wasm_v128_andnot(p, bit8));
    copy16(x, y, c, s, z, slot, col, e, need, bits);
  }
  for (; e < end; e++) one(x, y, c, s, z, slot, col, moved, pending, bit, e);
}
