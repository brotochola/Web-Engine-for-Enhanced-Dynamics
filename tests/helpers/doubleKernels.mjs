// The double-precision kernels (wasm/test/*Double.c), put in the place of the float32 ones the engine ships, so the
// float32 tests compare the shipped kernels with these.
//
// Each bind* here is the engine's own, on its memory, with its kernel functions replaced by the fixture module's.

import { bindVisibilitySweep } from '../../src/render/visibility/visibilitySweepClient.js';
import { loadWasmKernel } from '../../src/util/wasmKernel.js';
import { compileKernel, instantiateKernel } from '../bench/wasmKernelHelpers.mjs';

/** Replace `binding`'s functions by the fixture `name`.wasm's: `exports` maps a binding's field to its export. */
async function withFixture(binding, memory, name, exports) {
  if (binding.f32 === false) return binding; // a src/ from before the double kernels bound its own double form
  const k = await loadWasmKernel(name, new URL(`../fixtures/wasm/${name}.wasm`, import.meta.url), memory, Object.values(exports));
  for (const [field, exportName] of Object.entries(exports)) binding[field] = k[exportName];
  return binding;
}

/** Kernel `name`'s raw exports on `memory`: the engine's, and beside them the double ones of its fixture module. */
export function instantiateBothForms(name, memory) {
  return { ...instantiateKernel(compileKernel(name, null, { separate: true }), memory), ...instantiateKernel(name, memory) };
}

/** The double SIMD sweep in `binding`'s place (bindVisibilitySweep's, on `memory`). */
export function useDoubleSweep(binding, memory) {
  return withFixture(binding, memory, 'visibilitySweep', { sweep: 'sweep_light_simd' });
}

/** bindVisibilitySweep with the double SIMD sweep. */
export async function bindDoubleSweep(vm, opts) {
  return useDoubleSweep(await bindVisibilitySweep(vm, opts), vm.memory);
}
