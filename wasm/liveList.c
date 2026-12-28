/* E-726: the slots of a stretch whose byte in a column says one value, going up, as entity ids: how a thread lists who
   is alive (src/core/livingList.js), from Transform.active, or, a logic worker among several, its own entities from
   GameObject._liveOwner. src/util/liveList.js does the same in JavaScript, for the threads whose lists are not in this
   memory.

   Sixteen slots a step. A pool is mostly long stretches of slots that are all to list or all not (it hands them out from
   the last one down), and each such step is one test. In a mixed one the ids of each eight slots come from a table by
   their eight flags (`offsets`: src/core/liveListLayout.js fills it), with no branch on a slot: whether one is alive in a
   pool that churns is anybody's guess. The eight ids are written at once and as many stay as there were flags; they never
   pass the end of a list with room for every slot of the stretch.

   Other threads spawn and despawn while it looks: each byte is read once, and is what it was before or after. It ends with
   a full fence, which the caller counts on: of whoever is in its list, all that the spawn wrote before that byte is there
   to read from then on (GameObject._entityBorn's release store). */
#include <stdint.h>
#include <wasm_simd128.h>

#define INLINE static inline __attribute__((always_inline))

/* The ids of eight slots from `e`, those with a flag, at the n-th place. */
INLINE uint32_t put_flagged(void *ids, uint32_t n, uint32_t e, uint32_t flags, const uint8_t *offsets, const int wide) {
  const v128_t off = wasm_u16x8_load8x8(offsets + flags * 8);
  if (wide) {
    uint32_t *at = (uint32_t *)ids + n;
    const v128_t base = wasm_i32x4_splat((int32_t)e);
    wasm_v128_store(at, wasm_i32x4_add(wasm_u32x4_extend_low_u16x8(off), base));
    wasm_v128_store(at + 4, wasm_i32x4_add(wasm_u32x4_extend_high_u16x8(off), base));
  } else {
    wasm_v128_store((uint16_t *)ids + n, wasm_i16x8_add(off, wasm_i16x8_splat((int16_t)e)));
  }
  return n + (uint32_t)__builtin_popcount(flags);
}

/* The ids of the eight slots from `e`, all of them. */
INLINE void put_eight(void *ids, uint32_t n, uint32_t e, const int wide) {
  if (wide) {
    uint32_t *at = (uint32_t *)ids + n;
    const v128_t base = wasm_i32x4_splat((int32_t)e);
    wasm_v128_store(at, wasm_i32x4_add(base, wasm_i32x4_const(0, 1, 2, 3)));
    wasm_v128_store(at + 4, wasm_i32x4_add(base, wasm_i32x4_const(4, 5, 6, 7)));
  } else {
    wasm_v128_store((uint16_t *)ids + n, wasm_i16x8_add(wasm_i16x8_splat((int16_t)e), wasm_i16x8_const(0, 1, 2, 3, 4, 5, 6, 7)));
  }
}

/* The slots of [from, to) whose byte is `value`, into `list` ([count, id, id, ...], the count is the caller's) after the
   n ids it has; how many it has then. */
INLINE uint32_t live_list(const uint8_t *bytes, uint32_t value, uint32_t from, uint32_t to, void *ids, uint32_t n,
                          const uint8_t *offsets, const int wide) {
  const v128_t want = wasm_i8x16_splat((int8_t)value);
  uint32_t e = from;
  for (; e + 16 <= to; e += 16) {
    const uint32_t flags = wasm_i8x16_bitmask(wasm_i8x16_eq(wasm_v128_load(bytes + e), want));
    if (flags == 0) continue;
    if (flags == 0xffff) {
      put_eight(ids, n, e, wide);
      put_eight(ids, n + 8, e + 8, wide);
      n += 16;
      continue;
    }
    n = put_flagged(ids, n, e, flags & 0xff, offsets, wide);
    n = put_flagged(ids, n, e + 8, flags >> 8, offsets, wide);
  }
  for (; e < to; e++) {
    if (bytes[e] != value) continue;
    if (wide) ((uint32_t *)ids)[n] = e;
    else ((uint16_t *)ids)[n] = (uint16_t)e;
    n++;
  }
  __atomic_thread_fence(__ATOMIC_SEQ_CST);
  return n;
}

__attribute__((export_name("live_list_u16"))) uint32_t live_list_u16(const uint8_t *bytes, uint32_t value, uint32_t from,
                                                                     uint32_t to, uint16_t *list, uint32_t n,
                                                                     const uint8_t *offsets) {
  return live_list(bytes, value, from, to, list + 1, n, offsets, 0);
}

__attribute__((export_name("live_list_u32"))) uint32_t live_list_u32(const uint8_t *bytes, uint32_t value, uint32_t from,
                                                                     uint32_t to, uint32_t *list, uint32_t n,
                                                                     const uint8_t *offsets) {
  return live_list(bytes, value, from, to, list + 1, n, offsets, 1);
}
