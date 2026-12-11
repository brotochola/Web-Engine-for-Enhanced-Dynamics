// Every region of the shared WebAssembly.Memory objects that kernels run on (E-76 T9).
//
// Kernels own no memory (T6): no statics, no stack, no data segments. Everything a kernel reads or
// writes is a region declared here, with the worker role that writes it and its size. Regions are
// laid out in order, each starting on a 64-byte line, so a region one worker writes never shares
// a cache line with a region another worker writes. Inside a region, entities owned by different
// workers still interleave (each spatial worker writes the rows of the entities it owns).

import { neighborAggregateTableBytes } from './neighborAggregatesSpec.js';
import { poolSlotBytes } from './poolSlotWidth.js';
import { publishedListBytes } from './publishedList.js';

export const WASM_PAGE_BYTES = 65536;

/** The kernels' import accepts up to 32768 pages (2 GB): wasm/modules.json maxMemoryPages. */
export const WASM_MAX_PAGES = 32768;

/**
 * A kernel memory of `pages` pages, shared, or an error that says what was asked (N-303 CR-21: one copy of the cap, the
 * try/catch and the texts). `what` names the memory ("decal memory"), `holds` what made it that big ("(1200 tiles of
 * 128x128 px)") and `advice`, if any, how to make it smaller.
 * @param {number} pages
 * @param {string} what
 * @param {string} holds
 * @param {string} [advice]
 * @returns {WebAssembly.Memory}
 */
export function createWasmMemory(pages, what, holds, advice = '') {
  const mb = Math.ceil((pages * WASM_PAGE_BYTES) / 1048576);
  if (pages > WASM_MAX_PAGES) {
    throw new Error(`${what}: ${mb} MB ${holds} is past the ${WASM_MAX_PAGES / 16} MB a kernel memory can take${advice ? `; ${advice}` : ''}`);
  }
  try {
    return new WebAssembly.Memory({ initial: pages, maximum: pages, shared: true });
  } catch (err) {
    throw new Error(`${what}: the browser would not make ${mb} MB (${err?.message ?? err})`, { cause: err });
  }
}
export const CACHE_LINE_BYTES = 64;

// Nothing lives at address 0: a kernel that writes through a zero offset lands in the guard, and a
// region offset of 0 never means "no region" by accident.
export const NULL_GUARD_BYTES = CACHE_LINE_BYTES;

export function alignToLine(bytes) {
  return Math.ceil(bytes / CACHE_LINE_BYTES) * CACHE_LINE_BYTES;
}

/**
 * Lay out `regions` in order from address 0, each on a cache line.
 * @param {Array<{ name: string, owner: string, bytes: number }>} regions
 * @returns {{ regions: Record<string, { byte: number, bytes: number, owner: string }>, bytes: number, pages: number }}
 */
export function layoutRegions(regions) {
  const out = {};
  let end = 0;
  for (const r of regions) {
    if (Object.hasOwn(out, r.name)) throw new Error(`wasm memory map: region ${r.name} declared twice`);
    if (!Number.isInteger(r.bytes) || r.bytes < 0) throw new Error(`wasm memory map: region ${r.name} has ${r.bytes} bytes`);
    const byte = alignToLine(end);
    out[r.name] = { byte, bytes: r.bytes, owner: r.owner };
    end = byte + r.bytes;
  }
  const bytes = alignToLine(end);
  return { regions: out, bytes, pages: Math.max(1, Math.ceil(bytes / WASM_PAGE_BYTES)) };
}

/**
 * The spatial publish memory (`spatialPublish.wasm`, created by spatialPublishMemory.js).
 * - pos: `[x, y, halfExtent, pad]` f32 per entity, written by the spatial worker that owns it.
 * - range: visual range f32 per entity, written by the same worker before its batch.
 * - rows: neighbour rows, `1 + maxNeighbors` ids per entity, written by `publish_batch` in each
 *   spatial worker for the entities it owns, read by logic.
 * - cand: candidate rows, same shape, written by the spatial gather.
 * - lists: one batch list per spatial worker, each its own `listStride`-byte slice on a line.
 * - sync: an i32 every spatial worker adds 2 to (Atomics) after a frame in which it wrote a pose that
 *   changed: a kept row whose last publish saw the same value has the same inputs (E-136).
 * Ids are 16-bit: the module has no 32-bit form (W8).
 * With `aggregates` (E-199, neighborAggregatesSpec.js's resolveNeighborAggregates), after the rest: the kernel's table
 * (aggTable), the class byte of each entity (aggClass, which type's config, 0 for none), and the columns of the outputs
 * a type asks for, one value per entity (the nearest ones `nearestSlots` per entity): written by publish_batch_agg for
 * the entities each spatial worker owns, read by logic (NeighborAggregates).
 * @param {number} entityCount
 * @param {number} maxNeighbors
 * @param {number} spatialWorkers
 */
export function spatialPublishRegions(entityCount, maxNeighbors, spatialWorkers, gather = null, idBytes = 2, aggregates = null) {
  const { regions, ...strides } = spatialPublishRegionList(entityCount, maxNeighbors, spatialWorkers, gather, idBytes, aggregates);
  return { ...layoutRegions(regions), ...strides };
}

