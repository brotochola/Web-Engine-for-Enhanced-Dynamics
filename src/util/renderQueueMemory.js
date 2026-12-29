// The render-queue memory (E-76 W9): the render queue's and the GPU queue's two buffers each, as
// regions of one shared WebAssembly.Memory, with the pack kernel's scratch after them. Pre-render
// writes the queue and packs it there (gpuPack.wasm reads the rows where they were written); Pixi
// views both queues at the regions' byte offsets, as it views plain SharedArrayBuffers at 0.
// E-112 (W4a): with an emit spec it also holds the SpriteRenderer, ShadowCaster and DecorationComponent
// blocks and pre-render's emit state, so the emit kernel reads every column where the scene keeps it.
// E-114 (W23): with a stamp spec, the shadow stamp's scratch and light table.
// W10: with a painter spec, the painter sort's state of the worker that sorts (pre-render's, Pixi's, or both).
// W27: with emit.adobe, the AdobeAnimComponent block, the collector's pose stash and the Adobe assets' tables.
// E-372: with emit.directionalBytes, the DirectionalSprite block and pre-render's sun frames' region (withSunFrameRegions).
// DX-ONEPATH item 4: with emit.casterWays, pre-render's caster ways (withCasterWaysRegion).
// LW-3: with stamp.lightSlotBytes, the two light slots that hold the shadow rows and their state line (withLightSlotRegions).

import {
  alignToLine, EMIT_KEYED_RECORD_BYTES, painterStateLayout, RAY_TABLE_BYTES, renderQueueMemoryRegions,
  WASM_PAGE_BYTES,
} from './wasmMemoryMap.js';
import {
  casterWaysRegionBytes, GPU_KEYED_HELD_TEX_WORDS, GPU_KEYED_POSE_RECORD_WORDS, keyedExtraWords, keyedMarksBytes, keyedSunRegionBytes,
} from '../render/gpuPackClient.js';
import { POSE_BLOCKS, gpuIndexedStaticRows } from '../render/gpuQueueLayout.js';
import { LIGHT_STATE_WORDS } from '../render/lightSlots.js';
import { poseBlockFloats } from '../render/spriteIndexed.js';
import { fillOffsets } from '../core/liveListLayout.js';
import { GPU_PACK_COLUMNS } from '../wasm/kernelTables.js';

// The module's import accepts up to 32768 pages (2 GB): wasm/modules.json maxMemoryPages.
const WASM_MAX_PAGES = 32768;

/** Column tables the pack keeps: the two queue buffers, with room to spare. */
export const GPU_PACK_TABLE_SLOTS = 4;
/** LW-6: the lighting worker's column tables for the pack kernel: one for each render-queue slot it reads. */
export const LIGHT_PACK_TABLE_SLOTS = 2;
/** LW-6: its pack results (bindGpuPack's results and params: 144 bytes, as pre-render's packResults). */
export const LIGHT_PACK_RESULTS_BYTES = 144;

/**
 * E-372: with emit.directionalBytes (the scene has DirectionalSprite), renderQueueMemoryRegions' regions and after them
 * DirectionalSprite's block (Component.initializeArrays at the region's byte, in every worker and on the main thread, as
 * the emit's component blocks) and the sun frames' region (gpuPackClient.js keyedSunViews; LW-6: the lighting worker's), where the keyed caster
 * scan reads the DirectionalSprite columns and the sun frames' tables. Laid past the others, whose places they leave as
 * they are, each on a line as layoutRegions lays them. DX-ONEPATH decision 1: the region's light table holds
 * emit.keyedSunLights lights (lighting's maxShadowCastingLights) and, with emit.keyedSunPoolWords 0 or more (the words
 * the scene's direction tables take, known before a memory of the engine's own is made), the pool at its end; -1: the
 * pool goes in a block of Box2D's memory of its own once the atlas is in (sceneWorkerBootstrap.js placeKeyedSunPool).
 * @param {{ regions: Record<string, { byte: number, bytes: number, owner: string }>, bytes: number, pages: number }} map
 *   renderQueueMemoryRegions' layout (its bytes end on a line)
 */
function withSunFrameRegions(map, emit) {
  const bytes = emit ? emit.directionalBytes | 0 : 0;
  if (bytes <= 0) return map;
  const directionalByte = alignToLine(map.bytes);
  const sunByte = alignToLine(directionalByte + bytes);
  const sunBytes = keyedSunRegionBytes(emit.keyedSunLights | 0, emit.keyedSunPoolWords | 0);
  const end = alignToLine(sunByte + sunBytes);
  return {
    regions: {
      ...map.regions,
      directionalSprite: { byte: directionalByte, bytes, owner: 'every worker (DirectionalSprite)' },
      keyedSun: { byte: sunByte, bytes: sunBytes, owner: 'lighting worker' },
    },
    bytes: end,
    pages: Math.max(1, Math.ceil(end / WASM_PAGE_BYTES)),
  };
}

/**
 * E-193: with keyed frames (`pixiExtra.keyRows`), the layout `map` (withSunFrameRegions') and after every region of
 * it the keyed pack's marks (pixiKeyMarks, a bit a queue row of `rows`: gpuPackClient.js keyedMarksBytes), so no other
 * region moves for them (laid among Pixi's regions, they moved every region after those by their size, pre-render's
 * collect blocks among them). An empty region at the map's end otherwise.
 * @param {{ regions: Record<string, { byte: number, bytes: number, owner: string }>, bytes: number, pages: number }} map
 */
function withKeyedMarksRegion(map, pixiExtra, rows) {
  const bytes = pixiExtra && (pixiExtra.keyRows | 0) > 0 ? keyedMarksBytes(rows) : 0;
  const byte = alignToLine(map.bytes);
  const end = bytes > 0 ? alignToLine(byte + bytes) : map.bytes;
  return {
    regions: { ...map.regions, pixiKeyMarks: { byte, bytes, owner: 'Pixi' } },
    bytes: end,
    pages: Math.max(1, Math.ceil(end / WASM_PAGE_BYTES)),
  };
}

