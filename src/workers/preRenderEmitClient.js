// The WASM emit (E-76 W4a, E-112): loads preRenderEmit.wasm onto the render-queue memory, where the scene
// keeps every column pre-render's emit reads (the SpriteRenderer, ShadowCaster and DecorationComponent
// blocks, both queue buffers, the collector, the animation state; see renderQueueMemoryRegions). emit_rows
// writes the full emit's sprite and decoration rows with the JS's bits (W4d: the bullet and trail rows too, when
// BulletComponent is in the memory, writeEmitBulletColumns; the glow rows when LightEmitter is, writeEmitGlowColumns; the
// particle rows when ParticleComponent is, writeEmitParticleColumns; the LiquidFun rows when its render buffer is,
// writeEmitLiquidFunColumns); the rows of other types, the play-once ends and the
// missing textures come back as lists, and pre-render acts on them in JS.
// W4c: persist_frame (the check and the poses-only pass in one walk, E-116) and persist_remember are the
// entity queue's persist path, on the same table with the rows each queue buffer last held
// (writePersistColumns); persist_take_dirty takes the sprites' renderDirty before a full emit (N-408).
// W27, DX-GPUANIM phase 6: with the Adobe regions, emit_rows also writes each piece root (AdobeAnimComponent and
// LpcAnimComponent: writeEmitAdobeColumns) as one row the GPU expands, read with a copy of the registry's assets
// (writeEmitAdobeAssets), or none while the keyed queue holds them back (no pieces column). DX-ONEPATH: it never
// expands a root on the CPU.

import { CLIP_TIMING_WORDS } from '../core/animationClips.js';
import { PLACE_FLOATS } from '../core/pieceTables.js';
import { pieceClipBases, pieceClipMaxLayers } from '../render/pieceClipTable.js';
import { loadWasmKernel } from '../util/wasmKernel.js';
import {
  EMIT_ADOBE_ASSET_BYTES, EMIT_ADOBE_MAX_ASSETS, EMIT_PARAM_DOUBLES, EMIT_TABLE_SLOTS, emitTextureTablesLayout,
  sheetStateSpan,
} from '../util/wasmMemoryMap.js';
import { engineWasmUrl } from '../wasm/engine.js';


/** wasm/preRenderEmit.c's column table, slot for slot. */
export const EMIT_SLOTS = [
  'cType', 'cIndex', 'cY', 'stashX', 'stashY', 'stashRc', 'stashRs',
  'sScaleX', 'sScaleY', 'sAlpha', 'sTint', 'sAnchorX', 'sAnchorY', 'sInherit', 'sRotC', 'sRotS',
  'sRepeatX', 'sRepeatY', 'sTileMode', 'sTileOffU', 'sTileOffV', 'sHalfW', 'sHalfH',
  'sSheet', 'sAnim', 'sAnimated', 'sRate', 'sLoop', 'sZ',
  'scActive', 'scH', 'scOffX', 'scOffY',
  'dScaleX', 'dScaleY', 'dAlpha', 'dTint', 'dTexture', 'dAnchorX', 'dAnchorY',
  'aFrame', 'aLastTex',
  'tSheetSpans', 'tSheets', 'tFrameCount', 'tFrameStart', 'tAnims', 'tFrameW', 'tFrameH', 'tFrames',
  'qX', 'qY', 'qScaleX', 'qScaleY', 'qRotC', 'qRotS', 'qAlpha', 'qTint', 'qTexture', 'qAnchorX', 'qAnchorY',
  'qType', 'qSortKey', 'qRepeatX', 'qRepeatY', 'qTileMode', 'qTileOffU', 'qTileOffV', 'qTileMulX',
  'qTileMulY', 'qShadowH', 'qShadowOffX', 'qShadowOffY',
  'rWarns', 'rForeign', 'rCounts',
  'sDirty', 'pType', 'pEntity', 'pFrame', 'pAnim', 'aEntities',
  'aaActive', 'aaStart', 'aaRate', 'aaLoop', 'aaAsset', 'aaClip',
  'aaScaleX', 'aaScaleY', 'aaAnchorX', 'aaAnchorY', 'aaRotC', 'aaRotS', 'aaAlpha', 'aaTint',
  'adDir', 'adAssets',
  'bActive', 'bX', 'bY', 'bStartX', 'bStartY', 'bOffsetY', 'bScale', 'bAlpha', 'bTint', 'bTexture',
  'bSpriteRotC', 'bSpriteRotS', 'bRotC', 'bRotS', 'bTrailWidth', 'bAnchorX', 'bAnchorY', 'bTrailTexture',
  'lColor', 'lBrightness', 'lRadius', 'lGlowOffset', 'lGlow', 'tX', 'tY', 'lGlowTexture',
  'pcX', 'pcY', 'pcZ', 'pcScaleX', 'pcScaleY', 'pcFlipX', 'pcFlipY', 'pcRotC', 'pcRotS', 'pcAlpha', 'pcTint',
  'pcTexture', 'pcFlat', 'pcView', 'pcWhiteTexture', 'eParams',
  'lfX', 'lfY', 'lfScaleX', 'lfScaleY', 'lfAlpha', 'lfBaseAlpha', 'lfRotC', 'lfRotS', 'lfTint', 'lfTexture',
  'lfPrevX', 'lfPrevY', 'lfPrevCount',
  'qKey',
  // E-177: SpriteRenderer.keyedDirty, the statics changes the keyed frames have not been told of.
  'sKeyedDirty',
  // E-188: the keyed decorations' records, the key of decoration slot 0 and the records' epoch.
  'dKeyed', 'dKeyBase', 'dKeyEpoch',
  // DX-LIGHTOFFSET: the glow rows' light offset, and the light entity's facing that turns it.
  'lOffsetX', 'lOffsetY', 'tRotC', 'tRotS',
  // DX-FACES: a decoration's normal and height, for its row's tile offsets (0: a scene without faces).
  'dFaceOct', 'dFaceZ',
  // E-194: the keyed LiquidFun particles' records, the key of particle 0 and how many records there are.
  'lfKeyed', 'lfKeyBase', 'lfKeyedCount',
  // E-194 step 2: the compare epoch each particle's record was last checked at, and the current one (a value).
  'lfChecked', 'lfCmpEpoch',
  // E-312, keyed frames v2: the change frames (entities, keyed decorations, LiquidFun particles), the queue frame being
  // written and the one Pixi last drew keyed (values).
  'kChange', 'dChange', 'lfChange', 'kFrame', 'kSince',
  // E-312 step 2: 1 when nothing reads an unmarked keyed sprite row's statics this frame (a value).
  'kSkip',
  // DX-GLOWRADIUS: the glow rows' halo radius (LightEmitter.glowRadius).
  'lGlowRadius',
  // N-450: DecorationComponent.depthFootDy, for the depth foot codes of the decoration rows that are no face (0: the
  // camera draws no pixel depth).
  'dDepthFoot',
  // E-492: the key of particle slot 0 and how many particle slots are keyed (values; 0: particle rows keyless).
  'pKeyBase', 'pKeyedCount',
  // DX-GPUANIM: the sprites' clock starts (SpriteRenderer.animationStart; sRate above is animationRate) and the frame's
  // clock time (a value: the worker's _clockNow). Phase 4: the keyed queue's animation records (renderQueueLayout's
  // animStart and animWord), 0 where Pixi does not pick the frames.
  'sStart', 'clockNow', 'qAnimStart', 'qAnimWord',
  // DX-GPUANIM phase 5: LpcAnimComponent's columns (EMIT_LPC_COLUMNS), in the Adobe ones' order.
  'lpActive', 'lpStart', 'lpRate', 'lpLoop', 'lpAsset', 'lpClip',
  'lpScaleX', 'lpScaleY', 'lpAnchorX', 'lpAnchorY', 'lpRotC', 'lpRotS', 'lpAlpha', 'lpTint',
  // DX-GPUANIM phase 6: the instance counts of a keyed queue whose piece roots the GPU expands (none: the roots have no
  // row), SpriteRenderer.active and the roots' last emitted records.
  'qPieces', 'sActive', 'rootKeyed',
  // DX-ONEPATH decision 2: the sheet map, the global animation of each (sheet, state) from its sheet's span (tSheetSpans).
  'tSheetMap',
  // DX-WORLD3D: the collector's z column and the queue's (each row's height above the floor).
  'stashZ', 'qZ',
  // DX-WORLD3D 1d: Transform.z, for the glow rows (a halo rises with its entity).
  'tZ',
  // N-505: DecorationComponent.owner, the id in a keyed decoration's G-buffer word (0: no G-buffer).
  'dOwner',
];
if (EMIT_SLOTS.length > EMIT_TABLE_SLOTS) throw new Error('preRenderEmit: the column table outgrew its region');
const SLOT = Object.fromEntries(EMIT_SLOTS.map((name, k) => [name, k]));