/**
 * The render-queue memory (E-76 W9 `gpuPack.wasm`, created by renderQueueMemory.js): the queues
 * pre-render writes and Pixi reads, so the pack kernel reads the rows where pre-render wrote them.
 * - guard: nothing at address 0 (the kernel takes a type offset of 0 as "no type column");
 * - queueA, queueB: the render queue's two buffers (renderQueueLayout.js), odd and even frames;
 * - gpuA, gpuB: the GPU queue's two buffers (gpuQueueLayout.js), packed by pre-render, uploaded by Pixi;
 * - packIndices: the pack's index scratch, for index lists kept outside this memory (u32);
 * - packTables: one column table per queue the pack reads (u32 byte offsets, gpuPackClient.js);
 * - packResults: the kernel's particle count (u32), then the opaque rows' cover and the G-buffer words' block.
 * With `emit` (E-112, the emit kernel `preRenderEmit.wasm`), what pre-render's emit reads and writes:
 * - spriteRenderer, shadowCaster, decorations: those components' blocks (Component.initializeArrays at
 *   the region's byte, in every worker and on the main thread); 0 bytes when the scene has none;
 * - emitFrame: pre-render's animation frame (u16) per entity (DX-GPUANIM: taken from the sprite's clock,
 *   src/util/animationClock.js);
 * - emitLastTexture: the texture each entity last drew (u32), pre-render writes it, Pixi reads it;
 * - emitCollectorType, emitCollectorIndex, emitCollectorY: the main collector's rows (u8, i32, f32);
 * - emitProxy, emitFrameCount, emitFrameStart, emitFrameWidth, emitFrameHeight: the texture metadata as
 *   flat tables, written when it arrives (i32 per sheet and state, i32 and u16 per animation and frame);
 * - emitWarns: [entity, value] u32 pairs the kernel hands back; emitForeign: the rows it
 *   leaves to the JS ([collector row, queue row] u32 pairs: rows after an Adobe root move down, W27);
 *   emitResults: its counts; emitTable: its column table (u32 byte offsets);
 * - emitPersistType, emitPersistEntity, emitPersistFrame, emitPersistAnim: the rows each queue buffer last
 *   held, for the persist check (W4c; u8, i32, u16, u16, the two buffers back to back).
 * With `emit.adobe` (W27, the Adobe Animate emit in the same kernel), what it reads besides:
 * - adobeAnim: the AdobeAnimComponent block (Component.initializeArrays at the region's byte, as above);
 * - emitAdobeAssets: the Adobe assets' tables, a directory of EMIT_ADOBE_MAX_ASSETS records
 *   (EMIT_ADOBE_ASSET_BYTES each, preRenderEmitClient.js writes them) and the clip arrays after it
 *   (`emit.adobe.tableBytes`, sized from the compiled assets: emitAdobeTablesBytes); an asset that does not fit is not
 *   drawn (one error).
 * With `stamp` (E-114, the shadow stamp `shadowStamp.wasm`, which reads the sun rows and writes the stamp
 * rows where the GPU queues hold them), its scratch: the candidates, their distances, order and the kept
 * list (one entry per sun caster each), the stamp grid's counts, starts and items, the nearest lights per
 * caster (E-358: one record a caster, its maxShadowsPerEntity (float distance, int32 light) pairs side by side) and
 * their counts, the light table (STAMP_LIGHT_DOUBLES a light) and its column table.
 * With `sway` (W22, the decoration sway `decorationSway.wasm`, which the particle worker runs on the
 * decorations block above), the particle worker's sway arrays: the frame's active snapshot (u16), the
 * phase tables (f32 per decoration), this frame's sin and cos per bucket (f32), the bucket cache (u16
 * bucket, f32 frequency per decoration), the kernel's chunk list (u16), its trig list (u32 entries, f64
 * values, one per decoration at most) and its column table. E-129: past 65 535 decorations the snapshot and
 * the chunk list are u32 (poolSlotBytes); the bucket cache holds bucket ids and stays u16.
 * @param {number} queueBytes computeBufferSize(maxItems)
 * @param {number} gpuQueueBytes computeGpuQueueBufferSize(caps)
 * @param {number} maxItems the queue's rows
 * @param {number} tableBytes packTables' size
 * @param {null | { entities: number, spriteBytes: number, casterBytes: number, decorationBytes: number,
 *   adobe?: null | { animBytes: number, tableBytes: number } }} [emit]
 * @param {null | { maxSun: number, maxPerEntity: number, maxLights: number }} [stamp]
 * @param {null | { decorations: number, buckets: number }} [sway]
 * @param {number} [pixiRows] rows of Pixi's plain sprite batch when Pixi packs it with gpuPack.wasm (W9d), else 0
 * @param {null | { entities: number, transformBytes: number, colliderBytes: number, fixtureBytes?: number,
 *   chainBytes?: number }} [collect] the sprite collect's
 *   blocks (W4b, a scene without physics), with the colliders' fixtures and chain points; a component or a pool with 0
 *   bytes gets no block (E-520: the decoration collect's list, collect.decorations, is laid after every region:
 *   renderQueueMemory.js withDecorationListRegion)
 * @param {null | { preRender: boolean, pixi: boolean }} [painter] the painter sort's state (W10
 *   `painterRadix.wasm`) for each worker that sorts the main queue, one set each (painterStateRegions):
 *   `preRenderPainter*` owned by pre-render, `pixiPainter*` by Pixi, so the kernel reads the sort keys where
 *   pre-render wrote them and the two never share a state
 */
