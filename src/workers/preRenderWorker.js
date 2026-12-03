// pre_render_worker.js - Pre-render worker for visibility, animation and render queue building
// Handles all visual calculations AFTER physics, BEFORE pixi_worker renders
// This worker is purely visual - no physics or game logic

import { cameraFloorScaleY, cameraHeightScaleY } from '../util/cameraView.js';
import { ParticleComponent as ParticleComponentImport } from '../components/particleComponent.js';
import { DecorationComponent as DecorationComponentImport } from '../components/decorationComponent.js';
import { DecorationPool } from '../core/decorationPool.js';
import { BulletComponent as BulletComponentImport } from '../components/bulletComponent.js';
import { Transform as TransformImport, LINK_LIST_SEQ, LINK_LIST_COUNT } from '../components/transform.js';
import { entityIdNone } from '../util/entityIdWidth.js';
import { RigidBody as RigidBodyImport } from '../components/rigidBody.js';
import { Collider as ColliderImport } from '../components/collider.js';
import { ColliderFixture } from '../core/colliderFixture.js';
import { LightEmitter as LightEmitterImport } from '../components/lightEmitter.js';
import { SpriteRenderer as SpriteRendererImport } from '../components/spriteRenderer.js';
import { AdobeAnimComponent as AdobeAnimComponentImport } from '../components/adobeAnimComponent.js';
import { LpcAnimComponent as LpcAnimComponentImport } from '../components/lpcAnimComponent.js';
import { ShadowCaster as ShadowCasterImport } from '../components/shadowCaster.js';
import { DirectionalSprite } from '../components/directionalSprite.js';
import { PICK_ARGS, pickDirection, pickDirectionArgs, wrapAngle } from '../core/spriteDirections.js';
import { MeshRenderer } from '../components/meshRenderer.js';
import { FlashComponent as FlashComponentImport } from '../components/flashComponent.js';
import { LightOccluder as LightOccluderImport } from '../components/lightOccluder.js';
import { AbstractWorker } from './abstractWorker.js';
import { poseRotationLive } from '../box2d/box2dBodySync.js';
import { resolveFaces } from '../render/faceMap.js';
import { gbufEntityId, gbufWanted, writeGbufWords } from '../render/gbufWord.js';
import { WALL_ROW_ARGS, WALL_VERT0, wallEdgeCode, wallRowsLayout, writeWallRow } from '../render/visibility/lampWallRow.js';
import { WALL_SIG, WALL_SIG_F64, bindWallSignature, wallInputsSignature } from '../render/visibility/wallRowCache.js';
import { Camera } from '../core/camera.js';
import { takePublishedList } from '../util/publishedList.js';
import { Query as QueryImport } from '../core/query.js';
import {
    bindPolarBins,
    clearPolarBins,
    ensureCompoundSolid,
    POLAR_BINS,
    polarBinsActive,
    skipPolarBins,
    warnSweepOverflow,
} from '../render/visibility/angularSweep.js';
import {
    GATHER_EVENT_F64,
    GATHER_EVENT_I32,
    GATHER_EV_SOLID,
    bindVisibilityGather,
    writeGatherColumns,
} from '../render/visibility/visibilityGatherClient.js';
import {
    bindVisibilitySweep,
    SWEEP_OWNER_SEEN,
    SWEEP_R_EVENT_OVERFLOW,
    SWEEP_R_SEEN_VALID,
} from '../render/visibility/visibilitySweepClient.js';
import {
    SOLID_ARGS,
    bindSolidSegments,
    collectSolidRefused,
    collectSolidWasm,
    unbindSolidSegments,
} from '../render/visibility/solidSegmentsClient.js';
import { VISIBILITY_MAX_OCCLUDERS, createVisibilityMemory, visibilityMemoryOpts } from '../util/visibilityMemory.js';
import { PIXI_KEYED_FORM, PIXI_KEYED_HEADER, PIXI_KEYED_HEADER_WORDS } from '../util/wasmMemoryMap.js';
import { Grid as GridImport } from '../core/grid.js';
import { Sun } from '../core/sun.js';
import {
    calculateCameraScreenBounds,
    screenBoundsToWorldBounds,
    LIGHT_GLOW_EXTENT,
    LIGHT_GLOW_COMPACT_SPAN,
} from '../util/utils.js';
import { viewWorldBounds } from '../util/viewBounds.js';
import { PRE_RENDER_STATS, createMultiWorkerStatsWriter } from '../util/workersUtils.js';
import { orderSortKey, spriteYSortKey, spriteSortFootY, zSortBand } from '../util/sortIndexByKey.js';
import { Time } from '../core/timeScale.js';
import { clockTime } from '../util/animationClock.js';
import { GpuParticles } from '../core/gpuParticles.js';
import { PROXY_CAMERA, PROXY_MAX_ENTRIES, ProxyCollector, bindProxyHalves, proxyView } from '../render/gpuParticleProxies.js';
import {
    PRE_RENDER_DEFAULTS,
    LIGHTING_DEFAULTS,
    CAMERA_TYPES,
    DECORATION_Y_SORT_SCALE,
    ENTITY_GLOW_SORT_BIAS,
    PARTICLE_SORT_BIAS,
    MAX_POLYGON_VERTICES,
    resolveZenithalMaxHeight,
} from '../util/configDefaults.js';
import { ySortEnabled, resolveSpritePipeline, PACK_GPU_SPRITES_PRERENDER, SORT_SPRITES_PRERENDER } from '../render/rendererBackend.js';
import { Layer } from '../core/layer.js';
import { createViews as createRenderQueueViews, createRenderQueueCameraViews } from '../render/renderQueueLayout.js';
import {
    bindGpuPack, diffIndexedStaticsWasm, lampFramesWasm, packIndexedRowsWasm, packInstancedRowsWasm, packKeyedAllByRowWasm, packKeyedAllWasm, packKeyedCastersScanWasm, packPieceCastersWasm, packSplitRowsWasm,
    KEYED_SUN_CONTACT, KEYED_SUN_DEFER, KEYED_SUN_LAMP_GEO, KEYED_SUN_SHEET, KEYED_SUN_SHEETS, KEYED_SUN_SHEET_WORDS,
    KEYED_SUN_SOLID, KEYED_SUN_TABLE, KEYED_SUN_UNIFORM,
} from '../render/gpuPackClient.js';
import { bindPainterRadix, createWasmPainterState, painterSlotList, radixSortIndicesWasm } from '../render/painterRadixClient.js';
import { bindShadowStamp, stampLightRangeWasm, stampScanTarget } from '../render/shadowStampClient.js';
import { bindPreRenderCollect, writeCollectColumns, writeCollectList, writeDecorationCollect } from './preRenderCollectClient.js';
import {
    bindEmitAdobe,
    bindPreRenderEmit,
    bumpEmitDecorationEpoch,
    setEmitGpuPieces,
    setEmitPiecesHeld,
    setEmitKeyFrames,
    writeEmitAdobeAssets,
    writeEmitAdobeColumns,
    writeEmitBulletColumns,
    writeEmitGlowColumns,
    writeEmitParticleColumns,
    writeEmitLiquidFunColumns,
    writeEmitColumns,
    writeEmitTextures,
    writePersistColumns,
    EMIT_BOUNDS,
    EMIT_DECLINED,
    EMIT_NO_CASTERS,
    EMIT_PERSIST_MISS,
    EMIT_PRESORTED,
    EMIT_OTHERS_ONLY,
    EMIT_SEEN,
    EMIT_MARKS,
    EMIT_SORT_KEY,
    EMIT_TILES_DIRTY,
    EMIT_WARN_BULLET_START,
    EMIT_WARN_PARTICLE_START,
    EMIT_WARN_LF_START,
    EMIT_WARN_NO_ANIM,
    EMIT_WARN_NO_START,
    EMIT_Y_SORT,
} from './preRenderEmitClient.js';
import { pieceClipBases } from '../render/pieceClipTable.js';
import { ANIM_CLIP_MAX } from '../render/animRecord.js';
import {
    GPU_SPRITE_FLOATS,
    GPU_CASTER_FLOATS,
    GPU_CASTER_LIGHT_FLOAT,
    GPU_KEYED_CASTER_FLOATS,
    GPU_KEYED_STAMP_FLOATS,
    GPU_SPACE_WORLD,
    GPU_FLAG_SORTED,
    GPU_FLAG_SPLIT,
    GPU_FLAG_INDEXED,
    GPU_FLAG_KEYED_CASTERS,
    GPU_FLAG_GBUF,
    GPU_FLAG_CASTER_OWN,
    GPU_FLAG_PIECE_CASTERS,
    GPU_FLAG_KEYED,
    GPU_FLAG_KEYED_ROWS,
    GPU_FLAG_GBUF_STATICS,
    GPU_GBUF_FLOATS,
    createGpuQueueViews,
    clearGpuQueueHeader,
    writeGpuQueueHeader,
    makePackContext,
} from '../render/gpuQueueLayout.js';
import { compactShadowCasterIndices } from '../render/gpuShadowCasters.js';
import { packSpriteLayer } from '../render/packSpriteLayer.js';
import { bindLiquidFunRender } from '../render/liquidFunRender.js';
import { LiquidFun } from '../core/liquidFun.js';
import { AdobeAnimRegistry } from '../core/adobeAnimRegistry.js';
import { staticSceneryGen } from '../core/staticScenery.js';
import { StaticSceneryGrid } from '../render/staticSceneryGrid.js';
import { bindMeshPoseList, writeMeshPoseList } from '../util/meshPoseList.js';
import { addWaitMs, noteWaitEnd, waitMeterMs } from '../util/waitMeter.js';
import { devChecksOn, staticsAfterEmit, staticsBeforeEmit } from '../core/debug/devChecks.js';
import { memoryFence } from '../util/memoryFence.js';

// Hot code reads these as module consts, not imports. TurboFan folds a module
// const (and the typed arrays its class holds); an import is a cell it reads
// at run time. See HOW_WE_MEASURE, "Imports in hot code".
const ParticleComponent = ParticleComponentImport;
const DecorationComponent = DecorationComponentImport;
const BulletComponent = BulletComponentImport;
const Transform = TransformImport;
const RigidBody = RigidBodyImport;
const Collider = ColliderImport;
const LightEmitter = LightEmitterImport;
const SpriteRenderer = SpriteRendererImport;
const AdobeAnimComponent = AdobeAnimComponentImport;
const LpcAnimComponent = LpcAnimComponentImport;
const ShadowCaster = ShadowCasterImport;

/** DX-SHADOW3D: the direction tables the scene sent (by sheet id), as _applySunFrames reads them; null when none. */
export function sunFrameTables(byId) {
    if (!byId) return null;
    const out = [];
    let any = false;
    for (const [id, src] of Object.entries(byId)) {
        if (!src || !(src.count > 0)) continue;
        // A light's frame is picked on the floor the sheet was drawn on (spriteDirections.js): its angles there.
        const floor = src.floor || src;
        const entry = {
            count: src.count,
            uniform: floor.uniform === true,
            start: +floor.start,
            step: +src.step,
            angles: Float64Array.from(floor.angles),
            // How tall that floor was drawn, where a facing (the world's, as the screen shows it) is another angle; else 1.
            facingScaleY: src.floor ? +src.floor.scaleY : 1,
            anim: Uint8Array.from(src.anim),
            flip: Uint8Array.from(src.flip),
            groups: src.groups.length,
            // A render with height maps casts its solid from the frame the camera sees (frameBase.js sheetCastsSolid).
            solid: src.solid === true,
            // N-203: it stands on a contact (sheetStandsOnContact): left to its sheet, it casts its solid for the lamps.
            contact: src.contact === true,
            // A render drawn for another camera than the scene's: how tall its floor is drawn against the scene's
            // (frameBase.js artFloorRatio; 1: the scene's own), and the sun's turn on its floor (prepareSunFrames).
            floorRatio: src.floorRatio > 0 ? +src.floorRatio : 1,
            turn: new Float64Array(1),
            // DX-CASTER: a fixed card's frame, the object seen face on (facing the camera, south).
            front: 0,
            // E-368: each slot's (group × direction) first texture and frame count (sunFrameSlotsOf), and the proxy map
            // they were read from.
            slotStart: new Int32Array(0),
            slotCount: new Int32Array(0),
            slotsOf: null,
            // E-368 (step 3): a uniform table's frames resolved for its current turn (sunFrameResolve): by (direction drawn,
            // group, frame of the cycle), ±(textureId + 1); maxFrames its frames axis, frameShift the turn it holds.
            maxFrames: 1,
            frameOf: new Int32Array(0),
            frameShift: -1,
            // E-369: the frames by absolute direction (no turn), (direction, group, frame) as frameOf, for the lamps' rows.
            frameAt: new Int32Array(0),
            // E-372: the borders of a uniform table's directions for the lamps' turn (lampTurnGeometry); 0 and empty for a
            // table that keeps lampFrameFor's turn.
            lampQuarter: 0,
            lampGeo: new Float64Array(0),
        };
        entry.front = pickDirection(entry, Math.PI / 2, 255, 0);
        lampTurnGeometry(entry);
        out[id | 0] = entry;
        any = true;
    }
    return any ? out : null;
}

/**
 * E-368: table t's slots (group × direction) as the first texture of each one's animation and its frame count, from the
 * sheet's proxy map (its local animation to the atlas's) and the frame tables: two typed reads a caster instead of an
 * object's element and two arrays'. A slot whose animation the atlas lacks starts at -1 (the sprite's own frame).
 * @param {object} t a sunFrameTables entry
 * @param {object|undefined} map proxyToGlobalAnim[sheet]
 * @param {ArrayLike<number>} starts animationFrameStart
 * @param {ArrayLike<number>} counts animationFrameCount
 * @param {object} proxy proxyToGlobalAnim, kept as what the slots were read from
 */
export function sunFrameSlotsOf(t, map, starts, counts, proxy) {
    const slots = t.anim.length;
    const start = new Int32Array(slots).fill(-1);
    const count = new Int32Array(slots);
    for (let s = 0; s < slots; s++) {
        const global = map ? map[t.anim[s]] : undefined;
        if (global === undefined) continue;
        start[s] = starts[global] | 0;
        count[s] = counts[global] | 0;
    }
    t.slotStart = start;
    t.slotCount = count;
    t.slotsOf = proxy;
    let most = 1;
    for (let s = 0; s < slots; s++) if (count[s] > most) most = count[s];
    t.maxFrames = most;
    t.frameOf = new Int32Array(t.count * t.groups * most);
    t.frameShift = -1;
    t.frameAt = new Int32Array(t.count * t.groups * most);
    sunFrameResolve(t, 0, t.frameAt);
}

/**
 * E-368 (step 3): uniform table t's frames for a turn of `shift` steps, by (direction drawn, group, frame of the cycle):
 * the direction turned, its slot's first texture plus the frame (the first past its count), mirrored as its slot says.
 * What sunFrameFor's uniform path computed a caster at a time, a few hundred entries a sheet, again only when the turn
 * moves a step.
 */
function sunFrameResolve(t, shift, out) {
    const count = t.count;
    const groups = t.groups;
    const most = t.maxFrames;
    for (let cur = 0; cur < count; cur++) {
        let d = cur + shift;
        if (d >= count) d -= count;
        for (let g = 0; g < groups; g++) {
            const slot = g * count + d;
            const start = t.slotStart[slot];
            const nf = t.slotCount[slot];
            const at = (cur * groups + g) * most;
            for (let f = 0; f < most; f++) {
                if (start < 0) {
                    out[at + f] = 0;
                    continue;
                }
                const tid = start + (f < nf ? f : 0) + 1;
                out[at + f] = t.flip[slot] === 1 ? -tid : tid;
            }
        }
    }
    if (out === t.frameOf) t.frameShift = shift;
}

/**
 * DX-SHADOW3D: every slot's sun frame into out, in entity order (sunFrameFor each). The frame passes no longer use it:
 * since E-368 they work out their own rows' frames (applySunFramesFor, applyKeyedSunFramesFor); the kernel times it
 * (sunFramesMicrobench, its slots path). As a method it had stayed in Maglev (3.8 ms a call for 57 633 slots).
 * @returns {void} out[e]: ±(textureId + 1), negative mirrored, 0 for the sprite's own frame
 */
export function computeSunFramesInto(out, n, active, mode, casts, sheets, dirs, anims, frames, tables, proxy, starts, counts,
    shift, shiftTurn, turn, orients) {
    prepareSunFrames(tables, proxy, starts, counts, shift, shiftTurn, turn);
    for (let e = 0; e < n; e++) {
        const v = sunFrameFor(e, active, mode, casts, sheets, dirs, anims, frames, tables, shift, orients, null);
        if (out[e] !== v) out[e] = v;
    }
}

/** E-388: a lamp's turn for sunFrameDirection (lampFrameFor writes it), as a table's `turn` carries the sun's. */
const LAMP_TURN = new Float64Array(1);
/** N-197: a caster's kind for a light that casts its card (CAST_KIND.SPRITE, shadowCaster.js). */
const CARD_KIND = 1;
/**
 * N-297: the turn of the frame sunFrameFor last gave, as the fraction its row's sun frame carries (a double the frame
 * passes read, not one they are handed): 0 for none, else a code in 128ths, 32 no turn and a step CARD_TURN_STEP
 * (instancedSpriteShadow.vert.glsl reads it). A render's card shows the direction nearest the sun's view, up to half a
 * step of its sheet's directions to a side (6 degrees for a car's sheet, whose frames are not drawn at even turns); a
 * card that faced the sun turned the whole picture by that much, so the shadow turned with the sun and jumped back at
 * each new frame. With the turn the picture's floor stays where the object is. Only a sheet that stands on a contact (a
 * render with a height map) carries one: a picture of one view is a wall that faces the sun.
 */
const SUN_FRAME_TURN = new Float64Array(1);
const CARD_TURN_STEP = (0.75 * Math.PI) / 180;
const CARD_TURN_CODES = 128;
const CARD_TURN_ZERO = 32;
const CARD_TURN_MOST = 31;
const TURN_WHOLE = 2 * Math.PI;

/**
 * N-297: SUN_FRAME_TURN for a card that shows table t's direction d to a light turned t.turn from the camera, the
 * object drawn at direction cur: how far the frame's own view is from the light's (their headings' difference, wrapped,
 * in steps; past CARD_TURN_MOST steps a side it is held there).
 */
function sunFrameTurnCode(t, cur, d) {
    let a = t.angles[cur] + t.turn[0] - t.angles[d];
    a -= TURN_WHOLE * Math.round(a / TURN_WHOLE);
    let c = Math.round(a / CARD_TURN_STEP);
    if (c > CARD_TURN_MOST) c = CARD_TURN_MOST;
    else if (c < -CARD_TURN_MOST) c = -CARD_TURN_MOST;
    SUN_FRAME_TURN[0] = (c + CARD_TURN_ZERO) / CARD_TURN_CODES;
}

/**
 * N-203: whether directional caster e casts its card for a light kind (`lamps` false: the sun). Its kind for that light
 * says so (CAST_KIND.SPRITE), or it is left to its sheet (AUTO, 0) and the sheet casts no solid for that light, as the
 * columns pass reads it (sunShadowMap.js compactColumnRows): for the sun a render on a contact whose json keeps its card
 * (`t.solid` false), for the lamps a frame on no contact (`t.contact` false). Every other caster keeps the frame the camera
 * sees: columns are built from it (a height map, a solid), and volumes and walls read no frame.
 */
function castsCard(t, kinds, e, lamps) {
    const k = kinds !== null ? kinds[e] : 0;
    if (k === CARD_KIND) return true;
    if (k !== 0) return false;
    return lamps ? !t.contact : !t.solid;
}

/**
 * E-368: once a call per sheet, not per caster: its slots (rebuilt when the proxy map is another), and a uniform
 * table's turn by the sun's angle in whole steps (the direction the logic worker drew, its margin kept, turned by it).
 * The turn is the sun's on the scene's floor; a render drawn on another (t.floorRatio) is turned on its own, where its
 * directions' angles are.
 */
export function prepareSunFrames(tables, proxy, starts, counts, shift, shiftTurn, turn) {
    for (let sheet = 0; sheet < tables.length; sheet++) {
        const t = tables[sheet];
        if (t === undefined) continue;
        if (t.slotsOf !== proxy) sunFrameSlotsOf(t, proxy[sheet], starts, counts, proxy);
        t.turn[0] = t.floorRatio === 1 ? turn : turnOnFloor(turn, t.floorRatio);
        if (t.uniform && shiftTurn[sheet] !== turn) {
            shiftTurn[sheet] = turn;
            shift[sheet] = Math.round(wrapAngle(t.turn[0]) / t.step) % t.count;
        }
        if (t.uniform && t.frameShift !== shift[sheet]) sunFrameResolve(t, shift[sheet], t.frameOf);
    }
}

/** A light's turn from the camera (-π/2 minus the angle of its ray on the scene's floor), on a floor `ratio` as tall. */
function turnOnFloor(turn, ratio) {
    const ray = -Math.PI / 2 - turn;
    return -Math.PI / 2 - Math.atan2(Math.sin(ray) / ratio, Math.cos(ray));
}

/**
 * E-368: the frame directional caster e shows the sun, ±(textureId + 1), negative mirrored; 0 for the sprite's own (not a
 * directional caster, a render that casts its solid, an animation the atlas lacks). prepareSunFrames ran this call.
 * N-197: a render whose sheet casts its solid shows the sun's frame when its caster casts a card (`kinds`, its kind for the
 * sun, 1) as every card does; only its solid keeps the camera's frame (its columns are built from it). N-203: and so does
 * any caster whose kind for the sun is not a card (castsCard), whatever its sheet: a height map asked of a car's sheet,
 * which casts its card by default, is built from the camera's frame too.
 * N-297: and SUN_FRAME_TURN, the frame's turn from the sun's view for a sheet that stands on a contact (0 for any other),
 * which the frame passes add to the row's frame. Such a sheet's frame is the direction nearest the one drawn turned by
 * the sun, not the facing: the shadow belongs to the picture on the screen.
 */
function sunFrameFor(e, active, mode, casts, sheets, dirs, anims, frames, tables, shift, orients, kinds) {
    if (active[e] !== 1 || mode[e] !== 1 || (casts !== null && casts[e] !== 1)) return 0;
    const sheet = sheets[e];
    const t = tables[sheet];
    if (t === undefined || !castsCard(t, kinds, e, false)) return 0;
    const fixed = orients !== null && orients[e] === 1;
    const cur = dirs[e];
    let d = 0;
    SUN_FRAME_TURN[0] = 0;
    if (fixed) {
        // DX-CASTER: a fixed card shows the object face on whatever the light (its axis rides in its code).
        d = t.front;
    } else if (t.uniform && cur < t.count) {
        // E-368 (step 3): the frame resolved for this turn (prepareSunFrames).
        let f = frames !== null ? frames[e] | 0 : 0;
        if (f < 0 || f >= t.maxFrames) f = 0;
        const g = anims[e];
        if (t.contact) {
            let shown = cur + shift[sheet];
            if (shown >= t.count) shown -= t.count;
            sunFrameTurnCode(t, cur, shown);
        }
        return t.frameOf[(cur * t.groups + (g < t.groups ? g : 0)) * t.maxFrames + f];
    } else if (t.contact && cur < t.count) {
        // N-297: the direction nearest the drawn one turned by the sun.
        PICK_ARGS[0] = t.angles[cur] + t.turn[0];
        PICK_ARGS[1] = 0;
        d = pickDirectionArgs(t, 255);
        sunFrameTurnCode(t, cur, d);
    } else {
        d = sunFrameDirection(t, e, t.turn);
    }
    const g = anims[e];
    const slot = (g < t.groups ? g : 0) * t.count + d;
    const start = t.slotStart[slot];
    if (start < 0) return 0;
    let f = frames !== null ? frames[e] | 0 : 0;
    if (f < 0 || f >= t.slotCount[slot]) f = 0;
    const tid = start + f + 1;
    return t.flip[slot] === 1 ? -tid : tid;
}

/**
 * DX-SHADOW3D: a directional sprite's full sun row draws the frame the sun sees (sunFrameFor): its texture, and the flip in
 * its scale's sign. E-368: each row's frame is worked out where it is written (prepareSunFrames ran this call): no pass
 * over every slot before it, no per-entity array between them.
 * E-370: the same pass names each row's entity in its tint float for the lamps' frames (-1 for a row that is not an
 * entity's sprite), the work of _tagCasterEntities, which runs only when this pass does not: the rows are walked once.
 * `scaleX` is the queue's column the pack copied each row's scale from, when no pass has changed a row's scale since (no
 * shadow textures): the flip's sign is read there and the rows are only written, a scale only when the frame flips it the
 * other way. With null the row's scale is read back (applySunFramesReadBack).
 */
export function applySunFramesFor(rows, sunN, casters, types, entities, active, mode, casts, sheets, dirs, anims, frames,
    tables, shift, orients, kinds = null, scaleX = null) {
    if (scaleX === null) {
        applySunFramesReadBack(rows, sunN, casters, types, entities, active, mode, casts, sheets, dirs, anims, frames, tables,
            shift, orients, kinds);
        return;
    }
    for (let k = 0; k < sunN; k++) {
        const row = casters[k];
        const at = k * GPU_CASTER_FLOATS;
        if (types[row] !== 0) {
            rows[at + GPU_ROW_TINT] = -1;
            continue;
        }
        const e = entities[row];
        rows[at + GPU_ROW_TINT] = e;
        const v = sunFrameFor(e, active, mode, casts, sheets, dirs, anims, frames, tables, shift, orients, kinds);
        if (v === 0) continue;
        rows[at + GPU_ROW_TEXTURE] = (v < 0 ? -v : v) - 1 + SUN_FRAME_TURN[0];
        const sx = scaleX[row];
        if ((v < 0) !== (sx < 0)) rows[at + GPU_ROW_SCALE_X] = -sx;
    }
}

/** E-370: applySunFramesFor after a pass that changed the rows' scales (shadow textures): the flips read from the rows. */
function applySunFramesReadBack(rows, sunN, casters, types, entities, active, mode, casts, sheets, dirs, anims, frames,
    tables, shift, orients, kinds) {
    for (let k = 0; k < sunN; k++) {
        const row = casters[k];
        const at = k * GPU_CASTER_FLOATS;
        if (types[row] !== 0) {
            rows[at + GPU_ROW_TINT] = -1;
            continue;
        }
        const e = entities[row];
        rows[at + GPU_ROW_TINT] = e;
        const v = sunFrameFor(e, active, mode, casts, sheets, dirs, anims, frames, tables, shift, orients, kinds);
        if (v === 0) continue;
        rows[at + GPU_ROW_TEXTURE] = (v < 0 ? -v : v) - 1 + SUN_FRAME_TURN[0];
        const sx = rows[at + GPU_ROW_SCALE_X];
        if ((v < 0) !== (sx < 0)) rows[at + GPU_ROW_SCALE_X] = -sx;
    }
}

/**
 * DX-SHADOW3D (plan §17.2): the keyed caster rows' sun frames. The kernel wrote a keyed row for each queue row it found
 * casting (type 3 left out, a shadow height above 0), in queue order, with 0 in its fourth float; this walks the queue the
 * same way and writes there the entity's sun frame (sunFrameFor, worked out here: E-368; prepareSunFrames ran).
 * N-297: with a render's card's turn in the frame's fraction (SUN_FRAME_TURN), as the full rows' texture float has it.
 */
export function applyKeyedSunFramesFor(rows, keyedN, count, qType, shadowH, types, entities, active, mode, casts, sheets,
    dirs, anims, frames, tables, shift, orients, kinds = null) {
    let n = 0;
    for (let i = 0; i < count && n < keyedN; i++) {
        if (qType && qType[i] === 3) continue;
        if (!(shadowH[i] > 0)) continue;
        const k = n++;
        if (types[i] !== 0) continue;
        const v = sunFrameFor(entities[i], active, mode, casts, sheets, dirs, anims, frames, tables, shift, orients, kinds);
        if (v !== 0) rows[k * GPU_KEYED_CASTER_FLOATS + 3] = v < 0 ? v - SUN_FRAME_TURN[0] : v + SUN_FRAME_TURN[0];
    }
}

/**
 * E-372: the keyed rows pack_casters_keyed_scan left at frame 0 for the JS, `listed` pairs in `list` (keyed row, entity):
 * the casters of a table that is not uniform or that its region does not hold, and those with no direction drawn yet.
 * Each gets sunFrameFor, as applyKeyedSunFramesFor gives it (prepareSunFrames ran this call).
 */
export function applyListedSunFramesFor(rows, list, listed, active, mode, casts, sheets, dirs, anims, frames, tables, shift,
    orients, kinds) {
    for (let m = 0; m < listed; m++) {
        const v = sunFrameFor(list[2 * m + 1], active, mode, casts, sheets, dirs, anims, frames, tables, shift, orients, kinds);
        if (v !== 0) rows[list[2 * m] * GPU_KEYED_CASTER_FLOATS + 3] = v < 0 ? v - SUN_FRAME_TURN[0] : v + SUN_FRAME_TURN[0];
    }
}

/**
 * E-394: the full sun rows the framed pack left to the JS, `listed` pairs in `list` (output row, entity): each gets
 * sunFrameFor's frame, its texture and its scale's flip, as applySunFramesFor gives them (the pack left the row's scale
 * the queue's; prepareSunFrames ran this call). The pack wrote every row's entity.
 */
export function applyListedFullSunFramesFor(rows, list, listed, active, mode, casts, sheets, dirs, anims, frames, tables,
    shift, orients, kinds) {
    for (let m = 0; m < listed; m++) {
        const v = sunFrameFor(list[2 * m + 1], active, mode, casts, sheets, dirs, anims, frames, tables, shift, orients, kinds);
        if (v === 0) continue;
        const at = list[2 * m] * GPU_CASTER_FLOATS;
        rows[at + GPU_ROW_TEXTURE] = (v < 0 ? -v : v) - 1 + SUN_FRAME_TURN[0];
        const sx = rows[at + GPU_ROW_SCALE_X];
        if ((v < 0) !== (sx < 0)) rows[at + GPU_ROW_SCALE_X] = -sx;
    }
}

/**
 * E-394: the full sun rows' frames after the framed pack (gpuPackClient.js packInstancedRowsWasm with `sun`, the columns
 * _keyedSunFrames binds): the rows it listed (applyListedFullSunFramesFor), or, when it wrote no frame or listed past its
 * list, every row (applySunFramesFor with the queue's scales `scaleX`, which writes again, the same, what the pack
 * wrote). prepareSunFrames ran this call.
 */
export function finishFullSunFrames(rows, sunN, sun, region, casters, types, entities, tables, shift, scaleX) {
    if (sun.framed && sun.listed <= region.listCap) {
        if (sun.listed > 0) {
            applyListedFullSunFramesFor(rows, region.list, sun.listed, sun.active, sun.mode, sun.casts, sun.sheets, sun.dirs,
                sun.anims, sun.frames, tables, shift, sun.orients, sun.kinds);
        }
        return;
    }
    applySunFramesFor(rows, sunN, casters, types, entities, sun.active, sun.mode, sun.casts, sun.sheets, sun.dirs, sun.anims,
        sun.frames, tables, shift, sun.orients, sun.kinds, scaleX);
}

/**
 * E-372: the sun frames' tables where pack_casters_keyed_scan reads them (`sun`, gpuPackClient.js keyedSunViews), after
 * prepareSunFrames: by sheet id a descriptor (KEYED_SUN_SHEET) and, in the pool, the table's frames by absolute direction
 * (frameAt, which a fixed card reads at its front) and a uniform table's for this turn (frameOf). Written again, every
 * sheet's, only when a table's frames are not the ones the region holds (a new step of the sun's turn, a new proxy map,
 * other tables): a few hundred words a sheet, now and then. A sheet whose frames the pool does not hold, or whose front
 * is not one of its directions, has its casters left to the JS (KEYED_SUN_DEFER).
 * E-393: and for the lamps' frames (lamp_frames), a sheet that stands on a contact (KEYED_SUN_CONTACT) and, past every
 * sheet's frames where the pool has room, each uniform table's border geometry for the lamps' turn (lampTurnGeometry's
 * lampGeo, doubles; KEYED_SUN_LAMP_GEO): a table without it has its casters' lamp rows left to the JS.
 * @param {object} sun the region's views
 * @param {Array} tables the direction tables by sheet id (sunFrameTables)
 */
export function syncKeyedSunTables(sun, tables) {
    if (sun.tables === tables && !keyedSunTablesMoved(sun, tables)) return;
    const desc = sun.sheets;
    const pool = sun.pool;
    desc.fill(0);
    sun.frameOf.fill(null);
    sun.frameAt.fill(null);
    sun.frameShift.fill(-2);
    let at = 0;
    const n = tables.length < KEYED_SUN_SHEETS ? tables.length : KEYED_SUN_SHEETS;
    for (let sheet = 0; sheet < n; sheet++) {
        const t = tables[sheet];
        if (t === undefined) continue;
        const w = sheet * KEYED_SUN_SHEET_WORDS;
        const size = t.count * t.groups * t.maxFrames;
        // N-297: a uniform table on a contact has only its frames by direction copied (its turn's frames stay with the JS).
        const need = t.uniform && !t.contact ? 2 * size : size;
        let flags = KEYED_SUN_TABLE | (t.solid ? KEYED_SUN_SOLID : 0) | (t.contact ? KEYED_SUN_CONTACT : 0);
        if (size > 0 && t.front >= 0 && t.front < t.count && t.frameAt.length >= size
            && (!t.uniform || t.frameOf.length >= size) && at + need <= pool.length) {
            desc[w + KEYED_SUN_SHEET.FRAME_AT] = sun.poolByte + at * 4;
            for (let k = 0; k < size; k++) pool[at + k] = t.frameAt[k];
            at += size;
            // N-297: a sheet that stands on a contact has its sun frames left to the JS (sunFrameFor), which gives each
            // its turn (SUN_FRAME_TURN): the scan resolves a uniform table's frames with none. The lamps' frames do not
            // read this flag.
            if (t.uniform && !t.contact) {
                flags |= KEYED_SUN_UNIFORM;
                desc[w + KEYED_SUN_SHEET.FRAME_OF] = sun.poolByte + at * 4;
                for (let k = 0; k < size; k++) pool[at + k] = t.frameOf[k];
                at += size;
            }
        } else {
            flags |= KEYED_SUN_DEFER;
        }
        desc[w + KEYED_SUN_SHEET.FLAGS] = flags;
        desc[w + KEYED_SUN_SHEET.COUNT] = t.count;
        desc[w + KEYED_SUN_SHEET.GROUPS] = t.groups;
        desc[w + KEYED_SUN_SHEET.MAX_FRAMES] = t.maxFrames;
        desc[w + KEYED_SUN_SHEET.FRONT] = t.front;
        sun.frameAt[sheet] = t.frameAt;
        sun.frameOf[sheet] = t.frameOf;
        sun.frameShift[sheet] = t.frameShift;
    }
    // E-393: the lamps' border geometries after the frames (each table's own, fixed with it), on an even word: doubles.
    for (let sheet = 0; sheet < n; sheet++) {
        const t = tables[sheet];
        if (t === undefined || !(t.lampQuarter > 0)) continue;
        const w = sheet * KEYED_SUN_SHEET_WORDS;
        const geo = t.lampGeo;
        at += at & 1;
        if ((desc[w + KEYED_SUN_SHEET.FLAGS] & KEYED_SUN_DEFER) !== 0 || t.lampQuarter !== t.count >> 2
            || geo.length !== 4 + 2 * t.lampQuarter || at + 2 * geo.length > pool.length) continue;
        desc[w + KEYED_SUN_SHEET.LAMP_GEO] = sun.poolByte + at * 4;
        for (let k = 0; k < geo.length; k++) {
            LAMP_GEO_F64[0] = geo[k];
            pool[at + 2 * k] = LAMP_GEO_I32[0];
            pool[at + 2 * k + 1] = LAMP_GEO_I32[1];
        }
        at += 2 * geo.length;
        desc[w + KEYED_SUN_SHEET.FLAGS] |= KEYED_SUN_LAMP_GEO;
    }
    sun.tables = tables;
}

/** E-393: a double's two words, for the geometries syncKeyedSunTables writes through the pool's int32 view. */
const LAMP_GEO_F64 = new Float64Array(1);
const LAMP_GEO_I32 = new Int32Array(LAMP_GEO_F64.buffer);

/** E-372: whether a table's frames are not the ones syncKeyedSunTables last copied for its sheet. */
function keyedSunTablesMoved(sun, tables) {
    const n = tables.length < KEYED_SUN_SHEETS ? tables.length : KEYED_SUN_SHEETS;
    for (let sheet = 0; sheet < n; sheet++) {
        const t = tables[sheet];
        if (t === undefined) continue;
        if (sun.frameAt[sheet] !== t.frameAt) return true;
        if (t.uniform && (sun.frameOf[sheet] !== t.frameOf || sun.frameShift[sheet] !== t.frameShift)) return true;
    }
    return false;
}

/**
 * DX-CASTER (F9): whether any caster asks for something other than its sheet's way (a kind, a fixed card, an opacity
 * below 1). Scanned in entity order now and then: until one does, the rows carry nothing more. A card (CAST_KIND.SPRITE,
 * 1) on a sheet that casts no solid is what its sheet's way casts anyway (setSprite's options alone, as Predator's people
 * ask for a longer shadow): it keeps the keyed rows. A sheet casts a solid when its direction table says so (a render
 * with height maps; a render always has directions).
 * @param {Uint8Array|null} sheets SpriteRenderer.spritesheetId
 * @param {Array|null} tables the direction tables by sheet id (sunFrameTables), whose `solid` says it
 * @param {Float32Array|null} baseRadius ShadowCaster.baseRadius: a base corrected rides in the full rows too
 */
function casterKindsInUse(active, sunKind, lampKind, orient, opacity, n, sheets, tables, baseRadius) {
    for (let e = 0; e < n; e++) {
        if (active[e] !== 1) continue;
        if (orient[e] !== 0 || opacity[e] < 1) return true;
        if (baseRadius !== null && baseRadius[e] > 0) return true;
        const s = sunKind[e];
        const l = lampKind[e];
        if ((s | l) === 0) continue;
        if (s > 1 || l > 1) return true;
        const t = tables !== null && sheets !== null ? tables[sheets[e]] : undefined;
        if (t !== undefined && t.solid) return true;
    }
    return false;
}

/**
 * N-188: whether any active caster casts a frame of its own (ShadowCaster.textureId, setSprite({ frame })).
 * @param {Uint8Array} active
 * @param {Uint16Array} textureId
 */
export function casterFramesInUse(active, textureId) {
    const n = active.length < textureId.length ? active.length : textureId.length;
    for (let e = 0; e < n; e++) if (active[e] === 1 && textureId[e] !== 0) return true;
    return false;
}

/**
 * DX-CASTER: each caster's code in entity order (casterKindsInUse's columns), 0 for every other slot. A fixed card's
 * axis (its facing turned a quarter, (sin f, -cos f) on the floor) in 64 steps from bit 15. N-209: f is the angle of the
 * direction drawn (its sheet's table at directionIndex), so the card lies along the picture (a fence at facing 15 is drawn
 * with its 11.25 degree frame, and its silhouette stood 5.6 degrees off it); the facing only without a table.
 * @param {Array|null} tables the direction tables by sheet id (sunFrameTables)
 * @param {Uint8Array|null} sheets SpriteRenderer.spritesheetId
 * @param {Uint8Array|null} dirs DirectionalSprite.directionIndex
 */
export function computeCasterCodes(out, active, sunKind, lampKind, orient, opacity, dsActive, facing, n, tables = null,
    sheets = null, dirs = null) {
    for (let e = 0; e < n; e++) {
        let v = 0;
        if (active[e] === 1) {
            const o = opacity[e];
            const a = o >= 1 ? 255 : o <= 0 ? 0 : Math.round(o * 255);
            v = (sunKind[e] & 7) | ((lampKind[e] & 7) << 3) | ((orient[e] & 1) << 6) | (a << 7);
            if (orient[e] === 1) {
                let f = Math.PI / 2;
                if (dsActive !== null && dsActive[e] === 1) {
                    const t = tables !== null && sheets !== null ? tables[sheets[e]] : undefined;
                    const d = dirs !== null ? dirs[e] : 255;
                    f = t !== undefined && d < t.count ? t.angles[d] : facing[e];
                }
                let q = (f - Math.PI / 2) / (2 * Math.PI);
                q -= Math.floor(q);
                v |= (Math.round(q * 64) & 63) << 15;
            }
        }
        if (out[e] !== v) out[e] = v;
    }
}

/**
 * E-369: atan2 to about 1e-5 rad (a fifth-order odd polynomial on [0, 1], Hastings). Picking one of a sheet's directions
 * (a step of 11.25° at 32) it changes a frame only within 1e-5 rad of a border; Math.atan2 was half the lamps' frames.
 */
export function fastAtan2(y, x) {
    const ax = x < 0 ? -x : x;
    const ay = y < 0 ? -y : y;
    const big = ax > ay ? ax : ay;
    if (big === 0) return 0;
    const a = (ax > ay ? ay : ax) / big;
    const q = a * a;
    let r = a * (0.999866 + q * (-0.3302995 + q * (0.180141 + q * (-0.085133 + q * 0.0208351))));
    if (ay > ax) r = 1.5707963267948966 - r;
    if (x < 0) r = 3.141592653589793 - r;
    return y < 0 ? -r : r;
}

/** E-369: tables' slots and absolute frames before a lamp pass (built once per proxy map; the sun's pass may not run). */
function prepareLampFrames(tables, proxy, starts, counts) {
    for (let sheet = 0; sheet < tables.length; sheet++) {
        const t = tables[sheet];
        if (t !== undefined && t.slotsOf !== proxy) sunFrameSlotsOf(t, proxy[sheet], starts, counts, proxy);
    }
}

/**
 * E-369: the frame lamp L sees of directional caster e at floor point (x, y): the direction the logic worker drew turned
 * by the angle from the camera's view to the lamp's (along the shadow, lamp to caster), read from the absolute table;
 * ±(textureId + 1), 0 for the sprite's own. The doubles come in through LAMP_RAY (dx, dy on the scene's floor; a render drawn
 * on another is turned on its own, t.floorRatio).
 */
function lampFrameFor(e, t, dirs, anims, frames) {
    const cur = dirs[e];
    let d = 0;
    if (t.uniform && cur < t.count) {
        const turn = -1.5707963267948966 - fastAtan2(LAMP_RAY[1] / t.floorRatio, LAMP_RAY[0]);
        d = (cur + Math.round(wrapAngle(turn) / t.step)) % t.count;
        if (d < 0) d += t.count;
    } else {
        LAMP_TURN[0] = -1.5707963267948966 - Math.atan2(LAMP_RAY[1] / t.floorRatio, LAMP_RAY[0]);
        d = sunFrameDirection(t, e, LAMP_TURN);
    }
    const g = anims[e];
    let f = frames !== null ? frames[e] | 0 : 0;
    if (f < 0 || f >= t.maxFrames) f = 0;
    return t.frameAt[(d * t.groups + (g < t.groups ? g : 0)) * t.maxFrames + f];
}

/** DX-CONE3D: the stamp's 1 / soft edge for a wedge with none (a hard edge, as LightEmitter's cone of no width). */
const CONE_HARD_INV_SPAN = 1e30;

/** E-369: the ray from a lamp to its caster on the floor (dx, dy), for lampFrameFor. */
const LAMP_RAY = new Float64Array(2);

/**
 * E-372: how near, as a share of its length, a lamp's ray may pass a border between two directions of its caster's table
 * and still have its direction told without an arctangent (lampTurnGeometry). lampFrameFor's turn puts the borders within
 * fastAtan2's error of the true ones (under 2e-5 rad, castFramesParity.test.js) and the products here are within 1e-14:
 * a ray farther than 1e-4 rad from both borders of its sector gets lampFrameFor's direction; a nearer one, lampFrameFor.
 */
const LAMP_TURN_MARGIN = 1e-4;
/** E-372: a ray shorter than this (|u| + |w|) would leave the borders' products to subnormals: lampFrameFor. */
const LAMP_TURN_MIN = 1e-200;
/** E-372: a quarter turn's rotation back into the first quarter, by quarter (cos and sin of -q·π/2, exact). */
const QUARTER_C = Float64Array.of(1, 0, -1, 0);
const QUARTER_S = Float64Array.of(0, 1, 0, -1);

/**
 * E-372: a uniform table's borders for the lamps' turn without an arctangent. lampFrameFor's turn is the angle of
 * (-dy, -dx) rounded to whole steps: turned on by half a step, the sector of j steps starts at j steps, so each quarter of
 * the turn holds count / 4 sectors, whose borders lie i steps into it (i = 0 to count / 4, the ends exact). lampGeo: the
 * cos and sin of half a step, then each border's. Only a count that is a multiple of 4 with a step that is a whole turn's
 * share: any other table (lampQuarter 0) keeps lampFrameFor's turn, and so does one drawn on another floor than the scene's.
 */
function lampTurnGeometry(t) {
    const n = t.count;
    if (t.floorRatio !== 1 || !t.uniform || n < 4 || (n & 3) !== 0 || !(Math.abs(t.step * n - 2 * Math.PI) < 1e-9)) return;
    const quarter = n >> 2;
    const geo = new Float64Array(4 + 2 * quarter);
    geo[0] = Math.cos(t.step / 2);
    geo[1] = Math.sin(t.step / 2);
    geo[2] = 1;
    geo[3] = 0;
    for (let i = 1; i < quarter; i++) {
        geo[2 + 2 * i] = Math.cos(i * t.step);
        geo[3 + 2 * i] = Math.sin(i * t.step);
    }
    geo[2 + 2 * quarter] = 0;
    geo[3 + 2 * quarter] = 1;
    t.lampQuarter = quarter;
    t.lampGeo = geo;
}

/**
 * N-203: directional caster e's frame in direction d of its table (no turn), ±(textureId + 1), 0 when the table lacks it:
 * its front for a fixed card (t.front), the camera's (the direction the logic worker drew) for columns.
 */
function frameFacing(e, t, d, anims, frames) {
    if (d >= t.count) return 0;
    const g = anims[e];
    let f = frames !== null ? frames[e] | 0 : 0;
    if (f < 0 || f >= t.maxFrames) f = 0;
    return t.frameAt[(d * t.groups + (g < t.groups ? g : 0)) * t.maxFrames + f];
}

/**
 * DX-SHADOW3D: each full stamp row of a directional caster drawn with the frame its lamp sees: the direction the logic
 * worker drew turned by the angle from the camera's view to the lamp's (along the shadow, from the lamp to the caster, on
 * the floor). The row's entity is in its tint float (pre-render wrote it into the sun row the kernel copied).
 * E-372: the lamp's place read once a run of its rows (the stamp lists come by light); a uniform table's turn from the
 * ray's quarter and the borders it has passed (lampTurnGeometry), no arctangent, no division, the same direction as
 * lampFrameFor's (which still takes the rays near a border, the other tables and the casters with no direction); the scale
 * written only when the flip changes its sign. E-370: a row whose caster is its own lamp's entity is dropped in the same
 * pass (dropOwnStampsInto's work, which runs alone only when this pass does not): the rows are walked once.
 * E-393: from row `begin` (the rows before it the kernel's: applyLampFramesWasm).
 */
export function applyLampFramesInto(rows, stampN, lightIdx, lights, invG, tables, proxy, starts, counts, frames, dsActive, dsMode,
    dirs, anims, sheets, orients, kinds = null, begin = 0) {
    prepareLampFrames(tables, proxy, starts, counts);
    const entities = dsActive.length;
    let li = -1;
    let L = null;
    let lid = -1;
    let lx = 0;
    let ly = 0;
    for (let k = begin; k < stampN; k++) {
        const at = k * GPU_CASTER_FLOATS;
        const i = lightIdx[k];
        if (i !== li) {
            li = i;
            L = lights[i];
            if (L) {
                lid = L.id;
                lx = L.x;
                ly = L.y;
            }
        }
        const e = rows[at + GPU_ROW_TINT] | 0;
        if (L && e === lid) rows[at + GPU_SPRITE_FLOATS] = 0;
        if (e < 0 || e >= entities || dsActive[e] !== 1 || dsMode[e] !== 1) continue;
        const t = tables[sheets[e]];
        if (t === undefined) continue;
        // N-197, N-203: a card takes the frame its lamp sees (a fixed card its front); columns, the frame the camera sees
        // (the row copied the sun's, which holds the sun's frame when the sun takes the card).
        const card = castsCard(t, kinds, e, true);
        const fixed = orients !== null && orients[e] === 1;
        let v = 0;
        if (card && !fixed) {
            if (!L) continue;
            const dx = rows[at] - lx;
            const dy = (rows[at + 1] - ly) * invG;
            const quarter = t.lampQuarter;
            const cur = dirs[e];
            let d = -1;
            if (quarter > 0 && cur < t.count) {
                // (-dy, -dx) turned on by half a step: its quarter from the signs, its sector in the quarter from the
                // borders it has passed, kept when both of that sector's borders are farther than the margin.
                const geo = t.lampGeo;
                const c = geo[0];
                const s = geo[1];
                const X = dx * s - dy * c;
                const Y = -(dx * c + dy * s);
                const below = (Y < 0) & 1;
                const quad = (below << 1) | (((X < 0) & 1) ^ below);
                const qc = QUARTER_C[quad];
                const qs = QUARTER_S[quad];
                const u = qc * X + qs * Y;
                const w = qc * Y - qs * X;
                const len = Math.abs(u) + Math.abs(w);
                let j = 0;
                for (let b = 4; b <= 2 * quarter; b += 2) j += (geo[b] * w - geo[b + 1] * u >= 0) & 1;
                const lo = 2 + 2 * j;
                const margin = LAMP_TURN_MARGIN * len;
                if (len > LAMP_TURN_MIN && geo[lo] * w - geo[lo + 1] * u > margin
                    && geo[lo + 3] * u - geo[lo + 2] * w > margin) {
                    d = cur + quad * quarter + j;
                    if (d >= t.count) d -= t.count;
                }
            }
            if (d >= 0) {
                const g = anims[e];
                let f = frames !== null ? frames[e] | 0 : 0;
                if (f < 0 || f >= t.maxFrames) f = 0;
                v = t.frameAt[(d * t.groups + (g < t.groups ? g : 0)) * t.maxFrames + f];
            } else {
                LAMP_RAY[0] = dx;
                LAMP_RAY[1] = dy;
                v = lampFrameFor(e, t, dirs, anims, frames);
            }
        } else {
            v = frameFacing(e, t, card ? t.front : dirs[e], anims, frames);
        }
        if (v === 0) continue;
        rows[at + GPU_ROW_TEXTURE] = (v < 0 ? -v : v) - 1;
        const sx = rows[at + GPU_ROW_SCALE_X];
        if ((v < 0) !== (sx < 0)) rows[at + GPU_ROW_SCALE_X] = -sx;
    }
}

/**
 * DX-SHADOW3D: keyed stamp rows (GPU_KEYED_STAMP_FLOATS: x, y, key, frame, shadowH, offX, offY, the light): a row whose
 * key, its entity, is its own light's entity casts nothing for it.
 */
function dropOwnKeyedStampsInto(rows, stampN, lightIdx, lights) {
    for (let k = 0; k < stampN; k++) {
        const at = k * GPU_KEYED_STAMP_FLOATS;
        const L = lights[lightIdx[k]];
        if (L && (rows[at + 2] | 0) === L.id) rows[at + 4] = 0;
    }
}

/**
 * DX-SHADOW3D: applyLampFramesInto for keyed stamp rows: the frame float, ±(textureId + 1), negative mirrored. E-372: the
 * lamp's place once a run of its rows, a uniform table's turn from the borders (applyLampFramesInto's copy). E-370: and
 * a row whose key is its own lamp's entity dropped in the same pass (dropOwnKeyedStampsInto's work). E-393: from row
 * `begin` (the rows before it the kernel's: applyLampFramesWasm).
 */
export function applyKeyedLampFramesInto(rows, stampN, lightIdx, lights, invG, tables, proxy, starts, counts, frames, dsActive,
    dsMode, dirs, anims, sheets, orients, kinds = null, begin = 0) {
    prepareLampFrames(tables, proxy, starts, counts);
    const entities = dsActive.length;
    let li = -1;
    let L = null;
    let lid = -1;
    let lx = 0;
    let ly = 0;
    for (let k = begin; k < stampN; k++) {
        const at = k * GPU_KEYED_STAMP_FLOATS;
        const i = lightIdx[k];
        if (i !== li) {
            li = i;
            L = lights[i];
            if (L) {
                lid = L.id;
                lx = L.x;
                ly = L.y;
            }
        }
        const e = rows[at + 2] | 0;
        if (L && e === lid) rows[at + 4] = 0;
        if (e < 0 || e >= entities || dsActive[e] !== 1 || dsMode[e] !== 1) continue;
        const t = tables[sheets[e]];
        if (t === undefined) continue;
        // N-197, N-203: a card takes the frame its lamp sees (a fixed card its front); columns, the sprite's own frame (0),
        // whatever the sun's row it copied carried.
        if (!castsCard(t, kinds, e, true)) {
            if (rows[at + 3] !== 0) rows[at + 3] = 0;
            continue;
        }
        let v = 0;
        if (orients !== null && orients[e] === 1) {
            v = frameFacing(e, t, t.front, anims, frames);
        } else {
            if (!L) continue;
            const dx = rows[at] - lx;
            const dy = (rows[at + 1] - ly) * invG;
            const quarter = t.lampQuarter;
            const cur = dirs[e];
            let d = -1;
            if (quarter > 0 && cur < t.count) {
                const geo = t.lampGeo;
                const c = geo[0];
                const s = geo[1];
                const X = dx * s - dy * c;
                const Y = -(dx * c + dy * s);
                const below = (Y < 0) & 1;
                const quad = (below << 1) | (((X < 0) & 1) ^ below);
                const qc = QUARTER_C[quad];
                const qs = QUARTER_S[quad];
                const u = qc * X + qs * Y;
                const w = qc * Y - qs * X;
                const len = Math.abs(u) + Math.abs(w);
                let j = 0;
                for (let b = 4; b <= 2 * quarter; b += 2) j += (geo[b] * w - geo[b + 1] * u >= 0) & 1;
                const lo = 2 + 2 * j;
                const margin = LAMP_TURN_MARGIN * len;
                if (len > LAMP_TURN_MIN && geo[lo] * w - geo[lo + 1] * u > margin
                    && geo[lo + 3] * u - geo[lo + 2] * w > margin) {
                    d = cur + quad * quarter + j;
                    if (d >= t.count) d -= t.count;
                }
            }
            if (d >= 0) {
                const g = anims[e];
                let f = frames !== null ? frames[e] | 0 : 0;
                if (f < 0 || f >= t.maxFrames) f = 0;
                v = t.frameAt[(d * t.groups + (g < t.groups ? g : 0)) * t.maxFrames + f];
            } else {
                LAMP_RAY[0] = dx;
                LAMP_RAY[1] = dy;
                v = lampFrameFor(e, t, dirs, anims, frames);
            }
        }
        if (v !== 0) rows[at + 3] = v;
    }
}

/**
 * E-393: the stamp rows' lamp frames through the kernel (gpuPackClient.js lampFramesWasm, gpuPack.c lamp_frames: the
 * frames it can tell and the drops of each lamp's own entity, as applyKeyedLampFramesInto and applyLampFramesInto write
 * them), then the rows it listed in JS (applyListedKeyedLampFramesFor, applyListedLampFramesFor) and, when its list ran
 * out, the JS pass from the first row it could not list. The tables' slots and frames first (prepareLampFrames, as the JS
 * passes build them), brought into the sun frames' region (syncKeyedSunTables: a copy only when they moved).
 * @param {object|null} b the pack kernel (bindGpuPack)
 * @param {Array} lights the stamp's lights, the first `lightCount` the ones its rows name
 * @param {object} cols the columns (lampFramesWasm's), and `listed` after the call
 * @param {boolean} keyed keyed stamp rows (else full)
 * @returns {boolean} whether it ran: false, nothing written (the JS pass writes every row)
 */
export function applyLampFramesWasm(b, rows, stampN, lightIdx, lights, lightCount, invG, tables, proxy, starts, counts,
    cols, keyed) {
    const region = b ? b.keyedSun : null;
    if (!region || !b.lampFrames) return false;
    prepareLampFrames(tables, proxy, starts, counts);
    syncKeyedSunTables(region, tables);
    const done = lampFramesWasm(b, rows, stampN, lightIdx, lights, lightCount, invG, cols, keyed);
    if (done < 0) return false;
    const listed = cols.listed;
    if (keyed) {
        if (listed > 0) {
            applyListedKeyedLampFramesFor(rows, region.list, listed, lightIdx, lights, invG, tables, cols.frames, cols.active,
                cols.mode, cols.dirs, cols.anims, cols.sheets, cols.orients, cols.kinds);
        }
        if (done < stampN) {
            applyKeyedLampFramesInto(rows, stampN, lightIdx, lights, invG, tables, proxy, starts, counts, cols.frames,
                cols.active, cols.mode, cols.dirs, cols.anims, cols.sheets, cols.orients, cols.kinds, done);
        }
        return true;
    }
    if (listed > 0) {
        applyListedLampFramesFor(rows, region.list, listed, lightIdx, lights, invG, tables, cols.frames, cols.active,
            cols.mode, cols.dirs, cols.anims, cols.sheets, cols.orients, cols.kinds);
    }
    if (done < stampN) {
        applyLampFramesInto(rows, stampN, lightIdx, lights, invG, tables, proxy, starts, counts, cols.frames, cols.active,
            cols.mode, cols.dirs, cols.anims, cols.sheets, cols.orients, cols.kinds, done);
    }
    return true;
}

/**
 * E-393: the frame its lamp sees of directional caster e, a card that is not fixed, for the ray in LAMP_RAY (dx, dy on
 * the floor), as applyLampFramesInto works it out: a uniform table's turn from the ray's quarter and the borders it has
 * passed (lampTurnGeometry), or lampFrameFor's (a ray near a border, another table, no direction drawn).
 */
function lampTurnFrame(e, t, dirs, anims, frames) {
    const dx = LAMP_RAY[0];
    const dy = LAMP_RAY[1];
    const quarter = t.lampQuarter;
    const cur = dirs[e];
    let d = -1;
    if (quarter > 0 && cur < t.count) {
        const geo = t.lampGeo;
        const c = geo[0];
        const s = geo[1];
        const X = dx * s - dy * c;
        const Y = -(dx * c + dy * s);
        const below = (Y < 0) & 1;
        const quad = (below << 1) | (((X < 0) & 1) ^ below);
        const qc = QUARTER_C[quad];
        const qs = QUARTER_S[quad];
        const u = qc * X + qs * Y;
        const w = qc * Y - qs * X;
        const len = Math.abs(u) + Math.abs(w);
        let j = 0;
        for (let b = 4; b <= 2 * quarter; b += 2) j += (geo[b] * w - geo[b + 1] * u >= 0) & 1;
        const lo = 2 + 2 * j;
        const margin = LAMP_TURN_MARGIN * len;
        if (len > LAMP_TURN_MIN && geo[lo] * w - geo[lo + 1] * u > margin && geo[lo + 3] * u - geo[lo + 2] * w > margin) {
            d = cur + quad * quarter + j;
            if (d >= t.count) d -= t.count;
        }
    }
    if (d < 0) return lampFrameFor(e, t, dirs, anims, frames);
    const g = anims[e];
    let f = frames !== null ? frames[e] | 0 : 0;
    if (f < 0 || f >= t.maxFrames) f = 0;
    return t.frameAt[(d * t.groups + (g < t.groups ? g : 0)) * t.maxFrames + f];
}

/**
 * E-393: the keyed stamp rows lamp_frames left to the JS (`listed` rows in `list`, a row a word), each as
 * applyKeyedLampFramesInto writes it: dropped when its caster is its lamp's entity, and the frame its lamp sees.
 */
export function applyListedKeyedLampFramesFor(rows, list, listed, lightIdx, lights, invG, tables, frames, dsActive, dsMode,
    dirs, anims, sheets, orients, kinds) {
    const entities = dsActive.length;
    for (let m = 0; m < listed; m++) {
        const k = list[m];
        const at = k * GPU_KEYED_STAMP_FLOATS;
        const L = lights[lightIdx[k]];
        const e = rows[at + 2] | 0;
        if (L && e === L.id) rows[at + 4] = 0;
        if (e < 0 || e >= entities || dsActive[e] !== 1 || dsMode[e] !== 1) continue;
        const t = tables[sheets[e]];
        if (t === undefined) continue;
        if (!castsCard(t, kinds, e, true)) {
            if (rows[at + 3] !== 0) rows[at + 3] = 0;
            continue;
        }
        let v = 0;
        if (orients !== null && orients[e] === 1) {
            v = frameFacing(e, t, t.front, anims, frames);
        } else {
            if (!L) continue;
            LAMP_RAY[0] = rows[at] - L.x;
            LAMP_RAY[1] = (rows[at + 1] - L.y) * invG;
            v = lampTurnFrame(e, t, dirs, anims, frames);
        }
        if (v !== 0) rows[at + 3] = v;
    }
}

/**
 * E-393: the full stamp rows lamp_frames left to the JS (`listed` rows in `list`, a row a word), each as
 * applyLampFramesInto writes it: dropped when its caster is its lamp's entity, its texture and its scale's flip.
 */
export function applyListedLampFramesFor(rows, list, listed, lightIdx, lights, invG, tables, frames, dsActive, dsMode, dirs,
    anims, sheets, orients, kinds) {
    const entities = dsActive.length;
    for (let m = 0; m < listed; m++) {
        const k = list[m];
        const at = k * GPU_CASTER_FLOATS;
        const L = lights[lightIdx[k]];
        const e = rows[at + GPU_ROW_TINT] | 0;
        if (L && e === L.id) rows[at + GPU_SPRITE_FLOATS] = 0;
        if (e < 0 || e >= entities || dsActive[e] !== 1 || dsMode[e] !== 1) continue;
        const t = tables[sheets[e]];
        if (t === undefined) continue;
        const card = castsCard(t, kinds, e, true);
        let v = 0;
        if (card && !(orients !== null && orients[e] === 1)) {
            if (!L) continue;
            LAMP_RAY[0] = rows[at] - L.x;
            LAMP_RAY[1] = (rows[at + 1] - L.y) * invG;
            v = lampTurnFrame(e, t, dirs, anims, frames);
        } else {
            v = frameFacing(e, t, card ? t.front : dirs[e], anims, frames);
        }
        if (v === 0) continue;
        rows[at + GPU_ROW_TEXTURE] = (v < 0 ? -v : v) - 1;
        const sx = rows[at + GPU_ROW_SCALE_X];
        if ((v < 0) !== (sx < 0)) rows[at + GPU_ROW_SCALE_X] = -sx;
    }
}

/** DX-SHADOW3D: a full stamp row whose caster (its tint float) is its own light's entity casts nothing for it. */
function dropOwnStampsInto(rows, stampN, lightIdx, lights) {
    for (let k = 0; k < stampN; k++) {
        const at = k * GPU_CASTER_FLOATS;
        const L = lights[lightIdx[k]];
        if (L && (rows[at + GPU_ROW_TINT] | 0) === L.id) rows[at + GPU_SPRITE_FLOATS] = 0;
    }
}

/** A table that is not uniform (or a sprite with no direction yet): the facing turned by the sun, nearest direction. */
/** The direction a light turned by turn[0] from the camera sees (turn: a table's or LAMP_TURN, a double not passed). */
function sunFrameDirection(t, e, turn) {
    const ax = DirectionalSprite.aimX[e];
    const ay = DirectionalSprite.aimY[e];
    let facing = DirectionalSprite.facingFrom[e] !== 0 && (ax !== 0 || ay !== 0) ? Math.atan2(ay, ax) : DirectionalSprite.facing[e];
    if (t.facingScaleY !== 1) facing = Math.atan2(Math.sin(facing) / t.facingScaleY, Math.cos(facing));
    // E-388: the turn read here and the facing through PICK_ARGS: no double crosses a call (they were boxed per caster).
    PICK_ARGS[0] = facing + turn[0];
    PICK_ARGS[1] = 0;
    return pickDirectionArgs(t, 255);
}
const FlashComponent = FlashComponentImport;
const LightOccluder = LightOccluderImport;
const Query = QueryImport;
const Grid = GridImport;

const INVALID_TEXTURE_ID = 0xFFFF;
const EMPTY_OWNED_IDS = new Uint32Array(0);
/** DX-GPUANIM phase 6 step 7: the frames piece roots expand on the CPU after their shadows could not go keyed, first and most. */
const PIECE_CAST_BACKOFF_MIN = 60;
const PIECE_CAST_BACKOFF_MAX = 3840;
/** DX-ONEPATH step 2: the frames in a row piece roots are held back (_holdPieceRoots) before pre-render says so. */
const PIECES_HELD_WARN = 120;
// Placeholders for render-queue columns until initialize() binds the real views.
const EMPTY_F32 = new Float32Array(0);
const EMPTY_U8 = new Uint8Array(0);
const EMPTY_U16 = new Uint16Array(0);
const EMPTY_U32 = new Uint32Array(0);
const EMPTY_I32 = new Int32Array(0);
const EMPTY_F64 = new Float64Array(0);
const EMPTY_I16 = new Int16Array(0);
// A caster row's terms DX-SHADOWTEX changes, by float: the sprite row of wasm/gpuPack.c sprite_row.
const GPU_ROW_SCALE_X = 2;
// DX-CASTER: a full caster row's depth float carries its caster code (the shadow programs read no depth).
const GPU_ROW_DEPTH = 8;
// A full caster row's tint float carries its entity for the lamps' frames (the shadow programs read no tint).
const GPU_ROW_TINT = 9;
const GPU_ROW_ANCHOR_X = 4;
const GPU_ROW_TEXTURE = 10;
// DX-CASTER: a full caster row's tile terms (inverse period x, y; offset u, v): a caster that does not repeat its texture
// has them 0, and its offset u carries its corrected base (ShadowCaster.baseRadius).
const GPU_ROW_TILE_INV = 11;
const GPU_ROW_TILE_OFF = 13;

/**
 * E-07. Kinds of animation-row source, as numeric tags.
 *
 * `emitSpriteQueue` resolves one animation id per queued row. The label used to be
 * passed as a pre-built template string (`particle:${pAnimIdx}` and three siblings)
 * and is read ONLY on the two warning branches of `_resolveAnimFrameStart`. Passing
 * a tag instead means the string is built only when a frame is already reporting a
 * missing texture, where the cost is irrelevant.
 *
 * Predator queues 20 000 swaying grass decorations, so this was ~20 000 string
 * concatenations per frame in a loop that runs 20 000 times per frame.
 */
const ANIM_LABEL_TAG = Object.freeze({
    PARTICLE: 0,
    LIQUID_FUN: 1,
    DECORATION: 2,
    BULLET: 3,
});
const ANIM_LABEL_NAMES = Object.freeze(['particle', 'liquidFun', 'decoration', 'bullet']);

/** Copy n floats, no view allocated (copies run per skipped shadow frame). */
function copyF32(dst, src, n) {
    for (let i = 0; i < n; i++) dst[i] = src[i];
}

// _sortPrefix: insertion sort up to this many items, merge sort above (E-08).
const SORT_PREFIX_INSERTION_MAX = 64;
const SORT_PREFIX_RUN = 32;

/**
 * Stable bottom-up merge sort of arr[0, n) through tmp (length >= n): runs of
 * SORT_PREFIX_RUN insertion-sorted in place, then merge passes alternating
 * between the two. Stable like the insertion sort it takes over from, so the
 * order is the same, ties included. Slots at n and past it are not touched.
 */
function mergeSortPrefix(arr, tmp, n, compare) {
    for (let lo = 0; lo < n; lo += SORT_PREFIX_RUN) {
        const hi = lo + SORT_PREFIX_RUN < n ? lo + SORT_PREFIX_RUN : n;
        for (let i = lo + 1; i < hi; i++) {
            const item = arr[i];
            let j = i - 1;
            while (j >= lo && compare(arr[j], item) > 0) {
                arr[j + 1] = arr[j];
                j--;
            }
            arr[j + 1] = item;
        }
    }
    // Every run boundary in order: the whole prefix already is (n / RUN compares).
    let ordered = true;
    for (let r = SORT_PREFIX_RUN; r < n; r += SORT_PREFIX_RUN) {
        if (compare(arr[r - 1], arr[r]) > 0) {
            ordered = false;
            break;
        }
    }
    if (ordered) return;
    let src = arr;
    let dst = tmp;
    for (let width = SORT_PREFIX_RUN; width < n; width *= 2) {
        for (let lo = 0; lo < n; lo += 2 * width) {
            const mid = lo + width < n ? lo + width : n;
            const hi = lo + 2 * width < n ? lo + 2 * width : n;
            let i = lo;
            let j = mid;
            let k = lo;
            // Halves already in order (a nearly sorted list): copy, no compares.
            if (j >= hi || compare(src[j - 1], src[j]) <= 0) {
                while (k < hi) dst[k] = src[k++];
                continue;
            }
            while (i < mid && j < hi) dst[k++] = compare(src[i], src[j]) <= 0 ? src[i++] : src[j++];
            while (i < mid) dst[k++] = src[i++];
            while (j < hi) dst[k++] = src[j++];
        }
        const t = src;
        src = dst;
        dst = t;
    }
    if (src !== arr) for (let i = 0; i < n; i++) arr[i] = src[i];
}

// Light sort orders (E-66). A comparator's double result is boxed on its way
// back to the sort, and Chrome made a heap number per comparison. ±1 has the
// same sign; ±0 and NaN come back as they are, so Array.prototype.sort and
// every `> 0` / `<= 0` test in _sortPrefix read the order `a - b` gave.
function lightYOrder(a, b) {
    const d = Transform.y[a] - Transform.y[b];
    return d > 0 ? 1 : d < 0 ? -1 : d;
}

/** N-151: the squared distance of each candidate light to the view's centre, by entity, for lightNearOrder. */
let LIGHT_NEAR_DIST = new Float32Array(0);

/** Nearest the view's centre first (LIGHT_NEAR_DIST), then by id: a sign, not a difference. */
function lightNearOrder(a, b) {
    const d = LIGHT_NEAR_DIST[a] - LIGHT_NEAR_DIST[b];
    return d > 0 ? 1 : d < 0 ? -1 : a > b ? 1 : a < b ? -1 : 0;
}

/** Nearest first, then id: `a.distSq - b.distSq || a.id - b.id`, unboxed. */
function stampLightOrder(a, b) {
    const d = a.distSq - b.distSq;
    if (d > 0) return 1;
    if (d < 0) return -1;
    return a.id - b.id;
}

/** N-212: the part of the cut's distance over which the kept lights' shadows fade out (fadeStampLightsAtCut). */
export const STAMP_CUT_FADE = 0.2;

/**
 * N-212: lighting.maxShadowCastingLights keeps the `cap` lights nearest the view's centre (`lights` sorted by
 * stampLightOrder, `n` of them); the rest cast no shadows. The kept ones near that cut fade theirs out: each one's `fade`
 * runs from 1 down to 0 at the first light left out, over STAMP_CUT_FADE of its distance, and its `shade` (its stamps'
 * darkness) takes it. A light crossing the cut as the camera moves, or one coming or going,
 * fades in or out instead of its shadows popping. Every light keeps fade 1 when none is left out.
 */
export function fadeStampLightsAtCut(lights, n, cap) {
    if (!(cap > 0) || n <= cap) return;
    const dCut = Math.sqrt(lights[cap].distSq);
    const band = dCut * STAMP_CUT_FADE;
    if (!(band > 0)) return;
    // Sorted: from the last kept light inwards, until one is past the band.
    for (let i = cap - 1; i >= 0; i--) {
        const L = lights[i];
        const f = (dCut - Math.sqrt(L.distSq)) / band;
        if (f >= 1) break;
        const fade = f > 0 ? f : 0;
        L.fade = fade;
        L.shade *= fade;
    }
}

/**
 * Build the diagnostic label. Only ever called on a warn path.
 * A string `kind` is passed through, so the name-based caller still works.
 */
function formatAnimLabel(kind, animIdx) {
    const name = typeof kind === 'string' ? kind : ANIM_LABEL_NAMES[kind];
    // Undefined/null animIdx used to render as "undefined" via template coercion;
    // String() keeps that identical.
    return `${name}:${String(animIdx)}`;
}

/** E-138. col[0..n) = col[order[0..n)], through tmp. */
function permuteF32(col, order, n, tmp) {
    for (let k = 0; k < n; k++) tmp[k] = col[order[k]];
    col.set(tmp.subarray(0, n));
}



/** Composite depth sort: worldY * scale + innerZ (entities, decorations, bullets) */
const Y_SORT_K = DECORATION_Y_SORT_SCALE;
// The sort key of the renderable being collected (E-86). collectRenderable and _writeRenderable are
// too big for TurboFan to inline into the collect loops, and the key passed as an argument was a
// heap number per visible particle, bullet, decoration and glow. Callers write it here first.
// Sprites (types 0 and 6) need none: _writeRenderable stores their drawn Y.
const COLLECT_Y = new Float64Array(1);
// N-450: the y the painter sorts the decoration being collected at (world px, before the key's rounding and innerZ; NaN
// where no layer y-sorts): _writeRenderable keeps it, less where the decoration is drawn, in DecorationComponent.depthFootDy.
const COLLECT_FOOT = new Float64Array(1);
// N-110: the key an attached decoration's parent sorts at, from _storeAttachedParentKey (a store, not a returned
// double, which a call TurboFan does not inline boxes); N-450: [1] its sort line, unrounded, outside its zIndex band.
const PARENT_SORT_KEY = new Float64Array(2);
// E-520: the parent whose key PARENT_SORT_KEY holds while the decoration collect's kernel path hands decorations back
// (-1: none yet), kept here rather than on the worker so its shape is the one it had.
const DECO_LAST_PARENT = new Float64Array(1);
/**
 * PreRenderWorker - Handles all visual pre-calculations before rendering
 *
 * Responsibilities:
 * 1. Entity visibility; consume particle/decoration visible lists from particle_worker
 * 2. Animation frame advancement for entities
 * 3. Building main render queue (sortKey for the CPU painter)
 * 4. Building the shadow casters' rows (the sun's, and the stamps for each casting lamp's tile)
 *
 * Data Flow:
 * - Reads: Transform, SpriteRenderer, ParticleComponent, DecorationComponent, LightEmitter, ShadowCaster
 * - Writes: Render queue SAB (consumed by pixi_worker), Shadow queue SAB
 */
class PreRenderWorker extends AbstractWorker {
    constructor(selfRef) {
        super(selfRef);

        // Pre-render worker doesn't need game scripts or GameObject instances
        this.needsGameScripts = false;

        // Per-frame subtimers (ms) — written to PRE_RENDER_STATS in reportFPS
        this.collectTimeThisFrame = 0;
        this.sortTimeThisFrame = 0;
        this.emitTimeThisFrame = 0;
        this.customLayerTimeThisFrame = 0;
        this.spritePackTimeThisFrame = 0;
        this.shadowQTimeThisFrame = 0;
        this.visibilityTimeThisFrame = 0;
        this.adobeTimeThisFrame = 0;
        // E-29. The two phases that had no timer. See the PRE_RENDER_STATS comments:
        // VISIBLE_LIGHTS_MS is a peer of the others, STAMP_LIGHTS_MS is a sub-timer of
        // SHADOW_Q_MS.
        this.visibleLightsTimeThisFrame = 0;
        this.stampLightsTimeThisFrame = 0;

        // Entity and particle counts
        this.globalEntityCount = 0;
        this.maxParticles = 0;
        this.liquidFun = null;
        this.liquidFunMaxCount = 0;
        // HEAP prev pose latch (replaces thin SAB px/py after zero-copy bind)
        this._prevLfX = null;
        this._prevLfY = null;
        this._prevLfCount = 0;
        this._lfSnapX = null;
        this._lfSnapY = null;
        this._lfSnapCount = 0;
        this._lfSnapValid = false;
        this._lfPoseReadyFrame = -1;
        this.maxDecorations = 0;
        this.maxBullets = 0;

        // ========================================
        // GC OPTIMIZATION: Cached objects
        // ========================================
        this._cameraBounds = {
            zoom: 0,
            cameraOffsetX: 0,
            cameraOffsetY: 0,
            minX: 0,
            maxX: 0,
            minY: 0,
            maxY: 0,
        };
        this._worldBounds = { minX: 0, maxX: 0, minY: 0, maxY: 0 };

        // ========================================
        // RENDER QUEUE SYSTEM (DOUBLE BUFFERED)
        // ========================================
        // Two buffers: pre_render writes to back buffer while pixi reads from front
        // pixi_worker never waits; pre_render skips a frame if >1 ahead (backpressure)
        this.renderQueueEnabled = false;
        this.renderQueueMaxItems = 0;

        // Double buffer storage - each buffer has its own typed array views
        // Index 0 = buffer A, Index 1 = buffer B
        this.renderQueueBuffers = [null, null];
        this.renderQueueCameraBuffers = [null, null];
        this.renderQueuePoseReadyBuffers = [null, null];
        // E-197: each queue buffer's latency stamp, and the one being written.
        this.renderQueueStampBuffers = [null, null];
        this.renderQueueStamp = null;
        // DX-GPUANIM phase 4: each queue slot's animation clock (renderQueueLayout's RENDER_QUEUE_ANIM_CLOCK_OFFSET).
        this.renderQueueAnimClockBuffers = [null, null];
        this.renderQueueAnimClock = null;

        // Sync buffer for coordination: [readyFrame, consumedFrame]
        this.renderQueueSync = null;
        this.renderQueueFrame = 0; // Current frame counter (increments each update)
        this._queueBuf = 0; // Write buffer. Flips next to renderQueueFrame++. Matches frame & 1.

        // Current write buffer reference (set each frame based on frame counter)
        // Tile fields (tileMode / tileOffset / tileMul): see renderQueueLayout.js
        // Columns start as empty arrays of their class, not null: see E-71 below.
        this.renderQueueCount = null;
        this.renderQueueX = EMPTY_F32;
        this.renderQueueY = EMPTY_F32;
        this.renderQueueScaleX = EMPTY_F32;
        this.renderQueueScaleY = EMPTY_F32;
        this.renderQueueRotC = EMPTY_F32;
        this.renderQueueRotS = EMPTY_F32;
        this.renderQueueAlpha = EMPTY_F32;
        this.renderQueueTint = EMPTY_U32;
        this.renderQueueTextureId = EMPTY_U16;
        this.renderQueueAnchorX = EMPTY_F32;
        this.renderQueueAnchorY = EMPTY_F32;
        // E-177: the rows' statics keys (renderQueueLayout's key).
        this.renderQueueKey = EMPTY_U32;
        // DX-GPUANIM phase 4: the keyed queue's animation records (renderQueueLayout's animStart, animWord).
        this.renderQueueAnimStart = EMPTY_U32;
        this.renderQueueAnimWord = EMPTY_U32;
        /** DX-GPUANIM phase 6: and the instances of its rows the GPU expands (renderQueueLayout's pieces). */
        this.renderQueuePieces = EMPTY_U8;
        /** The main queue's staticGen column (renderQueueLayout.js), and the count written there. */
        this.renderQueueStaticGen = EMPTY_U32;
        this._staticGen = 1;
        // Sprites whose animation moved to a new frame on the last persist frame (a new texture).
        this._persistFramesMoved = 0;
        // E-98g: rows the last persist check repaired (a frame another buffer moved). Bumps staticGen.
        this._persistFramesRepaired = 0;
        // E-102b. The tileMode columns a repeating sprite has written (one per queue buffer, and per
        // custom layer's). A column set starts at zero and only that branch writes anything else, so
        // until it has, the other rows need not write zeros there (repeat, tile mode, offsets, muls).
        this._tiledTileColumns = new Set();
        this.renderQueueType = EMPTY_U8;
        /** The instanced-row pack kernel (E-76 W9), bound when the queues live in the render-queue memory. */
        this._gpuPackWasm = null;
        // E-82b: the main sprites go into the GPU queue as a pose stream and a static stream,
        // the statics written only when the GPU queue buffer does not hold this generation's already. Per GPU
        // queue buffer: the generation its statics hold (0: none) and their rows; and this frame's split.
        this._gpuSplit = false;
        this._gpuStaticGen = new Uint32Array(2);
        this._gpuStaticRows = new Int32Array(2);
        this._packSplitUsed = false;
        this._packSplitGen = 0;
        // E-162: with caps.indexedSprites a painter-sorted frame goes as an indexed frame: the poses and the slot pairs
        // in draw order, every queue row's statics in row order, written only when the GPU queue buffer does not hold
        // the queue's generation for the same rows. Per GPU queue buffer: that generation (0: none) and its rows; and
        // this frame's.
        this._gpuIndexed = false;
        this._gpuIndexedGen = new Uint32Array(2);
        this._gpuIndexedRows = new Int32Array(2);
        this._packIndexedUsed = false;
        this._packIndexedGen = 0;
        this._packIndexedRows = 0;
        this._packIndexedSlotsGen = 0;
        // E-514: this frame's lists of the statics rows that changed (_packSpritesIndexed): the updates (-1: none, Pixi
        // takes every row), the texture updates, and the two bases they are relative to (a generation, 0 none, and its
        // rows); the diff's out parameter.
        this._packIxUpdates = -1;
        this._packIxTexUpdates = 0;
        this._packIxGenA = 0;
        this._packIxRowsA = 0;
        this._packIxGenB = 0;
        this._packIxRowsB = 0;
        this._ixDiffOut = { updates: EMPTY_U32, texUpdates: EMPTY_U32, max: 0, count: -1, texCount: 0 };
        // An indexed frame's slot pairs' generation (_sortedSlotsGen): its number, and the painter's orderGen, the
        // slots and the depth scale it was given for.
        this._slotsContentGen = 0;
        this._slotsSeenOrderGen = 0;
        this._slotsSeenCount = -1;
        this._slotsSeenDepth = NaN;
        // A painter-sorted frame's statics generation (_sortedStaticGen): its number, and the queue generation, the
        // painter's orderGen, the rows and the depth scale it was given for.
        this._sortedContentGen = 0;
        this._sortedSeenQueueGen = 0;
        this._sortedSeenOrderGen = 0;
        this._sortedSeenRows = -1;
        this._sortedSeenDepth = NaN;
        /** The main queue's painter state (painterRadixClient's wasmPainterState), when pre-render sorts it. */
        this._gpuPainter = null;
        /** The painter sort kernel (W10) on pre-render's painter regions of the render-queue memory, when laid out. */
        this._gpuPainterWasm = null;
        /** The emit kernel (E-112), bound when the emit's columns live in the render-queue memory. */
        this._emitWasm = null;
        /** E-177: the scene keys its main queue's frames (the resync header laid out): the emit writes the key column. */
        this._keyedFrames = false;
        this._shadowFramesOn = false; // N-188: a caster casts a frame of its own (its scan, every 30 frames)
        // DX-SHADOW3D: a directional sprite's sun shadow shows the frame the sun sees (directionTables, by sheet id).
        this._sunFrameTables = null;
        // DX-SHADOW3D: a uniform table's turn towards the sun in whole steps, by sheet id, and the sun's turn it is for.
        this._sunShift = new Int16Array(256);
        this._sunShiftTurn = new Float64Array(256).fill(NaN);
        // E-372: the columns the keyed caster scan reads for the keyed rows' sun frames (packKeyedCastersScanWasm's `sun`,
        // bound by _keyedSunFrames), and what the scan did: whether it wrote them, and the rows it left to the JS.
        this._keyedSun = {
            types: EMPTY_U8,
            entities: EMPTY_I32,
            active: EMPTY_U8,
            mode: EMPTY_U8,
            dirs: EMPTY_U8,
            anims: EMPTY_U8,
            casts: null,
            orients: null,
            kinds: null,
            sheets: EMPTY_U8,
            frames: null,
            framed: false,
            listed: 0,
        };
        // E-393: the columns the lamps' frames' kernel reads (applyLampFramesWasm's `cols`, bound by _applyLampFrames), and
        // the rows it left to the JS.
        this._lampCols = {
            active: EMPTY_U8,
            mode: EMPTY_U8,
            dirs: EMPTY_U8,
            anims: EMPTY_U8,
            sheets: EMPTY_U8,
            orients: null,
            kinds: null,
            frames: null,
            listed: 0,
        };
        // DX-CASTER (F9): whether casters ask for their own way (rescanned every 30 frames), and each one's code.
        this._casterKindsOn = false;
        this._casterScanTick = 0;
        this._casterCode = new Int32Array(0);
        // DX-FACES: decoration rows carry their face in the tile offsets, this frame (the faces-in-use word, once a
        // decoration got a normal), in a lit scene (_facesWatch).
        this._faces = false;
        this._facesWatch = false;
        // N-450: the decoration rows that are no face carry their depth foot code (pixelDepth.js depthFootCode) in the
        // tile offsets, where the camera may draw pixel depth (renderer.pixelDepth true, or not false and oblique: a
        // superset of where Pixi does), so every other row clears what they left there (tilesDirty).
        this._depthFeet = false;
        // DX-GBUF (plan §6.4): the sprite rows' G-buffer words go with the GPU queue (gbufWord.js): a lit scene whose Pixi
        // worker runs the G-buffer pass (faces, a sheet with maps, a shadow map).
        this._gbufOn = false;
        this._collectedRows = 0; // the rows the last sprite queue's collect held
        // E-444: the columns the split or indexed pack writes the sprites' G-buffer words from (gpuPackClient.js
        // packSplitRowsWasm's `gbuf`; empty columns: none), whether this frame hands them (_bindPackGbuf), and whether
        // the pack wrote them (_writeGbufWords then takes them as they are).
        this._packGbuf = {
            out: EMPTY_F32, flags: EMPTY_U8, self: EMPTY_U8, z: EMPTY_I16, types: EMPTY_U8, entities: EMPTY_I32,
            owner: EMPTY_U32, ownerY: EMPTY_F32, written: false,
        };
        this._packGbufAsk = false;
        this._packGbufWritten = false;
        /** E-177: the keyed frames' resync header (wasmMemoryMap.js PIXI_KEYED_HEADER), empty without them. */
        this._keyedHeader = EMPTY_U32;
        /**
         * E-191 step 2: the keys Pixi's statics texture holds by entity (the scene's entities; renderQueueLayout's
         * pixiKeyBase), and whether this frame's sun rows, and so its stamp rows, are keyed caster rows.
         */
        this._keyedKeyBase = 0;
        // E-312: the last main-queue emit marked every keyed row (Pixi had drawn none keyed).
        this._keyedAllMarked = false;
        // E-312 step 2: whether Pixi sends texture-only rows as texture updates (renderQueueLayout's region), whether each
        // queue buffer holds every row's statics (1) or a frame left an unmarked row's unwritten (0), and whether the
        // last main-queue emit did.
        this._keyedTexUpdates = false;
        this._keyedComplete = new Uint8Array(2);
        // E-557, the keyed persist frames: the queue frame of the last hit and how many came in a row up to it (3 at most);
        // whether their sprites' last emitted frames stay behind (persist_seen); whether a buffer's keys may hold marks; the
        // last queue frame a change was marked in.
        this._keyedHitFrame = 0;
        this._keyedHits = 0;
        this._keyedSeenBehind = false;
        this._keyedMarks = new Uint8Array(2).fill(1);
        this._keyedChangeFrame = 0;
        this._emitSkippedStatics = false;
        /**
         * DX-GPUANIM phase 6: the registry's piece clips (pieceClipTable.js pieceClipBases, as Pixi's clip table counts them,
         * at most a record's), set with the emit's asset tables; piece roots go as one row while Pixi's PIECES says the same.
         */
        this._emitPieceClips = 0;
        /** DX-GPUANIM phase 6 step 7: the piece instances the entities queue's last emit left to the GPU (0: none). */
        this._emitPieceInstances = 0;
        /**
         * DX-GPUANIM phase 6: the rows of the roots the entities queue's last emit expanded that cast (preRenderEmit.c
         * piece_casters; 0: none), and the sun rows this frame's full pack added for their characters' other pieces
         * (_packGpuSun: the stamp takes the rows before them, one a character).
         */
        this._emitPieceCasters = 0;
        this._gpuSunPieceRows = 0;
        /**
         * DX-GPUANIM phase 6 step 7: frames left in which piece roots expand on the CPU after a frame whose roots went to
         * the GPU and whose sun rows went full (which cannot cast a root), and how many the next such frame waits.
         */
        this._pieceCastWait = 0;
        this._pieceCastBackoff = PIECE_CAST_BACKOFF_MIN;
        /** DX-ONEPATH step 2: the frames in a row the piece roots were held back (_holdPieceRoots), and whether it was said. */
        this._piecesHeldFrames = 0;
        this._piecesHeldWarned = false;
        this._gpuSunKeyed = false;
        /** E-331: whether this frame's keyed caster scan also wrote the casters' x, y and bounds for the stamp. */
        this._gpuSunScanXY = false;
        /**
         * DX-ONEPATH step 1(c): pre-render runs the keyed pack (preRender.packGpuSprites 'preRender' with keyed frames,
         * the GPU queue's caps.keyedPack), with these terms (gpuPackClient.packKeyedAllWasm's `keyed`, made in initialize);
         * whether this frame's sprites went keyed, by queue row, their updates and texture updates, and where their G-buffer
         * words went (the instances', or the slots' statics); whether the frame's sprites go in the painter's order (the
         * words' zIndex bands), and whether a piece root left out was warned.
         */
        this._keyedPackOn = false;
        this._keyedPackSpec = null;
        this._packKeyedUsed = false;
        this._packKeyedRows = false;
        this._packKeyedUpdates = 0;
        this._packKeyedTexUpdates = 0;
        this._packKeyedGbuf = false;
        this._packKeyedGbufStatics = false;
        this._packOrdered = false;
        this._keyedPiecesDroppedWarned = false;
        /** The sprite collect kernel (W4b), bound when a scene without physics keeps Transform in that memory. */
        this._collectWasm = null;
        /**
         * DX-ONEPATH: this frame's sprite collect wrote every row's pose into the queue buffer itself (E-98d), through the
         * kernel alone, each the word that buffer held (preRenderCollect.c put_pose): with the persist walk's own words the
         * same, the buffer holds what it held two queue frames ago (the keyed header's SAME, emitSpriteQueue).
         */
        this._collectSame = false;
        /** N-138: per queue buffer, the poses of the sprites whose entity has a mesh (empty when no class has both). */
        this._meshPoseLists = [];
        /** The shadow stamp kernel (E-114), on its regions of the render-queue memory (with shadows and sun casters). */
        this._stampWasm = null;
        /** E-331: where the keyed caster scan writes the casters' x, y and bounds for the stamp (stampScanTarget), or null. */
        this._stampScan = null;
        /** Whether the kernel's last frame wrote a repeating sprite (emitSpriteQueue's tiledRows). */
        this._emitTiledRows = false;
        this.renderQueueSortKey = EMPTY_F32;
        this.renderQueueSortKeyU32 = EMPTY_U32;
        this.renderQueueRepeatX = EMPTY_U16;
        this.renderQueueRepeatY = EMPTY_U16;
        this.renderQueueCamera = null;
        this.renderQueuePoseReady = null;
        this._frameCameraZoom = 1;
        this._frameCameraX = 0;
        this._frameCameraY = 0;
        this._frameCameraRot = 0;
        /** GPU queue buffer that holds the last shadow pack (see _republishGpuShadows). */
        this._gpuShadowsFrom = null;
        /** Camera.resolveDrawnCamera scratch. */
        this._drawnCam = { zoom: 1, x: 0, y: 0, rotation: 0 };

        // Entity texture lookup buffer
        this.entityLastTextureId = null;

        // Component arrays for spriteSortFootY, bound once on first use
        this._spriteSortArrays = null;
        // E-98. Whether the entities layer is Y-sorted this frame. Without Y-sort a sprite's key is
        // its zIndex (orderSortKey), so its sort line is not computed.
        this._entitySortY = false;

        // Animation frame tracking. DX-GPUANIM: the clock time this frame's sprite frames are taken at (Time.simNowMs as
        // src/util/animationClock.js clockTime counts it), read once a frame.
        this.entityFrameIndex = null;
        this._clockNow = 0;
        this._clockSim = new Float64Array(1);
        // DX-STATICSGEN (debug checks on): sprite statics written without their marks, named by the entity's class.
        this._staticsCheck = false;
        this._registeredClassList = [];
        this._entityClassNameOf = (e) => this._entityClassName(e);

        // Scratch for published physics pose / Transform (no per-call alloc)
        // Display pose scratch: [x, y, rotC, rotS]. A typed array, as Chrome boxed the
        // doubles stored into an object's x and y here: two heap numbers per drawn
        // entity per frame, 17.6 MB/s in Predator (E-66).
        this._displayPoseOut = Float64Array.of(0, 0, 1, 0);
        this.backpressure = true;

        // Physics pose publish latch (mirror renderQueueSync)
        this._rbActive = null;
        // DX-PARENT: the children physics publishes (Transform.childList), composed each frame from their parent's
        // drawn pose (_composeChildren): 1 where _displayPose gives that pose (sized at init), and, made with the first
        // child, [x, y, rotC, rotS] per entity, [localRotation, its cos, its sin] per entity, and this frame's children.
        this._childMark = new Uint8Array(0);
        this._childPose = new Float64Array(0);
        this._childTurn = new Float64Array(0);
        this._childMarked = new Int32Array(0);
        this._childMarkedCount = 0;
        // The parent's drawn pose while a child is composed.
        this._childParentPose = Float64Array.of(0, 0, 1, 0);

        // Pose smoothing (preRender.interpolation) - self-measured physics-step
        // timing, no cross-worker config needed. Computed once per tick in
        // _latchPose(), consumed per-entity in _displayPose()/LiquidFun collect.
        this.interpolatePhysicsPose = false;
        // The viewport test is skipped while the cull box holds the whole world (calculateCameraBounds, each frame).
        this.skipCull = false;
        // preRender.skipCull: -1 by the world and the box (null), 1 always skip (true), 0 always cull (false).
        this._skipCullMode = -1;
        this._poseLastSeenReadyFrame = 0;
        // E-198: whether pre-render waits for this vsync's pose (preRender.waitForPose), the frame it may wait again from
        // after a timeout, its own step without the wait and the wall time between its frames (averages), and the pose
        // frame it latched last.
        this._poseWait = false;
        this._poseWaitOffUntil = 0;
        this._poseWaitStepMs = NaN;
        this._poseWaitPeriodMs = NaN;
        this._poseWaitLastStart = NaN;
        this._poseWaitLatched = 0;
        this._poseLastChangeWallClock = 0;
        this._poseMeasuredIntervalMs = 0;
        this._poseAlpha = 1; // interpolate: 0..1 progress toward the latched frame

        // Texture metadata
        this.animationFrameStart = null;
        this.animationFrameCount = null;
        this.proxyToGlobalAnim = null;
        this.animationNameToIndex = null;

        // Renderable collector (struct-of-arrays for better cache locality)
        this._renderableY = null;
        this._renderableType = null;
        this._renderableIndex = null;
        // Pose stash (types 0/2/6): filled at collect, consumed at emit — avoid double _displayPose
        this._renderablePx = null;
        this._renderablePy = null;
        this._renderableRotC = null;
        this._renderableRotS = null;
        // E-98d. Where this frame's collect writes poses: the stash above, or the main queue's own
        // x, y, rotC, rotS columns when no row can expand (no Adobe root), queue row i being
        // collector row i. Then the persist frame has no pose copy left to do.
        this._collectPx = EMPTY_F32;
        this._collectPy = EMPTY_F32;
        this._collectRotC = EMPTY_F32;
        this._collectRotS = EMPTY_F32;
        this._renderableCount = 0;

        // Pre-allocated query arrays
        this._queryLightEmitter = null;
        this._querySpriteRenderer = null;
        // E-127. The static scenery's grid; empty without static types.
        this._staticGrid = new StaticSceneryGrid();
        this._queryAdobeAnim = null;
        this._queryLpcAnim = null;

        // Per-frame cached query results (avoids duplicate queryActiveEntities calls)
        this._frameAdobeEntities = null;
        this._frameLpcEntities = null;
        // _emitRefused said its reason.
        this._emitRefusedWarned = false;
        // _collectRefused said its reason.
        this._collectRefusedWarned = false;
        // _packRows said a call was refused.
        this._packRefusedWarned = false;
        // Per-frame cached camera bounds (avoids redundant calculateCameraBounds calls)
        this._frameCameraBoundsValid = false;

        // Visible lights SAB: written here, read by pixi (avoids duplicate query)
        this.visibleLightsData = null;

        this.shadowsEnabled = false;
        this.maxShadowCastingLights = 20;
        this.maxShadowsPerLight = 15;
        this.maxShadowsPerEntity = 0;
        this.shadowUpdateInterval = 1;
        this._shadowUpdateTick = 0;

        // GC OPTIMIZATION: Pre-allocated buffer for Y-sorted light indices
        this._sortedLightEntities = [];
        this._lightPersistScratch = [];
        this._lightFlashScratch = [];
        this._lightYComparator = lightYOrder;
        this._lightNearComparator = lightNearOrder;
        /** N-151: each light's squared distance to the view's centre, by entity, on the overflow path only. */
        this._lightNearDist = new Float32Array(0);
        this._sortPrefixTmp = null;

        // Stats tracking
        this.shadowsUpdatedThisFrame = 0;
        this.visibleEntitiesCount = 0;
        this.visibleParticlesCount = 0;
        this.visibleDecorationsCount = 0;
        this.skippedFramesThisFrame = 0;

        // ========================================
        // SUN / DIRECTIONAL LIGHT
        // ========================================
        // Sun provides parallel shadows (all shadows same direction)
        // and modulates point light shadow visibility (uses static Sun class)
        this.sunEnabled = false;

        // Sun shadow values are computed centrally in the Sun class. This worker reads the shadows' direction
        // (Sun.shadowDirX, Sun.shadowDirY: a caster row's turn towards the sun); their length is the sun map's, from
        // Sun.elevation and Sun.shadowMaxLengthRatio (Sun.shadowLengthRatio reports it).

        // One-shot cap warnings. These are only checked on truncation paths.
        this._warnedVisibleLightsCap = false;
        this._warnedShadowCastingLightsCap = false;
        this._warnedShadowRenderQueueCap = false;
        this._warnedShadowSpriteCap = false;
        this._warnedVisibilityPolygonLightCap = false;
        this._warnedVisibilityPolygonOccluderCap = false;
        this._warnedVisibilityGatherColumns = false;
        this._renderQueueOverflowWarned = false;
        this._adobeRenderQueueOverflowWarned = false;
        this._missingTextureWarns = null;

        // Everything the frame paths write later, declared here (N-32). A field
        // first written after the loop starts changes this object's hidden
        // class, and V8 drops every optimized method that checked the old one.
        // After the first full-queue warning, one method deoptimized every frame
        // for ~8 s before V8 compiled it again.
        // initialize() and the paths below overwrite these as before.
        // A column starts as an empty array of its own class, not null (E-71).
        // From null, V8 types the field Any, and optimized code checks the
        // array's class before it indexes it: 15 % of the emit kernel.
        this.renderQueueShadowH = EMPTY_F32;
        this.renderQueueShadowOffX = EMPTY_F32;
        this.renderQueueShadowOffY = EMPTY_F32;
        this.renderQueueTileMode = EMPTY_U8;
        this.renderQueueTileOffsetU = EMPTY_U32;
        this.renderQueueTileOffsetV = EMPTY_U32;
        this.renderQueueTileMulX = EMPTY_F32;
        this.renderQueueTileMulY = EMPTY_F32;
        // OL-4: the walls' rows for the light pass (lampWallRow.js): the pair of buffers, the one being written, a row's
        // floats, and a light's scratch (what each vertex's ray hit, each vertex's code, each packed occluder's code).
        this._wallRowBuffers = [null, null];
        this._wallRowsWrite = null;
        this._wallRowFloats = 0;
        this._wallRowVerts = 0;
        this._wallCodes = EMPTY_F32;
        this._wallOccCode = EMPTY_I32;
        this._vpOutOcc = EMPTY_I32;
        // OL-9 (the wall cache, always on; tests switch _wallCacheOn off): a lamp's row kept while what goes into its sweep is the same. The visibility
        // memory as words and the polar bins' owners (the signature reads them), each lamp's place and reach the frame
        // before (a lamp that moved needs no signature), and how many rows this frame kept.
        this._wallCacheOn = false;
        // OL-11: the row the sweep's kernel writes, as views of rising length on the visibility memory: the shortest
        // that holds a row is copied into the frame's buffer.
        this._wallRowCopies = [];
        this._wallRowKernelOn = false;
        // OL-12: where the occluders' codes are in the gather's memory (0: the gather's kernel is not asked for them).
        this._wallOccCodeByte = 0;
        this._vpWords = EMPTY_U32;
        this._vpPolarOwner = EMPTY_I32;
        this._wallLampX = EMPTY_F64;
        this._wallLampY = EMPTY_F64;
        this._wallLampR = EMPTY_F64;
        this._wallRowsKept = 0;
        // OL-10: where a rows' header holds the frame's signature, and the count that signs a frame with a row of no
        // signature (never two alike).
        this._wallSignatureAt = 0;
        this._wallFrameNonce = 0;
        // W2a: the per-light sweep in visibilitySweep.wasm (bindVisibilitySweep's binding), on the visibility
        // memory pre-render makes for it; null before an init with walls (lighting.walls).
        this._visSweep = null;
        this._visMemory = null;
        // buildVisibilityPolygons said the sweep is missing.
        this._visRefusedWarned = false;
        // W1: the swept light loop's compound raster, solidSegments.wasm (collectSolidWasm); without a fixture pool
        // no compound solid comes, and collectSolidRefused says so if one does.
        this._visCollectSolid = collectSolidRefused;
        // W2b: the light's neighbour gather in visibilityGather.wasm (bindVisibilityGather's binding), with the
        // visibility memory placed in the engine block; null when the scene lays out no gather (CR-38: then no wall
        // stops a lamp; there is no JS gather).
        this._visGather = null;
        this._decorationZoomAlpha = 1;
        this._emitWriteCount = 0;
        // E-138. A frame whose emit expands its rows (Adobe Animate roots into pieces) sorts the collector before the
        // emit (_presortCollector), so the queue comes out in painter order and the pack takes it in order. Whether
        // this frame's queue was, the collector's count and the rows the emit wrote last frame (resetFrameCounters
        // clears _emitWriteCount before the collect), and the sort's keys, order and column scratch (sized on the
        // first such frame).
        this._queuePresorted = false;
        this._lastCollectCount = 0;
        this._lastEmitCount = 0;
        /** The presorted collector's glow rows (type 3): with none, the pack takes every row with no slot list. */
        this._presortGlowRows = 0;
        /** E-216: the glow rows (type 3) this frame's collect put in the queue. */
        this._frameGlowRows = 0;
        /**
         * True only while the main queue's emit runs on a presorted frame: the kernel then leaves the sort keys and
         * the shadow terms, which nothing reads that frame (custom layers emit after it and keep theirs).
         */
        this._emitPresorted = false;
        this._presortKeys = EMPTY_F32;
        this._presortKeysU32 = EMPTY_U32;
        this._presortOrder = EMPTY_U32;
        this._presortF32 = EMPTY_F32;
        this._presortU8 = EMPTY_U8;
        this._presortI32 = EMPTY_I32;
        this._emptyAdobeEntities = null;
        this._columnSnapshot = null;
        this._lightGlowAsSprite = false;
        this._glowEmit = false;
        this._glowLayerAlpha = 1;
        this._emitSource = null;
        this._gpuSoa = null;
        this._gpuBoundViews = null;
        this._gpuCounts = null;
        this._gpuShadowsResult = null;
        this._gpuSpritesResult = null;
        // GPU particle groups in the y-sort painter (gpuParticleProxies.js): the split memory's halves, A and B,
        // when a GPU layer sorts with the entities and this worker packs them; null otherwise.
        this._proxyHalves = null;
        this._proxyCollector = null;
        // The proxies' camera, culled view and sim clock (gpuParticleProxies.js proxyView): typed arrays, so no
        // double crosses a call.
        this._proxyCamera = new Float64Array(6);
        this._proxyView = new Float64Array(4);
        this._proxyClock = new Float64Array(1);
        this._proxyDroppedWarned = false;
        this._stampLightCmp = stampLightOrder;
        // Stamp lights and their scratch: first written when a light first shows.
        this._stampLights = null;
        this._stampLightCount = 0;
        this._stampRangeSpec = null;
        this._gpuLightVec = null;
        this._gpuStampTmp = null;
        this._gpuStampDist = null;
        this._gpuStampOrder = null;
        this._gpuCasterUsed = null;
        this._gpuKeepIdx = null;
        this._stampGridCounts = null;
        this._stampGridStarts = null;
        this._stampGridItems = null;
        // GPU pack writers, bound on the first packed frame.
        this._gpuPackSpec = null;
        this._addPackSortMs = null;
        this._writePackedSprites = null;
        this._writePackedGlow = null;
        this._packParticles = 0;
        this._packDst = null;
        this._packQ = null;
        // N-112: the visible decorations' published list (header and three copies, bound at init); empty when the
        // worker was handed one list (a kernel or a test), which the collect then reads as it is.
        this.visibleDecorationsCtl = new Int32Array(0);
        this.visibleDecorationsCopies = [];
        // N-112: the visible bullets' published list, the same way.
        this.visibleBulletsCtl = new Int32Array(0);
        this.visibleBulletsCopies = [];
        // N-113: the visible particles' published list, the same way.
        this.visibleParticlesCtl = new Int32Array(0);
        this.visibleParticlesCopies = [];
    }

    _warnOnce(flagName, message) {
        if (this[flagName]) return;
        this[flagName] = true;
        console.warn(message);
    }

    /** Deduped warn for missing anim / texture resolution (avoids per-frame spam). */
    _warnMissingTexture(key, message) {
        if (!this._missingTextureWarns) this._missingTextureWarns = new Set();
        if (this._missingTextureWarns.has(key)) return;
        this._missingTextureWarns.add(key);
        console.warn(message);
    }

    /**
     * Resolve animationFrameStart[animIdx], or INVALID + warn.
     * @param {number} animIdx
     * @param {string} label
     * @returns {number}
     */
    _resolveAnimFrameStart(animIdx, kind) {
        if (animIdx === undefined || animIdx === null || animIdx < 0) {
            const label = formatAnimLabel(kind, animIdx);
            this._warnMissingTexture(
                `anim:${label}`,
                `[PRE_RENDER] missing animation "${label}" (animIdx=${animIdx})`
            );
            return INVALID_TEXTURE_ID;
        }
        const start = this.animationFrameStart?.[animIdx];
        if (start === undefined || start === null) {
            const label = formatAnimLabel(kind, animIdx);
            this._warnMissingTexture(
                `frameStart:${label}`,
                `[PRE_RENDER] animationFrameStart missing for "${label}" (animIdx=${animIdx})`
            );
            return INVALID_TEXTURE_ID;
        }
        return start | 0;
    }

    /**
     * Look up builtin anim by name → first frame texture id, or INVALID + warn.
     * @param {string} name
     * @returns {number}
     */
    _resolveBuiltinTextureId(name) {
        const map = this.animationNameToIndex;
        if (!map || map[name] === undefined) {
            this._warnMissingTexture(
                `name:${name}`,
                `[PRE_RENDER] animationNameToIndex missing "${name}"`
            );
            return INVALID_TEXTURE_ID;
        }
        return this._resolveAnimFrameStart(map[name], name);
    }

    /**
     * Resolve sprite texture for an entity (emit-equivalent). Used when
     * entityLastTextureId is still INVALID (sharded shadows run before emit).
     * Writes the cache on success. Warns only if resolution fails.
     * @param {number} idx
     * @returns {number}
     */
    _resolveEntitySpriteTextureId(idx) {
        const i = idx | 0;
        if (!SpriteRenderer.active || !SpriteRenderer.active[i]) {
            this._warnMissingTexture(
                `entitySprite:${i}:inactive`,
                `[PRE_RENDER] entity=${i} has no active SpriteRenderer; cannot resolve texture`
            );
            return INVALID_TEXTURE_ID;
        }
        const sheetId = SpriteRenderer.spritesheetId[i];
        const animState = SpriteRenderer.animationState[i];
        // sheetId 0 = unset sentinel (spawn reset / collect→emit pool recycle). Not a bug.
        if (!sheetId) {
            if (this.entityLastTextureId) this.entityLastTextureId[i] = INVALID_TEXTURE_ID;
            return INVALID_TEXTURE_ID;
        }
        const proxyMap = this.proxyToGlobalAnim?.[sheetId];
        const globalAnimIdx = proxyMap?.[animState];
        if (globalAnimIdx === undefined) {
            this._warnMissingTexture(
                `entitySprite:${sheetId}:${animState}`,
                `[PRE_RENDER] no global anim for sheetId=${sheetId} animState=${animState} entity=${i}`
            );
            if (this.entityLastTextureId) this.entityLastTextureId[i] = INVALID_TEXTURE_ID;
            return INVALID_TEXTURE_ID;
        }
        const animStart = this.animationFrameStart?.[globalAnimIdx];
        if (animStart === undefined || animStart === null) {
            this._warnMissingTexture(
                `animStart:${globalAnimIdx}`,
                `[PRE_RENDER] animationFrameStart missing for globalAnimIdx=${globalAnimIdx} entity=${i}`
            );
            return INVALID_TEXTURE_ID;
        }
        const frameIndex = this.entityFrameIndex;
        let frame = frameIndex ? (frameIndex[i] | 0) : 0;
        const animFrameCount = this.animationFrameCount?.[globalAnimIdx] ?? 1;
        if (frame < 0 || frame >= animFrameCount) frame = 0;
        const textureId = (animStart | 0) + frame;
        if (this.entityLastTextureId) this.entityLastTextureId[i] = textureId;
        return textureId;
    }

    /**
     * Cached texture or resolve-on-cold. No warn for cold cache alone.
     * @param {number} idx
     * @returns {number}
     */
    _entityTextureIdOrResolve(idx) {
        const last = this.entityLastTextureId;
        let textureId = last ? last[idx | 0] : INVALID_TEXTURE_ID;
        if (textureId === INVALID_TEXTURE_ID) {
            textureId = this._resolveEntitySpriteTextureId(idx);
        }
        return textureId;
    }

    /**
     * Initialize the pre-render worker
     */
    async initialize(data) {
        const preRenderConfig = this.config.preRender || {};
        this._poseWait = preRenderConfig.waitForPose !== false;

        if (data.buffers.preRenderStats) {
            this.stats = createMultiWorkerStatsWriter(
                data.buffers.preRenderStats,
                PRE_RENDER_STATS,
                0
            );
        }

        // preRender.fixedFps and noLimitFPS: AbstractWorker reads them (its 'prerender' key alias).
        this.backpressure = this.config.debug?.preRenderBackpressure !== false;

        // Physics-pose blend while packing. preRender.interpolation is a boolean.
        const interpRaw = preRenderConfig.interpolation !== undefined
            ? preRenderConfig.interpolation
            : PRE_RENDER_DEFAULTS.interpolation;
        this.interpolatePhysicsPose = interpRaw === true;
        // preRender.skipCull: null (the default) tests by the world and the box, true never culls, false always does.
        this._skipCullMode = preRenderConfig.skipCull == null ? -1 : preRenderConfig.skipCull ? 1 : 0;
        this.skipCull = this._skipCullMode === 1;

        // Store counts
        this.globalEntityCount = data.globalEntityCount || 0;
        this._childMark = new Uint8Array(this.globalEntityCount);
        this._childMarkedCount = 0;
        this.maxParticles = data.maxParticles || 0;
        this.liquidFunMaxCount = data.liquidFunMaxCount || 0;
        if (data.buffers?.liquidFunRender && this.liquidFunMaxCount > 0) {
            this.liquidFun = bindLiquidFunRender(data.buffers.liquidFunRender, this.liquidFunMaxCount, data.buffers.liquidFunRenderByte | 0);
        }
        const meshPoses = data.buffers?.meshPoseLists;
        if (meshPoses && meshPoses.length === 2) {
            const cap = data.buffers.meshPoseCapacity | 0;
            this._meshPoseLists = [bindMeshPoseList(meshPoses[0], cap), bindMeshPoseList(meshPoses[1], cap)];
        }
        this.maxDecorations = data.maxDecorations || 0;
        this.maxBullets = data.maxBullets || 0;

        // Zenithal projection curve (scene-level). Mode is per-particle (viewMode).
        const particleConfig = this.config.particle || {};
        this.zenithalMaxHeight = resolveZenithalMaxHeight(particleConfig);
        this.zenithalScaleFactor = particleConfig.zenithalScaleFactor ?? 0.5;
        this.zenithalAlphaFade = particleConfig.zenithalAlphaFade ?? 0;

        // Store viewport dimensions
        this.canvasWidth = this.config.canvasWidth;
        this.canvasHeight = this.config.canvasHeight;
        const preCfg = this.config.preRender || {};
        this.cullingRatio = preCfg.cullingRatio ?? PRE_RENDER_DEFAULTS.cullingRatio;

        // Decoration zoom-based fade/hide thresholds
        const rendererConfig = this.config.renderer || {};
        this.decorationFadeStartZoom = preCfg.startFadingDecorationsAtZoom ?? PRE_RENDER_DEFAULTS.startFadingDecorationsAtZoom;
        this.decorationHideZoom = preCfg.hideDecorationsAtZoom ?? PRE_RENDER_DEFAULTS.hideDecorationsAtZoom;
        this._decorationZoomAlpha = 1;
        this._lightGlowAsSprite = (this.config.lighting?.lightGlow ?? LIGHTING_DEFAULTS.lightGlow) === 'sorted';
        this._ySortMode = rendererConfig.ySort;
        this._ySort = ySortEnabled(this._ySortMode);
        const spritePipe = resolveSpritePipeline({
            ySort: this._ySortMode,
            packGpuSprites: preRenderConfig.packGpuSprites,
            sortSprites: preRenderConfig.sortSprites,
        });
        this._packGpuSpritesOn = spritePipe.packGpuSprites;
        this._sortSprites = spritePipe.sortSprites;
        this._gpuPackCtx = {};
        this._zBand = zSortBand(this.config.worldHeight || 0);
        this._glowLayerAlpha = 1;
        if (GpuParticles.proxySab && this._packGpuSpritesOn === PACK_GPU_SPRITES_PRERENDER) {
            this._proxyHalves = bindProxyHalves(GpuParticles.proxySab);
            this._proxyCollector = new ProxyCollector();
        }

        // ========================================
        // RENDER QUEUE - Initialize (DOUBLE BUFFERED)
        // ========================================
        if (data.renderQueue && data.renderQueue.dataA && data.renderQueue.dataB) {
            this.renderQueueEnabled = true;
            this.renderQueueMaxItems = data.renderQueue.maxItems;

            // Initialize sync buffer for coordination with pixi_worker
            this.renderQueueSync = new Int32Array(data.renderQueue.sync);
            this.renderQueueFrame = 0;
            this._queueBuf = 0;

            const maxItems = this.renderQueueMaxItems;

            // Create typed array views for BOTH buffers
            const bufferSABs = [data.renderQueue.dataA, data.renderQueue.dataB];
            const bufferBytes = [data.renderQueue.dataAByte | 0, data.renderQueue.dataBByte | 0];
            const cameraSABs = [data.renderQueue.cameraA || null, data.renderQueue.cameraB || null];

            for (let bufIdx = 0; bufIdx < 2; bufIdx++) {
                this.renderQueueBuffers[bufIdx] = createRenderQueueViews(bufferSABs[bufIdx], maxItems, bufferBytes[bufIdx]);
                const camViews = createRenderQueueCameraViews(cameraSABs[bufIdx]);
                this.renderQueueCameraBuffers[bufIdx] = camViews ? camViews.camera : null;
                this.renderQueuePoseReadyBuffers[bufIdx] = camViews ? camViews.poseReady : null;
                this.renderQueueStampBuffers[bufIdx] = camViews ? camViews.stamp : null;
                this.renderQueueAnimClockBuffers[bufIdx] = camViews ? camViews.animClock : null;
            }

            // Set initial write buffer (will be updated each frame)
            this._setWriteBuffer(0);

            // E-112: in the emit memory the emit's state is regions of it, where its kernel reads them.
            const emitLayout = data.renderQueueLayout?.emit && data.renderQueueMemory
                && data.renderQueueLayout.emit.entities === this.globalEntityCount
                ? data.renderQueueLayout.emit
                : null;
            // E-112, close-out group B: the emit is preRenderEmit.wasm, on the render-queue memory where every column
            // it reads is (the scene makes the memory, or fails to start when it cannot).
            if (!emitLayout) {
                throw new Error('[PRE_RENDER] the render queue has no emit regions in the render-queue memory '
                    + '(renderQueueLayout.emit for this entity count): the emit kernel has nothing to run on');
            }
            const emitBuffer = data.renderQueueMemory.buffer;

            // Entity texture lookup buffer
            if (data.renderQueue.entityTextureData) {
                this.entityLastTextureId = new Uint16Array(
                    data.renderQueue.entityTextureData,
                    data.renderQueue.entityTextureByte | 0,
                    this.globalEntityCount
                );
                this.entityLastTextureId.fill(INVALID_TEXTURE_ID);
            }

            // Animation state buffers
            if (this.globalEntityCount > 0) {
                this.entityFrameIndex = new Uint16Array(emitBuffer, emitLayout.frameByte, this.globalEntityCount);
            }
            this._staticGrid.bindTypes(data.registeredClasses, this.globalEntityCount);
            this._registeredClassList = data.registeredClasses || [];
            this._staticsCheck = devChecksOn();

            // Pre-allocate renderable collector buffers
            this._renderableY = new Float32Array(emitBuffer, emitLayout.collectorYByte, maxItems);
            this._renderableType = new Uint8Array(emitBuffer, emitLayout.collectorTypeByte, maxItems);
            this._renderableIndex = new Int32Array(emitBuffer, emitLayout.collectorIndexByte, maxItems);
            // The LiquidFun rows' previous positions, where the emit kernel reads them (_latchLiquidFunPrevPose
            // keeps arrays of this length).
            if (emitLayout.lfPrevByte >= 0) {
                const lfN = emitLayout.lfMaxCount;
                this._prevLfX = new Float32Array(emitBuffer, emitLayout.lfPrevByte, lfN);
                this._prevLfY = new Float32Array(emitBuffer, emitLayout.lfPrevByte + 4 * lfN, lfN);
            }
            // SST-2: every kernel on the render-queue memory bound side by side (none needs another's), each one's
            // result taken below where it was awaited alone: the emit, the sprite collect (W4b), and with a GPU queue
            // the painter sort (W10), the pack (E-76 W9) and the shadow stamp (E-114).
            const collectLayout = data.renderQueueLayout?.collect || null;
            const gpuQueueOn = !!(data.gpuQueue && data.gpuQueue.dataA && data.gpuQueue.dataB && data.gpuQueue.caps);
            const painterLayout = gpuQueueOn ? data.renderQueueLayout?.preRenderPainter || null : null;
            const painterOn = gpuQueueOn && this._ySort && !!data.renderQueueMemory && painterLayout !== null;
            if (painterOn && painterLayout.rows < maxItems) {
                throw new Error(`[PRE_RENDER] the painter state holds ${painterLayout.rows} rows for a queue of ${maxItems}`);
            }
            const packOn = gpuQueueOn && !!data.renderQueueMemory && !!data.renderQueueLayout;
            const stampOn = packOn && !!data.renderQueueLayout.stamp;
            // The binders and loadWasmKernel name the kernel in every error they throw (N-303 CR-21).
            const [emitBound, collectBound, painterBound, packBound, stampBound] = await Promise.all([
                bindPreRenderEmit(data.renderQueueMemory, emitLayout),
                collectLayout ? bindPreRenderCollect(data.renderQueueMemory, collectLayout) : null,
                painterOn ? bindPainterRadix(data.renderQueueMemory, painterLayout) : null,
                packOn ? bindGpuPack(data.renderQueueMemory, data.renderQueueLayout) : null,
                stampOn ? bindShadowStamp(data.renderQueueMemory, data.renderQueueLayout.stamp) : null,
            ]);
            this._emitWasm = emitBound;
            this._keyedFrames = emitLayout.keyHeaderByte >= 0;
            if (this._keyedFrames) {
                this._keyedHeader = new Uint32Array(data.renderQueueMemory.buffer, emitLayout.keyHeaderByte, PIXI_KEYED_HEADER_WORDS);
                this._keyedKeyBase = data.renderQueueLayout.pixiKeyBase | 0;
                this._keyedTexUpdates = (data.renderQueueLayout.pixiKeyTexUpdatesByte ?? -1) > 0;
            }
            // W27: the Adobe roots too, from a copy of the registry's assets (deserialized before initialize).
            if (bindEmitAdobe(this._emitWasm, emitLayout)) this._copyEmitAdobeAssets();
            // W4b: the sprite collect runs only in preRenderCollect.wasm, on Transform, its pose and Collider in the
            // memory (the scene lays them out whenever the emit reads sprites or glows).
            this._collectWasm = collectBound;
            // W27: the pose stash in the memory too when the emit kernel expands Adobe roots (the collect writes
            // the poses there on a frame with one, _bindCollectPoses).
            const stashIn = emitLayout !== null && emitLayout.persistRows === maxItems && emitLayout.stashXByte >= 0;
            const stash = (byte) => (stashIn ? new Float32Array(emitBuffer, byte, maxItems) : new Float32Array(maxItems));
            // E-138: the presort's keys and order in the memory, where the painter kernel sorts them.
            if (emitLayout !== null && emitLayout.persistRows === maxItems && emitLayout.presortKeysByte >= 0) {
                this._presortKeys = new Float32Array(emitBuffer, emitLayout.presortKeysByte, maxItems);
                this._presortKeysU32 = new Uint32Array(emitBuffer, emitLayout.presortKeysByte, maxItems);
                this._presortOrder = new Uint32Array(emitBuffer, emitLayout.presortOrderByte, maxItems);
            }
            this._renderablePx = stash(emitLayout?.stashXByte);
            this._renderablePy = stash(emitLayout?.stashYByte);
            this._renderableRotC = stash(emitLayout?.stashRotCByte);
            this._renderableRotS = stash(emitLayout?.stashRotSByte);
            // W4c: in the memory, where the emit kernel's persist path reads them.
            const persistRows = emitLayout && emitLayout.persistRows === maxItems ? maxItems : 0;
            const persistView = (Type, byte, b) => (persistRows
                ? new Type(emitBuffer, byte + b * persistRows * Type.BYTES_PER_ELEMENT, persistRows)
                : new Type(maxItems));
            this._persistEntity = [0, 1].map((b) => persistView(Int32Array, emitLayout?.persistEntityByte, b));
            this._persistType = [0, 1].map((b) => persistView(Uint8Array, emitLayout?.persistTypeByte, b));
            this._persistFrame = [0, 1].map((b) => persistView(Uint16Array, emitLayout?.persistFrameByte, b));
            this._persistAnim = [0, 1].map((b) => persistView(Uint16Array, emitLayout?.persistAnimByte, b));
            this._persistCount = [0, 0];
            this._keyedHitFrame = 0;
            this._keyedHits = 0;
            this._keyedSeenBehind = false;
            this._keyedMarks.fill(1);
            this._keyedChangeFrame = 0;

            // Pre-allocate query arrays
            this._queryLightEmitter = [LightEmitter];
            this._querySpriteRenderer = [SpriteRenderer];
            this._queryAdobeAnim = [AdobeAnimComponent];
            this._queryLpcAnim = [LpcAnimComponent];

            if (data.gpuQueue && data.gpuQueue.dataA && data.gpuQueue.dataB && data.gpuQueue.caps) {
                const caps = data.gpuQueue.caps;
                this.gpuQueueCaps = caps;
                this.gpuQueueBuffers = [
                    createGpuQueueViews(data.gpuQueue.dataA, caps, data.gpuQueue.dataAByte | 0),
                    createGpuQueueViews(data.gpuQueue.dataB, caps, data.gpuQueue.dataBByte | 0),
                ];
                // W10: the painter sort is painterRadix.wasm on pre-render's painter state, next to the keys it
                // writes, when pre-render sorts (the scene lays the state out then); the slot lists it sorts are
                // regions there too. Bound above with the emit.
                this._gpuPainterWasm = painterBound;
                if (!painterOn && this._ySort && this._sortSprites === SORT_SPRITES_PRERENDER
                    && this._packGpuSpritesOn === PACK_GPU_SPRITES_PRERENDER) {
                    console.error('[PRE_RENDER] pre-render sorts the sprites (preRender.sortSprites), but the render-queue '
                        + 'memory has no painter state for it: they are drawn unsorted');
                }
                const painterWasm = this._gpuPainterWasm;
                this._gpuIdxEntity = painterWasm ? painterSlotList(painterWasm, 'entity', maxItems) : new Uint32Array(maxItems);
                this._gpuIdxGlow = painterWasm ? painterSlotList(painterWasm, 'glow', maxItems) : new Uint32Array(maxItems);
                this._gpuPackCtx = {};
                this._gpuCasterIdx = new Uint32Array(Math.max(1, caps.maxSun | 0, maxItems));
                this._gpuStampTmp = new Uint32Array(Math.max(1, caps.maxStamp | 0, maxItems));
                this._gpuStampDist = new Float32Array(Math.max(1, caps.maxStamp | 0, maxItems));
                this._gpuStampOrder = new Uint32Array(Math.max(1, caps.maxStamp | 0, maxItems));
                this._gpuCasterUsed = new Uint8Array(Math.max(1, caps.maxSun | 0, maxItems));
                this._gpuKeepIdx = new Uint32Array(Math.max(1, caps.maxStamp | 0, maxItems));
                this._gpuPackOpts = {};
                // E-76 W9: the pack is gpuPack.wasm, on the render-queue memory where both queues live (the scene
                // makes the memory, or does not start).
                if (!data.renderQueueMemory || !data.renderQueueLayout) {
                    throw new Error('[PRE_RENDER] the GPU queue has no render-queue memory: gpuPack.wasm has nothing to pack');
                }
                this._gpuPackWasm = packBound;
                // E-82b: plain sprites in two streams (E-513: a nearest atlas too, its pixel snap on the poses).
                this._gpuSplit = true;
                this._gpuStaticGen.fill(0);
                // DX-ONEPATH step 1(c): pre-render runs the keyed pack where the queue's caps say so (a declined frame goes
                // split: an indexed one would write Pixi's keyed statics by queue row).
                const layout = data.renderQueueLayout;
                this._keyedPackOn = !!caps.keyedPack && this._keyedFrames && this._packGpuSpritesOn === PACK_GPU_SPRITES_PRERENDER
                    && (layout.pixiKeyMarksByte ?? -1) > 0;
                this._gpuIndexed = !!caps.indexedSprites && !caps.keyedPack;
                this._keyedPackSpec = this._keyedPackOn
                    ? {
                        keyBase: layout.pixiKeyBase | 0,
                        // DX-GPUANIM phase 4: the keys whose rows may carry an animation record: the entities'.
                        recordKeys: layout.emit ? layout.emit.entities | 0 : 0,
                        // The frame's queue buffer's lists (_packSpritesKeyed).
                        updatesByte: 0,
                        texUpdatesByte: 0,
                        updates: 0,
                        texUpdates: 0,
                        // The pack's marks: Pixi's region, which Pixi's own pack (not run in this mode) would use.
                        marksByte: layout.pixiKeyMarksByte | 0,
                        markRows: layout.indexCap | 0,
                        gbufOut: EMPTY_F32,
                        gbufFlags: EMPTY_U8,
                        gbufSelf: EMPTY_U8,
                        gbufZ: EMPTY_I16,
                        gbufStatics: true,
                        gbufWritten: false,
                        gbufInStatics: false,
                        gbufChanged: true,
                        indexByte: 0,
                        pieces: false,
                        piecesDropped: false,
                        streamChanged: true,
                        keyMin: 0,
                        keyMax: 0,
                        over: 0,
                    }
                    : null;
                this._gpuIndexedGen.fill(0);
                // E-114: the shadow stamp in WASM, where its scratch and light table are stamp regions (made with
                // shadows and sun casters; without them nothing is stamped).
                this._stampWasm = stampBound;
                this._stampScan = stampBound !== null ? stampScanTarget(stampBound) : null;
                this._gpuCounts = { sprite: 0, glow: 0, sun: 0, stamp: 0, particle: 0 };
                this._gpuPainter = this._ySort && this._gpuPainterWasm ? createWasmPainterState(this._gpuPainterWasm) : null;
            }

            // Initialize per-custom-layer collectors and render queue buffers
            // Indexed by layerId for O(1) lookup in collectRenderable()
            this._customLayerCollectors = {};
            this._customLayerQueueBuffers = {};
            this._customLayerQueueRefs = {};
            // Flat cached arrays for zero-alloc iteration in hot paths
            this._customLayerEntries = [];

            if (data.customLayerRenderQueues) {
                for (const [idStr, lrq] of Object.entries(data.customLayerRenderQueues)) {
                    const layerId = parseInt(idStr);
                    const layerMax = lrq.maxItems;

                    // The collector with its pose stash, as the entities' (E-98d): the emit reads the poses the
                    // collect took. In the render-queue memory when it holds the layer (close-out group B), where the
                    // emit kernel reads them (CUSTOM_COLLECTOR_ROW_BYTES a row).
                    const at = lrq.collectorByte | 0;
                    const inMemory = lrq.collectorByte >= 0 && lrq.dataA === data.renderQueueMemory?.buffer;
                    const f32 = (k) => (inMemory ? new Float32Array(lrq.dataA, at + k * 4 * layerMax, layerMax) : new Float32Array(layerMax));
                    const collector = {
                        y: f32(0),
                        type: inMemory ? new Uint8Array(lrq.dataA, at + 24 * layerMax, layerMax) : new Uint8Array(layerMax),
                        index: inMemory ? new Int32Array(lrq.dataA, at + 4 * layerMax, layerMax) : new Int32Array(layerMax),
                        stashX: f32(2),
                        stashY: f32(3),
                        stashRotC: f32(4),
                        stashRotS: f32(5),
                        count: 0,
                        maxItems: layerMax,
                        ySort: Layer.getById(layerId)?.ySort !== false,
                        _overflowWarned: false,
                    };
                    this._customLayerCollectors[layerId] = collector;

                    const bufs = [
                        createRenderQueueViews(lrq.dataA, layerMax, lrq.dataAByte | 0),
                        createRenderQueueViews(lrq.dataB, layerMax, lrq.dataBByte | 0),
                    ];
                    this._customLayerQueueBuffers[layerId] = bufs;
                    this._customLayerQueueRefs[layerId] = {};

                    // DX-ONEPATH step 2: whether Pixi draws the layer keyed (a slot range of its own in the keyed table),
                    // so its rows carry their entities' keys.
                    this._customLayerEntries.push({ layerId, collector, bufs, ref: null, keyed: (lrq.keyBase ?? -1) >= 0 });
                }
            }
        }

        // ========================================
        // TEXTURE METADATA - Initialize
        // ========================================
        if (data.textureMetadata) {
            this.animationFrameStart = data.textureMetadata.animationFrameStart;
            this.animationFrameCount = data.textureMetadata.animationFrameCount;
            this.proxyToGlobalAnim = data.textureMetadata.proxyToGlobalAnim;
            this.animationNameToIndex = data.textureMetadata.animationNameToIndex;
            this.frameWidth = data.textureMetadata.frameWidth;   // Uint16Array[textureId]
            this.frameHeight = data.textureMetadata.frameHeight; // Uint16Array[textureId]
            // E-112: the kernel's copy of it (u8 sheets and states, u16 textures: valid metadata always fits).
            if (this._emitWasm !== null && !writeEmitTextures(this._emitWasm, data.textureMetadata)) {
                throw new Error('[PRE_RENDER] the texture metadata does not fit the emit kernel\'s tables (a sheet past 255, '
                    + 'more than 65 536 animations or frames, or a hole in animationFrameStart/animationFrameCount)');
            }
        }

        // Component SoA views are per-scene. Drop the cached sort-line binding
        // so it can never outlive them (a cached null would silently pin every
        // sort line to the pose for the rest of the session).
        this._spriteSortArrays = null;
        this._facesWatch = resolveFaces(this.config?.lighting).enabled;
        this._faces = false;
        {
            const wantDepth = this.config?.renderer?.pixelDepth;
            this._depthFeet = wantDepth === true
                || (wantDepth !== false && cameraFloorScaleY(this.config) < 1 && cameraHeightScaleY(this.config) > 0);
        }
        // The atlas meta whole: a sheet with maps, or an unshaded one, turns the words on.
        this._gbufOn = gbufWanted(this.config, data.spritesheetMetadata?.spritesheets?.bigAtlas?.meta ?? null);

        if (
            data.shadows &&
            data.shadows.enabled &&
            data.buffers?.componentData?.ShadowCaster
        ) {
            this.shadowsEnabled = true;
            this._sunFrameTables = sunFrameTables(data.directionTables);
            this.maxShadowCastingLights = data.shadows.maxShadowCastingLights;
            this.maxShadowsPerLight = data.shadows.maxShadowsPerLight;
            this.maxShadowsPerEntity = data.shadows.maxShadowsPerEntity || 0;
            this.shadowUpdateInterval = (data.shadows.shadowUpdateInterval | 0)
                || (this.config.lighting?.shadowUpdateInterval | 0)
                || 1;
            this._shadowUpdateTick = 0;
        }

        // ========================================
        // VISIBLE LIGHTS BUFFER - Initialize
        // ========================================
        // Written here, read by pixi (avoids duplicate queryActiveEntities)
        if (data.buffers?.visibleLightsData) {
            this.visibleLightsData = new Uint32Array(data.buffers.visibleLightsData);
            const lightCap = Math.max(1, this.visibleLightsData.length - 1);
            this._sortedLightEntities = new Array(lightCap);
            this._lightPersistScratch = new Array(lightCap);
            this._lightFlashScratch = new Array(lightCap);
            this._stampLights = new Array(lightCap);
            // Every field _collectStampLights writes, the doubles as doubles: a field added or turned from
            // a small integer to a double in the frame loop moves the slot to a new map (N-32).
            for (let i = 0; i < lightCap; i++) {
                this._stampLights[i] = {
                    id: 0, x: NaN, y: NaN, intensity: NaN, rangeSq: NaN, sqrtI: NaN, distSq: NaN, maxShadows: 0,
                    // DX-SPOT: the cone on the floor (coneCos -2: none), as the stamp's light table takes it.
                    coneDirX: NaN, coneDirYW: NaN, coneCos: NaN, coneInvSpan: NaN, invG2: NaN,
                    // DX-LIGHTAPI: min(brightness, 1), how dark its shadows are.
                    shade: NaN,
                    // N-212: 1, or down to 0 near the cut of maxShadowCastingLights (fadeStampLightsAtCut).
                    fade: NaN,
                };
            }
        }

        // ========================================
        // SUN SYSTEM - Initialize
        // ========================================
        // Note: Sun static class is initialized by AbstractWorker.initializeCommonBuffers()
        // Shadow values are precomputed in Sun.setTimeOfDay (Scene advances time)
        if (Sun.isInitialized) {
            this.sunEnabled = Sun.enabled;
        }

        // ========================================
        // VISIBILITY POLYGONS - Initialize (the walls' sweep: lighting.walls)
        // ========================================
        this.visibilityPolygonsEnabled = false;
        // W2a: a previous scene's visibility memory goes, and the polar bins are angularSweep.js' own until the
        // next binds them.
        this._visSweep = null;
        this._visMemory = null;
        this._visCollectSolid = collectSolidRefused;
        this._visGather = null;
        this._wallRowBuffers[0] = null;
        this._wallRowBuffers[1] = null;
        this._wallRowsWrite = null;
        unbindSolidSegments();
        bindPolarBins(null, null);
        if (
            data.visibilityPolygons &&
            data.visibilityPolygons.enabled &&
            data.visibilityPolygons.rowsA &&
            data.visibilityPolygons.rowsB &&
            data.buffers?.componentData?.LightOccluder
        ) {
            this.visibilityPolygonsEnabled = true;
            this._vpMaxLights = data.visibilityPolygons.maxLights;
            this._vpMaxVerts = data.visibilityPolygons.maxPolygonVertices;
            const maxVerts = this._vpMaxVerts;
            const maxLts = this._vpMaxLights;
            // Scratch arrays for collecting nearby occluders (circle + convex)
            const maxOccluders = VISIBILITY_MAX_OCCLUDERS;
            // Max verts: 4 per box, MAX_POLYGON_VERTICES per poly, rare all-poly worst case
            const poolVerts = maxOccluders * MAX_POLYGON_VERTICES;
            // W2a: the scratch below, the polar bins and the seen stamps are views on a visibility memory, where
            // visibilitySweep.wasm reads them (a memory that cannot be made, or a kernel that does not load, is an
            // init error).
            const vm = await this._bindVisibilitySweep(maxVerts, data);
            this._vpOccKind = vm.kind;
            this._vpCircleX = vm.cx;
            this._vpCircleY = vm.cy;
            this._vpCircleR = vm.cr;
            this._vpVertStart = vm.vertStart;
            this._vpVertCount = vm.vertCount;
            this._vpVertsX = vm.vertsX;
            this._vpVertsY = vm.vertsY;
            this._vpMaxOccluders = maxOccluders;

            // Output scratch for polygon vertices
            this._vpOutX = vm.outX;
            this._vpOutY = vm.outY;
            // OL-4: what each vertex's ray hit, and the rows the light pass reads.
            this._vpOutOcc = vm.outOcc;
            const rowSabs = [data.visibilityPolygons.rowsA, data.visibilityPolygons.rowsB];
            const rows = wallRowsLayout(maxLts, maxVerts);
            // OL-9: beside each buffer, what its rows hold: the signature of the row a lamp wrote there last (0 and 0:
            // none), the row's place (-1: overwritten since), and each place's lamp.
            const lampSlots = vm.ownerSeen.length;
            for (let b = 0; b < 2; b++) {
                this._wallRowBuffers[b] = {
                    header: new Int32Array(rowSabs[b], 0, rows.headerInts),
                    f32: new Float32Array(rowSabs[b], rows.rowsByte, rows.lights * rows.rowFloats),
                    sigLo: new Uint32Array(lampSlots),
                    sigHi: new Uint32Array(lampSlots),
                    place: new Int32Array(lampSlots).fill(-1),
                    lampAt: new Int32Array(rows.lights).fill(-1),
                };
            }
            this._wallCacheOn = true;
            this._wallSignatureAt = rows.signatureAt;
            this._vpWords = bindWallSignature(vm);
            this._vpPolarOwner = vm.polarOwner;
            this._wallLampX = new Float64Array(lampSlots).fill(NaN);
            this._wallLampY = new Float64Array(lampSlots).fill(NaN);
            this._wallLampR = new Float64Array(lampSlots).fill(NaN);
            this._wallRowsWrite = this._wallRowBuffers[0];
            this._wallRowFloats = rows.rowFloats;
            this._wallRowVerts = rows.rowVerts;
            this._wallCodes = new Float32Array(rows.rowVerts);
            // OL-11: the occluders' codes where the kernel reads them, and its row as views of 16, 32, 64 ... vertices
            // up to a row's own width (a copy takes the shortest that holds the row, never past a row's floats).
            this._wallOccCode = vm.occCode;
            this._wallOccCodeByte = vm.occCode.byteOffset;
            this._wallRowKernelOn = true; // tests switch it off to compare with the JS row writer
            this._wallRowCopies = [];
            for (let verts = 16; verts < rows.rowVerts; verts *= 2) {
                this._wallRowCopies.push(new Float32Array(vm.rowOut.buffer, vm.rowOut.byteOffset, 4 * (WALL_VERT0 + verts + 1)));
            }
            this._wallRowCopies.push(new Float32Array(vm.rowOut.buffer, vm.rowOut.byteOffset, rows.rowFloats));
        }
    }

    /**
     * W2a. Make the visibility memory (src/util/visibilityMemory.js: the light's gather and polygon, the polar
     * bins, the seen stamps, the sweep's scratch) and bind visibilitySweep.wasm on it (the float32 sweep; the
     * double SIMD export is a test oracle). Returns the views the scratch binds to; a memory that cannot
     * be made or a kernel that does not load is an error.
     * W1: with a fixture pool the memory also holds the compound solids' outlines, and solidSegments.wasm rasters
     * them into its bins.
     * W2b: when the scene laid the gather's regions in the engine block with these options, the memory is placed
     * there and visibilityGather.wasm is bound on it. Otherwise (no LightOccluder, no spatial worker) it is a memory
     * of its own and no wall stops a lamp: CR-38 removed the JS gather. A placement the scene laid out but that
     * fails is said once.
     */
    async _bindVisibilitySweep(maxVerts, data) {
        const opts = visibilityMemoryOpts({
            maxVerts,
            entities: this.globalEntityCount,
            fixtures: ColliderFixture.maxCount | 0,
        });
        const v = data.renderQueueLayout?.collect?.visibility || null;
        const memory = data.renderQueueMemory || null;
        const sameOpts = (a, b) => a.maxOccluders === b.maxOccluders && a.poolVerts === b.poolVerts
            && a.maxVerts === b.maxVerts && a.entities === b.entities && a.fixtures === b.fixtures;
        let place = v && memory && sameOpts(v.opts, opts) ? { memory, baseByte: v.byte } : null;
        let vm = createVisibilityMemory(opts, place);
        if (!vm && place) {
            place = null;
            vm = createVisibilityMemory(opts, null);
            console.warn('[PRE_RENDER] walls: the visibility memory could not be placed in the engine memory, so no wall casts a shadow. This is an engine bug: please report it.');
        } else if (v && !place) {
            console.warn('[PRE_RENDER] walls: the scene laid out the visibility gather for other options than pre-render\'s, so no wall casts a shadow. This is an engine bug: please report it.');
        }
        if (!vm) {
            throw new Error('[PRE_RENDER] the visibility memory could not be made (a shared WebAssembly.Memory was refused): '
                + 'lighting.walls needs it');
        }
        // SST-2: the sweep, the solids' raster and the gather bound side by side (none needs another's); their errors
        // name the kernel (N-303 CR-21).
        const [sweep, solid, gather] = await Promise.all([
            bindVisibilitySweep(vm, { maxVerts, f32: true }),
            vm.layout.solidBytes > 0 ? bindSolidSegments(vm) : null,
            place ? bindVisibilityGather(memory, v, vm) : null,
        ]);
        this._visSweep = sweep;
        this._visMemory = vm.memory;
        bindPolarBins(vm.views.polarDist, vm.views.polarOwner);
        if (solid) this._visCollectSolid = collectSolidWasm;
        if (place) this._visGather = gather;
        return vm.views;
    }

    /**
     * Set the current write buffer for main render queue
     * @param {number} bufferIdx - 0 or 1
     */
    _setWriteBuffer(bufferIdx) {
        const buffer = this.renderQueueBuffers[bufferIdx];
        if (!buffer) return;

        this.renderQueueCount = buffer.count;
        this.renderQueueStaticGen = buffer.staticGen || EMPTY_U32;
        this.renderQueueX = buffer.x;
        this.renderQueueY = buffer.y;
        this.renderQueueShadowH = buffer.shadowH;
        this.renderQueueShadowOffX = buffer.shadowOffX;
        this.renderQueueShadowOffY = buffer.shadowOffY;
        this.renderQueueScaleX = buffer.scaleX;
        this.renderQueueScaleY = buffer.scaleY;
        this.renderQueueRotC = buffer.rotC;
        this.renderQueueRotS = buffer.rotS;
        this.renderQueueAlpha = buffer.alpha;
        this.renderQueueTint = buffer.tint;
        this.renderQueueTextureId = buffer.textureId;
        this.renderQueueAnchorX = buffer.anchorX;
        this.renderQueueAnchorY = buffer.anchorY;
        this.renderQueueKey = buffer.key || EMPTY_U32;
        this.renderQueueAnimStart = buffer.animStart || EMPTY_U32;
        this.renderQueueAnimWord = buffer.animWord || EMPTY_U32;
        this.renderQueuePieces = buffer.pieces || EMPTY_U8;
        this.renderQueueType = buffer.type;
        this.renderQueueSortKey = buffer.sortKey;
        this.renderQueueSortKeyU32 = buffer.sortKeyU32;
        this.renderQueueRepeatX = buffer.repeatX;
        this.renderQueueRepeatY = buffer.repeatY;
        this.renderQueueTileMode = buffer.tileMode;
        this.renderQueueTileOffsetU = buffer.tileOffsetU;
        this.renderQueueTileOffsetV = buffer.tileOffsetV;
        this.renderQueueTileMulX = buffer.tileMulX;
        this.renderQueueTileMulY = buffer.tileMulY;
        this.renderQueueCamera = this.renderQueueCameraBuffers[bufferIdx];
        this.renderQueuePoseReady = this.renderQueuePoseReadyBuffers[bufferIdx];
        this.renderQueueStamp = this.renderQueueStampBuffers[bufferIdx];
        this.renderQueueAnimClock = this.renderQueueAnimClockBuffers[bufferIdx];

        // Swap custom layer write buffers in sync
        const entries = this._customLayerEntries;
        if (entries) {
            for (let i = 0; i < entries.length; i++) {
                const e = entries[i];
                e.ref = e.bufs[bufferIdx];
                this._customLayerQueueRefs[e.layerId] = e.ref;
            }
        }
    }

    /**
     * E-198: wait for physics's next pose (it notifies on publishPose), at most the frame period less pre-render's own
     * step and 4 ms for Pixi, so the queue still goes out on this vsync. Pre-render starts its frame before physics
     * publishes (about a physics step into the vsync), so each frame drew the pose of a vsync earlier: waiting takes
     * that frame off the input's way to the screen. The wait goes into WAIT_MS. A timeout (physics slower than the
     * frame allows, paused, or stepping at a lower rate) turns the waits off for 120 frames.
     */
    _waitForPose() {
        const sync = this.poseSync;
        const frame = this.frameNumber | 0;
        const now = performance.now();
        const last = this._poseWaitLastStart;
        this._poseWaitLastStart = now;
        if (last === last) {
            const gap = now - last;
            if (gap > 0 && gap < 100) {
                const est = this._poseWaitPeriodMs;
                // N-171: a gap that spans several vsyncs (a backpressure skip, a frame run long) is that many periods;
                // averaged in whole it stretched the period, and the next budgets with it, after every lost frame.
                const vsyncs = est === est ? (gap / est + 0.5) | 0 : 1;
                this._poseWaitPeriodMs = est === est ? est * 0.9 + (gap / (vsyncs > 1 ? vsyncs : 1)) * 0.1 : gap;
            }
        }
        // The workers wake together, so the pose out at this frame's start is physics's of a vsync earlier: wait for
        // the one it publishes this vsync.
        const ready = Atomics.load(sync, 0);
        if (this._poseWaitLatched === 0 || frame < this._poseWaitOffUntil) return;
        const period = this._poseWaitPeriodMs === this._poseWaitPeriodMs ? this._poseWaitPeriodMs : 1000 / 60;
        const step = this._poseWaitStepMs === this._poseWaitStepMs ? this._poseWaitStepMs : period;
        const budget = Math.min(period - step - 4, period * 0.6);
        if (!(budget > 0.5)) return;
        // Physics publishes only once the last pose was consumed (posePublishBlocked): mark the one out now consumed, as
        // _latchPose(true) would, or physics holds its publish and this wait runs out.
        if (Atomics.load(sync, 1) < ready) Atomics.store(sync, 1, ready);
        const r = Atomics.wait(sync, 0, ready, budget);
        const waited = performance.now() - now;
        addWaitMs(waited);
        noteWaitEnd(waited, budget);
        // Only a timeout turns the waits off. Windows rounds a wait of a millisecond or more up to its timer period
        // (about 15 ms), so a pose a little past the budget is taken: turning the waits off for it cost
        // liquidFunQueryStressScene its chain (N-146: input lag 35 -> 50 ms, the frames presented the same).
        if (r === 'timed-out') this._poseWaitOffUntil = frame + 120;
    }

    latchPhysicsPose() {
        if (this._poseWait && this.poseSync && this.poseBuffers[0]) this._waitForPose();
        this._latchPose();
        this._composeChildren();
        if (this._poseReadyFrame > 0) this._poseWaitLatched = this._poseReadyFrame;
        if (this.renderQueuePoseReady) this.renderQueuePoseReady[0] = this._poseReadyFrame;
        // E-197: this queue shows the newer of the input logic has acted on (bodiless entities, read live) and the one
        // the latched pose was stepped with.
        if (this.renderQueueStamp && this._latency !== null) {
            const sync = this.poseSync;
            const ready = this._poseReadyFrame;
            const pose = sync && sync.length >= 4 && ready > 0 ? sync[2 + ((ready - 1) & 1)] : 0;
            const logic = Atomics.load(this._latency.i32, 3);
            this.renderQueueStamp[0] = pose > logic ? pose : logic;
        }
    }

    collectVisibleLights() {
        this._collectVisibleLights();
    }

    pixiIsMoreThanOneFrameBehind() {
        if (!this.backpressure || !this.renderQueueSync || this.renderQueueFrame <= 0) return false;
        const consumedFrame = Atomics.load(this.renderQueueSync, 1);
        return this.renderQueueFrame > consumedFrame + 1;
    }

    selectWriteBuffers() {
        if (!this.renderQueueEnabled) return;
        const writeBufferIndex = this._queueBuf;
        this._setWriteBuffer(writeBufferIndex);
        if (this._wallRowBuffers[0] !== null) this._wallRowsWrite = this._wallRowBuffers[writeBufferIndex];
    }

    latchCamera(simMs = 0) {
        if (!this.cameraData) return;
        const cam = Camera.resolveDrawnCamera(this._poseX, this._poseY, this._drawnCam);
        const shake = Camera.advanceShake(simMs);
        this._frameCameraZoom = cam.zoom;
        this._frameCameraX = cam.x + shake.x;
        this._frameCameraY = cam.y + shake.y;
        this._frameCameraRot = cam.rotation;
        if (this.renderQueueCamera) {
            this.renderQueueCamera[0] = this._frameCameraZoom;
            this.renderQueueCamera[1] = this._frameCameraX;
            this.renderQueueCamera[2] = this._frameCameraY;
            if (this.renderQueueCamera.length > 3) {
                this.renderQueueCamera[3] = this._frameCameraRot || 0;
            }
        }
    }

    resetFrameCounters() {
        this._frameGlowRows = 0;
        this.visibleEntitiesCount = 0;
        this.visibleParticlesCount = 0;
        this.visibleDecorationsCount = 0;
        this.shadowsUpdatedThisFrame = 0;
        this._renderableCount = 0;
        this._entitySortY = this._entityYSort();
        const zoom = this._frameCameraZoom;
        if (zoom >= this.decorationFadeStartZoom) this._decorationZoomAlpha = 1;
        else if (zoom <= this.decorationHideZoom) this._decorationZoomAlpha = 0;
        else this._decorationZoomAlpha = (zoom - this.decorationHideZoom) / (this.decorationFadeStartZoom - this.decorationHideZoom);
        this._emitWriteCount = 0;
        this._frameCameraBoundsValid = this.cameraData !== null;
        if (this._frameCameraBoundsValid) this.calculateCameraBounds();
        this.collectTimeThisFrame = 0;
        this.sortTimeThisFrame = 0;
        this.emitTimeThisFrame = 0;
        this.customLayerTimeThisFrame = 0;
        this.spritePackTimeThisFrame = 0;
        this.shadowQTimeThisFrame = 0;
        this.visibilityTimeThisFrame = 0;
        this.adobeTimeThisFrame = 0;
        // E-29.
        this.visibleLightsTimeThisFrame = 0;
        this.stampLightsTimeThisFrame = 0;
    }

    packSpriteAndShadowQueues() {
        if (!this.gpuQueueBuffers) return;
        this._packGpuQueues(this.gpuQueueBuffers[this._queueBuf]);
    }

    publishFrame() {
        if (!this.renderQueueSync) return;
        this.renderQueueFrame++;
        this._queueBuf ^= 1;
        Atomics.store(this.renderQueueSync, 0, this.renderQueueFrame);
        Atomics.notify(this.renderQueueSync, 0, 1);
    }

    /**
     * Update method called each frame
     */
    update(deltaTime, dtRatio) {
        this.skippedFramesThisFrame = 0;
        if (this.pixiIsMoreThanOneFrameBehind()) {
            this.skippedFramesThisFrame = 1;
            return;
        }
        this.selectWriteBuffers();
        this.latchPhysicsPose();
        this.latchCamera(deltaTime);
        this.resetFrameCounters();
        // DX-GPUANIM: the clock time this frame's sprite frames are taken at (one read; every emit of the frame shares it).
        Time.readSimNowInto(this._clockSim, 0);
        this._clockNow = clockTime(this._clockSim[0]);
        // DX-GPUANIM phase 4: with the queue frame, so the GPU picks keyed sprites' frames at the same time.
        if (this.renderQueueAnimClock !== null) this.renderQueueAnimClock[0] = this._clockNow;
        this._frameAdobeEntities = AdobeAnimComponent.active
            ? Query.queryActiveEntities(this._queryAdobeAnim || [AdobeAnimComponent])
            : (this._emptyAdobeEntities || (this._emptyAdobeEntities = []));
        // DX-GPUANIM phase 5: the .lpc characters, roots like Adobe's (type 6).
        this._frameLpcEntities = LpcAnimComponent.active
            ? Query.queryActiveEntities(this._queryLpcAnim || [LpcAnimComponent])
            : (this._emptyAdobeEntities || (this._emptyAdobeEntities = []));
        this._bindCollectPoses();

        const detail = this.collectDetailedStats;
        let started = 0;
        if (detail) started = performance.now();
        this.collectVisibleParticles();
        this.collectVisibleLiquidFun();
        const meshPoseFrom = this._renderableCount;
        this.collectVisibleEntities();
        // ADOBE_MS: the Adobe characters' cull and collect, a part of COLLECT_MS.
        let adobeStarted = 0;
        if (detail) adobeStarted = performance.now();
        this.collectVisibleAdobeAnimations();
        if (detail) this.adobeTimeThisFrame = performance.now() - adobeStarted;
        if (this._meshPoseLists.length !== 0) this._writeMeshPoses(meshPoseFrom);
        this.collectVisibleDecorations();
        this.collectVisibleBullets();
        if (detail) this.collectTimeThisFrame = performance.now() - started;

        this.buildRenderQueue(deltaTime);

        if (detail) started = performance.now();
        this.buildCustomLayerQueues(deltaTime);
        if (detail) this.customLayerTimeThisFrame = performance.now() - started;

        // E-29. This call had no timer and belonged to no existing one. It runs after
        // `buildCustomLayerQueues` (whose COLLECT/CUSTOM_LAYER_MS windows both closed at
        // the line above) and before `buildVisibilityPolygons` (whose VISIBILITY_MS window
        // opens below), so its cost landed in a gap that no published stat covered. On a
        // frame where the light list is long that gap was real money, and there was no way
        // to see it. Gated on `detail` like every other sub-timer: two performance.now()
        // calls per frame is not free when you only want them when someone is looking.
        const detailLights = this.collectDetailedStats;
        let tLights = 0;
        if (detailLights) tLights = performance.now();
        this.collectVisibleLights();
        if (detailLights) this.visibleLightsTimeThisFrame = performance.now() - tLights;

        this.packSpriteAndShadowQueues();

        if (detail) started = performance.now();
        this.buildVisibilityPolygons();
        if (detail) this.visibilityTimeThisFrame = performance.now() - started;

        this.publishFrame();
    }

    _applyMainColumns(views) {
        if (!views) return;
        this.renderQueueCount = views.count;
        this.renderQueueX = views.x;
        this.renderQueueY = views.y;
        this.renderQueueScaleX = views.scaleX;
        this.renderQueueScaleY = views.scaleY;
        this.renderQueueRotC = views.rotC;
        this.renderQueueRotS = views.rotS;
        this.renderQueueAlpha = views.alpha;
        this.renderQueueTint = views.tint;
        this.renderQueueTextureId = views.textureId;
        this.renderQueueAnchorX = views.anchorX;
        this.renderQueueAnchorY = views.anchorY;
        this.renderQueueKey = views.key || EMPTY_U32;
        this.renderQueueAnimStart = views.animStart || EMPTY_U32;
        this.renderQueueAnimWord = views.animWord || EMPTY_U32;
        this.renderQueuePieces = views.pieces || EMPTY_U8;
        this.renderQueueType = views.type;
        this.renderQueueSortKey = views.sortKey;
        this.renderQueueSortKeyU32 = views.sortKeyU32;
        this.renderQueueRepeatX = views.repeatX;
        this.renderQueueRepeatY = views.repeatY;
        this.renderQueueTileMode = views.tileMode;
        this.renderQueueTileOffsetU = views.tileOffsetU;
        this.renderQueueTileOffsetV = views.tileOffsetV;
        this.renderQueueTileMulX = views.tileMulX;
        this.renderQueueTileMulY = views.tileMulY;
        this.renderQueueShadowH = views.shadowH;
        this.renderQueueShadowOffX = views.shadowOffX;
        this.renderQueueShadowOffY = views.shadowOffY;
    }

    _mainColumnSnapshot() {
        const saved = this._columnSnapshot || (this._columnSnapshot = {});
        saved.count = this.renderQueueCount;
        saved.x = this.renderQueueX;
        saved.y = this.renderQueueY;
        saved.scaleX = this.renderQueueScaleX;
        saved.scaleY = this.renderQueueScaleY;
        saved.rotC = this.renderQueueRotC;
        saved.rotS = this.renderQueueRotS;
        saved.alpha = this.renderQueueAlpha;
        saved.tint = this.renderQueueTint;
        saved.textureId = this.renderQueueTextureId;
        saved.anchorX = this.renderQueueAnchorX;
        saved.anchorY = this.renderQueueAnchorY;
        saved.key = this.renderQueueKey;
        saved.animStart = this.renderQueueAnimStart;
        saved.animWord = this.renderQueueAnimWord;
        saved.pieces = this.renderQueuePieces;
        saved.type = this.renderQueueType;
        saved.sortKey = this.renderQueueSortKey;
        saved.sortKeyU32 = this.renderQueueSortKeyU32;
        saved.repeatX = this.renderQueueRepeatX;
        saved.repeatY = this.renderQueueRepeatY;
        saved.tileMode = this.renderQueueTileMode;
        saved.tileOffsetU = this.renderQueueTileOffsetU;
        saved.tileOffsetV = this.renderQueueTileOffsetV;
        saved.tileMulX = this.renderQueueTileMulX;
        saved.tileMulY = this.renderQueueTileMulY;
        saved.shadowH = this.renderQueueShadowH;
        saved.shadowOffX = this.renderQueueShadowOffX;
        saved.shadowOffY = this.renderQueueShadowOffY;
        return saved;
    }

    calculateCameraBounds() {
        if (this.cameraData === null) return null;
        const zoom = this._frameCameraZoom;
        const cameraX = this._frameCameraX;
        const cameraY = this._frameCameraY;

        const bounds = calculateCameraScreenBounds(
            zoom,
            cameraX,
            cameraY,
            this.canvasWidth,
            this.canvasHeight,
            this.cullingRatio,
            this._cameraBounds,
            this._frameCameraRot
        );
        this.skipCull = this._skipCullMode < 0 ? this._cullBoxHoldsWorld(bounds) : this._skipCullMode === 1;
        return bounds;
    }

    /**
     * Whether the cull box (the view and its margin, unturned) holds the world's four corners: then every sprite in the
     * world passes the viewport test, and it is skipped (BunnyMark: the world is the window). A turned camera tests.
     */
    _cullBoxHoldsWorld(b) {
        if (this._frameCameraRot) return false;
        const config = this.config;
        const worldW = config ? config.worldWidth : 0;
        const worldH = config ? config.worldHeight : 0;
        if (!(worldW > 0) || !(worldH > 0)) return false;
        const zoom = b.zoom;
        return -b.cameraOffsetX >= b.minX && worldW * zoom - b.cameraOffsetX <= b.maxX
            && -b.cameraOffsetY >= b.minY && worldH * zoom - b.cameraOffsetY <= b.maxY;
    }

    /**
     * Collect visible particles for render queue.
     * Uses visibleParticlesData SAB populated by particle_worker.
     */
    collectVisibleParticles() {
        if (this.maxParticles === 0) return;

        const visibleData = this._takeVisibleParticles();
        if (!visibleData) return;

        const visibleCount = visibleData[0];
        // renderOnly particles are drawn by their compute layer. Dropped here,
        // before they take a collector slot or a queue row.
        const renderOnly = ParticleComponent.renderOnlyLive &&
            Atomics.load(ParticleComponent.renderOnlyLive, 0) > 0
            ? ParticleComponent.renderOnly
            : null;
        if (!Layer.anyYSorting()) {
            // A particle's key orders it only in a layer that y-sorts: orderSortKey keeps the zIndex alone otherwise,
            // and the emit writes no key. With none this frame they all take one key, and none is computed (its
            // floor and loads cost pre-render 3 % with 65 000 particles in view), in a loop of its own.
            COLLECT_Y[0] = 0;
            for (let idx = 0; idx < visibleCount; idx++) {
                const i = visibleData[1 + idx];
                if (renderOnly && renderOnly[i]) continue;
                this.collectRenderable(1, i);
                this.visibleParticlesCount++;
            }
            return;
        }
        const y = ParticleComponent.y;
        const z = ParticleComponent.z;
        const flat = ParticleComponent.flat;
        const viewMode = ParticleComponent.viewMode;

        for (let idx = 0; idx < visibleCount; idx++) {
            const i = visibleData[1 + idx];
            if (renderOnly && renderOnly[i]) continue;
            const isZenithal =
                viewMode &&
                viewMode[i] === CAMERA_TYPES.ZENITHAL &&
                !(flat && flat[i]);
            // Heighted and flat particles sort by their ground row, as a sprite sorts by its feet: a spark in
            // the air is in front of the tree it flies in front of, though it is drawn at y + z. The row is
            // spriteYSortKey's Math.round(y) written as floor(y + 0.5): the same for every float32 y (the sum is
            // exact in double), and Math.round here cost pre-render 10 % with 38 000 particles in view.
            COLLECT_Y[0] = isZenithal ? -z[i] : Math.floor(y[i] + 0.5) * Y_SORT_K + PARTICLE_SORT_BIAS;
            this.collectRenderable(1, i);
            this.visibleParticlesCount++;
        }
    }

    collectVisibleLiquidFun() {
        const lf = this.liquidFun;
        if (!lf) return;
        const count = lf.count[0] | 0;
        if (count <= 0) return;
        const from = 0;
        const to = count;

        const x = lf.x;
        const y = lf.y;
        const bounds = this._frameCameraBoundsValid ? this.calculateCameraBounds() : null;
        if (!bounds) {
            for (let i = from; i < to; i++) {
                COLLECT_Y[0] = y[i] * Y_SORT_K;
                this.collectRenderable(7, i);
                this.visibleParticlesCount++;
            }
            return;
        }

        const camZoom = bounds.zoom;
        const camOffX = bounds.cameraOffsetX;
        const camOffY = bounds.cameraOffsetY;
        const minX = bounds.minX;
        const maxX = bounds.maxX;
        const minY = bounds.minY;
        const maxY = bounds.maxY;
        for (let i = from; i < to; i++) {
            const sx = x[i] * camZoom - camOffX;
            const sy = y[i] * camZoom - camOffY;
            if (sx > minX && sx < maxX && sy > minY && sy < maxY) {
                COLLECT_Y[0] = y[i] * Y_SORT_K;
                this.collectRenderable(7, i);
                this.visibleParticlesCount++;
            }
        }
    }

    /**
     * Entity visibility + collect for the sprite queue, in preRenderCollect.wasm (W4b, close-out group B): every column
     * it reads is in the render-queue memory (with physics, Phase 4, the bodies' published poses there too; with
     * Y-sort, the emit kernel's frame sizes). A frame it cannot take collects no sprite and pre-render says why once
     * (_collectRefused). The JS loops it replaced are tests/reference/preRenderCollectJs.mjs.
     */
    collectVisibleEntities() {
        this._collectSame = false;
        if (this.globalEntityCount === 0 || !SpriteRenderer.active || !this.cameraData || !this.renderQueueEnabled) return;
        if (this._collectWasm === null) {
            this._collectRefused('the render-queue memory has no collect regions');
            return;
        }
        if (!writeCollectColumns(this._collectWasm, this, Transform, SpriteRenderer, Collider)) {
            this._collectRefused('a column it reads is outside the render-queue memory');
            return;
        }
        this._collectVisibleEntitiesWasm();
    }

    /** A frame the collect kernel cannot take: no sprite is collected, the reason said once. */
    _collectRefused(reason) {
        if (this._collectRefusedWarned) return;
        this._collectRefusedWarned = true;
        console.error(`[PRE_RENDER] the collect kernel cannot take the sprites (${reason}): they are not drawn`);
    }

    /**
     * W4b. collectVisibleEntities' walk through preRenderCollect.wasm: the iteration source, camera bounds and
     * turned-camera margins, one call for the walk, and for each sprite it hands back (a layer mask, or a sort line
     * whose frame is not resolved yet) collectRenderable before the walk goes on from the next one, so the
     * collectors fill in the walk's order.
     */
    _collectVisibleEntitiesWasm() {
        const cb = this.calculateCameraBounds();
        if (!cb) return;
        const b = this._collectWasm;
        const spriteEntities = Query.queryActiveEntities(this._querySpriteRenderer || [SpriteRenderer]);
        // E-127: with static scenery, the walk of the moving sprites and the static ones in the cells in view.
        const walked = this._staticSceneryWalk(spriteEntities, cb);
        const walk = walked >= 0 ? this._staticGrid.list : spriteEntities;
        const listed =
            walked >= 0 ? writeCollectList(b, walk, walked) : writeCollectList(b, spriteEntities, spriteEntities.length, true);
        const count = walked >= 0 ? walked : listed > 0 ? listed : this.globalEntityCount;
        const res = b.results;
        res[0] = this._renderableCount;
        res[1] = 0;
        res[2] = 0;
        // DX-ONEPATH: whether a pose the kernel wrote differs from the word it overwrote.
        res[3] = 0;
        const maxItems = this.renderQueueMaxItems;
        // A sprite has no collector key of its own: under Y-sort its sort line (the kernel writes it), else unread (the
        // emit's depth is its zIndex): 0.
        const keyY = 0;
        const zoom = cb.zoom;
        const rot = this._frameCameraRot || 0;
        const turned = rot && !this.skipCull;
        let rc = 0;
        let rs = 0;
        let halfCw = 0;
        let halfCh = 0;
        let limW = 0;
        let limH = 0;
        if (turned) {
            rc = Math.cos(rot);
            rs = Math.sin(rot);
            halfCw = this.canvasWidth * 0.5;
            halfCh = this.canvasHeight * 0.5;
            const marginScale = zoom < 1 ? zoom : 1;
            limW = halfCw + this.canvasWidth * this.cullingRatio * marginScale;
            limH = halfCh + this.canvasHeight * this.cullingRatio * marginScale;
        }
        const mode = b.mode;
        const alpha = this._poseAlpha;
        let visible = 0;
        let from = 0;
        for (;;) {
            const stop = turned
                ? b.collectSpritesTurned(b.tableByte, from, count, maxItems, keyY, zoom, cb.cameraOffsetX,
                    cb.cameraOffsetY, halfCw, halfCh, rc, rs, limW, limH, mode, alpha, Y_SORT_K)
                : b.collectSprites(b.tableByte, from, count, maxItems, this.skipCull ? 1 : 0, keyY, zoom,
                    cb.cameraOffsetX, cb.cameraOffsetY, cb.minX, cb.maxX, cb.minY, cb.maxY, mode, alpha, Y_SORT_K);
            if (stop >= count) break;
            this._renderableCount = res[0];
            this.collectRenderable(0, listed > 0 ? walk[stop] : stop);
            res[0] = this._renderableCount;
            visible++;
            from = stop + 1;
        }
        // DX-ONEPATH: every pose written by the kernel into the queue itself, none of them changed (a sprite the JS collected
        // was not compared).
        this._collectSame = res[3] === 0 && visible === 0 && this._collectPx === this.renderQueueX;
        this._renderableCount = res[0];
        if (res[2]) this._collectorFull();
        this.visibleEntitiesCount += visible + res[1];
        this._collectEntityGlow(Transform.x, Transform.y, zoom, cb.cameraOffsetX,
            cb.cameraOffsetY, cb.minX, cb.maxX, cb.minY, cb.maxY);
    }

    /**
     * E-127. The collect's walk with the static scenery culled by its grid: the published sprite list's moving
     * entities and the static ones in the cells that meet the view (widened by the largest static half extent), in
     * entity order, in this._staticGrid.list. Returns its length, or -1 when the collect walks the list as given
     * (no static types, the cull off, or no published list). The grid is binned again when the static counter moved;
     * the counter is read after the list, so a static entity the list holds was binned.
     */
    _staticSceneryWalk(spriteEntities, cb) {
        const grid = this._staticGrid;
        if (!grid.enabled || this.skipCull || !cb || !spriteEntities || spriteEntities.length === 0) return -1;
        const gen = staticSceneryGen();
        if (gen !== grid.builtGen) {
            grid.build(gen, this.config?.worldWidth || 0, this.config?.worldHeight || 0, Transform.active,
                Transform.x, Transform.y, SpriteRenderer.boundsHalfW, SpriteRenderer.boundsHalfH, SpriteRenderer.anchorX,
                SpriteRenderer.anchorY, Collider.visualRange);
        }
        const zoom = cb.zoom;
        const half = grid.maxHalf;
        const rot = this._frameCameraRot || 0;
        let minX;
        let maxX;
        let minY;
        let maxY;
        if (rot) {
            // The turned camera's test (collectVisibleEntities) in view space, its box turned back into the world.
            const rc = Math.abs(Math.cos(rot));
            const rs = Math.abs(Math.sin(rot));
            const marginScale = zoom < 1 ? zoom : 1;
            const halfCw = this.canvasWidth * 0.5;
            const halfCh = this.canvasHeight * 0.5;
            const w = halfCw + this.canvasWidth * this.cullingRatio * marginScale + half * zoom;
            const h = halfCh + this.canvasHeight * this.cullingRatio * marginScale + half * zoom;
            const cx = (cb.cameraOffsetX + halfCw) / zoom;
            const cy = (cb.cameraOffsetY + halfCh) / zoom;
            const hx = (rc * w + rs * h) / zoom + 1;
            const hy = (rs * w + rc * h) / zoom + 1;
            minX = cx - hx;
            maxX = cx + hx;
            minY = cy - hy;
            maxY = cy + hy;
        } else {
            minX = (cb.minX + cb.cameraOffsetX) / zoom - half - 1;
            maxX = (cb.maxX + cb.cameraOffsetX) / zoom + half + 1;
            minY = (cb.minY + cb.cameraOffsetY) / zoom - half - 1;
            maxY = (cb.maxY + cb.cameraOffsetY) / zoom + half + 1;
        }
        return grid.walk(spriteEntities, spriteEntities.length, minX, minY, maxX, maxY);
    }

    _collectEntityGlow(x, y, camZoom, cameraOffsetX, cameraOffsetY,
        screenMinX, screenMaxX, screenMinY, screenMaxY) {
        const rowsBefore = this._renderableCount;
        this._collectEntityGlowRows(x, y, camZoom, cameraOffsetX, cameraOffsetY,
            screenMinX, screenMaxX, screenMinY, screenMaxY);
        // E-216: the only rows of type 3 the collect makes.
        this._frameGlowRows += this._renderableCount - rowsBefore;
    }

    _collectEntityGlowRows(x, y, camZoom, cameraOffsetX, cameraOffsetY,
        screenMinX, screenMaxX, screenMinY, screenMaxY) {
        this._syncGlowLayer();
        if (this._glowEmit && this._queryLightEmitter && LightEmitter.active && LightEmitter.glow) {
            const lights = Query.queryActiveEntities(this._queryLightEmitter);
            if (lights && lights.length > 0) {
                const leActive = LightEmitter.active;
                const leGlow = LightEmitter.glow;
                const leRadius = LightEmitter.radius;
                const leGlowRadius = LightEmitter.glowRadius;
                // H-19, same hoist as collectVisibleEntities, and worse here:
                // `SpriteRenderer.boundsHalfW?.[i]` was a static property lookup
                // plus an optional chain PER LIGHT, not just a truthiness test.
                const skipCull = this.skipCull;
                const glowHalfW = SpriteRenderer.boundsHalfW;
                const glowHalfH = SpriteRenderer.boundsHalfH;
                const glowOffsetX = LightEmitter.offsetX;
                const glowOffsetY = LightEmitter.offsetY;
                const glowScreenY = LightEmitter.glowOffsetY;
                const glowRotC = Transform.rotC;
                const glowRotS = Transform.rotS;
                for (let li = 0; li < lights.length; li++) {
                    const i = lights[li];
                    if (!leActive[i] || !leGlow[i] || !(leRadius[i] > 0)) continue;
                    if (!skipCull) {
                        const ox = glowOffsetX[i];
                        const oy = glowOffsetY[i];
                        const sx = (x[i] + ox * glowRotC[i] - oy * glowRotS[i]) * camZoom - cameraOffsetX;
                        const sy = (y[i] + ox * glowRotS[i] + oy * glowRotC[i] + (glowScreenY[i] || 0)) * camZoom - cameraOffsetY;
                        // N-150: the halo's own size (it was the sprite's, or the visualRange: a big halo on a small
                        // sprite popped in at the screen's edge), at least the sprite's. DX-GLOWRADIUS: its glowRadius,
                        // or 0.85 of the light's radius.
                        const ownRadius = leGlowRadius[i];
                        // E-547: without one, the compact glow's quad (LIGHT_GLOW_COMPACT_SPAN of the wide one).
                        let halfExtent = ownRadius > 0 ? ownRadius : leRadius[i] * LIGHT_GLOW_EXTENT * LIGHT_GLOW_COMPACT_SPAN;
                        const halfW = glowHalfW ? (glowHalfW[i] ?? 0) : 0;
                        const halfH = glowHalfH ? (glowHalfH[i] ?? 0) : 0;
                        if (halfW > halfExtent) halfExtent = halfW;
                        if (halfH > halfExtent) halfExtent = halfH;
                        const extent = halfExtent * camZoom;
                        if (
                            sx < screenMinX - extent || sx > screenMaxX + extent ||
                            sy < screenMinY - extent || sy > screenMaxY + extent
                        ) continue;
                    }
                    this._storeGlowSortY(i, COLLECT_Y);
                    this.collectRenderable(3, i);
                }
            }
        }
    }

    /** DX-STATICSGEN: the class of entity `e`, by the registered classes' index ranges (a debug warning's subject). */
    _entityClassName(e) {
        const list = this._registeredClassList;
        for (let r = 0; r < list.length; r++) {
            if (e >= list[r].startIndex && e < list[r].endIndex) return list[r].name;
        }
        return 'An entity';
    }

    /**
     * The Adobe characters to draw: on screen by their clip's bounds (the union over its frames, applyClipBounds) at their
     * scale and any rotation (DX-GPUANIM phase 3: the bounds alone, unscaled, culled a character drawn larger while it
     * still showed). Their clips' frames come from their clocks when the emit expands them; nothing advances them here.
     */
    collectVisibleAdobeAnimations() {
        if (this.globalEntityCount === 0 || !this._frameCameraBoundsValid) return;
        // DX-GPUANIM phase 5: Adobe Animate characters, then the .lpc ones (the same root rows, type 6).
        if (AdobeAnimComponent.active) this._collectPieceRoots(AdobeAnimComponent, this._frameAdobeEntities);
        if (LpcAnimComponent.active) this._collectPieceRoots(LpcAnimComponent, this._frameLpcEntities);
    }

    /** A piece component's visible roots (C: AdobeAnimComponent or LpcAnimComponent; entities: its active ones). */
    _collectPieceRoots(C, entities) {
        const cameraBounds = this._cameraBounds;

        const x = Transform.x;
        const y = Transform.y;
        const active = Transform.active;
        const adobeActive = C.active;
        const renderVisible = C.renderVisible;
        const halfW = C.boundsHalfW;
        const halfH = C.boundsHalfH;
        const scaleX = C.scaleX;
        const scaleY = C.scaleY;

        const camZoom = cameraBounds.zoom;
        const cameraOffsetX = cameraBounds.cameraOffsetX;
        const cameraOffsetY = cameraBounds.cameraOffsetY;
        const screenMinX = cameraBounds.minX;
        const screenMaxX = cameraBounds.maxX;
        const screenMinY = cameraBounds.minY;
        const screenMaxY = cameraBounds.maxY;

        const adobeEntities = entities;
        if (!adobeEntities || adobeEntities.length === 0) return;

        for (let idx = 0; idx < adobeEntities.length; idx++) {
            const i = adobeEntities[idx];
            if (!active[i] || !adobeActive[i]) continue;

            if (!this.skipCull) {
                const sx = x[i] * camZoom - cameraOffsetX;
                const sy = y[i] * camZoom - cameraOffsetY;

                // The bounds' radius round the pivot (any rotation) at the larger scale, on screen.
                const hw = halfW[i];
                const hh = halfH[i];
                const sx0 = Math.abs(scaleX[i]);
                const sy0 = Math.abs(scaleY[i]);
                const extent = Math.sqrt(hw * hw + hh * hh) * (sx0 > sy0 ? sx0 : sy0) * camZoom;
                const onScreen =
                    sx >= screenMinX - extent &&
                    sx <= screenMaxX + extent &&
                    sy >= screenMinY - extent &&
                    sy <= screenMaxY + extent;

                if (!onScreen) continue;
            }

            if (renderVisible[i]) {
                this.collectRenderable(6, i);
                this.visibleEntitiesCount++;
            }
        }
    }

    /**
     * Collect visible decorations for render queue.
     * Uses visibleDecorationsData SAB from particle_worker.
     * (Grid membership is maintained for light queries; collect stays on the
     * particle visible list so decoration load matches the linear path.)
     * A world-owned decoration sorts at its y plus its sortOffsetY (0 unless set). An
     * attached one sorts at its parent's own key (N-110: the parent sprite's foot line
     * on the drawn pose, rounded, in its zIndex band), plus its sortOffsetY, so its
     * innerZ orders it against its parent's body. Where it sorts, not where it is drawn
     * or culled.
     */
    collectVisibleDecorations() {
        if (!this.maxDecorations || this.maxDecorations === 0 || !DecorationComponent.active) return;
        if (this._decorationZoomAlpha <= 0) return;

        const visibleData = this._takeVisibleDecorations();
        if (!visibleData) return;

        const visibleCount = visibleData[0];
        // E-520: through the collect kernel where it can take the frame (every column in the render-queue memory) and
        // enough of the pool is world-owned; the loops below otherwise (mostly attached decorations, a scene without the
        // kernel's regions, a test on plain arrays) and as its reference.
        const b = this._collectWasm;
        if (b !== null && visibleCount > 0 && this.renderQueueEnabled && this._decorationKernelPays()
            && writeDecorationCollect(b, this, DecorationComponent, visibleData, visibleCount)) {
            this._collectDecorationsWasm(b, visibleData, visibleCount, Layer.anyYSorting());
            return;
        }
        if (!Layer.anyYSorting()) {
            // A key orders a decoration only in a layer that y-sorts (the emit writes none otherwise): with none this
            // frame they all take one key and none is made, in a loop of its own, as the particles do. N-450: nor a
            // foot (the depth stands each where it is drawn).
            COLLECT_Y[0] = 0;
            COLLECT_FOOT[0] = NaN;
            for (let idx = 0; idx < visibleCount; idx++) {
                this.collectRenderable(2, visibleData[1 + idx]);
                this.visibleDecorationsCount++;
            }
            return;
        }
        const y = DecorationComponent.y;
        const parentEntityIndex = DecorationComponent.parentEntityIndex;
        const innerZ = DecorationComponent.innerZ;
        const sortOffsetY = DecorationComponent.sortOffsetY;
        const tActive = Transform.active;
        const parentKey = PARENT_SORT_KEY;
        // An entity's decorations are spawned together and come in runs: the last parent's key is kept.
        let lastParent = -1;

        for (let idx = 0; idx < visibleCount; idx++) {
            const i = visibleData[1 + idx];
            const p = parentEntityIndex[i];
            let sortY;
            if (p !== this._noParent && tActive[p]) {
                if (p !== lastParent) {
                    this._storeAttachedParentKey(p, parentKey);
                    lastParent = p;
                }
                // The offset as given (rounding it to whole px cost the y-sorted collect 4 to 8 %).
                sortY = parentKey[0] + sortOffsetY[i] * Y_SORT_K + innerZ[i];
                // N-450: its foot for the depth, the parent's line unrounded (the parent's own depth stands on it).
                COLLECT_FOOT[0] = parentKey[1] + sortOffsetY[i];
            } else {
                sortY = (y[i] + sortOffsetY[i]) * Y_SORT_K + innerZ[i];
                COLLECT_FOOT[0] = y[i] + sortOffsetY[i];
            }
            COLLECT_Y[0] = sortY;
            this.collectRenderable(2, i);
            this.visibleDecorationsCount++;
        }
    }

    /**
     * E-520. collectVisibleDecorations through preRenderCollect.wasm (collect_decorations, on the list's copy
     * writeDecorationCollect made): the walk writes the rows of the decorations with no parent that collectRenderable
     * sends to the main collector alone (their layer mask holds no sprite-queue bit but the entities': a spawned one's is
     * that bit), as the loops do (R-1360: a barrio's house faces, whose cost is the count of pieces; the JS loop took
     * ~40 ns each); each one it hands back (attached, or taken by a custom layer) goes through _collectDecorationJs at its
     * place in the walk, so the collectors fill in the list's order. `ySort`: Layer.anyYSorting().
     */
    _collectDecorationsWasm(b, visibleData, count, ySort) {
        const res = b.results;
        const maxItems = this.renderQueueMaxItems;
        const ySortFlag = ySort ? 1 : 0;
        const parent = DecorationComponent.parentEntityIndex;
        const mask = DecorationComponent.layerMask;
        const noParent = this._noParent;
        // The sprite-queue layers that take a decoration elsewhere than the main collector (collectRenderable).
        const elsewhere = (Layer._spriteQueueBits & ~Layer.entitiesMask()) >>> 0;
        // The parent whose key PARENT_SORT_KEY holds, as the loop keeps it (attached decorations come in runs).
        DECO_LAST_PARENT[0] = -1;
        res[2] = 0;
        let from = 0;
        for (;;) {
            res[0] = this._renderableCount;
            const stop = b.collectDecorations(b.tableByte, from, count, maxItems, ySortFlag, Y_SORT_K, noParent, elsewhere);
            this._renderableCount = res[0];
            if (stop >= count) break;
            // The run handed back, here: an entity's attached decorations come together (it spawned them so), and a
            // call into the kernel for each cost the y-sorted microbench what the kernel saved on the others.
            let k = stop;
            let i = visibleData[1 + k];
            do {
                this._collectDecorationJs(i, ySort);
                k++;
                if (k >= count) break;
                i = visibleData[1 + k];
            } while (parent[i] !== noParent || (mask[i] & elsewhere) !== 0);
            from = k;
            if (from >= count) break;
        }
        if (res[2] !== 0) this._collectorFull();
        this.visibleDecorationsCount += count;
    }

    /**
     * E-520. Whether the decoration collect kernel can take enough of the pool to pay for the list's copy and its
     * hand-backs: a quarter of the active decorations or more world-owned (from the pool's attached count, kept as they
     * spawn and go), or the count unknown. Below that the loops run alone, as they did before the kernel.
     */
    _decorationKernelPays() {
        const attached = DecorationPool.attachedCount();
        if (attached <= 0) return true;
        const active = DecorationPool.getActiveCount();
        return (active - attached) * 4 >= active;
    }

    /** E-520. A decoration the kernel handed back (attached, or a custom layer's), collected as the loops collect it. */
    _collectDecorationJs(i, ySort) {
        if (!ySort) {
            COLLECT_Y[0] = 0;
            COLLECT_FOOT[0] = NaN;
            this.collectRenderable(2, i);
            return;
        }
        const p = DecorationComponent.parentEntityIndex[i];
        const sortOffsetY = DecorationComponent.sortOffsetY[i];
        if (p !== this._noParent && Transform.active[p]) {
            if (p !== DECO_LAST_PARENT[0]) {
                this._storeAttachedParentKey(p, PARENT_SORT_KEY);
                DECO_LAST_PARENT[0] = p;
            }
            COLLECT_Y[0] = PARENT_SORT_KEY[0] + sortOffsetY * Y_SORT_K + DecorationComponent.innerZ[i];
            COLLECT_FOOT[0] = PARENT_SORT_KEY[1] + sortOffsetY;
        } else {
            const y = DecorationComponent.y[i];
            COLLECT_Y[0] = (y + sortOffsetY) * Y_SORT_K + DecorationComponent.innerZ[i];
            COLLECT_FOOT[0] = y + sortOffsetY;
        }
        this.collectRenderable(2, i);
    }

    /**
     * N-112. The visible decoration list to collect: the copy the particle worker published last, held until the
     * next take, so the particle worker writes the next lists elsewhere; the one list it was handed when nothing is
     * published (a kernel or a test).
     */
    _takeVisibleDecorations() {
        const ctl = this.visibleDecorationsCtl;
        if (ctl.length === 0) return this.visibleDecorationsData;
        return this.visibleDecorationsCopies[takePublishedList(ctl)];
    }

    /** N-113. The visible particle list to collect, as _takeVisibleDecorations takes the decorations'. */
    _takeVisibleParticles() {
        const ctl = this.visibleParticlesCtl;
        if (ctl.length === 0) return this.visibleParticlesData;
        return this.visibleParticlesCopies[takePublishedList(ctl)];
    }

    /** N-112. The visible bullet list to collect, as _takeVisibleDecorations takes the decorations'. */
    _takeVisibleBullets() {
        const ctl = this.visibleBulletsCtl;
        if (ctl.length === 0) return this.visibleBulletsData;
        return this.visibleBulletsCopies[takePublishedList(ctl)];
    }

    /**
     * DX-GLOWRADIUS: the key a light's halo sorts at, into out[0]: right after its entity's sprite, on that sprite's sort
     * line (_storeEntitySortY on the drawn pose: its picture's bottom edge when it is not feet-anchored, so a lamp whose
     * anchor sits above its foot no longer draws over its own halo), or the drawn y rounded when it has no sprite, plus
     * the glow's bias. The zIndex band is the emit's (order_key), as for the sprite.
     */
    _storeGlowSortY(i, out) {
        const pose = this._displayPoseOut;
        this._displayPose(i, pose);
        const sr = SpriteRenderer;
        if (sr.active && sr.active[i]) this._storeEntitySortY(0, i, pose, out, 0);
        else out[0] = spriteYSortKey(pose[1], Y_SORT_K);
        out[0] += ENTITY_GLOW_SORT_BIAS;
    }

    /**
     * N-110. The key the parent of an attached decoration sorts at, into out[0]: the one its sprite gets
     * (_storeEntitySortY on the drawn pose, the foot line rounded to a pixel) in its zIndex band (_orderKey's), or
     * its drawn y rounded when it has no sprite, as an Adobe root's line is. N-450: out[1], that line unrounded
     * (_storeEntitySortLine), the foot the depth stands its decorations on.
     */
    _storeAttachedParentKey(p, out) {
        const pose = this._displayPoseOut;
        this._displayPose(p, pose);
        const sr = SpriteRenderer;
        if (sr.active && sr.active[p]) this._storeEntitySortLine(p, pose, out, 1);
        else out[1] = pose[1];
        out[0] = spriteYSortKey(out[1], Y_SORT_K);
        const z = sr.zIndex ? sr.zIndex[p] | 0 : 0;
        if (z !== 0) out[0] += z * this._zBand;
    }

    /**
     * Collect visible bullets for render queue
     * Uses visibleBulletsData SAB populated by particle_worker
     */
    collectVisibleBullets() {
        if (!this.maxBullets || this.maxBullets === 0 || !BulletComponent.active) return;

        // collectRenderable queues nothing then.
        if (!this.renderQueueEnabled) return;

        const visibleData = this._takeVisibleBullets();
        if (!visibleData) return;

        const visibleCount = visibleData[0];
        const y = BulletComponent.y;
        const trailWidth = BulletComponent.trailWidth;
        const active = BulletComponent.active;
        // E-137. A bullet whose mask is none or the entities layer's bit alone (the pool's default,
        // Layer.resolveSubscriptions) goes to the main collector, its rows (and its trail's) written here as
        // _writeRenderable writes them, without collectRenderable's dispatch and bit scan (E-98c and E-98e for
        // sprites); other masks take that path. `n` is the collector's count, synced around that call and after
        // the loop. The last key goes back to COLLECT_Y, where the loop left it before: computed once after the loop
        // from the last bullet's index (E-284: a double carried from one bullet to the next was a heap number each).
        const layerMask = BulletComponent.layerMask || null;
        const entitiesBit = Layer.entitiesId != null ? Layer.entitiesMask() : 0;
        const rY = this._renderableY;
        const rType = this._renderableType;
        const rIndex = this._renderableIndex;
        const maxItems = this.renderQueueMaxItems;
        let n = this._renderableCount;
        let last = -1;

        for (let idx = 0; idx < visibleCount; idx++) {
            const i = visibleData[1 + idx];
            if (!active[i]) continue;
            const key = y[i] * Y_SORT_K;
            const trail = trailWidth[i] > 0;
            last = i;
            const mask = layerMask === null ? 0 : layerMask[i];
            if (mask === 0 || mask === entitiesBit) {
                if (n < maxItems) {
                    rY[n] = key;
                    rType[n] = 4;
                    rIndex[n] = i;
                    n++;
                } else {
                    this._collectorFull();
                }
                if (trail) {
                    if (n < maxItems) {
                        rY[n] = key - 1;
                        rType[n] = 5;
                        rIndex[n] = i;
                        n++;
                    } else {
                        this._collectorFull();
                    }
                }
            } else {
                this._renderableCount = n;
                COLLECT_Y[0] = key;
                this.collectRenderable(4, i);
                if (trail) {
                    COLLECT_Y[0] = key - 1;
                    this.collectRenderable(5, i);
                }
                n = this._renderableCount;
            }
        }
        this._renderableCount = n;
        if (last >= 0) {
            const key = y[last] * Y_SORT_K;
            COLLECT_Y[0] = trailWidth[last] > 0 ? key - 1 : key;
        }
    }

    _entityYSort() {
        return !!(Layer._ySorting && Layer.entitiesId != null && Layer._ySorting[Layer.entitiesId]);
    }

    _queueHasOrder() {
        return this._entityYSort() || SpriteRenderer.zIndexUsers() > 0;
    }

    _orderKey(type, idx, yKey, ySort) {
        let z = 0;
        if ((type === 0 || type === 3 || type === 6) && SpriteRenderer.zIndex) {
            z = SpriteRenderer.zIndex[idx] | 0;
        }
        return orderSortKey(yKey, z, ySort, this._zBand);
    }

    /**
     * Collect a visible renderable for the render queue, its sort key in COLLECT_Y[0].
     * layerMask bits route to each sprite-queue layer. Density bits are splat, not queued.
     */
    collectRenderable(type, index) {
        if (!this.renderQueueEnabled) return;

        let mask = 0;
        if (type === 0) mask = SpriteRenderer.layerMask ? SpriteRenderer.layerMask[index] | 0 : 0;
        else if (type === 1) mask = ParticleComponent.layerMask ? ParticleComponent.layerMask[index] | 0 : 0;
        else if (type === 7) mask = this.liquidFun?.layerMask?.[index] | 0;
        else if (type === 2) mask = DecorationComponent.layerMask ? DecorationComponent.layerMask[index] | 0 : 0;
        else if (type === 3) {
            const g = LightEmitter.glowLayerId[index] | 0;
            if (g) mask = 1 << g;
            else mask = SpriteRenderer.layerMask ? SpriteRenderer.layerMask[index] | 0 : 0;
        } else if (type === 4 || type === 5) {
            mask = BulletComponent.layerMask ? BulletComponent.layerMask[index] | 0 : 0;
        } else if (type === 6) {
            const P = LpcAnimComponent.active && LpcAnimComponent.active[index] ? LpcAnimComponent : AdobeAnimComponent;
            mask = P.layerMask ? P.layerMask[index] | 0 : 0;
        }

        const isParticle = type === 1 || type === 7;
        if (!mask) {
            if (isParticle) return;
            mask = Layer.entitiesMask();
        }

        // Bit-scan only the sprite-queue bits (precomputed; density/compute-only bits
        // in `mask` are never set here) — popcount(mask) iterations, no per-bit
        // Layer method calls, instead of looping 0..Layer.count every renderable.
        let wroteSprite = false;
        let bits = mask & Layer._spriteQueueBits;
        while (bits) {
            const lsb = bits & -bits;
            const layerId = 31 - Math.clz32(lsb);
            this._writeRenderable(type, index, layerId);
            wroteSprite = true;
            bits ^= lsb;
        }
        if (!wroteSprite && !isParticle) {
            this._writeRenderable(type, index, Layer.entitiesId);
        }
    }

    /**
     * E-98d. An Adobe root is the only row the emit expands into several; without one, the emit
     * writes queue row i from collector row i, so the collect can write poses there directly.
     */
    /**
     * N-138. The pose each sprite whose entity has a mesh was collected at, into this queue buffer's list: Pixi fills the
     * mesh at it, so a volume shadow follows its sprite. Read before the emit, which writes the queue columns the
     * collect poses may share.
     */
    _writeMeshPoses(from) {
        const list = this._meshPoseLists[this._queueBuf];
        if (!list) return;
        if (!MeshRenderer.active || !this._renderableType) {
            list.count[0] = 0;
            return;
        }
        writeMeshPoseList(list, from, this._renderableCount, this._renderableType, this._renderableIndex,
            MeshRenderer.active, this._collectPx, this._collectPy, this._collectRotC, this._collectRotS);
    }

    _bindCollectPoses() {
        // Poses straight into the queue's pose columns only in a frame without piece roots (Adobe's or, DX-GPUANIM phase 5,
        // the .lpc characters'): a root's pieces write those columns past its row, over the poses of the roots after it.
        const adobe = this._frameAdobeEntities;
        const lpc = this._frameLpcEntities;
        const inQueue = (adobe === null || adobe.length === 0) && (lpc === null || lpc.length === 0)
            && this._renderablePx !== null && this.renderQueueX.length >= this._renderablePx.length;
        this._collectPx = inQueue ? this.renderQueueX : (this._renderablePx || EMPTY_F32);
        this._collectPy = inQueue ? this.renderQueueY : (this._renderablePy || EMPTY_F32);
        this._collectRotC = inQueue ? this.renderQueueRotC : (this._renderableRotC || EMPTY_F32);
        this._collectRotS = inQueue ? this.renderQueueRotS : (this._renderableRotS || EMPTY_F32);
    }

    /**
     * Sort key for a sprite (type 0) or an Adobe root (type 6), into dst[at].
     * The Y-sort line is the sprite's bottom edge, not the pose; the rotation half
     * of that lives in spriteSortFootY so there is one definition of it. An Adobe
     * root has no sprite frame, so its line is the pose: the sprite path would
     * miss the feet fast path on its zero anchors and resolve a texture it does
     * not have, every frame, to get the same pose y.
     * It stores the key instead of returning it. Inlined into collectVisibleEntities
     * the budget runs out, the sort-line helper stayed a call, and its returned
     * double was boxed: a heap number per drawn entity per frame (E-66).
     */
    _storeEntitySortY(type, index, pose, dst, at) {
        let y = pose[1];
        if (type !== 6) {
            const src = this._spriteSortSrc();
            // The helper's own fast path, before the frame lookup: feet-anchored
            // sprites are the common case and never need the texture resolved.
            if (!(src.anchorX[index] === 0.5 && src.anchorY[index] === 1.0)) {
                const textureId = this._entityTextureIdOrResolve(index);
                let w = 0;
                let h = 0;
                if (textureId !== INVALID_TEXTURE_ID && this.frameWidth && this.frameHeight) {
                    w = this.frameWidth[textureId] || 0;
                    h = this.frameHeight[textureId] || 0;
                }
                y = spriteSortFootY(src, index, y, pose[2], pose[3], w, h);
            }
        }
        dst[at] = spriteYSortKey(y, Y_SORT_K);
    }

    /**
     * N-450: _storeEntitySortY's line for a sprite (type 0) before its rounding, into dst[at]: the pose's y, or its
     * picture's lower edge when it is not feet-anchored (spriteSortFootY).
     */
    _storeEntitySortLine(index, pose, dst, at) {
        let y = pose[1];
        const src = this._spriteSortSrc();
        if (!(src.anchorX[index] === 0.5 && src.anchorY[index] === 1.0)) {
            const textureId = this._entityTextureIdOrResolve(index);
            let w = 0;
            let h = 0;
            if (textureId !== INVALID_TEXTURE_ID && this.frameWidth && this.frameHeight) {
                w = this.frameWidth[textureId] || 0;
                h = this.frameHeight[textureId] || 0;
            }
            y = spriteSortFootY(src, index, y, pose[2], pose[3], w, h);
        }
        dst[at] = y;
    }

    /**
     * Component arrays the sort line reads, bound once. Rebuilt never: these
     * are the worker's own SoA views for its lifetime.
     */
    _spriteSortSrc() {
        let src = this._spriteSortArrays;
        if (src) return src;
        src = this._spriteSortArrays = {};
        src.anchorX = SpriteRenderer.anchorX;
        src.anchorY = SpriteRenderer.anchorY;
        src.scaleX = SpriteRenderer.scaleX;
        src.scaleY = SpriteRenderer.scaleY;
        src.inheritRotation = SpriteRenderer.inheritTransformRotation;
        src.spriteRotC = SpriteRenderer.spriteRotC;
        src.spriteRotS = SpriteRenderer.spriteRotS;
        return src;
    }

    /** Warns once that the main collector is full. */
    _collectorFull() {
        if (this._renderQueueOverflowWarned) return;
        this._renderQueueOverflowWarned = true;
        console.warn(`[PRE_RENDER] Main render queue collector full (max ${this.renderQueueMaxItems}). Increase renderer.maxVisibleRenderables.`);
    }

    /** One renderable into the main collector or a custom layer's; its sort key is COLLECT_Y[0]. */
    _writeRenderable(type, index, layerId) {
        const y = COLLECT_Y[0];
        if (this._customLayerCollectors && layerId !== Layer.entitiesId) {
            const collector = this._customLayerCollectors[layerId];
            if (collector) {
                if (collector.count < collector.maxItems) {
                    const wi = collector.count;
                    collector.y[wi] = y;
                    // The pose the emit reads, as the entities' collector stashes it (E-98d). A sprite's sort line
                    // only where the layer is Y-sorted (E-98); an Adobe root's key also goes to its pieces' sortKey
                    // column, so it is always computed.
                    if (type === 0 || type === 6) {
                        const pose = this._displayPoseOut;
                        this._displayPose(index, pose);
                        collector.stashX[wi] = pose[0];
                        collector.stashY[wi] = pose[1];
                        collector.stashRotC[wi] = pose[2];
                        collector.stashRotS[wi] = pose[3];
                        if (type === 6 || (Layer._ySorting && Layer._ySorting[layerId])) {
                            this._storeEntitySortY(type, index, pose, collector.y, wi);
                        }
                    } else if (type === 2) {
                        const pose = this._displayPoseOut;
                        this._decorationWorldXY(index, pose);
                        collector.stashX[wi] = pose[0];
                        collector.stashY[wi] = pose[1];
                        collector.stashRotC[wi] = DecorationComponent.rotC[index];
                        collector.stashRotS[wi] = DecorationComponent.rotS[index];
                        DecorationComponent.depthFootDy[index] = COLLECT_FOOT[0] - pose[1];
                    }
                    collector.type[wi] = type;
                    collector.index[wi] = index;
                    collector.count = wi + 1;
                } else if (!collector._overflowWarned) {
                    collector._overflowWarned = true;
                    console.warn(`[PRE_RENDER] Layer ${Layer.getName(layerId)} render queue full (max ${collector.maxItems}). Increase maxItems in scene config.`);
                }
            }
            return;
        }

        if (this._renderableCount >= this.renderQueueMaxItems) {
            this._collectorFull();
            return;
        }
        const writeIdx = this._renderableCount;
        this._renderableY[writeIdx] = y;
        this._renderableType[writeIdx] = type;
        this._renderableIndex[writeIdx] = index;
        if (type === 0 || type === 6) {
            const pose = this._displayPoseOut;
            this._displayPose(index, pose);
            this._collectPx[writeIdx] = pose[0];
            this._collectPy[writeIdx] = pose[1];
            this._collectRotC[writeIdx] = pose[2];
            this._collectRotS[writeIdx] = pose[3];
            // Drawn Y, whole pixels. A raw pose[1] key changes bits on a
            // fraction of a pixel and the painter swaps two sprites that
            // did not cross. Read only under Y-sort (E-98), and by an Adobe root's pieces.
            if (type === 6 || this._entitySortY) {
                this._storeEntitySortY(type, index, pose, this._renderableY, writeIdx);
            }
        } else if (type === 2) {
            const pose = this._displayPoseOut;
            this._decorationWorldXY(index, pose);
            this._collectPx[writeIdx] = pose[0];
            this._collectPy[writeIdx] = pose[1];
            this._collectRotC[writeIdx] = DecorationComponent.rotC[index];
            this._collectRotS[writeIdx] = DecorationComponent.rotS[index];
            // N-450: the painter's foot, from where it is drawn (the depth programs stand it there).
            DecorationComponent.depthFootDy[index] = COLLECT_FOOT[0] - pose[1];
        }
        this._renderableCount = writeIdx + 1;
    }

    /**
     * Latch latest published physics pose buffer. Consume like pixi (store consumedFrame).
     */
    _latchPose() {
        super._latchPose(true);
        this._rbActive = RigidBody.active;
        this._updatePoseTiming();
        this._latchLiquidFunPrevPose();
    }

    /**
     * On each new physics publish: `_prevLf*` is the previous snapshot;
     * then snapshot current HEAP x/y for the next transition.
     * Shrinking count (zombie compaction) clears prev (index reshuffle).
     */
    _latchLiquidFunPrevPose() {
        const lf = this.liquidFun;
        if (!lf?.x || !lf?.count) return;
        if (!this.interpolatePhysicsPose) return;
        const ready = this.poseSync ? Atomics.load(this.poseSync, 0) : 0;
        if (ready === this._lfPoseReadyFrame) return;

        const n = lf.count[0] | 0;
        const maxN = this.liquidFunMaxCount | 0;
        if (!this._lfSnapX || this._lfSnapX.length < maxN) {
            this._lfSnapX = new Float32Array(maxN);
            this._lfSnapY = new Float32Array(maxN);
        }
        // In the render-queue memory when it has their region (bound with the emit kernel), where it reads them.
        if (!this._prevLfX || this._prevLfX.length < maxN) {
            this._prevLfX = new Float32Array(maxN);
            this._prevLfY = new Float32Array(maxN);
        }

        const shrinking = n < (this._lfSnapCount | 0);
        this._lfPoseReadyFrame = ready;

        if (shrinking || n <= 0 || !this._lfSnapValid) {
            this._prevLfCount = 0;
        } else {
            this._prevLfX.set(this._lfSnapX.subarray(0, this._lfSnapCount));
            this._prevLfY.set(this._lfSnapY.subarray(0, this._lfSnapCount));
            this._prevLfCount = this._lfSnapCount;
        }

        if (n > 0) {
            this._lfSnapX.set(lf.x.subarray(0, n));
            this._lfSnapY.set(lf.y.subarray(0, n));
            this._lfSnapCount = n;
            this._lfSnapValid = true;
        } else {
            this._lfSnapCount = 0;
            this._lfSnapValid = false;
        }
    }

    handleCustomMessage(data) {
        super.handleCustomMessage(data);
        if (
            (data?.msg === 'box2dReady' || data?.msg === 'liquidFunHeap') &&
            data.liquidFunHeap &&
            this.liquidFun
        ) {
            const v = LiquidFun.getViews();
            if (v?.x) {
                this.liquidFun.count = v.count;
                this.liquidFun.x = v.x;
                this.liquidFun.y = v.y;
                if (v.alpha) this.liquidFun.alpha = v.alpha;
            }
            if (data.msg === 'liquidFunHeap') {
                this._lfSnapValid = false;
                this._lfSnapCount = 0;
                this._prevLfCount = 0;
            }
        } else if (data?.msg === 'liquidFunCleared') {
            this._lfSnapValid = false;
            this._lfSnapCount = 0;
            this._prevLfCount = 0;
        }
    }

    /**
     * Self-measured physics-step timing for preRender.interpolation - no need
     * to know the configured physics.fixedFps, self-calibrates from observed
     * readyFrame transitions. Computed once per tick, not per entity.
     */
    _updatePoseTiming() {
        if (!this.interpolatePhysicsPose) return;
        if (!this.poseSync) return;
        const ready = Atomics.load(this.poseSync, 0);
        const now = performance.now();
        if (ready !== this._poseLastSeenReadyFrame) {
            if (this._poseLastSeenReadyFrame > 0) {
                const gap = now - this._poseLastChangeWallClock;
                if (gap > 0) {
                    this._poseMeasuredIntervalMs = this._poseMeasuredIntervalMs
                        ? this._poseMeasuredIntervalMs * 0.8 + gap * 0.2
                        : gap;
                }
            }
            this._poseLastSeenReadyFrame = ready;
            this._poseLastChangeWallClock = now;
        }
        const elapsedMs = now - this._poseLastChangeWallClock;
        this._poseAlpha = this._poseMeasuredIntervalMs > 0 ? Math.min(1, elapsedMs / this._poseMeasuredIntervalMs) : 1;
    }

    /**
     * Display pose: published post-step snapshot when latched, else Transform (boot).
     * Writes [x, y, rotC, rotS] into the caller's `out` (no alloc). Applies preRender.interpolation
     * (mode 'interpolate' | 'off') when a published pose is available.
     * @param {number} idx
     * @param {Float64Array} out [x, y, rotC, rotS]
     */
    _displayPose(idx, out) {
        const poseX = this._poseX;
        const rb = this._rbActive;
        const poseRotC = this._poseRotC;
        const poseRotS = this._poseRotS;
        const live = poseX && rb && rb[idx] && poseRotationLive(poseRotC ? poseRotC[idx] : 0, poseRotS ? poseRotS[idx] : 0);
        if (live) {
            const prevPoseX = this._prevPoseX;
            const prevPoseRotC = this._prevPoseRotC;
            const prevPoseRotS = this._prevPoseRotS;
            if (
                this.interpolatePhysicsPose &&
                prevPoseX &&
                poseRotationLive(prevPoseRotC ? prevPoseRotC[idx] : 0, prevPoseRotS ? prevPoseRotS[idx] : 0)
            ) {
                const alpha = this._poseAlpha;
                const px = prevPoseX[idx];
                const py = this._prevPoseY[idx];
                out[0] = px + (poseX[idx] - px) * alpha;
                out[1] = py + (this._poseY[idx] - py) * alpha;
                const pc = prevPoseRotC[idx];
                const ps = prevPoseRotS[idx];
                const c = poseRotC[idx];
                const s = poseRotS[idx];
                if (pc === c && ps === s) {
                    // Rotation unchanged this interval (fixedRotation bodies,
                    // or a rotating body momentarily still) - any alpha blend
                    // is exactly this same value, already unit length. Skip
                    // the lerp+renormalize below entirely (exact, not lossy).
                    out[2] = c;
                    out[3] = s;
                    return;
                }
                const rc = pc + (c - pc) * alpha;
                const rs = ps + (s - ps) * alpha;
                // Renormalize the lerped unit complex number (rotC,rotS) - plain
                // sqrt, not Math.hypot (its overflow/underflow guard is wasted
                // cost here; c,s are always small, bounded values).
                const len = Math.sqrt(rc * rc + rs * rs) || 1;
                out[2] = rc / len;
                out[3] = rs / len;
                return;
            }
            out[0] = poseX[idx];
            out[1] = this._poseY[idx];
            out[2] = poseRotC[idx];
            out[3] = poseRotS[idx];
            return;
        }
        // DX-PARENT: a child where its parent is drawn (_composeChildren), not its live pose. A body is never a child.
        if (this._childMark[idx] === 1) {
            const cp = this._childPose;
            const at = idx * 4;
            out[0] = cp[at];
            out[1] = cp[at + 1];
            out[2] = cp[at + 2];
            out[3] = cp[at + 3];
            return;
        }
        out[0] = Transform.x[idx];
        out[1] = Transform.y[idx];
        const rotC = Transform.rotC;
        const rotS = Transform.rotS;
        out[2] = rotC && rotC[idx] !== undefined ? rotC[idx] : 1;
        out[3] = rotS ? (rotS[idx] || 0) : 0;
    }

    /**
     * DX-PARENT: each child physics publishes (Transform.childList, read under its seqlock) composed from its parent's
     * drawn pose (_displayPose: the latched pose, interpolated under preRender.interpolation) in a pass of its own, so
     * _displayPose gives a child that pose rather than its live Transform, which physics composed from the parent's
     * pose after its step (the same one while the frame chain holds and nothing interpolates). With no link, a word
     * read. A list physics rewrites meanwhile: the children are drawn at their live pose this frame.
     */
    _composeChildren() {
        const words = Transform.links;
        const seq = Atomics.load(words, LINK_LIST_SEQ);
        const count = (seq & 1) === 0 ? Atomics.load(words, LINK_LIST_COUNT) : 0;
        const marked = this._childMarkedCount;
        if (count === 0 && marked === 0) return;
        const mark = this._childMark;
        const markedList = this._childMarked;
        for (let k = 0; k < marked; k++) mark[markedList[k]] = 0;
        this._childMarkedCount = 0;
        if (count === 0) return;
        const n = mark.length;
        if (this._childPose.length !== n * 4) {
            this._childPose = new Float64Array(n * 4);
            this._childTurn = new Float64Array(n * 3).fill(NaN);
            this._childMarked = new Int32Array(n);
        }
        const list = Transform.childList;
        const parent = Transform.parent;
        const active = Transform.active;
        const localX = Transform.localX;
        const localY = Transform.localY;
        const localRot = Transform.localRotation;
        const cp = this._childPose;
        const turn = this._childTurn;
        const out = this._childMarked;
        const pose = this._childParentPose;
        const none = entityIdNone;
        const end = count < list.length ? count : list.length;
        let m = 0;
        for (let k = 0; k < end; k++) {
            const c = list[k];
            if (!(c >= 0 && c < n)) continue;
            const p = parent[c];
            if (!(p < none) || active[c] !== 1 || active[p] !== 1) continue;
            this._displayPose(p, pose);
            const t = c * 3;
            const lr = localRot[c];
            if (lr !== turn[t]) {
                turn[t] = lr;
                turn[t + 1] = Math.cos(lr);
                turn[t + 2] = Math.sin(lr);
            }
            const pc = pose[2];
            const ps = pose[3];
            const lx = localX[c];
            const ly = localY[c];
            const lc = turn[t + 1];
            const ls = turn[t + 2];
            const at = c * 4;
            cp[at] = pose[0] + pc * lx - ps * ly;
            cp[at + 1] = pose[1] + ps * lx + pc * ly;
            cp[at + 2] = pc * lc - ps * ls;
            cp[at + 3] = ps * lc + pc * ls;
            mark[c] = 1;
            out[m++] = c;
        }
        this._childMarkedCount = m;
        memoryFence();
        if (Atomics.load(words, LINK_LIST_SEQ) === seq) return;
        for (let k = 0; k < m; k++) mark[out[k]] = 0;
        this._childMarkedCount = 0;
    }

    /**
     * World xy for a decoration slot. Parented: compose from parent published pose + local.
     * Writes x/y into out; facing left to DecorationComponent.rotC/rotS by caller.
     */
    _decorationWorldXY(decoIdx, out) {
        const p = DecorationComponent.parentEntityIndex[decoIdx];
        const ox = DecorationComponent.offsetX[decoIdx];
        const oy = DecorationComponent.offsetY[decoIdx];
        if (p !== this._noParent && Transform.active?.[p]) {
            this._displayPose(p, out);
            const lx = DecorationComponent.localX[decoIdx];
            const ly = DecorationComponent.localY[decoIdx];
            if (DecorationComponent.inheritParentRotation[decoIdx]) {
                const c = out[2];
                const s = out[3];
                out[0] += c * lx - s * ly + ox;
                out[1] += s * lx + c * ly + oy;
            } else {
                out[0] += lx + ox;
                out[1] += ly + oy;
            }
            return;
        }
        out[0] = DecorationComponent.x[decoIdx] + ox;
        out[1] = DecorationComponent.y[decoIdx] + oy;
    }

    /**
     * lightGlow 'sorted' does not register lightGlows. Glows stay in the entity queue.
     * Add mode: a hidden lightGlows layer skips the collect.
     */
    _syncGlowLayer() {
        const sprite = (this.config.lighting?.lightGlow ?? LIGHTING_DEFAULTS.lightGlow) === 'sorted';
        this._lightGlowAsSprite = sprite;
        this._glowEmit = true;
        this._glowLayerAlpha = 1;
        if (sprite) return;
        const layer = Layer.get('lightGlows');
        if (layer && !layer.visible) this._glowEmit = false;
    }

    buildRenderQueue(deltaTime) {
        this._syncGlowLayer();
        this._queuePresorted = false;
        if (!this.renderQueueEnabled || this._renderableCount === 0) {
            if (this.renderQueueCount) this.renderQueueCount[0] = 0;
            this._lastCollectCount = 0;
            this._lastEmitCount = 0;
            return;
        }

        const count = this._renderableCount;
        this._collectedRows = count;
        const hasOrder = this._queueHasOrder();
        this._queuePresorted = hasOrder && this._presortCollector(count, this._entityYSort());
        this._emitPresorted = this._queuePresorted;
        // DX-STATICSGEN (debug checks): sprite statics changed without their marks, read before the emit takes the marks.
        const checkRows = count < this.renderQueueMaxItems ? count : this.renderQueueMaxItems;
        if (this._staticsCheck) staticsBeforeEmit(SpriteRenderer, this._renderableType, this._renderableIndex, checkRows, this._entityClassNameOf);
        const writeCount = this.emitSpriteQueue(deltaTime, this._fillEmitSource(
            count,
            this.renderQueueMaxItems,
            this._renderableY,
            this._renderableType,
            this._renderableIndex,
            this._collectPx,
            this._collectPy,
            this._collectRotC,
            this._collectRotS,
            true,
            hasOrder,
            hasOrder && this._entityYSort()
        ));
        this._emitPresorted = false;
        if (this._staticsCheck) staticsAfterEmit(SpriteRenderer, this._renderableType, this._renderableIndex, checkRows, this.globalEntityCount);
        this.renderQueueCount[0] = writeCount;
        this._emitWriteCount = writeCount;
        // DX-GBUF: where Pixi packs the sprites of a scene that does not key its frames, the rows' entities for its
        // G-buffer words, in the key column the emit leaves unwritten there (a keyed scene's emit writes them).
        if (this._gbufOn && !this._keyedFrames && this._packGpuSpritesOn !== PACK_GPU_SPRITES_PRERENDER) {
            this._writeGbufKeys(writeCount === count ? writeCount : 0);
        }
        this._lastCollectCount = count;
        this._lastEmitCount = writeCount;
        this._renderableCount = 0;
    }

    /**
     * DX-GBUF: the main queue's key column as a keyed scene's emit writes it (E-177), for Pixi's G-buffer words: a sprite
     * row's entity, KEY_NONE for any other row. Rows past `rows` (a frame whose Adobe roots expanded matches no row to its
     * entity) read KEY_NONE: their sprites are lit as they always were.
     */
    _writeGbufKeys(rows) {
        const keys = this.renderQueueKey;
        const n = Math.min(this.renderQueueCount[0] | 0, keys.length);
        const types = this._renderableType;
        const entities = this._renderableIndex;
        const r = rows < n ? rows : n;
        for (let i = 0; i < r; i++) keys[i] = types[i] === 0 ? entities[i] : 0xffffffff;
        if (r < n) keys.fill(0xffffffff, r, n);
    }

    /**
     * E-138. Sort the collector by the keys the emit will write, before the emit, when last frame's emit wrote at
     * least twice the rows it was given (Adobe Animate roots expand into their pieces): the painter would sort the
     * queue's runs and the pack scatter its rows to their painter slots, a random write per run. A stable sort of
     * the collector expanded in place is a stable sort of the queue (a root's pieces are consecutive under its key),
     * so the queue comes out in that order and _packGpuSprites packs it as it is (GPU_FLAG_SORTED, no painter).
     * Equal keys keep the collector's order, as the painter's full sort keeps the queue's (its reinsert of moved
     * keys, which this frame skips, puts them after the unmoved ones). Only where the painter is pre-render's, no
     * sun casters are packed (they are listed in queue order) and the queue did not fill (which rows are cut
     * would change). The poses are in the stash then (E-98d); the collector's columns are permuted in place.
     * @returns {boolean} whether the collector was sorted
     */
    _presortCollector(count, ySort) {
        const last = this._lastCollectCount;
        const wrote = this._lastEmitCount;
        if (count < 2 || last <= 0 || wrote < 2 * last || wrote >= this.renderQueueMaxItems) return false;
        if (!this.renderQueueSortKey || !this._gpuPainter || !this._allowGpuPainter()) return false;
        // The keys and the order are regions of the render-queue memory, where the painter kernel sorts them.
        if (this._presortOrder.length < count || this._presortOrder.buffer !== this._gpuPainter.kernel.buffer) return false;
        if (this.shadowsEnabled && this.gpuQueueCaps && this.gpuQueueCaps.maxSun > 0) return false;
        const px = this._collectPx;
        if (px === this.renderQueueX || px.length < count) return false;
        this._sortCollectorByKey(count, ySort);
        return true;
    }

    /** E-138. The collector's rows and their poses in the stash, stably sorted by the key the emit writes for them. */
    _sortCollectorByKey(count, ySort) {
        // The keys and the order are regions of the render-queue memory (bound at init, _presortCollector checks),
        // where pre-render's painter kernel sorts them; the permutation's scratch is pre-render's own.
        if (this._presortF32.length < count) {
            const n = this.renderQueueMaxItems;
            this._presortF32 = new Float32Array(n);
            this._presortU8 = new Uint8Array(n);
            this._presortI32 = new Int32Array(n);
        }
        const keys = this._presortKeys;
        const order = this._presortOrder;
        const cY = this._renderableY;
        const cType = this._renderableType;
        const cIndex = this._renderableIndex;
        // The key emitSpriteQueue writes for the row (and every piece of a root), as the queue's Float32 stores it.
        let glows = 0;
        for (let i = 0; i < count; i++) {
            const type = cType[i];
            if (type === 3) glows++;
            keys[i] = this._orderKey(type, cIndex[i], cY[i], ySort);
            order[i] = i;
        }
        this._presortGlowRows = glows;
        radixSortIndicesWasm(this._gpuPainter, order, count, this._presortKeysU32);
        let i = 0;
        while (i < count && order[i] === i) i++;
        if (i === count) return;
        const f32 = this._presortF32;
        for (let k = 0; k < count; k++) f32[k] = cY[order[k]];
        cY.set(f32.subarray(0, count));
        permuteF32(this._collectPx, order, count, f32);
        permuteF32(this._collectPy, order, count, f32);
        permuteF32(this._collectRotC, order, count, f32);
        permuteF32(this._collectRotS, order, count, f32);
        const u8 = this._presortU8;
        for (let k = 0; k < count; k++) u8[k] = cType[order[k]];
        cType.set(u8.subarray(0, count));
        const i32 = this._presortI32;
        for (let k = 0; k < count; k++) i32[k] = cIndex[order[k]];
        cIndex.set(i32.subarray(0, count));
    }

    _fillEmitSource(count, maxItems, collectorY, collectorType, collectorIndex, stashX, stashY, stashRotC, stashRotS, persist, hasOrder, ySort) {
        const src = this._emitSource || (this._emitSource = {});
        src.count = count;
        src.maxItems = maxItems;
        src.collectorY = collectorY;
        src.collectorType = collectorType;
        src.collectorIndex = collectorIndex;
        src.stashX = stashX;
        src.stashY = stashY;
        src.stashRotC = stashRotC;
        src.stashRotS = stashRotS;
        src.persist = persist;
        src.hasOrder = hasOrder;
        src.ySort = ySort;
        // DX-ONEPATH step 2: a custom layer's queue whose rows carry keys (buildCustomLayerQueues sets it).
        src.keyedLayer = false;
        return src;
    }

    /**
     * The emit of one queue (the entities' or a custom layer's), in preRenderEmit.wasm (E-112, W4a-W4d, W27, close-out
     * group B): every row type, the persist path of the entities queue (W4c) and, on a persist frame, the rows of other
     * types. Every column it reads is in the render-queue memory (preRenderEmitClient.js); a queue it cannot take is drawn
     * empty and pre-render says why once (_emitRefused). The JS emit it replaced is tests/reference/preRenderEmitJs.mjs.
     * @returns {number} the rows written
     */
    emitSpriteQueue(deltaTime, source) {
        const count = source.count;
        const maxItems = source.maxItems;
        // sortKey is written for the CPU painter. Pixi reinserts; this pass does not sort.
        const detail = source.persist && this.collectDetailedStats;
        if (detail) this.sortTimeThisFrame = 0;
        const tEmit = detail ? performance.now() : 0;
        // DX-GPUANIM phase 6 step 7: set again below when this, the entities queue, leaves piece roots to the GPU (or casts
        // the roots it expands: _emitPieceCasters).
        if (source.persist) {
            this._emitPieceInstances = 0;
            this._emitPieceCasters = 0;
        }
        const rqTileMode = this.renderQueueTileMode;
        // DX-FACES: faces have no switch: once a decoration carries a normal (one atomic read a frame), decoration rows
        // write their face in the tile offsets, so every other row must clear what a face left in its slot.
        this._faces = this._facesWatch && DecorationPool.facesInUse();
        const tilesDirty = rqTileMode !== null && (this._faces || this._depthFeet || this._tiledTileColumns.has(rqTileMode));
        const writeSortKey = !!(this.renderQueueSortKey && source.hasOrder);
        const ySort = !!source.ySort;
        // -1 when off: buffer 0 is a valid persist target (it used to read as false).
        let persistBuf = source.persist ? this._queueBuf : -1;
        // E-312, keyed frames v2: the keys marked for every change after the queue frame Pixi last drew keyed (its header's
        // DRAWN; 0: none yet, a statics texture just made, or DX-ONEPATH step 2: Pixi kept a frame it could not draw keyed
        // and asks for every row), stored with this buffer for Pixi to check against its own.
        const keyHeader = source.persist && this._keyedFrames ? this._keyedHeader : null;
        let keySince = 0;
        let keySkip = false;
        if (keyHeader !== null) {
            const keyFrame = (this.renderQueueFrame + 1) >>> 0;
            const drawn = Atomics.load(keyHeader, PIXI_KEYED_HEADER.DRAWN) >>> 0;
            keySince = drawn < keyFrame ? drawn : 0;
            if (keySince === 0) {
                // Every keyed row marked: the records read again once (as Pixi's resync requests had them), and a full
                // emit (N-148: a persist frame keeps the rows it holds, written for another frame's marks).
                if (!this._keyedAllMarked) bumpEmitDecorationEpoch(this._emitWasm);
                persistBuf = -1;
            }
            this._keyedAllMarked = keySince === 0;
            // E-312 step 2: an unmarked row's tint and anchor stay unwritten when nothing reads them (its alpha and scale
            // go every frame: the keyed casters and the opaque pass read them by queue row, preRenderEmit.c sprite_row): Pixi draws keyed (from its
            // texture; a frame it cannot draw keyed it keeps, never split), sends texture-only rows as texture updates, and
            // packs the sprites itself; the sun's casters, if any, went keyed last frame and still may.
            keySkip = keySince > 0 && this._keyedTexUpdates
                && this._packGpuSpritesOn !== PACK_GPU_SPRITES_PRERENDER
                && (!this.shadowsEnabled || !this.gpuQueueCaps || !(this.gpuQueueCaps.maxSun > 0)
                    || (this._gpuSunKeyed && this._keyedCastersLive()));
            // A buffer that skipped some holds every row's statics again only after a full emit that skips none.
            if (!keySkip && this._keyedComplete[this._queueBuf] === 0) persistBuf = -1;
            setEmitKeyFrames(this._emitWasm, keyFrame, keySince, keySkip);
            // DX-GPUANIM phase 6: a piece root goes as one row that Pixi expands while its entity batch can (PIECES: its clip
            // table holds this registry's piece clips) and its shadows can be cast from its layers (step 7:
            // _piecesCastKeyed). Else the emit expands it, a row a layer. DX-ONEPATH step 2: a batch drawn by queue row
            // (FORM) says its clips and registers its keyed casters at load; until both are said its roots are held back
            // (no row), never expanded. The pose-stream form expands them (step 3 deletes both).
            const pieceClips = this._emitPieceClips;
            const castsKeyed = pieceClips > 0 && this._piecesCastKeyed();
            const told = Atomics.load(keyHeader, PIXI_KEYED_HEADER.PIECES) === pieceClips && this._keyedCastersTold();
            setEmitGpuPieces(this._emitWasm, castsKeyed && told);
            this._holdPieceRoots(pieceClips > 0 && !told
                && Atomics.load(keyHeader, PIXI_KEYED_HEADER.FORM) === PIXI_KEYED_FORM.ROWS);
        }
        // E-557: what this frame's persist walk need not read or write (_persistKeyedHit keeps it).
        const keyFlags = keyHeader === null ? 0
            : (this._keyedHits >= 3 && this._keyedHitFrame === this._emitWasm.keyFrame - 1 ? EMIT_SEEN : 0) | (this._keyedMarks[this._queueBuf] !== 0 || this._keyedChangeFrame > keySince ? EMIT_MARKS : 0);
        // The entities queue's alone (_packGpuSun reads it): a custom layer's emit, after it and never K_SKIP, left it false.
        if (source.persist) this._emitSkippedStatics = keySkip;
        if (!this._writeEmitTable(source, this._resolveBuiltinTextureId('_bulletTrail'))) {
            return this._emitRefused('a column it reads is outside the render-queue memory');
        }
        const persistWasm = persistBuf >= 0 && writePersistColumns(this._emitWasm, this, SpriteRenderer, persistBuf);
        let writeCount = 0;
        let persistHit = false;
        // DX-GPUANIM phase 6: the piece instances of this frame's roots left to the GPU (the full emit's first result).
        let pieceInstances = 0;
        // Rows other than sprites are rewritten in full on a persist frame too (E-82 staticGen).
        let persistOthers = 0;
        if (persistWasm) {
            persistOthers = this._persistFrameWasm(persistBuf, count, maxItems, deltaTime, keyFlags);
            persistHit = persistOthers >= 0;
            if (!persistHit) persistOthers = 0;
        }
        if (keyHeader !== null) {
            if (persistHit) this._persistKeyedHit();
            else this._persistKeyedMiss(maxItems);
        }
        // N-408: a frame the persist path missed takes the sprites' renderDirty before the full emit reads their rows (a
        // setter after that marks its sprite again); clearing them after the emit lost a mark set while it ran.
        const b = this._emitWasm;
        const dirtyTaken = persistWasm && !persistHit && b.persistTakeDirty(b.tableByte, count, maxItems) !== 0;
        let tiledRows = false;
        if (persistHit && persistOthers === 0) {
            // E-98b. A persist frame of sprites only: persist_frame wrote them.
            writeCount = count < maxItems ? count : maxItems;
        } else if (count > 0) {
            // The full emit, or on a persist frame the rows of other types (the sprites skipped).
            const written = this._emitRowsWasm(deltaTime, source, writeSortKey, ySort, tilesDirty, persistHit);
            if (written < 0) return this._emitRefused('the kernel declined a frame');
            writeCount = written;
            pieceInstances = b.results[0];
            if (source.persist) this._emitPieceCasters = b.results[5];
            tiledRows = this._emitTiledRows;
        }

        if (detail) this.emitTimeThisFrame = performance.now() - tEmit;
        // E-102b: from now on this queue's other rows must clear what a repeating sprite left.
        if (tiledRows && rqTileMode !== null) this._tiledTileColumns.add(rqTileMode);
        if (persistWasm && !persistHit) this._rememberType0SetWasm(persistBuf, count, maxItems, dirtyTaken);
        if (source.persist) {
            // E-82. A frame that only moved sprites keeps the count; anything else is a new one
            // (0 is skipped: it means unknown).
            if (!persistHit || persistOthers > 0 || this._persistFramesMoved > 0 || this._persistFramesRepaired > 0) {
                this._staticGen = ((this._staticGen + 1) >>> 0) || 1;
            }
            if (this.renderQueueStaticGen.length) this.renderQueueStaticGen[0] = this._staticGen;
        }
        // E-312: the frame this buffer's marks count from (Pixi draws it keyed when its texture is not behind it), and
        // whether the buffer holds every row's statics (step 2): set by a full emit, kept by a persist frame (its rows
        // stand as this buffer's last full emit wrote them). DX-ONEPATH step 2: Pixi's keyed batch reads COMPLETE no more
        // (it never draws split); step 3 deletes it with the split frames.
        if (keyHeader !== null) {
            if (!persistHit) this._keyedComplete[this._queueBuf] = keySkip ? 0 : 1;
            // DX-ONEPATH: the frame two before this one when this buffer holds exactly what it held then: a persist hit of
            // sprites alone in which no sprite moved its frame, none was marked or flagged, and every word the collect and the
            // walk wrote was the one there (b.results[6], this._collectSame), else 0. Pixi then keeps its keyed frame.
            const keyFrame = (this.renderQueueFrame + 1) >>> 0;
            const same = persistHit && persistOthers === 0 && this._persistFramesMoved === 0
                && this._persistFramesRepaired === 0 && b.results[4] === 0 && b.results[5] === 0 && b.results[6] === 0
                && this._collectSame && keyFrame > 2;
            Atomics.store(keyHeader, PIXI_KEYED_HEADER.SAME0 + this._queueBuf, same ? keyFrame - 2 : 0);
            Atomics.store(keyHeader, PIXI_KEYED_HEADER.SINCE0 + this._queueBuf, keySince);
            Atomics.store(keyHeader, PIXI_KEYED_HEADER.COMPLETE0 + this._queueBuf, this._keyedComplete[this._queueBuf]);
            // DX-GPUANIM phase 6: whether this buffer's pieces column is written, and its roots' instances.
            Atomics.store(keyHeader, PIXI_KEYED_HEADER.ROOTS0 + this._queueBuf, pieceInstances);
            this._emitPieceInstances = pieceInstances;
        }
        return writeCount;
    }

    /** A queue the emit kernel cannot take: drawn empty this frame, the reason said once. */
    _emitRefused(reason) {
        if (!this._emitRefusedWarned) {
            this._emitRefusedWarned = true;
            console.error(`[PRE_RENDER] the emit kernel cannot take a render queue (${reason}): it is drawn empty`);
        }
        return 0;
    }

    /**
     * E-112, W4c. preRenderEmit.wasm's column table for this frame; false when the kernel cannot take the
     * frame (no texture tables yet, a column outside its memory), and the JS runs it. W4d: with BulletComponent
     * in the memory the kernel writes the bullet and trail rows too, the trail's texture `trailTexture`; else
     * they are left to the JS. With LightEmitter and Transform there, the glow rows too; with ParticleComponent, the
     * particle rows.
     */
    _writeEmitTable(source, trailTexture) {
        const b = this._emitWasm;
        if (!b.texturesReady || !writeEmitColumns(b, this, SpriteRenderer, ShadowCaster, DecorationComponent, source)) return false;
        writeEmitBulletColumns(b, BulletComponent, trailTexture);
        writeEmitGlowColumns(b, LightEmitter, Transform, this._resolveBuiltinTextureId('_lightHalo'));
        const white = this._resolveBuiltinTextureId('_whiteCircle');
        writeEmitParticleColumns(b, ParticleComponent, white, this.zenithalMaxHeight, this.zenithalScaleFactor, this.zenithalAlphaFade);
        // A LiquidFun row interpolates when emitSpriteQueue would: interpolatePhysicsPose, _prevLfX, _prevLfCount > idx.
        const lfPrev = this.interpolatePhysicsPose && this._prevLfX ? this._prevLfCount : 0;
        writeEmitLiquidFunColumns(b, this.liquidFun, this._prevLfX, this._prevLfY, lfPrev, this._poseAlpha, white);
        // W27: Adobe roots expand in the kernel when its tables hold the registry's assets and AdobeAnimComponent is
        // in the memory (else it declines a frame with one), on a queue whose texture column is the source's length
        // (_emitAdobePieces stops at that column's end, the loop at maxItems).
        if (b.adobe) {
            const assets = AdobeAnimRegistry.assetById;
            if (assets !== b.adobeFrom || assets.length !== b.adobeAssets) this._copyEmitAdobeAssets();
            writeEmitAdobeColumns(b, AdobeAnimComponent, this.renderQueueTextureId.length === source.maxItems, LpcAnimComponent);
        }
        return true;
    }

    /**
     * W27. The registry's assets into the emit kernel's tables. An asset the tables could not take is not drawn (nor
     * are its clips advanced): an error per asset, once per copy, says why and what to change.
     */
    _copyEmitAdobeAssets() {
        const skipped = writeEmitAdobeAssets(this._emitWasm, AdobeAnimRegistry.assetById);
        this._emitPieceClips = Math.min(pieceClipBases(AdobeAnimRegistry.assetById).clips, ANIM_CLIP_MAX + 1);
        for (let k = 0; k < skipped.length; k++) {
            const s = skipped[k];
            if (s.reason === 'room') {
                console.error(`[PRE_RENDER] Piece-animation asset "${s.name}" (Adobe Animate or .lpc) needs ${s.bytes} bytes of tables in the `
                    + 'render-queue memory and it has no room left: its characters are not drawn. The memory is sized from the assets '
                    + 'compiled at load, so this is an engine bug: report it.');
            } else if (s.reason === 'ids') {
                console.error(`[PRE_RENDER] ${s.name}: the emit's asset directory holds ids 0 to 255, their characters are not drawn.`);
            } else {
                console.error(`[PRE_RENDER] Adobe Animate asset "${s.name}" is malformed (an array that is not one, frame lists `
                    + 'of two lengths, a frame whose pieces run past its piece arrays, or bounds that are not numbers): its '
                    + 'characters are not drawn.');
            }
        }
    }

    /**
     * W4c, E-116. The JS persist check and poses-only pass (_type0PersistHit and _writeType0PosesOnly in
     * tests/reference/preRenderEmitJs.mjs) in one preRenderEmit.wasm walk (persist_frame),
     * on this frame's table: the rows of other types when the rows are the ones this buffer last held,
     * else -1 (the full emit that follows rewrites the pose columns the walk wrote). The repairs go to
     * _persistFramesRepaired, the sprites whose frame moved to _persistFramesMoved, the play-once ends
     * through the entity-type filter, as the JS sends them.
     */
    _persistFrameWasm(bufIdx, count, maxItems, deltaTime, keyFlags = 0) {
        if (this._persistCount[bufIdx] !== count) return -1;
        this._persistFramesRepaired = 0;
        const b = this._emitWasm;
        const writeSortKey = !!(this.renderQueueSortKey && this._queueHasOrder());
        const ySort = writeSortKey && this._entityYSort();
        const bounds = this.frameWidth && this.frameHeight && SpriteRenderer.boundsHalfW && SpriteRenderer.boundsHalfH;
        // E-117. Without ShadowCaster every sprite row's shadow terms are the zeros the full emit wrote.
        const flags = (writeSortKey ? EMIT_SORT_KEY : 0) | (ySort ? EMIT_Y_SORT : 0) | (bounds ? EMIT_BOUNDS : 0)
            | (ShadowCaster.active ? 0 : EMIT_NO_CASTERS) | keyFlags;
        const others = b.persistFrame(b.tableByte, count, maxItems, flags, deltaTime / 1000, this._zBand);
        if (others === EMIT_PERSIST_MISS) return -1;
        const results = b.results;
        this._persistFramesMoved = results[1];
        this._persistFramesRepaired = results[2];
        return others;
    }

    /**
     * E-557. After a persist hit of a keyed queue: what the next one need not read or write. A hit's walk finds each of its
     * sprites in the frame before, so the second of three hits in a row says one buffer's sprites are all in the other's,
     * and the third says it the other way: from then on, while the hits go on, every sprite was in the frame before
     * (EMIT_SEEN). A walk that left the keys alone leaves the sprites' last emitted frames behind; one that wrote them marked
     * the buffer's keys or did not, and took a change or did not.
     */
    _persistKeyedHit() {
        const b = this._emitWasm;
        const frame = b.keyFrame;
        const wrote = b.results[3] !== 0;
        this._keyedHits = this._keyedHitFrame === frame - 1 && this._keyedHits > 0 ? Math.min(3, this._keyedHits + 1) : 1;
        this._keyedHitFrame = frame;
        this._keyedSeenBehind = !wrote;
        if (!wrote) return;
        this._keyedMarks[this._queueBuf] = b.results[4] !== 0 ? 1 : 0;
        if (b.results[5] !== 0) this._keyedChangeFrame = frame;
    }

    /**
     * E-557. Before the full emit of a keyed queue: the sprites' last emitted frames, where the persist frames before left
     * them behind (both buffers hold the same sprites: this one's rows name them), and the marks it may make.
     */
    _persistKeyedMiss(maxItems) {
        const b = this._emitWasm;
        const buf = this._queueBuf;
        if (this._keyedSeenBehind && writePersistColumns(b, this, SpriteRenderer, buf)) {
            const rows = this._persistCount[buf];
            b.persistSeen(b.tableByte, rows < maxItems ? rows : maxItems, this._keyedHitFrame);
        }
        this._keyedSeenBehind = false;
        this._keyedHitFrame = 0;
        this._keyedHits = 0;
        this._keyedMarks[buf] = 1;
        this._keyedChangeFrame = b.keyFrame;
    }

    /**
     * W4c. _rememberType0Set in preRenderEmit.wasm (persist_remember); `dirtyTaken`: persist_take_dirty took a sprite's
     * renderDirty before this frame's emit (N-408).
     */
    _rememberType0SetWasm(bufIdx, count, maxItems, dirtyTaken) {
        const b = this._emitWasm;
        b.persistRemember(b.tableByte, count, maxItems);
        this._persistCount[bufIdx] = count;
        // As in _rememberType0Set: the other buffer still holds the old columns of a sprite that changed.
        if (dirtyTaken) this._persistCount[bufIdx ^ 1] = -1;
    }

    /**
     * E-112. The full emit's rows through preRenderEmit.wasm, on this frame's table (_writeEmitTable): every row type
     * (W4d, close-out group B) and the Adobe roots' pieces (W27), or with \`othersOnly\` a persist frame's rows but the
     * sprites; its play-once ends are sent through the entity-type filter and its missing textures warned as the JS
     * emit warned them.
     * Returns the rows written, or -1 when the kernel cannot take the frame (a declined frame, or rows it listed
     * because their columns are outside the memory).
     */
    _emitRowsWasm(deltaTime, source, writeSortKey, ySort, tilesDirty, othersOnly) {
        const b = this._emitWasm;
        const bounds = this.frameWidth && this.frameHeight && SpriteRenderer.boundsHalfW && SpriteRenderer.boundsHalfH;
        const flags = (writeSortKey ? EMIT_SORT_KEY : 0) | (ySort ? EMIT_Y_SORT : 0)
            | (tilesDirty ? EMIT_TILES_DIRTY : 0) | (bounds ? EMIT_BOUNDS : 0) | (this._emitPresorted ? EMIT_PRESORTED : 0)
            | (othersOnly ? EMIT_OTHERS_ONLY : 0);
        const written = b.emitRows(b.tableByte, source.count, source.maxItems, flags,
            deltaTime / 1000, this._decorationZoomAlpha, this._zBand);
        if (written === EMIT_DECLINED) return -1;
        const results = b.results;
        const u32 = b.u32;
        // Rows the kernel lists are of a type whose columns are outside the memory: nothing would write them.
        if (results[3] > 0) return -1;
        const warns = results[1];
        for (let k = 0, at = b.warnsAt; k < warns; k++, at += 2) this._emitWarn(u32[at], u32[at + 1]);
        this._emitTiledRows = results[2] !== 0;
        // W27: an Adobe root's pieces ran past the queue's end (_emitAdobePieces warns once).
        if (results[4] !== 0 && !this._adobeRenderQueueOverflowWarned) {
            this._adobeRenderQueueOverflowWarned = true;
            console.warn('[PRE_RENDER] Adobe Animate piece expansion exceeded render queue capacity. Increase renderer.maxVisibleRenderables.');
        }
        return written;
    }

    /** E-112. A missing texture the kernel met, warned under the key and text the JS emit uses. */
    _emitWarn(idx, kind) {
        if (kind === EMIT_WARN_NO_ANIM || kind === EMIT_WARN_NO_START) {
            const sheetId = SpriteRenderer.spritesheetId[idx];
            const animState = SpriteRenderer.animationState[idx];
            if (kind === EMIT_WARN_NO_ANIM) {
                this._warnMissingTexture(
                    `sprite:${sheetId}:${animState}`,
                    `[PRE_RENDER] no global anim for sheetId=${sheetId} animState=${animState} entity=${idx}; using INVALID textureId`
                );
                return;
            }
            const globalAnimIdx = this.proxyToGlobalAnim?.[sheetId]?.[animState];
            this._warnMissingTexture(
                `animStart:${globalAnimIdx}`,
                `[PRE_RENDER] animationFrameStart missing for globalAnimIdx=${globalAnimIdx} entity=${idx}`
            );
            return;
        }
        if (kind === EMIT_WARN_BULLET_START) {
            this._resolveAnimFrameStart(BulletComponent.textureId[idx], ANIM_LABEL_TAG.BULLET);
            return;
        }
        if (kind === EMIT_WARN_PARTICLE_START) {
            this._resolveAnimFrameStart(ParticleComponent.textureId[idx], ANIM_LABEL_TAG.PARTICLE);
            return;
        }
        if (kind === EMIT_WARN_LF_START) {
            this._resolveAnimFrameStart(this.liquidFun.textureId[idx], ANIM_LABEL_TAG.LIQUID_FUN);
            return;
        }
        this._resolveAnimFrameStart(DecorationComponent.textureId[idx], ANIM_LABEL_TAG.DECORATION);
    }

    /**
     * Each custom sprite layer goes through emitSpriteQueue, the same row writer
     * as the entities queue. Type-0 persist stays on the entities queue only.
     */
    buildCustomLayerQueues(deltaTime) {
        const entries = this._customLayerEntries;
        if (!entries) return;
        this._layerKeyFrames();
        const saved = this._mainColumnSnapshot();
        // DX-ONEPATH step 2: the piece instances of the roots the keyed layers' emits left to the GPU (Pixi's layer batches
        // expand them in a buffer whose LAYER_ROOTS says so: their pieces columns are written that frame).
        let layerRoots = 0;
        try {
            for (let i = 0; i < entries.length; i++) {
                const entry = entries[i];
                const collector = entry.collector;
                const views = entry.ref;
                if (!collector) continue;
                if (!views) {
                    collector.count = 0;
                    continue;
                }
                // DX-ONEPATH step 2: a hidden keyed layer is not emitted (Pixi draws none of it): its entities keep their
                // change frames, and the frame it shows again marks them as they enter the view (N-238).
                const hiddenKeyed = entry.keyed === true && this._keyedFrames && Layer._visible !== null
                    && Layer._visible[entry.layerId] === 0;
                if (collector.count === 0 || hiddenKeyed) {
                    if (views.count) views.count[0] = 0;
                    collector.count = 0;
                    continue;
                }
                this._applyMainColumns(views);
                const ySorting = !!(Layer._ySorting && Layer._ySorting[entry.layerId]);
                const source = this._fillEmitSource(
                    collector.count,
                    collector.maxItems,
                    collector.y,
                    collector.type,
                    collector.index,
                    collector.stashX,
                    collector.stashY,
                    collector.stashRotC,
                    collector.stashRotS,
                    false,
                    ySorting,
                    ySorting
                );
                source.keyedLayer = entry.keyed === true && this._keyedFrames;
                const writeCount = this.emitSpriteQueue(deltaTime, source);
                if (views.count) views.count[0] = writeCount;
                if (source.keyedLayer && writeCount > 0 && this._emitWasm !== null) layerRoots += this._emitWasm.results[0] >>> 0;
                collector.count = 0;
            }
        } finally {
            this._applyMainColumns(saved);
        }
        if (this._keyedFrames && this._keyedHeader !== null) {
            Atomics.store(this._keyedHeader, PIXI_KEYED_HEADER.LAYER_ROOTS0 + (this._queueBuf & 1), layerRoots);
        }
    }

    /**
     * DX-ONEPATH step 2: the frames the custom layers' keyed rows are marked with are the entities queue's (its emit sets
     * them: setEmitKeyFrames). A frame whose entities queue was empty, so its emit did not run, sets them here as it would
     * have (the queue frame being written, the one Pixi last drew keyed: the keyed header's DRAWN) with no rows skipped,
     * and stores this buffer's SINCE for Pixi's layer batches.
     */
    _layerKeyFrames() {
        const b = this._emitWasm;
        if (!this._keyedFrames || b === null) return;
        const keyFrame = (this.renderQueueFrame + 1) >>> 0;
        if (b.keyFrame === keyFrame) return;
        const header = this._keyedHeader;
        const drawn = Atomics.load(header, PIXI_KEYED_HEADER.DRAWN) >>> 0;
        const keySince = drawn < keyFrame ? drawn : 0;
        if (keySince === 0 && !this._keyedAllMarked) bumpEmitDecorationEpoch(b);
        this._keyedAllMarked = keySince === 0;
        setEmitKeyFrames(b, keyFrame, keySince, false);
        Atomics.store(header, PIXI_KEYED_HEADER.SINCE0 + this._queueBuf, keySince);
    }

    _gpuSoAFromViews(views) {
        if (!views) return this._gpuSoAFromBound();
        if (!this._gpuSoa) this._gpuSoa = {};
        const q = this._gpuSoa;
        q.count = views.count ? (views.count[0] | 0) : 0;
        q.x = views.x;
        q.y = views.y;
        q.scaleX = views.scaleX;
        q.scaleY = views.scaleY;
        q.rotC = views.rotC;
        q.rotS = views.rotS;
        q.alpha = views.alpha;
        q.tint = views.tint;
        q.textureId = views.textureId;
        q.anchorX = views.anchorX;
        q.anchorY = views.anchorY;
        q.repeatX = views.repeatX;
        q.repeatY = views.repeatY;
        q.tileMulX = views.tileMulX;
        q.tileMulY = views.tileMulY;
        q.tileOffsetU = views.tileOffsetU;
        q.tileOffsetV = views.tileOffsetV;
        q.sortKey = views.sortKey;
        q.sortKeyU32 = views.sortKeyU32;
        q.shadowH = views.shadowH;
        q.shadowOffX = views.shadowOffX;
        q.shadowOffY = views.shadowOffY;
        q.type = views.type;
        // E-191 step 2: the main queue's keys (the keyed caster rows read them), undefined for a queue without.
        q.key = views.key;
        // DX-GPUANIM phase 4: and its animation records (a record row's caster row takes its own frame).
        q.animStart = views.animStart;
        q.animWord = views.animWord;
        // DX-GPUANIM phase 6 step 7: and its piece roots' layers (the keyed caster scan reads a GPU root's).
        q.pieces = views.pieces;
        return q;
    }

    _gpuSoAFromBound() {
        const v = this._gpuBoundViews || (this._gpuBoundViews = {});
        v.count = this.renderQueueCount;
        v.x = this.renderQueueX;
        v.y = this.renderQueueY;
        v.scaleX = this.renderQueueScaleX;
        v.scaleY = this.renderQueueScaleY;
        v.rotC = this.renderQueueRotC;
        v.rotS = this.renderQueueRotS;
        v.alpha = this.renderQueueAlpha;
        v.tint = this.renderQueueTint;
        v.textureId = this.renderQueueTextureId;
        v.anchorX = this.renderQueueAnchorX;
        v.anchorY = this.renderQueueAnchorY;
        v.repeatX = this.renderQueueRepeatX;
        v.repeatY = this.renderQueueRepeatY;
        v.tileMulX = this.renderQueueTileMulX;
        v.tileMulY = this.renderQueueTileMulY;
        v.tileOffsetU = this.renderQueueTileOffsetU;
        v.tileOffsetV = this.renderQueueTileOffsetV;
        v.sortKey = this.renderQueueSortKey;
        v.sortKeyU32 = this.renderQueueSortKeyU32;
        v.shadowH = this.renderQueueShadowH;
        v.shadowOffX = this.renderQueueShadowOffX;
        v.shadowOffY = this.renderQueueShadowOffY;
        v.type = this.renderQueueType;
        v.key = this.renderQueueKey;
        v.animStart = this.renderQueueAnimStart;
        v.animWord = this.renderQueueAnimWord;
        v.pieces = this.renderQueuePieces;
        return this._gpuSoAFromViews(v);
    }

    _resetGpuPackOpts(opts) {
        opts.includeType = -1;
        opts.excludeType0 = -1;
        opts.excludeType1 = -1;
        opts.indices = null;
        opts.indexCount = 0;
        opts.sortKey = null;
        opts.space = GPU_SPACE_WORLD;
        opts.zoom = 1;
        opts.cameraX = 0;
        opts.cameraY = 0;
        opts.resolution = 1;
        opts.depthDenom = this.renderQueueMaxItems;
        opts.worldHeight = this.config.worldHeight || 10000;
        opts.type = this.renderQueueType;
        opts.sortKey = null;
    }

    _collectStampLights() {
        const out = this._stampLights || (this._stampLights = []);
        let n = 0;
        if (!LightEmitter.active || !this._queryLightEmitter) {
            out.length = 0;
            return;
        }
        const worldX = Transform.x;
        const worldY = Transform.y;
        const lightEnabled = LightEmitter.active;
        const lightRadius = LightEmitter.radius;
        const lightCasts = LightEmitter.castShadows;
        const lightShadowRange = LightEmitter.shadowRange;
        // DX-CONE3D: the wedge on the floor the cone stands in (its own for a level cone, wider for one that leans).
        const lightConeCos = LightEmitter.floorCos;
        const lightOwnConeCos = LightEmitter.coneCos;
        const lightConeInvSpan = LightEmitter.coneInvSpan;
        const lightBrightness = LightEmitter.brightness;
        const lightDirC = LightEmitter.dirC;
        const lightDirS = LightEmitter.dirS;
        // N-265: a light at the floor's height casts nothing into the lamps' map (lampCasts): it takes no tile and no slot
        // of maxShadowCastingLights, and nothing is stamped for it.
        const lightElevation = LightEmitter.elevation;
        // DX-SPOT: a cone is measured on the floor (y over groundScaleY).
        const invG = 1 / cameraFloorScaleY(this.config);
        const offsetX = LightEmitter.offsetX;
        const offsetY = LightEmitter.offsetY;
        const rotC = Transform.rotC;
        const rotS = Transform.rotS;
        const zoom = this._frameCameraZoom || 1;
        const camX = this._frameCameraX || 0;
        const camY = this._frameCameraY || 0;
        const view = viewWorldBounds(
            zoom, camX, camY, this.canvasWidth, this.canvasHeight, this._frameCameraRot, this._worldBounds
        );
        const viewLeft = view.minX;
        const viewTop = view.minY;
        const viewRight = view.maxX;
        const viewBottom = view.maxY;
        // The view turns about its focus, so the sort center ignores rotation.
        const cx = camX + this.canvasWidth / (zoom > 0 ? zoom : 1) * 0.5;
        const cy = camY + this.canvasHeight / (zoom > 0 ? zoom : 1) * 0.5;
        const raw = Query.queryPublishedFrame(this._queryLightEmitter) === -1
            ? EMPTY_OWNED_IDS
            : Query.queryActiveEntities(this._queryLightEmitter);
        for (let i = 0; i < raw.length; i++) {
            const id = raw[i];
            if (!lightEnabled[id] || !lightCasts[id]) continue;
            const influence = lightRadius[id];
            if (!(influence > 0)) continue;
            if (!(lightElevation[id] > 0)) continue;
            // E-531: a light at brightness 0 is off (its shadow's strength is its brightness, below): no tile in the
            // lamps' map, no slot of maxShadowCastingLights, nothing stamped. A lamp a game dims by day costs nothing.
            if (lightBrightness[id] === 0) continue;
            const ox = offsetX[id];
            const oy = offsetY[id];
            const x = worldX[id] + ox * rotC[id] - oy * rotS[id];
            const y = worldY[id] + ox * rotS[id] + oy * rotC[id];
            // DX-LIGHTAPI: how far its shadows reach (0: its radius).
            const shadowRange = lightShadowRange[id];
            const range = shadowRange > 0 ? shadowRange : influence;
            // E-518: a light's shadows end at min(shadowRange, radius) in both modes (the stamp's casters and the lamps'
            // tile), so a light whose shadow disc misses the view takes no slot of maxShadowCastingLights: a headlight
            // 900 px off screen with a 160 px reach no longer takes a street lamp's shadows. Its light is drawn either way.
            const reach = range < influence ? range : influence;
            if (
                x + reach < viewLeft ||
                x - reach > viewRight ||
                y + reach < viewTop ||
                y - reach > viewBottom
            ) {
                continue;
            }
            const dx = x - cx;
            const dy = y - cy;
            const slot = out[n];
            if (!slot) break;
            slot.id = id;
            slot.x = x;
            slot.y = y;
            // The falloff's I = (radius / 10)², divided so a whole radius gives it exactly.
            slot.intensity = (influence * influence) / 100;
            slot.rangeSq = range * range;
            slot.sqrtI = influence / 10;
            slot.distSq = dx * dx + dy * dy;
            slot.maxShadows = 0;
            const coneCos = lightConeCos[id];
            if (coneCos > -1) {
                // The entity's facing turns the light's own direction; on the floor, unit length; its y over groundScaleY
                // too, so the stamp's dot product takes world offsets.
                const dc = lightDirC[id];
                const ds = lightDirS[id];
                const wx = rotC[id] * dc - rotS[id] * ds;
                const wy = (rotS[id] * dc + rotC[id] * ds) * invG;
                const len = Math.sqrt(wx * wx + wy * wy);
                slot.coneDirX = len > 0 ? wx / len : 1;
                slot.coneDirYW = len > 0 ? (wy / len) * invG : 0;
                slot.coneCos = coneCos;
                // A leaning cone's wedge has no soft edge of its own: what stands in it casts whole (the light pass cuts it).
                slot.coneInvSpan = coneCos === lightOwnConeCos[id] ? lightConeInvSpan[id] : CONE_HARD_INV_SPAN;
            } else {
                slot.coneDirX = 1;
                slot.coneDirYW = 0;
                slot.coneCos = -2;
                slot.coneInvSpan = 0;
            }
            slot.invG2 = invG * invG;
            const brightness = lightBrightness[id];
            slot.shade = brightness < 1 ? brightness : 1;
            slot.fade = 1;
            n++;
        }
        this._stampLightCount = n;
        // OL-5: ordered, and faded at the cut, without a sun caster too: each one kept takes a tile of the lamps' map,
        // where the volumes are drawn. N-212: the kept lights near the cut fade their shadows out rather than pop.
        this._sortPrefix(out, n, this._stampLightCmp);
        fadeStampLightsAtCut(out, n, this.maxShadowCastingLights | 0);
    }

    _sortPrefix(arr, count, compare) {
        // arr.length is read before the loops on purpose: V8 then checks the array there, not at every item (without it
        // the sorted cases of sortPrefixMicrobench were 5 to 11 % slower).
        const n = Math.min(count | 0, arr.length);
        if (n <= 1) return;
        // Not Array.prototype.sort, even for a list that fills its array (every light visible at the light cap): with
        // a comparator V8 copied the array to sort it, 84 KB/s of garbage in flashlightStressScene at 360 lights, and
        // took 2 to 6 times as long as the path below (sortPrefixMicrobench's full cases).
        // Slots at n and past it are pooled and must stay put. Insertion sort costs ~n on a nearly
        // sorted list (lights spawned in rows: 3.4 µs at 360) and n²/4 moves on
        // one far from sorted (moving lights in entity order: 54 µs at 360).
        // Past SORT_PREFIX_INSERTION_MAX it gets a budget of 16 moves per item;
        // a list that spends it finishes in a merge sort through a scratch kept
        // across frames, grown and never reallocated per frame (E-08).
        const budget = n > SORT_PREFIX_INSERTION_MAX ? n * 16 : Infinity;
        let moves = 0;
        for (let i = 1; i < n; i++) {
            const item = arr[i];
            let j = i - 1;
            while (j >= 0 && compare(arr[j], item) > 0) {
                arr[j + 1] = arr[j];
                j--;
            }
            arr[j + 1] = item;
            moves += i - 1 - j;
            if (moves > budget) {
                let tmp = this._sortPrefixTmp;
                if (!tmp || tmp.length < n) {
                    let cap = tmp ? tmp.length : SORT_PREFIX_INSERTION_MAX * 2;
                    while (cap < n) cap *= 2;
                    tmp = this._sortPrefixTmp = new Array(cap);
                }
                mergeSortPrefix(arr, tmp, n, compare);
                return;
            }
        }
    }

    /**
     * E-191 step 2, DX-ONEPATH step 2: whether the sun's and the lamps' rows may go as keyed caster rows: Pixi's shadow
     * maps draw them (its keyed header's LIVE word, registered at load: instancedSpriteBatch.js registerKeyedCasters) and
     * no caster casts a frame of its own (N-188: those take the full rows). Pixi uploads a queue frame's statics before it
     * draws that frame's casters, so the rows read their own frame's statics; a frame it keeps from before casts from the
     * statics it holds. (The word was the frame of Pixi's last keyed upload, read within two frames of the one written:
     * it covered the split frames and the loss check's pause, both gone, and a stretch of kept frames sent the casters to
     * the full rows and the piece roots to the CPU.)
     */
    _keyedCastersLive() {
        if (!this._keyedFrames || this._keyedKeyBase <= 0 || this._shadowFramesOn) return false;
        return Atomics.load(this._keyedHeader, PIXI_KEYED_HEADER.LIVE) !== 0;
    }

    /**
     * DX-GPUANIM phase 6 step 7: whether this frame's piece roots may go to the GPU as far as the shadows go: no shadow reads
     * the queue's rows, or the sun's rows will be keyed caster rows (_packGpuSun tries the keyed scan, which sends a root as
     * its root code; Pixi casts its layers). The full rows cannot cast a root: a frame whose rows still went full with roots
     * in them (a caster with no key, a caster's own way turned on) keeps last frame's shadows and leaves the roots to the
     * CPU for a while (_pieceCastMissed), then tries again. Called once a frame, by the entities queue's emit.
     */
    _piecesCastKeyed() {
        const caps = this.gpuQueueCaps;
        if (!this.shadowsEnabled || !caps || !(caps.maxSun > 0)) return true;
        if (this._pieceCastWait > 0) {
            this._pieceCastWait--;
            return false;
        }
        return !this._casterKindsOn && this._keyedCastersLive();
    }

    /**
     * DX-ONEPATH step 2: whether Pixi said what a piece root on the GPU needs of the shadows: nothing without the sun's
     * casters; else that its shadow maps draw keyed caster rows (the keyed header's LIVE, registered at load), which carry
     * a root's code for Pixi to cast its layers.
     */
    _keyedCastersTold() {
        const caps = this.gpuQueueCaps;
        if (!this.shadowsEnabled || !caps || !(caps.maxSun > 0)) return true;
        return Atomics.load(this._keyedHeader, PIXI_KEYED_HEADER.LIVE) !== 0;
    }

    /**
     * DX-ONEPATH step 2: the entities queue's piece roots held back from this frame's emit (`held`: no row for a root,
     * neither one Pixi expands nor its layers) or not. Pixi says its clips and registers its keyed casters at load, before
     * the first frame, so roots held for PIECES_HELD_WARN frames in a row are said once: they are not drawn.
     */
    _holdPieceRoots(held) {
        setEmitPiecesHeld(this._emitWasm, held);
        if (!held) {
            this._piecesHeldFrames = 0;
            return;
        }
        if (++this._piecesHeldFrames !== PIECES_HELD_WARN || this._piecesHeldWarned) return;
        this._piecesHeldWarned = true;
        console.warn(`[PRE_RENDER] Piece characters held back for ${PIECES_HELD_WARN} frames, not drawn: Pixi's entity batch `
            + `says ${Atomics.load(this._keyedHeader, PIXI_KEYED_HEADER.PIECES)} piece clips (this registry has `
            + `${this._emitPieceClips})${this._keyedCastersTold() ? '' : ' and its shadow maps registered no keyed casters'}. `
            + 'Both are said at load: this is an engine bug, report it.');
    }

    /**
     * DX-GPUANIM phase 6 step 7: a frame with roots on the GPU whose sun rows went full: the roots expand on the CPU for the
     * next PIECE_CAST_BACKOFF_MIN frames, twice that after another such frame, up to PIECE_CAST_BACKOFF_MAX (a scene whose
     * caster with no key stays keeps last frame's shadows once in that many frames). A keyed frame with roots resets it.
     */
    _pieceCastMissed() {
        this._pieceCastWait = this._pieceCastBackoff;
        const next = this._pieceCastBackoff * 2;
        this._pieceCastBackoff = next < PIECE_CAST_BACKOFF_MAX ? next : PIECE_CAST_BACKOFF_MAX;
    }

    _packGpuSun(dst, q) {
        this._gpuSunKeyed = false;
        this._gpuSunScanXY = false;
        this._gpuSunPieceRows = 0;
        const caps = this.gpuQueueCaps;
        if (!this.shadowsEnabled || !caps || !(caps.maxSun > 0)) return 0;
        const opts = this._gpuPackOpts;
        const typeArr = q.type || this.renderQueueType;
        const count = q.count | 0;
        // DX-CASTER: now and then, whether any caster asks for its own way (its code rides in the full rows).
        if (this._casterScanTick-- <= 0) {
            this._casterScanTick = 30;
            this._casterKindsOn = !!ShadowCaster.sunKind && casterKindsInUse(
                ShadowCaster.active, ShadowCaster.sunKind, ShadowCaster.lampKind, ShadowCaster.orient, ShadowCaster.opacity,
                ShadowCaster.active.length, SpriteRenderer.spritesheetId || null, this._sunFrameTables,
                ShadowCaster.baseRadius || null,
            );
            // N-188: whether any caster casts a frame of its own (setSprite({ frame })): those frames take the full rows.
            this._shadowFramesOn = !!ShadowCaster.textureId && casterFramesInUse(ShadowCaster.active, ShadowCaster.textureId);
        }
        if (count > 0 && !this._casterKindsOn && this._keyedCastersLive()) {
            // E-191 step 2: a pose, a key and the shadow terms a caster, for the casters the kernel finds in the queue
            // (E-192); -1 when a caster has no entity key (its statics are not in Pixi's texture), and the frame lists
            // the casters and packs the full rows. DX-SHADOW3D (plan §17.2): a DirectionalSprite's row carries the frame
            // the sun sees (its fourth float); E-372: the kernel writes it with the row, and the JS the rows it leaves.
            // E-331: with the stamp kernel, the scan also writes the casters' x, y and bounds where the stamp's grid takes them.
            const sun = this._keyedSunFrames(q);
            const scan = this._stampScan !== null && caps.maxSun <= this._stampScan.maxSun ? this._stampScan : null;
            const keyedN = packKeyedCastersScanWasm(this._gpuPackWasm, q, count, dst.sun, this._keyedKeyBase, caps.maxSun, sun,
                scan);
            if (keyedN >= 0) {
                this._gpuSunKeyed = true;
                this._gpuSunScanXY = scan !== null;
                if (sun !== null && keyedN > 0) this._finishKeyedSunFrames(q, dst.sun, keyedN, count, sun);
                return keyedN;
            }
        }
        let sunN = compactShadowCasterIndices(q.shadowH, typeArr, count, this._gpuCasterIdx);
        if (sunN > caps.maxSun) sunN = caps.maxSun;
        if (sunN > 0) {
            this._resetGpuPackOpts(opts);
            opts.indices = this._gpuCasterIdx;
            opts.indexCount = sunN;
            opts.sortKey = null;
            const sctx = makePackContext(q, opts, caps.maxSun, this._gpuPackCtx);
            // E-394: the pack writes the rows' sun frames and entities itself (the frames' tables brought to this turn in
            // its region) when no shadow texture changes the rows after it and the queue's scales are there.
            const sun = sctx && !this._shadowFramesOn && q.scaleX ? this._keyedSunFrames(q) : null;
            if (sun !== null) {
                sun.framed = false;
                sun.listed = 0;
            }
            sunN = sctx
                ? this._packRows(q, sctx, dst.sun, dst.sunU32, GPU_CASTER_FLOATS, caps.maxSun, true, sun)
                : 0;
            if (this._shadowFramesOn && sunN > 0) this._applyShadowTextures(q, dst.sun, sunN);
            // E-370: the sun's frames write the rows' entities in the same pass; without it, _tagCasterEntities below.
            let tagged = false;
            if (sun !== null) {
                tagged = sunN > 0;
                if (tagged) {
                    const region = this._gpuPackWasm ? this._gpuPackWasm.keyedSun : null;
                    finishFullSunFrames(dst.sun, sunN, sun, region, this._gpuCasterIdx, this._renderableType, this._renderableIndex,
                        this._sunFrameTables, this._sunShift, q.scaleX);
                }
            } else {
                tagged = sunN > 0 && this._sunFrameTables !== null && !!DirectionalSprite.active
                    && this._applySunFrames(q, dst.sun, sunN);
            }
            if (this._casterKindsOn && sunN > 0) this._tagCasterRows(q, dst.sun, sunN);
            // The rows' entities: the lamps' frames and their own entities' stamps read them.
            if (sunN > 0 && !tagged) this._tagCasterEntities(q, dst.sun, sunN);
            // DX-GPUANIM phase 6: the roots the emit expanded cast as the GPU path casts them, every piece standing on its
            // root's ground: the rows listed (one a character, its first piece) on their grounds, and the characters' other
            // pieces after them, which the stamp does not see (a lamp's stamp row of a character is expanded by Pixi).
            if (sunN > 0 && this._emitPieceCasters > 0 && sctx) {
                const more = packPieceCastersWasm(this._gpuPackWasm, q, sctx, dst.sun, sunN, caps.maxSun);
                if (more > 0) this._gpuSunPieceRows = more;
            }
        }
        return sunN;
    }

    /**
     * DX-SHADOWTEX. A caster row is its sprite's row and its shadow terms; a ShadowCaster with a texture of its own
     * changes the row's frame, scale and anchor here, once, and the stamp copies the row for every light. A pass of its
     * own, so a scene without shadow textures never reaches it. Queue rows are the collector's, one to one, except when
     * Adobe roots expanded in the frame: those frames keep the sprites' shadows.
     */
    _applyShadowTextures(q, rows, sunN) {
        if ((q.count | 0) !== this._collectedRows) return;
        const casters = this._gpuCasterIdx;
        const types = this._renderableType;
        const entities = this._renderableIndex;
        const textureId = ShadowCaster.textureId;
        const scaleX = ShadowCaster.textureScaleX;
        const scaleY = ShadowCaster.textureScaleY;
        const anchorX = ShadowCaster.textureAnchorX;
        const anchorY = ShadowCaster.textureAnchorY;
        for (let k = 0; k < sunN; k++) {
            const row = casters[k];
            if (types[row] !== 0) continue;
            const e = entities[row];
            const id = textureId[e];
            if (id === 0) continue;
            const at = k * GPU_CASTER_FLOATS;
            const sx = scaleX[e];
            const sy = scaleY[e];
            if (sx !== 0) rows[at + GPU_ROW_SCALE_X] = rows[at + GPU_ROW_SCALE_X] < 0 ? -sx : sx;
            if (sy !== 0) rows[at + GPU_ROW_SCALE_X + 1] = rows[at + GPU_ROW_SCALE_X + 1] < 0 ? -sy : sy;
            const ax = anchorX[e];
            const ay = anchorY[e];
            if (ax === ax) rows[at + GPU_ROW_ANCHOR_X] = ax;
            if (ay === ay) rows[at + GPU_ROW_ANCHOR_X + 1] = ay;
            rows[at + GPU_ROW_TEXTURE] = id - 1;
        }
    }

    /**
     * DX-SHADOW3D: the frame passes' per-call part (prepareSunFrames): the angle between the camera's view (north) and
     * the sun's (along the shadows, on the floor), and each sheet's slots and turn. A directional caster's frame is then
     * its facing turned by that angle, its animation in that direction, the same frame of the cycle, that direction's
     * flip (sunFrameFor); a sheet that casts its solid keeps the camera's frame (its columns are built from it).
     * @returns {boolean} whether the passes can run (the tables, the animation tables and the sun are there)
     */
    _prepareSunFrames() {
        const tables = this._sunFrameTables;
        const proxy = this.proxyToGlobalAnim;
        const starts = this.animationFrameStart;
        const counts = this.animationFrameCount;
        if (tables === null || !DirectionalSprite.active || !proxy || !starts || !counts || !Sun.isInitialized) return false;
        const turn = -Math.PI / 2 - Math.atan2(Sun.shadowDirY / cameraFloorScaleY(this.config), Sun.shadowDirX);
        prepareSunFrames(tables, proxy, starts, counts, this._sunShift, this._sunShiftTurn, turn);
        return true;
    }

    /**
     * DX-SHADOW3D: each full sun row's entity in its tint float, for the lamps' frames (applyLampFramesInto). E-370: when
     * the sun's frames do not run (applySunFramesFor writes them as it goes).
     */
    _tagCasterEntities(q, rows, sunN) {
        if ((q.count | 0) !== this._collectedRows) return;
        const casters = this._gpuCasterIdx;
        const types = this._renderableType;
        const entities = this._renderableIndex;
        for (let k = 0; k < sunN; k++) {
            const row = casters[k];
            rows[k * GPU_CASTER_FLOATS + GPU_ROW_TINT] = types[row] === 0 ? entities[row] : -1;
        }
    }

    /**
     * DX-SHADOW3D: the stamp rows' frames as their lamps see them (applyLampFramesInto, applyKeyedLampFramesInto). E-370:
     * the same pass drops the rows of each lamp's own entity. E-393: through the kernel (applyLampFramesWasm: the JS the
     * rows it lists), the JS pass alone when the kernel cannot take the call.
     * @returns {boolean} whether it ran (else dropOwnStampsInto or dropOwnKeyedStampsInto drops them)
     */
    _applyLampFrames(dst, stampN) {
        const proxy = this.proxyToGlobalAnim;
        const starts = this.animationFrameStart;
        const counts = this.animationFrameCount;
        if (!proxy || !starts || !counts || !this._stampLights || !dst.stampLightIdx) return false;
        const c = this._lampCols;
        c.active = DirectionalSprite.active;
        c.mode = DirectionalSprite.mode;
        c.dirs = DirectionalSprite.directionIndex;
        c.anims = DirectionalSprite.animation;
        c.sheets = SpriteRenderer.spritesheetId;
        c.orients = ShadowCaster.orient || null;
        c.kinds = ShadowCaster.lampKind || null;
        c.frames = this.entityFrameIndex || null;
        const invG = 1 / cameraFloorScaleY(this.config);
        const keyed = this._gpuSunKeyed;
        // The lights the stamp went through (_stampAgainstSun's): its rows name no other.
        const lightCount = Math.min(this._stampLightCount | 0, this.maxShadowCastingLights | 0);
        if (applyLampFramesWasm(this._gpuPackWasm, dst.stamp, stampN, dst.stampLightIdx, this._stampLights, lightCount, invG,
            this._sunFrameTables, proxy, starts, counts, c, keyed)) {
            return true;
        }
        const apply = keyed ? applyKeyedLampFramesInto : applyLampFramesInto;
        apply(dst.stamp, stampN, dst.stampLightIdx, this._stampLights, invG, this._sunFrameTables, proxy, starts, counts, c.frames,
            c.active, c.mode, c.dirs, c.anims, c.sheets, c.orients, c.kinds);
        return true;
    }

    /**
     * DX-CASTER (F9): each full sun row's caster code, -(code + 1) in its depth float (computeCasterCodes): the shadow
     * programs read the entity's kinds, card orientation and opacity there. The stamp rows copy it with the row.
     */
    _tagCasterRows(q, rows, sunN) {
        if ((q.count | 0) !== this._collectedRows) return;
        const active = ShadowCaster.active;
        const n = active.length;
        if (this._casterCode.length !== n) this._casterCode = new Int32Array(n);
        computeCasterCodes(
            this._casterCode, active, ShadowCaster.sunKind, ShadowCaster.lampKind, ShadowCaster.orient, ShadowCaster.opacity,
            DirectionalSprite.active || null, DirectionalSprite.facing || EMPTY_F32, n, this._sunFrameTables,
            SpriteRenderer.spritesheetId || null, DirectionalSprite.directionIndex || null,
        );
        const codes = this._casterCode;
        const casters = this._gpuCasterIdx;
        const types = this._renderableType;
        const entities = this._renderableIndex;
        // DX-CASTER: a corrected base (ShadowCaster.baseRadius, px) in the row's tile offset, which the shadow programs read
        // where the caster does not repeat its texture (its tile terms 0); the stamp rows copy it.
        const radius = ShadowCaster.baseRadius || EMPTY_F32;
        for (let k = 0; k < sunN; k++) {
            const row = casters[k];
            if (types[row] !== 0) continue;
            const e = entities[row];
            const at = k * GPU_CASTER_FLOATS;
            rows[at + GPU_ROW_DEPTH] = -(codes[e] + 1);
            if (e < radius.length && radius[e] > 0 && rows[at + GPU_ROW_TILE_INV] === 0 && rows[at + GPU_ROW_TILE_INV + 1] === 0) {
                rows[at + GPU_ROW_TILE_OFF] = radius[e];
            }
        }
    }

    /**
     * DX-SHADOW3D: a directional sprite's full sun row draws the frame the sun sees (applySunFramesFor): its texture and
     * the flip of its scale. E-370: and every row's entity in its tint float (_tagCasterEntities' work); the flips' signs
     * from the queue's scales the pack copied, unless shadow textures changed the rows' scales after it.
     * @returns {boolean} whether the pass ran (the rows' entities are written)
     */
    _applySunFrames(q, rows, sunN) {
        if ((q.count | 0) !== this._collectedRows || !this._prepareSunFrames()) return false;
        applySunFramesFor(rows, sunN, this._gpuCasterIdx, this._renderableType, this._renderableIndex, DirectionalSprite.active,
            DirectionalSprite.mode, ShadowCaster.active || null, SpriteRenderer.spritesheetId, DirectionalSprite.directionIndex,
            DirectionalSprite.animation, this.entityFrameIndex || null, this._sunFrameTables, this._sunShift,
            ShadowCaster.orient || null, ShadowCaster.sunKind || null, this._shadowFramesOn || !q.scaleX ? null : q.scaleX);
        return true;
    }

    /**
     * DX-SHADOW3D (plan §17.2): _applySunFrames for keyed caster rows. The kernel writes a row for each queue row it finds
     * casting (type 3 left out, a shadow height above 0), in queue order; a DirectionalSprite's row carries in its fourth
     * float the frame the sun sees (±(textureId + 1), negative mirrored; 0 for the sprite's own), which the keyed shadow
     * programs take instead of the sprite's own. The frame passes' per-call part runs here, before the scan
     * (_prepareSunFrames). E-372: the scan writes the frames itself, from these columns and the tables brought to this
     * turn in its region (syncKeyedSunTables); _finishKeyedSunFrames writes the rows it leaves. E-394: the full rows' pack
     * takes the same columns (packInstancedRowsWasm's `sun`), and finishFullSunFrames writes the rows it leaves.
     * @returns {object|null} the columns for packKeyedCastersScanWasm, or null when the rows carry no frame this call
     */
    _keyedSunFrames(q) {
        if (this._sunFrameTables === null || !DirectionalSprite.active || (q.count | 0) !== this._collectedRows || !q.shadowH
            || !this._prepareSunFrames()) {
            return null;
        }
        const sun = this._keyedSun;
        sun.types = this._renderableType;
        sun.entities = this._renderableIndex;
        sun.active = DirectionalSprite.active;
        sun.mode = DirectionalSprite.mode;
        sun.dirs = DirectionalSprite.directionIndex;
        sun.anims = DirectionalSprite.animation;
        sun.casts = ShadowCaster.active || null;
        sun.orients = ShadowCaster.orient || null;
        sun.kinds = ShadowCaster.sunKind || null;
        sun.sheets = SpriteRenderer.spritesheetId;
        sun.frames = this.entityFrameIndex || null;
        const region = this._gpuPackWasm ? this._gpuPackWasm.keyedSun : null;
        if (region) syncKeyedSunTables(region, this._sunFrameTables);
        return sun;
    }

    /**
     * E-372: the keyed rows' sun frames the scan did not write (prepareSunFrames ran this call): the rows it listed
     * (applyListedSunFramesFor), or every row (applyKeyedSunFramesFor, walking the queue as the scan did) when it wrote
     * none (no region, a column outside the memory) or listed more than its list holds.
     */
    _finishKeyedSunFrames(q, rows, keyedN, count, sun) {
        const region = sun.framed ? this._gpuPackWasm.keyedSun : null;
        if (region !== null && sun.listed <= region.listCap) {
            if (sun.listed > 0) {
                applyListedSunFramesFor(rows, region.list, sun.listed, sun.active, sun.mode, sun.casts, sun.sheets, sun.dirs,
                    sun.anims, sun.frames, this._sunFrameTables, this._sunShift, sun.orients, sun.kinds);
            }
            return;
        }
        applyKeyedSunFramesFor(rows, keyedN, count, q.type || this.renderQueueType, q.shadowH, sun.types, sun.entities,
            sun.active, sun.mode, sun.casts, sun.sheets, sun.dirs, sun.anims, sun.frames, this._sunFrameTables, this._sunShift,
            sun.orients, sun.kinds);
    }

    _ensureStampScratch(sunN) {
        const n = sunN | 0;
        if (n > (this._gpuStampTmp ? this._gpuStampTmp.length : 0)) {
            this._gpuStampTmp = new Uint32Array(n);
            this._gpuStampDist = new Float32Array(n);
            this._gpuStampOrder = new Uint32Array(n);
        }
        if (n > (this._gpuCasterUsed ? this._gpuCasterUsed.length : 0)) {
            this._gpuCasterUsed = new Uint8Array(n);
        }
        if (n > (this._gpuKeepIdx ? this._gpuKeepIdx.length : 0)) {
            this._gpuKeepIdx = new Uint32Array(n);
        }
        const maxCells = 128 * 128;
        if (!this._stampGridCounts) {
            this._stampGridCounts = new Int32Array(maxCells);
            this._stampGridStarts = new Int32Array(maxCells + 1);
        }
        if (!this._stampGridItems || this._stampGridItems.length < n) {
            this._stampGridItems = new Uint32Array(n);
        }
    }

    _stampAgainstSun(dst, sun, sunN, stampBase, lightBegin, lightStride) {
        // E-29. A SUB-TIMER of SHADOW_Q_MS, not a peer of it. `_stampAgainstSun` is
        // reached from `_packGpuShadows`, inside the window SHADOW_Q_MS measures, so this
        // time is already counted there. It gets its own slot because that window was the
        // only untested-but-large phase on the critical path (E-33) and a caller had no
        // way to tell "choosing the lights" from "stamping against them" - which are
        // different costs with different fixes, and only one of them is a sort.
        const detailStamp = this.collectDetailedStats;
        const tStamp = detailStamp ? performance.now() : 0;
        this._collectStampLights();
        if (detailStamp) this.stampLightsTimeThisFrame = performance.now() - tStamp;
        const lights = this._stampLights;
        const capL = Math.min(this._stampLightCount | 0, this.maxShadowCastingLights | 0);
        const caps = this.gpuQueueCaps;
        const stampCap = caps ? (caps.maxStamp | 0) : 0;
        // N-413: zoomed out, each lamp keeps fewer of its nearest casters (5 % of its pool's area in shadow-map texels, 16 at
        // least, maxShadowsPerLight at most): what the screen shows of its shadows. The kernel fades the kept near that cut
        // by the nearest left out, so the set changing as people walk, or as the camera zooms, does not pop (N-212).
        const maxPL = this.maxShadowsPerLight | 0;
        if (maxPL > 0 && capL > 0) {
            const zoom = this._frameCameraZoom > 0 ? this._frameCameraZoom : 1;
            const shadowRes = this.config.lighting?.shadowResolution || 0.25;
            const texScale = zoom * shadowRes;
            if (texScale < 0.25) {
                const scaleSq = texScale * texScale;
                for (let i = 0; i < capL; i++) {
                    const L = lights[i];
                    if (!L || !(L.rangeSq > 0)) continue;
                    const budget = Math.max(16, (3.14159 * L.rangeSq * scaleSq * 0.05 + 0.5) | 0);
                    L.maxShadows = budget < maxPL ? budget : maxPL;
                }
            }
        }
        this._ensureStampScratch(sunN);
        if (!this._gpuLightVec) this._gpuLightVec = new Float32Array(4);

        let spec = this._stampRangeSpec;
        if (!spec) {
            spec = this._stampRangeSpec = {
                sun: null,
                sunN: 0,
                sunFloats: GPU_CASTER_FLOATS,
                lights: null,
                lightBegin: 0,
                lightEnd: 0,
                lightStride: 1,
                maxPerLight: 0,
                maxPerEntity: 0,
                used: null,
                tmpIdx: null,
                dist: null,
                order: null,
                keepIdx: null,
                gridCounts: null,
                gridStarts: null,
                gridItems: null,
                stamp: null,
                stampFloats: GPU_CASTER_FLOATS,
                stampCap: 0,
                stampBase: 0,
                stampLightIdx: null,
                lightVec: null,
                lightFloat: GPU_CASTER_LIGHT_FLOAT,
                scanXY: false,
            };
        }
        // E-191 step 2: keyed sun rows make keyed stamp rows, their light after the caster row's seven floats.
        const keyed = this._gpuSunKeyed;
        spec.sunFloats = keyed ? GPU_KEYED_CASTER_FLOATS : GPU_CASTER_FLOATS;
        spec.stampFloats = keyed ? GPU_KEYED_STAMP_FLOATS : GPU_CASTER_FLOATS;
        spec.lightFloat = keyed ? GPU_KEYED_CASTER_FLOATS : GPU_CASTER_LIGHT_FLOAT;
        // E-331: the keyed scan wrote these rows' x, y and bounds for the stamp's grid.
        spec.scanXY = keyed && this._gpuSunScanXY;
        spec.sun = sun;
        spec.sunN = sunN;
        spec.lights = lights;
        spec.lightBegin = lightBegin;
        spec.lightEnd = capL;
        spec.lightStride = lightStride;
        spec.maxPerLight = this.maxShadowsPerLight | 0;
        spec.maxPerEntity = this.maxShadowsPerEntity | 0;
        spec.used = this._gpuCasterUsed;
        spec.tmpIdx = this._gpuStampTmp;
        spec.dist = this._gpuStampDist;
        spec.order = this._gpuStampOrder;
        spec.keepIdx = this._gpuKeepIdx;
        spec.gridCounts = this._stampGridCounts;
        spec.gridStarts = this._stampGridStarts;
        spec.gridItems = this._stampGridItems;
        spec.stamp = dst.stamp;
        spec.stampCap = stampCap;
        spec.stampBase = stampBase;
        spec.stampLightIdx = dst.stampLightIdx;
        spec.lightVec = this._gpuLightVec;

        return this._stampRange(spec, sunN, stampBase);
    }

    /** E-114: the stamp in shadowStamp.wasm, its only stamp. Without its regions there are no sun casters. */
    _stampRange(spec, sunN, stampBase) {
        if (this._stampWasm === null) {
            if ((sunN | 0) > 0) throw new Error('shadowStamp: sun casters without the stamp regions of the render-queue memory');
            return stampBase;
        }
        return stampLightRangeWasm(this._stampWasm, spec);
    }

    _packGpuShadows(dst, q) {
        const caps = this.gpuQueueCaps;
        const res = this._gpuShadowsResult
            || (this._gpuShadowsResult = { sun: 0, stamp: 0, keyed: false, pieces: false, stampLights: 0 });
        if (!this.shadowsEnabled || !caps || !(caps.maxSun > 0)) {
            res.sun = 0;
            res.stamp = 0;
            res.keyed = false;
            res.pieces = false;
            res.stampLights = 0;
            return res;
        }
        const interval = this.shadowUpdateInterval | 0;
        const skip = interval > 1 && (this._shadowUpdateTick % interval) !== 0;
        this._shadowUpdateTick++;
        // E-191 step 2: keyed rows are republished only while the sun's rows may still go keyed (N-188: a caster casting a
        // frame of its own takes the full rows).
        if (skip && !(res.keyed && !this._keyedCastersLive())) {
            this._republishGpuShadows(dst, res);
            return res;
        }
        const sunN = this._packGpuSun(dst, q);
        // DX-GPUANIM phase 6 step 7: piece roots left to the GPU cast only from keyed rows (a root's code, which Pixi
        // expands into its layers' rows); full rows would draw them as nothing: last frame's shadows stand, and the roots
        // expand on the CPU for a while (_piecesCastKeyed).
        const roots = this._emitPieceInstances > 0;
        if (roots && sunN > 0 && !this._gpuSunKeyed) {
            this._pieceCastMissed();
            this._republishGpuShadows(dst, res);
            return res;
        }
        if (roots && this._gpuSunKeyed) this._pieceCastBackoff = PIECE_CAST_BACKOFF_MIN;
        // E-312 step 2: a caster without an entity key makes the rows full, and they read statics this frame's emit left
        // unwritten for unmarked rows: last frame's shadows stand (the next emit writes every row's, the sun not keyed).
        if (sunN > 0 && !this._gpuSunKeyed && this._emitSkippedStatics) {
            this._republishGpuShadows(dst, res);
            return res;
        }
        // OL-5: the shadow lights are gathered with no sun caster too: each one gathered takes a tile of the lamps' map.
        const stamp = this._stampAgainstSun(dst, dst.sun, sunN, 0, 0, 1);
        // DX-SHADOW3D: a lamp's silhouettes in the direction that lamp sees (full rows; keyed ones keep the sun's).
        if (stamp > 0 && this._stampLights && dst.stampLightIdx) {
            // A lamp is not shaded by its own entity (a car's headlights by the car); a directional caster shows it the frame
            // it sees. Full rows name their entity in the tint float, keyed rows in their key. E-370: the frames' pass drops
            // the own rows as it goes; without it, the drop alone.
            const framed = this._sunFrameTables !== null && !!DirectionalSprite.active && this._applyLampFrames(dst, stamp);
            if (!framed) {
                if (this._gpuSunKeyed) dropOwnKeyedStampsInto(dst.stamp, stamp, dst.stampLightIdx, this._stampLights);
                else dropOwnStampsInto(dst.stamp, stamp, dst.stampLightIdx, this._stampLights);
            }
        }
        // DX-GPUANIM phase 6: the full rows' pieces the emit expanded (_packGpuSun) are sun rows too, after the stamp's.
        res.sun = sunN + this._gpuSunPieceRows;
        res.stamp = stamp;
        res.keyed = this._gpuSunKeyed;
        // DX-GPUANIM phase 6 step 7: the rows hold piece roots' codes (GPU_FLAG_PIECE_CASTERS: Pixi expands them); on full
        // rows, characters whose other pieces follow the sun rows (Pixi expands their stamp rows).
        res.pieces = (roots && this._gpuSunKeyed) || this._gpuSunPieceRows > 0;
        res.stampLights = this._writeStampLightIds(dst, stamp);
        this._gpuShadowsFrom = dst;
        return res;
    }

    /**
     * DX-SHADOW3D (F7): the entity of each light this frame's stamps went to, in the order a stamp row's stampLightIdx
     * counts them (the stamp kernel's light table): a lamp's tile in the lamps' shadow map is that index. OL-5: with the
     * lamps' map they are named in a frame without a stamp row too (a street of houses with nobody near its lamps: no
     * lamp had a tile, and the houses cast no lamp shadow); Pixi gives them tiles then only for volumes.
     * @returns {number} how many
     */
    _writeStampLightIds(dst, stampN) {
        const ids = dst.stampLightIds;
        if (!ids || ids.length === 0 || !this._stampLights) return 0;
        const n = Math.min(this._stampLightCount | 0, ids.length);
        const lights = this._stampLights;
        for (let i = 0; i < n; i++) ids[i] = lights[i].id;
        // N-212: and each one's fade at the cut, for its map shadow (fadeStampLightsAtCut).
        const fades = dst.stampLightFade;
        if (fades && fades.length >= n) for (let i = 0; i < n; i++) fades[i] = lights[i].fade;
        return n;
    }

    /**
     * A skipped shadow frame (shadowUpdateInterval > 1) reports the last
     * pack's counts, but the queue buffer alternates every frame: this one
     * holds rows from an older pack, or none (interval 2 always packs into the
     * same buffer). Copy the last pack's rows in. Plain loops: no per-frame view.
     */
    _republishGpuShadows(dst, res) {
        const src = this._gpuShadowsFrom;
        if (!src || src === dst) return;
        copyF32(dst.sun, src.sun, (res.sun | 0) * (res.keyed ? GPU_KEYED_CASTER_FLOATS : GPU_CASTER_FLOATS));
        copyF32(dst.stamp, src.stamp, (res.stamp | 0) * (res.keyed ? GPU_KEYED_STAMP_FLOATS : GPU_CASTER_FLOATS));
        const stampN = res.stamp | 0;
        const di = dst.stampLightIdx;
        const si = src.stampLightIdx;
        for (let i = 0; i < stampN; i++) di[i] = si[i];
        const lightN = res.stampLights | 0;
        for (let i = 0; i < lightN; i++) dst.stampLightIds[i] = src.stampLightIds[i];
        if (dst.stampLightFade && src.stampLightFade) copyF32(dst.stampLightFade, src.stampLightFade, lightN);
    }

    _allowGpuPainter() {
        return this._packGpuSpritesOn === PACK_GPU_SPRITES_PRERENDER
            && this._sortSprites === SORT_SPRITES_PRERENDER;
    }

    /**
     * A queue's rows through gpuPack.wasm (E-76 W9, close-out group B: every call, the JS packer it replaced is
     * tests/reference/gpuPackJs.mjs); a call it cannot take (a column outside the render-queue memory) packs nothing
     * and says so once. E-394: with `sun`, the caster rows' sun frames too (packInstancedRowsWasm's).
     */
    _packRows(q, ctx, dst, dstU32, floatsPer, capacity, shadowCast, sun = null) {
        const n = packInstancedRowsWasm(this._gpuPackWasm, q, ctx, dst, floatsPer, capacity, shadowCast, sun);
        if (n >= 0) return n;
        if (!this._packRefusedWarned) {
            this._packRefusedWarned = true;
            console.error('[PRE_RENDER] gpuPack.wasm cannot pack a queue (a column outside the render-queue memory): its rows are not drawn');
        }
        return 0;
    }

    _bindGpuPackWriters() {
        if (this._gpuPackSpec) return;
        this._addPackSortMs = (ms) => { this.sortTimeThisFrame += ms; };
        this._writePackedSprites = (opts) => {
            const q = this._packQ;
            const dst = this._packDst;
            const cap = this.gpuQueueCaps.maxSprites;
            const ctx = makePackContext(q, opts, cap, this._gpuPackCtx);
            let n = 0;
            if (ctx) {
                n = this._keyedPackOn ? this._packSpritesKeyed(q, ctx, dst, cap) : -1;
                if (n < 0) n = this._gpuSplit ? this._packSpritesSplit(q, ctx, dst, cap) : -1;
                if (n < 0) {
                    // 15-float rows: whatever statics this buffer held are gone.
                    this._gpuStaticGen[this._queueBuf & 1] = 0;
                    this._gpuIndexedGen[this._queueBuf & 1] = 0;
                    n = this._packRows(q, ctx, dst.sprites, dst.spritesU32, GPU_SPRITE_FLOATS, cap, false);
                }
            }
            this._packParticles = ctx ? (ctx.particleCount | 0) : 0;
            return n;
        };
        this._writePackedGlow = (opts) => {
            const q = this._packQ;
            const dst = this._packDst;
            const cap = this.gpuQueueCaps.maxGlow;
            // DX-ONEPATH step 2: with keyed frames Pixi's glow batch draws keyed (a follower of the entity batch, by queue
            // row): the glow region holds the glow rows' queue rows (the split's list, in draw order), not 15-float rows.
            if (this._keyedPackOn && opts.indices) {
                const n = Math.min(opts.indexCount | 0, cap);
                dst.glowU32.set(opts.indices.subarray(0, n), 0);
                return n;
            }
            const ctx = makePackContext(q, opts, cap, this._gpuPackCtx);
            return ctx
                ? this._packRows(q, ctx, dst.glow, dst.glowU32, GPU_SPRITE_FLOATS, cap, false)
                : 0;
        };
        this._gpuPackSpec = {
            fillAll: true,
            sortedFlag: GPU_FLAG_SORTED,
            glowIncludeType: -1,
            writeSprites: this._writePackedSprites,
            writeGlow: this._writePackedGlow,
        };
    }

    /**
     * DX-ONEPATH step 1(c): the main sprites as a keyed frame through gpuPack.wasm's _all forms (packKeyedAllWasm), into
     * this GPU queue buffer (GPU_FLAG_KEYED): each instance's queue row (in the form the keyed header's FORM says Pixi's
     * batch draws: by queue row unless by pose stream) or pose, its slot, and as updates every row the emit marked (the
     * changes since the queue frame Pixi last drew keyed, the header's DRAWN as this frame's emit read it into SINCE) and
     * every row without a key, with room for an update a row. Pixi uploads it as it is (InstancedSpriteBatch.commitKeyed).
     * The words as Pixi's own pack writes them (its setGbufColumns): SpriteRenderer.gbufFlags, ShadowCaster.selfShadow,
     * and zIndex bands where the frame goes in the painter's order; in the slots' statics without bands. A piece root's
     * layers expand where this frame's emit left them to the GPU. -1 when the kernel does not take the frame; the caller
     * then packs it split.
     */
    _packSpritesKeyed(q, ctx, dst, cap) {
        const k = this._keyedPackSpec;
        const byRow = Atomics.load(this._keyedHeader, PIXI_KEYED_HEADER.FORM) !== PIXI_KEYED_FORM.POSES;
        k.updatesByte = dst.spriteIxUpdates.byteOffset;
        k.texUpdatesByte = this._keyedTexUpdates ? dst.spriteIxTexUpdates.byteOffset : 0;
        k.pieces = byRow && this._emitPieceInstances > 0;
        const flags = SpriteRenderer.gbufFlags;
        if (this._gbufOn && flags && dst.spriteGbuf.length > 0) {
            k.gbufOut = dst.spriteGbuf;
            k.gbufFlags = flags;
            k.gbufSelf = ShadowCaster.selfShadow || EMPTY_U8;
            k.gbufZ = this._packOrdered && SpriteRenderer.zIndexUsers() > 0 ? SpriteRenderer.zIndex || EMPTY_I16 : EMPTY_I16;
        } else {
            k.gbufOut = EMPTY_F32;
            k.gbufFlags = EMPTY_U8;
            k.gbufSelf = EMPTY_U8;
            k.gbufZ = EMPTY_I16;
        }
        const b = this._gpuPackWasm;
        const n = byRow
            ? packKeyedAllByRowWasm(b, q, ctx, dst.spritePose, dst.spriteSlots, k, cap)
            : packKeyedAllWasm(b, q, ctx, dst.spritePose, dst.spriteSlots, k, cap);
        if (n < 0) return -1;
        if (k.piecesDropped && !this._keyedPiecesDroppedWarned) {
            this._keyedPiecesDroppedWarned = true;
            console.warn(`[WeedJS] Piece characters' layers passed the ${cap} instances a frame holds: some were not drawn. `
                + 'Raise renderer.maxVisibleRenderables.');
        }
        this._packKeyedUsed = true;
        this._packKeyedRows = byRow;
        this._packKeyedUpdates = k.updates;
        this._packKeyedTexUpdates = k.texUpdates;
        this._packKeyedGbuf = k.gbufWritten;
        this._packKeyedGbufStatics = k.gbufInStatics;
        // The slots and the rows lie over this buffer's split statics and indexed frame.
        const slot = this._queueBuf & 1;
        this._gpuStaticGen[slot] = 0;
        this._gpuIndexedGen[slot] = 0;
        return n;
    }

    /**
     * E-82b: the main sprites as two streams through gpuPack.wasm, the statics only when this GPU queue buffer
     * does not hold the queue's current generation (renderQueueStaticGen) for the same rows. The glow split's
     * list (_gpuIdxEntity: the rows that are not glows, in order) follows from the queue's types, which the
     * generation covers. A painter's order may move with the poses alone, so a sorted frame's generation also
     * follows the painter's order (_sortedStaticGen). With indexed frames (E-162) a sorted frame goes as one when the
     * kernel takes it. -1 when the kernel does not take the call; the caller then packs 15-float rows and the frame goes
     * without GPU_FLAG_SPLIT.
     */
    _packSpritesSplit(q, ctx, dst, cap) {
        const slot = this._queueBuf & 1;
        const genView = this.renderQueueStaticGen;
        const sorted = ctx.useIndices && ctx.indices !== this._gpuIdxEntity;
        // E-444: the sprites' G-buffer words in the pack, where this frame hands their columns (_bindPackGbuf).
        const gbuf = this._packGbufAsk ? this._packGbuf : null;
        if (sorted && this._gpuIndexed) {
            const indexed = this._packSpritesIndexed(q, ctx, dst, cap, slot, genView, gbuf);
            if (indexed >= 0) return indexed;
        }
        const scan = ctx.scanCount | 0;
        const rows = scan < cap ? scan : cap;
        const gen = sorted ? this._sortedStaticGen(ctx, genView, rows) : genView.length ? genView[0] >>> 0 : 0;
        const current = gen !== 0 && this._gpuStaticGen[slot] === gen && this._gpuStaticRows[slot] === rows;
        const n = packSplitRowsWasm(this._gpuPackWasm, q, ctx, dst.spritePose, current ? null : dst.spriteStatic, cap, gbuf);
        if (n < 0) return -1;
        this._packGbufWritten = gbuf !== null && gbuf.written;
        this._gpuStaticGen[slot] = gen;
        this._gpuStaticRows[slot] = n;
        // The split statics lie over an indexed frame's slots and statics.
        this._gpuIndexedGen[slot] = 0;
        this._packSplitUsed = true;
        this._packSplitGen = gen;
        return n;
    }

    /**
     * E-162: a painter-sorted frame as an indexed frame through gpuPack.wasm (pack_sprites_indexed_scatter): the poses
     * and the slot pairs (each slot's row and depth) in draw order, and every queue row's statics in row order, those
     * only when this GPU queue buffer does not hold the queue's current generation (renderQueueStaticGen) for the same
     * rows. The painter's order and the depth scale are the slots', so they move no statics. -1 when the kernel does not
     * take the frame (a list under SCATTER_MIN_ROWS or under half the queue); the caller then packs it split.
     * E-514: statics written where either GPU queue buffer held a generation (Pixi's copy holds one of the two, or an older
     * one) are written by the diff, which lists the rows that differ from both, so Pixi sends those alone.
     */
    _packSpritesIndexed(q, ctx, dst, cap, slot, genView, gbuf) {
        const gen = genView.length ? genView[0] >>> 0 : 0;
        const rows = q.count | 0;
        const current = gen !== 0 && this._gpuIndexedGen[slot] === gen && this._gpuIndexedRows[slot] === rows;
        const other = slot ^ 1;
        const selfRows = this._gpuIndexedGen[slot] !== 0 ? this._gpuIndexedRows[slot] : -1;
        const otherRows = this._gpuIndexedGen[other] !== 0 ? this._gpuIndexedRows[other] : -1;
        const diff = !current && gen !== 0 && (selfRows >= 0 || otherRows >= 0) && dst.spriteIxUpdates.length > 0;
        let n = packIndexedRowsWasm(
            this._gpuPackWasm, q, ctx, dst.spritePose, dst.spriteSlots, current || diff ? null : dst.spriteRowStatics, cap, gbuf
        );
        if (n < 0) return -1;
        this._packIxUpdates = -1;
        this._packIxTexUpdates = 0;
        this._packIxGenA = selfRows >= 0 ? this._gpuIndexedGen[slot] : 0;
        this._packIxRowsA = selfRows >= 0 ? selfRows : 0;
        this._packIxGenB = otherRows >= 0 ? this._gpuIndexedGen[other] : 0;
        this._packIxRowsB = otherRows >= 0 ? otherRows : 0;
        if (diff) {
            const out = this._ixDiffOut;
            out.updates = dst.spriteIxUpdates;
            out.texUpdates = dst.spriteIxTexUpdates;
            // A quarter of this frame's rows: past it the lists (64 bytes a row, a draw) cost what every row (48 bytes
            // a row) does, as a panning camera's do (rows shift as entities come and go).
            const room = this.gpuQueueCaps.maxIndexedUpdates | 0;
            out.max = rows >> 2 < room ? rows >> 2 : room;
            const otherStat = otherRows >= 0 ? this.gpuQueueBuffers[other].spriteRowStatics : null;
            if (diffIndexedStaticsWasm(this._gpuPackWasm, q, dst.spriteRowStatics, selfRows, otherStat, otherRows, out)) {
                this._packIxUpdates = out.count;
                this._packIxTexUpdates = out.texCount;
            } else {
                // The diff declined the call: the statics as before, every row.
                n = packIndexedRowsWasm(
                    this._gpuPackWasm, q, ctx, dst.spritePose, dst.spriteSlots, dst.spriteRowStatics, cap, gbuf
                );
                if (n < 0) return -1;
            }
        }
        this._packGbufWritten = gbuf !== null && gbuf.written;
        this._gpuIndexedGen[slot] = gen;
        this._gpuIndexedRows[slot] = rows;
        // The slot pairs lie over the split statics.
        this._gpuStaticGen[slot] = 0;
        this._packIndexedUsed = true;
        this._packIndexedGen = gen;
        this._packIndexedRows = rows;
        this._packIndexedSlotsGen = this._sortedSlotsGen(ctx, n);
        return n;
    }

    /**
     * E-162: an indexed frame's slot pairs' generation: the same number while the painter's order (orderGen), the
     * slots and the depth scale are the ones it was given for, so Pixi copies and uploads the pairs once; a new number
     * when any moved. Pre-render writes them every frame all the same (the scatter that writes them reads the queue in
     * order, which a pose gather in draw order does not). 0 (Pixi takes them) when the order is not the painter's.
     */
    _sortedSlotsGen(ctx, n) {
        const painter = this._gpuPainter;
        if (painter === null || ctx.indices !== painter.order) return 0;
        const order = painter.orderGen | 0;
        const depth = +(ctx.depthDenom || 1);
        if (
            this._slotsContentGen === 0 ||
            order !== this._slotsSeenOrderGen ||
            n !== this._slotsSeenCount ||
            depth !== this._slotsSeenDepth
        ) {
            this._slotsContentGen = ((this._slotsContentGen + 1) & 0x7fffffff) || 1;
            this._slotsSeenOrderGen = order;
            this._slotsSeenCount = n;
            this._slotsSeenDepth = depth;
        }
        return (0x80000000 | this._slotsContentGen) >>> 0;
    }

    /**
     * A painter-sorted frame's statics generation: the same number while the queue's statics (its staticGen), the
     * painter's order (orderGen moves on a full sort or a reinsert that moved a key), the rows and the depth scale
     * are the ones it was given for, so both GPU queue buffers keep their statics and Pixi uploads them once; a
     * new number when any moved. Bit 31 keeps these apart from the queue's own generations. 0 (statics written,
     * Pixi uploads) when the order is not the painter's or the queue's generation is unknown.
     */
    _sortedStaticGen(ctx, genView, rows) {
        const painter = this._gpuPainter;
        const queueGen = genView.length ? genView[0] >>> 0 : 0;
        if (painter === null || ctx.indices !== painter.order || queueGen === 0) return 0;
        const order = painter.orderGen | 0;
        const depth = +(ctx.depthDenom || 1);
        if (
            this._sortedContentGen === 0 ||
            queueGen !== this._sortedSeenQueueGen ||
            order !== this._sortedSeenOrderGen ||
            rows !== this._sortedSeenRows ||
            depth !== this._sortedSeenDepth
        ) {
            this._sortedContentGen = ((this._sortedContentGen + 1) & 0x7fffffff) || 1;
            this._sortedSeenQueueGen = queueGen;
            this._sortedSeenOrderGen = order;
            this._sortedSeenRows = rows;
            this._sortedSeenDepth = depth;
        }
        return (0x80000000 | this._sortedContentGen) >>> 0;
    }

    _packGpuSprites(dst, q, allowPainter) {
        const caps = this.gpuQueueCaps;
        const opts = this._gpuPackOpts;
        this._resetGpuPackOpts(opts);
        const count = q.count | 0;
        const res = this._gpuSpritesResult
            || (this._gpuSpritesResult = {
                sprite: 0, glow: 0, particle: 0, flags: 0, staticGen: 0, indexedRows: 0, slotsGen: 0, indices: null,
            });
        this._packSplitUsed = false;
        this._packSplitGen = 0;
        this._packIndexedUsed = false;
        this._packIndexedGen = 0;
        this._packIndexedRows = 0;
        this._packIndexedSlotsGen = 0;
        this._packGbufAsk = false;
        this._packGbufWritten = false;
        this._packKeyedUsed = false;
        if (this._packGpuSpritesOn !== PACK_GPU_SPRITES_PRERENDER || count <= 0 || !caps) {
            res.sprite = 0;
            res.glow = 0;
            res.particle = 0;
            res.flags = 0;
            res.staticGen = 0;
            res.indexedRows = 0;
            res.slotsGen = 0;
            res.indices = null;
            return res;
        }
        this._bindGpuPackWriters();
        const typeArr = this.renderQueueType;
        // E-138: a presorted queue is in painter order already; it is packed as it is, and says so. Without glow
        // rows there is nothing to split out either: every row in queue order, with no slot list.
        const presorted = this._queuePresorted;
        const presortedNoGlow = presorted && this._presortGlowRows === 0;
        const allowSort = !presorted && !!(allowPainter && this._gpuPainter && q.sortKey);
        // E-216: a frame without glow rows has nothing to split out whether presorted or not. Its rows go as they are,
        // or in the painter's order over all of them, without the entity list (built, then copied into the pack's
        // memory: 10 % of pre-render in BunnyMark at 200 000). The spec's fillAll still orders every row when the painter
        // sorts.
        const noGlow = presortedNoGlow || this._frameGlowRows === 0;
        this._packDst = dst;
        this._packQ = q;
        this._packParticles = 0;
        const spec = this._gpuPackSpec;
        spec.count = count;
        spec.type = typeArr;
        spec.opts = opts;
        spec.splitGlow = !noGlow && !!(this._lightGlowAsSprite === false && typeArr && this._gpuIdxEntity);
        // Unsplit, the glow rows go to the glow batch only when glows are not sprites (as Pixi's layer sets it); the
        // spec read undefined, so an unsplit frame packed its sprite rows (type 0) into the glow batch.
        spec.glowIncludeType = !spec.splitGlow && !noGlow && this._lightGlowAsSprite === false ? 3 : -1;
        spec.idxEntity = this._gpuIdxEntity;
        spec.idxGlow = this._gpuIdxGlow;
        spec.painter = allowSort ? this._gpuPainter : null;
        spec.keysU32 = allowSort ? q.sortKeyU32 : null;
        spec.addSortMs = this.collectDetailedStats ? this._addPackSortMs : null;
        spec.glowCapacity = caps.maxGlow | 0;
        // E-444: the split or indexed pack writes the sprites' G-buffer words where it can (_writeGbufWords takes them),
        // with bands where the frame goes in the painter's order (packSpriteLayer sorts it, or the queue is presorted).
        this._packOrdered = presorted || !!(spec.painter && spec.keysU32);
        this._packGbufAsk = this._gbufOn && !this._keyedPackOn && this._bindPackGbuf(dst, q, this._packOrdered);
        const packed = packSpriteLayer(spec);
        res.sprite = packed.sprite;
        res.glow = packed.glow;
        res.particle = this._packParticles | 0;
        res.flags = packed.flags | (this._packSplitUsed ? GPU_FLAG_SPLIT : 0) | (this._packIndexedUsed ? GPU_FLAG_INDEXED : 0)
            | (presorted ? GPU_FLAG_SORTED : 0)
            | (this._packKeyedUsed ? GPU_FLAG_KEYED | (this._packKeyedRows ? GPU_FLAG_KEYED_ROWS : 0) : 0);
        res.staticGen = this._packSplitUsed ? this._packSplitGen : this._packIndexedUsed ? this._packIndexedGen : 0;
        res.indexedRows = this._packIndexedUsed ? this._packIndexedRows : 0;
        res.slotsGen = this._packIndexedUsed ? this._packIndexedSlotsGen : 0;
        res.indices = packed.spriteIndices;
        return res;
    }

    _packGpuQueues(dst) {
        if (!dst || !this.gpuQueueCaps) return;
        const detail = this.collectDetailedStats;
        const tSprites = detail ? performance.now() : 0;
        const sortBefore = this.sortTimeThisFrame;
        clearGpuQueueHeader(dst.header);
        const q = this._gpuSoAFromBound();
        if ((this._emitWriteCount | 0) > (q.count | 0)) q.count = this._emitWriteCount | 0;
        const sprites = this._packGpuSprites(dst, q, this._allowGpuPainter());
        if (this._proxyHalves !== null) this._writeProxies(q, sprites);
        // DX-ONEPATH step 1(c): a keyed frame's words are the keyed pack's (in the instances' region, or in the statics).
        const gbuf = this._gbufOn && (this._packKeyedUsed ? this._packKeyedGbuf : this._writeGbufWords(dst, q, sprites));
        if (detail) {
            const sortDelta = this.sortTimeThisFrame - sortBefore;
            let ms = performance.now() - tSprites;
            if (sortDelta > 0) ms -= sortDelta;
            this.spritePackTimeThisFrame = ms > 0 ? ms : 0;
        }
        const tShadows = detail ? performance.now() : 0;
        const shadows = this._packGpuShadows(dst, q);
        const counts = this._gpuCounts || (this._gpuCounts = {});
        counts.sprite = sprites.sprite | 0;
        counts.glow = sprites.glow | 0;
        counts.particle = sprites.particle | 0;
        counts.sun = shadows.sun | 0;
        counts.stamp = shadows.stamp | 0;
        counts.stampLights = shadows.stampLights | 0;
        // N-188: rows with casters' own ways tell Pixi to draw them (not the entity batch's keyed instances).
        const own = this._casterKindsOn || this._shadowFramesOn;
        counts.flags = (sprites.flags | 0) | (shadows.keyed ? GPU_FLAG_KEYED_CASTERS : 0) | (gbuf ? GPU_FLAG_GBUF : 0) |
            (this._gbufOn && this._packKeyedUsed && this._packKeyedGbufStatics ? GPU_FLAG_GBUF_STATICS : 0) |
            (own ? GPU_FLAG_CASTER_OWN : 0) | (shadows.pieces ? GPU_FLAG_PIECE_CASTERS : 0);
        counts.staticGen = sprites.staticGen | 0;
        counts.indexedRows = sprites.indexedRows | 0;
        counts.slotsGen = sprites.slotsGen | 0;
        // E-514: an indexed frame's lists of the statics rows that changed, and their bases.
        const ix = (counts.flags & GPU_FLAG_INDEXED) !== 0 && this._packIndexedUsed;
        // DX-ONEPATH step 1(c): a keyed frame's updates and texture updates, in the same lists.
        const keyed = this._packKeyedUsed;
        counts.ixUpdates = keyed ? this._packKeyedUpdates : ix ? this._packIxUpdates : -1;
        counts.ixTexUpdates = keyed ? this._packKeyedTexUpdates : ix ? this._packIxTexUpdates : 0;
        counts.ixGenA = ix ? this._packIxGenA : 0;
        counts.ixRowsA = ix ? this._packIxRowsA : 0;
        counts.ixGenB = ix ? this._packIxGenB : 0;
        counts.ixRowsB = ix ? this._packIxRowsB : 0;
        writeGpuQueueHeader(dst.header, counts, counts.flags);
        if (detail) this.shadowQTimeThisFrame = performance.now() - tShadows;
    }

    /**
     * DX-GBUF (plan §6.4): each packed sprite instance's G-buffer words (gbufWord.js), in the draw order the pack wrote
     * (its painter order or the queue's), into the queue buffer's gbuf region: its entity's id and flags (SpriteRenderer
     * gbufFlags, ShadowCaster selfShadow) and, when the painter ordered the rows zIndex first, its zIndex band. Queue rows
     * are the collector's one to one unless Adobe roots expanded in the frame: such a frame sends none (GPU_FLAG_GBUF off),
     * and Pixi lights its sprites as it always did. E-444: the split or indexed pack wrote them, the same words, where it
     * took the columns _bindPackGbuf handed it with the bands this frame takes; this writes the rest (the 15-float rows,
     * a column outside the memory).
     * @returns {boolean} whether the region holds this frame's words
     */
    _writeGbufWords(dst, q, sprites) {
        const n = sprites.sprite | 0;
        const out = dst.spriteGbuf;
        if (n <= 0 || !out || out.length < n * GPU_GBUF_FLOATS || (q.count | 0) !== this._collectedRows) return false;
        const flags = SpriteRenderer.gbufFlags;
        if (!flags) return false;
        const sorted = (sprites.flags & GPU_FLAG_SORTED) !== 0 && SpriteRenderer.zIndexUsers() > 0;
        const g = this._packGbuf;
        if (this._packGbufWritten && g.out === out && g.flags === flags && sorted === (g.z.length > 0)) return true;
        writeGbufWords(
            out, n, sprites.indices || null, this._renderableType, this._renderableIndex, null, flags.length, flags,
            ShadowCaster.selfShadow || null, sorted ? SpriteRenderer.zIndex : null, DecorationComponent.owner || null,
            Transform.y || null,
        );
        return true;
    }

    /**
     * E-444: the columns the split or indexed pack writes this frame's sprite G-buffer words from (_packGbuf), the ones
     * _writeGbufWords reads: the collector's row types and entities, SpriteRenderer.gbufFlags, ShadowCaster.selfShadow and,
     * where the frame goes in the painter's order (`ordered`) while zIndex is in use, SpriteRenderer.zIndex for the
     * bands. False, no words asked of the pack, where _writeGbufWords would send none: no region or flags, or queue rows
     * that are not the collector's.
     */
    _bindPackGbuf(dst, q, ordered) {
        const out = dst.spriteGbuf;
        const flags = SpriteRenderer.gbufFlags;
        if (!out || out.length === 0 || !flags || (q.count | 0) !== this._collectedRows) return false;
        const g = this._packGbuf;
        g.out = out;
        g.flags = flags;
        g.self = ShadowCaster.selfShadow || EMPTY_U8;
        g.z = ordered && SpriteRenderer.zIndexUsers() > 0 ? SpriteRenderer.zIndex || EMPTY_I16 : EMPTY_I16;
        g.types = this._renderableType;
        g.entities = this._renderableIndex;
        g.owner = DecorationComponent.owner || EMPTY_U32;
        g.ownerY = Transform.y || EMPTY_F32;
        g.written = false;
        return true;
    }

    /**
     * The frame's GPU particle groups among the entities (gpuParticleProxies.js), into the split half of the
     * queue buffer being written: each group with the packed entity it is drawn before. Nothing listed when the
     * entities are not y-sorted (the layers then draw at their zIndex).
     */
    _writeProxies(q, sprites) {
        const half = this._proxyHalves[this._queueBuf & 1];
        const collector = this._proxyCollector;
        // Packed in painter order (or nothing packed): Pixi commits only such a frame when the entities y-sort.
        const ordered = (sprites.sprite | 0) === 0 || (sprites.flags & GPU_FLAG_SORTED) !== 0;
        let n = 0;
        if (this._entitySortY && ordered) {
            Time.readSimNowInto(this._proxyClock, 0);
            n = collector.collect(GpuParticles.layers, this._proxyClock, this._proxyFrameView());
        }
        if (n === 0) {
            half.header[1] = 0;
            Atomics.store(half.header, 0, 0);
            return;
        }
        collector.write(half, q.sortKey, sprites.indices, sprites.sprite | 0);
        if (collector.dropped > 0 && !this._proxyDroppedWarned) {
            this._proxyDroppedWarned = true;
            console.warn(`[PRE_RENDER] ${collector.dropped} GPU particle groups past the ${PROXY_MAX_ENTRIES} a frame among the entities are not drawn`);
        }
    }

    _proxyFrameView() {
        if (!this.cameraData) return null;
        const cam = this._proxyCamera;
        cam[PROXY_CAMERA.X] = this._frameCameraX;
        cam[PROXY_CAMERA.Y] = this._frameCameraY;
        cam[PROXY_CAMERA.ZOOM] = this._frameCameraZoom;
        cam[PROXY_CAMERA.ROT] = this._frameCameraRot || 0;
        cam[PROXY_CAMERA.CANVAS_W] = this.canvasWidth;
        cam[PROXY_CAMERA.CANVAS_H] = this.canvasHeight;
        return proxyView(this._proxyView, cam);
    }

    /**
     * LightEmitter list → visibleLightsData SAB (shadows not required).
     * Independent of the shadow casters' rows (the walls' sweep still needs this).
     */
    _collectVisibleLights() {
        const lightEntities = this._sortedLightEntities;
        let written = 0;

        const lightEnabled = LightEmitter.active;
        if (lightEnabled && this._queryLightEmitter) {
            const worldX = Transform.x;
            const worldY = Transform.y;
            const offsetX = LightEmitter.offsetX;
            const offsetY = LightEmitter.offsetY;
            const rotC = Transform.rotC;
            const rotS = Transform.rotS;
            const lightRadius = LightEmitter.radius;
            const lightBrightness = LightEmitter.brightness;
            const flashActive = FlashComponent.active;
            const zoom = this.cameraData ? this._frameCameraZoom : 1;
            const camX = this.cameraData ? this._frameCameraX : 0;
            const camY = this.cameraData ? this._frameCameraY : 0;
            const screenBounds = this._frameCameraBoundsValid
                ? this._cameraBounds
                : calculateCameraScreenBounds(
                    zoom, camX, camY, this.canvasWidth, this.canvasHeight, this.cullingRatio, this._cameraBounds,
                    this._frameCameraRot
                );
            const worldBounds = screenBoundsToWorldBounds(screenBounds, 0, 0, this._worldBounds);
            const viewMinX = worldBounds.minX;
            const viewMaxX = worldBounds.maxX;
            const viewMinY = worldBounds.minY;
            const viewMaxY = worldBounds.maxY;

            const persistScratch = this._lightPersistScratch;
            const flashScratch = this._lightFlashScratch;
            let persistN = 0;
            let flashN = 0;

            const lightEntitiesRaw = Query.queryPublishedFrame(this._queryLightEmitter) === -1
                ? EMPTY_OWNED_IDS
                : Query.queryActiveEntities(this._queryLightEmitter);
            for (let i = 0; i < lightEntitiesRaw.length; i++) {
                const lightIdx = lightEntitiesRaw[i];
                if (!lightEnabled[lightIdx]) continue;

                const lightInfluenceR = lightRadius[lightIdx];
                if (!(lightInfluenceR > 0)) continue;
                // E-531: brightness 0 scales its colour to nothing; it takes no slot of the light pass or its culling.
                if (lightBrightness[lightIdx] === 0) continue;

                const ox = offsetX[lightIdx];
                const oy = offsetY[lightIdx];
                const lightX = worldX[lightIdx] + ox * rotC[lightIdx] - oy * rotS[lightIdx];
                const lightY = worldY[lightIdx] + ox * rotS[lightIdx] + oy * rotC[lightIdx];
                if (lightX + lightInfluenceR < viewMinX || lightX - lightInfluenceR > viewMaxX ||
                    lightY + lightInfluenceR < viewMinY || lightY - lightInfluenceR > viewMaxY) {
                    continue;
                }

                const isFlash = flashActive ? flashActive[lightIdx] === 1 : false;
                if (isFlash) flashScratch[flashN++] = lightIdx;
                else persistScratch[persistN++] = lightIdx;
            }
            const maxWrite = this.visibleLightsData
                ? this.visibleLightsData.length - 1
                : persistN + flashN;

            if (persistN + flashN > maxWrite) {
                this._warnOnce(
                    '_warnedVisibleLightsCap',
                    `[PRE_RENDER] visible light list full (${maxWrite}). Increase lighting.maxLights or reduce visible lights.`
                );
                // N-151: keep the lights nearest the view's centre (it kept the top of the screen's), persistent first,
                // measured from where each light is (its offset turned with the entity), as the cull above.
                if (this._lightNearDist.length < Transform.x.length) this._lightNearDist = new Float32Array(Transform.x.length);
                const near = this._lightNearDist;
                const cx = (viewMinX + viewMaxX) * 0.5;
                const cy = (viewMinY + viewMaxY) * 0.5;
                for (let k = 0; k < persistN; k++) {
                    const id = persistScratch[k];
                    const dx = worldX[id] + offsetX[id] * rotC[id] - offsetY[id] * rotS[id] - cx;
                    const dy = worldY[id] + offsetX[id] * rotS[id] + offsetY[id] * rotC[id] - cy;
                    near[id] = dx * dx + dy * dy;
                }
                for (let k = 0; k < flashN; k++) {
                    const id = flashScratch[k];
                    const dx = worldX[id] + offsetX[id] * rotC[id] - offsetY[id] * rotS[id] - cx;
                    const dy = worldY[id] + offsetX[id] * rotS[id] + offsetY[id] * rotC[id] - cy;
                    near[id] = dx * dx + dy * dy;
                }
                LIGHT_NEAR_DIST = near;
                this._sortPrefix(persistScratch, persistN, this._lightNearComparator);
                this._sortPrefix(flashScratch, flashN, this._lightNearComparator);
                const persistTake = Math.min(persistN, maxWrite);
                for (let i = 0; i < persistTake; i++) lightEntities[written++] = persistScratch[i];
                const flashTake = Math.min(flashN, maxWrite - written);
                for (let i = 0; i < flashTake; i++) lightEntities[written++] = flashScratch[i];
            } else {
                for (let i = 0; i < persistN; i++) lightEntities[written++] = persistScratch[i];
                for (let i = 0; i < flashN; i++) lightEntities[written++] = flashScratch[i];
            }
            this._sortPrefix(lightEntities, written, this._lightYComparator);
        }

        if (this.visibleLightsData) {
            this.visibleLightsData[0] = written;
            for (let w = 0; w < written; w++) this.visibleLightsData[1 + w] = lightEntities[w];
        }
    }

    buildVisibilityPolygons() {
        if (!this.visibilityPolygonsEnabled) return;
        // W2a: the sweep runs only in visibilitySweep.wasm (close-out group B), which init binds whenever the scene has
        // walls. The JS sweep it replaced is tests/reference/visibilitySweepJs.mjs.
        if (this._visSweep === null) {
            if (!this._visRefusedWarned) {
                this._visRefusedWarned = true;
                console.error('[PRE_RENDER] lighting.walls has no visibility sweep bound: the lamps get no row, and no wall stops them');
            }
            return;
        }
        this._buildVisibilityPolygonsSwept();
    }

    /**
     * W2a, OL-4. The light loop: each casting lamp's walls gathered in visibilityGather.wasm (CR-38: the only gather;
     * its JS twin is tests/reference/visibilityGatherJs.mjs) into the scratch on the visibility memory, one call a lamp for
     * the sweep and the polar clip in visibilitySweep.wasm, and the lamp's row for the light pass from the polygon it
     * left.
     */
    _buildVisibilityPolygonsSwept() {
        // The rows this frame publishes; none until the loop writes them.
        const rowsBuf = this._wallRowsWrite;
        if (rowsBuf === null) return;
        // OL-10: the frame's signature, for Pixi: its lamps in order and the signature each row was written from. Two
        // frames that sign alike hold the same rows, and Pixi sends the second nowhere. A row written without a
        // signature (its lamp moved, or the cache is off in a test) leaves the frame unsigned: a count, second word 0.
        const signatureAt = this._wallSignatureAt;
        let frameLo = 0x243f6a88;
        let frameHi = 0x13198a2e;
        let frameSigned = true;
        rowsBuf.header[0] = 0;
        // Until the loop's end says otherwise (the early returns below publish no row): unsigned.
        this._wallFrameNonce = (this._wallFrameNonce + 1) | 0;
        rowsBuf.header[signatureAt] = this._wallFrameNonce;
        rowsBuf.header[signatureAt + 1] = 0;
        const outOcc = this._vpOutOcc;
        const wallCodes = this._wallCodes;
        const wallOccCode = this._wallOccCode;
        const wallCacheOn = this._wallCacheOn;
        const rowCopies = this._wallRowCopies;
        const rowKernelOn = this._wallRowKernelOn;
        const vpWords = this._vpWords;
        const polarOwner = this._vpPolarOwner;
        const lampX = this._wallLampX;
        const lampY = this._wallLampY;
        const lampR = this._wallLampR;
        let rowsKept = 0;
        const rowFloats = this._wallRowFloats;
        const rowCap = this._wallRowVerts;
        let rowsWritten = 0;

        // Optional SoA may be absent when scene never registered LightEmitter / LightOccluder
        if (!LightEmitter.active || !LightOccluder.active || !Collider.active) return;

        const occluderBlock = LightOccluder.block;
        const colOffX = Collider.offsetX;
        const colOffY = Collider.offsetY;
        const fixtureHead = ColliderFixture.head;
        const fixtureNext = ColliderFixture.next;
        const fixtureActiveArr = ColliderFixture.active;
        const fixtureVertCount = ColliderFixture.vertCount;
        const fixtureVertX = ColliderFixture.vertexX;
        const fixtureVertY = ColliderFixture.vertexY;
        const fixturePoolMax = ColliderFixture.maxCount | 0;
        const fixtureRevision = ColliderFixture.revision;
        const lightEnabled = LightEmitter.active;
        const lightRadius = LightEmitter.radius;
        const lightCasts = LightEmitter.castShadows;

        const maxVerts = this._vpMaxVerts;
        const maxLts = this._vpMaxLights;
        const vertStart = this._vpVertStart;
        const vertCountArr = this._vpVertCount;
        const maxOccluders = this._vpMaxOccluders;
        const outX = this._vpOutX;
        const outY = this._vpOutY;
        const pose = this._displayPoseOut;
        const lightOffsetX = LightEmitter.offsetX;
        const lightOffsetY = LightEmitter.offsetY;
        const lightRotC = Transform.rotC;
        const lightRotS = Transform.rotS;
        // DX-SPOT: a cone light gathers only what can shadow its wedge (the light pass cuts the cone itself). DX-CONE3D: the
        // wedge on the floor the cone stands in.
        const lightConeCos = LightEmitter.floorCos;
        const lightDirC = LightEmitter.dirC;
        const lightDirS = LightEmitter.dirS;
        const groundY = cameraFloorScaleY(this.config);
        const groundInvY = 1 / groundY;
        const sweepK = this._visSweep;
        const sweepLight = sweepK.sweep;
        const sweepTable = sweepK.table;
        const sweepTableByte = sweepK.tableByte;
        const sweepResults = sweepK.results;
        // N-158: the sweep's and the row's doubles go to the kernel through this block, not as arguments (E-85).
        const sweepArgs = sweepK.args;
        // W1: solidSegments.wasm (collectSolidWasm), bound at init; the doubles go through SOLID_ARGS.
        const collectSolid = this._visCollectSolid;

        const visibleLights = this.visibleLightsData;
        if (!visibleLights) return;

        const lightCount = visibleLights[0];
        if (lightCount === 0) return;

        // W2b: each light's neighbour walk in visibilityGather.wasm when every column it reads is in the memory
        // this frame (the published pose generations move); the compound solids come back as events, in neighbour
        // order, and the kernel writes each packed occluder's code itself (OL-12).
        const gk = this._visGather;
        // CR-38: the kernel's gather is the only one (pre-render's JS gather went). A scene that lays out no gather has
        // no wall to stop a lamp (no LightOccluder: the return above; no spatial worker: no neighbour rows), so it
        // publishes no row. A column outside the engine memory is an engine bug, said once: no wall stops a lamp then.
        if (gk === null) return;
        if (!writeGatherColumns(gk, this, Grid, Transform, Collider, LightOccluder, ColliderFixture, false, this._wallOccCodeByte)) {
            this._warnOnce(
                '_warnedVisibilityGatherColumns',
                '[PRE_RENDER] walls: a column the visibility gather reads is not in the engine memory, so no wall casts a shadow. This is an engine bug: please report it.'
            );
            return;
        }
        const gatherRes = gk.results;
        const evI32 = gk.eventsI32;
        const evF64 = gk.eventsF64;
        // N-158: each light's doubles go to the kernel through this block, not as arguments (E-85).
        const gatherArgs = gk.args;

        // The sweep marks no seen owner (the old fan pass's self-lit fills read them).
        sweepTable[SWEEP_OWNER_SEEN] = 0;
        let li = 0;
        for (; li < lightCount && rowsWritten < maxLts; li++) {
            const lightIdx = visibleLights[1 + li];
            if (!lightEnabled[lightIdx]) continue;

            const influenceRadius = lightRadius[lightIdx];
            if (!(influenceRadius > 0)) continue;
            // A lamp that casts no shadow (LightEmitter.castShadows 0) gathers nothing and has no row: nothing stops it.
            if (lightCasts[lightIdx] === 0) continue;

            // Same display pose as sprites (post-step publish), not live Transform
            this._displayPose(lightIdx, pose);
            const ox = lightOffsetX[lightIdx];
            const oy = lightOffsetY[lightIdx];
            const lx = pose[0] + ox * lightRotC[lightIdx] - oy * lightRotS[lightIdx];
            const ly = pose[1] + ox * lightRotS[lightIdx] + oy * lightRotC[lightIdx];
            SOLID_ARGS[6] = lx;
            SOLID_ARGS[7] = ly;
            SOLID_ARGS[8] = influenceRadius * influenceRadius;
            // DX-SPOT: a cone light's wedge in world space, as Pixi's cone shader sees it: the floor direction (the
            // entity's facing turned by the light's own) turned by minus and plus the half aperture, then y times
            // groundScaleY. e1 starts it and e2 ends it counter-clockwise, the sweep's increasing atan2.
            const coneCos = lightConeCos[lightIdx];
            const cone = coneCos > -1;
            let e1x = 1;
            let e1y = 0;
            let e2x = 1;
            let e2y = 0;
            if (cone) {
                const dc = lightDirC[lightIdx];
                const ds = lightDirS[lightIdx];
                const rc = lightRotC[lightIdx];
                const rs = lightRotS[lightIdx];
                const wx = rc * dc - rs * ds;
                const wy = (rs * dc + rc * ds) * groundInvY;
                const len = Math.sqrt(wx * wx + wy * wy);
                const fx = len > 0 ? wx / len : 1;
                const fy = len > 0 ? wy / len : 0;
                const c2 = 1 - coneCos * coneCos;
                const sinH = c2 > 0 ? Math.sqrt(c2) : 0;
                e1x = fx * coneCos + fy * sinH;
                e1y = (fy * coneCos - fx * sinH) * groundY;
                e2x = fx * coneCos - fy * sinH;
                e2y = (fy * coneCos + fx * sinH) * groundY;
                const l1 = Math.sqrt(e1x * e1x + e1y * e1y);
                const l2 = Math.sqrt(e2x * e2x + e2y * e2y);
                e1x /= l1;
                e1y /= l1;
                e2x /= l2;
                e2y /= l2;
            }

            // The bins are cleared before the light's first solid rasters; a light with none leaves them.
            skipPolarBins();
            let binsCleared = false;
            gatherArgs[0] = lx;
            gatherArgs[1] = ly;
            gatherArgs[2] = influenceRadius;
            gatherArgs[3] = this._poseAlpha;
            if (cone) {
                gatherArgs[4] = e1x;
                gatherArgs[5] = e1y;
                gatherArgs[6] = e2x;
                gatherArgs[7] = e2y;
            }
            const occCount = cone
                ? gk.gatherCone(gk.tableByte, lightIdx, coneCos < 0 ? 1 : 0)
                : gk.gather(gk.tableByte, lightIdx);
            const occluderLimitHit = gatherRes[3] !== 0;
            const events = gatherRes[2];
            for (let e = 0; e < events; e++) {
                // A compound solid, the only event the kernel sends: it names the packed occluders itself.
                const ei = e * GATHER_EVENT_I32;
                if (evI32[ei] !== GATHER_EV_SOLID) continue;
                const ef = e * GATHER_EVENT_F64;
                const nIdx = evI32[ei + 1];
                if (!binsCleared) {
                    clearPolarBins(influenceRadius);
                    binsCleared = true;
                }
                const solid = ensureCompoundSolid(
                    nIdx,
                    fixtureRevision ? fixtureRevision[0] : 0,
                    fixtureHead, fixtureNext, fixtureActiveArr,
                    fixtureVertCount, fixtureVertX, fixtureVertY,
                    fixtureHead[nIdx], fixturePoolMax
                );
                SOLID_ARGS[0] = evF64[ef + 2];
                SOLID_ARGS[1] = evF64[ef + 3];
                SOLID_ARGS[2] = evF64[ef + 4];
                SOLID_ARGS[3] = evF64[ef + 5];
                SOLID_ARGS[4] = colOffX[nIdx] || 0;
                SOLID_ARGS[5] = colOffY[nIdx] || 0;
                collectSolid(solid, nIdx);
            }

            if (occluderLimitHit) {
                this._warnOnce(
                    '_warnedVisibilityPolygonOccluderCap',
                    `[PRE_RENDER] visibility polygon occluder cap reached (${maxOccluders} per light). Reduce occluder density or raise the internal cap.`
                );
            }

            // W2a: the sweep, and with compound solids in the bins the polar clip, in one call on the memory the gather
            // above packed (the _vp* scratch are its views).
            const polarActive = polarBinsActive();
            // OL-9: this lamp's signature, once taken (0 and 0: not taken, and a row written under it is never kept).
            let rowSigLo = 0;
            let rowSigHi = 0;
            // OL-4: a lamp with nothing in reach gets no row (nothing stops it), and with no row to write, no sweep.
            if (!(occCount > 0 || polarActive)) continue;
            if (wallCacheOn) {
                if (lampX[lightIdx] === lx && lampY[lightIdx] === ly && lampR[lightIdx] === influenceRadius) {
                    // OL-9: a lamp that stands where it stood. If the row it left in this buffer was written from the
                    // same inputs, and no row written since took its place, it is this frame's row: no sweep.
                    WALL_SIG_F64[0] = lx;
                    WALL_SIG_F64[1] = ly;
                    WALL_SIG_F64[2] = influenceRadius;
                    WALL_SIG_F64[3] = groundInvY;
                    wallInputsSignature(vpWords, vertCountArr, vertStart, occCount, wallOccCode, polarActive, polarOwner,
                        occluderBlock || null, POLAR_BINS);
                    rowSigLo = WALL_SIG[0];
                    rowSigHi = WALL_SIG[1];
                    const at = rowsBuf.place[lightIdx];
                    if (at >= rowsWritten && rowsBuf.sigLo[lightIdx] === rowSigLo && rowsBuf.sigHi[lightIdx] === rowSigHi) {
                        if (at > rowsWritten) {
                            // The rows before it are fewer this frame: it moves down, its own floats alone.
                            const from = at * rowFloats;
                            rowsBuf.f32.copyWithin(rowsWritten * rowFloats, from, from + 4 * (WALL_VERT0 + rowsBuf.f32[from] + 1));
                        }
                        const was = rowsBuf.lampAt[rowsWritten];
                        if (was !== lightIdx && was >= 0 && rowsBuf.place[was] === rowsWritten) rowsBuf.place[was] = -1;
                        rowsBuf.lampAt[rowsWritten] = lightIdx;
                        rowsBuf.place[lightIdx] = rowsWritten;
                        rowsBuf.header[1 + rowsWritten] = lightIdx;
                        frameLo = Math.imul(frameLo ^ lightIdx, 0x9e3779b1);
                        frameLo = Math.imul(frameLo ^ (frameLo >>> 15) ^ rowSigLo, 0x9e3779b1);
                        frameHi = Math.imul(((frameHi << 5) | (frameHi >>> 27)) ^ rowSigHi ^ lightIdx, 0x85ebca77);
                        rowsWritten++;
                        rowsKept++;
                        continue;
                    }
                } else {
                    lampX[lightIdx] = lx;
                    lampY[lightIdx] = ly;
                    lampR[lightIdx] = influenceRadius;
                }
            }
            sweepArgs[0] = lx;
            sweepArgs[1] = ly;
            sweepArgs[2] = influenceRadius;
            const vertCount = sweepLight(sweepTableByte, occCount, polarActive);
            // A light the sweep gave up on (its event or active cap): the JS sweep's warning, once.
            if (sweepResults[SWEEP_R_SEEN_VALID] === 0) {
                warnSweepOverflow(sweepResults[SWEEP_R_EVENT_OVERFLOW] !== 0, occCount);
            }
            // OL-4: the lamp's row for the light pass, from the polygon as the sweep left it (a cone's whole turn: the
            // light pass cuts the cone itself). A lamp with nothing in reach gets no row: nothing stops it.
            if (rowKernelOn && vertCount >= 3 && !polarActive && vertCount <= rowCap) {
                // OL-11: the kernel writes the row from the polygon it just left (no compound solid in reach: its
                // vertices name occluders of the list, whose codes are in the memory), and the row's floats go to
                // the frame's buffer in one copy.
                sweepArgs[3] = groundInvY;
                const used = sweepK.row(sweepTableByte, vertCount);
                let c = 0;
                while (rowCopies[c].length < used) c++;
                rowsBuf.f32.set(rowCopies[c], rowsWritten * rowFloats);
                const was = rowsBuf.lampAt[rowsWritten];
                if (was !== lightIdx && was >= 0 && rowsBuf.place[was] === rowsWritten) rowsBuf.place[was] = -1;
                rowsBuf.lampAt[rowsWritten] = lightIdx;
                rowsBuf.place[lightIdx] = rowsWritten;
                rowsBuf.sigLo[lightIdx] = rowSigLo;
                rowsBuf.sigHi[lightIdx] = rowSigHi;
                rowsBuf.header[1 + rowsWritten] = lightIdx;
                if (rowSigHi === 0) {
                    frameSigned = false;
                } else {
                    frameLo = Math.imul(frameLo ^ lightIdx, 0x9e3779b1);
                    frameLo = Math.imul(frameLo ^ (frameLo >>> 15) ^ rowSigLo, 0x9e3779b1);
                    frameHi = Math.imul(((frameHi << 5) | (frameHi >>> 27)) ^ rowSigHi ^ lightIdx, 0x85ebca77);
                }
                rowsWritten++;
            } else if (vertCount >= 3) {
                // A compound solid in reach (a vertex may name its entity, which the kernel cannot look up), or more
                // vertices than a row holds: the row written here.
                let rowVerts = vertCount < maxVerts ? vertCount : maxVerts;
                if (rowVerts > rowCap) {
                    // More vertices than a row holds (WALL_ROW_MAX_VERTS): one in every few, in place (the sweep's
                    // scratch is this light's alone). The shadows' edges are then chords of the polygon's.
                    const every = Math.ceil(rowVerts / rowCap);
                    let kept = 0;
                    for (let v = 0; v < rowVerts; v += every) {
                        outX[kept] = outX[v];
                        outY[kept] = outY[v];
                        outOcc[kept] = outOcc[v];
                        kept++;
                    }
                    rowVerts = kept;
                }
                for (let v = 0; v < rowVerts; v++) {
                    const hit = outOcc[v];
                    let code = 0;
                    if (hit >= 0) {
                        // A packed occluder, by its place in the list.
                        code = wallOccCode[hit];
                    } else if (hit !== -1) {
                        // A compound solid's boundary names its entity.
                        const wall = -2 - hit;
                        code = wallEdgeCode(gbufEntityId(wall), occluderBlock[wall]);
                    }
                    wallCodes[v] = code;
                }
                WALL_ROW_ARGS[0] = lx;
                WALL_ROW_ARGS[1] = ly;
                WALL_ROW_ARGS[2] = groundInvY;
                writeWallRow(rowsBuf.f32, rowsWritten * rowFloats, outX, outY, wallCodes, rowVerts);
                // OL-9: the row's place and what it was written from; the lamp whose row stood here has none now.
                const was = rowsBuf.lampAt[rowsWritten];
                if (was !== lightIdx && was >= 0 && rowsBuf.place[was] === rowsWritten) rowsBuf.place[was] = -1;
                rowsBuf.lampAt[rowsWritten] = lightIdx;
                rowsBuf.place[lightIdx] = rowsWritten;
                rowsBuf.sigLo[lightIdx] = rowSigLo;
                rowsBuf.sigHi[lightIdx] = rowSigHi;
                rowsBuf.header[1 + rowsWritten] = lightIdx;
                if (rowSigHi === 0) {
                    frameSigned = false;
                } else {
                    frameLo = Math.imul(frameLo ^ lightIdx, 0x9e3779b1);
                    frameLo = Math.imul(frameLo ^ (frameLo >>> 15) ^ rowSigLo, 0x9e3779b1);
                    frameHi = Math.imul(((frameHi << 5) | (frameHi >>> 27)) ^ rowSigHi ^ lightIdx, 0x85ebca77);
                }
                rowsWritten++;
            }
        }

        rowsBuf.header[0] = rowsWritten;
        this._wallRowsKept = rowsKept;
        if (li < lightCount) {
            // The rows ran out with lamps left: those get none, and no wall stops them this frame.
            this._warnOnce(
                '_warnedVisibilityPolygonLightCap',
                `[PRE_RENDER] walls: every row is taken (${maxLts}, lighting.maxLights) and lamps are left without one: no wall stops them. Raise lighting.maxLights or have fewer lamps with walls in view.`
            );
        }
        if (frameSigned) {
            rowsBuf.header[signatureAt] = frameLo ^ rowsWritten;
            rowsBuf.header[signatureAt + 1] = frameHi | 1;
        }
    }

    /**
     * Override reportFPS to write stats to SharedArrayBuffer
     */
    reportFPS() {
        if (!this.stats) return;
        // A backpressure skip did no work. Its near-zero step was averaged into
        // STEP_MS, so a Pixi that consumed faster (fewer skips) read as a slower
        // pre-render: +217 % in the E-82 sitting for the same busy time. It
        // publishes the skip and leaves the last frame that worked in the meters.
        if (this.skippedFramesThisFrame) {
            if (this.collectDetailedStats) this.stats[PRE_RENDER_STATS.SKIPPED_FRAMES] = 1;
            return;
        }
        // WAIT_MS: E-198's wait for this vsync's pose (the backpressure skip is counted as SKIPPED_FRAMES).
        const own = this.stepTimeThisFrame - waitMeterMs();
        if (own > 0) this._poseWaitStepMs = this._poseWaitStepMs === this._poseWaitStepMs ? this._poseWaitStepMs * 0.9 + own * 0.1 : own;
        this._writeFrameMeters(PRE_RENDER_STATS);
        this.stats[PRE_RENDER_STATS.VISIBLE_ENTITIES] = this.visibleEntitiesCount;
        // M1: a load key of the A/B gate, so it is published with detail off too.
        this.stats[PRE_RENDER_STATS.RENDER_QUEUE_SIZE] = this.renderQueueCount ? this.renderQueueCount[0] : 0;
        if (!this.collectDetailedStats) return;
        this.stats[PRE_RENDER_STATS.VISIBLE_PARTICLES] = this.visibleParticlesCount;
        this.stats[PRE_RENDER_STATS.VISIBLE_DECORATIONS] = this.visibleDecorationsCount;
        this.stats[PRE_RENDER_STATS.SHADOWS_UPDATED] = this.shadowsUpdatedThisFrame;
        this.stats[PRE_RENDER_STATS.MSG_MS] = this.messageTimeThisFrame;
        this.stats[PRE_RENDER_STATS.SKIPPED_FRAMES] = this.skippedFramesThisFrame;
        this.stats[PRE_RENDER_STATS.COLLECT_MS] = this.collectTimeThisFrame;
        this.stats[PRE_RENDER_STATS.SORT_MS] = this.sortTimeThisFrame;
        this.stats[PRE_RENDER_STATS.EMIT_MS] = this.emitTimeThisFrame;
        this.stats[PRE_RENDER_STATS.CUSTOM_LAYER_MS] = this.customLayerTimeThisFrame;
        this.stats[PRE_RENDER_STATS.SPRITE_PACK_MS] = this.spritePackTimeThisFrame;
        this.stats[PRE_RENDER_STATS.SHADOW_Q_MS] = this.shadowQTimeThisFrame;
        // E-29. STAMP_LIGHTS_MS is contained in SHADOW_Q_MS above; do not add them.
        this.stats[PRE_RENDER_STATS.STAMP_LIGHTS_MS] = this.stampLightsTimeThisFrame;
        this.stats[PRE_RENDER_STATS.VISIBLE_LIGHTS_MS] = this.visibleLightsTimeThisFrame;
        this.stats[PRE_RENDER_STATS.VISIBILITY_MS] = this.visibilityTimeThisFrame;
        this.stats[PRE_RENDER_STATS.ADOBE_MS] = this.adobeTimeThisFrame;
    }
}

// Create singleton instance
self.preRenderWorker = new PreRenderWorker(self);
