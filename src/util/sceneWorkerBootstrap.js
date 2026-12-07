import { DirectionalSprite } from '../components/directionalSprite.js';
import { ShadowCaster } from '../components/shadowCaster.js';
import { fetchScriptGraph, getPortTransferables, postWorkerInitMessage } from './utils.js';
import { Messages } from '../core/messages.js';
import { createCustomWorkerPorts, customPortsOf, customWorkerRoutes } from '../core/customWorkerRoutes.js';
import { debugWorkerLog } from './debugLog.js';
import { sceneParams } from '../core/sceneParams.js';
import { SpriteSheetRegistry } from '../core/spriteSheetRegistry.js';
import { AdobeAnimRegistry } from '../core/adobeAnimRegistry.js';
import { Query } from '../core/query.js';
import { Flash } from '../core/flash.js';
import { Layer } from '../core/layer.js';
import { lookPassesOf } from '../render/lookPassConfig.js';
import { shaderFragmentKey } from '../render/rendererBackend.js';
import { TileMap } from '../core/tileMap.js';
import { NavGrid } from '../core/navGrid.js';
import { SoundManager } from '../core/soundManager.js';
import { SharedResource } from '../core/sharedResource.js';
import { bootScriptsToLoad, collectWorkerScriptsToLoad, isInlineScriptUrl } from './sceneScript.js';
import { frameClockSlot } from './frameClock.js';
import { loadMark } from './loadMarks.js';
import { GameObject } from '../core/gameObject.js';
import { box2dMemoryPages } from '../box2d/box2dMemory.js';
import { GpuParticles } from '../core/gpuParticles.js';
import { installDecalMemory } from './decalMemory.js';
import { box2dBlockError, box2dBlockParts, box2dBlockPlan, requestBox2dBlock, standaloneBlock } from './box2dEngineBlock.js';
import { keyedSunPoolWords, keyedSunTableSizes } from '../render/gpuPackClient.js';
import { emitTextureTablesLayout } from './wasmMemoryMap.js';
export { collectSceneWorkerScriptUrls } from './sceneScript.js';

// One cache-bust token per page load: a hard refresh still picks up new worker
// code, but cycling scenes within a session reuses the browser's HTTP and
// compiled-module caches instead of re-fetching + re-compiling every worker.
const WORKER_CACHE_BUST = `?v=${Date.now()}`;

/** SST-2: the page's one compile of engine.wasm (a Promise of the WebAssembly.Module, or of null), for every scene. */
let engineWasmCompile = null;
/** The module once that compile ended (null before, or when it could not be made): what a 'boot' message carries. */
let engineWasmModule = null;

