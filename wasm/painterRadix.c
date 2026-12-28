/* The painter sort (E-76 W10): radixSortIndicesBySortKey and radixPainterOrder (with its radixSortRuns) of
   tests/reference/painterJs.mjs, on arrays in the imported shared memory (the render-queue memory:
   src/render/painterRadixClient.js binds simd there). A painter state is a table of u32 byte offsets (P_*), one
   array per createPainterState field plus the histograms (the JS module's radixHist4) and two ordinal buffers for
   the key-value variants (kernelTables.js PAINTER_SLOTS); the sort keys are float32 bits by slot, passed by offset
   with each call. Offset 0 is the memory's null guard, so a list of rows at 0 is the JS `null` (every row, [0, n)).

   N-740: the order depends on the frame's rows and keys alone, equal keys in the rows' own order. painter_order_*
   sorts them all and writes both down; painter_same_frame says whether this frame brings the same ones, so
   that the order stands. Putting back only the rows whose key changed is what this kernel did before: rows with one
   key came out by who had moved last, so two sprites on one foot line swapped for a frame, and from about ten changed
   rows on it cost more than the sort.

   Every variant writes the order the JS writes: the radix is a stable sort by floatBitsToOrd(key) compared as
   unsigned, which is one order whatever the digits, so the variants differ only in the scratch they leave (scratch,
   the histograms, the ordinals), which no later call reads. Variants, one export of each function:

     scalar    the JS line for line: four 8-bit histograms in one read of keys[idx[i]], a pass skipped when
               one bin holds every key, each pass reading keys[id] again through the index
     kv8       the ordinals read once, in index order, into a buffer the passes carry with the ids (each
               pass reads its source in order instead of keys[id] at random); 8-bit digits, a digit whose
               bits agree for every key skipped (the JS skip: one bin holds every key)
     kv11      kv8 with 11-bit digits: three passes (11, 11, 10 bits), histograms 3 x 2048
     adaptive  kv with only the bits that differ: the read of the ordinals also ANDs and ORs them, the
               digits then cover the lowest to the highest differing bit, ceil(span / 11) passes of equal
               width, and the histograms come from the ordinal buffer, in order
     simd      adaptive with the ordinal read (four keys a vector), its AND/OR and the histograms' digit
               extraction in 128-bit lanes; the scatter stays scalar. The one that ships */
#include <stdint.h>
#include <wasm_simd128.h>

#define INLINE static inline __attribute__((always_inline))
#define NOINLINE static __attribute__((noinline))

/* The column table: PAINTER_SLOTS in src/wasm/kernelTables.js, each slot's meaning written there. */
#include "gen/painterRadixTable.h"

/* The largest histogram set: three 11-bit digits (kv11, and adaptive at a span of 23 bits or more);
   wasmMemoryMap.js PAINTER_HIST_WORDS. */
#define HIST_WORDS 6144u

#define CORE_SCALAR 0
#define CORE_KV8 1
#define CORE_KV11 2
#define CORE_ADAPTIVE 3
#define CORE_SIMD 4

INLINE uint32_t *slot_u32(const uint32_t *t, uint32_t slot) { return (uint32_t *)(uintptr_t)t[slot]; }

/* floatBitsToOrd: ~u for a negative float, u | 2^31 otherwise; unsigned order is the float order. */
INLINE uint32_t ord_of(uint32_t u) { return u ^ ((uint32_t)((int32_t)u >> 31) | 0x80000000u); }

/* Exclusive prefix sums over one digit's bins. */
INLINE void prefix(uint32_t *h, uint32_t bins) {
  uint32_t sum = 0;
  for (uint32_t b = 0; b < bins; b++) {
    const uint32_t c = h[b];
    h[b] = sum;
    sum += c;
  }
}

/* ---- scalar: the JS radix ---- */