/** emit_rows's flags: emitSpriteQueue's loop invariants. */
export const EMIT_SORT_KEY = 1;
export const EMIT_Y_SORT = 2;
export const EMIT_TILES_DIRTY = 4;
export const EMIT_BOUNDS = 8;
/** persist_frame's flag for a scene without ShadowCaster (E-117): the shadow terms stay the full emit's zeros. */
export const EMIT_NO_CASTERS = 16;
/** A persist frame's emit_rows: every row but the sprites, which persist_frame (or the JS persist path) wrote. */
export const EMIT_OTHERS_ONLY = 128;
/** E-557: persist_frame's, for a keyed queue: every sprite of the buffer's rows was in the queue frame before. */
export const EMIT_SEEN = 256;
/** E-557: the buffer's keys hold marks, or a change Pixi may not have drawn: the walk writes them. */
export const EMIT_MARKS = 512;
/** What JS reads back from emit_rows when it declined the frame (u32 0xffffffff as an i32). */
export const EMIT_DECLINED = -1;
/** What persist_frame returns when the rows are not the ones the buffer last held (W4c). */
export const EMIT_PERSIST_MISS = -1;
/** Warning kinds in the warns list. */
export const EMIT_WARN_NO_ANIM = 0;
export const EMIT_WARN_NO_START = 1;
export const EMIT_WARN_DECO_START = 2;
export const EMIT_WARN_BULLET_START = 3;
export const EMIT_WARN_PARTICLE_START = 4;
export const EMIT_WARN_LF_START = 5;

/** The component columns the kernel reads, by slot: [slot, component field]. */
export const EMIT_SPRITE_COLUMNS = [
  ['sScaleX', 'scaleX'], ['sScaleY', 'scaleY'], ['sAlpha', 'alpha'], ['sTint', 'tint'], ['sAnchorX', 'anchorX'],
  ['sAnchorY', 'anchorY'], ['sInherit', 'inheritTransformRotation'], ['sRotC', 'spriteRotC'], ['sRotS', 'spriteRotS'],
  ['sRepeatX', 'repeatX'], ['sRepeatY', 'repeatY'], ['sTileMode', 'tileMode'], ['sTileOffU', 'tileOffsetU'],
  ['sTileOffV', 'tileOffsetV'], ['sHalfW', 'boundsHalfW'], ['sHalfH', 'boundsHalfH'], ['sSheet', 'spritesheetId'],
  ['sAnim', 'animationState'], ['sAnimated', 'isAnimated'], ['sRate', 'animationRate'], ['sLoop', 'loop'],
  ['sStart', 'animationStart'],
];
export const EMIT_CASTER_COLUMNS = [['scActive', 'active'], ['scH', 'heightMultiplier'], ['scOffX', 'anchorOffsetX'], ['scOffY', 'anchorOffsetY']];
export const EMIT_DECORATION_COLUMNS = [
  ['dScaleX', 'scaleX'], ['dScaleY', 'scaleY'], ['dAlpha', 'alpha'], ['dTint', 'tint'], ['dTexture', 'textureId'],
  ['dAnchorX', 'anchorX'], ['dAnchorY', 'anchorY'],
];
/** The queue columns the kernel writes, by slot: [slot, pre-render field]. */
export const EMIT_QUEUE_COLUMNS = [
  ['qX', 'renderQueueX'], ['qY', 'renderQueueY'], ['qScaleX', 'renderQueueScaleX'], ['qScaleY', 'renderQueueScaleY'],
  ['qRotC', 'renderQueueRotC'], ['qRotS', 'renderQueueRotS'], ['qAlpha', 'renderQueueAlpha'], ['qTint', 'renderQueueTint'],
  ['qTexture', 'renderQueueTextureId'], ['qAnchorX', 'renderQueueAnchorX'], ['qAnchorY', 'renderQueueAnchorY'],
  ['qZ', 'renderQueueZ'],
];
/** W27: AdobeAnimComponent's columns the kernel reads, by slot (DX-GPUANIM: the clock's start and rate). */
export const EMIT_ADOBE_COLUMNS = [
  ['aaActive', 'active'], ['aaStart', 'animationStart'], ['aaRate', 'animationRate'], ['aaLoop', 'loop'],
  ['aaAsset', 'assetId'], ['aaClip', 'clipId'], ['aaScaleX', 'scaleX'], ['aaScaleY', 'scaleY'], ['aaAnchorX', 'anchorX'],
  ['aaAnchorY', 'anchorY'], ['aaRotC', 'rotC'], ['aaRotS', 'rotS'], ['aaAlpha', 'alpha'], ['aaTint', 'tint'],
];
/** DX-GPUANIM phase 5: LpcAnimComponent's, by slot: a .lpc character's root reads them instead (preRenderEmit.c PieceCols). */
export const EMIT_LPC_COLUMNS = EMIT_ADOBE_COLUMNS.map(([slot, column]) => [`lp${slot.slice(2)}`, column]);
/** W4d: BulletComponent's columns the bullet and trail rows read, by slot (a trail starts at startX, startY). */
export const EMIT_BULLET_COLUMNS = [
  ['bActive', 'active'], ['bX', 'x'], ['bY', 'y'], ['bStartX', 'startX'], ['bStartY', 'startY'], ['bOffsetY', 'offsetY'],
  ['bScale', 'scale'], ['bAlpha', 'alpha'], ['bTint', 'tint'], ['bTexture', 'textureId'], ['bSpriteRotC', 'spriteRotC'],
  ['bSpriteRotS', 'spriteRotS'], ['bRotC', 'bulletRotC'], ['bRotS', 'bulletRotS'], ['bTrailWidth', 'trailWidth'],
  ['bAnchorX', 'anchorX'], ['bAnchorY', 'anchorY'],
];
/** The glow rows' LightEmitter columns, by slot; with Transform's x, y and facing (tX, tY, tRotC, tRotS) of the light's entity. */
export const EMIT_GLOW_COLUMNS = [
  ['lColor', 'color'], ['lBrightness', 'brightness'], ['lRadius', 'radius'],
  ['lGlowOffset', 'glowOffsetY'], ['lGlow', 'glow'], ['lOffsetX', 'offsetX'], ['lOffsetY', 'offsetY'],
  ['lGlowRadius', 'glowRadius'],
];
/** The particle rows' ParticleComponent columns, by slot; flat and viewMode may be missing (emitSpriteQueue tests them). */
export const EMIT_PARTICLE_COLUMNS = [
  ['pcX', 'x'], ['pcY', 'y'], ['pcZ', 'z'], ['pcScaleX', 'scaleX'], ['pcScaleY', 'scaleY'], ['pcFlipX', 'flipX'],
  ['pcFlipY', 'flipY'], ['pcRotC', 'rotC'], ['pcRotS', 'rotS'], ['pcAlpha', 'alpha'], ['pcTint', 'tint'], ['pcTexture', 'textureId'],
];
export const EMIT_PARTICLE_OPTIONAL_COLUMNS = [['pcFlat', 'flat'], ['pcView', 'viewMode']];
/** The LiquidFun rows' render buffer columns, by slot (pre-render's liquidFun views; baseAlpha may be missing). */
export const EMIT_LF_COLUMNS = [
  ['lfX', 'x'], ['lfY', 'y'], ['lfScaleX', 'scaleX'], ['lfScaleY', 'scaleY'], ['lfAlpha', 'alpha'], ['lfRotC', 'rotC'],
  ['lfRotS', 'rotS'], ['lfTint', 'tint'], ['lfTexture', 'textureId'],
];
/** W27: what an asset directory record says of its asset (preRenderEmit.c ASSET_*): none (or one the tables could not take), in them. */
export const EMIT_ADOBE_NONE = 0;
export const EMIT_ADOBE_IN = 1;
/**
 * The record's u32 words (preRenderEmit.c AdobeAsset). DX-GPUANIM phase 5: a `.lpc` asset's clip timing rows
 * (animationClips.js CLIP_TIMING_WORDS a clip) and its LUT (u16); phase 6: its first global piece clip and its clips'
 * most layers (u16).
 */
