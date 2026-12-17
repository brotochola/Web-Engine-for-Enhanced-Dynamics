self.postMessage({
  msg: 'log',
  message: 'js loaded',
  when: Date.now(),
});

// pixi_worker.js - PixiJS instanced renderer. Consumes pre_render render-queue SAB.

// Import engine dependencies

import { cameraFloorScaleY, cameraHeightScaleY } from '../util/cameraView.js';
import { Transform } from '../components/transform.js';
import { debugWorkerLog } from '../util/debugLog.js';
import { RigidBody } from '../components/rigidBody.js';

import { Collider } from '../components/collider.js';
import { ColliderFixture } from '../core/colliderFixture.js';
import { DecorationComponent } from '../components/decorationComponent.js';
import { DecorationPool } from '../core/decorationPool.js';
import {
  DECO_COPY_ROW_BYTES, DecorationCopy, assertDecorationCopyFits, decorationCopyTexRows,
} from '../render/decorationCopy.js';
import { DecorationGpuDraw } from '../render/decorationGpuDraw.js';
import { decorationFeetWanted } from '../render/decorationStatics.js';
import { resolveFaces } from '../render/faceMap.js';
import { calculateCameraScreenBounds } from '../util/utils.js';
import { decorationZoomAlpha } from '../util/decorationZoom.js';
import { PRE_RENDER_DEFAULTS } from '../util/configDefaults.js';
import { SpriteSheetRegistry } from '../core/spriteSheetRegistry.js';
import { AbstractWorker } from './abstractWorker.js';
import { bindBox2dHotFields } from '../box2d/box2dHotFields.js';
import { bindCommandRing } from '../box2d/box2dCommandRing.js';

import { LightEmitter } from '../components/lightEmitter.js';
import { SpriteRenderer } from '../components/spriteRenderer.js';
import { ShadowCaster } from '../components/shadowCaster.js';
import { VolumeShadowCaster } from '../components/volumeShadowCaster.js';
import { MeshRenderer } from '../components/meshRenderer.js';
import { MeshGeometry } from '../core/meshGeometry.js';
import { meshUvFillProgram } from '../render/meshUvFillBatch.js';
import { Sun } from '../core/sun.js';
import { RendererControl } from '../core/rendererControl.js';
import { RenderQuality } from '../render/pixi/renderQuality.js';

import {
  DEFAULT_LAYERS,
  RENDERER_DEFAULTS,
  LIGHTING_DEFAULTS,
  LAYER_FEEDER_KIND,
  SHADOW_SAMPLES_MAX,
  selfShadowMarchOf,
  shadowSamplesOf,
} from '../util/configDefaults.js';
import { Layer } from '../core/layer.js';
import { meshLookFullscreenUvs } from '../render/meshLookUv.js';
import { applyMipmapBias } from '../render/mipmapBias.js';
import { RepeatPrograms } from '../render/repeatPrograms.js';
import { registerAtlasPagesUpload } from '../render/atlasPages.js';
import { registerTwinLevelsUpload } from '../render/twinLevels.js';
import { applyParticleSnap, applyPixelSnap } from '../render/pixelSnap.js';
import { gbufWanted, writeGbufWords } from '../render/gbufWord.js';
import { unshadedQuadPositions } from '../render/unshadedComposite.js';
import {
  RENDER_VIEW,
  RENDER_TILES_FRAG,
  RENDER_VIEW_FRAG,
  RENDER_VIEW_HEIGHT_PX,
  RENDER_VIEW_VERT,
  RENDER_VIEW_Z,
  availableRenderViews,
  renderTilesGpuProgram,
  renderViewGpuProgram,
  renderViewTextures,
} from '../render/renderViews.js';
import { LIGHT_EDGES_DUAL_BLEND, wallEdgesWanted } from '../render/lightEdges.js';
import { additiveFragGlsl } from '../render/shaderVariants.js';
import {
  ENGINE_SHADERS_GLSL, ENGINE_SHADERS_WGSL, PARTICLE_SHADERS_GLSL, PARTICLE_SHADERS_WGSL,
} from '../render/engineShaderFiles.js';
import { createViews as createRenderQueueViews, createRenderQueueCameraViews } from '../render/renderQueueLayout.js';
import {
  GPU_HDR_SPRITE,
  GPU_HDR_GLOW,
  GPU_HDR_FLAGS,
  GPU_QUEUE_VERSION,
  GPU_HDR_VERSION,
  GPU_FLAG_SORTED,
  GPU_FLAG_GBUF,
  GPU_FLAG_KEYED,
  GPU_FLAG_KEYED_DECLINED,
  GPU_FLAG_GBUF_STATICS,
  GPU_HDR_IXUP,
  GPU_HDR_IXUP_TEX,
  GPU_INDEXED_SLOT_FLOATS,
  GPU_INDEXED_STATIC_FLOATS,
  gpuIndexedStaticRows,
  POSE_BLOCKS,
  createGpuQueueViews,
} from '../render/gpuQueueLayout.js';
import {
  LIGHT_HDR_FRAME, LIGHT_STATE_WORDS, createLightSlotViews, emptyLightSlotViews, keepLightSlot, keptLightSlotViews,
  lightSlotAcquire, lightSlotOf, lightSlotRelease, lightSlotSerial,
} from '../render/lightSlots.js';
import { VisibleLights } from '../render/visibleLights.js';
import { stashResizeWhileHidden, takePendingResize } from '../util/utils.js';
import { bindMeshPoseList, takeMeshPoseList, MESH_POSE_FLOATS } from '../util/meshPoseList.js';
import { bindParentPoseList } from '../util/parentPoseList.js';
import {
  InstancedSpriteBatch,
  INSTANCED_SPRITE_FLOATS,
  SPLIT_POSE_FLOATS,
  BATCH_SPACE,
  BATCH_DEPTH,
  TEX_LUT_FLOATS,
  textureLutSolid,
  textureLutSolidRects,
  textureLutTexels,
} from '../render/instancedSpriteBatch.js';
import { bindPainterRadix, createWasmPainterState, painterSlotList } from '../render/painterRadixClient.js';
import { keyedColumnTextures } from '../render/sunShadowMap.js';
import { LiquidFun } from '../core/liquidFun.js';
import { releasePixiBindGroupsOnResource } from '../render/releasePixiBindGroups.js';
import { rtPixelSize } from '../render/gpuShadowCasters.js';

/** Instanced Mesh with instanceCount 0 still GPU-draws if visible / used as RT root. */
function setDisplayVisible(obj, on) {
  if (!obj) return;
  obj.visible = !!on && !emptyInstancedMesh(obj);
}

/**
 * A sprite queue's columns as a pack reads them (_bindSpriteQueue fills it each frame), every field there from the start
 * (N-303 CR-32: type, sortKey, the shadow terms and key were added on the first frame, a new map for every function that
 * had seen the object).
 */
function makeBatchViews() {
  return {
    count: 0,
    x: null,
    y: null,
    scaleX: null,
    scaleY: null,
    rotC: null,
    rotS: null,
    // DX-WORLD3D 1b: the rows' height above the floor (a by-row batch's lift block).
    z: null,
    alpha: null,
    type: null,
    tint: null,
    textureId: null,
    anchorX: null,
    anchorY: null,
    repeatX: null,
    repeatY: null,
    tileMode: null,
    tileOffsetU: null,
    tileOffsetV: null,
    tileMulX: null,
    tileMulY: null,
    sortKey: null,
    shadowH: null,
    shadowOffX: null,
    shadowOffY: null,
    // E-82: the queue's staticGen column, or null (a queue whose statics are not counted).
    staticGen: null,
    // N-563: the queue's repeats column.
    repeats: null,
    key: null,
    // DX-GPUANIM phase 4: the keyed queue's animation records (null: a queue without them packs its textures).
    animStart: null,
    animWord: null,
    // DX-GPUANIM phase 6: the instances of its rows the GPU expands (null: none; written only in a frame with roots).
    pieces: null,
  };
}

import {
  normalizeRendererBackend,
  errorPixiTypeMismatch,
  errorMissingGpuDevice,
  errorShaderFetchFailed,
  shaderSourceLf,
  pixiRendererTypeName,
  RENDERER_BACKEND_WEBGPU,
  ySortEnabled,
  resolveSpritePipeline,
  PACK_GPU_SPRITES_PIXI,
  SORT_SPRITES_NONE,
  WEBGPU_DEFAULT_STORAGE_BINDING,
  keyedRowsDeviceError,
} from '../render/rendererBackend.js';
import { limitsOfRenderer } from '../render/gpuLimits.js';
import { requestWeedGpu } from '../render/webgpu/requestGpuDevice.js';
import { writeRgba32Float } from '../render/webgpu/pinGpuTexture.js';
import { loadMark, takeLoadMarks } from '../util/loadMarks.js';
import { setTwinFormat } from '../render/twinTexel.js';
import { PixiAssets } from '../render/pixi/assets.js';
import { PixiScenery } from '../render/pixi/scenery.js';
import { PixiMeshLayers, emptyInstancedMesh } from '../render/pixi/meshLayers.js';
import { PixiCustomLayers } from '../render/pixi/customLayers.js';
import { PixiLookPasses } from '../render/pixi/lookPasses.js';
import { PixiLookShaders } from '../render/pixi/lookShaders.js';
import { PixiGlowLayer } from '../render/pixi/glowLayer.js';
import { PixiShadowMaps } from '../render/pixi/shadowMaps.js';
import { PixiLampMap } from '../render/pixi/lampMap.js';
import { PixiLatheCasters } from '../render/pixi/latheCasters.js';
import { PixiLighting } from '../render/pixi/lighting.js';
import { PixiLightTick } from '../render/pixi/lightTick.js';
import { DecalPages } from '../render/pixi/decalPages.js';
import { DecalStampPass } from '../render/pixi/decalStamps.js';
import { onDecalSaveMessage } from '../render/pixi/decalSaveMessages.js';
import { GpuParticleLandings } from '../render/gpuParticleLandings.js';
import { PixiScreenLayers } from '../render/pixi/screenLayers.js';
import { PixiParticleLayers } from '../render/pixi/particleLayers.js';
import { PixiSortedParticles } from '../render/pixi/sortedParticles.js';
import { layerIsVisible } from '../render/pixi/layerHelpers.js';
import { floorBringsMaps } from '../render/floorNormals.js';
import { packSpriteLayer } from '../render/packSpriteLayer.js';
import { GPU_KEYED_POSE_RECORD_WORDS, GPU_KEYED_ROW_WORDS, bindGpuPack } from '../render/gpuPackClient.js';
import { createStaticsScatterGl, scatterPosesGl, scatterStaticsGl } from '../render/webgl/staticsScatterGl.js';
import { poseBlockFloats } from '../render/spriteIndexed.js';
import { AnimClipTable } from '../render/animClipTable.js';
import { AdobeAnimRegistry } from '../core/adobeAnimRegistry.js';
import { createStaticsScatterGpu, scatterPosesGpu, scatterStaticsGpu } from '../render/webgpu/staticsScatterGpu.js';
import { createPrivateArena } from '../render/sharedCopy.js';
import { GpuFramePacer } from '../render/gpuFramePacer.js';
import { FrameEncoder } from '../render/webgpu/frameEncoder.js';
import {
  OPAQUE_INNER_DEPTH16_PAST, OPAQUE_INNER_DEPTH_PAST, OPAQUE_KEYED_ROW_FLOATS, opaqueCanvasDepth16, opaqueFragmentsKept,
  opaquePassOn,
} from '../render/opaquePass.js';
import {
  GPU_UNKNOWN, gpuClassOf, gpuVendorOf, offscreenWebglRendererName, webglRendererName, webgpuGpu,
} from '../render/gpuClass.js';

// Bundles embed the engine shaders (WEED.EngineShaders, posted at init): an npm
// install has no /src/shaders to fetch. Source builds fetch them. Either way their includes are resolved here
// (N-303 CR-15, shaderChunks.js).
let embeddedEngineShaders = null;

function fetchEngineShader(path) {
  if (embeddedEngineShaders !== null && embeddedEngineShaders[path] !== undefined) {
    return Promise.resolve(withShaderChunks(shaderSourceLf(embeddedEngineShaders[path])));
  }
  const slash = path.lastIndexOf('/');
  const name = slash >= 0 ? path.slice(slash + 1) : path;
  // Blob workers have an opaque origin — root-relative `/src/...` is not a
  // valid URL there. Init posts pageOrigin from the page.
  const origin = self.__weedPageOrigin || '';
  const url = path.charCodeAt(0) === 47 && origin ? origin + path : path;
  return fetch(url).then(async (r) => {
    if (!r.ok) throw errorShaderFetchFailed(name, path, r.status);
    const s = await r.text();
    if (!String(s).trim()) throw errorShaderFetchFailed(name, path, 'empty');
    return withShaderChunks(shaderSourceLf(s));
  });
}

/** N-303 CR-17: fetches each `[key, file]` of an engineShaderFiles.js table into `sh[key]`. */
function fetchShadersInto(sh, files) {
  return Promise.all(files.map(([key, file]) => fetchEngineShader('/src/shaders/' + file).then((src) => {
    sh[key] = src;
  })));
}

/**
 * The blend mode Pixi draws a mesh with as a child: its own, or the nearest parent's where it inherits (Pixi's
 * groupBlendMode); normal at the top.
 */
function drawnBlendMode(container) {
  for (let c = container; c; c = c.parent) {
    const mode = c.localBlendMode;
    if (mode && mode !== 'inherit') return mode;
  }
  return 'normal';
}

import { RENDERER_STATS, createStatsWriter } from '../util/workersUtils.js';
import { GpuParticles } from '../core/gpuParticles.js';
import { LagMeter, stampNow } from '../util/latencyStamp.js';
import { POSE_SYNC } from '../util/poseSlots.js';
import { withShaderChunks } from '../render/shaderChunks.js';

// Import PixiJS 8 library (ES6 module with named exports)
import {
  Application,
  Container,
  Sprite,
  Texture,
  Rectangle,
  TilingSprite,
  TextureSource,
  ImageSource,
  Ticker,
  Matrix,
  // Shader/Mesh for lighting system
  Geometry,
  Mesh,
  Shader,
  GpuProgram,
  GlProgram,
  Buffer,
  BufferUsage,
  UniformGroup,
  State,
  RendererType,
  RenderTexture,
  // Web Worker adapter - REQUIRED for PixiJS 8 in workers
  DOMAdapter,
  WebWorkerAdapter,
} from '../vendor/pixi.min.js'

// CRITICAL: Set the WebWorkerAdapter BEFORE any PixiJS operations
// This enables OffscreenCanvas and WebGL support in web workers
DOMAdapter.set(WebWorkerAdapter);

// Create PIXI-like namespace for compatibility with existing code patterns
const PIXI = Object.freeze({
  Application,
  Container,
  Sprite,
  Texture,
  Rectangle,
  TilingSprite,
  TextureSource,
  ImageSource,
  Ticker,
  Matrix,
  Geometry,
  Mesh,
  Shader,
  GpuProgram,
  GlProgram,
  State,
  RendererType,
  RenderTexture,
});

// Note: Core engine classes (GameObject, Mouse, etc.) and components
// (Transform, RigidBody, etc.) are now registered automatically by AbstractWorker.
// Game-specific entity classes are loaded dynamically.

/** E-475: the longest the worker waits for its programs' links before it reports ready (a driver that never answers). */
const LINK_AHEAD_WAIT_MS = 20000;
/** N-458: how long the renderer's boot waits for a WebGL context lost while it ran. */
const BOOT_RESTORE_WAIT_MS = 10000;
/** N-684: a queue slot without a particle clock. */
const EMPTY_F64 = new Float64Array(0);

// Make PIXI namespace available globally (renderer-specific)
self.PIXI = PIXI;

/**
 * PixiRenderer - Manages rendering of game objects using PixiJS in a web worker
 * Extends AbstractWorker for common worker functionality
 */
class PixiRenderer extends AbstractWorker {
  static DEFAULT_LAYERS = DEFAULT_LAYERS;

  constructor(selfRef) {
    super(selfRef);

    // Use PIXI ticker instead of requestAnimationFrame
    this.usesCustomScheduler = true;
    this._presenting = true;
    this._presentingFlag = null;
    // E-97, E-675. Frames in flight on the GPU: a tick submits nothing while the third frame back it submitted is
    // unfinished (on WebGL the second while the GPU is full). Bound to the WebGL2 context or the WebGPU device once the renderer exists;
    // _pacedTick marks a tick that submitted nothing, which publishes no stats.
    this._framePacer = new GpuFramePacer();
    this._pacedTick = false;
    // E-464b. WebGPU: a frame's render calls record into one command encoder, submitted once at its end (bound with the
    // renderer; unbound, on WebGL, a no-op).
    this._frameEncoder = new FrameEncoder();
    // W9d. With packGpuSprites 'pixi' and no pose interpolation, the entity batch's rows live in the
    // render-queue memory (the view below) and gpuPack.wasm packs them, on Pixi's own scratch.
    this._pixiGpuPack = null;
    this._pixiInstanceRows = null;
    // E-177: the render-queue memory's keyed regions for the entity batch (renderQueueMemory.js pixiKey*), or null.
    this._pixiKeyed = null;
    // N-256 PW-8: the sun's and the lamps' shadow maps and the casters' passes (src/render/pixi/shadowMaps.js).
    this.shadowMaps = new PixiShadowMaps(this);
    // N-256: the lamps' shadow map, its tiles, passes and volumes' cache (src/render/pixi/lampMap.js).
    this.lampMap = new PixiLampMap(this);
    // DX-LATHE: the lathe casters' passes in both maps (src/render/pixi/latheCasters.js).
    this.latheCasters = new PixiLatheCasters(this);
    // The statics scatter's GL objects (_scatterStaticsGl), made on its first call.
    this._staticsScatterGl = null;
    // E-187: the keyed statics scatter's pipelines and buffers on WebGPU (staticsScatterGpu.js), made on first use.
    this._staticsScatterGpu = null;
    // E-475: the WebGL programs made while the worker starts (GlProgram.weedMade), linked together before it reports
    // ready (_linkProgramsAhead).
    this._madePrograms = [];
    // SST-1: the backend (rendererBackend.js) and the engine shaders' sources by key, from boot; an error boot met, which
    // initialize reports (null: none).
    this._useWebGpu = false;
    // N-301: true while loseGpuForTest's destroy() of the WebGPU device stands for a real loss.
    this._gpuLossTest = false;
    this._engineShaders = {};
    this._bootError = null;
    // The glow batch's rows in the render-queue memory (pixi pack mode), or null.
    this._pixiGlowRows = null;
    // W30. The batches Pixi fills from the render-queue memory keep their arrays in private WebAssembly.Memories, copied
    // into by memory.copy (_batchArena, sharedCopy.createPrivateArena); the memory they copy from.
    this._renderQueueMemory = null;
    // W10. With sortSprites 'pixi', the ENTITIES painter state and its slot lists live in the render-queue
    // memory and painterRadix.wasm sorts them there (painterRadixClient.bindPainterRadix).
    this._painterWasm = null;
    this._pendingResizeW = null;
    this._pendingResizeH = null;
    this._surfaceUnconfigured = false;
    this._pixiPresent = null;

    // Renderer configuration options (set during initialize)
    this._ySort = false;
    this._ySortMode = false;
    this._entitiesRoot = null;
    // E-502: the WebGL renderer's name, its class and maker (gpuClass.js), read at GL init, and whether the opaque pass
    // may draw on it (opaquePass.js opaquePassOn, with debug.opaquePass).
    this._gpuRendererName = '';
    this._gpuClass = GPU_UNKNOWN;
    this._gpuVendor = '';
    this._opaqueOn = true;
    this._lightGlowAdd = true;
    // _refusePackedFrame said its reason.
    this._refusedFrameWarned = false;
    // The pipeline's sorter (resolveSpritePipeline): 'none' when nobody orders the sprites.
    this._sortSpritesOn = SORT_SPRITES_NONE;

    // PIXI application and rendering
    this.pixiApp = null;
    /** @type {InstancedSpriteBatch|null} */
    this.entitiesBatch = null;
    /** @type {InstancedSpriteBatch|null} light-glow (type=3) ADD batch */
    this.entitiesGlowBatch = null;
    this.spriteMesh = null; // entitiesBatch.mesh alias for layer refs
    this.spriteGlowMesh = null; // entitiesGlowBatch.mesh
    // WebGL: the integer textures made and filled here (E-157): the sprites' statics, the animations' clips. Null until the first.
    this._gpuRecordTextureOps = null;
    // DX-GPUANIM phase 4: the clip table the sprite programs read keyed sprites' animation records with (animClipTable.js),
    // made with the entities batch.
    this._animClips = null;
    // E-203: the decorations' copy on the GPU (decorationCopy.js), made with the batches that read it (_decorationCopy).
    this._decoCopy = null;
    // DX-GPUDECO: every decoration drawn from that copy (decorationGpuDraw.js: each layer's chunks, the attached ones'
    // runs, the statics and this frame's gathers; null: a scene without decorations), their first statics key (the entity
    // count), the keyed statics' decoration keys (the layout's), the statics' terms and their signature (a change owes
    // every slot's statics again), and the view's bounds the gathers read.
    this._decoDraw = null;
    this._decoKeyBase = 0;
    this._decoKeyedSlots = 0;
    this._decoTerms = { keyBase: 0, frameStart: new Int32Array(0), faces: false, feet: false, ySort: false, gbuf: false, entities: 0 };
    this._decoTermsSig = -1;
    this._decoBounds = { zoom: 1, cameraOffsetX: 0, cameraOffsetY: 0, minX: 0, maxX: 0, minY: 0, maxY: 0 };
    // DX-ONEPATH step 2: the batches that draw keyed against the entities batch's statics (the glows', the custom
    // layers': keyedFollowerOptions), which a new clip table re-points with it.
    this._keyedFollowers = [];
    this._rqIdxEntity = null;
    this._rqIdxGlow = null;
    /** SST-0: true until the first frame drawn once the game runs posts this worker's load marks. */
    this._loadMarksOpen = true;
    // N-256 PW-5: the scenery layers (static, cover, tiling, tilemap) and their camera (src/render/pixi/scenery.js).
    this.scenery = new PixiScenery(this);

    /** From renderer.mipmaps at boot (null: on with a linear atlas) — applied at ImageSource create */
    this.autoGenerateMipmaps = false;
    /** N-563: the sprite batches' programs for the frames where a sprite repeats its texture; null without mip levels. */
    this._repeatPrograms = null;
    /** From renderer.atlasScaleMode. bigAtlas + loose textures. Both sprite passes share it. */
    this.atlasScaleMode = RENDERER_DEFAULTS.atlasScaleMode;
    /**
     * E-595: renderer.atlasMipmapFilter as the atlas's style has it ('linear' or 'nearest'): read at boot, then the
     * renderer's live word (RendererControl) at each frame.
     */
    this.atlasMipmapFilter = RENDERER_DEFAULTS.atlasMipmapFilter;
    /** From renderer.pixelSnapCorners (N-302): with a nearest atlas, an axis-aligned sprite's corners on the pixel grid. */
    this.pixelSnapCorners = RENDERER_DEFAULTS.pixelSnapCorners;

    // N-256 PW-1: the textures, the spritesheets, the tileset textures, the atlas and its tables (src/render/pixi/assets.js).
    this.assets = new PixiAssets(this);

    // Per-frame subtimers (ms) — written to RENDERER_STATS in reportFPS
    this.lightsTimeThisFrame = 0;
    this.shadowsTimeThisFrame = 0;
    this.spritesTimeThisFrame = 0;
    this._lastUploadMs = 0;
    this._newQueueThisFrame = 0;
    this.sortTimeThisFrame = 0;
    this.queueTimeThisFrame = 0;
    this.presentTimeThisFrame = 0;
    this.customLayersTimeThisFrame = 0;
    this.miscTimeThisFrame = 0;
    this._gpuPassesThisFrame = 0;
    this._gpuCastersThisFrame = 0;
    this._gpuShadowLightsThisFrame = 0;

    // Entity / decoration rendering goes through the render queue
    // (see updateSpritesFromRenderQueue). Animation/texture selection happens in
    // pre_render_worker, which writes resolved textureIds into the queue.
    this.maxDecorations = 0;
    this.visibleDecorationCount = 0;

    // World and viewport dimensions
    this.worldWidth = 0;
    this.worldHeight = 0;
    this.canvasWidth = 0;
    this.canvasHeight = 0;
    this.canvasView = null;

    // Draw call tracking
    this.drawCallCount = 0;
    this.visibleEntityCount = 0;

    // ========================================
    // RENDER QUEUE SYSTEM (DOUBLE BUFFERED)
    // ========================================
    // Pre-sorted, screen-visible renderables from pre_render_worker
    // pixi_worker NEVER waits - reads the oldest unread ready buffer
    // pre_render skips a frame if >1 ahead (backpressure)
    this.renderQueueEnabled = false;
    this._queueBackpressure = true;
    /** N-138: pre-render's lists of the poses its sprites that have a mesh were drawn at, one per queue buffer. */
    this._meshPoseLists = [];
    /**
     * DX-GPUDECO (C2): pre-render's lists of the parents of attached decorations near the view, one per queue buffer, and
     * whether the frame taken last owes its parents' rows to the copy (written once the entities' batch draws it).
     */
    this._parentPoseLists = [];
    this._parentsOwed = false;
    /** Per entity, the frame whose sprite pose _meshQueuePose holds (x, y, rotC, rotS); the mesh fill takes it. */
    this._meshQueueStamp = new Int32Array(0);
    this._meshQueuePose = new Float32Array(0);
    /**
     * N-687: pre-render's lists of the poses it drew the lights at, one per queue buffer; per entity, the queue frame whose
     * pose _lightQueuePose holds (x, y, rotC, rotS); and the queue frame taken last (0: none). A light's pool is centred
     * there (lighting.js packLightData), else at its Transform (a light that came after that frame's collect).
     */
    this._lightPoseLists = [];
    this._lightQueueStamp = new Int32Array(0);
    this._lightQueuePose = new Float32Array(0);
    this._lightPoseFrame = 0;
    this.renderQueueMaxItems = 0;

    // Double buffer storage - views for both buffers
    this.renderQueueBuffers = [null, null];
    this.gpuQueueBuffers = [null, null];
    this._gpuQueueRead = null;
    /**
     * LW-3, LW-6, LW-7: the light slots the lighting worker packs the shadow rows into (lightSlots.js createLightSlotViews,
     * regions of the render-queue memory: renderQueueLayout.lightSlots), their state word (word 0 of their state line),
     * the empty slot read before the first publish (and in a scene without them), the slot this frame's maps read (the
     * newest, held only while read: _takeLightSlot, _giveLightSlotBack; then the copy kept of it, _lightKept; never null),
     * the word it was taken as (0: none held), the queue frame its rows were made from (0: none taken this frame), the
     * rows' age, the queue frame drawn minus that one (RENDERER_STATS.LIGHT_ROWS_AGE), and the publish number of the pack
     * the maps were last drawn from (-1: none; the early part draws them only from a newer one).
     */
    this._lightEmpty = emptyLightSlotViews();
    this._lightSlotViews = [this._lightEmpty, this._lightEmpty];
    this._lightState = new Int32Array(LIGHT_STATE_WORDS);
    this._lightRead = this._lightEmpty;
    this._lightKept = keptLightSlotViews();
    this._lightTaken = 0;
    this._lightRowsFrame = 0;
    this._lightRowsAge = 0;
    this._lightMapsSerial = -1;
    /** LW-8: frames that drew the shadow maps from a light slot, and those whose rows were older than 2 (RENDERER_STATS). */
    this._lightMapFrames = 0;
    this._lightRowsOld = 0;
    /**
     * LW-6: the lights in view, this worker's own list (lighting.visibleLightsData, [count, entity...]), made at the start
     * of a frame that computes the light from the queue frame's camera ([zoom, x, y, rotation]) with preRender.cullingRatio's
     * margin (_collectVisibleLights).
     */
    this._visibleLights = new VisibleLights();
    this._lightCamera = new Float64Array(4);
    this._sortKeyU32ByBuf = [null, null];
    this._sortKeyU32 = null;
    this.renderQueueCameraBuffers = [null, null];
    this.renderQueuePoseReadyBuffers = [null, null];
    // E-197: each queue buffer's latency stamp, the one of the queue drawn, and the meter.
    this.renderQueueStampBuffers = [null, null];
    // DX-GPUANIM phase 4: each queue slot's animation clock, and the one of the frame read (_setReadBuffer).
    this.renderQueueAnimClockBuffers = [null, null];
    this._queueAnimClock = 0;
    // N-684: each queue slot's particle clock (empty: none), and the one of the frame read: the sim ms its particles are
    // drawn at (particleLayers.js update), NaN where the slot has none (the renderer's own clock then).
    this.renderQueueParticleClockBuffers = [EMPTY_F64, EMPTY_F64];
    this._queueParticleClock = NaN;
    this._queueStamp = 0;
    this._lagMeter = new LagMeter();

    // Sync buffer for coordination: [readyFrame, consumedFrame]
    this.renderQueueSync = null;
    this.lastReadFrame = -1; // Last frame we read (to signal consumption)

    // Current read buffer reference (set each frame based on readyFrame)
    // Tile fields (tileMode / tileOffset / tileMul): see renderQueueLayout.js
    this.renderQueueCount = null;  // Int32Array[1] - current item count
    this.renderQueueX = null;      // Float32Array - interpolated X
    this.renderQueueY = null;      // Float32Array - interpolated Y
    this.renderQueueScaleX = null; // Float32Array
    this.renderQueueScaleY = null; // Float32Array
    this.renderQueueRotC = null; // Float32Array
    this.renderQueueRotS = null; // Float32Array
    this.renderQueueZ = null; // Float32Array (DX-WORLD3D 1b)
    this.renderQueueAlpha = null;  // Float32Array
    this.renderQueueTint = null;   // Uint32Array
    this.renderQueueTextureId = null; // Uint32Array (encoded)
    this.renderQueueAnchorX = null; // Float32Array
    this.renderQueueAnchorY = null; // Float32Array
    this.renderQueueRepeatX = null; // Uint16Array
    this.renderQueueRepeatY = null; // Uint16Array
    this.renderQueueType = null;
    this.renderQueueSortKey = null;
    this.renderQueueCamera = null; // Float32Array[3] -> [zoom, x, y]
    this.renderQueuePoseReady = null; // Int32Array[1] -> pose generation stamped with this queue slot

    // N-256 PW-10: the SCREEN layers' passes over the finished frame (src/render/pixi/screenLayers.js).
    this.screenLayers = new PixiScreenLayers(this);
    this._layerRuntime = Object.create(null); // layerName -> display object
    this._sunLayers = []; // layers with alphaBySun: { layerId, name, spec }
    this._layerSunFactor = new Float32Array(0); // by layer id: the sun's factor on its alpha (1 without alphaBySun)
    this.layerRefs = {};

    // ========================================
    // FLAT TEXTURE LOOKUP (Zero-cost texture resolution)

    // ========================================
    // DECALS (DX-GPUDECALS): stamped and kept on the GPU only
    // ========================================
    // The floor's grid of tiles: world px a tile, texels a tile, texels a world px, the grid's size, and the GPU memory
    // its pages may take (particle.decalsMaxMegabytes, 0: no cap).
    this.decalsEnabled = false;
    this.decalsTileSize = 256;
    this.decalsTilePixelSize = 256;
    this.decalsResolution = 1.0;
    this.decalsTilesX = 0;
    this.decalsTilesY = 0;
    this.decalsTotalTiles = 0;
    this.decalsMaxMegabytes = 0;
    // The tiles' pages, their table, slots and draw (decalPages.js); the stamp ring's records drawn into them
    // (decalStamps.js); the GPU particles that land, stamped on the frame they land (gpuParticleLandings.js).
    this.decalPages = new DecalPages(this);
    this.decalStamps = new DecalStampPass(this, this.decalPages);
    this.decalLandings = new GpuParticleLandings(this, this.decalPages);
    this.decalTileContainer = null; // the tile draw's meshes, between the background and the entities

    // ========================================
    // LIGHTING SYSTEM
    // ========================================
    // Full-screen shader mesh for dynamic lighting (multiply blend)
    // Configured via config.lighting: { enabled, baseAmbient }
    this.lightingEnabled = false;
    // N-256 PW-6: the light pass, its lights, tiles, splats, walls, face map, G-buffer and composites (src/render/pixi/lighting.js).
    this.lighting = new PixiLighting(this);
    // DX-LIGHTTICK: lighting.updateInterval, which frames draw the shadow maps and compute the light (src/render/pixi/lightTick.js).
    this.lightTick = new PixiLightTick(this);
    // 1 when this frame computed the light, and the share of the recent frames that did (RENDERER_STATS.LIGHT_FRAMES: an
    // average, as the stats are read every few frames, which would see one phase of the interval). A double from the start.
    this._lightComputedThisFrame = 0;
    this._lightFrameShare = 0.5;
    this.baseAmbient = 0.05; // Base ambient light level (0-1), read from config (night/minimum light)
    this.maxLights = 128; // Light-data texture width / capacity (config.lighting.maxLights)
    this.maxShadowCastingLights = LIGHTING_DEFAULTS.maxShadowCastingLights;
    this.lightingResolution = 1.0; // Resolution multiplier for lighting (e.g. 0.5 for half res)
    /** DX-AUTOQUALITY: lighting.resolution as the scene set it; lightingResolution is it at the quality level's share. */
    this._configLightingResolution = 1.0;
    /** DX-AUTOQUALITY: the share of the canvas the frame draws now (Pixi's resolution): renderer.renderScale at the level's. */
    this._renderScale = 1.0;
    /** DX-AUTOQUALITY: renderer.autoQuality's governor and levers, and renderer.renderScale (renderQuality.js). */
    this.renderQuality = new RenderQuality(this);
    // DBG-5 (renderViews.js): the debug UI's render view, 0 the final picture: the only per-frame cost while it is 0. The
    // view's quad, its uniforms and its vertex buffer are made on first use and released when the view goes back to 0.
    this._renderView = 0;
    this._renderViewOpacity = NaN;
    this._renderViewMesh = null;
    this._renderViewQuad = new Float32Array(8);
    this._renderViewQuadBuffer = null;
    this._renderViewParams = new Float32Array(4);
    this._renderViewUniforms = null;
    this._renderViewPair = [null, null];
    // DBG-7: the light tiles view, a quad of its own over the tiles' R32UI texture; made on first use as the other.
    this._renderTilesMesh = null;
    this._renderTilesUniforms = null;
    this._renderTilesGrid = new Float32Array(4);
    this._renderTilesWords = new Float32Array(4);
    this._renderTilesCanvas = new Float32Array(4);
    this._renderTilesQuad = new Float32Array(8);
    this._renderTilesQuadBuffer = null;
    // N-256 PW-9: the light glows' layer in a target of its own (src/render/pixi/glowLayer.js).
    this.glowLayer = new PixiGlowLayer(this);
    // DX-SHADOW3D, E-531: with shadows on, the sun's shadow map (src/render/sunShadowMap.js), its pass and terms.
    this._sunMapOn = false;
    // DX-SHADOW3D (F7), E-531: with shadows on, a shadow map a lamp (lampShadowMap.js), tiles in an atlas.
    this._lampMapOn = false;
    // E-508: the lamps' volumes' cache (lampVolumeCache.js; a still lamp's volumes drawn once and copied each frame, E-508; on unless the cache's target cannot be made); the volumes' program into its two
    // colours; its plan; its target (two colour textures, a slot a still lamp's floor half, and a depth buffer), its
    // slots and their layout; the copy's mesh into the lamps' map; the volumes' epoch (it moves when a volume, the
    // volumes' layers or their scales move) and what it was taken from.
    this._lampCacheOn = true;
    this._lampTileSize = 256;
    /** N-196: lampShadowTile 'auto' (the tile follows the widest casting lamp's reach and the shadows' resolution). */
    this._lampTileAuto = false;
    /** DX-PIXELSHADOW: lighting.pixelArt (each world pixel lit whole, the maps read with one tap). */
    this._pixelArtLight = false;
    this._selfShadowOn = false; // DX-SELFSHADOW: lighting.selfShadow, WebGL for now
    /** E-423: lighting.selfShadowMarch, the self-shadow's walk: 'steps' or 'everyCell' (selfShadowMarchOf). */
    this._selfShadowMarch = LIGHTING_DEFAULTS.selfShadowMarch;
    this.sunMapRT = null;
    // N-317: the sun map reaches past the screen so a pixel near its edge finds its ray's landing (sunMapMargins): the
    // margins it was made with (texels: left, top, right, bottom), the ones this frame needs, the light pass's uv into it
    // (uSunMapRect: the screen's uv times xy plus zw), the atlas's tallest frame (screen px, with the texture LUT) and the
    // camera its passes draw from (world px, doubles).
    this._sunMapMargins = new Int32Array(4);
    // DX-BARRIOS: faces have no switch. Whether the light pass reads the face map, whether the faces-in-use word was acted
    // on (_useFaces), whether this scene's light can take faces (lit); the px a px of height rises (the
    // camera's); the faces' light terms (uFaceLight: heightScaleY, 0, 0, the sun's direct share 1 - Sun.skyLight) and what a
    // sprite's own normals take (uNormalShade, OL-6: lighting.normalShading's strength and subtract for the sun, then
    // for the lamps).
    this._facesOn = false;
    this._facesUsed = false;
    this._facesWatch = false;
    this._heightScaleY = NaN;
    /** lighting.shadowSamples: the shadow maps' taps a light pixel averages, 1 to 9 (shadowSamplesOf). */
    this._shadowSamples = LIGHTING_DEFAULTS.shadowSamples;
    // E-259: each float data source's GL texture once allocated, and its size: later uploads are a texSubImage2D on it.
    this._floatTexHeld = new WeakMap();
    // config.camera.floorScaleY and its inverse: light falloff measures the floor distance
    // sqrt(dx² + (dy / groundScaleY)²). Doubles from the start (NaN until the config is read).
    this._groundScaleY = NaN;
    this._groundInvScaleY = NaN;
    this.liquidFunMaxCount = 0;

    // ========================================
    // SUN / DIRECTIONAL LIGHT
    // ========================================
    // Sun provides global ambient light that varies with time of day
    // Reads from SharedArrayBuffer via static Sun class (initialized by AbstractWorker)
    this.sunEnabled = false;

    // Shadows on (lighting.shadows): the sun's and the lamps' maps (shadowMaps.js), at lighting.shadowResolution.
    this.shadowsEnabled = false;
    this.shadowResolution = LIGHTING_DEFAULTS.shadowResolution;

    // Reusable camera render-state
    this._renderCameraX = 0;
    this._renderCameraY = 0;
    this._renderCameraRot = 0;
    this._renderZoom = 1.0;
    this._cameraInitialized = false;
    this._computeFrame = {
      dt: 0,
      cameraX: 0,
      cameraY: 0,
      canvasW: 0,
      canvasH: 0,
      zoom: 1,
      time: 0,
      worldW: 0,
      worldH: 0,
      // DX-GBUFSHADER: the G-buffer's size a SCREEN pass reads it at (0 for the other looks).
      gbufW: 0,
      gbufH: 0,
    };
    this._clearTransparent = [0, 0, 0, 0];
    this._rtEmptyContainer = new Container();
    this._entityUploadQ = makeBatchViews();
    this._entityUploadOpts = {
      space: BATCH_SPACE.WORLD,
      zoom: 1,
      cameraX: 0,
      cameraY: 0,
      resolution: 1,
      depthMode: BATCH_DEPTH.INDEX,
      depthDenom: 1,
      worldHeight: 10000,
      sortKey: null,
      texLut: null,
      texLutCount: 0,
      textures: null,
      type: null,
      includeType: -1,
      excludeType0: -1,
      excludeType1: -1,
      indices: null,
      indexCount: 0,
    };
    this._rtRenderOpts = {
      container: null,
      target: null,
      transform: null,
      // N-272: the area of the target drawn (the face map's pass only; null: the whole target).
      frame: null,
      clear: true,
      clearColor: this._clearTransparent,
      // DX-POST: true only while the stage is drawn into the SCREEN passes' frame on WebGL (the canvas's projection).
      flipY: false,
    };
    this._rtRenderOptsNoClear = {
      container: null,
      target: null,
      clear: false,
    };

    this._colliderFillViews = null;
    this._colliderFillMeshBitsCached = 0;
    this._colliderFillLayerCount = -1;
    // N-256 PW-3: the custom layers' runtimes, targets, look shaders and compute passes (src/render/pixi/customLayers.js).
    this.customLayers = new PixiCustomLayers(this);
    this.particleLayers = new PixiParticleLayers(this);
    this.sortedParticles = new PixiSortedParticles(this);
    // N-256: the custom layers' look shaders, made, swapped and unbound (src/render/pixi/lookShaders.js).
    this.lookShaders = new PixiLookShaders(this);
    // DX-LAYERPASSES: the passes of a look before its last one (src/render/pixi/lookPasses.js).
    this.lookPasses = new PixiLookPasses(this);
    // N-256 PW-4: the MESH layers' memory, kernels, UV batches and look composite (src/render/pixi/meshLayers.js).
    this.meshLayers = new PixiMeshLayers(this);

    // Reusable matrices for low-res rendering
    this._meshRtTransform = new PIXI.Matrix();

    // Everything later paths write, declared here (N-32, as in pre-render). A
    // field first written after the loop starts (first pause, first decal, a
    // missing texture) changes this object's hidden class
    // and V8 drops every optimized method that checked the old one. Values have
    // the kind of the first write: a double field must start as a double, or
    // its first fractional write moves the object to a new map anyway.
    this.renderQueueTileMode = null;
    this.renderQueueTileOffsetU = null;
    this.renderQueueTileOffsetV = null;
    this.renderQueueTileMulX = null;
    this.renderQueueTileMulY = null;
    this.renderQueueShadowH = null;
    this.renderQueueShadowOffX = null;
    this.renderQueueShadowOffY = null;
    this.renderQueueStaticGen = null;
    this.renderQueueRepeats = null;
    // E-177: the rows' statics keys (renderQueueLayout's key), which the keyed frames pack by.
    this.renderQueueKey = null;
    // DX-GPUANIM phase 4: the keyed queue's animation records (renderQueueLayout's animStart, animWord).
    this.renderQueueAnimStart = null;
    this.renderQueueAnimWord = null;
    // DX-GPUANIM phase 6: the instances of its rows the GPU expands (renderQueueLayout's pieces).
    this.renderQueuePieces = null;
    this._loggedSwapchainBind = false;
    this._renderQueueBindSrc = null;
    this._pixiLayerPack = null;
    this._pixiEntityPack = null;
    this._addSortMs = null;
    this._writeLayerSprites = null;
    this._writeEntitySprites = null;
    this._writeEntityGlow = null;
    this._packBatch = null;
    this._packGlowBatch = null;
    this._packQ = null;
    this._painter = null;
    this._lastDt = 1 / 60;
    this._deferredRenderQueueRelease = 0;
    this.gpuCasterBatch = null;
  }

