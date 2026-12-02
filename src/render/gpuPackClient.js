// The WASM instanced-row pack (E-76 W9): loads gpuPack.wasm onto the render-queue memory and packs
// sprite and caster rows as packInstancedRows does on its two fast paths (world space, no pixel
// snap, no type filter), with the same bits. The queue columns, the destination and the indices are
// views on that memory, so their byteOffsets are the kernel's addresses; indices kept elsewhere are
// copied into the memory's index scratch first. Anything else returns -1 and the caller packs in JS.

import { loadWasmKernel } from '../util/wasmKernel.js';
import {
  GPU_CASTER_FLOATS, GPU_GBUF_FLOATS, GPU_INDEXED_STATIC_FLOATS, GPU_KEYED_STAMP_FLOATS, GPU_SPRITE_FLOATS,
} from './gpuQueueLayout.js';
import { engineWasmUrl } from '../wasm/engine.js';

/** Lists shorter than this pack by gathering: the scatter's inverse costs a pass over the queue. */
export const SCATTER_MIN_ROWS = 4096;

/** The queue columns the kernel reads, in its column-table order (wasm/gpuPack.c). */
export const GPU_PACK_COLUMNS = [
  'x', 'y', 'scaleX', 'scaleY', 'rotC', 'rotS', 'alpha', 'tint', 'textureId', 'anchorX', 'anchorY',
  'tileMulX', 'tileMulY', 'tileOffsetU', 'tileOffsetV', 'shadowH', 'shadowOffX', 'shadowOffY',
  // DX-GPUANIM phase 4: the keyed queue's animation records (renderQueueLayout's animStart, animWord), optional: a
  // queue without them packs its textures.
  'animStart', 'animWord',
  // DX-GPUANIM phase 6: the instances of a row the GPU expands (renderQueueLayout's pieces), optional: the by-row keyed
  // pack reads it only in a frame whose emit wrote it (keyed.pieces).
  'pieces',
];
/** DX-GPUANIM phase 4: the columns a queue may lack (its table slot then 0). */
const OPTIONAL_COLUMNS = new Set(['animStart', 'animWord', 'pieces']);

/**
 * E-372: the sun frames' region (renderQueueMemory.js `keyedSun`), where the keyed caster scan reads what it needs to
 * write each keyed caster row's sun frame: a block of KEYED_SUN_BLOCK_WORDS u32, the sheet table (a descriptor of
 * KEYED_SUN_SHEET_WORDS u32 a sheet id), the list of the rows the scan leaves to the JS (KEYED_SUN_LIST_CAP pairs:
 * keyed row, entity) and the pool the descriptors' frames are copied into (i32).
 */
export const KEYED_SUN_BLOCK_WORDS = 16;
export const KEYED_SUN_SHEETS = 256;
export const KEYED_SUN_SHEET_WORDS = 8;
export const KEYED_SUN_LIST_CAP = 8192;
export const KEYED_SUN_POOL_WORDS = 65536;
/**
 * E-393: past the pool, the lamps' frames' block (LAMP_FRAMES_BLOCK_WORDS u32, gpuPack.c LF_*), the quarter turns' table
 * (LAMP_QUARTER_DOUBLES f64: preRenderWorker.js QUARTER_C then QUARTER_S) and the light table (LAMP_FRAMES_LIGHTS lights
 * of LAMP_LIGHT_DOUBLES f64: x, y, the light's entity, 1 for a light and 0 for none).
 */
export const LAMP_FRAMES_BLOCK_WORDS = 16;
export const LAMP_QUARTER_DOUBLES = 8;
export const LAMP_FRAMES_LIGHTS = 1024;
export const LAMP_LIGHT_DOUBLES = 4;

/** E-372: the sun frames' region's bytes (E-393: with the lamps' block and light table). */
export function keyedSunRegionBytes() {
  const tables = KEYED_SUN_BLOCK_WORDS + KEYED_SUN_SHEETS * KEYED_SUN_SHEET_WORDS;
  return (tables + 2 * KEYED_SUN_LIST_CAP + KEYED_SUN_POOL_WORDS + LAMP_FRAMES_BLOCK_WORDS) * 4
    + (LAMP_QUARTER_DOUBLES + LAMP_FRAMES_LIGHTS * LAMP_LIGHT_DOUBLES) * 8;
}

/**
 * E-372: views of the sun frames' region at `byte` (null for none, 0 or less), and what its sheet table holds:
 * preRenderWorker.js syncKeyedSunTables writes it (`tables`, and by sheet id the frames it copied and their turn).
 * E-393: the lamps' block, quarter turns' table and light table past the pool (lamp_frames lists its rows in `list`, a
 * row a word).
 * @param {ArrayBufferLike} buffer
 * @param {number} byte
 */
export function keyedSunViews(buffer, byte) {
  if (!(byte > 0)) return null;
  const sheetsByte = byte + KEYED_SUN_BLOCK_WORDS * 4;
  const listByte = sheetsByte + KEYED_SUN_SHEETS * KEYED_SUN_SHEET_WORDS * 4;
  const poolByte = listByte + 2 * KEYED_SUN_LIST_CAP * 4;
  const lampByte = poolByte + KEYED_SUN_POOL_WORDS * 4;
  const quarterByte = lampByte + LAMP_FRAMES_BLOCK_WORDS * 4;
  const lightsByte = quarterByte + LAMP_QUARTER_DOUBLES * 8;
  return {
    byte,
    block: new Uint32Array(buffer, byte, KEYED_SUN_BLOCK_WORDS),
    sheets: new Uint32Array(buffer, sheetsByte, KEYED_SUN_SHEETS * KEYED_SUN_SHEET_WORDS),
    sheetsByte,
    list: new Uint32Array(buffer, listByte, 2 * KEYED_SUN_LIST_CAP),
    listByte,
    listCap: KEYED_SUN_LIST_CAP,
    pool: new Int32Array(buffer, poolByte, KEYED_SUN_POOL_WORDS),
    poolByte,
    lampBlock: new Uint32Array(buffer, lampByte, LAMP_FRAMES_BLOCK_WORDS),
    lampByte,
    quarter: new Float64Array(buffer, quarterByte, LAMP_QUARTER_DOUBLES),
    quarterByte,
    lights: new Float64Array(buffer, lightsByte, LAMP_FRAMES_LIGHTS * LAMP_LIGHT_DOUBLES),
    lightsByte,
    tables: null,
    frameOf: new Array(KEYED_SUN_SHEETS).fill(null),
    frameAt: new Array(KEYED_SUN_SHEETS).fill(null),
    frameShift: new Int32Array(KEYED_SUN_SHEETS).fill(-2),
  };
}

/**
 * Bind the kernel to the render-queue memory.
 * @param {WebAssembly.Memory} memory
 * @param {{ tableByte: number, tableSlots: number, indexByte: number, indexCap: number, particlesByte: number }} layout
 *   createRenderQueueMemory's layout: room for `tableSlots` column tables, an index scratch of
 *   `indexCap` u32, the scatter's inverse (`inverseByte`, one u32 per queue row; 0 for none) and one
 *   u32 for the particle count; E-372: the sun frames' region (`keyedSunByte`, -1 or none: no region)
 */
/** The doubles the general pack reads (wasm/gpuPack.c pack_general): flags, then the camera, snap and type values. */
const GENERAL_PARAMS = 16;

