// N-666 (the outside review's F5): the engine's module state that outlives a scene on purpose, each with its reason, for
// the tests that check a scene change puts back the rest (sceneResetComplete.test.js, sceneResetCycle.test.js). Keys:
// 'src/file name' for a module's binding, 'src/file Class.key' for a class's static, 'src/file Class.prototype.key'
// for what code put on its prototype.

const SCRATCH = 'scratch: what one call fills and the same call reads (a buffer grown and never shrunk, a result, its arguments)';
const CONSTANT = 'a constant: set at load and never written (a sentinel, a marker, a facade object, a pool\'s name)';
const BASE_DEFAULT = 'a base class\'s default, which each subclass\'s own static shadows: no code writes the base\'s';
const LOAD_BINDING = 'bound at load by another module, the same for every scene';
const REALM_CACHE = 'compiled or built once a realm, the same for every scene';
const WEAK_BY_SCENE = 'a WeakMap or WeakSet keyed by what a scene made: an entry goes with its key';
const COUNTER = 'an id that only goes up: from 0 again, a new request or binding would take an old one\'s';
const PAGE = 'the page\'s, for as long as the page lives';
const PHYSICS = 'the physics worker\'s, which a scene change does not keep: no kept realm writes it';
const PRESET = 'a preset a module defines at its load (Flash.define, BulletPool.define), once a realm: the module outlives the scene';
const BY_CLASS = 'by class, from its declaration (its components, its states), which a scene does not change';
const CSP = 'false once the page\'s CSP refused a compile: the page\'s CSP does not change with the scene';

/** 'file name' (a module's binding) or 'file Class.key' (a class's static) → why it outlives a scene. */
export const KEPT = new Map();
function kept(file, reason, ...names) {
  for (const name of names) KEPT.set(`src/${file} ${name}`, reason);
}

// Classic scripts (box2d *Impl.js, loaded by the facades).
for (const file of ['box2dCastRayAllImpl.js', 'box2dOverlapCircleImpl.js', 'box2dQueryAabbImpl.js', 'box2dRayCastImpl.js',
  'liquidFunExtractImpl.js', 'liquidFunQueryImpl.js']) {
  kept(`box2d/${file}`, `${LOAD_BINDING} (Box2dSyncSlot)`, 'Slot');
}
for (const file of ['box2dContactHitRingImpl.js', 'box2dContactRingImpl.js', 'box2dJointBreakRingImpl.js']) {
  kept(`box2d/${file}`, SCRATCH, '_drainResult');
}
kept('box2d/box2dMovedBodiesImpl.js', 'a fence word of its own (memoryFence.js\'s twin): its content means nothing', 'fence');
kept('box2d/box2dQueryAabbImpl.js', PHYSICS, 'capacityWarned');
kept('box2d/box2dSyncSlotImpl.js', PHYSICS, 'inWake');
kept('box2d/box2dSyncSlotImpl.js', WEAK_BY_SCENE, 'asyncHeld');
kept('box2d/physicsConfigImpl.js', 'a renamed key\'s warning, once a realm', 'warnedWorkerCountAlias');

// Components.
kept('core/component.js', BASE_DEFAULT, 'Component.sharedBuffer', 'Component.sharedBufferByte', 'Component.globalEntityCount',
  'Component.componentId');
kept('core/component.js', CSP, 'compileAccessors');
kept('components/directionalSprite.js', CONSTANT, 'DirectionalSprite._facingOwner');
kept('components/lpcAnimComponent.js', CONSTANT, 'LpcAnimComponent._facingOwner');
kept('components/meshRenderer.js', SCRATCH, '_pointXY', '_ropeDist');
kept('components/shadowCaster.js', CONSTANT, 'ShadowCaster.shadowCount', 'ShadowCaster.sun', 'ShadowCaster.lamps');
kept('components/volumeShadowCaster.js', SCRATCH, '_ringA', '_ringB', '_cap', 'ringCount');