export function renderQueueMemoryRegions(queueBytes, gpuQueueBytes, maxItems, tableBytes, emit = null, stamp = null, sway = null, pixiRows = 0, collect = null, painter = null, pixiExtra = null) {
  const n = maxItems | 0;
  const regions = [
    { name: 'guard', owner: 'nobody', bytes: NULL_GUARD_BYTES },
    { name: 'queueA', owner: 'pre-render writes; Pixi reads', bytes: queueBytes },
    { name: 'queueB', owner: 'pre-render writes; Pixi reads', bytes: queueBytes },
    { name: 'gpuA', owner: 'pre-render packs; Pixi uploads', bytes: gpuQueueBytes },
    { name: 'gpuB', owner: 'pre-render packs; Pixi uploads', bytes: gpuQueueBytes },
    { name: 'packIndices', owner: 'pre-render', bytes: n * 4 },
    { name: 'packTables', owner: 'pre-render', bytes: tableBytes },
    // The pack's results, then (16 bytes in) 16 doubles: the opaque rows' cover, the G-buffer words' block (gpuPackClient.js).
    { name: 'packResults', owner: 'pre-render', bytes: 144 },
  ];
  if (emit) {
    const e = emit.entities | 0;
    regions.push(
      { name: 'spriteRenderer', owner: 'every worker (SpriteRenderer)', bytes: emit.spriteBytes | 0 },
      { name: 'shadowCaster', owner: 'every worker (ShadowCaster)', bytes: emit.casterBytes | 0 },
      { name: 'decorations', owner: 'every worker (DecorationComponent)', bytes: emit.decorationBytes | 0 },
      { name: 'lightEmitter', owner: 'every worker (LightEmitter)', bytes: emit.lightBytes | 0 },
      // BulletComponent when the bullet tick's regions (W19, with the collect's) do not hold it.
      { name: 'emitBullets', owner: 'every worker (BulletComponent)', bytes: emit.bulletBytes | 0 },
      // The particle memory's regions (particleMemory.js, laid out there): ParticleComponent, its lists and the
      // particle kernels' scratch, so the emit kernel reads the particles where the particle worker writes them.
      { name: 'particleMemory', owner: 'particle (particleMemory.js); every worker reads', bytes: emit.particleBytes | 0 },
      // The LiquidFun render buffer (liquidFunRender.js; physics writes it) and pre-render's previous positions of
      // its particles (_prevLfX, _prevLfY), so the emit kernel writes the LiquidFun rows.
      { name: 'liquidFunRender', owner: 'physics writes; pre-render reads (liquidFunRender.js)', bytes: emit.liquidFun ? emit.liquidFun.renderBytes | 0 : 0 },
      { name: 'emitLfPrev', owner: 'pre-render', bytes: emit.liquidFun ? (emit.liquidFun.maxCount | 0) * 8 : 0 },
      { name: 'emitFrame', owner: 'pre-render', bytes: e * 2 },
      { name: 'emitLastTexture', owner: 'pre-render writes; Pixi reads', bytes: e * 4 },
      { name: 'emitCollectorType', owner: 'pre-render', bytes: n },
      { name: 'emitCollectorIndex', owner: 'pre-render', bytes: n * 4 },
      { name: 'emitCollectorY', owner: 'pre-render', bytes: n * 4 },
      { name: 'emitWarns', owner: 'pre-render', bytes: n * 8 },
      { name: 'emitForeign', owner: 'pre-render', bytes: n * 8 },
      { name: 'emitResults', owner: 'pre-render', bytes: 32 },
      { name: 'emitTable', owner: 'pre-render', bytes: EMIT_TABLE_SLOTS * 4 },
      // The emit's doubles (preRenderEmit.c E_PARAMS): the zenithal particles' height terms.
      { name: 'emitParams', owner: 'pre-render', bytes: EMIT_PARAM_DOUBLES * 8 },
      { name: 'emitPersistType', owner: 'pre-render', bytes: 2 * n },
      { name: 'emitPersistEntity', owner: 'pre-render', bytes: 2 * n * 4 },
      { name: 'emitPersistFrame', owner: 'pre-render', bytes: 2 * n * 2 },
      { name: 'emitPersistAnim', owner: 'pre-render', bytes: 2 * n * 2 },
      // E-177: the keyed frames' header on a line of its own (PIXI_KEYED_HEADER: Pixi's last keyed frame, pre-render's
      // frame each buffer's marks count from).
      { name: 'emitKeyHeader', owner: 'pre-render and Pixi', bytes: emit.pixiKeyed ? CACHE_LINE_BYTES : 0 },
      // E-188: the keyed decorations' records (EMIT_DECO_KEYED_BYTES a decoration slot: the statics it last emitted).
      { name: 'emitDecoKeyed', owner: 'pre-render', bytes: emit.pixiKeyed ? (emit.keyedDecorations | 0) * EMIT_DECO_KEYED_BYTES : 0 },
      // E-194: the keyed LiquidFun particles' records (EMIT_DECO_KEYED_BYTES a particle index, the same record).
      { name: 'emitLfKeyed', owner: 'pre-render', bytes: emit.pixiKeyed ? (emit.keyedLiquidFun | 0) * EMIT_DECO_KEYED_BYTES : 0 },
      // E-194: the compare epoch each LiquidFun particle's record was last checked at (u32 an index).
      { name: 'emitLfChecked', owner: 'pre-render', bytes: emit.pixiKeyed ? (emit.keyedLiquidFun | 0) * 4 : 0 },
      // E-312: the queue frame each entity's statics and its texture last changed in, and each keyed decoration slot's and
      // LiquidFun particle's record, so a key stays marked until Pixi draws past it; N-238: then the last queue frame each
      // was emitted in, so one entering the view is marked (preRenderEmit.c K_CHANGE_WORDS, CHANGE_WORDS: u32 each).
      { name: 'emitKeyChange', owner: 'pre-render', bytes: emit.pixiKeyed ? e * 12 : 0 },
      // DX-GPUANIM phase 6: what each entity's piece root last emitted as one keyed row (EMIT_ROOT_KEYED_BYTES: its
      // record's two words, its scale, alpha, tint and anchor, the frame it was last one row in), for a scene with
      // piece components.
      { name: 'emitRootKeyed', owner: 'pre-render', bytes: emit.pixiKeyed && emit.adobe ? e * EMIT_ROOT_KEYED_BYTES : 0 },
      { name: 'emitDecoChange', owner: 'pre-render', bytes: emit.pixiKeyed ? (emit.keyedDecorations | 0) * 8 : 0 },
      { name: 'emitLfChange', owner: 'pre-render', bytes: emit.pixiKeyed ? (emit.keyedLiquidFun | 0) * 8 : 0 },
    );
    // Each custom sprite layer's two queue buffers (pre-render writes, Pixi reads) and its collector: y and index
    // (u32 each), the pose stash x, y, rotC, rotS, z (f32 each), then type (u8) per row: CUSTOM_COLLECTOR_ROW_BYTES.
    const layers = emit.customLayers || [];
    for (let k = 0; k < layers.length; k++) {
      const c = layers[k];
      regions.push(
        { name: `customQueueA${k}`, owner: 'pre-render writes; Pixi reads', bytes: c.queueBytes | 0 },
        { name: `customQueueB${k}`, owner: 'pre-render writes; Pixi reads', bytes: c.queueBytes | 0 },
        { name: `customCollector${k}`, owner: 'pre-render', bytes: (c.maxItems | 0) * CUSTOM_COLLECTOR_ROW_BYTES },
        // The rows Pixi packs the layer into (15 floats each) before it copies them out for the upload.
        { name: `customRows${k}`, owner: 'Pixi packs', bytes: (c.maxItems | 0) * 15 * 4 },
      );
      // A y-sorted layer's painter state, where painterRadix.wasm sorts the keys pre-render writes in its queues.
      if (c.ySort) regions.push(...painterStateRegions(`customPainter${k}`, c.maxItems | 0, 'Pixi (the layer\'s painter sort)'));
    }
    if (emit.adobe) {
      regions.push(
        { name: 'adobeAnim', owner: 'every worker (AdobeAnimComponent)', bytes: emit.adobe.animBytes | 0 },
        // DX-GPUANIM phase 5: the .lpc characters' component, beside Adobe's (they share the asset tables).
        ...((emit.adobe.lpcAnimBytes | 0) > 0 ? [{ name: 'lpcAnim', owner: 'every worker (LpcAnimComponent)', bytes: emit.adobe.lpcAnimBytes | 0 }] : []),
        { name: 'emitAdobeAssets', owner: 'pre-render', bytes: EMIT_ADOBE_MAX_ASSETS * EMIT_ADOBE_ASSET_BYTES + (emit.adobe.tableBytes | 0) },
      );
    }
  }
  if (stamp) {
    const sun = stamp.maxSun | 0;
    const near = sun * stampNearPairs(stamp.maxPerEntity);
    regions.push(
      { name: 'stampTmpIdx', owner: 'pre-render', bytes: sun * 4 },
      { name: 'stampDist', owner: 'pre-render', bytes: sun * 4 },
      { name: 'stampOrder', owner: 'pre-render', bytes: sun * 4 },
      { name: 'stampKeep', owner: 'pre-render', bytes: sun * 4 },
      { name: 'stampGridCounts', owner: 'pre-render', bytes: STAMP_GRID_CELLS * 4 },
      { name: 'stampGridStarts', owner: 'pre-render', bytes: (STAMP_GRID_CELLS + 1) * 4 },
      { name: 'stampGridItems', owner: 'pre-render', bytes: sun * 4 },
      // E-358: each caster's nearest lights as one record, 8 bytes a pair (wasm/shadowStamp.c note_nearest), one pair past
      // maxPerEntity (N-330: the next light, which fades the last one shown).
      { name: 'stampNear', owner: 'pre-render', bytes: near * 8 },
      { name: 'stampNearCount', owner: 'pre-render', bytes: sun },
      // E-160: the grid's packed x and y, each caster's cell, and the candidates' double distances.
      { name: 'stampPackedX', owner: 'pre-render', bytes: sun * 4 },
      { name: 'stampPackedY', owner: 'pre-render', bytes: sun * 4 },
      { name: 'stampCellOf', owner: 'pre-render', bytes: sun * 4 },
      { name: 'stampDist64', owner: 'pre-render', bytes: sun * 8 },
      // E-331: the casters' x and y and their bounds as pre-render's caster scan writes them (pack_casters_keyed_scan_xy):
      // minX, minY, maxX, maxY, a NaN flag, the row count (STAMP_SCAN_BOUNDS_DOUBLES).
      { name: 'stampScanX', owner: 'pre-render', bytes: sun * 4 },
      { name: 'stampScanY', owner: 'pre-render', bytes: sun * 4 },
      { name: 'stampScanBounds', owner: 'pre-render', bytes: STAMP_SCAN_BOUNDS_DOUBLES * 8 },
      { name: 'stampLights', owner: 'pre-render', bytes: (stamp.maxLights | 0) * STAMP_LIGHT_DOUBLES * 8 },
      { name: 'stampTable', owner: 'pre-render', bytes: STAMP_TABLE_SLOTS * 4 },
    );
  }
  if (sway) {
    const d = sway.decorations | 0;
    const k = sway.buckets | 0;
    const s = poolSlotBytes(d);
    regions.push(
      { name: 'swaySnapshot', owner: 'particle', bytes: d * s },
      { name: 'swayPhaseSin', owner: 'particle', bytes: d * 4 },
      { name: 'swayPhaseCos', owner: 'particle', bytes: d * 4 },
      { name: 'swayBucketSin', owner: 'particle', bytes: k * 4 },
      { name: 'swayBucketCos', owner: 'particle', bytes: k * 4 },
      { name: 'swayBucketOf', owner: 'particle', bytes: d * 2 },
      { name: 'swayBucketFreq', owner: 'particle', bytes: d * 4 },
      { name: 'swayList', owner: 'particle', bytes: SWAY_LIST_CAP * s },
      { name: 'swayTrig', owner: 'particle', bytes: d * 4 },
      { name: 'swayTrigValue', owner: 'particle', bytes: d * 8 },
      { name: 'swayTable', owner: 'particle', bytes: SWAY_TABLE_SLOTS * 4 },
      // E-506: the snapshot's swaying decorations, the list the sway kernels walk.
      { name: 'swaySwaying', owner: 'particle', bytes: d * s },
    );
  }
  if ((pixiRows | 0) > 0 || pixiExtra) {
    // W9d: Pixi's instance rows (15 floats each) and its own pack scratch, apart from pre-render's: the two pack at the same time. Close-out group B: the
    // scratch whenever Pixi packs anything (its custom layers, in either pack mode), with a column table for each
    // custom layer's two buffers (pixiExtra.tableBytes), and the glow batch's rows in pixi pack mode.
    regions.push(
      { name: 'pixiInstances', owner: 'Pixi packs and uploads', bytes: (pixiRows | 0) * 15 * 4 },
      { name: 'pixiGlowRows', owner: 'Pixi packs', bytes: (pixiExtra ? pixiExtra.glowRows | 0 : 0) * 15 * 4 },
      { name: 'pixiPackIndices', owner: 'Pixi', bytes: n * 4 },
      { name: 'pixiPackTables', owner: 'Pixi', bytes: pixiExtra ? pixiExtra.tableBytes | 0 : tableBytes },
      { name: 'pixiPackResults', owner: 'Pixi', bytes: 144 },
      // E-177: the entity batch's keyed frames' updates (gpuPack.c KEYED_ROW_WORDS each), as many as its rows (DX-ONEPATH
      // step 2: or a custom layer's, past them: the layers pack keyed into the same regions).
      { name: 'pixiKeyUpdates', owner: 'Pixi', bytes: keyedUpdateRows(pixiExtra, n) * PIXI_KEYED_ROW_BYTES },
      // E-189: their texture updates (gpuPack.c KEYED_TEX_WORDS each), as many.
      { name: 'pixiKeyTexUpdates', owner: 'Pixi', bytes: keyedUpdateRows(pixiExtra, n) * PIXI_KEYED_TEX_BYTES },
      // E-492: what its statics hold, a key's words each (gpuPack.c KEYED_HELD_WORDS), which the keyed pack compares with.
      { name: 'pixiKeyHeld', owner: 'Pixi', bytes: (pixiExtra ? pixiExtra.keyRows | 0 : 0) * PIXI_KEYED_HELD_BYTES },
    );
  }
  if (collect) {
    // W4b: Transform's state block, Collider, and the collect kernel's list, table and results, so the kernel
    // reads every column the sprite collect reads. In a scene without physics Transform's pose too (the Weed
    // pose buffer: x, y, rotation, rotC, rotS). With physics (Phase 4: the regions are a block of Box2D's
    // memory, where Transform's pose already is), RigidBody's block and the two published pose buffers instead
    // (x, y, rotC, rotS each, the physics host's publishPose).
    const e = collect.entities | 0;
    const bodies = (collect.rigidBodyBytes | 0) > 0;
    regions.push(
      { name: 'transform', owner: 'every worker (Transform)', bytes: collect.transformBytes | 0 },
      { name: 'transformPose', owner: 'logic writes; every worker reads (Transform pose)', bytes: bodies ? 0 : e * 5 * 4 },
      { name: 'rigidBody', owner: 'every worker (RigidBody)', bytes: collect.rigidBodyBytes | 0 },
      { name: 'bodyPoseA', owner: 'physics publishes; every worker reads', bytes: bodies ? e * 16 : 0 },
      { name: 'bodyPoseB', owner: 'physics publishes; every worker reads', bytes: bodies ? e * 16 : 0 },
      { name: 'collider', owner: 'every worker (Collider)', bytes: collect.colliderBytes | 0 },
      { name: 'collectList', owner: 'pre-render', bytes: e * 4 },
      // E-618: the ids of that list the cull's screen keeps.
      { name: 'collectKept', owner: 'pre-render', bytes: e * 4 },
      { name: 'collectTable', owner: 'pre-render', bytes: COLLECT_TABLE_SLOTS * 4 },
      { name: 'collectResults', owner: 'pre-render', bytes: 16 },
    );
    // W19: the bullet pool's block and the bullet tick's regions too (bulletTickClient.js): the active list (u16) and
    // the impact records it writes, the slots it returns, its table, results.
    const b = collect.bullets;
    if (b) {
      regions.push(
        { name: 'bulletComponent', owner: 'every worker (BulletComponent)', bytes: b.componentBytes | 0 },
        // The active list at the pool's slot width (u32 past 65 535 bullets).
        { name: 'bulletActive', owner: 'particle', bytes: ((b.bullets | 0) + 1) * ((b.bullets | 0) > 65535 ? 4 : 2) },
        { name: 'bulletImpacts', owner: 'particle', bytes: (b.impacts | 0) * 6 * 4 },
        { name: 'bulletReturned', owner: 'particle', bytes: (b.bullets | 0) * 4 },
        { name: 'bulletTable', owner: 'particle', bytes: BULLET_TABLE_SLOTS * 4 },
        { name: 'bulletResults', owner: 'particle', bytes: 16 },
      );
    }
    // The rest of the colliders' shapes, for the kernels that cast at them.
    regions.push(
      { name: 'colliderFixtures', owner: 'logic writes; every worker reads (ColliderFixture)', bytes: collect.fixtureBytes | 0 },
      { name: 'chainPoints', owner: 'logic writes; every worker reads (ChainPoints)', bytes: collect.chainBytes | 0 },
    );
    // W2b: with physics and walls (lighting.walls), LightOccluder's block, pre-render's visibility regions (W2a's
    // memory, placed here: visibilityMemory.js) and the gather kernel's table, results and event records
    // (visibilityGatherClient.js), so the gather reads every column it needs in this memory.
    const v = collect.visibility;
    if (v) {
      regions.push(
        { name: 'lightOccluder', owner: 'every worker (LightOccluder)', bytes: v.occluderBytes | 0 },
        { name: 'visibility', owner: 'pre-render (visibilityMemory.js)', bytes: v.bytes | 0 },
        { name: 'gatherTable', owner: 'pre-render', bytes: GATHER_TABLE_SLOTS * 4 },
        { name: 'gatherResults', owner: 'pre-render', bytes: 16 },
        { name: 'gatherEvents', owner: 'pre-render', bytes: (v.events | 0) * GATHER_EVENT_BYTES },
      );
    }
  }
  if (painter) {
    // W10: a painter state per worker that sorts; Pixi's and pre-render's are apart, they may sort at once.
    if (painter.preRender) regions.push(...painterStateRegions('preRenderPainter', n, 'pre-render'));
    if (painter.pixi) regions.push(...painterStateRegions('pixiPainter', n, 'Pixi'));
  }
  return layoutRegions(regions);
}