const REC = {
  kind: 0, clipCountLen: 1, clipCount: 2, clipRateLen: 3, clipRate: 4,
  timingLen: 5, timing: 6, lutLen: 7, lut: 8,
  pieceBase: 9, maxLayersLen: 10, maxLayers: 11,
};
const REC_WORDS = EMIT_ADOBE_ASSET_BYTES / 4;

/** Queue columns pre-render may not have (0 in the table, the kernel skips them). */
export const EMIT_OPTIONAL_QUEUE_COLUMNS = [
  ['qType', 'renderQueueType'], ['qSortKey', 'renderQueueSortKey'], ['qRepeatX', 'renderQueueRepeatX'],
  ['qRepeatY', 'renderQueueRepeatY'], ['qTileMode', 'renderQueueTileMode'], ['qTileOffU', 'renderQueueTileOffsetU'],
  ['qTileOffV', 'renderQueueTileOffsetV'], ['qTileMulX', 'renderQueueTileMulX'], ['qTileMulY', 'renderQueueTileMulY'],
  ['qShadowH', 'renderQueueShadowH'], ['qShadowOffX', 'renderQueueShadowOffX'], ['qShadowOffY', 'renderQueueShadowOffY'],
];

/**
 * Bind the kernel to the render-queue memory.
 * @param {WebAssembly.Memory} memory
 * @param {Record<string, number>} emit createRenderQueueMemory's layout.emit
 */
export async function bindPreRenderEmit(memory, emit) {
  const k = await loadWasmKernel('preRenderEmit', engineWasmUrl, memory, ['emit_rows', 'persist_frame', 'persist_take_dirty', 'persist_remember', 'persist_seen']);
  const buffer = memory.buffer;
  const table = new Uint32Array(buffer, emit.tableByte, EMIT_SLOTS.length);
  table[SLOT.rWarns] = emit.warnsByte;
  table[SLOT.rForeign] = emit.foreignByte;
  table[SLOT.rCounts] = emit.resultsByte;
  table[SLOT.eParams] = emit.paramsByte;
  return {
    buffer,
    emitRows: k.emit_rows,
    persistFrame: k.persist_frame,
    persistTakeDirty: k.persist_take_dirty,
    persistRemember: k.persist_remember,
    persistSeen: k.persist_seen,
    layout: emit,
    table,
    tableByte: emit.tableByte,
    // The emit's doubles (E_PARAMS), written with the particle columns.
    params: new Float64Array(buffer, emit.paramsByte, EMIT_PARAM_DOUBLES),
    // [piece instances (DX-GPUANIM phase 6: the roots the GPU expands), warnings, a tiled sprite, rows left to the JS];
    // persist_frame's own words (persistFrameWasm).
    results: new Uint32Array(buffer, emit.resultsByte, 8),
    // The lists are read by index up to the counts in results.
    u32: new Uint32Array(buffer),
    warnsAt: emit.warnsByte >> 2,
    foreignAt: emit.foreignByte >> 2,
    // E-177: the scene keys its main queue's frames (the resync header laid out): the emit writes the key column there.
    keyed: emit.keyHeaderByte >= 0,
    // E-188: its decorations too, by pool slot past the entities (-1: keyless), and their records' epoch (from 1;
    // bumpEmitDecorationEpoch).
    decoKeyedByte: emit.keyHeaderByte >= 0 && emit.decoKeyedByte >= 0 ? emit.decoKeyedByte : -1,
    decoKeyBase: emit.entities | 0,
    decoKeyEpoch: 1,
    // E-194: its LiquidFun particles, by particle index past the keyed decorations (-1: keyless); the records share the
    // decorations' epoch.
    lfKeyedByte: emit.keyHeaderByte >= 0 && emit.lfKeyedByte >= 0 ? emit.lfKeyedByte : -1,
    lfKeyBase: (emit.entities | 0) + (emit.keyedDecorations | 0),
    lfKeyedCount: emit.keyedLiquidFun | 0,
    // E-194 step 2: the records are read again only once this moves (from 1; the checked epochs start at 0): physics
    // changed a static (its counter, lfStaticsSeen), Pixi asked for every statics again, or the texture tables changed.
    lfCheckedByte: emit.keyHeaderByte >= 0 && emit.lfCheckedByte >= 0 ? emit.lfCheckedByte : -1,
    lfCmpEpoch: 1,
    // E-492: its particles, by slot past the keyed LiquidFun particles (0: keyless), every row marked (Pixi's keyed
    // pack sends what its texture does not hold).
    pKeyBase: (emit.entities | 0) + (emit.keyedDecorations | 0) + (emit.keyedLiquidFun | 0),
    pKeyedCount: emit.keyHeaderByte >= 0 ? emit.keyedParticles | 0 : 0,
    lfStaticsSeen: -1,
    // E-312: the change frames' regions (-1: none) and the frames the next main-queue emit marks keys with (the queue
    // frame it writes and Pixi's last keyed one: setEmitKeyFrames).
    keyChangeByte: emit.keyHeaderByte >= 0 && emit.keyChangeByte >= 0 ? emit.keyChangeByte : -1,
    decoChangeByte: emit.keyHeaderByte >= 0 && emit.decoChangeByte >= 0 ? emit.decoChangeByte : -1,
    lfChangeByte: emit.keyHeaderByte >= 0 && emit.lfChangeByte >= 0 ? emit.lfChangeByte : -1,
    keyFrame: 0,
    keySince: 0,
    // DX-GPUANIM phase 4: the keyed queue carries its animated sprites' records, which Pixi's keyed frames draw.
    gpuFrames: emit.keyHeaderByte >= 0,
    // DX-GPUANIM phase 6: piece roots as one row each (setEmitGpuPieces turns it on; off, they have no row), and their
    // records (-1: none, a scene without keyed frames or without piece components).
    gpuPieces: false,
    rootKeyedByte: emit.keyHeaderByte >= 0 && emit.rootKeyedByte >= 0 ? emit.rootKeyedByte : -1,
    keySkip: 0,
    texturesReady: false,
    // The frame sizes in the kernel's copy (their bytes and length), once written (writeEmitTextures).
    frameWidthByte: 0,
    frameHeightByte: 0,
    frames: 0,
    // W27: the Adobe tables are bound (bindEmitAdobe); the directory holds the registry's assets
    // (writeEmitAdobeAssets), copied from this assetById array when it had this length; the directory's byte.
    adobe: false,
    adobeReady: false,
    adobeFrom: null,
    adobeAssets: 0,
    adobeDirByte: 0,
  };
}