// Core.
kept('core/adobeAnimRegistry.js', SCRATCH, 'AdobeAnimRegistry._clipBoundsResult', 'AdobeAnimRegistry._assetBoundsResult');
kept('core/atlas/atlasKernels.js', `${REALM_CACHE} (counted by the builds that use them)`, 'source', 'users', 'making', 'kernels');
kept('core/atlas/prismInference.js', SCRATCH, '_top', '_bottom', '_run', '_outX', '_outY', '_wall');
kept('core/bulletPool.js', CONSTANT, 'BulletPool.poolName', 'BulletPool.slotIdsFromMax', 'BulletPool._spawnArgs');
kept('core/bulletPool.js', SCRATCH, 'BulletPool._tickResult');
kept('core/bulletPool.js', PRESET, 'presetRows', 'presetCount', 'literalPreset');
kept('core/colliderFixture.js', CONSTANT, 'ColliderFixture.poolName');
kept('core/colliderFixture.js', SCRATCH, 'ColliderFixture.lastReplaceError');
kept('core/customWorker.js', BASE_DEFAULT, 'CustomWorker.workerCount');
kept('core/decorationPool.js', CONSTANT, 'DecorationPool.poolName', 'DecorationPool.slotIdsFromMax');
kept('core/engineAccessors.js', `${REALM_CACHE} (the engine's accessor functions)`, 'ENGINE_ACCESSORS');
kept('core/entityTypes.js', `${LOAD_BINDING} (GameObject's class table)`, 'classOfType');
kept('core/flash.js', CONSTANT, 'FROM_ROW');
kept('core/flash.js', PRESET, 'presetRows', 'presetCount');
kept('core/flash.js', 'spawnIndex\'s word to the _spawnRow it calls, which clears it', 'literalSpawn');
kept('core/fsm.js', BASE_DEFAULT, 'FSM.isFSM', 'FSM.states', 'FSM.initial', 'FSM._stateArray', 'FSM._stateNames', 'FSM._onUpdates',
  'FSM._onExits', 'FSM._onEnters', 'FSM._stateNameToIndex', 'FSM._statesLinked');
kept('core/fsm.js', BY_CLASS, 'linkedFsms', 'fsmsByEntityClass', 'fsmAlone');
kept('core/fsm.js', CONSTANT, 'NO_FSMS');
kept('core/fsmState.js', BASE_DEFAULT, 'FSMState.fsm');
kept('core/gameEngine.js', CONSTANT, 'GameEngine.states');
kept('core/gameObject.js', 'a default only subclasses\' prototypes take (GameObject._classFlags)', 'GameObject.prototype._componentBits');
kept('core/gameObject.js', CONSTANT, 'NO_COMPONENTS');
kept('core/gameObject.js', CSP, 'compileNeighborReads');
kept('core/gameObject.js', 'the realm\'s LogicWorker: its reset clears it, and the next instance binds itself when it is made',
  'logicWorkerRef');
kept('core/joint.js', CONSTANT, 'Joint.poolName');
kept('core/joint.js', SCRATCH, 'Joint._w2lA', 'Joint._w2lB', 'Joint._anchorsScratch');
kept('core/liquidFun.js', SCRATCH, '_groupsScratch');
// meshGeometry.js is another change's this round (F13): its views and warnings are reset from engineModuleReset.js.
kept('core/meshGeometry.js', SCRATCH, 'MeshGeometry._xy', 'MeshGeometry._uv', 'MeshGeometry._idx');
kept('core/noise2D.js', `${REALM_CACHE} (the seed-1 noise)`, 'Noise2D._default');
kept('core/particleEmitter.js', SCRATCH, 'ParticleEmitChain._emitArgs', 'ParticleEmitter._emitArgs', 'ParticleEmitter._chainArgs',
  'ParticleEmitter._chainClear');
kept('core/save/binarySaveCodec.js', `${REALM_CACHE} (names as bytes, capped)`, '_nameBytes');
kept('core/save/liquidFunSave.js', COUNTER, '_lfRequestSeq');
kept('core/save/saveGame.js', WEAK_BY_SCENE, 'lastCapture');
kept('core/scene.js', BASE_DEFAULT, 'Scene.assets', 'Scene.audios', 'Scene.entities', 'Scene.sharedResources', 'Scene.queries');
kept('core/scene.js', 'said once a page, by design', 'warnedWasmKeys', 'warnedIntegratedGpu');
kept('core/scene.js', `${REALM_CACHE} (the page's modules of a Scene)`, 'pageModules');
kept('core/sceneConfig.js', WEAK_BY_SCENE, 'views');
kept('core/sceneParams.js', 'WEED.params: each scene\'s load sets it before anything reads it (GameEngine.loadScene, a worker\'s boot and init)',
  'current');
kept('core/sharedAtomicPool.js', BASE_DEFAULT, 'SharedAtomicPool.maxCount', 'SharedAtomicPool.initialized', 'SharedAtomicPool.freeList',
  'SharedAtomicPool.freeListTop', 'SharedAtomicPool.slotIdsFromMax', 'SharedAtomicPool.poolName');