export async function bindGpuPack(memory, layout) {
  const k = await loadWasmKernel('gpuPack', engineWasmUrl, memory, [
    'pack_sprites', 'pack_casters', 'pack_sprites_scatter', 'pack_casters_scatter',
    'pack_sprites_split', 'pack_sprites_split_scatter', 'pack_sprites_general', 'pack_casters_general',
    'pack_sprites_indexed_scatter', 'pack_sprites_keyed', 'pack_casters_keyed', 'pack_casters_keyed_scan',
    'pack_casters_keyed_scan_xy',
    'pack_sprites_keyed_rows', 'pack_sprites_keyed_gbuf', 'pack_sprites_keyed_rows_gbuf', 'lamp_frames',
    'pack_casters_framed', 'pack_casters_scatter_framed', 'pack_sprites_split_gbuf', 'pack_sprites_split_scatter_gbuf',
    'pack_sprites_indexed_scatter_gbuf', 'diff_indexed_statics', 'pack_sprites_keyed_gbuf_statics',
    'pack_sprites_keyed_rows_gbuf_statics', 'opaque_keyed_rows', 'opaque_keyed_slots', 'pack_piece_casters',
    'keyed_pose_diff', 'keyed_held_merge', 'keyed_pose_take', 'pack_sprites_keyed_all', 'pack_sprites_keyed_gbuf_all',
    'pack_sprites_keyed_gbuf_statics_all', 'pack_sprites_keyed_rows_all', 'pack_sprites_keyed_rows_gbuf_all',
    'pack_sprites_keyed_rows_gbuf_statics_all',
  ]);
  return {
    buffer: memory.buffer,
    sprites: k.pack_sprites,
    casters: k.pack_casters,
    spritesScatter: k.pack_sprites_scatter,
    castersScatter: k.pack_casters_scatter,
    // E-394: the caster rows with their sun frames and entities from the sun frames' region (exports of their own).
    castersFramed: k.pack_casters_framed,
    castersScatterFramed: k.pack_casters_scatter_framed,
    spritesSplit: k.pack_sprites_split,
    spritesSplitScatter: k.pack_sprites_split_scatter,
    // E-162: the pose and the statics' row in draw order, the statics in the queue's row order.
    spritesIndexedScatter: k.pack_sprites_indexed_scatter,
    // E-514: an indexed frame's statics with the rows that changed listed as keyed updates.
    diffIndexedStatics: k.diff_indexed_statics,
    // E-444: the three with the sprites' G-buffer words too (pre-render's; exports of their own: the plain ones keep
    // their code).
    spritesSplitGbuf: k.pack_sprites_split_gbuf,
    spritesSplitScatterGbuf: k.pack_sprites_split_scatter_gbuf,
    spritesIndexedScatterGbuf: k.pack_sprites_indexed_scatter_gbuf,
    // E-513, E-515: a nearest atlas's pixel snap on the two-stream packs' poses.
    // E-177: the pose and the statics' key in draw order, the statics that changed as updates of a table by key.
    spritesKeyed: k.pack_sprites_keyed,
    // E-201: the same with each drawn instance's queue row instead of its pose (the shader fetches the pose by row).
    spritesKeyedRows: k.pack_sprites_keyed_rows,
    // E-387: the two with the instances' G-buffer words too (exports of their own: the plain ones keep their code).
    spritesKeyedGbuf: k.pack_sprites_keyed_gbuf,
    spritesKeyedRowsGbuf: k.pack_sprites_keyed_rows_gbuf,
    // E-455 step 3: the two with each slot's word in its statics updates and none a drawn instance (no bands).
    spritesKeyedGbufStatics: k.pack_sprites_keyed_gbuf_statics,
    spritesKeyedRowsGbufStatics: k.pack_sprites_keyed_rows_gbuf_statics,
    // DX-ONEPATH step 1(c): the six as pre-render runs them, every marked row listed with no held words (exports of their
    // own: Pixi's keep their code).
    spritesKeyedAll: k.pack_sprites_keyed_all,
    spritesKeyedGbufAll: k.pack_sprites_keyed_gbuf_all,
    spritesKeyedGbufStaticsAll: k.pack_sprites_keyed_gbuf_statics_all,
    spritesKeyedRowsAll: k.pack_sprites_keyed_rows_all,
    spritesKeyedRowsGbufAll: k.pack_sprites_keyed_rows_gbuf_all,
    spritesKeyedRowsGbufStaticsAll: k.pack_sprites_keyed_rows_gbuf_statics_all,
    // E-479: the opaque pass's rows of a by-row keyed frame.
    opaqueKeyedRows: k.opaque_keyed_rows,
    // E-569: the same of a keyed frame drawn by its pose stream (WebGPU), a draw slot a row.
    opaqueKeyedSlots: k.opaque_keyed_slots,
    // DX-ONEPATH: a by-row keyed frame's poses against what the GPU holds, the quads that changed listed; and the held
    // words' texture words put back over a range, for a dense rewrite of the statics.
    keyedPoseDiff: k.keyed_pose_diff,
    keyedHeldMerge: k.keyed_held_merge,
    // DX-ONEPATH: the queue's poses taken into the held poses as they are (a frame whose rows shifted).
    keyedPoseTake: k.keyed_pose_take,
    // E-191: keyed caster rows (a pose, a key, the shadow terms) of a list of queue rows.
    castersKeyed: k.pack_casters_keyed,
    // E-192: the same rows for the casters it finds in the queue itself.
    castersKeyedScan: k.pack_casters_keyed_scan,
    // E-331: the same, also writing the casters' x, y and bounds for the shadow stamp.
    castersKeyedScanXy: k.pack_casters_keyed_scan_xy,
    // E-393: the lamps' frames of directional casters in the stamp rows.
    lampFrames: k.lamp_frames,
    // DX-GPUANIM phase 6: the full sun rows' pieces the emit expanded, on their grounds, their characters' other pieces after.
    pieceCasters: k.pack_piece_casters,
    // Close-out group B: packInstancedRows' slow path (a type filter, screen space, pixel snap), its parameters 16
    // bytes into the results region (GENERAL_PARAMS doubles).
    spritesGeneral: k.pack_sprites_general,
    castersGeneral: k.pack_casters_general,
    params: new Float64Array(memory.buffer, layout.particlesByte + 16, GENERAL_PARAMS),
    paramsByte: layout.particlesByte + 16,
    inverseByte: layout.inverseByte | 0,
    u32: new Uint32Array(memory.buffer),
    tableByte: layout.tableByte,
    tableSlots: layout.tableSlots,
    tables: new Map(),
    used: 0,
    indexByte: layout.indexByte,
    indexCap: layout.indexCap,
    particlesByte: layout.particlesByte,
    // E-372: the sun frames' region (null: the keyed caster scan writes no frame).
    keyedSun: keyedSunViews(memory.buffer, layout.keyedSunByte | 0),
    // E-479: the frames' texels in the memory (opaqueKeyedRowsWasm's table), a view kept while its place does.
    opaqueTexels: null,
  };
}

/**
 * The byte offset of the column table for q's columns, written on first use; -1 when a column is
 * not in the memory or the tables are full. Keyed by the columns, not by q: pre-render reuses one
 * q object and points it at queue A or B each frame.
 */
/**
 * The general packs' parameter block (GENERAL_PARAMS doubles, gpuPack.c's): the space and filter flags, the camera
 * terms and the type filters, from a pack context (makePackContext). N-303 CR-18: one copy for the instanced and the pose
 * packs, which pass the camera's place and scale as they read them.
 */
function writeGeneralParams(P, ctx, cameraX, cameraY, screenScale) {
  P[0] = (ctx.useScreen ? 1 : 0) | (ctx.useScreen && ctx.cameraRot ? 2 : 0)
    | (ctx.filterTypes ? 8 : 0) | (ctx.hasInclude ? 16 : 0);
  P[1] = cameraX;
  P[2] = cameraY;
  P[3] = screenScale;
  P[4] = ctx.camC;
  P[5] = ctx.camS;
  P[6] = ctx.focusX;
  P[7] = ctx.focusY;
  P[8] = ctx.halfW;
  P[9] = ctx.halfH;
  P[10] = 0;
  P[11] = 0;
  P[12] = 0;
  P[13] = ctx.includeType | 0;
  P[14] = ctx.exclude0 | 0;
  P[15] = ctx.exclude1 | 0;
}

/**
 * E-479: the opaque pass's rows of a by-row keyed frame of `n` draw slots just packed (`rows` and `slots`, the views
 * packKeyedRowsByRowWasm wrote): the slots whose packed alpha is 255 and whose frame has none of `mask` in `texels`,
 * nearest first, three floats each into `out` (the queue row, the statics key, the slot), and, with `cover`, their cover
 * (opaquePass.js opaquePassPays) in cover[0]. `tables` is room in the memory for the two frame tables, copied there each call: `area`
 * (a float a frame), then `texels` (a byte). -1, nothing written, when a view is outside the memory or a table does not fit.
 * @param {object} b bindGpuPack's
 * @param {object} q the queue
 * @param {Float32Array} rows
 * @param {Float32Array} slots
 * @param {number} n
 * @param {Uint8Array} texels
 * @param {Float32Array} area
 * @param {number} mask
 * @param {Float32Array} tables
 * @param {Float32Array} out
 * @param {Float64Array|null} cover null: not worked out
 * @returns {number} the rows written, or -1
 */
export function opaqueKeyedRowsWasm(b, q, rows, slots, n, texels, area, mask, tables, out, cover) {
  if (rows.buffer !== b.buffer || slots.buffer !== b.buffer || out.buffer !== b.buffer || tables.buffer !== b.buffer) return -1;
  const areas = area.length;
  const frames = texels.length;
  if (rows.length < n || slots.length < n || out.length < n * 3 || (areas + ((frames + 3) >> 2)) > tables.length) return -1;
  const table = tableFor(b, q);
  if (table < 0) return -1;
  const texelsByte = opaqueTables(b, tables, area, texels);
  const m = b.opaqueKeyedRows(table, rows.byteOffset, slots.byteOffset, n, texelsByte, frames, tables.byteOffset, areas,
    mask, out.byteOffset, cover !== null ? b.paramsByte : 0);
  if (cover !== null) cover[0] = b.params[0];
  return m;
}

/**
 * E-569: the opaque pass's rows of a keyed frame of `n` draw slots just packed by its pose stream (packKeyedRowsWasm, as
 * WebGPU draws them): the slots opaqueKeyedRowsWasm takes, nearest first, each slot as a float into `out` (the vertex
 * shader reads its key and pose from the batch's streams), and with `cover` their cover in cover[0]. Draw slot k's queue
 * row is the pack's: at `indexByte` the index list it read (keyed.indexByte), or k with 0. `tables` as there. -1, nothing
 * written, when a view is outside the memory or a table does not fit. DX-GPUANIM phase 6: `rows` (null: none), a by-row
 * frame's row words (packKeyedRowsByRowWasm's, its slots its instances), which name each slot's queue row instead.
 * @param {object} b bindGpuPack's
 * @param {object} q the queue
 * @param {number} indexByte
 * @param {number} n
 * @param {Uint8Array} texels
 * @param {Float32Array} area
 * @param {number} mask
 * @param {Float32Array} tables
 * @param {Float32Array} out
 * @param {Float64Array|null} cover null: not worked out
 * @param {Float32Array|null} [rows]
 * @returns {number} the rows written, or -1
 */
export function opaqueKeyedSlotsWasm(b, q, indexByte, n, texels, area, mask, tables, out, cover, rows = null) {
  if (!b.opaqueKeyedSlots || out.buffer !== b.buffer || tables.buffer !== b.buffer) return -1;
  const areas = area.length;
  const frames = texels.length;
  if (out.length < n || (areas + ((frames + 3) >> 2)) > tables.length) return -1;
  if (indexByte < 0 || (indexByte > 0 && indexByte + n * 4 > b.buffer.byteLength)) return -1;
  if (rows !== null && (rows.buffer !== b.buffer || rows.length < n)) return -1;
  const table = tableFor(b, q);
  if (table < 0) return -1;
  const texelsByte = opaqueTables(b, tables, area, texels);
  const m = b.opaqueKeyedSlots(table, indexByte, n, texelsByte, frames, tables.byteOffset, areas, mask, out.byteOffset,
    cover !== null ? b.paramsByte : 0, rows !== null ? rows.byteOffset : 0);
  if (cover !== null) cover[0] = b.params[0];
  return m;
}

