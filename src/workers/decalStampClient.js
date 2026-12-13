// The WASM decal stamp (E-76 W26): loads decalStamp.wasm onto the decal memory (decalMemory.js), where the tiles,
// the decal textures and the kernel's scratch live. The particle worker writes each stamp as a 72-byte record
// (stampParticleToTile) and stamp_tiles stamps the frame's records in one call, in their order, as
// the JS stamp did one by one (tests/reference/decalStamp.mjs); the tiles it touched get their changed rectangles
// (E-202b) and their dirty flags after it returns.

import { growDecalTileRect } from '../util/decalTileRects.js';
import { loadWasmKernel } from '../util/wasmKernel.js';
import { DECAL_STAMP_BYTES, DECAL_TABLE_SLOTS } from '../util/wasmMemoryMap.js';
import { engineWasmUrl } from '../wasm/engine.js';

/** wasm/decalStamp.c's table, slot for slot. */
export const DECAL_SLOTS = ['tiles', 'dirty', 'tilesX', 'tilesY', 'tilePixels', 'stamps', 'columns', 'columnsCap', 'flags'];
if (DECAL_SLOTS.length > DECAL_TABLE_SLOTS) throw new Error('decalStamp: the column table outgrew its region');

export async function bindDecalStamp(memory, layout, tilesX, tilesY) {
  const k = await loadWasmKernel('decalStamp', engineWasmUrl, memory, ['stamp_tiles']);
  const buffer = memory.buffer;
  const table = new Uint32Array(buffer, layout.tableByte, DECAL_SLOTS.length);
  table[0] = layout.tilesByte;
  table[1] = layout.touchedByte;
  table[2] = tilesX;
  table[3] = tilesY;
  table[4] = layout.tilePixels;
  table[5] = layout.stampsByte;
  table[6] = layout.columnsByte;
  table[7] = layout.columnsCap;
  table[8] = 0;
  const words = (layout.maxStamps * DECAL_STAMP_BYTES) >> 2;
  return {
    stampTiles: k.stamp_tiles,
    table,
    tableByte: layout.tableByte,
    f64: new Float64Array(buffer, layout.stampsByte, words >> 1),
    u32: new Uint32Array(buffer, layout.stampsByte, words),
    /** The turn's cosine and sine, at u32's index + 15 and + 16 of a record. */
    f32: new Float32Array(buffer, layout.stampsByte, words),
    maxStamps: layout.maxStamps,
    /** Records written since the last flush. */
    count: 0,
    /** Each tile's rectangle the kernel's stamps changed since the last flush (decalTileRects.js), 0 none. */
    touched: new Uint32Array(buffer, layout.touchedByte, layout.totalTiles),
    textures: layout.textures,
  };
}

/**
 * Stamp the records written since the last flush, then grow the shared rectangle (`rects`, decalTileRects.js) of every
 * tile the kernel touched and set its dirty flag (after its pixels and its rectangle, as the JS stamp's Atomics.store
 * was). Returns the tiles stamped.
 */
export function flushDecalStamps(b, dirty, rects, tileSize, resolution) {
  const n = b.count;
  if (n === 0) return 0;
  b.count = 0;
  const stamped = b.stampTiles(b.tableByte, n, tileSize, resolution);
  const touched = b.touched;
  for (let i = 0; i < touched.length; i++) {
    const word = touched[i];
    if (word !== 0) {
      touched[i] = 0;
      growDecalTileRect(rects, i, word | 0);
      Atomics.store(dirty, i, 1);
    }
  }
  return stamped;
}
