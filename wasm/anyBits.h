/* Whether any of `count` 32-bit words has a bit set (N-536, a scan 16 words a step): a float column asks whether any of its
   values is not +0 (a -0 counts). */
#include <stdint.h>
#include <wasm_simd128.h>

static inline __attribute__((always_inline)) uint32_t any_bits(const uint32_t *words, uint32_t count) {
  const uint32_t whole = count & ~15u;
  v128_t bits = wasm_i32x4_splat(0);
  for (uint32_t i = 0; i < whole; i += 16u) {
    bits = wasm_v128_or(bits, wasm_v128_or(wasm_v128_or(wasm_v128_load(words + i), wasm_v128_load(words + i + 4u)),
                                           wasm_v128_or(wasm_v128_load(words + i + 8u), wasm_v128_load(words + i + 12u))));
  }
  uint32_t rest = 0;
  for (uint32_t i = whole; i < count; i++) rest |= words[i];
  return (uint32_t)(wasm_v128_any_true(bits) | (rest != 0u));
}
