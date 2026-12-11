// E-615: the regions of the collider scan (wasm/colliderScan.c), which finds what moved in a scene without a physics
// worker: one slice per spatial worker, since each compares the world with what its own cells were written from. They sit
// in the spatial publish memory (spatialPublishMemory.js), in the same block as the columns the scan reads.

import { alignToLine, layoutRegions, WASM_PAGE_BYTES } from './wasmMemoryMap.js';

/** The columns a collider's bounds are made of, in the kernel's table order: the floats, then the two bytes. */
export const COLLIDER_SCAN_FLOATS = Object.freeze(['x', 'y', 'offsetX', 'offsetY', 'rotC', 'rotS', 'radius', 'width', 'height']);
export const COLLIDER_SCAN_BYTES = Object.freeze(['active', 'shapeType']);
/** The table's words: each column, its copy, the output. */
export const COLLIDER_SCAN_TABLE_WORDS = 2 * (COLLIDER_SCAN_FLOATS.length + COLLIDER_SCAN_BYTES.length) + 1;

/**
 * One worker's slice, from its start: the kernel's table, a copy of each column, the two active lists the worker swaps
 * (their count first) and the scan's output.
 * @param {number} entityCount
 * @returns {{ regions: Record<string, { byte: number, bytes: number }>, bytes: number }}
 */
export function colliderScanSlice(entityCount) {
  const n = entityCount | 0;
  const region = (name, bytes) => ({ name, owner: 'spatial, one worker', bytes });
  return layoutRegions([
    region('table', COLLIDER_SCAN_TABLE_WORDS * 4),
    ...COLLIDER_SCAN_FLOATS.map((name) => region(name, n * 4)),
    ...COLLIDER_SCAN_BYTES.map((name) => region(name, n)),
    region('list', (n + 1) * 4),
    region('nextList', (n + 1) * 4),
    region('out', n * 4),
  ]);
}

/** The publish memory's layout (wasmMemoryMap's spatialPublishRegions) with the scan's region after the rest. */
export function withColliderScanRegion(layout, entityCount, spatialWorkers) {
  const colliderScanStride = alignToLine(colliderScanSlice(entityCount).bytes);
  const byte = alignToLine(layout.bytes);
  const size = Math.max(1, spatialWorkers | 0) * colliderScanStride;
  const colliderScan = { byte, bytes: size, owner: 'spatial, one slice per worker' };
  return {
    ...layout,
    regions: { ...layout.regions, colliderScan },
    bytes: byte + size,
    pages: Math.ceil((byte + size) / WASM_PAGE_BYTES),
    colliderScanStride,
  };
}
