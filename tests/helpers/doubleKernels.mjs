// The double-precision kernels (wasm/test/*Double.c), put in the place of the float32 ones the engine ships: the float32
// tests compare the shipped kernels with these.
//
// Each bind* here is the engine's own, on its memory, with its kernel functions replaced by the fixture module's.

import { bindVisibilitySweep } from '../../src/render/visibility/visibilitySweepClient.js';
import { loadWasmKernel } from '../../src/util/wasmKernel.js';

/** Replace `binding`'s functions by the fixture `name`.wasm's: `exports` maps a binding's field to its export. */
async function withFixture(binding, memory, name, exports) {
  const k = await loadWasmKernel(name, new URL(`../fixtures/wasm/${name}.wasm`, import.meta.url), memory, Object.values(exports));
  for (const [field, exportName] of Object.entries(exports)) binding[field] = k[exportName];
  return binding;
}

/** The double SIMD sweep in `binding`'s place (bindVisibilitySweep's, on `memory`). */
export function useDoubleSweep(binding, memory) {
  return withFixture(binding, memory, 'visibilitySweep', { sweep: 'sweep_light_simd' });
}

/** bindVisibilitySweep with the double SIMD sweep. */
export async function bindDoubleSweep(vm, opts) {
  return useDoubleSweep(await bindVisibilitySweep(vm, opts), vm.memory);
}