INLINE void hist4_gather(const uint32_t *restrict idx, uint32_t n, const uint32_t *restrict keys, uint32_t *restrict h) {
  for (uint32_t i = 0; i < n; i++) {
    const uint32_t ord = ord_of(keys[idx[i]]);
    h[ord & 255u]++;
    h[256u + ((ord >> 8) & 255u)]++;
    h[512u + ((ord >> 16) & 255u)]++;
    h[768u + (ord >> 24)]++;
  }
}

INLINE void scatter_gather(const uint32_t *restrict src, uint32_t *restrict dst, uint32_t n,
                           const uint32_t *restrict keys, uint32_t *restrict hp, uint32_t shift) {
  for (uint32_t i = 0; i < n; i++) {
    const uint32_t id = src[i];
    const uint32_t ord = ord_of(keys[id]);
    dst[hp[(ord >> shift) & 255u]++] = id;
  }
}

NOINLINE void radix_scalar(const uint32_t *t, uint32_t *idx, uint32_t n, const uint32_t *keys) {
  if ((int32_t)n < 2) return;
  uint32_t *h = slot_u32(t, P_HIST);
  __builtin_memset(h, 0, 1024u * 4u);
  hist4_gather(idx, n, keys, h);
  uint32_t *src = idx;
  uint32_t *dst = slot_u32(t, P_SCRATCH);
  for (uint32_t pass = 0; pass < 4; pass++) {
    uint32_t *hp = h + (pass << 8);
    uint32_t sum = 0;
    uint32_t constant = 0;
    for (uint32_t bin = 0; bin < 256; bin++) {
      const uint32_t c = hp[bin];
      constant |= c == n;
      hp[bin] = sum;
      sum += c;
    }
    if (constant) continue;
    scatter_gather(src, dst, n, keys, hp, pass << 3);
    uint32_t *swap = src;
    src = dst;
    dst = swap;
  }
  if (src != idx) __builtin_memcpy(idx, src, n * 4u);
}

/* ---- key-value: the ordinals travel with the ids ---- */

/* The ordinals in index order into oa and every digit's histogram in the same read; returns the bits
   that differ between the keys. */
INLINE uint32_t gather_hist(const uint32_t *restrict idx, uint32_t n, const uint32_t *restrict keys,
                            uint32_t *restrict oa, uint32_t *restrict h, const uint32_t digit, const uint32_t passes) {
  const uint32_t mask = (1u << digit) - 1u;
  uint32_t all = ~0u;
  uint32_t any = 0;
  for (uint32_t i = 0; i < n; i++) {
    const uint32_t o = ord_of(keys[idx[i]]);
    oa[i] = o;
    all &= o;
    any |= o;
    h[o & mask]++;
    if (passes > 1) h[(1u << digit) + ((o >> digit) & mask)]++;
    if (passes > 2) h[(2u << digit) + ((o >> (2u * digit)) & mask)]++;
    if (passes > 3) h[(3u << digit) + ((o >> (3u * digit)) & mask)]++;
  }
  return all ^ any;
}

INLINE uint32_t and_lanes(v128_t v) {
  return wasm_u32x4_extract_lane(v, 0) & wasm_u32x4_extract_lane(v, 1) & wasm_u32x4_extract_lane(v, 2) &
         wasm_u32x4_extract_lane(v, 3);
}

INLINE uint32_t or_lanes(v128_t v) {
  return wasm_u32x4_extract_lane(v, 0) | wasm_u32x4_extract_lane(v, 1) | wasm_u32x4_extract_lane(v, 2) |
         wasm_u32x4_extract_lane(v, 3);
}

/* The ordinals in index order into oa; returns the bits that differ between the keys. Kept scalar: clang
   would vectorize it into gather_ords_simd's loop, and the two variants are there to tell them apart. */