/**
 * E-361: with keyed frames (`pixiExtra.keyRows`), the layout `map` (withKeyedMarksRegion's) and after every region of it
 * the keyed pack's held texture words (pixiKeyHeldTex, a u32 a key of the held words' keyRows: the texture word the
 * statics hold, apart from the held words), so no other region moves for them. An empty region at the map's end
 * otherwise.
 * @param {{ regions: Record<string, { byte: number, bytes: number, owner: string }>, bytes: number, pages: number }} map
 */
function withKeyedHeldTexRegion(map, pixiExtra) {
  // DX-GPUANIM phase 4: two words a key (words 6 and 4, the texture's or the animation record's).
  const bytes = pixiExtra && (pixiExtra.keyRows | 0) > 0 ? (pixiExtra.keyRows | 0) * 4 * GPU_KEYED_HELD_TEX_WORDS : 0;
  const byte = alignToLine(map.bytes);
  const end = bytes > 0 ? alignToLine(byte + bytes) : map.bytes;
  return {
    regions: { ...map.regions, pixiKeyHeldTex: { byte, bytes, owner: 'Pixi' } },
    bytes: end,
    pages: Math.max(1, Math.ceil(end / WASM_PAGE_BYTES)),
  };
}

/**
 * DX-ONEPATH: with keyed frames (`pixiExtra.keyRows`), the layout `map` (withKeyedHeldTexRegion's) and after every region
 * of it the regions of the keyed frames drawn by queue row that send their poses as they change: the poses the renderer
 * holds (pixiKeyPoses: the queue's pose columns and lifts as POSE_BLOCKS blocks of poseBlockFloats(rows) floats, spriteIndexed.js), the
 * pose diff's records (pixiKeyPoseRecords: a quad of rows each, GPU_KEYED_POSE_RECORD_WORDS u32, room for every quad of
 * `rows`) and the keyed pack's and the pose diff's results with the statics' stale rows (pixiKeyExtra,
 * keyedExtraWords(keyRows) u32), so no other region moves for them. Empty regions at the map's end otherwise. N-704:
 * `rows` is the queue's rows, which the entity batch sizes its pose block by (its instances fetch their pose by queue
 * row: a piece character's layers share its row's).
 * @param {{ regions: Record<string, { byte: number, bytes: number, owner: string }>, bytes: number, pages: number }} map
 */
function withKeyedPoseRegions(map, pixiExtra, rows) {
  const on = !!pixiExtra && (pixiExtra.keyRows | 0) > 0;
  const posesBytes = on ? poseBlockFloats(rows) * 4 * POSE_BLOCKS : 0;
  const recordsBytes = on ? keyedPoseRecordCap(rows) * GPU_KEYED_POSE_RECORD_WORDS * 4 : 0;
  const extraBytes = on ? keyedExtraWords(pixiExtra.keyRows) * 4 : 0;
  const posesByte = alignToLine(map.bytes);
  const recordsByte = alignToLine(posesByte + posesBytes);
  const extraByte = alignToLine(recordsByte + recordsBytes);
  const end = on ? alignToLine(extraByte + extraBytes) : map.bytes;
  return {
    regions: {
      ...map.regions,
      pixiKeyPoses: { byte: posesByte, bytes: posesBytes, owner: 'Pixi' },
      pixiKeyPoseRecords: { byte: recordsByte, bytes: recordsBytes, owner: 'Pixi' },
      pixiKeyExtra: { byte: extraByte, bytes: extraBytes, owner: 'Pixi' },
    },
    bytes: end,
    pages: Math.max(1, Math.ceil(end / WASM_PAGE_BYTES)),
  };
}

/**
 * DX-ONEPATH item 4: with emit.casterWays (the scene's entities, in a keyed scene whose shadows are on and which pools
 * ShadowCaster), the layout `map` (withKeyedPoseRegions') and after every region of it the caster ways (LW-6: the lighting worker's)
 * (gpuPackClient.js casterWaysViews: the keyed caster scan's block, the records it holds by entity and the frames they
 * moved in), so no other region moves for them. An empty region at the map's end otherwise.
 * @param {{ regions: Record<string, { byte: number, bytes: number, owner: string }>, bytes: number, pages: number }} map
 */
function withCasterWaysRegion(map, emit) {
  const bytes = emit ? casterWaysRegionBytes(emit.casterWays | 0) : 0;
  const byte = alignToLine(map.bytes);
  const end = bytes > 0 ? alignToLine(byte + bytes) : map.bytes;
  return {
    regions: { ...map.regions, casterWays: { byte, bytes, owner: 'lighting worker' } },
    bytes: end,
    pages: Math.max(1, Math.ceil(end / WASM_PAGE_BYTES)),
  };
}

/**
 * DX-ONEPATH decision 2: with emit.textureBytes 0 or more (the bytes of the scene's texture tables, wasmMemoryMap.js
 * emitTextureTablesLayout, known when the atlas was in before the memory was made), the layout `map` and after every
 * region of it the emit's texture tables, so no other region moves for them; -1 (Box2D's block, made before the atlas):
 * no region, the tables go in a block of their own once the atlas is in (sceneWorkerBootstrap.js placeEmitTextures).
 * @param {{ regions: Record<string, { byte: number, bytes: number, owner: string }>, bytes: number, pages: number }} map
 */