/**
 * DX-ONEPATH step 2: the keyed updates Pixi's pack regions hold (pixiKeyUpdates, pixiKeyTexUpdates): the most rows a batch
 * that shares the keyed statics packs (`pixiExtra.updateRows`, the queue's `n` without it); 0 without keyed frames.
 */
function keyedUpdateRows(pixiExtra, n) {
  if (!pixiExtra || (pixiExtra.keyRows | 0) <= 0) return 0;
  return Math.max(n | 0, pixiExtra.updateRows | 0);
}

/**
 * A painter state's arrays (W10 `painterRadix.wasm`), in the order of the kernel's table (painterRadix.c P_*):
 * the JS painter state's order, scratch, moved, merge (u32 per row), prevKey (u32 per slot), slotMoved (u8 per
 * slot), runHeads (u32 per row) and runLen (u32 per slot) (createPainterState, tests/reference/painterJs.mjs), then
 * the kernel's histograms (PAINTER_HIST_WORDS u32, the JS radix's radixHist4) and its two ordinal buffers (u32 per
 * row).
 */
export const PAINTER_SLOTS = ['order', 'scratch', 'moved', 'merge', 'prevKey', 'slotMoved', 'runHeads', 'runLen', 'hist', 'ordsA', 'ordsB'];
/** painterRadix.c HIST_WORDS: three 11-bit histograms. */
export const PAINTER_HIST_WORDS = 6144;

