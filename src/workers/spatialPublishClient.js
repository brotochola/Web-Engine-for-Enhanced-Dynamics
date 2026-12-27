// Loads the neighbor-publish module onto the scene's shared memory.
// Candidates and poses are already stored in that memory. The module writes
// neighbor rows in place. There is no result copy.

import { Grid } from '../core/grid.js';
import { EntityIdArray, entityIdBytes } from '../util/entityIdWidth.js';
import { writeNeighborAggregateTable } from '../util/neighborAggregatesSpec.js';
import { loadWasmKernel } from '../util/wasmKernel.js';
import { engineWasmUrl } from '../wasm/engine.js';


/**
 * The WASM candidate gather (E-78) for spatial worker `workerIndex`: its kernel and its slices of
 * the publish memory. Writes the worker's circle patterns into the shared table (every spatial
 * worker writes the same bytes) and returns where the table's index starts.
 * @param {WebAssembly.Memory} memory
 * @param {{ markerByte: number, markerStride: number, truncatedByte: number, truncatedStride: number, rebuildByte: number, rebuildStride: number, orderByte: number, orderStride: number, patternByte: number, patternBytes: number }} layout
 * @param {number} workerIndex
 * @param {number} entityCount
 * @param {Int32Array[]} circlePatterns [dr, dc] pairs per radius, 0..maxCellRadius
 * @param {number} maxCellRadius
 */
export async function bindSpatialGather(memory, layout, workerIndex, entityCount, circlePatterns, maxCellRadius) {
  // W8b: the _u32 exports for 32-bit entity ids (the lists, candidate rows and grid cells hold ids of that width).
  const wide = entityIdBytes() === 4;
  const names = wide ? ['gather_batch_u32', 'order_batch_by_cell_u32'] : ['gather_batch', 'order_batch_by_cell'];
  const k = await loadWasmKernel('spatialGather', engineWasmUrl, memory, names);
  const gather = k[names[0]];
  const order = k[names[1]];
  const count = entityCount | 0;
  const w = workerIndex | 0;
  const buffer = memory.buffer;
  // The table: every radius's pairs in turn, then [first pair, pair count] per radius, on its line.
  let pairs = 0;
  for (let r = 0; r <= maxCellRadius; r++) pairs += circlePatterns[r].length >> 1;
  const patternByte = layout.patternByte | 0;
  const patternIndexByte = patternByte + Math.ceil((pairs * 8) / 64) * 64;
  if (patternIndexByte + (maxCellRadius + 1) * 8 > patternByte + (layout.patternBytes | 0)) {
    throw new Error('spatial circle patterns exceed their region');
  }
  const table = new Int32Array(buffer, patternByte, pairs * 2);
  const index = new Int32Array(buffer, patternIndexByte, (maxCellRadius + 1) * 2);
  let at = 0;
  for (let r = 0; r <= maxCellRadius; r++) {
    const p = circlePatterns[r];
    index[r * 2] = at >> 1;
    index[r * 2 + 1] = p.length >> 1;
    table.set(p, at);
    at += p.length;
  }
  const markerByte = (layout.markerByte | 0) + w * (layout.markerStride | 0);
  const truncatedByte = (layout.truncatedByte | 0) + w * (layout.truncatedStride | 0);
  const rebuildByte = (layout.rebuildByte | 0) + w * (layout.rebuildStride | 0);
  const orderByte = (layout.orderByte | 0) + w * (layout.orderStride | 0);
  return {
    gather,
    // Without its scratch region the order kernel would write at byte 0: no ordering then.
    order: layout.orderByte ? order : null,
    marker: new Int32Array(buffer, markerByte, count),
    truncated: new Uint8Array(buffer, truncatedByte, count),
    rebuild: new (EntityIdArray())(buffer, rebuildByte, count),
    markerByte,
    truncatedByte,
    rebuildByte,
    orderByte,
    patternByte,
    patternIndexByte,
  };
}

