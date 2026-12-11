/* The colliders whose inputs changed since the grid's cells were written from them (E-615): what the grid's rewrite asks
   in a scene without a physics worker, where nothing lists the entities that moved (SpatialWorker._scanColliderBounds).
   Most entities stand still, so the scan works no bounds out: it compares the columns a collider's bounds are made of
   with a copy, bit against bit, four ids at a time where the list holds four in a row. An entity with any difference has
   its copy brought up to date from the values just compared (other workers write the columns meanwhile) and goes to the
   output, in the list's order, with MARK set on its copy. It comes out of every scan until the caller clears the mark,
   which it does once the cells hold what the copy says: so a value that changes and comes back between two scans is not
   missed. A polygon or a chain always comes out: its bounds come from columns that are not here too.
   Pointers are byte offsets into the imported shared memory, listed in a table. */
#include <stdint.h>
#include <wasm_simd128.h>

#define INLINE static inline __attribute__((always_inline))

/* The table's u32 words (src/workers/colliderScanClient.js): each column, its copies in the same order, the output. */
#define SCAN_FLOATS 9u
#define SCAN_ACTIVE 9u
#define SCAN_SHAPE 10u
#define SCAN_COPIES 11u
#define SCAN_OUT 22u

/* On a shape's copy: the cells may not hold what the copies say. */
#define MARK 0x80u
/* The bits of a shape over the box (0) and the circle (1): a polygon or a chain. */
#define MANY_SIDED 0xfeu
#define BYTES4(b) ((b) * 0x01010101u)

INLINE uint32_t load_u32(const uint8_t *p) {
  uint32_t v;
  __builtin_memcpy(&v, p, 4);
  return v;
}

INLINE void store_u32(uint8_t *p, uint32_t v) { __builtin_memcpy(p, &v, 4); }

/* listByte: `count` i32 ids, ascending. all: every one comes out (the copies hold nothing yet). Returns how many did. */
__attribute__((export_name("scan_colliders")))
uint32_t scan_colliders(uint32_t tableByte, uint32_t listByte, uint32_t count, uint32_t all) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)tableByte;
  const uint32_t *column[SCAN_FLOATS];
  uint32_t *copy[SCAN_FLOATS];
  for (uint32_t c = 0; c < SCAN_FLOATS; c++) {
    column[c] = (const uint32_t *)(uintptr_t)t[c];
    copy[c] = (uint32_t *)(uintptr_t)t[SCAN_COPIES + c];
  }
  const uint8_t *active = (const uint8_t *)(uintptr_t)t[SCAN_ACTIVE];
  const uint8_t *shape = (const uint8_t *)(uintptr_t)t[SCAN_SHAPE];
  uint8_t *activeCopy = (uint8_t *)(uintptr_t)t[SCAN_COPIES + SCAN_ACTIVE];
  uint8_t *shapeCopy = (uint8_t *)(uintptr_t)t[SCAN_COPIES + SCAN_SHAPE];
  const int32_t *list = (const int32_t *)(uintptr_t)listByte;
  int32_t *out = (int32_t *)(uintptr_t)t[SCAN_OUT];
  uint32_t found = 0;
  uint32_t j = 0;

  while (j < count) {
    const uint32_t i = (uint32_t)list[j];
    if (j + 4u <= count && (uint32_t)list[j + 3u] - i == 3u) {
      const uint32_t active4 = load_u32(active + i);
      const uint32_t shape4 = load_u32(shape + i);
      const uint32_t bytes4 =
          (active4 ^ load_u32(activeCopy + i)) | (shape4 ^ load_u32(shapeCopy + i)) | (shape4 & BYTES4(MANY_SIDED));
      v128_t now[SCAN_FLOATS];
      v128_t differ = wasm_i32x4_const_splat(0);
#pragma clang loop unroll(full)
      for (uint32_t c = 0; c < SCAN_FLOATS; c++) {
        now[c] = wasm_v128_load(column[c] + i);
        differ = wasm_v128_or(differ, wasm_v128_xor(now[c], wasm_v128_load(copy[c] + i)));
      }
      j += 4u;
      if (__builtin_expect(!wasm_v128_any_true(differ) && (bytes4 | all) == 0u, 1)) continue;
#pragma clang loop unroll(full)
      for (uint32_t c = 0; c < SCAN_FLOATS; c++) wasm_v128_store(copy[c] + i, now[c]);
      store_u32(activeCopy + i, active4);
      const uint32_t same = wasm_i32x4_bitmask(wasm_i32x4_eq(differ, wasm_i32x4_const_splat(0)));
      uint32_t marks = 0;
      for (uint32_t k = 0; k < 4u; k++) {
        if (((same >> k) & 1u) != 0u && ((bytes4 >> (k * 8u)) & 0xffu) == 0u && !all) continue;
        marks |= MARK << (k * 8u);
        out[found++] = (int32_t)(i + k);
      }
      store_u32(shapeCopy + i, shape4 | marks);
      continue;
    }
    j++;
    const uint8_t active1 = active[i];
    const uint8_t shape1 = shape[i];
    uint32_t differ1 = (uint32_t)(active1 ^ activeCopy[i]) | (uint32_t)(shape1 ^ shapeCopy[i]) | (shape1 & MANY_SIDED) | all;
    uint32_t now1[SCAN_FLOATS];
#pragma clang loop unroll(full)
    for (uint32_t c = 0; c < SCAN_FLOATS; c++) {
      now1[c] = column[c][i];
      differ1 |= now1[c] ^ copy[c][i];
    }
    if (differ1 == 0u) continue;
#pragma clang loop unroll(full)
    for (uint32_t c = 0; c < SCAN_FLOATS; c++) copy[c][i] = now1[c];
    activeCopy[i] = active1;
    shapeCopy[i] = (uint8_t)(shape1 | MARK);
    out[found++] = (int32_t)i;
  }
  return found;
}
