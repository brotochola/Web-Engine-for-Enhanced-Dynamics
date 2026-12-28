// The painter sort's variants (wasm/test/painterRadixVariants.c, tests/fixtures/wasm/painterRadix.wasm), for
// painterRadixWasm.test.js and painterRadixWasmMicrobench.mjs: the engine ships one of them (painterRadixClient.js
// PAINTER_VARIANT). Browser-safe: the bench runs in Chrome too.
import { loadPainterRadix, painterRadixVariant as shippedShape } from '../../src/render/painterRadixClient.js';

/** Every variant: a radix of its own, with radix_sort_* and painter_order_*. */
export const VARIANTS = ['scalar', 'kv8', 'kv11', 'adaptive', 'simd'];

const EXPORTS = [
  ...VARIANTS.map((v) => `radix_sort_${v}`),
  ...VARIANTS.map((v) => `painter_order_${v}`),
  'painter_same_frame',
];

/** Every variant's exports on `memory`, from the test module or the one at `url`. */
export function loadPainterVariants(memory, url = new URL('../fixtures/wasm/painterRadix.wasm', import.meta.url)) {
  return loadPainterRadix(memory, url, EXPORTS);
}

/** One variant's functions in the shape the engine's client gives the shipped one (painterRadixVariant). */
export function painterRadixVariant(kernel, variant, buffer = null) {
  if (!VARIANTS.includes(variant)) throw new Error(`painterRadix: no variant ${variant}`);
  return shippedShape(kernel, variant, buffer);
}
