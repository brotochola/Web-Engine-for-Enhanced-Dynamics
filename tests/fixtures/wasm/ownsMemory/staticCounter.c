// Broken on purpose (tests/node/wasmKernelRules.test.js): a kernel that keeps a static. Every module
// built the same way would place it at the same address of the shared memory. The build must refuse it.
#include <stdint.h>

static uint32_t calls;

__attribute__((export_name("kernel"))) uint32_t kernel(void) {
  return ++calls;
}