/**
 * W27. Bind the Adobe tables when the layout has them (a scene with AdobeAnimComponent). Until writeEmitAdobeAssets
 * copies the registry in, frames with an Adobe root are declined.
 * @returns {boolean} whether the layout has them
 */
export function bindEmitAdobe(b, emit) {
  if (!(emit.adobeAssetsByte >= 0)) return false;
  b.adobe = true;
  return true;
}

/**
 * W27. AdobeAnimComponent's columns in this frame's table, and the asset directory when it is ready and `ok`
 * (the caller's own conditions); else the directory slot is 0 and the kernel declines a frame with an Adobe root.
 * @returns {boolean} whether the kernel can expand roots this frame
 */
export function writeEmitAdobeColumns(b, AdobeAnimComponent, ok, LpcAnimComponent = null) {
  let ready = ok && b.adobeReady;
  // DX-GPUANIM phase 5: each piece component's columns where the scene pools it (0 slots where not), one at least.
  const adobe = !!(AdobeAnimComponent && AdobeAnimComponent.active && AdobeAnimComponent.active.length > 0);
  const lpc = !!(LpcAnimComponent && LpcAnimComponent.active && LpcAnimComponent.active.length > 0);
  if (!adobe && !lpc) ready = false;
  for (let k = 0; k < EMIT_ADOBE_COLUMNS.length; k++) {
    if (!putSlot(b, EMIT_ADOBE_COLUMNS[k][0], adobe ? AdobeAnimComponent[EMIT_ADOBE_COLUMNS[k][1]] : null, !adobe)) ready = false;
  }
  for (let k = 0; k < EMIT_LPC_COLUMNS.length; k++) {
    if (!putSlot(b, EMIT_LPC_COLUMNS[k][0], lpc ? LpcAnimComponent[EMIT_LPC_COLUMNS[k][1]] : null, !lpc)) ready = false;
  }
  b.table[SLOT.adDir] = ready ? b.adobeDirByte : 0;
  return ready;
}

/**
 * An asset array's length (0 when it is absent), or -1 when it is no array of numbers. A typed array of another
 * class or a plain array (an asset built by hand) is copied into the class the compiler makes, its values as that
 * class stores them.
 */
function arrayLength(a) {
  if (a === undefined || a === null) return 0;
  return ArrayBuffer.isView(a) || Array.isArray(a) ? a.length : -1;
}

/**
 * What the tables need of one asset: the lengths of its arrays, or null when it is malformed (an array that is not one, frame lists of two lengths, layers past the piece tables, bounds that are
 * not numbers): its characters are then not drawn, and pre-render says so. DX-ONEPATH: the tables hold the clips'
 * frame counts and rates, timing rows, LUT and most layers; the checks cover the frames and pieces too, which the
 * clips' most layers and Pixi's clip table read.
 */
function planAsset(asset) {
  const L = {
    clipStart: arrayLength(asset.clipFrameStart),
    clipCount: arrayLength(asset.clipFrameCount),
    clipRate: arrayLength(asset.clipFrameRate),
    minX: arrayLength(asset.clipBoundsMinX),
    minY: arrayLength(asset.clipBoundsMinY),
    maxX: arrayLength(asset.clipBoundsMaxX),
    maxY: arrayLength(asset.clipBoundsMaxY),
    frameStart: arrayLength(asset.framePieceStart),
    frameCount: arrayLength(asset.framePieceCount),
    timing: arrayLength(asset.clipTiming),
    lut: arrayLength(asset.lut),
  };
  for (const n of Object.values(L)) if (n < 0) return null;
  // DX-GPUANIM phase 5: whole timing rows, each clip's slots (its held one included) inside the LUT.
  if (L.timing % CLIP_TIMING_WORDS !== 0) return null;
  for (let at = 0; at < L.timing; at += CLIP_TIMING_WORDS) {
    const q = asset.clipTiming[at + 1] & 0xffff;
    if (q === 0 || asset.clipTiming[at] + Math.floor(asset.clipTiming[at + 2] / q) >= L.lut) return null;
  }
  // framePieceCount?.[f] ?? 0 and framePieceStart?.[f] ?? 0 are read apart in the JS: one length for both.
  const frames = L.frameCount;
  if (frames > 0 && L.frameStart !== frames) return null;
  let pieces = 0;
  for (let f = 0; f < frames; f++) {
    const end = asset.framePieceStart[f] + asset.framePieceCount[f];
    if (end > pieces) pieces = end;
  }
  const bounds = [asset.assetBoundsMinX ?? 0, asset.assetBoundsMinY ?? 0, asset.assetBoundsMaxX ?? 0, asset.assetBoundsMaxY ?? 0];
  if (bounds.some((v) => typeof v !== 'number')) return null;
  if (pieces > 0 && !hasPieceTables(asset, pieces)) return null;
  return L;
}

