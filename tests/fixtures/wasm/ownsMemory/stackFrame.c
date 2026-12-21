// Broken on purpose (tests/node/wasmKernelRules.test.js): a kernel that keeps a stack frame. The local
// array is indexed by a value known only at run time, so clang keeps it in memory, in a frame below
// the stack pointer. The build must refuse it.
#include <stdint.h>

__attribute__((export_name("kernel"))) float kernel(const float *in, uint32_t pick) {
  float doubled[8];
  for (uint32_t i = 0; i < 8; i++) doubled[i] = in[i] * 2.0f;
  return doubled[pick & 7];
}
