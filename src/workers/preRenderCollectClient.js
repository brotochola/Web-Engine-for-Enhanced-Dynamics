// The WASM sprite collect (E-76 W4b): loads preRenderCollect.wasm onto the render-queue memory, where the scene
// keeps every column pre-render's sprite collect reads (Transform and its pose, SpriteRenderer, Collider; with
// physics, Phase 4, RigidBody and the published poses in Box2D's block) and the main collector it writes
// (renderQueueMemoryRegions' collect spec). collect_sprites and collect_sprites_turned walk the sprites as
// collectVisibleEntities' two loops did; a sprite with a layer mask, or whose sort line needs a frame not resolved
// yet, is handed back for collectRenderable in JS. The JS loops are tests/reference/preRenderCollectJs.mjs.
// E-618: with the cull on, collect_screen first leaves the sprites clearly off the view out of the list they walk.
// E-520: collect_decorations walks the visible decorations as collectVisibleDecorations' loops did, on a copy of the
// particle worker's published list in the memory (DecorationComponent is among the emit's blocks); an attached or masked
// decoration is handed back to the JS.
// E-598: collect_roots walks the characters of pieces (AdobeAnimComponent, then LpcAnimComponent), in the sprites' table.

import { loadWasmKernel } from '../util/wasmKernel.js';
import { COLLECT_TABLE_SLOTS } from '../util/wasmMemoryMap.js';
import { engineWasmUrl } from '../wasm/engine.js';
import { putColumn } from '../util/wasmColumnTable.js';


/** wasm/preRenderCollect.c's column table, slot for slot. */
export const COLLECT_SLOTS = [
  'list', 'listU32', 'tActive', 'tX', 'tY', 'tRotC', 'tRotS',
  'sActive', 'sVisible', 'sHalfW', 'sHalfH', 'sSheet', 'sMask', 'cVisualRange',
  'oY', 'oType', 'oIndex', 'oX', 'oPy', 'oRotC', 'oRotS', 'results',
  'bActive', 'pX', 'pY', 'pRotC', 'pRotS', 'qX', 'qY', 'qRotC', 'qRotS', 'bInterpolate',
  'sAnchorX', 'sAnchorY', 'sScaleX', 'sScaleY', 'sInherit', 'sFaceC', 'sFaceS',
  'eLastTexture', 'eFrameW', 'eFrameH', 'eFrames',
  // E-520, collect_decorations.
  'dList', 'dListU32', 'dParent', 'dParentU32',
  'dMask', 'dX', 'dY', 'dOffX', 'dOffY', 'dSortOffY', 'dInnerZ', 'dRotC', 'dRotS', 'dFoot',
  // DX-WORLD3D: Transform.z and the collector's z column.
  'tZ', 'oZ',
  // ShadowCaster.active, which the walks of a frame with something in the air read (collect_sprites_aloft).
  'cCasts',
];
/** The kernel's mode bits: the bodies' published poses, the foot-line sort key. */
export const COLLECT_MODE_BODIES = 1;
export const COLLECT_MODE_SORT_Y = 2;
if (COLLECT_SLOTS.length > COLLECT_TABLE_SLOTS) throw new Error('preRenderCollect: the column table outgrew its region');
const SLOT = Object.fromEntries(COLLECT_SLOTS.map((name, k) => [name, k]));