  /**
   * Set the current read buffer for main render queue
   * @param {number} bufferIdx - 0 or 1
   */
  _setReadBuffer(bufferIdx) {
    const buffer = this.renderQueueBuffers[bufferIdx];
    if (!buffer) return;

    this.renderQueueCount = buffer.count;
    this.renderQueueX = buffer.x;
    this.renderQueueY = buffer.y;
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
    this.renderQueueRepeatX = buffer.repeatX;
    this.renderQueueRepeatY = buffer.repeatY;
    this.renderQueueTileMode = buffer.tileMode;
    this.renderQueueTileOffsetU = buffer.tileOffsetU;
    this.renderQueueTileOffsetV = buffer.tileOffsetV;
    this.renderQueueTileMulX = buffer.tileMulX;
    this.renderQueueTileMulY = buffer.tileMulY;
    this.renderQueueShadowH = buffer.shadowH;
    this.renderQueueShadowOffX = buffer.shadowOffX;
    this.renderQueueShadowOffY = buffer.shadowOffY;
    this.renderQueueStaticGen = buffer.staticGen || null;
    this.renderQueueRepeats = buffer.repeats;
    this.renderQueueKey = buffer.key || null;
    this.renderQueueAnimStart = buffer.animStart || null;
    this.renderQueueAnimWord = buffer.animWord || null;
    this.renderQueuePieces = buffer.pieces || null;
    this.renderQueueType = buffer.type;
    this.renderQueueSortKey = buffer.sortKey;
    this._sortKeyU32 = this._sortKeyU32ByBuf[bufferIdx];
    this.renderQueueCamera = this.renderQueueCameraBuffers[bufferIdx];
    this.renderQueuePoseReady = this.renderQueuePoseReadyBuffers[bufferIdx];
    const stampView = this.renderQueueStampBuffers[bufferIdx];
    this._queueStamp = stampView ? stampView[0] : 0;
    const clockView = this.renderQueueAnimClockBuffers[bufferIdx];
    this._queueAnimClock = clockView ? clockView[0] : 0;
    // DX-GPUANIM phase 4: the GPU picks keyed sprites' frames at the clock this frame's were picked at.
    if (this._animClips !== null) this._animClips.setNow(this._queueAnimClock);
    // N-684: the particles drawn with this frame's sprites are those its logic frames had emitted (particleLayers.js).
    const particleClock = this.renderQueueParticleClockBuffers[bufferIdx];
    this._queueParticleClock = particleClock.length !== 0 ? particleClock[0] : NaN;
    this._gpuQueueRead = this.gpuQueueBuffers ? this.gpuQueueBuffers[bufferIdx] : null;
  }

  /**
   * Hook into WebGL context to count draw calls per frame
   */
  setupWebGLHooks() {
    if (this._useWebGpu) {
      // E-97b. Pixi's WebGPU renderer owns the device; the frame's encoder (E-464b) wraps its queue.
      this._framePacer.bindDevice(this.pixiApp.renderer?.gpu?.device);
      this._frameEncoder.bind(this.pixiApp.renderer);
      return;
    }
    this.setupDrawCallMonitoring();

    const gl = this.pixiApp.renderer.gl;
    this._framePacer.bindGl(gl);
  }

  /**
   * N-301: the page's canvas says when its WebGL context goes and comes back, from before Pixi makes it (N-458). The page
   * restarts the scene from a save of the running world once the context is back (the default prevented, so the browser may
   * restore it); this worker's GPU side is not rebuilt in place. A context lost before Pixi is up is boot's to wait for
   * (_startPixi), and the page hears nothing.
   */
  _watchGlContext() {
    const canvas = this.canvasView;
    canvas.addEventListener(
      'webglcontextlost',
      (e) => {
        e.preventDefault();
        if (this.pixiApp === null) return;
        this._framePacer.reset();
        console.warn('[WeedJS] the WebGL context was lost (a driver reset, a GPU switch, too many contexts)');
        self.postMessage({ msg: 'gpuLost', backend: 'webgl' });
      },
      false
    );

    canvas.addEventListener(
      'webglcontextrestored',
      () => {
        if (this.pixiApp === null) return;
        this._framePacer.reset();
        this.scenery.invalidateTilemapCaches();
        // DX-FLOORNORMALS: the floor normal target lost its pixels too.
        this.lighting.floorNormals.invalidate();
        self.postMessage({ msg: 'gpuRestored', backend: 'webgl' });
      },
      false
    );
  }

  /**
   * Pixi 8.20 presents via CanvasSource._gpuContext.getCurrentTexture().
   * Re-configure after canvas width/height assignment (that resets WebGPU).
   */
  _bindWebGpuSwapchain() {
    const renderer = this.pixiApp?.renderer;
    const device = renderer?.gpu?.device;
    const canvas = this.canvasView || renderer?.view?.canvas;
    if (!device || !canvas || typeof canvas.getContext !== 'function') return;
    const viewRt = renderer.view?.renderTarget;
    if (!viewRt) return;
    const colorTexture =
      viewRt.colorAttachments?.[0]?.texture ?? viewRt.colorTextures?.[0];
    const source = colorTexture?.resource ? colorTexture : colorTexture?.source;
    const texFormat = source?.format;
    const format =
      texFormat === 'bgra8unorm' || texFormat === 'rgba8unorm' || texFormat === 'rgba16float'
        ? texFormat
        : 'bgra8unorm';
    const context = source?._gpuContext || canvas.getContext('webgpu');
    if (!context) {
      console.error('PIXI WORKER: OffscreenCanvas getContext("webgpu") failed');
      return;
    }
    context.configure({
      device,
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.COPY_SRC,
      format,
      // N-155: opaque, as the WebGL canvas is in effect (its back buffer starts at alpha 1 and every blend keeps it there).
      // Premultiplied let the page show through wherever a blend lowered the alpha: Pixi's 'add' on WebGPU takes
      // src-alpha, one-minus-src-alpha for alpha (WebGL's add is one, one), so a light's glow on an ADD layer drew a
      // brighter core on WebGPU (lightGallery's lamp 8, up to 52/255).
      alphaMode: 'opaque',
    });
    if (source) source._gpuContext = context;
    this._surfaceUnconfigured = false;
    const gpuRt = renderer.renderTarget.getGpuRenderTarget(viewRt);
    gpuRt.contexts[0] = context;
    if (!this._loggedSwapchainBind) {
      this._loggedSwapchainBind = true;
      debugWorkerLog(
        'PIXI WORKER: WebGPU swapchain bound',
        JSON.stringify({
          format,
          w: canvas.width,
          h: canvas.height,
          color0: colorTexture?.constructor?.name,
          hasGpuContext: !!source?._gpuContext,
        })
      );
    }
  }

  /**
   * WebGL's draw calls counted per frame, only with collectDetailedStats: the count is read then alone
   * (RENDERER_STATS.DRAW_CALLS), and each wrapped draw allocates its rest array (N-303 CR-30).
   */
  setupDrawCallMonitoring() {
    if (this._useWebGpu || !this.collectDetailedStats) return;
    const gl = this.pixiApp.renderer.gl;
    if (!gl) {
      console.warn('PIXI WORKER: Could not access WebGL context for draw call monitoring');
      return;
    }
    const renderer = this;
    for (const name of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced']) {
      if (typeof gl[name] !== 'function') continue;
      const draw = gl[name].bind(gl);
      gl[name] = function (...args) {
        renderer.drawCallCount++;
        return draw(...args);
      };
    }
  }

  /**
   * Override reportFPS to write stats to SharedArrayBuffer
   */
  reportFPS() {
    // A paced tick did no work; like a pre-render skip, it leaves the last drawn frame's meters.
    if (this._pacedTick) return;
    // E-197: this frame drew the queue it consumed; its stamp, if newer than any drawn, is an input reaching the screen.
    if (this._queueStamp > 0 && this._latency !== null) this._lagMeter.note(this._queueStamp, stampNow(this._latency));
    if (this.stats) {
      if (this.stats.length > RENDERER_STATS.INPUT_LAG_N) {
        const lag = this._lagMeter;
        this.stats[RENDERER_STATS.INPUT_LAG_MS] = lag.count ? lag.median : 0;
        this.stats[RENDERER_STATS.INPUT_LAG_P95_MS] = lag.count ? lag.p95 : 0;
        this.stats[RENDERER_STATS.INPUT_LAG_N] = lag.count;
      }
      // The renderer never blocks on a sibling (it has no sync query API), so
      // WAIT_MS is 0 by construction; IDLE_MS is the real number.
      this._writeFrameMeters(RENDERER_STATS);
      if (this.decalsEnabled) this._writeDecalStats();
      let sceneryN = 0;
      const sc = this.scenery.layers;
      if (sc) {
        for (let i = 0; i < sc.length; i++) {
          if (sc[i]?.displayObject) sceneryN++;
        }
      }
      this.stats[RENDERER_STATS.SCENERY_COUNT] = sceneryN;
      this.stats[RENDERER_STATS.MESH_FILL_INSTANCES] = this.customLayers.meshFillInstancesThisFrame;
      this.stats[RENDERER_STATS.MESH_RT_DRAWS] = this.customLayers.meshRtDrawsThisFrame;
      this.stats[RENDERER_STATS.VISIBLE_PARTICLES] = this.particleLayers.drawn;
      // DX-GPUDECO: the decorations drawn (every layer's, from their copy), always on: the performance panel's count.
      this.visibleDecorationCount = this._countVisibleDecorations();
      this.stats[RENDERER_STATS.VISIBLE_DECORATIONS] = this.visibleDecorationCount;
      if (this.collectDetailedStats) {
        this.stats[RENDERER_STATS.DRAW_CALLS] = this.drawCallCount;

        const totalVisibleSprites =
          this.visibleEntityCount + this.particleLayers.drawn + this.visibleDecorationCount;

        const instancedBatchCount =
          (this.entitiesBatch ? 1 : 0) +
          (this.entitiesGlowBatch ? 1 : 0) +
          this.customLayers.list.length;
        this.stats[RENDERER_STATS.SPRITES_CREATED] = instancedBatchCount;
        this.stats[RENDERER_STATS.VISIBLE_SPRITES] = totalVisibleSprites;
        this.stats[RENDERER_STATS.DECORATION_SPRITES] = instancedBatchCount;
        this.stats[RENDERER_STATS.VISIBLE_ENTITIES] = this.visibleEntityCount;
        this.stats[RENDERER_STATS.ACTIVE_DECORATIONS] = DecorationPool.getActiveCount();
        this.stats[RENDERER_STATS.MSG_MS] = this.messageTimeThisFrame;
        this.stats[RENDERER_STATS.LIGHTS_MS] = this.lightsTimeThisFrame;
        this.stats[RENDERER_STATS.SHADOWS_MS] = this.shadowsTimeThisFrame;
        this.stats[RENDERER_STATS.SPRITES_MS] = this.spritesTimeThisFrame;
        this.stats[RENDERER_STATS.LAST_UPLOAD_MS] = this._lastUploadMs;
        this.stats[RENDERER_STATS.NEW_QUEUE] = this._newQueueThisFrame;
        this.stats[RENDERER_STATS.SORT_MS] = this.sortTimeThisFrame;
        this.stats[RENDERER_STATS.QUEUE_MS] = this.queueTimeThisFrame;
        this.stats[RENDERER_STATS.PRESENT_MS] = this.presentTimeThisFrame;
        this.stats[RENDERER_STATS.CUSTOM_LAYERS_MS] = this.customLayersTimeThisFrame;
        this.stats[RENDERER_STATS.MISC_MS] = this.miscTimeThisFrame;
      }
      this.stats[RENDERER_STATS.GPU_PASSES] = this._gpuPassesThisFrame;
      this.stats[RENDERER_STATS.GPU_CASTERS] = this._gpuCastersThisFrame;
      this.stats[RENDERER_STATS.GPU_SHADOW_LIGHTS] = this._gpuShadowLightsThisFrame;
      if (this.stats.length > RENDERER_STATS.LIGHT_FRAMES) {
        this._lightFrameShare += (this._lightComputedThisFrame - this._lightFrameShare) * 0.0625;
        this.stats[RENDERER_STATS.LIGHT_FRAMES] = this._lightFrameShare;
      }
      if (this.stats.length > RENDERER_STATS.QUALITY_LEVEL) {
        this.stats[RENDERER_STATS.QUALITY_LEVEL] = this.renderQuality.governor.level;
      }
      if (this.stats.length > RENDERER_STATS.MAPS_LATE) {
        this.stats[RENDERER_STATS.LIGHT_ROWS_AGE] = this._lightRowsAge;
        this.stats[RENDERER_STATS.MAPS_LATE] = this.lightTick.mapsLate;
      }
      if (this.stats.length > RENDERER_STATS.LIGHT_ROWS_OLD) {
        this.stats[RENDERER_STATS.LIGHT_MAP_FRAMES] = this._lightMapFrames;
        this.stats[RENDERER_STATS.LIGHT_ROWS_OLD] = this._lightRowsOld;
      }
      this.stats[RENDERER_STATS.GPU_FPS] = this.currentFPS;
    }

    // Reset draw call counter for next frame
    this.drawCallCount = 0;
  }

  _colliderFillMeshBits() {
    let bits = 0;
    const n = Layer.count | 0;
    for (let id = 0; id < n; id++) {
      if (Layer.feederKind(id) === LAYER_FEEDER_KIND.MESH) bits |= 1 << id;
    }
    return bits;
  }

  _ensureColliderFillViews() {
    let v = this._colliderFillViews;
    if (!v || !v.meshActive) {
      v = this._colliderFillViews = {};
      v.meshActive = MeshRenderer.active;
      v.meshVisible = MeshRenderer.renderVisible;
      v.meshLayerMask = MeshRenderer.layerMask;
      v.meshTint = MeshRenderer.tint;
      v.meshAlpha = MeshRenderer.alpha;
      v.meshDirty = MeshRenderer.renderDirty;
      v.meshTextureId = MeshRenderer.textureId;
      v.meshTileMode = MeshRenderer.tileMode;
      v.meshRepeatX = MeshRenderer.repeatX;
      v.meshRepeatY = MeshRenderer.repeatY;
      v.meshTileOffU = MeshRenderer.tileOffsetU;
      v.meshTileOffV = MeshRenderer.tileOffsetV;
      v.meshFloorScale = VolumeShadowCaster.floorScaleY || null;
      v.meshVisualOutset = MeshRenderer.visualOutset;
      v.fixtureCount = Collider.fixtureCount;
      v.fixtureHead = ColliderFixture.head;
      v.fixtureNext = ColliderFixture.next;
      v.fixtureActive = ColliderFixture.active;
      v.vertCount = ColliderFixture.vertCount;
      v.vertexX = ColliderFixture.vertexX;
      v.vertexY = ColliderFixture.vertexY;
      v.rbStatic = RigidBody.static;
      v.offsetX = Collider.offsetX;
      v.offsetY = Collider.offsetY;
      v.primaryShapeType = Collider.shapeType;
      v.primaryPolyCount = Collider.polyCount;
      v.primaryPolyVertexX = Collider.polyVertexX;
      v.primaryPolyVertexY = Collider.polyVertexY;
      v.primaryWidth = Collider.width;
      v.primaryHeight = Collider.height;
      v.primaryRadius = Collider.radius;
      v.maxFixtures = ColliderFixture.maxCount | 0;
      v.fixtureRevision = ColliderFixture.revision;
      v.paintEpoch = MeshRenderer.paintEpoch;
      v.outsetEpoch = MeshRenderer.outsetEpoch;
      v.meshVertOffset = MeshGeometry.vertOffset;
      v.meshVertCount = MeshGeometry.vertCount;
      v.meshIndexOffset = MeshGeometry.indexOffset;
      v.meshIndexCount = MeshGeometry.indexCount;
      v.meshHasUv = MeshGeometry.hasUv;
      v.meshVertexX = MeshGeometry.vertexX;
      v.meshVertexY = MeshGeometry.vertexY;
      v.meshUvU = MeshGeometry.uvU;
      v.meshUvV = MeshGeometry.uvV;
      v.meshIndices = MeshGeometry.indices;
      v.meshGeomRevision = MeshGeometry.revision;
      v.meshVertGen = MeshGeometry.vertGen;
      v.meshVertEpoch = MeshGeometry.vertEpoch;
      v.meshUvGen = MeshGeometry.uvGen;
      v.queueStamp = this._meshQueueStamp;
      v.queuePose = this._meshQueuePose;
      v.queueFrame = -1;
    }
    // N-138: a mesh whose sprite was drawn this frame takes its sprite's pose.
    v.queueFrame = this._meshPoseLists.length !== 0 && this.lastReadFrame > 0 ? this.lastReadFrame : -1;
    v.entityCount = MeshRenderer.active ? MeshRenderer.active.length : 0;
    v.animationFrameStart = this.assets.textureIdStart;
    if (this._poseX) {
      v.x = this._poseX;
      v.y = this._poseY;
      v.rotC = this._poseRotC;
      v.rotS = this._poseRotS;
    } else {
      v.x = Transform.x;
      v.y = Transform.y;
      v.rotC = Transform.rotC;
      v.rotS = Transform.rotS;
    }
    v.liveX = Transform.x;
    v.liveY = Transform.y;
    v.liveRotC = Transform.rotC;
    v.liveRotS = Transform.rotS;
    // DX-WORLD3D 1g: each mesh is drawn and casts from its Transform.z (colliderFillBatch.js writeMeshPoseTable).
    v.z = Transform.z;
    v.heightScaleY = cameraHeightScaleY(this.config);
    const layerN = Layer.count | 0;
    if (this._colliderFillLayerCount !== layerN) {
      this._colliderFillLayerCount = layerN;
      this._colliderFillMeshBitsCached = this._colliderFillMeshBits();
    }
    v.meshBits = this._colliderFillMeshBitsCached;
    return v;
  }

  /**
   * World-space display object. Rotation 0 keeps the old top-left pan.
   * A non-zero angle pivots on the follow point so radial up stays screen-up.
   */
  _placeWorldCamera(obj, zoom, cameraX, cameraY, rot) {
    if (!obj) return;
    const z = zoom || 1;
    if (rot) {
      const cw = this.canvasWidth || 0;
      const ch = this.canvasHeight || 0;
      const focusX = cameraX + cw / (2 * z);
      const focusY = cameraY + ch / (2 * z);
      obj.pivot.set(focusX, focusY);
      obj.position.set(cw * 0.5, ch * 0.5);
      obj.scale.set(z);
      obj.rotation = rot;
      return;
    }
    if (obj.rotation) obj.rotation = 0;
    if (obj.pivot && (obj.pivot.x || obj.pivot.y)) obj.pivot.set(0, 0);
    obj.scale.set(z);
    obj.x = -cameraX * z;
    obj.y = -cameraY * z;
  }