INLINE uint32_t gather_ords(const uint32_t *restrict idx, uint32_t n, const uint32_t *restrict keys, uint32_t *restrict oa) {
  uint32_t all = ~0u;
  uint32_t any = 0;
#pragma clang loop vectorize(disable)
  for (uint32_t i = 0; i < n; i++) {
    const uint32_t o = ord_of(keys[idx[i]]);
    oa[i] = o;
    all &= o;
    any |= o;
  }
  return all ^ any;
}

/* The same, four keys a vector. `keep` (0: nobody asked) gets the keys as they were read: a constant at every call, so
   the loop has no question in it. */
INLINE uint32_t gather_ords_simd(const uint32_t *restrict idx, uint32_t n, const uint32_t *restrict keys,
                                 uint32_t *restrict oa, uint32_t *restrict keep) {
  const v128_t top = wasm_u32x4_const_splat(0x80000000u);
  v128_t all4 = wasm_i32x4_const_splat(-1);
  v128_t any4 = wasm_i32x4_const_splat(0);
  uint32_t i = 0;
  for (; i + 4u <= n; i += 4u) {
    v128_t u = wasm_v128_load32_zero(keys + idx[i]);
    u = wasm_v128_load32_lane(keys + idx[i + 1u], u, 1);
    u = wasm_v128_load32_lane(keys + idx[i + 2u], u, 2);
    u = wasm_v128_load32_lane(keys + idx[i + 3u], u, 3);
    if (keep) wasm_v128_store(keep + i, u);
    const v128_t o = wasm_v128_xor(u, wasm_v128_or(wasm_i32x4_shr(u, 31), top));
    wasm_v128_store(oa + i, o);
    all4 = wasm_v128_and(all4, o);
    any4 = wasm_v128_or(any4, o);
  }
  uint32_t all = and_lanes(all4);
  uint32_t any = or_lanes(any4);
  for (; i < n; i++) {
    const uint32_t u = keys[idx[i]];
    if (keep) keep[i] = u;
    const uint32_t o = ord_of(u);
    oa[i] = o;
    all &= o;
    any |= o;
  }
  return all ^ any;
}

/* The same for every row in its own order, [0, n): the keys are read as they lie. */
INLINE uint32_t dense_ords_simd(uint32_t n, const uint32_t *restrict keys, uint32_t *restrict oa, uint32_t *restrict keep) {
  const v128_t top = wasm_u32x4_const_splat(0x80000000u);
  v128_t all4 = wasm_i32x4_const_splat(-1);
  v128_t any4 = wasm_i32x4_const_splat(0);
  uint32_t i = 0;
  for (; i + 4u <= n; i += 4u) {
    const v128_t u = wasm_v128_load(keys + i);
    wasm_v128_store(keep + i, u);
    const v128_t o = wasm_v128_xor(u, wasm_v128_or(wasm_i32x4_shr(u, 31), top));
    wasm_v128_store(oa + i, o);
    all4 = wasm_v128_and(all4, o);
    any4 = wasm_v128_or(any4, o);
  }
  uint32_t all = and_lanes(all4);
  uint32_t any = or_lanes(any4);
  for (; i < n; i++) {
    const uint32_t u = keys[i];
    keep[i] = u;
    const uint32_t o = ord_of(u);
    oa[i] = o;
    all &= o;
    any |= o;
  }
  return all ^ any;
}

/* Every digit's histogram from the ordinal buffer, digit p at bit lo + p * digit. */
INLINE void hist_ords(const uint32_t *restrict oa, uint32_t n, uint32_t *restrict h, uint32_t lo, uint32_t digit,
                      const uint32_t passes) {
  const uint32_t mask = (1u << digit) - 1u;
  const uint32_t bins = 1u << digit;
  for (uint32_t i = 0; i < n; i++) {
    const uint32_t o = oa[i];
    h[(o >> lo) & mask]++;
    if (passes > 1) h[bins + ((o >> (lo + digit)) & mask)]++;
    if (passes > 2) h[2u * bins + ((o >> (lo + 2u * digit)) & mask)]++;
  }
}