const capitalized = (name) => name[0].toUpperCase() + name.slice(1);

/**
 * One painter state's regions, named `${prefix}Order` … `${prefix}OrdsB` (PAINTER_SLOTS), then its table (a u32
 * byte offset per slot, written by the worker that binds the kernel) and the two slot lists the sort reads by
 * offset: the main queue's rows without the glow rows (`${prefix}IdxEntity`) and the glow rows
 * (`${prefix}IdxGlow`), u32 per row. Rows and slots are both the queue's rows.
 * @param {string} prefix
 * @param {number} rows the queue's rows (one state row per queue row)
 * @param {string} owner
 */
export function painterStateRegions(prefix, rows, owner) {
  const n = Math.max(1, rows | 0);
  const bytes = (slot) => (slot === 'slotMoved' ? n : slot === 'hist' ? PAINTER_HIST_WORDS * 4 : n * 4);
  return [
    ...PAINTER_SLOTS.map((slot) => ({ name: `${prefix}${capitalized(slot)}`, owner, bytes: bytes(slot) })),
    { name: `${prefix}Table`, owner, bytes: PAINTER_SLOTS.length * 4 },
    { name: `${prefix}IdxEntity`, owner, bytes: n * 4 },
    { name: `${prefix}IdxGlow`, owner, bytes: n * 4 },
  ];
}

/**
 * The byte offsets of painterStateRegions(prefix, rows) in a layout: `${slot}Byte` for each of PAINTER_SLOTS,
 * tableByte, idxEntityByte and idxGlowByte, and the rows (plain numbers: the layout posts to workers as it is).
 * @param {Record<string, { byte: number }>} regions layoutRegions(...).regions
 * @param {string} prefix
 * @param {number} rows
 */
export function painterStateLayout(regions, prefix, rows) {
  const out = {
    rows: Math.max(1, rows | 0),
    tableByte: regions[`${prefix}Table`].byte,
    idxEntityByte: regions[`${prefix}IdxEntity`].byte,
    idxGlowByte: regions[`${prefix}IdxGlow`].byte,
  };
  for (const slot of PAINTER_SLOTS) out[`${slot}Byte`] = regions[`${prefix}${capitalized(slot)}`].byte;
  return out;
}

/** Room for the collect kernel's column table (preRenderCollectClient.js COLLECT_SLOTS). */
export const COLLECT_TABLE_SLOTS = 64;

/** Room for the bullet tick's column table (bulletTickClient.js BULLET_TICK_SLOTS). */
export const BULLET_TABLE_SLOTS = 64;

/** Room for the ray casts' column table (rayClient.js RAY_TABLE_COLUMNS), and after it a lane for each worker that casts:
 * a ray and its hit's distance, a cache line. */
export const RAY_TABLE_SLOTS = 64;
export const RAY_LANES = 64;
export const RAY_LANE_DOUBLES = 8;
export const RAY_TABLE_BYTES = RAY_TABLE_SLOTS * 4 + RAY_LANES * RAY_LANE_DOUBLES * 8;

/** Room for the visibility gather's column table (visibilityGatherClient.js GATHER_SLOTS). */
export const GATHER_TABLE_SLOTS = 64;
/** One gather event record: kind, entity, occluder slot, pad (i32 each), the display pose (four doubles). */
export const GATHER_EVENT_BYTES = 48;

/** The decorations the sway kernel lets through its early continues at a time (its chunk list). */
export const SWAY_LIST_CAP = 1024;
/** Room for the sway kernel's column table (decorationSwayClient.js SWAY_SLOTS). */
export const SWAY_TABLE_SLOTS = 32;

/** The stamp grid's cells: gpuShadowCasters.js's STAMP_GRID_MAX_CELLS, the length of its counts array. */
export const STAMP_GRID_CELLS = 128 * 128;
/**
 * A light in the stamp's light table (doubles): x, y, intensity, rangeSq, maxShadows, then DX-SPOT's cone (dir x, dir y
 * over groundScaleY, cos, 1/span, 1/g²), then its shade (min(brightness, 1)); then (N-413) the distance² of its nearest
 * candidate left out at its maxShadowsPerLight cut, which the kernel writes and its rows' fades read.
 */
export const STAMP_LIGHT_DOUBLES = 12;
/**
 * N-330: the pairs in a caster's record of nearest lights (wasm/shadowStamp.c note_nearest): maxShadowsPerEntity, and one
 * more, the nearest light past the cut, which fades the last one shown; none without the cap.
 * @param {number} maxPerEntity
 */
export function stampNearPairs(maxPerEntity) {
  const m = maxPerEntity | 0;
  return m > 0 ? m + 1 : 0;
}
/** E-331: the caster scan's bounds for the stamp (doubles): minX, minY, maxX, maxY, 1 when an x or y is NaN, the row count. */
export const STAMP_SCAN_BOUNDS_DOUBLES = 6;
/** Room for the stamp kernel's column table (shadowStampClient.js STAMP_SLOTS). */
export const STAMP_TABLE_SLOTS = 35;

/**
 * DX-ONEPATH decision 2 (the owner's of 2026-12-06): the emit's texture tables (E-112), one region sized from the scene's
 * texture metadata (Scene.buildTextureMetadata), no cap: each sheet id's span of the sheet map (two u32: its first entry and
 * its states), the sheet map (the global animation of each (sheet, state): proxyToGlobalAnim[sheet][state], -1 for none),
 * each global animation's frame count and first frame (i32), each frame's width and height (u16). SpriteRenderer's
 * spritesheetId and animationState name a (sheet, state) pair; preRenderEmit.c global_anim reads it through the span.
 * Byte offsets from the region's start, each part on 4 bytes.
 * @param {{ proxyToGlobalAnim?: Record<string, ArrayLike<number>>, animationFrameStart?: ArrayLike<number>,
 *   frameWidth?: ArrayLike<number>, frameHeight?: ArrayLike<number> } | null} meta
 * @returns {{ sheets: number, entries: number, animations: number, frames: number, spanByte: number, mapByte: number,
 *   frameCountByte: number, frameStartByte: number, frameWidthByte: number, frameHeightByte: number, bytes: number }}
 */
export function emitTextureTablesLayout(meta) {
  let sheets = 0;
  let entries = 0;
  for (const [key, states] of Object.entries(meta?.proxyToGlobalAnim || {})) {
    const sheet = Number(key);
    if (!Number.isInteger(sheet) || sheet < 0) continue;
    if (sheet >= sheets) sheets = sheet + 1;
    entries += states.length;
  }
  const animations = meta?.animationFrameStart ? meta.animationFrameStart.length : 0;
  const width = meta?.frameWidth;
  const height = meta?.frameHeight;
  const frames = width && height ? Math.min(width.length, height.length) : 0;
  const frameBytes = (frames * 2 + 3) & ~3;
  const spanByte = 0;
  const mapByte = spanByte + sheets * 8;
  const frameCountByte = mapByte + entries * 4;
  const frameStartByte = frameCountByte + animations * 4;
  const frameWidthByte = frameStartByte + animations * 4;
  const frameHeightByte = frameWidthByte + frameBytes;
  return {
    sheets, entries, animations, frames, spanByte, mapByte, frameCountByte, frameStartByte, frameWidthByte, frameHeightByte,
    bytes: frameHeightByte + frameBytes,
  };
}

