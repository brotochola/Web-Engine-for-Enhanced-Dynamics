// Scene.js - Scene management with workers and entity pools
// Handles workers, SharedArrayBuffers, entity registration, and scene lifecycle
// GameEngine owns canvas / page lifecycle; Scene owns the running world.

import { noteEntityType } from './entityTypes.js';
import { cameraFloorScaleY, resolveCamera } from '../util/cameraView.js';
import { GameObject, emptyInstanceTable } from './gameObject.js';
import { SceneCore, SCENE_SEND_MSG } from './sceneCore.js';
import { liveSceneConfig } from './sceneConfig.js';
import { resolveAtlasMipmapFilter } from './rendererControl.js';
import { popEntity } from '../util/atomicFreeList.js';
import { Messages } from './messages.js';
import { resolveForceProcessOnLogicWorker } from '../util/logicOwner.js';
import { Transform } from '../components/transform.js';
import { RigidBody } from '../components/rigidBody.js';
import { Collider } from '../components/collider.js';
import { bindBox2dHotFields, bindWeedPoseFields, createWeedPosePayload, initWeedPoseDefaults } from '../box2d/box2dHotFields.js';
import { Box2d } from './box2d.js';
import { Decal } from './decal.js';
import { LiquidFun } from './liquidFun.js';
import { bindCommandRing } from '../box2d/box2dCommandRing.js';
import { bindQueryAabbSab } from '../box2d/box2dQueryAabb.js';
import { bindOverlapCircleSab } from '../box2d/box2dOverlapCircle.js';
import { bindRayCastSab } from '../box2d/box2dRayCast.js';
import { bindCastRayAllSab } from '../box2d/box2dCastRayAll.js';
import { bindLiquidFunQuerySab } from '../box2d/liquidFunQuery.js';
import { bindLiquidFunExtractSab } from '../box2d/liquidFunExtract.js';
import { bindLiquidFunUserDataListSab } from '../box2d/liquidFunUserDataList.js';
import { bindMovedBodies } from '../box2d/box2dMovedBodies.js';
import { defaultContactRingCapacity } from '../box2d/physicsConfig.js';
import { SpriteRenderer } from '../components/spriteRenderer.js';
import { MeshRenderer } from '../components/meshRenderer.js';
import { AdobeAnimComponent } from '../components/adobeAnimComponent.js';
import { LpcAnimComponent } from '../components/lpcAnimComponent.js';
import { ParticleComponent } from '../components/particleComponent.js';
import { DecorationComponent } from '../components/decorationComponent.js';
import { BulletComponent } from '../components/bulletComponent.js';
import { DecorationPool } from './decorationPool.js';
import { BulletPool } from './bulletPool.js';
import { ShadowCaster } from '../components/shadowCaster.js';
import { VolumeShadowCaster } from '../components/volumeShadowCaster.js';
import { DirectionalSprite } from '../components/directionalSprite.js';
import { buildDirectionTable } from './spriteDirections.js';
import { FlashComponent } from '../components/flashComponent.js';
import { LightEmitter } from '../components/lightEmitter.js';
import { LightOccluder } from '../components/lightOccluder.js';
import { CameraInOutListener } from '../components/cameraInOutListener.js';
import { CollisionListener } from '../components/collisionListener.js';
import { JointBreakListener } from '../components/jointBreakListener.js';
import { Grab } from '../components/grab.js';
import { SpriteSheetRegistry, pieceAnimationNames } from './spriteSheetRegistry.js';
import { COLUMN_ANIMATION_INDEX_MAX, assertColumnAnimations } from './atlas/frameIds.js';
import { frameTextureIds } from './atlas/atlasFrames.js';
import { artFloorRatio, foreignArtFloor, sheetArtFloor, sheetCastsSolid, sheetStandsOnContact } from '../render/frameBase.js';
import { AdobeAnimRegistry } from './adobeAnimRegistry.js';
import { AdobeAnimCompiler } from '../util/adobeAnimCompiler.js';
import {
  setupWorkerCommunication,
  seededRandom,
  loadEntityScripts,
  collectAllComponentsFromClasses,
  initializeComponentViews,
  exposeComponentsGlobally,
  exposeEntityClassesGlobally,
  urlToPath,
  usableCanvasSize,
} from '../util/utils.js';
import { DebugFlags } from './debug/debugFlags.js';
import { Mouse } from './mouse.js';
import { Gamepad } from './gamepad.js';
import Keyboard from './keyboard.js';
import { dropPausedPresses } from './pausedInput.js';
import { Flash } from './flash.js';
import { BigAtlasInspector } from './bigAtlasInspector.js';
import { startAssetWorker } from './assetWorkerClient.js';
import { loadBakedAtlas } from './atlas/bakedAtlas.js';
import { loadPackedAtlas } from './atlas/packedAtlas.js';
import { loadTilemaps } from './tileMapLoad.js';
import { loadFloorPictures } from './floorPictureLoad.js';
import { buildTextureMetadata } from './atlas/textureMetadata.js';
import { Camera } from './camera.js';
import { Time, simClockStepMs } from './timeScale.js';
import { Tween } from './tween.js';
import {
  buildMemoryUsageSummary,
  buildSceneMemoryUsageReport,
  getSharedBufferSize as getSharedBufferSizeFromBuffers,
} from '../util/sceneBufferMemory.js';
import {
  createSceneSharedBuffers, lightsWanted, resolveMaxLights, sceneEntitySlots, staticsRowsNeeded, teardownSceneSharedState,
} from '../util/sceneSharedBuffers.js';
import { assertSceneLoadLimits } from '../util/sceneLoadLimits.js';
import { bindEntityIdWidth, resolveEntityIdWidth, declaredEntityCount, EntityIdArray } from '../util/entityIdWidth.js';
import {
  bootSceneWorkers, createSceneWorkers, emitTexturesBeforeMemory, keyedSunPoolBeforeMemory, reserveBox2dBlock,
} from '../util/sceneWorkerBootstrap.js';
import { loadMark, takeLoadMarks } from '../util/loadMarks.js';
import { loadSceneFiles } from '../util/sceneFiles.js';
import {
  bindFrameClock,
  publishFrame,
  stampStep,
  readPhaseSample,
  frameClockSlot,
  TIME_ORIGIN,
} from '../util/frameClock.js';
import { addFrame, bindFrameTotals } from '../util/frameTotals.js';
import { Query } from './query.js';
import { GrabSystem } from './grabSystem.js';
import {
  SCENE_DEFAULTS,
  PHYSICS_DEFAULTS,
  SPATIAL_DEFAULTS,
  WASM_DEFAULTS,
  SELF_SHADOW_MARCHES,
  PARTICLE_DEFAULTS,
  DECORATION_DEFAULTS,
  BULLET_DEFAULTS,
  TWEEN_DEFAULTS,
  LOGIC_DEFAULTS,
  RENDERER_DEFAULTS,
  PRE_RENDER_DEFAULTS,
  AUDIO_DEFAULTS,
  LIGHTING_DEFAULTS,
  unshadedGlowsOf,
  LAYER_KIND,
  VOLUME_LAYER,
  VOLUME_LAYER_Z,
  NAVIGATION_DEFAULTS,
  DEBUG_DEFAULTS,
  SUN_DEFAULTS,
  ASSETS_DEFAULTS,
  DEFAULT_LAYERS,
} from '../util/configDefaults.js';
import { setVerboseWorkers, debugWorkerLog } from '../util/debugLog.js';
import { Sun } from './sun.js';
import { sceneParams } from './sceneParams.js';
import { Layer } from './layer.js';
import { TileMap } from './tileMap.js';
import {
  computeBufferSize as computeRenderQueueBufferSize,
  createRenderQueueCameraViews,
  readQueueCamera,
} from '../render/renderQueueLayout.js';
import { NavGrid } from './navGrid.js';
import { Grid } from './grid.js';
import { Ray } from './ray.js';
import { DebugDraw } from './debug/debugDraw.js';
import {
  RENDERER_STATS,
  PARTICLE_STATS,
  PHYSICS_STATS,
  SPATIAL_STATS,
  LOGIC_STATS,
  PRE_RENDER_STATS,
  CUSTOM_STATS,
} from '../util/workersUtils.js';
import { CustomWorker } from './customWorker.js';
import { parseCustomWorkers } from './customWorkerRoutes.js';
import { ParticleEmitter } from './particleEmitter.js';
import { Joint } from './joint.js';
import { SoundManager } from './soundManager.js';
import { SharedResource } from './sharedResource.js';
import { Decoration } from './decoration.js';
import {
  assertSceneRendererConfig,
  assertLoadedShadersCompatible,
  collectComputeAssetNames,
  errorShaderFetchFailed,
  resolveShaderPath,
  shaderFragmentKey,
  shaderSourceLf,
  resolveSpritePipeline,
  resolveDefaultRendererBackend,
  textureSideMax,
  normalizeRendererBackend,
  RENDERER_BACKEND_WEBGPU,
} from '../render/rendererBackend.js';
import { gpuLimitsForScene, probeGpuLimits } from '../render/gpuLimits.js';
import { lookPassesOf } from '../render/lookPassConfig.js';
import { isXyOnlySpawnConfig, namedCloneError, postableSpawnConfig, ringCarriesSpawnConfig } from '../util/createSpawnBatch.js';
import { warnMissingListenerTags } from '../util/listenerTags.js';
import { definesHook } from './entityHooks.js';
import { unknownConfigKeys, unknownConfigKeyText } from '../util/configKeys.js';
import { warnOnce } from '../util/dxWarn.js';
import { ErrorReporter } from '../util/errorReport.js';
import { fetchAssetJson, fetchAssetRead } from '../util/fetchAsset.js';
import { decodeLpc } from './lpcFile.js';
import { lpcPieceAsset, pieceSheetJson } from './animationClips.js';
import { sharePieceTables } from './pieceTables.js';
import { duplicateEntityClassText, warnEntityClassMistakes } from '../util/classGuards.js';
import { darkLightingText, smallWorldText } from '../util/sceneGuards.js';
import { checkFirstInstance, setDevChecks } from './debug/devChecks.js';
import { sharedArrayBufferMissing } from '../util/crossOriginIsolation.js';
import { reportPoolExhausted, droppedSpawns } from '../util/poolExhaustion.js';
import {
  isSpawnCommandRingBound,
  tryPushDespawn,
  tryPushSpawn,
} from '../util/spawnCommandRing.js';

/** The main thread's frame ends for stampStep (N-158: in a Float64Array, not as arguments). */
const MAIN_STAMP = new Float64Array(2);
/** A worker's step with no time passed (_drawPausedStart): nothing moves. Above 0, which a step reads as a usual frame. */
const NO_TIME_MS = 1e-6;

/** `wasm` keys a scene set that are not switches, already warned about (once per key per page). */
const warnedWasmKeys = new Set();

/**
 * CR-22: the config sections whose defaults are a plain shallow merge (the scene's keys over these), in the order
 * _applyConfigDefaults has always merged them. Physics merges on its own (its gravity comes from the top level).
 */
const SECTION_DEFAULTS = [
  ['spatial', SPATIAL_DEFAULTS],
  ['wasm', WASM_DEFAULTS],
  ['particle', PARTICLE_DEFAULTS],
  ['decoration', DECORATION_DEFAULTS],
  ['bullet', BULLET_DEFAULTS],
  ['tween', TWEEN_DEFAULTS],
  ['audio', AUDIO_DEFAULTS],
  ['assets', ASSETS_DEFAULTS],
  ['logic', LOGIC_DEFAULTS],
  ['renderer', RENDERER_DEFAULTS],
  ['preRender', PRE_RENDER_DEFAULTS],
  ['lighting', LIGHTING_DEFAULTS],
  ['navigation', NAVIGATION_DEFAULTS],
  ['debug', DEBUG_DEFAULTS],
];

/** DX-IGPUWARN: the integrated GPU's warning, said once a page. */
let warnedIntegratedGpu = false;

/**
 * N-508: what a scene class declares as its config: its own static config or its nearest parent's, never SceneCore's
 * `config` getter (the running scene's).
 * @param {Function} SceneClass
 * @returns {object}
 */
function declaredSceneConfig(SceneClass) {
  for (let C = SceneClass; C && C !== SceneCore; C = Object.getPrototypeOf(C)) {
    if (Object.hasOwn(C, 'config')) return C.config;
  }
  return {};
}

/**
 * N-523: an `assets.LpcCharacters` entry, `{ url, excludedActions? }`, checked: its url and the actions not to load
 * (none when left out). Anything else throws, naming the character.
 * @param {string} assetName
 * @param {unknown} entry
 * @returns {{ url: string, excludedActions: string[] }}
 */
function lpcCharacterEntry(assetName, entry) {
  const shape = `{ url: '/path/${assetName}.lpc', excludedActions: ['action', ...] } (excludedActions optional)`;
  if (entry === null || typeof entry !== 'object' || typeof entry.url !== 'string') {
    throw new Error(`assets.LpcCharacters.${assetName} must be ${shape}, got ${JSON.stringify(entry)}`);
  }
  const excluded = entry.excludedActions ?? [];
  if (!Array.isArray(excluded) || excluded.some((a) => typeof a !== 'string')) {
    throw new Error(`assets.LpcCharacters.${assetName}.excludedActions must be an array of action names, got ${JSON.stringify(excluded)}`);
  }
  return { url: entry.url, excludedActions: excluded };
}

/**
 * N-519: an .lpc character's maps for the atlas's twin page, in the shape a sheet's loaded maps take
 * (atlasBuild.js loadSpritesheet): its normal map alone. The .lpc's normals are the card's (x along the piece, y up it, z
 * towards the camera), the frame's camera space a sheet's normal map holds; each layer's turn and flip turn them where
 * the G-buffer writes them. `key` is the file, so two entries of one file share the twin's rectangles.
 * @param {ImageBitmap} normalImg
 * @param {string} url the character's file
 */
function lpcNormalMaps(normalImg, url) {
  return { heightImg: null, normalImg, reliefImg: null, maxHeight: 0, key: JSON.stringify(['lpc', url]), heightScale: 1 };
}

// DX-MESSAGES MSG-4: SceneCore holds what a scene class needs on every thread (Scene.send); the bundle's workers have
// only it.
class Scene extends SceneCore {
  /** Steps onLoadProgress reports, in boot order (the asset ones overlap). */
  static LOAD_STEPS = Object.freeze([
    'audio', 'scripts', 'buffers', 'adobe', 'atlas', 'tilemaps',
    'flowfields', 'files', 'shaders', 'sounds', 'workers', 'world',
  ]);

  // Worker index constants for FrameRate SharedArrayBuffer
  // Spatial workers use indices 0..N-1 (N = numberOfSpatialWorkers).
  // Other roles offset by numberOfSpatialWorkers.
  static WORKER_INDICES = {
    SPATIAL_START: 0, // First spatial worker index
    // Dynamic indices (calculated at runtime):
    // PHYSICS: numberOfSpatialWorkers
    // RENDERER: numberOfSpatialWorkers + 1
    // PARTICLE: numberOfSpatialWorkers + 2
    // LOGIC_START: numberOfSpatialWorkers + 3
    // PRE_RENDER_START: numberOfSpatialWorkers + 3 + numberOfLogicWorkers
  };

  // Static declarations - override these in subclasses (static config too: Scene.config itself is the running scene's,
  // SceneCore's getter)
  static assets = {};
  static audios = [];
  static entities = []; // [[EntityClass, poolSize], ...]
  static sharedResources = []; // [[SharedResourceClass, schema], ...]
  static queries = []; // [[ComponentClass, ...], ...] custom active queries to precompute

