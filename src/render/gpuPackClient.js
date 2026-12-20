// The GPU's rows from the render queue through gpuPack.wasm (E-76 W9's kernel) on the render-queue memory: the keyed
// sprite pack by queue row and its G-buffer words, the held poses, the opaque pass's rows, the keyed caster rows with
// their sun frames and ways, and the lamps' frames of the stamp rows (DX-ONEPATH 4b took out the full rows' packs). The
// queue columns, the destinations and the indices are views on that memory, so their byteOffsets are the kernel's
// addresses; indices kept elsewhere are copied into the memory's index scratch first. A call the kernel cannot take
// returns -1.

import { loadWasmKernel } from '../util/wasmKernel.js';
import {
  CASTER_WAY_RECORD_WORDS, GPU_CASTER_WAY_UPDATE_WORDS, GPU_GBUF_FLOATS, GPU_KEYED_STAMP_FLOATS, POSE_BLOCKS,
} from './gpuQueueLayout.js';
import { engineWasmUrl } from '../wasm/engine.js';
import { GPU_PACK_COLUMNS } from '../wasm/kernelTables.js';

/** DX-GPUANIM phase 4: the columns a queue may lack (its table slot then 0). */
const OPTIONAL_COLUMNS = new Set(['animStart', 'animWord', 'pieces']);

/**
 * E-372: the sun frames' region (renderQueueMemory.js `keyedSun`), where the keyed caster scan reads what it needs to
 * write each keyed caster row's sun frame: a block of KEYED_SUN_BLOCK_WORDS u32 and the list of the rows the uniform path
 * does not give, which the kernel gives after its loop (KEYED_SUN_LIST_CAP pairs: keyed row, entity; past them it walks
 * the rows again). The pool (i32) has no cap (the owner's decision 1 of 2026-12-06): it holds the words the scene's
 * direction tables take (keyedSunPoolWords), at the region's end or, in Box2D's block, in a block of its own. Decision 2:
 * it starts with the sheet table, a descriptor of KEYED_SUN_SHEET_WORDS u32 a sheet id up to the last with a direction
 * table (no fixed 256; the kernels read no sheet id past them), then the descriptors' frames (DX-ONEPATH 4b: and each
 * table's angles and doubles).
 */
export const KEYED_SUN_BLOCK_WORDS = 32;
export const KEYED_SUN_SHEET_WORDS = 16;
export const KEYED_SUN_LIST_CAP = 8192;
/**
 * E-393: past the list, the lamps' frames' block (LAMP_FRAMES_BLOCK_WORDS u32, gpuPack.c LF_*), the quarter turns' table
 * (LAMP_QUARTER_DOUBLES f64: the cos then the sin of -q quarter turns) and the light table (lighting's
 * maxShadowCastingLights lights of LAMP_LIGHT_DOUBLES f64: x, y, the light's entity, 1 for a light and 0 for none).
 */
export const LAMP_FRAMES_BLOCK_WORDS = 32;
export const LAMP_QUARTER_DOUBLES = 8;
export const LAMP_LIGHT_DOUBLES = 4;

/**
 * DX-ONEPATH item 4: the caster ways' region (renderQueueMemory.js `casterWays`), pre-render's: the block the keyed caster
 * scan reads (CASTER_WAYS_BLOCK_WORDS u32, gpuPack.c CW_*), then by entity the record it last worked out
 * (CASTER_WAY_RECORD_WORDS u32), the frame that record last moved in (a u32) and a bit set while that record is not the
 * default (u32 words).
 */
const CASTER_WAYS_BLOCK_WORDS = 32;
/**
 * gpuPack.c CW_*: the block's words. MOVED (the latest frame any record moved in) and SET_COUNT (how many held records are
 * not the default) are the kernel's from one scan to the next (casterWaysByte leaves them; 0 in a new region).
 */
export const CASTER_WAYS = Object.freeze({
  ENTITIES: 0, ACTIVE: 1, SUN_KIND: 2, LAMP_KIND: 3, ORIENT: 4, OPACITY: 5, BASE_RADIUS: 6, TEXTURE: 7, TEX_SCALE_X: 8,
  TEX_SCALE_Y: 9, TEX_ANCHOR_X: 10, TEX_ANCHOR_Y: 11, DS_COUNT: 12, DS_ACTIVE: 13, DS_FACING: 14, DS_DIRECTION: 15,
  SHEET: 16, SHEETS: 17, HELD: 18, CHANGED: 19, FRAME: 20, SINCE: 21, UPDATES: 22, UPDATE_CAP: 23, UPDATED: 24, MOVED: 25,
  SET_BITS: 26, SET_COUNT: 27, DEFAULTS: 28,
  // DX-ONEPATH decision 2: the sheet table's descriptors (a sheet id past them has none).
  SHEET_COUNT: 29,
  // DX-LATHE: ShadowCaster's latheAlphaCut (0: none), a lathe's record's CASTER_WAY_LATHE_ALPHA.
  ALPHA_CUT: 30,
  // ShadowCaster's view (0: none), in the third word of a record with no frame of its own (CASTER_WAY_VIEW).
  VIEW: 31,
});

/** DX-ONEPATH item 4: the caster ways' region's bytes for `entities` (0: none). */
export function casterWaysRegionBytes(entities) {
  const n = entities | 0;
  return n > 0 ? (CASTER_WAYS_BLOCK_WORDS + n * (CASTER_WAY_RECORD_WORDS + 1) + ((n + 31) >>> 5)) * 4 : 0;
}

/**
 * DX-ONEPATH item 4: views of the caster ways' region at `byte` for `entities` (null for none), and the frames the scan
 * numbers (`frame`, from 1; pre-render moves it each keyed scan).
 * @param {ArrayBufferLike} buffer
 * @param {number} byte
 * @param {number} entities
 */
export function casterWaysViews(buffer, byte, entities) {
  const n = entities | 0;
  if (!(byte > 0) || n <= 0) return null;
  const heldByte = byte + CASTER_WAYS_BLOCK_WORDS * 4;
  const changedByte = heldByte + n * CASTER_WAY_RECORD_WORDS * 4;
  const setBitsByte = changedByte + n * 4;
  return {
    byte,
    entities: n,
    block: new Uint32Array(buffer, byte, CASTER_WAYS_BLOCK_WORDS),
    held: new Uint32Array(buffer, heldByte, n * CASTER_WAY_RECORD_WORDS),
    heldByte,
    changed: new Uint32Array(buffer, changedByte, n),
    changedByte,
    setBits: new Uint32Array(buffer, setBitsByte, (n + 31) >>> 5),
    setBitsByte,
    frame: 0,
  };
}

/**
 * E-372: the sun frames' region's bytes (E-393: with the lamps' block and a light table of `lights` lights); with
 * `poolWords` (DX-ONEPATH decision 1, 0 for none), the pool at its end. Each part's byte a multiple of 8 from the
 * region's.
 */
export function keyedSunRegionBytes(lights, poolWords = 0) {
  const words = KEYED_SUN_BLOCK_WORDS + 2 * KEYED_SUN_LIST_CAP + LAMP_FRAMES_BLOCK_WORDS;
  const L = lights > 0 ? lights | 0 : 0;
  const P = poolWords > 0 ? poolWords | 0 : 0;
  return words * 4 + (LAMP_QUARTER_DOUBLES + L * LAMP_LIGHT_DOUBLES) * 8 + P * 4;
}

/**
 * E-372: views of the sun frames' region at `byte` (null for none, 0 or less), and what its sheet table holds:
 * preRenderWorker.js syncKeyedSunTables writes it (`tables`, and by sheet id the frames it copied and their turn; the
 * table's view, byte and descriptors, at the pool's start: none before).
 * E-393: the lamps' block, quarter turns' table and a light table of `lights` lights past the list (lamp_frames lists
 * its rows in `list`, a row a word). DX-ONEPATH decision 1: the pool of `poolWords` words at `poolByte`, the region's
 * end or a block of its own (keyedSunRegionBytes, renderQueueMemory.js).
 * @param {ArrayBufferLike} buffer
 * @param {number} byte
 * @param {number} lights
 * @param {number} poolByte
 * @param {number} poolWords
 */