/** The opaque rows' frame tables copied into `tables` (the frames' solid texels, then their texels a byte): the texels' byte. */
function opaqueTables(b, tables, area, texels) {
  tables.set(area);
  const texelsByte = tables.byteOffset + area.length * 4;
  if (b.opaqueTexels === null || b.opaqueTexels.byteOffset !== texelsByte || b.opaqueTexels.length !== texels.length) {
    b.opaqueTexels = new Uint8Array(b.buffer, texelsByte, texels.length);
  }
  b.opaqueTexels.set(texels);
  return texelsByte;
}

function tableFor(b, q) {
  const cols = GPU_PACK_COLUMNS;
  const entry = b.tables.get(q.x);
  if (entry !== undefined) {
    let same = true;
    for (let c = 0; c < cols.length; c++) {
      if (entry.cols[c] !== q[cols[c]]) {
        same = false;
        break;
      }
    }
    if (same) return entry.at;
  }
  let at = -1;
  const ref = new Array(cols.length);
  for (let c = 0; c < cols.length; c++) {
    const v = q[cols[c]];
    if (!v || v.buffer !== b.buffer) {
      // DX-GPUANIM phase 4: an optional column the queue lacks (or keeps elsewhere) is 0 in the table.
      if (OPTIONAL_COLUMNS.has(cols[c])) {
        ref[c] = undefined;
        continue;
      }
      return -1;
    }
    ref[c] = v;
  }
  if (b.used < b.tableSlots) {
    at = b.tableByte + b.used * cols.length * 4;
    b.used++;
    const base = at >> 2;
    for (let c = 0; c < cols.length; c++) b.u32[base + c] = ref[c] ? ref[c].byteOffset : 0;
  }
  b.tables.set(q.x, { at, cols: ref });
  return at;
}

/**
 * The kernel's index list for ctx: its byte offset, 0 for none, or -1 when it does not fit the index
 * scratch. A list kept outside the memory is copied into the scratch.
 */
function indexByteFor(b, ctx, count, capacity) {
  if (!ctx.useIndices) return 0;
  const idx = ctx.indices;
  if (idx.buffer === b.buffer && idx.BYTES_PER_ELEMENT === 4) return idx.byteOffset;
  const n = count < (capacity | 0) ? count : capacity | 0;
  if (n > b.indexCap) return -1;
  const base = b.indexByte >> 2;
  const u32 = b.u32;
  for (let k = 0; k < n; k++) u32[base + k] = idx[k];
  return b.indexByte;
}

/**
 * packInstancedRows(q, ctx, dst, dstU32, floatsPer, capacity, shadowCast) through the kernel.
 * E-394: with `sun` (caster rows; null: none), the columns packKeyedCastersScanWasm takes, each row's entity in its tint
 * float and its sun frame (its texture, and its scale's sign for a mirrored frame) too, as preRenderWorker.js
 * applySunFramesFor writes them with the queue's scales, from the sun frames' region (its tables brought to this turn by
 * syncKeyedSunTables). It sets `sun.framed`, whether the kernel wrote them (not on the general path, a column outside the
 * memory, no region), and `sun.listed`, the rows it left for the JS (pairs in b.keyedSun.list: output row, entity; past
 * its listCap only counted).
 * @returns {number} the rows written, or -1 when this call is not one the kernel packs
 */
export function packInstancedRowsWasm(b, q, ctx, dst, floatsPer, capacity, shadowCast, sun = null) {
  if (sun !== null) {
    sun.framed = false;
    sun.listed = 0;
  }
  if (!b || !q || !dst || !ctx) return -1;
  const general = Boolean(ctx.useScreen || ctx.filterTypes);
  if ((floatsPer | 0) !== (shadowCast ? GPU_CASTER_FLOATS : GPU_SPRITE_FLOATS)) return -1;
  if (dst.buffer !== b.buffer) return -1;
  const typeArr = ctx.typeArr;
  if (typeArr && typeArr.buffer !== b.buffer) return -1;
  const table = tableFor(b, q);
  if (table < 0) return -1;
  const count = ctx.scanCount | 0;
  const indexByte = indexByteFor(b, ctx, count, capacity);
  if (indexByte < 0) return -1;
  const depthDenom = ctx.depthDenom || 1;
  const invDepthDenom = 1 / (depthDenom > 0 ? depthDenom : 1);
  const typeByte = typeArr ? typeArr.byteOffset : 0;
  if (general) {
    // The slow path: packInstancedRows' own values, read as it reads them.
    writeGeneralParams(b.params, ctx, ctx.cameraX || 0, ctx.cameraY || 0, ctx.screenScale || 1);
    const pack = shadowCast ? b.castersGeneral : b.spritesGeneral;
    const n = pack(table, indexByte, count, capacity | 0, invDepthDenom, dst.byteOffset, typeByte, b.particlesByte, b.paramsByte);
    ctx.particleCount = b.u32[b.particlesByte >> 2];
    return n;
  }
  let out = -1;
  // W9b: a long list over most of the queue goes through its inverse, reading the queue in order.
  // The kernel declines (-1) a list with a repeated or out-of-range row, and the gather packs it.
  const rows = q.count | 0;
  // E-394: the caster rows' sun frames in the pack where the region and every column are there.
  const sunAt = sun !== null && shadowCast && b.castersFramed ? keyedSunByte(b, sun, rows) : 0;
  if (indexByte && b.inverseByte && count >= SCATTER_MIN_ROWS && count * 2 >= rows && rows <= b.indexCap) {
    if (sunAt > 0) {
      out = b.castersScatterFramed(table, indexByte, count, capacity | 0, invDepthDenom, dst.byteOffset, typeByte,
        b.particlesByte, b.inverseByte, rows, sunAt);
    } else {
      const scatter = shadowCast ? b.castersScatter : b.spritesScatter;
      out = scatter(table, indexByte, count, capacity | 0, invDepthDenom, dst.byteOffset, typeByte, b.particlesByte, b.inverseByte, rows);
    }
  }
  if (out < 0) {
    if (sunAt > 0) {
      out = b.castersFramed(table, indexByte, count, capacity | 0, invDepthDenom, dst.byteOffset, typeByte, b.particlesByte,
        sunAt);
    } else {
      const pack = shadowCast ? b.casters : b.sprites;
      out = pack(table, indexByte, count, capacity | 0, invDepthDenom, dst.byteOffset, typeByte, b.particlesByte);
    }
  }
  if (sunAt > 0) {
    sun.framed = true;
    sun.listed = b.keyedSun.block[KEYED_SUN.LISTED];
  }
  ctx.particleCount = b.u32[b.particlesByte >> 2];
  return out;
}

/**
 * DX-GPUANIM phase 6: pack_piece_casters over the `count` full caster rows packInstancedRowsWasm wrote at `dst` for
 * `ctx` (the same list): the pieces the emit expanded (preRenderEmit.c piece_casters) stand on their roots' grounds, and
 * their characters' other pieces are packed after those rows, up to `capacity` rows in all.
 * @returns {number} the rows packed after `count`, or -1 when this call is not one the kernel takes
 */
export function packPieceCastersWasm(b, q, ctx, dst, count, capacity) {
  if (!b || !b.pieceCasters || !q || !dst || !ctx || ctx.useScreen || ctx.filterTypes) return -1;
  const typeArr = ctx.typeArr;
  if (!typeArr || typeArr.buffer !== b.buffer || dst.buffer !== b.buffer) return -1;
  const table = tableFor(b, q);
  if (table < 0) return -1;
  const n = count | 0;
  const indexByte = indexByteFor(b, ctx, n, capacity);
  if (indexByte < 0) return -1;
  return b.pieceCasters(table, indexByte, n, capacity | 0, dst.byteOffset, typeArr.byteOffset, q.count | 0) >>> 0;
}

/**
 * E-82b: packSplitRows (gpuQueueLayout.js) through the kernel. Each plain sprite's pose goes into `pose`
 * (POSE_PLAIN_FLOATS a row) and, unless `stat` is null, its statics into `stat` (POSE_STATIC_FLOATS a row).
 * E-444: with `gbuf` (splitGbufByte's columns; null: none), each drawn row's G-buffer words go to `gbuf.out` too, the
 * words gbufWord.js writeGbufWords writes from the collector's columns, and `gbuf.written` says whether they did.
 * @returns {number} the rows written, or -1 when this call is not one the kernel packs
 */
export function packSplitRowsWasm(b, q, ctx, pose, stat, capacity, gbuf = null) {
  if (gbuf !== null) gbuf.written = false;
  if (!b || !q || !pose || !ctx) return -1;
  if (ctx.useScreen || ctx.filterTypes) return -1;
  if (pose.buffer !== b.buffer || (stat !== null && stat.buffer !== b.buffer)) return -1;
  const typeArr = ctx.typeArr;
  if (typeArr && typeArr.buffer !== b.buffer) return -1;
  const table = tableFor(b, q);
  if (table < 0) return -1;
  const count = ctx.scanCount | 0;
  const indexByte = indexByteFor(b, ctx, count, capacity);
  if (indexByte < 0) return -1;
  const depthDenom = ctx.depthDenom || 1;
  const invDepthDenom = 1 / (depthDenom > 0 ? depthDenom : 1);
  const typeByte = typeArr ? typeArr.byteOffset : 0;
  let out = -1;
  // As above: a long list over most of the queue goes through its inverse (with the statics: a listed
  // frame's statics are never current).
  const rows = q.count | 0;
  // E-444: the rows' G-buffer words too where the caller hands their columns (the kernel packs min(count, capacity)).
  const gbufByte = splitGbufByte(b, gbuf, count < (capacity | 0) ? count : capacity | 0, rows);
  if (stat !== null && indexByte && b.inverseByte && count >= SCATTER_MIN_ROWS && count * 2 >= rows && rows <= b.indexCap) {
    out = gbufByte > 0
      ? b.spritesSplitScatterGbuf(table, indexByte, count, capacity | 0, invDepthDenom, pose.byteOffset, stat.byteOffset,
        typeByte, b.particlesByte, b.inverseByte, rows, gbufByte)
      : b.spritesSplitScatter(table, indexByte, count, capacity | 0, invDepthDenom, pose.byteOffset, stat.byteOffset,
        typeByte, b.particlesByte, b.inverseByte, rows);
  }
  if (out < 0) {
    out = gbufByte > 0
      ? b.spritesSplitGbuf(table, indexByte, count, capacity | 0, invDepthDenom, pose.byteOffset,
        stat !== null ? stat.byteOffset : 0, typeByte, b.particlesByte, gbufByte)
      : b.spritesSplit(table, indexByte, count, capacity | 0, invDepthDenom, pose.byteOffset,
        stat !== null ? stat.byteOffset : 0, typeByte, b.particlesByte);
  }
  if (gbufByte > 0) gbuf.written = true;
  ctx.particleCount = b.u32[b.particlesByte >> 2];
  return out;
}

