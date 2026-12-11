/* The sweep in double, a test module (N-303): the shipped sweep's code (included) with a box's ray test as two f64x2
   halves and every edge term in double, beside sweep_light_f32 and wall_row. Gate: H-06's 1e-4 world units plus a
   float32 ulp of the coordinate (tests/node/visibilitySweepWasm.test.js). */
#include "../visibilitySweep.c"

__attribute__((export_name("sweep_light_simd")))
int32_t sweep_light_simd(uint32_t table, int32_t occCount, int32_t polar) {
  const double *c = sweep_consts(table);
  return sweep_light(table, c[C_ARG_LX], c[C_ARG_LY], c[C_ARG_RADIUS], occCount, polar, MODE_SIMD);
}