/* The same, the digits of four ordinals a vector. */
INLINE void hist_ords_simd(const uint32_t *restrict oa, uint32_t n, uint32_t *restrict h, uint32_t lo,
                           uint32_t digit, const uint32_t passes) {
  const uint32_t mask = (1u << digit) - 1u;
  const uint32_t bins = 1u << digit;
  const v128_t vmask = wasm_i32x4_splat((int32_t)mask);
  const v128_t base1 = wasm_i32x4_splat((int32_t)bins);
  const v128_t base2 = wasm_i32x4_splat((int32_t)(2u * bins));
  uint32_t i = 0;
  for (; i + 4u <= n; i += 4u) {
    const v128_t o = wasm_v128_load(oa + i);
    const v128_t d0 = wasm_v128_and(wasm_u32x4_shr(o, lo), vmask);
    h[wasm_u32x4_extract_lane(d0, 0)]++;
    h[wasm_u32x4_extract_lane(d0, 1)]++;
    h[wasm_u32x4_extract_lane(d0, 2)]++;
    h[wasm_u32x4_extract_lane(d0, 3)]++;
    if (passes > 1) {
      const v128_t d1 = wasm_i32x4_add(wasm_v128_and(wasm_u32x4_shr(o, lo + digit), vmask), base1);
      h[wasm_u32x4_extract_lane(d1, 0)]++;
      h[wasm_u32x4_extract_lane(d1, 1)]++;
      h[wasm_u32x4_extract_lane(d1, 2)]++;
      h[wasm_u32x4_extract_lane(d1, 3)]++;
    }
    if (passes > 2) {
      const v128_t d2 = wasm_i32x4_add(wasm_v128_and(wasm_u32x4_shr(o, lo + 2u * digit), vmask), base2);
      h[wasm_u32x4_extract_lane(d2, 0)]++;
      h[wasm_u32x4_extract_lane(d2, 1)]++;
      h[wasm_u32x4_extract_lane(d2, 2)]++;
      h[wasm_u32x4_extract_lane(d2, 3)]++;
    }
  }
  for (; i < n; i++) {
    const uint32_t o = oa[i];
    h[(o >> lo) & mask]++;
    if (passes > 1) h[bins + ((o >> (lo + digit)) & mask)]++;
    if (passes > 2) h[2u * bins + ((o >> (lo + 2u * digit)) & mask)]++;
  }
}

INLINE void scatter_kv(const uint32_t *restrict srcId, const uint32_t *restrict srcO, uint32_t *restrict dstId,
                       uint32_t *restrict dstO, uint32_t n, uint32_t *restrict hp, uint32_t shift, uint32_t mask) {
  for (uint32_t i = 0; i < n; i++) {
    const uint32_t o = srcO[i];
    const uint32_t pos = hp[(o >> shift) & mask]++;
    dstId[pos] = srcId[i];
    dstO[pos] = o;
  }
}

/* The last pass: only the ids move. */
INLINE void scatter_ids(const uint32_t *restrict srcId, const uint32_t *restrict srcO, uint32_t *restrict dstId,
                        uint32_t n, uint32_t *restrict hp, uint32_t shift, uint32_t mask) {
  for (uint32_t i = 0; i < n; i++) dstId[hp[(srcO[i] >> shift) & mask]++] = srcId[i];
}

/* The passes over digits at lo + p * digit (p < passes), histograms filled, ordinals in P_ORDS_A in idx's
   order; a digit whose bits agree for every key is skipped. The result lands in idx. */
