/* The painter's variants the shipped simd beat (E-76 W10), a test module (N-303 CR-11): the scalar, kv8, kv11 and
   adaptive radix cores with their order, beside the shipped exports (included). Every variant writes the same order
   (tests/node/painterRadixWasm.test.js). */
#include "../painterRadix.c"

PAINTER_EXPORTS(scalar, CORE_SCALAR)
PAINTER_EXPORTS(kv8, CORE_KV8)
PAINTER_EXPORTS(kv11, CORE_KV11)
PAINTER_EXPORTS(adaptive, CORE_ADAPTIVE)