  /**
   * Update camera on instanced meshes, background, tilemap root, decals
   */
  updateCameraTransform() {
    const zoom = this._renderZoom;
    const cameraX = this._renderCameraX;
    const cameraY = this._renderCameraY;
    const rot = this._renderCameraRot || 0;

    // Apply camera to ENTITIES root (cutout + blend stay in that order under it)
    if (this._entitiesRoot) {
      this._placeWorldCamera(this._entitiesRoot, zoom, cameraX, cameraY, rot);
    } else if (this.spriteMesh) {
      this._placeWorldCamera(this.spriteMesh, zoom, cameraX, cameraY, rot);
    }
    if (this.spriteGlowMesh) {
      this._placeWorldCamera(this.spriteGlowMesh, zoom, cameraX, cameraY, rot);
    }

    this.scenery.applyCamera(zoom, cameraX, cameraY, rot);
    this.scenery.stepTilemapCaches(zoom, cameraX, cameraY, rot);

    if (this.decalTileContainer) {
      this._placeWorldCamera(this.decalTileContainer, zoom, cameraX, cameraY, rot);
      this.decalPages.cull(zoom, cameraX, cameraY, rot);
    }

    // Apply camera to custom layer meshes (non-shader layers only).
    // Look-shader MESH keeps world verts; camera is the reused RT Container.
    for (let i = 0; i < this.customLayers.list.length; i++) {
      const cl = this.customLayers.list[i];
      if (!cl.rt) {
        // A GPU layer that stands among the entities draws in their root, which has the camera (sortedParticles.js).
        const mesh = cl.worldMesh || cl.batch?.mesh || cl.fillBatch?.mesh || (cl.gpu?.sorted ? null : cl.gpu?.container);
        if (mesh) this._placeWorldCamera(mesh, zoom, cameraX, cameraY, rot);
        const uvMesh = cl.uvFillBatch?.mesh;
        if (uvMesh) this._placeWorldCamera(uvMesh, zoom, cameraX, cameraY, rot);
      }
    }
  }

  _bindSpriteQueue(q, src, count) {
    q.count = count;
    q.x = src.x;
    q.y = src.y;
    q.scaleX = src.scaleX;
    q.scaleY = src.scaleY;
    q.rotC = src.rotC;
    q.rotS = src.rotS;
    q.z = src.z;
    q.alpha = src.alpha;
    q.type = src.type || this.renderQueueType;
    q.tint = src.tint;
    q.textureId = src.textureId;
    q.anchorX = src.anchorX;
    q.anchorY = src.anchorY;
    q.repeatX = src.repeatX;
    q.repeatY = src.repeatY;
    q.tileMode = src.tileMode;
    q.tileOffsetU = src.tileOffsetU;
    q.tileOffsetV = src.tileOffsetV;
    q.tileMulX = src.tileMulX;
    q.tileMulY = src.tileMulY;
    q.sortKey = src.sortKey || null;
    q.shadowH = src.shadowH || null;
    q.shadowOffX = src.shadowOffX || null;
    q.shadowOffY = src.shadowOffY || null;
    q.staticGen = src.staticGen || null;
    q.repeats = src.repeats;
    q.key = src.key || null;
    q.animStart = src.animStart || null;
    q.animWord = src.animWord || null;
    q.pieces = src.pieces || null;
  }

  _bindRenderQueueTo(q, count) {
    let src = this._renderQueueBindSrc;
    if (!src) src = this._renderQueueBindSrc = makeBatchViews();
    src.x = this.renderQueueX;
    src.y = this.renderQueueY;
    src.scaleX = this.renderQueueScaleX;
    src.scaleY = this.renderQueueScaleY;
    src.rotC = this.renderQueueRotC;
    src.rotS = this.renderQueueRotS;
    src.z = this.renderQueueZ;
    src.alpha = this.renderQueueAlpha;
    src.type = this.renderQueueType;
    src.tint = this.renderQueueTint;
    src.textureId = this.renderQueueTextureId;
    src.anchorX = this.renderQueueAnchorX;
    src.anchorY = this.renderQueueAnchorY;
    src.repeatX = this.renderQueueRepeatX;
    src.repeatY = this.renderQueueRepeatY;
    src.tileMode = this.renderQueueTileMode;
    src.tileOffsetU = this.renderQueueTileOffsetU;
    src.tileOffsetV = this.renderQueueTileOffsetV;
    src.tileMulX = this.renderQueueTileMulX;
    src.tileMulY = this.renderQueueTileMulY;
    src.sortKey = this.renderQueueSortKey;
    src.shadowH = this.renderQueueShadowH;
    src.shadowOffX = this.renderQueueShadowOffX;
    src.shadowOffY = this.renderQueueShadowOffY;
    src.staticGen = this.renderQueueStaticGen;
    src.repeats = this.renderQueueRepeats;
    src.key = this.renderQueueKey;
    src.animStart = this.renderQueueAnimStart;
    src.animWord = this.renderQueueAnimWord;
    src.pieces = this.renderQueuePieces;
    this._bindSpriteQueue(q, src, count);
  }

  _resetSpriteUploadOpts(opts) {
    opts.includeType = -1;
    opts.excludeType0 = -1;
    opts.excludeType1 = -1;
    opts.indices = null;
    opts.indexCount = 0;
    opts.depthMode = BATCH_DEPTH.INDEX;
    opts.sortKey = null;
    opts.texLut = this.assets.texLut;
    opts.texLutCount = this.assets.texLutCount;
    opts.cameraRot = 0;
  }

  _bindPixiPackWriters() {
    if (this._pixiLayerPack) return;
    this._addSortMs = (ms) => { this.sortTimeThisFrame += ms; };
    this._writeLayerSprites = (packOpts) => this._packBatch.upload(this._packQ, packOpts);
    this._writeEntitySprites = (packOpts) => {
      // E-177: a keyed batch takes the queue frame it draws (its changed marks are that frame's) and its buffer.
      this.entitiesBatch.keyedFrame = this.lastReadFrame;
      this.entitiesBatch.keyedBuffer = (this.lastReadFrame - 1) & 1;
      // E-387: and the columns its keyed pack writes the instances' G-buffer words from (_commitPixiGbuf takes them).
      if (this.entitiesBatch.gbuf && this.entitiesBatch.keyed) {
        this.entitiesBatch.setGbufColumns(SpriteRenderer.gbufFlags, ShadowCaster.selfShadow,
          this._painter !== null && SpriteRenderer.zIndexUsers() > 0 ? SpriteRenderer.zIndex : null);
      }
      this._prepareDecorations(this.entitiesBatch, Layer.entitiesId, this._painter !== null);
      return this.entitiesBatch.upload(this._packQ, packOpts);
    };
    this._writeEntityGlow = (packOpts) => {
      // DX-ONEPATH step 2: a keyed glow batch reads the entities' marks of this queue frame (their keyed header's SINCE).
      this._packGlowBatch.keyedFrame = this.lastReadFrame;
      this._packGlowBatch.keyedBuffer = (this.lastReadFrame - 1) & 1;
      return this._packGlowBatch.upload(this._packQ, packOpts);
    };
    this._pixiLayerPack = {
      splitGlow: false,
      depthMode: BATCH_DEPTH.INDEX,
      writeSprites: this._writeLayerSprites,
    };
    this._pixiEntityPack = {
      timeGlowSort: true,
      writeSprites: this._writeEntitySprites,
    };
  }

  /**
   * One sprite batch: painter order when `painter` is set, then the mesh upload.
   * Custom layers use this. The entities queue calls packSpriteLayer directly
   * when it also splits the glow batch.
   */
  _uploadSortedSprites(batch, q, opts, painter, keysU32, idxE, ne) {
    this._bindPixiPackWriters();
    // DX-GPUDECO (design 9): the layer's decorations, merged into its keyed frame.
    if (this._decoDraw !== null) this._prepareLayerDecorations(batch, !!painter);
    this._packBatch = batch;
    this._packQ = q;
    const spec = this._pixiLayerPack;
    spec.count = ne | 0;
    spec.type = opts.type;
    spec.opts = opts;
    spec.dense = !idxE;
    spec.presetIndices = idxE || null;
    spec.painter = painter || null;
    spec.keysU32 = keysU32 || null;
    spec.addSortMs = this.collectDetailedStats ? this._addSortMs : null;
    return packSpriteLayer(spec).sprite;
  }

  /**
   * DX-ONEPATH step 2: pre-render pack mode's glows, keyed: the glow batch (a follower of the entity batch) packs the
   * `count` queue rows pre-render listed in `rows` (its glow split, in draw order), as Pixi's own pack hands it its list.
   */
  _uploadListedGlow(rows, count) {
    const q = this._entityUploadQ;
    this._bindRenderQueueTo(q, this.renderQueueCount[0]);
    const opts = this._entityUploadOpts;
    this._resetSpriteUploadOpts(opts);
    opts.space = BATCH_SPACE.WORLD;
    opts.depthDenom = this.renderQueueMaxItems;
    opts.worldHeight = this.config?.worldHeight || 10000;
    opts.type = this.renderQueueType;
    opts.zoom = 1;
    opts.cameraX = 0;
    opts.cameraY = 0;
    opts.resolution = 1;
    opts.indices = rows;
    opts.indexCount = count | 0;
    const batch = this.entitiesGlowBatch;
    batch.keyedFrame = this.lastReadFrame;
    batch.keyedBuffer = (this.lastReadFrame - 1) & 1;
    return batch.upload(q, opts);
  }

  /**
   * DX-ONEPATH step 1(c): a keyed frame pre-render packed into the GPU queue buffer `gpu` (preRender.packGpuSprites
   * 'preRender'), its `count` instances uploaded as they are (InstancedSpriteBatch.commitKeyed): the batch takes the queue
   * frame and buffer its marks count from and the queue's poses for its rows.
   */
  _commitPreRenderKeyed(batch, gpu, count) {
    const q = this._entityUploadQ;
    this._bindRenderQueueTo(q, this.renderQueueCount[0]);
    batch.keyedFrame = this.lastReadFrame;
    batch.keyedBuffer = (this.lastReadFrame - 1) & 1;
    this._prepareDecorations(batch, Layer.entitiesId, this._painter !== null);
    return batch.commitKeyed(q, gpu, count, gpu.header[GPU_HDR_IXUP] | 0, gpu.header[GPU_HDR_IXUP_TEX] | 0,
      this.renderQueueMaxItems);
  }

  // ========================================
  // RENDER QUEUE UPDATE (Optimized Path)
  // ========================================
  /**
   * Upload main render queue SoA into ENTITIES (one blend, CPU Y-order when
   * ySort) + glow (add). Decorations, bullets, adobe pieces, and
   * liquid share the entity list — same painter as a custom sprite layer.
   * Type 3 = light glow (_lightGlow) — separate ADD batch avoids gray halos.
   */
  updateSpritesFromRenderQueue() {
    if (!this.renderQueueEnabled || !this.entitiesBatch) return;
    // DX-DEPTH: the floor span this frame's view covers, for the entities' floor depth.
    this.entitiesBatch.setPixelDepthTerms(
      this._groundScaleY || 1,
      cameraHeightScaleY(this.config),
      this._renderCameraY || 0,
      this.canvasHeight / (this._renderZoom || 1),
    );
    const entitiesShown = layerIsVisible(Layer.entitiesId);
    if (!entitiesShown) {
      this.entitiesBatch.hide();
      this.visibleEntityCount = 0;
      const glowId = Layer.get('lightGlows')?.id;
      const glowOn = this._lightGlowAdd && layerIsVisible(glowId);
      if (!glowOn) {
        if (this.entitiesGlowBatch) this.entitiesGlowBatch.mesh.visible = false;
        return;
      }
    }

    // N-76. A frame with no new queue (before the first one, or a resume redrawing the last) reads its buffer outside
    // the consume/release handshake, while pre-render may be writing it: a frame whose header already reads complete
    // would be committed with two frames' rows. The batches keep what they last committed (nothing before the first
    // frame). Without a sync there is no handshake, and every frame reads the queue.
    if (this._newQueueThisFrame === 0 && this.renderQueueSync) {
      if (this.lastReadFrame <= 0) {
        this.entitiesBatch.hide();
        if (this.entitiesGlowBatch) this.entitiesGlowBatch.mesh.visible = false;
        this.visibleEntityCount = 0;
      }
      return;
    }

    // E-448: the opaque pass needs the canvas's depth: not through a SCREEN layer (the stage's target there has no depth
    // on WebGL).
    // E-502: nor on Intel's integrated or tile-based GPUs, unless debug.opaquePass forces it (_opaqueOn, set at GL init).
    // DBG-3: nor while the layer fades: the pass draws solid pixels with blending off, so a layer alpha under 1 left them
    // opaque (only the soft edges faded) until 0, where Pixi skips the container. The batch then blends every pixel.
    const root = this._entitiesRoot;
    this.entitiesBatch.setOpaqueAllowed(
      this._opaqueOn && !this.screenLayers.shown() && (root === null || root.alpha >= 1),
    );
    // And it draws when its rows cover enough of the canvas at the camera's zoom to pay for their second vertex pass.
    this.entitiesBatch.setOpaqueView(this._renderZoom || 1, this.canvasWidth * this.canvasHeight);

    const gpu = this._gpuQueueRead;
    const packedN = gpu && gpu.header ? (gpu.header[GPU_HDR_SPRITE] | 0) : 0;
    const soaN = this.renderQueueCount ? (this.renderQueueCount[0] | 0) : 0;
    const packedFlags = gpu && gpu.header ? (gpu.header[GPU_HDR_FLAGS] | 0) : 0;
    // An order only where the pipeline keeps one (with Y-sort off nobody sorts: this frame's own pack would not
    // either), so pre-render's unsorted rows are the frame's rows.
    const needOrder = this._sortSpritesOn !== SORT_SPRITES_NONE && (this._entityYSort() || SpriteRenderer.zIndexUsers() > 0);
    const packedOk = !!(
      gpu &&
      gpu.header &&
      (gpu.header[GPU_HDR_VERSION] | 0) === GPU_QUEUE_VERSION &&
      // Pre-render packed nothing of a queue with rows (a frame of glow rows only packs them all as glows), unless its
      // keyed pack declined the frame (DX-ONEPATH step 3: the keyed batch keeps the frame before).
      !(packedN === 0 && (gpu.header[GPU_HDR_GLOW] | 0) === 0 && soaN > 0 && (packedFlags & GPU_FLAG_KEYED_DECLINED) === 0) &&
      (!needOrder || (packedFlags & GPU_FLAG_SORTED)) &&
      ((packedFlags & (GPU_FLAG_KEYED | GPU_FLAG_KEYED_DECLINED)) === 0 || this.entitiesBatch.keyed) &&
      this._packGpuSpritesOn !== PACK_GPU_SPRITES_PIXI
    );
    if (packedOk) {
      this._syncEntityOrder();
      if (layerIsVisible(Layer.entitiesId)) {
        const batch = this.entitiesBatch;
        if (packedFlags & GPU_FLAG_KEYED) {
          // DX-ONEPATH step 1(c): a keyed frame pre-render packed: uploaded as it is (no pack here).
          this.visibleEntityCount = this._commitPreRenderKeyed(batch, gpu, packedN);
        } else if (packedFlags & GPU_FLAG_KEYED_DECLINED) {
          // DX-ONEPATH step 3: pre-render's keyed pack declined the frame: the frame before stays, an all-marked one asked.
          this.visibleEntityCount = batch.keyedFrameDeclined();
        } else if (packedN === 0 && this._decoDraw !== null) {
          // E-203: no sprite rows, maybe decorations in view: a keyed frame of them alone.
          this.visibleEntityCount = this._commitPreRenderKeyed(batch, gpu, 0);
        } else if (packedN === 0) {
          // No sprite rows: pre-render's pack wrote none. Nothing to draw; N-500: the keyed header's DRAWN still moves on
          // to this queue frame (the custom layers' marks count from it).
          batch.keyedFrame = this.lastReadFrame;
          batch.keyedBuffer = (this.lastReadFrame - 1) & 1;
          batch.keyedEmptyFrame();
          batch.hide();
          this.visibleEntityCount = 0;
        } else {
          // DX-ONEPATH step 3: pre-render packs keyed frames only.
          this.visibleEntityCount = this._refusePackedFrame('sprite rows that are not a keyed frame');
        }
      } else {
        this.entitiesBatch.hide();
        this.visibleEntityCount = 0;
      }
      // DX-GBUF: the instances' words pre-render wrote with the frame (none: lit as they always were). DX-ONEPATH step
      // 1(c): a keyed frame's in the slots' statics (GPU_FLAG_GBUF_STATICS), as Pixi's own keyed pack puts them; a keyed
      // frame kept from before keeps its words.
      if (this.entitiesBatch.gbuf && this.visibleEntityCount > 0
        && (packedFlags & GPU_FLAG_KEYED) !== 0 && this.entitiesBatch.pieceFrameRows >= 0) {
        if ((packedFlags & (GPU_FLAG_KEYED | GPU_FLAG_GBUF_STATICS)) === (GPU_FLAG_KEYED | GPU_FLAG_GBUF_STATICS)) {
          this.entitiesBatch.commitGbufFromStatics(this.visibleEntityCount);
        } else {
          this.entitiesBatch.commitGbuf((packedFlags & GPU_FLAG_GBUF) !== 0 ? gpu.spriteGbuf : null, this.visibleEntityCount);
        }
      }
      const glowId = Layer.get('lightGlows')?.id;
      const glowOn = this._lightGlowAdd && layerIsVisible(glowId);
      if (this.entitiesGlowBatch) {
        if (glowOn) {
          // DX-ONEPATH step 3: the glow batch is a keyed follower: it packs the glow rows pre-render listed.
          this._uploadListedGlow(gpu.glowU32, gpu.header[GPU_HDR_GLOW] | 0);
        } else {
          this.entitiesGlowBatch.mesh.visible = false;
        }
      }
      return;
    }

    // In pre-render pack mode pre-render packs every frame (close-out group B: Pixi has no rows of its own there), so
    // a frame its GPU queue does not describe is one _refusePackedFrame handles; with no rows nothing is lost.
    if (this._packGpuSpritesOn !== PACK_GPU_SPRITES_PIXI) {
      const warn = soaN > 0 && this._newQueueThisFrame !== 0 && !this._refusedFrameWarned;
      this.visibleEntityCount = this._refusePackedFrame(warn
        ? `${soaN} rows that its GPU queue frame does not describe (${this._uncommittedFrameReason(gpu, packedN, packedFlags, needOrder)})`
        : null);
      if (this.entitiesGlowBatch) this.entitiesGlowBatch.mesh.visible = false;
      return;
    }

    const count = this.renderQueueCount[0];
    const q = this._entityUploadQ;
    this._bindRenderQueueTo(q, count);

    this._syncEntityOrder();
    const opts = this._entityUploadOpts;
    this._resetSpriteUploadOpts(opts);
    opts.space = BATCH_SPACE.WORLD;
    opts.depthDenom = this.renderQueueMaxItems;
    opts.worldHeight = this.config?.worldHeight || 10000;
    opts.type = this.renderQueueType;
    opts.zoom = 1;
    opts.cameraX = 0;
    opts.cameraY = 0;
    opts.resolution = 1;

    const typeArr = this.renderQueueType;
    const idxE = this._rqIdxEntity;
    const idxG = this._rqIdxGlow;
    const splitGlow = !!(this._lightGlowAdd && typeArr && idxE && (this._painter || this.lightingEnabled));
    const glowBatch = splitGlow
      ? this.entitiesGlowBatch
      : (this._lightGlowAdd && this.lightingEnabled ? this.entitiesGlowBatch : null);
    this._bindPixiPackWriters();
    this._packQ = q;
    this._packGlowBatch = glowBatch;
    const spec = this._pixiEntityPack;
    spec.count = count;
    spec.type = typeArr;
    spec.opts = opts;
    spec.splitGlow = splitGlow;
    spec.idxEntity = idxE;
    spec.idxGlow = idxG;
    spec.painter = this._painter;
    spec.keysU32 = this._sortKeyU32;
    spec.dense = !splitGlow;
    spec.writeEmptyGlow = !!(splitGlow && this.entitiesGlowBatch);
    spec.glowIncludeType = !splitGlow && glowBatch ? 3 : -1;
    spec.addSortMs = this.collectDetailedStats ? this._addSortMs : null;
    spec.writeGlow = glowBatch ? this._writeEntityGlow : null;
    const packed = packSpriteLayer(spec);
    this.visibleEntityCount = packed.sprite;
    if (this.entitiesBatch.gbuf && packed.sprite > 0) this._commitPixiGbuf(packed.spriteIndices, packed.sprite);
    if (!splitGlow && !glowBatch && this.spriteGlowMesh) this.spriteGlowMesh.visible = false;
    // DBG-1: entities hidden with their glows shown come here for the glows: the pack wrote (and showed) the entities too.
    if (!entitiesShown) {
      this.entitiesBatch.hide();
      this.visibleEntityCount = 0;
    }
  }

  /**
   * DX-GBUF: the G-buffer words of the `count` instances Pixi just packed (`order`: their queue rows, null: row k), from
   * the queue's key column (a sprite row's entity, which the keyed emit writes; every scene with sprites keys its frames),
   * SpriteRenderer.gbufFlags and ShadowCaster.selfShadow, with zIndex bands when the painter ordered them. E-387: a
   * frame drawn keyed has them from its pack (the columns _writeEntitySprites hands the batch); the others, here.
   */
  _commitPixiGbuf(order, count) {
    const batch = this.entitiesBatch;
    // E-455 step 3: a keyed frame whose pack put the words in the slots' statics: the instances carry the mark alone.
    if (batch.gbufInStatics) {
      batch.commitGbufFromStatics(count);
      return;
    }
    if (batch.gbufPacked) {
      batch.commitGbuf(batch.packedGbuf, count);
      return;
    }
    const flags = SpriteRenderer.gbufFlags;
    const keys = this.renderQueueKey;
    if (!flags || !keys || keys.length === 0) {
      batch.commitGbuf(null, count);
      return;
    }
    const n = count < batch.capacity ? count : batch.capacity;
    const sorted = this._painter !== null && SpriteRenderer.zIndexUsers() > 0;
    writeGbufWords(
      batch.gbufData, n, order || null, keys, flags.length, flags, ShadowCaster.selfShadow || null,
      sorted ? SpriteRenderer.zIndex : null,
    );
    batch.commitGbuf(batch.gbufData, n);
  }

  /** Which of updateSpritesFromRenderQueue's packedOk terms a GPU queue frame failed, in words. */
  _uncommittedFrameReason(gpu, packedN, packedFlags, needOrder) {
    if (!gpu || !gpu.header) return 'no GPU queue';
    const version = gpu.header[GPU_HDR_VERSION] | 0;
    if (version !== GPU_QUEUE_VERSION) return `GPU queue version ${version}, not ${GPU_QUEUE_VERSION}`;
    if (packedN === 0 && (gpu.header[GPU_HDR_GLOW] | 0) === 0) return 'pre-render packed none of them';
    if (needOrder && !(packedFlags & GPU_FLAG_SORTED)) return 'they need an order and pre-render did not sort them';
    return 'a keyed frame for an entity batch that is not keyed';
  }

  /**
   * A frame of pre-render's GPU queue Pixi cannot commit: drawn empty, `reason` said once (null: no rows were lost).
   * Frames read outside the consume/release handshake never get here (N-76, updateSpritesFromRenderQueue).
   * @returns {number} the entities drawn
   */
  _refusePackedFrame(reason) {
    if (reason !== null && this._newQueueThisFrame !== 0 && !this._refusedFrameWarned) {
      this._refusedFrameWarned = true;
      console.error(`[PIXI WORKER] ${reason}: the entities are not drawn this frame`);
    }
    if (this.entitiesBatch) this.entitiesBatch.hide();
    return 0;
  }

  /**
   * An rgba32float data texture's texels up (dataTexture.js's rgba32FloatSource), on either backend.
   * @param {string} label the GPUTexture's label on WebGPU
   * @param {number} [columns] see _uploadRgba32FloatGl
   * @param {number} [rows] see _uploadRgba32FloatGl
   * @returns {boolean} false on WebGPU before it has a device (nothing went up)
   */
  uploadRgba32Float(source, data, width, height, label, columns = width, rows = height) {
    if (this._useWebGpu) {
      const renderer = this.pixiApp?.renderer;
      if (!renderer?.gpu?.device) return false;
      writeRgba32Float(renderer, source, data, width, height, label, columns, rows);
      return true;
    }
    this._uploadRgba32FloatGl(source, data, width, height, columns, rows);
    return true;
  }

  /**
   * @param {number} [columns] E-511: only each row's first `columns` texels changed (the rows of `data` stay `width`
   *   long); a texture this source already holds gets just those
   * @param {number} [rows] OL-4: only the first `rows` rows changed
   */
  _uploadRgba32FloatGl(source, data, width, height, columns = width, rows = height) {
    const renderer = this.pixiApp?.renderer;
    const gl = renderer?.gl;
    if (!gl || !source || !data || !renderer?.texture) return;

    // E-259: the texture this source already has, at this size: write its texels in place. source.update() would have
    // Pixi re-specify it (a texImage2D with no data) before ours, and ours re-specified it again: two reallocations a
    // frame, with the sampling parameters set again each time.
    const texSys0 = renderer.texture;
    const held = this._floatTexHeld.get(source);
    if (held !== undefined && held.width === width && held.height === height) {
      const current = typeof texSys0.getGlSource === 'function' ? texSys0.getGlSource(source) : null;
      if (current && current.texture === held.texture) {
        const cols = columns < width ? (columns > 0 ? columns | 0 : 0) : width;
        const high = rows < height ? (rows > 0 ? rows | 0 : 0) : height;
        if (cols === 0 || high === 0) return;
        const prevHeld = gl.getParameter(gl.TEXTURE_BINDING_2D);
        gl.bindTexture(held.target, held.texture);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
        if (gl.UNPACK_FLIP_Y_WEBGL != null) gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
        if (gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL != null) gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
        if (cols < width) {
          // E-511: the rows' first texels, read from rows `width` long.
          gl.pixelStorei(gl.UNPACK_ROW_LENGTH, width);
          gl.texSubImage2D(held.target, 0, 0, 0, cols, high, gl.RGBA, gl.FLOAT, data);
          gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
        } else {
          gl.texSubImage2D(held.target, 0, 0, 0, width, high, gl.RGBA, gl.FLOAT, data);
        }
        gl.bindTexture(held.target, prevHeld);
        return;
      }
    }

    source.update();

    const texSys = renderer.texture;
    if (typeof texSys.bind === 'function') {
      texSys.bind(source, 0);
    } else if (typeof texSys.bindSource === 'function') {
      texSys.bindSource(source, 0);
    }

    const glSource = typeof texSys.getGlSource === 'function' ? texSys.getGlSource(source) : null;
    const target = glSource?.target || gl.TEXTURE_2D;
    // N-94: the active unit's binding goes back after the upload (texSys.bind leaves the active unit where it was when
    // the source is bound on unit 0 already, and Pixi would draw that unit's texture as the one it last bound there).
    const prev = gl.getParameter(gl.TEXTURE_BINDING_2D);
    if (glSource?.texture) {
      gl.bindTexture(target, glSource.texture);
    }

    const internalFormat = gl.RGBA32F != null ? gl.RGBA32F : gl.RGBA;
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    if (gl.UNPACK_FLIP_Y_WEBGL != null) gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    if (gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL != null) {
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
    }

    gl.texImage2D(
      target,
      0,
      internalFormat,
      width,
      height,
      0,
      gl.RGBA,
      gl.FLOAT,
      data
    );
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(target, prev);
    if (glSource?.texture) this._floatTexHeld.set(source, { texture: glSource.texture, target, width, height });
  }

  _bindLutToBatches() {
    const lut = this.assets.texLutSource;
    if (!lut) return;
    if (this.entitiesBatch) this.entitiesBatch.setLutSource(lut);
    if (this.entitiesGlowBatch) this.entitiesGlowBatch.setLutSource(lut);
    if (this.gpuCasterBatch) this.gpuCasterBatch.setLutSource(lut);
    for (let i = 0; i < this.customLayers.list.length; i++) {
      const cl = this.customLayers.list[i];
      if (cl.batch) cl.batch.setLutSource(lut);
      if (cl.fillBatch) cl.fillBatch.setLutSource(lut);
      if (cl.uvFillBatch) cl.uvFillBatch.setLutSource(lut);
    }
  }

  /** After the atlas loads: the texture tables rebuilt (assets.rebuildTextureLut), and every batch pointed at them. */
  rebuildInstancedTextureLut() {
    this.assets.rebuildTextureLut();
    // DX-GPUANIM phase 4: the atlas's clips in the clip table.
    if (this._animClips !== null) this._setAnimClips();
    const src = this.assets.resolveAtlasSource();
    if (this.entitiesBatch) {
      this.entitiesBatch.setAtlasSource(src);
      // E-448: which frames the opaque pass may draw; E-576: their solid rectangles (WebGPU's inner draw).
      const lut = this.assets.texLut;
      this.entitiesBatch.setFrameTexels(textureLutTexels(lut), textureLutSolid(lut), textureLutSolidRects(lut));
      // E-549: which frames a keyed row's columns can come from (the keyed statics' copy keeps only those slots).
      const columns = keyedColumnTextures(this.assets.texLut, TEX_LUT_FLOATS);
      this.entitiesBatch.setColumnTextures(columns.flags, columns.count);
      // E-500: whether some frame has heights (the opaque pass with faces in one program or two; a twin made now placed).
      if (this.entitiesBatch.setHeightFrames(this.assets.mapsTableHeights)) this._placeDepthMeshes();
    }
    if (this.entitiesGlowBatch) this.entitiesGlowBatch.setAtlasSource(src);
    if (this.gpuCasterBatch) this.gpuCasterBatch.setAtlasSource(src);
    for (let i = 0; i < this.customLayers.list.length; i++) {
      const cl = this.customLayers.list[i];
      if (cl.batch) cl.batch.setAtlasSource(src);
      if (cl.fillBatch) cl.fillBatch.setAtlasSource(src);
      if (cl.uvFillBatch) cl.uvFillBatch.setAtlasSource(src);
    }
    this.particleLayers.setTextures(src);
    if (this.decalsEnabled) this.decalStamps.setTextures(src);
    this._bindLutToBatches();
  }

  /**
   * WebGL's GPU particle record textures (E-157): RGBA32UI, seven texels a record, filled with raw GL as the lookups
   * are. Pixi only binds them: their upload method is 'unknown', so it never sends or reallocates them itself.
   */
  /** The clip table's contents: the atlas's clips and, phase 6, the registry's piece assets (told to pre-render). */
  _setAnimClips() {
    this._animClips.setClips(this.assets.animationFrameStart, this.assets.animationFrameCount, AdobeAnimRegistry.assetById);
    this._tellPieceClips();
  }

  /**
   * DX-GPUANIM phase 6, DX-ONEPATH step 2: the entity batch tells pre-render (the keyed header's PIECES) the piece clips
   * its clip table holds, as the table is filled (the batch made, the atlas's clips set or rebuilt): at load, before the
   * first frame, so pre-render sends a root as one row from its first frame on (step 6: GPU particle groups among the
   * entities find their instance through the rows' first instances, _applyLocalProxies).
   */
  _tellPieceClips() {
    if (this.entitiesBatch) this.entitiesBatch.setPieceClips(this._animClips === null ? 0 : this._animClips.pieceClips);
  }