/** Room for the emit kernel's column table (preRenderEmitClient.js EMIT_SLOTS). */
export const EMIT_TABLE_SLOTS = 256;
/** The emit's doubles block (preRenderEmit.c E_PARAMS). */
export const EMIT_PARAM_DOUBLES = 8;
/** A custom layer collector's bytes per row: y, index, stash x, y, rotC, rotS, z (4 bytes each), type (1). */
export const CUSTOM_COLLECTOR_ROW_BYTES = 29;
/** W27: the Adobe assets the emit kernel's directory holds (asset ids 0 … 255), and the bytes of a record. */
export const EMIT_ADOBE_MAX_ASSETS = 256;
export const EMIT_ADOBE_ASSET_BYTES = 48;
/** E-177: the bytes of a keyed frame's update (gpuPack.c KEYED_ROW_WORDS u32). */
export const PIXI_KEYED_ROW_BYTES = 64;

/** DX-GPUANIM phase 6: the bytes of a keyed piece root's record (preRenderEmit.c ROOT_KEYED_WORDS u32). */
export const EMIT_ROOT_KEYED_BYTES = 36;

/** E-188: the bytes of a keyed decoration's record (preRenderEmit.c DECO_KEYED_WORDS u32). */
export const EMIT_DECO_KEYED_BYTES = 32;

/**
 * E-189: a keyed frame's texture update (gpuPack.c KEYED_TEX_WORDS u32: the statics row, then its words 4 and 6, DX-GPUANIM
 * phase 4's animation record or the depth term and the texture's float bits).
 */
export const PIXI_KEYED_TEX_BYTES = 12;

/** E-492: a key's held words, what the renderer's statics hold for it (gpuPack.c KEYED_HELD_WORDS u32). */
export const PIXI_KEYED_HELD_BYTES = 48;

/**
 * E-177: the keyed frames' resync header, u32 words. Pixi raises REQUEST when its statics texture may miss a change (its
 * first keyed frame, a frame it did not draw keyed); pre-render, seeing it, flags every sprite for its next emit
 * (SpriteRenderer.keyedDirty) and sets SERVED, and after each emit of the main queue stores SERVED into that queue
 * buffer's word, so Pixi draws a buffer keyed only once it carries the request it made.
 */
// E-312, keyed frames v2: Pixi stores DRAWN, the queue frame it last drew keyed (0: none, or its statics texture is
// new); pre-render reads it at each emit of the main queue, marks the keys changed in a frame after it, and stores what
// it read in SINCE0 / SINCE1 for that queue buffer, so Pixi draws a buffer keyed when SINCE is not past its own last
// keyed frame, whatever frames it skipped. DX-ONEPATH step 2: a frame Pixi cannot draw keyed (a miss, a declined pack)
// it keeps, and it stores DRAWN 0 to ask for a frame with every row marked (instancedSpriteBatch.js _keyedHold). E-191,
// DX-ONEPATH step 2: LIVE, 1 once Pixi's shadow maps draw keyed caster rows (registered at load, before the first frame:
// instancedSpriteBatch.js registerKeyedCasters), 0 while they do not; pre-render writes such rows while it is set (it
// was the queue frame of each keyed upload, read within two frames, so a stretch of kept frames sent the casters to the
// full rows and the piece roots to the CPU). DX-GPUANIM phase 6: PIECES, Pixi's piece clips (its clip table's count, pieceClipTable.js)
// while its entity batch can expand piece roots on the GPU, 0 while it cannot; pre-render sends a root as one row only
// while that is its own registry's count. ROOTS0 / ROOTS1: the piece instances of the frame in that queue
// buffer (0: none, its pieces column stale), which Pixi's keyed pack expands. DX-ONEPATH: SAME0 / SAME1, the queue frame
// two before the one in that buffer when the buffer holds exactly what it held then (its rows, their order, poses, keys
// and the other words Pixi's keyed pack reads: pre-render's collect and persist walk compare each word they write), else
// 0; Pixi keeps its keyed frame (no pack, no pose diff) when it knows that frame's content is the one its GPU holds.
// DX-ONEPATH step 1(c): FORM, PIXI_KEYED_FORM.ROWS once Pixi's keyed batch is made (it draws its frames by queue row,
// E-201; 0 before), which pre-render's piece roots wait for. A batch made stores it and DRAWN 0 (its statics are new). DX-ONEPATH step 2: LAYER_ROOTS0 /
// LAYER_ROOTS1, the piece instances of the custom layers' queues in that buffer (0: none, their pieces columns stale),
// which Pixi's layer batches expand. DX-ONEPATH item 4: WAYS_DRAWN, the frame number of the last caster ways' updates
// Pixi's ways table took (a GPU queue buffer's sunWaysFrame; 0: none, or its table is new); pre-render's keyed caster
// scan lists every record that moved after it (gpuPack.c caster_way_mark), so a buffer Pixi skips loses no change.
export const PIXI_KEYED_HEADER = Object.freeze({
  LIVE: 0, DRAWN: 1, SINCE0: 2, SINCE1: 3, PIECES: 4, ROOTS0: 5, ROOTS1: 6, SAME0: 7, SAME1: 8, FORM: 9, LAYER_ROOTS0: 10,
  LAYER_ROOTS1: 11, WAYS_DRAWN: 12,
});
/** The header's words, the view each worker takes of its line. */
export const PIXI_KEYED_HEADER_WORDS = 13;
/** DX-ONEPATH step 1(c): the keyed header's FORM: Pixi's keyed batch made, its frames drawn by queue row (E-201). */
export const PIXI_KEYED_FORM = Object.freeze({ ROWS: 1 });

/**
 * The navigation memory (W14 `navFlowfield.wasm`, created by navigationMemory.js). NavGrid reads its
 * header at byte 0 of the buffer it is given, so this memory starts with the nav buffer and has no guard
 * (no table slot is 0: the walkability is at byte 32). After it, the particle worker's flowfield scratch:
 * - state: a byte per cell (wall, settled, grid edges), dist (u16) and dir (u8) per cell;
 * - next, prev: the distance buckets' lists (i32 per cell); head: the buckets' heads (i32, 65 536 at most:
 *   the particle worker's scratch.maxDistance is capped at 65 535);
 * - sums: the smoothing's row sums (u32 per cell); quotient: its rounded quotients (NAV_QUOTIENT_BYTES);
 * - vectors: the smoothed Int8 pairs the slot is filled from; table: the kernel's column table;
 * - aG, aF, aCame, aGen, aHeap, aPos: astar_path's columns (E-207), u32 per cell; aPath: its path, u32 per cell (a
 *   path is never longer than the grid); aKey: the heap's keys beside its cells.
 * @param {number} navBytes NavGrid.calculateSABSize(...)
 * @param {number} cells gridWidth * gridHeight
 */
export function navigationMemoryRegions(navBytes, cells) {
  const n = cells | 0;
  return layoutRegions([
    { name: 'nav', owner: 'every worker (NavGrid); the particle worker writes the slots', bytes: navBytes | 0 },
    { name: 'state', owner: 'particle', bytes: n },
    { name: 'dist', owner: 'particle', bytes: n * 2 },
    { name: 'dir', owner: 'particle', bytes: n },
    { name: 'next', owner: 'particle', bytes: n * 4 },
    { name: 'prev', owner: 'particle', bytes: n * 4 },
    { name: 'head', owner: 'particle', bytes: NAV_MAX_BUCKETS * 4 },
    { name: 'sums', owner: 'particle', bytes: n * 4 },
    { name: 'quotient', owner: 'particle', bytes: NAV_QUOTIENT_BYTES },
    { name: 'vectors', owner: 'particle', bytes: n * 2 },
    { name: 'table', owner: 'particle', bytes: NAV_TABLE_SLOTS * 4 },
    { name: 'aG', owner: 'particle', bytes: n * 4 },
    { name: 'aF', owner: 'particle', bytes: n * 4 },
    { name: 'aCame', owner: 'particle', bytes: n * 4 },
    { name: 'aGen', owner: 'particle', bytes: n * 4 },
    { name: 'aHeap', owner: 'particle', bytes: n * 4 },
    { name: 'aPos', owner: 'particle', bytes: n * 4 },
    { name: 'aPath', owner: 'particle', bytes: n * 4 },
    { name: 'aKey', owner: 'particle', bytes: n * 4 },
  ]);
}