  constructor(game) {
    super();
    this.game = game; // Reference to GameEngine orchestrator
    this.loadedTextures = null;
    /**
     * DX-FLOORNORMALS: the floor maps of the tiling and static layers that bring them, by layer name (floorPictureLoad.js):
     * the texture they are twins of and its normal page (null: they did not load, the layer is left out).
     */
    this.loadedFloorPictures = {};
    /** Absolute scene module href for workers. Set by GameEngine.loadScene. */
    this.sceneScriptUrl = null;
    /**
     * What game.loadScene(url, { data }) passed (level number, player choice, …);
     * null when nothing. Also the argument of preload / create / createNewGame.
     * Main thread only: entities get what they need through spawnConfig or a SharedResource.
     */
    this.data = null;
    /** Load steps finished so far (onLoadProgress). */
    this._loadStepsDone = 0;
    /** loadScene's { onProgress }, set by GameEngine; null when none. */
    this._onProgressOption = null;
    /**
     * SST-0: the load waterfall's marks, flat [name, wall ms, …] lists: the page's (`main`) and each worker's by its
     * name, posted with its ready message (Pixi's again after its first drawn frame). tests/bench/loadWaterfall.mjs.
     */
    this._loadMarks = { main: [], workers: {} };

    // Merge static config with any runtime config
    this.config = { ...declaredSceneConfig(this.constructor) };
    /**
     * N-508: the resolved config itself once the workers have it, when this.config becomes its live view for game code
     * (sceneConfig.js); null until then. The engine's own writes after the start go here (a resize, physics updates).
     */
    this._rawConfig = null;
    this.imageUrls = { ...this.constructor.assets };
    /**
     * The Adobe Animate assets init fetched and compiled (prepareAdobeAnimateAssets), until the shared buffers that size
     * their tables are made and the workers' init takes them.
     */
    this._preparedAdobeAssets = null;
    /** Whether the assets are installed (sceneWorkerBootstrap.js installSceneAssets: once a load). */
    this._assetsInstalled = false;
    /**
     * DX-ONEPATH decision 1: the words the scene's direction tables take in pre-render's sun frames' pool, -1 until the
     * atlas is in (sceneWorkerBootstrap.js keyedSunPoolBeforeMemory, for a render-queue memory of the engine's own).
     */
    this._keyedSunPoolWords = -1;
    /**
     * DX-ONEPATH decision 2: the bytes of the emit's texture tables (wasmMemoryMap.js emitTextureTablesLayout), -1 until the
     * atlas is in (sceneWorkerBootstrap.js emitTexturesBeforeMemory, for a render-queue memory of the engine's own).
     */
    this._emitTextureBytes = -1;
    /** The renderer's GPU limits (gpuLimits.js), asked in init only for a scene that needs more than the portable ones; null: not asked. */
    this.gpuLimits = null;
    /** SST-4: the asset loads init started at its top (_startAssetLoads), until preloadAssets takes them; null else. */
    this._assetLoads = null;
    this.audioUrls = this.constructor.audios || [];
    this.loadedAudioNames = [];
    /**
     * N-312: the scene's own files (`static assets = { files }`) by name, as each entry reads it (an ArrayBuffer, a
     * string or parsed JSON), fetched with the other assets: filled before preload().
     */
    this.files = {};

    this.state = {
      pause: false,
    };
    /** Whether the page's last frame was a paused one. */
    this._framePaused = false;
    /** Whether the game runs once the save reading the stopped world ends (pause and resume say it meanwhile), or null. */
    this._runsAfterSave = null;

    // Apply all default config values
    this._applyConfigDefaults();
    this._applyVolumeConfig();
    // The id width before any pool registers ('auto': from every entity the scene declares), written back so
    // the shared buffers and every worker bind the same one.
    this.config.entityIdWidth = resolveEntityIdWidth(
      this.config,
      declaredEntityCount(this.constructor.entities, this.config.lighting?.maxFlashes),
    );
    bindEntityIdWidth(this.config.entityIdWidth);

    this.seed = this.config.seed;
    this.rng = seededRandom(this.seed, 'main');
    // Make seeded random available globally for entity code
    globalThis.rng = this.rng;

    // State
    this.keyboard = {};
    // Mouse is accessed via Mouse static class (writes directly to SharedArrayBuffer)
    this.camera = {
      zoom: 1,
      x: 0,
      y: 0,
      rotation: 0,
      canvasWidth: 0,
      canvasHeight: 0,
    };
    /** Render-queue camera views bound by _drawnCameraViews(). */
    this._drawnCam = null;
    /** Game-code errors from workers: key → { phase, className, entityIndex, message, counts: Map<worker, n> }. */
    this._entityErrors = new Map();
    /** @type {ErrorReporter | null} made by the first throw of update() */
    this._errorReporter = null;
    /** True when a registered type defines onMessage or onTweenEnd (its record rides them): the inboxes exist. */
    this._needsMessageInboxes = false;
    /** DX-MESSAGES: a registered type defines onMessage, so send and sendFast deliver (and send's ports exist). */
    this._messageListeners = false;
    this._entityErrorsDismissed = false;
    /** Pending pauseAndSettle barrier: { id, left, resolve }. */
    this._barrier = null;
    this._barrierSeq = 0;

    /** @type {object|null} Last box2dReady payload (HEAP sab + channelOffsets) */
    this.box2dHotFields = null;
    /** @type {object|null} Weed pose SAB when physics.enabled === false (5 float channels). */
    this.weedPose = null;
    /** W26: the decal memory (decalMemory.js) when the tiles live in one, else null. */
    this.decalMemory = null;
    /** Phase 4: the block of Box2D's memory the render-queue regions live in ({ memory, byte, bytes }), or null. */
    this.box2dBlock = null;

    // Workers
    this.workers = {
      spatialWorkers: [], // Multiple spatial workers for parallel neighbor detection
      logicWorkers: [],
      physics: null,
      renderer: null,
      particle: null,
      preRenderWorkers: [],
      // DX-CUSTOMWORKER: the game's own workers (static customWorkers), a copy each, in declaration order.
      customWorkers: [],
    };

    // Query system for component-based entity filtering (owned by Query facade)
    Query.reset();

    this.pendingPhysicsUpdates = [];

    const scene = this;
    this.physics = new Proxy(this.config.physics, {
      get(target, prop) {
        return target[prop];
      },
      set(target, prop, value) {
        target[prop] = value;
        scene.updatePhysicsConfig({ [prop]: value });
        return true;
      },
    });

    this._stepSeq = 0;
    this._stepWaiters = new Map();
    /** SST-15: the physics prime the start waits for ({ id, resolve }), and its sequence. */
    this._primeWaiter = null;
    this._primeSeq = 0;
    /** SST-21: the spatial workers' prime round the start waits for ({ id, left, resolve }), and its sequence. */
    this._spatialPrimeWaiter = null;
    this._spatialPrimeSeq = 0;

    // create()/createNewGame() spawns: see _flushCreateSpawns.
    this._spawnBatchOpen = true;
    this._createSpawnExtras = [];
    this._createLogic0Spawns = 0;
    /** Logic workers (≥ 1) sent pinned spawns by message during create(). */
    this._createOwnerSpawns = new Set();
    this._pendingSpawnBatch = null;
    /** Classes already told they are not in this scene (Enemy.spawn on the page). */
    this._warnedNotInScene = new Set();

    // Worker synchronization
    /** True until startAllWorkers (in a manualStep scene, always): the workers are paused already. */
    this._workersWait = true;
    this.workerReadyStates = {
      physics: false,
      renderer: false,
    };
    // Store worker counts for use throughout constructor
    this.numberOfSpatialWorkers = this.config.spatial.numberOfSpatialWorkers;
    for (let i = 0; i < this.numberOfSpatialWorkers; i++) {
      this.workerReadyStates[`spatial${i}`] = false;
    }
    const numberOfLogicWorkers = this.config.logic.numberOfLogicWorkers;
    for (let i = 0; i < numberOfLogicWorkers; i++) {
      this.workerReadyStates[`logic${i}`] = false;
    }
    // DX-CUSTOMWORKER: the scene's static customWorkers, checked at load. Each copy is a worker named after its class and
    // copy (WeatherWorker0, RoutingWorker1); the performance panel titles its row WeatherWorker, RoutingWorker #1.
    this.customWorkerRows = parseCustomWorkers(this.constructor.customWorkers, CustomWorker, this.constructor.name);
    this.customWorkerCopies = [];
    this.customWorkerRowNames = [];
    for (const row of this.customWorkerRows) {
      for (let c = 0; c < row.count; c++) {
        const workerName = `${row.name}${c}`;
        this.customWorkerCopies.push({ row, copy: c, workerName });
        this.customWorkerRowNames.push(row.count > 1 ? `${row.name} #${c}` : row.name);
        this.workerReadyStates[workerName] = false;
      }
    }
    // Particle worker always runs - it handles particles, decals, navigation, derived properties
    this.workerReadyStates.particle = false;

    this.workerReadyStates.preRender = false;

    this.totalWorkers =
      3 +
      this.numberOfSpatialWorkers +
      numberOfLogicWorkers +
      1 +
      this.customWorkerCopies.length;

    // Boot only: false skips box2dWasm.js. Hot loops bind pose once and do not re-read this.
    this._physicsEnabled = this.config.physics.enabled !== false;
    Box2d.physicsWorkerAbsent = !this._physicsEnabled;
    if (!this._physicsEnabled) {
      delete this.workerReadyStates.physics;
      this.totalWorkers -= 1;
    }

    // Shared buffers
    this.buffers = {
      neighborData: null,
      activeEntitiesData: null, // Active entity list for spatial worker load balancing
      inputData: null,
      cameraData: null,
      clockData: null,
      poolExhaustionData: null,
      messageInboxes: null,
      messageSpawnGen: null,
      tweenData: null,
      debugData: null,
      debugDrawData: null, // Debug draw ring buffer (DebugDraw API)
      frameRateData: null, // Real-time FPS tracking per worker
      componentData: {
        Transform: null,
        RigidBody: null,
        Collider: null,
        SpriteRenderer: null,
        MeshRenderer: null,
      },
      // Byte offsets of the components whose buffer is a region of a shared memory (E-112); 0 when absent.
      componentDataByte: {},
      // Spatial grid buffers (for raycasting)
      gridEntities: null,
      gridCounts: null,
      // Worker stat buffers (strided SharedArrayBuffers for detailed metrics)
      rendererStats: null,
      particleStats: null,
      physicsStats: null,
      spatialStats: null,
      logicStats: null,
      // DX-CUSTOMWORKER: a stride per custom worker copy (CUSTOM_STATS), and its unfinished-message counters.
      customStats: null,
      customWorkerCounters: null,
      // Query system SABs (for component-based entity queries)
      queryResults: null,
      queryVersion: null,
      bodyDirtyFlags: null,
      bodyDirtyWords: null,
      bodyGeneration: null,
      bodyGenEpoch: null,
    };

    // Component type ID tracking (similar to entityType)
    this.nextComponentId = 0;

    // Always-dense cores + zero-size markers (listeners + Grab).
    // Optional SoA (Adobe/Light/Shadow/Flash/Occluder) enter componentPools
    // only via entity registration or ensureOptionalComponentPools().
    this.componentPools = {
      Transform: { ComponentClass: Transform },
      RigidBody: { ComponentClass: RigidBody },
      Collider: { ComponentClass: Collider },
      SpriteRenderer: { ComponentClass: SpriteRenderer },
      MeshRenderer: { ComponentClass: MeshRenderer },
      CameraInOutListener: { ComponentClass: CameraInOutListener },
      CollisionListener: { ComponentClass: CollisionListener },
      JointBreakListener: { ComponentClass: JointBreakListener },
      Grab: { ComponentClass: Grab },
    };

    // Assign componentId IDs to always-seeded components
    Transform.componentId = this.nextComponentId++;
    RigidBody.componentId = this.nextComponentId++;
    Collider.componentId = this.nextComponentId++;
    SpriteRenderer.componentId = this.nextComponentId++;
    MeshRenderer.componentId = this.nextComponentId++;
    CameraInOutListener.componentId = this.nextComponentId++;
    CollisionListener.componentId = this.nextComponentId++;
    JointBreakListener.componentId = this.nextComponentId++;
    Grab.componentId = this.nextComponentId++;
    // Clear stale IDs/views from a previous scene (realloc only if pooled again)
    AdobeAnimComponent.componentId = null;
    AdobeAnimComponent.clearArrays();
    LpcAnimComponent.componentId = null;
    LpcAnimComponent.clearArrays();
    LightEmitter.componentId = null;
    LightEmitter.clearArrays();
    ShadowCaster.componentId = null;
    ShadowCaster.clearArrays();
    // Workers set it from their init message; a page may call shadowCaster.setSprite({ frame }) too.
    VolumeShadowCaster.componentId = null;
    VolumeShadowCaster.clearArrays();
    VolumeShadowCaster.defaultFloorScaleY = cameraFloorScaleY(this.config);
    DirectionalSprite.componentId = null;
    DirectionalSprite.clearArrays();
    FlashComponent.componentId = null;
    FlashComponent.clearArrays();
    LightOccluder.componentId = null;
    LightOccluder.clearArrays();

    // Typed array views
    this.views = {
      input: null,
      camera: null,
      frameRate: null,
    };

    // Main thread FPS tracking
    this.mainFPS = 0;
    this.mainStepMs = 0; // Wall ms for updateInternal this frame (same role as worker STEP_MS)
    this.mainFPSFrameCount = 60;
    this.mainFrameTimes = new Array(this.mainFPSFrameCount).fill(16.67);
    this.mainFrameTimeIndex = 0;
    this.mainFrameTimesSum = 16.67 * this.mainFPSFrameCount;
    this.mainFPSReportInterval = 30;
    this.mainFrameNumber = 0;
    this.audioMetrics = SoundManager.createMetrics();

    // Worker stats (populated by worker messages, read by DebugUI)
    this.workerStats = {
      spatial: [], // Array for multiple spatial workers
      logic: [], // Array for multiple logic workers
      physics: { fps: 0, active: 0 },
      renderer: {
        fps: 0,
        drawCalls: 0,
        visibleEntities: 0,
        visibleParticles: 0,
      },
      particle: { fps: 0, active: 0, total: 0 },
    };
    // Initialize spatial worker stats
    for (let i = 0; i < this.numberOfSpatialWorkers; i++) {
      this.workerStats.spatial.push({ fps: 0, active: 0 });
    }
    // Initialize logic worker stats
    for (let i = 0; i < this.numberOfLogicWorkers; i++) {
      this.workerStats.logic.push({ fps: 0, active: 0 });
    }

    // Canvas owned by GameEngine (`game.canvas`)
    this.canvas = game.canvas;

    // Entity registration
    this.registeredClasses = [];
    this.totalEntityCount = 0;
    this.grabByType = [];
    this._anyGrabType = false;
    this._anyCollisionListener = false;
    this._anyDeriveSpeed = false;

    // Key mapping for input buffer
    this.keyMap = {};
    let keyIndex = 0;

    // Letters a-z
    for (let i = 0; i < 26; i++) {
      this.keyMap[String.fromCharCode(97 + i)] = keyIndex++;
    }

    // Numbers 0-9
    for (let i = 0; i < 10; i++) {
      this.keyMap[String.fromCharCode(48 + i)] = keyIndex++;
    }

    // Special keys
    this.keyMap[' '] = keyIndex++;
    this.keyMap['enter'] = keyIndex++;
    this.keyMap['escape'] = keyIndex++;
    this.keyMap['tab'] = keyIndex++;
    this.keyMap['backspace'] = keyIndex++;
    this.keyMap['delete'] = keyIndex++;
    this.keyMap['shift'] = keyIndex++;
    this.keyMap['control'] = keyIndex++;
    this.keyMap['alt'] = keyIndex++;
    this.keyMap['meta'] = keyIndex++;

    // Arrow keys
    this.keyMap['arrowup'] = keyIndex++;
    this.keyMap['arrowdown'] = keyIndex++;
    this.keyMap['arrowleft'] = keyIndex++;
    this.keyMap['arrowright'] = keyIndex++;

    // Function keys F1-F12
    for (let i = 1; i <= 12; i++) {
      this.keyMap[`f${i}`] = keyIndex++;
    }

    // Punctuation
    const punctuation = ['-', '=', '[', ']', '\\', ';', "'", ',', '.', '/', '`'];
    punctuation.forEach((char) => {
      this.keyMap[char] = keyIndex++;
    });

    // Page keys, after the rest so every other key keeps its index (the landing page's chapters read pageup and pagedown).
    for (const name of ['pageup', 'pagedown', 'home', 'end']) {
      this.keyMap[name] = keyIndex++;
    }

    this.inputBufferSize = keyIndex;

    // H-01. `updateKeyboardBuffer` walked `Object.entries(this.keyMap)` on every
    // key event, which allocates the outer array plus one two-element array per
    // key - 75 arrays for a 74-key map. keyMap is built once here and never
    // mutated afterwards, so the flattened pair list is built once too.
    //
    // Both halves come out of ONE Object.entries pass, deliberately. Building
    // them separately with Object.keys and Object.values looks equivalent and is
    // not: the digit keys '0'..'9' are canonical numeric strings, so V8 orders
    // them as array indices - numerically, and BEFORE the letter keys. So
    // Object.values(keyMap) does not line up index-for-index with
    // Object.keys(keyMap), and pairing them would write each key's held state
    // into another key's slot. One entries pass cannot disagree with itself.
    const flat = flattenKeyMap(this.keyMap);
    this._keyNames = flat.names;
    this._keyIndices = flat.indices;

    // Frame timing
    this.lastFrameTime = performance.now();
    this.updateRate = 1000 / 60;
    this.animationFrameId = null; // Store RAF ID so we can cancel it
    // E-219: the frame chain (Int32Array, null without one): main adds one at [1] once a frame's inputs are in.
    this._inputChain = null;
    // DX-IGPUWARN: the GPU the browser gave the page ({ backend, name, vendor, kind }, gpuClass.js), from the renderer worker
    // before it reports ready, so it is set by preload() and create(); null before.
    this.gpu = null;

    // Every worker is ready, or one failed before it was (_workerFailed). init awaits it last: a failure before that is
    // no unhandled rejection.
    this.readyPromise = new Promise((resolve, reject) => {
      this.resolveReady = resolve;
      this._rejectReady = reject;
    });
    this.readyPromise.catch(() => {});

    // Auto-register Flash if lighting is enabled
    const maxFlashes = this.config.lighting.maxFlashes;
    if (maxFlashes > 0) {
      this.registerEntityClass(Flash, maxFlashes);
      Flash.initialize(maxFlashes);
    }

    // Register entities from static declaration
    for (const [EntityClass, poolSize] of this.constructor.entities) {
      this.registerEntityClass(EntityClass, poolSize);
    }
    // N-478: size physics.contactRingCapacity from the scene's body pools and contact listeners when unset or 'auto'.
    if (this.config.physics.contactRingCapacity === 'auto' || this.config.physics.contactRingCapacity == null) {
      let bodyPoolCount = 0;
      for (let i = 0; i < this.registeredClasses.length; i++) {
        const r = this.registeredClasses[i];
        if (r.count > 0 && (r.components.includes(RigidBody) || r.components.includes(Collider))) {
          bodyPoolCount += r.count;
        }
      }
      this.config.physics.contactRingCapacity = defaultContactRingCapacity(bodyPoolCount, this._anyCollisionListener);
    }
    // A hook without its tag never runs, silently: say so once, here.
    warnMissingListenerTags(this.registeredClasses, GameObject);
    // DX-GUARDS C3, C4: a tickInterval that needs staggeredUpdates, an empty tick the workers still call.
    warnEntityClassMistakes(this.registeredClasses, GameObject, this.config);
    for (const r of this.registeredClasses) {
      const onMessage = definesHook(r.class, GameObject, 'onMessage');
      if (onMessage) this._messageListeners = true;
      if (onMessage || definesHook(r.class, GameObject, 'onTweenEnd')) this._needsMessageInboxes = true;
    }

    // Lighting / flash flags may need optional SoA even with no entity listing them yet
    this.ensureOptionalComponentPools();
  }

  /**
   * Add a component class to componentPools (allocates SAB later) and assign componentId if needed.
   * @param {Function} ComponentClass
   */
  _ensureComponentPool(ComponentClass) {
    if (!ComponentClass) return;
    const componentName = ComponentClass.name;
    if (!this.componentPools[componentName]) {
      this.componentPools[componentName] = { ComponentClass };
    }
    // Its own: a component that extends another one reads its parent's id.
    if (!Object.hasOwn(ComponentClass, 'componentId') || typeof ComponentClass.componentId !== 'number') {
      ComponentClass.componentId = this.nextComponentId++;
    }
  }

  /**
   * Ensure optional SoA components are pooled when lighting/flash config requires them.
   * Entity registration already adds comps listed on entity classes.
   */
  ensureOptionalComponentPools() {
    const lighting = this.config?.lighting || {};
    const maxFlashes = lighting.maxFlashes | 0;

    if (lighting.enabled || maxFlashes > 0) {
      this._ensureComponentPool(LightEmitter);
    }
    if (maxFlashes > 0) {
      this._ensureComponentPool(FlashComponent);
    }
    if (lighting.shadows) {
      this._ensureComponentPool(ShadowCaster);
    }
    if (lighting.walls) {
      // OL-4: the walls' columns (shadowCaster.setWall writes them), and the lights the sweep runs for.
      this._ensureComponentPool(LightOccluder);
      this._ensureComponentPool(LightEmitter);
    }
    // DX-CASTER: the ShadowCasters' volumes keep their floor scale in VolumeShadowCaster's one column (no class lists it).
    if (this._volumes > 0) {
      this._ensureComponentPool(VolumeShadowCaster);
    }
  }