INLINE void kv_passes(const uint32_t *t, uint32_t *idx, uint32_t n, uint32_t diff, uint32_t lo, uint32_t digit,
                      uint32_t passes) {
  uint32_t *h = slot_u32(t, P_HIST);
  const uint32_t mask = (1u << digit) - 1u;
  uint32_t last = passes;
  for (uint32_t p = 0; p < passes; p++) {
    if ((diff >> (lo + p * digit)) & mask) last = p;
  }
  if (last == passes) return;
  uint32_t *srcId = idx;
  uint32_t *dstId = slot_u32(t, P_SCRATCH);
  uint32_t *srcO = slot_u32(t, P_ORDS_A);
  uint32_t *dstO = slot_u32(t, P_ORDS_B);
  for (uint32_t p = 0; p <= last; p++) {
    const uint32_t shift = lo + p * digit;
    if (!((diff >> shift) & mask)) continue;
    uint32_t *hp = h + (p << digit);
    prefix(hp, 1u << digit);
    if (p == last) {
      scatter_ids(srcId, srcO, dstId, n, hp, shift, mask);
      srcId = dstId;
      break;
    }
    scatter_kv(srcId, srcO, dstId, dstO, n, hp, shift, mask);
    uint32_t *swapId = srcId;
    srcId = dstId;
    dstId = swapId;
    uint32_t *swapO = srcO;
    srcO = dstO;
    dstO = swapO;
  }
  if (srcId != idx) __builtin_memcpy(idx, srcId, n * 4u);
}

INLINE void radix_kv_fixed(const uint32_t *t, uint32_t *idx, uint32_t n, const uint32_t *keys, const uint32_t digit,
                           const uint32_t passes) {
  if ((int32_t)n < 2) return;
  uint32_t *h = slot_u32(t, P_HIST);
  __builtin_memset(h, 0, (passes << digit) * 4u);
  const uint32_t diff = gather_hist(idx, n, keys, slot_u32(t, P_ORDS_A), h, digit, passes);
  kv_passes(t, idx, n, diff, 0, digit, passes);
}

NOINLINE void radix_kv8(const uint32_t *t, uint32_t *idx, uint32_t n, const uint32_t *keys) {
  radix_kv_fixed(t, idx, n, keys, 8, 4);
}

NOINLINE void radix_kv11(const uint32_t *t, uint32_t *idx, uint32_t n, const uint32_t *keys) {
  radix_kv_fixed(t, idx, n, keys, 11, 3);
}

/* The adaptive radix of idx[0, n) from its ordinals in P_ORDS_A, which differ in the bits of `diff`. */
INLINE void radix_span(const uint32_t *t, uint32_t *idx, uint32_t n, uint32_t diff, const int simd) {
  /* Every key the same: the stable order is the one given. */
  if (diff == 0) return;
  uint32_t *oa = slot_u32(t, P_ORDS_A);
  const uint32_t lo = (uint32_t)__builtin_ctz(diff);
  const uint32_t span = 32u - (uint32_t)__builtin_clz(diff) - lo;
  const uint32_t passes = (span + 10u) / 11u;
  const uint32_t digit = (span + passes - 1u) / passes;
  uint32_t *h = slot_u32(t, P_HIST);
  __builtin_memset(h, 0, (passes << digit) * 4u);
  if (simd) {
    if (passes == 1) hist_ords_simd(oa, n, h, lo, digit, 1);
    else if (passes == 2) hist_ords_simd(oa, n, h, lo, digit, 2);
    else hist_ords_simd(oa, n, h, lo, digit, 3);
  } else {
    if (passes == 1) hist_ords(oa, n, h, lo, digit, 1);
    else if (passes == 2) hist_ords(oa, n, h, lo, digit, 2);
    else hist_ords(oa, n, h, lo, digit, 3);
  }
  kv_passes(t, idx, n, diff, lo, digit, passes);
}

NOINLINE void radix_adaptive(const uint32_t *t, uint32_t *idx, uint32_t n, const uint32_t *keys) {
  if ((int32_t)n >= 2) radix_span(t, idx, n, gather_ords(idx, n, keys, slot_u32(t, P_ORDS_A)), 0);
}

NOINLINE void radix_ords_simd(const uint32_t *t, uint32_t *idx, uint32_t n, uint32_t diff) {
  radix_span(t, idx, n, diff, 1);
}

