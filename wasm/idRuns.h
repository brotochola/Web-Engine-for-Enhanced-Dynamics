/* Entities taken four at a time where their ids are consecutive (E-609). The lists the kernels walk hold each type's entities
   in order, so a type alive in full is one run of ids, and four of them load from the entities' columns as lanes, with no
   gather. The caller defines INLINE. */
#include <stdint.h>
#include <wasm_simd128.h>

#define RUN 4u
/* Rows to take one by one before a run is tried again: four where the last try took more than one, twice as many each time
   it did not, up to this. A try and the way back into the rows' loop cost what a lone run saves, and a list with half its
   entities dead has no others. */
#define RUN_WAIT_MAX 256u

INLINE uint32_t run_wait(uint32_t wait, uint32_t taken) {
  return taken > RUN ? RUN : wait < RUN_WAIT_MAX ? wait * 2u : wait;
}

/* id, id + 1, id + 2, id + 3. */
INLINE v128_t run_of(uint32_t id) { return wasm_i32x4_add(wasm_i32x4_splat((int32_t)id), wasm_i32x4_const(0, 1, 2, 3)); }

/* Four bytes, four 16-bit values, as one word. */
INLINE uint32_t four8(const uint8_t *at) {
  uint32_t v;
  __builtin_memcpy(&v, at, 4);
  return v;
}

INLINE uint64_t four16(const uint16_t *at) {
  uint64_t v;
  __builtin_memcpy(&v, at, 8);
  return v;
}

/* Whether each of four flags has its low bit set. */
INLINE int all_four(uint32_t flags) { return (flags & 0x01010101u) == 0x01010101u; }