/** The flowfield's distance buckets: the particle worker's scratch.maxDistance + 1 at most. */
export const NAV_MAX_BUCKETS = 65536;
/** navFlowfield.c's QUOTIENT_BYTES: the 19 x 10 (sum, count) pairs of the smoothing. */
export const NAV_QUOTIENT_BYTES = 190;
/** Room for the nav kernel's column table (navFlowfieldClient.js FLOWFIELD_SLOTS). */
export const NAV_TABLE_SLOTS = 24;

/**
 * The particle memory (E-79 `particleIntegrate.wasm`, E-80 `particleLists.wasm`, created by
 * particleMemory.js). The ParticleComponent lays its columns out from byte 0 of its buffer in every
 * worker (Component.initializeArrays), so this memory starts with the component and has no guard:
 * the kernels take every column's offset from JS. After it:
 * - activeList, visibleList: published lists (publishedList.js; N-113, N-136): a header, then three
 *   copies of u16 [count, index …] with room for one index past the count; the kernel writes a copy
 *   their reader does not hold, Pixi takes the published active one, pre-render the visible one,
 *   and the integrate reads the indices of the active copy the kernel wrote that frame;
 * - stamp: stayOnTheFloor particles to stamp (u16);
 * - flat, heighted: the integrate's scratch lists (u16, 65 536 each);
 * - dead: the indices JS returns to the pool after the call, in order (u16);
 * - trig, trigAngle: particles whose angle needs Math.cos / Math.sin, and those angles (u16, f64);
 * - luts: the EXPO ease tables, copied from particleTween.js (f32);
 * - columns: one u32 byte offset per column the kernel reads; results: four i32.
 * E-129: past 65 535 particles every list and scratch list above is u32, and flat and heighted are the
 * pool's size (poolSlotBytes); up to 65 535 the regions are the 16-bit ones above.
 * @param {number} maxParticles
 * @param {number} componentBytes ParticleComponent.getBufferSize(maxParticles)
 * @param {number} lutFloats every EXPO table's entries together
 */
export function particleMemoryRegions(maxParticles, componentBytes, lutFloats) {
  const n = maxParticles | 0;
  const s = poolSlotBytes(n);
  const scratch = s === 2 ? 65536 : n;
  return layoutRegions([
    { name: 'component', owner: 'every worker (the ParticleComponent views)', bytes: componentBytes },
    { name: 'activeList', owner: 'particle; Pixi reads', bytes: publishedListBytes(n, 1) },
    { name: 'visibleList', owner: 'particle; pre-render reads', bytes: publishedListBytes(n, 1) },
    { name: 'stamp', owner: 'particle', bytes: n * s },
    { name: 'flat', owner: 'particle', bytes: scratch * s },
    { name: 'heighted', owner: 'particle', bytes: scratch * s },
    { name: 'dead', owner: 'particle', bytes: n * s },
    { name: 'trig', owner: 'particle', bytes: n * s },
    { name: 'trigAngle', owner: 'particle', bytes: n * 8 },
    { name: 'luts', owner: 'particle, read only', bytes: lutFloats * 4 },
    { name: 'columns', owner: 'particle, read only', bytes: CACHE_LINE_BYTES * 4 },
    { name: 'results', owner: 'particle', bytes: 16 },
  ]);
}

/**
 * The mesh batches' row and vertex record bytes: colliderFillBatch.js COLLIDER_FILL_STRIDE and MESH_UV_VERT_STRIDE
 * (E-453). That module loads Pixi, which the main thread does not; meshCornersLayout.test.js ties the two.
 */
export const MESH_FILL_ROW_BYTES = 72;
export const MESH_UV_VERT_BYTES = 64;
/** Room for the corner kernel's column table (meshCornersClient.js MESH_CORNER_SLOTS). */
export const MESH_CORNER_TABLE_SLOTS = 32;

/**
 * The mesh memory (E-76 W11 `meshCorners.wasm`, created by meshMemory.js on the main thread). MeshGeometry
 * lays its views out from byte 0 of its buffer in every worker, so this memory starts with the block and has
 * no guard: logic workers write the meshes there, Pixi reads them. After it, Pixi's:
 * - meshCornerTable: the kernel's column table (u32 byte offsets);
 * - per MESH layer k, in the order of the layer metadata: meshFillRows<k>, the fill batch's rows, and meshFillEntity<k>,
 *   their instance-to-entity list (u32 per row); meshUvVerts<k>, the UV batch's vertex records (E-453), with
 *   meshUvVertEntity<k>, each record's entity (u32), meshUvIndices<k>, the triangles' indices of the records (u32, 3
 *   a triangle), and meshUvIndexSpan<k>, each entity's first index there and their count (2 u32 per entity, none
 *   without records); meshLastVertGen<k>, meshFrameVertGen<k>, meshLastUvGen<k> and meshFrameUvGen<k>, the vertex
 *   and UV generations the layer drew and this frame's copies (u32 per entity, E-118). Pixi uploads the rows, the
 *   records and the indices from here.
 * @param {number} geometryBytes MeshGeometry.getBufferSize(maxVerts, maxIndices, entities)
 * @param {number} entities
 * @param {Array<{ fillRows: number, uvVerts: number, uvIndices: number }>} layers each MESH layer's batch capacities
 */
export function meshMemoryRegions(geometryBytes, entities, layers) {
  const e = entities | 0;
  const regions = [
    { name: 'meshGeometry', owner: 'every worker (MeshGeometry): logic writes, Pixi reads', bytes: geometryBytes | 0 },
    { name: 'meshCornerTable', owner: 'Pixi', bytes: MESH_CORNER_TABLE_SLOTS * 4 },
  ];
  for (let k = 0; k < layers.length; k++) {
    const fill = layers[k].fillRows | 0;
    const uvVerts = layers[k].uvVerts | 0;
    const uvIndices = layers[k].uvIndices | 0;
    regions.push(
      { name: `meshFillRows${k}`, owner: 'Pixi', bytes: fill * MESH_FILL_ROW_BYTES },
      { name: `meshUvVerts${k}`, owner: 'Pixi', bytes: uvVerts * MESH_UV_VERT_BYTES },
      { name: `meshFillEntity${k}`, owner: 'Pixi', bytes: fill * 4 },
      { name: `meshUvVertEntity${k}`, owner: 'Pixi', bytes: uvVerts * 4 },
      { name: `meshUvIndices${k}`, owner: 'Pixi', bytes: uvIndices * 4 },
      { name: `meshUvIndexSpan${k}`, owner: 'Pixi', bytes: uvVerts > 0 ? e * 8 : 0 },
      { name: `meshLastVertGen${k}`, owner: 'Pixi', bytes: e * 4 },
      { name: `meshFrameVertGen${k}`, owner: 'Pixi', bytes: e * 4 },
      { name: `meshLastUvGen${k}`, owner: 'Pixi', bytes: e * 4 },
      { name: `meshFrameUvGen${k}`, owner: 'Pixi', bytes: e * 4 },
    );
  }
  return layoutRegions(regions);
}