export async function bindPreRenderCollect(memory, collect) {
  const k = await loadWasmKernel('preRenderCollect', engineWasmUrl, memory,
    ['collect_screen', 'collect_sprites', 'collect_sprites_turned', 'collect_sprites_aloft', 'collect_sprites_turned_aloft', 'any_nonzero',
      'collect_decorations', 'collect_roots']);
  const buffer = memory.buffer;
  const table = new Uint32Array(buffer, collect.tableByte, COLLECT_SLOTS.length);
  table[SLOT.listU32] = 1;
  table[SLOT.results] = collect.resultsByte;
  const decorations = collect.decoListByte > 0 ? collect.decorations | 0 : 0;
  return {
    buffer,
    collectScreen: k.collect_screen,
    collectSprites: k.collect_sprites,
    collectSpritesTurned: k.collect_sprites_turned,
    collectSpritesAloft: k.collect_sprites_aloft,
    collectSpritesTurnedAloft: k.collect_sprites_turned_aloft,
    anyNonzero: k.any_nonzero,
    collectDecorations: k.collect_decorations,
    collectRoots: k.collect_roots,
    // E-520: the visible decorations' copy, viewed at both slot widths (room for `decorations` ids).
    decoList16: new Uint16Array(buffer, decorations > 0 ? collect.decoListByte : 0, decorations > 0 ? decorations : 0),
    decoList32: new Uint32Array(buffer, decorations > 0 ? collect.decoListByte : 0, decorations > 0 ? decorations : 0),
    decoListByte: decorations > 0 ? collect.decoListByte : 0,
    decorations,
    table,
    tableByte: collect.tableByte,
    results: new Int32Array(buffer, collect.resultsByte, 4),
    list: new Uint32Array(buffer, collect.listByte, collect.entities),
    listByte: collect.listByte,
    // E-217: the sprite query's view the list holds a copy of (null: another list, or none yet), and its length.
    listIds: null,
    listCount: 0,
    // E-618: the ids the cull's screen kept (none: a memory without the region), and the frames until it is tried again.
    kept: new Uint32Array(buffer, collect.keptByte > 0 ? collect.keptByte : 0, collect.keptByte > 0 ? collect.entities : 0),
    keptByte: collect.keptByte > 0 ? collect.keptByte : 0,
    screenPause: 0,
    // This frame's COLLECT_MODE_* bits, from writeCollectColumns.
    mode: 0,
  };
}

/**
 * The column table for this frame (the collector's pose columns are the queue buffer being written), and b.mode:
 * the bodies' poses when the worker latched one (the generation this frame reads, and the one before it), the
 * foot-line sort key when the worker Y-sorts (with the emit kernel's copy of the frame sizes: none before its texture
 * tables, and a sprite whose frame is then out of them is sized 0). False when a column the collect reads is not in
 * the memory: the frame collects no sprite.
 */
export function writeCollectColumns(b, worker, Transform, SpriteRenderer, Collider, ShadowCaster) {
  const t = b.table;
  const buffer = b.buffer;
  // A column the scene has must be in the memory; one it lacks is 0, which the kernel reads as absent.
  let ok = 1;
  ok &= putColumn(t, SLOT.tActive, Transform.active, true, buffer);
  ok &= putColumn(t, SLOT.tX, Transform.x, true, buffer);
  ok &= putColumn(t, SLOT.tY, Transform.y, true, buffer);
  ok &= putColumn(t, SLOT.tRotC, Transform.rotC, false, buffer);
  ok &= putColumn(t, SLOT.tRotS, Transform.rotS, false, buffer);
  ok &= putColumn(t, SLOT.tZ, Transform.z, true, buffer);
  ok &= putColumn(t, SLOT.cCasts, worker._castAloft ? ShadowCaster.active : null, worker._castAloft, buffer);
  ok &= putColumn(t, SLOT.sActive, SpriteRenderer.active, true, buffer);
  ok &= putColumn(t, SLOT.sVisible, SpriteRenderer.renderVisible, true, buffer);
  ok &= putColumn(t, SLOT.sHalfW, SpriteRenderer.boundsHalfW, false, buffer);
  ok &= putColumn(t, SLOT.sHalfH, SpriteRenderer.boundsHalfH, false, buffer);
  ok &= putColumn(t, SLOT.sSheet, SpriteRenderer.spritesheetId, false, buffer);
  ok &= putColumn(t, SLOT.sMask, SpriteRenderer.layerMask, false, buffer);
  ok &= putColumn(t, SLOT.cVisualRange, Collider.visualRange, false, buffer);
  ok &= putColumn(t, SLOT.oY, worker._renderableY, true, buffer);
  ok &= putColumn(t, SLOT.oType, worker._renderableType, true, buffer);
  ok &= putColumn(t, SLOT.oIndex, worker._renderableIndex, true, buffer);
  ok &= putColumn(t, SLOT.oX, worker._collectPx, true, buffer);
  ok &= putColumn(t, SLOT.oPy, worker._collectPy, true, buffer);
  ok &= putColumn(t, SLOT.oRotC, worker._collectRotC, true, buffer);
  ok &= putColumn(t, SLOT.oRotS, worker._collectRotS, true, buffer);
  ok &= putColumn(t, SLOT.oZ, worker._collectZ, true, buffer);
  let mode = 0;
  const bodies = worker._poseX && worker._rbActive ? worker._rbActive : null;
  const live = bodies !== null;
  ok &= putColumn(t, SLOT.bActive, bodies, false, buffer);
  ok &= putColumn(t, SLOT.pX, live ? worker._poseX : null, live, buffer);
  ok &= putColumn(t, SLOT.pY, live ? worker._poseY : null, live, buffer);
  ok &= putColumn(t, SLOT.pRotC, live ? worker._poseRotC : null, live, buffer);
  ok &= putColumn(t, SLOT.pRotS, live ? worker._poseRotS : null, live, buffer);
  // The generation before it: none until the second publish (0, and the kernel does not interpolate).
  const prev = live && Boolean(worker._prevPoseX);
  ok &= putColumn(t, SLOT.qX, prev ? worker._prevPoseX : null, false, buffer);
  ok &= putColumn(t, SLOT.qY, prev ? worker._prevPoseY : null, prev, buffer);
  ok &= putColumn(t, SLOT.qRotC, prev ? worker._prevPoseRotC : null, prev, buffer);
  ok &= putColumn(t, SLOT.qRotS, prev ? worker._prevPoseRotS : null, prev, buffer);
  t[SLOT.bInterpolate] = worker.interpolatePhysicsPose ? 1 : 0;
  if (live) mode |= COLLECT_MODE_BODIES;
  const sortY = Boolean(worker._entitySortY);
  const emit = sortY ? worker._emitWasm : null;
  if (sortY && !emit) ok = 0;
  // N-140: the anchors serve the cull's reach as well as the sort line.
  ok &= putColumn(t, SLOT.sAnchorX, SpriteRenderer.anchorX, sortY, buffer);
  ok &= putColumn(t, SLOT.sAnchorY, SpriteRenderer.anchorY, sortY, buffer);
  ok &= putColumn(t, SLOT.sScaleX, sortY ? SpriteRenderer.scaleX : null, sortY, buffer);
  ok &= putColumn(t, SLOT.sScaleY, sortY ? SpriteRenderer.scaleY : null, sortY, buffer);
  const inherit = sortY ? SpriteRenderer.inheritTransformRotation : null;
  ok &= putColumn(t, SLOT.sInherit, inherit, false, buffer);
  ok &= putColumn(t, SLOT.sFaceC, inherit ? SpriteRenderer.spriteRotC : null, Boolean(inherit), buffer);
  ok &= putColumn(t, SLOT.sFaceS, inherit ? SpriteRenderer.spriteRotS : null, Boolean(inherit), buffer);
  ok &= putColumn(t, SLOT.eLastTexture, sortY ? worker.entityLastTextureId : null, sortY, buffer);
  t[SLOT.eFrameW] = emit ? emit.frameWidthByte : 0;
  t[SLOT.eFrameH] = emit ? emit.frameHeightByte : 0;
  t[SLOT.eFrames] = emit ? emit.frames : 0;
  if (sortY) mode |= COLLECT_MODE_SORT_Y;
  b.mode = mode;
  return ok === 1;
}

