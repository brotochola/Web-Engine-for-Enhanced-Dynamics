// WS-1: the logic scans' region in the engine block (wasmMemoryMap.js 'logicScan'): a slice per logic worker, each a
// header, the scan kernels' column tables and one chunk of entity ids in and out. A logic pass that walks a type's
// list and does nothing for almost every entity copies a chunk of the list into `ids`, a kernel (wasm/facingScan.c)
// writes to `out` the ids the pass must still look at, in list order, and the pass runs its JavaScript on those alone.
// Free of engine imports, as the other layouts.

/** The ids a kernel call takes: a chunk of the list (and the most it writes to `out`). */
export const SCAN_CHUNK = 4096;
/** Column tables a slice holds (a kernel's table for one component), and each one's u32 slots. */
export const SCAN_TABLES = 8;
export const SCAN_TABLE_SLOTS = 16;
/**
 * The tables' places: WS-1's facing scan has 0 (DirectionalSprite) and 1 (LpcAnimComponent); WS-4's end scan three from
 * END_SCAN_TABLE (sprites, Adobe clips, .lpc actions); WS-6's .lpc event scan EVENT_SCAN_TABLE.
 */
export const END_SCAN_TABLE = 2;
export const EVENT_SCAN_TABLE = 5;

/** A cache line: `ids` and `out` each start on one, a line past the end of what comes before. */
const LINE = 64;
const lineUp = (byte) => (byte + LINE - 1) & ~(LINE - 1);
const HEADER_BYTES = LINE;
const TABLES_BYTE = HEADER_BYTES;
const TABLES_BYTES = SCAN_TABLES * SCAN_TABLE_SLOTS * 4;
const IDS_BYTE = lineUp(TABLES_BYTE + TABLES_BYTES);
const OUT_BYTE = lineUp(IDS_BYTE + SCAN_CHUNK * 4) + LINE;
/** One worker's slice: header, tables, ids, a line, out. */
const SLICE_BYTES = lineUp(OUT_BYTE + SCAN_CHUNK * 4);

/** The region's bytes for `workers` logic workers. */
export function logicScanBytes(workers) {
  return Math.max(1, workers | 0) * SLICE_BYTES + LINE;
}

/**
 * Logic worker `worker`'s slice of the region at byte `at` of `buffer` (8-aligned): its tables (`tableByte(k)` is
 * table k's byte offset, `table(k)` its view), the ids in and out.
 * @returns {{ tableByte: (k: number) => number, table: (k: number) => Uint32Array, ids: Uint32Array, out: Uint32Array }}
 */
export function logicScanViews(buffer, at, worker) {
  const base = lineUp(at | 0) + (worker | 0) * SLICE_BYTES;
  const tableByte = (k) => base + TABLES_BYTE + (k | 0) * SCAN_TABLE_SLOTS * 4;
  return {
    tableByte,
    table: (k) => new Uint32Array(buffer, tableByte(k), SCAN_TABLE_SLOTS),
    ids: new Uint32Array(buffer, base + IDS_BYTE, SCAN_CHUNK),
    out: new Uint32Array(buffer, base + OUT_BYTE, SCAN_CHUNK),
  };
}
