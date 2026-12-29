// pre_render_worker.js - Pre-render worker for visibility, animation and render queue building
// Handles all visual calculations AFTER physics, BEFORE pixi_worker renders
// This worker is purely visual - no physics or game logic

import { cameraFloorScaleY, cameraHeightScaleY } from '../util/cameraView.js';
import { decorationZoomAlpha } from '../util/decorationZoom.js';
import { Transform as TransformImport, LINK_LIST_SEQ, LINK_LIST_COUNT, LINK_DRAW_FRAME, LINK_LIVES_ENDED } from '../components/transform.js';
import { RigidBody as RigidBodyImport } from '../components/rigidBody.js';
import { Collider as ColliderImport } from '../components/collider.js';
import { LightEmitter as LightEmitterImport } from '../components/lightEmitter.js';
import { SpriteRenderer as SpriteRendererImport } from '../components/spriteRenderer.js';
import { AdobeAnimComponent as AdobeAnimComponentImport } from '../components/adobeAnimComponent.js';
import { LpcAnimComponent as LpcAnimComponentImport } from '../components/lpcAnimComponent.js';
import { ShadowCaster as ShadowCasterImport } from '../components/shadowCaster.js';
import { FlashComponent as FlashComponentImport } from '../components/flashComponent.js';
import { preRenderSlice } from '../core/liveListLayout.js';
import { AbstractWorker } from './abstractWorker.js';
import { poseRotationLive } from '../box2d/box2dBodySync.js';
import { gbufWanted } from '../render/gbufWord.js';
import { Camera, FOLLOW_INPUT, FOLLOW_INPUT_LENGTH } from '../core/camera.js';
import { Sun } from '../core/sun.js';
import { Query as QueryImport } from '../core/query.js';
import { PIXI_KEYED_HEADER, PIXI_KEYED_HEADER_WORDS, PIXI_KEYED_POSE, emitTextureTablesLayout } from '../util/wasmMemoryMap.js';
import {
    calculateCameraScreenBounds,
    LIGHT_GLOW_EXTENT,
    LIGHT_GLOW_COMPACT_SPAN,
} from '../util/utils.js';
import { PRE_RENDER_STATS, createMultiWorkerStatsWriter } from '../util/workersUtils.js';
import { orderSortKey, spriteYSortKey, spriteSortFootY, zSortBand } from '../util/sortIndexByKey.js';
import { Time } from '../core/timeScale.js';
import { clockTime } from '../util/animationClock.js';
import {
    PRE_RENDER_DEFAULTS,
    LIGHTING_DEFAULTS,
    DECORATION_Y_SORT_SCALE,
    ENTITY_GLOW_SORT_BIAS,
} from '../util/configDefaults.js';
import { ySortEnabled, resolveSpritePipeline, PACK_GPU_SPRITES_PRERENDER } from '../render/rendererBackend.js';
import { Layer } from '../core/layer.js';
import {
    QUEUE_LIGHT, RENDER_QUEUE_SYNC_BEGUN, RENDER_QUEUE_SYNC_INTS,
    createViews as createRenderQueueViews, createRenderQueueCameraViews,
} from '../render/renderQueueLayout.js';
import { bindGpuPack } from '../render/gpuPackClient.js';
import { bindPainterRadix } from '../render/painterRadixClient.js';
import { keyedCastersLive } from '../render/shadowPack.js';
import {
    bindPreRenderCollect, LAND, screenCollectList, writeCollectColumns, writeCollectList, writeRootColumns, writeShadowLanding,
} from './preRenderCollectClient.js';
import { bindChildPlace, writeComposeColumns, writeRowColumns } from './childPlaceClient.js';
import { PLACE_ALOFT, PLACE_ANGLE, PLACE_ANGLE_CHILD, PLACE_MARKED, PLACE_MOVED, PLACE_TURNED } from '../core/childPlaceLayout.js';
import {
    bindEmitAdobe,
    bindPreRenderEmit,
    bumpEmitKeyEpoch,
    setEmitGpuPieces,
    setEmitKeyFrames,
    writeEmitAdobeAssets,
    writeEmitAdobeColumns,
    writeEmitGlowColumns,
    writeEmitLiquidFunColumns,
    writeEmitColumns,
    writeEmitTextures,
    writePersistColumns,
    EMIT_BOUNDS,
    EMIT_DECLINED,
    EMIT_NO_CASTERS,
    EMIT_PERSIST_MISS,
    EMIT_OTHERS_ONLY,
    EMIT_SEEN,
    EMIT_MARKS,
    EMIT_SORT_KEY,
    EMIT_TILES_DIRTY,
    EMIT_WARN_LF_START,
    EMIT_WARN_NO_ANIM,
    EMIT_WARN_NO_START,
    EMIT_Y_SORT,
} from './preRenderEmitClient.js';
import { pieceClipBases } from '../render/pieceClipTable.js';
import { ANIM_CLIP_MAX } from '../render/animRecord.js';
import { createGpuQueueViews } from '../render/gpuQueueLayout.js';
import { GpuSpritePack } from './preRender/gpuSpritePack.js';
import { DrawnPoseLists } from './preRender/drawnPoseLists.js';
import { bindLiquidFunRender } from '../render/liquidFunRender.js';
import { LiquidFun } from '../core/liquidFun.js';
import { AdobeAnimRegistry } from '../core/adobeAnimRegistry.js';
import { LIGHT_FOLLOW_MAX_PX } from '../core/lightingControl.js';
import { staticBlocks, staticSceneryGen } from '../core/staticScenery.js';
import { StaticSceneryGrid } from '../render/staticSceneryGrid.js';
import { devChecksOn, staticsAfterEmit, staticsBeforeEmit } from '../core/debug/devChecks.js';
import { memoryFence } from '../util/memoryFence.js';
import {
    FRAME_GAP,
    POSE_SLOTS,
    POSE_SYNC,
    newFrameGap,
    noteFrameStart,
    pickFrameByTime,
    poseSlotOf,
    poseStampWord,
    poseTimeOf,
} from '../util/poseSlots.js';
import { TIME_ORIGIN } from '../util/frameClock.js';
import { STAMP_LOGIC } from '../util/latencyStamp.js';
import {
    bindCapture,
    bindCaptureLocals,
    bindCaptureStatics,
    captureSlotOf,
    dropGoneEntities,
    holdCapture,
    livesEndedSince,
    releaseCapture,
} from '../util/logicCapture.js';
import { loadDropGoneKernel } from '../util/captureMarksClient.js';

// E-333: persist frames missed in a row before a queue rests from them, and the frames it rests (Predator never hits).
const PERSIST_MISS_LIMIT = 8;
const PERSIST_REST = 60;
// E-687, E-688: what the main queue's pose writers saw this frame (_poseSeen): a z that is not +0, a turn that is not
// (1, +0). The collect kernel's RESULTS[3] (preRenderCollect.c COLLECT_ALOFT, COLLECT_TURNED) and the emit's R_COUNTS[7]
// (preRenderEmit.c EMIT_ALOFT, EMIT_TURNED) carry the same bits.
const POSE_SEEN_ALOFT = 2;
const POSE_SEEN_TURNED = 4;
const POSE_SEEN = POSE_SEEN_ALOFT | POSE_SEEN_TURNED;
// N-722: a pose's z, rotC and rotS as the float32 columns hold them, read back as their bits (_notePose; childPlace.c too):
// a z word not 0 is a z that is not +0 (-0 and NaN included), a turn word ((rotC's bits ^ ONE_BITS) | rotS's bits) not 0
// a turn that is not (1, +0), with no compare of -0 or NaN and no division. ONE_BITS: 1.0f's bits.
const POSE_F32 = new Float32Array(3);
const POSE_U32 = new Uint32Array(POSE_F32.buffer);
const ONE_BITS = 0x3f800000;

// Hot code reads these as module consts, not imports. TurboFan folds a module
// const (and the typed arrays its class holds); an import is a cell it reads
// at run time. See HOW_WE_MEASURE, "Imports in hot code".
const Transform = TransformImport;
const RigidBody = RigidBodyImport;
const Collider = ColliderImport;
const LightEmitter = LightEmitterImport;
const SpriteRenderer = SpriteRendererImport;
const AdobeAnimComponent = AdobeAnimComponentImport;
const LpcAnimComponent = LpcAnimComponentImport;
const ShadowCaster = ShadowCasterImport;

const Query = QueryImport;

// No frame (preRenderEmit.c INVALID_TEXTURE): a frame id is under the atlas's frames, and 2^24 - 1 is exact as a float.
const INVALID_TEXTURE_ID = 0xFFFFFF;
/** DX-ONEPATH step 2: the frames in a row piece roots are held back (_pieceRootsGate) before pre-render says so. */
const PIECES_HELD_WARN = 120;
// Placeholders for render-queue columns until initialize() binds the real views.
const EMPTY_F32 = new Float32Array(0);
const EMPTY_U8 = new Uint8Array(0);
const EMPTY_U16 = new Uint16Array(0);
const EMPTY_U32 = new Uint32Array(0);
const EMPTY_I32 = new Int32Array(0);
const EMPTY_F64 = new Float64Array(0);

/**
 * E-07. Kinds of animation-row source, as numeric tags.
 *
 * `emitSpriteQueue` resolves one animation id per queued row. The label used to be
 * passed as a pre-built template string (`liquidFun:${pAnimIdx}` and two siblings)
 * and is read ONLY on the two warning branches of `_resolveAnimFrameStart`. Passing
 * a tag instead means the string is built only when a frame is already reporting a
 * missing texture, where the cost is irrelevant.
 *
 * Predator queues 20 000 swaying grass decorations, so this was ~20 000 string
 * concatenations per frame in a loop that runs 20 000 times per frame.
 */
const ANIM_LABEL_TAG = Object.freeze({
    LIQUID_FUN: 0,
});
const ANIM_LABEL_NAMES = Object.freeze(['liquidFun']);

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

