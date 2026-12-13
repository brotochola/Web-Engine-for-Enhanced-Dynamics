// The WASM decoration sway (E-76 W22): loads decorationSway.wasm onto the render-queue memory, where the
// scene keeps DecorationComponent (E-112) and the particle worker its sway arrays (renderQueueMemoryRegions'
// sway regions). sway_free_f32x4 runs the particle worker's whole sway loop, every sine in the kernel (E-505).
// E-129: past 65 535 decorations the snapshot and the chunk list are u32 and the _u32 export is bound. The parity tests
// put the double-precision sway in its place (tests/helpers/doubleKernels.mjs).

import { loadWasmKernel } from '../util/wasmKernel.js';
import { poolSlotBytes } from '../util/poolSlotWidth.js';
import { SWAY_TABLE_SLOTS } from '../util/wasmMemoryMap.js';
import { engineWasmUrl } from '../wasm/engine.js';


/** wasm/decorationSway.c's column table, slot for slot. */
export const SWAY_SLOTS = [
  'snapshot', 'active', 'parent', 'parentWide', 'noParent', 'onScreen', 'sway', 'amplitude', 'frequency', 'phase',
  'rotC', 'rotS', 'baseRotC', 'baseRotS', 'list', 'listCap',
];
if (SWAY_SLOTS.length > SWAY_TABLE_SLOTS) throw new Error('decorationSway: the column table outgrew its region');
const SLOT = Object.fromEntries(SWAY_SLOTS.map((name, k) => [name, k]));

/** The DecorationComponent columns the kernel reads or writes, by slot. */
const DECORATION_COLUMNS = [
  ['active', 'active'], ['onScreen', 'isItOnScreen'], ['sway', 'sway'], ['amplitude', 'swayAmplitude'],
  ['frequency', 'swayFrequency'], ['phase', 'swayPhase'], ['rotC', 'rotC'], ['rotS', 'rotS'],
  ['baseRotC', 'baseRotC'], ['baseRotS', 'baseRotS'],
];

/**
 * Bind the kernel to the render-queue memory.
 * @param {WebAssembly.Memory} memory
 * @param {Record<string, number>} sway createRenderQueueMemory's layout.sway (`slotBytes`, when given, sets the
 *   width; else the decorations' count does)
 */
export async function bindDecorationSway(memory, sway) {
  const wide = (sway.slotBytes ?? poolSlotBytes(sway.decorations | 0)) === 4;
  const freeName = `sway_free_f32x4${wide ? '_u32' : ''}`;
  const k = await loadWasmKernel('decorationSway', engineWasmUrl, memory, [freeName]);
  const buffer = memory.buffer;
  return {
    buffer,
    free: k[freeName],
    slotBytes: wide ? 4 : 2,
    layout: sway,
    tableByte: sway.tableByte,
    table: new Uint32Array(buffer, sway.tableByte, SWAY_SLOTS.length),
    listByte: sway.listByte,
    listCap: sway.listCap,
  };
}

/**
 * Write the column table from DecorationComponent's and the worker's views. Every call (a scene may rebind
 * its components); sixteen stores against a frame of decorations.
 * @returns {boolean} false when a column is not in the memory: the frame does not sway
 */
export function writeSwayColumns(b, w, DecorationComponent) {
  const t = b.table;
  for (let c = 0; c < DECORATION_COLUMNS.length; c++) {
    const view = DecorationComponent[DECORATION_COLUMNS[c][1]];
    if (!view || view.buffer !== b.buffer) return false;
    t[SLOT[DECORATION_COLUMNS[c][0]]] = view.byteOffset;
  }
  const parent = DecorationComponent.parentEntityIndex;
  if (!parent || parent.buffer !== b.buffer) return false;
  t[SLOT.parent] = parent.byteOffset;
  t[SLOT.parentWide] = parent.BYTES_PER_ELEMENT === 4 ? 1 : 0;
  t[SLOT.noParent] = w._noParent;
  const snapshot = w._activeDecorationSnapshot;
  if (!snapshot || snapshot.buffer !== b.buffer) return false;
  t[SLOT.snapshot] = snapshot.byteOffset;
  // The snapshot at the kernel's width (E-129).
  if (snapshot.BYTES_PER_ELEMENT !== b.slotBytes) return false;
  // E-506: the kernels walk the swaying decorations' list where the worker keeps one in this memory (swayingInMemory).
  if (swayingInMemory(w, b)) t[SLOT.snapshot] = w._swayingDecorations.byteOffset;
  t[SLOT.list] = b.listByte;
  t[SLOT.listCap] = b.listCap;
  return true;
}

/**
 * E-506: whether the particle worker's list of the snapshot's swaying decorations is in the kernel's memory, at its width:
 * the kernels then walk it (the worker's updateDecorationSway passes its count), else the whole snapshot, as before.
 */
export function swayingInMemory(w, b) {
  const list = w._swayingDecorations;
  return list !== null && list.buffer === b.buffer && list.BYTES_PER_ELEMENT === b.slotBytes;
}
