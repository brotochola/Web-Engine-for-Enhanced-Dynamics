// WS-4: the animation-end pass's scan in WebAssembly (wasm/animScan.c): of a chunk of a type's ids, the places of the
// ones the logic worker's end pass must still look at (playing once, on a running clock, its end not told yet), in list
// order, so the pass's JavaScript runs on those alone (logicWorker.js _scanEnds). Its ids and its tables live in the
// worker's slice of the engine block's logicScan region (logicScanLayout.js); a table per kind (sprites, Adobe clips,
// .lpc actions), written again whenever a column it names changes. Without the block, or with a component outside it,
// the pass keeps its JavaScript loops.

import { loadWasmKernel } from '../util/wasmKernel.js';
import { engineWasmUrl } from '../wasm/engine.js';
import { ANIM_SCAN_SLOTS } from '../wasm/kernelTables.js';
import { logicScanViews } from './logicScanLayout.js';

const EXPORTS = ['sprite_end_scan', 'clip_end_scan'];

/**
 * The kernel on the engine block's memory, its views in logic worker `worker`'s slice; null without the block's
 * logicScan region (a load that failed).
 * @param {WebAssembly.Memory | null} memory
 * @param {{ logicScanByte: number, logicWorkers: number, entities: number } | null} collect its layout
 *   (renderQueueMemory.js collectLayout)
 * @param {number} worker
 */
export async function loadAnimScanKernel(memory, collect, worker) {
  if (!memory || !collect || !(collect.logicScanByte > 0) || !((worker | 0) < (collect.logicWorkers | 0))) return null;
  return animScanKernelOf(await loadWasmKernel('animScan', engineWasmUrl, memory, EXPORTS), memory, collect, worker);
}

/**
 * The kernel on an instance's exports in `memory` (loadAnimScanKernel's, or one a test or bench makes at once).
 * @param {Record<string, Function>} k
 * @param {WebAssembly.Memory} memory
 * @param {{ logicScanByte: number, entities: number }} collect
 * @param {number} worker
 */
export function animScanKernelOf(k, memory, collect, worker) {
  const views = logicScanViews(memory.buffer, collect.logicScanByte, worker);
  return {
    buffer: memory.buffer,
    entities: collect.entities | 0,
    // (table, first, last) → how many places of ids[first..last) it wrote to `out`.
    spriteScan: k[EXPORTS[0]],
    clipScan: k[EXPORTS[1]],
    ids: views.ids,
    out: views.out,
    tableByte: views.tableByte,
    table: views.table,
    idsByte: views.ids.byteOffset,
    outByte: views.out.byteOffset,
  };
}

/**
 * Writes the kernel's table `slot` for one kind's columns: the component's loop, animationRate, animationStart,
 * animationEndSeen; the table's byte offset, or -1 when one of them is not in the kernel's memory (or missing).
 * @param {ReturnType<typeof animScanKernelOf>} kernel
 * @param {number} slot
 * @param {Uint8Array | null} loop
 * @param {Float32Array | null} rate
 * @param {Uint32Array | null} start
 * @param {Uint32Array | null} seen
 */
export function writeAnimScanTable(kernel, slot, loop, rate, start, seen) {
  const n = kernel.entities;
  const columns = [loop, rate, start, seen];
  for (let c = 0; c < columns.length; c++) {
    const column = columns[c];
    if (!column || column.buffer !== kernel.buffer || column.length < n) return -1;
  }
  const table = kernel.table(slot);
  table[ANIM_SCAN_SLOTS.indexOf('ids')] = kernel.idsByte;
  table[ANIM_SCAN_SLOTS.indexOf('out')] = kernel.outByte;
  table[ANIM_SCAN_SLOTS.indexOf('loop')] = loop.byteOffset;
  table[ANIM_SCAN_SLOTS.indexOf('rate')] = rate.byteOffset;
  table[ANIM_SCAN_SLOTS.indexOf('start')] = start.byteOffset;
  table[ANIM_SCAN_SLOTS.indexOf('seen')] = seen.byteOffset;
  return kernel.tableByte(slot);
}