  /**
   * DX-GPUANIM phase 4: the clip table (animClipTable.js), made on first use with the atlas's clips: on WebGL an RGBA32UI
   * texture through the record textures' helper and the clock as a uniform group; on WebGPU a storage buffer. A grown table re-points the entities batch's programs.
   * @returns {AnimClipTable}
   */
  /**
   * E-203: the decorations' copy on the GPU (decorationCopy.js), made once with its GPU source (its header at least, a
   * scene without decorations too), which every by-row batch binds: its slot and attach rows by whole texture rows, its
   * parents' rows (DX-GPUDECO) by the span of texels written in a texture row (WebGL: texSubImage2D; WebGPU: a buffer
   * range). Its rows must fit what the GPU binds (a load error otherwise): MAX_TEXTURE_SIZE on WebGL, the storage
   * binding's rows (maxStorageBufferBindingSize / DECO_COPY_ROW_BYTES) on WebGPU; a renderer that reports neither (a
   * test's) is not checked.
   * DX-GPUDECO: with it, every decoration it draws (decorationGpuDraw.js), filed whole (the copy's rows were all written)
   * where the keyed statics have a key for every pool slot (pre-render's emit lays them out past the entities in every
   * scene with decorations).
   * @returns {DecorationCopy}
   */
  _decorationCopy() {
    if (this._decoCopy !== null) return this._decoCopy;
    const ops = this._useWebGpu
      ? {
          makeBuffer: (bits, label) => {
            const buffer = new Buffer({ data: bits, usage: BufferUsage.STORAGE | BufferUsage.COPY_DST, label });
            buffer.autoGarbageCollect = false;
            return buffer;
          },
          writeRange: (source, data, byteOffset, bytes) => this._writeRangeGpu(source, data, byteOffset, bytes),
        }
      : {
          make: (bits, width, rows, label) => this._gpuRecordTexture().make(bits, width, rows, label),
          upload: (source, bits, width, rows, y0, count) => this._gpuRecordRowsGl(source, bits, width, rows, y0, count),
          uploadSpan: (source, bits, width, rows, y, x0, texels) =>
            this._gpuRecordSpanGl(source, bits, width, rows, y, x0, texels),
        };
    const entities = this.globalEntityCount | 0;
    const limits = limitsOfRenderer(this.pixiApp?.renderer, this._useWebGpu);
    const limit = limits === null ? 0
      : this._useWebGpu ? Math.floor(limits.maxStorageBytes / DECO_COPY_ROW_BYTES) : limits.maxTextureSize;
    if (limit > 0) assertDecorationCopyFits(decorationCopyTexRows(this.maxDecorations | 0, entities), limit);
    const copy = new DecorationCopy(this.maxDecorations | 0, entities, ops);
    this._decoCopy = copy;
    copy.writeAll();
    copy.upload();
    const slots = this.maxDecorations | 0;
    if (slots > 0) {
      if (this._decoKeyedSlots < slots) {
        throw new Error(`[PIXI WORKER] the keyed statics hold ${this._decoKeyedSlots} decoration keys for a pool of ${slots}: `
          + 'every decoration is drawn from its copy against the entities\' keyed statics. An engine bug: report it.');
      }
      this._decoDraw = new DecorationGpuDraw(copy, this.config?.worldWidth || 0, this.config?.worldHeight || 0,
        this.globalEntityCount | 0, Layer._spriteQueueBits, Layer.entitiesId);
      this._decoDraw.takeAll();
    }
    return copy;
  }

  /**
   * DX-GPUDECO: texels [x0, x0 + texels) of row y of a record texture (`width` texels wide, `rows` high) from `bits`:
   * the decorations' copy sends its parents' rows so (DecorationCopy ops.uploadSpan).
   */
  _gpuRecordSpanGl(source, bits, width, rows, y, x0, texels) {
    const renderer = this.pixiApp?.renderer;
    const gl = renderer?.gl;
    const texSys = renderer?.texture;
    if (!gl || !texSys || texels <= 0 || y < 0 || y >= rows) return;
    texSys.bind(source, this._gpuRecordTextureOps.unit);
    const glSource = texSys.getGlSource(source);
    // N-94: the active unit's binding goes back after the upload (see _uploadRgba32FloatGl).
    const prev = gl.getParameter(gl.TEXTURE_BINDING_2D);
    gl.bindTexture(gl.TEXTURE_2D, glSource.texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x0, y, texels, 1, gl.RGBA_INTEGER, gl.UNSIGNED_INT, bits, (y * width + x0) * 4);
    gl.bindTexture(gl.TEXTURE_2D, prev);
  }

  /**
   * E-203: the frame's marked decorations into the copy, its clocks (the queue frame's sim clock) and the zoom's fade
   * (pre-render's decorationZoomAlpha at this frame's zoom) into its header, and what changed up to the GPU; the draw
   * files them again (their chunks, their runs) and owes their statics.
   */
  _stepDecorationCopy() {
    const pre = this.config?.preRender;
    const fade = decorationZoomAlpha(this._renderZoom,
      pre?.startFadingDecorationsAtZoom ?? PRE_RENDER_DEFAULTS.startFadingDecorationsAtZoom,
      pre?.hideDecorationsAtZoom ?? PRE_RENDER_DEFAULTS.hideDecorationsAtZoom);
    this._decoCopy.takeMarks(this._queueAnimClock, fade);
    this._decoCopy.upload();
    if (this._decoDraw !== null) {
      this._decoDraw.takeChanged();
      this._decoDraw.takeTints();
    }
  }

  /**
   * E-203, DX-GPUDECO: the statics the decorations' marks owe (every live slot's, attached ones too), written into the
   * entities' keyed statics, which every layer's batch shares; before any batch merges a decoration this frame.
   */
  _flushDecorationStatics() {
    const draw = this._decoDraw;
    const batch = this.entitiesBatch;
    if (draw === null || batch === null || !batch.keyed) return;
    const t = this._decoTerms;
    t.keyBase = this._decoKeyBase;
    t.entities = this._decoKeyBase;
    t.frameStart = this.assets.animationFrameStart || t.frameStart;
    t.faces = resolveFaces(this.config?.lighting).enabled && DecorationPool.facesInUse();
    t.feet = decorationFeetWanted(GpuParticles.sortsWithEntities(this.config), this.config?.renderer?.pixelDepth,
      cameraFloorScaleY(this.config), cameraHeightScaleY(this.config) > 0, gbufWanted(this.config, this.assets.atlas));
    t.ySort = Layer.anyYSorting();
    t.gbuf = batch.gbuf === true;
    const sig = (t.faces ? 1 : 0) | (t.feet ? 2 : 0) | (t.ySort ? 4 : 0) | (t.gbuf ? 8 : 0);
    if (sig !== this._decoTermsSig) {
      this._decoTermsSig = sig;
      draw.takeAll();
    }
    draw.flushStatics(batch, t);
  }

  /**
   * DX-GPUDECO: the parents' rows of the frame taken last into the copy (design 4: only a parent whose words changed is
   * sent), lifted as the entities' batch lifts a row (its _poseLift), once that batch has drawn the frame: a frame it
   * held (`held`: the frame before stays on screen) sends nothing, and the next frame it draws sends its own, so a
   * parent's sprite and its decorations never come from different frames. A kept frame (SAME) is drawn: its rows go.
   * @param {boolean} held
   */
  _writeDecorationParents(held) {
    if (!this._parentsOwed) return;
    this._parentsOwed = false;
    const draw = this._decoDraw;
    if (held || draw === null || this._decoCopy === null) return;
    const batch = this.entitiesBatch;
    if (draw.writeParents(this._decoCopy, batch !== null ? batch._poseLift : 0) > 0) this._decoCopy.upload();
  }

  /**
   * E-203, DX-GPUDECO: the decorations of layer `layerId` (-1: none) for its keyed batch this frame: the world ones in
   * view gathered from their chunks (the misc worker's screen test's bounds before: the view grown by the cull margin
   * and the pool's reach, none while the zoom hides them) and its parents' runs, which its keyed frame merges into its
   * stream; `sorted`: the layer's stream is in the painter's order.
   * @param {object} batch
   * @param {number} layerId
   * @param {boolean} sorted
   */
  _prepareDecorations(batch, layerId, sorted) {
    const draw = this._decoDraw;
    if (draw === null || !batch.keyed) return;
    const layer = draw.layer(layerId);
    if (layer === null) {
      batch.setDecorations(null, this._decoKeyBase, sorted, DecorationComponent.owner);
      return;
    }
    const fade = this._decoCopy.fade;
    const zoom = this._renderZoom || 1;
    if (!(fade > 0)) {
      layer.clearGather();
    } else {
      const b = calculateCameraScreenBounds(zoom, this._renderCameraX, this._renderCameraY, this.canvasWidth,
        this.canvasHeight, this.config?.preRender?.cullingRatio ?? PRE_RENDER_DEFAULTS.cullingRatio, this._decoBounds,
        this._renderCameraRot || 0);
      const m = DecorationPool.maxReach() * zoom;
      layer.gather((b.minX - m + b.cameraOffsetX) / zoom, (b.minY - m + b.cameraOffsetY) / zoom,
        (b.maxX + m + b.cameraOffsetX) / zoom, (b.maxY + m + b.cameraOffsetY) / zoom, batch.capacity | 0);
    }
    batch.setDecorations(layer, this._decoKeyBase, sorted, DecorationComponent.owner);
  }

  /**
   * DX-GPUDECO (design 9): a custom sprite layer's decorations for its batch (_uploadSortedSprites): the layer found by
   * its batch, none while it is hidden.
   * @param {object} batch
   * @param {boolean} sorted
   */
  _prepareLayerDecorations(batch, sorted) {
    const list = this.customLayers.list;
    let layerId = -1;
    for (let i = 0; i < list.length; i++) {
      if (list[i].batch === batch) {
        layerId = list[i].layerId;
        break;
      }
    }
    this._prepareDecorations(batch, layerId >= 0 && layerIsVisible(layerId) ? layerId : -1, sorted);
  }

  /** DX-GPUDECO: the decorations the entities' batch and the custom layers' drew this frame (VISIBLE_DECORATIONS). */
  _countVisibleDecorations() {
    let n = 0;
    const batch = this.entitiesBatch;
    if (batch !== null && batch.mesh.visible) n += batch.decorationsDrawn;
    const list = this.customLayers.list;
    for (let i = 0; i < list.length; i++) {
      const b = list[i].batch;
      if (b && b.mesh.visible && layerIsVisible(list[i].layerId)) n += b.decorationsDrawn;
    }
    return n;
  }

  _animClipTable() {
    if (this._animClips !== null) return this._animClips;
    const ops = this._useWebGpu
      ? {
          webgpu: true,
          makeBuffer: (bits, label) => {
            const buffer = new Buffer({ data: bits, usage: BufferUsage.STORAGE | BufferUsage.COPY_DST, label });
            buffer.autoGarbageCollect = false;
            return buffer;
          },
        }
      : {
          webgpu: false,
          make: (bits, width, rows, label) => this._gpuRecordTexture().make(bits, width, rows, label),
          upload: (source, bits, width, rows) => this._gpuRecordRowsGl(source, bits, width, rows, 0, -1),
          clock: new UniformGroup({ uAnimNowMs: { value: 0, type: 'i32' } }),
        };
    this._animClips = new AnimClipTable(ops, (source) => {
      if (this.entitiesBatch) this.entitiesBatch.setAnimClips(source);
      // DX-ONEPATH step 2: and the batches that read its statics.
      for (let i = 0; i < this._keyedFollowers.length; i++) this._keyedFollowers[i].setAnimClips(source);
    });
    if (this.assets.animationFrameStart) this._setAnimClips();
    return this._animClips;
  }