/**
 * E-162: a painter-sorted frame's indexed streams through the kernel: each drawn row's pose (GPU_POSE_FLOATS) and its
 * slot (GPU_INDEXED_SLOT_FLOATS: its row, as a float; E-186: no depth, which nothing read) at its draw slot, and, unless `stat` is null, every queue row's statics at its row (GPU_INDEXED_STATIC_FLOATS a row, the
 * depth term 0). Only for an index list over most of the queue, as packSplitRowsWasm's scatter takes it, and a queue
 * whose rows `stat` holds. E-444: with `gbuf` (null: none), each drawn row's G-buffer words too, as packSplitRowsWasm's.
 * @returns {number} the rows written, or -1 when this call is not one the kernel packs (the caller packs it split)
 */
export function packIndexedRowsWasm(b, q, ctx, pose, slots, stat, capacity, gbuf = null) {
  if (gbuf !== null) gbuf.written = false;
  if (!b || !q || !pose || !slots || !ctx || !b.spritesIndexedScatter) return -1;
  if (ctx.useScreen || ctx.filterTypes) return -1;
  if (pose.buffer !== b.buffer || slots.buffer !== b.buffer || (stat !== null && stat.buffer !== b.buffer)) return -1;
  const typeArr = ctx.typeArr;
  if (typeArr && typeArr.buffer !== b.buffer) return -1;
  const table = tableFor(b, q);
  if (table < 0) return -1;
  const count = ctx.scanCount | 0;
  const indexByte = indexByteFor(b, ctx, count, capacity);
  const n = q.count | 0;
  if (indexByte <= 0 || !b.inverseByte || count < SCATTER_MIN_ROWS || count * 2 < n || n > b.indexCap) return -1;
  if (stat !== null && stat.length < n * GPU_INDEXED_STATIC_FLOATS) return -1;
  const depthDenom = ctx.depthDenom || 1;
  const invDepthDenom = 1 / (depthDenom > 0 ? depthDenom : 1);
  const gbufByte = splitGbufByte(b, gbuf, count < (capacity | 0) ? count : capacity | 0, n);
  const out = gbufByte > 0
    ? b.spritesIndexedScatterGbuf(table, indexByte, count, capacity | 0, invDepthDenom, pose.byteOffset,
      slots.byteOffset, stat !== null ? stat.byteOffset : 0, typeArr ? typeArr.byteOffset : 0, b.particlesByte,
      b.inverseByte, n, gbufByte)
    : b.spritesIndexedScatter(table, indexByte, count, capacity | 0, invDepthDenom, pose.byteOffset,
      slots.byteOffset, stat !== null ? stat.byteOffset : 0, typeArr ? typeArr.byteOffset : 0, b.particlesByte,
      b.inverseByte, n);
  if (out < 0) return -1;
  if (gbufByte > 0) gbuf.written = true;
  ctx.particleCount = b.u32[b.particlesByte >> 2];
  return out;
}

/**
 * E-514: every queue row's statics written at `stat` as packIndexedRowsWasm writes them, and the rows that differ from what
 * the renderer's copy may hold listed in `out` (out.updates: GPU_KEYED_ROW_WORDS u32 a row, out.texUpdates:
 * GPU_KEYED_TEX_WORDS a row for a row whose texture alone changed; room for out.max of each). The copy holds one of two
 * bases: `stat` before the call (its first selfRows rows; -1: not a base) or `other` (its first otherRows rows; null: not
 * a base). Call it after the frame's pack (it writes its results where the pack wrote its particle count).
 * @returns {boolean} whether it wrote the statics; out.count is then the updates, or -1 when either list ran past
 *   out.max (the renderer takes every row), and out.texCount the texture updates
 */
export function diffIndexedStaticsWasm(b, q, stat, selfRows, other, otherRows, out) {
  out.count = -1;
  out.texCount = 0;
  if (!b || !q || !stat || !b.diffIndexedStatics) return false;
  if (stat.buffer !== b.buffer || out.updates.buffer !== b.buffer || out.texUpdates.buffer !== b.buffer) return false;
  if (other !== null && other.buffer !== b.buffer) return false;
  const n = q.count | 0;
  const max = out.max | 0;
  if (stat.length < n * GPU_INDEXED_STATIC_FLOATS) return false;
  if (out.updates.length < max * GPU_KEYED_ROW_WORDS || out.texUpdates.length < max * GPU_KEYED_TEX_WORDS) return false;
  const otherN = other !== null ? (otherRows < n ? otherRows | 0 : n) : 0;
  if (other !== null && other.length < otherN * GPU_INDEXED_STATIC_FLOATS) return false;
  const table = tableFor(b, q);
  if (table < 0) return false;
  const selfBase = selfRows >= 0 ? 1 : 0;
  b.diffIndexedStatics(table, n, stat.byteOffset, selfBase, selfBase ? selfRows | 0 : 0, other !== null ? other.byteOffset : 0,
    otherN, out.updates.byteOffset, out.texUpdates.byteOffset, max, b.particlesByte);
  const r = b.particlesByte >> 2;
  out.count = b.u32[r + 2] !== 0 ? -1 : b.u32[r];
  out.texCount = b.u32[r + 2] !== 0 ? 0 : b.u32[r + 1];
  return true;
}

/** E-177: the words of an update (gpuPack.c KEYED_ROW_WORDS): the statics, then the key. */
export const GPU_KEYED_ROW_WORDS = 16;
/** E-177: the word of an update that holds its key. */
export const GPU_KEYED_KEY_WORD = 12;
/** E-177: the bit of a sprite row's key that says its statics changed since the emit before (preRenderEmit.c KEY_CHANGED). */
export const GPU_KEYED_CHANGED = 0x80000000;
/** E-189: with GPU_KEYED_CHANGED, the bit that says the texture alone changed (preRenderEmit.c KEY_TEX_ONLY). */
export const GPU_KEYED_TEX_ONLY = 0x40000000;
/**
 * E-189: a texture update's u32 words (gpuPack.c KEYED_TEX_WORDS): the statics row, then its words 4 and 6 (DX-GPUANIM
 * phase 4: an animation record's start and word, else the depth term 0 and the texture's float bits).
 */
export const GPU_KEYED_TEX_WORDS = 3;
/** DX-GPUANIM phase 4: the held words kept apart for each key (`keyed.heldTexByte`): words 6 and 4 of its statics. */
export const GPU_KEYED_HELD_TEX_WORDS = 2;
/** E-492: a key's held words (gpuPack.c KEYED_HELD_WORDS): the statics row the renderer's statics hold for it. */
export const GPU_KEYED_HELD_WORDS = 12;
/**
 * DX-ONEPATH: the u32 words of the keyed frames' results beyond the pack's own (`keyed.extraByte`) before the stale rows:
 * the keyed pack's (its instance stream changed, the least and the greatest key it sent, the sends past its records),
 * the records it may list (in), three spare, then the pose diff's four (gpuPack.c keyed_pose_diff: the quads that
 * changed, the least and the greatest of them, the records written) and four spare. From GPU_KEYED_EXTRA_STALE_WORD on,
 * a bit a texture row of the statics (1024 keys) whose held words' texture words are stale (keyedExtraWords).
 */
export const GPU_KEYED_EXTRA_WORDS = 16;
/** DX-ONEPATH: where the pose diff's results start among those words. */
export const GPU_KEYED_EXTRA_POSES_WORD = 8;
/** DX-ONEPATH: the word of those the keyed pack reads its records' limit from (gpuPack.c pack_keyed's extra[4]). */
const KEYED_EXTRA_LIMIT_WORD = 4;
/** DX-ONEPATH: the first word of the stale rows' bits (gpuPack.c EXTRA_STALE). */
export const GPU_KEYED_EXTRA_STALE_WORD = 16;
/** The keys of a texture row of the statics (spriteIndexed.js STATICS_TEX_ROW; gpuQueueLayout GPU_INDEXED_TEX_ROW). */
const STATICS_ROW_KEYS = 1024;

/**
 * DX-ONEPATH: the keyed results' words for `keyRows` keys of statics: GPU_KEYED_EXTRA_WORDS, then a bit a texture row.
 * @param {number} keyRows
 * @returns {number}
 */
export function keyedExtraWords(keyRows) {
  return GPU_KEYED_EXTRA_STALE_WORD + Math.ceil(Math.ceil(Math.max(0, keyRows | 0) / STATICS_ROW_KEYS) / 32);
}
/**
 * DX-ONEPATH: a pose record's u32 words (gpuPack.c POSE_RECORD_WORDS): a quad of queue rows (word 0, then three zeros),
 * then the x, y, rotC and rotS words of its four rows, one texel of each of the pose blocks.
 */
export const GPU_KEYED_POSE_RECORD_WORDS = 20;

/**
 * E-492: the keyed pack's held words (`keyed.heldByte`, `keyed.heldKeys` keys) set to what a statics texture or buffer
 * just made from zeros holds: zeros. With `unknown`, words no update ever carries instead (an update's depth term, word
 * 4, is always 0), so the next pack sends every row it would without them. E-361: and the held texture words
 * (`keyed.heldTexByte`, a u32 a key, where the pack keeps them apart) likewise (0xffffffff: a float bit pattern no
 * texture id makes).
 * @param {ArrayBufferLike} buffer the memory the held words are in
 * @param {{ heldByte: number, heldKeys: number, heldTexByte?: number }} keyed
 * @param {boolean} [unknown]
 */