function withEmitTextureRegion(map, emit) {
  if (!emit || !(emit.textureBytes >= 0)) return map;
  const bytes = emit.textureBytes | 0;
  const byte = alignToLine(map.bytes);
  const end = bytes > 0 ? alignToLine(byte + bytes) : map.bytes;
  return {
    regions: { ...map.regions, emitTextures: { byte, bytes, owner: 'pre-render' } },
    bytes: end,
    pages: Math.max(1, Math.ceil(end / WASM_PAGE_BYTES)),
  };
}

/**
 * N-719: with emit.pixiOpaqueTableFloats above 0 (a keyed scene whose atlas was in before the memory was made: the floats
 * of the opaque pass's frame tables, gpuPackClient.js opaqueTablesFloats of its textureIds), the layout `map`
 * (withEmitTextureRegion's) and after every region of it those tables (pixiOpaqueTables), so no other region moves for
 * them; -1 (Box2D's block, made before the atlas): no region, the tables go in a block of their own once the atlas is in
 * (sceneWorkerBootstrap.js placeOpaqueTables). They took 7 floats a sprite instance in Pixi's shared rows before
 * (E-479), which an atlas of more frames than 5.6 an instance did not fit (the opaque pass was then off).
 * @param {{ regions: Record<string, { byte: number, bytes: number, owner: string }>, bytes: number, pages: number }} map
 */
function withOpaqueTablesRegion(map, emit) {
  const floats = emit ? emit.pixiOpaqueTableFloats | 0 : 0;
  if (floats <= 0) return map;
  const byte = alignToLine(map.bytes);
  const end = alignToLine(byte + floats * 4);
  return {
    regions: { ...map.regions, pixiOpaqueTables: { byte, bytes: floats * 4, owner: 'Pixi (the opaque pass)' } },
    bytes: end,
    pages: Math.max(1, Math.ceil(end / WASM_PAGE_BYTES)),
  };
}

/**
 * E-607: with the collect's columns, the layout `map` (withOpaqueTablesRegion's) and after every region of it the
 * ray casts' column table and the workers' lanes (rayTable, rayClient.js), so no other region moves for them.
 * @param {{ regions: Record<string, { byte: number, bytes: number, owner: string }>, bytes: number, pages: number }} map
 */
function withRayTableRegion(map, collect) {
  if (!collect) return map;
  const byte = alignToLine(map.bytes);
  const end = alignToLine(byte + RAY_TABLE_BYTES);
  return {
    regions: { ...map.regions, rayTable: { byte, bytes: RAY_TABLE_BYTES, owner: 'logic and custom workers: the same table, a lane each' } },
    bytes: end,
    pages: Math.max(1, Math.ceil(end / WASM_PAGE_BYTES)),
  };
}

/** LW-3: the light slots' state line: one cache line (word 0 the state word of lightSlots.js; the others free). */
export const LIGHT_STATE_BYTES = LIGHT_STATE_WORDS * 4;

/**
 * LW-3 (LIGHTING_WORKER_PLAN.md, "The light slots"): with stamp.lightSlotBytes (a scene whose shadows are on:
 * lightSlots.js computeLightSlotBytes of its GPU queue's caps), the layout `map` (withRayTableRegion's) and after every
 * region of it the light slots' state line (lightState) and the two light slots (lightSlotA, lightSlotB), each on a line,
 * so no other region moves for them. The shadow rows live there: the lighting worker (LW-6) writes the slot the state word
 * names and publishes it, Pixi holds the newest while it reads it. LW-6: and the lighting worker's own column tables and
 * results for the pack kernel (lightPackTables, lightPackResults: its caster scan and lamps' frames on the slot it reads,
 * beside pre-render's sprite pack on its own). Nothing at the map's end otherwise.
 * @param {{ regions: Record<string, { byte: number, bytes: number, owner: string }>, bytes: number, pages: number }} map
 */
function withLightSlotRegions(map, stamp) {
  const bytes = stamp ? stamp.lightSlotBytes | 0 : 0;
  if (bytes <= 0) return map;
  const stateByte = alignToLine(map.bytes);
  const aByte = alignToLine(stateByte + LIGHT_STATE_BYTES);
  const bByte = alignToLine(aByte + bytes);
  const tableBytes = LIGHT_PACK_TABLE_SLOTS * GPU_PACK_COLUMNS.length * 4;
  const tablesByte = alignToLine(bByte + bytes);
  const resultsByte = alignToLine(tablesByte + tableBytes);
  const end = alignToLine(resultsByte + LIGHT_PACK_RESULTS_BYTES);
  const owner = 'lighting worker writes, Pixi reads';
  return {
    regions: {
      ...map.regions,
      lightState: { byte: stateByte, bytes: LIGHT_STATE_BYTES, owner },
      lightSlotA: { byte: aByte, bytes, owner },
      lightSlotB: { byte: bByte, bytes, owner },
      lightPackTables: { byte: tablesByte, bytes: tableBytes, owner: 'lighting worker' },
      lightPackResults: { byte: resultsByte, bytes: LIGHT_PACK_RESULTS_BYTES, owner: 'lighting worker' },
    },
    bytes: end,
    pages: Math.max(1, Math.ceil(end / WASM_PAGE_BYTES)),
  };
}

/** DX-ONEPATH: the pose records a queue of `rows` rows can need (gpuPack.c keyed_pose_diff: one a quad of rows). */
export function keyedPoseRecordCap(rows) {
  return (Math.max(0, rows | 0) + 3) >>> 2;
}