/**
 * E-724: the search of the nearest that a neighbour list cannot tell (nearestSearch.js): its kernel, where the memory has what it
 * reads and writes, and this worker's maps. `list` is the publish's batch, free once the publish has run.
 * @param {WebAssembly.Memory} memory
 * @param {object} layout gridMetadata, with `aggregates`
 * @param {number} workerIndex
 * @param {number} entityCount
 */
export async function bindSpatialNearest(memory, layout, workerIndex, entityCount) {
  const { aggregates } = layout;
  const search = entityIdBytes() === 4 ? 'nearest_batch_u32' : 'nearest_batch';
  const k = await loadWasmKernel('spatialNearest', engineWasmUrl, memory, ['nearest_mark', search]);
  const listByte = (layout.listByte | 0) + (workerIndex | 0) * (layout.listStride | 0);
  const copiesByte = aggregates.nearestCopiesByte + (workerIndex | 0) * aggregates.nearestCopiesStride;
  return {
    mark: k.nearest_mark,
    search: k[search],
    list: new (EntityIdArray())(memory.buffer, listByte, entityCount | 0),
    listByte,
    posByte: layout.posByte,
    rangeByte: layout.rangeByte,
    gridByte: layout.gridByte,
    cellByteSize: Grid.cellByteSize,
    cellIdStride: Grid._cellIdStride,
    cellHeaderIds: Grid._headerIds,
    indexByte: aggregates.nearestIndexByte,
    distanceByte: aggregates.nearestDistanceSqByte,
    countByte: aggregates.nearestCountByte,
    /** A map a wanted type, seenStride apart. */
    seenByte: aggregates.nearestSeenByte + (workerIndex | 0) * aggregates.nearestSeenTypes * aggregates.nearestSeenStride,
    seenStride: aggregates.nearestSeenStride,
    /** Where each cell's copy is, the copies, and how many fit. */
    copyByte: copiesByte,
    fourByte: copiesByte + aggregates.nearestFoursAt,
    mostFours: aggregates.nearestFours,
  };
}

/**
 * @param {WebAssembly.Memory} memory
 * @param {{ posByte: number, rangeByte: number, neighborByte: number, candByte: number, listByte: number, listStride: number, aggregates?: object | null }} layout
 * @param {number} workerIndex
 * @param {number} entityCount
 * @param {number} maxNeighbors
 */
export async function bindSpatialPublish(memory, layout, workerIndex, entityCount, maxNeighbors) {
  // E-199: with neighbour aggregates the publish that also writes them (the same rows), else the plain one. W8b: the
  // _u32 forms for 32-bit entity ids.
  const agg = layout.aggregates || null;
  const wide = entityIdBytes() === 4;
  const name = agg ? (wide ? 'publish_batch_agg_u32' : 'publish_batch_agg') : (wide ? 'publish_batch_u32' : 'publish_batch');
  const publish = (await loadWasmKernel('spatialPublish', engineWasmUrl, memory, [name]))[name];
  const count = entityCount | 0;
  const stride = 1 + (maxNeighbors | 0);
  // Each spatial worker's batch list is its own slice, on its own cache lines.
  const listByte = (layout.listByte | 0) + (workerIndex | 0) * (layout.listStride | 0);
  const buffer = memory.buffer;
  // The kernel's table and the class byte of each entity: every spatial worker writes the same bytes.
  if (agg) writeNeighborAggregateTable(buffer, agg);
  const pub = {
    range: new Float32Array(buffer, layout.rangeByte, count),
    list: new (EntityIdArray())(buffer, listByte, count),
    cand: new (EntityIdArray())(buffer, layout.candByte, count * stride),
    publish,
    listByte,
    queued: 0,
    buffer,
    // E-199: the aggregates' table (0: the plain publish, which takes no more arguments), each entity's config index
    // (an empty array without), whether a type averages velocities, and RigidBody's vx and vy columns in this memory
    // (0 until bound: SpatialWorker._bindAggregateVelocity).
    aggByte: agg ? agg.tableByte | 0 : 0,
    aggClass: agg ? new Uint8Array(buffer, agg.classByte, count) : new Uint8Array(0),
    velocity: agg ? agg.velocity === true : false,
    vxByte: 0,
    vyByte: 0,
  };
  return pub;
}