export function resetKeyedHeld(buffer, keyed, unknown = false) {
  if (!(keyed.heldByte > 0) || !(keyed.heldKeys > 0)) return;
  new Uint32Array(buffer, keyed.heldByte, keyed.heldKeys * GPU_KEYED_HELD_WORDS).fill(unknown ? 0xffffffff : 0);
  if (keyed.heldTexByte > 0) {
    new Uint32Array(buffer, keyed.heldTexByte, keyed.heldKeys * GPU_KEYED_HELD_TEX_WORDS).fill(unknown ? 0xffffffff : 0);
  }
}

/**
 * E-193: the bytes of the keyed pack's marks (`keyed.marksByte`, scratch the kernel zeroes each call), a bit a queue row
 * for `rows` rows, rounded up to whole u32.
 * @param {number} rows
 * @returns {number}
 */
export function keyedMarksBytes(rows) {
  return ((Math.max(0, rows | 0) + 31) >>> 5) * 4;
}

/**
 * E-387: the block's first six words (gpuPack.c GB_DST to GB_ENTITIES) that have a pack of `n` rows write their
 * G-buffer words into `out` (GPU_GBUF_FLOATS a draw slot), as gbufWord.js writeGbufWords writes them: from `flags`
 * (SpriteRenderer.gbufFlags; its length is the entity count), `self` (ShadowCaster.selfShadow; null or empty: none)
 * and `z` (SpriteRenderer.zIndex where the painter orders by it; null or empty: no bands). False, nothing written, when
 * the destination or the flags are missing, an array is outside the memory, the destination has no room for n slots,
 * or the zIndex column is shorter than the flags. The block goes where the general pack's parameters go, which these
 * packs do not read.
 */
function writeGbufBlock(b, out, flags, self, z, n) {
  if (!out || !flags || flags.length === 0 || out.length < GPU_GBUF_FLOATS * n) return false;
  if (out.buffer !== b.buffer || flags.buffer !== b.buffer) return false;
  const selfN = self ? self.length : 0;
  // The block's 0 says "none" for these two, so a column at byte 0 (never, in a layout) declines.
  if (selfN > 0 && (self.buffer !== b.buffer || self.byteOffset === 0)) return false;
  const zN = z ? z.length : 0;
  if (zN > 0 && (z.buffer !== b.buffer || z.byteOffset === 0 || zN < flags.length)) return false;
  const at = b.paramsByte >> 2;
  const u32 = b.u32;
  u32[at] = out.byteOffset;
  u32[at + 1] = flags.byteOffset;
  u32[at + 2] = selfN > 0 ? self.byteOffset : 0;
  u32[at + 3] = selfN;
  u32[at + 4] = zN > 0 ? z.byteOffset : 0;
  u32[at + 5] = flags.length;
  return true;
}

/**
 * E-387: the byte of the block (gpuPack.c GB_*) that has a keyed pack of `n` rows write their G-buffer words from the
 * key column, from `keyed.gbufOut`, `keyed.gbufFlags`, `keyed.gbufSelf` and `keyed.gbufZ` (writeGbufBlock's columns);
 * 0, no words, where writeGbufBlock declines them.
 */
function keyedGbufByte(b, keyed, n) {
  return writeGbufBlock(b, keyed.gbufOut, keyed.gbufFlags, keyed.gbufSelf, keyed.gbufZ, n) ? b.paramsByte : 0;
}

/**
 * E-444: the byte of the block (gpuPack.c GB_*, eight u32) that has pre-render's split or indexed pack of `n` rows write
 * their G-buffer words from the collector's columns, as pre-render's writeGbufWords call does: `gbuf.types` (u8, 0: a
 * sprite entity) and `gbuf.entities` (i32), the collector's row types and entities by queue row (`rows` at least, the
 * queue's), then `gbuf.out`, `gbuf.flags`, `gbuf.self` and `gbuf.z` (writeGbufBlock's columns). 0, no words, for a null
 * `gbuf`, a kernel without the words' forms, a collector column missing, outside the memory, of another element size or
 * shorter than the queue, or where writeGbufBlock declines.
 */
function splitGbufByte(b, gbuf, n, rows) {
  if (gbuf === null || !b.spritesSplitGbuf) return 0;
  const types = gbuf.types;
  const entities = gbuf.entities;
  if (!lampColumn(types, b.buffer, rows, 1) || !lampColumn(entities, b.buffer, rows, 4)) return 0;
  if (!writeGbufBlock(b, gbuf.out, gbuf.flags, gbuf.self, gbuf.z, n)) return 0;
  const at = b.paramsByte >> 2;
  b.u32[at + 6] = types.byteOffset;
  b.u32[at + 7] = entities.byteOffset;
  // N-273: the decorations' owners (gpuPack.c GB_DECO_OWNER), none when the column is not in the memory.
  const owner = gbuf.owner;
  const owned = owner && owner.length > 0 && owner.buffer === b.buffer && owner.BYTES_PER_ELEMENT === 4;
  b.u32[at + 8] = owned ? owner.byteOffset : 0;
  b.u32[at + 9] = owned ? owner.length : 0;
  // N-275: the owners' feet (Transform.y, GB_OWNER_Y), none without the owners or outside the memory.
  const ownerY = gbuf.ownerY;
  b.u32[at + 10] = owned && ownerY && ownerY.buffer === b.buffer && ownerY.length > 0 ? ownerY.byteOffset : 0;
  return b.paramsByte;
}

/**
 * E-177: a split frame whose statics stay with their key, through the kernel. Each drawn row's pose (GPU_POSE_FLOATS)
 * and slot (GPU_INDEXED_SLOT_FLOATS: its key's row of the statics texture, as a float; E-186: no depth) at its draw
 * slot. A sprite row's key is its entity, with GPU_KEYED_CHANGED set when the emit found
 * its statics changed since the emit before; a row without one, or with one at or past `keyed.keyBase`, takes keyBase
 * plus its slot. The changed rows and the rows without a key list their statics as updates at `keyed.updatesByte` (room
 * for capacity updates of GPU_KEYED_ROW_WORDS: the statics, then the key at GPU_KEYED_KEY_WORD); the update count goes
 * to `keyed.updates`. The queue's `key` column must be in the memory too. E-189: with `keyed.texUpdatesByte` (0 for none), a row whose key also
 * carries GPU_KEYED_TEX_ONLY goes there as a texture update (GPU_KEYED_TEX_WORDS) instead, counted in `keyed.texUpdates`.
 * E-387: with `keyed.gbufOut` and `keyed.gbufFlags` (keyedGbufByte's columns), each slot's G-buffer words go there too,
 * the words gbufWord.js writeGbufWords writes from the key column, and `keyed.gbufWritten` says whether they did. E-455:
 * `keyed.gbufChanged` says whether any slot's words differ from what its place held (always true without the words).
 * A keyed pack counts no particles (ctx.particleCount 0): no caller of one reads it (N-414: the shadow terms that read the
 * type column went with E-191's sun pass over the entity batch).
 * E-492: `keyed.heldByte` (in the memory; 0: none, and the call is declined) holds the words the renderer's statics hold,
 * GPU_KEYED_HELD_WORDS u32 a key for `keyed.heldKeys` keys (at least keyBase plus the rows the frame packs): a row whose
 * words are all there sends nothing, one whose texture word alone differs a texture update (with room for them), and
 * the pack writes there what it sends. The caller zeroes it with the statics (both start at zeros: resetKeyedHeld).
 * E-361: `keyed.heldTexByte` (in the memory; 0: none) holds the texture word of each of those keys apart (a u32 a key):
 * every texture word the pack compares or sends is there, and the held words' own texture word goes stale. A
 * texture-only mark then reads one word of a dense array instead of a held row (48 bytes a key apart).
 * DX-GPUANIM phase 4: `keyed.recordKeys` (0: none), the keys below it (the entities') whose rows may carry an animation
 * record (the queue's animStart and animWord), which goes up as the row's words 4 and 6; any other row's slot may hold a
 * stale one, which the pack leaves.
 * E-193: `keyed.marksByte` (in the memory; 0: none, and the call is declined) has room for a bit a queue row of
 * `keyed.markRows` rows (keyedMarksBytes): scratch, in which the pack marks the rows whose statics it reads, to read them
 * in the queue's order. So the updates list the rows without a key first (in draw order), then the marked rows by queue
 * row, a row listed twice once.
 * @returns {number} the rows written, or -1 when this call is not one the kernel packs
 */
export function packKeyedRowsWasm(b, q, ctx, pose, slots, keyed, capacity) {
  if (!b || !b.spritesKeyed) return -1;
  return keyedPack(b, q, ctx, pose, slots, keyed, capacity, b.spritesKeyed, b.spritesKeyedGbuf, b.spritesKeyedGbufStatics, false);
}

/**
 * E-201: packKeyedRowsWasm with each drawn instance's queue row at `rows` instead of its pose: the keyed program fetches
 * the pose from the queue's own pose columns by that row. The rest as packKeyedRowsWasm (E-387: the G-buffer words too).
 * DX-GPUANIM phase 6: each instance's word is a u32 (`rows`' bits), row | layer << 24. With `keyed.pieces` (the queue's
 * pieces column written this frame: pre-render's emit expanded no piece root), a row whose pieces byte is L > 0 is L
 * instances, layers 0 to L - 1, each with the row's key; `capacity` bounds the instances, and `keyed.piecesDropped` says
 * whether a root's did not fit (that root is not drawn).
 * @returns {number} the instances written, or -1 when this call is not one the kernel packs
 */
export function packKeyedRowsByRowWasm(b, q, ctx, rows, slots, keyed, capacity) {
  if (!b || !b.spritesKeyedRows) return -1;
  return keyedPack(b, q, ctx, rows, slots, keyed, capacity, b.spritesKeyedRows, b.spritesKeyedRowsGbuf, b.spritesKeyedRowsGbufStatics,
    true);
}