/**
 * @param {number} maxItems the render queue's rows
 * @param {number} queueBytes computeBufferSize(maxItems)
 * @param {number} gpuQueueBytes computeGpuQueueBufferSize(caps)
 * @param {null | { entities: number, spriteBytes: number, casterBytes: number, decorationBytes: number,
 *   lightBytes?: number, liquidFun?: null | { maxCount: number, renderBytes: number },
 *   customLayers?: Array<{ layerId: number, maxItems: number, queueBytes: number, ySort?: boolean }>, bulletBytes?: number,
 *   adobe?: null | { animBytes: number, tableBytes: number }, directionalBytes?: number }} [emit]
 *   the emit's regions too (renderQueueMemoryRegions; DirectionalSprite's and the sun frames', withSunFrameRegions); a
 *   component with 0 bytes gets no block (byte -1)
 * @param {null | { maxSun: number, maxPerEntity: number, maxLights: number, lightSlotBytes?: number }} [stamp] the
 *   stamp's regions too, and with lightSlotBytes (LW-3) the light slots' (withLightSlotRegions)
 * @param {boolean} [pixiPack] Pixi's sprite rows and pack scratch too (W9d), one row (15 floats) per queue row
 * @param {null | { entities: number, transformBytes: number, colliderBytes: number, rigidBodyBytes?: number }} [collect]
 *   the sprite collect's blocks too (W4b): Transform, its pose, Collider and the kernel's scratch; with
 *   rigidBodyBytes (physics, in Box2D's block) RigidBody and the published pose buffers instead of the pose
 * @param {null | { preRender: boolean, pixi: boolean }} [painter] the painter sort's state too (W10), one set per
 *   worker that sorts the main queue, each with its slot lists (layout.preRenderPainter, layout.pixiPainter)
 * @param {null | { memory: WebAssembly.Memory, baseByte: number }} [place] lay the regions in that memory from
 *   baseByte (Phase 4: a block of Box2D's memory) instead of making a memory of their own
 * @returns {null | { memory: WebAssembly.Memory, buffer: SharedArrayBuffer, layout: Record<string, any> }}
 */
