// The double-precision kernels (wasm/test/*Double.c), put in the place of the float32 ones the engine ships. The sway in
// doubles leaves the bytes its JavaScript original leaves (tests/reference/), so the parity test compares with
// JavaScript through it, and the float32 tests compare the shipped kernels with these.
//
// Each bind* here is the engine's own, on its memory, with its kernel functions replaced by the fixture module's.

import { bindDecorationSway } from '../../src/workers/decorationSwayClient.js';
import { bindVisibilitySweep } from '../../src/render/visibility/visibilitySweepClient.js';
import { loadWasmKernel } from '../../src/util/wasmKernel.js';
import { compileKernel, instantiateKernel } from '../bench/wasmKernelHelpers.mjs';

/** What a src/ from before the double kernels left it reads: it still binds its own double form, with its own arguments. */
const OLDER_SRC = Object.freeze({ f32: false });

/** Replace `binding`'s functions by the fixture `name`.wasm's: `exports` maps a binding's field to its export. */
async function withFixture(binding, memory, name, exports) {
  if (binding.f32 === false) return binding; // an older src/ bound the double form itself (OLDER_SRC)
  const k = await loadWasmKernel(name, new URL(`../fixtures/wasm/${name}.wasm`, import.meta.url), memory, Object.values(exports));
  for (const [field, exportName] of Object.entries(exports)) binding[field] = k[exportName];
  return binding;
}

/** The exports' names on lists of `binding.slotBytes`-byte slots. */
const atWidth = (binding, exports) => (binding.slotBytes === 4
  ? Object.fromEntries(Object.entries(exports).map(([field, name]) => [field, `${name}_u32`]))
  : exports);

/** Kernel `name`'s raw exports on `memory`: the engine's, and beside them the double ones of its fixture module. */
export function instantiateBothForms(name, memory) {
  return { ...instantiateKernel(compileKernel(name, null, { separate: true }), memory), ...instantiateKernel(name, memory) };
}

export async function bindDoubleSway(memory, sway) {
  const b = await bindDecorationSway(memory, sway, OLDER_SRC);
  return withFixture(b, memory, 'decorationSway', atWidth(b, { sway: 'sway_decorations', free: 'sway_free' }));
}

/** The double SIMD sweep in `binding`'s place (bindVisibilitySweep's, on `memory`). */
export function useDoubleSweep(binding, memory) {
  return withFixture(binding, memory, 'visibilitySweep', { sweep: 'sweep_light_simd' });
}

/** bindVisibilitySweep with the double SIMD sweep. */
export async function bindDoubleSweep(vm, opts) {
  return useDoubleSweep(await bindVisibilitySweep(vm, opts), vm.memory);
}
