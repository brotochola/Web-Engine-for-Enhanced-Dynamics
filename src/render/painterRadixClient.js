// The WASM painter sort (E-76 W10): painterRadix.wasm on the render-queue memory, where pre-render writes the
// main queue's sort keys and the sorting worker keeps its painter state (renderQueueMemoryRegions' painter
// spec, wasmMemoryMap.js painterStateRegions). A state made here has the JS painter state's shape
// (createPainterState, tests/reference/painterJs.mjs) with its arrays as views on the memory, and carries the
// kernel: packSpriteLayer sorts such a state with orderPainterSlotsWasm and radixSortIndicesWasm, which pass the
// keys and the slot list by their byte offsets and leave the order the JS sort leaves. Keys or a slot list outside
// the memory, or more rows than the state holds, are drawn in queue order, said once (painterRefused). The order is
// an index list the packs read; nothing uploads it.
//
// The workers bind PAINTER_VARIANT (the others: tests/reference/painterVariants.mjs). Browser-safe (no node: imports),
// so a Chrome kernel module can load it.

import { loadWasmKernel } from '../util/wasmKernel.js';
import { PAINTER_HIST_WORDS } from '../util/wasmMemoryMap.js';
import { engineWasmUrl } from '../wasm/engine.js';
import { onSceneReset } from '../util/sceneReset.js';
import { PAINTER_SLOTS } from '../wasm/kernelTables.js';

export { PAINTER_HIST_WORDS };
/** What the workers bind: the fastest of them in Chrome (E-76 W10; every row again +247 % against the scalar one). */
export const PAINTER_VARIANT = 'simd';
const PAINTER_EXPORTS = [`radix_sort_${PAINTER_VARIANT}`, `painter_order_${PAINTER_VARIANT}`, 'painter_same_frame'];

/** The kernel's exports on `memory`: the shipped variant's, or `exportNames`. */
export function loadPainterRadix(memory, url = engineWasmUrl, exportNames = PAINTER_EXPORTS) {
  return loadWasmKernel('painterRadix', url, memory, exportNames);
}

/**
 * A variant's functions, for states on `buffer` (the kernel memory's). Arrays are byte offsets into the memory
 * (`rowsByte` 0: every row, without a list); `keysByte` is the float32 sort key column. A state's `kernel` is this
 * object.
 * @param {Record<string, Function>} kernel loadPainterRadix's exports
 * @param {string} variant
 * @param {SharedArrayBuffer | ArrayBuffer | null} [buffer]
 */
export function painterRadixVariant(kernel, variant, buffer = null) {
  return {
    variant,
    buffer,
    /** radix(table, idxByte, n, keysByte): the stable radix of idx[0, n) by key, in place. */
    radix: kernel[`radix_sort_${variant}`],
    /** order(table, rowsByte, n, keysByte): the painter's order of those rows into the state, and what it sorted. */
    order: kernel[`painter_order_${variant}`],
    /** sameFrame(table, rowsByte, n, keysByte): 1 when the rows and their keys are the ones `order` sorted last. */
    sameFrame: kernel.painter_same_frame,
  };
}

function slotBytes(slot, rows) {
  if (slot === 'hist') return PAINTER_HIST_WORDS * 4;
  return rows * 4;
}

/**
 * A cold painter state on the regions `layout` names (wasmMemoryMap.js painterStateLayout): createPainterState's
 * fields in its order, its arrays views on `buffer` and zeroed, the table written, and `kernel` the variant that sorts
 * it.
 * @param {SharedArrayBuffer | ArrayBuffer} buffer
 * @param {{ rows: number, tableByte: number } & Record<string, number>} layout
 * @param {ReturnType<typeof painterRadixVariant> | null} [kernel]
 */