export function createRenderQueueMemory(maxItems, queueBytes, gpuQueueBytes, emit = null, stamp = null, pixiPack = false, collect = null, painter = null, place = null) {
  const n = maxItems | 0;
  if (n <= 0) return null;
  // E-678: the entity batch's instances (emit.instances, the queue's rows without it).
  const inst = spriteInstances(emit, n);
  const pixiRows = pixiPack ? inst : 0;
  const pixiExtra = pixiExtraSpec(emit, n);
  const map = renderQueueMemoryMap(n, queueBytes, gpuQueueBytes, emit, stamp, pixiPack, collect, painter);
  const base = place ? place.baseByte | 0 : 0;
  if (place) {
    if ((base & 63) !== 0 || base + map.bytes > place.memory.buffer.byteLength) return null;
  } else if (map.pages > WASM_MAX_PAGES) {
    return null;
  }
  // Every region's byte from the memory's start: the block's offset added when the regions sit in a block.
  const r = {};
  for (const [name, region] of Object.entries(map.regions)) r[name] = base ? { ...region, byte: region.byte + base } : region;
  const keyed = Boolean(r.pixiKeyUpdates && r.pixiKeyUpdates.bytes > 0 && r.emitKeyHeader && r.emitKeyHeader.bytes > 0);
  try {
    const memory = place ? place.memory : new WebAssembly.Memory({ initial: map.pages, maximum: map.pages, shared: true });
    // N-701: the logic capture's header starts with no frame (a block of Box2D's memory may hold a last scene's words).
    if (collect) new Uint8Array(memory.buffer, r.logicPoseHeader.byte, r.logicPoseHeader.bytes).fill(0);
    // WS-5: every entity off screen, as a scene's buffer of its own starts (the same reason).
    if (collect) new Uint8Array(memory.buffer, r.screenSeen.byte, r.screenSeen.bytes).fill(0);
    // Nothing sent and nothing heard yet, in a scene played over the network.
    if (collect) new Uint8Array(memory.buffer, r.netState.byte, r.netState.bytes).fill(0);
    // WS-7: and no child's local pose copied in any frame.
    if (collect) new Uint8Array(memory.buffer, r.captureLocals.byte, r.captureLocals.bytes).fill(0);
    // E-726: nobody alive on any logic worker, and the table the scan of the living reads.
    if (collect) new Uint8Array(memory.buffer, r.liveOwner.byte, r.liveOwner.bytes).fill(0);
    if (collect && r.liveList.bytes > 0) fillOffsets(memory.buffer, r.liveList.byte);
    return {
      memory,
      buffer: memory.buffer,
      // Plain numbers, so the layout posts to workers as it is.
      layout: {
        queueAByte: r.queueA.byte,
        queueBByte: r.queueB.byte,
        gpuAByte: r.gpuA.byte,
        gpuBByte: r.gpuB.byte,
        indexByte: r.packIndices.byte,
        indexCap: n,
        tableByte: r.packTables.byte,
        tableSlots: GPU_PACK_TABLE_SLOTS,
        resultsByte: r.packResults.byte,
        // Phase 4: the regions are a block of Box2D's memory, so Transform's pose in Box2D's heap is in it too.
        inBox2dBlock: Boolean(place),
        // N-713: the custom layers' keyless slots after the entities' queue rows' (not its instances').
        emit: emit ? emitLayout(r, emit, n, keyed ? keyedKeys(emit) + n : -1) : null,
        stamp: stamp ? stampLayout(r, stamp) : null,
        collect: collect ? collectLayout(r, collect) : null,
        // W9d: Pixi's instance rows (0 rows: Pixi does not pack the entities' plain rows here) and its pack scratch
        // (close-out group B: whenever the emit's regions are there, for Pixi's custom layers and glow batch), with
        // a column table per queue buffer it packs; the glow batch's rows in pixi pack mode.
        pixiInstanceRows: pixiRows,
        pixiInstanceByte: pixiRows > 0 ? r.pixiInstances.byte : -1,
        // N-719: the opaque pass's frame tables (withOpaqueTablesRegion): their floats and byte; -1 and -1 while they wait
        // for a block of their own once the atlas is in (placeOpaqueTables), 0 and -1 for none (no keyed frames).
        pixiOpaqueTablesFloats: opaqueTablesLayoutFloats(emit),
        pixiOpaqueTablesByte: r.pixiOpaqueTables ? r.pixiOpaqueTables.byte : -1,
        pixiIndexByte: r.pixiPackIndices ? r.pixiPackIndices.byte : -1,
        pixiTableByte: r.pixiPackTables ? r.pixiPackTables.byte : -1,
        pixiTableSlots: pixiExtra ? pixiExtra.tableSlots : GPU_PACK_TABLE_SLOTS,
        pixiResultsByte: r.pixiPackResults ? r.pixiPackResults.byte : -1,
        pixiGlowRows: r.pixiGlowRows && r.pixiGlowRows.bytes > 0 ? pixiExtra.glowRows : 0,
        pixiGlowByte: r.pixiGlowRows && r.pixiGlowRows.bytes > 0 ? r.pixiGlowRows.byte : -1,
        // E-177: the entity batch's keyed frames (0 rows: none): the statics texture's rows (the keys past keyBase, the
        // scene's entities, are the slots of rows without one), its updates (a row each) and the resync header.
        pixiKeyRows: keyed ? pixiExtra.keyRows : 0,
        // E-188: past the entities, the keyed decorations' slots; E-194: then the keyed LiquidFun particles'.
        pixiKeyBase: keyed ? keyedKeys(emit) : 0,
        pixiKeyUpdatesByte: keyed ? r.pixiKeyUpdates.byte : -1,
        // DX-ONEPATH step 2: the updates (and texture updates) those regions hold: the most rows a batch that shares the
        // statics packs (the entities' queue's, or a custom layer's past it).
        pixiKeyUpdateRows: keyed ? pixiExtra.updateRows : 0,
        pixiKeyHeaderByte: keyed ? r.emitKeyHeader.byte : -1,
        // E-191: the keyed frames' shadow stream, -1 without keyed frames.
        // E-189: the keyed frames' texture updates, -1 without keyed frames.
        pixiKeyTexUpdatesByte: keyed && r.pixiKeyTexUpdates && r.pixiKeyTexUpdates.bytes > 0 ? r.pixiKeyTexUpdates.byte : -1,
        // N-521: the keyed frames' tint updates, -1 without keyed frames.
        pixiKeyTintUpdatesByte: keyed && r.pixiKeyTintUpdates && r.pixiKeyTintUpdates.bytes > 0 ? r.pixiKeyTintUpdates.byte : -1,
        // E-492: the words its statics hold, a key's each (pixiKeyRows keys), -1 without keyed frames.
        pixiKeyHeldByte: keyed && r.pixiKeyHeld && r.pixiKeyHeld.bytes > 0 ? r.pixiKeyHeld.byte : -1,
        // E-193: the keyed pack's marks, a bit a queue row (indexCap rows), -1 without keyed frames.
        pixiKeyMarksByte: keyed && r.pixiKeyMarks && r.pixiKeyMarks.bytes > 0 ? r.pixiKeyMarks.byte : -1,
        // E-361: the texture word its statics hold, a key's each (pixiKeyRows keys), -1 without keyed frames.
        pixiKeyHeldTexByte: keyed && r.pixiKeyHeldTex && r.pixiKeyHeldTex.bytes > 0 ? r.pixiKeyHeldTex.byte : -1,
        // DX-ONEPATH: the poses its by-row frames' pose texture or buffer holds (four blocks of pixiKeyPoseBlock floats),
        // the pose diff's records (pixiKeyPoseRecordCap of them) and the keyed results' words; -1 and 0 without keyed frames.
        pixiKeyPosesByte: keyed && r.pixiKeyPoses && r.pixiKeyPoses.bytes > 0 ? r.pixiKeyPoses.byte : -1,
        pixiKeyPoseBlock: keyed && r.pixiKeyPoses && r.pixiKeyPoses.bytes > 0 ? poseBlockFloats(n) : 0,
        pixiKeyPoseRecordsByte: keyed && r.pixiKeyPoseRecords && r.pixiKeyPoseRecords.bytes > 0 ? r.pixiKeyPoseRecords.byte : -1,
        pixiKeyPoseRecordCap: keyed && r.pixiKeyPoseRecords && r.pixiKeyPoseRecords.bytes > 0 ? keyedPoseRecordCap(n) : 0,
        pixiKeyExtraByte: keyed && r.pixiKeyExtra && r.pixiKeyExtra.bytes > 0 ? r.pixiKeyExtra.byte : -1,
        // E-372: pre-render's sun frames' region (gpuPackClient.js keyedSunViews), -1 without DirectionalSprite.
        keyedSunByte: r.keyedSun ? r.keyedSun.byte : -1,
        // DX-ONEPATH decision 1: its light table's lights, and its pool: at the region's end when its words were known
        // (keyedSunPoolWords 0 or more), else -1 and placed in a block of its own before the workers' init.
        keyedSunLights: r.keyedSun ? emit.keyedSunLights | 0 : 0,
        keyedSunPoolByte: r.keyedSun && emit.keyedSunPoolWords > 0
          ? r.keyedSun.byte + keyedSunRegionBytes(emit.keyedSunLights | 0, 0) : -1,
        keyedSunPoolWords: r.keyedSun ? (emit.keyedSunPoolWords >= 0 ? emit.keyedSunPoolWords | 0 : -1) : 0,
        // DX-ONEPATH item 4: pre-render's caster ways (gpuPackClient.js casterWaysViews) for that many entities; -1 and 0: none.
        casterWaysByte: r.casterWays && r.casterWays.bytes > 0 ? r.casterWays.byte : -1,
        casterWaysEntities: r.casterWays && r.casterWays.bytes > 0 ? emit.casterWays | 0 : 0,
        // W10: each sorting worker's painter state (null: that worker sorts in JS on arrays of its own).
        preRenderPainter: painter?.preRender ? painterStateLayout(r, 'preRenderPainter', n) : null,
        pixiPainter: painter?.pixi ? painterStateLayout(r, 'pixiPainter', n) : null,
        // LW-3: the light slots' state line and the two slots (lightSlots.js createLightSlotViews, `bytes` each), null
        // without shadows; LW-6: the lighting worker's column tables (packTableSlots of them) and results for the pack
        // kernel.
        lightSlots: r.lightState
          ? {
            stateByte: r.lightState.byte, aByte: r.lightSlotA.byte, bByte: r.lightSlotB.byte, bytes: r.lightSlotA.bytes,
            packTableByte: r.lightPackTables.byte, packTableSlots: LIGHT_PACK_TABLE_SLOTS,
            packResultsByte: r.lightPackResults.byte,
          }
          : null,
      },
    };
  } catch {
    return null;
  }
}

