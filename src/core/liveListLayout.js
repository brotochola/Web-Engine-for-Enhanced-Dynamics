// E-726: the engine block's liveList region (wasmMemoryMap.js): the ids of the lists of the living that a thread makes
// again every frame somebody is born or dies (livingList.js), where wasm/liveList.c writes them. First the kernel's table
// of offsets, then a slice for each logic worker, each spatial worker and pre-render, with room for a list of each of the
// scene's types (all of them together: every entity once), and with several logic workers for two: a logic worker among
// several lists its own entities, and everyone's when it is asked for them. Free of engine imports, as the other layouts.

/** A cache line: the table, each slice and each list start on one, a line past the end of the slice before. */
const LINE = 64;
export const lineUp = (byte) => (byte + LINE - 1) & ~(LINE - 1);

/** By eight flags, the places (0 to 7) of those that are set, first ones first, a byte each. */
const OFFSETS_BYTES = 256 * 8;

/** What the region is sized by. @typedef {{ entities: number, types: number, idBytes: number, logicWorkers: number, spatialWorkers: number }} LiveListSpec */

/** A list is its count and its ids, and its end goes up to a line: under two lines more than its ids. */
const sliceBytes = ({ entities, types, idBytes, logicWorkers }) =>
  (logicWorkers > 1 ? 2 : 1) * (lineUp(entities * idBytes) + Math.max(1, types) * 2 * LINE);
const threadsOf = ({ logicWorkers, spatialWorkers }) => Math.max(1, logicWorkers | 0) + (spatialWorkers | 0) + 1;

/** The slices, in order: the logic workers', the spatial workers', pre-render's. */
export const logicSlice = (spec, worker) => worker | 0;
export const spatialSlice = (spec, worker) => Math.max(1, spec.logicWorkers | 0) + (worker | 0);
export const preRenderSlice = (spec) => threadsOf(spec) - 1;

/** @param {LiveListSpec} spec */
export function liveListBytes(spec) {
  return LINE + OFFSETS_BYTES + threadsOf(spec) * (sliceBytes(spec) + LINE);
}

/** The table's first byte, of a region at byte `at`. */
export const offsetsByte = (at) => lineUp(at);

/** Slice `slice` of the region at byte `at`: its first byte and the one past its last. */
export function liveListSlice(at, spec, slice) {
  const from = offsetsByte(at) + OFFSETS_BYTES + slice * (sliceBytes(spec) + LINE);
  return { from, to: from + sliceBytes(spec) };
}

/** The kernel's table, written once, where the block is made. */
export function fillOffsets(buffer, at) {
  const table = new Uint8Array(buffer, offsetsByte(at), OFFSETS_BYTES);
  table.fill(0);
  for (let flags = 0; flags < 256; flags++) {
    let n = flags * 8;
    for (let bit = 0; bit < 8; bit++) if ((flags >> bit) & 1) table[n++] = bit;
  }
}

/**
 * GameObject._liveOwner's bytes in the block, null where it has none: made from the memory itself on each thread, so that
 * the column and the kernel are of one buffer.
 * @param {{ buffer: SharedArrayBuffer } | null | undefined} memory
 * @param {{ liveOwnerByte: number } | null | undefined} collect
 * @param {number} entities
 */
export function liveOwnerView(memory, collect, entities) {
  return memory && collect && collect.liveOwnerByte >= 0 ? new Uint8Array(memory.buffer, collect.liveOwnerByte, entities) : null;
}