export function wasmPainterState(buffer, layout, kernel = null) {
  const n = Math.max(1, layout.rows | 0);
  const table = new Uint32Array(buffer, layout.tableByte, PAINTER_SLOTS.length);
  for (let i = 0; i < PAINTER_SLOTS.length; i++) {
    const slot = PAINTER_SLOTS[i];
    const byte = layout[`${slot}Byte`];
    table[i] = byte;
    new Uint8Array(buffer, byte, slotBytes(slot, n)).fill(0);
  }
  const u32 = (slot, len = n) => new Uint32Array(buffer, layout[`${slot}Byte`], len);
  return {
    order: u32('order'),
    scratch: u32('scratch'),
    prevKey: u32('prevKey'),
    prevRows: u32('prevRows'),
    runHeads: u32('runHeads'),
    runLen: u32('runLen'),
    hist: u32('hist', PAINTER_HIST_WORDS),
    n: 0,
    listed: false,
    kernel,
    table: layout.tableByte,
  };
}

/**
 * The kernel for one painter state of the render-queue memory (createRenderQueueMemory's layout.preRenderPainter
 * or layout.pixiPainter): PAINTER_VARIANT's exports.
 * @param {WebAssembly.Memory} memory
 * @param {{ rows: number, tableByte: number, idxEntityByte: number, idxGlowByte: number } & Record<string, number>} layout
 */
export async function bindPainterRadix(memory, layout) {
  const exports = await loadPainterRadix(memory);
  return { kernel: painterRadixVariant(exports, PAINTER_VARIANT, memory.buffer), layout };
}

/** A cold painter state on the binding's regions, sorted by its kernel. */
export function createWasmPainterState(binding) {
  return wasmPainterState(binding.kernel.buffer, binding.layout, binding.kernel);
}

/** The binding's slot list `which` ('entity': the rows without glow; 'glow'), `rows` long, in the memory. */
export function painterSlotList(binding, which, rows) {
  const byte = which === 'glow' ? binding.layout.idxGlowByte : binding.layout.idxEntityByte;
  return new Uint32Array(binding.kernel.buffer, byte, rows);
}

/**
 * The painter's order of a frame's rows, through the state's kernel (orderPainterSlots, tests/reference/painterJs.mjs):
 * by sort key, rows with one key in the order they come. With last frame's rows and keys the order stands; with any
 * other every row is sorted again (N-740).
 * @param {ReturnType<typeof wasmPainterState>} state
 * @param {Uint32Array | null} idxE the slot list's view (null: every row, [0, ne))
 * @param {number} ne
 * @param {Uint32Array} keysU32
 * @returns {Uint32Array | null} state.order; idxE where there is nothing to sort or the kernel cannot take the call
 */
export function orderPainterSlotsWasm(state, idxE, ne, keysU32) {
  const k = state.kernel;
  if (keysU32.buffer !== k.buffer || (idxE !== null && idxE.buffer !== k.buffer) || ne > state.order.length) {
    painterRefused(ne > state.order.length ? `${ne} rows for a state of ${state.order.length}` : 'its keys or slot list are outside the render-queue memory');
    return idxE;
  }
  if (ne <= 0) return idxE;
  const listed = idxE !== null;
  const rowsByte = listed ? idxE.byteOffset : 0;
  const keysByte = keysU32.byteOffset;
  if (state.n !== ne || state.listed !== listed || k.sameFrame(state.table, rowsByte, ne, keysByte) === 0) {
    k.order(state.table, rowsByte, ne, keysByte);
    state.n = ne;
    state.listed = listed;
  }
  return state.order;
}

let painterRefusedWarned = false;

// N-666: the next scene warns again.
onSceneReset(() => {
  painterRefusedWarned = false;
});

/** A call painterRadix.wasm cannot take: its rows stay in queue order, the reason said once. */
function painterRefused(reason) {
  if (painterRefusedWarned) return;
  painterRefusedWarned = true;
  console.error(`[PAINTER] painterRadix.wasm cannot sort a queue (${reason}): it is drawn in queue order`);
}

/** The stable radix by key (tests/reference/painterJs.mjs radixSortIndicesBySortKey) through the state's kernel. */
export function radixSortIndicesWasm(state, idx, n, keysU32) {
  if ((n | 0) < 2) return;
  const k = state.kernel;
  if (keysU32.buffer !== k.buffer || idx.buffer !== k.buffer || n > state.order.length) {
    painterRefused(n > state.order.length ? `${n} rows for a state of ${state.order.length}` : 'its keys or list are outside the render-queue memory');
    return;
  }
  k.radix(state.table, idx.byteOffset, n, keysU32.byteOffset);
}