/** N-719: the opaque tables' floats the layout says: the region's (above 0), -1 to be placed, 0 for none. */
function opaqueTablesLayoutFloats(emit) {
  const floats = emit ? emit.pixiOpaqueTableFloats | 0 : 0;
  return floats > 0 ? floats : floats < 0 ? -1 : 0;
}

/**
 * E-678: the entity batch's sprite instances: `emit.instances` (sceneSharedBuffers.js resolveMaxSpriteInstances: the
 * queue's rows and the piece characters' layers), the queue's `rows` without it. Pixi's batch is sized by it; the
 * queue, the emit's collector, the marks and the painter's state by the rows, and (N-704) so are the batch's poses, pose
 * records and updates: an instance fetches its pose by queue row and the keyed pack sends a row's statics once, whatever
 * its layers. N-713: and so are its keyed table's slots (a keyless row's key is keyBase + its row ordinal, whatever its
 * layers: gpuPack.c pack_keyed) and its glow follower's rows (emit.pixiGlowRows, the queue's rows: a glow row is one
 * instance).
 */
function spriteInstances(emit, rows) {
  const inst = emit ? emit.instances | 0 : 0;
  return inst > (rows | 0) ? inst : rows | 0;
}

/**
 * Pixi's pack scratch beyond its entity rows (close-out group B), with the emit's regions: a column table for each
 * queue buffer it packs (the entities' two, each custom layer's two, two to spare) and the glow batch's rows; with
 * emit.pixiKeyed (E-177) the keyed frames' table rows: one a key, the scene's entities and then a slot a queue row (N-713:
 * a keyless row's key is keyBase + its row ordinal, which its layers share: not a slot an instance, E-678's
 * spriteInstances), in whole statics texture rows. DX-ONEPATH step 2: then a slot for each row of each custom sprite
 * layer (its keyless rows: the layers draw keyed against the same table), and room for the updates of the most rows a
 * batch packs (`updateRows`; N-704: queue rows, not instances: a piece root's layers send no updates of their own).
 */
function pixiExtraSpec(emit, maxItems) {
  if (!emit) return null;
  const layers = emit.customLayers || [];
  const tableSlots = GPU_PACK_TABLE_SLOTS + 2 * (layers.length | 0);
  let layerRows = 0;
  let mostRows = maxItems | 0;
  for (let k = 0; k < layers.length; k++) {
    const rows = layers[k].maxItems | 0;
    layerRows += rows;
    if (rows > mostRows) mostRows = rows;
  }
  const keyRows = emit.pixiKeyed ? gpuIndexedStaticRows(keyedKeys(emit) + (maxItems | 0) + layerRows) : 0;
  return {
    glowRows: emit.pixiGlowRows | 0, tableSlots, tableBytes: tableSlots * GPU_PACK_COLUMNS.length * 4, keyRows,
    updateRows: keyRows > 0 ? mostRows : 0,
  };
}

/**
 * The keys before the slots of the rows without one: the scene's entities, then the keyed decorations' slots (E-188) and
 * the keyed LiquidFun particles' (E-194).
 */
function keyedKeys(emit) {
  return (emit.entities | 0) + (emit.keyedDecorations | 0) + (emit.keyedLiquidFun | 0);
}

/**
 * Byte offsets of the emit's regions; -1 for a component block the scene does not have. `layerKeys` (DX-ONEPATH step 2): the keyed
 * table's first slot past the entities' queue rows, from which each custom layer's keyless rows take theirs in
 * turn (-1: no keyed frames).
 */