/** Composite depth sort: worldY * scale + innerZ (entities, decorations, bullets) */
const Y_SORT_K = DECORATION_Y_SORT_SCALE;
// The sort key of the renderable being collected (E-86). collectRenderable and _writeRenderable are
// too big for TurboFan to inline into the collect loops, and the key passed as an argument was a
// heap number per visible bullet and glow. Callers write it here first.
// Sprites (types 0 and 6) need none: _writeRenderable stores their drawn Y.
const COLLECT_Y = new Float64Array(1);
/**
 * PreRenderWorker - Handles all visual pre-calculations before rendering
 *
 * Responsibilities:
 * 1. Entity visibility; consume decoration/bullet visible lists from misc_worker
 * 2. Animation frame advancement for entities
 * 3. Building main render queue (sortKey for the CPU painter)
 * 4. Building the shadow casters' rows (the sun's, and the stamps for each casting lamp's tile)
 *
 * Data Flow:
 * - Reads: Transform, SpriteRenderer, DecorationComponent, LightEmitter, ShadowCaster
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
        this.adobeTimeThisFrame = 0;

        // Entity and particle counts
        this.globalEntityCount = 0;
        this.liquidFun = null;
        this.liquidFunMaxCount = 0;
        // HEAP prev pose latch (replaces thin SAB px/py after zero-copy bind)
        this._prevLfX = null;
        this._prevLfY = null;
        this._prevLfCount = 0;
        /** LiquidFun's reorders (liquidFunRender.js) at the last snapshot: after one, an index is another particle's. */
        this._lfReorders = 0;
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
        // N-718: each queue slot's word for the logic frame it draws (_latchCapture's held frame), and the one being written.
        this.renderQueueCaptureFrameBuffers = [new Int32Array(1), new Int32Array(1)];
        this.renderQueueCaptureFrame = new Int32Array(1);
        // DX-GPUANIM phase 4: each queue slot's animation clock (renderQueueLayout's RENDER_QUEUE_ANIM_CLOCK_OFFSET).
        this.renderQueueAnimClockBuffers = [null, null];
        this.renderQueueAnimClock = null;
        // LW-6: each queue slot's light pass inputs for the lighting worker (QUEUE_LIGHT doubles; empty: none).
        this.renderQueueLightInputBuffers = [EMPTY_F64, EMPTY_F64];
        // N-684: each queue slot's particle clock (renderQueueLayout's RENDER_QUEUE_PARTICLE_CLOCK_OFFSET; empty: none),
        // and the one being written (_writeParticleClock).
        this.renderQueueParticleClockBuffers = [EMPTY_F64, EMPTY_F64];
        this.renderQueueParticleClock = EMPTY_F64;

        // Sync buffer for coordination: [readyFrame, consumedFrame, begun frame (LW-6)]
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
        // DX-WORLD3D: each row's height above the floor (px), which the renderer lifts it by.
        this.renderQueueZ = EMPTY_F32;
        this.renderQueueAlpha = EMPTY_F32;
        this.renderQueueTint = EMPTY_U32;
        this.renderQueueTextureId = EMPTY_U32;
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
        /** N-563: the queue's repeats column (renderQueueLayout.js). */
        this.renderQueueRepeats = EMPTY_U32;
        // Sprites whose animation moved to a new frame on the last persist frame (a new texture).
        this._persistFramesMoved = 0;
        // E-98g: rows the last persist check repaired (a frame another buffer moved). Bumps staticGen.
        this._persistFramesRepaired = 0;
        // E-102b. The tileMode columns a repeating sprite has written (one per queue buffer, and per
        // custom layer's). A column set starts at zero and only that branch writes anything else, so
        // until it has, the other rows need not write zeros there (repeat, tile mode, offsets, muls).
        this._tiledTileColumns = new Set();
        this.renderQueueType = EMPTY_U8;
        /** F11: the GPU queue's sprites, packed by pre-render (src/workers/preRender/gpuSpritePack.js). */
        this._spritePack = new GpuSpritePack(this);
        /** The emit kernel (E-112), bound when the emit's columns live in the render-queue memory. */
        this._emitWasm = null;
        /** E-177: the scene keys its main queue's frames (the resync header laid out): the emit writes the key column. */
        this._keyedFrames = false;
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
        // E-333: persist misses in a row, and the frames left of a rest from persist tries.
        this._persistMisses = 0;
        this._persistRest = 0;
        // Tests that drive persist frames by hand set it to Infinity: no rest.
        this._persistMissLimit = PERSIST_MISS_LIMIT;
        // E-557, the keyed persist frames: the queue frame of the last hit and how many came in a row up to it (3 at most);
        // whether their sprites' last emitted frames stay behind (persist_seen); whether a buffer's keys may hold marks; the
        // last queue frame a change was marked in.
        this._keyedHitFrame = 0;
        this._keyedHits = 0;
        this._keyedSeenBehind = false;
        this._keyedMarks = new Uint8Array(2).fill(1);
        this._keyedChangeFrame = 0;
        /**
         * DX-GPUANIM phase 6: the registry's piece clips (pieceClipTable.js pieceClipBases, as Pixi's clip table counts them,
         * at most a record's), set with the emit's asset tables; piece roots go as one row while Pixi's PIECES says the same.
         */
        this._emitPieceClips = 0;
        /** DX-GPUANIM phase 6 step 7: the piece instances the entities queue's last emit left to the GPU (0: none). */
        this._emitPieceInstances = 0;
        /** DX-ONEPATH step 2: the frames in a row the piece roots were held back (_pieceRootsGate), and whether it was said. */
        this._piecesHeldFrames = 0;
        this._piecesHeldWarned = false;
        /** The sprite collect kernel (W4b), bound when a scene without physics keeps Transform in that memory. */
        this._collectWasm = null;
        /** The held frame's walk for the entities gone since (logicCapture.js dropGoneEntities), in WebAssembly. */
        this._dropGone = null;
        /**
         * DX-ONEPATH: this frame's sprite collect wrote every row's pose into the queue buffer itself (E-98d), through the
         * kernel alone, each the word that buffer held (preRenderCollect.c put_pose): with the persist walk's own words the
         * same, the buffer holds what it held two queue frames ago (the keyed header's SAME, emitSpriteQueue).
         */
        this._collectSame = false;
        /**
         * E-687, E-688: what the main queue's pose words written this frame held (POSE_SEEN_ALOFT, POSE_SEEN_TURNED), or-ed
         * by each writer: the collect kernel, the JS collect (_notePose), the children placed and the emit. None set,
         * the keyed header's POSE word tells Pixi no row has a z, or a turn (emitSpriteQueue). Cleared with the frame's
         * collector (buildRenderQueue).
         */
        this._poseSeen = 0;
        /**
         * How many of each queue buffer's first rows hold no turn and no z, by its last frame's _poseSeen, and the count for
         * the buffer this frame's collect writes (_bindCollectPoses).
         */
        this._flatRows = [0, 0];
        this._collectFlatRows = 0;
        /** Whether a shadow may fall in the view this frame from past it, and how far shadows land (_findShadowReach). */
        this._shadowsLand = false;
        this._land = new Float64Array(LAND.LENGTH);
        /** How far past each side of the cull's box the static scenery's walk reaches (_sceneryPads). */
        this._pads = new Float64Array(4);
        // Whether this frame's sprite walk wrote the collect kernel's table, which the piece roots' walk goes on with.
        this._collectTableWritten = false;
        /**
         * F11: the poses Pixi draws a mesh, a light's pool and an attached decoration's parent at, listed with each queue
         * frame (src/workers/preRender/drawnPoseLists.js).
         */
        this._poseLists = new DrawnPoseLists(this);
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
        /** The camera this frame draws, before shake (Camera.stepDrawnCamera): [zoom, x, y, rotation]. */
        this._drawnCam = Float64Array.of(1, 0, 0, 0);
        /** The followed entity as this frame draws it, for the camera's follow (camera.js FOLLOW_INPUT). */
        this._cameraFollow = new Float64Array(FOLLOW_INPUT_LENGTH);
        /** The followed entity's drawn pose ([x, y, rotC, rotS], _displayPose). */
        this._cameraPose = Float64Array.of(0, 0, 1, 0);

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
        /** N-677: this frame's number, stamped in Transform.links (LINK_DRAW_FRAME) before the collect; never 0. */
        this._drawFrame = 0;
        // DX-STATICSGEN (debug checks on): sprite statics written without their marks, named by the entity's class.
        this._staticsCheck = false;
        this._registeredClassList = [];
        this._entityClassNameOf = (e) => this._entityClassName(e);

        // Scratch for published physics pose / Transform (no per-call alloc)
        // Display pose scratch: [x, y, rotC, rotS]. A typed array, as Chrome boxed the
        // doubles stored into an object's x and y here: two heap numbers per drawn
        // entity per frame, 17.6 MB/s in Predator (E-66).
        this._displayPoseOut = Float64Array.of(0, 0, 1, 0);
        // N-678: what an entity's attached decorations and its light's halo are drawn at this frame (_drawnPose: the
        // pose its sprite was collected at): [x, y, rotC, rotS, z]; per entity, the main collector's row of its sprite or
        // piece root this frame (the collect's region of the memory, bound at init; a row is its entity's only while it
        // is below _renderableCount and holds that entity). E-702: the collect kernel writes it beside each row in a
        // frame whose collect follows one that asked a drawn pose (_rowIndexAsked), and _writeRenderable beside each row
        // the JS writes; in another frame _indexRows builds it from the rows below _rowsIndexedTo as _drawnPose needs it.
        this._drawnPoseOut = Float64Array.of(0, 0, 1, 0, 0);
        this._spriteRowOf = EMPTY_I32;
        this._rowIndexByKernel = false;
        this._rowIndexAsked = false;
        this._rowsIndexedTo = 0;
        this.backpressure = true;

        // Physics pose publish latch (mirror renderQueueSync)
        this._rbActive = null;
        // DX-PARENT: the children logic publishes (Transform.childList; N-711), composed each frame from their parent's
        // drawn pose (_composeChildren) by the children passes' kernel (WS-7, wasm/childPlace.c; null without the collect's
        // regions: no child composed), in its region of the engine block (childPlaceLayout.js), bound at init: 1 where
        // _displayPose gives that pose, the pose (float32 columns, as logic's walk composes), and this frame's children.
        this._childPlace = null;
        this._childMark = new Uint8Array(0);
        this._childPoseX = new Float32Array(0);
        this._childPoseY = new Float32Array(0);
        this._childPoseC = new Float32Array(0);
        this._childPoseS = new Float32Array(0);
        this._childMarked = new Int32Array(0);
        this._childMarkedCount = 0;
        // The kernel's results words, the children it hands back for their row's sort key, and such a child's pose.
        this._childResults = new Int32Array(0);
        this._childBack = new Int32Array(0);
        this._childSortPose = Float64Array.of(0, 0, 1, 0);

        // Pose smoothing (preRender.interpolation) - self-measured physics-step
        // timing, no cross-worker config needed. Computed once per tick in
        // _latchPose(), consumed per-entity in _displayPose()/LiquidFun collect.
        this.interpolatePhysicsPose = false;
        // The viewport test is skipped while the cull box holds the whole world (calculateCameraBounds, each frame).
        this.skipCull = false;
        // preRender.skipCull: -1 by the world and the box (null), 1 always skip (true), 0 always cull (false).
        this._skipCullMode = -1;
        this._poseLastSeenReadyFrame = 0;
        this._poseLastChangeWallClock = 0;
        this._poseMeasuredIntervalMs = 0;
        this._poseAlpha = 1; // interpolate: 0..1 progress toward the latched frame
        // N-701: the pose frame _pickPose took last (0: none), and the gap between this worker's frames (poseSlots.js
        // newFrameGap: its last frame start, performance.now(), and half the smoothed gap, which both picks take).
        this._pickedPose = 0;
        this._pickGap = newFrameGap();
        // N-701: the logic frames' capture (logicCapture.js; null without the collect's regions), the frame this frame
        // draws from it (0: none, Transform's live columns), whether Transform's columns point at its slot, the live
        // columns they point at otherwise, and the held frame's camera words, input stamp (E-197) and simulation clock.
        this._capture = null;
        this._heldFrame = 0;
        this._captureBound = false;
        this._liveX = new Float32Array(0);
        this._liveY = new Float32Array(0);
        this._liveRotC = new Float32Array(0);
        this._liveRotS = new Float32Array(0);
        this._liveZ = new Float32Array(0);
        this._liveActive = new Uint8Array(0);
        // N-714: the held slot's local poses of the children under a body (logicCapture.js copyChildLocals) and the
        // frame each was copied in (a slot's, the first one's until a frame is held).
        this._heldLocalX = new Float32Array(0);
        this._heldLocalY = new Float32Array(0);
        this._heldLocalRot = new Float32Array(0);
        this._heldLocalZ = new Float32Array(0);
        this._heldLocalFrame = new Int32Array(0);
        this._captureCamera = new Float32Array(0);
        this._captureStamp = 0;
        this._captureSim = NaN;
        /**
         * The static scenery's counter as the held frame's copy began, and its blocks' counts (E-721): the static grid is
         * brought up to that frame.
         */
        this._captureStaticGen = 0;
        this._captureStaticBlocks = EMPTY_I32;
        /** The live ones (staticScenery.js staticBlocks), for a frame with none held. */
        this._staticBlocks = EMPTY_I32;

        // Texture metadata
        this.animationFrameStart = null;
        this.animationFrameCount = null;
        this.proxyToGlobalAnim = null;
        this.animationNameToIndex = null;

        // Renderable collector (struct-of-arrays for better cache locality)
        this._renderableY = null;
        this._renderableType = null;
        this._renderableIndex = null;
        // E-98d, N-501. Where the collect writes poses: the main queue's own x, y, rotC, rotS columns, collector row i
        // at queue row i, which the emit reads (a held piece root's later rows move up, each read before it is
        // overwritten). Then the persist frame has no pose copy left to do.
        this._collectPx = EMPTY_F32;
        this._collectPy = EMPTY_F32;
        this._collectRotC = EMPTY_F32;
        this._collectRotS = EMPTY_F32;
        this._collectZ = EMPTY_F32;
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
        // Per-frame cached camera bounds (avoids redundant calculateCameraBounds calls)
        this._frameCameraBoundsValid = false;

        // Whether the scene's shadows are on (data.shadows with ShadowCaster): the casters' cull reads it, and the piece
        // roots' gate (_piecesCastKeyed). The shadows' pack is the lighting worker's (LW-6).
        this.shadowsEnabled = false;

        // Stats tracking
        this.shadowsUpdatedThisFrame = 0;
        this.visibleEntitiesCount = 0;
        this.visibleParticlesCount = 0;
        this.skippedFramesThisFrame = 0;

        // One-shot cap warnings. These are only checked on truncation paths.
        this._renderQueueOverflowWarned = false;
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
        this._decorationZoomAlpha = 1;
        this._emitWriteCount = 0;
        /** E-216: the glow rows (type 3) this frame's collect put in the queue. */
        this._frameGlowRows = 0;
        this._emptyAdobeEntities = null;
        this._columnSnapshot = null;
        this._lightGlowAsSprite = false;
        this._glowEmit = false;
        this._glowLayerAlpha = 1;
        this._emitSource = null;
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

    _livingSlice(spec) {
        return preRenderSlice(spec);
    }

    /**
     * Initialize the pre-render worker, in steps (F11): its settings and counts; with a render queue, the queue's two
     * buffers, the emit's state and the kernels on the render-queue memory, and the custom layers' queues; the texture
     * metadata.
     */
    async initialize(data) {
        this._initSettings(data);

        // RENDER QUEUE (double buffered)
        if (data.renderQueue && data.renderQueue.dataA && data.renderQueue.dataB) {
            this._initQueueBuffers(data);
            await this._initQueueKernels(data);
            this._initCustomLayerQueues(data);
        }

        // TEXTURE METADATA
        if (data.textureMetadata) this._initTextureMetadata(data);

        // Component SoA views are per-scene. Drop the cached sort-line binding
        // so it can never outlive them (a cached null would silently pin every
        // sort line to the pose for the rest of the session).
        this._spriteSortArrays = null;
        this._spritePack.gbufOn = gbufWanted(this.config, data.spritesheetMetadata?.atlas ?? null);

        // The casters' cull and the piece roots' gate read whether the shadows are on (their pack is the lighting
        // worker's, LW-6).
        this.shadowsEnabled = !!(data.shadows && data.shadows.enabled && data.buffers?.componentData?.ShadowCaster);
    }

    /** initialize's first step: the settings the config gives, and the scene's counts. */
    _initSettings(data) {
        const preRenderConfig = this.config.preRender || {};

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
        this.liquidFunMaxCount = data.liquidFunMaxCount || 0;
        if (data.buffers?.liquidFunRender && this.liquidFunMaxCount > 0) {
            this.liquidFun = bindLiquidFunRender(data.buffers.liquidFunRender, this.liquidFunMaxCount, data.buffers.liquidFunRenderByte | 0);
        }
        this._poseLists.bind(data.buffers, this.globalEntityCount);
        this.maxDecorations = data.maxDecorations || 0;
        this.maxBullets = data.maxBullets || 0;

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
        this._zBand = zSortBand(this.config.worldHeight || 0);
        this._glowLayerAlpha = 1;
    }

    /** initialize's step: the render queue's sync and its two buffers' views, the first one bound for writing. */
    _initQueueBuffers(data) {
        this.renderQueueEnabled = true;
        this.renderQueueMaxItems = data.renderQueue.maxItems;

        // Initialize sync buffer for coordination with pixi_worker
        this.renderQueueSync = new Int32Array(data.renderQueue.sync);
        // LW-6: [ready, given back, begun]: the lighting worker reads a slot behind this worker and checks the begun word.
        if (this.renderQueueSync.length < RENDER_QUEUE_SYNC_INTS) {
            throw new Error(`[PRE_RENDER] the render queue's sync holds ${this.renderQueueSync.length} words, not `
                + `${RENDER_QUEUE_SYNC_INTS} (ready, given back, begun: renderQueueLayout.js RENDER_QUEUE_SYNC_BYTES)`);
        }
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
            this.renderQueueCaptureFrameBuffers[bufIdx] = camViews && camViews.captureFrame ? camViews.captureFrame : new Int32Array(1);
            this.renderQueueAnimClockBuffers[bufIdx] = camViews ? camViews.animClock : null;
            this.renderQueueLightInputBuffers[bufIdx] = camViews && camViews.lightInputs ? camViews.lightInputs : EMPTY_F64;
            this.renderQueueParticleClockBuffers[bufIdx] = camViews && camViews.particleClock ? camViews.particleClock : EMPTY_F64;
        }

        // Set initial write buffer (will be updated each frame)
        this._setWriteBuffer(0);
    }

    /**
     * initialize's step: the emit's state in the render-queue memory (the texture lookup, the frame index, the collector,
     * the LiquidFun rows' previous positions, the persist columns) and the kernels on it (the emit, the sprite collect,
     * and with a GPU queue the painter sort and the pack), bound side by side.
     */
    async _initQueueKernels(data) {
        const maxItems = this.renderQueueMaxItems;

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
            this.entityLastTextureId = new Uint32Array(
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
        this._staticBlocks = staticBlocks();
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
        // the painter sort (W10) and the pack (E-76 W9).
        const collectLayout = data.renderQueueLayout?.collect || null;
        const gpuQueueOn = !!(data.gpuQueue && data.gpuQueue.dataA && data.gpuQueue.dataB && data.gpuQueue.caps);
        const painterLayout = gpuQueueOn ? data.renderQueueLayout?.preRenderPainter || null : null;
        const painterOn = gpuQueueOn && this._ySort && painterLayout !== null;
        if (painterOn && painterLayout.rows < maxItems) {
            throw new Error(`[PRE_RENDER] the painter state holds ${painterLayout.rows} rows for a queue of ${maxItems}`);
        }
        const packOn = gpuQueueOn && !!data.renderQueueMemory && !!data.renderQueueLayout;
        // The binders and loadWasmKernel name the kernel in every error they throw (N-303 CR-21).
        const childPlaceOn = !!collectLayout && (collectLayout.entities | 0) === this.globalEntityCount;
        const [emitBound, collectBound, painterBound, packBound, childPlaceBound, dropGoneBound] = await Promise.all([
            bindPreRenderEmit(data.renderQueueMemory, emitLayout),
            collectLayout ? bindPreRenderCollect(data.renderQueueMemory, collectLayout) : null,
            painterOn ? bindPainterRadix(data.renderQueueMemory, painterLayout) : null,
            packOn ? bindGpuPack(data.renderQueueMemory, data.renderQueueLayout) : null,
            childPlaceOn ? bindChildPlace(data.renderQueueMemory, collectLayout) : null,
            collectLayout ? loadDropGoneKernel(data.renderQueueMemory) : null,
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
        // WS-7: the children passes' kernel and its region.
        this._bindChildPlace(childPlaceBound);
        // E-702: the row index the collect writes (_drawnPose's), an entity's row of the main collector this frame.
        this._spriteRowOf = collectLayout
            ? new Int32Array(emitBuffer, collectLayout.rowOfByte, collectLayout.entities | 0)
            : EMPTY_I32;
        // N-701: the logic frames' capture, beside Transform in the same memory (logicCapture.js).
        this._capture = collectLayout
            ? bindCapture(data.renderQueueMemory.buffer, collectLayout.logicPoseHeaderByte | 0, collectLayout.logicPoseBytes,
                collectLayout.entities | 0)
            : null;
        if (this._capture !== null) {
            // N-714: the children's local poses logic copies, in the scene's buffer of them.
            bindCaptureLocals(this._capture, data.buffers?.captureLocals || null);
            this._holdChildLocals(this._capture.slots[0]);
            bindCaptureStatics(this._capture, staticBlocks(), data.buffers?.captureStatics || null);
            this._dropGone = dropGoneBound;
        }
        // W4c: in the memory, where the emit kernel's persist path reads them.
        const persistRows = emitLayout.persistRows === maxItems ? maxItems : 0;
        const persistView = (Type, byte, b) => (persistRows
            ? new Type(emitBuffer, byte + b * persistRows * Type.BYTES_PER_ELEMENT, persistRows)
            : new Type(maxItems));
        this._persistEntity = [0, 1].map((b) => persistView(Int32Array, emitLayout.persistEntityByte, b));
        this._persistType = [0, 1].map((b) => persistView(Uint8Array, emitLayout.persistTypeByte, b));
        this._persistFrame = [0, 1].map((b) => persistView(Uint16Array, emitLayout.persistFrameByte, b));
        this._persistAnim = [0, 1].map((b) => persistView(Uint16Array, emitLayout.persistAnimByte, b));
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
            // F11: the sprites' pack (the painter sort W10 and gpuPack.wasm E-76 W9, both bound above with the emit).
            this._spritePack.bind(caps, maxItems, painterOn, painterBound, packBound, data.renderQueueMemory,
                data.renderQueueLayout);
        }
    }

    /** initialize's step: each custom sprite layer's collector and its two queue buffers. */
    _initCustomLayerQueues(data) {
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
                    type: inMemory ? new Uint8Array(lrq.dataA, at + 28 * layerMax, layerMax) : new Uint8Array(layerMax),
                    index: inMemory ? new Int32Array(lrq.dataA, at + 4 * layerMax, layerMax) : new Int32Array(layerMax),
                    stashX: f32(2),
                    stashY: f32(3),
                    stashRotC: f32(4),
                    stashRotS: f32(5),
                    stashZ: f32(6),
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

    /** initialize's step: the texture metadata, and the emit kernel's copy of it. */
    _initTextureMetadata(data) {
        this.animationFrameStart = data.textureMetadata.animationFrameStart;
        this.animationFrameCount = data.textureMetadata.animationFrameCount;
        this.proxyToGlobalAnim = data.textureMetadata.proxyToGlobalAnim;
        this.animationNameToIndex = data.textureMetadata.animationNameToIndex;
        this.frameWidth = data.textureMetadata.frameWidth;   // Uint16Array[textureId]
        this.frameHeight = data.textureMetadata.frameHeight; // Uint16Array[textureId]
        this._staticGrid.bindFrameSizes(this.frameWidth, this.frameHeight);
        // E-112: the kernel's copy of it, in the region the page sized from this metadata (DX-ONEPATH decision 2).
        if (this._emitWasm !== null && !writeEmitTextures(this._emitWasm, data.textureMetadata)) {
            const L = this._emitWasm.layout;
            throw new Error('[PRE_RENDER] the texture metadata does not fit the emit kernel\'s tables: they need '
                + `${emitTextureTablesLayout(data.textureMetadata).bytes} bytes where the page gave ${L.texturesBytes}, `
                + 'or animationFrameStart/animationFrameCount have a hole');
        }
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
        this.renderQueueRepeats = buffer.repeats;
        this.renderQueueX = buffer.x;
        this.renderQueueY = buffer.y;
        this.renderQueueShadowH = buffer.shadowH;
        this.renderQueueShadowOffX = buffer.shadowOffX;
        this.renderQueueShadowOffY = buffer.shadowOffY;
        this.renderQueueScaleX = buffer.scaleX;
        this.renderQueueScaleY = buffer.scaleY;
        this.renderQueueRotC = buffer.rotC;
        this.renderQueueRotS = buffer.rotS;
        this.renderQueueZ = buffer.z;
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
        this.renderQueueCaptureFrame = this.renderQueueCaptureFrameBuffers[bufferIdx];
        this.renderQueueAnimClock = this.renderQueueAnimClockBuffers[bufferIdx];
        this.renderQueueParticleClock = this.renderQueueParticleClockBuffers[bufferIdx];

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
     * The newest pose physics has published, taken as the frame starts. Pre-render waits for no worker (R-2869: each has
     * the whole vsync for its own work), so this is mostly physics's pose of a vsync earlier. _latchPose marks it
     * consumed (poseSync[1]), which lets physics publish the next one (posePublishBlocked) into a slot of the ring that
     * neither this frame nor its previous one is in (src/util/poseSlots.js).
     */
    latchPhysicsPose() {
        this._latchPose();
        if (this.renderQueuePoseReady) this.renderQueuePoseReady[0] = this._poseReadyFrame;
    }

    /**
     * E-197: this queue shows the newer of the input logic acted on in the frame drawn (body-less entities) and the one
     * the latched pose was stepped with. After _latchCapture: a held logic frame's own stamp (logicCapture.js), the
     * live word (STAMP_LOGIC) only when the live columns are drawn; the live word is logic's newest frame, a frame newer
     * than the one held, so the lag read short by about a frame.
     */
    _stampQueue() {
        if (!this.renderQueueStamp || this._latency === null) return;
        const sync = this.poseSync;
        const ready = this._poseReadyFrame;
        const pose = sync && sync.length > POSE_SYNC.STAMP_5 && ready > 0 ? sync[poseStampWord(poseSlotOf(ready))] : 0;
        const logic = this._heldFrame !== 0 ? this._captureStamp : Atomics.load(this._latency.i32, STAMP_LOGIC);
        this.renderQueueStamp[0] = pose > logic ? pose : logic;
    }

    pixiIsMoreThanOneFrameBehind() {
        if (!this.backpressure || !this.renderQueueSync || this.renderQueueFrame <= 0) return false;
        const consumedFrame = Atomics.load(this.renderQueueSync, 1);
        return this.renderQueueFrame > consumedFrame + 1;
    }

    selectWriteBuffers() {
        if (!this.renderQueueEnabled) return;
        const writeBufferIndex = this._queueBuf;
        // LW-6: the frame this one writes, begun, before any of its slot is: the lighting worker, which reads the slot of
        // the frame two before, throws away what it read when it sees this reach that frame + 2 after its reads.
        Atomics.store(this.renderQueueSync, RENDER_QUEUE_SYNC_BEGUN, this.renderQueueFrame + 1);
        this._setWriteBuffer(writeBufferIndex);
    }

    /**
     * The camera this frame draws: the one place a follow eases (Camera.stepDrawnCamera), once a drawn frame, over the
     * frame's simulation ms, toward where the followed entity is drawn this frame (_followedPose), so the camera and the
     * entity come from the same frame (N-701), then the shake.
     * @param {number} [simMs]
     */
    latchCamera(simMs = 0) {
        if (!this.cameraData) return;
        // N-701: the camera words of the logic frame drawn (its zoom is never 0: a capture with no camera has none).
        const held = this._heldFrame !== 0 && this._captureCamera[0] > 0;
        const followed = Camera.readDrawnWords(held ? this._captureCamera : Camera._data);
        this._cameraFollow[FOLLOW_INPUT.ACTIVE] = 0;
        if (followed >= 0) this._followedPose(followed, held);
        const cam = Camera.stepDrawnCamera(simMs, this._cameraFollow, this._drawnCam);
        const shake = Camera.advanceShake(simMs);
        this._frameCameraZoom = cam[0];
        this._frameCameraX = cam[1] + shake.x;
        this._frameCameraY = cam[2] + shake.y;
        this._frameCameraRot = cam[3];
        if (this.renderQueueCamera) {
            this.renderQueueCamera[0] = this._frameCameraZoom;
            this.renderQueueCamera[1] = this._frameCameraX;
            this.renderQueueCamera[2] = this._frameCameraY;
            if (this.renderQueueCamera.length > 3) {
                this.renderQueueCamera[3] = this._frameCameraRot || 0;
            }
        }
    }

    /**
     * The followed entity as this frame draws it, into _cameraFollow: its drawn pose (_displayPose: a body's latched
     * pose, a child's composed one, else the logic frame's), a body's velocity, and the clock of the logic frame drawn
     * (NaN without one). Nothing when the entity is not in the frame.
     * @param {number} e
     * @param {boolean} held whether a logic frame is held (_latchCapture)
     */
    _followedPose(e, held) {
        const active = Transform.active;
        if (e >= active.length || active[e] !== 1) return;
        const follow = this._cameraFollow;
        const pose = this._cameraPose;
        this._displayPose(e, pose);
        follow[FOLLOW_INPUT.ACTIVE] = 1;
        follow[FOLLOW_INPUT.X] = pose[0];
        follow[FOLLOW_INPUT.Y] = pose[1];
        const vx = RigidBody.vx;
        const rb = this._rbActive;
        if (vx && rb && rb[e]) {
            follow[FOLLOW_INPUT.VX] = vx[e];
            follow[FOLLOW_INPUT.VY] = RigidBody.vy[e];
            follow[FOLLOW_INPUT.HAS_VELOCITY] = 1;
        } else {
            follow[FOLLOW_INPUT.HAS_VELOCITY] = 0;
        }
        follow[FOLLOW_INPUT.TIME] = held ? this._captureSim : NaN;
    }

    resetFrameCounters() {
        this._frameGlowRows = 0;
        this.visibleEntitiesCount = 0;
        this.visibleParticlesCount = 0;
        this.shadowsUpdatedThisFrame = 0;
        this._renderableCount = 0;
        this._rowsIndexedTo = 0;
        this._rowIndexByKernel = false;
        this._entitySortY = this._entityYSort();
        this._decorationZoomAlpha = decorationZoomAlpha(this._frameCameraZoom, this.decorationFadeStartZoom, this.decorationHideZoom);
        this._emitWriteCount = 0;
        this._frameCameraBoundsValid = this.cameraData !== null;
        if (this._frameCameraBoundsValid) this.calculateCameraBounds();
        this.collectTimeThisFrame = 0;
        this.sortTimeThisFrame = 0;
        this.emitTimeThisFrame = 0;
        this.customLayerTimeThisFrame = 0;
        this.spritePackTimeThisFrame = 0;
        this.adobeTimeThisFrame = 0;
    }

    packSpriteAndShadowQueues() {
        this._writeLightInputs();
        if (!this.gpuQueueBuffers) return;
        this._spritePack.pack(this.gpuQueueBuffers[this._queueBuf]);
    }

    /**
     * LW-6: the light pass's inputs into this frame's queue slot (renderQueueLayout.js QUEUE_LIGHT), for the lighting
     * worker, which reads them from the newest published slot: the camera the frame was built with (in doubles), the
     * canvas, and the piece roots' instances its emit left to the GPU.
     */
    _writeLightInputs() {
        const v = this.renderQueueLightInputBuffers[this._queueBuf];
        if (v.length === 0) return;
        v[QUEUE_LIGHT.ZOOM] = this._frameCameraZoom;
        v[QUEUE_LIGHT.X] = this._frameCameraX;
        v[QUEUE_LIGHT.Y] = this._frameCameraY;
        v[QUEUE_LIGHT.ROTATION] = this._frameCameraRot;
        v[QUEUE_LIGHT.CANVAS_W] = this.canvasWidth;
        v[QUEUE_LIGHT.CANVAS_H] = this.canvasHeight;
        v[QUEUE_LIGHT.PIECES] = this._emitPieceInstances;
    }

    /**
     * N-684. The frame's particle clock into its queue slot (renderQueueLayout.js RENDER_QUEUE_PARTICLE_CLOCK_OFFSET): the
     * least of the logic workers' frame clocks (latencyStamp.js logicDone), read right before the collect reads the
     * poses those frames wrote. The renderer draws the frame's particles at it, so the particles a follower (or a tick)
     * emitted in a logic frame whose poses the collect did not read yet are not born in this frame: their entity is drawn
     * where it was. The frame chain's count, loaded first, orders these reads after the logic frames' stores. NaN while a
     * logic worker has no frame out, or with no logic worker: the renderer draws at its own clock.
     */
    _writeParticleClock() {
        const out = this.renderQueueParticleClock;
        if (out.length === 0) return;
        // N-701: the logic frame drawn is the held capture's, whose clock it carries.
        if (this._heldFrame !== 0) {
            out[0] = this._captureSim;
            return;
        }
        const latency = this._latency;
        if (latency === null || latency.logicDone.length === 0) {
            out[0] = NaN;
            return;
        }
        if (this._frameChain !== null) Atomics.load(this._frameChain, 0);
        const done = latency.logicDone;
        let least = done[0];
        for (let w = 1; w < done.length; w++) {
            const d = done[w];
            if (d < least || d !== d) least = d;
        }
        out[0] = least;
    }

    publishFrame() {
        if (!this.renderQueueSync) return;
        this.renderQueueFrame++;
        this._queueBuf ^= 1;
        Atomics.store(this.renderQueueSync, 0, this.renderQueueFrame);
        // Every waiter: the renderer, and the debug canvas while it draws (debugCanvas.js startLoop). Waking one, the
        // first to wait, could wake the debug canvas and leave the renderer asleep to its timeout.
        Atomics.notify(this.renderQueueSync, 0);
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
        this._latchCapture();
        this._stampQueue();
        this._composeChildren();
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
        // N-684: the clock of the logic frames whose poses the collect below reads, which the frame's particles are drawn at.
        this._writeParticleClock();

        const detail = this.collectDetailedStats;
        let started = 0;
        if (detail) started = performance.now();
        this.collectVisibleLiquidFun();
        const meshPoseFrom = this._renderableCount;
        this._findShadowReach();
        this._stampDrawFrame();
        this.collectVisibleEntities();
        // ADOBE_MS: the Adobe characters' cull and collect, a part of COLLECT_MS.
        let adobeStarted = 0;
        if (detail) adobeStarted = performance.now();
        this.collectVisibleAdobeAnimations();
        if (detail) this.adobeTimeThisFrame = performance.now() - adobeStarted;
        const poseLists = this._poseLists;
        poseLists.writeMeshPoses(meshPoseFrom);
        poseLists.writeLightPoses();
        poseLists.writeParentPoses();
        if (detail) this.collectTimeThisFrame = performance.now() - started;

        this.buildRenderQueue(deltaTime);

        if (detail) started = performance.now();
        this.buildCustomLayerQueues(deltaTime);
        if (detail) this.customLayerTimeThisFrame = performance.now() - started;

        this.packSpriteAndShadowQueues();

        this.publishFrame();
        this._releaseCapture();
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
        this.renderQueueZ = views.z;
        this.renderQueueAlpha = views.alpha;
        this.renderQueueTint = views.tint;
        this.renderQueueTextureId = views.textureId;
        this.renderQueueAnchorX = views.anchorX;
        this.renderQueueAnchorY = views.anchorY;
        this.renderQueueKey = views.key || EMPTY_U32;
        this.renderQueueAnimStart = views.animStart || EMPTY_U32;
        this.renderQueueAnimWord = views.animWord || EMPTY_U32;
        this.renderQueuePieces = views.pieces || EMPTY_U8;
        this.renderQueueRepeats = views.repeats;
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
        saved.z = this.renderQueueZ;
        saved.alpha = this.renderQueueAlpha;
        saved.tint = this.renderQueueTint;
        saved.textureId = this.renderQueueTextureId;
        saved.anchorX = this.renderQueueAnchorX;
        saved.anchorY = this.renderQueueAnchorY;
        saved.key = this.renderQueueKey;
        saved.animStart = this.renderQueueAnimStart;
        saved.animWord = this.renderQueueAnimWord;
        saved.pieces = this.renderQueuePieces;
        saved.repeats = this.renderQueueRepeats;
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
     * Whether a shadow may fall in the view from a caster past it (_shadowsLand), and how far shadows land from their casters'
     * feet (_land, by LAND). The caster rows come from the collected rows alone, so the collect keeps a sprite the cull leaves
     * out whose shadow, from its foot to its top, meets the view: a tree under a low sun, a flyer. The view here goes
     * LIGHT_FOLLOW_MAX_PX past the screen, as far as the camera may leave the one the light was computed for, and not the cull's
     * whole margin.
     */
    _findShadowReach() {
        this._shadowsLand = false;
        const b = this._collectWasm;
        const caps = this.gpuQueueCaps;
        if (b === null || !this.shadowsEnabled || !caps || !(caps.maxSun > 0) || !ShadowCaster.active
            || ShadowCaster.active.buffer !== b.buffer) return;
        const cb = this.calculateCameraBounds();
        if (!cb || this.skipCull) return;
        const land = this._land;
        land.fill(0);
        const heightScaleY = cameraHeightScaleY(this.config);
        land[LAND.TOP] = heightScaleY > 0 ? 1 / heightScaleY : 1;
        const margin = this.cullingRatio * (cb.zoom < 1 ? cb.zoom : 1);
        land[LAND.INSET_X] = Math.max(0, this.canvasWidth * margin - LIGHT_FOLLOW_MAX_PX);
        land[LAND.INSET_Y] = Math.max(0, this.canvasHeight * margin - LIGHT_FOLLOW_MAX_PX);
        // As the sun's map draws (shadowMaps.js _drawMaps).
        if (Sun.isInitialized && Sun.enabled && Sun.intensity > Sun.SHADOW_MIN_INTENSITY && Sun.shadowAlpha > 0) {
            // shadowLengthRatio is measured on the floor, whose y the screen draws floorScaleY tall.
            const x = Sun.shadowDirX;
            const y = Sun.shadowDirY;
            const floorY = y / cameraFloorScaleY(this.config);
            const k = Sun.shadowLengthRatio / (Math.sqrt(x * x + floorY * floorY) || 1);
            land[LAND.SUN_X] = x * k;
            land[LAND.SUN_Y] = y * k;
        }
        if (LightEmitter.active && this._queryLightEmitter) this._findLampReach(cb, land);
        this._shadowsLand = land[LAND.SUN_X] !== 0 || land[LAND.SUN_Y] !== 0 || land[LAND.LAMP_REACH] > 0;
    }

    /**
     * _findShadowReach's lamps. One in the view throws no shadow into it from past it (the view is convex); one past the view
     * whose light meets it does. Its shadow ends where its reach does, so the top of a caster z px high under a lamp h px high
     * lands reach · z / h further out at most; and of what falls in the view, the caster is no farther from it than the lamp.
     */
    _findLampReach(cb, land) {
        const lights = Query.queryActiveEntities(this._queryLightEmitter);
        const { active, castShadows, elevation, shadowRange, radius, brightness, offsetX, offsetY } = LightEmitter;
        // N-701: the drawn frame's (a light spawned since logic captured it has no pose in it yet).
        const { active: entityActive, x, y, z, rotC, rotS } = Transform;
        const { zoom, cameraOffsetX, cameraOffsetY } = cb;
        const halfCw = this.canvasWidth * 0.5;
        const halfCh = this.canvasHeight * 0.5;
        const margin = this.cullingRatio * (zoom < 1 ? zoom : 1);
        const halfW = halfCw + this.canvasWidth * margin - land[LAND.INSET_X];
        const halfH = halfCh + this.canvasHeight * margin - land[LAND.INSET_Y];
        const rot = this._frameCameraRot || 0;
        const rc = Math.cos(rot);
        const rs = Math.sin(rot);
        for (let l = 0; l < lights.length; l++) {
            const i = lights[l];
            if (!active[i] || entityActive[i] !== 1 || !castShadows[i] || brightness[i] === 0) continue;
            const height = elevation[i] + z[i];
            if (!(height > 0)) continue;
            const range = shadowRange[i];
            const reach = range > 0 && range < radius[i] ? range : radius[i];
            // The lamp from the view's middle, on the view's axes, and how far it is past its edges.
            const dx = (x[i] + offsetX[i] * rotC[i] - offsetY[i] * rotS[i]) * zoom - cameraOffsetX - halfCw;
            const dy = (y[i] + offsetX[i] * rotS[i] + offsetY[i] * rotC[i]) * zoom - cameraOffsetY - halfCh;
            const pastX = Math.max(0, Math.abs(rc * dx - rs * dy) - halfW);
            const pastY = Math.max(0, Math.abs(rs * dx + rc * dy) - halfH);
            const past = Math.sqrt(pastX * pastX + pastY * pastY) / zoom;
            if (!(past > 0) || !(past < reach)) continue;
            if (reach / height > land[LAND.LAMP_K]) land[LAND.LAMP_K] = reach / height;
            if (past > land[LAND.LAMP_REACH]) land[LAND.LAMP_REACH] = past;
        }
    }

    /**
     * How far past the cull's box a static entity it draws may stand: _pads, in world px on the view's axes (turned by rc, rs), at
     * the box's left, top, right and bottom. As far as the farthest reaches, or as the tallest one's shadow lands from.
     */
    _sceneryPads(grid, zoom, rc, rs) {
        const pads = this._pads;
        pads.fill(grid.maxHalf);
        if (!this._shadowsLand) return pads;
        const land = this._land;
        const { maxTop, maxDeep } = grid;
        const lamp = Math.min(Math.max(maxTop, maxDeep) * land[LAND.LAMP_K], land[LAND.LAMP_REACH]);
        for (let axis = 0; axis < 2; axis++) {
            const sun = axis === 0 ? rc * land[LAND.SUN_X] - rs * land[LAND.SUN_Y] : rs * land[LAND.SUN_X] + rc * land[LAND.SUN_Y];
            const reach = grid.maxCast - land[LAND.INSET_X + axis] / zoom;
            // A shadow that lands to the right comes in from the left.
            pads[axis] = Math.max(pads[axis], reach + Math.max(maxTop * sun, -maxDeep * sun, lamp));
            pads[axis + 2] = Math.max(pads[axis + 2], reach + Math.max(-maxTop * sun, maxDeep * sun, lamp));
        }
        return pads;
    }

    /**
     * Entity visibility + collect for the sprite queue, in preRenderCollect.wasm (W4b, close-out group B): every column
     * it reads is in the render-queue memory (with physics, Phase 4, the bodies' published poses there too; with
     * Y-sort, the emit kernel's frame sizes). A frame it cannot take collects no sprite and pre-render says why once
     * (_collectRefused). The JS loops it replaced are tests/reference/preRenderCollectJs.mjs.
     */
    collectVisibleEntities() {
        this._collectSame = false;
        this._collectTableWritten = false;
        if (this.globalEntityCount === 0 || !SpriteRenderer.active || !this.cameraData || !this.renderQueueEnabled) return;
        if (this._collectWasm === null) {
            this._collectRefused('the render-queue memory has no collect regions');
            return;
        }
        // E-702: the kernel writes the row index while drawn poses are asked (some were since the last collect).
        this._rowIndexByKernel = this._rowIndexAsked;
        this._rowIndexAsked = false;
        if (!writeCollectColumns(this._collectWasm, this, Transform, SpriteRenderer, Collider, ShadowCaster)) {
            this._collectRefused('a column it reads is outside the render-queue memory');
            return;
        }
        this._collectTableWritten = true;
        this._collectVisibleEntitiesWasm();
    }

    /**
     * N-677: the frame's number, before the collect lists any slot: a despawn from here on stamps it on its slot
     * (Transform.endLife), and the emit draws nothing for those (preRenderEmit.c recycled), whose rows may hold the pose
     * of the entity that left. Atomics: the store is seen before any read of the collect. Never 0 (no frame stamped).
     */
    _stampDrawFrame() {
        this._drawFrame = (this._drawFrame + 1) | 0 || 1;
        Atomics.store(Transform.links, LINK_DRAW_FRAME, this._drawFrame);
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
        let walk = walked >= 0 ? this._staticGrid.list : spriteEntities;
        const listed =
            walked >= 0 ? writeCollectList(b, walk, walked) : writeCollectList(b, spriteEntities, spriteEntities.length, true);
        // An empty list is a scene without a live sprite (a menu): nothing to walk. Without queries (a scene made by hand),
        // every slot.
        let count = walked >= 0 ? walked : listed > 0 || Query._system !== null ? listed : this.globalEntityCount;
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
        // DX-WORLD3D: the screen px a px of height lifts a sprite, so the cull keeps one drawn above its floor point.
        const liftK = cameraHeightScaleY(this.config) * zoom;
        // A frame where a shadow may fall in the view from past it takes the walks that keep its caster too.
        const casting = this._shadowsLand;
        if (casting) writeShadowLanding(b, this._land, zoom, turned ? rc : 1, turned ? rs : 0);
        if (listed > 0 && !this.skipCull) {
            const kept = turned
                ? screenCollectList(b, count, zoom, cb.cameraOffsetX + halfCw, cb.cameraOffsetY + halfCh, limW, limH, rc, rs,
                    liftK)
                : screenCollectList(b, count, zoom, cb.cameraOffsetX + (cb.minX + cb.maxX) * 0.5,
                    cb.cameraOffsetY + (cb.minY + cb.maxY) * 0.5, (cb.maxX - cb.minX) * 0.5, (cb.maxY - cb.minY) * 0.5, 1, 0,
                    liftK);
            if (kept >= 0) {
                walk = b.kept;
                count = kept;
            }
        }
        const collect = casting ? b.collectSpritesCasting : b.collectSprites;
        const collectTurned = casting ? b.collectSpritesTurnedCasting : b.collectSpritesTurned;
        let visible = 0;
        let from = 0;
        for (;;) {
            const stop = turned
                ? collectTurned(b.tableByte, from, count, maxItems, keyY, zoom, cb.cameraOffsetX,
                    cb.cameraOffsetY, halfCw, halfCh, rc, rs, limW, limH, mode, alpha, Y_SORT_K, liftK)
                : collect(b.tableByte, from, count, maxItems, this.skipCull ? 1 : 0, keyY, zoom,
                    cb.cameraOffsetX, cb.cameraOffsetY, cb.minX, cb.maxX, cb.minY, cb.maxY, mode, alpha, Y_SORT_K, liftK);
            if (stop >= count) break;
            this._renderableCount = res[0];
            this.collectRenderable(0, listed > 0 ? walk[stop] : stop);
            res[0] = this._renderableCount;
            visible++;
            from = stop + 1;
        }
        // DX-ONEPATH: every pose written by the kernel into the queue itself, none of them changed (a sprite the JS collected
        // was not compared).
        this._collectSame = (res[3] & 1) === 0 && visible === 0 && this._collectPx === this.renderQueueX;
        // E-687, E-688: the z and turn words the kernel wrote (the JS collect's noted as it wrote them).
        this._poseSeen |= res[3] & POSE_SEEN;
        this._renderableCount = res[0];
        if (res[2]) this._collectorFull();
        this.visibleEntitiesCount += visible + res[1];
        // N-700: before the halos, which stand where their entity's row is.
        if (this._childMarkedCount !== 0) this._placeChildren();
        this._collectEntityGlow(Transform.x, Transform.y, zoom, cb.cameraOffsetX,
            cb.cameraOffsetY, cb.minX, cb.maxX, cb.minY, cb.maxY);
    }

    /**
     * E-127. The collect's walk with the static scenery culled by its grid: the published sprite list's moving
     * entities and the static ones in the cells that meet the view (widened by the largest static half extent and by how far
     * the tallest static caster's shadow lands: _sceneryPads), in entity order, in this._staticGrid.list. Returns its length,
     * or -1 when the collect walks the list as given (no static types, the cull off, or no published list). When the static
     * counter moved, the grid looks again at the blocks of ids whose count did (E-721); the counter is read after the
     * list, so a static entity the list holds was binned, and before the blocks. With a logic frame held (N-701) the counter
     * and the blocks are that frame's, as its copy began: the grid reads the held frame's columns, so a static entity
     * spawned or moved in a later logic frame is binned when that frame is drawn.
     */
    _staticSceneryWalk(spriteEntities, cb) {
        const grid = this._staticGrid;
        if (!grid.enabled || this.skipCull || !cb || !spriteEntities || spriteEntities.length === 0) return -1;
        const held = this._captureBound;
        const gen = held ? this._captureStaticGen : staticSceneryGen();
        const heightScaleY = cameraHeightScaleY(this.config);
        if (gen !== grid.builtGen || heightScaleY !== grid.heightScaleY) {
            grid.update(gen, held ? this._captureStaticBlocks : this._staticBlocks, this.config?.worldWidth || 0,
                this.config?.worldHeight || 0, heightScaleY);
        }
        const zoom = cb.zoom;
        const rot = this._frameCameraRot || 0;
        let minX;
        let maxX;
        let minY;
        let maxY;
        if (rot) {
            // The turned camera's test (collectVisibleEntities) in view space, its box turned back into the world.
            const rc = Math.cos(rot);
            const rs = Math.sin(rot);
            const pads = this._sceneryPads(grid, zoom, rc, rs);
            const marginScale = zoom < 1 ? zoom : 1;
            const halfCw = this.canvasWidth * 0.5;
            const halfCh = this.canvasHeight * 0.5;
            // The padded box: half its size, and its middle's place from the view's.
            const w = (halfCw + this.canvasWidth * this.cullingRatio * marginScale) / zoom + (pads[0] + pads[2]) * 0.5;
            const h = (halfCh + this.canvasHeight * this.cullingRatio * marginScale) / zoom + (pads[1] + pads[3]) * 0.5;
            const u = (pads[2] - pads[0]) * 0.5;
            const v = (pads[3] - pads[1]) * 0.5;
            const cx = (cb.cameraOffsetX + halfCw) / zoom + rc * u + rs * v;
            const cy = (cb.cameraOffsetY + halfCh) / zoom - rs * u + rc * v;
            const hx = Math.abs(rc) * w + Math.abs(rs) * h + 1;
            const hy = Math.abs(rs) * w + Math.abs(rc) * h + 1;
            minX = cx - hx;
            maxX = cx + hx;
            minY = cy - hy;
            maxY = cy + hy;
        } else {
            const pads = this._sceneryPads(grid, zoom, 1, 0);
            minX = (cb.minX + cb.cameraOffsetX) / zoom - pads[0] - 1;
            maxX = (cb.maxX + cb.cameraOffsetX) / zoom + pads[2] + 1;
            minY = (cb.minY + cb.cameraOffsetY) / zoom - pads[1] - 1;
            maxY = (cb.maxY + cb.cameraOffsetY) / zoom + pads[3] + 1;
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
                // DX-WORLD3D 1d: a halo is drawn its entity's z x heightScaleY higher (the emit's z, the keyed lift).
                const glowZ = Transform.z;
                const glowLift = cameraHeightScaleY(this.config);
                // N-701: the drawn frame's (a light spawned since logic captured it has no pose in it yet).
                const glowEntityActive = Transform.active;
                for (let li = 0; li < lights.length; li++) {
                    const i = lights[li];
                    if (!leActive[i] || !glowEntityActive[i] || !leGlow[i] || !(leRadius[i] > 0)) continue;
                    if (!skipCull) {
                        const ox = glowOffsetX[i];
                        const oy = glowOffsetY[i];
                        const sx = (x[i] + ox * glowRotC[i] - oy * glowRotS[i]) * camZoom - cameraOffsetX;
                        const sy = (y[i] + ox * glowRotS[i] + oy * glowRotC[i] + (glowScreenY[i] || 0) - glowZ[i] * glowLift) * camZoom - cameraOffsetY;
                        // N-150: the halo's own size (it was the sprite's, or the visualRange: a big halo on a small
                        // sprite popped in at the screen's edge), at least the sprite's. DX-GLOWRADIUS: its glowRadius,
                        // or LIGHT_GLOW_EXTENT x LIGHT_GLOW_COMPACT_SPAN of the light's radius (about 0.14, E-547).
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
     * still showed). Their clips' frames come from their clocks on the GPU; nothing advances them here.
     */
    collectVisibleAdobeAnimations() {
        if (this.globalEntityCount === 0 || !this._frameCameraBoundsValid) return;
        // DX-GPUANIM phase 5: Adobe Animate characters, then the .lpc ones (the same root rows, type 6).
        if (AdobeAnimComponent.active) this._collectPieceRoots(AdobeAnimComponent, this._frameAdobeEntities);
        if (LpcAnimComponent.active) this._collectPieceRoots(LpcAnimComponent, this._frameLpcEntities);
    }

    /**
     * A piece component's visible roots (C: AdobeAnimComponent or LpcAnimComponent; entities: its active ones), in
     * preRenderCollect.wasm (E-598: collect_roots, on the table the sprites' walk of this frame wrote). The kernel hands back
     * the roots a custom layer takes, and collectRenderable queues them at their place in the walk. The JS loop it replaced
     * is tests/reference/preRenderRootsJs.mjs.
     */
    _collectPieceRoots(C, entities) {
        const b = this._collectWasm;
        const count = entities ? entities.length : 0;
        if (count === 0 || !this._collectTableWritten) return;
        if (!writeRootColumns(b, C)) {
            this._collectRefused(`a column of ${C.name} is outside the render-queue memory`);
            return;
        }
        writeCollectList(b, entities, count, true);
        const cb = this._cameraBounds;
        // Its cull tests the screen's axes, a turned camera's too.
        if (this._shadowsLand) writeShadowLanding(b, this._land, cb.zoom, 1, 0);
        const lift = cameraHeightScaleY(this.config);
        // The sprite-queue layers that take a root elsewhere than the main collector (collectRenderable).
        const elsewhere = (Layer._spriteQueueBits & ~Layer.entitiesMask()) >>> 0;
        const res = b.results;
        res[0] = this._renderableCount;
        res[1] = 0;
        res[2] = 0;
        let handedBack = 0;
        let from = 0;
        for (;;) {
            const stop = b.collectRoots(b.tableByte, from, count, this.renderQueueMaxItems, this.skipCull ? 1 : 0, cb.zoom,
                cb.cameraOffsetX, cb.cameraOffsetY, cb.minX, cb.maxX, cb.minY, cb.maxY, b.mode, this._poseAlpha, Y_SORT_K,
                lift, elsewhere);
            if (stop >= count) break;
            this._renderableCount = res[0];
            this.collectRenderable(6, entities[stop]);
            res[0] = this._renderableCount;
            handedBack++;
            from = stop + 1;
        }
        this._renderableCount = res[0];
        if (res[2] !== 0) this._collectorFull();
        this._poseSeen |= res[3] & POSE_SEEN;
        this.visibleEntitiesCount += handedBack + res[1];
    }

    /**
     * DX-GLOWRADIUS: the key a light's halo sorts at, into out[0]: right after its entity's sprite, on that sprite's sort
     * line (_storeEntitySortY on the drawn pose: its picture's bottom edge when it is not feet-anchored, so a lamp whose
     * anchor sits above its foot no longer draws over its own halo), or the drawn y rounded when it has no sprite, plus
     * the glow's bias. The zIndex band is the emit's (order_key), as for the sprite. N-678: the drawn pose is the one its
     * sprite was collected at this frame (_drawnPose).
     */
    _storeGlowSortY(i, out) {
        const pose = this._drawnPoseOut;
        this._drawnPose(i, pose);
        const sr = SpriteRenderer;
        if (sr.active && sr.active[i]) this._storeEntitySortY(0, i, pose, out, 0);
        else out[0] = spriteYSortKey(pose[1], Y_SORT_K);
        out[0] += ENTITY_GLOW_SORT_BIAS;
    }

    /**
     * N-110. The key the parent of an attached decoration sorts at, into out[0]: the one its sprite gets
     * (_storeEntitySortY on the drawn pose, the foot line rounded to a pixel) in its zIndex band (_orderKey's), or
     * its drawn y rounded when it has no sprite, as an Adobe root's line is. N-450: out[1], that line unrounded
     * (_storeEntitySortLine), the foot the depth stands its decorations on. N-678: the drawn pose (_drawnPose, left in
     * _drawnPoseOut) is the one its sprite was collected at this frame.
     */
    _storeAttachedParentKey(p, out) {
        const pose = this._drawnPoseOut;
        this._drawnPose(p, pose);
        const sr = SpriteRenderer;
        if (sr.active && sr.active[p]) this._storeEntitySortLine(p, pose, out, 1);
        else out[1] = pose[1];
        out[0] = spriteYSortKey(out[1], Y_SORT_K);
        const z = sr.zIndex ? sr.zIndex[p] | 0 : 0;
        if (z !== 0) out[0] += z * this._zBand;
    }

    /**
     * N-678. Entity e's pose as it is drawn this frame, into out ([x, y, rotC, rotS, z]): the pose its sprite (or piece
     * root) was collected at, from its row of the main collector, when the collect wrote one this frame; else
     * _displayPose and its Transform.z (culled, hidden, without a sprite, or on another layer's collector). What is drawn
     * with an entity (its attached decorations' parent row, its light's halo) takes this, not a read of its own: logic and
     * physics run beside pre-render's frame (E-661), so a later read of Transform could see their next frame, and the
     * decoration and the halo drew a frame ahead of their sprite. For a body the latched pose, never Box2D's live heap.
     * E-702: its row from the row index (_spriteRowOf: the last row of its sprite or piece root written this frame), which
     * the collect kernel writes beside each row in a frame after one that asked this (_rowIndexAsked), else _indexRows
     * builds here. An entry an earlier frame left names a row this frame did not write for it.
     * @param {number} e
     * @param {Float64Array} out
     */
    _drawnPose(e, out) {
        this._rowIndexAsked = true;
        if (!this._rowIndexByKernel && this._renderableCount > this._rowsIndexedTo) this._indexRows();
        const rowOf = this._spriteRowOf;
        const r = e < rowOf.length ? rowOf[e] : -1;
        if (r >= 0 && r < this._renderableCount && this._renderableIndex[r] === e) {
            const t = this._renderableType[r];
            if (t === 0 || t === 6) {
                out[0] = this._collectPx[r];
                out[1] = this._collectPy[r];
                out[2] = this._collectRotC[r];
                out[3] = this._collectRotS[r];
                out[4] = this._collectZ[r];
                return;
            }
        }
        this._displayPose(e, out);
        out[4] = Transform.z[e];
    }

    /**
     * N-678. The main collector's rows written since the last call, each sprite's or piece root's under its entity in
     * _spriteRowOf (a row an entity: other layers go to their own collectors), in a frame whose collect kernel did not
     * write them (E-702: the first frame that asks a drawn pose after frames that asked none). Runs only in a frame that
     * draws something with an entity (_drawnPose), once over each row.
     */
    _indexRows() {
        const to = this._renderableCount;
        const rowOf = this._spriteRowOf;
        const type = this._renderableType;
        const index = this._renderableIndex;
        for (let r = this._rowsIndexedTo; r < to; r++) {
            const t = type[r];
            if (t === 0 || t === 6) rowOf[index[r]] = r;
        }
        this._rowsIndexedTo = to;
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
        else if (type === 7) mask = this.liquidFun?.layerMask?.[index] | 0;
        else if (type === 3) {
            const g = LightEmitter.glowLayerId[index] | 0;
            if (g) mask = 1 << g;
            else mask = SpriteRenderer.layerMask ? SpriteRenderer.layerMask[index] | 0 : 0;
        } else if (type === 6) {
            const P = LpcAnimComponent.active && LpcAnimComponent.active[index] ? LpcAnimComponent : AdobeAnimComponent;
            mask = P.layerMask ? P.layerMask[index] | 0 : 0;
        }

        const isLiquid = type === 7;
        if (!mask) {
            if (isLiquid) return;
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
        if (!wroteSprite && !isLiquid) {
            this._writeRenderable(type, index, Layer.entitiesId);
        }
    }

    /**
     * E-98d, N-501. Poses straight into the queue's pose columns, in every frame: the emit writes queue row w from
     * collector row i with w <= i (DX-ONEPATH: a piece root is one row or none, so rows only move up), reading row i's
     * pose before any later row can write over it. (A frame with roots used a stash apart while the emit expanded a root
     * into its layers, over the poses of the rows after it.)
     */
    _bindCollectPoses() {
        this._collectPx = this.renderQueueX;
        this._collectPy = this.renderQueueY;
        this._collectRotC = this.renderQueueRotC;
        this._collectRotS = this.renderQueueRotS;
        this._collectZ = this.renderQueueZ;
        // The rows of the buffer about to be written whose turn and z its last frame left at (1, +0) and +0: the collect
        // leaves those words be. None from here on, until this frame's rows are all written (_flatRows).
        this._collectFlatRows = this._flatRows[this._queueBuf];
        this._flatRows[this._queueBuf] = 0;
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
                        collector.stashZ[wi] = Transform.z[index];
                        if (type === 6 || (Layer._ySorting && Layer._ySorting[layerId])) {
                            this._storeEntitySortY(type, index, pose, collector.y, wi);
                        }
                    } else if (type === 3) {
                        // N-678: a halo stands where its light's entity is drawn this frame (preRenderEmit.c glow_row).
                        const pose = this._drawnPoseOut;
                        this._drawnPose(index, pose);
                        collector.stashX[wi] = pose[0];
                        collector.stashY[wi] = pose[1];
                        collector.stashRotC[wi] = pose[2];
                        collector.stashRotS[wi] = pose[3];
                        collector.stashZ[wi] = pose[4];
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
            this._collectZ[writeIdx] = Transform.z[index];
            this._notePose(writeIdx);
            // E-702: its row in the row index, as the collect kernel stores the rows it writes (_drawnPose).
            const rowOf = this._spriteRowOf;
            if (index < rowOf.length) rowOf[index] = writeIdx;
            // Drawn Y, whole pixels. A raw pose[1] key changes bits on a
            // fraction of a pixel and the painter swaps two sprites that
            // did not cross. Read only under Y-sort (E-98), and by an Adobe root's pieces.
            if (type === 6 || this._entitySortY) {
                this._storeEntitySortY(type, index, pose, this._renderableY, writeIdx);
            }
        } else if (type === 3) {
            // N-678: a halo stands where its light's entity is drawn this frame, its sprite's collected pose
            // (_drawnPose), which the emit reads from this row (preRenderEmit.c glow_row), not Transform again.
            const pose = this._drawnPoseOut;
            this._drawnPose(index, pose);
            this._collectPx[writeIdx] = pose[0];
            this._collectPy[writeIdx] = pose[1];
            this._collectRotC[writeIdx] = pose[2];
            this._collectRotS[writeIdx] = pose[3];
            this._collectZ[writeIdx] = pose[4];
            this._notePose(writeIdx);
        }
        this._renderableCount = writeIdx + 1;
    }

    /**
     * E-687, E-688: the main collector's row r as just written, its z and turn noted in _poseSeen (the words as the
     * float32 columns hold them: a z that is not +0, -0 and NaN included; a turn that is not 1 and +0).
     */
    _notePose(r) {
        POSE_F32[0] = this._collectZ[r];
        POSE_F32[1] = this._collectRotC[r];
        POSE_F32[2] = this._collectRotS[r];
        if (POSE_U32[0] !== 0) this._poseSeen |= POSE_SEEN_ALOFT;
        if (((POSE_U32[1] ^ ONE_BITS) | POSE_U32[2]) !== 0) this._poseSeen |= POSE_SEEN_TURNED;
    }

    /**
     * Latch latest published physics pose buffer. Consume like pixi (store consumedFrame).
     */
    _latchPose() {
        super._latchPose(true, this._pickPose());
        this._rbActive = RigidBody.active;
        this._updatePoseTiming();
        this._latchLiquidFunPrevPose();
    }

    /**
     * N-701: the pose frame this frame draws, the newest whose step began half a frame or more before this frame did
     * (poseSlots.js pickFrameByTime): the step of the vsync before, whether or not physics ended this vsync's first. Undefined
     * (_latchPose takes the newest) under preRender.interpolation, whose blend times the newest publish, or with no
     * frame times (a lockstep step stamps none: the newest is taken). Half a frame is half the gap between this worker's
     * frames (at most a 60 Hz frame's), measured. Its start is its vsync's (frameVsyncStart), which physics stamps its
     * steps with too: when each worker woke differs by its wake-up.
     */
    _pickPose() {
        const start = this.frameVsyncStart();
        const gap = this._pickGap;
        noteFrameStart(gap, start);
        const sync = this.poseSync;
        if (sync === null || this.interpolatePhysicsPose || sync.length <= POSE_SYNC.TIME_5) return undefined;
        const ready = Atomics.load(sync, POSE_SYNC.READY);
        if (!(ready > 0)) return undefined;
        const limit = poseTimeOf(TIME_ORIGIN + start - gap[FRAME_GAP.HALF]);
        const picked = pickFrameByTime(sync, ready, this._pickedPose, limit, POSE_SYNC.TIME_0, POSE_SLOTS);
        this._pickedPose = picked;
        return picked;
    }

    /**
     * N-701: the logic frame this frame draws (logicCapture.js holdCapture): the newest whose logic began half a frame or
     * more before this frame's vsync, the one of the vsync before, held. Transform's x, y, rotC, rotS, z and active point
     * at its copy until _releaseCapture, so the collect kernel, the lights, the parents' writer and the camera's follow
     * read that frame whichever logic frame ended meanwhile, with the entities gone since dropped. Transform's live
     * columns before the first capture, without the collect's memory, and while logic is paused (an editor's moves show).
     */
    _latchCapture() {
        const capture = this._capture;
        if (capture === null) return;
        // Half a frame as _pickPose noted it this frame: update() latches physics' pose (_latchPose, which picks) first.
        const limit = poseTimeOf(TIME_ORIGIN + this.frameVsyncStart() - this._pickGap[FRAME_GAP.HALF]);
        const f = holdCapture(capture, limit, this._heldFrame);
        this._heldFrame = f;
        this.renderQueueCaptureFrame[0] = f;
        if (f === 0) return;
        const slot = capture.slots[captureSlotOf(f)];
        this._holdChildLocals(slot);
        this._liveX = Transform.x;
        this._liveY = Transform.y;
        this._liveRotC = Transform.rotC;
        this._liveRotS = Transform.rotS;
        this._liveZ = Transform.z;
        this._liveActive = Transform.active;
        this._captureBound = true;
        if (livesEndedSince(capture, f, Atomics.load(Transform.links, LINK_LIVES_ENDED))) {
            dropGoneEntities(slot, this._liveActive, Transform.life, this._dropGone);
        }
        Transform.x = slot.x;
        Transform.y = slot.y;
        Transform.rotC = slot.rotC;
        Transform.rotS = slot.rotS;
        Transform.z = slot.z;
        Transform.active = slot.active;
        this._captureCamera = slot.camera;
        this._captureStamp = slot.stamp[0];
        this._captureSim = slot.sim[0];
        this._captureStaticGen = slot.staticGen[0];
        this._captureStaticBlocks = slot.staticBlocks;
    }

    /**
     * The frame's lists of the living take Transform.active as it is here (livingList.js): this comes before _latchCapture
     * points it at logic's captured slot, and after a frame that threw gave the live column back. Keep that order.
     */
    _beginLivingFrame() {
        this._releaseCapture();
        super._beginLivingFrame();
    }

    /** N-714: the local poses of the children under a body in `slot` (logicCapture.js) that _composeChildren reads. */
    _holdChildLocals(slot) {
        this._heldLocalX = slot.localX;
        this._heldLocalY = slot.localY;
        this._heldLocalRot = slot.localRotation;
        this._heldLocalZ = slot.localZ;
        this._heldLocalFrame = slot.localFrame;
    }

    /**
     * N-701: Transform's live columns back, after a frame _latchCapture pointed them at a logic frame's copy, and the
     * slot logic's again.
     */
    _releaseCapture() {
        if (!this._captureBound) return;
        releaseCapture(this._capture);
        Transform.x = this._liveX;
        Transform.y = this._liveY;
        Transform.rotC = this._liveRotC;
        Transform.rotS = this._liveRotS;
        Transform.z = this._liveZ;
        Transform.active = this._liveActive;
        this._captureBound = false;
    }

    /**
     * On each new physics publish: `_prevLf*` is the previous snapshot;
     * then snapshot current HEAP x/y for the next transition.
     * Particles at other indices (a compaction: with as many born as died, the count does not say so) clear prev.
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

        const reorders = Atomics.load(lf.reorders, 0);
        const moved = n < (this._lfSnapCount | 0) || reorders !== this._lfReorders;
        this._lfReorders = reorders;
        this._lfPoseReadyFrame = ready;

        if (moved || n <= 0 || !this._lfSnapValid) {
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
            out[0] = this._childPoseX[idx];
            out[1] = this._childPoseY[idx];
            out[2] = this._childPoseC[idx];
            out[3] = this._childPoseS[idx];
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
     * DX-PARENT: each child logic publishes (Transform.childList, read under its seqlock; N-711) composed from its
     * parent's drawn pose (_displayPose: the latched pose, interpolated under preRender.interpolation) in a pass of its
     * own, so _displayPose gives a child that pose rather than its live Transform, which logic composed from the
     * parent's pose at the end of its frame. With no link, a word read. A list logic rewrites meanwhile: the children are
     * drawn at their live pose this frame. After _latchCapture: with a logic frame held, a child whose parent is drawn
     * from that frame too (no body, not composed here itself) is left at the pose logic composed in it, which its
     * local pose of then made (N-701); one under a body, at any depth, still follows its drawn parent, with the local
     * pose logic copied into that frame for it (N-714: the live one, which logic animating it each tick has moved on
     * since, drew it a tick or two ahead of its parent); a child the frame has none for (no frame held, or not under a
     * body when it was captured), with its live local pose. WS-7: in the kernel (wasm/childPlace.c, its JavaScript
     * tests/reference/childPlaceJs.mjs), in floats as logic's walk composes (N-711), the parent's pose rounded once.
     */
    _composeChildren() {
        const words = Transform.links;
        const seq = Atomics.load(words, LINK_LIST_SEQ);
        const count = (seq & 1) === 0 ? Atomics.load(words, LINK_LIST_COUNT) : 0;
        const marked = this._childMarkedCount;
        if (count === 0 && marked === 0) return;
        const b = this._childPlace;
        if (b === null) return;
        this._childMarkedCount = 0;
        // The list's end; none (only last frame's marks taken off) where a column is not in the kernel's memory.
        const list = Transform.childList;
        let end = count < list.length ? count : list.length;
        if (end !== 0 && !writeComposeColumns(b, this, Transform)) end = 0;
        const alpha = this._poseAlpha;
        let e = b.compose(b.tableByte, 0, end, marked, b.composeMode, alpha);
        while (e < end) e = this._composeChildFar(b, e, end, alpha);
        const m = this._childResults[PLACE_MARKED];
        this._childMarkedCount = m;
        memoryFence();
        if (Atomics.load(words, LINK_LIST_SEQ) === seq) return;
        const mark = this._childMark;
        const out = this._childMarked;
        for (let k = 0; k < m; k++) mark[out[k]] = 0;
        this._childMarkedCount = 0;
    }

    /**
     * WS-7: the compose stopped at list entry e, a child whose localRotation is past musl's reduction (2^20 pi/2 rad):
     * Math's cos and sin of it into the kernel's cache, and the compose on from there.
     */
    _composeChildFar(b, e, end, alpha) {
        const res = this._childResults;
        const c = res[PLACE_ANGLE_CHILD];
        POSE_U32[0] = res[PLACE_ANGLE];
        const lr = POSE_F32[0];
        const region = b.region;
        region.turn[c] = lr;
        region.cos[c] = Math.cos(lr);
        region.sin[c] = Math.sin(lr);
        return b.compose(b.tableByte, e, end, 0, b.composeMode, alpha);
    }

    /** WS-7: the children passes' kernel (childPlaceClient.js bindChildPlace) and its region's columns, or none. */
    _bindChildPlace(b) {
        this._childPlace = b;
        this._childMarkedCount = 0;
        if (b === null) return;
        const region = b.region;
        this._childMark = region.mark;
        this._childPoseX = region.poseX;
        this._childPoseY = region.poseY;
        this._childPoseC = region.poseC;
        this._childPoseS = region.poseS;
        this._childMarked = region.marked;
        this._childResults = region.results;
        this._childBack = region.back;
    }

    /**
     * N-700. Each body-less child _composeChildren marked, its row of the main collector moved to where its parent's row
     * was collected (_drawnPose; a parent this frame does not draw, its display pose), after the sprite collect. The
     * collect kernel draws a child at its live Transform, composed elsewhere from the parent's live pose (by physics
     * after its step until N-711, by logic at the end of its frame since): not the pose the collect read a body-less
     * parent at, nor the latched or interpolated pose a body is drawn at, so a moving child stood a frame off its parent.
     * In the list's order, a parent before its children: a grandchild follows its parent's new row. The child's pose
     * columns take the pose too, for what is drawn with a child later (its halo, its decorations, an Adobe root). A row it
     * changes clears _collectSame; at rest the two agree to the bit (WS-7: the kernel composes in floats in logic's walk's
     * order, from the same float32 words), so a still frame stays the frame Pixi keeps. N-714: with the local pose
     * _composeChildren took, the held frame's for a child under a body.
     */
    _placeChildren() {
        const b = this._childPlace;
        // _drawnPose's row index (E-702), which the kernel reads.
        this._rowIndexAsked = true;
        if (!this._rowIndexByKernel && this._renderableCount > this._rowsIndexedTo) this._indexRows();
        if (!writeRowColumns(b, this, SpriteRenderer)) return;
        const back = b.place(b.tableByte, this._childMarkedCount, b.placeMode, this._poseAlpha, Y_SORT_K);
        const res = this._childResults;
        if (res[PLACE_MOVED] !== 0) this._collectSame = false;
        if (res[PLACE_ALOFT] !== 0) this._poseSeen |= POSE_SEEN_ALOFT;
        if (res[PLACE_TURNED] !== 0) this._poseSeen |= POSE_SEEN_TURNED;
        if (back !== 0) this._placeChildrenBack(back);
    }

    /**
     * WS-7: the sort keys of the rows _placeChildren's kernel moved and handed back: a piece root's (type 6), a sprite's
     * whose frame is not resolved yet (_storeEntitySortY resolves it).
     */
    _placeChildrenBack(back) {
        const list = this._childBack;
        const rowOf = this._spriteRowOf;
        const pose = this._childSortPose;
        for (let k = 0; k < back; k++) {
            const c = list[k];
            const r = rowOf[c];
            pose[0] = this._childPoseX[c];
            pose[1] = this._childPoseY[c];
            pose[2] = this._childPoseC[c];
            pose[3] = this._childPoseS[c];
            this._storeEntitySortY(this._renderableType[r], c, pose, this._renderableY, r);
        }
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
        if (!this.renderQueueEnabled || this._renderableCount === 0) {
            if (this.renderQueueCount) this.renderQueueCount[0] = 0;
            this._poseSeen = 0;
            return;
        }

        const count = this._renderableCount;
        const hasOrder = this._queueHasOrder();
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
            this._collectZ,
            true,
            hasOrder,
            hasOrder && this._entityYSort()
        ));
        if (this._staticsCheck) staticsAfterEmit(SpriteRenderer, this._renderableType, this._renderableIndex, checkRows, this.globalEntityCount);
        this.renderQueueCount[0] = writeCount;
        this._emitWriteCount = writeCount;
        this._renderableCount = 0;
        this._poseSeen = 0;
        // N-678: the emit moved rows up over others; no row is read as an entity's drawn pose past here (none is below
        // the count).
        this._rowsIndexedTo = 0;
    }

    _fillEmitSource(count, maxItems, collectorY, collectorType, collectorIndex, stashX, stashY, stashRotC, stashRotS, stashZ, persist, hasOrder, ySort) {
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
        src.stashZ = stashZ;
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
        // sortKey is written for the painter's sort (painterRadixClient.js); this pass does not sort.
        const detail = source.persist && this.collectDetailedStats;
        if (detail) this.sortTimeThisFrame = 0;
        const tEmit = detail ? performance.now() : 0;
        // DX-GPUANIM phase 6 step 7: set again below when this, the entities queue, leaves piece roots to the GPU.
        if (source.persist) this._emitPieceInstances = 0;
        const rqTileMode = this.renderQueueTileMode;
        const tilesDirty = rqTileMode !== null && this._tiledTileColumns.has(rqTileMode);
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
                if (!this._keyedAllMarked) bumpEmitKeyEpoch(this._emitWasm);
                persistBuf = -1;
            }
            this._keyedAllMarked = keySince === 0;
            // E-312 step 2: an unmarked row's tint and anchor stay unwritten when nothing reads them (its alpha and scale
            // go every frame: the keyed casters and the opaque pass read them by queue row, preRenderEmit.c sprite_row): Pixi draws keyed (from its
            // texture; a frame it cannot draw keyed it keeps, never split), sends texture-only rows as texture updates, and
            // packs the sprites itself. DX-ONEPATH 4b: the sun's casters are keyed rows or none, which read neither.
            keySkip = keySince > 0 && this._keyedTexUpdates
                && this._packGpuSpritesOn !== PACK_GPU_SPRITES_PRERENDER;
            // A buffer that skipped some holds every row's statics again only after a full emit that skips none.
            if (!keySkip && this._keyedComplete[this._queueBuf] === 0) persistBuf = -1;
            setEmitKeyFrames(this._emitWasm, keyFrame, keySince, keySkip);
            this._pieceRootsGate();
        }
        // E-557: what this frame's persist walk need not read or write (_persistKeyedHit keeps it).
        const keyFlags = keyHeader === null ? 0
            : (this._keyedHits >= 3 && this._keyedHitFrame === this._emitWasm.keyFrame - 1 ? EMIT_SEEN : 0) | (this._keyedMarks[this._queueBuf] !== 0 || this._keyedChangeFrame > keySince ? EMIT_MARKS : 0);
        if (!this._writeEmitTable(source)) {
            return this._emitRefused('a column it reads is outside the render-queue memory');
        }
        // E-333: a queue whose persist frames keep missing rests from them (no try, no remember) for PERSIST_REST frames.
        if (persistBuf >= 0 && this._persistRest > 0) {
            this._persistRest--;
            persistBuf = -1;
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
            tiledRows = this._emitTiledRows;
        }

        if (detail) this.emitTimeThisFrame = performance.now() - tEmit;
        // E-102b: from now on this queue's other rows must clear what a repeating sprite left.
        if (tiledRows && rqTileMode !== null) this._tiledTileColumns.add(rqTileMode);
        // N-563: a persist frame keeps the sprites' rows its buffer holds, and so what the last full emit said of them.
        if (!persistHit) this.renderQueueRepeats[0] = tiledRows ? 1 : 0;
        if (persistHit) this._persistMisses = 0;
        else if (persistWasm) this._persistMissed(persistBuf, count, maxItems, dirtyTaken);
        if (source.persist) {
            // E-82. A frame that only moved sprites keeps the count; anything else is a new one
            // (0 is skipped: it means unknown).
            if (!persistHit || persistOthers > 0 || this._persistFramesMoved > 0 || this._persistFramesRepaired > 0) {
                this._staticGen = ((this._staticGen + 1) >>> 0) || 1;
            }
            if (this.renderQueueStaticGen.length) this.renderQueueStaticGen[0] = this._staticGen;
        }
        // E-312: the frame this buffer's marks count from (Pixi draws it keyed when its texture is not behind it). Whether
        // the buffer holds every row's statics (step 2) stays pre-render's own (a persist frame needs it): set by a full
        // emit, kept by a persist frame (its rows stand as this buffer's last full emit wrote them).
        if (keyHeader !== null) {
            if (!persistHit) this._keyedComplete[this._queueBuf] = keySkip ? 0 : 1;
            // DX-ONEPATH: the frame two before this one when this buffer holds exactly what it held then: a persist hit of
            // sprites alone in which no sprite moved its frame, none was marked or flagged, and every word the collect and the
            // walk wrote was the one there (b.results[6], this._collectSame), and (DX-GPUDECO) its parents list is word for word
            // the one it held (DrawnPoseLists.parentsSame), else 0. Pixi then keeps its keyed frame.
            const keyFrame = (this.renderQueueFrame + 1) >>> 0;
            const same = persistHit && persistOthers === 0 && this._persistFramesMoved === 0
                && this._persistFramesRepaired === 0 && b.results[4] === 0 && b.results[5] === 0 && b.results[6] === 0
                && this._collectSame && this._poseLists.parentsSame && keyFrame > 2;
            Atomics.store(keyHeader, PIXI_KEYED_HEADER.SAME0 + this._queueBuf, same ? keyFrame - 2 : 0);
            // E-687, E-688: no row of this buffer has a z, or a turn, when none of the frame's pose writers wrote one.
            const seen = this._poseSeen;
            this._flatRows[this._queueBuf] = (seen & POSE_SEEN) === 0 ? writeCount : 0;
            Atomics.store(keyHeader, PIXI_KEYED_HEADER.POSE0 + this._queueBuf,
                ((seen & POSE_SEEN_ALOFT) === 0 ? PIXI_KEYED_POSE.FLAT : 0) | ((seen & POSE_SEEN_TURNED) === 0 ? PIXI_KEYED_POSE.UPRIGHT : 0));
            Atomics.store(keyHeader, PIXI_KEYED_HEADER.SINCE0 + this._queueBuf, keySince);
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
     * frame (no texture tables yet, a column outside its memory), and the JS runs it. With LightEmitter and Transform
     * in the memory the kernel writes the glow rows too.
     */
    _writeEmitTable(source) {
        const b = this._emitWasm;
        if (!b.texturesReady || !writeEmitColumns(b, this, SpriteRenderer, ShadowCaster, source)) return false;
        writeEmitGlowColumns(b, LightEmitter, Transform, this._resolveBuiltinTextureId('_lightHalo'));
        // A LiquidFun row interpolates when emitSpriteQueue would: interpolatePhysicsPose, _prevLfX, _prevLfCount > idx.
        const lfPrev = this.interpolatePhysicsPose && this._prevLfX ? this._prevLfCount : 0;
        writeEmitLiquidFunColumns(b, this.liquidFun, this._prevLfX, this._prevLfY, lfPrev, this._poseAlpha,
            this._resolveBuiltinTextureId('_whiteCircle'));
        // W27, DX-GPUANIM phase 6: piece roots go in the kernel when its tables hold the registry's assets and the
        // piece components are in the memory (else it declines a frame with one), on a queue whose texture column is
        // the source's length.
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
        // E-687, E-688: the own facings' turns it wrote (a miss's full emit writes them again).
        this._poseSeen |= results[7] & POSE_SEEN;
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
     * E-333. After a persist miss: remember this frame's sprites for the next try, or, the PERSIST_MISS_LIMIT-th miss in a
     * row, rest (both buffers forgotten, so the first try after the rest misses and remembers, and the one after it says
     * whether the queue hits now: one more miss rests again).
     */
    _persistMissed(bufIdx, count, maxItems, dirtyTaken) {
        if (++this._persistMisses < this._persistMissLimit) {
            this._rememberType0SetWasm(bufIdx, count, maxItems, dirtyTaken);
            return;
        }
        this._persistMisses = this._persistMissLimit - 2;
        this._persistRest = PERSIST_REST;
        this._persistCount[0] = -1;
        this._persistCount[1] = -1;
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
            | (tilesDirty ? EMIT_TILES_DIRTY : 0) | (bounds ? EMIT_BOUNDS : 0)
            | (othersOnly ? EMIT_OTHERS_ONLY : 0);
        const written = b.emitRows(b.tableByte, source.count, source.maxItems, flags,
            deltaTime / 1000, this._zBand);
        if (written === EMIT_DECLINED) return -1;
        const results = b.results;
        const u32 = b.u32;
        // Rows the kernel lists are of a type whose columns are outside the memory: nothing would write them.
        if (results[3] > 0) return -1;
        const warns = results[1];
        for (let k = 0, at = b.warnsAt; k < warns; k++, at += 2) this._emitWarn(u32[at], u32[at + 1]);
        this._emitTiledRows = results[2] !== 0;
        // E-687, E-688: the main queue's z and turn words the emit wrote (preRenderEmit.c pose_seen).
        if (source.persist) this._poseSeen |= results[7] & POSE_SEEN;
        return written;
    }

    /**
     * E-112. A missing texture the kernel met, warned under the key and text the JS emit uses. N-671: a sprite with no
     * animation is warned only when its slot is live and its sheet still has no such animation now. Logic recycles a
     * slot while pre-render builds its frame: the collect lists the entity, the next one's spawn starts in the slot, and
     * the kernel reads its row between setSprite's sheet and its animation (the spawn's reset, 65535). Its row drew
     * nothing that frame, rightly; the columns read again here hold the spawn's finished pair, a good one (Predator's
     * DropMoney named bigAtlas's 'money'), or a slot not yet active.
     */
    _emitWarn(idx, kind) {
        if (kind === EMIT_WARN_NO_ANIM || kind === EMIT_WARN_NO_START) {
            const sheetId = SpriteRenderer.spritesheetId[idx];
            const animState = SpriteRenderer.animationState[idx];
            if (kind === EMIT_WARN_NO_ANIM) {
                if (Transform.active[idx] !== 1 || sheetId === 0
                    || this.proxyToGlobalAnim?.[sheetId]?.[animState] !== undefined) return;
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
        if (kind === EMIT_WARN_LF_START) this._resolveAnimFrameStart(this.liquidFun.textureId[idx], ANIM_LABEL_TAG.LIQUID_FUN);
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
                    collector.stashZ,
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
        if (keySince === 0 && !this._keyedAllMarked) bumpEmitKeyEpoch(b);
        this._keyedAllMarked = keySince === 0;
        setEmitKeyFrames(b, keyFrame, keySince, false);
        Atomics.store(header, PIXI_KEYED_HEADER.SINCE0 + this._queueBuf, keySince);
        // And whether their piece roots go to the GPU this frame, as the entities queue's emit would have said.
        this._pieceRootsGate();
    }

    /**
     * DX-GPUANIM phase 6 step 7: whether this frame's piece roots may go to the GPU as far as the shadows go: no shadow reads
     * the queue's rows, or the sun's rows will be keyed caster rows (_packGpuSun tries the keyed scan, which sends a root as
     * its root code; Pixi casts its layers: its shadow maps draw keyed caster rows, the keyed header's LIVE, registered at
     * load). The full rows cannot cast a root: a frame whose rows still went full with roots in them keeps last frame's
     * shadows (_packGpuShadows).
     */
    _piecesCastKeyed() {
        const caps = this.gpuQueueCaps;
        if (!this.shadowsEnabled || !caps || !(caps.maxSun > 0)) return true;
        return keyedCastersLive(this._keyedFrames, this._keyedKeyBase, this._keyedHeader);
    }

    /**
     * DX-GPUANIM phase 6, DX-ONEPATH: whether this frame's keyed emits write each piece root as one row that Pixi expands
     * (setEmitGpuPieces): Pixi's entity batch says its clip table holds this registry's piece clips (PIECES) and the roots
     * cast from their layers (_piecesCastKeyed). Both are said at load, before the first frame; until then the roots are
     * held back (no row): the emit never expands them. Roots held for PIECES_HELD_WARN frames in a row are said once: they
     * are not drawn. Once a frame, before the first keyed emit (the entities queue's, or _layerKeyFrames when that queue was
     * empty).
     */
    _pieceRootsGate() {
        const pieceClips = this._emitPieceClips;
        const onGpu = pieceClips > 0 && Atomics.load(this._keyedHeader, PIXI_KEYED_HEADER.PIECES) === pieceClips
            && this._piecesCastKeyed();
        setEmitGpuPieces(this._emitWasm, onGpu);
        if (onGpu || pieceClips === 0) {
            this._piecesHeldFrames = 0;
            return;
        }
        if (++this._piecesHeldFrames !== PIECES_HELD_WARN || this._piecesHeldWarned) return;
        this._piecesHeldWarned = true;
        console.warn(`[PRE_RENDER] Piece characters held back for ${PIECES_HELD_WARN} frames, not drawn: Pixi's entity batch `
            + `says ${Atomics.load(this._keyedHeader, PIXI_KEYED_HEADER.PIECES)} piece clips (this registry has `
            + `${this._emitPieceClips})${this._piecesCastKeyed() ? '' : ' and its shadow maps registered no keyed casters'}. `
            + 'Both are said at load: this is an engine bug, report it.');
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
        this._writeFrameMeters(PRE_RENDER_STATS);
        this.stats[PRE_RENDER_STATS.VISIBLE_ENTITIES] = this.visibleEntitiesCount;
        // M1: a load key of the A/B gate, so it is published with detail off too.
        this.stats[PRE_RENDER_STATS.RENDER_QUEUE_SIZE] = this.renderQueueCount ? this.renderQueueCount[0] : 0;
        if (!this.collectDetailedStats) return;
        this.stats[PRE_RENDER_STATS.VISIBLE_PARTICLES] = this.visibleParticlesCount;
        this.stats[PRE_RENDER_STATS.SHADOWS_UPDATED] = this.shadowsUpdatedThisFrame;
        this.stats[PRE_RENDER_STATS.MSG_MS] = this.messageTimeThisFrame;
        this.stats[PRE_RENDER_STATS.SKIPPED_FRAMES] = this.skippedFramesThisFrame;
        this.stats[PRE_RENDER_STATS.COLLECT_MS] = this.collectTimeThisFrame;
        this.stats[PRE_RENDER_STATS.SORT_MS] = this.sortTimeThisFrame;
        this.stats[PRE_RENDER_STATS.EMIT_MS] = this.emitTimeThisFrame;
        this.stats[PRE_RENDER_STATS.CUSTOM_LAYER_MS] = this.customLayerTimeThisFrame;
        this.stats[PRE_RENDER_STATS.SPRITE_PACK_MS] = this.spritePackTimeThisFrame;
        this.stats[PRE_RENDER_STATS.ADOBE_MS] = this.adobeTimeThisFrame;
    }
}

// Create singleton instance
self.preRenderWorker = new PreRenderWorker(self);
