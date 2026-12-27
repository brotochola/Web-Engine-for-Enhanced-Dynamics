import { debugWorkerLog } from './debugLog.js';
import { resetEngineModules } from './engineModuleReset.js';
import { createSpatialPublishMemory, spatialPublishMemoryBytes } from './spatialPublishMemory.js';
import { resolveNeighborAggregates } from './neighborAggregatesSpec.js';
import { createRenderQueueMemory, renderQueueMemoryBytes } from './renderQueueMemory.js';
import { captureLocalBytes, captureStaticsBytes } from './logicCapture.js';
import { createNavigationMemory } from './navigationMemory.js';
import { createMeshPoseLists, meshPoseCapacity } from './meshPoseList.js';
import { createParentPoseLists, parentPoseCapacity } from './parentPoseList.js';
import { POSE_SLOTS, POSE_SYNC_BYTES } from './poseSlots.js';
import { createNavRequestRings } from './navRequestRing.js';
import { GameObject } from '../core/gameObject.js';
import { Transform } from '../components/transform.js';
import { RigidBody } from '../components/rigidBody.js';
import { Collider } from '../components/collider.js';
import { SpriteRenderer } from '../components/spriteRenderer.js';
import { MeshRenderer } from '../components/meshRenderer.js';
import { AdobeAnimComponent } from '../components/adobeAnimComponent.js';
import { LpcAnimComponent } from '../components/lpcAnimComponent.js';
import { DecorationComponent } from '../components/decorationComponent.js';
import { BulletComponent } from '../components/bulletComponent.js';
import { DecorationPool } from '../core/decorationPool.js';
import { DecorationMarks, decorationMarkWords } from '../core/decorationMarks.js';
import { DecorationSpatial } from '../core/decorationSpatial.js';
import { BulletPool } from '../core/bulletPool.js';
import { ShadowCaster } from '../components/shadowCaster.js';
import { DirectionalSprite } from '../components/directionalSprite.js';
import { FlashComponent } from '../components/flashComponent.js';
import { LightEmitter } from '../components/lightEmitter.js';
import { LightOccluder } from '../components/lightOccluder.js';
import { CameraInOutListener } from '../components/cameraInOutListener.js';
import { CollisionListener } from '../components/collisionListener.js';
import { Grab } from '../components/grab.js';
import { AdobeAnimRegistry } from '../core/adobeAnimRegistry.js';
import { DebugFlags } from '../core/debug/debugFlags.js';
import { Mouse } from '../core/mouse.js';
import { Gamepad } from '../core/gamepad.js';
import Keyboard from '../core/keyboard.js';
import { Camera } from '../core/camera.js';
import { cameraHeightScaleY } from './cameraView.js';
import { CLOCK_BYTES, Time } from '../core/timeScale.js';
import { GpuParticles } from '../core/gpuParticles.js';
import { Tween, tweenBufferBytes } from '../core/tween.js';
import {
  SUN_DEFAULTS,
  DEFAULT_MAX_ITEMS_PER_LAYER,
  DEFAULT_LAYERS,
  LIGHTING_DEFAULTS,
  lightGlowResolutionOf,
  lightUpdateIntervalOf,
} from './configDefaults.js';
import { Sun } from '../core/sun.js';
import { LightingControl } from '../core/lightingControl.js';
import { RendererControl } from '../core/rendererControl.js';
import { Layer } from '../core/layer.js';
import {
  computeBufferSize as computeRenderQueueBufferSize, RENDER_QUEUE_CAMERA_BYTES, RENDER_QUEUE_SYNC_BYTES,
} from '../render/renderQueueLayout.js';
import { computeGpuQueueBufferSize, gpuQueueCaps } from '../render/gpuQueueLayout.js';
import { opaqueTablesFloats } from '../render/gpuPackClient.js';
import { computeLightSlotBytes } from '../render/lightSlots.js';
import {
  SORT_SPRITES_PIXI, SORT_SPRITES_PRERENDER, assertKeyedStaticsFit, indexedSpritesEnabled, keyedSpritesEnabled, keyedStaticsNeed,
  preRenderKeyedPack,
  textureSideMax, ySortEnabled,
} from '../render/rendererBackend.js';
import { resetFreeList, resetEntity } from './atomicFreeList.js';
import { NavGrid } from '../core/navGrid.js';
import { Grid } from '../core/grid.js';
import { DebugDraw } from '../core/debug/debugDraw.js';
import {
  RENDERER_STATS,
  MISC_STATS,
  PHYSICS_STATS,
  SPATIAL_STATS,
  LOGIC_STATS,
  CUSTOM_STATS,
  PRE_RENDER_STATS,
  LIGHTING_STATS,
} from './workersUtils.js';
import { createFrameClockBuffer } from './frameClock.js';
import { createFrameTotalsBuffer } from './frameTotals.js';
import { liquidFunRenderByteSize } from '../render/liquidFunRender.js';
import { liquidFunGroupsByteSize, LIQUIDFUN_GROUPS_MAX } from './liquidFunGroups.js';
import { LiquidFun } from '../core/liquidFun.js';
import { Joint } from '../core/joint.js';
import { ColliderFixture } from '../core/colliderFixture.js';
import { ChainPoints } from '../core/chainPoints.js';
import { MeshGeometry } from '../core/meshGeometry.js';
import { createMeshMemory, meshLayerCapacities, meshLayerIds } from './meshMemory.js';
import { SoundManager } from '../core/soundManager.js';
import { Query } from '../core/query.js';
import { SharedResource } from '../core/sharedResource.js';
import { Decal } from '../core/decal.js';
import { MAX_COMPONENTS, MAX_ENTITIES, MAX_ENTITY_TYPES } from '../core/querySystem.js';
import {
  bindEntityIdWidth,
  entityIdBytes,
  EntityIdArray,
  maxEntitiesForWidth,
  resolveEntityIdWidth,
  MAX_ENTITIES_U16,
} from './entityIdWidth.js';
import {
  BODY_DIRTY,
  bindBodySyncBuffers,
} from '../box2d/box2dBodySync.js';
import { bindStaticSceneryGen, bindStaticTypes, staticBlocks, staticSceneryBytes } from '../core/staticScenery.js';
import { createSpawnCommandRingSab, bindSpawnCommandRing } from './spawnCommandRing.js';
import { createListUpdateRings } from './listUpdateRing.js';
import { fillLogicOwners } from './logicOwner.js';
import { poolExhaustionBytes, bindPoolExhaustion } from './poolExhaustion.js';
import { MAX_POOL_SLOTS, PoolSlotArray, poolFreeListTopBytes, poolSlotBytes } from './poolSlotWidth.js';
import { impactRingBytes } from './impactRing.js';
import { visibilityMemoryBytes, visibilityMemoryOpts } from './visibilityMemory.js';
import { wallRowsLayout } from '../render/visibility/lampWallRow.js';
import { emitAdobeTablesBytes } from '../workers/preRenderEmitClient.js';
import { Messages } from '../core/messages.js';
import { createSpatialOwnership } from './spatialOwnership.js';
import { bindInputStamp, createLatencyStampBuffer } from './latencyStamp.js';

/** Cell count ceiling. Not an entity id. 2^20 covers a 4096 px world at a 4 px cell. */
export const MAX_SPATIAL_CELLS = 1 << 20;

