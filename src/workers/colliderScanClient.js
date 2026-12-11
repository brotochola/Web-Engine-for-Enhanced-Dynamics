// E-615: binds the collider scan (wasm/colliderScan.c) for one spatial worker. Without a physics worker nothing lists the
// entities that moved; the scan compares the columns a collider's bounds are made of with a copy and lists the ones that
// may differ, and SpatialWorker._scanColliderBounds works out only those.

import { Collider } from '../components/collider.js';
import { Transform } from '../components/transform.js';
import { COLLIDER_SCAN_BYTES, COLLIDER_SCAN_FLOATS, COLLIDER_SCAN_TABLE_WORDS, colliderScanSlice } from '../util/colliderScanMemory.js';
import { loadWasmKernel } from '../util/wasmKernel.js';
import { engineWasmUrl } from '../wasm/engine.js';

const POSE_COLUMNS = ['x', 'y', 'rotC', 'rotS'];

/** The bit set on a shape's copy while the cells may not hold what the copies say: the scan lists that entity again. */
export const COLLIDER_SCAN_MARK = 0x80;

/**
 * @param {WebAssembly.Memory} memory the spatial publish memory
 * @param {{ colliderScanByte?: number, colliderScanStride?: number }} layout
 * @param {number} workerIndex
 * @param {number} entityCount
 * @returns {Promise<null | object>} null where there is nothing to scan (a physics worker lists what moved) or the
 *   columns are not in this memory, so no kernel can read them
 */
export async function bindColliderScan(memory, layout, workerIndex, entityCount) {
  if (!layout.colliderScanByte) return null;
  const { buffer } = memory;
  const n = entityCount | 0;
  const names = [...COLLIDER_SCAN_FLOATS, ...COLLIDER_SCAN_BYTES];
  const columns = names.map((name) => (POSE_COLUMNS.includes(name) ? Transform : Collider)[name]);
  if (columns.some((column) => !column || column.buffer !== buffer || column.length < n)) return null;

  const { scan_colliders: scan } = await loadWasmKernel('colliderScan', engineWasmUrl, memory, ['scan_colliders']);
  const { regions } = colliderScanSlice(n);
  const base = layout.colliderScanByte + (workerIndex | 0) * layout.colliderScanStride;
  const at = (name) => base + regions[name].byte;
  new Uint32Array(buffer, at('table'), COLLIDER_SCAN_TABLE_WORDS)
    .set([...columns.map((column) => column.byteOffset), ...names.map(at), at('out')]);
  const copies = {};
  for (const name of COLLIDER_SCAN_FLOATS) copies[name] = new Float32Array(buffer, at(name), n);
  for (const name of COLLIDER_SCAN_BYTES) copies[name] = new Uint8Array(buffer, at(name), n);
  return {
    scan,
    tableByte: at('table'),
    copies,
    list: new Int32Array(buffer, at('list'), n + 1),
    nextList: new Int32Array(buffer, at('nextList'), n + 1),
    out: new Int32Array(buffer, at('out'), n),
    // The copies hold nothing yet: the next scan takes every entity. Set with each latch.
    all: true,
  };
}