export function keyedSunViews(buffer, byte, lights, poolByte, poolWords) {
  if (!(byte > 0)) return null;
  const L = lights > 0 ? lights | 0 : 0;
  const P = poolWords > 0 ? poolWords | 0 : 0;
  const listByte = byte + KEYED_SUN_BLOCK_WORDS * 4;
  const lampByte = listByte + 2 * KEYED_SUN_LIST_CAP * 4;
  const quarterByte = lampByte + LAMP_FRAMES_BLOCK_WORDS * 4;
  const lightsByte = quarterByte + LAMP_QUARTER_DOUBLES * 8;
  return {
    byte,
    block: new Uint32Array(buffer, byte, KEYED_SUN_BLOCK_WORDS),
    sheets: new Uint32Array(0),
    sheetsByte: 0,
    sheetCount: 0,
    list: new Uint32Array(buffer, listByte, 2 * KEYED_SUN_LIST_CAP),
    listByte,
    listCap: KEYED_SUN_LIST_CAP,
    pool: new Int32Array(buffer, P > 0 ? poolByte : 0, P),
    poolByte: P > 0 ? poolByte : 0,
    lampBlock: new Uint32Array(buffer, lampByte, LAMP_FRAMES_BLOCK_WORDS),
    lampByte,
    quarter: new Float64Array(buffer, quarterByte, LAMP_QUARTER_DOUBLES),
    quarterByte,
    lights: new Float64Array(buffer, lightsByte, L * LAMP_LIGHT_DOUBLES),
    lightsByte,
    lightCap: L,
    tables: null,
    frameOf: [],
    frameAt: [],
    frameShift: new Int32Array(0),
  };
}

/**
 * DX-ONEPATH decision 1: keyedSunViews for createRenderQueueMemory's layout (keyedSunByte, keyedSunLights,
 * keyedSunPoolByte and keyedSunPoolWords); null without a region. A pool the page never placed (its words -1) throws.
 */
function keyedSunLayoutViews(buffer, layout) {
  const byte = layout.keyedSunByte | 0;
  if (!(byte > 0)) return null;
  const words = layout.keyedSunPoolWords;
  if (!(words >= 0)) throw new Error('gpuPack: the sun frames\' region has no pool (renderQueueLayout.keyedSunPoolWords was never set)');
  return keyedSunViews(buffer, byte, layout.keyedSunLights | 0, layout.keyedSunPoolByte | 0, words);
}

/**
 * DX-ONEPATH (the owner's decision 1 of 2026-12-06): the words preRenderWorker.js syncKeyedSunTables lays in the pool for
 * `tables` (by sheet id; each one's count, groups, maxFrames, uniform and lampQuarter): decision 2, the sheet table (a
 * descriptor a sheet id, up to the last table); the fixed-card axis codes, a word a direction; each table's frames by direction (twice when uniform), then on an even word
 * its angles and four doubles; then, on an even word, each uniform table's border geometry for the lamps.
 * @param {Array<{ count: number, groups: number, maxFrames: number, uniform: boolean, lampQuarter: number }|undefined>|null} tables
 */
export function keyedSunPoolWords(tables) {
  if (!tables) return 0;
  const n = tables.length;
  let at = n * KEYED_SUN_SHEET_WORDS;
  for (let s = 0; s < n; s++) {
    const t = tables[s];
    if (t !== undefined && t.count > 0) at += t.count;
  }
  for (let s = 0; s < n; s++) {
    const t = tables[s];
    if (t === undefined) continue;
    const size = t.count * t.groups * t.maxFrames;
    const frameWords = t.uniform ? 2 * size : size;
    at += frameWords + ((at + frameWords) & 1) + 2 * (t.count + 4);
  }
  for (let s = 0; s < n; s++) {
    const t = tables[s];
    if (t !== undefined && t.lampQuarter > 0) at += (at & 1) + 2 * (4 + 2 * t.lampQuarter);
  }
  return at;
}

/**
 * DX-ONEPATH decision 1: what keyedSunPoolWords reads of each direction table, on the page, from the tables pre-render
 * gets (Scene._installBigAtlas's, by sheet id) and the texture metadata's proxy map and frame counts, as
 * preRenderWorker.js sunFrameTables, sunFrameSlotsOf and lampTurnGeometry work them out: the directions, the groups,
 * uniform on the floor drawn, the frames axis (the most frames of a slot's animation, 1 at least) and the lamps' border
 * quarter (castFramesParity.test.js holds the two to the same sizes).
 * @param {Record<string, object>|null} byId
 * @param {object|null|undefined} proxy proxyToGlobalAnim
 * @param {ArrayLike<number>|null|undefined} counts animationFrameCount
 */
export function keyedSunTableSizes(byId, proxy, counts) {
  if (!byId) return null;
  const out = [];
  for (const [id, src] of Object.entries(byId)) {
    if (!src || !(src.count > 0)) continue;
    const floor = src.floor || src;
    const count = src.count;
    const uniform = floor.uniform === true;
    const map = proxy ? proxy[id | 0] : undefined;
    const anim = Uint16Array.from(src.anim);
    let most = 1;
    for (let s = 0; s < anim.length; s++) {
      const global = map ? map[anim[s]] : undefined;
      if (global === undefined) continue;
      const c = counts[global] | 0;
      if (c > most) most = c;
    }
    const floorRatio = src.floorRatio > 0 ? +src.floorRatio : 1;
    const step = +src.step;
    const quartered = floorRatio === 1 && uniform && count >= 4 && (count & 3) === 0
      && Math.abs(step * count - 2 * Math.PI) < 1e-9;
    out[id | 0] = { count, groups: src.groups.length, maxFrames: most, uniform, lampQuarter: quartered ? count >> 2 : 0 };
  }
  return out;
}

/**
 * Bind the kernel to the render-queue memory.
 * @param {WebAssembly.Memory} memory
 * @param {{ tableByte: number, tableSlots: number, indexByte: number, indexCap: number, resultsByte: number }} layout
 *   createRenderQueueMemory's layout: room for `tableSlots` column tables, an index scratch of
 *   `indexCap` u32 and the results (144 bytes: the pack's counts, then `params`); E-372: the sun frames' region
 *   (`keyedSunByte`, -1 or none: no region); DX-ONEPATH item 4: the caster ways' region (`casterWaysByte`, -1 or none:
 *   no region) for `casterWaysEntities` entities
 */
/** The doubles of the results past their first 16 bytes (`params`): the opaque rows' cover, the G-buffer words' block. */
const PARAMS_DOUBLES = 16;
/** E-690: the most slices the opaque rows' cover is worked out in (gpuPack.c OPAQUE_COVER_SLICES: a double each in `params`). */
export const OPAQUE_COVER_SLICES = PARAMS_DOUBLES;