/** Whether an asset has its piece tables (pieceTables.js), with a row for each of its `layers` layers. */
function hasPieceTables(asset, layers) {
  return arrayLength(asset.layerPiece) >= layers && arrayLength(asset.layerPlace) >= layers
    && arrayLength(asset.places) >= PLACE_FLOATS && arrayLength(asset.pieceTextureId) > 0
    && arrayLength(asset.pieceAnchor) === 2 * asset.pieceTextureId.length;
}

const tableBytes = (Ctor, n) => Math.ceil((n * Ctor.BYTES_PER_ELEMENT) / 8) * 8;

/** The bytes an asset's tables take: the arrays `laid` has are another asset's too (pieceTables.js shares equal ones). */
function assetTablesBytes(asset, L, laid) {
  let bytes = tableBytes(Uint16Array, L.clipCount); // its clips' most layers
  for (const [Ctor, source, n] of [
    [Uint16Array, asset.clipFrameCount, L.clipCount], [Float32Array, asset.clipFrameRate, L.clipRate],
    [Uint32Array, asset.clipTiming, L.timing], [Uint16Array, asset.lut, L.lut],
  ]) if (!laid.has(source)) bytes += tableBytes(Ctor, n);
  return bytes;
}

/**
 * The bytes of tables the emit kernel needs for these compiled assets (the `compiledAssets` of Scene.prepareAdobeAnimateAssets,
 * Adobe Animate characters and .lpc ones, before finalizeTextureIds gives them their texture ids): what writeEmitAdobeAssets
 * lays after the directory, exactly. An asset planAsset turns down needs none (it is not drawn, and pre-render says so).
 * @param {Record<string, object> | Array<object>} compiledAssets
 * @returns {number}
 */
export function emitAdobeTablesBytes(compiledAssets) {
  let bytes = 0;
  const laid = new Set();
  for (const asset of Object.values(compiledAssets || {})) {
    const plan = asset ? planAsset(asset) : null;
    if (!plan) continue;
    bytes += assetTablesBytes(asset, plan, laid);
    laid.add(asset.clipFrameCount).add(asset.clipFrameRate).add(asset.clipTiming).add(asset.lut);
  }
  return bytes;
}

/**
 * W27. Copy the registry's assets (AdobeAnimRegistry.assetById) into the asset directory and the tables after
 * it, every array as the kernel reads it. An asset that does not fit, that planAsset turns down, or past the
 * directory's ids is left out: its roots draw nothing and its clocks stand, and the caller reports it. Called when
 * pre-render binds the kernel and whenever the registry's array changes.
 * @param {Array<object | null | undefined>} assets by asset id
 * @returns {Array<{ name: string, bytes: number, reason: 'room' | 'malformed' | 'ids' }>} the assets left out
 */
export function writeEmitAdobeAssets(b, assets) {
  const L = b.layout;
  const dirByte = L.adobeAssetsByte;
  const dirBytes = EMIT_ADOBE_MAX_ASSETS * EMIT_ADOBE_ASSET_BYTES;
  const words = new Uint32Array(b.buffer, dirByte, dirBytes / 4);
  words.fill(0);
  b.adobeFrom = assets;
  b.adobeAssets = assets.length;
  b.adobeReady = false;
  b.adobeDirByte = dirByte;
  b.table[SLOT.adDir] = 0;
  b.table[SLOT.adAssets] = 0;
  const skipped = [];
  // DX-GPUANIM phase 6: the global piece clips, counted as the clip table Pixi packs counts them.
  const { base: bases } = pieceClipBases(assets);
  const ids = Math.min(assets.length, EMIT_ADOBE_MAX_ASSETS);
  if (assets.length > EMIT_ADOBE_MAX_ASSETS) {
    skipped.push({ name: `${assets.length - EMIT_ADOBE_MAX_ASSETS} assets past id ${EMIT_ADOBE_MAX_ASSETS - 1}`, bytes: 0, reason: 'ids' });
  }
  const buffer = b.buffer;
  const end = dirByte + L.adobeAssetsBytes;
  let at = dirByte + dirBytes;
  /** The first `n` values of a typed or a plain array. */
  const first = (src, n) => (ArrayBuffer.isView(src) ? src.subarray(0, n) : src.slice(0, n));
  /** The byte of each array copied so far: an array of several assets is copied once. */
  const laid = new Map();
  /** Copy `src`'s first `n` values as `Ctor` at the next free byte; returns its byte (0 for an empty array). */
  const put = (Ctor, src, n) => {
    if (n === 0) return 0;
    const there = laid.get(src);
    if (there !== undefined) return there;
    const byte = at;
    new Ctor(buffer, byte, n).set(first(src, n));
    at += tableBytes(Ctor, n);
    laid.set(src, byte);
    return byte;
  };
  for (let id = 0; id < ids; id++) {
    const asset = assets[id];
    if (!asset) continue;
    const r = id * REC_WORDS;
    const plan = planAsset(asset);
    // Left at none (the directory was cleared).
    if (!plan) {
      skipped.push({ name: String(asset.name ?? id), bytes: 0, reason: 'malformed' });
      continue;
    }
    const bytes = assetTablesBytes(asset, plan, laid);
    if (at + bytes > end) {
      skipped.push({ name: String(asset.name ?? id), bytes, reason: 'room' });
      continue;
    }
    const n = plan;
    words[r + REC.clipCountLen] = n.clipCount;
    words[r + REC.clipCount] = put(Uint16Array, asset.clipFrameCount, n.clipCount);
    words[r + REC.clipRateLen] = n.clipRate;
    words[r + REC.clipRate] = put(Float32Array, asset.clipFrameRate, n.clipRate);
    words[r + REC.timingLen] = n.timing;
    words[r + REC.timing] = put(Uint32Array, asset.clipTiming, n.timing);
    words[r + REC.lutLen] = n.lut;
    words[r + REC.lut] = put(Uint16Array, asset.lut, n.lut);
    words[r + REC.pieceBase] = bases[id];
    words[r + REC.maxLayersLen] = n.clipCount;
    words[r + REC.maxLayers] = put(Uint16Array, pieceClipMaxLayers(asset), n.clipCount);
    words[r + REC.kind] = EMIT_ADOBE_IN;
  }
  b.table[SLOT.adAssets] = ids;
  b.adobeReady = true;
  return skipped;
}

/**
 * The table slot for `view`: its byte offset in the kernel's memory. An optional column the worker does
 * not have is 0 (the kernel skips it). False for a column the kernel cannot read: a required one that is
 * missing, or any one that lives in another buffer.
 */
function putSlot(b, slot, view, optional) {
  if (view && view.buffer === b.buffer) {
    b.table[SLOT[slot]] = view.byteOffset;
    return true;
  }
  if (!optional || view) return false;
  b.table[SLOT[slot]] = 0;
  return true;
}