NOINLINE void radix_simd(const uint32_t *t, uint32_t *idx, uint32_t n, const uint32_t *keys) {
  if ((int32_t)n >= 2) radix_ords_simd(t, idx, n, gather_ords_simd(idx, n, keys, slot_u32(t, P_ORDS_A), 0));
}

/* radixSortIndicesBySortKey(idx, n, keys, state.scratch, state.hist) in the chosen variant. */
INLINE void radix_core(const uint32_t *t, uint32_t *idx, uint32_t n, const uint32_t *keys, const int core) {
  if (core == CORE_SCALAR) radix_scalar(t, idx, n, keys);
  else if (core == CORE_KV8) radix_kv8(t, idx, n, keys);
  else if (core == CORE_KV11) radix_kv11(t, idx, n, keys);
  else if (core == CORE_ADAPTIVE) radix_adaptive(t, idx, n, keys);
  else radix_simd(t, idx, n, keys);
}

/* ---- radixPainterOrder ---- */

/* radixSortRuns: 0, with order untouched, when the runs do not halve the rows (checked once the first
   1024 rows are read, and at the end). */
INLINE uint32_t sort_runs(const uint32_t *t, uint32_t *order, uint32_t ne, const uint32_t *keys, const int core) {
  uint32_t *heads = slot_u32(t, P_RUN_HEADS);
  uint32_t *lens = slot_u32(t, P_RUN_LEN);
  uint32_t r = 0;
  uint32_t i = 0;
  uint32_t checked = 0;
  while (i < ne) {
    const uint32_t first = order[i];
    const uint32_t key = keys[first];
    uint32_t j = i + 1u;
    while (j < ne && order[j] == first + (j - i) && keys[order[j]] == key) j++;
    heads[r++] = first;
    lens[first] = j - i;
    i = j;
    if (!checked && i >= 1024u) {
      checked = 1;
      if (r * 2u > i) return 0;
    }
  }
  if (r * 2u > ne) return 0;
  radix_core(t, heads, r, keys, core);
  uint32_t w = 0;
  for (uint32_t k = 0; k < r; k++) {
    const uint32_t first = heads[k];
    const uint32_t end = first + lens[first];
    for (uint32_t slot = first; slot < end; slot++) order[w++] = slot;
  }
  return 1;
}

/* The rows' keys, by place in the list and not by slot: painter_same_frame reads both in order. The simd radix writes them
   itself, as it reads them; after the runs, or another radix, they are read again. */
NOINLINE void keep_keys(const uint32_t *t, const uint32_t *restrict rows, uint32_t n, const uint32_t *restrict keys) {
  uint32_t *restrict prevKey = slot_u32(t, P_PREV_KEY);
  if (!rows) {
    __builtin_memcpy(prevKey, keys, n * 4u);
    return;
  }
  for (uint32_t i = 0; i < n; i++) prevKey[i] = keys[rows[i]];
}

/* radix_simd on the painter's order as it starts, the rows as they came (0: every row), their keys kept. */
NOINLINE void radix_simd_keep(const uint32_t *t, const uint32_t *rows, uint32_t n, const uint32_t *keys) {
  uint32_t *order = slot_u32(t, P_ORDER);
  uint32_t *oa = slot_u32(t, P_ORDS_A);
  uint32_t *keep = slot_u32(t, P_PREV_KEY);
  radix_ords_simd(t, order, n, rows ? gather_ords_simd(order, n, keys, oa, keep) : dense_ords_simd(n, keys, oa, keep));
}

INLINE void painter_order(const uint32_t *t, const uint32_t *rows, uint32_t n, const uint32_t *keys, const int core) {
  uint32_t *order = slot_u32(t, P_ORDER);
  if (rows) {
    __builtin_memcpy(order, rows, n * 4u);
    __builtin_memcpy(slot_u32(t, P_PREV_ROWS), rows, n * 4u);
  } else {
    for (uint32_t i = 0; i < n; i++) order[i] = i;
  }
  if (!sort_runs(t, order, n, keys, core)) {
    if (core == CORE_SIMD) {
      radix_simd_keep(t, rows, n, keys);
      return;
    }
    radix_core(t, order, n, keys, core);
  }
  keep_keys(t, rows, n, keys);
}