async function inflateDataUrl(href) {
  const binary = atob(href.slice(href.indexOf(',') + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  if (!href.startsWith('data:application/gzip')) return bytes;
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * engine.wasm compiled from its file (source builds; the bundle's file mode, SST-8): streamed when the server says it
 * is wasm. By default the workers' engineWasmUrl (src/wasm/engine.js): source workers are served from /src
 * (createSceneWorkerFactory).
 */
async function compileEngineWasmFile(url = `${window.location.origin}/src/wasm/engine.wasm`) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`engine.wasm: HTTP ${response.status}`);
  const type = response.headers.get('content-type') || '';
  if (typeof WebAssembly.compileStreaming === 'function' && type.startsWith('application/wasm')) {
    return WebAssembly.compileStreaming(response);
  }
  return WebAssembly.compile(await response.arrayBuffer());
}

/**
 * SST-2: compile engine.wasm on the page, once a page (GameEngine.loadScene starts it): source builds and the bundle's
 * file mode stream it from its file (Chrome keeps the compiled code between visits), the single-file bundle inflates
 * the data URL it carries (WEED.EngineWasmUrl). Each worker gets the module with its 'boot' message (wasmKernel.js
 * useEngineWasmModule) instead of compiling its own. Resolves to null where it cannot (no page, an error): the workers
 * then compile their own.
 * @returns {Promise<WebAssembly.Module|null>}
 */
export function compileEngineWasm() {
  if (engineWasmCompile) return engineWasmCompile;
  if (typeof window === 'undefined' || typeof WebAssembly === 'undefined') return Promise.resolve(null);
  loadMark('engine wasm');
  engineWasmCompile = (async () => {
    let module;
    if (window.WEED?.BUNDLE_MODE) {
      if (typeof window.WEED.ensureEmbeddedSources === 'function') await window.WEED.ensureEmbeddedSources();
      // The single-file bundle names it by the gzipped data URL its workers carry, the file mode by its file.
      const href = window.WEED.EngineWasmUrl;
      if (typeof href !== 'string') return null;
      module = href.startsWith('data:')
        ? await WebAssembly.compile(await inflateDataUrl(href))
        : await compileEngineWasmFile(href);
    } else {
      module = await compileEngineWasmFile();
    }
    // A kernel module imports the shared memory and nothing else (wasmKernel.js holds the workers to it).
    for (const imp of WebAssembly.Module.imports(module)) {
      if (imp.module !== 'env' || imp.name !== 'memory') return null;
    }
    return module;
  })().then(
    (module) => {
      engineWasmModule = module;
      loadMark('engine wasm compiled');
      return module;
    },
    (error) => {
      console.warn('WeedJS: engine.wasm could not be compiled on the page; each worker compiles its own.', error);
      return null;
    },
  );
  return engineWasmCompile;
}

function createSceneWorkerFactory(useInlineWorkers, cacheBust) {
  return (workerName) => {
    if (useInlineWorkers) {
      return window.WEED.createWorker(workerName);
    }
    return new Worker(`/src/workers/${workerName}.js${cacheBust}`, { type: 'module' });
  };
}

/**
 * Classic Box2D worker (pthread entry). Bundle blob, or in a source build /src/box2d/box2dWorkerEntry.js (SST-12: it fetches the glue and its scripts at once) — no type:module.
 * The worker's name carries Box2D's memory size ('physics pages=N'): the glue creates the memory
 * while the script is evaluated, before any message can arrive. `pages` overrides the size Phase 4 grows by
 * the engine block; 'mb=M' is physics.wasmMemoryMB as the scene set it, for the out-of-memory message (the
 * block makes N more than M × 16). Exported for tests.
 */
export function createPhysicsWorker(useInlineWorkers, cacheBust, physicsConfig, pages = box2dMemoryPages(physicsConfig)) {
  const options = { name: `physics pages=${pages} mb=${box2dMemoryPages(physicsConfig) / 16}` };
  if (useInlineWorkers) {
    if (typeof window.WEED.getBox2dWorkerUrl !== 'function') {
      throw new Error('BUNDLE_MODE physics requires WEED.getBox2dWorkerUrl()');
    }
    return new Worker(window.WEED.getBox2dWorkerUrl(), options);
  }
  // SST-12: a source build's entry fetches the physics scripts at once (box2dWorkerEntry.js), then runs the glue.
  return new Worker(`/src/box2d/box2dWorkerEntry.js${cacheBust}`, options);
}

/** The engine workers (every one but physics), made at once (SST-1). */
function createSceneWorkerInstances(scene, makeWorker) {
  const numberOfSpatialWorkers = scene.config.spatial.numberOfSpatialWorkers;
  for (let i = 0; i < numberOfSpatialWorkers; i++) {
    const spatialWorker = makeWorker('spatialWorker');
    spatialWorker.name = `spatial${i}`;
    scene.workers.spatialWorkers.push(spatialWorker);
  }

  for (let i = 0; i < scene.numberOfLogicWorkers; i++) {
    const logicWorker = makeWorker('logicWorker');
    logicWorker.name = `logic${i}`;
    scene.workers.logicWorkers.push(logicWorker);
  }

  scene.workers.renderer = makeWorker('pixiWorker');
  scene.workers.particle = makeWorker('particleWorker');
  const preRenderWorker = makeWorker('preRenderWorker');
  preRenderWorker.name = 'preRender';
  scene.workers.preRenderWorkers.push(preRenderWorker);

  scene.workers.renderer.name = 'renderer';
  scene.workers.particle.name = 'particle';

  // DX-CUSTOMWORKER: a worker per copy of each static customWorkers class, every one running the host
  // (workers/customWorkerHost.js), named after its class and copy (WeatherWorker0).
  for (const { workerName } of scene.customWorkerCopies || []) {
    const worker = makeWorker('customWorkerHost');
    worker.name = workerName;
    scene.workers.customWorkers.push(worker);
  }
}

/**
 * The physics worker, when the scene has physics and Phase 4 did not start it (reserveBox2dBlock reserved no block).
 * Boot: no box2dWasm.js when config.physics.enabled === false.
 */
function ensurePhysicsWorker(scene, useInlineWorkers, cacheBust) {
  if (!scene._physicsEnabled) {
    scene.workers.physics = null;
    return;
  }
  if (!scene.workers.physics) {
    scene.workers.physics = createPhysicsWorker(useInlineWorkers, cacheBust, scene.config.physics);
    attachPhysicsErrorHandler(scene);
  }
  // Main-side label for step waiters and logs; the worker's own name is set above.
  scene.workers.physics.name = 'physics';
}

const earlyErrorHandler = (workerName) => (e) => {
  console.error(
    `❌ EARLY ERROR in ${workerName} worker (module load failed):\n`,
    `Message: ${e.message}\n`,
    `File: ${e.filename}:${e.lineno}:${e.colno}`,
    e
  );
};

function attachPhysicsErrorHandler(scene) {
  // The glue's pre-js throws while the script loads when Box2D's memory cannot be made (a size
  // out of range, or more than the browser will reserve). That happens before onmessage is
  // attached, so the error event is the only way it reaches the page: show it.
  const logPhysicsError = earlyErrorHandler('physics');
  scene.workers.physics.onerror = (e) => {
    logPhysicsError(e);
    scene._showFatalErrorMessage('physics', 'Physics worker failed to start', e.message || String(e));
  };
}

function attachEarlyWorkerErrorHandlers(scene) {
  scene.workers.renderer.onerror = earlyErrorHandler('renderer');
  scene.workers.particle.onerror = earlyErrorHandler('particle');
  for (let i = 0; i < scene.workers.preRenderWorkers.length; i++) {
    scene.workers.preRenderWorkers[i].onerror = earlyErrorHandler(scene.workers.preRenderWorkers[i].name);
  }

  for (let i = 0; i < scene.numberOfSpatialWorkers; i++) {
    scene.workers.spatialWorkers[i].onerror = earlyErrorHandler(`spatial${i}`);
  }
  for (let i = 0; i < scene.workers.logicWorkers.length; i++) {
    scene.workers.logicWorkers[i].onerror = earlyErrorHandler(`logic${i}`);
  }
  for (const worker of scene.workers.customWorkers || []) worker.onerror = earlyErrorHandler(worker.name);
}

function injectLoadedShaderSources(scene) {
  if (!scene._loadedShaderSources || !scene.config.layers) return;

  for (const [layerName, layerConfig] of Object.entries(scene.config.layers)) {
    const passes = lookPassesOf(layerConfig.shader);
    if (passes.length === 0) continue;
    const layer = Layer.get(layerName);
    const layerMeta = layer ? Layer._metadata?.layers?.[layer.id] : null;
    if (!layerMeta) continue;

    // DX-LAYERPASSES: the last pass is the layer's look; the passes before it are its earlier list, in order.
    for (let p = 0; p < passes.length; p++) {
      const fragRef = shaderFragmentKey(passes[p].fragment, scene.config.renderer?.backend);
      const source = fragRef ? scene._loadedShaderSources[fragRef] : null;
      if (!source) continue;
      if (p === passes.length - 1) {
        layerMeta.shaderFragment = source;
        layerMeta.shaderName = fragRef;
      } else {
        layerMeta.shaderEarlier[p].fragment = source;
        layerMeta.shaderEarlier[p].name = fragRef;
      }
    }
    // DX-FLOORNORMALS: a shader floor's normals, loaded as its fragment.
    const normalRef = layerConfig.shader?.normalFragment
      ? shaderFragmentKey(layerConfig.shader.normalFragment, scene.config.renderer?.backend)
      : null;
    if (normalRef && scene._loadedShaderSources[normalRef]) layerMeta.shaderNormalFragment = scene._loadedShaderSources[normalRef];
  }

  for (const [layerName, layerConfig] of Object.entries(scene.config.layers)) {
    const compute = layerConfig.shader?.compute;
    if (!compute) continue;
    const layer = Layer.get(layerName);
    const layerMeta = layer ? Layer._metadata?.layers?.[layer.id] : null;
    if (!layerMeta?.compute?.passes) continue;
    const passes = layerMeta.compute.passes;
    for (let i = 0; i < passes.length; i++) {
      const srcName = passes[i].source;
      if (!srcName) continue;
      const code = scene._loadedShaderSources[srcName];
      if (code) passes[i].code = code;
    }
  }
}


function buildSharedResourcesInit(scene) {
  const regs = scene.sharedResourceRegs || [];
  const sabs = scene.buffers.sharedResources || {};
  return regs.map((rec) => ({
    name: rec.name,
    sab: sabs[rec.name],
    schema: SharedResource.serializeSchema(rec.schema),
    scriptUrl: rec.scriptUrl || null,
  }));
}


/** The SharedArrayBuffers every worker's init gets (exported for tests). */
export function buildSceneSharedBuffers(scene) {
  return {
    neighborData: scene.buffers.neighborData,
    activeEntitiesData: scene.buffers.activeEntitiesData,
    visibleLightsData: scene.buffers.visibleLightsData || null,
    // DX-LIGHTTICK: the lighting's live controls (lightingControl.js: lighting.updateInterval).
    lightingControl: scene.buffers.lightingControl || null,
    // E-595: the renderer's live controls (rendererControl.js: renderer.atlasMipmapFilter).
    rendererControl: scene.buffers.rendererControl || null,
    inputData: scene.buffers.inputData,
    // E-197: the input-to-screen latency stamp.
    latencyStamp: scene.buffers.latencyStamp || null,
    // E-198: the frame chain (the logic workers' frames done).
    frameChain: scene.buffers.frameChain || null,
    cameraData: scene.buffers.cameraData,
    clockData: scene.buffers.clockData,
    poolExhaustionData: scene.buffers.poolExhaustionData,
    messageInboxes: scene.buffers.messageInboxes || null,
    messageSpawnGen: scene.buffers.messageSpawnGen || null,
    tweenData: scene.buffers.tweenData,
    debugData: scene.buffers.debugData,
    debugDrawData: scene.buffers.debugDrawData,
    frameRateData: scene.buffers.frameRateData,
    frameClock: scene.buffers.frameClock || null,
    frameTotals: scene.buffers.frameTotals || null,
    componentData: scene.buffers.componentData,
    // Each component's byte offset in its buffer (a region of the render-queue memory, E-112), or none.
    componentDataByte: scene.buffers.componentDataByte || null,
    gridBuffer: scene.buffers.gridBuffer,
    cellSleepingBuffer: scene.buffers.cellSleepingBuffer,
    entityPosData: scene.buffers.entityPosData,
    rendererStats: scene.buffers.rendererStats,
    particleStats: scene.buffers.particleStats,
    physicsStats: scene.buffers.physicsStats,
    spatialStats: scene.buffers.spatialStats,
    logicStats: scene.buffers.logicStats,
    customStats: scene.buffers.customStats || null,
    navigationData: scene.buffers.navigationData || null,
    nextTickData: scene.buffers.nextTickData || null,
    forceProcessOnLogicWorkerData: scene.buffers.forceProcessOnLogicWorkerData || null,
    entityTypeHasForcedLogicWorker: scene.buffers.entityTypeHasForcedLogicWorker || null,
    entityTypeForcedLogicWorkerCount: scene.buffers.entityTypeForcedLogicWorkerCount || null,
    typeListVersions: scene.buffers.typeListVersions || null,
    mouseData: scene.buffers.mouseData,
    gamepadData: scene.buffers.gamepadData,
    queryResults: scene.buffers.queryResults,
    queryVersion: scene.buffers.queryVersion,
    bodyDirtyFlags: scene.buffers.bodyDirtyFlags,
    bodyDirtyWords: scene.buffers.bodyDirtyWords,
    bodyGeneration: scene.buffers.bodyGeneration,
    // A spawn bumps it with the generation; physics' pose publish skips the per-body check while it holds.
    bodyGenEpoch: scene.buffers.bodyGenEpoch || null,
    staticSceneryGen: scene.buffers.staticSceneryGen || null,
    liquidFunRender: scene.buffers.liquidFunRender || null,
    liquidFunRenderByte: scene.buffers.liquidFunRenderByte | 0,
    liquidFunGroups: scene.buffers.liquidFunGroups || null,
    decalStampRing: scene.buffers.decalStampRing || null,
    spawnCommandRing: scene.buffers.spawnCommandRing || null,
    listUpdateRings: scene.buffers.listUpdateRings || null,
    meshPoseLists: scene.buffers.meshPoseLists || null,
    navRequestRings: scene.buffers.navRequestRings || null,
    meshPoseCapacity: scene.buffers.meshPoseCapacity | 0,
    decalsTilesRGBA: scene.buffers.decalsTilesRGBA || null,
    perTypeActiveLists: scene.buffers.perTypeActiveLists,
    entityFreeLists: scene.buffers.entityFreeLists,
    entityFreeListTops: scene.buffers.entityFreeListTops,
    sharedResources: scene.buffers.sharedResources || null,
  };
}

function buildRegisteredClassesInfo(scene) {
  return scene.registeredClasses.map((r) => ({
    name: r.class.name,
    poolSize: r.count,
    startIndex: r.startIndex,
    endIndex: r.startIndex + r.count,
    entityType: r.entityType,
    isStatic: r.class.isStatic === true,
    // E-200: the spatial worker gives a class that ticks every few frames its lists before its ticks.
    tickInterval: r.class.tickInterval == null ? 1 : r.class.tickInterval | 0,
    ticks: GameObject.typeNeedsLogicTick(r.class),
    engineProvided: r.class.scriptUrl === null,
    components: r.components.map((c) => c.name),
  }));
}

function buildComponentPoolsInfo(scene) {
  return Object.fromEntries(
    Object.entries(scene.componentPools).map(([name, pool]) => [
      name,
      {
        count: scene.totalEntityCount,
        componentId: pool.ComponentClass.componentId,
      },
    ])
  );
}

/** Bundles embed the engine shaders; source builds let the renderer fetch /src/shaders. */
/** DX-DIRSPRITE: each proxy sheet's direction table (Scene._installBigAtlas built them), by its sheet id; null when none. */
function directionTablesById(proxySheets) {
  let out = null;
  for (const [name, proxy] of Object.entries(proxySheets || {})) {
    if (!proxy?.directions) continue;
    const id = SpriteSheetRegistry.getSpritesheetId(name);
    if (!(id > 0)) continue;
    (out ||= {})[id] = proxy.directions;
  }
  return out;
}

function bundleEngineShaders() {
  if (typeof window === 'undefined' || !window.WEED?.BUNDLE_MODE) return null;
  return window.WEED.EngineShaders || null;
}

/** The engine workers a 'boot' message goes to (all but physics, a classic script with a path of its own). */
function bootedWorkers(scene) {
  const w = scene.workers;
  return [...w.spatialWorkers, ...w.logicWorkers, w.renderer, w.particle, ...w.preRenderWorkers, ...(w.customWorkers || [])].filter(Boolean);
}

/**
 * SST-1: each engine worker's 'boot', posted as soon as it is made: what depends on neither the assets nor the shared
 * buffers. The config, the worker's name, engine.wasm compiled (SST-2; null until the page's compile ends, and then an
 * 'engineWasm' message follows), the game scripts to start on (the page's params, which a scene module may read at
 * its top level; in the bundle their texts, SST-3), and to the renderer the canvas (transferred: an OffscreenCanvas
 * moves once), its size and the engine shaders a bundle carries. 'init' (createSceneWorkers) then carries what depends
 * on the assets and the buffers.
 */
function postBootMessages(scene, workers, pageOrigin, scriptsToLoad, scriptTexts) {
  const engineWasm = engineWasmModule;
  const boot = {
    msg: 'boot',
    pageOrigin,
    config: scene.config,
    sceneParams: sceneParams().toString(),
    scriptsToLoad,
    scriptTexts,
    engineWasm,
  };
  const renderer = scene.workers.renderer;
  for (const worker of workers) {
    if (worker !== renderer) worker.postMessage({ ...boot, workerName: worker.name });
  }
  const canvas = scene.canvas.transferControlToOffscreen();
  renderer.postMessage(
    {
      ...boot,
      workerName: renderer.name,
      canvas,
      canvasWidth: scene.config.canvasWidth,
      canvasHeight: scene.config.canvasHeight,
      engineShaders: bundleEngineShaders(),
    },
    [canvas],
  );
  if (engineWasm === null) {
    // Still compiling (or no page): the module follows, long before any 'init' needs it.
    compileEngineWasm().then((module) => {
      if (module === null) return;
      for (const worker of workers) worker.postMessage({ msg: 'engineWasm', engineWasm: module });
      loadMark('wasm module posted');
    });
  }
}

function buildSceneWorkerInitData(scene, sharedBuffers, scriptsToLoad, scriptTexts = null) {
  if (scene.config.physics) {
    scene.config.physics.publishContactRing = scene._anyCollisionListener === true;
    // E-353: Box2D writes RigidBody.speed with the velocities when a registered type sets deriveSpeed.
    scene.config.physics.deriveSpeed = scene._anyDeriveSpeed === true;
  }
  // DX-SHADOW3D: a class with a DirectionalSprite and a ShadowCaster casts the frame the sun sees, which pre-render writes
  // into its caster rows (full or keyed, plan §17.2): the entity batch's own instances (E-191) have no room for it.
  if (scene.config.lighting) {
    scene.config.lighting.directionalCasters = scene.registeredClasses.some((r) => {
      const c = GameObject._collectComponents(r.class);
      return c.includes(DirectionalSprite) && c.includes(ShadowCaster);
    });
  }
  return {
    msg: 'init',
    pageOrigin: typeof window !== 'undefined' ? window.location.origin : '',
    buffers: sharedBuffers,
    frameRateStride: 16,
    globalEntityCount: scene.totalEntityCount,
    config: scene.config,
    sceneParams: sceneParams().toString(),
    gridMetadata: scene.gridMetadata,
    maxDebugDrawEntries: scene.maxDebugDrawEntries,
    scriptsToLoad,
    scriptTexts,
    sceneScriptUrl: scene.sceneScriptUrl || null,
    sceneClassName: scene.constructor.name,
    messageListeners: scene._messageListeners === true,
    // DX-CUSTOMWORKER: the custom worker classes, their copies and the unfinished-message counters (every thread's
    // routes for RoutingWorker.send), or null; and their thread count, which Box2D's pool counts (E-298).
    customWorkers: customWorkerTable(scene),
    customWorkerThreads: scene.customWorkerCopies ? scene.customWorkerCopies.length : 0,
    registeredClasses: buildRegisteredClassesInfo(scene),
    componentPools: buildComponentPoolsInfo(scene),
    sharedResources: buildSharedResourcesInit(scene),
    keyIndexMap: scene.createKeyIndexMap(),
    spritesheetMetadata: SpriteSheetRegistry.serialize(),
    adobeAnimateMetadata: AdobeAnimRegistry.serialize(),
    maxParticles: scene.config.particle.maxParticles,
    liquidFunMaxCount: scene.liquidFunMaxCount || 0,
    particleFreeList: scene.buffers.particleFreeList || null,
    particleFreeListTop: scene.buffers.particleFreeListTop || null,
    activeParticlesData: scene.buffers.activeParticlesData || null,
    visibleParticlesData: scene.buffers.visibleParticlesData || null,
    activeParticlesByte: scene.buffers.activeParticlesByte | 0,
    visibleParticlesByte: scene.buffers.visibleParticlesByte | 0,
    maxDecorations: scene.config.decoration.maxDecorations,
    maxAttachedDecorationsPerEntity: scene.config.decoration.maxAttachedDecorationsPerEntity,
    decorationFreeList: scene.buffers.decorationFreeList || null,
    decorationFreeListTop: scene.buffers.decorationFreeListTop || null,
    activeDecorationsData: scene.buffers.activeDecorationsData || null,
    activeDecorationsLock: scene.buffers.activeDecorationsLock || null,
    visibleDecorationsData: scene.buffers.visibleDecorationsData || null,
    attachedDecorationCount: scene.buffers.attachedDecorationCount || null,
    attachedDecorationIndices: scene.buffers.attachedDecorationIndices || null,
    decorationSpatialHead: scene.buffers.decorationSpatialHead || null,
    decorationSpatialNext: scene.buffers.decorationSpatialNext || null,
    decorationSpatialPrev: scene.buffers.decorationSpatialPrev || null,
    decorationSpatialCellOf: scene.buffers.decorationSpatialCellOf || null,
    decorationSpatialLock: scene.buffers.decorationSpatialLock || null,
    decorationSpatialMeta: scene.buffers.decorationSpatialHead
      ? {
          cellSize: scene.config.spatial?.cellSize || scene.config.cellSize,
          gridWidth: Math.ceil(
            scene.config.worldWidth / (scene.config.spatial?.cellSize || scene.config.cellSize)
          ),
          gridHeight: Math.ceil(
            scene.config.worldHeight / (scene.config.spatial?.cellSize || scene.config.cellSize)
          ),
          maxDecorations: scene.config.decoration.maxDecorations,
        }
      : null,
    maxBullets: scene.config.bullet.maxBullets,
    bulletFreeList: scene.buffers.bulletFreeList || null,
    bulletFreeListTop: scene.buffers.bulletFreeListTop || null,
    activeBulletsData: scene.buffers.activeBulletsData || null,
    visibleBulletsData: scene.buffers.visibleBulletsData || null,
    impactBuffer: scene.buffers.impactBuffer || null,
    totalLogicWorkers: scene.numberOfLogicWorkers,
    renderQueue: {
      dataA: scene.buffers.renderQueueDataA,
      dataB: scene.buffers.renderQueueDataB,
      // Byte offsets of the two buffers in their SharedArrayBuffers (the render-queue memory's
      // regions, or 0).
      dataAByte: scene.buffers.renderQueueDataAByte | 0,
      dataBByte: scene.buffers.renderQueueDataBByte | 0,
      cameraA: scene.buffers.renderQueueCameraA,
      cameraB: scene.buffers.renderQueueCameraB,
      sync: scene.buffers.renderQueueSync,
      entityTextureData: scene.buffers.entityTextureData,
      // Its byte offset there: the emit memory's emitLastTexture region (E-112), or 0.
      entityTextureByte: scene.buffers.entityTextureByte | 0,
      maxItems: scene.maxVisibleRenderables,
      itemSize: 48,
    },
    gpuQueue: scene.buffers.gpuQueueDataA && scene.buffers.gpuQueueDataB
      ? {
          dataA: scene.buffers.gpuQueueDataA,
          dataB: scene.buffers.gpuQueueDataB,
          dataAByte: scene.buffers.gpuQueueDataAByte | 0,
          dataBByte: scene.buffers.gpuQueueDataBByte | 0,
          caps: scene.gpuQueueCaps,
        }
      : null,
    posePublish: {
      dataA: scene.buffers.poseDataA,
      dataB: scene.buffers.poseDataB,
      // Each buffer's byte: a region of Box2D's block (Phase 4), else 0.
      dataAByte: scene.buffers.poseDataAByte | 0,
      dataBByte: scene.buffers.poseDataBByte | 0,
      sync: scene.buffers.poseSync,
      // E-197: logic's stamp, carried into the pose slot physics writes.
      latency: scene.buffers.latencyStamp || null,
      // E-198: physics waits for the logic workers' frame (physics.waitForLogic) through the frame chain.
      chain: scene.config.physics?.waitForLogic === false ? null : scene.buffers.frameChain || null,
      logicWorkers: scene.numberOfLogicWorkers | 0,
      capacity: scene.poseCapacity || scene.totalEntityCount,
    },
    textureMetadata: scene.textureMetadata,
    decals: scene.config.particle.decals
      ? {
          enabled: true,
          tileSize: scene.config.particle.decalsTileSize,
          tilePixelSize: scene.config.particle.decalsTilePixelSize,
          resolution: scene.config.particle.decalsResolution,
          tilesX: scene.decalsTilesX,
          tilesY: scene.decalsTilesY,
          totalTiles: scene.decalsTotalTiles,
          tilesRGBA: scene.buffers.decalsTilesRGBA,
          tilesDirty: scene.buffers.decalsTilesDirty,
          stampRing: scene.buffers.decalStampRing,
          // SST-10: each decal texture's size only: its pixels are in the decal memory (W26), and a copy of every
          // frame's RGBA was structured-cloned into every worker's init.
          textures: decalTextureSizes(scene.decalTextureData),
          // W26: the decal memory (the tiles are its buffer) and its regions, or none.
          memory: scene.decalMemory ? scene.decalMemory.memory : null,
          memoryLayout: scene.decalMemory ? scene.decalMemory.layout : null,
        }
      : null,
    shadows: scene.config.lighting.shadows
      ? {
          enabled: true,
          maxShadowCastingLights: scene.config.lighting.maxShadowCastingLights,
          maxShadowsPerLight: scene.config.lighting.maxShadowsPerLight,
          maxShadowsPerEntity: scene.config.lighting.maxShadowsPerEntity,
          maxShadowSprites: scene.config.lighting.maxShadowSprites,
          maxLights: scene.config.lighting.maxLights,
          maxRenderItems: scene.maxShadowRenderItems,
        }
      : null,
    // OL-4: the walls' sweep (lighting.walls): pre-render publishes a row a lamp (rowsA / rowsB), the light pass reads it.
    visibilityPolygons: scene.config.lighting.walls
      ? {
          enabled: true,
          rowsA: scene.buffers.wallRowsDataA || null,
          rowsB: scene.buffers.wallRowsDataB || null,
          maxPolygonVertices: scene.config.lighting.maxPolygonVertices || 128,
          maxLights: scene.config.lighting.maxLights,
        }
      : null,
    sunData: scene.buffers.sunData || null,
    flashes:
      scene.config.lighting.maxFlashes > 0
        ? {
            enabled: true,
            maxFlashes: scene.config.lighting.maxFlashes,
            startIndex: Flash.startIndex,
          }
        : null,
    queries: Query.serialize(),
    staticFlowfields: NavGrid.serializeStaticFlowfields(),
    joints: scene.config.physics.maxJoints > 0
      ? {
          enabled: true,
          maxJoints: scene.config.physics.maxJoints,
          entityIdWidth: scene.config.entityIdWidth === 32 ? 32 : 16,
          entityCount: scene.totalEntityCount,
          data: scene.buffers.jointData,
          freeList: scene.buffers.jointFreeList,
          freeListTop: scene.buffers.jointFreeListTop,
        }
      : null,
    fixtures: scene.config.physics.maxFixturePoolSize > 0
      ? {
          enabled: true,
          maxFixturePoolSize: scene.config.physics.maxFixturePoolSize,
          entityIdWidth: scene.config.entityIdWidth === 32 ? 32 : 16,
          entityCount: scene.totalEntityCount,
          data: scene.buffers.colliderFixtureData,
          freeList: scene.buffers.colliderFixtureFreeList,
          freeListTop: scene.buffers.colliderFixtureFreeListTop,
        }
      : null,
    chains: scene.config.physics.maxChainPoints > 0
      ? {
          enabled: true,
          maxChainPoints: scene.config.physics.maxChainPoints,
          entityCount: scene.totalEntityCount,
          lengthUnitsPerMeter: scene.config.physics.lengthUnitsPerMeter || 100,
          data: scene.buffers.chainPointData,
        }
      : null,
    meshGeom: (scene.config.renderer?.maxMeshVerts | 0) > 0
      ? {
          enabled: true,
          maxMeshVerts: scene.config.renderer.maxMeshVerts | 0,
          maxMeshIndices: scene.config.renderer.maxMeshIndices | 0,
          entityCount: scene.totalEntityCount,
          data: scene.buffers.meshGeomData,
          // E-76 W11: the mesh memory that data is the buffer of, and its layout (Pixi's corner kernel).
          memory: scene.meshMemory?.memory || null,
          layout: scene.meshMemory?.layout || null,
        }
      : null,
    audio: {
      soundIdMap: SoundManager.exportSoundIdMap(),
      slotSAB: SoundManager.getSlotSABConfig(),
      channelMap: SoundManager.exportChannelMap(),
      channelSAB: SoundManager.getChannelSAB(),
    },
    layerData: Layer.getSerializableData(),
    gpuParticles: GpuParticles.getSerializableData(),
    tilemapData: TileMap.getSerializableData(),
    customLayerRenderQueues: scene.customLayerRenderQueues,
    // Boot payload: pose SAB when physics is off. Workers bind once; ticks do not re-read this.
    weedPose: scene.weedPose || null,
    spatialPublishMemory: scene.spatialPublish?.memory || null,
    particleMemory: scene.particleMemory?.memory || null,
    particleLayout: scene.particleMemory?.layout || null,
    // E-76 W9: the render-queue memory, for pre-render's pack kernel.
    renderQueueMemory: scene.renderQueueMemory?.memory || null,
    renderQueueLayout: scene.renderQueueMemory?.layout || null,
    // W14: the navigation memory (the nav buffer and the flowfield's scratch), for the particle worker.
    navigationMemory: scene.navigationMemory?.memory || null,
    navigationLayout: scene.navigationMemory?.layout || null,
  };
}

/**
 * DX-CUSTOMWORKER: what every thread binds its routes to the custom workers from (customWorkerRoutes.js): the counters'
 * buffer, the scene's name, each class's copies and its first counter. Null without custom workers.
 */
function customWorkerTable(scene) {
  const counters = scene.buffers.customWorkerCounters;
  if (!counters || !scene.customWorkerRows || scene.customWorkerRows.length === 0) return null;
  return {
    counters,
    scene: scene.constructor.name,
    rows: scene.customWorkerRows.map((row) => ({
      name: row.name,
      count: row.count,
      base: row.base,
      fixedFps: row.fixedFps,
      noLimitFPS: row.noLimitFPS,
    })),
  };
}

function initializeSceneWorkers(scene, initData, sharedBuffers, workerPorts, messagePorts, customPorts = null) {
  const numberOfSpatialWorkers = scene.config.spatial.numberOfSpatialWorkers;
  const physicsIndex = numberOfSpatialWorkers;
  const rendererIndex = numberOfSpatialWorkers + 1;
  const particleIndex = numberOfSpatialWorkers + 2;
  const logicStartIndex = numberOfSpatialWorkers + 3;
  const spatialStartIndex = 0;

  debugWorkerLog('[Scene] 📤 Sending init messages to workers...');

  for (let i = 0; i < numberOfSpatialWorkers; i++) {
    debugWorkerLog(`[Scene]   → Initializing spatial worker ${i}...`);
    postWorkerInitMessage(scene.workers.spatialWorkers[i], initData, {
      frameRateIndex: spatialStartIndex + i,
      // E-200: where logic 0 publishes its frame number (its frameRateData row).
      logicFrameRateIndex: logicStartIndex,
      workerIndex: i,
      totalSpatialWorkers: numberOfSpatialWorkers,
      frameClockSlot: frameClockSlot('spatial', i),
    });
  }

  for (let i = 0; i < scene.numberOfLogicWorkers; i++) {
    debugWorkerLog(`[Scene]   → Initializing logic worker ${i}...`);
    const logicPorts = workerPorts[`logic${i}`];
    // DX-MESSAGES: send()'s ports, its own (Messages.bindPorts reads them; AbstractWorker's workerPorts do not).
    const sendPorts = messagePorts ? messagePorts.logic[i] : null;
    // DX-CUSTOMWORKER: its port to each custom worker copy, by class name.
    const toCustom = customPorts ? customPorts.logic[i] : null;
    postWorkerInitMessage(
      scene.workers.logicWorkers[i],
      initData,
      {
        workerPorts: logicPorts,
        messagePorts: sendPorts,
        customWorkerPorts: toCustom,
        workerIndex: i,
        frameRateIndex: logicStartIndex + i,
        frameClockSlot: frameClockSlot('logic', i),
        bigAtlasProxySheets: scene.bigAtlasProxySheets || {},
      },
      [
        ...getPortTransferables(logicPorts),
        ...(sendPorts ? [sendPorts.page, ...sendPorts.peers.filter((port) => port !== null), ...sendPorts.customs] : []),
        ...customPortsOf(toCustom),
      ]
    );
  }

  if (scene.workers.physics) {
    debugWorkerLog('[Scene]   → Initializing physics worker...');
    const physicsExtra = {
      workerPorts: workerPorts.physics,
      frameRateIndex: physicsIndex,
      frameClockSlot: frameClockSlot('physics'),
    };
    postWorkerInitMessage(
      scene.workers.physics,
      initData,
      physicsExtra,
      getPortTransferables(workerPorts.physics)
    );
  }

  debugWorkerLog('[Scene]   → Initializing particle worker...');
  const mainToParticleChannel = new MessageChannel();
  const mainThreadNavPort = mainToParticleChannel.port1;
  const particleWorkerNavPort = mainToParticleChannel.port2;
  const particlePorts = workerPorts.particle || {};
  particlePorts.mainThread = particleWorkerNavPort;

  postWorkerInitMessage(
    scene.workers.particle,
    initData,
    {
      workerPorts: particlePorts,
      frameRateIndex: particleIndex,
      frameClockSlot: frameClockSlot('particle'),
    },
    getPortTransferables(particlePorts)
  );

  if (scene.config.navigation.enabled) {
    NavGrid.setNavWorkerPort(mainThreadNavPort);
    mainThreadNavPort.start();
  }

  debugWorkerLog('[Scene]   → Initializing pre-render worker...');
  const preRenderStart = logicStartIndex + scene.numberOfLogicWorkers;
  postWorkerInitMessage(scene.workers.preRenderWorkers[0], initData, {
    buffers: {
      ...sharedBuffers,
      preRenderStats: scene.buffers.preRenderStats,
    },
    frameRateIndex: preRenderStart,
    frameClockSlot: frameClockSlot('preRender'),
    // DX-SHADOW3D: the sheets' direction tables by sheet id, for the frame the sun sees (DirectionalSprite).
    directionTables: directionTablesById(scene.bigAtlasProxySheets),
  });

  // DX-CUSTOMWORKER: each custom worker copy, its frame-rate row after pre-render's and its clock slot after the
  // spatial ones. Its ports: to each logic worker (spawns, despawns), to the logic workers' inboxes (an entity's send),
  // to every copy (null for itself: the host makes its own loopback) and the ones it hears.
  const customWorkers = scene.workers.customWorkers || [];
  for (let g = 0; g < customWorkers.length; g++) {
    const { row, copy, workerName } = scene.customWorkerCopies[g];
    const ownPorts = workerPorts[workerName] || null;
    const sendPorts = messagePorts ? messagePorts.custom[g] : null;
    const copyPorts = customPorts ? customPorts.copies[g] : null;
    debugWorkerLog(`[Scene]   → Initializing custom worker ${workerName}...`);
    postWorkerInitMessage(
      customWorkers[g],
      initData,
      {
        workerPorts: ownPorts,
        messagePorts: sendPorts,
        customWorkerPorts: copyPorts ? copyPorts.to : null,
        customWorkerHeard: copyPorts ? copyPorts.heard : [],
        customWorker: { name: row.name, copy, count: row.count, statsIndex: g },
        workerIndex: copy,
        frameRateIndex: preRenderStart + 1 + g,
        frameClockSlot: frameClockSlot('custom', g),
        bigAtlasProxySheets: scene.bigAtlasProxySheets || {},
      },
      [
        ...getPortTransferables(ownPorts),
        ...(sendPorts || []),
        ...(copyPorts ? [...customPortsOf(copyPorts.to), ...copyPorts.heard] : []),
      ],
    );
  }

  debugWorkerLog('[Scene]   → Initializing renderer worker...');
  // SST-1: the canvas went with the renderer's boot.
  const tilesetBitmaps = {};
  // DX-FLOORNORMALS: each tileset's normal page, where its tilemap brings maps (tileMapLoad.js).
  const tilesetNormalPages = {};
  for (const [id, loaded] of Object.entries(scene.loadedTilemaps || {})) {
    tilesetBitmaps[id] = loaded.tilesetBitmap;
    if (loaded.normalPage) tilesetNormalPages[id] = loaded.normalPage;
  }
  // DX-FLOORNORMALS: the tiling and static layers' floor pictures, by layer name (floorPictureLoad.js).
  const floorPictures = scene.loadedFloorPictures || {};

  const transferables = [
    ...Object.values(scene.loadedTextures),
    // SST-19: the atlas's pictures went to the renderer before (null here).
    ...Object.values(scene.loadedSpritesheets).flatMap((sheet) => sheet.imageBitmaps || []).filter(Boolean),
    ...Object.values(scene.loadedSpritesheets).map((sheet) => sheet.mapsBitmap).filter(Boolean),
    ...Object.values(tilesetBitmaps),
    ...Object.values(tilesetNormalPages).map((page) => page.data.buffer),
    ...Object.values(floorPictures).filter((p) => p.page).map((p) => p.page.data.buffer),
    ...(workerPorts.renderer ? Object.values(workerPorts.renderer) : []),
  ];

  postWorkerInitMessage(
    scene.workers.renderer,
    initData,
    {
      textures: scene.loadedTextures,
      spritesheets: scene.loadedSpritesheets,
      tilesetBitmaps,
      tilesetNormalPages,
      floorPictures,
      bigAtlasProxySheets: scene.bigAtlasProxySheets || {},
      frameRateIndex: rendererIndex,
      frameClockSlot: frameClockSlot('renderer'),
      workerPorts: workerPorts.renderer,
      presentingFlag: scene.game?._presentingFlag || null,
    },
    transferables
  );

  debugWorkerLog('[Scene] ✅ All init messages sent to workers');
}

/** SST-10: { id: { width, height } } of the decal textures (their pixels stay on the page and in the decal memory). */
function decalTextureSizes(textures) {
  if (!textures) return null;
  const out = {};
  for (const id in textures) out[id] = { width: textures[id].width, height: textures[id].height };
  return out;
}

function attachSceneWorkerRuntimeHandlers(scene) {
  const allWorkers = scene.getAllWorkers();

  debugWorkerLog(`[Scene] 📨 Setting up message handlers for ${allWorkers.length} workers...`);
  for (const worker of allWorkers) {
    debugWorkerLog(`[Scene]   → Setting up handlers for ${worker.name}`);
    worker.onmessage = (e) => {
      scene.handleMessageFromWorker(e);
    };

    worker.onerror = (e) => {
      console.error(
        `❌ ERROR in ${worker.name} worker:\n`,
        `Message: ${e.message}\n`,
        `File: ${e.filename}:${e.lineno}:${e.colno}`,
        e
      );
    };
  }
  debugWorkerLog('[Scene] ✅ Message handlers set up');
}

/** Bundle (inline worker sources, made ready here) or /src workers, and the cache-bust token. */
async function workerMode() {
  const useInlineWorkers =
    typeof window !== 'undefined' && window.WEED?.BUNDLE_MODE && window.WEED?.WorkerSources;
  if (useInlineWorkers && typeof window.WEED.ensureEmbeddedSources === 'function') {
    await window.WEED.ensureEmbeddedSources();
  }
  return { useInlineWorkers, cacheBust: WORKER_CACHE_BUST };
}

/**
 * Phase 4: start the physics worker before the shared buffers exist, with Box2D's memory grown by the
 * render-queue regions' block, and reserve that block (box2dEngineBlock.js). Sets scene.box2dBlock to
 * { memory, byte, bytes } or null; createSceneWorkers then reuses the worker. Without physics the block is a memory of
 * its own, laid out the same way (standaloneBlock), and no worker starts early.
 */
export async function reserveBox2dBlock(scene) {
  scene.box2dBlock = null;
  if (!scene._physicsEnabled) {
    scene.box2dBlock = standaloneBlock(scene);
    return scene.box2dBlock;
  }
  const plan = box2dBlockPlan(scene);
  if (!plan) {
    const why = box2dBlockError(scene);
    if (why) throw new Error(why);
    return null;
  }
  const { useInlineWorkers, cacheBust } = await workerMode();
  const worker = createPhysicsWorker(useInlineWorkers, cacheBust, scene.config.physics, plan.pages);
  worker.name = 'physics';
  // The glue's pre-js throws while the script loads when the memory cannot be made; nothing else listens yet.
  worker.onerror = (e) => {
    console.error('❌ EARLY ERROR in physics worker (module load failed):', e.message, e);
    scene._showFatalErrorMessage('physics', 'Physics worker failed to start', e.message || String(e));
  };
  scene.workers.physics = worker;
  loadMark('physics made');
  scene.box2dBlock = box2dBlockParts(await requestBox2dBlock(worker, plan.bytes), plan);
  if (worker.__weedLoadMarks) {
    scene._takeWorkerLoadMarks?.('physics', worker.__weedLoadMarks);
    worker.__weedLoadMarks = null;
  }
  return scene.box2dBlock;
}

/**
 * The assets loaded and installed (Scene.preloadAssets: the atlas into the sprite registries, the sounds' names) and the
 * texture metadata built, once: createSceneWorkers does it, or before the shared buffers keyedSunPoolBeforeMemory.
 */
export async function installSceneAssets(scene) {
  if (scene._assetsInstalled) return;
  scene._assetsInstalled = true;
  // preloadAssets overlaps atlas ∥ audio ∥ tilemaps ∥ flowfields ∥ shaders (SST-4: started at the top of Scene.init,
  // awaited and installed here)
  await scene.preloadAssets(scene.imageUrls, scene.imageUrls.spritesheets || {}, scene.audioUrls);
  loadMark('assets');
  scene.textureMetadata = scene.buildTextureMetadata();
}

/**
 * DX-ONEPATH decision 1: whether pre-render builds the scene's direction tables for the shadows (shadows on and
 * ShadowCaster in the scene, as its init asks); without them the sun frames' pool holds nothing.
 */
function keyedSunTablesBuilt(scene) {
  return Boolean(scene.config.lighting?.shadows && scene.componentPools?.ShadowCaster?.ComponentClass);
}

/**
 * DX-ONEPATH (the owner's decision 1 of 2026-12-06): the words the scene's direction tables take in pre-render's sun
 * frames' pool (gpuPackClient.js keyedSunPoolWords), from the tables pre-render gets and the texture metadata (the assets
 * installed).
 */
export function sceneKeyedSunPoolWords(scene) {
  if (!keyedSunTablesBuilt(scene)) return 0;
  const md = scene.textureMetadata;
  const sizes = keyedSunTableSizes(directionTablesById(scene.bigAtlasProxySheets), md?.proxyToGlobalAnim, md?.animationFrameCount);
  return keyedSunPoolWords(sizes);
}

/**
 * DX-ONEPATH decision 1: a render-queue memory of the engine's own (no physics, or none of Box2D's memory to give) is laid
 * out with the sun frames' pool, so a scene that has the region (DirectionalSprite) installs its assets first and sizes the
 * pool (Scene._keyedSunPoolWords; renderQueueMemory.js withSunFrameRegions): the memory then waits on the atlas, which
 * nothing else it needs does. In Box2D's block the pool comes later instead (placeKeyedSunPool): the physics worker's
 * memory is made before the atlas (a 40 % slower start, R-2243).
 */
export async function keyedSunPoolBeforeMemory(scene) {
  if (scene._keyedSunPoolWords >= 0 || !scene.componentPools?.DirectionalSprite?.ComponentClass) return;
  if (!keyedSunTablesBuilt(scene)) {
    scene._keyedSunPoolWords = 0;
    return;
  }
  await installSceneAssets(scene);
  scene._keyedSunPoolWords = sceneKeyedSunPoolWords(scene);
  loadMark('sun pool sized');
}

/**
 * DX-ONEPATH decision 2 (the owner's of 2026-12-06): a render-queue memory of the engine's own is laid out with the emit's
 * texture tables (Scene._emitTextureBytes; renderQueueMemory.js withEmitTextureRegion), sized from the texture metadata, so
 * the assets are installed first, as for the sun frames' pool (keyedSunPoolBeforeMemory). In Box2D's block the tables come
 * later instead (placeEmitTextures).
 */
export async function emitTexturesBeforeMemory(scene) {
  if (scene._emitTextureBytes >= 0) return;
  await installSceneAssets(scene);
  scene._emitTextureBytes = emitTextureTablesLayout(scene.textureMetadata).bytes;
  loadMark('emit textures sized');
}

/**
 * DX-ONEPATH decision 2: the emit's texture tables of a memory laid out in Box2D's block (their bytes unknown when the block
 * was reserved): once the atlas is in, a block of Box2D's memory of their own, their place in the layout pre-render gets.
 * Nothing for a memory that has them, or without an emit.
 */
export async function placeEmitTextures(scene) {
  const emit = scene.renderQueueMemory?.layout?.emit;
  if (!emit || emit.texturesBytes >= 0) return;
  const bytes = emitTextureTablesLayout(scene.textureMetadata).bytes;
  if (bytes === 0) {
    emit.texturesBytes = 0;
    return;
  }
  const worker = scene.workers.physics;
  const block = scene.renderQueueMemory.layout.inBox2dBlock && worker
    ? await requestBox2dBlock(worker, bytes, 'emitTextures') : null;
  if (worker?.__weedLoadMarks) {
    scene._takeWorkerLoadMarks?.('physics', worker.__weedLoadMarks);
    worker.__weedLoadMarks = null;
  }
  if (!block) {
    throw new Error(`physics: Box2D's memory has no room for the emit's texture tables (${Math.ceil(bytes / 1024)} KB, the `
      + 'sheets, animations and frames of the atlas): raise physics.wasmMemoryMB');
  }
  emit.texturesByte = block.byte;
  emit.texturesBytes = bytes;
  loadMark('emit textures placed');
}

/**
 * DX-ONEPATH decision 1: the sun frames' pool of a region laid in Box2D's block (its words unknown when the block was
 * reserved): once the atlas is in, a block of Box2D's memory of its own, as many words as the scene's direction tables
 * take, its place in the layout pre-render gets. Nothing for a region whose pool is laid in it, or without a region.
 */
export async function placeKeyedSunPool(scene) {
  const layout = scene.renderQueueMemory?.layout;
  if (!layout || !(layout.keyedSunByte > 0) || layout.keyedSunPoolWords >= 0) return;
  const words = sceneKeyedSunPoolWords(scene);
  if (words === 0) {
    layout.keyedSunPoolWords = 0;
    return;
  }
  const worker = scene.workers.physics;
  const block = layout.inBox2dBlock && worker ? await requestBox2dBlock(worker, words * 4, 'keyedSunPool') : null;
  if (worker?.__weedLoadMarks) {
    scene._takeWorkerLoadMarks?.('physics', worker.__weedLoadMarks);
    worker.__weedLoadMarks = null;
  }
  if (!block) {
    throw new Error(`physics: Box2D's memory has no room for the sun frames' tables (${Math.ceil((words * 4) / 1024)} KB, the `
      + 'direction tables of the scene\'s sheets): raise physics.wasmMemoryMB');
  }
  layout.keyedSunPoolByte = block.byte;
  layout.keyedSunPoolWords = words;
  loadMark('sun pool placed');
}

/**
 * SST-1: make the engine workers and post each its 'boot' (postBootMessages) at once, at the top of Scene.init: their
 * own start (modules, game scripts, kernels, the renderer's GPU) runs while the page loads the assets. Their messages
 * reach the scene from now on (an error in a boot shows). The physics worker keeps its own path (reserveBox2dBlock,
 * else createSceneWorkers).
 */
export async function bootSceneWorkers(scene) {
  const pageOrigin = typeof window !== 'undefined' ? window.location.origin : '';
  const scriptsToLoad = bootScriptsToLoad(scene, pageOrigin);
  // SST-3: a bundle's workers are blobs, which cannot import(): the page fetches the scripts' graph once, every file at
  // once while the embedded sources inflate, and each worker evaluates from those texts. Source builds import().
  const blobWorkers = typeof window !== 'undefined' && window.WEED?.BUNDLE_MODE && window.WEED?.WorkerSources;
  const inlineScriptTexts = scene._inlineScriptTexts || null;
  const fetchableScripts = scriptsToLoad.filter((url) => !isInlineScriptUrl(url));
  const [{ useInlineWorkers, cacheBust }, fetchedTexts] = await Promise.all([
    workerMode(),
    blobWorkers && fetchableScripts.length > 0 ? fetchScriptGraph(fetchableScripts) : null,
  ]);
  const scriptTexts =
    fetchedTexts || inlineScriptTexts
      ? { ...(fetchedTexts || {}), ...(inlineScriptTexts || {}) }
      : null;
  if (fetchedTexts) loadMark('scripts fetched');
  if (useInlineWorkers) debugWorkerLog('[Scene] Using inline workers (single-file bundle mode)');
  createSceneWorkerInstances(scene, createSceneWorkerFactory(useInlineWorkers, cacheBust));
  attachEarlyWorkerErrorHandlers(scene);
  const workers = bootedWorkers(scene);
  for (const worker of workers) {
    worker.onmessage = (e) => {
      scene.handleMessageFromWorker(e);
    };
  }
  loadMark('workers made');
  postBootMessages(scene, workers, pageOrigin, scriptsToLoad, scriptTexts);
  loadMark('boot sent');
}

export async function createSceneWorkers(scene) {
  if (!scene.workers.renderer) await bootSceneWorkers(scene);
  const { useInlineWorkers, cacheBust } = await workerMode();
  ensurePhysicsWorker(scene, useInlineWorkers, cacheBust);

  await installSceneAssets(scene);
  // The Adobe assets' tables are in the shared buffers (emitBlocks sized them): the prepared assets go.
  scene._preparedAdobeAssets = null;
  // W26: the decal tiles in a memory of their own, with the stamp kernel's scratch and the decal textures, now
  // that the textures are loaded and before any worker binds the tiles.
  installDecalMemory(scene);
  injectLoadedShaderSources(scene);
  // DX-ONEPATH decision 1: the sun frames' pool, in Box2D's block a block of its own now that the atlas is in; decision 2:
  // the emit's texture tables likewise (both asked at once: the physics worker answers each part on its own).
  await Promise.all([placeKeyedSunPool(scene), placeEmitTextures(scene)]);

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const scriptsToLoad = collectWorkerScriptsToLoad(scene, origin);
  const workerPorts = scene.setupWorkerCommunication();
  // DX-MESSAGES: the ports Type.send(data, i) travels on, from the page and between the logic workers, when some type
  // defines onMessage.
  const customCopies = scene.customWorkerCopies ? scene.customWorkerCopies.length : 0;
  const messagePorts = scene._messageListeners ? Messages.createPorts(scene.numberOfLogicWorkers, customCopies) : null;
  Messages.bindPorts(messagePorts ? messagePorts.page : null, -1);
  // DX-CUSTOMWORKER: the ports RoutingWorker.send(data) travels on, from the page, each logic worker and each copy to
  // each copy, and the page's routes on them.
  const customPorts = customCopies > 0 ? createCustomWorkerPorts(scene.numberOfLogicWorkers, scene.customWorkerRows) : null;
  customWorkerRoutes.bind(customWorkerTable(scene), customPorts ? customPorts.page : null, (name) => {
    const row = scene.customWorkerRows.find((r) => r.name === name);
    return row ? row.Class : undefined;
  });
  const sharedBuffers = buildSceneSharedBuffers(scene);
  const initData = buildSceneWorkerInitData(scene, sharedBuffers, scriptsToLoad, scene._inlineScriptTexts || null);

  loadMark('init data');
  initializeSceneWorkers(scene, initData, sharedBuffers, workerPorts, messagePorts, customPorts);
  attachSceneWorkerRuntimeHandlers(scene);
  loadMark('init sent');
}