/**
 * DX-ONEPATH step 1(c): packKeyedRowsWasm as pre-render runs it (preRender.packGpuSprites 'preRender'): no held words, no
 * results' words (`keyed.heldByte`, `heldTexByte`, `extraByte` and `recordLimit` unread), every row marked (the
 * emit marks the changes since the frame Pixi last drew keyed) and every row without a key listed, its updates and texture
 * updates with room for `capacity` of each. `keyed.streamChanged` and `keyed.gbufChanged` say nothing here (true): the
 * destination is a queue buffer, which held another frame's. The rest as packKeyedRowsWasm.
 * @returns {number} the rows written, or -1 when this call is not one the kernel packs
 */
export function packKeyedAllWasm(b, q, ctx, pose, slots, keyed, capacity) {
  if (!b || !b.spritesKeyedAll) return -1;
  return keyedPack(b, q, ctx, pose, slots, keyed, capacity, b.spritesKeyedAll, b.spritesKeyedGbufAll, b.spritesKeyedGbufStaticsAll,
    false, true);
}

/** DX-ONEPATH step 1(c): packKeyedRowsByRowWasm as pre-render runs it (packKeyedAllWasm's terms). */
export function packKeyedAllByRowWasm(b, q, ctx, rows, slots, keyed, capacity) {
  if (!b || !b.spritesKeyedRowsAll) return -1;
  return keyedPack(b, q, ctx, rows, slots, keyed, capacity, b.spritesKeyedRowsAll, b.spritesKeyedRowsGbufAll,
    b.spritesKeyedRowsGbufStaticsAll, true, true);
}

/**
 * The keyed packs' one body (N-303 CR-18): `at` is each drawn instance's pose (packKeyedRowsWasm) or its queue row
 * (packKeyedRowsByRowWasm), `pack` and `packGbuf` the kernel pair for it, without and with the G-buffer words, and
 * `packGbufStatics` the form with each slot's word in its statics updates alone (E-455 step 3); `byRow` whether they are
 * the by-row forms (they take `pieces` before the results' byte). `all` (DX-ONEPATH step 1(c)): the _all forms, which
 * take no held words and no results' words.
 */
function keyedPack(b, q, ctx, at, slots, keyed, capacity, pack, packGbuf, packGbufStatics, byRow, all = false) {
  if (!q || !at || !slots || !ctx || !keyed) return -1;
  if (ctx.useScreen || ctx.filterTypes) return -1;
  const key = q.key;
  if (!key || key.buffer !== b.buffer || at.buffer !== b.buffer || slots.buffer !== b.buffer) return -1;
  const table = tableFor(b, q);
  if (table < 0) return -1;
  const count = ctx.scanCount | 0;
  // E-492: room in the held words for every key the frame can write (keyBase plus a slot a packed row).
  const packed = count < (capacity | 0) ? count : capacity | 0;
  const heldByte = !all && keyed.heldByte > 0 ? keyed.heldByte : 0;
  if (!all && (heldByte === 0 || heldByte + (keyed.heldKeys >>> 0) * GPU_KEYED_HELD_WORDS * 4 > b.buffer.byteLength
    || (keyed.heldKeys >>> 0) < (keyed.keyBase >>> 0) + packed)) return -1;
  // E-193: the marks (a bit a queue row), for the queue's rows where it says how many (q.count) and they fit, else for
  // as many as the region holds; a marked row past them goes in the draw-order loop.
  const marksByte = keyed.marksByte > 0 ? keyed.marksByte : 0;
  const markCap = keyed.markRows >>> 0;
  if (marksByte === 0 || markCap === 0 || marksByte + keyedMarksBytes(markCap) > b.buffer.byteLength) return -1;
  // E-361: the held texture words (a u32 a key, as many keys as the held words) where the caller keeps them apart (0:
  // the held words keep them), the texture word every compare reads.
  const heldTexByte = !all && keyed.heldTexByte > 0 ? keyed.heldTexByte : 0;
  if (heldTexByte > 0 && heldTexByte + (keyed.heldKeys >>> 0) * 4 * GPU_KEYED_HELD_TEX_WORDS > b.buffer.byteLength) return -1;
  // DX-GPUANIM phase 4: the keys whose rows may carry an animation record (the entities'; 0: none).
  const recordKeys = keyed.recordKeys >>> 0;
  const queueRows = q.count;
  const markRows = typeof queueRows === 'number' && queueRows >= 0 && queueRows < markCap ? queueRows | 0 : markCap;
  const indexByte = indexByteFor(b, ctx, count, capacity);
  if (indexByte < 0) return -1;
  // E-569: the index list the pack read its rows by (0: none), which the opaque rows read them by after it.
  keyed.indexByte = indexByte;
  const depthDenom = ctx.depthDenom || 1;
  const invDepthDenom = 1 / (depthDenom > 0 ? depthDenom : 1);
  // E-387: the slots' G-buffer words too where the caller hands their columns (the kernel packs min(count, capacity)).
  const gbufByte = keyedGbufByte(b, keyed, packed);
  const texByte = keyed.texUpdatesByte > 0 ? keyed.texUpdatesByte : 0;
  // E-455 step 3: with keyed.gbufStatics and no bands, the words ride in the slots' statics (every gbuf form writes them
  // there), none a drawn instance: keyed.gbufInStatics says so.
  const inStatics = gbufByte > 0 && keyed.gbufStatics === true && !(keyed.gbufZ && keyed.gbufZ.length > 0) && !!packGbufStatics;
  // DX-GPUANIM phase 6: the by-row kernels expand piece roots when told (the pose ones take no such argument).
  const pieces = keyed.pieces === true ? 1 : 0;
  // DX-ONEPATH: where the pack says whether the instance stream changed and which keys it sent (0: it says nothing, and
  // the stream counts as changed, the keys as spanning every key).
  const extraByte = !all && keyed.extraByte > 0 && keyed.extraByte + keyedExtraWords(keyed.heldKeys) * 4 <= b.buffer.byteLength
    ? keyed.extraByte : 0;
  // The records the pack may list (keyed.recordLimit; past them the frame's statics must go up densely).
  if (extraByte > 0) b.u32[(extraByte >> 2) + KEYED_EXTRA_LIMIT_WORD] = keyed.recordLimit >>> 0;
  // The pose forms take no `pieces`: the results' byte goes where it would.
  const tail0 = byRow ? pieces : extraByte;
  const tail1 = byRow ? extraByte : 0;
  let out = all
    ? keyedPackAll(b, q, ctx, at, slots, keyed, capacity, pack, packGbuf, packGbufStatics, byRow, table, key, indexByte, count,
      invDepthDenom, gbufByte, inStatics, texByte, marksByte, markRows, recordKeys, pieces)
    : gbufByte > 0
    ? (inStatics ? packGbufStatics : packGbuf)(table, key.byteOffset, indexByte, count, capacity | 0, invDepthDenom, at.byteOffset,
      slots.byteOffset, keyed.keyBase >>> 0, keyed.updatesByte, b.particlesByte, texByte, heldByte, marksByte, markRows,
      gbufByte, heldTexByte, recordKeys, tail0, tail1)
    : pack(table, key.byteOffset, indexByte, count, capacity | 0, invDepthDenom, at.byteOffset,
      slots.byteOffset, keyed.keyBase >>> 0, keyed.updatesByte, b.particlesByte, texByte, heldByte, marksByte, markRows,
      heldTexByte, recordKeys, tail0, tail1);
  // Bit 31 (a negative i32 here): a piece root's instances did not fit.
  keyed.piecesDropped = out < 0;
  if (out < 0) out &= 0x7fffffff;
  keyed.gbufWritten = gbufByte > 0 && !inStatics;
  keyed.gbufInStatics = inStatics;
  const r = b.particlesByte >> 2;
  ctx.particleCount = b.u32[r];
  keyed.updates = b.u32[r + 1];
  keyed.texUpdates = keyed.texUpdatesByte > 0 ? b.u32[r + 2] : 0;
  keyed.gbufChanged = gbufByte > 0 && !inStatics ? b.u32[r + 3] !== 0 : !inStatics;
  // DX-ONEPATH: whether the instance stream changed, and the keys the frame sent (keyMin > keyMax: none).
  if (all) {
    keyed.gbufChanged = true;
    keyed.streamChanged = true;
    keyed.keyMin = 0;
    keyed.keyMax = 0;
    keyed.over = 0;
  } else if (extraByte > 0) {
    const e = extraByte >> 2;
    keyed.streamChanged = b.u32[e] !== 0;
    keyed.keyMin = b.u32[e + 1];
    keyed.keyMax = b.u32[e + 2];
    keyed.over = b.u32[e + 3];
  } else {
    keyed.streamChanged = true;
    keyed.keyMin = 0;
    keyed.keyMax = (keyed.heldKeys >>> 0) > 0 ? (keyed.heldKeys >>> 0) - 1 : 0;
    keyed.over = 0;
  }
  return out;
}

/** DX-ONEPATH step 1(c): keyedPack's call of an _all form (their arguments: no held words, no results' words). */
function keyedPackAll(b, q, ctx, at, slots, keyed, capacity, pack, packGbuf, packGbufStatics, byRow, table, key, indexByte, count,
  invDepthDenom, gbufByte, inStatics, texByte, marksByte, markRows, recordKeys, pieces) {
  const cap = capacity | 0;
  const keyBase = keyed.keyBase >>> 0;
  if (gbufByte > 0) {
    const f = inStatics ? packGbufStatics : packGbuf;
    return byRow
      ? f(table, key.byteOffset, indexByte, count, cap, invDepthDenom, at.byteOffset, slots.byteOffset, keyBase, keyed.updatesByte,
        b.particlesByte, texByte, marksByte, markRows, gbufByte, recordKeys, pieces)
      : f(table, key.byteOffset, indexByte, count, cap, invDepthDenom, at.byteOffset, slots.byteOffset, keyBase, keyed.updatesByte,
        b.particlesByte, texByte, marksByte, markRows, gbufByte, recordKeys);
  }
  return byRow
    ? pack(table, key.byteOffset, indexByte, count, cap, invDepthDenom, at.byteOffset, slots.byteOffset, keyBase, keyed.updatesByte,
      b.particlesByte, texByte, marksByte, markRows, recordKeys, pieces)
    : pack(table, key.byteOffset, indexByte, count, cap, invDepthDenom, at.byteOffset, slots.byteOffset, keyBase, keyed.updatesByte,
      b.particlesByte, texByte, marksByte, markRows, recordKeys);
}