/**
 * Point the table at the sprite query's list, copied into the memory, or at none (a scan of every index). `published`:
 * ids is a query's published view (Query.queryActiveEntities), which comes back the same object only while no publish
 * came (E-217), so the copy the memory holds of it is kept: 200 000 ids a frame in BunnyMark, whose population does
 * not change. Any other list is copied each time.
 */
export function writeCollectList(b, ids, n = ids ? ids.length : 0, published = false) {
  if (ids && n > 0) {
    if (!published || ids !== b.listIds || n !== b.listCount) {
      b.list.set(n === ids.length ? ids : ids.subarray(0, n));
      b.listIds = published ? ids : null;
      b.listCount = n;
    }
    b.table[SLOT.list] = b.listByte;
    return ids.length;
  }
  b.table[SLOT.list] = 0;
  return 0;
}

/** Frames the cull goes without its screen after one in which it left out less than a quarter of the list. */
const SCREEN_PAUSE = 32;

/**
 * E-618: the list's sprites that may be in the view (collect_screen; its arguments are the view in screen px), in b.kept and
 * in the table for the walk to take in the list's place. Returns how many, or -1 when the walk takes the list itself: the
 * screen paused, as where most sprites are in the view and it only costs, or left none out.
 * @param {Awaited<ReturnType<typeof bindPreRenderCollect>>} b
 * @returns {number}
 */
export function screenCollectList(b, count, zoom, midX, midY, halfW, halfH, rotC, rotS, liftK, aloft) {
  if (b.keptByte === 0) return -1;
  if (b.screenPause > 0) {
    b.screenPause--;
    return -1;
  }
  const kept = b.collectScreen(b.tableByte, count, b.keptByte, zoom, midX, midY, halfW, halfH, rotC, rotS, liftK, aloft ? 1 : 0);
  if (kept * 4 > count * 3) b.screenPause = SCREEN_PAUSE;
  if (kept === count) return -1;
  b.table[SLOT.list] = b.keptByte;
  return kept;
}