function emitLayout(r, emit, rows, layerKeys = -1) {
  const entities = emit.entities | 0;
  const customLayers = emit.customLayers;
  const block = (region) => (region.bytes > 0 ? region.byte : -1);
  let nextKey = layerKeys;
  const layerKeyBase = (c) => {
    if (layerKeys < 0) return -1;
    const at = nextKey;
    nextKey += c.maxItems | 0;
    return at;
  };
  return {
    // Each custom sprite layer's queue buffers and collector (CUSTOM_COLLECTOR_ROW_BYTES a row).
    customLayers: (customLayers || []).map((c, k) => ({
      layerId: c.layerId,
      maxItems: c.maxItems | 0,
      queueAByte: r[`customQueueA${k}`].byte,
      queueBByte: r[`customQueueB${k}`].byte,
      collectorByte: r[`customCollector${k}`].byte,
      rowsByte: r[`customRows${k}`].byte,
      // A y-sorted layer's painter state (Pixi sorts it), null for a layer drawn in queue order.
      painter: c.ySort ? painterStateLayout(r, `customPainter${k}`, c.maxItems | 0) : null,
      // DX-ONEPATH step 2: where the layer draws keyed (its rows carry their entities' keys, read against the entities'
      // statics), the keyed table's slot of its first keyless row; -1 without keyed frames.
      keyBase: layerKeyBase(c),
    })),
    entities,
    spriteRendererByte: block(r.spriteRenderer),
    shadowCasterByte: block(r.shadowCaster),
    decorationByte: block(r.decorations),
    lightEmitterByte: block(r.lightEmitter),
    // BulletComponent here when the bullet tick's block does not hold it, -1 otherwise.
    bulletComponentByte: block(r.emitBullets),
    // E-372: DirectionalSprite here (withSunFrameRegions), -1 without it.
    directionalSpriteByte: r.directionalSprite ? block(r.directionalSprite) : -1,
    // The LiquidFun render buffer and pre-render's previous positions (x then y), -1 without LiquidFun.
    liquidFunRenderByte: block(r.liquidFunRender),
    lfPrevByte: block(r.emitLfPrev),
    lfMaxCount: r.emitLfPrev.bytes / 8,
    frameByte: r.emitFrame.byte,
    lastTextureByte: r.emitLastTexture.byte,
    collectorTypeByte: r.emitCollectorType.byte,
    collectorIndexByte: r.emitCollectorIndex.byte,
    collectorYByte: r.emitCollectorY.byte,
    // DX-ONEPATH decision 2: the texture tables' region (wasmMemoryMap.js emitTextureTablesLayout): at the memory's end
    // when the page knew its size (emit.textureBytes 0 or more: the atlas in before the memory was made), else -1 and
    // placed in a block of Box2D's memory of its own before the workers' init (sceneWorkerBootstrap.js
    // placeEmitTextures).
    texturesByte: r.emitTextures && r.emitTextures.bytes > 0 ? r.emitTextures.byte : -1,
    texturesBytes: r.emitTextures ? r.emitTextures.bytes : -1,
    warnsByte: r.emitWarns.byte,
    foreignByte: r.emitForeign.byte,
    resultsByte: r.emitResults.byte,
    tableByte: r.emitTable.byte,
    paramsByte: r.emitParams.byte,
    // Buffer b's rows start at byte + b * persistRows * the element size.
    persistRows: rows,
    persistTypeByte: r.emitPersistType.byte,
    persistEntityByte: r.emitPersistEntity.byte,
    persistFrameByte: r.emitPersistFrame.byte,
    persistAnimByte: r.emitPersistAnim.byte,
    // E-177: the keyed frames' resync header, -1 without them.
    keyHeaderByte: r.emitKeyHeader.bytes > 0 ? r.emitKeyHeader.byte : -1,
    // E-188: the keys of the decorations' slots, past the entities' (0: none, a scene whose frames are not keyed), which
    // the decorations' copy draws (DX-GPUDECO).
    keyedDecorations: emit.pixiKeyed ? emit.keyedDecorations | 0 : 0,
    // E-194: the keyed LiquidFun particles' records and how many (-1 and 0: LiquidFun rows keyless).
    lfKeyedByte: r.emitLfKeyed.bytes > 0 ? r.emitLfKeyed.byte : -1,
    keyedLiquidFun: r.emitLfKeyed.bytes / EMIT_KEYED_RECORD_BYTES,
    lfCheckedByte: r.emitLfChecked.bytes > 0 ? r.emitLfChecked.byte : -1,
    // E-312: the change frames of the entities and keyed LiquidFun particles (-1: none).
    keyChangeByte: r.emitKeyChange.bytes > 0 ? r.emitKeyChange.byte : -1,
    // DX-GPUANIM phase 6: the keyed piece roots' records (-1: none).
    rootKeyedByte: r.emitRootKeyed.bytes > 0 ? r.emitRootKeyed.byte : -1,
    lfChangeByte: r.emitLfChange.bytes > 0 ? r.emitLfChange.byte : -1,
    // W27: the Adobe emit's regions, -1 without them (no AdobeAnimComponent).
    adobeAnimByte: r.adobeAnim ? block(r.adobeAnim) : -1,
    // DX-GPUANIM phase 5: the LpcAnimComponent block, -1 without one (the .lpc characters share the Adobe emit's regions).
    lpcAnimByte: r.lpcAnim ? block(r.lpcAnim) : -1,
    adobeAssetsByte: r.emitAdobeAssets ? r.emitAdobeAssets.byte : -1,
    adobeAssetsBytes: r.emitAdobeAssets ? r.emitAdobeAssets.bytes : 0,
  };
}