/**
 * Write the column table from the current views: the components' static fields, pre-render's queue
 * buffer of this frame, its collector and animation state. Every call (the queue buffer alternates, a
 * scene may rebind its components); a few dozen stores against a whole frame of rows.
 * @returns {boolean} false when a column the kernel needs is not in the memory: the JS emits the frame
 */
export function writeEmitColumns(b, w, SpriteRenderer, ShadowCaster, DecorationComponent, source) {
  // N-220: the frame starts with the bullets', glows', particles' and LiquidFun's gates shut; each of their writers
  // (writeEmitBulletColumns …) opens its own. A table only this function wrote (the persist path's callers, a harness)
  // read whatever an earlier frame left there: an address past the memory trapped emit_rows in trail_row.
  const t = b.table;
  t[SLOT.bActive] = 0;
  t[SLOT.lColor] = 0;
  t[SLOT.pcX] = 0;
  t[SLOT.lfX] = 0;
  if (!putSlot(b, 'cType', source.collectorType) || !putSlot(b, 'cIndex', source.collectorIndex) || !putSlot(b, 'cY', source.collectorY)) return false;
  if (!putSlot(b, 'stashX', source.stashX) || !putSlot(b, 'stashY', source.stashY) || !putSlot(b, 'stashRc', source.stashRotC) || !putSlot(b, 'stashRs', source.stashRotS)) return false;
  if (!putSlot(b, 'stashZ', source.stashZ)) return false;
  for (let k = 0; k < EMIT_SPRITE_COLUMNS.length; k++) {
    if (!putSlot(b, EMIT_SPRITE_COLUMNS[k][0], SpriteRenderer[EMIT_SPRITE_COLUMNS[k][1]])) return false;
  }
  if (!putSlot(b, 'sZ', SpriteRenderer.zIndex, true)) return false;
  // ShadowCaster and decorations are optional as a whole: a scene without them has neither columns nor rows.
  for (let k = 0; k < EMIT_CASTER_COLUMNS.length; k++) {
    if (!putSlot(b, EMIT_CASTER_COLUMNS[k][0], ShadowCaster[EMIT_CASTER_COLUMNS[k][1]], true)) return false;
  }
  for (let k = 0; k < EMIT_DECORATION_COLUMNS.length; k++) {
    if (!putSlot(b, EMIT_DECORATION_COLUMNS[k][0], DecorationComponent[EMIT_DECORATION_COLUMNS[k][1]], true)) return false;
  }
  if (!putSlot(b, 'dFaceOct', w._faces ? DecorationComponent.faceOct : null, true)) return false;
  if (!putSlot(b, 'dFaceZ', w._faces ? DecorationComponent.faceZ : null, true)) return false;
  // N-450: where the camera may draw pixel depth, each decoration row that is no face carries its depth foot code.
  if (!putSlot(b, 'dDepthFoot', w._depthFeet ? DecorationComponent.depthFootDy : null, true)) return false;
  // N-505: with a G-buffer a keyed decoration's statics hold its owner's id, so an owner that changed marks its key.
  if (!putSlot(b, 'dOwner', w._gbufOn ? DecorationComponent.owner : null, true)) return false;
  if (!putSlot(b, 'aFrame', w.entityFrameIndex)) return false;
  b.table[SLOT.aEntities] = w.entityFrameIndex.length;
  b.table[SLOT.clockNow] = w._clockNow >>> 0;
  if (!putSlot(b, 'aLastTex', w.entityLastTextureId, true)) return false;
  // E-177: for the main queue of a scene that keys its frames (source.persist marks it), the sprites' keyed flags and the
  // key column, whose changed bit the flags and a moved frame set. DX-ONEPATH step 2: and for a custom layer's queue that
  // Pixi draws keyed (source.keyedLayer), against the same statics: its keys are the entities', marked with the same frames
  // (one entity, one statics row and one set of change frames, whichever queue holds it).
  const main = !!source.persist;
  const keyed = b.keyed && (main || source.keyedLayer === true);
  if (!putSlot(b, 'sKeyedDirty', keyed ? SpriteRenderer.keyedDirty : null, true)) return false;
  for (let k = 0; k < EMIT_QUEUE_COLUMNS.length; k++) {
    if (!putSlot(b, EMIT_QUEUE_COLUMNS[k][0], w[EMIT_QUEUE_COLUMNS[k][1]])) return false;
  }
  for (let k = 0; k < EMIT_OPTIONAL_QUEUE_COLUMNS.length; k++) {
    if (!putSlot(b, EMIT_OPTIONAL_QUEUE_COLUMNS[k][0], w[EMIT_OPTIONAL_QUEUE_COLUMNS[k][1]], true)) return false;
  }
  if (!putSlot(b, 'qKey', keyed ? w.renderQueueKey : null, true)) return false;
  // DX-GPUANIM phase 4: where Pixi picks keyed sprites' frames on the GPU (b.gpuFrames), their records.
  const records = keyed && b.gpuFrames;
  // DX-GPUANIM phase 6: and where it expands piece roots (b.gpuPieces), one row a root, with its instance count (the main
  // queue's, and DX-ONEPATH step 2 a keyed layer's: its follower batch expands them the same way). DX-ONEPATH: elsewhere
  // a root has no row (held back), never its layers.
  const pieces = records && b.gpuPieces && b.rootKeyedByte >= 0;
  if (!putSlot(b, 'qPieces', pieces ? w.renderQueuePieces : null, true)) return false;
  if (!putSlot(b, 'sActive', pieces ? SpriteRenderer.active : null, true)) return false;
  b.table[SLOT.rootKeyed] = pieces ? b.rootKeyedByte : 0;
  if (!putSlot(b, 'qAnimStart', records ? w.renderQueueAnimStart : null, true)) return false;
  if (!putSlot(b, 'qAnimWord', records ? w.renderQueueAnimWord : null, true)) return false;
  // E-188: the main queue's decoration rows keyed by pool slot, where the scene laid out their records.
  const decoKeyed = keyed && b.decoKeyedByte >= 0;
  b.table[SLOT.dKeyed] = decoKeyed ? b.decoKeyedByte : 0;
  b.table[SLOT.dKeyBase] = decoKeyed ? b.decoKeyBase : 0;
  b.table[SLOT.dKeyEpoch] = b.decoKeyEpoch;
  // E-194: and its LiquidFun rows by particle index.
  const lfKeyed = keyed && b.lfKeyedByte >= 0;
  b.table[SLOT.lfKeyed] = lfKeyed ? b.lfKeyedByte : 0;
  b.table[SLOT.lfKeyBase] = lfKeyed ? b.lfKeyBase : 0;
  b.table[SLOT.lfKeyedCount] = lfKeyed ? b.lfKeyedCount : 0;
  b.table[SLOT.lfChecked] = lfKeyed && b.lfCheckedByte >= 0 ? b.lfCheckedByte : 0;
  b.table[SLOT.lfCmpEpoch] = b.lfCmpEpoch;
  // E-492: and its particle rows by slot.
  const pKeyed = keyed && b.pKeyedCount > 0;
  b.table[SLOT.pKeyBase] = pKeyed ? b.pKeyBase : 0;
  b.table[SLOT.pKeyedCount] = pKeyed ? b.pKeyedCount : 0;
  // E-312: the change frames and the frames (keyed queues only; 0 keeps the old marks, this frame's changes alone).
  b.table[SLOT.kChange] = keyed && b.keyChangeByte >= 0 ? b.keyChangeByte : 0;
  b.table[SLOT.dChange] = decoKeyed && b.decoChangeByte >= 0 ? b.decoChangeByte : 0;
  b.table[SLOT.lfChange] = lfKeyed && b.lfChangeByte >= 0 ? b.lfChangeByte : 0;
  b.table[SLOT.kFrame] = keyed ? b.keyFrame >>> 0 : 0;
  b.table[SLOT.kSince] = keyed ? b.keySince >>> 0 : 0;
  // E-312 step 2: the main queue's alone; a layer's rows carry every statics (a frame Pixi draws split reads them).
  b.table[SLOT.kSkip] = keyed && main && b.keySince > 0 ? b.keySkip & 1 : 0;
  return true;
}