/**
 * E-598: collect_roots' columns for this frame: those of `C` (AdobeAnimComponent or LpcAnimComponent) in the sprites' slots,
 * whose walk is over, in the table whose Transform, poses and collector writeCollectColumns wrote. False when one is outside
 * the memory.
 * @param {Awaited<ReturnType<typeof bindPreRenderCollect>>} b
 * @returns {boolean}
 */
export function writeRootColumns(b, C) {
  const t = b.table;
  const buffer = b.buffer;
  let ok = 1;
  ok &= putColumn(t, SLOT.sActive, C.active, true, buffer);
  ok &= putColumn(t, SLOT.sVisible, C.renderVisible, true, buffer);
  ok &= putColumn(t, SLOT.sHalfW, C.boundsHalfW, true, buffer);
  ok &= putColumn(t, SLOT.sHalfH, C.boundsHalfH, true, buffer);
  ok &= putColumn(t, SLOT.sScaleX, C.scaleX, true, buffer);
  ok &= putColumn(t, SLOT.sScaleY, C.scaleY, true, buffer);
  ok &= putColumn(t, SLOT.sMask, C.layerMask, false, buffer);
  return ok === 1;
}

/**
 * E-520: collect_decorations' table for this frame: `visible`'s first `count` ids (the particle worker's published list,
 * its count at [0]) copied into the memory, DecorationComponent's columns the collect reads and its depthFootDy, and the
 * main collector (the queue buffer being written, as writeCollectColumns points it). False when the kernel cannot take
 * the frame: no list region or no room for the ids, or a column outside the memory.
 * @param {Awaited<ReturnType<typeof bindPreRenderCollect>>} b
 * @returns {boolean}
 */
export function writeDecorationCollect(b, worker, DecorationComponent, visible, count) {
  if (count > b.decorations || !visible) return false;
  const t = b.table;
  const buffer = b.buffer;
  let ok = 1;
  const parent = DecorationComponent.parentEntityIndex;
  ok &= putColumn(t, SLOT.dParent, parent, true, buffer);
  t[SLOT.dParentU32] = parent && parent.BYTES_PER_ELEMENT === 4 ? 1 : 0;
  ok &= putColumn(t, SLOT.dMask, DecorationComponent.layerMask, true, buffer);
  ok &= putColumn(t, SLOT.dX, DecorationComponent.x, true, buffer);
  ok &= putColumn(t, SLOT.dY, DecorationComponent.y, true, buffer);
  ok &= putColumn(t, SLOT.dOffX, DecorationComponent.offsetX, true, buffer);
  ok &= putColumn(t, SLOT.dOffY, DecorationComponent.offsetY, true, buffer);
  ok &= putColumn(t, SLOT.dSortOffY, DecorationComponent.sortOffsetY, true, buffer);
  ok &= putColumn(t, SLOT.dInnerZ, DecorationComponent.innerZ, true, buffer);
  ok &= putColumn(t, SLOT.dRotC, DecorationComponent.rotC, true, buffer);
  ok &= putColumn(t, SLOT.dRotS, DecorationComponent.rotS, true, buffer);
  ok &= putColumn(t, SLOT.dFoot, DecorationComponent.depthFootDy, true, buffer);
  ok &= putColumn(t, SLOT.oY, worker._renderableY, true, buffer);
  ok &= putColumn(t, SLOT.oType, worker._renderableType, true, buffer);
  ok &= putColumn(t, SLOT.oIndex, worker._renderableIndex, true, buffer);
  ok &= putColumn(t, SLOT.oX, worker._collectPx, true, buffer);
  ok &= putColumn(t, SLOT.oPy, worker._collectPy, true, buffer);
  ok &= putColumn(t, SLOT.oRotC, worker._collectRotC, true, buffer);
  ok &= putColumn(t, SLOT.oRotS, worker._collectRotS, true, buffer);
  ok &= putColumn(t, SLOT.oZ, worker._collectZ, true, buffer);
  if (ok !== 1) return false;
  const wide = visible.BYTES_PER_ELEMENT === 4;
  if (wide) b.decoList32.set(visible.subarray(1, 1 + count));
  else b.decoList16.set(visible.subarray(1, 1 + count));
  t[SLOT.dList] = b.decoListByte;
  t[SLOT.dListU32] = wide ? 1 : 0;
  return true;
}