/**
 * DX-ONEPATH: a by-row keyed frame's poses (gpuPack.c keyed_pose_diff): the queue's pose columns for its rows [0, count)
 * against `poses.heldByte` (four blocks of `poses.block` floats: what the renderer's pose texture or buffer holds), the
 * quads that differ taken into it and listed at `poses.recordsByte` (GPU_KEYED_POSE_RECORD_WORDS u32 each) while fewer
 * than `limit` went there. Sets `poses.changed` (the quads that changed), `poses.quadMin` and `poses.quadMax` (the least
 * and the greatest of them) and `poses.written` (the records written). False, nothing compared, when the queue's pose
 * columns or the regions are not in the memory.
 * @param {object} b
 * @param {object} q
 * @param {number} count
 * @param {{ heldByte: number, block: number, recordsByte: number, recordCap: number, outByte: number }} poses
 * @param {number} limit
 * @returns {boolean}
 */
export function keyedPoseDiffWasm(b, q, count, poses, limit) {
  if (!b || !b.keyedPoseDiff || !q) return false;
  const block = poses.block >>> 0;
  if (block === 0 || (block & 3) !== 0 || !(poses.heldByte > 0) || !(poses.recordsByte > 0) || !(poses.outByte > 0)) return false;
  const bytes = b.buffer.byteLength;
  if (poses.heldByte + block * 16 > bytes || poses.recordsByte + (poses.recordCap >>> 0) * GPU_KEYED_POSE_RECORD_WORDS * 4 > bytes
    || poses.outByte + 16 > bytes) return false;
  const table = tableFor(b, q);
  if (table < 0) return false;
  const lim = Math.min(limit >>> 0, poses.recordCap >>> 0);
  b.keyedPoseDiff(table, count >>> 0, poses.heldByte, block, poses.recordsByte, lim, poses.outByte);
  const o = poses.outByte >> 2;
  poses.changed = b.u32[o];
  poses.quadMin = b.u32[o + 1];
  poses.quadMax = b.u32[o + 2];
  poses.written = b.u32[o + 3];
  return true;
}

/**
 * DX-ONEPATH: keys [k0, k1)'s held words with their texture words put back (gpuPack.c keyed_held_merge): the statics the
 * renderer holds for them, word for word, for a dense rewrite of that range. Nothing to do where the held words keep
 * their texture words (`keyed.heldTexByte` 0). With `keyed.extraByte` (the pack's stale rows there), only the texture
 * rows of the range a texture word went stale in, whole (k0 and k1 whole texture rows then).
 * @param {object} b
 * @param {{ heldByte: number, heldTexByte?: number, heldKeys: number, extraByte?: number }} keyed
 * @param {number} k0
 * @param {number} k1
 */
export function keyedHeldMergeWasm(b, keyed, k0, k1) {
  if (!b || !b.keyedHeldMerge || !(keyed.heldTexByte > 0) || !(keyed.heldByte > 0)) return;
  const end = Math.min(k1 >>> 0, keyed.heldKeys >>> 0);
  if ((k0 >>> 0) >= end) return;
  const stale = keyed.extraByte > 0 && keyed.extraByte + keyedExtraWords(keyed.heldKeys) * 4 <= b.buffer.byteLength
    ? keyed.extraByte + GPU_KEYED_EXTRA_STALE_WORD * 4 : 0;
  b.keyedHeldMerge(keyed.heldByte, keyed.heldTexByte, k0 >>> 0, end, stale);
}

/**
 * DX-ONEPATH: keyedPoseDiffWasm's outcome without the compare (gpuPack.c keyed_pose_take), for a frame whose rows shifted:
 * the queue's poses for its rows [0, count) copied into `poses.heldByte` as they are, every quad of them reported changed
 * (`poses.changed`, `quadMin` 0, `quadMax` the last, `written` 0). False, nothing taken, as keyedPoseDiffWasm declines.
 * @returns {boolean}
 */
export function keyedPoseTakeWasm(b, q, count, poses) {
  if (!b || !b.keyedPoseTake || !q) return false;
  const block = poses.block >>> 0;
  if (block === 0 || (block & 3) !== 0 || !(poses.heldByte > 0) || !(poses.outByte > 0)) return false;
  if (poses.heldByte + block * 16 > b.buffer.byteLength || poses.outByte + 16 > b.buffer.byteLength) return false;
  const table = tableFor(b, q);
  if (table < 0) return false;
  b.keyedPoseTake(table, count >>> 0, poses.heldByte, block, poses.outByte);
  const o = poses.outByte >> 2;
  poses.changed = b.u32[o];
  poses.quadMin = b.u32[o + 1];
  poses.quadMax = b.u32[o + 2];
  poses.written = b.u32[o + 3];
  return true;
}

/**
 * E-191: keyed caster rows (GPU_KEYED_CASTER_FLOATS: x, y, the key as a float and a zero, shadowH, offX, offY) for the
 * queue rows listed in `indices` (the first `count`, at most `capacity`), into `dst`; the queue's key and shadow columns
 * must be in the memory. -1 when the call is not one the kernel takes, or when a listed row has no key below
 * `keyBase` (its statics are not in the keyed texture): the caller packs the full rows.
 * @returns {number} the rows written, or -1
 */
export function packKeyedCastersWasm(b, q, indices, count, dst, keyBase, capacity) {
  if (!b || !b.castersKeyed || !q || !dst || !indices) return -1;
  const key = q.key;
  if (!key || key.buffer !== b.buffer || dst.buffer !== b.buffer || !q.shadowH || q.shadowH.buffer !== b.buffer) return -1;
  const table = tableFor(b, q);
  if (table < 0) return -1;
  const n = Math.min(count | 0, capacity | 0, indices.length);
  if (n <= 0) return 0;
  let indexByte;
  if (indices.buffer === b.buffer) {
    indexByte = indices.byteOffset;
  } else {
    if (n > b.indexCap) return -1;
    b.u32.set(indices.subarray(0, n), b.indexByte >> 2);
    indexByte = b.indexByte;
  }
  const out = b.castersKeyed(table, key.byteOffset, indexByte, n, n, dst.byteOffset, keyBase >>> 0);
  return out === 0xffffffff ? -1 : out;
}

/** E-372: the sun frames' block's words (gpuPack.c KS_*), the first of the region's (keyedSunViews' `block`). */
export const KEYED_SUN = Object.freeze({
  TYPES: 0, ENTITIES: 1, ENTITY_COUNT: 2, ACTIVE: 3, MODE: 4, DIRECTION: 5, ANIMATION: 6, CASTS: 7, ORIENT: 8, KIND: 9,
  SHEET: 10, FRAME: 11, SHEETS: 12, LIST: 13, LIST_CAP: 14, LISTED: 15,
});
/**
 * E-372: a sheet descriptor's words (gpuPack.c SF_*): flags, the direction count, groups, the frames axis (maxFrames),
 * a fixed card's direction (front), the bytes of a uniform table's frames for the sun's turn (frameOf) and of the frames
 * by absolute direction (frameAt); and its flags: a table, uniform (frameOf copied), its sheet casts its solid for the
 * sun, its casters left to the JS (its frames not copied).
 */
export const KEYED_SUN_SHEET = Object.freeze({
  FLAGS: 0, COUNT: 1, GROUPS: 2, MAX_FRAMES: 3, FRONT: 4, FRAME_OF: 5, FRAME_AT: 6, LAMP_GEO: 7,
});
export const KEYED_SUN_TABLE = 1;
export const KEYED_SUN_UNIFORM = 2;
export const KEYED_SUN_SOLID = 4;
export const KEYED_SUN_DEFER = 8;
/**
 * E-393: and for the lamps' frames (lamp_frames): the sheet stands on a contact (its casters left to it cast their solid
 * for the lamps), and the table's border geometry for the lamps' turn is in the pool (lampTurnGeometry's lampGeo, its
 * byte at LAMP_GEO; doubles).
 */
export const KEYED_SUN_CONTACT = 16;
export const KEYED_SUN_LAMP_GEO = 32;

/** E-372: whether column v is one the kernel reads at its byte: in the memory, past byte 0, `min` elements at least. */
function kernelColumn(v, buffer, min) {
  return !!v && v.buffer === buffer && v.byteOffset > 0 && v.length >= min;
}

/**
 * E-372: the sun frames' block (gpuPack.c KS_*) for `sun`'s columns, written in the region's first words: the region's
 * byte for the kernel, or 0 (no frame written) when there is no region or the kernel cannot read a column: one outside
 * the memory, a row column shorter than the `count` rows scanned, an entity column shorter than `sun.active`.
 */
function keyedSunByte(b, sun, count) {
  const region = b.keyedSun;
  if (region === null) return 0;
  const buf = b.buffer;
  if (!sun.active) return 0;
  const n = sun.active.length;
  if (!kernelColumn(sun.types, buf, count) || !kernelColumn(sun.entities, buf, count)) return 0;
  if (!kernelColumn(sun.active, buf, n) || !kernelColumn(sun.mode, buf, n) || !kernelColumn(sun.dirs, buf, n)
    || !kernelColumn(sun.anims, buf, n) || !kernelColumn(sun.sheets, buf, n)) return 0;
  if (sun.casts !== null && !kernelColumn(sun.casts, buf, n)) return 0;
  if (sun.orients !== null && !kernelColumn(sun.orients, buf, n)) return 0;
  if (sun.kinds !== null && !kernelColumn(sun.kinds, buf, n)) return 0;
  if (sun.frames !== null && !kernelColumn(sun.frames, buf, n)) return 0;
  const B = region.block;
  B[KEYED_SUN.TYPES] = sun.types.byteOffset;
  B[KEYED_SUN.ENTITIES] = sun.entities.byteOffset;
  B[KEYED_SUN.ENTITY_COUNT] = n;
  B[KEYED_SUN.ACTIVE] = sun.active.byteOffset;
  B[KEYED_SUN.MODE] = sun.mode.byteOffset;
  B[KEYED_SUN.DIRECTION] = sun.dirs.byteOffset;
  B[KEYED_SUN.ANIMATION] = sun.anims.byteOffset;
  B[KEYED_SUN.CASTS] = sun.casts !== null ? sun.casts.byteOffset : 0;
  B[KEYED_SUN.ORIENT] = sun.orients !== null ? sun.orients.byteOffset : 0;
  B[KEYED_SUN.KIND] = sun.kinds !== null ? sun.kinds.byteOffset : 0;
  B[KEYED_SUN.SHEET] = sun.sheets.byteOffset;
  B[KEYED_SUN.FRAME] = sun.frames !== null ? sun.frames.byteOffset : 0;
  B[KEYED_SUN.SHEETS] = region.sheetsByte;
  B[KEYED_SUN.LIST] = region.listByte;
  B[KEYED_SUN.LIST_CAP] = region.listCap;
  B[KEYED_SUN.LISTED] = 0;
  return region.byte;
}