/**
 * DX-GPUANIM phase 6: whether the keyed queue with records carries a piece root as one row that Pixi expands on the GPU,
 * from the next emit on. DX-ONEPATH: off, its roots are held back (no row: Pixi's by-row batch has not said its clips or
 * its keyed casters yet); the emit never expands them into their layers.
 * @param {boolean} on
 */
export function setEmitGpuPieces(b, on) {
  b.gpuPieces = !!on;
}

/**
 * E-312: the frames the next emit of the main queue marks its keys with: `frame`, the queue frame it writes, and `since`,
 * the frame Pixi last drew keyed (0: none; every keyed row is then marked). Read by writeEmitColumns. E-312 step 2:
 * `skip`, nothing reads an unmarked keyed sprite row's statics this frame (the emit leaves them unwritten).
 */
export function setEmitKeyFrames(b, frame, since, skip = false) {
  b.keyFrame = frame >>> 0;
  b.keySince = since >>> 0;
  b.keySkip = skip ? 1 : 0;
}

/**
 * E-188: every keyed decoration's record stale from the next emit on (Pixi asked for every statics again), so each
 * decoration row it writes is marked changed. E-194: the keyed LiquidFun particles' records share the epoch.
 */
export function bumpEmitDecorationEpoch(b) {
  b.decoKeyEpoch = (b.decoKeyEpoch + 1) >>> 0 || 1;
  bumpEmitLiquidFunCompare(b);
}

/** E-194 step 2: every LiquidFun record is read again from the next emit on. */
export function bumpEmitLiquidFunCompare(b) {
  b.lfCmpEpoch = (b.lfCmpEpoch + 1) >>> 0 || 1;
}

/**
 * W4d. BulletComponent's columns and the trail's texture, after writeEmitColumns: all of them in the memory (the
 * bullet pool in the engine block, W19), or bActive 0 and emit_rows lists the bullet and trail rows for the JS.
 * @param {number} trailTexture the trail's first frame (_resolveBuiltinTextureId('_bulletTrail'))
 * @returns {boolean} whether the kernel writes the bullet and trail rows this frame
 */
export function writeEmitBulletColumns(b, BulletComponent, trailTexture) {
  for (let k = 0; k < EMIT_BULLET_COLUMNS.length; k++) {
    if (!putSlot(b, EMIT_BULLET_COLUMNS[k][0], BulletComponent[EMIT_BULLET_COLUMNS[k][1]])) {
      b.table[SLOT.bActive] = 0;
      return false;
    }
  }
  b.table[SLOT.bTrailTexture] = trailTexture;
  return true;
}

/**
 * The glow rows' columns and the halo's texture, after writeEmitColumns: LightEmitter's (in the emit's blocks)
 * and Transform's x and y (in the collect's), all in the memory, or lColor 0 and emit_rows lists the glow rows for
 * the JS.
 * @param {number} glowTexture E-498, E-547: the halos' frame (_resolveBuiltinTextureId('_lightHalo'): the compact glow's pixels, N-418), every halo's
 * @returns {boolean} whether the kernel writes the glow rows this frame
 */
export function writeEmitGlowColumns(b, LightEmitter, Transform, glowTexture) {
  let ok = putSlot(b, 'tX', Transform.x) && putSlot(b, 'tY', Transform.y)
    && putSlot(b, 'tRotC', Transform.rotC) && putSlot(b, 'tRotS', Transform.rotS) && putSlot(b, 'tZ', Transform.z);
  for (let k = 0; ok && k < EMIT_GLOW_COLUMNS.length; k++) ok = putSlot(b, EMIT_GLOW_COLUMNS[k][0], LightEmitter[EMIT_GLOW_COLUMNS[k][1]]);
  b.table[SLOT.lGlowTexture] = glowTexture;
  if (!ok) b.table[SLOT.lColor] = 0;
  return ok;
}

/**
 * The particle rows' columns, their default texture and the zenithal terms, after writeEmitColumns: ParticleComponent
 * in the memory (the particle memory placed in it), or pcX 0 and emit_rows lists the particle rows for the JS.
 * @param {number} whiteTexture a particle's texture when its textureId is 0 (_resolveBuiltinTextureId('_whiteCircle'))
 * @param {number} maxHeight pre-render's zenithalMaxHeight
 * @param {number} scaleFactor zenithalScaleFactor
 * @param {number} alphaFade zenithalAlphaFade
 * @returns {boolean} whether the kernel writes the particle rows this frame
 */
export function writeEmitParticleColumns(b, ParticleComponent, whiteTexture, maxHeight, scaleFactor, alphaFade) {
  let ok = true;
  for (let k = 0; ok && k < EMIT_PARTICLE_COLUMNS.length; k++) ok = putSlot(b, EMIT_PARTICLE_COLUMNS[k][0], ParticleComponent[EMIT_PARTICLE_COLUMNS[k][1]]);
  for (let k = 0; ok && k < EMIT_PARTICLE_OPTIONAL_COLUMNS.length; k++) {
    ok = putSlot(b, EMIT_PARTICLE_OPTIONAL_COLUMNS[k][0], ParticleComponent[EMIT_PARTICLE_OPTIONAL_COLUMNS[k][1]], true);
  }
  b.table[SLOT.pcWhiteTexture] = whiteTexture;
  b.params[0] = maxHeight;
  b.params[1] = scaleFactor;
  b.params[2] = alphaFade;
  if (!ok) b.table[SLOT.pcX] = 0;
  return ok;
}

/**
 * The LiquidFun rows' columns, after writeEmitColumns: the render buffer's (`lf`, pre-render's liquidFun views; x, y
 * and alpha may view LiquidFun's heap) and the previous positions, all in the memory, or lfX 0 and emit_rows declines
 * a frame with a LiquidFun row.
 * @param {null | Record<string, ArrayBufferView>} lf
 * @param {Float32Array | null} prevX pre-render's _prevLfX
 * @param {Float32Array | null} prevY _prevLfY
 * @param {number} prevCount the rows to interpolate from prevX and prevY (0: none)
 * @param {number} poseAlpha the interpolation's alpha (_poseAlpha)
 * @param {number} whiteTexture a particle's texture when its textureId is 0
 * @returns {boolean} whether the kernel writes the LiquidFun rows this frame
 */