/**
 * Bytes the circle-pattern table may take: i32 [dr, dc] pairs for every radius up to
 * `maxCellRadius`, then i32 [first pair, pair count] per radius. A pattern of radius r fits in
 * the (2r + 3)² cells around its centre, so this bounds what the spatial workers write.
 */
export function spatialPatternTableBytes(maxCellRadius) {
  let cells = 0;
  for (let r = 0; r <= maxCellRadius; r++) cells += (2 * r + 3) * (2 * r + 3);
  return alignToLine(cells * 8) + alignToLine((maxCellRadius + 1) * 8);
}

/**
 * The same regions as a list, for a layout that appends more (the coexistence test).
 * With `gather` ({ gridBytes, patternBytes }), the regions of the WASM candidate gather (E-78)
 * follow the publish's:
 * - grid: the spatial grid cells (u8 count at each cell's first byte, entity ids after), each
 *   spatial worker writing its own rows, every worker reading;
 * - markers: one i32-per-entity dedup slice per spatial worker (its processedMarker);
 * - truncated: one u8-per-entity slice per spatial worker (its truncation flags);
 * - rebuilds: one u16 list slice per spatial worker (the entities whose lists rebuild this frame);
 * - patterns: the circle-pattern table, the same in every worker (spatialPatternTableBytes).
 */
export function spatialPublishRegionList(entityCount, maxNeighbors, spatialWorkers, gather = null, idBytes = 2, aggregates = null) {
  const count = entityCount | 0;
  const workers = Math.max(1, spatialWorkers | 0);
  // W8b: ids are 2 or 4 bytes (the scene's entity id width) in the rows, the lists and the rebuild lists.
  const id = idBytes === 4 ? 4 : 2;
  const rowBytes = count * (1 + (maxNeighbors | 0)) * id;
  const listStride = alignToLine(count * id);
  const regions = [
    { name: 'guard', owner: 'none', bytes: NULL_GUARD_BYTES },
    { name: 'pos', owner: 'spatial', bytes: count * 16 },
    { name: 'range', owner: 'spatial', bytes: count * 4 },
    { name: 'rows', owner: 'spatial (publish_batch)', bytes: rowBytes },
    { name: 'cand', owner: 'spatial', bytes: rowBytes },
    { name: 'lists', owner: 'spatial, one slice per worker', bytes: workers * listStride },
    { name: 'sync', owner: 'spatial, every worker (Atomics)', bytes: CACHE_LINE_BYTES },
  ];
  let strides = { listStride };
  if (gather) {
    const markerStride = alignToLine(count * 4);
    const truncatedStride = alignToLine(count);
    const rebuildStride = alignToLine(count * id);
    // order_batch_by_cell: a u32 histogram[256], then two u16 key lists and a list of ids, each of the entity count.
    const orderStride = alignToLine(1024 + count * (4 + id));
    regions.push(
      { name: 'grid', owner: 'spatial, each worker its own rows', bytes: gather.gridBytes },
      { name: 'markers', owner: 'spatial, one slice per worker', bytes: workers * markerStride },
      { name: 'truncated', owner: 'spatial, one slice per worker', bytes: workers * truncatedStride },
      { name: 'rebuilds', owner: 'spatial, one slice per worker', bytes: workers * rebuildStride },
      { name: 'patterns', owner: 'spatial, identical in every worker', bytes: gather.patternBytes },
      { name: 'orders', owner: 'spatial, one slice per worker', bytes: workers * orderStride },
    );
    strides = { listStride, markerStride, truncatedStride, rebuildStride, orderStride };
  }
  if (aggregates) regions.push(...neighborAggregateRegions(count, aggregates));
  return { regions, ...strides };
}

/**
 * E-199: the aggregates' regions (spatialPublishRegionList): the table and the class bytes, then the columns of each
 * output some type asks for. The names are the `<name>Byte` keys createSpatialPublishMemory hands on.
 * @param {number} count entities
 * @param {{ separation: boolean, cohesion: boolean, velocity: boolean, nearestSlots: number, classes: unknown[] }} spec
 */
function neighborAggregateRegions(count, spec) {
  const out = 'spatial (publish_batch_agg), each worker its own entities';
  const regions = [
    { name: 'aggTable', owner: 'spatial, identical in every worker', bytes: neighborAggregateTableBytes(spec) },
    { name: 'aggClass', owner: 'spatial, identical in every worker', bytes: count },
  ];
  if (spec.separation) {
    regions.push(
      { name: 'aggSeparationX', owner: out, bytes: count * 4 },
      { name: 'aggSeparationY', owner: out, bytes: count * 4 },
      { name: 'aggSeparationCount', owner: out, bytes: count * 2 },
    );
  }
  if (spec.cohesion) {
    regions.push(
      { name: 'aggCentroidX', owner: out, bytes: count * 4 },
      { name: 'aggCentroidY', owner: out, bytes: count * 4 },
      { name: 'aggCohesionCount', owner: out, bytes: count * 2 },
    );
  }
  if (spec.velocity) {
    regions.push(
      { name: 'aggAverageVelocityX', owner: out, bytes: count * 4 },
      { name: 'aggAverageVelocityY', owner: out, bytes: count * 4 },
    );
  }
  const slots = spec.nearestSlots | 0;
  if (slots > 0) {
    regions.push(
      { name: 'aggNearestIndex', owner: out, bytes: count * slots * 4 },
      { name: 'aggNearestDistanceSq', owner: out, bytes: count * slots * 4 },
      { name: 'aggNearestCount', owner: out, bytes: count * 2 },
    );
  }
  return regions;
}

/**
 * A stamp record of decalStamp.wasm: f64 x, y, scaleX, scaleY, alpha; u32 tint, blendMode, texture byte, width, height;
 * f32 the cosine and sine of its turn; a pad.
 */
export const DECAL_STAMP_BYTES = 72;
/** The stamps one flush holds; a frame with more flushes when the records are full. */
export const DECAL_MAX_STAMPS = 4096;
/** Room for the stamp kernel's column table (decalStampClient.js DECAL_SLOTS). */
export const DECAL_TABLE_SLOTS = 16;

/**
 * The decal memory (E-76 W26, decalMemory.js): the RGBA tiles at byte 0, where every worker views them (as it
 * viewed the tiles' own SharedArrayBuffer), then the stamp kernel's scratch. `touched` is a byte per tile the
 * kernel sets when it stamps one; the particle worker publishes those as the tiles' dirty flags after the call.
 * @param {number} tileBytes the tiles' bytes
 * @param {number} totalTiles
 * @param {number} textureBytes every decal texture's RGBA, each from a 64-byte line
 * @param {number} tilePixels a tile's side in pixels (the widest clip the column map holds)
 */
export function decalMemoryRegions(tileBytes, totalTiles, textureBytes, tilePixels) {
  return layoutRegions([
    { name: 'tiles', owner: 'particle writes; Pixi, main and logic read', bytes: tileBytes },
    { name: 'touched', owner: 'particle', bytes: totalTiles },
    { name: 'textures', owner: 'particle, read only', bytes: textureBytes },
    { name: 'stamps', owner: 'particle', bytes: DECAL_MAX_STAMPS * DECAL_STAMP_BYTES },
    // decalStamp.c's column map: two arrays of column_stride(tilePixels) u32.
    { name: 'columns', owner: 'particle', bytes: ((tilePixels + 6) & ~3) * 4 * 2 },
    { name: 'table', owner: 'particle', bytes: DECAL_TABLE_SLOTS * 4 },
    // W21c: the premultiply kernel's output, one tile, which Pixi copies into the tile's own array.
    { name: 'premultiplied', owner: 'Pixi', bytes: tilePixels * tilePixels * 4 },
  ]);
}