  /**
   * DX-VOLUME, DX-CASTER: with config.lighting.maxVolumes above 0 and a class that lists ShadowCaster, the volumes' layer and
   * their share of the mesh arena (maxVolumes × maxVolumeVerts), so shadowCaster.setBox, addLevel and setHull have room. A
   * scene without volumes gets neither: no layer drawn, no arena, no column. config.layers.volumeShadows, if the scene has
   * it, moves the layer. A hull's triangles are at most six indices a vertex.
   */
  _applyVolumeConfig() {
    this._volumes = 0;
    const volumes = this.config.lighting?.maxVolumes | 0;
    if (!(volumes > 0)) return;
    let casters = false;
    for (const entry of this.constructor.entities || []) {
      if (entry[1] > 0 && GameObject._collectComponents(entry[0]).includes(ShadowCaster)) {
        casters = true;
        break;
      }
    }
    if (!casters) return;
    this._volumes = volumes;
    const verts = volumes * (this.config.lighting?.maxVolumeVerts ?? LIGHTING_DEFAULTS.maxVolumeVerts);
    this.config.renderer = {
      ...this.config.renderer,
      maxMeshVerts: (this.config.renderer?.maxMeshVerts | 0) + verts,
      maxMeshIndices: (this.config.renderer?.maxMeshIndices | 0) + verts * 6,
    };
    this.config.layers = {
      ...this.config.layers,
      [VOLUME_LAYER]: {
        zIndex: VOLUME_LAYER_Z,
        ...this.config.layers?.[VOLUME_LAYER],
        kind: LAYER_KIND.MESH,
        sunProjected: true,
        volumeFloor: true,
      },
    };
  }

  /**
   * DX-GUARDS C9: no world size and a canvas bigger than the default world, so the camera cannot zoom out to the
   * canvas. Once the game has set config.canvasWidth/Height (GameEngine.loadScene does, before init).
   */
  _warnSmallWorld() {
    const text = smallWorldText(this.constructor.name, declaredSceneConfig(this.constructor), this.config.canvasWidth, this.config.canvasHeight);
    if (text) warnOnce(this.constructor.name, 'small-world', text);
  }

  /**
   * Register an entity class
   */
  registerEntityClass(EntityClass, count, scriptPath = null) {
    // Auto-detect script path
    if (!scriptPath && EntityClass.scriptUrl) {
      scriptPath = urlToPath(EntityClass.scriptUrl);
    }

    // Auto-detect and register parent classes
    this._autoRegisterParentClasses(EntityClass);

    // Collect components
    const components = GameObject._collectComponents(EntityClass);

    // Check if already registered
    const existing = this.registeredClasses.find(
      (r) => r.class === EntityClass || r.class.name === EntityClass.name
    );
    if (existing) {
      // DX-GUARDS C5: say which mistake it is (a second class of the same name has no pool and cannot spawn).
      warnOnce(EntityClass.name, 'duplicate-entity', duplicateEntityClassText(existing, EntityClass, count, this.registeredClasses));
      return;
    }

    const startIndex = this.totalEntityCount;
    const entityTypeId = this.registeredClasses.length;
    EntityClass.entityType = entityTypeId;
    GameObject.classByType[entityTypeId] = EntityClass;
    noteEntityType(entityTypeId, EntityClass);
    if (EntityClass.deriveSpeed === true) this._anyDeriveSpeed = true;

    // Register custom components and assign componentId IDs
    for (const ComponentClass of components) {
      this._ensureComponentPool(ComponentClass);
      if (ComponentClass === Grab) {
        this.grabByType[entityTypeId] = 1;
        this._anyGrabType = true;
      }
      if (ComponentClass === CollisionListener) {
        this._anyCollisionListener = true;
      }
    }

    this.registeredClasses.push({
      class: EntityClass,
      count: count,
      startIndex: startIndex,
      entityType: entityTypeId,
      scriptPath: scriptPath,
      components: components,
    });

    this.totalEntityCount += count;

    // Auto-initialize static properties (E-540: its instance table, empty until its first instance)
    if (!EntityClass.hasOwnProperty('instances')) {
      EntityClass.instances = emptyInstanceTable();
    }

    EntityClass.startIndex = startIndex;
    EntityClass.poolSize = count;
    EntityClass.endIndex = startIndex + count;

    // Pre-computed typed array of all entity indices for this class
    // Enables zero-allocation iteration: EntityClass.entityIndices.forEach(...)
    EntityClass.entityIndices = new (EntityIdArray())(count);
    for (let i = 0; i < count; i++) {
      EntityClass.entityIndices[i] = startIndex + i;
    }

    GameObject._assignComponentClassMap(EntityClass);
  }

  /**
   * One instance per pool slot on the page, as each logic worker has, so
   * Enemy.spawn, GameObject.get and Enemy.getFirstActiveInstance return entities
   * here too. They read and write the slot's shared data; ticks and hooks run
   * on the logic workers.
   *
   * Frozen: entity code never runs on the page, so a plain field written here
   * (enemy.hp = 2) would reach no tick. It throws instead. Accessors still
   * write (enemy.x, enemy.health.hp, enemy.setTint): they live on the prototype
   * and the component objects.
   */
  _createPageInstances() {
    // The scene's config for every entity of the page, made or not.
    GameObject._bindRealm(this.config, null);
    // E-209: made on a slot's first use (_makePageInstance), not one per pool slot here. E-540: so are the tables,
    // allocated whole by the first instance each holds: a page that makes none (an ECS scene) allocates none.
    GameObject._useInstanceTables(this.totalEntityCount);
    for (let r = 0; r < this.registeredClasses.length; r++) {
      const { class: EntityClass } = this.registeredClasses[r];
      EntityClass.instances = emptyInstanceTable();
      EntityClass._pageChecked = false;
    }
    const scene = this;
    GameObject._makeAt = (index) => Scene.prototype._makePageInstance.call(scene, index);
  }

  /**
   * E-209: the page's frozen instance at `index` on its first use: its class from the registered pools (the page
   * does not wait for a logic worker's Transform), checked once per class (DX-GUARDS E1). Null for an index no pool
   * holds.
   */
  _makePageInstance(index) {
    const made = GameObject.instances[index];
    if (made !== null && made !== undefined) return made;
    for (let r = 0; r < this.registeredClasses.length; r++) {
      const { class: EntityClass, count, startIndex } = this.registeredClasses[r];
      if (index < startIndex || index >= startIndex + count) continue;
      const instance = Object.freeze(new EntityClass(index, this.config, null, { page: true }));
      // DX-GUARDS E1 (debug build): a field that hides an accessor. The class's fields are the same in every
      // thread, so the page's first instance is enough.
      if (!EntityClass._pageChecked) {
        EntityClass._pageChecked = true;
        checkFirstInstance(instance);
      }
      GameObject._classInstanceTable(EntityClass, count)[index - startIndex] = instance;
      GameObject._instanceTable()[index] = instance;
      return instance;
    }
    return null;
  }

  /**
   * Apply default values to all config sections.
   * After this method, all config values are guaranteed to exist with sensible defaults.
   * Access config via this.config.section.property (e.g., this.config.lighting.maxFlashes)
   */
  _applyConfigDefaults() {
    // DX-GUARDS C1: a key the engine does not read does nothing. Name it once, with the key the game may have meant.
    const sceneName = this.constructor.name;
    for (const item of unknownConfigKeys(this.config)) {
      warnOnce(`${sceneName}.config.${item.path}`, 'config-key', unknownConfigKeyText(sceneName, item));
    }
    const userLightingConfig = this.config.lighting || {};

    // Top-level defaults from centralized config
    this.config = {
      ...SCENE_DEFAULTS,
      ...this.config,
    };

    // Physics defaults from centralized config
    this.config.physics = {
      ...PHYSICS_DEFAULTS,
      gravity: this.config.gravity, // Use top-level gravity as default
      ...(this.config.physics || {}),
    };
    // Ensure gravity is synced
    this.config.physics.gravity = this.config.physics.gravity || this.config.gravity;
    this.config.gravity = this.config.physics.gravity;

    // WASM kernel switches (E-76 T7). A key that is not one (a kernel whose JavaScript path has left the engine
    // has no switch) is named once, so a scene that still sets it learns why nothing changed.
    for (const key of Object.keys(this.config.wasm || {})) {
      if (!Object.hasOwn(WASM_DEFAULTS, key) && !warnedWasmKeys.has(key)) {
        warnedWasmKeys.add(key);
        console.warn(`WeedJS: wasm.${key} is not a WASM switch (a kernel without one always runs in WebAssembly); ignored`);
      }
    }

    // Every other section: the scene's keys over the defaults (SECTION_DEFAULTS), then each one's fix-ups below.
    for (const [key, defaults] of SECTION_DEFAULTS) {
      this.config[key] = { ...defaults, ...(this.config[key] || {}) };
    }

    // particle: its decal tile in px
    this.config.particle.decalsTilePixelSize = Math.floor(
      this.config.particle.decalsTileSize * this.config.particle.decalsResolution
    );

    const ma = this.config.decoration.maxAttachedDecorationsPerEntity | 0;
    if (ma > 255) {
      console.warn(`WeedJS: decoration.maxAttachedDecorationsPerEntity is ${ma}; an entity holds at most 255 attached decorations, so the scene uses 255.`);
    }
    this.config.decoration.maxAttachedDecorationsPerEntity = ma < 1 ? 1 : ma > 255 ? 255 : ma;

    this.config.renderer.backend = assertSceneRendererConfig(this.config);
    // E-595: the atlas's mip filter, 'linear' or 'nearest' (null: as atlasScaleMode); anything else throws here, at load.
    this.config.renderer.atlasMipmapFilter = resolveAtlasMipmapFilter(
      this.config.renderer.atlasMipmapFilter,
      this.config.renderer.atlasScaleMode
    );
    // DX-ONEPATH: the values that went are errors, not defaults.
    const interpolation = this.config.preRender.interpolation;
    if (interpolation != null && typeof interpolation !== 'boolean') {
      throw new Error(`WeedJS: config.preRender.interpolation must be true or false. Got ${JSON.stringify(interpolation)}.`);
    }
    const march = this.config.lighting.selfShadowMarch;
    if (march != null && !SELF_SHADOW_MARCHES.includes(march)) {
      throw new Error(
        `WeedJS: config.lighting.selfShadowMarch must be ${SELF_SHADOW_MARCHES.map((m) => `'${m}'`).join(' or ')}. Got ${JSON.stringify(march)}.`
      );
    }

    const spritePipe = resolveSpritePipeline({
      ySort: this.config.renderer.ySort,
      packGpuSprites: this.config.preRender.packGpuSprites,
      sortSprites: this.config.preRender.sortSprites,
    });
    this.config.preRender.packGpuSprites = spritePipe.packGpuSprites;
    this.config.preRender.sortSprites = spritePipe.sortSprites;

    // lighting: sun and dayCycle nested, not shallow-replaced
    const userSun = userLightingConfig.sun || {};
    this.config.lighting.sun = {
      ...SUN_DEFAULTS,
      ...userSun,
      dayCycle: {
        ...SUN_DEFAULTS.dayCycle,
        ...(userSun.dayCycle || {}),
      },
      night: {
        ...SUN_DEFAULTS.night,
        ...(userSun.night || {}),
      },
    };
    // The shadow queue's rows: each casting light draws at most maxShadowsPerLight casters (an output, not a key).
    this.config.lighting.maxShadowSprites =
      this.config.lighting.maxShadowCastingLights * this.config.lighting.maxShadowsPerLight;
    // DX-GUARDS C8: lighting on, the default ambient and no sun: what no light reaches is almost black.
    const dark = darkLightingText(sceneName, declaredSceneConfig(this.constructor));
    if (dark) warnOnce(sceneName, 'dark-lighting', dark);
    // The light on, and shadows asked for: both (the Scene getter shadowsEnabled)
    this.config.lighting.shadows =
      this.config.lighting.enabled && this.config.lighting.shadows !== false;

    // DX-CAMERA: what the camera is, resolved once, every key a number (src/util/cameraView.js). The floor's
    // foreshortening and the px a px of height rises are read from here by lights, cones, faces and volumes.
    const cameraProblems = [];
    this.config.camera = resolveCamera(this.config.camera, cameraProblems);
    for (const text of cameraProblems) warnOnce(`${sceneName}.config.${text}`, 'camera', `${sceneName}.config.${text}`);
    // OL-4 (ONE_LIGHT_PLAN.md): walls (shadowCaster.setWall: the 2D sweep that stops lamps and headlights) are the scene's to
    // ask for, lighting.walls, and the light pass reads what the sweep finds; the camera's pitch no longer picks a light
    // pass. Resolved here, once, for the code that reads lighting.walls (the pools, the buffers, the workers). Any
    // camera: the sweep runs on the world as the screen shows it, where sight lines are straight whatever the floor's scale.
    const walls = this.config.lighting.enabled === true && this.config.lighting.walls === true;
    this.config.lighting.walls = walls;

    // debug: collectDetailedStats is opt-in on the scene; GameEngine({ debug }) does not force it.
    setVerboseWorkers(!!this.config.debug.verboseWorkers);
    setDevChecks(this.config.debug.checks !== false);

    // Layers defaults (custom layers are user-defined, empty by default)
    if (!this.config.layers) {
      this.config.layers = {};
    }
  }

  // ========================================
  // CONFIG CONVENIENCE GETTERS
  // These provide quick access to commonly used config values
  // ========================================

  /** @returns {number} Number of logic workers */
  get numberOfLogicWorkers() {
    return this.config.logic.numberOfLogicWorkers;
  }

  get numberOfPreRenderWorkers() {
    return 1;
  }

  /** @returns {boolean} Whether particles are enabled */
  get hasParticles() {
    return this.config.particle.maxParticles > 0;
  }

  /** @returns {number} Maximum number of particles */
  get maxParticles() {
    return this.config.particle.maxParticles;
  }

  /** @returns {boolean} Whether decorations are enabled */
  get hasDecorations() {
    return this.config.decoration.maxDecorations > 0;
  }

  /** @returns {number} Maximum number of decorations */
  get maxDecorations() {
    return this.config.decoration.maxDecorations;
  }

  /** @returns {boolean} Whether bullets are enabled */
  get hasBullets() {
    return this.config.bullet.maxBullets > 0;
  }

  /** @returns {number} Maximum number of bullets */
  get maxBullets() {
    return this.config.bullet.maxBullets;
  }

  /**
   * @returns {boolean} Whether the particle worker is needed
   * Particle worker handles more than particles: lighting, shadows, flashes, entity visibility
   */
  get needsParticleWorker() {
    return true; // Always run particle worker - it handles lighting, shadows, visibility, etc.
  }

  /** @returns {boolean} Whether shadows are enabled */
  get shadowsEnabled() {
    return this.config.lighting.shadows;
  }

  /** @returns {number} Maximum shadow-casting lights */
  get maxShadowCastingLights() {
    return this.config.lighting.maxShadowCastingLights;
  }

  /** @returns {number} Maximum shadows per light */
  get maxShadowsPerLight() {
    return this.config.lighting.maxShadowsPerLight;
  }

  /** @returns {number} Maximum shadows per entity */
  get maxShadowsPerEntity() {
    return this.config.lighting.maxShadowsPerEntity;
  }

  /** @returns {number} Total maximum shadow sprites */
  get maxShadowSprites() {
    return this.config.lighting.maxShadowSprites;
  }

  /** @returns {boolean} Whether decals are enabled */
  get decalsEnabled() {
    return this.config.particle.decals;
  }

  /** @returns {number} Decal tile size in world units */
  get decalsTileSize() {
    return this.config.particle.decalsTileSize;
  }

  /** @returns {number} Decal resolution multiplier */
  get decalsResolution() {
    return this.config.particle.decalsResolution;
  }

  /** @returns {number} Decal tile pixel size */
  get decalsTilePixelSize() {
    return this.config.particle.decalsTilePixelSize;
  }

  /** @returns {number} Maximum flash effects */
  get maxFlashes() {
    return this.config.lighting.maxFlashes;
  }

  /** @returns {boolean} Whether navigation/pathfinding is enabled */
  get navigationEnabled() {
    return this.config.navigation.enabled;
  }

  _autoRegisterParentClasses(EntityClass) {
    const parentChain = [];
    let current = EntityClass;

    while (current && current !== GameObject) {
      parentChain.unshift(current);
      current = Object.getPrototypeOf(current);
    }

    for (const ParentClass of parentChain) {
      const alreadyRegistered = this.registeredClasses.some(
        (r) => r.class === ParentClass || r.class.name === ParentClass.name
      );

      if (!alreadyRegistered && ParentClass !== EntityClass) {
        const startIndex = this.totalEntityCount;
        const parentComponents = GameObject._collectComponents(ParentClass);

        for (const ComponentClass of parentComponents) {
          this._ensureComponentPool(ComponentClass);
        }

        const entityTypeId = this.registeredClasses.length;
        ParentClass.entityType = entityTypeId;
        GameObject.classByType[entityTypeId] = ParentClass;
        noteEntityType(entityTypeId, ParentClass);
        if (ParentClass.deriveSpeed === true) this._anyDeriveSpeed = true;

        // Auto-detect script path from parent class (for worker script loading)
        const parentScriptPath = ParentClass.scriptUrl ? urlToPath(ParentClass.scriptUrl) : null;

        this.registeredClasses.push({
          class: ParentClass,
          count: 0,
          startIndex: startIndex,
          entityType: entityTypeId,
          scriptPath: parentScriptPath,
          components: parentComponents,
        });

        if (!ParentClass.hasOwnProperty('sharedBuffer')) {
          ParentClass.sharedBuffer = null;
        }
        if (!ParentClass.hasOwnProperty('poolSize')) {
          ParentClass.poolSize = 0;
        }
        if (!ParentClass.hasOwnProperty('instances')) {
          ParentClass.instances = emptyInstanceTable();
        }

        GameObject._assignComponentClassMap(ParentClass);
      }
    }
  }