function assertIntegerInRange(label, value, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${label} must be an integer in [${min}, ${max}], got ${value}`);
  }
}

export function validateSceneSharedBufferConfig(scene) {
  const { config, registeredClasses, totalEntityCount, nextComponentId } = scene;
  const width = resolveEntityIdWidth(config);
  const maxEnt = maxEntitiesForWidth(width);

  assertIntegerInRange('totalEntityCount', totalEntityCount, 0, maxEnt);
  assertIntegerInRange('registered entity type count', registeredClasses.length, 0, MAX_ENTITY_TYPES);
  assertIntegerInRange('component type count', nextComponentId, 0, MAX_COMPONENTS);

  for (const registration of registeredClasses) {
    const label = `entity pool "${registration.class?.name || 'unknown'}"`;
    assertIntegerInRange(`${label} count`, registration.count, 0, maxEnt);
    assertIntegerInRange(`${label} startIndex`, registration.startIndex, 0, maxEnt);
    assertIntegerInRange(
      `${label} endIndex`,
      registration.startIndex + registration.count,
      0,
      maxEnt
    );
    if (width !== 32 && registration.count > MAX_ENTITIES_U16) {
      throw new RangeError(
        `${label} count ${registration.count} needs 32-bit ids: config.entityIdWidth 'auto' (the default) or 32, not 16`,
      );
    }
  }

  // E-129: 32-bit slot ids past 65 535, up to MAX_POOL_SLOTS (poolSlotWidth.js).
  assertIntegerInRange('particle.maxParticlesPerThread', config.particle.maxParticlesPerThread, 0, MAX_POOL_SLOTS);
  assertIntegerInRange('decoration.maxDecorations', config.decoration.maxDecorations, 0, MAX_POOL_SLOTS);
  assertIntegerInRange('bullet.maxBullets', config.bullet.maxBullets, 0, MAX_POOL_SLOTS);
  assertIntegerInRange('tween.maxTweens', config.tween?.maxTweens ?? 0, 0, 1 << 20);
  // N-253: the Joint component's lists hold 16-bit joint indices (0xffff is none): 65 535 joints at most.
  assertIntegerInRange('physics.maxJoints', config.physics.maxJoints || 0, 0, Math.min(maxEnt, 65535));
  assertIntegerInRange(
    'physics.maxFixturePoolSize',
    config.physics.maxFixturePoolSize || 0,
    0,
    MAX_ENTITIES,
  );
  assertIntegerInRange(
    'physics.maxChainPoints',
    config.physics.maxChainPoints || 0,
    0,
    1 << 20,
  );
  // E-130: up to 65535 vertices the arena is 16-bit; past that 32-bit, up to MeshGeometry.VERT_CAP (2^20).
  assertIntegerInRange(
    'renderer.maxMeshVerts',
    config.renderer?.maxMeshVerts ?? 0,
    0,
    MeshGeometry.VERT_CAP,
  );
  assertIntegerInRange(
    'renderer.maxMeshIndices',
    config.renderer?.maxMeshIndices ?? 0,
    0,
    MeshGeometry.INDEX_CAP,
  );
  assertIntegerInRange('spatial.maxNeighbors', config.spatial.maxNeighbors, 0, MAX_ENTITIES);
  assertIntegerInRange('spatial.maxEntitiesPerCell', config.spatial.maxEntitiesPerCell, 1, 255);

  const cellSize = config.spatial?.cellSize || config.cellSize;
  assertIntegerInRange('spatial.cellSize', cellSize, 1, Number.MAX_SAFE_INTEGER);
  const gridCols = Math.ceil(config.worldWidth / cellSize);
  const gridRows = Math.ceil(config.worldHeight / cellSize);
  assertIntegerInRange('spatial grid columns', gridCols, 1, MAX_ENTITIES);
  assertIntegerInRange('spatial grid rows', gridRows, 1, MAX_ENTITIES);
  assertIntegerInRange('spatial total cells', gridCols * gridRows, 1, MAX_SPATIAL_CELLS);
}

function createUint16FreeListBuffers(buffers, freeListKey, freeListTopKey, count) {
  // freeList holds the Treiber-stack next links (u16 per slot);
  // top buffer is Int32Array[2]: [0]=packed head, [1]=free count
  buffers[freeListKey] = new SharedArrayBuffer(count * 2);
  buffers[freeListTopKey] = new SharedArrayBuffer(8);

  return {
    freeList: new Uint16Array(buffers[freeListKey]),
    freeListTop: new Int32Array(buffers[freeListTopKey]),
  };
}

/**
 * A slot pool's free list (E-129): the u16 stack's buffers up to 65 535 slots (Uint16 links, an 8-byte head),
 * FL4's past that (Uint32 links, a 16-byte head). SharedAtomicPool.initializeFreeList binds the same width.
 */
function createSlotFreeListBuffers(buffers, freeListKey, freeListTopKey, count) {
  buffers[freeListKey] = new SharedArrayBuffer(count * poolSlotBytes(count));
  buffers[freeListTopKey] = new SharedArrayBuffer(poolFreeListTopBytes(count));
  return {
    freeList: new (PoolSlotArray(count))(buffers[freeListKey]),
    freeListTop: new Int32Array(buffers[freeListTopKey]),
  };
}

function clearActiveFlags(array, count) {
  if (!array) return;
  for (let i = 0; i < count; i++) {
    array[i] = 0;
  }
}

/** Whether a class of the scene lists CameraInOutListener (onScreenEnter / onScreenExit). */
function listensToScreen(scene) {
  return (scene.registeredClasses || []).some((r) => r.class._componentList?.includes(CameraInOutListener));
}

function initializeCoreEntityAndComponentBuffers(scene) {
  const { buffers, config, componentPools } = scene;
  const totalEntityCount = scene.totalEntityCount;

  buffers.mouseData = new SharedArrayBuffer(Mouse.BUFFER_SIZE);
  Mouse.initialize(buffers.mouseData);

  buffers.gamepadData = new SharedArrayBuffer(Gamepad.BUFFER_SIZE);
  Gamepad.initialize(buffers.gamepadData);

  // E-197: the input-to-screen latency stamp (main stamps inputs into it; logic, physics, pre-render and Pixi carry it).
  // N-684: with a frame clock for each logic worker (pre-render's particle clock).
  buffers.latencyStamp = createLatencyStampBuffer(config.logic?.numberOfLogicWorkers | 0);
  // E-198: the frame chain: [0] the logic workers' frames done (each adds one at its frame's end); [1] (E-219) main's
  // frames with their inputs in (main adds one once Chrome has dispatched the frame's events and the gamepads are read);
  // [2] (N-146) the bell spatial's wait for the logic workers sleeps on (spatial.startOn 'logicDone'; a logic worker
  // rings it at its frame's end).
  buffers.frameChain = new SharedArrayBuffer(16);
  bindInputStamp(buffers.latencyStamp);

  const spatialOn = (config.spatial.numberOfSpatialWorkers | 0) > 0;
  scene.spatialPublish = null;
  if (spatialOn) {
    // The neighbour search runs only in WASM (spatialGather, spatialPublish), on the publish memory. Phase 4: in the
    // spatial part of Box2D's block when there is one (sized from the same spec), else a memory of its own.
    // E-199: with the regions of the neighbour aggregates the scene's types ask for (the spec's fifth entry).
    const [count, maxNeighbors, workers, grid, aggregates, colliderScan] = spatialPublishSpec(scene);
    const block = scene.box2dBlock;
    const place = block && block.spatialBytes > 0 ? { memory: block.memory, baseByte: block.spatialByte } : null;
    scene.spatialPublish = (place && createSpatialPublishMemory(count, maxNeighbors, workers, grid, place, aggregates, colliderScan))
      || createSpatialPublishMemory(count, maxNeighbors, workers, grid, null, aggregates, colliderScan);
    buffers.neighborData = scene.spatialPublish.buffer;
  } else {
    buffers.neighborData = null;
  }

  if (config.logic.staggeredUpdates) {
    buffers.nextTickData = new SharedArrayBuffer(totalEntityCount * 2);
  }

  // onScreenEnter / onScreenExit: whether each entity was on screen when its logic worker last looked. Shared, because a
  // slot's next entity may be another worker's. WS-5: the engine block's screenSeen
  // region where it has one (screenScanClient.js screenSeenView), else a buffer of its own.
  buffers.screenVisibilityData = listensToScreen(scene) && !(scene.renderQueueMemory?.layout.collect?.screenSeenByte >= 0)
    ? new SharedArrayBuffer(totalEntityCount)
    : null;

  buffers.forceProcessOnLogicWorkerData = new SharedArrayBuffer(totalEntityCount * 2);
  new Int16Array(buffers.forceProcessOnLogicWorkerData).fill(-1);
  buffers.entityTypeHasForcedLogicWorker = new SharedArrayBuffer(
    GameObject.ENTITY_TYPE_FORCE_PROCESS_FLAG_COUNT,
  );
  buffers.entityTypeForcedLogicWorkerCount = new SharedArrayBuffer(
    GameObject.ENTITY_TYPE_FORCE_PROCESS_FLAG_COUNT * 2,
  );
  // E-180: each entity type's active list version (GameObject.typeListVersions).
  buffers.typeListVersions = new SharedArrayBuffer(GameObject.ENTITY_TYPE_FORCE_PROCESS_FLAG_COUNT * 4);
  // The logic worker that owns each entity (GameObject._logicOwner); with one worker, zeros.
  buffers.logicOwnerData = new SharedArrayBuffer(totalEntityCount);
  const logicWorkers = config.logic.numberOfLogicWorkers;
  if (logicWorkers > 1) {
    const owners = new Uint8Array(buffers.logicOwnerData);
    for (const { class: { tickInterval }, entityType, startIndex, count } of scene.registeredClasses) {
      fillLogicOwners(owners, entityType, startIndex, count, logicWorkers, tickInterval);
    }
  }
  // Which of them runs each entity that lives (GameObject._liveOwner): one worker goes by Transform.active.
  buffers.liveOwnerData = logicWorkers > 1 ? new SharedArrayBuffer(totalEntityCount) : null;

  GameObject.initializeArrays(
    totalEntityCount,
    buffers.neighborData,
    buffers.nextTickData || null,
    buffers.forceProcessOnLogicWorkerData,
    buffers.entityTypeHasForcedLogicWorker,
    buffers.entityTypeForcedLogicWorkerCount,
    scene.spatialPublish ? scene.spatialPublish.neighborByte : 0,
    buffers.typeListVersions,
    buffers.logicOwnerData,
    logicWorkers,
    buffers.liveOwnerData,
  );

  for (const [componentName, pool] of Object.entries(componentPools)) {
    if (!pool.ComponentClass) continue;

    const ComponentClass = pool.ComponentClass;
    const bufferSize = ComponentClass.getBufferSize(totalEntityCount);
    if (bufferSize === 0) continue;

    // E-112: a block of the render-queue memory when it holds this component, else a buffer of its own.
    const at = buffers.componentDataByte?.[componentName];
    buffers.componentData[componentName] = at !== undefined
      ? scene.renderQueueMemory.buffer
      : new SharedArrayBuffer(bufferSize);
    ComponentClass.initializeArrays(buffers.componentData[componentName], totalEntityCount, at | 0);
  }
}

function initializeLiquidFunRenderBuffer(scene) {
  const lf = scene.config.physics?.liquidFun;
  if (!lf?.enabled) return;
  const maxCount = lf.maxCount | 0;
  if (maxCount <= 0) return;
  // Close-out group B: a region of the render-queue memory when it has one, where the emit kernel reads the rows.
  const rqm = scene.renderQueueMemory;
  const at = rqm?.layout.emit?.liquidFunRenderByte ?? -1;
  scene.buffers.liquidFunRender = at >= 0 ? rqm.buffer : new SharedArrayBuffer(liquidFunRenderByteSize(maxCount));
  scene.buffers.liquidFunRenderByte = at >= 0 ? at : 0;
  scene.buffers.liquidFunGroups = new SharedArrayBuffer(liquidFunGroupsByteSize(LIQUIDFUN_GROUPS_MAX));
  scene.liquidFunMaxCount = maxCount;
  LiquidFun.bindSabs({
    groups: scene.buffers.liquidFunGroups,
    render: scene.buffers.liquidFunRender,
    renderByte: scene.buffers.liquidFunRenderByte,
    maxCount,
  });
}

function initializeDecorationBuffers(scene) {
  const { buffers, config } = scene;
  const totalEntityCount = scene.totalEntityCount;
  const maxDecorations = config.decoration.maxDecorations;

  DecorationPool.reset();
  DecorationSpatial.reset();

  if (maxDecorations <= 0) return;

  const decorationBufferSize = DecorationComponent.getBufferSize(maxDecorations);
  const decorationAt = buffers.componentDataByte?.DecorationComponent;
  buffers.componentData.DecorationComponent = decorationAt !== undefined
    ? scene.renderQueueMemory.buffer
    : new SharedArrayBuffer(decorationBufferSize);
  DecorationComponent.initializeArrays(buffers.componentData.DecorationComponent, maxDecorations, decorationAt | 0);
  DecorationComponent.decorationCount = maxDecorations;

  const { freeList, freeListTop } = createSlotFreeListBuffers(
    buffers,
    'decorationFreeList',
    'decorationFreeListTop',
    maxDecorations
  );
  resetFreeList(freeListTop, freeList, maxDecorations);

  DecorationPool.initialize(maxDecorations);
  DecorationPool.initializeFreeList(buffers.decorationFreeList, buffers.decorationFreeListTop);

  // The active list: its count, then the live slots (E-129: u32 past 65 535). DX-GPUDECO: the decorations' copy draws
  // every live one, so no worker publishes a visible list, and no change ring feeds a snapshot.
  const Slot = PoolSlotArray(maxDecorations);
  buffers.activeDecorationsData = new SharedArrayBuffer((1 + maxDecorations) * Slot.BYTES_PER_ELEMENT);
  new Slot(buffers.activeDecorationsData)[0] = 0;
  // The list's lock and, past it on the same cache line, E-179c's change counts (decorationSpatial.js DECORATION_*_EPOCH).
  buffers.activeDecorationsLock = new SharedArrayBuffer(64);
  DecorationPool.initializeActiveList(buffers.activeDecorationsData, buffers.activeDecorationsLock);
  // E-203: the slots changed since the renderer copied them to the GPU (decorationMarks.js).
  buffers.decorationMarks = new SharedArrayBuffer(decorationMarkWords(maxDecorations) * 4);
  DecorationMarks.bind(buffers.decorationMarks, maxDecorations);

  const cellSize = config.spatial?.cellSize || config.cellSize;
  const gridWidth = Math.ceil(config.worldWidth / cellSize);
  const gridHeight = Math.ceil(config.worldHeight / cellSize);
  const totalCells = gridWidth * gridHeight;
  // The spatial links are decoration slots: u32 past 65 535 decorations (E-129).
  const slotBytes = poolSlotBytes(maxDecorations);
  buffers.decorationSpatialHead = new SharedArrayBuffer(totalCells * slotBytes);
  buffers.decorationSpatialNext = new SharedArrayBuffer(maxDecorations * slotBytes);
  buffers.decorationSpatialPrev = new SharedArrayBuffer(maxDecorations * slotBytes);
  buffers.decorationSpatialCellOf = new SharedArrayBuffer(maxDecorations * Int32Array.BYTES_PER_ELEMENT);
  buffers.decorationSpatialLock = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
  DecorationSpatial.initialize(
    {
      head: buffers.decorationSpatialHead,
      next: buffers.decorationSpatialNext,
      prev: buffers.decorationSpatialPrev,
      cellOf: buffers.decorationSpatialCellOf,
      lock: buffers.decorationSpatialLock,
    },
    { cellSize, gridWidth, gridHeight, maxDecorations },
    true
  );

  const maxAttached = config.decoration.maxAttachedDecorationsPerEntity;
  if (totalEntityCount > 0 && maxAttached > 0) {
    buffers.attachedDecorationCount = new SharedArrayBuffer(totalEntityCount);
    buffers.attachedDecorationIndices = new SharedArrayBuffer(totalEntityCount * maxAttached * slotBytes);
    DecorationPool.initializeAttachmentSlots(
      buffers.attachedDecorationCount,
      buffers.attachedDecorationIndices,
      totalEntityCount,
      maxAttached
    );
  }
}

function initializeBulletBuffers(scene) {
  const { buffers, config } = scene;
  const maxBullets = config.bullet.maxBullets;
  const maxImpactsPerFrame = config.bullet.maxImpactsPerFrame ?? 64;

  BulletPool.reset();

  if (maxBullets <= 0) return;

  const bulletBufferSize = BulletComponent.getBufferSize(maxBullets);
  // W19: in Box2D's block when the bullet tick's regions are there (renderQueueMemorySpec); else among the emit's
  // blocks, where the emit kernel reads it for the bullet and trail rows; else a buffer of its own.
  const rqm = scene.renderQueueMemory;
  const at = rqm?.layout.collect?.bullets?.componentByte ?? (rqm?.layout.emit?.bulletComponentByte ?? -1);
  if (at >= 0) buffers.componentDataByte.BulletComponent = at;
  buffers.componentData.BulletComponent = at >= 0 ? rqm.buffer : new SharedArrayBuffer(bulletBufferSize);
  BulletComponent.initializeArrays(buffers.componentData.BulletComponent, maxBullets, buffers.componentDataByte?.BulletComponent | 0);
  BulletComponent.bulletCount = maxBullets;

  const { freeList, freeListTop } = createSlotFreeListBuffers(
    buffers,
    'bulletFreeList',
    'bulletFreeListTop',
    maxBullets
  );
  resetFreeList(freeListTop, freeList, maxBullets);

  // DX-GPUBULLETS: the GPU draws every live bullet from its emit, so bullets have an active list and no visible one.
  const BulletSlot = PoolSlotArray(maxBullets);
  buffers.activeBulletsData = new SharedArrayBuffer((1 + maxBullets) * BulletSlot.BYTES_PER_ELEMENT);

  // N-129: the impacts go to the logic workers through a ring (impactRing.js): each reads what the misc worker
  // published since its last read, so a logic worker that misses a particle frame keeps that frame's impacts.
  buffers.impactBuffer = new SharedArrayBuffer(impactRingBytes(maxImpactsPerFrame));

  BulletPool.initialize(maxBullets);
  BulletPool.initializeFreeList(buffers.bulletFreeList, buffers.bulletFreeListTop);
}

/** The larger of `max` and the most pieces any frame of a compiled Adobe Animate asset draws. */
function maxFramePieces(asset, max) {
  const counts = asset?.framePieceCount;
  if (!counts) return max;
  let m = max;
  for (let i = 0; i < counts.length; i++) {
    const c = counts[i] | 0;
    if (c > m) m = c;
  }
  return m;
}

/**
 * The scene's lights: an entity of a class that lists LightEmitter (the Flash pool's among them, lighting.maxFlashes).
 * @param {object} scene with its classes registered
 * @returns {number}
 */
function lightEmitterSlots(scene) {
  let n = 0;
  const registered = scene.registeredClasses || [];
  for (let i = 0; i < registered.length; i++) {
    const components = registered[i].components;
    if (components && components.indexOf(LightEmitter) >= 0) n += registered[i].count | 0;
  }
  return n;
}

/**
 * The light-data texture's columns the scene asks for, before the GPU is asked: lighting.maxLights when it is set, else
 * every light it holds (lightEmitterSlots). gpuLimitsForScene asks the GPU when this passes the portable side.
 * @param {object} scene
 * @returns {number}
 */
export function lightsWanted(scene) {
  const set = scene.config.lighting?.maxLights;
  return set == null ? Math.max(1, lightEmitterSlots(scene)) : set;
}

/**
 * lighting.maxLights, the visible lights a frame (the light-data texture's width, a column a light, and the walls' rows):
 * null (the default) becomes every light the scene holds, capped by the GPU's largest texture side (textureSideMax: the
 * GPU's own when Scene.init asked it, else the portable side); a number is kept, and past that side it is a load error.
 * Writes the number back into the config, which the workers read. A number already there is left as it is (Scene.init
 * resolves it before memory is sized; createSceneSharedBuffers calls it again for callers that skip init).
 * @param {object} scene with its classes registered and scene.gpuLimits read
 */
export function resolveMaxLights(scene) {
  const lighting = scene.config.lighting;
  const limits = scene.gpuLimits ?? null;
  const side = textureSideMax(scene.config, limits);
  if (lighting.maxLights == null) {
    lighting.maxLights = Math.min(Math.max(1, lightEmitterSlots(scene)), side);
    debugWorkerLog(`[Scene] lighting.maxLights auto = ${lighting.maxLights}`);
    return;
  }
  assertIntegerInRange('lighting.maxLights', lighting.maxLights, 1, MAX_ENTITIES);
  if (lighting.maxLights > side) {
    const whose = limits ? 'this GPU' : "the portable limits (the GPU's own could not be read)";
    throw new Error(
      `WeedJS: lighting.maxLights is ${lighting.maxLights}, wider than the light-data texture can be on ${whose} `
      + `(${side} texels, a column a light). Set it to ${side} or less, or leave it null (every light the scene holds, up `
      + 'to that width).',
    );
  }
}

/**
 * Never-overflow floor for the main ENTITIES render queue's rows:
 * entities + LiquidFun particles + decorations + bullets×2 (+ trails) + the glow rows (an entity a LightEmitter class holds).
 * A piece character (Adobe or .lpc) is one row, which the GPU expands into its layers (E-678: its layers are sprite
 * instances, resolveMaxSpriteInstances, not rows).
 * Shadows / custom layers use their own queues and are not included.
 */
export function computeAutoMaxVisibleRenderables(scene) {
  const config = scene.config || {};
  const totalEntityCount = scene.totalEntityCount | 0;
  const liquidFunMax = config.physics?.liquidFun?.enabled
    ? (config.physics.liquidFun.maxCount | 0)
    : 0;
  const maxDecorations = config.decoration?.maxDecorations | 0;
  const maxBullets = config.bullet?.maxBullets | 0;
  // A glow row (type 3) is made for an entity whose LightEmitter glows (pre-render's _collectEntityGlow, the emit's
  // glow_row): at most one a light.
  const glowSlots = lightEmitterSlots(scene);

  // DX-GPUDECO: no decoration is a queue row, but this count is also the room of the entities' keyed batch, whose stream
  // merges the decorations drawn from their copy (decorationGpuDraw.js): they are counted for that room.
  return (
    totalEntityCount +
    liquidFunMax +
    maxDecorations +
    maxBullets * 2 +
    glowSlots
  );
}

/**
 * E-678: the sprite instances a frame of the entities' queue can draw: its rows (resolveMaxVisibleRenderables), and for
 * each row a piece character can take (as many as the queue's rows and the piece characters' pools allow) the layers of
 * the largest frame of pieces past the row's own. A piece root is one queue row the GPU expands into its layers
 * (preRenderEmit.c adobe_root, gpuPack.c's pieces form): the instance regions (Pixi's entity batch, the GPU queue's
 * sprites) take this many, the regions by queue row (the queues, the emit's collector, the painter's state; N-704, N-713:
 * the batch's poses, its keyed updates and its keyed table's slots) the rows alone. Equal to the rows in a scene without
 * piece characters.
 */
export function resolveMaxSpriteInstances(scene) {
  const rows = resolveMaxVisibleRenderables(scene);
  let maxPieces = 1;
  for (const asset of AdobeAnimRegistry.assets.values()) maxPieces = maxFramePieces(asset, maxPieces);
  // N-73: the registry fills after the atlas, long after the queue is sized; the scene knows its characters before.
  for (const asset of Object.values(scene._pieceCharacters ?? {})) maxPieces = maxFramePieces(asset, maxPieces);
  if (maxPieces <= 1) return rows;
  let roots = 0;
  const registered = scene.registeredClasses || [];
  for (let i = 0; i < registered.length; i++) {
    const components = registered[i].components;
    if (!components) continue;
    if (components.indexOf(AdobeAnimComponent) < 0 && components.indexOf(LpcAnimComponent) < 0) continue;
    roots += registered[i].count | 0;
  }
  return rows + Math.min(rows, roots) * (maxPieces - 1);
}

/**
 * The most statics rows the scene's sprite frames need: the keyed table (an entity's key, a decoration slot's, a LiquidFun
 * particle's, then a slot a queue row: N-713, not a sprite instance) where Pixi packs, or the indexed frames' rows (the
 * GPU queue's sprite instances, resolveMaxSpriteInstances) where pre-render sorts; 0 when neither. Scene.init asks the
 * GPU only when this passes the portable limits.
 */
export function staticsRowsNeeded(scene) {
  const { config } = scene;
  const maxSprites = resolveMaxSpriteInstances(scene);
  let rows = 0;
  if (Boolean((scene.componentPools || {}).SpriteRenderer?.ComponentClass) && keyedSpritesEnabled(config)) {
    rows = keyedStaticsNeed({
      entities: scene.totalEntityCount,
      decorations: config.decoration?.maxDecorations | 0,
      liquidFun: config.physics?.liquidFun?.enabled ? config.physics.liquidFun.maxCount | 0 : 0,
      queueRows: resolveMaxVisibleRenderables(scene),
      layerRows: customLayerRows(scene),
    });
  }
  const indexed = ySortEnabled(config.renderer?.ySort) && config.preRender?.sortSprites === SORT_SPRITES_PRERENDER;
  return indexed ? Math.max(rows, maxSprites) : rows;
}

export function resolveMaxVisibleRenderables(scene) {
  const config = scene.config;
  let maxVisibleRenderables = config.renderer?.maxVisibleRenderables;
  if (maxVisibleRenderables == null || maxVisibleRenderables <= 0) {
    maxVisibleRenderables = computeAutoMaxVisibleRenderables(scene);
    config.renderer.maxVisibleRenderables = maxVisibleRenderables;
    debugWorkerLog(
      `[Scene] renderer.maxVisibleRenderables auto = ${maxVisibleRenderables}`
    );
  }
  // Queue slots are draw items (not entity ids): entities, decorations, LiquidFun particles, glows.
  assertIntegerInRange(
    'renderer.maxVisibleRenderables',
    maxVisibleRenderables,
    0,
    16_777_216
  );
  return maxVisibleRenderables;
}

/**
 * The render queue's size and its memory (E-76 W9), made before the component buffers: with the emit
 * kernel on (E-112) the memory also holds the SpriteRenderer, ShadowCaster and DecorationComponent
 * blocks, which those components are then bound in (buffers.componentDataByte), and pre-render's emit
 * state. Without the memory (both switches off, or too big) every component keeps a buffer of its own.
 */
/**
 * What the render-queue memory will hold for this scene, computed from its config and pools before anything is
 * made: Phase 4 sizes Box2D's block from it before the shared buffers exist (renderQueueBlockBytes).
 */
export function renderQueueMemorySpec(scene) {
  const { config } = scene;
  initializeSceneLayers(scene);
  const maxVisibleRenderables = resolveMaxVisibleRenderables(scene);
  // E-678: the queue's rows hold a piece character as one row, the instance regions its layers.
  const maxSpriteInstances = resolveMaxSpriteInstances(scene);
  // E-162: room for indexed frames where pre-render sorts the sprites (the painter whose order they follow).
  // DX-ONEPATH step 1(c): and wherever pre-render runs the keyed pack (its slots there, an update a row).
  const keyedPack = Boolean((scene.componentPools || {}).SpriteRenderer?.ComponentClass) && preRenderKeyedPack(config);
  const indexed = keyedPack || (ySortEnabled(config.renderer?.ySort) && config.preRender?.sortSprites === SORT_SPRITES_PRERENDER
    && indexedSpritesEnabled(config.renderer, maxSpriteInstances, scene.gpuLimits ?? null));
  // The GPU queue's sprites are instances (pre-render's keyed pack expands piece roots into them). E-678: only that
  // pack writes them (and the glow rows and G-buffer words): where Pixi packs, in rows of its own, the queue holds none.
  // N-713's GPU queue follower: the glow rows a queue row each (a word: its row), and only for halos added.
  const glowsAdded = (config.lighting?.lightGlow ?? LIGHTING_DEFAULTS.lightGlow) !== 'sorted';
  const gpuCaps = gpuQueueCaps(maxSpriteInstances, config.lighting, indexed, keyedPack, !keyedPack, maxVisibleRenderables,
    glowsAdded);
  const emit = emitBlocks(scene);
  // E-114: the shadow stamp's scratch, sized by the sun casters' cap and the lighting config. LW-3: and the two light
  // slots the shadow rows go to, sized by the GPU queue's caps (maxSun, maxStamp, maxStampLights).
  const lighting = config.lighting || {};
  const stamp = lighting.shadows && (gpuCaps.maxSun | 0) > 0
    ? {
        maxSun: gpuCaps.maxSun | 0,
        maxPerEntity: lighting.maxShadowsPerEntity | 0,
        maxLights: lighting.maxShadowCastingLights | 0,
        lightSlotBytes: computeLightSlotBytes(gpuCaps),
      }
    : null;
  // W9d: Pixi packs the sprite rows itself (packGpuSprites 'pixi'), with the pack kernel, on rows of its own in this
  // memory, 15 floats a row.
  // DX-ONEPATH step 1(c): and where pre-render runs the keyed pack, so Pixi's keyed batch is made as it is where Pixi packs
  // (the opaque pass's rows and tables go in those rows).
  const pixiPack = config.preRender?.packGpuSprites === 'pixi' || keyedPack;
  // W4b: Transform (its state block and, without physics, its pose) and Collider too, next to the emit's
  // SpriteRenderer, so the sprite collect kernel reads every column there. With physics the pose is in Box2D's
  // heap, so these blocks, RigidBody's and the published pose buffers go only in Box2D's block (Phase 4).
  const pools = scene.componentPools || {};
  const n = scene.totalEntityCount;
  const physics = config.physics?.enabled !== false;
  // The engine block: Box2D's with physics (where the bodies' poses are), a memory of its own without (close-out
  // group B), laid out the same way.
  const inBlock = !physics || Boolean(pools.RigidBody?.ComponentClass);
  // W19: the bullet tick reads the pool, Transform, Collider with its fixtures and chain points, and the spatial grid
  // (when there is one) in the engine block, so its regions ride with these blocks; any pool size and id width (the
  // kernel's _u32 forms).
  const maxBullets = config.bullet?.maxBullets | 0;
  const bullets = inBlock && maxBullets > 0
    ? {
        bullets: maxBullets,
        entities: n,
        componentBytes: BulletComponent.getBufferSize(maxBullets),
        impacts: config.bullet.maxImpactsPerFrame ?? 64,
      }
    : null;
  // W2b: the visibility gather reads LightOccluder, Transform, Collider, the bodies' poses (with physics) and the
  // neighbour rows in the engine block and packs into the lighting worker's visibility regions placed there (so it
  // needs W2a's sweep): with walls (lighting.walls, OL-4).
  const visibility = inBlock && lighting.enabled && lighting.walls
    && Boolean(pools.LightOccluder?.ComponentClass) && Boolean(pools.Collider?.ComponentClass)
    && spatialPublishSpec(scene) !== null
    ? visibilityGatherSpec(scene)
    : null;
  // The collect's blocks whenever the emit reads sprites or glows (Transform's pose is the glow rows' too).
  const wantsCollect = Boolean(emit) && (emit.spriteBytes > 0 || emit.lightBytes > 0);
  // The bullet and trail rows read BulletComponent: among the emit's blocks when the bullet tick's are not there.
  if (emit && maxBullets > 0 && !bullets) emit.bulletBytes = BulletComponent.getBufferSize(maxBullets);
  const maxFixtures = config.physics?.maxFixturePoolSize | 0;
  const maxChainPoints = config.physics?.maxChainPoints | 0;
  const collect = (wantsCollect || bullets || visibility) && pools.Transform?.ComponentClass && (!physics || inBlock)
    ? {
        entities: n,
        transformBytes: Transform.getBufferSize(n),
        colliderBytes: pools.Collider?.ComponentClass ? Collider.getBufferSize(n) : 0,
        fixtureBytes: maxFixtures > 0 ? ColliderFixture.getBufferSize(maxFixtures, n) : 0,
        chainBytes: maxChainPoints > 0 ? ChainPoints.getBufferSize(maxChainPoints, n) : 0,
        rigidBodyBytes: physics ? RigidBody.getBufferSize(n) : 0,
        // WS-1: a slice of the logicScan region each.
        logicWorkers: config.logic?.numberOfLogicWorkers | 0,
        bullets,
        visibility,
        // WS-5: the screen pass's seen bytes, where its scan reads them.
        screenSeen: listensToScreen(scene),
      }
    : null;
  // W10: the painter sort's state for the worker that sorts the main queue (preRender.sortSprites, which the
  // scene resolved), next to the sort keys pre-render writes here.
  const sortSprites = config.preRender?.sortSprites;
  const painter = (sortSprites === SORT_SPRITES_PRERENDER || sortSprites === SORT_SPRITES_PIXI)
    ? { preRender: sortSprites === SORT_SPRITES_PRERENDER, pixi: sortSprites === SORT_SPRITES_PIXI }
    : null;
  return {
    maxVisibleRenderables,
    maxSpriteInstances,
    gpuCaps,
    // The pack and the emit run only in their kernels: every scene with a render queue makes the memory.
    enabled: true,
    args: [maxVisibleRenderables, computeRenderQueueBufferSize(maxVisibleRenderables), computeGpuQueueBufferSize(gpuCaps), emit, stamp, pixiPack],
    collect,
    painter,
  };
}

/**
 * W2b: the visibility gather's part of the collect spec: LightOccluder's block, the visibility memory's options and
 * bytes (pre-render places the memory with these options), and one event record per neighbour a row can hold.
 */
function visibilityGatherSpec(scene) {
  const { config } = scene;
  const n = scene.totalEntityCount;
  const opts = visibilityMemoryOpts({
    maxVerts: config.lighting.maxPolygonVertices || 128,
    entities: n,
    fixtures: config.physics.maxFixturePoolSize || 0,
  });
  return {
    opts,
    occluderBytes: LightOccluder.getBufferSize(n),
    bytes: visibilityMemoryBytes(opts),
    events: config.spatial.maxNeighbors | 0,
  };
}

/**
 * The spatial publish memory's arguments (createSpatialPublishMemory), or null without a spatial worker.
 */
/**
 * N-145: the entity slots a scene's buffers are made for. A scene with no entity types (a menu, LiquidFun or decorations
 * alone) keeps one slot no type owns and nothing spawns: with none, the spatial publish memory and physics's Transform,
 * RigidBody and Collider views were not made and the load failed.
 * @param {number} registered the slots the scene's entity types take
 */
export function sceneEntitySlots(registered) {
  return registered > 0 ? registered | 0 : 1;
}

/**
 * [entities, maxNeighbors, spatial workers, the grid's spec, the neighbour aggregates (E-199: resolveNeighborAggregates,
 * null when no type asks), whether the spatial workers find what moved themselves (E-615: no physics worker)]:
 * createSpatialPublishMemory's arguments but its place, or null without a spatial worker.
 */
function spatialPublishSpec(scene) {
  const { config } = scene;
  const workers = config.spatial?.numberOfSpatialWorkers | 0;
  if (!(workers > 0)) return null;
  const physics = config.physics?.enabled !== false;
  const aggregates = resolveNeighborAggregates(scene.registeredClasses, { physics });
  return [scene.totalEntityCount, config.spatial.maxNeighbors, workers, spatialGridSpec(config), aggregates, !physics];
}

/**
 * The bytes the spatial publish regions take in a block of Box2D's memory (Phase 4), 0 without them. Sized before
 * createSceneSharedBuffers binds the scene's entity id width, so it binds it here (the same width).
 */
export function spatialBlockBytes(scene) {
  bindEntityIdWidth(resolveEntityIdWidth(scene.config));
  const args = spatialPublishSpec(scene);
  return args ? spatialPublishMemoryBytes(...args) : 0;
}

/**
 * The bytes the render-queue regions take in a block of Box2D's memory (Phase 4), 0 when the scene makes no
 * render-queue memory. The collect's blocks are in it when the spec has them (with physics, its body variant),
 * and the painter state when the spec has it.
 */
export function renderQueueBlockBytes(scene) {
  const spec = renderQueueMemorySpec(scene);
  return spec.enabled ? renderQueueMemoryBytes(...spec.args, spec.collect, spec.painter) : 0;
}

function initializeRenderQueueMemory(scene) {
  const { buffers } = scene;
  buffers.componentDataByte = {};
  const spec = renderQueueMemorySpec(scene);
  scene.maxVisibleRenderables = spec.maxVisibleRenderables;
  scene.maxSpriteInstances = spec.maxSpriteInstances;
  scene.gpuQueueCaps = spec.gpuCaps;
  // Phase 4: in the block physics reserved in Box2D's memory when there is one and the regions fit it (they
  // were sized from the same spec); else a memory of its own. The collect's blocks always go with it when the spec
  // has them (the sprite collect runs only in its kernel); a painter state that would not fit is left out (pre-render
  // says so). The collect's body variant goes only in the block: outside Box2D's memory the kernel could not read
  // Transform's pose, so a scene with physics and no block (built without its physics worker) has no collect, and
  // pre-render says it cannot collect.
  const block = scene.box2dBlock;
  const place = block && spec.enabled ? { memory: block.memory, baseByte: block.byte } : null;
  const outside = spec.collect && spec.collect.rigidBodyBytes > 0 ? null : spec.collect;
  const shapes = (collect) => [[collect, spec.painter], [collect, null]];
  const make = (collect, painter, at) =>
    (!at || renderQueueMemoryBytes(...spec.args, collect, painter) <= block.queueBytes)
      ? createRenderQueueMemory(...spec.args, collect, painter, at)
      : null;
  let rqm = null;
  if (place) for (const [c, p] of shapes(spec.collect)) if ((rqm = make(c, p, place))) break;
  if (!rqm && spec.enabled) for (const [c, p] of shapes(outside)) if ((rqm = make(c, p, null))) break;
  // The emit and the collect run only in their kernels, on this memory (close-out group B): a scene with a render
  // queue needs it.
  if (!rqm && spec.enabled && spec.maxVisibleRenderables > 0) {
    const mb = Math.ceil(renderQueueMemoryBytes(...spec.args, outside, null) / 1048576);
    throw new Error(`render-queue memory: ${mb} MB (renderer.maxVisibleRenderables ${spec.maxVisibleRenderables}, the components `
      + 'and pools the emit and the collect read) could not be made: past the 2048 MB a kernel memory can take, or refused by the browser');
  }
  scene.renderQueueMemory = rqm;
  const c = scene.renderQueueMemory?.layout.collect;
  // N-714: with the logic frames' capture (the collect's regions), the local poses it copies of the children under a
  // body (logicCapture.js bindCaptureLocals): WS-7, its region of the block, where pre-render's children kernel reads them.
  buffers.captureLocals = c
    ? new Uint8Array(scene.renderQueueMemory.buffer, c.captureLocalsByte, captureLocalBytes(c.entities | 0))
    : null;
  if (c) {
    if (c.transformByte >= 0) buffers.componentDataByte.Transform = c.transformByte;
    if (c.rigidBodyByte >= 0) buffers.componentDataByte.RigidBody = c.rigidBodyByte;
    if (c.colliderByte >= 0) buffers.componentDataByte.Collider = c.colliderByte;
    if (c.visibility) buffers.componentDataByte.LightOccluder = c.visibility.occluderByte;
    if (c.fixtureByte >= 0) buffers.componentDataByte.ColliderFixture = c.fixtureByte;
    if (c.chainByte >= 0) buffers.componentDataByte.ChainPoints = c.chainByte;
  }
  const e = scene.renderQueueMemory?.layout.emit;
  if (!e) return;
  if (e.spriteRendererByte >= 0) buffers.componentDataByte.SpriteRenderer = e.spriteRendererByte;
  if (e.shadowCasterByte >= 0) buffers.componentDataByte.ShadowCaster = e.shadowCasterByte;
  if (e.decorationByte >= 0) buffers.componentDataByte.DecorationComponent = e.decorationByte;
  if (e.lightEmitterByte >= 0) buffers.componentDataByte.LightEmitter = e.lightEmitterByte;
  if (e.adobeAnimByte >= 0) buffers.componentDataByte.AdobeAnimComponent = e.adobeAnimByte;
  if (e.lpcAnimByte >= 0) buffers.componentDataByte.LpcAnimComponent = e.lpcAnimByte;
  if (e.directionalSpriteByte >= 0) buffers.componentDataByte.DirectionalSprite = e.directionalSpriteByte;
}

/**
 * The scene's layers from its config (Layer.initializeFromConfig), once per scene load: the render-queue memory's
 * spec reads the custom layers' queues from them, and Phase 4 sizes Box2D's block from that spec before the shared
 * buffers exist (reserveBox2dBlock). teardownSceneSharedState clears the mark.
 */
export function initializeSceneLayers(scene) {
  if (scene._sceneLayersReady === true) return;
  const { config } = scene;
  const builtInLayers = {};
  const defaultYSorting = ySortEnabled(config.renderer?.ySort);
  const glowAsSprite = (config.lighting?.lightGlow ?? LIGHTING_DEFAULTS.lightGlow) === 'sorted';
  for (const [name, defaults] of Object.entries(DEFAULT_LAYERS)) {
    if (name === 'lightGlows' && glowAsSprite) continue;
    builtInLayers[name] = {
      ...defaults,
      ySort: name === 'entities' ? defaultYSorting : defaults.ySort,
    };
  }
  // E-404: the glows' target, a share of the canvas (lighting.lightGlowResolution; the layer's resolution at run time).
  if (builtInLayers.lightGlows) builtInLayers.lightGlows.resolution = lightGlowResolutionOf(config.lighting);
  Layer.initializeFromConfig(config.layers, builtInLayers);
  // The particles' memory, a ring per thread that can emit; the main thread writes ring 0.
  GpuParticles.initializeFromConfig(config, scene.numberOfLogicWorkers);
  GpuParticles.writerSlot = 0;
  scene._sceneLayersReady = true;
}

/**
 * DX-ONEPATH step 2: the custom sprite layers' queue rows together (their maxItems), the keyed statics table's slots for
 * their keyless rows (the layers draw keyed against the entities' statics).
 */
function customLayerRows(scene) {
  initializeSceneLayers(scene);
  let rows = 0;
  const specs = customLayerQueueSpecs();
  for (let k = 0; k < specs.length; k++) rows += specs[k].maxItems | 0;
  return rows;
}

/** The custom sprite layers with a render queue (initializeSceneLayers first): [{ layerId, maxItems }] in id order. */
function customLayerQueueSpecs() {
  const out = [];
  const layerMetas = Layer._metadata?.layers || [];
  for (let i = 0; i < layerMetas.length; i++) {
    const meta = layerMetas[i];
    if (!meta || meta.builtIn || !meta.hasRenderQueue || meta.id === Layer.entitiesId) continue;
    if (!Layer.getById(meta.id)) continue;
    // ySort: Pixi sorts the layer's rows by their keys (its painter state is laid out with its queues).
    out.push({ layerId: meta.id, maxItems: meta.maxItems || DEFAULT_MAX_ITEMS_PER_LAYER, ySort: meta.ySort === true });
  }
  return out;
}

/**
 * The component blocks the emit memory holds: the scene's SpriteRenderer, ShadowCaster, decorations, LightEmitter,
 * DirectionalSprite (E-372) and the LiquidFun render buffer; with
 * Adobe Animate characters (W27), AdobeAnimComponent and room for the assets' tables, sized exactly from the assets
 * known before this memory is made (Scene._pieceCharacters; emitAdobeTablesBytes).
 */
function emitBlocks(scene) {
  const { config } = scene;
  const pools = scene.componentPools || {};
  const n = scene.totalEntityCount;
  const maxDecorations = config.decoration?.maxDecorations | 0;
  const lfMax = config.physics?.liquidFun?.enabled ? config.physics.liquidFun.maxCount | 0 : 0;
  const adobeOn = Boolean(pools.AdobeAnimComponent?.ComponentClass);
  // DX-GPUANIM phase 5: .lpc characters go through the Adobe emit (its asset tables, its stash) with their own component.
  const lpcOn = Boolean(pools.LpcAnimComponent?.ComponentClass);
  // E-678: the entity batch's instances. N-713: its keyless slots are its queue's rows (a piece character's layers share
  // its row's key), and so are its glow follower's rows (a glow row is one instance: the glows' pack expands no pieces,
  // and their rows are some of the queue's).
  const maxSprites = resolveMaxSpriteInstances(scene);
  const queueRows = resolveMaxVisibleRenderables(scene);
  const pixiKeyed = Boolean(pools.SpriteRenderer?.ComponentClass) && keyedSpritesEnabled(config);
  // Every keyed group takes its keys, or the scene does not load: no group is left to plain rows for want of room.
  if (pixiKeyed) {
    assertKeyedStaticsFit(config, {
      entities: n, decorations: maxDecorations, liquidFun: lfMax, queueRows,
      layerRows: customLayerRows(scene),
    }, scene.gpuLimits ?? null);
  }
  const keyedDecorations = pixiKeyed ? maxDecorations : 0;
  const keyedLiquidFun = pixiKeyed ? lfMax : 0;
  return {
    entities: n,
    // DX-ONEPATH decision 2: the bytes of the emit's texture tables (wasmMemoryMap.js emitTextureTablesLayout), from the
    // texture metadata (Scene._emitTextureBytes: -1 until the atlas is in, the tables then a block of their own in Box2D's
    // memory).
    textureBytes: scene._emitTextureBytes >= 0 ? scene._emitTextureBytes | 0 : -1,
    spriteBytes: pools.SpriteRenderer?.ComponentClass ? SpriteRenderer.getBufferSize(n) : 0,
    casterBytes: pools.ShadowCaster?.ComponentClass ? ShadowCaster.getBufferSize(n) : 0,
    decorationBytes: maxDecorations > 0 ? DecorationComponent.getBufferSize(maxDecorations) : 0,
    // The glow rows' LightEmitter columns.
    lightBytes: pools.LightEmitter?.ComponentClass ? LightEmitter.getBufferSize(n) : 0,
    // E-372: DirectionalSprite's columns, where pre-render's keyed caster scan reads them for the sun's frames (with the
    // frames' tables: renderQueueMemory.js withSunFrameRegions).
    directionalBytes: pools.DirectionalSprite?.ComponentClass ? DirectionalSprite.getBufferSize(n) : 0,
    // DX-ONEPATH decision 1: the region's light table, a light for each the stamp goes through, and the words the scene's
    // direction tables take in its pool (Scene._keyedSunPoolWords: -1 until the atlas is in, the pool then a block of its
    // own in Box2D's memory).
    keyedSunLights: Math.max(0, config.lighting?.maxShadowCastingLights | 0),
    keyedSunPoolWords: scene._keyedSunPoolWords >= 0 ? scene._keyedSunPoolWords | 0 : -1,
    // DX-ONEPATH item 4: the caster ways pre-render's keyed caster scan holds by entity (renderQueueMemory.js
    // withCasterWaysRegion), in a keyed scene whose sun and lamps cast ShadowCaster's rows.
    casterWays: pixiKeyed && pools.ShadowCaster?.ComponentClass && config.lighting?.enabled && config.lighting?.shadows ? n : 0,
    // The LiquidFun rows' render buffer and previous positions.
    liquidFun: lfMax > 0 ? { maxCount: lfMax, renderBytes: liquidFunRenderByteSize(lfMax) } : null,
    // The custom sprite layers' queues and collectors (and the rows Pixi packs each into).
    customLayers: customLayerQueueSpecs().map((c) => ({ ...c, queueBytes: computeRenderQueueBufferSize(c.maxItems) })),
    // Pixi's glow batch's rows, where its keyed pack writes the glow rows (additive glows; DX-ONEPATH step 2, step 3: the
    // glows draw keyed as a follower of the entity batch, in either pack mode, and only so). N-713: a queue row each, not
    // a sprite instance (E-678 had them as many as the entity batch's instances, 16 a character in lpcCrowdScene).
    pixiGlowRows: keyedSpritesEnabled(config)
      && (config.lighting?.lightGlow ?? LIGHTING_DEFAULTS.lightGlow) !== 'sorted'
      ? queueRows : 0,
    adobe: adobeOn || lpcOn ? {
      animBytes: adobeOn ? AdobeAnimComponent.getBufferSize(n) : 0,
      lpcAnimBytes: lpcOn ? LpcAnimComponent.getBufferSize(n) : 0,
      tableBytes: emitAdobeTablesBytes(scene._pieceCharacters),
    } : null,
    // E-678: the entity batch's sprite instances (resolveMaxSpriteInstances: the queue's rows and the piece characters'
    // layers), which its regions are sized by (renderQueueMemory.js pixiExtraSpec); the queue's own regions take its rows.
    instances: maxSprites,
    // E-177: the entity batch's keyed frames' table and updates, for a scene with sprites whose frames go keyed.
    pixiKeyed,
    // E-188: and its decorations, keyed by pool slot past the entities, where the statics texture holds them.
    keyedDecorations,
    // E-194: and its LiquidFun particles, keyed by particle index past the decorations, where the texture holds them.
    keyedLiquidFun,
    // N-719: its opaque pass's frame tables (gpuPackClient.js opaqueTablesFloats of the atlas's textureIds), sized from the
    // texture metadata when the atlas was in before this memory was made (as the emit's texture tables are), else -1 (a
    // block of Box2D's memory of their own once it is: sceneWorkerBootstrap.js placeOpaqueTables); 0 without keyed frames.
    pixiOpaqueTableFloats: pixiKeyed
      ? (scene._emitTextureBytes >= 0 ? opaqueTablesFloats(scene.textureMetadata?.totalFrames | 0) : -1)
      : 0,
  };
}

function initializeLightingAndRenderBuffers(scene) {
  const { buffers, config } = scene;

  const maxLights = config.lighting.maxLights;
  if (config.lighting.enabled) {
    // DX-LIGHTTICK: the lighting's live controls (lightingControl.js), lighting.updateInterval to start with.
    buffers.lightingControl = new SharedArrayBuffer(LightingControl.BYTE_LENGTH);
    LightingControl.bind(buffers.lightingControl);
    LightingControl.updateInterval = lightUpdateIntervalOf(config.lighting.updateInterval);
    // N-508: the day cycle's keys, live there too (Scene.config.lighting.sun.dayCycle, from any thread; the page reads them).
    const dayCycle = config.lighting.sun?.dayCycle;
    LightingControl.dayCycleEnabled = !!dayCycle?.enabled;
    LightingControl.dayDurationMinutes = dayCycle?.dayDurationMinutes > 0 ? dayCycle.dayDurationMinutes : 1440;
  } else {
    LightingControl.unbind();
  }
  // E-595: the renderer's live controls (rendererControl.js), every scene's: renderer.atlasMipmapFilter to start with.
  buffers.rendererControl = new SharedArrayBuffer(RendererControl.BYTE_LENGTH);
  RendererControl.bind(buffers.rendererControl);
  RendererControl.atlasMipmapFilter = config.renderer.atlasMipmapFilter;
  // DX-AUTOQUALITY: the frame's share of the canvas and the quality governor's keys; the renderer writes the level back.
  RendererControl.renderScale = config.renderer.renderScale;
  RendererControl.autoQuality = config.renderer.autoQuality;
  RendererControl.autoQualityMinFps = config.renderer.autoQualityMinFps;
  RendererControl.qualityLevel = 0;
  RendererControl.qualitySteps = 0;

  const maxShadowSprites = config.lighting.maxShadowSprites;
  if (config.lighting.shadows && maxShadowSprites > 0) {
    scene.maxShadowRenderItems = maxShadowSprites + maxLights;
  }

  if (config.lighting.enabled && config.lighting.walls) {
    const maxPolyVerts = config.lighting.maxPolygonVertices || 128;
    scene.maxPolygonVertices = maxPolyVerts;
    // OL-4: the walls' rows the light pass reads (lampWallRow.js), a row a lamp.
    const rowsBytes = wallRowsLayout(maxLights, maxPolyVerts).bytes;
    buffers.wallRowsDataA = new SharedArrayBuffer(rowsBytes);
    buffers.wallRowsDataB = new SharedArrayBuffer(rowsBytes);
  }

  if (config.particle.decals) {
    // DX-GPUDECALS: the tiles live on the GPU (Pixi's decal pages); the CPU holds none. What is shared is the ring
    // of Decal.stamp records every thread writes and the renderer drains.
    const tileSize = config.particle.decalsTileSize;
    const tilesX = Math.ceil(config.worldWidth / tileSize);
    const tilesY = Math.ceil(config.worldHeight / tileSize);
    const totalTiles = tilesX * tilesY;

    buffers.decalStampRing = Decal.createStampRingSab();
    Decal.bindStampRing(buffers.decalStampRing);
    scene.decalsTilesX = tilesX;
    scene.decalsTilesY = tilesY;
    scene.decalsTotalTiles = totalTiles;
  }

  // initializeRenderQueueMemory sized the queues and made the memory before the component buffers.
  const maxVisibleRenderables = scene.maxVisibleRenderables;
  const renderQueueBufferSize = computeRenderQueueBufferSize(maxVisibleRenderables);
  const gpuCaps = scene.gpuQueueCaps;
  const gpuQueueBufferSize = computeGpuQueueBufferSize(gpuCaps);
  const rqm = scene.renderQueueMemory;
  buffers.renderQueueDataA = rqm ? rqm.buffer : new SharedArrayBuffer(renderQueueBufferSize);
  buffers.renderQueueDataB = rqm ? rqm.buffer : new SharedArrayBuffer(renderQueueBufferSize);
  buffers.renderQueueDataAByte = rqm ? rqm.layout.queueAByte : 0;
  buffers.renderQueueDataBByte = rqm ? rqm.layout.queueBByte : 0;
  buffers.renderQueueCameraA = new SharedArrayBuffer(RENDER_QUEUE_CAMERA_BYTES);
  buffers.renderQueueCameraB = new SharedArrayBuffer(RENDER_QUEUE_CAMERA_BYTES);
  // [ready, given back, LW-6: begun] (renderQueueLayout.js RENDER_QUEUE_SYNC_*).
  buffers.renderQueueSync = new SharedArrayBuffer(RENDER_QUEUE_SYNC_BYTES);

  buffers.gpuQueueDataA = rqm ? rqm.buffer : new SharedArrayBuffer(gpuQueueBufferSize);
  buffers.gpuQueueDataB = rqm ? rqm.buffer : new SharedArrayBuffer(gpuQueueBufferSize);
  buffers.gpuQueueDataAByte = rqm ? rqm.layout.gpuAByte : 0;
  buffers.gpuQueueDataBByte = rqm ? rqm.layout.gpuBByte : 0;

  // Physics pose publish (post-step snapshot for visuals): a ring of POSE_SLOTS slots, SoA x, y, rotC, rotS each
  // (src/util/poseSlots.js). Phase 4: regions of Box2D's block when the collect's body variant is there (each with its
  // byte), else buffers.
  const poseN = scene.totalEntityCount;
  const poseBufBytes = poseN * 4 * 4;
  const posePlace = rqm?.layout.collect;
  const poseBytes = posePlace ? posePlace.bodyPoseBytes : null;
  if (poseBytes && poseBytes.length === POSE_SLOTS && poseBytes.every((at) => at >= 0)) {
    buffers.poseData = poseBytes.map(() => rqm.buffer);
    buffers.poseDataByte = poseBytes.slice();
  } else {
    buffers.poseData = [];
    buffers.poseDataByte = [];
    for (let s = 0; s < POSE_SLOTS; s++) {
      buffers.poseData.push(new SharedArrayBuffer(Math.max(poseBufBytes, 12)));
      buffers.poseDataByte.push(0);
    }
  }
  buffers.poseCapacity = poseN;
  // POSE_SYNC's words: the newest frame, the one pre-render took, each slot's E-197 stamp, E-491's body high-water (one
  // past the highest slot that ever held a body, so the slots past it were never published), the renderer's frame.
  buffers.poseSync = new SharedArrayBuffer(POSE_SYNC_BYTES);
  new Int32Array(buffers.poseSync)[0] = 0;
  new Int32Array(buffers.poseSync)[1] = 0;
  scene.poseCapacity = poseN;

  initializeSceneLayers(scene);
  Layer._postToRenderer = (msg) => scene.workers.renderer?.postMessage(msg);

  // Close-out group B: in the render-queue memory with the emit's regions (two queue buffers and the layer's
  // collector each), where the emit kernel writes them; else buffers of their own.
  scene.customLayerRenderQueues = {};
  const placed = new Map((rqm?.layout.emit?.customLayers || []).map((c) => [c.layerId, c]));
  for (const { layerId, maxItems } of customLayerQueueSpecs()) {
    const layer = Layer.getById(layerId);
    const at = placed.get(layerId);
    const layerQueueSize = computeRenderQueueBufferSize(maxItems);
    scene.customLayerRenderQueues[layerId] = {
      dataA: at ? rqm.buffer : new SharedArrayBuffer(layerQueueSize),
      dataAByte: at ? at.queueAByte : 0,
      dataB: at ? rqm.buffer : new SharedArrayBuffer(layerQueueSize),
      dataBByte: at ? at.queueBByte : 0,
      // The layer's collector (y, index, the pose stash, type) in the memory, -1 when pre-render keeps its own.
      collectorByte: at ? at.collectorByte : -1,
      // The rows Pixi packs the layer into, -1 when it keeps its own.
      rowsByte: at ? at.rowsByte : -1,
      // A y-sorted layer's painter state (painterStateLayout) in the memory, null otherwise.
      painter: at ? at.painter : null,
      // DX-ONEPATH step 2: where the layer draws keyed, the keyed table's slot of its first keyless row; -1 otherwise.
      keyBase: at && at.keyBase >= 0 ? at.keyBase : -1,
      maxItems,
      layerId,
      layerName: layer.name,
    };
  }

  // The texture each entity last drew: pre-render writes it, Pixi reads it. In the emit memory it is
  // the kernel's emitLastTexture region (E-112).
  const emitLayout = rqm?.layout.emit;
  buffers.entityTextureData = emitLayout ? rqm.buffer : new SharedArrayBuffer(scene.totalEntityCount * 4);
  buffers.entityTextureByte = emitLayout ? emitLayout.lastTextureByte : 0;
}

function initializeNavigationAndQueryBuffers(scene) {
  const { buffers, config, registeredClasses } = scene;

  if (config.navigation.enabled) {
    const navConfig = config.navigation;
    const gridWidth = Math.ceil(config.worldWidth / navConfig.cellSize);
    const gridHeight = Math.ceil(config.worldHeight / navConfig.cellSize);
    const navBufferSize = NavGrid.calculateSABSize(navConfig, gridWidth, gridHeight);

    // W14: the nav buffer at byte 0 of a WebAssembly.Memory, the flowfield kernel's scratch after it; every
    // worker views the buffer as it views a plain one. The flowfield runs only in navFlowfield.wasm, so the memory
    // is always made (createNavigationMemory throws when it cannot be).
    scene.navigationMemory = createNavigationMemory(navBufferSize, gridWidth * gridHeight);
    buffers.navigationData = scene.navigationMemory.buffer;
    NavGrid.writeHeader(buffers.navigationData, navConfig, gridWidth, gridHeight);

    const walkabilityOffset = 32;
    const walkabilityArray = new Uint8Array(
      buffers.navigationData,
      walkabilityOffset,
      gridWidth * gridHeight
    );
    walkabilityArray.fill(1);

    scene.navigationMetadata = {
      gridWidth,
      gridHeight,
      cellSize: navConfig.cellSize,
      maxFlowfields: navConfig.maxFlowfields,
      maxPaths: navConfig.maxPaths,
      maxPathLength: navConfig.maxPathLength,
    };

    NavGrid.initialize(buffers.navigationData, {
      worldWidth: config.worldWidth,
      worldHeight: config.worldHeight,
    });
  }

  scene.preInitializeEntityTypeArrays();

  Query.buildQueries(registeredClasses);
  Query.definePrecomputedQueries({
    Transform,
    RigidBody,
    Collider,
    SpriteRenderer,
    MeshRenderer,
    AdobeAnimComponent,
    LpcAnimComponent,
    LightEmitter,
    ShadowCaster,
    FlashComponent,
    LightOccluder,
    CameraInOutListener,
    CollisionListener,
    Grab,
  }, scene.constructor.queries || []);

  const querySABs = Query.createSharedBuffers();
  buffers.queryResults = querySABs.queryResultsSAB;
  buffers.queryVersion = querySABs.queryVersionSAB;
}

function initializeCollisionConstraintSunAndTrackingBuffers(scene) {
  const { buffers, config, views, registeredClasses } = scene;
  const totalEntityCount = scene.totalEntityCount;

  const dirtyWordCount = Math.ceil(totalEntityCount / 32);
  buffers.bodyDirtyFlags = new SharedArrayBuffer(totalEntityCount * 4);
  buffers.bodyDirtyWords = new SharedArrayBuffer(dirtyWordCount * 4);
  buffers.bodyGeneration = new SharedArrayBuffer(totalEntityCount * 4);
  buffers.bodyGenEpoch = new SharedArrayBuffer(4);
  // E-127: moved when static scenery spawns, despawns or changes. E-720, E-721: and a count per block of ids, for the
  // spatial workers and pre-render to look there again; pre-render reads each captured logic frame's copy of them.
  buffers.staticSceneryGen = new SharedArrayBuffer(staticSceneryBytes(registeredClasses, totalEntityCount));
  bindStaticSceneryGen(buffers.staticSceneryGen);
  buffers.captureStatics = new SharedArrayBuffer(captureStaticsBytes(staticBlocks().length));
  bindStaticTypes(registeredClasses);
  const bodySync = bindBodySyncBuffers(buffers);
  if (bodySync) {
    bodySync.dirtyFlags.fill(BODY_DIRTY.LIFECYCLE);
    bodySync.dirtyWords.fill(-1);
    const remainder = totalEntityCount & 31;
    if (remainder && dirtyWordCount > 0) {
      bodySync.dirtyWords[dirtyWordCount - 1] = (2 ** remainder - 1) | 0;
    }
  }

  Joint.reset();
  const maxJoints = config.physics.maxJoints || 0;
  if (maxJoints > 0) {
    const jointBufferSize = Joint.getBufferSize(maxJoints, totalEntityCount);
    buffers.jointData = new SharedArrayBuffer(jointBufferSize);
    Joint.initializeArrays(buffers.jointData, maxJoints, totalEntityCount);

    const { freeList, freeListTop } = createUint16FreeListBuffers(
      buffers,
      'jointFreeList',
      'jointFreeListTop',
      maxJoints
    );
    resetFreeList(freeListTop, freeList, maxJoints);

    Joint.initialize(maxJoints);
    Joint.initializeFreeList(buffers.jointFreeList, buffers.jointFreeListTop);
  }

  ColliderFixture.reset();
  const maxFixturePoolSize = config.physics.maxFixturePoolSize || 0;
  if (maxFixturePoolSize > 0) {
    // In the engine block, where the kernels that cast at colliders read them; a buffer of their own in a scene without
    // the collect's blocks there (physics without its worker).
    const at = buffers.componentDataByte.ColliderFixture;
    buffers.colliderFixtureData = at === undefined
      ? new SharedArrayBuffer(ColliderFixture.getBufferSize(maxFixturePoolSize, totalEntityCount))
      : scene.renderQueueMemory.buffer;
    ColliderFixture.initializeArrays(buffers.colliderFixtureData, maxFixturePoolSize, totalEntityCount, at);

    const { freeList, freeListTop } = createUint16FreeListBuffers(
      buffers,
      'colliderFixtureFreeList',
      'colliderFixtureFreeListTop',
      maxFixturePoolSize
    );
    resetFreeList(freeListTop, freeList, maxFixturePoolSize);

    ColliderFixture.initialize(maxFixturePoolSize);
    ColliderFixture.initializeFreeList(
      buffers.colliderFixtureFreeList,
      buffers.colliderFixtureFreeListTop,
    );
  }

  ChainPoints.reset();
  const maxChainPoints = config.physics.maxChainPoints || 0;
  if (maxChainPoints > 0) {
    ChainPoints.lengthUnitsPerMeter = config.physics.lengthUnitsPerMeter || 100;
    const at = buffers.componentDataByte.ChainPoints;
    buffers.chainPointData = at === undefined
      ? new SharedArrayBuffer(ChainPoints.getBufferSize(maxChainPoints, totalEntityCount))
      : scene.renderQueueMemory.buffer;
    ChainPoints.initializeArrays(buffers.chainPointData, maxChainPoints, totalEntityCount, at);
  }

  MeshGeometry.reset();
  const maxMeshVerts = config.renderer?.maxMeshVerts | 0;
  const maxMeshIndices = config.renderer?.maxMeshIndices | 0;
  scene.meshMemory = null;
  if (maxMeshVerts > 0) {
    // E-130: the block's index width follows maxMeshVerts (16-bit up to 65535), as every worker derives it.
    const meshGeomBytes = MeshGeometry.getBufferSize(maxMeshVerts, maxMeshIndices, totalEntityCount);
    // E-76 W11: the block is byte 0 of the mesh memory, which also holds every MESH layer's batches the way Pixi
    // sizes them (meshMemory.js), where the corner kernel rewrites them. No MESH layer: a buffer of its own (nothing
    // rewrites corners).
    const maxFixtures = config.physics?.maxFixturePoolSize | 0;
    scene.meshMemory = createMeshMemory(
      meshGeomBytes,
      totalEntityCount,
      meshLayerIds(Layer._metadata),
      meshLayerCapacities(maxFixtures, totalEntityCount, maxMeshVerts, maxMeshIndices),
    );
    buffers.meshGeomData = scene.meshMemory ? scene.meshMemory.buffer : new SharedArrayBuffer(meshGeomBytes);
    MeshGeometry.initializeArrays(
      buffers.meshGeomData,
      maxMeshVerts,
      maxMeshIndices,
      totalEntityCount,
    );
  }

  const sunConfig = { ...SUN_DEFAULTS, ...config.lighting?.sun };
  if (sunConfig.enabled) {
    buffers.sunData = new SharedArrayBuffer(Sun.BYTE_LENGTH);
    Sun.initializeStaged(buffers.sunData);
    Sun.initFromConfig(sunConfig);
    // N-468: Sun.shadowOpacity weighs the sun against the light pass's ambient.
    Sun._setBaseAmbient(config.lighting?.baseAmbient ?? LIGHTING_DEFAULTS.baseAmbient);
    if (sunConfig.dayCycle?.enabled) {
      Sun.setTimeOfDay(sunConfig.startHour);
    }
    Sun.publish();
  }

  const idBytes = entityIdBytes();
  const IdArray = EntityIdArray();
  const activeEntitiesBufferSize = (1 + totalEntityCount) * idBytes;
  buffers.activeEntitiesData = new SharedArrayBuffer(activeEntitiesBufferSize);
  GameObject.activeEntitiesData = new IdArray(buffers.activeEntitiesData);

  buffers.perTypeActiveLists = {};
  for (const registration of registeredClasses) {
    const typeName = registration.class.name;
    const bufferSize = (1 + registration.count) * idBytes;
    buffers.perTypeActiveLists[typeName] = new SharedArrayBuffer(bufferSize);

    const EntityClass = registration.class;
    EntityClass._activeList = new IdArray(buffers.perTypeActiveLists[typeName]);
    EntityClass._activeList[0] = 0;
  }

  buffers.entityFreeLists = {};
  buffers.entityFreeListTops = {};
  const topBytes = idBytes === 4 ? 16 : 8;
  for (const registration of registeredClasses) {
    const typeName = registration.class.name;
    const poolSize = registration.count;
    if (poolSize === 0) continue;

    // Links are LOCAL slot indices; pops translate to global via startIndex
    const freeListBuffer = new SharedArrayBuffer(poolSize * idBytes);
    const freeListTopBuffer = new SharedArrayBuffer(topBytes);
    buffers.entityFreeLists[typeName] = freeListBuffer;
    buffers.entityFreeListTops[typeName] = freeListTopBuffer;

    const freeList = new IdArray(freeListBuffer);
    const freeListTop = new Int32Array(freeListTopBuffer);

    resetEntity(freeListTop, freeList, poolSize);

    const EntityClass = registration.class;
    EntityClass.freeList = freeList;
    EntityClass.freeListTop = freeListTop;
  }
}

function initializeInputCameraDebugSpatialAndStatsBuffers(scene) {
  const { buffers, views, config } = scene;
  const totalEntityCount = scene.totalEntityCount;

  const inputBufferSize = scene.inputBufferSize * 2 * 4;
  buffers.inputData = new SharedArrayBuffer(inputBufferSize);
  views.input = new Int32Array(buffers.inputData);
  Keyboard.initialize(views.input, scene.keyMap);
  scene.updateKeyboardBuffer();

  buffers.clockData = new SharedArrayBuffer(CLOCK_BYTES);
  views.clock = new Float32Array(buffers.clockData, 0, 1);
  views.clock[0] = 1;
  Time.bind(buffers.clockData);

  buffers.poolExhaustionData = new SharedArrayBuffer(poolExhaustionBytes(scene.registeredClasses.length));
  bindPoolExhaustion(buffers.poolExhaustionData);

  // Entity messages: only when a registered type defines onMessage, or onTweenEnd (a tween's end is a record on them).
  if (scene._needsMessageInboxes) {
    const mb = Messages.createBuffers(
      scene.numberOfLogicWorkers,
      config.logic?.messageInboxNumbers ?? 16384,
      totalEntityCount
    );
    buffers.messageInboxes = mb.inboxes;
    buffers.messageSpawnGen = mb.spawnGen;
    Messages.bind(mb, scene._messageListeners === true);
  } else {
    buffers.messageInboxes = null;
    Messages.unbind();
    // The generations still (2 bytes an entity): they tell every thread a slot taken from its pool whose setup has not
    // run (reserved), and a link to such a parent waits for it (DX-PARENTTREE: two page spawns in one frame).
    const mb = Messages.createBuffers(0, 0, totalEntityCount);
    buffers.messageSpawnGen = mb.spawnGen;
    Messages.bind(mb, false);
  }

  const maxTweens = config.tween?.maxTweens | 0;
  if (maxTweens > 0) {
    buffers.tweenData = new SharedArrayBuffer(tweenBufferBytes(maxTweens, totalEntityCount));
    Tween.bind(buffers.tweenData, maxTweens, totalEntityCount);
  } else {
    buffers.tweenData = null;
    Tween.unbind();
  }

  buffers.cameraData = new SharedArrayBuffer(Camera.FLOAT_COUNT * 4);
  views.camera = new Float32Array(buffers.cameraData);
  views.camera[0] = scene.camera.zoom;
  views.camera[3] = Number.NaN;
  views.camera[4] = Number.NaN;
  views.camera[5] = scene.camera.zoom;

  Camera.initialize(views.camera, config.canvasWidth, config.canvasHeight, cameraHeightScaleY(config));
  if (config.worldWidth && config.worldHeight) {
    Camera._setWorldBounds(config.worldWidth, config.worldHeight);
  }

  buffers.debugData = new SharedArrayBuffer(32);
  scene.debugFlags = new DebugFlags(buffers.debugData);
  scene.debugFlags.setSelectedEntity(-1);

  const maxDebugDrawEntries = config.debug.maxDebugDrawEntries;
  buffers.debugDrawData = new SharedArrayBuffer(DebugDraw.getBufferSize(maxDebugDrawEntries));
  scene.maxDebugDrawEntries = maxDebugDrawEntries;
  DebugDraw.initialize(buffers.debugDrawData, maxDebugDrawEntries);

  const numberOfSpatialWorkers = config.spatial.numberOfSpatialWorkers;
  // +1 preRender; DX-CUSTOMWORKER: the custom worker copies after it (no engine row moves); LW-5: the lighting worker's
  // row last, when the scene has it.
  const customCopies = scene.customWorkerCopies ? scene.customWorkerCopies.length : 0;
  const lightingRows = scene._usesLightingWorker ? 1 : 0;
  const maxWorkers = numberOfSpatialWorkers + 3 + scene.numberOfLogicWorkers + 1 + customCopies + lightingRows;
  const frameRateStrideFloats = 16;
  buffers.frameRateData = new SharedArrayBuffer(maxWorkers * frameRateStrideFloats * 4);
  views.frameRate = new Float32Array(buffers.frameRateData);

  const maxNeighbors = config.spatial.maxNeighbors;
  if ((numberOfSpatialWorkers | 0) > 0) {
    const { cellSize, gridCols, gridRows, totalCells, maxEntitiesPerCell, cellByteSize } = spatialGridSpec(config);
    const publish = scene.spatialPublish;

    // With the publish memory the grid is one of its regions (E-78: the WASM gather reads it).
    buffers.gridBuffer = publish && publish.gridByte ? publish.buffer : new SharedArrayBuffer(totalCells * cellByteSize);
    buffers.cellSleepingBuffer = new SharedArrayBuffer(totalCells);
    buffers.entityPosData = publish
      ? publish.buffer
      : new SharedArrayBuffer(totalEntityCount * 4 * 4);
    // E-586: with two spatial workers or more, which rows each owns (a range each, its edges following the work).
    buffers.spatialOwnership = createSpatialOwnership(gridRows, numberOfSpatialWorkers | 0, config.spatial.rowsPerBlock);

    scene.gridMetadata = {
      cellSize,
      invCellSize: 1 / cellSize,
      gridCols,
      gridRows,
      totalCells,
      maxEntitiesPerCell,
      maxNeighbors,
      rowsPerBlock: config.spatial.rowsPerBlock,
      entityIdBytes: entityIdBytes(),
      neighborByte: publish ? publish.neighborByte : 0,
      posByte: publish ? publish.posByte : 0,
      candByte: publish ? publish.candByte : 0,
      rangeByte: publish ? publish.rangeByte : 0,
      listByte: publish ? publish.listByte : 0,
      listStride: publish ? publish.listStride : 0,
      // E-136: the pose generation the spatial workers share.
      syncByte: publish ? publish.syncByte : 0,
      // The WASM candidate gather's regions (E-78); 0 without the publish memory.
      gridByte: publish ? publish.gridByte : 0,
      markerByte: publish ? publish.markerByte : 0,
      markerStride: publish ? publish.markerStride : 0,
      truncatedByte: publish ? publish.truncatedByte : 0,
      truncatedStride: publish ? publish.truncatedStride : 0,
      rebuildByte: publish ? publish.rebuildByte : 0,
      rebuildStride: publish ? publish.rebuildStride : 0,
      orderByte: publish ? publish.orderByte : 0,
      orderStride: publish ? publish.orderStride : 0,
      patternByte: publish ? publish.patternByte : 0,
      patternBytes: publish ? publish.patternBytes : 0,
      // E-615: the collider scan's slices; 0 with a physics worker, which lists what moved.
      colliderScanByte: publish ? publish.colliderScanByte : 0,
      colliderScanStride: publish ? publish.colliderScanStride : 0,
      // E-199: the neighbour aggregates' spec and regions (null when no type asks for them).
      aggregates: publish ? publish.aggregates : null,
    };

    Grid.initialize(
      {
        gridBuffer: buffers.gridBuffer,
        neighborBuffer: buffers.neighborData,
        cellSleepingBuffer: buffers.cellSleepingBuffer,
      },
      {
        cellSize,
        invCellSize: 1 / cellSize,
        gridWidth: gridCols,
        gridHeight: gridRows,
        totalCells,
        maxEntitiesPerCell,
        maxNeighbors,
        rowsPerBlock: config.spatial.rowsPerBlock,
        entityIdBytes: entityIdBytes(),
        neighborByte: scene.gridMetadata.neighborByte,
        gridByte: scene.gridMetadata.gridByte,
        aggregates: scene.gridMetadata.aggregates,
      }
    );
  } else {
    buffers.gridBuffer = null;
    buffers.cellSleepingBuffer = null;
    buffers.entityPosData = null;
    buffers.spatialOwnership = null;
    scene.gridMetadata = null;
    Grid.reset();
  }

  buffers.rendererStats = new SharedArrayBuffer(RENDERER_STATS.BUFFER_SIZE);
  buffers.miscStats = new SharedArrayBuffer(MISC_STATS.BUFFER_SIZE);
  buffers.physicsStats = new SharedArrayBuffer(PHYSICS_STATS.BUFFER_SIZE);
  buffers.spatialStats = new SharedArrayBuffer(
    SPATIAL_STATS.BUFFER_SIZE_PER_WORKER * numberOfSpatialWorkers
  );
  buffers.logicStats = new SharedArrayBuffer(
    LOGIC_STATS.BUFFER_SIZE_PER_WORKER * scene.numberOfLogicWorkers
  );
  buffers.preRenderStats = new SharedArrayBuffer(PRE_RENDER_STATS.BUFFER_SIZE_PER_WORKER);
  // DX-CUSTOMWORKER: a stats stride per custom worker copy, and an unfinished-message counter per copy (the engine's
  // choice of copy for RoutingWorker.send reads them: customWorkerRoutes.js). None without custom workers.
  buffers.customStats = customCopies > 0 ? new SharedArrayBuffer(CUSTOM_STATS.BUFFER_SIZE_PER_WORKER * customCopies) : null;
  buffers.customWorkerCounters = customCopies > 0 ? new SharedArrayBuffer(4 * customCopies) : null;
  // LW-5: the lighting worker's stats, only in a scene that has it (the performance panel shows its row when they exist).
  buffers.lightingStats = lightingRows > 0 ? new SharedArrayBuffer(LIGHTING_STATS.BUFFER_SIZE) : null;
  // E-24. One absolute clock for every worker's step start/end. Not a stats
  // slot: Float32 cannot hold an epoch millisecond, and the benchmark average
  // would erase the phase the buffer exists to show.
  buffers.frameClock = createFrameClockBuffer();
  // Running totals of every published frame on the frame clock's slots: the bench's exact window.
  buffers.frameTotals = createFrameTotalsBuffer();

  scene.camera.x = config.worldWidth / 2 - config.canvasWidth / 2;
  scene.camera.y = config.worldHeight / 2 - config.canvasHeight / 2;
  views.camera[1] = scene.camera.x;
  views.camera[2] = scene.camera.y;
}

/**
 * The spatial grid's dimensions from the scene config. The publish memory reserves the grid
 * region from these before the grid section below allocates it, so both use this one place.
 */
function spatialGridSpec(config) {
  const cellSize = config.spatial?.cellSize || config.cellSize;
  const gridCols = Math.ceil(config.worldWidth / cellSize);
  const gridRows = Math.ceil(config.worldHeight / cellSize);
  const totalCells = gridCols * gridRows;
  const maxEntitiesPerCell = config.spatial.maxEntitiesPerCell;
  const cellByteSize = 4 + maxEntitiesPerCell * entityIdBytes(); // [count:u8][pad:3][entities×mec]
  return { cellSize, gridCols, gridRows, totalCells, maxEntitiesPerCell, cellByteSize };
}

export function createSceneSharedBuffers(scene) {
  bindEntityIdWidth(resolveEntityIdWidth(scene.config));
  resolveMaxLights(scene);
  validateSceneSharedBufferConfig(scene);
  initializeRenderQueueMemory(scene);
  initializeCoreEntityAndComponentBuffers(scene);
  LiquidFun.unbindSabs();
  initializeLiquidFunRenderBuffer(scene);
  initializeDecorationBuffers(scene);
  initializeBulletBuffers(scene);
  initializeLightingAndRenderBuffers(scene);
  initializeNavigationAndQueryBuffers(scene);
  initializeCollisionConstraintSunAndTrackingBuffers(scene);
  initializeInputCameraDebugSpatialAndStatsBuffers(scene);
  initializeSharedResourceBuffers(scene);
  scene.buffers.spawnCommandRing = createSpawnCommandRingSab(scene.totalEntityCount);
  bindSpawnCommandRing(scene.buffers.spawnCommandRing);
  // E-208: the list update rings of logic workers 1..N (null with one).
  scene.buffers.listUpdateRings = createListUpdateRings(scene.config?.logic?.numberOfLogicWorkers | 0, scene.totalEntityCount);
  // N-138: per render-queue buffer, the poses of the sprites whose entity has a mesh (null when no class has both). A
  // ShadowCaster's volume is its entity's mesh too: a place for each volume the scene keeps room for.
  scene.buffers.meshPoseCapacity = meshPoseCapacity(scene.registeredClasses, SpriteRenderer, MeshRenderer) + volumePoseCapacity(scene);
  scene.buffers.meshPoseLists = createMeshPoseLists(scene.buffers.meshPoseCapacity);
  // N-687: per render-queue buffer, the poses pre-render drew the lights at, where Pixi puts their pools (null without
  // lighting or lights).
  scene.buffers.lightPoseCapacity = scene.config?.lighting?.enabled ? lightEmitterSlots(scene) : 0;
  scene.buffers.lightPoseLists = createMeshPoseLists(scene.buffers.lightPoseCapacity);
  // DX-GPUDECO: per render-queue buffer, the poses pre-render drew the parents of attached decorations at, which Pixi
  // writes into the decorations' copy (null when no entity can hold a decoration).
  const decoration = scene.config.decoration;
  scene.buffers.parentPoseCapacity = parentPoseCapacity(
    (decoration.maxAttachedDecorationsPerEntity | 0) > 0 ? scene.totalEntityCount : 0, decoration.maxDecorations);
  scene.buffers.parentPoseLists = createParentPoseLists(scene.buffers.parentPoseCapacity);
  // E-213: a nav request ring per logic worker, with navigation on.
  scene.buffers.navRequestRings = scene.config?.navigation?.enabled
    ? createNavRequestRings(scene.config?.logic?.numberOfLogicWorkers | 0)
    : null;
}

/**
 * DX-CASTER: the mesh poses a scene's volumes need: lighting.maxVolumes once Scene pooled their column, at most the entities
 * that have a sprite and a ShadowCaster without a MeshRenderer of their own (meshPoseCapacity counts those).
 */
export function volumePoseCapacity(scene) {
  if (!scene.componentPools?.VolumeShadowCaster?.ComponentClass) return 0;
  const max = scene.config?.lighting?.maxVolumes | 0;
  if (!(max > 0)) return 0;
  let casters = 0;
  for (const rec of scene.registeredClasses || []) {
    const components = rec.components;
    if (!(rec.count > 0) || !components) continue;
    if (components.includes(SpriteRenderer) && components.includes(ShadowCaster) && !components.includes(MeshRenderer)) {
      casters += rec.count | 0;
    }
  }
  return casters < max ? casters : max;
}

function initializeSharedResourceBuffers(scene) {
  SharedResource.resetAll();
  const rows = SharedResource.parseRows(scene.constructor.sharedResources);
  scene.sharedResourceRegs = rows;
  scene.buffers.sharedResources = {};
  for (let i = 0; i < rows.length; i++) {
    const rec = rows[i];
    const sab = new SharedArrayBuffer(SharedResource.getBufferSize(rec.schema));
    rec.class.initialize(sab, rec.schema);
    scene.buffers.sharedResources[rec.name] = sab;
  }
  Layer.resolveSharedTextures();
}

export function teardownSceneSharedState(scene) {
  scene._sceneLayersReady = false;
  SoundManager.reset();
  if (scene.loadedAudioNames) scene.loadedAudioNames.length = 0;

  scene.keyboard = {};

  // The scene's shared flags and lists, cleared while the components' views still point at them.
  clearActiveFlags(Transform.active, scene.totalEntityCount);
  clearActiveFlags(RigidBody.active, scene.totalEntityCount);
  clearActiveFlags(Collider.active, scene.totalEntityCount);
  clearActiveFlags(SpriteRenderer.active, scene.totalEntityCount);
  clearActiveFlags(MeshRenderer.active, scene.totalEntityCount);

  if (GameObject.activeEntitiesData) {
    GameObject.activeEntitiesData[0] = 0;
  }

  if (Query.queryResultViews) {
    for (const view of Query.queryResultViews) {
      // Snapshot views are { header, snapshots, ... }; published count lives at header[1].
      Atomics.store(view.header, 1, 0);
      for (const snapshot of view.snapshots) snapshot[0] = 0;
    }
  }

  if (scene.buffers.perTypeActiveLists) {
    // Use the entity id width this scene was bound with. A hardcoded Uint16Array
    // clears only the low half of the count on a 32-bit-id scene.
    const IdArray = EntityIdArray();
    for (const typeName in scene.buffers.perTypeActiveLists) {
      const sab = scene.buffers.perTypeActiveLists[typeName];
      const view = new IdArray(sab);
      view[0] = 0;
    }
  }

  clearActiveFlags(DecorationComponent.active, scene.config.decoration.maxDecorations);
  if (scene.config.bullet?.maxBullets > 0) {
    clearActiveFlags(BulletComponent.active, scene.config.bullet.maxBullets);
  }

  // SST-9: the module state, as a kept worker clears its own (engineModuleReset.js).
  resetEngineModules(
    scene.registeredClasses.map((registration) => registration.class),
    Object.values(scene.componentPools || {}).map((pool) => pool.ComponentClass),
    scene.rng,
  );

  if (scene.sharedResourceRegs) scene.sharedResourceRegs = [];
  scene.registeredClasses = [];
  scene.totalEntityCount = 0;
  scene.audioMetrics = SoundManager.createMetrics();
}
