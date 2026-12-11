// The painter sort's variants (wasm/test/painterRadixVariants.c, tests/fixtures/wasm/painterRadix.wasm), for
// painterRadixWasm.test.js and painterRadixWasmMicrobench.mjs: the engine ships one of them (painterRadixClient.js
// PAINTER_VARIANT). Browser-safe: the bench runs in Chrome too.
import { loadPainterRadix, painterRadixVariant as shippedShape } from '../../src/render/painterRadixClient.js';

/** Radix variants: each has radix_sort_*, painter_order_* and reinsert_*. */
export const CORES = ['scalar', 'kv8', 'kv11', 'adaptive', 'simd'];
/**
 * Every variant; 'inplace' is the scalar radix with reinsert_inplace (its own merge), 'simd_inplace' the simd
 * radix with that merge (reinsert_simd_inplace).
 */
export const VARIANTS = [...CORES, 'inplace', 'simd_inplace'];
/** The variants whose reinsert merges inside `order` (they leave `merge` unwritten). */
export const INPLACE_VARIANTS = ['inplace', 'simd_inplace'];

const EXPORTS = [
  ...CORES.map((c) => `radix_sort_${c}`),
  ...CORES.map((c) => `painter_order_${c}`),
  ...VARIANTS.map((v) => `reinsert_${v}`),
];

/** The radix a variant's rebuild and radix exports use. */
export function variantCore(variant) {
  if (variant === 'inplace') return 'scalar';
  if (variant === 'simd_inplace') return 'simd';
  return variant;
}

/** Every variant's exports on `memory`, from the test module or the one at `url`. */
export function loadPainterVariants(memory, url = new URL('../fixtures/wasm/painterRadix.wasm', import.meta.url)) {
  return loadPainterRadix(memory, url, EXPORTS);
}

/** One variant's functions in the shape the engine's client gives the shipped one (painterRadixVariant). */
export function painterRadixVariant(kernel, variant, buffer = null) {
  if (!VARIANTS.includes(variant)) throw new Error(`painterRadix: no variant ${variant}`);
  return shippedShape(kernel, variant, buffer, variantCore(variant));
}