/** Byte offsets and capacities of the stamp's regions. */
/** Byte offsets of the collect's regions; -1 for a component block the scene does not have. */
function collectLayout(r, collect) {
  const block = (region) => (region.bytes > 0 ? region.byte : -1);
  return {
    entities: collect.entities | 0,
    transformByte: block(r.transform),
    poseByte: block(r.transformPose),
    rigidBodyByte: block(r.rigidBody),
    // The pose ring's slots (src/util/poseSlots.js), in order.
    bodyPoseBytes: [
      block(r.bodyPoseA), block(r.bodyPoseB), block(r.bodyPoseC), block(r.bodyPoseD), block(r.bodyPoseE), block(r.bodyPoseF),
    ],
    colliderByte: block(r.collider),
    // ColliderFixture's and ChainPoints' columns, -1 in a scene without the pool.
    fixtureByte: block(r.colliderFixtures),
    chainByte: block(r.chainPoints),
    rayTableByte: r.rayTable.byte,
    listByte: r.collectList.byte,
    keptByte: r.collectKept.byte,
    // E-702: the row index the collect writes (pre-render's _spriteRowOf).
    rowOfByte: r.collectRowOf.byte,
    tableByte: r.collectTable.byte,
    resultsByte: r.collectResults.byte,
    // N-701: the logic frames' capture (logicCapture.js bindCapture): its header and slots.
    logicPoseHeaderByte: r.logicPoseHeader.byte,
    logicPoseBytes: [r.logicPoseA.byte, r.logicPoseB.byte, r.logicPoseC.byte],
    // N-711: the child walk's region (childWalkLayout.js childWalkViews).
    childWalkByte: r.childWalk.byte,
    // WS-1: the logic scans' region (logicScanLayout.js logicScanViews), a slice per logic worker.
    logicScanByte: r.logicScan.byte,
    logicWorkers: Math.max(1, collect.logicWorkers | 0),
    // W19: the bullet tick's regions (bindBulletTick's layout), or null.
    bullets: collect.bullets
      ? {
          bullets: collect.bullets.bullets | 0,
          entities: collect.bullets.entities | 0,
          impacts: collect.bullets.impacts | 0,
          componentByte: r.bulletComponent.byte,
          activeByte: r.bulletActive.byte,
          impactsByte: r.bulletImpacts.byte,
          returnedByte: r.bulletReturned.byte,
          tableByte: r.bulletTable.byte,
          resultsByte: r.bulletResults.byte,
        }
      : null,
    // W2b: the visibility gather's regions (bindVisibilityGather's layout; createVisibilityMemory's place and
    // options), or null.
    visibility: collect.visibility
      ? {
          opts: { ...collect.visibility.opts },
          occluderByte: r.lightOccluder.byte,
          byte: r.visibility.byte,
          bytes: r.visibility.bytes,
          tableByte: r.gatherTable.byte,
          resultsByte: r.gatherResults.byte,
          eventsByte: r.gatherEvents.byte,
          events: collect.visibility.events | 0,
        }
      : null,
    // WS-5: the screen pass's seen bytes (screenScanClient.js screenSeenView), -1 without a listener class.
    screenSeenByte: block(r.screenSeen),
    // WS-7: pre-render's children passes' region (childPlaceLayout.js childPlaceViews).
    childPlaceByte: r.childPlace.byte,
    // N-714, WS-7: the captured children's local poses (logicCapture.js bindCaptureLocals; buffers.captureLocals).
    captureLocalsByte: r.captureLocals.byte,
    // E-726: which logic worker runs each living entity, -1 with one; the threads' lists of the living (liveListClient.js),
    // and what the region is sized by.
    liveOwnerByte: block(r.liveOwner),
    liveListByte: block(r.liveList),
    liveList: collect.liveList || null,
    // The network's (core/network/netStateLayout.js), -1 in a scene of one page.
    netStateByte: block(r.netState),
  };
}

/** The bytes createRenderQueueMemory's regions take, for a block reserved before the memory is made (Phase 4). */
export function renderQueueMemoryBytes(maxItems, queueBytes, gpuQueueBytes, emit = null, stamp = null, pixiPack = false, collect = null, painter = null) {
  if ((maxItems | 0) <= 0) return 0;
  return renderQueueMemoryMap(maxItems, queueBytes, gpuQueueBytes, emit, stamp, pixiPack, collect, painter).bytes;
}

/**
 * Every region createRenderQueueMemory lays out, from byte 0: wasmMemoryMap's renderQueueMemoryRegions and the regions
 * added after them (sun frames, E-193's keyed marks, E-361's held textures, DX-ONEPATH's held
 * poses, pose records and keyed results, its item 4's caster ways, the emit's texture tables, N-719's opaque pass's
 * frame tables, E-607's ray table, LW-3's light slots). The ASan cases place
 * a memory's regions one by one from it (tests/asan/kernels/preRenderEmit.mjs).
 * @returns {{ regions: Record<string, { byte: number, bytes: number, owner: string }>, bytes: number, pages: number }}
 */
export function renderQueueMemoryMap(maxItems, queueBytes, gpuQueueBytes, emit = null, stamp = null, pixiPack = false, collect = null, painter = null) {
  const n = maxItems | 0;
  const tableBytes = GPU_PACK_TABLE_SLOTS * GPU_PACK_COLUMNS.length * 4;
  const pixiExtra = pixiExtraSpec(emit, n);
  // E-678: Pixi's instance rows are the entity batch's instances; N-704: its by-row poses a queue row each, and the marks a
  // bit a queue row.
  const inst = spriteInstances(emit, n);
  return withLightSlotRegions(withRayTableRegion(withOpaqueTablesRegion(withEmitTextureRegion(withCasterWaysRegion(withKeyedPoseRegions(withKeyedHeldTexRegion(withKeyedMarksRegion(withSunFrameRegions(renderQueueMemoryRegions(queueBytes | 0, gpuQueueBytes | 0, n, tableBytes, emit, stamp, pixiPack ? inst : 0, collect, painter, pixiExtra), emit), pixiExtra, n), pixiExtra), pixiExtra, n), emit), emit), emit), collect), stamp);
}

function stampLayout(r, stamp) {
  return {
    maxSun: stamp.maxSun | 0,
    maxPerEntity: stamp.maxPerEntity | 0,
    maxLights: stamp.maxLights | 0,
    tmpIdxByte: r.stampTmpIdx.byte,
    distByte: r.stampDist.byte,
    orderByte: r.stampOrder.byte,
    keepByte: r.stampKeep.byte,
    gridCountsByte: r.stampGridCounts.byte,
    gridStartsByte: r.stampGridStarts.byte,
    gridItemsByte: r.stampGridItems.byte,
    nearByte: r.stampNear.byte,
    nearCountByte: r.stampNearCount.byte,
    packedXByte: r.stampPackedX.byte,
    packedYByte: r.stampPackedY.byte,
    cellOfByte: r.stampCellOf.byte,
    dist64Byte: r.stampDist64.byte,
    scanXByte: r.stampScanX.byte,
    scanYByte: r.stampScanY.byte,
    scanBoundsByte: r.stampScanBounds.byte,
    lightsByte: r.stampLights.byte,
    tableByte: r.stampTable.byte,
  };
}