export function writeEmitLiquidFunColumns(b, lf, prevX, prevY, prevCount, poseAlpha, whiteTexture) {
  let ok = !!lf;
  for (let k = 0; ok && k < EMIT_LF_COLUMNS.length; k++) ok = putSlot(b, EMIT_LF_COLUMNS[k][0], lf[EMIT_LF_COLUMNS[k][1]]);
  if (ok) ok = putSlot(b, 'lfBaseAlpha', lf.baseAlpha, true);
  // E-194 step 2: physics changed a static since the last emit (its counter moved), or has no counter: every record is
  // read again this frame.
  if (ok) {
    const seen = lf.staticsEpoch ? Atomics.load(lf.staticsEpoch, 0) : NaN;
    if (seen !== b.lfStaticsSeen) {
      b.lfStaticsSeen = seen;
      bumpEmitLiquidFunCompare(b);
    }
    b.table[SLOT.lfCmpEpoch] = b.lfCmpEpoch;
  }
  // Without interpolation the previous positions are not read: no slots, no rows to interpolate. With it they must
  // be in the memory too, or the JS takes the frame.
  if (ok && prevCount > 0) {
    ok = putSlot(b, 'lfPrevX', prevX) && putSlot(b, 'lfPrevY', prevY);
  } else {
    b.table[SLOT.lfPrevX] = 0;
    b.table[SLOT.lfPrevY] = 0;
  }
  b.table[SLOT.lfPrevCount] = ok ? prevCount : 0;
  b.table[SLOT.pcWhiteTexture] = whiteTexture;
  b.params[3] = poseAlpha;
  if (!ok) b.table[SLOT.lfX] = 0;
  return ok;
}

/**
 * W4c. The persist path's columns, after writeEmitColumns: the rows queue buffer `buf` last held (pre-render's
 * _persistType, _persistEntity, _persistFrame and _persistAnim of that buffer) and the sprites' dirty flags.
 * @returns {boolean} false when one is not in the memory: the JS runs the persist path
 */
export function writePersistColumns(b, w, SpriteRenderer, buf) {
  return putSlot(b, 'pType', w._persistType[buf]) && putSlot(b, 'pEntity', w._persistEntity[buf])
    && putSlot(b, 'pFrame', w._persistFrame[buf]) && putSlot(b, 'pAnim', w._persistAnim[buf])
    && putSlot(b, 'sDirty', SpriteRenderer.renderDirty, true);
}

/** The texture tables' slots placeEmitTextureTables returns. */
const TEXTURE_SLOTS = ['tSheetSpans', 'tSheetMap', 'tSheets', 'tFrameCount', 'tFrameStart', 'tAnims', 'tFrameW', 'tFrameH', 'tFrames'];

/**
 * DX-ONEPATH decision 2: the texture metadata as the kernel's tables (wasmMemoryMap.js emitTextureTablesLayout) in the
 * `bytes` bytes at `byte` of `buffer`: each sheet's span of the sheet map, the sheet map (proxyToGlobalAnim[sheet][state],
 * -1 in its holes), the frame count and first frame of each global animation, the frame sizes.
 * @returns {Record<string, number>|null} the table's values for TEXTURE_SLOTS, or null when the metadata does not fit
 *   the region or has a hole the kernel cannot hold
 */
export function placeEmitTextureTables(buffer, byte, bytes, meta) {
  if (!meta) return null;
  const T = emitTextureTablesLayout(meta);
  if (T.bytes > bytes) return null;
  const starts = meta.animationFrameStart || [];
  const counts = meta.animationFrameCount || [];
  if (counts.length !== T.animations) return null;
  for (let g = 0; g < T.animations; g++) {
    // The JS reads a hole as undefined; the kernel has no hole, so such metadata stays JS.
    if (!Number.isInteger(starts[g]) || !Number.isInteger(counts[g])) return null;
  }
  // No table (no sheet, animation or frame): every count 0, so the kernel reads none.
  const base = T.bytes > 0 ? byte : 0;
  const spans = new Uint32Array(buffer, base + T.spanByte, T.sheets * 2);
  const map = new Int32Array(buffer, base + T.mapByte, T.entries);
  map.fill(-1);
  const proxy = meta.proxyToGlobalAnim || {};
  let at = 0;
  for (let sheet = 0; sheet < T.sheets; sheet++) {
    const states = proxy[sheet];
    const span = sheetStateSpan(states);
    spans[2 * sheet] = at;
    spans[2 * sheet + 1] = span;
    for (const [stateKey, g] of Object.entries(states || {})) {
      const state = Number(stateKey);
      if (!Number.isInteger(state) || state < 0) continue;
      if (!Number.isInteger(g) || g < 0) return null;
      map[at + state] = g;
    }
    at += span;
  }
  new Int32Array(buffer, base + T.frameCountByte, T.animations).set(counts);
  new Int32Array(buffer, base + T.frameStartByte, T.animations).set(starts);
  if (T.frames > 0) {
    new Uint16Array(buffer, base + T.frameWidthByte, T.frames).set(meta.frameWidth.subarray(0, T.frames));
    new Uint16Array(buffer, base + T.frameHeightByte, T.frames).set(meta.frameHeight.subarray(0, T.frames));
  }
  return {
    tSheetSpans: base + T.spanByte, tSheetMap: base + T.mapByte, tSheets: T.sheets,
    tFrameCount: base + T.frameCountByte, tFrameStart: base + T.frameStartByte, tAnims: T.animations,
    tFrameW: base + T.frameWidthByte, tFrameH: base + T.frameHeightByte, tFrames: T.frames,
  };
}

/**
 * The texture metadata as the kernel's tables (placeEmitTextureTables), in the region the layout gives them
 * (texturesByte and texturesBytes: the page sized it from this metadata). Called when the metadata arrives.
 * @returns {boolean} false when the metadata does not fit the region or has a hole (the init throws)
 */
export function writeEmitTextures(b, meta) {
  b.texturesReady = false;
  // E-194 step 2: a LiquidFun row's texture comes from these tables.
  bumpEmitLiquidFunCompare(b);
  const L = b.layout;
  const t = b.table;
  t[SLOT.tSheets] = 0;
  t[SLOT.tAnims] = 0;
  t[SLOT.tFrames] = 0;
  b.frames = 0;
  const slots = placeEmitTextureTables(b.buffer, L.texturesByte, L.texturesBytes, meta);
  if (slots === null) return false;
  for (let k = 0; k < TEXTURE_SLOTS.length; k++) t[SLOT[TEXTURE_SLOTS[k]]] = slots[TEXTURE_SLOTS[k]];
  b.frameWidthByte = slots.tFrameW;
  b.frameHeightByte = slots.tFrameH;
  b.frames = slots.tFrames;
  b.texturesReady = true;
  return true;
}
