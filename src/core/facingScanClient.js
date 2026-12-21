// WS-1: the facing pass's scan in WebAssembly (wasm/facingScan.c): of a chunk of a directional type's ids, the ones the
// logic worker's pass must still look at (not inactive, not standing in the direction its game already heard of), in
// list order, so the pass's JavaScript runs on those alone (logicWorker.js _scanListDirections). Its ids and its tables
// live in the worker's slice of the engine block's logicScan region (logicScanLayout.js); a table per facing component
// (DirectionalSprite, LpcAnimComponent), written again whenever a column it names changes (physics binds RigidBody's
// velocities on Box2D's memory at box2dReady). Without the block, or with a column outside it (no physics: no
// velocities), the pass keeps its JavaScript loops.

import { loadWasmKernel } from '../util/wasmKernel.js';
import { engineWasmUrl } from '../wasm/engine.js';
import { FACING_SCAN_SLOTS } from '../wasm/kernelTables.js';
import { logicScanViews } from './logicScanLayout.js';

const EXPORTS = ['facing_stand_scan'];

/**
 * The kernel on the engine block's memory, its views in logic worker `worker`'s slice; null without the block's
 * logicScan region (a load that failed).
 * @param {WebAssembly.Memory | null} memory
 * @param {{ logicScanByte: number, logicWorkers: number, entities: number } | null} collect its layout
 *   (renderQueueMemory.js collectLayout)
 * @param {number} worker
 */
export async function loadFacingScanKernel(memory, collect, worker) {
  if (!memory || !collect || !(collect.logicScanByte > 0) || !((worker | 0) < (collect.logicWorkers | 0))) return null;
  return facingScanKernelOf(await loadWasmKernel('facingScan', engineWasmUrl, memory, EXPORTS), memory, collect, worker);
}

/**
 * The kernel on an instance's exports in `memory` (loadFacingScanKernel's, or one a test or bench makes at once).
 * @param {Record<string, Function>} k
 * @param {WebAssembly.Memory} memory
 * @param {{ logicScanByte: number, entities: number }} collect
 * @param {number} worker
 * @param {string} [name] the export to scan with (a bench's other forms)
 */
export function facingScanKernelOf(k, memory, collect, worker, name = EXPORTS[0]) {
  const views = logicScanViews(memory.buffer, collect.logicScanByte, worker);
  return {
    buffer: memory.buffer,
    entities: collect.entities | 0,
    scan: k[name],
    ids: views.ids,
    out: views.out,
    tableByte: views.tableByte,
    table: views.table,
    idsByte: views.ids.byteOffset,
    outByte: views.out.byteOffset,
  };
}

/**
 * Writes the kernel's table `slot` for facing component C's columns, with Transform.active `active` and RigidBody's
 * `body`, `vx` and `vy`; the table's byte offset, or -1 when one of them is not in the kernel's memory (or missing).
 * @param {ReturnType<typeof facingScanKernelOf>} kernel
 * @param {number} slot
 * @param {{ facingFrom: Uint8Array, directionIndex: Uint16Array, notified: Uint16Array }} C
 * @param {Uint8Array | null} active
 * @param {Uint8Array | null} body
 * @param {Float32Array | null} vx
 * @param {Float32Array | null} vy
 */
export function writeFacingScanTable(kernel, slot, C, active, body, vx, vy) {
  const n = kernel.entities;
  const columns = [active, C.facingFrom, body, C.directionIndex, C.notified, vx, vy];
  for (let c = 0; c < columns.length; c++) {
    const column = columns[c];
    if (!column || column.buffer !== kernel.buffer || column.length < n) return -1;
  }
  const table = kernel.table(slot);
  table[FACING_SCAN_SLOTS.indexOf('ids')] = kernel.idsByte;
  table[FACING_SCAN_SLOTS.indexOf('out')] = kernel.outByte;
  table[FACING_SCAN_SLOTS.indexOf('active')] = active.byteOffset;
  table[FACING_SCAN_SLOTS.indexOf('facingFrom')] = C.facingFrom.byteOffset;
  table[FACING_SCAN_SLOTS.indexOf('body')] = body.byteOffset;
  table[FACING_SCAN_SLOTS.indexOf('directionIndex')] = C.directionIndex.byteOffset;
  table[FACING_SCAN_SLOTS.indexOf('notified')] = C.notified.byteOffset;
  table[FACING_SCAN_SLOTS.indexOf('vx')] = vx.byteOffset;
  table[FACING_SCAN_SLOTS.indexOf('vy')] = vy.byteOffset;
  return kernel.tableByte(slot);
}
