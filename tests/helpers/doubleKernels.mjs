// The double-precision kernels (wasm/test/*Double.c), put in the place of the float32 ones the engine ships. The
// integrate, the lists and the sway in doubles leave the bytes their JavaScript originals leave (tests/reference/), so
// the parity tests compare with JavaScript through them, and the float32 tests compare the shipped kernels with them.
//
// Each bind* here is the engine's own, on its memory, with its kernel functions replaced by the fixture module's.

import { bindDecorationSway } from '../../src/workers/decorationSwayClient.js';
import { bindParticleIntegrate } from '../../src/workers/particleIntegrateClient.js';
import { bindParticleLists } from '../../src/workers/particleListsClient.js';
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

export async function bindDoubleIntegrate(memory, layout, pc, maxParticles) {
  const b = await bindParticleIntegrate(memory, layout, pc, maxParticles, OLDER_SRC);
  return withFixture(b, memory, 'particleIntegrate', atWidth(b, { integrate: 'integrate_batch' }));
}

export async function bindDoubleLists(memory, layout, pc) {
  const b = await bindParticleLists(memory, layout, pc, OLDER_SRC);
  return withFixture(b, memory, 'particleLists', atWidth(b, { build: 'build_lists', buildTurned: 'build_lists_turned' }));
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