/**
 * E-192: packKeyedCastersWasm's rows for the casters of the queue's first `count` rows (shadowH above 0, not a glow: the
 * test of compactShadowCasterIndices, in the queue's order), at most `capacity`, without a list of them. -1 when the call
 * is not one the kernel takes or a caster has no key below `keyBase`: the caller lists the casters and packs the full
 * rows.
 * E-372: with `sun` (null: none), each row's sun frame in its fourth float too, as preRenderWorker.js sunFrameFor gives it,
 * from the sun frames' region (b.keyedSun, its tables brought to this turn by syncKeyedSunTables) and `sun`'s columns:
 * `types` and `entities` (the collector's, by queue row), DirectionalSprite's `active`, `mode`, `dirs` (directionIndex)
 * and `anims` (animation), ShadowCaster's `casts` (active), `orients` and `kinds` (sunKind), SpriteRenderer's `sheets`
 * (spritesheetId) and the entities' `frames` (null for none of the last four). It sets `sun.framed`, whether the kernel
 * wrote them (else every row keeps 0), and `sun.listed`, the rows it left at 0 for the JS (pairs in b.keyedSun.list,
 * keyed row then entity; past its listCap only counted).
 * E-331: with `scan` (shadowStampClient.js stampScanTarget, in the same memory) the kernel also writes the rows' x and y
 * and their bounds there for the shadow stamp; capacity must not pass what it holds.
 * @param {{ xByte: number, yByte: number, boundsByte: number, maxSun: number }|null} [scan]
 * @returns {number} the rows written, or -1
 */
export function packKeyedCastersScanWasm(b, q, count, dst, keyBase, capacity, sun = null, scan = null) {
  if (!b || !b.castersKeyedScan || !q || !dst) return -1;
  const key = q.key;
  if (!key || key.buffer !== b.buffer || dst.buffer !== b.buffer || !q.shadowH || q.shadowH.buffer !== b.buffer) return -1;
  const type = q.type;
  if (type && type.buffer !== b.buffer) return -1;
  const table = tableFor(b, q);
  if (table < 0) return -1;
  if (scan !== null && (capacity >>> 0) > (scan.maxSun >>> 0)) throw new Error('gpuPack: the caster scan outruns the stamp\'s x and y');
  const sunAt = sun !== null ? keyedSunByte(b, sun, count >>> 0) : 0;
  const out = scan !== null
    ? b.castersKeyedScanXy(table, key.byteOffset, type ? type.byteOffset : 0, count >>> 0, capacity >>> 0,
      dst.byteOffset, keyBase >>> 0, sunAt, scan.xByte >>> 0, scan.yByte >>> 0, scan.boundsByte >>> 0)
    : b.castersKeyedScan(table, key.byteOffset, type ? type.byteOffset : 0, count >>> 0, capacity >>> 0,
      dst.byteOffset, keyBase >>> 0, sunAt);
  if (sun !== null) {
    sun.framed = sunAt > 0;
    sun.listed = sunAt > 0 ? b.keyedSun.block[KEYED_SUN.LISTED] : 0;
  }
  return out === 0xffffffff ? -1 : out;
}

/** E-393: the lamps' frames' block's words (gpuPack.c LF_*: keyedSunViews' `lampBlock`). */
export const LAMP_FRAMES = Object.freeze({
  ACTIVE: 0, MODE: 1, DIRECTION: 2, ANIMATION: 3, ORIENT: 4, KIND: 5, SHEET: 6, FRAME: 7, ENTITY_COUNT: 8, SHEETS: 9,
  LIGHTS: 10, LIST: 11, LIST_CAP: 12, LISTED: 13, DONE: 14, QUARTER: 15,
});
/** E-393: preRenderWorker.js QUARTER_C then QUARTER_S, the cos and sin of -q quarter turns (q = 0 to 3), exact. */
const LAMP_QUARTER = Float64Array.of(1, 0, -1, 0, 0, 1, 0, -1);

/** E-393: whether column v is one the kernel reads at its byte, `bytes` an element: kernelColumn, its element's size too. */
function lampColumn(v, buffer, min, bytes) {
  return kernelColumn(v, buffer, min) && v.BYTES_PER_ELEMENT === bytes;
}

/**
 * E-393: the lamps' frames of `stampN` stamp rows (`rows`: keyed rows when `keyed`, GPU_KEYED_STAMP_FLOATS each, else
 * full rows of GPU_CASTER_FLOATS) through the kernel (gpuPack.c lamp_frames), as preRenderWorker.js
 * applyKeyedLampFramesInto and applyLampFramesInto write them, from the sun frames' region (its sheet table brought to
 * `cols`' tables by syncKeyedSunTables). `lightIdx` (u16) names each row's light in `lights`, whose first `lightCount` (at
 * most LAMP_FRAMES_LIGHTS) go into the light table (x, y, id; none for a missing one); `cols` holds the columns, as
 * _applyLampFrames binds them: DirectionalSprite's `active`, `mode`, `dirs` (directionIndex) and `anims` (animation),
 * SpriteRenderer's `sheets` (spritesheetId), ShadowCaster's `orients` and `kinds` (lampKind) and the entities' `frames`
 * (null for none of the last three). -1, nothing written, when the call is not one the kernel takes: no region or kernel,
 * the rows or the light index outside the memory, a column outside it, of another element size or shorter than
 * `cols.active`. Else the rows the kernel went through: every row, or the first one its list had no room for (it and the
 * rows after it as they were, for the JS); `cols.listed` the rows before it left to the JS, a row a word in
 * b.keyedSun.list.
 * @returns {number}
 */
export function lampFramesWasm(b, rows, stampN, lightIdx, lights, lightCount, invG, cols, keyed) {
  const region = b ? b.keyedSun : null;
  if (region === null || !b.lampFrames || !rows || !lightIdx || !cols.active) return -1;
  const buf = b.buffer;
  const n = stampN >>> 0;
  const floats = keyed ? GPU_KEYED_STAMP_FLOATS : GPU_CASTER_FLOATS;
  if (rows.buffer !== buf || rows.length < n * floats || !lampColumn(lightIdx, buf, n, 2)) return -1;
  const entities = cols.active.length;
  if (!lampColumn(cols.active, buf, entities, 1) || !lampColumn(cols.mode, buf, entities, 1)
    || !lampColumn(cols.dirs, buf, entities, 1) || !lampColumn(cols.anims, buf, entities, 1)
    || !lampColumn(cols.sheets, buf, entities, 1)) return -1;
  if (cols.orients !== null && !lampColumn(cols.orients, buf, entities, 1)) return -1;
  if (cols.kinds !== null && !lampColumn(cols.kinds, buf, entities, 1)) return -1;
  if (cols.frames !== null && !lampColumn(cols.frames, buf, entities, 2)) return -1;
  let m = lightCount | 0;
  if (m > lights.length) m = lights.length;
  if (m > LAMP_FRAMES_LIGHTS) m = LAMP_FRAMES_LIGHTS;
  if (m < 0) m = 0;
  const T = region.lights;
  for (let i = 0, at = 0; i < m; i++, at += LAMP_LIGHT_DOUBLES) {
    const L = lights[i];
    if (L) {
      T[at] = L.x;
      T[at + 1] = L.y;
      T[at + 2] = L.id;
      T[at + 3] = 1;
    } else {
      T[at + 3] = 0;
    }
  }
  const B = region.lampBlock;
  B[LAMP_FRAMES.ACTIVE] = cols.active.byteOffset;
  B[LAMP_FRAMES.MODE] = cols.mode.byteOffset;
  B[LAMP_FRAMES.DIRECTION] = cols.dirs.byteOffset;
  B[LAMP_FRAMES.ANIMATION] = cols.anims.byteOffset;
  B[LAMP_FRAMES.ORIENT] = cols.orients !== null ? cols.orients.byteOffset : 0;
  B[LAMP_FRAMES.KIND] = cols.kinds !== null ? cols.kinds.byteOffset : 0;
  B[LAMP_FRAMES.SHEET] = cols.sheets.byteOffset;
  B[LAMP_FRAMES.FRAME] = cols.frames !== null ? cols.frames.byteOffset : 0;
  B[LAMP_FRAMES.ENTITY_COUNT] = entities;
  B[LAMP_FRAMES.SHEETS] = region.sheetsByte;
  B[LAMP_FRAMES.LIGHTS] = region.lightsByte;
  B[LAMP_FRAMES.LIST] = region.listByte;
  B[LAMP_FRAMES.LIST_CAP] = region.list.length;
  B[LAMP_FRAMES.LISTED] = 0;
  region.quarter.set(LAMP_QUARTER);
  B[LAMP_FRAMES.QUARTER] = region.quarterByte;
  const done = b.lampFrames(rows.byteOffset, n, lightIdx.byteOffset, m, invG, region.lampByte, keyed ? 1 : 0) >>> 0;
  cols.listed = B[LAMP_FRAMES.LISTED];
  return done;
}