  _gpuRecordTexture() {
    if (this._gpuRecordTextureOps !== null) return this._gpuRecordTextureOps;
    const gl = this.pixiApp?.renderer?.gl;
    this._gpuRecordTextureOps = {
      maxSize: gl ? gl.getParameter(gl.MAX_TEXTURE_SIZE) : 0,
      // N-109: the unit an upload binds them in, the last one, where the shader sync puts integer textures
      // (scripts/pixi-stubs/shaderSyncPolyfill.mjs): Pixi's batcher checks units 0 to 15 and drops a draw that finds
      // one there.
      unit: gl ? gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS) - 1 : 0,
      make: (bits, width, height, label) => {
        const source = PIXI.TextureSource.from({
          resource: bits,
          width,
          height,
          format: 'rgba32uint',
          scaleMode: 'nearest',
          addressMode: 'clamp-to-edge',
          autoGenerateMipmaps: false,
          label,
        });
        source.uploadMethodId = 'unknown';
        this._gpuRecordRowsGl(source, bits, width, height, 0, -1);
        return source;
      },
      upload: (source, bits, width, height, y0, rows) => this._gpuRecordRowsGl(source, bits, width, height, y0, rows),
      // E-177: a keyed batch's changed statics into its texture.
      // E-189: and its texture updates.
      // N-521: and its tint updates.
      scatter: (source, updates, count, width, height, texUpdates, texCount, tintUpdates, tintCount) =>
        this._scatterStaticsGl(source, updates, count, width, height, texUpdates, texCount, tintUpdates, tintCount),
      // DX-ONEPATH: a by-row keyed batch's changed pose quads into its pose texture (four blocks of `block` floats).
      scatterPoses: (source, records, count, block) => this._scatterPosesGl(source, records, count, block),
    };
    return this._gpuRecordTextureOps;
  }

  /** Rows [y0, y0 + rows) of a record texture from `bits`; rows < 0 allocates it with all of `bits`. */
  _gpuRecordRowsGl(source, bits, width, height, y0, rows) {
    const renderer = this.pixiApp?.renderer;
    const gl = renderer?.gl;
    const texSys = renderer?.texture;
    if (!gl || !texSys) return;
    texSys.bind(source, this._gpuRecordTextureOps.unit);
    const glSource = texSys.getGlSource(source);
    // N-94: the active unit's binding goes back after the upload (see _uploadRgba32FloatGl).
    const prev = gl.getParameter(gl.TEXTURE_BINDING_2D);
    gl.bindTexture(gl.TEXTURE_2D, glSource.texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    if (rows < 0) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, width, height, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, bits);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    } else {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y0, width, rows, gl.RGBA_INTEGER, gl.UNSIGNED_INT, bits, y0 * width * 4);
    }
    gl.bindTexture(gl.TEXTURE_2D, prev);
  }

  /**
   * E-177: `count` updates of a keyed batch's statics (GPU_KEYED_ROW_WORDS u32 each) into its texture, `width` x
   * `height` (staticsScatterGl.js), the scatter's GL objects made on the first call.
   */
  _scatterStaticsGl(source, updates, count, width, height, texUpdates = null, texCount = 0, tintUpdates = null, tintCount = 0) {
    const renderer = this.pixiApp?.renderer;
    const gl = renderer?.gl;
    const texSys = renderer?.texture;
    if (!gl || !texSys || (count <= 0 && texCount <= 0 && tintCount <= 0)) return;
    if (this._staticsScatterGl === null || this._staticsScatterGl.gl !== gl) this._staticsScatterGl = createStaticsScatterGl(gl);
    const texture = texSys.getGlSource(source).texture;
    scatterStaticsGl(this._staticsScatterGl, renderer, texture, updates, count, width, height, texUpdates, texCount,
      tintUpdates, tintCount);
  }

  /**
   * DX-ONEPATH: `count` pose records (GPU_KEYED_POSE_RECORD_WORDS u32 each: a quad of queue rows and its four rows' words
   * of each pose block) of a by-row keyed batch into its pose texture, four blocks of `block` floats (spriteIndexed.js
   * POSE_TEX_TEXELS wide), by staticsScatterGl.js scatterPosesGl, its GL objects made with the statics scatter's.
   */
  _scatterPosesGl(source, records, count, block) {
    const renderer = this.pixiApp?.renderer;
    const gl = renderer?.gl;
    const texSys = renderer?.texture;
    if (!gl || !texSys || count <= 0) return;
    if (this._staticsScatterGl === null || this._staticsScatterGl.gl !== gl) this._staticsScatterGl = createStaticsScatterGl(gl);
    const texture = texSys.getGlSource(source).texture;
    scatterPosesGl(this._staticsScatterGl, renderer, texture, records, count, block);
  }

  /**
   * DX-ONEPATH: `count` pose records of a by-row keyed batch into its pose buffer on WebGPU (four blocks of `block` floats):
   * staticsScatterGpu.js scatterPosesGpu, a compute pass in the frame's encoder ahead of the passes that read the poses.
   */
  _scatterPosesGpu(source, records, count, block) {
    const renderer = this.pixiApp?.renderer;
    const device = renderer?.gpu?.device;
    if (!device || !renderer.buffer || count <= 0) return;
    if (this._staticsScatterGpu === null || this._staticsScatterGpu.device !== device) {
      this._staticsScatterGpu = createStaticsScatterGpu(device);
    }
    scatterPosesGpu(this._staticsScatterGpu, renderer.buffer.getGPUBuffer(source), records, count, block, this._frameEncoder);
  }

  /**
   * DX-ONEPATH: bytes [byteOffset, byteOffset + bytes) of a storage buffer `source` from the same bytes of `data` (its CPU
   * copy), on the device's queue now, ahead of the frame's passes: a keyed batch's dense rewrite of its statics or poses
   * (Pixi's Buffer.update sends one range from the start).
   */
  _writeRangeGpu(source, data, byteOffset, bytes) {
    const renderer = this.pixiApp?.renderer;
    const device = renderer?.gpu?.device;
    if (!device || !renderer.buffer || bytes <= 0) return;
    const gpuBuffer = renderer.buffer.getGPUBuffer(source);
    device.queue.writeBuffer(gpuBuffer, byteOffset, data.buffer, data.byteOffset + byteOffset, bytes);
  }

  /**
   * E-187: `count` updates and `texCount` texture updates of a keyed batch's statics into its storage buffer on WebGPU
   * (staticsScatterGpu.js: a compute pass in the frame's encoder, E-464b, ahead of the passes that read them), the
   * pipelines made on the first call.
   */
  _scatterStaticsGpu(source, updates, count, texUpdates = null, texCount = 0, tintUpdates = null, tintCount = 0) {
    const renderer = this.pixiApp?.renderer;
    const device = renderer?.gpu?.device;
    if (!device || !renderer.buffer || (count <= 0 && texCount <= 0 && tintCount <= 0)) return;
    if (this._staticsScatterGpu === null || this._staticsScatterGpu.device !== device) {
      this._staticsScatterGpu = createStaticsScatterGpu(device);
    }
    scatterStaticsGpu(
      this._staticsScatterGpu, renderer.buffer.getGPUBuffer(source), updates, count, texUpdates, texCount, this._frameEncoder,
      tintUpdates, tintCount,
    );
  }

  /**
   * E-567: a keyed batch's pose columns drawn by queue row on WebGPU: the first `rows` floats of each of the POSE_BLOCKS blocks of
   * `block` floats in `data` into the same places of its storage buffer `source`, written on the device's queue now, ahead
   * of the frame's passes (Pixi's Buffer.update sends one range).
   */
  _writeBlocksGpu(source, data, block, rows) {
    const renderer = this.pixiApp?.renderer;
    const device = renderer?.gpu?.device;
    if (!device || !renderer.buffer || rows <= 0) return;
    const gpuBuffer = renderer.buffer.getGPUBuffer(source);
    const bytes = rows * 4;
    for (let b = 0; b < POSE_BLOCKS; b++) {
      const at = b * block * 4;
      device.queue.writeBuffer(gpuBuffer, at, data.buffer, data.byteOffset + at, bytes);
    }
  }

  _entityYSort() {
    return !!(Layer._ySorting && Layer.entitiesId != null && Layer._ySorting[Layer.entitiesId]);
  }

  _syncEntityOrder() {
    const active = this._entityYSort() || SpriteRenderer.zIndexUsers() > 0;
    if (!active) this._painter = null;
    else if (!this._painter && this.renderQueueMaxItems) {
      this._painter = this._newEntityPainter();
    }
  }

  /** The ENTITIES queue's painter state: on the render-queue memory, sorted by its kernel (W10); null when Pixi does not sort. */
  _newEntityPainter() {
    return this._painterWasm ? createWasmPainterState(this._painterWasm) : null;
  }

  /**
   * W30: a private memory for a batch's arrays (`floats` of them), which copies from the render-queue memory fill by
   * memory.copy; null without that memory or without multi-memory (the batch keeps arrays of its own).
   */
  _batchArena(floats) {
    return createPrivateArena(this._renderQueueMemory, floats * 4 + 4096);
  }

  /** W10: painterRadix.wasm on Pixi's painter regions of the render-queue memory, laid out when Pixi sorts. */
  async _bindPainterRadix(data) {
    this._painterWasm = null;
    const memory = data.renderQueueMemory;
    const layout = data.renderQueueLayout?.pixiPainter || null;
    if (!memory || !layout) return;
    if (layout.rows < (this.renderQueueMaxItems | 0)) {
      throw new Error(`[PIXI WORKER] the painter state holds ${layout.rows} rows for a queue of ${this.renderQueueMaxItems | 0}`);
    }
    this._painterWasm = await bindPainterRadix(memory, layout);
  }

  /**
   * W9d: gpuPack.wasm on Pixi's regions of the render-queue memory, when the scene laid them out.
   */
  async _bindPixiGpuPack(data) {
    const memory = data.renderQueueMemory;
    const layout = data.renderQueueLayout;
    // Close-out group B: Pixi's pack scratch is there whenever the emit's regions are (its custom layers and glow
    // batch pack through it in either pack mode); the entities' rows only in pixi pack mode.
    if (!memory || !layout || !(layout.pixiTableByte >= 0)) return;
    // E-203: the decorations' statics keys, past the entities' (pre-render's emit lays them out for a keyed scene).
    this._decoKeyBase = layout.emit ? layout.emit.entities | 0 : 0;
    this._decoKeyedSlots = layout.emit ? layout.emit.keyedDecorations | 0 : 0;
    this._pixiGpuPack = await bindGpuPack(memory, {
      tableByte: layout.pixiTableByte,
      tableSlots: layout.pixiTableSlots | 0 || layout.tableSlots,
      indexByte: layout.pixiIndexByte,
      indexCap: layout.indexCap,
      resultsByte: layout.pixiResultsByte,
    });
    const rows = layout.pixiInstanceRows | 0;
    if (rows > 0 && rows >= (this.renderQueueMaxItems | 0)) {
      this._pixiInstanceRows = new Float32Array(memory.buffer, layout.pixiInstanceByte, rows * INSTANCED_SPRITE_FLOATS);
    }
    if ((layout.pixiGlowRows | 0) >= (this.renderQueueMaxItems | 0) && layout.pixiGlowByte >= 0) {
      this._pixiGlowRows = new Float32Array(memory.buffer, layout.pixiGlowByte, (this.renderQueueMaxItems | 0) * INSTANCED_SPRITE_FLOATS);
    }
    // E-177: the keyed frames' updates and resync header, for a scene whose sprites go keyed (keyedSpritesEnabled).
    this._pixiKeyed = (layout.pixiKeyRows | 0) > 0 && layout.pixiKeyHeaderByte >= 0
      ? {
          keyBase: layout.pixiKeyBase | 0,
          // DX-GPUANIM phase 4: the keys whose rows may carry an animation record: the entities'.
          recordKeys: layout.emit ? layout.emit.entities | 0 : 0,
          keyRows: layout.pixiKeyRows | 0,
          updatesByte: layout.pixiKeyUpdatesByte,
          headerByte: layout.pixiKeyHeaderByte,
          texUpdatesByte: layout.pixiKeyTexUpdatesByte ?? -1,
          // N-521: and its tint updates.
          tintUpdatesByte: layout.pixiKeyTintUpdatesByte ?? -1,
          // DX-ONEPATH step 2: the updates its regions hold (the custom layers pack keyed into them too).
          updateRows: layout.pixiKeyUpdateRows | 0,
          // E-492: the words the statics hold, which the keyed pack compares each row with (keyRows keys).
          heldByte: layout.pixiKeyHeldByte ?? -1,
          // E-361: the texture word the statics hold, a key's each, apart from the held words (keyRows keys).
          heldTexByte: layout.pixiKeyHeldTexByte ?? -1,
          // E-193: the keyed pack's marks, a bit a queue row (indexCap rows).
          marksByte: layout.pixiKeyMarksByte ?? -1,
          markRows: layout.pixiKeyMarksByte > 0 ? layout.indexCap | 0 : 0,
          // DX-ONEPATH: the poses its by-row frames' pose texture or buffer holds (four blocks of posesBlock floats), the
          // pose diff's records (poseRecordCap of them) and the keyed results' words (the stream's change, the keys sent).
          posesByte: layout.pixiKeyPosesByte ?? -1,
          posesBlock: layout.pixiKeyPoseBlock | 0,
          poseRecordsByte: layout.pixiKeyPoseRecordsByte ?? -1,
          poseRecordCap: layout.pixiKeyPoseRecordCap | 0,
          extraByte: layout.pixiKeyExtraByte ?? -1,
        }
      : null;
  }

  /**
   * DX-ONEPATH step 2: what makes a batch of `capacity` rows draw keyed against the entity batch's statics
   * (InstancedSpriteBatch's keyShare): `batch`, its options (the owner's statics helper, the clip table and its clock),
   * and `arena`, the batch's private memory for a keyed frame's streams. `keyBase`: the keyed table's slot
   * of its first keyless row (the layout's, a custom layer's own range); `tail`: its keyless rows at the end of the
   * entities' range and its poses the entity batch's (the glows: the same queue). Null where the entity batch draws no
   * keyed frames.
   * @returns {{ batch: object, arena: object|null }|null}
   */
  keyedFollowerOptions(capacity, keyBase, tail = false) {
    const owner = this.entitiesBatch;
    if (!owner || !owner.keyed) return null;
    const n = Math.max(1, capacity | 0);
    const poses = tail;
    const clips = this._animClipTable();
    return {
      batch: {
        split: true,
        statics: owner._statics,
        // DX-WORLD3D 1b: a follower with poses of its own (a custom layer's) lifts its rows as the owner does.
        heightScaleY: cameraHeightScaleY(this.config),
        animClips: clips.source,
        animClock: clips.clock,
        decorationCopy: this._decorationCopy().source,
        // N-563: a glow row never repeats its texture.
        repeatPrograms: tail ? null : this._repeatPrograms,
        keyShare: {
          owner,
          keyBase: keyBase | 0,
          tail,
          poses,
          // Pre-render packs the entities' keyed frames: no held words are kept, so a follower sends every marked row.
          sendAll: this._packGpuSpritesOn !== PACK_GPU_SPRITES_PIXI,
          gbufFlags: owner.gbuf && SpriteRenderer.gbufFlags ? SpriteRenderer.gbufFlags : null,
          gbufSelf: owner.gbuf && ShadowCaster.selfShadow ? ShadowCaster.selfShadow : null,
        },
      },
      arena: this._batchArena(n * (SPLIT_POSE_FLOATS + GPU_INDEXED_SLOT_FLOATS)
        + (poses ? 0 : poseBlockFloats(n) * POSE_BLOCKS)),
    };
  }

  createEntitiesInstancedBatch(maxItems) {
    // DX-ONEPATH step 2: the batches made to share this one's keyed statics (keyedFollowerOptions), made after it.
    this._keyedFollowers = [];
    const painterWasm = this._painterWasm;
    this._rqIdxEntity = painterWasm ? painterSlotList(painterWasm, 'entity', maxItems) : new Uint32Array(maxItems);
    this._rqIdxGlow = painterWasm ? painterSlotList(painterWasm, 'glow', maxItems) : new Uint32Array(maxItems);
    this._painter = this._ySort ? this._newEntityPainter() : null;
    const gpuCaps = this.gpuQueueBuffers && this.gpuQueueBuffers[0] ? this.gpuQueueBuffers[0].caps : null;
    // E-177: keyed frames where Pixi packs into the render-queue memory and the scene laid out their regions (on WebGPU
    // too since E-187: the scatter a compute pass).
    const keyed = this._pixiKeyed !== null && this._pixiInstanceRows !== null ? this._pixiKeyed : null;
    // The page sized the table from its read of the GPU; the device this renderer drew with must hold it too.
    const keyedFit = keyed !== null ? keyedRowsDeviceError(this._useWebGpu, keyed.keyRows, limitsOfRenderer(this.pixiApp?.renderer, this._useWebGpu)) : null;
    if (keyedFit !== null) throw new Error(keyedFit);
    const indexed = !!(gpuCaps && gpuCaps.indexedSprites) || keyed !== null;
    // DX-DEPTH (F5): an oblique camera with a maps page, faces or walls: each pixel's floor depth corrects the painter, on WebGL and
    // WebGPU (renderer.pixelDepth true or false forces it). WebGPU tests it in the canvas's depth, or the SCREEN passes'
    // frame's (_ensureTargetDepth).
    const wantDepth = this.config?.renderer?.pixelDepth;
    const oblique = cameraFloorScaleY(this.config) < 1 && cameraHeightScaleY(this.config) > 0;
    // DX-FACEDEPTH: faces turn it on too, without a map sheet (an empty twin page: no frame has a window in it), and the
    // depth programs then read them: a face's plane depth, its innerZ in the ties, the opaque pass in two programs.
    const facesDepth = this.lighting.faceDepthWanted();
    // OL-14: so do walls whose light is drawn under the canvas's size: the light's edges need the entities' depth.
    const wallsDepth = wallEdgesWanted(this.config?.lighting);
    const pixelDepth = (this.assets.atlasMapsSource !== null || facesDepth || wallsDepth)
      && (wantDepth === true || (wantDepth !== false && oblique))
      ? {
        maps: this.assets.atlasMapsSource ?? this.lighting.emptyMapsSource(),
        // E-378: a nearest atlas without mipmaps samples texels whole, so the edge pass can leave plain frames out.
        plainEdge: this.atlasScaleMode === 'nearest' && this.autoGenerateMipmaps !== true,
      }
      : null;
    // E-578: on WebGPU a canvas depth of 16 bits where the batch's rows fit and nothing needs its stencil or a floor place
    // in it (the GPU particles among the entities test one).
    const depth16 = opaqueCanvasDepth16({
      webgpu: this._useWebGpu, rows: maxItems, lighting: this.config?.lighting?.enabled === true,
      floorDepth: pixelDepth !== null || GpuParticles.sortsWithEntities(this.config),
    });
    this.entitiesBatch = new InstancedSpriteBatch({
      capacity: maxItems,
      label: 'entities-instanced',
      atlasSource: this.assets.resolveAtlasSource(),
      lutSource: this.assets.texLutSource,
      depthTest: false,
      depthMask: false,
      premultiplyAlpha: true,
      useWebGpu: this._useWebGpu,
      shaders: this._engineShaders,
      data: this._pixiInstanceRows,
      gpuPack: this._pixiGpuPack,
      // E-82b: the plain sprites in two streams, the statics uploaded when they change. E-513: a nearest atlas too (its
      // pixel snap is in the sprite vertex shaders: N-271, pixelSnap.js).
      split: true,
      // DX-WORLD3D 1b: a row raised by z px of height draws z times the camera's heightScaleY higher.
      heightScaleY: cameraHeightScaleY(this.config),
      // E-162: with the queue's indexed frames, where their statics go: a texture through the
      // record texture helper (WebGL), or a storage buffer within the device's binding size (WebGPU), which a keyed
      // batch's compute pass scatters into (E-187). E-567: on WebGPU it also writes a by-row batch's pose columns.
      statics: !indexed
        ? null
        : this._useWebGpu
          ? {
              maxStorageBytes: this.pixiApp?.renderer?.gpu?.device?.limits?.maxStorageBufferBindingSize ?? WEBGPU_DEFAULT_STORAGE_BINDING,
              scatter: (source, updates, count, width, height, texUpdates, texCount, tintUpdates, tintCount) =>
                this._scatterStaticsGpu(source, updates, count, texUpdates, texCount, tintUpdates, tintCount),
              writeBlocks: (source, data, block, rows) => this._writeBlocksGpu(source, data, block, rows),
              // DX-ONEPATH: a by-row batch's changed pose quads into its pose buffer, and a range of a buffer from its data
              // (a dense rewrite of the statics or the poses).
              scatterPoses: (source, records, count, block) => this._scatterPosesGpu(source, records, count, block),
              writeRange: (source, data, byteOffset, bytes) => this._writeRangeGpu(source, data, byteOffset, bytes),
            }
          : this._gpuRecordTexture(),
      keyed,
      pixelDepth,
      depthFaces: facesDepth,
      // E-496: each frame's window in the twin page, for every program of the batch that reads it.
      mapsTable: this.assets.mapsTableSourceOrEmpty(),
      // DX-GPUANIM phase 4: the clip table, for every program of the batch that reads the statics.
      animClips: indexed ? this._animClipTable().source : null,
      animClock: indexed ? this._animClipTable().clock : null,
      // E-203: the decorations' copy, which its by-row programs read a decoration row from.
      decorationCopy: keyed !== null ? this._decorationCopy().source : null,
      repeatPrograms: this._repeatPrograms,
      // E-500: whether some frame of that table has heights (after it, which builds the table).
      heightFrames: this.assets.mapsTableHeights,
      // N-299: walls whose light is drawn under the canvas's size, where the entities write no depth (a flat view): they
      // mark the stencil in a draw of their own instead, for the light's edges (lightEdges.js).
      stencilMark: wallsDepth && pixelDepth === null,
      // N-482: with pixel depth and the light's edges (lighting.js lightEdgesOn, as it will decide it), the rows lit as the
      // floor mark the stencil as the floor's (pixelDepth.js FLOOR_MARK_BIAS), so the edges light them as the floor.
      floorMark: pixelDepth !== null && this.config?.lighting?.enabled === true && this.config.lighting.lightEdges !== false
        && (Number(this.config.lighting.resolution) || 1) < 1,
      // DX-GBUF (plan §6.4): each instance's G-buffer words (gbufWord.js), where the G-buffer pass runs (faces, a sheet
      // with maps, a shadow map: gbufWanted, as pre-render decides it).
      gbuf: gbufWanted(this.config, this.assets.atlas),
      // E-448: the binary frames' solid pixels first, nearest first, with the canvas's depth (opaquePass.js), through the
      // record textures (the pass's pose texture) on WebGL; E-569: on WebGPU its programs read the batch's streams as
      // storage, within the device's binding size. The batch takes it where it can (no pixel depth, no G-buffer words).
      opaquePass: pixelDepth !== null
        ? null
        : this._useWebGpu
          ? {
            maxStorageBytes: this.pixiApp?.renderer?.gpu?.device?.limits?.maxStorageBufferBindingSize ?? WEBGPU_DEFAULT_STORAGE_BINDING,
            depthPast: depth16 ? OPAQUE_INNER_DEPTH16_PAST : OPAQUE_INNER_DEPTH_PAST,
          }
          : this._gpuRecordTexture(),
      // W30: room for its instance stream (SPLIT_POSE_FLOATS a row), and an indexed frame's slot stream and statics rows; a keyed
      // one's slot stream, updates (its statics are scattered on the GPU) and, E-191, the shadow stream of the sun's pass
      // over its instances (3 floats a row).
      arena: this._batchArena(maxItems * SPLIT_POSE_FLOATS
        + (keyed !== null
          ? maxItems * GPU_INDEXED_SLOT_FLOATS + Math.max(maxItems, keyed.updateRows | 0) * (GPU_KEYED_ROW_WORDS + 3)
          : indexed ? maxItems * GPU_INDEXED_SLOT_FLOATS + gpuIndexedStaticRows(maxItems) * GPU_INDEXED_STATIC_FLOATS : 0)
        // E-201: a keyed batch's pose texture data (POSE_BLOCKS blocks).
        + (keyed !== null ? poseBlockFloats(maxItems) * POSE_BLOCKS : 0)
        // DX-ONEPATH: a keyed batch's statics as the GPU holds them, staged for a dense rewrite (a row a key), and its pose
        // records' copy for the scatter.
        + (keyed !== null ? (keyed.keyRows | 0) * GPU_INDEXED_STATIC_FLOATS : 0)
        + (keyed !== null ? (keyed.poseRecordCap | 0) * GPU_KEYED_POSE_RECORD_WORDS : 0)
        // E-676: its opaque pass's rows (OPAQUE_KEYED_ROW_FLOATS a row on WebGL, fewer on WebGPU), copied and compared there.
        + (keyed !== null ? maxItems * OPAQUE_KEYED_ROW_FLOATS : 0)),
    });
    // N-472: the opaque pass pays by this GPU's costs.
    this.entitiesBatch.setOpaqueKept(opaqueFragmentsKept(this._gpuClass, this._gpuVendor));
    if (depth16 && this.entitiesBatch.opaqueOn) this._canvasDepth16();
    this.spriteMesh = this.entitiesBatch.mesh;
    // DX-ONEPATH step 2: the piece clips the table took as the batch's options made it, told now that the batch is here,
    // and with shadows (their casters' batch made before this one) the keyed caster rows the maps draw.
    this._tellPieceClips();
    if (this.shadowsEnabled) this.shadowMaps.registerKeyedCasters();

    if (!this._lightGlowAdd) {
      this.entitiesGlowBatch = null;
      this.spriteGlowMesh = null;
      if (this.assets.atlas !== null) this.rebuildInstancedTextureLut();
      debugWorkerLog(`PIXI WORKER: ENTITIES instanced batch ready (capacity ${maxItems}, one blend)`);
      return;
    }

    // DX-ONEPATH step 2: the glow rows draw keyed against the entities' statics, by the entities' queue rows and poses
    // (keyedFollowerOptions: their keyless slots at the end of the entities' range), in either pack mode (pre-render pack
    // mode: the glow rows pre-render listed, every row sent). Step 3: only so (the plain upload went), into the glow rows
    // the scene lays out wherever the halos are added (sceneSharedBuffers.js pixiGlowRows).
    const glowKeyed = this._pixiGlowRows !== null ? this.keyedFollowerOptions(maxItems, 0, true) : null;
    if (glowKeyed === null) {
      throw new Error('[PIXI WORKER] the added halos draw keyed against the entities batch\'s statics, and '
        + (this._pixiGlowRows === null ? 'the render-queue memory has no glow rows' : 'the entities batch draws no keyed frames')
        + ': an engine bug, report it.');
    }
    this.entitiesGlowBatch = new InstancedSpriteBatch({
      capacity: maxItems,
      label: 'entities-glow-instanced',
      atlasSource: this.assets.resolveAtlasSource(),
      lutSource: this.assets.texLutSource,
      depthTest: false,
      depthMask: false,
      premultiplyAlpha: false,
      blendMode: 'add',
      useWebGpu: this._useWebGpu,
      shaders: this._engineShaders,
      // Its keyed pack runs through gpuPack.wasm into its rows of the memory.
      data: this._pixiGlowRows,
      gpuPack: this._pixiGpuPack,
      arena: glowKeyed.arena,
      ...glowKeyed.batch,
    });
    this._keyedFollowers.push(this.entitiesGlowBatch);
    this.spriteGlowMesh = this.entitiesGlowBatch.mesh;

    if (this.assets.atlas !== null) this.rebuildInstancedTextureLut();
    debugWorkerLog(`PIXI WORKER: ENTITIES instanced batch ready (capacity ${maxItems}, one blend + glow ADD)`);
  }

  /**
   * Update method called each frame (implementation of AbstractWorker.update)
   */
  presentationIsActive() {
    const flag = this._presentingFlag;
    return !(flag && Atomics.load(flag, 0) === 0);
  }

  rememberDeltaTime(deltaTime) {
    this._lastDt = deltaTime > 0 ? deltaTime / 1000 : 1 / 60;
  }

  gpuIsAvailable() {
    return this._gpuLive();
  }

  /**
   * Swap to the oldest unread render queue. Pixi never waits for one (R-2869: each worker has the whole frame for its
   * own work; Pixi draws the queue pre-render published a vsync earlier). Jumping to the newest skips a queue when
   * pre-render wins the race of the same vsync, then repeats one the next frame. Backpressure keeps pre-render at most
   * one queue ahead, so the older slot is still intact.
   * Returns whether a new frame was consumed.
   */
  /**
   * The queue frame consumeNextRenderQueue takes next: the newest pre-render published (with backpressure, the one after
   * the last taken), or 0 when none is newer than the last taken.
   * @returns {number}
   */
  _nextQueueFrame() {
    let readyFrame = Atomics.load(this.renderQueueSync, 0);
    if (this._queueBackpressure && this.lastReadFrame > 0 && readyFrame > this.lastReadFrame + 1) {
      readyFrame = this.lastReadFrame + 1;
    }
    return readyFrame > this.lastReadFrame && readyFrame > 0 ? readyFrame : 0;
  }

  /**
   * N-687: queue frame `frame`'s light poses (its buffer's list, which pre-render does not write again until the frame is
   * taken and handed back) into the lights' columns, once a frame.
   * @param {number} frame
   */
  _takeLightPoses(frame) {
    if (this._lightPoseLists.length === 0 || frame === this._lightPoseFrame) return;
    takeMeshPoseList(this._lightPoseLists[(frame - 1) & 1], frame, this._lightQueueStamp, this._lightQueuePose);
    this._lightPoseFrame = frame;
  }

  consumeNextRenderQueue() {
    this._deferredRenderQueueRelease = 0;
    if (!this.renderQueueSync) return false;
    const started = this.collectDetailedStats ? performance.now() : 0;
    const readyFrame = this._nextQueueFrame();
    let consumedNewFrame = false;
    if (readyFrame > 0) {
      consumedNewFrame = true;
      const readBufferIndex = (readyFrame - 1) & 1;
      this._setReadBuffer(readBufferIndex);
      for (let i = 0; i < this.customLayers.list.length; i++) {
        const layer = this.customLayers.list[i];
        if (layer.buffers) layer.readRef = layer.buffers[readBufferIndex];
        if (layer.sortKeyU32ByBuf) layer.sortKeyU32 = layer.sortKeyU32ByBuf[readBufferIndex];
      }
      this._latchPose(false, this.renderQueuePoseReady ? this.renderQueuePoseReady[0] : 0);
      // E-661: the pose frame this queue frame draws from (and the one before it) stays Pixi's until the next queue
      // frame: physics skips a publish into its slots (posePublishBlocked, src/util/poseSlots.js).
      if (this._poseReadyFrame > 0 && this.poseSync !== null && this.poseSync.length > POSE_SYNC.RENDERER_HELD) {
        Atomics.store(this.poseSync, POSE_SYNC.RENDERER_HELD, this._poseReadyFrame);
      }
      // N-138: before the buffer goes back to pre-render.
      if (this._meshPoseLists.length !== 0) {
        takeMeshPoseList(this._meshPoseLists[readBufferIndex], readyFrame, this._meshQueueStamp, this._meshQueuePose);
      }
      // N-687: the lights' poses too, unless the early part of the frame took them already (_lightBeforeQueue).
      this._takeLightPoses(readyFrame);
      // DX-GPUDECO: and the parents of the attached decorations, whose rows go into the copy once the frame is drawn.
      if (this._parentPoseLists.length !== 0 && this._decoDraw !== null) {
        this._decoDraw.takeParents(this._parentPoseLists[readBufferIndex]);
        this._parentsOwed = true;
      }
      this.customLayers.snapshotComputePose();
      this.lastReadFrame = readyFrame;
      if (this._presenting) this._deferredRenderQueueRelease = readyFrame;
      else {
        Atomics.store(this.renderQueueSync, 1, readyFrame);
        Atomics.notify(this.renderQueueSync, 1, 1);
      }
      if (this.renderQueueCamera) {
        this._renderZoom = this.renderQueueCamera[0];
        this._renderCameraX = this.renderQueueCamera[1];
        this._renderCameraY = this.renderQueueCamera[2];
        this._renderCameraRot = this.renderQueueCamera.length > 3 ? (this.renderQueueCamera[3] || 0) : 0;
        this._cameraInitialized = true;
      }
      if (this._decoCopy && this.maxDecorations > 0) this._stepDecorationCopy();
    }
    if (started) this.queueTimeThisFrame = performance.now() - started;
    return consumedNewFrame;
  }

  /**
   * LW-6: the light frame this frame draws: the newest light slot the lighting worker published, held (lightSlotAcquire)
   * so the worker writes the other one, until _giveLightSlotBack (LW-7: as soon as the reads are done; never held across
   * frames). The rows' age is the queue frame drawn minus the one the slot was made from. The empty slot before the first
   * publish.
   */
  _takeLightSlot() {
    if (this._lightTaken !== 0) this._giveLightSlotBack();
    const taken = lightSlotAcquire(this._lightState, 0);
    this._lightTaken = taken;
    if (taken === 0) {
      this._lightRead = this._lightEmpty;
      this._lightRowsFrame = 0;
      this._lightRowsAge = 0;
      return;
    }
    const read = this._lightSlotViews[lightSlotOf(taken)];
    this._lightRead = read;
    this._lightRowsFrame = read.header[LIGHT_HDR_FRAME];
    this._lightRowsAge = this.lastReadFrame - this._lightRowsFrame;
  }

  /**
   * LW-6: the light slot this frame held goes back to the lighting worker. LW-7: what a redraw of the maps after the
   * sprites reads of it (the header, the stamp lights) is kept first, and read from then on (_lightKept); its rows stay in
   * the GPU buffers the maps' draw filled.
   */
  _giveLightSlotBack() {
    const taken = this._lightTaken;
    if (taken === 0) return;
    this._lightTaken = 0;
    keepLightSlot(this._lightKept, this._lightRead);
    this._lightRead = this._lightKept;
    lightSlotRelease(this._lightState, 0, lightSlotOf(taken));
  }

  /**
   * LW-7: the light's work before Pixi takes the queue (consumeNextRenderQueue), on the camera last drawn: this frame's
   * halves planned (lightTick.plan, for the queue frame after the last one drawn). On a maps' frame the light slot is
   * taken, and when it holds a pack the maps were not drawn from yet, made from a queue frame no newer than the one after
   * the last one drawn (the order rule, lightTick.takeMapsEarly: the frame to draw is not known yet, but it is that one or
   * newer), the lamps' tiles are planned and the maps drawn (fitted
   * around that camera with the follow margin), then the slot given back; otherwise it goes back at once and the maps
   * wait until after the sprites. On a light's frame whose maps stand, the lights in view and their data are packed
   * (prepareLightEarly). A lockstep step, a scene without a queue, and the frames before the first camera do all of it
   * after the queue, as before.
   */
  _lightBeforeQueue(resuming) {
    this._lightRowsFrame = 0;
    if (!this.lightingEnabled) return;
    const lighting = this.lighting;
    lighting.lightPrepared = false;
    const tick = this.lightTick;
    tick.plan(this.lastReadFrame + 1, resuming);
    if (this._injectedDeltaTime > 0 || !this.renderQueueSync || !this._cameraInitialized) return;
    // N-687: the light poses of the queue frame this frame will take, when it is out already, for the light data packed
    // here. One published after this is taken with the frame (a frame late here, never ahead).
    const next = this._nextQueueFrame();
    if (next > 0) this._takeLightPoses(next);
    if (tick.planMaps) {
      if (!this.shadowsEnabled) {
        // No maps to draw: done.
        tick.takeMapsEarly(0, this.lastReadFrame);
      } else {
        // The casted-shadows layer hidden: the late part clears the maps (shadowMaps.update), as before.
        if (!this.shadowMaps.drawsEarly()) return;
        this._takeLightSlot();
        const fresh = lightSlotSerial(this._lightTaken) !== this._lightMapsSerial;
        if (!fresh || !tick.takeMapsEarly(this._lightRowsFrame, this.lastReadFrame)) {
          this._giveLightSlotBack();
          return;
        }
        this._lightMapsSerial = lightSlotSerial(this._lightTaken);
        this.uploadTextureLookupIfNeeded();
        if (lighting.lightingShader !== null && this._lampMapOn) {
          const started = this.collectDetailedStats ? performance.now() : 0;
          this.lampMap.readTiles();
          if (started) this.lightsTimeThisFrame += performance.now() - started;
        }
        this.drawFrameShadows(true, true, false);
        this._giveLightSlotBack();
      }
    }
    if (tick.planLight) {
      const started = this.collectDetailedStats ? performance.now() : 0;
      lighting.prepareLightEarly();
      if (started) this.lightsTimeThisFrame += performance.now() - started;
    }
  }

  /**
   * LW-6: this frame's lights in view into the light's list (lighting.visibleLightsData), from the queue frame's camera
   * with preRender.cullingRatio's margin (VisibleLights: pre-render's list, made here); with walls, without the lamps the
   * lighting worker has not swept yet (PixiLighting.holdUnsweptLamps: held dark until their walls are known).
   * @param {number} [marginPx] world px past the view on each side (LW-7: the early part's, from the last camera drawn)
   */
  _collectVisibleLights(marginPx = 0) {
    const list = this.lighting.visibleLightsData;
    if (list === null) return;
    const camera = this._lightCamera;
    camera[0] = this._renderZoom;
    camera[1] = this._renderCameraX;
    camera[2] = this._renderCameraY;
    camera[3] = this._renderCameraRot || 0;
    this._visibleLights.collect(list, camera, this.canvasWidth, this.canvasHeight, this.cameraData !== null, null, marginPx);
    if (this.lighting.wallRowsOn) this.lighting.holdUnsweptLamps(list);
  }

  shouldDrawFrameLockedPasses(consumedNewFrame, resuming) {
    return consumedNewFrame || resuming || this.lastReadFrame <= 0 || !this.renderQueueSync;
  }

  ensureCameraBeforeFirstFrame() {
    if (this._cameraInitialized || !this.cameraData) return;
    this._renderZoom = this.cameraData[0];
    this._renderCameraX = this.cameraData[1];
    this._renderCameraY = this.cameraData[2];
    this._renderCameraRot = this.cameraData.length > 9 ? (this.cameraData[9] || 0) : 0;
    this._cameraInitialized = true;
  }

  syncLayerAlphaFromSharedState() {
    if (!Layer._alphaDirty) return;
    for (let i = 0; i < Layer.count; i++) {
      if (Atomics.load(Layer._alphaDirty, i) !== 1) continue;
      Atomics.store(Layer._alphaDirty, i, 0);
      const name = Layer.getName(i);
      if (Layer._alpha[i] !== 1) this.meshLayers.ensureLookComposite(this.customLayers.byId[i]);
      const displayObject = name ? this._layerRuntime[name] : null;
      if (displayObject) displayObject.alpha = Layer._alpha[i];
      // On the stage a MESH layer's textured rows are a mesh of their own. Through an RT, the Sprite holds the alpha.
      const cl = this.customLayers.byId[i];
      if (cl && cl.uvFillBatch && !cl.rt) cl.uvFillBatch.mesh.alpha = Layer._alpha[i];
      // DBG-3: the unshaded pixels are added where the light is short of them, so they fade with the light they make up for.
      if (name === 'lighting' && this.lighting.unshadedComposite !== null) this.lighting.unshadedComposite.alpha = Layer._alpha[i];
    }
    this.syncSunLayerAlpha();
  }

  /**
   * DBG-2: blendMode, containerBlendMode and zIndex set at run time (the Layer setters: config SAB plus a dirty flag),
   * applied to every object that draws the layer. _applyLayerPresentation reads the same SAB, so registering a layer's
   * object again (a shader swap, a look composite, the light pass rebuilt) keeps them.
   */
  syncLayerPresentationFromSharedState() {
    const dirty = Layer._presentationDirty;
    if (!dirty) return;
    let moved = false;
    for (let i = 0; i < Layer.count; i++) {
      if (Atomics.load(dirty, i) !== 1) continue;
      Atomics.store(dirty, i, 0);
      const name = Layer.getName(i);
      if (name) {
        this._applyLayerBlendAndZ(i, name);
        moved = true;
      }
    }
    if (moved) this.pixiApp.stage.sortChildren();
  }

  /** DBG-2: one layer's blend and z on its display object and on the objects beside it that draw its pixels. */
  _applyLayerBlendAndZ(id, name) {
    const layer = Layer.get(name);
    if (!layer) return;
    const display = this._layerRuntime[name] ?? null;
    const cl = this.customLayers.byId[id];
    const z = layer.zIndex;
    const blend = cl !== undefined && display !== null && this.customLayers.forcesContainerBlend(cl, display)
      ? layer.containerBlendMode
      : layer.blendMode;
    if (display !== null) {
      display.zIndex = z;
      // With edges the light is two meshes with blends of their own (lightEdges.js): the layer's goes on them, not on
      // their host, whose blend they do not inherit.
      if (name === 'lighting' && this.lighting.lightEdges !== null) this.lighting.setLightEdgesBlend(blend);
      else display.blendMode = blend;
    }
    // The entities' meshes set their own blend, so their root's was never inherited: the batch takes it (its opaque pass
    // drops itself off 'normal').
    if (name === 'entities' && this.entitiesBatch) this.entitiesBatch.setLayerBlend(layer.blendMode);
    if (name === 'lighting' && this.lighting.unshadedComposite !== null) this.lighting.unshadedComposite.zIndex = z;
    if (cl === undefined) return;
    // A layer's pieces drawn into its render texture take the container blend; the one on the stage is the display.
    const pieceBlend = layer.containerBlendMode;
    const pieces = [cl.batch?.mesh, cl.fillBatch?.mesh, cl.splatBatch?.mesh];
    for (let k = 0; k < pieces.length; k++) {
      const piece = pieces[k];
      if (piece && piece !== display) piece.blendMode = pieceBlend;
    }
    const uvMesh = cl.uvFillBatch?.mesh;
    if (uvMesh) {
      // On the stage a MESH layer's textured rows draw beside the fill mesh, as it does; through an RT they are a piece.
      const onStage = !cl.rt && !cl.meshLook;
      uvMesh.blendMode = onStage ? (display !== null ? display.blendMode : blend) : pieceBlend;
      if (onStage) uvMesh.zIndex = z;
    }
  }

  /** Layers with alphaBySun, from layer metadata (one short list, so the general layer loops carry no branch). */
  _collectSunLayers() {
    const metas = Layer._metadata?.layers || [];
    const list = [];
    for (let i = 0; i < metas.length; i++) {
      const spec = metas[i]?.alphaBySun;
      if (!spec) continue;
      list.push({ layerId: i, name: Layer.getName(i), spec });
      this.meshLayers.ensureLookComposite(this.customLayers.byId[i]);
    }
    this._sunLayers = list;
    this._layerSunFactor = new Float32Array(Layer.count).fill(1);
  }

  /** alphaBySun: the layer's alpha times the sun's factor, each frame. layer.alpha stays the game's own. */
  syncSunLayerAlpha() {
    const list = this._sunLayers;
    const factors = this._layerSunFactor;
    for (let i = 0; i < list.length; i++) {
      const sl = list[i];
      const factor = Sun.alphaFactor(sl.spec);
      factors[sl.layerId] = factor;
      const displayObject = this._layerRuntime[sl.name];
      if (displayObject) displayObject.alpha = Layer._alpha[sl.layerId] * factor;
    }
  }

  /**
   * Layer.resolution set at run time: the look layer's render textures at the new scale, as a canvas resize makes
   * them. Before the passes that draw them, so this frame fills them.
   */
  syncLayerResolutionFromSharedState() {
    const list = this.customLayers.list;
    const resolutions = Layer._resolution;
    for (let i = 0; i < list.length; i++) {
      const cl = list[i];
      const resolution = resolutions[cl.layerId];
      if (resolution === cl.resolution) continue;
      cl.resolution = resolution;
      this.customLayers.resizeRTs(cl, this.canvasWidth, this.canvasHeight);
    }
  }

  uploadTextureLookupIfNeeded() {
    if (!this.assets.texLutNeedsGpuUpload) return;
    const started = this.collectDetailedStats ? performance.now() : 0;
    this.assets.uploadTexLutTexture();
    if (started) this.miscTimeThisFrame += performance.now() - started;
  }

  /**
   * The frame's shadow maps (shadowMaps.update). LW-7: `early`, drawn before the queue is taken, around the camera last drawn;
   * `again`, drawn after the sprites a second time this frame (the camera left the early one), from the copy kept of the
   * light slot and the rows the first draw sent to the GPU.
   */
  drawFrameShadows(drawMaps = true, early = false, again = false) {
    const started = this.collectDetailedStats ? performance.now() : 0;
    this.shadowMaps.update(drawMaps, early, again);
    if (started) this.shadowsTimeThisFrame += performance.now() - started;
  }

  drawFrameSprites() {
    const started = this.collectDetailedStats ? performance.now() : 0;
    const sortBefore = this.sortTimeThisFrame;
    // DX-GPUDECO: the decorations' statics first (every layer's batch reads them), then the frame; the parents' rows of
    // the frame go into the copy once the entities' batch has drawn it (a frame it held keeps the rows it drew with).
    this._flushDecorationStatics();
    const batch = this.entitiesBatch;
    const heldBefore = batch !== null ? batch.keyedCounts.framesHeld : 0;
    this.updateSpritesFromRenderQueue();
    this._writeDecorationParents(batch !== null && batch.keyedCounts.framesHeld !== heldBefore);
    if (started) {
      this.spritesTimeThisFrame = performance.now() - started - (this.sortTimeThisFrame - sortBefore);
      this._lastUploadMs = this.spritesTimeThisFrame;
    }
  }

  drawFrameCustomLayers() {
    const started = this.collectDetailedStats ? performance.now() : 0;
    const sortBefore = this.sortTimeThisFrame;
    this.sortedParticles.update();
    this.customLayers.update();
    if (started) this.customLayersTimeThisFrame = performance.now() - started - (this.sortTimeThisFrame - sortBefore);
  }

  /**
   * DX-UNSHADED: the unshaded target (the canvas's size) and the unshaded layer, a quad over the canvas just above the
   * lighting layer that adds unshaded · (1 - light) (unshadedComposite.js), its blend additive.
   */
  /**
   * DX-LIGHTEDGES: the programs' environment for lightEdges.js. E-575's dualSource: the device has 'dual-source-blending'
   * (WebGPU, asked for in requestGpuDevice.js), or Pixi's WebGL blend map has the dual-source mode (made where the
   * context offers WEBGL_blend_func_extended, which the map's getExtension also turns on for the programs).
   */
  _lightEdgesEnv() {
    const renderer = this.pixiApp?.renderer;
    const dualSource = this._useWebGpu
      ? renderer?.gpu?.device?.features?.has('dual-source-blending') === true
      : renderer?.state?.blendModesMap?.[LIGHT_EDGES_DUAL_BLEND] !== undefined;
    // N-299: the entities marked the stencil themselves (a flat view: InstancedSpriteBatch.markHost): no mark quad.
    const entityMark = this.entitiesBatch?.stencilMarkOn === true;
    // N-510: the entities wrote neither depth nor stencil: both lights in one quad, mixed by the light's alpha.
    const mixed = !entityMark && this.entitiesBatch?.pixelDepthOn !== true;
    return { GpuProgram, GlProgram: PIXI.GlProgram, useWebGpu: this._useWebGpu, dualSource, entityMark, mixed };
  }

  /**
   * N-222: the glow layer off the targets a resize is about to replace (EMPTY in their place), as the face map's
   * resources are. _replaceRT destroys every bind group still listening on the old lighting target, the glow
   * composite's own among them, and _bindUnshadedLayer's next read of it threw: the renderer died on a resize.
   */
  /**
   * DBG-5: the render view to draw (renderViews.js RENDER_VIEW) and its opacity over the picture (1 the buffer alone).
   * A view whose buffer this scene has not falls back to the final picture; the final picture releases the quad.
   */
  _setRenderView(view, opacity) {
    const pair = renderViewTextures(this, view, this._renderViewPair);
    this._renderView = pair[0] !== null ? view : RENDER_VIEW.FINAL;
    this._renderViewOpacity = opacity > 0 && opacity <= 1 ? opacity : 1;
    if (this._renderView === RENDER_VIEW.FINAL) this._releaseRenderView();
  }

  /** DBG-5, each present while a view is on: the view's buffers bound (a resize replaces them), its uniforms, its size. */
  _syncRenderView() {
    const pair = renderViewTextures(this, this._renderView, this._renderViewPair);
    if (pair[0] === null) {
      this._renderView = RENDER_VIEW.FINAL;
      this._releaseRenderView();
      return;
    }
    if (this._renderView === RENDER_VIEW.LIGHT_TILES) {
      if (this._renderViewMesh !== null && this._renderViewMesh.visible) this._renderViewMesh.visible = false;
      this._syncTilesView(pair[0]);
      return;
    }
    if (this._renderTilesMesh !== null && this._renderTilesMesh.visible) this._renderTilesMesh.visible = false;
    if (this._renderViewMesh === null) this._createRenderView();
    const res = this._renderViewMesh.shader.resources;
    const main = pair[0].source;
    const second = pair[1] !== null ? pair[1].source : PIXI.Texture.EMPTY.source;
    if (res.uTex !== main) {
      res.uTex = main;
      if (this._useWebGpu) res.uTexSampler = main.style;
    }
    if (res.uTex2 !== second) {
      res.uTex2 = second;
      if (this._useWebGpu) res.uTex2Sampler = second.style;
    }
    const p = this._renderViewParams;
    const both = pair[1] !== null ? 1 : 0;
    if (p[0] !== this._renderView || p[1] !== Math.fround(this._renderViewOpacity) || p[3] !== both) {
      p[0] = this._renderView;
      p[1] = this._renderViewOpacity;
      p[2] = RENDER_VIEW_HEIGHT_PX;
      p[3] = both;
      this._renderViewUniforms.update();
    }
    const q = this._renderViewQuad;
    if (q[2] !== this.canvasWidth || q[5] !== this.canvasHeight) {
      unshadedQuadPositions(q, this.canvasWidth, this.canvasHeight);
      this._renderViewQuadBuffer.update();
    }
    if (!this._renderViewMesh.visible) this._renderViewMesh.visible = true;
  }

  /** DBG-5: the view's quad over the canvas, on top of the stage, drawn with normal blending (premultiplied). */
  _createRenderView() {
    const q = unshadedQuadPositions(this._renderViewQuad, this.canvasWidth, this.canvasHeight);
    this._renderViewQuadBuffer = new Buffer({ data: q, usage: BufferUsage.VERTEX | BufferUsage.COPY_DST });
    const geometry = new PIXI.Geometry({
      attributes: {
        aPosition: { buffer: this._renderViewQuadBuffer, format: 'float32x2', stride: 8, offset: 0 },
        aUV: [0, 0, 1, 0, 1, 1, 0, 1],
      },
      indexBuffer: [0, 1, 2, 0, 2, 3],
    });
    this._renderViewUniforms = new UniformGroup({ uView: { value: this._renderViewParams, type: 'vec4<f32>' } });
    const empty = PIXI.Texture.EMPTY.source;
    const shader = this._useWebGpu
      ? new PIXI.Shader({
          gpuProgram: renderViewGpuProgram(GpuProgram),
          resources: {
            uTex: empty, uTexSampler: empty.style, uTex2: empty, uTex2Sampler: empty.style, viewUniforms: this._renderViewUniforms,
          },
        })
      : new PIXI.Shader({
          glProgram: PIXI.GlProgram.from({ vertex: RENDER_VIEW_VERT, fragment: RENDER_VIEW_FRAG, name: 'weed-render-view' }),
          resources: { uTex: empty, uTex2: empty, viewUniforms: this._renderViewUniforms },
        });
    const state = new PIXI.State();
    state.blendMode = 'normal';
    state.depthTest = false;
    state.depthMask = false;
    state.culling = false;
    const mesh = new PIXI.Mesh({ geometry, shader, state, label: 'weed-render-view' });
    mesh.cullable = false;
    mesh.visible = false;
    mesh.zIndex = RENDER_VIEW_Z;
    this._renderViewParams.fill(-1);
    this._renderViewMesh = mesh;
    this.pixiApp.stage.addChild(mesh);
    this.pixiApp.stage.sortChildren();
  }

  /** DBG-7: the light tiles view each present: the tiles' texture, the grid as the light pass laid it out, the size. */
  _syncTilesView(source) {
    if (this._renderTilesMesh === null) this._createTilesView();
    const res = this._renderTilesMesh.shader.resources;
    if (res.uTiles !== source) res.uTiles = source;
    const t = this.lighting.lightTiles;
    const g = this._renderTilesGrid;
    const w = this._renderTilesWords;
    const c = this._renderTilesCanvas;
    const opacity = Math.fround(this._renderViewOpacity);
    const white = Math.min(this.maxLights, 32);
    if (g[0] !== t.tilePx || g[1] !== t.border || g[2] !== t.cols || g[3] !== t.rows
      || w[0] !== t.wordsUsed || w[1] !== t.rowsPerWord || w[2] !== Math.fround(this.lightingResolution) || w[3] !== opacity
      || c[0] !== this.canvasWidth || c[1] !== this.canvasHeight || c[2] !== white) {
      g[0] = t.tilePx;
      g[1] = t.border;
      g[2] = t.cols;
      g[3] = t.rows;
      w[0] = t.wordsUsed;
      w[1] = t.rowsPerWord;
      w[2] = this.lightingResolution;
      w[3] = opacity;
      c[0] = this.canvasWidth;
      c[1] = this.canvasHeight;
      c[2] = white;
      this._renderTilesUniforms.update();
    }
    const q = this._renderTilesQuad;
    if (q[2] !== this.canvasWidth || q[5] !== this.canvasHeight) {
      unshadedQuadPositions(q, this.canvasWidth, this.canvasHeight);
      this._renderTilesQuadBuffer.update();
    }
    if (!this._renderTilesMesh.visible) this._renderTilesMesh.visible = true;
  }

  /**
   * DBG-7: the light tile under canvas point (x, y) as the light pass binned it this frame: the tile (x, y: -1 outside
   * the grid), the grid's numbers, and the lights the tile lists (indices in the light data, word k's bit j is k·32 + j).
   */
  _lightTileAt(x, y) {
    const t = this.lighting.lightTiles;
    const out = {
      msg: 'lightTile', x: -1, y: -1, cols: t.cols, rows: t.rows, tilePx: t.tilePx, border: t.border, wordsUsed: t.wordsUsed,
      lights: [],
    };
    if (t.texWidth < 1 || !(t.tilePx > 0) || !Number.isFinite(x) || !Number.isFinite(y)) return out;
    const res = this.lightingResolution;
    const cx = Math.floor((x * res) / t.tilePx) + t.border;
    const cy = Math.floor((y * res) / t.tilePx) + t.border;
    if (cx < 0 || cy < 0 || cx >= t.cols || cy >= t.rows) return out;
    out.x = cx;
    out.y = cy;
    for (let k = 0; k < t.wordsUsed; k++) {
      let word = t.bits[(cy + k * t.rowsPerWord) * t.texWidth + cx] >>> 0;
      for (let j = 0; word !== 0; j++, word >>>= 1) {
        if (word & 1) out.lights.push(k * 32 + j);
      }
    }
    return out;
  }

  /** DBG-7: the tiles view's quad over the canvas, on top of the stage. */
  _createTilesView() {
    const q = unshadedQuadPositions(this._renderTilesQuad, this.canvasWidth, this.canvasHeight);
    this._renderTilesQuadBuffer = new Buffer({ data: q, usage: BufferUsage.VERTEX | BufferUsage.COPY_DST });
    const geometry = new PIXI.Geometry({
      attributes: {
        aPosition: { buffer: this._renderTilesQuadBuffer, format: 'float32x2', stride: 8, offset: 0 },
        aUV: [0, 0, 1, 0, 1, 1, 0, 1],
      },
      indexBuffer: [0, 1, 2, 0, 2, 3],
    });
    this._renderTilesUniforms = new UniformGroup({
      uGrid: { value: this._renderTilesGrid, type: 'vec4<f32>' },
      uWords: { value: this._renderTilesWords, type: 'vec4<f32>' },
      uCanvas: { value: this._renderTilesCanvas, type: 'vec4<f32>' },
    });
    const source = this.lighting.lightTilesSource;
    const shader = this._useWebGpu
      ? new PIXI.Shader({ gpuProgram: renderTilesGpuProgram(GpuProgram), resources: { uTiles: source, tileUniforms: this._renderTilesUniforms } })
      : new PIXI.Shader({
          glProgram: PIXI.GlProgram.from({ vertex: RENDER_VIEW_VERT, fragment: RENDER_TILES_FRAG, name: 'weed-render-tiles' }),
          resources: { uTiles: source, tileUniforms: this._renderTilesUniforms },
        });
    const state = new PIXI.State();
    state.blendMode = 'normal';
    state.depthTest = false;
    state.depthMask = false;
    state.culling = false;
    const mesh = new PIXI.Mesh({ geometry, shader, state, label: 'weed-render-tiles' });
    mesh.cullable = false;
    mesh.visible = false;
    mesh.zIndex = RENDER_VIEW_Z;
    this._renderTilesGrid.fill(-1);
    this._renderTilesMesh = mesh;
    this.pixiApp.stage.addChild(mesh);
    this.pixiApp.stage.sortChildren();
  }

  /** DBG-5: back to the final picture: the quad, its geometry and buffer go. */
  _releaseRenderView() {
    this._releaseTilesView();
    const mesh = this._renderViewMesh;
    if (mesh === null) return;
    this._renderViewMesh = null;
    if (mesh.parent) mesh.parent.removeChild(mesh);
    const geometry = mesh.geometry;
    mesh.destroy();
    geometry.destroy();
    this._renderViewQuadBuffer = null;
    this._renderViewUniforms = null;
  }

  /** DBG-7: the tiles view's quad, its geometry and buffer go. */
  _releaseTilesView() {
    const mesh = this._renderTilesMesh;
    if (mesh === null) return;
    this._renderTilesMesh = null;
    if (mesh.parent) mesh.parent.removeChild(mesh);
    const geometry = mesh.geometry;
    mesh.destroy();
    geometry.destroy();
    this._renderTilesQuadBuffer = null;
    this._renderTilesUniforms = null;
  }

  /** DBG-5: the view's quad off the targets a resize is about to replace (N-222's rule, as the unshaded layer's). */
  _unbindRenderView() {
    const mesh = this._renderViewMesh;
    if (mesh === null) return;
    const res = mesh.shader.resources;
    const empty = PIXI.Texture.EMPTY.source;
    if (res.uTex !== empty) res.uTex = empty;
    if (res.uTex2 !== empty) res.uTex2 = empty;
    if (this._useWebGpu) {
      if (res.uTexSampler !== empty.style) res.uTexSampler = empty.style;
      if (res.uTex2Sampler !== empty.style) res.uTex2Sampler = empty.style;
    }
  }

  /** DX-DEPTH: whether the entities take pixel depth by the scene's camera (renderer.pixelDepth true, or oblique). */
  _pixelDepthWanted() {
    const want = this.config?.renderer?.pixelDepth;
    return want === true || (want !== false && cameraFloorScaleY(this.config) < 1 && cameraHeightScaleY(this.config) > 0);
  }

  /**
   * DX-FACEDEPTH: the entities batch's pixel depth meshes in their places among the entities' root: the vertex-depth opaque
   * program right before the batch's own mesh, the edge pass right after it.
   */
  _placeDepthMeshes() {
    const root = this._entitiesRoot;
    const batch = this.entitiesBatch;
    if (!root || !batch || this.spriteMesh?.parent !== root) return;
    const { before, after } = batch.pixelDepthMeshes();
    if (before !== null && before.parent !== root) root.addChildAt(before, root.getChildIndex(this.spriteMesh));
    if (after !== null && after.parent !== root) root.addChildAt(after, root.getChildIndex(this.spriteMesh) + 1);
  }

  applyLayerVisibility() {
    const started = this.collectDetailedStats ? performance.now() : 0;
    this._applyLayerVisibility();
    if (started) this.miscTimeThisFrame += performance.now() - started;
  }

  presentStage() {
    const started = this.collectDetailedStats ? performance.now() : 0;
    this._presentStage();
    if (started) this.presentTimeThisFrame = performance.now() - started;
  }

  releaseRenderQueueIfHeld() {
    const frame = this._deferredRenderQueueRelease | 0;
    this._deferredRenderQueueRelease = 0;
    if (!frame || !this.renderQueueSync) return;
    Atomics.store(this.renderQueueSync, 1, frame);
    Atomics.notify(this.renderQueueSync, 1, 1);
  }

  update(deltaTime, dtRatio, resuming) {
    this._pacedTick = false;
    if (!this.presentationIsActive()) this._stopGpuClock();
    this.rememberDeltaTime(deltaTime);
    this.presentTimeThisFrame = 0;
    // Before consumeNextRenderQueue, never after it. Taking a frame sets
    // _deferredRenderQueueRelease and only releaseRenderQueueIfHeld stores it,
    // so returning between the two strands pre-render's backpressure counter:
    // pixiIsMoreThanOneFrameBehind then skips every later frame. No GPU, no
    // queue taken; lastReadFrame holds and the backpressure clamp walks us
    // forward one frame at a time when it comes back.
    if (!this.gpuIsAvailable()) {
      this._newQueueThisFrame = 0;
      return;
    }
    // E-97. Also before the queue is taken. A lockstep step always draws.
    const paced = this._injectedDeltaTime === 0 && this._framePacer.enabled;
    if (paced && this._framePacer.busy()) {
      this._pacedTick = true;
      this._newQueueThisFrame = 0;
      return;
    }
    this._newQueueThisFrame = 0;
    this.lightsTimeThisFrame = 0;
    this.shadowsTimeThisFrame = 0;
    this.spritesTimeThisFrame = 0;
    this.sortTimeThisFrame = 0;
    this.customLayersTimeThisFrame = 0;
    this.miscTimeThisFrame = 0;
    this.customLayers.meshFillInstancesThisFrame = 0;
    this.customLayers.meshRtDrawsThisFrame = 0;
    this._gpuPassesThisFrame = 0;
    this._gpuCastersThisFrame = 0;
    this._gpuShadowLightsThisFrame = 0;
    this._lightComputedThisFrame = 0;

    // E-464b: the frame's render calls into one encoder, submitted after the present (before the pacer's mark) or, when
    // the frame throws, in the finally.
    this._frameEncoder.beginFrame();
    try {
      // LW-7: the light's work that needs no queue frame (the maps from the light slot, the lights' data), before one is
      // taken; the slot goes back as soon as it is read (the finally below gives back one a throw left held).
      this._lightBeforeQueue(resuming);
      const consumedNewFrame = this.consumeNextRenderQueue();
      this._newQueueThisFrame = consumedNewFrame ? 1 : 0;
      // E-595: renderer.atlasMipmapFilter written while the game runs (Scene.config): the atlas restyled for this frame.
      const atlasMipmapFilter = RendererControl.atlasMipmapFilter;
      if (atlasMipmapFilter !== null && atlasMipmapFilter !== this.atlasMipmapFilter) {
        this.assets.setAtlasMipmapFilter(atlasMipmapFilter);
      }
      // DX-AUTOQUALITY: renderer.renderScale and autoQuality's level for this frame (one word read a frame while off).
      this.renderQuality.frame(this.lastFrameTime, resuming);
      this.ensureCameraBeforeFirstFrame();
      this.updateCameraTransform();
      this.particleLayers.update();
      this.syncLayerAlphaFromSharedState();
      this.syncLayerPresentationFromSharedState();
      if (this.decalsEnabled) this._drawDecals();
      if (this.shouldDrawFrameLockedPasses(consumedNewFrame, resuming)) {
        this.syncLayerResolutionFromSharedState();
        this.uploadTextureLookupIfNeeded();
        // DX-BARRIOS: the first decoration with a normal turns faces on (the G-buffer, the depth's planes).
        if (!this._facesUsed && DecorationPool.facesInUse()) this.lighting.useFaces();
        // DX-LIGHTTICK: which halves of the light this frame does (lighting.updateInterval: both every frame at 1).
        const tick = this.lightTick;
        tick.begin(this.lastReadFrame, resuming);
        // LW-7: the maps after the sprites (drawMapsLate): those the early part did not draw, from the slot taken now, as
        // LW-6 did; and those it drew around a camera this frame left, drawn again from the copy kept of the slot and the
        // rows the GPU holds (no take).
        let mapsLate = tick.drawMaps && tick.drawMapsLate;
        const again = mapsLate && tick.drawMapsAgain;
        if (mapsLate && !again) {
          this._takeLightSlot();
          if (this._lightRowsFrame > this.lastReadFrame) {
            // The order rule: rows made from a queue frame newer than this one (the lighting worker packed the next while
            // this frame ran) are not drawn with its sprites: the maps it has stand, and the next frame draws both.
            this._giveLightSlotBack();
            this._lightRowsFrame = 0;
            mapsLate = false;
            tick.forceNext();
          } else {
            this._lightMapsSerial = lightSlotSerial(this._lightTaken);
          }
        }
        // LW-8: the maps drawn from rows older than the two frames the lighting worker runs behind.
        if (tick.drawMaps && this._lightRowsFrame > 0) {
          this._lightRowsAge = this.lastReadFrame - this._lightRowsFrame;
          this._lightMapFrames++;
          if (this._lightRowsAge > 2) this._lightRowsOld++;
        }
        this._lightComputedThisFrame = tick.drawLight && this.lightingEnabled ? 1 : 0;
        // The light data the early part packed stands when the maps stand and the camera stayed within the margin.
        const prepared = this.lighting.lightPrepared && !mapsLate && !tick.earlyLeft;
        this.lighting.drawFrameLights(tick.drawLight, mapsLate, prepared);
        // E-191: the sprites first, so a keyed frame's statics texture and instances are this frame's when the sun's
        // shadow pass draws them.
        this.drawFrameSprites();
        // LW-7: drawn early, the maps stand (their counts kept); drawn late, the slot goes back right after.
        this.drawFrameShadows(mapsLate, false, again);
        this._giveLightSlotBack();
        this.drawFrameCustomLayers();
        this.lighting.renderLightingToTexture(tick);
        this.glowLayer.draw();
      }
      this.applyLayerVisibility();
      this.presentStage();
      this._frameEncoder.endFrame();
      // DX-GPUDECALS: the margin's next page, made after the present so no frame waits on it.
      if (this.decalsEnabled) this.decalPages.afterPresent();
      if (paced) this._framePacer.submitted();
    } finally {
      this._frameEncoder.endFrame();
      this._giveLightSlotBack();
      this.releaseRenderQueueIfHeld();
    }
  }

  /**
   * DX-GPUDECALS: the frame's decals, before any pass draws the floor: the stamp ring drained into the pages' instances,
   * the GPU particles' landings read (their calls' tiles claimed, the landing table written), the page table's new words
   * sent, then each page with stamps drawn into (its landings, then the ring's stamps), and a save's readback advanced.
   */
  _drawDecals() {
    this.decalStamps.drain();
    this.decalLandings.update(this.particleLayers._clock);
    this.decalPages.flush();
    this.decalPages.renderStamps();
    this.decalPages.poll();
  }

  /** DX-GPUDECALS: the decals' counts of the last frame into the renderer's stats. */
  _writeDecalStats() {
    const stats = this.stats;
    const pages = this.decalPages;
    const stamps = this.decalStamps;
    stats[RENDERER_STATS.DECAL_STAMPS] = stamps.stampsDrawn;
    stats[RENDERER_STATS.DECAL_STAMPS_DROPPED] = stamps.stampsDropped;
    stats[RENDERER_STATS.DECAL_LANDING_CANDIDATES] = this.decalLandings.candidates;
    stats[RENDERER_STATS.DECAL_PAGES] = pages.pageCount;
    stats[RENDERER_STATS.DECAL_PAGES_STAMPED] = pages.pagesStamped;
    stats[RENDERER_STATS.DECAL_PAGES_IN_FRAME] = pages.pagesMadeInFrame;
    stats[RENDERER_STATS.DECAL_TILES] = pages.tileCount;
    stats[RENDERER_STATS.DECAL_TILES_DRAWN] = pages.tilesDrawn;
    stats[RENDERER_STATS.DECAL_TILES_RECYCLED] = pages.tilesRecycled;
    stats[RENDERER_STATS.DECAL_MB] = pages.megabytes;
  }

  /**
   * Setup PIXI ticker to call gameLoop (custom scheduler implementation)
   */
  onCustomSchedulerStart() {
    // A boot that failed said so (initialize): there is nothing to draw.
    if (this.pixiApp === null) return;
    if (this.fixedFps > 0 || this.noLimitFPS) {
      // Bypass PIXI ticker — use AbstractWorker scheduleNextFrame (interval / uncapped / RAF)
      this.usesCustomScheduler = false;
      this.scheduleNextFrame();
    } else {
      // Display rate, like every other worker's rAF. Pixi's maxFPS limiter
      // truncates the delta to whole ms, so a 60 cap on a 59.9x Hz display
      // drops a tick every ~0.5 s (and pre-render backpressure then skips one).
      if (this.pixiApp.ticker) this.pixiApp.ticker.maxFPS = 0;
      this.pixiApp.ticker.add(() => this.gameLoop());
    }
  }

  afterManualStep() {
    const app = this.pixiApp;
    // Resumed while the step was on its way (Scene._drawPausedStart): its ticker runs.
    if (app?.ticker && this.isPaused) {
      app.ticker.autoStart = false;
      app.ticker.stop();
    }
    this._presentStage();
  }

  setPresenting(on) {
    if (!on) {
      this._noteHidden();
      return;
    }
    this._presenting = true;
    if (this.isPaused) {
      this._redrawPaused();
      return;
    }
    if (this.usesCustomScheduler) this.pixiApp?.ticker?.start();
    else this.scheduleNextFrame();
  }

  rebindSurface() {
    const pending = takePendingResize(this);
    if (pending) {
      this._applyResize(pending.width, pending.height);
      return;
    }
    if (this._useWebGpu) this._bindWebGpuSwapchain();
  }

  /** Main thread stores 0 on hide/unload. Read it before every submit. */
  _gpuLive() {
    const flag = this._presentingFlag;
    if (flag && Atomics.load(flag, 0) === 0) {
      this._stopGpuClock();
      return false;
    }
    return this._presenting;
  }

  _stopGpuClock() {
    this._presenting = false;
    this.pixiApp?.ticker?.stop();
    this._clearFrameSchedulers();
  }

  _noteHidden() {
    this._stopGpuClock();
    this._unconfigureSurface();
  }

  _unconfigureSurface() {
    if (this._surfaceUnconfigured) return;
    this._surfaceUnconfigured = true;
    const renderer = this.pixiApp?.renderer;
    const viewRt = renderer?.view?.renderTarget;
    const colorTexture = viewRt?.colorAttachments?.[0]?.texture ?? viewRt?.colorTextures?.[0];
    const source = colorTexture?.resource ? colorTexture : colorTexture?.source;
    const context = source?._gpuContext;
    if (context && typeof context.unconfigure === 'function') {
      try { context.unconfigure(); } catch (_) { /* surface already gone */ }
    }
  }

  _submitRender(opts) {
    if (!this._gpuLive()) return false;
    this.pixiApp.renderer.render(opts);
    return true;
  }

  /**
   * SST-0: the first frame drawn once the game runs ends the load waterfall: its marks go to the page. Tested once a frame,
   * after the stage's present (_presentStage): a scene without passes into targets (bunnyMark) presents through Pixi's own
   * render (_pixiPresent), which never goes through _submitRender.
   */
  _postFirstDrawMarks() {
    this._loadMarksOpen = false;
    loadMark('first draw');
    self.postMessage({ msg: 'loadMarks', marks: takeLoadMarks() });
  }

  pause() {
    this.isPaused = true;
    this._clearFrameSchedulers();
    this.pixiApp?.ticker?.stop();
  }

  resume() {
    if (!this.isPaused) return; // running already: no second loop (AbstractWorker.resume)
    this.isPaused = false;
    this.lastFrameTime = performance.now();
    if (this.usesCustomScheduler) {
      this.pixiApp?.ticker?.start();
      return;
    }
    this.gameLoop(true);
  }

  /** Weed owns the swapchain present. Skip when the document is hidden. */
  _presentStage() {
    if (!this._gpuLive()) return;
    if (this._renderView !== 0) this._syncRenderView();
    // DX-POST: one test a frame without SCREEN layers; the present as before.
    const throughScreenLayers = this.screenLayers.passes.length > 0 && this.screenLayers.present();
    if (!throughScreenLayers) {
      if (this._pixiPresent !== null) {
        this._pixiPresent();
      } else {
        const app = this.pixiApp;
        if (!app?.renderer || !app.stage) return;
        this._submitRender(app.stage);
      }
    }
    if (this._loadMarksOpen && !this.isPaused) this._postFirstDrawMarks();
  }

  _takePresentOwnership() {
    const app = this.pixiApp;
    if (!app || typeof app.render !== 'function') return;
    const original = app.render;
    this._pixiPresent = original.bind(app);
    if (app.ticker) app.ticker.remove(original, app);
    app.render = () => this._presentStage();
  }

  /**
   * E-578 (opaquePass.js opaqueCanvasDepth16): the canvas's render target takes a depth16unorm depth texture of its size
   * (no stencil) in place of the depth24plus-stencil8 one Pixi makes on its first pass; the target resizes it with itself.
   */
  _canvasDepth16() {
    const renderer = this.pixiApp?.renderer;
    const root = renderer?.view?.renderTarget ?? null;
    const target = root && renderer.renderTarget && typeof renderer.renderTarget.getRenderTarget === 'function'
      ? renderer.renderTarget.getRenderTarget(root)
      : null;
    if (!target || !target.sizeSource) return;
    const size = target.sizeSource;
    const texture = new PIXI.TextureSource({
      width: size.width, height: size.height, resolution: size._resolution, format: 'depth16unorm', autoGenerateMipmaps: false,
      antialias: false, mipLevelCount: 1, label: 'weed-canvas-depth16',
    });
    texture.resize(size.width, size.height, size._resolution);
    const old = target.depthStencilAttachment?.texture ?? null;
    target.depthStencilAttachment = { texture };
    target._managedDepthStencilTexture = true;
    target.dirtyId++;
    if (old) old.destroy();
  }

  /**
   * DX-DEPTH: `rt`'s render target with a depth-stencil attachment (Pixi makes it at its size and clears it with the
   * colour), for programs that test or write depth there: the entities' pixel depth on WebGPU.
   */
  _ensureTargetDepth(rt) {
    const system = this.pixiApp?.renderer?.renderTarget;
    const target = system && typeof system.getRenderTarget === 'function' ? system.getRenderTarget(rt) : null;
    if (target && !target.depthStencilAttachment && typeof target.ensureDepthStencilTexture === 'function') {
      target.ensureDepthStencilTexture();
    }
  }

  /**
   * E-585: `rt`'s render target with a depth16unorm depth texture of its size and no stencil, for a map whose programs
   * test and write depth and use no stencil (the lamps' map), in place of Pixi's depth24plus-stencil8: half the bytes a
   * texel of WebGL's D24S8 and a quarter of what Dawn makes of it on D3D (D32F with its stencil). Made with the target, before
   * its first pass, as _ensureTargetDepth's is.
   */
  _ensureTargetDepth16(rt) {
    const system = this.pixiApp?.renderer?.renderTarget;
    const target = system && typeof system.getRenderTarget === 'function' ? system.getRenderTarget(rt) : null;
    if (!target || target.depthStencilAttachment || !target.sizeSource) return;
    const size = target.sizeSource;
    const texture = new PIXI.TextureSource({
      width: size.width, height: size.height, resolution: size._resolution, format: 'depth16unorm', autoGenerateMipmaps: false,
      antialias: false, mipLevelCount: 1, label: 'weed-map-depth16',
    });
    texture.resize(size.width, size.height, size._resolution);
    target.depthStencilAttachment = { texture };
    target._managedDepthStencilTexture = true;
    target.dirtyId++;
  }

  /* =====================
LIGHTING SYSTEM SETUP
===================== */

  /* =====================
COMPUTE VISIBLE LIGHTS (used by updateLighting shader)
===================== */

  /* =====================
UPDATE LIGHTING (NO ZOOM SCALING)
===================== */

  /**
   * DX-SHADOW3D (F6): each sun-projected volumes' layer drawn into the sun's map: the same mesh rows, each vertex landing
   * by the map's shift (sunMapTerms, per px of height; the volumes' heights are screen px, so over heightScaleY), its
   * height out, max blending. GLSL on WebGL (sunShadowMap.js volumeMapVertex), WGSL on WebGPU (volumeShadowMap.js
   * volumeMapWgsl). The rows are in world px: the render's transform takes them into the map as its cards land
   * ((world - camera) · screenScale, sunMapVertex).
   */
  /**
   * DX-SHADOW3D: the columns' mesh over a caster geometry: its instance attributes, the column grid instead of the quad,
   * indexed in order (the grid lists its triangles). Made once a geometry (the ring swaps them); the instance count each frame.
   */
  handleCustomMessage(data) {
    const { msg } = data;
    if (msg === 'atlasBitmaps') {
      this.assets.takeEarlyAtlas(data);
      return;
    }
    if (msg === 'box2dReady' && data.channelOffsets) {
      bindBox2dHotFields(data);
      if (data.commandSab) {
        bindCommandRing(data.commandSab);
      }
      if (data.liquidFunHeap) {
        LiquidFun.bindHeapPose(this._liquidFunHeapPayload(data.liquidFunHeap));
      }
      return;
    }
    if (msg === 'liquidFunHeap' && data.liquidFunHeap) {
      LiquidFun.bindHeapPose(this._liquidFunHeapPayload(data.liquidFunHeap));
      return;
    }
    if (msg === 'liquidFunCleared') return;
    // DX-GPUDECALS: a save's readback of the decal pages, a load's tiles into them.
    if (onDecalSaveMessage(this, data)) return;
    if (msg === 'loseGpuForTest') {
      this._loseGpuForTest(data.restoreAfterMs);
      return;
    }
    if (msg === 'setRenderView' || msg === 'listRenderViews') {
      // DBG-5: the debug UI's Render tab; the answer lists the views this scene has now.
      if (msg === 'setRenderView') this._setRenderView(data.view | 0, +data.opacity);
      self.postMessage({ msg: 'renderViews', views: availableRenderViews(this), view: this._renderView });
      return;
    }
    if (msg === 'lightTileAt') {
      // DBG-7: the Render tab's readout of the light tile under a canvas point.
      self.postMessage(this._lightTileAt(+data.x, +data.y));
      return;
    }
    debugWorkerLog(`PIXI WORKER: handleCustomMessage called with msg: ${msg}`);

    if (msg === 'setLayerContent') {
      this.handleSetLayerContent(data);
    } else if (msg === 'setLayerProps') {
      this.customLayers.setLayerProps(data);
    } else {
      debugWorkerLog(`PIXI WORKER: Unhandled message type: ${msg}`);
    }
  }

  /**
   * N-301's test hook: lose the GPU as a driver reset would. WebGL: WEBGL_lose_context, restored after restoreAfterMs.
   * WebGPU: the device destroyed (its lost promise then says 'destroyed', which _gpuLossTest makes count as a loss).
   * @param {number} restoreAfterMs
   */
  _loseGpuForTest(restoreAfterMs) {
    if (this._useWebGpu) {
      const device = this.pixiApp?.renderer?.gpu?.device;
      if (!device) return;
      this._gpuLossTest = true;
      device.destroy();
      return;
    }
    const gl = this.pixiApp?.renderer?.gl;
    const lose = gl && gl.getExtension('WEBGL_lose_context');
    if (!lose) return;
    lose.loseContext();
    setTimeout(() => lose.restoreContext(), Math.max(0, restoreAfterMs | 0));
  }

  _createLayerFullscreenGeometry(flipV) {
    // Look-to-rtOut + Sprite already flips V (GL RT write). Look on stage
    // samples the fill RT directly. Flip is backend-specific (_meshLookFlipV).
    const uv = meshLookFullscreenUvs(flipV);
    return new Geometry({
      attributes: {
        aPosition: { buffer: new Float32Array([-1, -1, 1, -1, 1, 1, -1, 1]), format: 'float32x2' },
        aUV: { buffer: uv, format: 'float32x2' },
      },
      indexBuffer: new Uint16Array([0, 1, 2, 0, 2, 3]),
    });
  }

  /** World px -> RT px of a viewport-sized layer RT at `resolution`, rotation included, into `mx`. */
  _writeCameraRtTransform(mx, cl) {
    // The layer's RT resolution (null: the screen, 1). Read here and written field by field: doubles passed to a
    // call TurboFan does not inline (this one, or Matrix.set) are boxed. A Matrix's fields are tagged, so each double
    // written is a heap number: a camera that holds still writes none.
    const resolution = cl !== null ? cl.resolution || 1 : 1;
    const z = this._renderZoom * resolution;
    const rot = this._renderCameraRot || 0;
    if (!rot) {
      const tx = -this._renderCameraX * z;
      const ty = -this._renderCameraY * z;
      if (mx.a !== z) mx.a = z;
      if (mx.b !== 0) mx.b = 0;
      if (mx.c !== 0) mx.c = 0;
      if (mx.d !== z) mx.d = z;
      if (mx.tx !== tx) mx.tx = tx;
      if (mx.ty !== ty) mx.ty = ty;
      return mx;
    }
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    const a = z * c;
    const b = z * s;
    const cc = -z * s;
    const d = z * c;
    const focusX = this._renderCameraX + (this.canvasWidth || 0) / (2 * (this._renderZoom || 1));
    const focusY = this._renderCameraY + (this.canvasHeight || 0) / (2 * (this._renderZoom || 1));
    const screenCx = (this.canvasWidth || 0) * resolution * 0.5;
    const screenCy = (this.canvasHeight || 0) * resolution * 0.5;
    mx.a = a;
    mx.b = b;
    mx.c = cc;
    mx.d = d;
    mx.tx = screenCx - a * focusX - cc * focusY;
    mx.ty = screenCy - b * focusX - d * focusY;
    return mx;
  }

  /**
   * Pixi batch BindGroups stay subscribed to TextureSource "change" after
   * sprite.texture is swapped. Destroy those groups before RT.destroy(true)
   * or we get the BindGroup warning and a dead GPU bind.
   */
  _releaseTextureBindGroups(texture) {
    if (!texture) return;
    const hash = this.pixiApp?.renderer?.texture?._bindGroupHash;
    if (hash && texture.uid != null) {
      const bg = hash[texture.uid];
      if (bg && typeof bg.destroy === 'function') bg.destroy();
      hash[texture.uid] = null;
    }
    releasePixiBindGroupsOnResource(texture.source);
    releasePixiBindGroupsOnResource(texture.source?.style);
  }

  /**
   * Destroy+create at the new pixel size. source.resize() does not rebuild
   * the GPU framebuffer for look/lighting RTs (fire desyncs vs bodies).
   */
  _replaceRT(rt, width, height, sprite, scale) {
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    if (sprite) sprite.texture = PIXI.Texture.EMPTY;
    if (rt) {
      this._releaseTextureBindGroups(rt);
      rt.destroy(true);
    }
    const next = PIXI.RenderTexture.create({ width: w, height: h });
    if (sprite) {
      sprite.texture = next;
      if (scale != null) sprite.scale.set(scale);
    }
    return next;
  }

  _applyLayerPresentation(layerName, displayObject, forceContainerBlend) {
    if (!displayObject) return;
    const layer = Layer.get(layerName);
    if (!layer) return;
    displayObject.zIndex = layer.zIndex;
    displayObject.alpha = layer.alpha;
    setDisplayVisible(displayObject, layer.visible);
    displayObject.blendMode = forceContainerBlend ? layer.containerBlendMode : layer.blendMode;
  }

  _applyLayerVisibility() {
    if (!Layer._visible) return;
    for (let i = 0; i < Layer.count; i++) {
      if (Layer._visibleDirty) Atomics.load(Layer._visibleDirty, i);
      const on = Layer._visible[i] === 1;
      const name = Layer.getName(i);
      const displayObj = name ? this._layerRuntime[name] : null;
      const show = on && (name !== 'lightGlows' || this._lightGlowAdd);
      if (displayObj) setDisplayVisible(displayObj, show);
      // DBG-1: on the stage a MESH layer's textured rows are a mesh of their own beside the fill mesh (through an RT the
      // layer's sprite holds both). Its geometry's instanceCount says whether it has triangles (setDisplayVisible).
      const cl = this.customLayers.byId[i];
      if (cl !== undefined && cl.uvFillBatch && !cl.rt && !cl.meshLook) setDisplayVisible(cl.uvFillBatch.mesh, show);
    }
  }

  _registerLayerDisplayObject(layerName, displayObject, forceContainerBlend) {
    if (!layerName || !displayObject) return;
    this._applyLayerPresentation(layerName, displayObject, forceContainerBlend);
    this._layerRuntime[layerName] = displayObject;
  }

  _syncLayerRefsFromRuntime() {
    const refs = {};
    const allLayers = Layer.getAll();
    for (let i = 0; i < allLayers.length; i++) {
      const layer = allLayers[i];
      if (!layer) continue;
      const runtimeObj = this._layerRuntime[layer.name];
      if (runtimeObj) refs[layer.name] = runtimeObj;
    }
    this.layerRefs = refs;
  }

  /**
   * PixiJS-specific resize: resize renderer and render textures.
   * Base class (AbstractWorker) already updates canvasWidth/Height, config, and Camera.
   */
  onResize(width, height) {
    if (stashResizeWhileHidden(this, width, height)) return;
    this._applyResize(width, height);
    this._redrawPaused();
  }

  /**
   * A paused game's last frame, drawn again, whole and with no time passed: a resize clears a WebGL canvas and leaves a
   * WebGPU one its old picture, squeezed (one that came while the tab was hidden is applied as it comes back). A running
   * game draws at its next frame.
   */
  _redrawPaused() {
    if (!this.isPaused || this.lastReadFrame === 0) return;
    this.lastFrameTime = performance.now();
    this._runFrame(true);
  }

  _applyResize(width, height) {
    this._resizeCanvas(width, height);

    // Viewport RTs follow canvas (the light's at lighting.resolution).
    this._resizeLightTargets(width, height);

    // N-317: the sun's map made again at the new size, its margins too, on the next sun map pass (_fitSunMap).
    if (this.sunMapRT) {
      this._sunMapMargins.fill(0);
      this.shadowMaps.createSunMap(rtPixelSize(width, this.shadowResolution), rtPixelSize(height, this.shadowResolution));
    }

    // E-404: the lightGlows target follows the canvas.
    if (this.glowLayer.rt !== null) this.glowLayer.resizeTarget(this.glowLayer.res, width, height);

    // Viewport look/density RTs (compute layers have rtOut only).
    for (let i = 0; i < this.customLayers.list.length; i++) {
      this.customLayers.resizeRTs(this.customLayers.list[i], width, height);
    }

    this.scenery.applyCoverTransforms();

    debugWorkerLog(`PIXI WORKER: Resized to ${width}x${height}`);
  }

  /**
   * The canvas's own pixels and Pixi's renderer at the canvas's size (a resize) and renderer.renderScale's share
   * (DX-AUTOQUALITY: the frame drawn at another share, the targets of the engine's passes left as they are).
   * @param {number} width the canvas's
   * @param {number} height
   */
  _resizeCanvas(width, height) {
    // DBG-5: off the targets the resize replaces; the next present binds the new ones.
    this._unbindRenderView();
    // Let PixiJS resize the renderer first (updates viewport, projection, and canvas)
    // DX-AUTOQUALITY: at renderer.renderScale's share of the canvas (Pixi's resolution): the game's size stays the canvas's.
    const scale = this._renderScale;
    if (this.pixiApp) {
      this.pixiApp.renderer.resize(width, height, scale);
    }

    // Fallback: ensure the OffscreenCanvas pixel buffer actually matches.
    // Do this AFTER renderer.resize() so we don't confuse PixiJS's internal size tracking.
    // Setting width/height resets a WebGPU canvas context — rebind after.
    if (this.canvasView) {
      const pixelWidth = Math.round(width * scale);
      const pixelHeight = Math.round(height * scale);
      if (this.canvasView.width !== pixelWidth) this.canvasView.width = pixelWidth;
      if (this.canvasView.height !== pixelHeight) this.canvasView.height = pixelHeight;
    }
    if (this._useWebGpu) this._bindWebGpuSwapchain();
  }

  /**
   * The light's targets at the canvas's size and lightingResolution's share, and the light pass's viewport (a resize;
   * DX-AUTOQUALITY: a quality level's light resolution). Destroy+create (source.resize leaves a stale GPU framebuffer);
   * every bind group lets go of the old ones first, to avoid Pixi's warns.
   * @param {number} width the canvas's
   * @param {number} height
   */
  _resizeLightTargets(width, height) {
    if (this.lighting.lightingRT) {
      const lw = rtPixelSize(width, this.lightingResolution);
      const lh = rtPixelSize(height, this.lightingResolution);
      if (this.lighting.faceRT !== null) {
        this.lighting.releaseGbufTarget();
        this.lighting.lightingShader.resources.uFaceMap = PIXI.Texture.EMPTY.source;
        this.lighting.faceRT.destroy(true);
        if (this.lighting.faceIdsRT !== null) {
          this.lighting.lightingShader.resources.uFaceIds = PIXI.Texture.EMPTY.source;
          this.lighting.faceIdsRT.destroy(true);
          this.lighting.faceIdsRT = null;
        }
        this.lighting.createFaceMap(lw, lh);
      }
      this.lighting.unbindUnshadedLayer();
      // DX-LIGHTTICK: its copies off the old target too; the next frame computes the light into the new one.
      this.lightTick.unbind();
      if (this.lighting.lightEdges !== null) {
        // DX-LIGHTEDGES: off the old target before _replaceRT destroys its bind groups; the canvas quad at the new size.
        this.lighting.bindLightEdges(PIXI.Texture.EMPTY.source, PIXI.Texture.EMPTY.source);
        unshadedQuadPositions(this.lighting.lightEdgesQuad, width, height);
        if (this.lighting.lightEdgesQuadBuffer !== null) this.lighting.lightEdgesQuadBuffer.update();
      }
      this.lighting.lightingRT = this._replaceRT(
        this.lighting.lightingRT,
        lw,
        lh,
        this.lighting.lightingDisplaySprite,
        null
      );
      if (this.lighting.lightEdges !== null && this.lighting.unshadedEdges === null) this.lighting.bindLightEdges(this.lighting.lightingRT.source, PIXI.Texture.EMPTY.source);
      if (this.lighting.lightingDisplaySprite) {
        this.lighting.lightingDisplaySprite.scale.set(width / lw, height / lh);
      }
      if (this.lighting.unshadedRT !== null) {
        this.lighting.unshadedRT.destroy(true);
        this.lighting.unshadedRT = PIXI.RenderTexture.create({ width, height });
        unshadedQuadPositions(this.lighting.unshadedQuad, width, height);
        if (this.lighting.unshadedQuadBuffer !== null) this.lighting.unshadedQuadBuffer.update();
      }
      this.lighting.bindUnshadedLayer();
    }
    if (this.lighting.lightingShader) this.lighting.applyLightingViewport(width, height);
  }

  /**
   * DX-AUTOQUALITY: the light at another share of the canvas (lighting.resolution at a quality level's share).
   * @param {number} resolution
   */
  _setLightingResolution(resolution) {
    this.lightingResolution = resolution;
    this._resizeLightTargets(this.canvasWidth, this.canvasHeight);
  }

  /**
   * DX-AUTOQUALITY: the frame at another share of the canvas (renderer.renderScale at a quality level's share): the
   * canvas's resize path at its own size, and the light pass's viewport where it draws on the canvas.
   * @param {number} scale
   */
  _setRenderScale(scale) {
    this._renderScale = scale;
    if (this.pixiApp === null) return;
    this._resizeCanvas(this.canvasWidth, this.canvasHeight);
    if (this.lighting.lightingShader) this.lighting.applyLightingViewport(this.canvasWidth, this.canvasHeight);
  }

  /**
   * Scenery content for one layer (cover / static / tiling / tilemap / none).
   * @param {object} data
   */
  handleSetLayerContent(data) {
    const { type, layerId, requestId, textureId, tileScale, tilemapId, options, parallaxX, parallaxY, margin, zoomParallax } = data;
    const layer = Layer.getById(layerId);
    const layerName = layer?.name;
    if (!layer || !layerName) {
      console.warn(`PIXI WORKER: setLayerContent unknown layerId ${layerId}`);
      self.postMessage({ msg: 'layerContentReady', layerId, requestId });
      return;
    }

    this.scenery.destroy(layerId);

    switch (type) {
      case 'static':
        this.scenery.createStatic(layerId, layerName, textureId, parallaxX, parallaxY);
        break;
      case 'cover':
        this.scenery.createCover(layerId, layerName, textureId, { parallaxX, parallaxY, margin, zoomParallax });
        break;
      case 'tiling':
        this.scenery.createTiling(layerId, layerName, textureId, tileScale, parallaxX, parallaxY);
        break;
      case 'tilemap':
        this.scenery.createTilemap(layerId, layerName, tilemapId, options, parallaxX, parallaxY);
        break;
      case 'none':
        break;
      default:
        console.warn(`PIXI WORKER: Unknown scenery type: ${type}`);
    }

    if (!this._cameraInitialized && this.cameraData) {
      this._renderZoom = this.cameraData[0];
      this._renderCameraX = this.cameraData[1];
      this._renderCameraY = this.cameraData[2];
      this._renderCameraRot = this.cameraData.length > 9 ? (this.cameraData[9] || 0) : 0;
      this._cameraInitialized = true;
    }
    this.updateCameraTransform();

    this._presentStage();

    self.postMessage({ msg: 'layerContentReady', layerId, requestId });
  }

  /**
   * E-475: links every WebGL program made while the worker started (GlProgram.weedMade) all at once and waits for them
   * without blocking (KHR_parallel_shader_compile: the driver links on its own threads, and COMPLETION_STATUS_KHR, asked
   * every few ms, never waits), so the worker reports ready with its programs linked and no frame waits for one. Pixi
   * linked each program on its first bind and waited for it: Predator by night waited 2.1 s in its first frames, 1.3 s of
   * it for the light pass. A program made later (a pass's on its first use) Pixi links as before.
   */
  async _linkProgramsAhead() {
    const made = this._madePrograms;
    PIXI.GlProgram.weedMade = null;
    const shaders = this._useWebGpu ? null : this.pixiApp?.renderer?.shader;
    if (shaders && typeof shaders.weedLinkAhead === 'function') {
      // SST-1: boot's programs started linking at boot; the rest start now.
      this._startLinksAhead();
      const deadline = performance.now() + LINK_AHEAD_WAIT_MS;
      while (shaders.weedLinksRunning() > 0 && performance.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 4));
      }
    }
    made.length = 0;
  }

  /**
   * SST-1: the renderer's start that needs neither the assets nor the shared buffers, from the page's 'boot' message (posted
   * right after `new Worker`, before the page loads any asset; AbstractWorker keeps its promise in _bootPromise): the
   * engine shaders' fetches and, at the same time, the GPU device and pixiApp.init on the page's canvas; then the programs
   * made so far start linking (E-475). initialize awaits it and does what needs the assets. An error waits for
   * initialize, which reports it as it did when all this ran there.
   * @param {{ config: object, canvas: OffscreenCanvas, canvasWidth: number, canvasHeight: number,
   *   engineShaders?: Object<string, string>|null, pageOrigin?: string }} data
   */
  async boot(data) {
    try {
      await super.boot(data);
      await this._bootRenderer(data);
    } catch (error) {
      this._bootError = error;
    }
  }

  /** SST-1: the renderer's part of boot (AbstractWorker's boot took the config, engine.wasm and the page's origin). */
  async _bootRenderer(data) {
    const config = data.config || {};
    const rendererConfig = config.renderer || {};
    const backend = normalizeRendererBackend(rendererConfig.backend);
    this._useWebGpu = backend === RENDERER_BACKEND_WEBGPU;
    // Bundles embed the engine shaders and post them; source builds fetch them.
    embeddedEngineShaders = data.engineShaders || null;
    if (!data.canvas) throw new Error("WeedJS: the renderer's 'boot' message carries no canvas");
    this.canvasView = data.canvas;
    this.canvasWidth = (data.canvasWidth ?? data.canvas.width) | 0;
    this.canvasHeight = (data.canvasHeight ?? data.canvas.height) | 0;
    // From renderer.atlasScaleMode: the atlas's and the loose textures' sampling, both sprite passes'.
    const atlasScaleMode = rendererConfig.atlasScaleMode;
    this.atlasScaleMode =
      atlasScaleMode === 'nearest' || atlasScaleMode === 'linear' ? atlasScaleMode : RENDERER_DEFAULTS.atlasScaleMode;
    this.pixelSnapCorners = rendererConfig.pixelSnapCorners !== false;
    // At boot too: the atlas's source may be made before the init (SST-19).
    // E-204: null (the default) is on with a linear atlas, off with a nearest one.
    const mipmaps = rendererConfig.mipmaps ?? RENDERER_DEFAULTS.mipmaps;
    this.autoGenerateMipmaps = mipmaps === null ? this.atlasScaleMode === 'linear' : !!mipmaps;
    // E-595: how those levels are read (renderer.atlasMipmapFilter, resolved as the scene loaded; unset, as the scale mode).
    const mipmapFilter = rendererConfig.atlasMipmapFilter;
    this.atlasMipmapFilter = mipmapFilter === 'nearest' || mipmapFilter === 'linear' ? mipmapFilter : this.atlasScaleMode;

    const shadersFetched = this._fetchEngineShaders().then(() => loadMark('shaders fetched'));
    await Promise.all([shadersFetched, this._startPixi(config, backend)]);

    // N-271: a nearest atlas snaps each sprite to the pixel grid in its vertex shader (pixelSnap.js), before any sprite
    // program is made from these sources; the packs leave the poses as they are. N-302: an axis-aligned sprite's corners
    // (renderer.pixelSnapCorners, default) or its origin.
    if (this.atlasScaleMode === 'nearest') applyPixelSnap(this._engineShaders, this._useWebGpu, this.pixelSnapCorners);
    // E-204: with mip levels, the atlas read sharper than the GPU's own level (renderer.mipmapBias, default -1).
    if (this.autoGenerateMipmaps) {
      const bias = config.renderer?.mipmapBias ?? RENDERER_DEFAULTS.mipmapBias;
      applyMipmapBias(this._engineShaders, Number(bias));
      this._repeatPrograms = new RepeatPrograms(this.pixiApp.renderer, this._useWebGpu);
    }
    this.scenery.initTilemapGidProgram();
    // E-475: what boot made links on the driver's threads while the page loads the assets; initialize waits for it.
    this._startLinksAhead();
    loadMark('booted');
  }

  /**
   * N-458: Pixi's start, once more when the WebGL context was lost while it ran and the browser gives it back
   * (BOOT_RESTORE_WAIT_MS at most: a load that cannot start says why instead of waiting for ever).
   */
  async _startPixi(config, backend) {
    if (this._useWebGpu) return this._initPixiApp(config, backend);
    this._watchGlContext();
    try {
      await this._initPixiApp(config, backend);
    } catch (error) {
      if (!this._glContextLost()) throw error;
      console.warn('[WeedJS] the WebGL context was lost while the renderer started: waiting for the browser to restore it');
      if (!(await this._glContextBack(BOOT_RESTORE_WAIT_MS))) {
        throw new Error('WeedJS: the WebGL context was lost while the game loaded, and the browser did not restore it.');
      }
      await this._initPixiApp(config, backend);
    }
  }

  /** N-458: whether the canvas's WebGL context is lost (the context Pixi made there, or asked for). */
  _glContextLost() {
    const gl = this.canvasView.getContext('webgl2');
    return gl !== null && gl.isContextLost();
  }

  /** N-458: true once the canvas's context is not lost, false when it still is after `ms`. */
  _glContextBack(ms) {
    return new Promise((resolve) => {
      if (!this._glContextLost()) {
        resolve(true);
        return;
      }
      const timer = setTimeout(() => resolve(false), ms);
      this.canvasView.addEventListener('webglcontextrestored', () => {
        clearTimeout(timer);
        resolve(true);
      }, { once: true });
    });
  }

  /**
   * SST-1: the GPU device (WebGPU) and pixiApp.init on the boot's canvas, and the renderer's own setup that needs no
   * asset: the backend's checks, the GPU's name and class, the present, the context's hooks. this.pixiApp is set once Pixi
   * is up, so a resize before that leaves it alone (and is applied here).
   */
  async _initPixiApp(config, backend) {
    loadMark('gpu device');
    const weedGpu = this._useWebGpu ? await requestWeedGpu('high-performance') : null;
    loadMark('pixi init');
    const app = new PIXI.Application();
    await app.init({
      width: this.canvasWidth,
      height: this.canvasHeight,
      resolution: 1,
      canvas: this.canvasView, // v8 uses 'canvas' instead of 'view'
      backgroundColor: 0x000000,
      depth: true, // root present clears color and depth (Pixi clear defaults to ALL)
      // Performance optimizations
      powerPreference: 'high-performance',
      preference: backend,
      ...(weedGpu ? { gpu: { adapter: weedGpu.adapter, device: weedGpu.device } } : {}),
    });

    if (!app.renderer) {
      throw new Error('PIXI.Application.init() succeeded but renderer is null');
    }
    if (!this._useWebGpu && this._glContextLost()) throw new Error('WeedJS: the WebGL context was lost while Pixi started');
    this.pixiApp = app;
    // DX-ONEPATH step 5: the atlas's pages go up through an upload method of our own (atlasPages.js).
    registerAtlasPagesUpload(app.renderer);
    // E-596: the twin page's level chain goes up through one of its own (twinLevels.js).
    registerTwinLevelsUpload(app.renderer);
    // E-475: every WebGL program made from here to the end of initialize is linked ahead, all together. E-494: not Pixi's
    // own, made inside its init (its default mesh's, its back buffer's): the engine draws with none of them.
    if (!this._useWebGpu) PIXI.GlProgram.weedMade = this._madePrograms;

    const actualName = pixiRendererTypeName(app.renderer.type, PIXI.RendererType);
    if (this._useWebGpu) {
      if (app.renderer.type !== PIXI.RendererType.WEBGPU) {
        throw errorPixiTypeMismatch(backend, actualName);
      }
      if (!app.renderer.gpu?.device) {
        throw errorMissingGpuDevice();
      }
      const device = app.renderer.gpu.device;
      device.addEventListener('uncapturederror', (ev) => {
        console.error('WebGPU uncapturederror:', ev.error?.message || String(ev.error));
      });
      device.lost.then((info) => {
        if (info && info.reason === 'destroyed' && !this._gpuLossTest) return;
        // N-301: the page restarts the scene from a save of the running world, and its renderer asks for a new device.
        console.warn(`[WeedJS] the WebGPU device was lost (${info?.reason || 'unknown'}: ${info?.message || ''})`);
        self.postMessage({ msg: 'gpuLost', backend: 'webgpu' });
      });
      this._bindWebGpuSwapchain();
      // DX-IGPUWARN: the adapter's GPU, for scene.gpu (a throwaway WebGL context's name where the adapter's is unclear).
      const gpu = webgpuGpu(app.renderer.gpu.adapter?.info ?? null, offscreenWebglRendererName);
      this._gpuRendererName = gpu.name;
      this._gpuVendor = gpu.vendor;
      this._gpuClass = gpu.kind;
      // E-502, E-569: the opaque pass as on WebGL, by the adapter's class and maker.
      this._opaqueOn = opaquePassOn(config.debug?.opaquePass, this._gpuClass, this._gpuVendor);
      debugWorkerLog(`PIXI WORKER: GPU "${this._gpuRendererName}" (${this._gpuClass}), opaque pass ${this._opaqueOn}`);
    } else {
      if (app.renderer.type !== PIXI.RendererType.WEBGL) {
        throw errorPixiTypeMismatch(backend, actualName);
      }
      if (!app.renderer.gl) {
        throw new Error(
          'WeedJS: This scene requested renderer.backend "webgl", but the WebGL context is missing.'
        );
      }
      // E-502: E-448's opaque pass stays off on Intel's integrated and tile-based GPUs, unless debug.opaquePass says.
      this._gpuRendererName = webglRendererName(app.renderer.gl);
      this._gpuClass = gpuClassOf(this._gpuRendererName);
      this._gpuVendor = gpuVendorOf(this._gpuRendererName);
      this._opaqueOn = opaquePassOn(config.debug?.opaquePass, this._gpuClass, this._gpuVendor);
      debugWorkerLog(`PIXI WORKER: GPU "${this._gpuRendererName}" (${this._gpuClass}), opaque pass ${this._opaqueOn}`);
    }

    this._takePresentOwnership();

    // Enable z-index based sorting on the stage
    app.stage.sortableChildren = true;

    // Hook into WebGL context for draw call monitoring and context loss
    this.setupWebGLHooks();

    // A 'resize' while Pixi started (AbstractWorker kept its size): the canvas at that size.
    if (app.renderer.width !== this.canvasWidth || app.renderer.height !== this.canvasHeight) {
      this._applyResize(this.canvasWidth, this.canvasHeight);
    }
    this.reportLog('finished initializing pixi app');
    loadMark('pixi init end');
  }

  /**
   * E-494: the programs the engine made the first time a pass drew, so that its first frames waited for their links (the
   * second frame, 620 ms at Predator crowd 2.5 by night: the G-buffer's and the unshaded passes' over the entities, the
   * lamps' map, its volumes, the UV meshes, the statics scatter), made here instead, where the config says the pass runs,
   * by the calls the passes make: _linkProgramsAhead then links them with the rest, and a pass's first draw finds its
   * program linked (GlProgram.from hands back the program made here; the batches keep the ones they made). WebGL's
   * programs; on WebGPU the statics scatter's pipelines, the one thing made there on first use outside Pixi.
   */
  _makeFirstUsePrograms() {
    const renderer = this.pixiApp.renderer;
    const batch = this.entitiesBatch;
    if (this._useWebGpu) {
      // E-187: the keyed statics scatter's compute pipelines (_scatterStaticsGpu).
      if (batch !== null && batch.keyed && renderer.gpu?.device) this._staticsScatterGpu = createStaticsScatterGpu(renderer.gpu.device);
      return;
    }
    const shaders = this._engineShaders;
    // E-177: the keyed statics scatter's program (_scatterStaticsGl; compiled and linked here, as on its first call).
    if (batch !== null && batch.keyed && renderer.gl) this._staticsScatterGl = createStaticsScatterGl(renderer.gl);
    // DX-GPUDECALS: the landings' programs (gpuParticleLandings.js), which the first call that stays on the floor made:
    // Predator's renderer waited for their link in play.
    if (this.decalsEnabled && this.particleLayers.batches.length > 0) {
      this.decalLandings.landingProgram();
      this.decalLandings.stampProgram();
    }
    // DX-FACES, DX-GBUF, DX-UNSHADED: the light's passes over the entities (_renderFaceMap, _renderUnshaded).
    if (batch !== null && this.lightingEnabled) {
      const maps = this.assets.atlasMapsSource ?? this.lighting.emptyMapsSource();
      const heightScaleY = this._heightScaleY;
      const groundScaleY = this._groundScaleY || 1;
      if (this.lighting.faceRT !== null) {
        // DX-GBUF (plan §6.4): the face map and the ids map in one pass, a render target with both as colour targets.
        if (this.lighting.faceIdsRT !== null) {
          this.lighting.ensureGbufTarget();
          batch.gbufMesh(heightScaleY, groundScaleY, maps);
          // N-563: and their twins for a repeated texture, drawn once with them in the first frame (lighting.js).
          batch.prepareGbufTwins();
        } else {
          batch.faceMesh(heightScaleY, groundScaleY, maps);
        }
      }
      // Drawn while a sheet or a sprite is unshaded: a sprite can turn so while the game runs.
      if (this.lighting.unshadedComposite !== null && this.lighting.unshadedRT !== null) batch.unshadedPass(heightScaleY, groundScaleY, maps);
    }
    const casters = this.gpuCasterBatch;
    // E-411: the maps' programs over keyed caster rows (E-395), with keyed frames (the only caster rows: DX-ONEPATH 4b):
    // made on first use, they linked after the first frame (93 and 100 ms of Predator light3d's start).
    if (casters && shaders.shadowVert && shaders.sunMapFrag && batch !== null && batch.keyed) {
      // DX-SHADOW3D: the sun's map's cards (_drawSunMap).
      if (this._sunMapOn) this.shadowMaps.sunMapKeyedProgram();
      // DX-SHADOW3D (F7): the lamps' map's cards (lampMap.js draw).
      if (this._lampMapOn) this.lampMap.keyedProgram();
    }
    // E-453: a MESH layer's UV meshes (_ensureMeshUvBatch: one program for every layer's batch, the first layer's name);
    // DX-SHADOW3D: a sun-projected layer's volumes in the sun's map and the lamps' (_drawVolumesInSunMap,
    // lampMap.js _drawVolumes), E-508: the lamps' cache's copy.
    const uvLayers = this.customLayers.list.filter((cl) => (cl.uvVertCapacity | 0) > 0 && (cl.uvIndexCapacity | 0) >= 3);
    if (uvLayers.length > 0 && shaders.meshUvFillVert && shaders.meshUvFillFrag) {
      meshUvFillProgram(false, shaders, `mesh-uv-${uvLayers[0].layerId}`);
      if (casters && uvLayers.some((cl) => cl.sunProjected)) {
        if (this._sunMapOn) this.shadowMaps.sunMapVolumeProgram();
        if (this._lampMapOn) {
          this.lampMap.makeVolumePrograms();
          if (this._lampCacheOn) this.lampMap.cacheCopyProgram();
        }
      }
    }
  }

  /**
   * SST-7 step 3 (E-495): on WebGPU, the render pipelines of the passes every frame draws, built here with
   * createRenderPipelineAsync (Pixi's PipelineSystem.weedPipelineAhead, scripts/buildPixi.mjs) under the keys Pixi's draws
   * look them up by, instead of by Pixi's createRenderPipeline in the first frames (Dawn compiles each on the GPU process's
   * thread, and the frames wait): the entities' batch in each of its programs (plain, indexed) on the canvas, the halos'
   * batch where it is added over them, the light pass into its target. The worker reports ready once they are built.
   */
  async _buildPipelinesAhead() {
    const renderer = this.pixiApp.renderer;
    const pipelines = renderer.pipeline;
    if (!this._useWebGpu || typeof pipelines?.weedPipelineAhead !== 'function') return;
    const builds = [];
    /** The pipeline of a draw of `geometry` by `program` in `state` into `surface`. */
    const build = (geometry, program, state, surface) => {
      const target = renderer.renderTarget.getRenderTarget(surface);
      // As a pass's start makes it (GpuRenderTargetAdaptor.startRenderPass): the depth is part of the pipeline's key.
      if ((target.stencil || target.depth) && !target.depthStencilAttachment) target.ensureDepthStencilTexture();
      const built = pipelines.weedPipelineAhead(geometry, program, state, undefined, target);
      if (built !== null) builds.push(built);
    };
    const ahead = (mesh, shader, geometry, surface, blendMode) => {
      if (!mesh || !shader?.gpuProgram || !geometry || !surface) return;
      // Pixi's mesh pipe sets the state's blend mode from the mesh's (its parents' where it inherits) at each draw.
      mesh.state.blendMode = blendMode;
      build(geometry, shader.gpuProgram, mesh.state, surface);
    };
    const canvas = renderer.view?.renderTarget ?? null;
    const glowOnCanvas = this._lightGlowAdd && this.spriteGlowMesh !== null && this.spriteGlowMesh.parent === this.pixiApp.stage;
    for (const batch of [this.entitiesBatch, glowOnCanvas ? this.entitiesGlowBatch : null]) {
      if (batch === null || !batch.mesh) continue;
      const blendMode = drawnBlendMode(batch.mesh);
      const variants = batch.drawVariants();
      for (let i = 0; i < variants.length; i++) ahead(batch.mesh, variants[i].shader, variants[i].geometry, canvas, blendMode);
      // E-569: the frames with the opaque pass: its programs (unblended, writing depth) and the batch's own testing it.
      const opaque = this._opaqueOn ? batch.opaqueVariants() : [];
      for (let i = 0; i < opaque.length; i++) {
        const v = opaque[i];
        if (!canvas || !v.shader?.gpuProgram) continue;
        if (v.state.blend) v.state.blendMode = blendMode;
        build(v.geometry, v.shader.gpuProgram, v.state, canvas);
      }
    }
    this.particleLayers.buildPipelinesAhead(ahead, canvas, this.lighting.lightingRT);
    // E-660: the decals' draws: the tiles on the canvas, and into the pages the erases, the ring's stamps and, with a GPU
    // particle layer that leaves decals, the landings' (their pass into a ring's landing table, their stamp lists). The
    // pages and the tables are made as the first decal and the first call that stays need them: stand-ins of their
    // formats, released once the builds are asked for.
    if (this.decalsEnabled && canvas) {
      const landings = this.particleLayers.batches.some((batch) => batch.decals);
      this.decalPages.buildPipelinesAhead(build, canvas, drawnBlendMode(this.decalTileContainer), (page) => {
        this.decalStamps.buildPipelinesAhead(build, page);
        if (landings) this.decalLandings.buildPipelinesAhead(build, page);
      });
    }
    // The light pass draws its mesh as the render's root (normal blending) into its target.
    if (this.lighting.lightingMesh && this.lighting.lightingRT) {
      ahead(this.lighting.lightingMesh, this.lighting.lightingMesh.shader, this.lighting.lightingMesh.geometry, this.lighting.lightingRT, 'normal');
    }
    try {
      await Promise.all(builds);
    } catch (error) {
      console.warn('WeedJS: a render pipeline built ahead failed; Pixi makes it when it first draws with it', error);
    }
  }

  /**
   * E-475, SST-1: start the links of the programs made so far (GlProgram.weedMade), without waiting; a program already
   * started or linked is left as it is. _linkProgramsAhead starts the rest and waits for all of them.
   */
  _startLinksAhead() {
    const shaders = this._useWebGpu ? null : this.pixiApp?.renderer?.shader;
    if (!shaders || typeof shaders.weedLinkAhead !== 'function') return;
    const made = this._madePrograms;
    for (let i = 0; i < made.length; i++) shaders.weedLinkAhead(made[i]);
  }

  /**
   * SST-1: the engine shaders this backend's passes read, fetched at boot (a bundle's come embedded in the boot message).
   * N-303 CR-14: the additive variant is made from its base as it arrives (shaderVariants.js).
   */
  _fetchEngineShaders() {
    const sh = (this._engineShaders = {});
    if (this._useWebGpu) return fetchShadersInto(sh, ENGINE_SHADERS_WGSL);
    return fetchShadersInto(sh, ENGINE_SHADERS_GLSL).then(() => {
      sh.spriteFragAdd = additiveFragGlsl(sh.spriteFrag);
    });
  }

  /**
   * Initialize the PIXI renderer with provided data: what needs the assets and the shared buffers, once boot is done
   * (SST-1).
   */
  async initialize(data) {
    if (this._bootPromise == null) throw new Error("WeedJS: the renderer got 'init' without 'boot' (its canvas comes with boot)");
    await this._bootPromise;
    if (this._bootError !== null) {
      this.reportError('PIXI Initialization Failed', this._bootError);
      return;
    }
    // N-256 PW-2: the steps, in this order (each one's doc says what it makes).
    this._reportGpuInfo();
    await this._fetchParticleShaders(data);
    this._readRendererConfig(data);
    this._bindRendererViews(data);
    this._loadAssets(data);
    this._initDecals(data);
    this._initRenderQueue(data);
    this._initCastedShadows(data);
    await this._bindKernels(data);
    this._initEntitiesLayer();
    this._initLighting(data);
    this._initSun();
    await this._initLayersAndPrograms(data);
  }

  /**
   * N-256 PW-2, initialize's step: DX-IGPUWARN: the GPU the page got to the scene, and a manual step's ticker stopped.
   */
  _reportGpuInfo() {
    // DX-IGPUWARN: the GPU the page got, to the scene (scene.gpu) before this worker reports ready.
    self.postMessage({
      msg: 'gpuInfo',
      backend: this._useWebGpu ? 'webgpu' : 'webgl',
      name: this._gpuRendererName,
      vendor: this._gpuVendor,
      kind: this._gpuClass,
    });
    if (this.config?.manualStep && this.pixiApp.ticker) {
      this.pixiApp.ticker.autoStart = false;
      this.pixiApp.ticker.stop();
    }
  }

  /**
   * N-256 PW-2, initialize's step: GPU particle layers (LAYER_KIND.PARTICLES): their shaders, fetched only in a
   * scene that has one.
   */
  async _fetchParticleShaders(data) {
    if (!data.gpuParticles?.layers?.length) return;
    const sh = this._engineShaders;
    await fetchShadersInto(sh, this._useWebGpu ? PARTICLE_SHADERS_WGSL : PARTICLE_SHADERS_GLSL);
    if (!this._useWebGpu) sh.gpuParticleFragAdd = additiveFragGlsl(sh.gpuParticleFrag);
    if (this.atlasScaleMode === 'nearest') applyParticleSnap(sh, this._useWebGpu, this.pixelSnapCorners);
    loadMark('particle shaders fetched');
  }

  /**
   * N-256 PW-2, initialize's step: the stats buffer, the canvas and world sizes, and the renderer, pre-render and
   * lighting settings this worker reads.
   */
  _readRendererConfig(data) {
    // Initialize stats buffer for writing metrics
    if (data.buffers.rendererStats) {
      this.stats = createStatsWriter(data.buffers.rendererStats, RENDERER_STATS);
      debugWorkerLog('PIXI WORKER: Stats buffer initialized');
    }

    // DX-AUTOQUALITY: a new scene starts at level 0; its levels are laid out at its first frame.
    this.renderQuality.reset();

    // Store viewport and world dimensions from config
    this.worldWidth = data.config.worldWidth;
    this.worldHeight = data.config.worldHeight;
    this.canvasWidth = data.config.canvasWidth;
    this.canvasHeight = data.config.canvasHeight;
    // The canvas came with boot at the page's size then; the page's size now, if it changed since.
    const renderer = this.pixiApp.renderer;
    if (renderer.width !== this.canvasWidth || renderer.height !== this.canvasHeight) {
      this._applyResize(this.canvasWidth, this.canvasHeight);
    }
    this._presentingFlag = data.presentingFlag || null;

    // Read renderer-specific configuration
    const rendererConfig = this.config.renderer || {};
    this._ySortMode = rendererConfig.ySort;
    this._ySort = ySortEnabled(this._ySortMode);
    const preCfg = this.config.preRender || {};
    this._queueBackpressure = this.config.debug?.preRenderBackpressure !== false;
    const spritePipe = resolveSpritePipeline({
      ySort: this._ySortMode,
      packGpuSprites: preCfg.packGpuSprites,
      sortSprites: preCfg.sortSprites,
    });
    this._packGpuSpritesOn = spritePipe.packGpuSprites;
    this._sortSpritesOn = spritePipe.sortSprites;
    // The halos sorted among the entities ('sorted', the default) or added over everything ('add'). OL-1: any other value
    // (the old 'sprite' among them) warns and draws as 'add'.
    const lightGlow = this.config.lighting?.lightGlow ?? LIGHTING_DEFAULTS.lightGlow;
    if (lightGlow !== 'add' && lightGlow !== 'sorted') {
      console.warn(`WeedJS: lighting.lightGlow is 'add' or 'sorted', not ${JSON.stringify(lightGlow)}: the halos are added over everything`);
    }
    this._lightGlowAdd = lightGlow !== 'sorted';

    // mipmaps, atlasScaleMode and N-271's pixel snap: read at boot, before any program or atlas source was made.

  }

  /**
   * N-256 PW-2, initialize's step: the mesh pose lists and the decoration and light counts from the shared
   * buffers.
   */
  _bindRendererViews(data) {
    // Note: Component arrays are automatically initialized by AbstractWorker.initializeAllComponents()
    // This includes Transform, RigidBody, SpriteRenderer, and all custom components

    const meshPoses = data.buffers.meshPoseLists;
    if (meshPoses && meshPoses.length === 2) {
      const cap = data.buffers.meshPoseCapacity | 0;
      const n = this.globalEntityCount | 0;
      this._meshPoseLists = [bindMeshPoseList(meshPoses[0], cap), bindMeshPoseList(meshPoses[1], cap)];
      this._meshQueueStamp = new Int32Array(n);
      this._meshQueuePose = new Float32Array(n * MESH_POSE_FLOATS);
    }
    const lightPoses = data.buffers.lightPoseLists;
    if (lightPoses && lightPoses.length === 2) {
      const cap = data.buffers.lightPoseCapacity | 0;
      const n = this.globalEntityCount | 0;
      this._lightPoseLists = [bindMeshPoseList(lightPoses[0], cap), bindMeshPoseList(lightPoses[1], cap)];
      this._lightQueueStamp = new Int32Array(n);
      this._lightQueuePose = new Float32Array(n * MESH_POSE_FLOATS);
    }
    // DX-GPUDECO (C2): the parents' lists, taken with their queue frame as the mesh poses are.
    const parentPoses = data.buffers.parentPoseLists;
    if (parentPoses && parentPoses.length === 2) {
      const cap = data.buffers.parentPoseCapacity | 0;
      this._parentPoseLists = [bindParentPoseList(parentPoses[0], cap), bindParentPoseList(parentPoses[1], cap)];
    }
    // Note: DecorationComponent is automatically initialized by AbstractWorker.initializeCommonBuffers()
    this.maxDecorations = data.maxDecorations || 0;
    if (data.buffers.componentData.DecorationComponent && this.maxDecorations > 0) {
      debugWorkerLog(
        `PIXI WORKER: DecorationComponent initialized for ${this.maxDecorations} decorations`
      );
    }

    // Note: LightEmitter is automatically initialized by AbstractWorker.initializeAllComponents()
    if (data.buffers.componentData.LightEmitter) {
      debugWorkerLog(
        `PIXI WORKER: LightEmitter component initialized (${this.globalEntityCount} slots)`
      );
    }
  }

  /**
   * N-256 PW-2, initialize's step: the sheets' registry and the assets (src/render/pixi/assets.js): the atlas, the
   * tilesets, on the GPU.
   */
  _loadAssets(data) {
    if (data.spritesheetMetadata) SpriteSheetRegistry.deserialize(data.spritesheetMetadata);
    this.assets.loadAtlas(data.atlasPictures);
    this.reportLog('finished loading the atlas');
    loadMark('spritesheets');

    // Load tileset textures (tile data comes from TileMap SAB via AbstractWorker)
    this.assets.loadTilesetBitmaps(data.tilesetBitmaps, data.tilesetNormalPages);
    this.reportLog('finished loading tileset textures');
    // DX-FLOORNORMALS: the tiling and static layers' floor pictures' normal pages.
    this.assets.loadFloorPictures(data.floorPictures);
    // SST-7: on the GPU now, while the programs link, not at the first frame that draws them.
    this.assets.uploadAssetTextures();
    loadMark('textures uploaded');
  }

  /**
   * N-256 PW-2, initialize's step: the decals (DX-GPUDECALS): the grid's numbers, the tile draw's container, the pages
   * (made as stamps need them), the stamp pass over the ring AbstractWorker bound, and the landings.
   */
  _initDecals(data) {
    const decals = data.decals;
    if (!decals || !decals.enabled) return;
    this.decalsEnabled = true;
    this.decalsTileSize = decals.tileSize;
    this.decalsTilePixelSize = decals.tilePixelSize;
    this.decalsResolution = decals.resolution;
    this.decalsTilesX = decals.tilesX;
    this.decalsTilesY = decals.tilesY;
    this.decalsTotalTiles = decals.totalTiles;
    this.decalsMaxMegabytes = Number.isFinite(decals.maxMegabytes) && decals.maxMegabytes > 0 ? decals.maxMegabytes : 0;
    // E-175: a render group, so the camera moving it each frame moves the group's transform, not every tile's. It is
    // drawn between the background and the entities.
    this.decalTileContainer = new PIXI.Container({ isRenderGroup: true });
    this._registerLayerDisplayObject('decals', this.decalTileContainer);
    this.decalPages.create();
    this.decalStamps.create();
    this.pixiApp.stage.addChild(this.decalTileContainer);
    debugWorkerLog(
      `PIXI WORKER: decals on the GPU - ${this.decalsTilesX}×${this.decalsTilesY} tiles (${this.decalsTileSize}px world, ${this.decalsTilePixelSize}px texels @ ${this.decalsResolution}x)`
    );
  }

  /**
   * N-256 PW-2, initialize's step: the double-buffered render queue's views, the GPU queues' and the entity texture
   * lookup.
   */
  _initRenderQueue(data) {
    // ========================================
    // RENDER QUEUE SYSTEM - Initialize (DOUBLE BUFFERED)
    // ========================================
    if (data.renderQueue && data.renderQueue.dataA && data.renderQueue.dataB) {
      debugWorkerLog('PIXI WORKER: Initializing double-buffered render queue system...');
      this.renderQueueEnabled = true;
      this.renderQueueMaxItems = data.renderQueue.maxItems;

      // Initialize sync buffer
      this.renderQueueSync = new Int32Array(data.renderQueue.sync);
      this.lastReadFrame = -1;

      const maxItems = this.renderQueueMaxItems;

      // Create typed array views for BOTH buffers (must match RenderQueueLayout / Scene alloc)
      const bufferSABs = [data.renderQueue.dataA, data.renderQueue.dataB];
      const bufferBytes = [data.renderQueue.dataAByte | 0, data.renderQueue.dataBByte | 0];
      const cameraSABs = [data.renderQueue.cameraA || null, data.renderQueue.cameraB || null];

      for (let bufIdx = 0; bufIdx < 2; bufIdx++) {
        const views = createRenderQueueViews(bufferSABs[bufIdx], maxItems, bufferBytes[bufIdx]);
        this.renderQueueBuffers[bufIdx] = views;
        this._sortKeyU32ByBuf[bufIdx] = views.sortKeyU32;
        const camViews = createRenderQueueCameraViews(cameraSABs[bufIdx]);
        this.renderQueueCameraBuffers[bufIdx] = camViews ? camViews.camera : null;
        this.renderQueuePoseReadyBuffers[bufIdx] = camViews ? camViews.poseReady : null;
        this.renderQueueStampBuffers[bufIdx] = camViews ? camViews.stamp : null;
        this.renderQueueAnimClockBuffers[bufIdx] = camViews ? camViews.animClock : null;
        this.renderQueueParticleClockBuffers[bufIdx] = camViews && camViews.particleClock ? camViews.particleClock : EMPTY_F64;
      }

      // Set initial read buffer (frame 0 uses buffer 0)
      this._setReadBuffer(0);

      if (data.gpuQueue && data.gpuQueue.dataA && data.gpuQueue.dataB && data.gpuQueue.caps) {
        const caps = data.gpuQueue.caps;
        this.gpuQueueBuffers = [
          createGpuQueueViews(data.gpuQueue.dataA, caps, data.gpuQueue.dataAByte | 0),
          createGpuQueueViews(data.gpuQueue.dataB, caps, data.gpuQueue.dataBByte | 0),
        ];
        this._gpuQueueRead = this.gpuQueueBuffers[0];
        // LW-3: the light slots the shadow rows come in (with shadows; the empty slot names the caps, which the lamps'
        // map plans by, and is read until the first publish).
        this._lightEmpty = emptyLightSlotViews(caps);
        const at = data.renderQueueLayout ? data.renderQueueLayout.lightSlots || null : null;
        const memory = data.renderQueueMemory || null;
        this._lightSlotViews = at !== null && memory !== null
          ? [createLightSlotViews(memory.buffer, caps, at.aByte), createLightSlotViews(memory.buffer, caps, at.bByte)]
          : [this._lightEmpty, this._lightEmpty];
        this._lightState = at !== null && memory !== null
          ? new Int32Array(memory.buffer, at.stateByte, LIGHT_STATE_WORDS)
          : new Int32Array(LIGHT_STATE_WORDS);
        this._lightRead = this._lightEmpty;
        // LW-7: the copy of a slot given back, sized as the slots' stamp lights.
        this._lightKept = keptLightSlotViews(caps);
        this._lightTaken = 0;
        this._lightRowsFrame = 0;
        this._lightRowsAge = 0;
        this._lightMapsSerial = -1;
        this._lightMapFrames = 0;
        this._lightRowsOld = 0;
        debugWorkerLog(`PIXI WORKER: GPU queues ready (sprites ${caps.maxSprites}, stamp ${caps.maxStamp})`);
      }

      // Entity texture lookup buffer (separate SAB)
      // Maps entityIndex -> last computed globalTextureId for shadow system
      if (data.renderQueue.entityTextureData) {
        this.entityLastTextureId = new Uint32Array(
          data.renderQueue.entityTextureData,
          data.renderQueue.entityTextureByte | 0,
          this.globalEntityCount
        );
      }

      debugWorkerLog(`PIXI WORKER: Double-buffered render queue initialized (max ${maxItems} items)`);
    } else {
      debugWorkerLog('PIXI WORKER: Render queue NOT enabled');
    }
  }

  /** N-256 PW-2, initialize's step: the casted shadows system, over the render queue's memory. */
  _initCastedShadows(data) {
    // ========================================
    // CASTED SHADOWS SYSTEM - Initialize
    // ========================================
    this._renderQueueMemory = data.renderQueueMemory || null;
    this.createCastedShadowsSystem(data);
  }

  /** N-256 PW-2, initialize's step: the worker's kernels, bound together (SST-2). */
  async _bindKernels(data) {
    // The worker's kernels, which do not depend on each other, bound together (SST-2): the entity batch's pack and sort,
    // the MESH layers' corners (initializeCustomLayers takes this bind). loadMark: each bind's 'kernel' marks come from
    // wasmKernel.js.
    await Promise.all([
      this.renderQueueEnabled ? this._bindPixiGpuPack(data) : null,
      this.renderQueueEnabled ? this._bindPainterRadix(data) : null,
      this.meshLayers.bindMemory(data),
    ]);
    loadMark('kernels bound');
  }

  /**
   * N-256 PW-2, initialize's step: the entities' instanced batch and its layer (with its opaque, depth and glow
   * meshes).
   */
  _initEntitiesLayer() {
    // ENTITIES always render through the instanced Mesh (no ParticleContainer path)
    if (this.renderQueueEnabled) {
      this.createEntitiesInstancedBatch(this.renderQueueMaxItems);
      this._entitiesRoot = new Container();
      this._entitiesRoot.label = 'entities-root';
      // E-448: the batch's opaque pass right before it.
      if (this.entitiesBatch.opaqueHost !== null) this._entitiesRoot.addChild(this.entitiesBatch.opaqueHost);
      this._entitiesRoot.addChild(this.spriteMesh);
      // DX-DEPTH (F5 v2): with pixel depth, the batch's edge pass right after its opaque one; DX-FACEDEPTH: its vertex-depth
      // opaque program right before.
      this._placeDepthMeshes();
      // N-299: the entities' stencil mark after their colour draws (lightEdges.js), where they write no depth.
      if (this.entitiesBatch.markHost !== null) this._entitiesRoot.addChild(this.entitiesBatch.markHost);
      this._registerLayerDisplayObject('entities', this._entitiesRoot);
      this.pixiApp.stage.addChild(this._entitiesRoot);
      if (this.spriteGlowMesh) {
        const glowRes = this.glowLayer.resolution();
        if (glowRes < 1) {
          this.glowLayer.createTarget(glowRes);
        } else {
          this._registerLayerDisplayObject('lightGlows', this.spriteGlowMesh);
          this.pixiApp.stage.addChild(this.spriteGlowMesh);
        }
        if (!this._lightGlowAdd) this.spriteGlowMesh.visible = false;
      }
      const order = this._ySort ? 'painter' : 'emit order';
      const glow = this._lightGlowAdd ? 'glow ADD' : 'glow in entity list';
      debugWorkerLog(`PIXI WORKER: ENTITIES layer using instanced sprite mesh (${order}, ${glow})`);
    }
  }

  /**
   * N-256 PW-2, initialize's step: the lighting system: its settings, the shadow maps' modes, the lights' slots and its
   * splats.
   */
  _initLighting(data) {
    // ========================================
    // LIGHTING SYSTEM - Initialize
    // ========================================
    const lightingConfig = this.config.lighting || {};
    if (lightingConfig.enabled && data.buffers.componentData.LightEmitter) {
      this.lightingEnabled = true;
      this._groundScaleY = cameraFloorScaleY(this.config);
      this._groundInvScaleY = 1 / this._groundScaleY;
      // LW-6: the lights in view are this worker's own list ([count, entity...], lighting.maxLights of them).
      const listCap = Math.max(1, lightingConfig.maxLights | 0);
      this._visibleLights.bind({
        cap: listCap,
        query: [LightEmitter],
        cullingRatio: this.config.preRender?.cullingRatio ?? PRE_RENDER_DEFAULTS.cullingRatio,
        warnLabel: '[RENDERER]',
      });
      this.lighting.visibleLightsData = new Uint32Array(listCap + 1);
      this.lightingResolution = lightingConfig.resolution || 1.0;
      this._configLightingResolution = this.lightingResolution;
      // DX-BARRIOS: a px of height rises the camera's heightScaleY; faces have no switch: the light pass reads the face map
      // with maps or a shadow map (below), or once a decoration carries a normal (_useFaces).
      this._heightScaleY = cameraHeightScaleY(this.config);
      this._facesWatch = true;
      this._facesOn = DecorationPool.facesInUse();
      // E-531: with shadows on, the sun's and the lamps' shadows come from their shadow maps, each light's term alone
      // (WebGL and WebGPU): the one way (the classic shadows' layer is gone).
      const shadowsOn = !!(data.shadows && data.shadows.enabled);
      if (shadowsOn) this._sunMapOn = true;
      // DX-SELFSHADOW: faces and sprites with maps shade themselves from the sun (screen-space steps over the face map).
      if (lightingConfig.selfShadow === true) this._selfShadowOn = true;
      // E-423: its walk, fixed steps or every cell the ray crosses; anything else takes the default and says so once.
      this._selfShadowMarch = selfShadowMarchOf(lightingConfig);
      // DX-PIXELSHADOW: each world pixel lit whole, the maps read with one tap (lighting.pixelArt).
      this._pixelArtLight = lightingConfig.pixelArt === true;
      // lighting.shadowSamples: a number outside its range is clamped, anything else
      // not a number takes the default, and either says so once.
      this._shadowSamples = shadowSamplesOf(lightingConfig);
      if (lightingConfig.shadowSamples !== undefined && lightingConfig.shadowSamples !== this._shadowSamples) {
        console.warn(`WeedJS: lighting.shadowSamples is a whole number from 1 to ${SHADOW_SAMPLES_MAX}, not ${JSON.stringify(lightingConfig.shadowSamples)}: the shadows take ${this._shadowSamples}`);
      }
      // DX-SHADOW3D (F7), E-531: a map a lamp, each lamp's own light alone.
      if (shadowsOn) {
        this._lampMapOn = true;
        // N-196: 'auto' (the default) sizes the tile by the casting lamps' reach and lighting.shadowResolution.
        const tile = lightingConfig.lampShadowTile;
        this._lampTileAuto = tile === undefined || tile === null || tile === 'auto';
        // E-551: a fixed tile in whole steps of LAMP_RECT_UNIT (16 texels), as a tile's rect is carried (lampRectCode).
        this._lampTileSize = this._lampTileAuto ? 256 : Math.ceil(Math.max(32, Math.min(1024, (tile | 0) || 256)) / 16) * 16;
      }
      // DX-MAPS: a sprite with height and normal maps is lit as the surface they say, through the faces' pass. DX-GBUF: so
      // is every entity's in the shadow maps' modes (a card standing on its foot, plan §5.4): the maps keep their highest
      // caster's entity, and a caster's own shadow never paints its own sprite.
      if (this.assets.atlasMapsSource !== null || this._sunMapOn || this._lampMapOn) this._facesOn = true;
      // DX-FLOORNORMALS: a floor layer brings maps (a tilemap's normalMap or heightMap, a tiling or static layer's, a shader
      // floor's normalFragment): the floor normal target and the face map it is read through, where what is lit as the
      // floor but stands on it (a sprite, a decoration's foot) writes its cover code. No switch.
      if (floorBringsMaps(this.assets.tilemaps, data.layerData?.metadata, this.assets.floorPictures)) {
        this.lighting.floorNormals.on = true;
        this._facesOn = true;
        if (this.entitiesBatch) this.entitiesBatch.floorCoverOn = true;
      }
      // OL-4: walls (lighting.walls) read by this pass: the lighting worker's rows and their texture, and the G-buffer, since a
      // wall's own pixels are told by their entity's id.
      const wallRows = data.visibilityPolygons;
      if (wallRows && wallRows.enabled && wallRows.rowsA && wallRows.rowsB) {
        this.lighting.initWallRows(wallRows);
        this._facesOn = true;
      }
      // baseAmbient is the night/minimum light level (when sun is down)
      this.baseAmbient = lightingConfig.baseAmbient !== undefined ? lightingConfig.baseAmbient : 0.05;
      // Scene.init resolved it (sceneSharedBuffers.js resolveMaxLights): a whole number, 1 or more.
      this.maxLights = lightingConfig.maxLights;
      const lightSlots = Math.max(1, this.maxLights | 0);
      this.lighting.visibleLightsAll = new Array(lightSlots);
      for (let i = 0; i < lightSlots; i++) {
        this.lighting.visibleLightsAll[i] = { entityId: 0, distSq: 0 };
      }
      this.maxShadowCastingLights =
        lightingConfig.maxShadowCastingLights !== undefined
          ? lightingConfig.maxShadowCastingLights
          : LIGHTING_DEFAULTS.maxShadowCastingLights;
      this.liquidFunMaxCount = data.liquidFunMaxCount | 0;

      // Create lighting mesh (full-screen quad with multiply blend)
      // Shadows are now sprites, not in shader
      this.lighting.createLightingSystem();
      this.lighting.createLiquidFunLightSplat(this.liquidFunMaxCount);

      debugWorkerLog(
        `PIXI WORKER: Lighting system enabled (baseAmbient: ${this.baseAmbient}, maxLights: ${this.maxLights}, shadowLights: ${this.maxShadowCastingLights}, resolution: ${this.lightingResolution}, shadowResolution: ${this.shadowResolution})`
      );
    }
  }

  /**
   * N-256 PW-2, initialize's step: the sun's switch, from the Sun static class (AbstractWorker.initializeCommonBuffers
   * bound it).
   */
  _initSun() {
    // ========================================
    // SUN SYSTEM - Initialize
    // ========================================
    // Note: Sun static class is initialized by AbstractWorker.initializeCommonBuffers()
    if (Sun.isInitialized) {
      this.sunEnabled = Sun.enabled;
      debugWorkerLog(`PIXI WORKER: Sun system initialized (enabled: ${this.sunEnabled})`);
    }
  }

  /**
   * N-256 PW-2, initialize's step: the custom layers, the layers' map, then every program made, linked and built before
   * ready.
   */
  async _initLayersAndPrograms(data) {
    // Debug visualization is handled by DebugUI on the page thread
    // This removes ~400 lines of debug rendering code from pixi_worker

    // Entity / decoration / bullet sprites come from the render queue
    // (see updateSpritesFromRenderQueue); no per-slot sprite arrays in this worker.

    // ========================================
    // CUSTOM LAYER RENDERING INFRASTRUCTURE
    // ========================================
    await this.customLayers.initialize(data, true);

    // ========================================
    // LAYER REFERENCES MAP - For debug UI control
    // ========================================
    this.buildLayerRefsMap();
    loadMark('custom layers');

    this._makeFirstUsePrograms();
    loadMark('first-use programs');
    await this._linkProgramsAhead();
    loadMark('programs linked');
    await this._buildPipelinesAhead();
    loadMark('pipelines built');

    debugWorkerLog('PIXI WORKER: Initialization complete, waiting for start signal...');
    debugWorkerLog(
      `PIXI WORKER: Instanced rendering ready (entities: ${this.globalEntityCount} slots, decorations: ${this.maxDecorations} slots)`
    );

    // Note: Game loop will start when "start" message is received from Scene
  }

  // ========================================
  // CUSTOM LAYER SYSTEM
  // ========================================

  /**
   * Standard fullscreen quad vertex shader for post-processing meshes.
   * Maps NDC quad to UV space so the fragment shader can sample a RenderTexture.
   */
  /**
   * Build a map of layer name -> PIXI display object for debug UI control
   * Called after all layers are initialized
   */
  buildLayerRefsMap() {
    for (let i = 0; i < this.scenery.layers.length; i++) {
      const s = this.scenery.layers[i];
      const name = Layer.getName(i);
      if (s?.displayObject && name) this._registerLayerDisplayObject(name, s.displayObject);
    }
    if (this.decalTileContainer) this._registerLayerDisplayObject('decals', this.decalTileContainer);
    if (this._entitiesRoot) {
      this._registerLayerDisplayObject('entities', this._entitiesRoot);
    } else if (this.spriteMesh) {
      this._registerLayerDisplayObject('entities', this.spriteMesh);
    }
    if (this.glowLayer.sprite !== null) {
      this._registerLayerDisplayObject('lightGlows', this.glowLayer.sprite);
    } else if (this.spriteGlowMesh) {
      this._registerLayerDisplayObject('lightGlows', this.spriteGlowMesh);
      if (!this._lightGlowAdd) this.spriteGlowMesh.visible = false;
    }
    if (this.lighting.lightEdges !== null) this._registerLayerDisplayObject('lighting', this.lighting.lightEdges.host);
    else if (this.lighting.lightingDisplaySprite) this._registerLayerDisplayObject('lighting', this.lighting.lightingDisplaySprite);
    else if (this.lighting.lightingMesh) this._registerLayerDisplayObject('lighting', this.lighting.lightingMesh);
    for (let i = 0; i < this.customLayers.list.length; i++) {
      const cl = this.customLayers.list[i];
      // E-504: a cached worldRect layer is its holder (the stage mesh and the target's sprite, one of them shown), not
      // the sprite: the layer's visibility, applied every frame, would show the sprite under the mesh drawn on the stage.
      const displayObject = cl.worldHolder || cl.displaySprite || cl.shaderMesh || cl.batch?.mesh || cl.fillBatch?.mesh;
      if (!displayObject) continue;
      this._registerLayerDisplayObject(cl.layerName, displayObject, this.customLayers.forcesContainerBlend(cl, displayObject));
    }
    this._syncLayerRefsFromRuntime();

    const layerNames = Object.keys(this.layerRefs);
    debugWorkerLog(
      `PIXI WORKER: Layer refs map built (${layerNames.length} layers: ${layerNames.join(', ')})`
    );
  }

  /**
   * SST-9: the scene ended and the page keeps this worker (its modules, Pixi's included, evaluated once). Pixi's
   * application goes whole, as a terminated worker's did: its renderer loses the WebGL context (Pixi's GlContextSystem
   * destroy) or destroys the WebGPU device, so every texture, target, buffer and program the scene made on the GPU goes
   * with it; the stage's objects are destroyed, their textures left to the sources a module keeps (atlasPages.js's
   * white page). The next scene's boot brings a new canvas and makes a new application on it. The twin page's format,
   * which only a scene with an atlas sets, goes back to its default.
   */
  async releaseSceneResources() {
    const app = this.pixiApp;
    // First: the context's lost and restored listeners (_watchGlContext) and the device's lost handler see no
    // application, so its loss here is not reported to the page as the GPU's.
    this.pixiApp = null;
    PIXI.GlProgram.weedMade = null;
    setTwinFormat(undefined);
    // DX-GPUDECALS: the pages, the page table, the stamps' and the landings' buffers and targets, while the renderer
    // that made them is still there.
    this.decalLandings.destroy();
    this.decalStamps.destroy();
    this.decalPages.destroy();
    if (app !== null) app.destroy(false, { children: true });
  }

  createCastedShadowsSystem(data) {
    if (data.shadows && data.shadows.enabled) {
      this.shadowsEnabled = true;
      this.shadowMaps.create();
    }
  }
}

// Create singleton instance and setup message handler
self.pixiRenderer = new PixiRenderer(self);