export async function bindGpuPack(memory, layout) {
  const k = await loadWasmKernel('gpuPack', engineWasmUrl, memory, [
    'pack_casters_keyed_scan', 'pack_casters_keyed_scan_xy',
    'pack_sprites_keyed_rows', 'pack_sprites_keyed_rows_gbuf', 'lamp_frames',
    'pack_sprites_keyed_rows_gbuf_statics', 'opaque_keyed_rows', 'opaque_keyed_slots',
    'keyed_pose_diff', 'keyed_held_merge', 'keyed_pose_take', 'pose_z_any', 'keyed_pose_diff_flat', 'keyed_pose_take_flat',
    'pose_block_diff', 'pose_block_take',
    'pack_sprites_keyed_rows_all', 'pack_sprites_keyed_rows_gbuf_all',
    'pack_sprites_keyed_rows_gbuf_statics_all',
    'opaque_keyed_cover',
  ]);
  return {
    buffer: memory.buffer,
    // E-177, E-201: each drawn instance's queue row (the shader fetches the pose by row) and its statics' key in draw
    // order, the statics that changed as updates of a table by key.
    spritesKeyedRows: k.pack_sprites_keyed_rows,
    // E-387: the same with the instances' G-buffer words too (an export of its own: the plain one keeps its code).
    spritesKeyedRowsGbuf: k.pack_sprites_keyed_rows_gbuf,
    // E-455 step 3: the same with each slot's word in its statics updates and none a drawn instance (no bands).
    spritesKeyedRowsGbufStatics: k.pack_sprites_keyed_rows_gbuf_statics,
    // DX-ONEPATH step 1(c): the three as pre-render runs them, every marked row listed with no held words (exports of
    // their own: Pixi's keep their code).
    spritesKeyedRowsAll: k.pack_sprites_keyed_rows_all,
    spritesKeyedRowsGbufAll: k.pack_sprites_keyed_rows_gbuf_all,
    spritesKeyedRowsGbufStaticsAll: k.pack_sprites_keyed_rows_gbuf_statics_all,
    // E-690: the opaque rows' cover alone, some slices of it (a frame whose rows the pass holds).
    opaqueKeyedCover: k.opaque_keyed_cover,
    // E-479: the opaque pass's rows of a by-row keyed frame.
    opaqueKeyedRows: k.opaque_keyed_rows,
    // E-569: the same as WebGPU draws them, a draw slot a row.
    opaqueKeyedSlots: k.opaque_keyed_slots,
    // DX-ONEPATH: a by-row keyed frame's poses against what the GPU holds, the quads that changed listed; and the held
    // words' texture words put back over a range, for a dense rewrite of the statics.
    keyedPoseDiff: k.keyed_pose_diff,
    keyedHeldMerge: k.keyed_held_merge,
    // DX-ONEPATH: the queue's poses taken into the held poses as they are (a frame whose rows shifted).
    keyedPoseTake: k.keyed_pose_take,
    // N-536: whether any queue row has a z, and the two above for a frame with none onto zero lifts (four blocks).
    poseZAny: k.pose_z_any,
    keyedPoseDiffFlat: k.keyed_pose_diff_flat,
    keyedPoseTakeFlat: k.keyed_pose_take_flat,
    // E-684: one pose block compared, or taken as it is (the blocks that move, frame after frame).
    poseBlockDiff: k.pose_block_diff,
    poseBlockTake: k.pose_block_take,
    // E-191, E-192: keyed caster rows (a pose, a key, the shadow terms) for the casters it finds in the queue itself.
    castersKeyedScan: k.pack_casters_keyed_scan,
    // E-331: the same, also writing the casters' x, y and bounds for the shadow stamp.
    castersKeyedScanXy: k.pack_casters_keyed_scan_xy,
    // E-393: the lamps' frames of directional casters in the stamp rows.
    lampFrames: k.lamp_frames,
    // The results region past its first 16 bytes (PARAMS_DOUBLES doubles): the opaque rows' cover, the G-buffer words'
    // block.
    params: new Float64Array(memory.buffer, layout.resultsByte + 16, PARAMS_DOUBLES),
    paramsByte: layout.resultsByte + 16,
    u32: new Uint32Array(memory.buffer),
    tableByte: layout.tableByte,
    tableSlots: layout.tableSlots,
    tables: new Map(),
    used: 0,
    indexByte: layout.indexByte,
    indexCap: layout.indexCap,
    resultsByte: layout.resultsByte,
    // E-372: the sun frames' region (null: the keyed caster scan writes no frame); DX-ONEPATH decision 1: its light
    // table and pool as the scene sized them.
    keyedSun: keyedSunLayoutViews(memory.buffer, layout),
    // DX-ONEPATH item 4: the caster ways' region (null: the keyed caster scan works out no records).
    casterWays: casterWaysViews(memory.buffer, layout.casterWaysByte | 0, layout.casterWaysEntities | 0),
    // E-479: the frames' texels in the memory (opaqueKeyedRowsWasm's table), a view kept while its place does.
    opaqueTexels: null,
  };
}

/**
 * E-479: the opaque pass's rows of a by-row keyed frame of `n` draw slots just packed (`rows` and `slots`, the views
 * packKeyedRowsByRowWasm wrote): the slots whose packed alpha is 255 and whose frame has none of `mask` in `texels`,
 * nearest first, three floats each into `out` (the queue row, the statics key, the slot). E-690: with `parts`, the slices
 * [first, first + count) of their cover (opaquePass.js opaquePassPays) into it, a double a slice (its length the slices,
 * 1 to OPAQUE_COVER_SLICES: gpuPack.c opaque_walk); they add up to the whole cover. `tables` is room in the memory for the
 * two frame tables, copied there each call: `area` (a float a frame), then `texels` (a byte). -1, nothing written, when a
 * view is outside the memory or a table or the slices do not fit.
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
 * @param {Float64Array|null} [parts] null: no cover worked out
 * @param {number} [first]
 * @param {number} [count]
 * @returns {number} the rows written, or -1
 */
export function opaqueKeyedRowsWasm(b, q, rows, slots, n, texels, area, mask, tables, out, parts = null, first = 0, count = 0) {
  if (rows.buffer !== b.buffer || slots.buffer !== b.buffer || out.buffer !== b.buffer || tables.buffer !== b.buffer) return -1;
  const areas = area.length;
  const frames = texels.length;
  if (rows.length < n || slots.length < n || out.length < n * 3 || (areas + ((frames + 3) >> 2)) > tables.length) return -1;
  if (!coverSlicesFit(parts, first, count)) return -1;
  const table = tableFor(b, q);
  if (table < 0) return -1;
  const texelsByte = opaqueTables(b, tables, area, texels);
  const m = b.opaqueKeyedRows(table, rows.byteOffset, slots.byteOffset, n, texelsByte, frames, tables.byteOffset, areas,
    mask, out.byteOffset, b.paramsByte, parts !== null ? parts.length : 1, first, parts !== null ? count : 0);
  if (parts !== null) takeCoverSlices(b, parts, first, count);
  return m;
}

/**
 * E-690: the slices [first, first + count) of the opaque rows' cover alone, into `parts` as opaqueKeyedRowsWasm and
 * opaqueKeyedSlotsWasm work them out over the same `n` row words (`rows`), the same doubles: for a frame whose rows the
 * pass holds already. `tables` as there. The slices worked out, or -1 (none) when a view is outside the memory or a table
 * or the slices do not fit.
 * @param {object} b bindGpuPack's
 * @param {object} q the queue
 * @param {Float32Array} rows
 * @param {number} n
 * @param {Uint8Array} texels
 * @param {Float32Array} area
 * @param {number} mask
 * @param {Float32Array} tables
 * @param {Float64Array} parts
 * @param {number} first
 * @param {number} count
 * @returns {number}
 */
export function opaqueKeyedCoverWasm(b, q, rows, n, texels, area, mask, tables, parts, first, count) {
  if (rows.buffer !== b.buffer || tables.buffer !== b.buffer || rows.length < n || parts === null) return -1;
  const areas = area.length;
  const frames = texels.length;
  if ((areas + ((frames + 3) >> 2)) > tables.length || !coverSlicesFit(parts, first, count)) return -1;
  const table = tableFor(b, q);
  if (table < 0) return -1;
  const texelsByte = opaqueTables(b, tables, area, texels);
  b.opaqueKeyedCover(table, rows.byteOffset, n, texelsByte, frames, tables.byteOffset, areas, mask, b.paramsByte,
    parts.length, first, count);
  takeCoverSlices(b, parts, first, count);
  return count;
}

/** E-690: whether `parts` (null: none) has room for the slices [first, first + count), and `params` for their doubles. */
function coverSlicesFit(parts, first, count) {
  if (parts === null) return true;
  return parts.length >= 1 && parts.length <= OPAQUE_COVER_SLICES && first >= 0 && count >= 0 && first + count <= parts.length;
}

/** E-690: the slices the kernel wrote into `params` taken into `parts` from `first`. */
function takeCoverSlices(b, parts, first, count) {
  const params = b.params;
  for (let c = 0; c < count; c++) parts[first + c] = params[c];
}

/**
 * E-569: the opaque pass's rows of a keyed frame of `n` draw slots just packed (packKeyedRowsByRowWasm, as WebGPU draws
 * them): the slots opaqueKeyedRowsWasm takes, nearest first, each slot as a float into `out` (the vertex shader reads its
 * row word and key from the batch's streams, the pose at that row), and with `parts` the slices [first, first + count) of
 * their cover, as there. `rows`, the frame's row words (DX-GPUANIM phase 6: its slots its instances), name each slot's
 * queue row. `tables` as there. -1, nothing written, when a view is outside the memory or a table or the slices do not fit.
 * @param {object} b bindGpuPack's
 * @param {object} q the queue
 * @param {Float32Array} rows
 * @param {number} n
 * @param {Uint8Array} texels
 * @param {Float32Array} area
 * @param {number} mask
 * @param {Float32Array} tables
 * @param {Float32Array} out
 * @param {Float64Array|null} [parts] null: no cover worked out
 * @param {number} [first]
 * @param {number} [count]
 * @returns {number} the rows written, or -1
 */
