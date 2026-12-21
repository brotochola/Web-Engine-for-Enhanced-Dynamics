// WS-5: the screen pass's scan in WebAssembly (wasm/screenScan.c): of a chunk of a listener type's ids, the first whose
// entity crossed the view's edge since onScreenEnter / onScreenExit last told it and whether it is on screen, so the
// logic worker's pass (logicWorker.js _scanScreenList) tells those alone. Its ids and its table live in the worker's
// slice of the engine block's logicScan region (logicScanLayout.js), table SCREEN_SCAN_TABLE; the table is written again
// whenever a column it names changes (physics binds Transform's pose on Box2D's memory at box2dReady). The seen bytes
// (previousScreenVisibility) are the block's screenSeen region where the block has one (screenSeenView). Without the
// block, or with a column outside it, the pass keeps its JavaScript loop.

import { loadWasmKernel } from '../util/wasmKernel.js';
import { engineWasmUrl } from '../wasm/engine.js';
import { SCREEN_SCAN_SLOTS } from '../wasm/kernelTables.js';
import { logicScanViews } from './logicScanLayout.js';

const EXPORTS = ['screen_change_scan'];

/** The slice's table the screen scan owns (logicScanLayout.js SCAN_TABLES: 0-1 the facing scan's, 2-6 others'). */
export const SCREEN_SCAN_TABLE = 7;

/**
 * The seen bytes of logic's screen pass, one an entity: the engine block's screenSeen region where its layout has one,
 * else the scene's buffer of their own (a scene without the block's collect regions), else none.
 * @param {WebAssembly.Memory | null} memory the engine block's memory
 * @param {{ screenSeenByte: number, entities: number } | null} collect its layout (renderQueueMemory.js collectLayout)
 * @param {SharedArrayBuffer | null} buffer the scene's screenVisibilityData
 * @returns {Uint8Array}
 */
export function screenSeenView(memory, collect, buffer) {
  if (memory && collect && collect.screenSeenByte >= 0) return new Uint8Array(memory.buffer, collect.screenSeenByte, collect.entities | 0);
  return new Uint8Array(buffer || 0);
}

/**
 * The kernel on the engine block's memory, its views in logic worker `worker`'s slice; null without the block's
 * logicScan region (a load that failed).
 * @param {WebAssembly.Memory | null} memory
 * @param {{ logicScanByte: number, logicWorkers: number, entities: number } | null} collect its layout
 * @param {number} worker
 */
export async function loadScreenScanKernel(memory, collect, worker) {
  if (!memory || !collect || !(collect.logicScanByte > 0) || !((worker | 0) < (collect.logicWorkers | 0))) return null;
  return screenScanKernelOf(await loadWasmKernel('screenScan', engineWasmUrl, memory, EXPORTS), memory, collect, worker);
}

/**
 * The kernel on an instance's exports in `memory` (loadScreenScanKernel's, or one a test or bench makes at once).
 * @param {Record<string, Function>} k
 * @param {WebAssembly.Memory} memory
 * @param {{ logicScanByte: number, entities: number }} collect
 * @param {number} worker
 * @param {string} [name] the export to scan with (a bench's other forms)
 */
export function screenScanKernelOf(k, memory, collect, worker, name = EXPORTS[0]) {
  const views = logicScanViews(memory.buffer, collect.logicScanByte, worker);
  return {
    buffer: memory.buffer,
    entities: collect.entities | 0,
    scan: k[name],
    ids: views.ids,
    // The table's words: the kernel writes `visited` there.
    table: views.table(SCREEN_SCAN_TABLE),
    tableByte: views.tableByte(SCREEN_SCAN_TABLE),
    visited: SCREEN_SCAN_SLOTS.indexOf('visited'),
    on: SCREEN_SCAN_SLOTS.indexOf('on'),
  };
}

/**
 * Writes the kernel's table for Transform's `active`, `x` and `y` and the seen bytes; its byte offset, or -1 when one of
 * them is not in the kernel's memory (or is shorter than the entities).
 * @param {ReturnType<typeof screenScanKernelOf>} kernel
 * @param {Uint8Array | null} active
 * @param {Float32Array | null} x
 * @param {Float32Array | null} y
 * @param {Uint8Array | null} seen
 */
export function writeScreenScanTable(kernel, active, x, y, seen) {
  const n = kernel.entities;
  const columns = [active, x, y, seen];
  for (let c = 0; c < columns.length; c++) {
    const column = columns[c];
    if (!column || column.buffer !== kernel.buffer || column.length < n) return -1;
  }
  const table = kernel.table;
  table[SCREEN_SCAN_SLOTS.indexOf('ids')] = kernel.ids.byteOffset;
  table[SCREEN_SCAN_SLOTS.indexOf('active')] = active.byteOffset;
  table[SCREEN_SCAN_SLOTS.indexOf('x')] = x.byteOffset;
  table[SCREEN_SCAN_SLOTS.indexOf('y')] = y.byteOffset;
  table[SCREEN_SCAN_SLOTS.indexOf('seen')] = seen.byteOffset;
  return kernel.tableByte;
}