/* ---- the frame before ---- */

/* The rows compared before a difference is looked at: most frames differ, in their first rows. */
#define SAME_BLOCK 64u

/* 1 when `rows` (0: every row) and their keys are the ones painter_order wrote down. The caller has checked that there are as
   many and that they came the same way, as a list or not. */
INLINE uint32_t same_frame(const uint32_t *t, const uint32_t *restrict rows, uint32_t n, const uint32_t *restrict keys) {
  const uint32_t *restrict prevKey = slot_u32(t, P_PREV_KEY);
  uint32_t i = 0;
  if (!rows) {
    for (; i + SAME_BLOCK <= n; i += SAME_BLOCK) {
      v128_t differ = wasm_i32x4_const_splat(0);
      for (uint32_t k = i; k < i + SAME_BLOCK; k += 4u) {
        differ = wasm_v128_or(differ, wasm_v128_xor(wasm_v128_load(keys + k), wasm_v128_load(prevKey + k)));
      }
      if (wasm_v128_any_true(differ)) return 0;
    }
    for (; i < n; i++) {
      if (keys[i] != prevKey[i]) return 0;
    }
    return 1;
  }
  const uint32_t *restrict prevRows = slot_u32(t, P_PREV_ROWS);
  for (; i + SAME_BLOCK <= n; i += SAME_BLOCK) {
    v128_t differ = wasm_i32x4_const_splat(0);
    for (uint32_t k = i; k < i + SAME_BLOCK; k += 4u) {
      v128_t key = wasm_v128_load32_zero(keys + rows[k]);
      key = wasm_v128_load32_lane(keys + rows[k + 1u], key, 1);
      key = wasm_v128_load32_lane(keys + rows[k + 2u], key, 2);
      key = wasm_v128_load32_lane(keys + rows[k + 3u], key, 3);
      const v128_t row = wasm_v128_xor(wasm_v128_load(rows + k), wasm_v128_load(prevRows + k));
      differ = wasm_v128_or(differ, wasm_v128_or(row, wasm_v128_xor(key, wasm_v128_load(prevKey + k))));
    }
    if (wasm_v128_any_true(differ)) return 0;
  }
  for (; i < n; i++) {
    if (rows[i] != prevRows[i] || keys[rows[i]] != prevKey[i]) return 0;
  }
  return 1;
}

/* ---- exports: table, then offsets and counts ---- */

#define T(p) ((const uint32_t *)(uintptr_t)(p))
#define U(p) ((uint32_t *)(uintptr_t)(p))

#define PAINTER_EXPORTS(name, core)                                                                  \
  __attribute__((export_name("radix_sort_" #name)))                                                  \
  void radix_sort_##name(uint32_t table, uint32_t idx, uint32_t n, uint32_t keys) {                  \
    radix_core(T(table), U(idx), n, T(keys), core);                                                  \
  }                                                                                                  \
  __attribute__((export_name("painter_order_" #name)))                                               \
  void painter_order_##name(uint32_t table, uint32_t rows, uint32_t n, uint32_t keys) {              \
    painter_order(T(table), T(rows), n, T(keys), core);                                              \
  }

/* The shipped variant, simd. The variants it beat are a test module, wasm/test/painterRadixVariants.c (N-303 CR-11). */
PAINTER_EXPORTS(simd, CORE_SIMD)

__attribute__((export_name("painter_same_frame")))
uint32_t painter_same_frame(uint32_t table, uint32_t rows, uint32_t n, uint32_t keys) {
  return same_frame(T(table), T(rows), n, T(keys));
}