export function opaqueKeyedSlotsWasm(b, q, rows, n, texels, area, mask, tables, out, parts = null, first = 0, count = 0) {
  if (!b.opaqueKeyedSlots || out.buffer !== b.buffer || tables.buffer !== b.buffer) return -1;
  const areas = area.length;
  const frames = texels.length;
  if (out.length < n || (areas + ((frames + 3) >> 2)) > tables.length || !coverSlicesFit(parts, first, count)) return -1;
  if (rows.buffer !== b.buffer || rows.length < n) return -1;
  const table = tableFor(b, q);
  if (table < 0) return -1;
  const texelsByte = opaqueTables(b, tables, area, texels);
  const m = b.opaqueKeyedSlots(table, rows.byteOffset, n, texelsByte, frames, tables.byteOffset, areas, mask, out.byteOffset,
    b.paramsByte, parts !== null ? parts.length : 1, first, parts !== null ? count : 0);
  if (parts !== null) takeCoverSlices(b, parts, first, count);
  return m;
}

/**
 * N-719: the floats the opaque rows' frame tables take for an atlas of `frames` textureIds (opaqueKeyedRowsWasm's
 * `tables`: a float a frame, then a byte a frame in whole floats), one frame at least (an atlas of none has a white
 * slot: instancedSpriteBatch.js buildTextureLut).
 * @param {number} frames
 * @returns {number}
 */
