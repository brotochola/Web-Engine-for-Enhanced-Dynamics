/**
 * N-711: logic's child walk kernel (the engine module's compose_children, src/core/childComposeClient.js) in a harness, as
 * a scene's logic worker has it: on the memory where Transform's columns are (bootPhysicsBodies lays them in Box2D's), its
 * childWalk region malloc'd there. Made at once (the module compiled when this helper loads), so a test's world stays
 * synchronous.
 */
import { childComposeKernelOf } from '../../src/core/childComposeClient.js';
import { childWalkBytes } from '../../src/core/childWalkLayout.js';
import { compileWasmKernel } from '../../src/util/wasmKernel.js';
import { engineWasmUrl } from '../../src/wasm/engine.js';
import { childPlaceKernelOf } from '../../src/workers/childPlaceClient.js';
import { childPlaceBytes } from '../../src/core/childPlaceLayout.js';

const engine = await compileWasmKernel('childCompose', engineWasmUrl);
const place = await compileWasmKernel('childPlace', engineWasmUrl);

/**
 * The kernel for `n` entities on `memory`, its region at a byte `malloc` gives.
 * @param {WebAssembly.Memory} memory
 * @param {(bytes: number) => number} malloc
 * @param {number} n
 */
export function childKernelOn(memory, malloc, n) {
  const instance = new WebAssembly.Instance(engine, { env: { memory } });
  const at = (malloc(childWalkBytes(n) + 8) + 7) & ~7;
  return childComposeKernelOf(instance.exports, memory, { childWalkByte: at, entities: n });
}

/** Logic walks on `kernel` from its next frame end (it connects the kernel to its columns there). */
export function useChildKernel(logic, kernel) {
  logic._childKernel = kernel;
  logic._childKernelX = new Float32Array(0);
}

/** bootPhysicsBodies' worker: logic's kernel on its memory, for its `n` entities. */
export function useChildKernelOnPhysics(logic, booted, n) {
  useChildKernel(logic, childKernelOn(booted.memory, booted.fn('malloc'), n));
}

/**
 * WS-7: pre-render's children passes' kernel (the engine module's place_compose and place_rows) on bootPhysicsBodies'
 * memory, its region malloc'd there, bound on `pre` as its init binds it (_bindChildPlace).
 */
export function usePlaceKernelOnPhysics(pre, booted, n) {
  const instance = new WebAssembly.Instance(place, { env: { memory: booted.memory } });
  const at = (booted.fn('malloc')(childPlaceBytes(n) + 64) + 63) & ~63;
  pre._bindChildPlace(childPlaceKernelOf(instance.exports, booted.memory, at, n));
}