  // Initialize everything
  async init() {
    loadMark('scene init');
    debugWorkerLog(`🎬 Scene ${this.constructor.name}: Initializing...`);

    // Check SharedArrayBuffer support: on the page too, a blank canvas says nothing
    const isolationError = sharedArrayBufferMissing();
    if (isolationError) {
      if (typeof document !== 'undefined') {
        this._showFatalErrorMessage('page', 'SharedArrayBuffer unavailable', isolationError);
      }
      throw new Error(isolationError);
    }

    // SST-4: every piece of the start that needs nothing from the rest begins here, side by side, and each is awaited
    // where it is consumed; all of it before the start, the sounds included. engine.wasm is compiling already
    // (GameEngine.loadScene, SST-2).
    // SST-1: the engine workers, each booted at once (sceneWorkerBootstrap.js bootSceneWorkers): their own start
    // (modules, game scripts, engine.wasm, the renderer's GPU) runs while this thread loads the assets.
    // DX-BACKENDDEFAULT: renderer.backend unset (null: WebGL, or WebGPU where the scene needs it) decided before the
    // workers start, since the renderer's GPU is theirs.
    if (this.config.renderer.backend === null) {
      this.config.renderer.backend = await resolveDefaultRendererBackend(this.config, this.imageUrls?.shaders || {});
    }
    const workersBooted = bootSceneWorkers(this);
    // Awaited before the init messages; a failure is reported there.
    workersBooted.catch(() => {});

    // N-73: the Adobe Animate assets are fetched and compiled from here, alongside the audio and the scripts, and
    // awaited before the render queue is sized: its auto size counts each character's largest frame of pieces.
    const adobePrepare = this.prepareAdobeAnimateAssets(this.imageUrls?.AdobeAnimateAnimations || {}, this.imageUrls?.LpcCharacters || {});

    // Initialize AudioWorklet mixer and autoplay gate
    const audioConfig = this.config.audio || {};
    const audioReady = SoundManager.initializeAudioWorklet(
      audioConfig.maxSlots,
      audioConfig.mixGain,
      audioConfig.masterVolume,
      audioConfig.channels,
      audioConfig.compressor
    ).then(() => {
      SoundManager.initializeAutoplayGate();
      this._loadStep('audio');
    });
    audioReady.catch(() => {});

    // Every asset's fetch and decode (the atlas waits for the Adobe sheets it packs, the sounds for the worklet that
    // decodes them); installed by preloadAssets once the shared buffers exist, as before. They need neither the
    // Box2D block nor the buffers, and those need nothing from them: the render queue's size counts the Adobe
    // assets' pieces (adobePrepare), not the atlas.
    this._assetLoads = this._startAssetLoads(this.imageUrls, this.audioUrls, adobePrepare, audioReady);

    // Load entity scripts dynamically in main thread (like workers do)

    await this.loadEntityScriptsInMainThread();
    this._loadStep('scripts');

    this._preparedAdobeAssets = await adobePrepare;

    // N-145: a scene with no entity types (a menu, LiquidFun or decorations alone) keeps one entity slot no type
    // owns and nothing spawns, so every per-entity buffer is made: with none, the spatial publish memory and physics's
    // Transform, RigidBody and Collider views were missing and the load failed.
    this.totalEntityCount = sceneEntitySlots(this.totalEntityCount);
    // A scene past a limit of the sprite pipeline (entities, piece clips and layers, a sprite that is also a piece
    // character) does not load, before the memory for it is made.
    assertSceneLoadLimits(this);
    // The keyed statics table is as big as the GPU holds (rendererBackend.js keyedStaticsMax), and an automatic
    // lighting.maxLights as wide as its largest texture: the GPU is asked only by a scene whose rows or lights pass the
    // portable limits, before the render queue is sized.
    this.gpuLimits = await gpuLimitsForScene(this.config, { rows: staticsRowsNeeded(this), lights: lightsWanted(this) });
    resolveMaxLights(this);

    // DX-ONEPATH decision 1: a render-queue memory of the engine's own is laid out with the sun frames' pool, sized from
    // the atlas's direction tables: without physics the assets are installed first (in Box2D's block the pool comes
    // once they are, a block of its own: createSceneWorkers).
    if (!this._physicsEnabled) {
      await keyedSunPoolBeforeMemory(this);
      await emitTexturesBeforeMemory(this);
    }
    // Phase 4: with physics, the physics worker starts here and reserves a block of Box2D's memory, so the
    // render-queue regions the shared buffers make are laid in it. Its size needs the entity count (the classes the
    // constructor registered, not the scripts above) and the Adobe assets' pieces.
    await reserveBox2dBlock(this);
    loadMark('box2d block');
    // With physics and no block from it, the render-queue memory is the engine's own too.
    if (this._physicsEnabled && this.box2dBlock === null) {
      await keyedSunPoolBeforeMemory(this);
      await emitTexturesBeforeMemory(this);
    }

    this._warnSmallWorld();

    // Create shared buffers

    this.createSharedBuffers();
    this._loadStep('buffers');

    // The workers' init: once they are booted, the worklet is up (its buffers go in init) and the assets are loaded.
    await workersBooted;
    await audioReady;
    await this.createWorkers();

    // Wait for all workers to be ready (workers stay paused until we send 'start')
    await this.readyPromise;
    this._loadStep('workers');
    // N-508: from here every worker has the config: game code sees it through the live view (Scene.config too), where a
    // live key changes the running scene and any other key throws; the engine keeps the plain object.
    this._rawConfig = this.config;
    this.config = liveSceneConfig(this._rawConfig);

    // Expose scene and component references globally for console access
    this.exposeGlobalReferences();
    this._createPageInstances();

    // Scenery declared in config.layers (cover / tiling / tilemap) before preload().
    await Layer.applyConfiguredContent();
    loadMark('layers content');

    // LIFECYCLE PHASE 1: preload()
    // Scene infrastructure setup (camera, nav grid, dynamic scenery overrides).
    // Messages sent here are processed by workers while they are still paused,
    // so the renderer can build the tilemap and warm up the GPU before the first frame.
    await this.preload(this.data);
    loadMark('preload');

    // LIFECYCLE PHASE 2: create()
    // Static / always-on world setup (runs for new game AND save load).
    await this.create(this.data);
    loadMark('create');

    // LIFECYCLE PHASE 2b: new game vs save restore
    // Restore awaits logic0 restoreSaveComplete so entities are in the scene
    // before play starts (workers stay paused until start below).
    // drainSpawnCommands ack is the same barrier for main-thread create() spawns.
    if (this._restorePayload) {
      await this._flushCreateSpawns();
      const payload = this._restorePayload;
      const { applySavePayloadToScene } = await import('./save/saveGame.js');
      // A hot reload's save holds every entity: replace them all, at their own indices.
      await applySavePayloadToScene(this, payload, { allTypes: this._restoreAllTypes === true });
      loadMark('restore applied');
      await this.onLoadGame(payload);
      await this._flushCreateSpawns();
    } else {
      await this.createNewGame(this.data);
      loadMark('new game');
      await this._flushCreateSpawns();
    }
    this._loadStep('world');
    this._spawnBatchOpen = false;
    // SST-15: physics makes the spawned bodies now, not in its first step after the start. SST-21: meanwhile the spatial
    // workers build the grid and every neighbour list from the poses the spawns wrote (physics' prime moves none), not in
    // their first frames after it, and logic's first frame reads its neighbours.
    await Promise.all([
      this._primePhysics().then(() => loadMark('physics primed')),
      this._primeSpatial().then(() => loadMark('spatial primed')),
    ]);

    // create() may have set the sun; the workers' first frame comes before the main loop's first publish.
    Sun.publish();

    // LIFECYCLE PHASE 3: Start everything.
    // Main thread loop first (for input handling), then worker game loops.
    // Workers see a fully populated scene with infrastructure ready on frame 1.
    // manualStep: tests drive time via stepFrame(); loops stay paused.
    if (!this.config.manualStep) {
      this.startMainLoop();
      this.startAllWorkers();
    }
    loadMark('start');
    this._takeMainLoadMarks();
  }