export function opaqueTablesFloats(frames) {
  const n = Math.max(1, frames | 0);
  return n + ((n + 3) >> 2);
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

/**
 * The byte offset of the column table for q's columns, written on first use; -1 when a column is
 * not in the memory or the tables are full. Keyed by the columns, not by q: pre-render reuses one
 * q object and points it at queue A or B each frame.
 */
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
/**
 * N-521: a tint update's u32 words (gpuPack.c KEYED_TINT_WORDS): the statics row, then its word 5, the packed tint
 * (alpha << 24 | tint): a row whose tint word alone changed goes up so (8 bytes instead of an update's 64).
 */
export const GPU_KEYED_TINT_WORDS = 2;
/** DX-GPUANIM phase 4: the held words kept apart for each key (`keyed.heldTexByte`): words 6 and 4 of its statics. */
export const GPU_KEYED_HELD_TEX_WORDS = 2;
/** E-492: a key's held words (gpuPack.c KEYED_HELD_WORDS): the statics row the renderer's statics hold for it. */
export const GPU_KEYED_HELD_WORDS = 12;
/**
 * DX-ONEPATH: the u32 words of the keyed frames' results beyond the pack's own (`keyed.extraByte`) before the stale rows:
 * the keyed pack's (its instance stream changed, the least and the greatest key it sent, the sends past its records),
 * the records it may list (in), N-521's tint updates' byte (in) and count (out) and a spare, then the pose kernels' five
 * (gpuPack.c keyed_pose_diff: the quads that changed, the least and the greatest of them, the records written, and
 * E-684' blocks changed) and three spare. From GPU_KEYED_EXTRA_STALE_WORD on,
 * a bit a texture row of the statics (1024 keys) whose held words' texture words are stale (keyedExtraWords).
 */
const GPU_KEYED_EXTRA_WORDS = 16;
/** DX-ONEPATH: where the pose diff's results start among those words. */
export const GPU_KEYED_EXTRA_POSES_WORD = 8;
/** DX-ONEPATH: the word of those the keyed pack reads its records' limit from (gpuPack.c pack_keyed's extra[4]). */
const KEYED_EXTRA_LIMIT_WORD = 4;
/** N-521: the words of those where the pack reads its tint updates' byte (in) and writes their count (out). */
const KEYED_EXTRA_TINT_AT_WORD = 5;
const KEYED_EXTRA_TINT_COUNT_WORD = 6;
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
 * then the x, y, rotC, rotS and (DX-WORLD3D 1b) lift words of its four rows, one texel of each of the POSE_BLOCKS pose
 * blocks.
 */
export const GPU_KEYED_POSE_RECORD_WORDS = 4 + 4 * POSE_BLOCKS;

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
 * E-387: the block's words (gpuPack.c GB_DST to GB_DECO_N) that have a pack of `n` rows write their
 * G-buffer words into `out` (GPU_GBUF_FLOATS a draw slot), as gbufWord.js writeGbufWords writes them: from `flags`
 * (SpriteRenderer.gbufFlags; its length is the entity count), `self` (ShadowCaster.selfShadow; null or empty: none),
 * `z` (SpriteRenderer.zIndex where the painter orders by it; null or empty: no bands) and (N-505) `owner`
 * (DecorationComponent.owner, the keyed decorations' owners; null, empty or outside the memory: none). False, nothing written, when
 * the destination or the flags are missing, an array is outside the memory, the destination has no room for n slots,
 * or the zIndex column is shorter than the flags. The block goes where the general pack's parameters go, which these
 * packs do not read.
 */
function writeGbufBlock(b, out, flags, self, z, owner, n) {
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
  const owned = owner && owner.length > 0 && owner.buffer === b.buffer && owner.byteOffset !== 0;
  u32[at + 6] = owned ? owner.byteOffset : 0;
  u32[at + 7] = owned ? owner.length : 0;
  return true;
}

/**
 * E-387: the byte of the block (gpuPack.c GB_*) that has a keyed pack of `n` rows write their G-buffer words from the
 * key column, from `keyed.gbufOut`, `keyed.gbufFlags`, `keyed.gbufSelf`, `keyed.gbufZ` and `keyed.gbufOwner`
 * (writeGbufBlock's columns);
 * 0, no words, where writeGbufBlock declines them.
 */
function keyedGbufByte(b, keyed, n) {
  return writeGbufBlock(b, keyed.gbufOut, keyed.gbufFlags, keyed.gbufSelf, keyed.gbufZ, keyed.gbufOwner, n) ? b.paramsByte : 0;
}

/**
 * E-177: a split frame whose statics stay with their key, through the kernel. E-201: each drawn instance's queue row at
 * `rows` (the keyed program fetches the pose from the queue's own pose columns by that row; DX-GPUANIM phase 6: a u32,
 * row | layer << 24) and its slot (GPU_INDEXED_SLOT_FLOATS: its key's row of the statics texture, as a float; E-186: no
 * depth) at its draw slot. A sprite row's key is its entity, with GPU_KEYED_CHANGED set when the emit found
 * its statics changed since the emit before; a row without one, or with one at or past `keyed.keyBase`, takes keyBase
 * plus its slot. The changed rows and the rows without a key list their statics as updates at `keyed.updatesByte` (room
 * for capacity updates of GPU_KEYED_ROW_WORDS: the statics, then the key at GPU_KEYED_KEY_WORD); the update count goes
 * to `keyed.updates`. The queue's `key` column must be in the memory too. E-189: with `keyed.texUpdatesByte` (0 for none), a row whose key also
 * carries GPU_KEYED_TEX_ONLY goes there as a texture update (GPU_KEYED_TEX_WORDS) instead, counted in `keyed.texUpdates`.
 * E-387: with `keyed.gbufOut` and `keyed.gbufFlags` (keyedGbufByte's columns), each slot's G-buffer words go there too,
 * the words gbufWord.js writeGbufWords writes from the key column, and `keyed.gbufWritten` says whether they did. E-455:
 * `keyed.gbufChanged` says whether any slot's words differ from what its place held (always true without the words).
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
 * DX-GPUANIM phase 6: with `keyed.pieces` (the queue's pieces column written this frame), a row whose pieces byte is
 * L > 0 is L instances, layers 0 to L - 1, each with the row's key; `capacity` bounds the instances, and
 * `keyed.piecesDropped` says whether a root's did not fit (that root is not drawn).
 * @returns {number} the instances written, or -1 when this call is not one the kernel packs
 */
export function packKeyedRowsByRowWasm(b, q, ctx, rows, slots, keyed, capacity) {
  if (!b || !b.spritesKeyedRows) return -1;
  return keyedPack(b, q, ctx, rows, slots, keyed, capacity, b.spritesKeyedRows, b.spritesKeyedRowsGbuf, b.spritesKeyedRowsGbufStatics);
}

/**
 * DX-ONEPATH step 1(c): packKeyedRowsByRowWasm as pre-render runs it (preRender.packGpuSprites 'preRender'): no held
 * words, no results' words (`keyed.heldByte`, `heldTexByte`, `extraByte` and `recordLimit` unread), every row marked
 * (the emit marks the changes since the frame Pixi last drew keyed) and every row without a key listed, its updates and
 * texture updates with room for `capacity` of each. `keyed.streamChanged` and `keyed.gbufChanged` say nothing here
 * (true): the destination is a queue buffer, which held another frame's. N-719 item 2: the G-buffer words (with bands;
 * without, they ride in the statics) go once a drawn piece root, whatever its layers, the roots in draw order, so
 * `keyed.gbufOut` holds GPU_GBUF_FLOATS a row scanned, not an instance. The rest as packKeyedRowsByRowWasm.
 * @returns {number} the instances written, or -1 when this call is not one the kernel packs
 */
export function packKeyedAllByRowWasm(b, q, ctx, rows, slots, keyed, capacity) {
  if (!b || !b.spritesKeyedRowsAll) return -1;
  return keyedPack(b, q, ctx, rows, slots, keyed, capacity, b.spritesKeyedRowsAll, b.spritesKeyedRowsGbufAll,
    b.spritesKeyedRowsGbufStaticsAll, true);
}

/**
 * The keyed packs' one body (N-303 CR-18): `at` is each drawn instance's queue row (packKeyedRowsByRowWasm), `pack`
 * and `packGbuf` the kernel pair for it, without and with the G-buffer words, and
 * `packGbufStatics` the form with each slot's word in its statics updates alone (E-455 step 3). `all` (DX-ONEPATH step
 * 1(c)): the _all forms, which take no held words and no results' words.
 */
function keyedPack(b, q, ctx, at, slots, keyed, capacity, pack, packGbuf, packGbufStatics, all = false) {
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
  const depthDenom = ctx.depthDenom || 1;
  const invDepthDenom = 1 / (depthDenom > 0 ? depthDenom : 1);
  // E-387: the slots' G-buffer words too where the caller hands their columns (the kernel packs min(count, capacity):
  // N-719 item 2, the _all forms a drawn root's words, a root at most a row scanned).
  const gbufByte = keyedGbufByte(b, keyed, packed);
  const texByte = keyed.texUpdatesByte > 0 ? keyed.texUpdatesByte : 0;
  // E-455 step 3: with keyed.gbufStatics and no bands, the words ride in the slots' statics (every gbuf form writes them
  // there), none a drawn instance: keyed.gbufInStatics says so.
  const inStatics = gbufByte > 0 && keyed.gbufStatics === true && !(keyed.gbufZ && keyed.gbufZ.length > 0) && !!packGbufStatics;
  // DX-GPUANIM phase 6: the kernels expand piece roots when told.
  const pieces = keyed.pieces === true ? 1 : 0;
  // DX-ONEPATH: where the pack says whether the instance stream changed and which keys it sent (0: it says nothing, and
  // the stream counts as changed, the keys as spanning every key).
  const extraByte = !all && keyed.extraByte > 0 && keyed.extraByte + keyedExtraWords(keyed.heldKeys) * 4 <= b.buffer.byteLength
    ? keyed.extraByte : 0;
  // The records the pack may list (keyed.recordLimit; past them the frame's statics must go up densely).
  if (extraByte > 0) b.u32[(extraByte >> 2) + KEYED_EXTRA_LIMIT_WORD] = keyed.recordLimit >>> 0;
  // N-521: the tint updates' region (room for as many as the updates), where the caller has one.
  const tintByte = keyed.tintUpdatesByte > 0 && keyed.tintUpdatesByte + packed * GPU_KEYED_TINT_WORDS * 4 <= b.buffer.byteLength
    ? keyed.tintUpdatesByte : 0;
  if (extraByte > 0) b.u32[(extraByte >> 2) + KEYED_EXTRA_TINT_AT_WORD] = tintByte;
  let out = all
    ? keyedPackAll(b, q, ctx, at, slots, keyed, capacity, pack, packGbuf, packGbufStatics, table, key, indexByte, count,
      invDepthDenom, gbufByte, inStatics, texByte, marksByte, markRows, recordKeys, pieces)
    : gbufByte > 0
    ? (inStatics ? packGbufStatics : packGbuf)(table, key.byteOffset, indexByte, count, capacity | 0, invDepthDenom, at.byteOffset,
      slots.byteOffset, keyed.keyBase >>> 0, keyed.updatesByte, b.resultsByte, texByte, heldByte, marksByte, markRows,
      gbufByte, heldTexByte, recordKeys, pieces, extraByte)
    : pack(table, key.byteOffset, indexByte, count, capacity | 0, invDepthDenom, at.byteOffset,
      slots.byteOffset, keyed.keyBase >>> 0, keyed.updatesByte, b.resultsByte, texByte, heldByte, marksByte, markRows,
      heldTexByte, recordKeys, pieces, extraByte);
  // Bit 31 (a negative i32 here): a piece root's instances did not fit.
  keyed.piecesDropped = out < 0;
  if (out < 0) out &= 0x7fffffff;
  keyed.gbufWritten = gbufByte > 0 && !inStatics;
  keyed.gbufInStatics = inStatics;
  const r = b.resultsByte >> 2;
  keyed.updates = b.u32[r];
  keyed.texUpdates = keyed.texUpdatesByte > 0 ? b.u32[r + 1] : 0;
  keyed.gbufChanged = gbufByte > 0 && !inStatics ? b.u32[r + 2] !== 0 : !inStatics;
  // DX-ONEPATH: whether the instance stream changed, and the keys the frame sent (keyMin > keyMax: none).
  if (all) {
    keyed.gbufChanged = true;
    keyed.streamChanged = true;
    keyed.keyMin = 0;
    keyed.keyMax = 0;
    keyed.over = 0;
    keyed.tintUpdates = 0;
  } else if (extraByte > 0) {
    const e = extraByte >> 2;
    keyed.streamChanged = b.u32[e] !== 0;
    keyed.keyMin = b.u32[e + 1];
    keyed.keyMax = b.u32[e + 2];
    keyed.over = b.u32[e + 3];
    keyed.tintUpdates = tintByte > 0 ? b.u32[e + KEYED_EXTRA_TINT_COUNT_WORD] : 0;
  } else {
    keyed.tintUpdates = 0;
    keyed.streamChanged = true;
    keyed.keyMin = 0;
    keyed.keyMax = (keyed.heldKeys >>> 0) > 0 ? (keyed.heldKeys >>> 0) - 1 : 0;
    keyed.over = 0;
  }
  return out;
}

/** DX-ONEPATH step 1(c): keyedPack's call of an _all form (their arguments: no held words, no results' words). */
function keyedPackAll(b, q, ctx, at, slots, keyed, capacity, pack, packGbuf, packGbufStatics, table, key, indexByte, count,
  invDepthDenom, gbufByte, inStatics, texByte, marksByte, markRows, recordKeys, pieces) {
  const cap = capacity | 0;
  const keyBase = keyed.keyBase >>> 0;
  if (gbufByte > 0) {
    return (inStatics ? packGbufStatics : packGbuf)(table, key.byteOffset, indexByte, count, cap, invDepthDenom, at.byteOffset,
      slots.byteOffset, keyBase, keyed.updatesByte, b.resultsByte, texByte, marksByte, markRows, gbufByte, recordKeys, pieces);
  }
  return pack(table, key.byteOffset, indexByte, count, cap, invDepthDenom, at.byteOffset, slots.byteOffset, keyBase, keyed.updatesByte,
    b.resultsByte, texByte, marksByte, markRows, recordKeys, pieces);
}

/**
 * DX-ONEPATH: a by-row keyed frame's poses (gpuPack.c keyed_pose_diff): the queue's pose columns for its rows [0, count)
 * and their lifts (z times `poses.lift`, the camera's heightScaleY: DX-WORLD3D 1b)
 * against `poses.heldByte` (POSE_BLOCKS blocks of `poses.block` floats: what the renderer's pose texture or buffer holds), the
 * quads that differ taken into it and listed at `poses.recordsByte` (GPU_KEYED_POSE_RECORD_WORDS u32 each) while fewer
 * than `limit` went there. Sets `poses.changed` (the quads that changed), `poses.quadMin` and `poses.quadMax` (the least
 * and the greatest of them) and `poses.written` (the records written). False, nothing compared, when the queue's pose
 * columns or the regions are not in the memory.
 * @param {object} b
 * @param {object} q
 * @param {number} count
 * @param {{ heldByte: number, block: number, recordsByte: number, recordCap: number, outByte: number, lift: number }} poses
 * @param {number} limit
 * @param {boolean} [flat] N-536: no row has a z and the held lifts are zeros (keyed_pose_diff_flat: the lift block neither
 *   compared nor written, a record's lift words zeros)
 * @returns {boolean}
 */
export function keyedPoseDiffWasm(b, q, count, poses, limit, flat = false) {
  if (!b || !b.keyedPoseDiff || !q) return false;
  const block = poses.block >>> 0;
  if (block === 0 || (block & 3) !== 0 || !(poses.heldByte > 0) || !(poses.recordsByte > 0) || !(poses.outByte > 0)) return false;
  const bytes = b.buffer.byteLength;
  if (poses.heldByte + block * 4 * POSE_BLOCKS > bytes || poses.recordsByte + (poses.recordCap >>> 0) * GPU_KEYED_POSE_RECORD_WORDS * 4 > bytes
    || poses.outByte + POSE_OUT_WORDS * 4 > bytes) return false;
  const table = tableFor(b, q);
  if (table < 0) return false;
  const lim = Math.min(limit >>> 0, poses.recordCap >>> 0);
  if (flat) b.keyedPoseDiffFlat(table, count >>> 0, poses.heldByte, block, poses.recordsByte, lim, poses.outByte);
  else b.keyedPoseDiff(table, count >>> 0, poses.heldByte, block, poses.recordsByte, lim, poses.outByte, poses.lift);
  readPoseOut(b, poses);
  return true;
}

/** The pose kernels' out words (gpuPack.c): changed quads, the least and the greatest, records, the blocks changed. */
const POSE_OUT_WORDS = 5;

function readPoseOut(b, poses) {
  const o = poses.outByte >> 2;
  poses.changed = b.u32[o];
  poses.quadMin = b.u32[o + 1];
  poses.quadMax = b.u32[o + 2];
  poses.written = b.u32[o + 3];
  poses.blocks = b.u32[o + 4];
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
 * `flat` (N-536): the lift block left as it is (keyed_pose_take_flat).
 * @returns {boolean}
 */
export function keyedPoseTakeWasm(b, q, count, poses, flat = false) {
  if (!b || !b.keyedPoseTake || !q) return false;
  const block = poses.block >>> 0;
  if (block === 0 || (block & 3) !== 0 || !(poses.heldByte > 0) || !(poses.outByte > 0)) return false;
  if (poses.heldByte + block * 4 * POSE_BLOCKS > b.buffer.byteLength || poses.outByte + POSE_OUT_WORDS * 4 > b.buffer.byteLength) return false;
  const table = tableFor(b, q);
  if (table < 0) return false;
  if (flat) b.keyedPoseTakeFlat(table, count >>> 0, poses.heldByte, block, poses.outByte);
  else b.keyedPoseTake(table, count >>> 0, poses.heldByte, block, poses.outByte, poses.lift);
  readPoseOut(b, poses);
  return true;
}

/**
 * E-684: pose block `block` (0 to 3: x, y, rotC, rotS; never the lift) of the queue's rows [0, count) alone, against
 * the held block (gpuPack.c pose_block_diff: its quads that differ taken into it, no records), or with `take` copied into
 * it as it is (pose_block_take: every quad reported). Sets `poses.changed`, `quadMin`, `quadMax`, `written` (0) and
 * `blocks` (the block's bit where any changed). False, nothing done, as keyedPoseDiffWasm declines.
 * @param {object} b
 * @param {object} q
 * @param {number} block
 * @param {number} count
 * @param {{ heldByte: number, block: number, outByte: number }} poses
 * @param {boolean} take
 * @returns {boolean}
 */
export function poseBlockWasm(b, q, block, count, poses, take) {
  if (!b || !b.poseBlockDiff || !q || !((block >>> 0) < POSE_BLOCKS - 1)) return false;
  const size = poses.block >>> 0;
  if (size === 0 || (size & 3) !== 0 || !(poses.heldByte > 0) || !(poses.outByte > 0)) return false;
  if (poses.heldByte + size * 4 * POSE_BLOCKS > b.buffer.byteLength || poses.outByte + POSE_OUT_WORDS * 4 > b.buffer.byteLength) return false;
  const table = tableFor(b, q);
  if (table < 0) return false;
  if (take) b.poseBlockTake(table, block >>> 0, count >>> 0, poses.heldByte, size, poses.outByte);
  else b.poseBlockDiff(table, block >>> 0, count >>> 0, poses.heldByte, size, poses.outByte);
  readPoseOut(b, poses);
  return true;
}

/**
 * N-536: whether any of the queue's rows [0, count) has a z (gpuPack.c pose_z_any: any bit set, a -0 too). True when the
 * kernel or the queue's columns are not there: the caller then compares and sends the lifts as always.
 * @param {object} b
 * @param {object} q
 * @param {number} count
 * @returns {boolean}
 */
export function poseZAnyWasm(b, q, count) {
  if (!b || !b.poseZAny || !q) return true;
  const table = tableFor(b, q);
  if (table < 0) return true;
  return b.poseZAny(table, count >>> 0) !== 0;
}

/**
 * E-372: the sun frames' block's words (gpuPack.c KS_*), the first of the region's (keyedSunViews' `block`). DX-ONEPATH
 * 4b: DirectionalSprite's aimX, aimY, facingFrom and facing last, for the frames the uniform path does not give.
 */
// LW-6: TYPES and ENTITIES (the collector's row types and entities) are no longer written: the kernel takes a row's type
// from the queue's type column and a sprite row's entity from its key (gpuPack.c leaves the two words unread).
const KEYED_SUN = Object.freeze({
  TYPES: 0, ENTITIES: 1, ENTITY_COUNT: 2, ACTIVE: 3, MODE: 4, DIRECTION: 5, ANIMATION: 6, CASTS: 7, ORIENT: 8, KIND: 9,
  SHEET: 10, FRAME: 11, SHEETS: 12, LIST: 13, LIST_CAP: 14, AIM_X: 15, AIM_Y: 16, FACING_FROM: 17, FACING: 18,
  // DX-ONEPATH decision 2: the sheet table's descriptors (a sheet id past them has none).
  SHEET_COUNT: 19,
  // ShadowCaster's view (0: none): a caster whose view for the sun is fromCamera casts the frame drawn.
  VIEW: 20,
});
/**
 * E-372: a sheet descriptor's words (gpuPack.c SF_*): flags, the direction count, groups, the frames axis (maxFrames),
 * a fixed card's direction (front), the bytes of a uniform table's frames for the sun's turn (frameOf) and of the frames
 * by absolute direction (frameAt); and its flags: a table, uniform (frameOf copied), its sheet casts its solid for the
 * sun.
 */
export const KEYED_SUN_SHEET = Object.freeze({
  FLAGS: 0, COUNT: 1, GROUPS: 2, MAX_FRAMES: 3, FRONT: 4, FRAME_OF: 5, FRAME_AT: 6, LAMP_GEO: 7,
  // DX-ONEPATH item 4: the byte of the table's fixed-card axis codes by direction (an i32 each; syncKeyedSunTables).
  AXES: 8,
  // DX-ONEPATH 4b: the byte of the table's angles (f64), the sun's turn on its floor (an f64 in two words, written each
  // call), the turn frameOf was resolved for (frameShift) and the byte of its start, step, facingScaleY and floorRatio
  // (f64): the frames the uniform path does not give (gpuPack.c sun_frame_cold, lamp_frame_cold).
  ANGLES: 9, TURN: 10, SHIFT: 12, DOUBLES: 13,
});
export const KEYED_SUN_TABLE = 1;
export const KEYED_SUN_UNIFORM = 2;
export const KEYED_SUN_SOLID = 4;
/**
 * E-393: the sheet stands on a contact (its casters left to it cast their solid for the lamps; DX-ONEPATH 4b: its sun
 * frames carry their turn, N-297), and the table's border geometry for the lamps' turn is in the pool (lampTurnGeometry's
 * lampGeo, its byte at LAMP_GEO; doubles).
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
 * the memory, an entity column shorter than `sun.active` (or, for the facing columns and the directions, u16, of another
 * element size). LW-6: the rows' types and entities come from the queue itself (its type column, a row's masked key).
 */
function keyedSunByte(b, sun) {
  const region = b.keyedSun;
  if (region === null) return 0;
  const buf = b.buffer;
  if (!sun.active) return 0;
  const n = sun.active.length;
  if (!kernelColumn(sun.active, buf, n) || !kernelColumn(sun.mode, buf, n) || !lampColumn(sun.dirs, buf, n, 2)
    || !lampColumn(sun.anims, buf, n, 2) || !lampColumn(sun.sheets, buf, n, 2)) return 0;
  if (!facingColumns(sun, buf, n)) return 0;
  if (sun.casts !== null && !kernelColumn(sun.casts, buf, n)) return 0;
  if (sun.orients !== null && !kernelColumn(sun.orients, buf, n)) return 0;
  if (sun.kinds !== null && !kernelColumn(sun.kinds, buf, n)) return 0;
  if (sun.frames !== null && !kernelColumn(sun.frames, buf, n)) return 0;
  const views = sun.views ?? null;
  if (views !== null && !kernelColumn(views, buf, n)) return 0;
  const B = region.block;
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
  B[KEYED_SUN.SHEET_COUNT] = region.sheetCount;
  B[KEYED_SUN.LIST] = region.listByte;
  B[KEYED_SUN.LIST_CAP] = region.listCap;
  B[KEYED_SUN.AIM_X] = sun.aimX.byteOffset;
  B[KEYED_SUN.AIM_Y] = sun.aimY.byteOffset;
  B[KEYED_SUN.FACING_FROM] = sun.facingFrom.byteOffset;
  B[KEYED_SUN.FACING] = sun.facing.byteOffset;
  B[KEYED_SUN.VIEW] = views !== null ? views.byteOffset : 0;
  return region.byte;
}

/**
 * DX-ONEPATH 4b: whether `cols` holds DirectionalSprite's facing columns where the kernels read them (aimX, aimY and
 * facing f32, facingFrom u8; `n` entities at least): sunFrameDirection's facing, for the frames the uniform path does
 * not give.
 */
function facingColumns(cols, buffer, n) {
  return lampColumn(cols.aimX, buffer, n, 4) && lampColumn(cols.aimY, buffer, n, 4)
    && lampColumn(cols.facingFrom, buffer, n, 1) && lampColumn(cols.facing, buffer, n, 4);
}

/**
 * E-192: keyed caster rows (GPU_KEYED_CASTER_FLOATS: x, y, the key as a float, the frame a light sees, shadowH, offX,
 * offY) for the casters of the queue's first `count` rows (shadowH above 0, not a glow: the test of
 * compactShadowCasterIndices, tests/reference/gpuPackJs.mjs, in the queue's order), at most `capacity`. -1 when the
 * call is not one the kernel takes or a caster has no key below `keyBase` (pre-render's frame then keeps the last
 * frame's shadows).
 * E-372: with `sun` (null: none), each row's sun frame in its fourth float too (tests/helpers/castFrameOracle.mjs
 * sunFrameFor gives the same),
 * from the sun frames' region (b.keyedSun, its tables brought to this turn by syncKeyedSunTables) and `sun`'s columns:
 * DirectionalSprite's `active`, `mode`, `dirs` (directionIndex)
 * and `anims` (animation), ShadowCaster's `casts` (active), `orients` and `kinds` (sunKind), SpriteRenderer's `sheets`
 * (spritesheetId) and the entities' `frames` (null for none of the last four); DX-ONEPATH 4b: and DirectionalSprite's
 * `aimX`, `aimY`, `facingFrom` and `facing`. It sets `sun.framed`, whether the kernel wrote them (else every row keeps
 * 0). DX-ONEPATH decision 1: every row's (the region holds every sheet's frames; b.keyedSun.list is the kernel's own
 * scratch for the rows the uniform path does not give).
 * E-331: with `scan` (shadowStampClient.js stampScanTarget, in the same memory) the kernel also writes the rows' x and y
 * and their bounds there for the shadow stamp; capacity must not pass what it holds.
 * DX-ONEPATH item 4: with `ways` (casterWaysBlock's columns and list; null: none), each caster's record (ShadowCaster's
 * ways) held by entity in b.casterWays and, when it moved after `ways.since`, listed in `ways.updates`; `ways.updated` says
 * how many (-1 when the kernel could work out none: no region, a column it cannot read; the rows are written all the
 * same).
 * @param {{ xByte: number, yByte: number, boundsByte: number, maxSun: number }|null} [scan]
 * @returns {number} the rows written, or -1
 */
export function packKeyedCastersScanWasm(b, q, count, dst, keyBase, capacity, sun = null, scan = null, ways = null) {
  if (!b || !b.castersKeyedScan || !q || !dst) return -1;
  const key = q.key;
  if (!key || key.buffer !== b.buffer || dst.buffer !== b.buffer || !q.shadowH || q.shadowH.buffer !== b.buffer) return -1;
  const type = q.type;
  if (type && type.buffer !== b.buffer) return -1;
  const table = tableFor(b, q);
  if (table < 0) return -1;
  if (scan !== null && (capacity >>> 0) > (scan.maxSun >>> 0)) throw new Error('gpuPack: the caster scan outruns the stamp\'s x and y');
  const sunAt = sun !== null ? keyedSunByte(b, sun) : 0;
  const waysAt = ways !== null ? casterWaysByte(b, ways) : 0;
  const out = scan !== null
    ? b.castersKeyedScanXy(table, key.byteOffset, type ? type.byteOffset : 0, count >>> 0, capacity >>> 0,
      dst.byteOffset, keyBase >>> 0, sunAt, scan.xByte >>> 0, scan.yByte >>> 0, scan.boundsByte >>> 0, waysAt)
    : b.castersKeyedScan(table, key.byteOffset, type ? type.byteOffset : 0, count >>> 0, capacity >>> 0,
      dst.byteOffset, keyBase >>> 0, sunAt, waysAt);
  if (sun !== null) sun.framed = sunAt > 0;
  if (ways !== null) {
    ways.updated = waysAt === 0 ? -1 : out !== 0xffffffff ? b.casterWays.block[CASTER_WAYS.UPDATED] : 0;
  }
  return out === 0xffffffff ? -1 : out;
}

/**
 * DX-ONEPATH item 4: the caster ways' block (gpuPack.c CW_*) for `ways`' columns, written in the region's first words: the
 * region's byte for the kernel, or 0 (no record worked out) when there is no region or the kernel cannot read a column.
 * `ways`: ShadowCaster's `active`, `sunKind`, `lampKind`, `orient`, `opacity`, `baseRadius`, `textureId`, `textureScaleX`,
 * `textureScaleY`, `textureAnchorX` and `textureAnchorY`; DirectionalSprite's `dsActive`, `dsFacing` and `dsDirection` and
 * SpriteRenderer's `sheets` (null for none); `sheetsByte` the sun frames' sheet table synced this call (0: none) and
 * `sheetCount` its descriptors; the frame
 * and `since` (the frame whose ways Pixi last took, 0 for none), the list (`updates`, a u32 view, GPU_CASTER_WAY_UPDATE_WORDS
 * an update), and `defaults` (true: every record worked out as the default, the way back when no caster asks for one).
 */
function casterWaysByte(b, ways) {
  const region = b.casterWays;
  if (region === null || !ways.active) return 0;
  const buf = b.buffer;
  const n = ways.active.length < region.entities ? ways.active.length : region.entities;
  for (const c of CASTER_WAY_COLUMNS) if (!kernelColumn(ways[c], buf, n)) return 0;
  const dsN = ways.dsActive ? ways.dsActive.length : 0;
  const ds = dsN > 0 && kernelColumn(ways.dsActive, buf, dsN) && kernelColumn(ways.dsFacing, buf, dsN)
    && lampColumn(ways.dsDirection, buf, dsN, 2);
  const sheets = ways.sheets !== null && lampColumn(ways.sheets, buf, n, 2);
  const up = ways.updates;
  if (!up || up.buffer !== buf) return 0;
  const B = region.block;
  B[CASTER_WAYS.ENTITIES] = n;
  B[CASTER_WAYS.ACTIVE] = ways.active.byteOffset;
  B[CASTER_WAYS.SUN_KIND] = ways.sunKind.byteOffset;
  B[CASTER_WAYS.LAMP_KIND] = ways.lampKind.byteOffset;
  B[CASTER_WAYS.ORIENT] = ways.orient.byteOffset;
  B[CASTER_WAYS.OPACITY] = ways.opacity.byteOffset;
  B[CASTER_WAYS.BASE_RADIUS] = ways.baseRadius.byteOffset;
  B[CASTER_WAYS.TEXTURE] = ways.textureId.byteOffset;
  B[CASTER_WAYS.TEX_SCALE_X] = ways.textureScaleX.byteOffset;
  B[CASTER_WAYS.TEX_SCALE_Y] = ways.textureScaleY.byteOffset;
  B[CASTER_WAYS.TEX_ANCHOR_X] = ways.textureAnchorX.byteOffset;
  B[CASTER_WAYS.TEX_ANCHOR_Y] = ways.textureAnchorY.byteOffset;
  B[CASTER_WAYS.DS_COUNT] = ds ? dsN : 0;
  B[CASTER_WAYS.DS_ACTIVE] = ds ? ways.dsActive.byteOffset : 0;
  B[CASTER_WAYS.DS_FACING] = ds ? ways.dsFacing.byteOffset : 0;
  B[CASTER_WAYS.DS_DIRECTION] = ds ? ways.dsDirection.byteOffset : 0;
  B[CASTER_WAYS.SHEET] = sheets ? ways.sheets.byteOffset : 0;
  B[CASTER_WAYS.SHEETS] = sheets ? ways.sheetsByte >>> 0 : 0;
  B[CASTER_WAYS.SHEET_COUNT] = sheets && ways.sheetsByte > 0 ? ways.sheetCount >>> 0 : 0;
  // DX-LATHE: the lathes' alpha cut, where the column is in the kernel's memory (a scene without it: no cut).
  B[CASTER_WAYS.ALPHA_CUT] = kernelColumn(ways.latheAlphaCut, buf, n) ? ways.latheAlphaCut.byteOffset : 0;
  B[CASTER_WAYS.VIEW] = kernelColumn(ways.view, buf, n) ? ways.view.byteOffset : 0;
  B[CASTER_WAYS.HELD] = region.heldByte;
  B[CASTER_WAYS.CHANGED] = region.changedByte;
  B[CASTER_WAYS.SET_BITS] = region.setBitsByte;
  B[CASTER_WAYS.DEFAULTS] = ways.defaults === true ? 1 : 0;
  B[CASTER_WAYS.FRAME] = ways.frame >>> 0;
  B[CASTER_WAYS.SINCE] = ways.since >>> 0;
  B[CASTER_WAYS.UPDATES] = up.byteOffset;
  B[CASTER_WAYS.UPDATE_CAP] = (up.length / GPU_CASTER_WAY_UPDATE_WORDS) >>> 0;
  B[CASTER_WAYS.UPDATED] = 0;
  return region.byte;
}

/** DX-ONEPATH item 4: ShadowCaster's columns casterWaysByte needs, each `active`'s length at least. */
const CASTER_WAY_COLUMNS = [
  'active', 'sunKind', 'lampKind', 'orient', 'opacity', 'baseRadius', 'textureId', 'textureScaleX', 'textureScaleY',
  'textureAnchorX', 'textureAnchorY',
];

/** E-393: the lamps' frames' block's words (gpuPack.c LF_*: keyedSunViews' `lampBlock`). */
const LAMP_FRAMES = Object.freeze({
  ACTIVE: 0, MODE: 1, DIRECTION: 2, ANIMATION: 3, ORIENT: 4, KIND: 5, SHEET: 6, FRAME: 7, ENTITY_COUNT: 8, SHEETS: 9,
  LIGHTS: 10, LIST: 11, LIST_CAP: 12, QUARTER: 13, AIM_X: 14, AIM_Y: 15, FACING_FROM: 16, FACING: 17,
  // DX-ONEPATH decision 2: the sheet table's descriptors (a sheet id past them has none).
  SHEET_COUNT: 18,
  // ShadowCaster's view (0: none): a caster whose view for the lamps is fromCamera casts the frame drawn.
  VIEW: 19,
});
/** E-393: the cos then the sin of -q quarter turns (q = 0 to 3), exact. */
const LAMP_QUARTER = Float64Array.of(1, 0, -1, 0, 0, 1, 0, -1);

/** E-393: whether column v is one the kernel reads at its byte, `bytes` an element: kernelColumn, its element's size too. */
function lampColumn(v, buffer, min, bytes) {
  return kernelColumn(v, buffer, min) && v.BYTES_PER_ELEMENT === bytes;
}

/**
 * E-393: the lamps' frames of `stampN` keyed stamp rows (`rows`, GPU_KEYED_STAMP_FLOATS each) through the kernel
 * (gpuPack.c lamp_frames; tests/helpers/castFrameOracle.mjs applyKeyedLampFramesInto writes the same), from the sun
 * frames' region (its sheet table brought to
 * `cols`' tables by syncKeyedSunTables). `lightIdx` (u16) names each row's light in `lights`, whose first `lightCount` (at
 * most the light table's lightCap: lighting's maxShadowCastingLights, DX-ONEPATH decision 1) go into the light table (x, y, id; none for a missing one); `cols` holds the columns, as
 * _applyLampFrames binds them: DirectionalSprite's `active`, `mode`, `dirs` (directionIndex) and `anims` (animation),
 * SpriteRenderer's `sheets` (spritesheetId), ShadowCaster's `orients` and `kinds` (lampKind) and the entities' `frames`
 * (null for none of the last three); DX-ONEPATH 4b: and DirectionalSprite's `aimX`, `aimY`, `facingFrom` and `facing`.
 * DX-ONEPATH decision 1: the kernel writes every row (a light index past the first `lightCount` is no light; an entity
 * float read as JS's `| 0` reads it). False, nothing written, when the call is not one the kernel takes: no region or
 * kernel, the rows or the light index outside the memory, a column outside it, of another element size or shorter than
 * `cols.active`.
 * @returns {boolean}
 */
export function lampFramesWasm(b, rows, stampN, lightIdx, lights, lightCount, invG, cols) {
  const region = b ? b.keyedSun : null;
  if (region === null || !b.lampFrames || !rows || !lightIdx || !cols.active) return false;
  const buf = b.buffer;
  const n = stampN >>> 0;
  if (rows.buffer !== buf || rows.length < n * GPU_KEYED_STAMP_FLOATS || !lampColumn(lightIdx, buf, n, 2)) return false;
  const entities = cols.active.length;
  if (!lampColumn(cols.active, buf, entities, 1) || !lampColumn(cols.mode, buf, entities, 1)
    || !lampColumn(cols.dirs, buf, entities, 2) || !lampColumn(cols.anims, buf, entities, 2)
    || !lampColumn(cols.sheets, buf, entities, 2)) return false;
  if (cols.orients !== null && !lampColumn(cols.orients, buf, entities, 1)) return false;
  if (cols.kinds !== null && !lampColumn(cols.kinds, buf, entities, 1)) return false;
  if (cols.frames !== null && !lampColumn(cols.frames, buf, entities, 2)) return false;
  const views = cols.views ?? null;
  if (views !== null && !lampColumn(views, buf, entities, 1)) return false;
  if (!facingColumns(cols, buf, entities)) return false;
  let m = lightCount | 0;
  if (m > lights.length) m = lights.length;
  if (m > region.lightCap) m = region.lightCap;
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
  B[LAMP_FRAMES.SHEET_COUNT] = region.sheetCount;
  B[LAMP_FRAMES.LIGHTS] = region.lightsByte;
  B[LAMP_FRAMES.LIST] = region.listByte;
  B[LAMP_FRAMES.LIST_CAP] = region.list.length;
  region.quarter.set(LAMP_QUARTER);
  B[LAMP_FRAMES.QUARTER] = region.quarterByte;
  B[LAMP_FRAMES.AIM_X] = cols.aimX.byteOffset;
  B[LAMP_FRAMES.AIM_Y] = cols.aimY.byteOffset;
  B[LAMP_FRAMES.FACING_FROM] = cols.facingFrom.byteOffset;
  B[LAMP_FRAMES.FACING] = cols.facing.byteOffset;
  B[LAMP_FRAMES.VIEW] = views !== null ? views.byteOffset : 0;
  b.lampFrames(rows.byteOffset, n, lightIdx.byteOffset, m, invG, region.lampByte);
  return true;
}