kept('core/sharedResource.js', BASE_DEFAULT, 'SharedResource.sharedBuffer', 'SharedResource._fieldNames', 'SharedResource._schema');
kept('core/spawningHere.js', 'a stack GameObject.spawn balances (try/finally): empty between spawns', 'depth');
kept('core/staticScenery.js', `${LOAD_BINDING} (transform.js hands it over)`, 'Transform');

// Render.
kept('render/atlasPages.js', 'a 1x1 white texture source every renderer uploads for itself, as Pixi\'s Texture.WHITE', 'whiteAtlas');
kept('render/colliderFillBatch.js', SCRATCH, '_instanceEntity', '_packEntity', '_packOutU32', '_zeroZ', '_uvIndexCount');
kept('render/gpuQueueLayout.js', WEAK_BY_SCENE, '_identityRows');
kept('render/instancedSpriteBatch.js', WEAK_BY_SCENE, 'LUT_TEXELS', 'LUT_SOLID', 'LUT_RECTS');
kept('render/meshTriangulate.js', SCRATCH, '_prev', '_next');
kept('render/sharedCopy.js', `${REALM_CACHE} (the copy kernel)`, 'copyModule');
kept('render/sharedTextureUpload.js', SCRATCH, 'scratchBuf');
kept('render/visibility/angularSweep.js', SCRATCH, '_solids', '_edgeQ', '_edgeN', '_edgeXY', '_edgeSlot', '_edgeMask', '_edgeCount',
  '_chainHead', '_chainNext', '_chainUsed', '_polarDist', '_polarOwner', '_polarActive');
// LW-6: the lighting worker lets the walls' kernels go at a scene's end (WallRowsPass.unbind: the polar bins back to the
// module's own, cleared; the solids' binding dropped), as pre-render did at its init.
kept('render/visibility/angularSweep.js', `${SCRATCH}; every bindPolarBins clears them`, '_ownPolarDist', '_ownPolarOwner');
kept('render/visibility/solidSegmentsClient.js', COUNTER, 'epochCounter');
kept('render/visibility/solidSegmentsClient.js', 'the binding: no kernel between scenes, and its epoch the counter\'s last, so '
  + 'no copy an old binding made is taken for the next', 'S');
kept('render/visibleLights.js', 'the sort\'s keys, set before each sort that reads them', 'LIGHT_NEAR_DIST');
kept('render/webgpu/frameEncoder.js', 'the wrappers stay on the GPU prototypes, once a realm', 'prototypesWrapped');
kept('render/webgpu/pinGpuTexture.js', SCRATCH, '_padBuf');
kept('render/webgpu/pinGpuTexture.js', COUNTER, '_pinCacheId');

// Util and workers.
kept('util/crossOriginIsolation.js', PAGE, 'isolationFailure');
kept('util/engineWasmPage.js', `${REALM_CACHE} (the page's engine module)`, 'engineWasmCompile', 'engineWasmModule');
kept('util/wasmKernel.js', `${REALM_CACHE} (compiled modules; instances by memory, weakly)`, 'compiled', 'instances');
kept('workers/abstractWorker.js', 'the worker global\'s own keys at load: what a reset leaves on it', 'workerGlobalKeys');
kept('workers/pixiWorker.js', `${REALM_CACHE} (the bundle's shader sources)`, 'embeddedEngineShaders');

/**
 * What a scene leaves that no marker shows (sceneResetCycle.test.js runs one): the content of a module's constant
 * container, and what a class makes once a realm.
 */
const KEPT_AFTER_A_SCENE = new Map([
  ['src/core/spawningHere.js spawning', 'the spawn stack\'s entries past its depth (0 between spawns) mean nothing'],
  ['src/util/loadMarks.js marks', 'the load waterfall\'s marks since the last take: the next scene\'s page marks start before the old scene ends (GameEngine.loadScene)'],
  ['src/workers/logicWorker.js TICK_ARGS', SCRATCH],
  ['src/core/tween.js EASED', SCRATCH],
]);

/**
 * Why `id` may differ from a fresh realm's after a scene ran and ended, or null.
 * @param {string} id
 * @returns {string|null}
 */
export function keptAfterAScene(id) {
  const reason = KEPT.get(id) ?? KEPT_AFTER_A_SCENE.get(id);
  if (reason !== undefined) return reason;
  // Component._createInstanceProperties: a component class's instance accessors, made once a realm.
  if (id.endsWith('.prototype._propertiesCreated')) return 'a component class\'s instance accessors, made once a realm';
  return null;
}