  /**
   * SST-15: ask the physics worker to make the bodies, joints and commands the world's spawns left, and wait for it, so
   * its first step after the start has only its own work (Predator by night: 196 ms, 138 of them making 18 248 bodies
   * and draining 52 696 commands). A worker that does not answer in timeoutMs leaves the work to its first step.
   * @param {number} [timeoutMs=10000]
   * @returns {Promise<void>}
   */
  _primePhysics(timeoutMs = 10000) {
    const worker = this.workers?.physics;
    if (!worker) return Promise.resolve();
    const id = ++this._primeSeq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this._primeWaiter?.id !== id) return;
        console.warn('[Scene] the physics worker did not answer its prime; its first step makes the bodies');
        this._primeWaiter = null;
        resolve();
      }, timeoutMs);
      this._primeWaiter = {
        id,
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
      };
      worker.postMessage({ msg: 'prime', id });
    });
  }

  /** SST-15: the physics worker's answer to _primePhysics. */
  _takePrimeDone(id) {
    const waiter = this._primeWaiter;
    if (!waiter || waiter.id !== id) return;
    this._primeWaiter = null;
    waiter.resolve();
  }

  /**
   * SST-21: ask every spatial worker to build its rows of the grid, then, once all have (a search reads every worker's
   * cells), every neighbour list its rows own, and publish them; wait for both rounds. The first frames after the start
   * then rebuild only the lists their schedule says, where they built every one at once (Predator by night: 10 000 and
   * 6 544 lists in spatial0's frames 2 and 3, about 105 ms), and logic's first frame reads its neighbours. A round some
   * worker does not answer in timeoutMs ends the prime (no search on a grid that may miss rows): the frames build the
   * lists, as before.
   * @param {number} [timeoutMs=10000]
   * @returns {Promise<void>}
   */
  async _primeSpatial(timeoutMs = 10000) {
    const workers = this.workers?.spatialWorkers || [];
    if (workers.length === 0) return;
    if (!(await this._askSpatialPrime(workers, 'grid', timeoutMs))) return;
    await this._askSpatialPrime(workers, 'neighbors', timeoutMs);
  }

  /**
   * SST-21: one round of the spatial prime ('grid' or 'neighbors') to every spatial worker.
   * @returns {Promise<boolean>} false when some worker did not answer in timeoutMs
   */
  _askSpatialPrime(workers, phase, timeoutMs) {
    const id = ++this._spatialPrimeSeq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const waiter = this._spatialPrimeWaiter;
        if (waiter?.id !== id) return;
        console.warn(
          `[Scene] ${waiter.left} spatial worker(s) did not answer the prime's ${phase} round; the first frames build the neighbour lists`,
        );
        this._spatialPrimeWaiter = null;
        resolve(false);
      }, timeoutMs);
      this._spatialPrimeWaiter = {
        id,
        left: workers.length,
        resolve: () => {
          clearTimeout(timer);
          resolve(true);
        },
      };
      for (const worker of workers) worker.postMessage({ msg: 'spatialPrime', id, phase });
    });
  }

  /** SST-21: a spatial worker's answer to a round of _primeSpatial. */
  _takeSpatialPrimeDone(id) {
    const waiter = this._spatialPrimeWaiter;
    if (!waiter || waiter.id !== id || --waiter.left > 0) return;
    this._spatialPrimeWaiter = null;
    waiter.resolve();
  }

  /** SST-0: the page's load marks so far onto the scene (more come at the end of loadScene). */
  _takeMainLoadMarks() {
    const taken = takeLoadMarks();
    const main = this._loadMarks.main;
    for (let i = 0; i < taken.length; i++) main.push(taken[i]);
  }

  /** SST-0: a worker's load marks (its ready message, or Pixi's after its first drawn frame). */
  _takeWorkerLoadMarks(workerName, marks) {
    if (!Array.isArray(marks) || marks.length === 0) return;
    const byWorker = this._loadMarks.workers;
    const list = byWorker[workerName] || (byWorker[workerName] = []);
    for (let i = 0; i < marks.length; i++) list.push(marks[i]);
  }

  /**
   * Load entity scripts dynamically in main thread
   * Uses the unified loadEntityScripts function (auto-detects window context)
   *
   * In bundle mode, classes are typically already imported by the scene file,
   * so we expose them directly without re-loading the scripts.
   */
  async loadEntityScriptsInMainThread() {
    const scriptsToLoad = [];

    // Collect script paths from registered entity classes
    // Classes that are already in registeredClasses don't need to be loaded again
    for (const classInfo of this.registeredClasses) {
      const className = classInfo.class.name;

      // If we already have the class reference, expose it globally without loading
      if (classInfo.class && typeof window !== 'undefined') {
        window[className] = classInfo.class;
        continue;
      }

      // Only load scripts for classes we don't have yet
      if (classInfo.scriptPath) {
        scriptsToLoad.push(classInfo.scriptPath);
      }
    }

    if (scriptsToLoad.length > 0) {
      await loadEntityScripts(scriptsToLoad);
    }
  }

  /**
   * Expose all components and entity classes globally for console access
   * Makes it possible to access SharedArrayBuffer views and iterate entities
   */
  exposeGlobalReferences() {
    // Expose scene and game
    window.scene = this;
    window.game = this.game;

    // Collect all components from all registered entity classes
    const componentMap = collectAllComponentsFromClasses(this.registeredClasses, window);

    // Initialize component views from SharedArrayBuffers (ensures all custom components are connected)
    initializeComponentViews(
      componentMap,
      this.buffers.componentData,
      this.componentPools,
      this.totalEntityCount,
      this.buffers.componentDataByte
    );

    // Pose views: HEAP after box2dReady, or Weed SAB when physics is off. Bind once.
    if (this.box2dHotFields?.sab) {
      bindBox2dHotFields(this.box2dHotFields);
    } else if (this.weedPose?.sab) {
      bindWeedPoseFields(this.weedPose);
    }

    // Expose all components globally (both core and custom)
    exposeComponentsGlobally(componentMap, window);

    // Expose all registered entity classes
    exposeEntityClassesGlobally(this.registeredClasses, window);

    // Expose core classes that might not be in componentMap (system classes)
    window.GameObject = GameObject;
    window.Camera = Camera;
    window.Sun = Sun;
    window.TileMap = TileMap;
    window.SpriteSheetRegistry = SpriteSheetRegistry;
    window.AdobeAnimRegistry = AdobeAnimRegistry;
    window.Mouse = Mouse;
    window.Flash = Flash;
    window.NavGrid = NavGrid;
    window.Grid = Grid;
    window.Box2d = Box2d;
    window.Decal = Decal;
    window.Query = Query;
    window.BulletPool = BulletPool;
    window.BulletComponent = BulletComponent;
    window.SoundManager = SoundManager;
    window.Layer = Layer;
    window.Decoration = Decoration;
    window.Joint = Joint;
    window.LiquidFun = LiquidFun;
    window.SharedResource = SharedResource;
    window.Time = Time
    window.Tween = Tween
    const resourceRegs = this.sharedResourceRegs || [];
    for (let i = 0; i < resourceRegs.length; i++) {
      const rec = resourceRegs[i];
      if (rec?.class?.name) window[rec.name] = rec.class;
    }
    for (const row of this.customWorkerRows) window[row.name] = row.Class;
    GameObject.scene = this;
  }

  // User lifecycle hooks - override these in subclasses

  /**
   * Called after all workers are initialized but BEFORE the game loop starts.
   * Use this for scene infrastructure that workers need on their first frame:
   * - Layer.sky.setCover() / Layer.ground.setTilemap() (or declare in config.layers)
   * - Camera.centerOn()
   * - NavGrid setup
   *
   * Messages sent here are processed by workers while they are still paused,
   * guaranteeing everything is ready before the first frame renders.
   * @param {*} data - loadScene's { data } (also this.data), null when none
   */
  preload(data) {
    // Override this for scene infrastructure setup
  }

  /**
   * Called after preload(), right before workers start their game loops.
   * Runs for **both** new games and save loads.
   * Use for static world setup that is not restored from a save
   * (tile props, lights, decorations, non-serializable entities).
   * @param {*} data - loadScene's { data } (also this.data), null when none
   */
  create(data) {
    // Override this to spawn static / always-present world content
  }

  /**
   * Called after create() only when starting a **new game** (no restore payload).
   * Spawn serializable / dynamic entities here (soldiers, civilians, player, …).
   * Skipped entirely when loading a save — those entities come from the save instead.
   * @param {*} data - loadScene's { data } (also this.data), null when none
   */
  createNewGame(data) {
    // Override for new-game-only spawns
  }

  /**
   * Called after create() and after the engine has applied a save payload
   * (serializable entities restored + active lists flushed, camera/sun applied).
   * Runs only after logic0 restoreSaveComplete — before play starts.
   * Override for load-only hooks (UI, quests, follow-up spawns).
   * payload.custom is what onSaveGame() returned (null for a save without it).
   * @param {object} payload - Decoded save payload
   */
  onLoadGame(payload) {
    // Override for post-load scene logic
  }

  /**
   * DX-MESSAGES: a message from Scene.send (`PredatorsScene.send(data)` on any thread: an entity's code, a worker, the
   * page). Runs on the main thread as it arrives, with its own copy of data. Override it.
   * @param {*} data
   */
  onMessage(data) {}

  /** @internal A Scene.send message: onMessage, a throw caught and reported with the scene's class. */
  _deliverMessage(data) {
    try {
      this.onMessage(data);
    } catch (error) {
      console.error(`WeedJS: ${this.constructor.name}.onMessage threw:`, error);
    }
  }

  /**
   * Called on the main thread while the scene loads, once per finished step:
   * audio, scripts, buffers, adobe, atlas, tilemaps, flowfields, shaders,
   * sounds, workers, world (the asset steps finish in any order). `done` goes
   * 1 … `total`; the last call is 'world', right before the first frame.
   * Drive an HTML loading screen from here; a throw is logged, not fatal.
   * @param {number} done
   * @param {number} total
   * @param {string} stage - the step that just finished
   */
  onLoadProgress(done, total, stage) {}

  /** @internal One load step finished: scene hook, then loadScene's onProgress. */
  _loadStep(stage) {
    loadMark(stage);
    const done = ++this._loadStepsDone;
    const total = Scene.LOAD_STEPS.length;
    try {
      this.onLoadProgress(done, total, stage);
      if (this._onProgressOption !== null) this._onProgressOption(done, total, stage);
    } catch (error) {
      console.error('WeedJS: onLoadProgress threw (loading continues):', error);
    }
  }

  /**
   * Called on the main thread while a save is built. Return the scene state
   * that lives outside entities and SharedResources (score, quest flags, level
   * number, …) as JSON data; onLoadGame gets it back as payload.custom.
   * Return undefined (the default) to save nothing extra.
   * @returns {*} JSON-serializable value or undefined
   */
  onSaveGame() {
    return undefined;
  }

  /**
   * Called once per frame on the main thread.
   *
   * Override this method in subclasses to implement per-frame scene logic.
   * Runs after all core engine updates and before rendering.
   *
   * @param {number} dtRatio - The delta time ratio normalized to 60fps (1.0 = 16.67ms frame).
   * @param {number} deltaTime - The time elapsed since the last frame (ms).
   * @param {number} accumulatedTime - `performance.now()` at call time (ms since navigation).
   * @param {number} frameNumber - The current main-thread frame number
   */
  update(dtRatio, deltaTime, accumulatedTime, frameNumber) {
    // Override this for per-frame scene logic
  }

  createSharedBuffers() {
    createSceneSharedBuffers(this);
    if (!this._physicsEnabled) {
      // W4b: the pose's region of the render-queue memory when the collect kernel has one.
      const collect = this.renderQueueMemory?.layout.collect;
      this.weedPose = collect
        ? createWeedPosePayload(this.totalEntityCount, this.renderQueueMemory.buffer, collect.poseByte)
        : createWeedPosePayload(this.totalEntityCount);
      initWeedPoseDefaults(this.weedPose);
    } else {
      this.weedPose = null;
    }
  }

  preInitializeEntityTypeArrays() {
    for (const registration of this.registeredClasses) {
      const { class: EntityClass, startIndex, count } = registration;
      if (count <= 0) continue;
      // Contiguous pools: one fill per registered range.
      Transform.entityType.fill(EntityClass.entityType, startIndex, startIndex + count);
    }
  }

  /**
   * The piece-animation assets, fetched and compiled: Adobe Animate characters (`adobeConfigs`: name to { atlas,
   * animation, png }) and, DX-GPUANIM phase 5, the character generator's `.lpc` characters (`lpcConfigs`: name to
   * { url, excludedActions? }, N-523: the actions not to load). Each becomes a compiled asset (AdobeAnimRegistry's shape)
   * and a sprite sheet of its pieces for the atlas.
   * N-524: both maps are filled in declaration order (the .lpc characters as declared, then the Adobe ones) once every
   * load is in, never as loads finish: the atlas ranks sheets by this key order (orderAtlasByDeclaration), and the asset
   * ids follow it (finalizeAdobeAnimateAssets), so a network order would change the packing, the atlas's size and the ids.
   * @returns {Promise<{ compiledAssets: object, spritesheetConfigs: object }>}
   */
  async prepareAdobeAnimateAssets(adobeConfigs = {}, lpcConfigs = {}) {
    const lpcLoads = Object.entries(lpcConfigs).map(async ([assetName, entry]) => {
      try {
        const { url, excludedActions } = lpcCharacterEntry(assetName, entry);
        const { body } = await fetchAssetRead(url, `.lpc character "${assetName}"`, (r) => r.arrayBuffer());
        const lpc = await decodeLpc(body);
        const asset = lpcPieceAsset(assetName, lpc.doc, excludedActions);
        // N-519: with the lights on, its normal map too (the atlas's layout: each piece's normals beside its colour),
        // into the atlas's twin page. The relief (how far a pixel bulges out of its card) stays out: it is no height
        // above the floor.
        const lit = this.config.lighting?.enabled === true && lpc.maps !== null;
        const [img, normalImg] = await Promise.all([
          createImageBitmap(new Blob([lpc.png], { type: 'image/png' })),
          lit ? createImageBitmap(new Blob([lpc.maps.normal], { type: 'image/png' })) : null,
        ]);
        const sheet = {
          jsonData: pieceSheetJson(asset, { w: img.width, h: img.height }),
          img,
          pieces: true,
          maps: normalImg !== null ? lpcNormalMaps(normalImg, url) : null,
        };
        return { assetName, sheet, asset };
      } catch (error) {
        console.error(`❌ Failed to prepare .lpc character "${assetName}":`, error);
        return null;
      }
    });

    const adobeLoads = Object.entries(adobeConfigs).map(async ([assetName, config]) => {
      try {
        const [atlasData, animationData, image] = await Promise.all([
          fetchAssetJson(config.atlas, `Adobe asset "${assetName}" atlas JSON`),
          fetchAssetJson(config.animation, `Adobe asset "${assetName}" animation JSON`),
          SpriteSheetRegistry._loadImage(config.png),
        ]);
        const sheet = {
          jsonData: AdobeAnimCompiler.buildAtlasSpritesheetJson(atlasData),
          img: image,
          pieces: true,
        };
        return { assetName, sheet, asset: AdobeAnimCompiler.compile(assetName, animationData, atlasData) };
      } catch (error) {
        console.error(`❌ Failed to prepare Adobe Animate asset "${assetName}":`, error);
        return null;
      }
    });

    const compiledAssets = {};
    const spritesheetConfigs = {};
    for (const loaded of await Promise.all([...lpcLoads, ...adobeLoads])) {
      if (loaded === null) continue;
      spritesheetConfigs[loaded.assetName] = loaded.sheet;
      compiledAssets[loaded.assetName] = loaded.asset;
    }
    sharePieceTables(Object.values(compiledAssets));
    return { compiledAssets, spritesheetConfigs };
  }

  finalizeAdobeAnimateAssets(compiledAssets = {}) {
    AdobeAnimRegistry.clearForSceneUnload();
    this.loadedAdobeAnimateAssets = {};

    const assets = Object.entries(compiledAssets);
    const frameStarts = assets.length > 0 ? AdobeAnimCompiler.atlasFrameStarts(SpriteSheetRegistry) : null;
    for (const [assetName, asset] of assets) {
      AdobeAnimCompiler.finalizeTextureIds(asset, assetName, SpriteSheetRegistry, frameStarts);
      const assetId = AdobeAnimRegistry.register(assetName, asset);
      this.loadedAdobeAnimateAssets[assetName] = {
        id: assetId,
        clipNames: asset.clipNames,
      };
    }
  }

  /**
   * Install a packed or prebaked bigAtlas onto the scene + registry.
   * @param {{ json: object, imageBitmaps: ImageBitmap[], mapsBitmap?: ImageBitmap | null,
   *   decals?: { textures: object, frameNameToId: object } | null, inspect?: () => Promise<HTMLCanvasElement[]> }} atlas
   *   imageBitmaps: a picture a page (DX-ONEPATH step 5); decals: its decal textures, read with its pixels (SST-5:
   *   atlas/atlasFrames.js); inspect: the atlas's pages as canvases, on demand (the inspector, the download)
   * @param {object} [compiledAdobeAssets]
   */
  /**
   * SST-19: the atlas's pictures transferred to the renderer now ('atlasBitmaps'), before the init data is built: it
   * makes their sources and uploads them while the page and the other workers go on. The atlas keeps null in their
   * place (the init carries no picture; loadSpritesheets takes the early ones).
   * @param {{ imageBitmaps?: ImageBitmap[] | null, mapsBitmap?: ImageBitmap | null }} atlas
   */
  _postAtlasEarly(atlas) {
    const renderer = this.workers?.renderer;
    if (!renderer || !atlas?.imageBitmaps) return;
    const imageBitmaps = atlas.imageBitmaps;
    const mapsBitmap = atlas.mapsBitmap || null;
    renderer.postMessage(
      { msg: 'atlasBitmaps', sheets: { bigAtlas: { imageBitmaps, mapsBitmap } } },
      mapsBitmap ? [...imageBitmaps, mapsBitmap] : [...imageBitmaps],
    );
    atlas.imageBitmaps = null;
    atlas.mapsBitmap = null;
  }

  _installBigAtlas(atlas, compiledAdobeAssets = {}) {
    const { json, imageBitmaps, mapsBitmap = null, decals = null, inspect = null, inspectMaps = null } = atlas;
    // A copy: the direction tables go on copies of its proxies, not into the JSON a bake writes out.
    const proxySheets = { ...(json?.meta?.proxySheets || {}) };
    const pieceNames = pieceAnimationNames(proxySheets, compiledAdobeAssets);
    // B3: every animation a component's texture column names (all but the pieces') fits it, and a sprite's u16 state with
    // it (DX-ONEPATH decision 2: setSprite stores a piece past them by its character's sheet).
    assertColumnAnimations(json, pieceNames);
    const individualTextures = json?.meta?.individualTextures || [];

    this.loadedSpritesheets['bigAtlas'] = {
      json,
      imageBitmaps,
      mapsBitmap,
    };

    SpriteSheetRegistry.register('bigAtlas', json);

    // DX-DIRSPRITE: each sheet's direction table, from its assets entry, else its json, else its <name>_<direction>
    // animations. A copy of the proxy carries it: the bake's JSON keeps what it read.
    const sheetConfigs = this.imageUrls?.spritesheets || {};
    for (const [sheetName, proxyData] of Object.entries(proxySheets)) {
      if (!proxyData?.isProxy || proxyData.prefix === '') continue;
      const config = sheetConfigs[sheetName];
      const spec = config && config.directions !== undefined ? config.directions : proxyData.directionsSpec;
      const names = [];
      for (const [k, n] of Object.entries(proxyData.indexToName || {})) names[k | 0] = n;
      const problems = [];
      const table = buildDirectionTable(sheetName, spec, names, problems, proxyData.artCamera?.floorScaleY, config?.excludeAnimations);
      for (const text of problems) warnOnce(`${sheetName}:${text}`, 'DX-DIRSPRITE', text);
      // DX-SHADOW3D: a render with height maps stands on a contact (frameBase.js) and casts its solid, which is built
      // from the frame the camera sees: pre-render leaves such a sheet's frame alone in the sun rows. DX-CASTER: the proxy
      // says so too (castsSolid), for shadowCaster.type on the logic workers and the page, which get the proxies.
      const solid = sheetCastsSolid(json, proxyData);
      if (table && solid) table.solid = true;
      // N-203: a render on a contact casts its solid for the lamps when left to its sheet, even if the sun takes its card.
      if (table && sheetStandsOnContact(json, proxyData)) table.contact = true;
      // A render drawn for another camera than the scene's: the lights' turns around it are its own floor's.
      if (table) {
        const floor = cameraFloorScaleY(this.config);
        table.floorRatio = artFloorRatio(foreignArtFloor(sheetArtFloor(json, proxyData), this.config, floor), floor);
      }
      if (table || solid) {
        const copy = { ...proxyData };
        if (table) copy.directions = table;
        if (solid) copy.castsSolid = true;
        proxySheets[sheetName] = copy;
      }
    }

    for (const [sheetName, proxyData] of Object.entries(proxySheets)) {
      SpriteSheetRegistry.registerProxy(sheetName, proxyData);
    }

    for (const textureName of individualTextures) {
      SpriteSheetRegistry.registerSpritesheetId(textureName);
    }

    this.finalizeAdobeAnimateAssets(compiledAdobeAssets);

    this.bigAtlasProxySheets = proxySheets;
    this.bigAtlasInspect = inspect;
    // DBG-6: the twin page's texels on demand, for the inspector's maps modes.
    this.bigAtlasInspectMaps = inspectMaps;
    this.bigAtlasJson = json;

    if (this.config.particle.decals && decals) {
      this.decalTextureData = this._useDecalTextures(decals);
    } else {
      // Particles and meshes name single frames too.
      SpriteSheetRegistry.setDecalFrameMapping(frameTextureIds(json, COLUMN_ANIMATION_INDEX_MAX));
    }

    if (typeof window !== 'undefined') {
      // A debug view: the atlas made into canvases when asked (SST-5: the page keeps none), a PNG a page.
      window.downloadBigAtlas = async () => {
        const size = json.meta?.size || {};
        const pages = await this.bigAtlasInspect();
        pages.forEach((canvas, i) => {
          const link = document.createElement('a');
          link.download = `bigAtlas_${size.w || 0}x${size.h || 0}${pages.length > 1 ? `_page${i}` : ''}.png`;
          link.href = canvas.toDataURL();
          link.click();
        });
      };

      window.inspectBigAtlas = async () => {
        BigAtlasInspector.show(await this.bigAtlasInspect(), this.bigAtlasJson, this.bigAtlasInspectMaps);
      };
    }
  }

  /**
   * An asset worker's job is done: its load marks filed under its name, and it is let go (it stops once its background
   * work, the atlas cache's write, is done; marks it posts after go to the same list).
   * @param {string} name
   * @param {import('./assetWorkerClient.js').AssetWorker | null} worker
   */
  _finishAssetWorker(name, worker) {
    if (!worker) return;
    this._takeWorkerLoadMarks(name, worker.takeMarks());
    worker.release((marks) => this._takeWorkerLoadMarks(name, marks));
  }

  /**
   * SST-5 step 4: a baked atlas, never drawn into a 2D canvas here. The browser decodes its PNG for the renderer; the
   * atlas worker reads the decal textures and the texels a bake from before H-EDGE lacks, and draws in the built-ins a
   * bake from before them lacks (atlas/bakedAtlas.js).
   */
  async _loadBakedBigAtlas(bigAtlasAsset) {
    const worker = await startAssetWorker('atlasWorker');
    try {
      const atlas = await loadBakedAtlas(bigAtlasAsset, {
        decals: Boolean(this.config.particle.decals),
        sceneName: this.constructor.name,
        worker,
        // The built-ins a stale bake gets: unshaded glows (DX-GLOWRADIUS), placed at the scene's padding.
        unshadedGlows: unshadedGlowsOf(this.config?.lighting),
        padding: this.config.assets?.atlasPadding ?? ASSETS_DEFAULTS.atlasPadding,
      });
      // DX-ONEPATH step 5: a bake's pages are what it baked; a GPU whose textures are smaller cannot hold them.
      const gpuSide = await this._gpuSideUnder(atlas.json.meta?.size);
      if (gpuSide > 0) {
        const { w, h } = atlas.json.meta.size;
        throw new Error(`${this.constructor.name}: its baked bigAtlas's pages are ${w}x${h} px, past this GPU's largest texture ` +
          `(${gpuSide} px). Bake it with assets.maxAtlasWidth and maxAtlasHeight at most ${gpuSide}.`);
      }
      await this._refuseMapsPastGpu(atlas.json);
      return atlas;
    } finally {
      this._finishAssetWorker('atlas', worker);
    }
  }

  /**
   * DX-ONEPATH step 5: the GPU's largest texture side when a page of this size passes it, else 0. The GPU is asked only for
   * pages past the side every GPU of the scene's backend holds (rendererBackend.js textureSideMax: 4 096 on WebGL, 8 192
   * on WebGPU), so a scene whose atlas fits it starts without the question.
   * @param {{ w: number, h: number } | null | undefined} size its pages' (the atlas's json's meta.size), or the twin page's
   *   (meta.mapsSize, N-540: one page, so past the atlas's largest side when its maps need it)
   * @returns {Promise<number>}
   */
  async _gpuSideUnder(size) {
    const side = Math.max(size?.w || 0, size?.h || 0);
    if (side <= textureSideMax(this.config, null)) return 0;
    const limits = this.gpuLimits ?? await probeGpuLimits(normalizeRendererBackend(this.config?.renderer?.backend) === RENDERER_BACKEND_WEBGPU);
    const max = limits?.maxTextureSize || 0;
    return max > 0 && side > max ? max : 0;
  }

  /** N-540: the height and normal maps are one page; a GPU that cannot hold it cannot draw the scene. */
  async _refuseMapsPastGpu(json) {
    const maps = json.meta?.mapsSize;
    const gpuSide = await this._gpuSideUnder(maps);
    if (gpuSide === 0) return;
    throw new Error(`${this.constructor.name}: its sheets' height and normal maps take a ${maps.w}x${maps.h} px page, past this GPU's ` +
      `largest texture (${gpuSide} px): fewer sheets with maps, or smaller ones (a .lpc character's excludedActions leave actions out).`);
  }

  /**
   * SST-5 steps 1-2: the atlas packed in the atlas worker, off this thread (atlas/packedAtlas.js), its decal textures
   * read there. DX-MAPS: the twin page goes to the renderer from its texels as computed; DX-MAPCAMERA: the scene's
   * camera scales the heights of a sheet drawn for another one; DX-GLOWRADIUS: halos that join the entities are unshaded.
   */
  async _packBigAtlas(assetsToLoad, options) {
    const worker = await startAssetWorker('atlasWorker');
    try {
      const pack = (packOptions) => loadPackedAtlas(assetsToLoad, {
        options: packOptions,
        camera: this.config?.camera ?? null,
        unshadedGlows: unshadedGlowsOf(this.config?.lighting),
        decals: Boolean(this.config.particle.decals),
        worker,
      });
      const atlas = await pack(options);
      // DX-ONEPATH step 5: pages within the GPU's largest texture: past it, packed again on pages of its side.
      await this._refuseMapsPastGpu(atlas.json);
      const gpuSide = await this._gpuSideUnder(atlas.json.meta?.size);
      if (gpuSide === 0) return atlas;
      for (const bitmap of atlas.imageBitmaps || []) bitmap?.close?.();
      atlas.mapsBitmap?.close?.();
      const pick = (k) => options?.[k] ?? ASSETS_DEFAULTS[k];
      return await pack({ ...options, maxAtlasWidth: Math.min(pick('maxAtlasWidth'), gpuSide), maxAtlasHeight: Math.min(pick('maxAtlasHeight'), gpuSide) });
    } finally {
      this._finishAssetWorker('atlas', worker);
    }
  }

  /** SST-11: each tilemap's JSON parsed and laid out in a tilemap worker (tileMapLoad.js); TileMap built over it. */
  async _loadTilemapsParallel(tilemaps) {
    const { loaded, marks } = await loadTilemaps(tilemaps);
    Object.assign(this.loadedTilemaps, loaded);
    this._takeWorkerLoadMarks('tilemap', marks);
  }

  /** DX-FLOORNORMALS: the tiling and static layers' floor maps made normal pages in tilemap workers (floorPictureLoad.js). */
  async _loadFloorPicturesParallel(layers, textures) {
    const { loaded, marks } = await loadFloorPictures(layers, textures);
    Object.assign(this.loadedFloorPictures, loaded);
    this._takeWorkerLoadMarks('tilemap', marks);
  }

  async _loadShaderSources(imageUrls) {
    this._loadedShaderSources = {};
    // Tag-at-load: names used as a compute source anywhere in config.layers are
    // compute-only WGSL (no mainFrag) — LayersPanel excludes them from the look
    // shader dropdown so picking one there can't throw a compile error.
    this._computeShaderNames = new Set();
    for (const layerConfig of Object.values(this.config.layers || {})) {
      for (const name of collectComputeAssetNames(layerConfig.shader)) {
        this._computeShaderNames.add(name);
      }
    }
    const shaderAssets = imageUrls?.shaders || {};
    const shaderAssetPromises = [];
    const backend = this.config.renderer.backend;
    for (const shaderName of Object.keys(shaderAssets)) {
      const shaderPath = resolveShaderPath(shaderName, shaderAssets, backend);
      shaderAssetPromises.push(
        fetch(shaderPath)
          .then((res) => {
            if (!res.ok) throw errorShaderFetchFailed(shaderName, shaderPath, res.status);
            return res.text();
          })
          .then((source) => {
            this._loadedShaderSources[shaderName] = shaderSourceLf(source);
          })
      );
    }
    if (shaderAssetPromises.length > 0) {
      await Promise.all(shaderAssetPromises);
      debugWorkerLog(`[Scene] Loaded ${shaderAssetPromises.length} shader asset(s)`);
    }

    if (this.config.layers) {
      const inlinePromises = [];
      for (const layerConfig of Object.values(this.config.layers)) {
        // DX-FLOORNORMALS: a shader floor's normals (shader.normalFragment) load as its passes do.
        const normal = layerConfig.shader?.normalFragment;
        const fragments = normal ? [...lookPassesOf(layerConfig.shader), { fragment: normal }] : lookPassesOf(layerConfig.shader);
        for (const pass of fragments) {
          // A string names an assets.shaders entry (loaded above); a { webgl, webgpu } map holds the paths itself.
          if (typeof pass.fragment !== 'object') continue;
          const fragRef = shaderFragmentKey(pass.fragment, backend);
          if (!fragRef || this._loadedShaderSources[fragRef]) continue;
          if (fragRef.includes('/') || fragRef.includes('.')) {
            inlinePromises.push(
              fetch(fragRef)
                .then((res) => {
                  if (!res.ok) throw errorShaderFetchFailed(fragRef, fragRef, res.status);
                  return res.text();
                })
                .then((source) => {
                  this._loadedShaderSources[fragRef] = shaderSourceLf(source);
                })
            );
          }
        }
      }
      if (inlinePromises.length > 0) {
        await Promise.all(inlinePromises);
      }
    }

    assertLoadedShadersCompatible({
      backend: this.config.renderer.backend,
      layers: this.config.layers,
      shaderAssets,
      loadedSources: this._loadedShaderSources,
    });
  }

  /**
   * Load every asset and install it: the atlas into the sprite registries, the sounds' names. Scene.init started the
   * loads at its top (SST-4, _startAssetLoads); called on its own, it starts them now.
   */
  async preloadAssets(imageUrls, spritesheetConfigs = {}, audioManifest = null) {
    let loads = this._assetLoads;
    this._assetLoads = null;
    if (loads === null) {
      // Prepared in init (N-73), else here.
      const adobePrepare = this._preparedAdobeAssets
        ? Promise.resolve(this._preparedAdobeAssets)
        : this.prepareAdobeAnimateAssets(imageUrls?.AdobeAnimateAnimations || {}, imageUrls?.LpcCharacters || {});
      loads = this._startAssetLoads(imageUrls, audioManifest, adobePrepare, Promise.resolve());
    }
    const { atlas, audioNames, preparedAdobeAssets } = await loads;
    this._installBigAtlas(atlas, preparedAdobeAssets.compiledAssets);
    this.loadedAudioNames = audioNames;
  }

  /**
   * SST-4: every asset's fetch and decode, started at once and side by side: the atlas (baked, or packed once the Adobe
   * assets' sheets are in), the tilemaps, the flowfields, the shader sources and the sounds (once the audio worklet,
   * whose context decodes them, is up). Nothing is installed: preloadAssets does that.
   * @param {object} imageUrls the scene's assets
   * @param {Array|object|null} audioManifest the sounds (null: the scene's)
   * @param {Promise<{ compiledAssets: object, spritesheetConfigs: object }>} adobePrepare prepareAdobeAnimateAssets
   * @param {Promise<unknown>} audioReady the audio worklet's initialization
   * @returns {Promise<{ atlas: object, audioNames: string[], preparedAdobeAssets: object }>}
   */
  _startAssetLoads(imageUrls, audioManifest, adobePrepare, audioReady) {
    loadMark('assets started');
    this.loadedTextures = {};
    this.loadedSpritesheets = {};
    this.loadedTilemaps = {};
    this.loadedFloorPictures = {};
    this.loadedAdobeAnimateAssets = {};

    const textures = imageUrls?.textures || {};
    const sceneSpritesheets = imageUrls?.spritesheets || {};
    const adobe = adobePrepare.then((prepared) => {
      this._loadStep('adobe');
      return prepared;
    });
    const step = (stage) => (value) => {
      this._loadStep(stage);
      return value;
    };
    const bakedBigAtlas = imageUrls?.bigAtlas;
    const atlasOptions = this.config.assets;

    const atlasPromise = (async () => {
      try {
        if (bakedBigAtlas?.json && bakedBigAtlas?.png) {
          debugWorkerLog('[Scene] Loading prebaked bigAtlas...');
          return await this._loadBakedBigAtlas(bakedBigAtlas);
        }
        // The pack takes the Adobe assets' sheets too.
        const preparedAdobeAssets = await adobe;
        const spritesheets = {
          ...sceneSpritesheets,
          ...preparedAdobeAssets.spritesheetConfigs,
        };
        const assetsToLoad = {
          ...textures,
          spritesheets,
        };
        return await this._packBigAtlas(assetsToLoad, atlasOptions);
      } catch (error) {
        console.error('❌ Failed to generate BigAtlas:', error);
        throw error;
      }
    })();

    // SST-19: the atlas's pictures to the renderer as soon as it is in, so it uploads them while the rest loads.
    atlasPromise.then((atlas) => this._postAtlasEarly(atlas), () => {});

    const flowfieldsPromise = imageUrls?.flowfields
      ? NavGrid.loadStaticFlowfields(
        imageUrls.flowfields,
        this.config.worldWidth,
        this.config.worldHeight
      )
      : Promise.resolve();

    const filesPromise = loadSceneFiles(imageUrls?.files).then((files) => {
      this.files = files;
    });

    const audioPromise = audioReady.then(() => this.preloadAudios(
      audioManifest !== null && audioManifest !== undefined ? audioManifest : this.audioUrls
    ));

    const loads = Promise.all([
      atlasPromise.then(step('atlas')),
      // DX-FLOORNORMALS: the layers' floor maps load beside the tilemaps, in the same step.
      Promise.all([
        this._loadTilemapsParallel(imageUrls?.tilemaps),
        this._loadFloorPicturesParallel(this.config.layers, textures),
      ]).then(step('tilemaps')),
      flowfieldsPromise.then(step('flowfields')),
      this._loadShaderSources(imageUrls).then(step('shaders')),
      audioPromise.then(step('sounds')),
      adobe,
      filesPromise.then(step('files')),
    ]).then(([atlas, , , , audioNames, preparedAdobeAssets]) => ({ atlas, audioNames, preparedAdobeAssets }));
    // preloadAssets awaits it: an error before then is reported there, not as an unhandled rejection.
    loads.catch(() => {});
    return loads;
  }

  async preloadAudios(audioManifest) {
    if (!audioManifest || (Array.isArray(audioManifest) && audioManifest.length === 0)) {
      return [];
    }

    await SoundManager.loadManifest(audioManifest);

    const names = [];
    if (Array.isArray(audioManifest)) {
      for (let i = 0; i < audioManifest.length; i++) {
        const entry = audioManifest[i];
        if (!entry) continue;
        if (typeof entry === 'string') names.push(entry);
        else if (entry.name) names.push(entry.name);
        else if (entry.id) names.push(entry.id);
      }
      return names;
    }

    if (typeof audioManifest === 'object') {
      return Object.keys(audioManifest);
    }

    return names;
  }

  /**
   * Decal textures installed: their frame name → textureId map on the scene and the registry (ParticleEmitter's). The
   * atlas build reads them from every page with the atlas's pixels (atlas/atlasFrames.js decalTexturesFrom).
   */
  _useDecalTextures(decals) {
    this.decalFrameNameToId = decals.frameNameToId;
    SpriteSheetRegistry.setDecalFrameMapping(decals.frameNameToId);
    return decals.textures;
  }

  /**
   * Build texture metadata for render queue system (atlas/textureMetadata.js): the tables particle_worker computes
   * globalTextureId with and pixi_worker finds a texture with.
   */
  buildTextureMetadata() {
    return buildTextureMetadata(SpriteSheetRegistry);
  }

  setupWorkerCommunication() {
    const connections = [];
    if (this._physicsEnabled) {
      connections.push({ from: 'physics', to: 'renderer' });
    }

    for (let i = 0; i < this.numberOfLogicWorkers; i++) {
      connections.push({ from: `logic${i}`, to: 'renderer' });
    }

    // Connect all logic workers to logic0 for spawn/despawn routing
    // This ensures freeList synchronization across workers
    for (let i = 1; i < this.numberOfLogicWorkers; i++) {
      connections.push({ from: `logic${i}`, to: 'logic0' });
    }

    // Connect all logic workers to particle worker
    // Logic workers send pathfinding requests, particle worker computes and writes to SAB
    for (let i = 0; i < this.numberOfLogicWorkers; i++) {
      connections.push({ from: `logic${i}`, to: 'particle' });
    }

    // Connect particle worker to all logic workers for bullet impact events (each processes targetId % workers)
    for (let i = 0; i < this.numberOfLogicWorkers; i++) {
      connections.push({ from: 'particle', to: `logic${i}` });
    }

    // DX-CUSTOMWORKER: each custom worker copy reaches every logic worker, for its spawns and despawns (the messages the
    // page posts for its own, on a port), and the particle worker, for NavGrid's requests as a logic worker sends them.
    for (const { workerName } of this.customWorkerCopies) {
      for (let i = 0; i < this.numberOfLogicWorkers; i++) connections.push({ from: workerName, to: `logic${i}` });
      connections.push({ from: workerName, to: 'particle' });
    }

    return setupWorkerCommunication(connections);
  }

  async createWorkers() {
    await createSceneWorkers(this);
  }

  handleMessageFromWorker(e) {
    if (e.data.msg === 'log') {
      return;
    } else if (e.data.msg === 'stepDone') {
      const waiter = this._stepWaiters.get(e.data.id | 0);
      if (!waiter) return;
      waiter.pending.delete(e.currentTarget.name);
      if (waiter.pending.size === 0) {
        clearTimeout(waiter.timer);
        waiter.resolve();
      }
    } else if (e.data.msg === 'workerReady') {
      debugWorkerLog(`[Scene] 📬 Received 'workerReady' message from ${e.currentTarget.name}`);
      loadMark(`ready ${e.currentTarget.name}`);
      this._takeWorkerLoadMarks(e.currentTarget.name, e.data.loadMarks);
      this.handleWorkerReady(e.currentTarget.name);
    } else if (e.data.msg === 'loadMarks') {
      this._takeWorkerLoadMarks(e.currentTarget.name, e.data.marks);
    } else if (e.data.msg === 'gpuInfo') {
      this._takeGpuInfo(e.data);
    } else if (e.data.msg === 'gpuLost') {
      this.game?._onGpuLost?.(this, e.data.backend);
    } else if (e.data.msg === 'gpuRestored') {
      this.game?._onGpuRestored?.(this);
    } else if (e.data.msg === 'error') {
      const { title, message, stack } = e.data;
      const workerName = e.currentTarget.name;

      // Log to console with full details
      console.error(
        `❌ FATAL ERROR in [${workerName}] worker:\n${title}\n${message}\n${stack || ''}`
      );

      this._workerFailed(workerName, title, message);
    } else if (e.data.msg === SCENE_SEND_MSG) {
      this._deliverMessage(e.data.data);
    } else if (e.data.msg === 'entityError' || e.data.msg === 'entityErrorCount') {
      this._onEntityError(e.data, e.currentTarget.name);
    } else if (e.data.msg === 'box2dReady') {
      const payload = {
        msg: 'box2dReady',
        sab: e.data.sab,
        bodyCapacity: e.data.bodyCapacity,
        channelOffsets: e.data.channelOffsets,
        sleepingByteOffset: e.data.sleepingByteOffset,
        commandSab: e.data.commandSab,
        queryAabbSab: e.data.queryAabbSab || null,
        overlapCircleSab: e.data.overlapCircleSab || null,
        rayCastSab: e.data.rayCastSab || null,
        castRayAllSab: e.data.castRayAllSab || null,
        liquidFunQuerySab: e.data.liquidFunQuerySab || null,
        liquidFunExtractSab: e.data.liquidFunExtractSab || null,
        liquidFunUserDataListSab: e.data.liquidFunUserDataListSab || null,
        contactSab: e.data.contactSab,
        movedSab: e.data.movedSab || null,
        hitSab: e.data.hitSab || null,
        jointBreakSab: e.data.jointBreakSab || null,
        eventHeaderBaseIndex: e.data.eventHeaderBaseIndex,
        contactBeginBaseIndex: e.data.contactBeginBaseIndex,
        contactEndBaseIndex: e.data.contactEndBaseIndex,
        sensorBeginBaseIndex: e.data.sensorBeginBaseIndex,
        sensorEndBaseIndex: e.data.sensorEndBaseIndex,
        contactEventCapacity: e.data.contactEventCapacity,
        sensorEventCapacity: e.data.sensorEventCapacity,
        contactPairIntStride: e.data.contactPairIntStride || 2,
        eventHeaderIntCount: e.data.eventHeaderIntCount || 11,
        liquidFunHeap: e.data.liquidFunHeap || null,
      };
      bindBox2dHotFields(payload);
      this.box2dHotFields = payload;
      if (payload.liquidFunHeap) {
        LiquidFun.bindHeapPose(payload.liquidFunHeap);
      }
      if (payload.commandSab) {
        bindCommandRing(payload.commandSab, Transform.life);
      }
      if (payload.queryAabbSab) {
        bindQueryAabbSab(payload.queryAabbSab);
      }
      if (payload.overlapCircleSab) {
        bindOverlapCircleSab(payload.overlapCircleSab);
      }
      if (payload.rayCastSab) {
        bindRayCastSab(payload.rayCastSab);
      }
      if (payload.castRayAllSab) {
        bindCastRayAllSab(payload.castRayAllSab);
      }
      if (payload.liquidFunQuerySab) {
        bindLiquidFunQuerySab(payload.liquidFunQuerySab);
      }
      if (payload.liquidFunExtractSab) {
        bindLiquidFunExtractSab(payload.liquidFunExtractSab);
      }
      if (payload.liquidFunUserDataListSab) {
        bindLiquidFunUserDataListSab(payload.liquidFunUserDataListSab);
      }
      if (payload.movedSab) {
        bindMovedBodies(payload.movedSab);
      }
      for (const worker of this.getAllWorkers()) {
        if (worker && worker !== e.currentTarget) {
          worker.postMessage(payload);
        }
      }
    } else if (e.data.msg === 'liquidFunHeap') {
      const heap = e.data.liquidFunHeap || null;
      if (heap) LiquidFun.bindHeapPose(heap);
      const payload = { msg: 'liquidFunHeap', liquidFunHeap: heap };
      for (const worker of this.getAllWorkers()) {
        if (worker && worker !== e.currentTarget) {
          worker.postMessage(payload);
        }
      }
    } else if (e.data.msg === 'liquidFunCleared') {
      const payload = { msg: 'liquidFunCleared' };
      for (const worker of this.getAllWorkers()) {
        if (worker && worker !== e.currentTarget) {
          worker.postMessage(payload);
        }
      }
    } else if (e.data.msg === 'layerContentReady') {
      Layer.resolveLayerContentReady(e.data.layerId, e.data.requestId);
    } else if (e.data.msg === 'primeDone') {
      this._takeWorkerLoadMarks(e.currentTarget.name, e.data.loadMarks);
      this._takePrimeDone(e.data.id);
    } else if (e.data.msg === 'spatialPrimeDone') {
      this._takeWorkerLoadMarks(e.currentTarget.name, e.data.loadMarks);
      this._takeSpatialPrimeDone(e.data.id);
    } else if (e.data.msg === 'barrierDone') {
      const b = this._barrier;
      if (b && b.id === e.data.id && --b.left === 0) {
        this._barrier = null;
        b.resolve();
      }
    } else if (e.data.msg === 'restoreSaveComplete') {
      const pending = this._pendingRestoreComplete;
      this._pendingRestoreComplete = null;
      if (pending && e.data.error) {
        pending.reject(new Error(`SaveGame: restore failed on logic0: ${e.data.error}`));
      } else if (pending) {
        pending.resolve({
          restored: e.data.restored || 0,
          failed: e.data.failed || 0,
          idPairs: e.data.idPairs || [],
        });
      }
    } else if (e.data.msg === 'hotSwapResult') {
      if (this._hotSwapReply) this._hotSwapReply(e.data);
    } else if (e.data.msg === 'instanceFields') {
      if (this._pendingInstanceFields) this._pendingInstanceFields(e.data.workerIndex | 0, e.data.entries || []);
    } else if (e.data.msg === 'instanceFieldsApplied') {
      if (this._pendingInstanceFieldsApplied) this._pendingInstanceFieldsApplied();
    } else if (
      e.data.msg === 'drainSpawnCommandsComplete' ||
      e.data.msg === 'spawnBatchComplete'
    ) {
      const workerIndex = e.data.workerIndex | 0;
      const pending = this._pendingSpawnBatch?.get(workerIndex);
      if (pending) {
        this._pendingSpawnBatch.delete(workerIndex);
        pending.resolve(e.data);
      }
    } else {
      // Log unexpected messages for debugging
      debugWorkerLog(`[Scene] 📨 Received message from ${e.currentTarget.name}:`, e.data.msg, e.data);
    }
  }

  /**
   * A worker's ErrorReporter posts the first throw of each distinct error, then
   * counts at most once a second. The worker already printed the Error; here
   * the scene keeps the list (getEntityErrors) and, in debug, shows it. Counts are kept per worker by the name the
   * page gave it: a worker's own name is empty for logic workers, and two of them would overwrite each other's.
   * @param {object} data - entityError or entityErrorCount message
   * @param {string} [workerName] - the posting worker's name on the page (logic0, logic1, …)
   */
  _onEntityError(data, workerName = data.workerName) {
    let rec = this._entityErrors.get(data.key);
    if (data.msg === 'entityError') {
      if (!rec) {
        rec = {
          phase: data.phase,
          className: data.className,
          entityIndex: data.entityIndex,
          message: data.message,
          stack: data.stack,
          counts: new Map(),
        };
        this._entityErrors.set(data.key, rec);
      }
    } else if (!rec) {
      return;
    }
    rec.counts.set(workerName, data.count);
    this._renderEntityErrors();
  }

  /**
   * Game-code errors seen this scene, one row per distinct (class, phase, message).
   * @returns {{ phase: string, className: string, entityIndex: number, message: string, stack: string, count: number }[]}
   */
  getEntityErrors() {
    const out = [];
    for (const rec of this._entityErrors.values()) {
      let count = 0;
      for (const n of rec.counts.values()) count += n;
      out.push({
        phase: rec.phase,
        className: rec.className,
        entityIndex: rec.entityIndex,
        message: rec.message,
        stack: rec.stack,
        count,
      });
    }
    return out;
  }

  /** update() threw: told once and then counted, as a worker does with an entity's throw, and the frame goes on. */
  _updateThrew(error) {
    this._errorReporter ??= new ErrorReporter((data) => this._onEntityError(data), 'page');
    this._errorReporter.report(error, 'update', this.constructor.name);
  }

  /** Debug builds only: a small list in the corner, not the fatal overlay. */
  _renderEntityErrors() {
    if (typeof document === 'undefined' || !this.game || !this.game.debugEnabled) return;
    if (this._entityErrorsDismissed) return;
    let box = document.getElementById('weed-entity-errors');
    if (!box) {
      box = document.createElement('div');
      box.id = 'weed-entity-errors';
      box.style.cssText =
        'position:fixed;left:12px;bottom:12px;max-width:560px;z-index:10000;' +
        'background:rgba(110,0,0,0.92);color:#fff;font:12px/1.4 monospace;' +
        'padding:8px 10px;border-radius:6px;box-shadow:0 2px 10px rgba(0,0,0,0.5);';
      document.body.appendChild(box);
    }
    box.textContent = '';
    const head = document.createElement('div');
    head.style.cssText = 'display:flex;justify-content:space-between;gap:12px;font-weight:bold;margin-bottom:4px;';
    head.textContent = 'Game code threw (details in the console)';
    const close = document.createElement('button');
    close.textContent = '×';
    close.style.cssText = 'background:none;border:0;color:#fff;font:bold 14px monospace;cursor:pointer;';
    close.onclick = () => {
      this._entityErrorsDismissed = true;
      box.remove();
    };
    head.appendChild(close);
    box.appendChild(head);
    const rows = this.getEntityErrors();
    const shown = rows.length > 8 ? 8 : rows.length;
    for (let r = 0; r < shown; r++) {
      const e = rows[r];
      const line = document.createElement('div');
      const who = e.className ? `${e.className}${e.entityIndex >= 0 ? ` #${e.entityIndex}` : ''} · ` : '';
      line.textContent = `${who}${e.phase}: ${e.message}  ×${e.count}`;
      box.appendChild(line);
    }
    if (rows.length > shown) {
      const more = document.createElement('div');
      more.textContent = `… ${rows.length - shown} more (scene.getEntityErrors())`;
      box.appendChild(more);
    }
  }

  _showFatalErrorMessage(workerName, title, message) {
    // Check if error overlay already exists
    let overlay = document.getElementById('fatal-error-overlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'fatal-error-overlay';
      overlay.style.cssText = `
        position: fixed;
        top: 20px;
        left: 20px;
        right: 20px;
        background: rgba(255, 0, 0, 0.9);
        color: white;
        padding: 20px;
        border-radius: 8px;
        z-index: 10000;
        font-family: monospace;
        box-shadow: 0 4px 15px rgba(0,0,0,0.5);
        border: 2px solid white;
      `;
      document.body.appendChild(overlay);
    }

    const errorHtml = `
      <h2 style="margin-top: 0; border-bottom: 1px solid white; padding-bottom: 10px;">
        ⚠️ Engine Error: ${title}
      </h2>
      <p><strong>Worker:</strong> ${workerName}</p>
      <p><strong>Message:</strong> ${message}</p>
      <hr style="border: 0; border-top: 1px solid rgba(255,255,255,0.3); margin: 15px 0;">
      <p style="font-size: 0.9em; opacity: 0.8;">
        The game engine has encountered a fatal error and may have stopped rendering.
        Check the browser console for more details.
      </p>
      <button onclick="location.reload()" style="
        background: white;
        color: red;
        border: none;
        padding: 10px 20px;
        border-radius: 4px;
        cursor: pointer;
        font-weight: bold;
        margin-top: 10px;
      ">Reload Page</button>
    `;

    overlay.innerHTML = errorHtml;
  }

  /**
   * DX-IGPUWARN: the renderer worker's GPU (backend, name, vendor, kind) into scene.gpu, and one warning a page when the kind is
   * integrated. A laptop with two GPUs gives the page the integrated one unless the system's settings say otherwise;
   * no JS API lists a machine's GPUs, so the warning says how to check rather than that a faster one exists.
   * @param {{ backend: string, name: string, vendor: string, kind: string }} data
   */
  _takeGpuInfo(data) {
    this.gpu = Object.freeze({
      backend: String(data.backend),
      name: String(data.name),
      vendor: String(data.vendor),
      kind: String(data.kind),
    });
    if (this.gpu.kind !== 'integrated' || warnedIntegratedGpu) return;
    warnedIntegratedGpu = true;
    console.warn(
      `WeedJS: the browser gave this page an integrated GPU (${this.gpu.name || 'unnamed'}). If the machine has a ` +
        'dedicated GPU too, the system\'s graphics settings can give the browser that one (Windows: Settings > System > ' +
        'Display > Graphics). scene.gpu tells the game which GPU it got.',
    );
  }

  /**
   * A worker failed: shown on the page. One that was not ready yet never will be, so the load ends there and loadScene
   * rejects: the game can tell its player, or load another scene.
   */
  _workerFailed(workerName, title, message) {
    this._showFatalErrorMessage(workerName, title, message);
    if (!this.workerReadyStates[workerName]) {
      this._rejectReady(new Error(`WeedJS: the ${workerName} worker failed before the scene started. ${title}: ${message}`));
    }
  }

  handleWorkerReady(workerName) {
    debugWorkerLog(`[Scene] ✅ Worker "${workerName}" is ready!`);
    this.workerReadyStates[workerName] = true;

    if (workerName === 'physics' && this.pendingPhysicsUpdates.length) {
      debugWorkerLog(`[Scene] 📤 Sending ${this.pendingPhysicsUpdates.length} pending physics updates...`);
      this.pendingPhysicsUpdates.forEach((update) => {
        this.workers.physics.postMessage({
          msg: 'updatePhysicsConfig',
          config: update,
        });
      });
      this.pendingPhysicsUpdates = [];
    }

    // Log current ready states
    const readyCount = Object.values(this.workerReadyStates).filter((ready) => ready).length;
    const totalWorkers = Object.keys(this.workerReadyStates).length;
    debugWorkerLog(`[Scene] 📊 Workers ready: ${readyCount}/${totalWorkers}`);

    // Log which workers are still waiting
    const waitingWorkers = Object.entries(this.workerReadyStates)
      .filter(([name, ready]) => !ready)
      .map(([name]) => name);
    if (waitingWorkers.length > 0) {
      debugWorkerLog(`[Scene] ⏳ Still waiting for: ${waitingWorkers.join(', ')}`);
    }

    const allReady = Object.values(this.workerReadyStates).every((ready) => ready);

    if (allReady) {
      debugWorkerLog(`[Scene] 🎉 All workers are ready!`);
      if (this.resolveReady) {
        debugWorkerLog(`[Scene] ✅ Resolving ready promise`);
        this.resolveReady();
      }
    }
  }

  getAllWorkers() {
    return Object.values(this.workers).flat().filter(w => w);
  }

  startAllWorkers() {
    const allWorkers = this.getAllWorkers();

    debugWorkerLog(`[Scene] 🚀 Starting ${allWorkers.filter(w => w).length} workers...`);
    for (const worker of allWorkers) {
      if (worker) {
        debugWorkerLog(`[Scene]   → Sending 'start' message to ${worker.name}`);
        worker.postMessage({ msg: 'start', paused: this.state.pause });
      }
    }
    this._workersWait = false;
    // create() paused the game (it opens on a menu): the workers stop after the start, as the main loop did.
    if (this.state.pause) {
      this._postToRunning('pause');
      this._drawPausedStart().catch(() => {}); // a worker that does not answer: the picture waits for resume()
    }
    debugWorkerLog(`[Scene] ✅ All start messages sent`);
  }

  /**
   * A game that opens paused (on a menu) shows its world behind it: one more frame, with no time passed, of the workers
   * that make the picture, one after another. The frame each ran before the pause came with the others', before any had
   * what the next one draws, and only the floor was seen until resume().
   */
  async _drawPausedStart() {
    const { particle, preRenderWorkers, renderer } = this.workers;
    for (const group of [[particle], preRenderWorkers, [renderer]]) {
      if (!this.state.pause) return;
      await this._stepWorkerGroup(group, NO_TIME_MS);
    }
  }

  /**
   * One lockstep frame: main-thread update, then workers in pipeline order.
   * Requires config.manualStep. Does not schedule further frames.
   * @param {number} [deltaTimeMs=16.67]
   */
  async stepFrame(deltaTimeMs = 16.67) {
    if (!this.config.manualStep) {
      throw new Error('stepFrame requires config.manualStep: true');
    }
    const dt = Number(deltaTimeMs);
    if (!(dt > 0)) {
      throw new Error('stepFrame needs deltaTime > 0');
    }

    Time._advanceSimNow(simClockStepMs(dt, Time.scale, true));
    this.updateInternal(dt);

    await this._stepWorkerGroup(this.workers.logicWorkers, dt);
    await this._stepWorkerGroup(this.workers.physics ? [this.workers.physics] : [], dt);
    await this._stepWorkerGroup(this.workers.spatialWorkers, dt);
    await this._stepWorkerGroup(this.workers.particle ? [this.workers.particle] : [], dt);
    await this._stepWorkerGroup(this.workers.preRenderWorkers, dt);
    await this._stepWorkerGroup(this.workers.renderer ? [this.workers.renderer] : [], dt);
    // DX-CUSTOMWORKER: off the frame chain, after it: a step runs a copy's update and the messages it has waiting.
    await this._stepWorkerGroup(this.workers.customWorkers, dt);
  }

  /**
   * @param {number} count
   * @param {number} [deltaTimeMs=16.67]
   */
  async stepFrames(count, deltaTimeMs = 16.67) {
    const n = count | 0;
    for (let i = 0; i < n; i++) {
      await this.stepFrame(deltaTimeMs);
    }
  }

  _stepWorkerGroup(workers, deltaTime) {
    const list = (workers || []).filter(Boolean);
    if (list.length === 0) return Promise.resolve();
    const id = ++this._stepSeq;
    return new Promise((resolve, reject) => {
      const pending = new Set(list.map((w) => w.name));
      const timer = setTimeout(() => {
        const waiter = this._stepWaiters.get(id);
        if (!waiter) return;
        this._stepWaiters.delete(id);
        reject(new Error(`step ${id} timeout waiting for ${[...waiter.pending].join(',')}`));
      }, 20000);
      this._stepWaiters.set(id, { pending, resolve, reject, timer });
      for (const w of list) {
        w.postMessage({ msg: 'step', deltaTime, id });
      }
    }).finally(() => {
      const waiter = this._stepWaiters.get(id);
      if (waiter?.timer) clearTimeout(waiter.timer);
      this._stepWaiters.delete(id);
    });
  }

  /**
   * FNV-1a of active Transform x/y/rotation bits (main-thread HEAP views).
   * @returns {{ hash: string, count: number }}
   */
  hashActiveTransforms() {
    const active = Transform.active;
    const xs = Transform.x;
    const ys = Transform.y;
    const rot = Transform.rotation;
    if (!active || !xs || !ys) {
      return { hash: 'missing', count: 0 };
    }
    const bits = new Uint32Array(1);
    const f32 = new Float32Array(bits.buffer);
    let h = 2166136261 >>> 0;
    let count = 0;
    const n = active.length;
    for (let i = 0; i < n; i++) {
      if (active[i] === 0) continue;
      count++;
      h ^= i;
      h = Math.imul(h, 16777619) >>> 0;
      f32[0] = xs[i];
      h ^= bits[0];
      h = Math.imul(h, 16777619) >>> 0;
      f32[0] = ys[i];
      h ^= bits[0];
      h = Math.imul(h, 16777619) >>> 0;
      if (rot) {
        f32[0] = rot[i];
        h ^= bits[0];
        h = Math.imul(h, 16777619) >>> 0;
      }
    }
    return { hash: (h >>> 0).toString(16).padStart(8, '0'), count };
  }

  /**
   * FNV-1a of live LiquidFun particle x/y bits. count 0 / hash 'none' if LF unbound.
   * @returns {{ hash: string, count: number }}
   */
  hashLiquidFun() {
    const views = LiquidFun.getViews();
    if (!views?.x || !views.y || !views.count) {
      return { hash: 'none', count: 0 };
    }
    const n = views.count[0] | 0;
    const xs = views.x;
    const ys = views.y;
    const bits = new Uint32Array(1);
    const f32 = new Float32Array(bits.buffer);
    let h = 2166136261 >>> 0;
    for (let i = 0; i < n; i++) {
      h ^= i;
      h = Math.imul(h, 16777619) >>> 0;
      f32[0] = xs[i];
      h ^= bits[0];
      h = Math.imul(h, 16777619) >>> 0;
      f32[0] = ys[i];
      h ^= bits[0];
      h = Math.imul(h, 16777619) >>> 0;
    }
    return { hash: (h >>> 0).toString(16).padStart(8, '0'), count: n };
  }

  countActiveTransforms() {
    const active = Transform.active;
    if (!active) return 0;
    let n = 0;
    for (let i = 0; i < active.length; i++) {
      if (active[i]) n++;
    }
    return n;
  }

  readWorkerStepMs() {
    const one = (sab, slot) => {
      if (!sab) return 0;
      return new Float32Array(sab)[slot] || 0;
    };
    const multi = (sab, schema, count) => {
      if (!sab || count < 1) return 0;
      const view = new Float32Array(sab);
      let sum = 0;
      for (let i = 0; i < count; i++) {
        sum += view[i * schema.STRIDE_FLOATS + schema.STEP_MS] || 0;
      }
      return sum;
    };
    const logicCount = this.config.logic?.numberOfLogicWorkers || 1;
    return {
      physics: one(this.buffers.physicsStats, PHYSICS_STATS.STEP_MS),
      particle: one(this.buffers.particleStats, PARTICLE_STATS.STEP_MS),
      renderer: one(this.buffers.rendererStats, RENDERER_STATS.STEP_MS),
      preRender: one(this.buffers.preRenderStats, PRE_RENDER_STATS.STEP_MS),
      spatial: multi(this.buffers.spatialStats, SPATIAL_STATS, this.numberOfSpatialWorkers),
      logic: multi(this.buffers.logicStats, LOGIC_STATS, logicCount),
      custom: multi(this.buffers.customStats, CUSTOM_STATS, this.customWorkerCopies.length),
      main: this.mainStepMs || 0,
    };
  }

  /**
   * Merge physics config and post it to the physics worker (or queue until ready).
   * @param {object} [partialConfig]
   */
  updatePhysicsConfig(partialConfig = {}) {
    if (!partialConfig || typeof partialConfig !== 'object') return;

    Object.assign((this._rawConfig || this.config).physics, partialConfig);
    const updatePayload = { ...partialConfig };

    if (this.workers.physics && this.workerReadyStates && this.workerReadyStates.physics) {
      this.workers.physics.postMessage({
        msg: 'updatePhysicsConfig',
        config: updatePayload,
      });
    } else {
      this.pendingPhysicsUpdates.push(updatePayload);
    }
  }

  // ---------------------------------------------------------------------------
  // Input callbacks — called by GameEngine's event listeners
  // ---------------------------------------------------------------------------

  onKeyDown(key) {
    const wasDown = this.keyboard[key] === true;
    this.keyboard[key] = true;
    if (!wasDown && this.views.input) {
      const index = this.keyMap[key];
      if (index !== undefined) {
        this.views.input[this.inputBufferSize + index]++;
      }
    }
    this.updateKeyboardBuffer(key);
  }

  onKeyUp(key) {
    this.keyboard[key] = false;
    this.updateKeyboardBuffer(key);
  }

  /**
   * Mirror the held-key state into the SAB the logic workers read.
   *
   * With a `key` argument this is O(1): only the key that just changed can have
   * changed, because `onKeyDown`/`onKeyUp` are the only writers of
   * `this.keyboard` and each calls straight back in here. Without an argument it
   * is a full sync, which is what the buffer setup path needs.
   *
   * The two produce identical bytes. `this.keyboard` is also assigned wholesale
   * by teardown (sceneSharedBuffers.js) and by the constructor, and both of
   * those are followed by a buffer (re)bind that calls this with no argument, so
   * there is no path where keys change without a full sync catching up.
   *
   * @param {string} [key] the single key that changed, or nothing for a full sync
   */
  updateKeyboardBuffer(key) {
    const input = this.views.input;
    if (!input) return;

    if (key !== undefined) {
      const index = this.keyMap[key];
      if (index !== undefined) input[index] = this.keyboard[key] ? 1 : 0;
      return;
    }

    // Full sync over the cached flattened map - no per-call allocation.
    const names = this._keyNames;
    const indices = this._keyIndices;
    const keyboard = this.keyboard;
    for (let i = 0; i < names.length; i++) {
      input[indices[i]] = keyboard[names[i]] ? 1 : 0;
    }
  }

  /**
   * Refresh the main-thread camera mirror and the cursor's world points.
   *
   * The mouse inverts this mirror, so it holds the camera Pixi draws: the
   * newest published render-queue camera. The Camera SAB x/y can trail that
   * by the follow ease (90 world px at 600 px/s with smoothing 0.1), because
   * the drawn follow is snapped to the packed pose. Before the first publish
   * the SAB is all there is.
   */
  updateCameraBuffer() {
    const cam = this.camera;
    const q = this._drawnCameraViews();
    if (!q || !readQueueCamera(q.sync, q.a, q.b, cam)) {
      cam.zoom = Camera.zoom;
      cam.x = Camera.x;
      cam.y = Camera.y;
      cam.rotation = Camera.rotation;
    }
    cam.canvasWidth = Camera.canvasWidth;
    cam.canvasHeight = Camera.canvasHeight;

    Mouse.updateWorldPosition(cam);
  }

  /** Render-queue camera views for the current buffer set; rebound after a restart. */
  _drawnCameraViews() {
    const buffers = this.buffers;
    const sab = buffers?.renderQueueSync;
    if (!sab || !buffers.renderQueueCameraA || !buffers.renderQueueCameraB) return null;
    let q = this._drawnCam;
    if (!q || q.sab !== sab) {
      q = this._drawnCam = {
        sab,
        sync: new Int32Array(sab),
        a: createRenderQueueCameraViews(buffers.renderQueueCameraA),
        b: createRenderQueueCameraViews(buffers.renderQueueCameraB),
      };
    }
    return q;
  }

  startMainLoop() {
    const clock = this.buffers?.frameClock ? bindFrameClock(this.buffers.frameClock) : null;
    this._inputChain = this.buffers?.frameChain ? new Int32Array(this.buffers.frameChain) : null;
    const totals = this.buffers?.frameTotals ? bindFrameTotals(this.buffers.frameTotals) : null;
    const mainSlot = frameClockSlot('main');
    const loop = (currentTime) => {
      // E-24. Publish the display frame before any worker of this vsync is
      // expected to stamp, including while the scene is paused, so a paused
      // main thread does not freeze the generation workers still read.
      const frameAbs = TIME_ORIGIN + performance.now();
      // Sample before the new publish. Main's rAF is registered before the
      // workers', so at this moment their latest stamp is the generation still
      // in the header — the one they ran just after the previous main callback.
      // Sampling after the publish reads that same stamp against the new t0 and
      // reports a fake one-frame lead.
      if (clock && !this.state.pause && this._phaseLog && this._phaseLog.length < 600) {
        this._phaseLog.push(readPhaseSample(clock));
      }
      if (clock) publishFrame(clock, frameAbs);
      // E-219: this frame's pointer and key events are in: Chrome dispatches them before its animation frame callbacks.
      // The logic workers, which wake on the same vsync about 0.2 ms before this callback, wait for it
      // (logic.waitForInput) and read them this frame instead of the next. First thing in the callback: logic waits
      // under a millisecond. (The gamepads are read in updateInternal below: logic sees them a frame later, as before.)
      const chain = this._inputChain;
      if (chain && !this.state.pause) {
        Atomics.add(chain, 1, 1);
        Atomics.notify(chain, 1);
      }

      if (!this.state.pause) {
        if (this._framePaused) {
          this._framePaused = false;
          dropPausedPresses();
        }
        // 0..100 ms, as a worker's frame (updateFrameTiming): a hidden tab has no frames, and the time away is not played.
        const deltaTime = Math.max(0, Math.min(100, currentTime - this.lastFrameTime));
        this.lastFrameTime = currentTime;

        // The shared sim clock (Time.simNowMs) moves once a frame, at this frame's wall time; pause() stops it.
        Time._stepSimFrame(frameAbs);

        const t0 = performance.now();
        this.updateInternal(deltaTime);
        this.mainStepMs = performance.now() - t0;
        if (totals) addFrame(totals, mainSlot, this.mainStepMs, 0, 0);

        this.mainFrameNumber++;
        this.mainFrameTimesSum -= this.mainFrameTimes[this.mainFrameTimeIndex];
        this.mainFrameTimes[this.mainFrameTimeIndex] = deltaTime;
        this.mainFrameTimesSum += deltaTime;
        this.mainFrameTimeIndex = (this.mainFrameTimeIndex + 1) % this.mainFPSFrameCount;

        const averageFrameTime = this.mainFrameTimesSum / this.mainFPSFrameCount;
        this.mainFPS = 1000 / averageFrameTime;

        if (clock) {
          MAIN_STAMP[0] = frameAbs;
          MAIN_STAMP[1] = TIME_ORIGIN + performance.now();
          stampStep(clock, mainSlot, MAIN_STAMP);
        }
      } else {
        // updateInternal does not run; a handler's write to the sun still goes out, and a menu's scroll is not kept
        // for the frame that resumes.
        Sun.publish();
        Mouse.wheel = 0;
        this._framePaused = true;
      }

      // DebugUI reads mainFPS from this field

      // Store the RAF ID so we can cancel it later
      this.animationFrameId = requestAnimationFrame(loop);
    };

    this.lastFrameTime = performance.now(); // the load is no frame
    this.animationFrameId = requestAnimationFrame(loop);
  }

  updateInternal(deltaTime) {
    // Sim dt for scene gameplay and the sun. Free-cam stays on the wall step
    // (input). mainStepMs / mainFPS are measured around this call, unscaled.
    const simMs = Time.scaleSimMs(deltaTime);
    const dtRatio = simMs / 16.67;
    const wallRatio = deltaTime / 16.67;

    // E-248: this.audioMetrics is filled by the debug panels that show it (SoundManager.getMetrics scans every audio
    // slot: 2048 Atomics loads a frame in Predator, for metrics nothing read without the panels).

    // Camera pose comes from Camera SAB getters (workers call Camera.follow*).
    this.updateCameraBuffer();

    // The cycle and update write the sun's private copy; workers see it once, at Sun.publish() below.
    Sun.beginFrame();
    this.updateSunDayCycle(simMs);

    // Update input edge flags on the main thread so Scene.update() can use them
    // the same way entity tick() does in workers.
    Gamepad.poll();
    Keyboard.updateEdgeFlags();
    Mouse.updateEdgeFlags();
    Gamepad.updateEdgeFlags();

    // Call user's update hook
    try {
      this.update(dtRatio, simMs, performance.now(), this.mainFrameNumber);
    } catch (error) {
      this._updateThrew(error);
    }

    GrabSystem.update(this, deltaTime);

    // Free-cam after scene.update so scenes can setFreeTarget / pauseFreeZoom first
    Camera.updateFree(wallRatio);

    Sun.publish();

    // Reset per-frame input state (after update so devs can read it)
    Mouse._publishWheel();
    Mouse.snapshotPreviousFrame();
  }

  /**
   * Update sun day cycle if enabled
   * Advances time and updates sun position/intensity/color
   * @param {number} deltaTime - Time since last frame in milliseconds
   */
  updateSunDayCycle(deltaTime) {
    if (!Sun.isInitialized) return;

    const dayCycleConfig = this.config.lighting?.sun?.dayCycle;
    if (!dayCycleConfig?.enabled) return;

    const dayDurationMinutes = dayCycleConfig.dayDurationMinutes || 1440;

    Sun.advanceTime(deltaTime, 1, dayDurationMinutes);
  }

  createKeyIndexMap() {
    return this.keyMap;
  }

  /**
   * Sync worker kill. F5 / close must not wait for GPU unconfigure.
   */
  killWorkers() {
    if (this._workersKilled) return;
    this._workersKilled = true;

    if (this.animationFrameId !== null) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = null;
    }

    const allWorkers = this.getAllWorkers();
    for (const worker of allWorkers) {
      if (!worker) continue;
      worker.onmessage = null;
      worker.onerror = null;
      if (typeof worker.terminate === 'function') worker.terminate();
    }
  }

  async destroy() {
    debugWorkerLog(`🔴 Scene ${this.constructor.name}: Destroying...`);

    GrabSystem.reset();
    if (typeof document !== 'undefined') document.getElementById('weed-entity-errors')?.remove();

    // =========================================================================
    // CRITICAL: Clear global references FIRST to allow GC of the scene
    // window.scene holds a reference - without clearing, the entire scene stays in memory
    // =========================================================================
    if (typeof window !== 'undefined') {
      window.scene = null;
      delete window.downloadBigAtlas;
      delete window.inspectBigAtlas;
    }
    GameObject.scene = null;

    this.killWorkers();

    teardownSceneSharedState(this);

    this._releaseBootAssets();

    debugWorkerLog(`✅ Scene ${this.constructor.name}: Destroyed!`);
  }

  /**
   * Deterministically release boot-time asset memory (atlas canvas, ImageBitmaps,
   * decal RGBA extracts). After a successful init most ImageBitmaps were
   * transferred to the renderer worker (so close() is a no-op on the detached
   * husks), but on a failed/partial init they are still alive on this thread --
   * closing them here frees the pixel memory immediately instead of waiting
   * for GC of the scene graph.
   */
  _releaseBootAssets() {
    for (const sheet of Object.values(this.loadedSpritesheets || {})) {
      for (const bitmap of sheet?.imageBitmaps || []) bitmap?.close?.();
    }
    for (const texture of Object.values(this.loadedTextures || {})) {
      texture?.close?.();
    }
    for (const tilemap of Object.values(this.loadedTilemaps || {})) {
      tilemap?.tilesetBitmap?.close?.();
    }

    this.loadedSpritesheets = {};
    this.loadedTextures = {};
    this.loadedTilemaps = {};
    this.loadedFloorPictures = {};
    this.loadedAdobeAnimateAssets = {};
    this.decalTextureData = null;
    this.decalMemory = null;
    this.box2dBlock = null;
    this.bigAtlasInspect = null;
    this.bigAtlasInspectMaps = null;
    this.bigAtlasJson = null;
    this.bigAtlasProxySheets = null;
    this._loadedShaderSources = null;
    this._computeShaderNames = null;
  }

  pause() {
    this.state.pause = true;
    Time._stopSimClock();
    if (this._runsAfterSave !== null) this._runsAfterSave = false;
    this._postToRunning('pause');
  }

  /**
   * 'pause' or 'resume' to every worker that has started. While the scene loads they wait, paused, for 'start', which
   * comes with the pause the scene was left in (startAllWorkers): a 'resume' before it would start a loop of its own.
   */
  _postToRunning(msg) {
    if (this._workersWait) return;
    for (const worker of this.getAllWorkers()) worker.postMessage({ msg });
  }

  /**
   * Pause every worker and wait until each has stopped. Workers handle
   * messages only between frames, so one that answers the barrier sent after
   * 'pause' is idle and writes nothing until resume(). A worker that never
   * answers is waited for at most timeoutMs.
   * @param {number} [timeoutMs=2000]
   * @returns {Promise<void>}
   */
  pauseAndSettle(timeoutMs = 2000) {
    this.pause();
    const workers = this.getAllWorkers();
    if (!workers.length) return Promise.resolve();
    const id = (this._barrierSeq = (this._barrierSeq | 0) + 1);
    // A call still waiting was posted before this one: what answers this one answers it.
    const earlier = this._barrier;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this._barrier?.id !== id) return;
        console.warn(`[Scene] pauseAndSettle: ${this._barrier.left} worker(s) did not answer`);
        const barrier = this._barrier;
        this._barrier = null;
        barrier.resolve();
      }, timeoutMs);
      this._barrier = {
        id,
        left: workers.length,
        resolve: () => {
          clearTimeout(timer);
          resolve();
          earlier?.resolve();
        },
      };
      for (const worker of workers) worker.postMessage({ msg: 'barrier', id });
    });
  }

  resume() {
    if (this._runsAfterSave !== null) {
      this._runsAfterSave = true; // a save reads the world: it resumes at its end
      return;
    }
    this.state.pause = false;
    this.lastFrameTime = performance.now();
    Gamepad.poll(); // paused frames do not: a button pressed meanwhile is counted before the workers look (dropPausedPresses)
    this._postToRunning('resume');
  }

  setPresenting(on) {
    // N-87: a hidden page stops the frame loops (requestAnimationFrame, here and in the workers), so the sim clock
    // stops too, or GPU particles would age through the hidden time while everything else stood still. The loop's
    // next frame starts it again, from where it stopped.
    if (!on) Time._stopSimClock();
    const worker = this.workers.renderer;
    if (worker) worker.postMessage({ msg: 'presenting', value: !!on });
  }

  rebindSurface() {
    const worker = this.workers.renderer;
    if (worker) worker.postMessage({ msg: 'rebindSurface' });
  }

  /**
   * Resize the canvas and propagate new dimensions to Camera and all workers
   * Called by GameEngine.resize() when the window is resized (autoResize) or manually
   * @param {number} width - New canvas width in pixels
   * @param {number} height - New canvas height in pixels
   */
  resize(width, height) {
    if (!usableCanvasSize(width, height)) return;
    // N-508: the engine's own keys, in the plain config (this.config is game code's view once the scene runs).
    const config = this._rawConfig || this.config;
    config.canvasWidth = width;
    config.canvasHeight = height;

    Camera.canvasWidth = width;
    Camera.canvasHeight = height;

    const allWorkers = this.getAllWorkers();
    allWorkers.forEach((worker) => {
      if (worker) worker.postMessage({ msg: 'resize', width, height });
    });
  }

  /**
   * Sparse save of active serializable entities to IndexedDB.
   * @param {string} [slotId]
   */
  async saveGame(slotId) {
    const { saveGame } = await import('./save/saveGame.js');
    return saveGame(this, slotId);
  }

  /**
   * Load a save slot by remounting this scene class with restore payload.
   * @param {string} slotId
   */
  async loadGame(slotId) {
    const { loadGame } = await import('./save/saveGame.js');
    // The remount keeps this scene's loadScene data and params; state that
    // must come from the save belongs in onSaveGame.
    return loadGame(this.game, this.constructor, slotId, { data: this.data, params: sceneParams() });
  }

  /**
   * Finish the spawns create() / createNewGame() made before the first frame.
   * Each worker that got pinned spawns by message confirms them (it handles
   * messages in order) and hands over their list updates; then logic0 drains
   * the ring once (the extras sidecar carries the non-x/y keys of ring spawns),
   * adds those lists and confirms. Every entity is listed before frame 1.
   */
  async _flushCreateSpawns() {
    const extras = this._createSpawnExtras;
    this._createSpawnExtras = [];
    const logic0Spawns = this._createLogic0Spawns;
    this._createLogic0Spawns = 0;
    const owners = this._createOwnerSpawns;
    this._createOwnerSpawns = new Set();
    if (logic0Spawns === 0 && extras.length === 0 && owners.size === 0) return;
    if (!this.workers.logicWorkers?.[0]) return;

    const listUpdates = [];
    await Promise.all(
      Array.from(owners, async (w) => {
        const reply = await this._awaitSpawnAck(w, { msg: 'spawnBarrier' });
        if (reply.spawns.length > 0 || reply.despawns.length > 0) {
          listUpdates.push({ spawns: reply.spawns, despawns: reply.despawns });
        }
      }),
    );
    try {
      await this._awaitSpawnAck(0, {
        msg: 'drainSpawnCommands',
        extras: extras.length ? extras : undefined,
        listUpdates: listUpdates.length ? listUpdates : undefined,
      });
    } catch (error) {
      throw namedCloneError(error, extras);
    }
  }

  /** Post to a logic worker and wait for its spawn ack; resolves with the reply. */
  _awaitSpawnAck(workerIndex, message) {
    if (!this._pendingSpawnBatch) this._pendingSpawnBatch = new Map();
    const done = new Promise((resolve, reject) => {
      this._pendingSpawnBatch.set(workerIndex, { resolve, reject });
    });
    this.workers.logicWorkers[workerIndex].postMessage(message);
    return done;
  }

  /**
   * @internal What Enemy.spawn runs on the page: reserve a pool index (atomic
   * pop), then hand the setup to the logic worker that owns the entity. logic0
   * takes it from the ring when the config fits (x/y only; inside create() the
   * other keys ride a sidecar); a spawn pinned to another worker goes there by
   * message.
   * @param {Function} EntityClass
   * @param {object} spawnConfig
   * @returns {number} the index, or −1 (pool full, or not an entity of this scene)
   */
  _spawnFromPage(EntityClass, spawnConfig) {
    if (!EntityClass.freeList || !EntityClass.freeListTop) {
      if (!this._warnedNotInScene.has(EntityClass.name)) {
        this._warnedNotInScene.add(EntityClass.name);
        console.error(`WeedJS: ${EntityClass.name}.spawn(): ${EntityClass.name} is not in this scene's static entities.`);
      }
      return -1;
    }
    // Lock-free CAS pop (Treiber stack): safe against spawns/despawns on logic workers
    const entityIndex = popEntity(EntityClass.freeListTop, EntityClass.freeList, EntityClass.startIndex);
    if (entityIndex < 0) {
      // Pool exhausted: one warning per type per scene, the rest are counted
      reportPoolExhausted(EntityClass);
      return -1;
    }
    // N-507: a new life of the slot, reserved until its logic worker sets it up: a message sent to it now waits for it.
    Messages.reserveGeneration(entityIndex);

    // Not active yet: the owner sets Transform.active after the setup (the
    // spatial worker would grid an entity that is not listed). The position is
    // written now so a joint can use the index at once.
    const x = spawnConfig.x ?? 0;
    const y = spawnConfig.y ?? 0;
    Transform.x[entityIndex] = x;
    Transform.y[entityIndex] = y;

    const owner = resolveForceProcessOnLogicWorker(
      typeof spawnConfig.forceProcessOnLogicWorker === 'number'
        ? spawnConfig.forceProcessOnLogicWorker
        : typeof EntityClass.forceProcessOnLogicWorker === 'number'
          ? EntityClass.forceProcessOnLogicWorker
          : -1,
      this.numberOfLogicWorkers,
    );
    GameObject.writeForceProcessOnLogicWorker(entityIndex, EntityClass.entityType, owner);

    if (
      owner <= 0 &&
      isSpawnCommandRingBound() &&
      ringCarriesSpawnConfig(spawnConfig, this._spawnBatchOpen) &&
      tryPushSpawn(EntityClass.entityType | 0, entityIndex, x, y, owner)
    ) {
      if (this._spawnBatchOpen) {
        this._createLogic0Spawns++;
        if (!isXyOnlySpawnConfig(spawnConfig)) {
          this._createSpawnExtras.push({ entityIndex, className: EntityClass.name, spawnConfig: postableSpawnConfig(spawnConfig) });
        }
      }
      return entityIndex;
    }

    const workerIndex = owner >= 0 ? owner : 0;
    const target = this.workers.logicWorkers?.[workerIndex];
    if (target) {
      try {
        target.postMessage({ msg: 'spawn', className: EntityClass.name, spawnConfig: postableSpawnConfig(spawnConfig), entityIndex });
      } catch (error) {
        GameObject._returnReservedSlot(EntityClass, entityIndex); // its config does not clone
        throw error;
      }
      if (this._spawnBatchOpen) {
        if (workerIndex === 0) this._createLogic0Spawns++;
        else this._createOwnerSpawns.add(workerIndex);
      }
    }
    return entityIndex;
  }

  /** @internal What Enemy.despawn runs on the page: logic0 despawns the index. */
  _despawnFromPage(entityIndex) {
    const generation = Messages.generationOf(entityIndex);
    if (isSpawnCommandRingBound() && tryPushDespawn(entityIndex, generation)) return;
    this.workers.logicWorkers?.[0]?.postMessage({ msg: 'despawn', entityIndex, generation });
  }

  /** @internal What Enemy.despawnAll runs on the page: logic0 handles it. */
  _despawnAllFromPage(EntityClass) {
    this.workers.logicWorkers?.[0]?.postMessage(GameObject._despawnAllMessage(EntityClass));
  }

  getPoolStats(EntityClass) {
    if (EntityClass.startIndex == null || EntityClass.poolSize == null) {
      return { total: 0, active: 0, available: 0, dropped: 0 };
    }

    const startIndex = EntityClass.startIndex;
    const total = EntityClass.poolSize;
    let activeCount = 0;

    for (let i = startIndex; i < EntityClass.endIndex; i++) {
      if (Transform.active[i]) {
        activeCount++;
      }
    }

    return {
      total: total,
      active: activeCount,
      available: total - activeCount,
      dropped: droppedSpawns(EntityClass),
    };
  }

  /**
   * Get detailed memory usage for all SharedArrayBuffers owned by this scene.
   * Traverses this.buffers recursively and returns per-category and total usage.
   *
   * @returns {object} Detailed memory summary object
   */
  getMemoryUsageSummary() {
    return buildMemoryUsageSummary(this.buffers);
  }

  /**
   * Get memory usage plus component allocation metadata.
   * Useful for spotting sparse components that are expensive under dense storage.
   *
   * @returns {object} Detailed memory report with componentAllocations
   */
  getMemoryUsageReport() {
    return buildSceneMemoryUsageReport(this);
  }

  /**
   * Get the total size of all SharedArrayBuffers used by the scene
   * @param {boolean} includeBreakdown - If true, returns an object with total and breakdown by category
   * @returns {number|object} Total size in bytes, or object with {total, breakdown} if includeBreakdown is true
   */
  getSharedBufferSize(includeBreakdown = false) {
    return getSharedBufferSizeFromBuffers(this.buffers, includeBreakdown);
  }
}

/**
 * Pair each key name with its slot index in one `Object.entries` pass.
 *
 * `Object.keys` and `Object.values` do not line up on this map. The digit keys
 * `'0'..'9'` are canonical numeric strings, so `Object.values` emits them first,
 * numerically, and a two-pass cache writes every key's held state into another
 * key's slot. One entries pass cannot disagree with itself.
 *
 * @param {Record<string, number>} keyMap
 * @returns {{ names: string[], indices: Int32Array }}
 */
export function flattenKeyMap(keyMap) {
  const keyEntries = Object.entries(keyMap);
  const keyTotal = keyEntries.length;
  const names = new Array(keyTotal);
  const indices = new Int32Array(keyTotal);
  for (let i = 0; i < keyTotal; i++) {
    names[i] = keyEntries[i][0];
    indices[i] = keyEntries[i][1];
  }
  return { names, indices };
}

export { Scene };
