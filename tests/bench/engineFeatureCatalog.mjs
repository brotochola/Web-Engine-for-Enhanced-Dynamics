/**
 * Engine feature catalog for the scoreboard.
 * One row per hot subsystem. Gameplay means a scene that actually runs the code.
 * Artistic demos (Predator combat) are not rows.
 *
 * scene.loadKnob (DX-SCORELOAD): the scene's query key that scales its primary worker's load, its default (base) and a
 * cap (max). calibrateScoreboardLoads.mjs raises it on a machine where the baseline's primary sits under the stress
 * floor, and runScoreboard --loads runs both sides at that load.
 *
 * scene.since (N-402): the oldest commit the scene runs on as written, when it uses an API a release before lacks. A
 * base that predates it would load a scene with less work in it (an ignored config key) or none (a missing export),
 * and the load keys need not see it: runScoreboard skips the scene there (unless --full-rev, where each side runs its
 * own scenes).
 */

export const ENGINE_FEATURES = [
  {
    id: 'ray',
    name: 'Grid Ray DDA',
    module: 'src/core/ray.js',
    kernel: { script: 'tests/bench/rayMicrobench.mjs', opsKey: 'cases.cast.opsPerSec' },
    scene: {
      key: 'rayStress',
      path: '/tests/bench/stressScenes/rayStressScene.js',
      exportName: 'RayStressScene',
      loadKnob: { key: 'casts', base: 3072, max: 49152 },
      headed: false,
      kind: 'stress',
    },
    primary: ['logic0_STEP_MS'],
    load: ['BODY_COUNT'],
  },
  {
    id: 'rayVsBox2d',
    name: 'Ray vs Box2D busy',
    module: 'src/core/ray.js',
    kernel: { script: 'tests/bench/rayVsBox2dMicrobench.mjs', opsKey: 'cases.weedjs_cast.opsPerSec' },
    scene: {
      key: 'rayVsBox2dBusy',
      path: '/tests/bench/stressScenes/rayVsBox2dStressScene.js',
      exportName: 'RayVsBox2dWeedBusyScene',
      loadKnob: { key: 'casts', base: 3072, max: 49152 },
      headed: false,
      kind: 'stress',
    },
    primary: ['logic0_STEP_MS'],
    load: ['BODY_COUNT'],
  },
  {
    id: 'decals',
    name: 'Decal stamp',
    // The stamp is decalStamp.wasm only (the JS one is tests/reference/decalStamp.mjs): the kernel's microbench, wasm.
    module: 'src/workers/decalStampClient.js',
    kernel: { script: 'tests/bench/decalStampWasmMicrobench.mjs', opsKey: 'cases.stamp.opsPerSec' },
    scene: {
      key: 'decalStamp',
      path: '/tests/bench/stressScenes/decalStampStressScene.js',
      exportName: 'DecalStampStressScene',
      headed: false,
      kind: 'stress',
    },
    primary: ['particle_STEP_MS'],
    // Stamp-grid changes how many particle stamps land; tiles uploaded is the work the scene forces.
    load: ['DECAL_TILES_UPLOADED'],
    protocolCeiling:
      'Decal.stamp flood: tiles uploaded match; main particle step stays <3 ms (cv 78% this sitting)',
  },
  {
    id: 'emit',
    name: 'Particle emit',
    module: 'src/core/particleEmitter.js',
    kernel: { script: 'tests/bench/particleEmitMicrobench.mjs', opsKey: 'cases.emitFlat_burst.opsPerSec' },
    scene: {
      key: 'particleEmit',
      path: '/tests/bench/stressScenes/particleEmitStressScene.js',
      exportName: 'ParticleEmitStressScene',
      headed: false,
      kind: 'stress',
    },
    primary: ['particle_STEP_MS'],
    load: ['ACTIVE_PARTICLES'],
    protocolCeiling: 'Uint16 particle pool (maxParticles 65535); particle step stays ~2.2 ms',
  },
  {
    id: 'integrate',
    name: 'Particle integrate',
    // particleIntegrate.wasm only (the JS integrate is tests/reference/particleIntegrate.mjs): the kernel's microbench,
    // its shipped float32 form.
    module: 'src/workers/particleIntegrateClient.js',
    kernel: { script: 'tests/bench/particleIntegrateWasmMicrobench.mjs', opsKey: 'cases.integrate.opsPerSec' },
    scene: {
      key: 'particleIntegrate',
      path: '/tests/bench/stressScenes/particleIntegrateStressScene.js',
      exportName: 'ParticleIntegrateStressScene',
      headed: false,
      kind: 'stress',
    },
    primary: ['particle_STEP_MS'],
    load: ['ACTIVE_PARTICLES'],
    protocolCeiling: 'Uint16 particle pool (maxParticles 65535); particle step stays ~2.2 ms',
  },
  {
    id: 'particleLists',
    name: 'Particle active and visible lists',
    // particleLists.wasm's float32 build, the particle worker's default (the microbench's default variant), on 65 000
    // live particles with the whole world in view: every full block on screen.
    module: 'src/workers/particleListsClient.js',
    kernel: {
      script: 'tests/bench/particleListsWasmMicrobench.mjs',
      opsKey: 'cases.stress.opsPerSec',
      touches: ['wasm/particleLists.c', 'src/wasm/engine.wasm'],
    },
    scene: null,
    primary: ['particle_STEP_MS'],
    load: [],
  },
  {
    id: 'particleListsZoomed',
    name: 'Particle lists, a quarter in view',
    // The same build with about a quarter of the particles in view, in no order.
    module: 'src/workers/particleListsClient.js',
    kernel: {
      script: 'tests/bench/particleListsWasmMicrobench.mjs',
      opsKey: 'cases.zoomed.opsPerSec',
      touches: ['wasm/particleLists.c', 'src/wasm/engine.wasm'],
    },
    scene: null,
    primary: ['particle_STEP_MS'],
    load: [],
  },
  {
    id: 'spatial',
    name: 'Spatial neighbors',
    module: 'src/workers/spatialWorker.js',
    // Shipped SpatialWorker.rebuildOwnedRows + findNeighborsForOwnedEntities, 3 workers, Predator config.
    kernel: { script: 'tests/bench/spatialWorkerMicrobench.mjs', opsKey: 'cases.frame.opsPerSec' },
    scene: {
      key: 'stationarySpatial',
      path: '/tests/bench/stressScenes/stationarySpatialScene.js',
      exportName: 'StationarySpatialScene',
      loadKnob: { key: 'entities', base: 9000, max: 40000 },
      headed: false,
      kind: 'stress',
    },
    primary: ['spatialMax_STEP_MS'],
    // N-322: not NEIGHBORS_REUSED: how many lists the engine reuses is its own choice, not the scene's load (v0.14.0
    // reads 0 there, so the row could never compare; a change that stopped reusing would read as load, not cost).
    load: ['BODY_COUNT'],
  },
  {
    id: 'box2d',
    name: 'Box2D step',
    module: 'src/box2d/weedjsPost.js',
    kernel: null,
    scene: {
      key: 'balls',
      path: '/demos/ballsScene/ballsScene.js',
      exportName: 'BallsScene',
      headed: true,
      kind: 'gameplay',
    },
    primary: ['physics_STEP_MS'],
    load: ['BODY_COUNT', 'AWAKE_COUNT'],
  },
  {
    id: 'liquidfun',
    name: 'LiquidFun particle step',
    module: 'src/box2d/weedjsPost.js',
    kernel: {
      script: 'tests/bench/liquidFunPassProfileMicrobench.mjs',
      opsKey: 'worlds.workers1.lfMedianMs',
      higherBetter: false,
    },
    scene: {
      key: 'liquidFunStress',
      path: '/tests/bench/stressScenes/liquidFunStressScene.js',
      exportName: 'LiquidFunStressScene',
      headed: false,
      kind: 'stress',
    },
    primary: ['physics_STEP_MS'],
    load: ['BODY_COUNT'],
  },
  {
    id: 'liquidfunCouple',
    name: 'LiquidFun body couple',
    module: 'src/box2d/weedjsPost.js',
    kernel: {
      script: 'tests/bench/liquidFunBodyCoupleMicrobench.mjs',
      opsKey: 'scenes.a2-crates48.lfMedianMs',
      higherBetter: false,
    },
    scene: {
      key: 'liquidFunBodyCouple',
      path: '/tests/bench/stressScenes/liquidFunBodyCoupleStressScene.js',
      exportName: 'LiquidFunBodyCoupleStressScene',
      headed: false,
      kind: 'stress',
    },
    primary: ['physics_STEP_MS'],
    load: ['BODY_COUNT'],
  },
  {
    id: 'liquidfunQuery',
    name: 'LiquidFun query',
    module: 'src/box2d/liquidFunQuery.js',
    kernel: null,
    scene: {
      key: 'liquidFunQuery',
      path: '/tests/bench/stressScenes/liquidFunQueryStressScene.js',
      exportName: 'LiquidFunQueryStressScene',
      headed: false,
      kind: 'stress',
    },
    // Query AABB/ray churn is serviced in the physics worker; logic0 is wait + JS dispatch (cv ~27% here).
    primary: ['physics_STEP_MS'],
    load: ['BODY_COUNT'],
  },
  {
    id: 'queryAabb',
    name: 'Box2D QueryAABB',
    module: 'src/box2d/box2dQueryAabb.js',
    kernel: null,
    scene: {
      key: 'queryAabb',
      path: '/tests/bench/stressScenes/queryAabbStressScene.js',
      exportName: 'QueryAabbStressScene',
      loadKnob: { key: 'queries', base: 1, max: 4096 },
      headed: false,
      kind: 'stress',
    },
    // QueryAABB is issued from logic tick (QueryAabbChurnProbe), not the Box2D step.
    primary: ['logic0_STEP_MS'],
    load: ['BODY_COUNT'],
  },
  {
    id: 'nav',
    name: 'NavGrid',
    // The flowfield is navFlowfield.wasm only: its microbench, wasm (navGridMicrobench times a copy of its own).
    module: 'src/workers/navFlowfieldClient.js',
    kernel: { script: 'tests/bench/navFlowfieldWasmMicrobench.mjs', opsKey: 'cases.flowfield.opsPerSec' },
    scene: {
      key: 'navStress',
      path: '/tests/bench/stressScenes/navStressScene.js',
      exportName: 'NavStressScene',
      headed: false,
      kind: 'stress',
    },
    // Dijkstra / flowfields run on the particle worker, not logic0.
    primary: ['particle_STEP_MS'],
    load: ['ENTITIES_PROCESSED'],
    protocolCeiling:
      'dijkstra is the kernel; NavGrid.requestVector does not run flowfields on particle (~0.013 ms)',
  },
  {
    id: 'spotLights',
    name: 'Headlights (cone lights, layer shadows)',
    module: 'src/workers/pixiWorker.js',
    scene: {
      key: 'spotLights',
      path: '/tests/bench/stressScenes/spotLightStressScene.js',
      exportName: 'SpotLightStressScene',
      headed: true,
      kind: 'stress',
    },
    primary: ['renderer_STEP_MS', 'preRender_STEP_MS'],
    load: ['VISIBLE_ENTITIES'],
  },
  {
    id: 'flashlights',
    name: 'Flashlights (cone lights, walls)',
    module: 'src/render/visibility/angularSweep.js',
    scene: {
      key: 'flashlights',
      since: '94e31445', // lighting.walls (OL-4): an older base computes no wall visibility at all
      path: '/tests/bench/stressScenes/flashlightStressScene.js',
      exportName: 'FlashlightStressScene',
      headed: true,
      kind: 'stress',
    },
    primary: ['preRender_STEP_MS', 'VISIBILITY_MS'],
    load: ['BODY_COUNT'],
  },
  {
    id: 'visPoly',
    name: 'Visibility polygons',
    module: 'src/render/visibility/angularSweep.js',
    kernel: {
      script: 'tests/bench/angularSweepMicrobench.mjs',
      opsKey: 'cases.sweep.opsPerSec',
      informational: true,
    },
    scene: {
      key: 'visPoly',
      since: '94e31445', // lighting.walls (OL-4): an older base computes no wall visibility at all
      path: '/tests/bench/stressScenes/visPolyStressScene.js',
      exportName: 'VisPolyStressScene',
      headed: true,
      kind: 'gameplay',
    },
    primary: ['preRender_STEP_MS', 'VISIBILITY_MS'],
    load: ['BODY_COUNT'],
  },
  {
    id: 'tilemap',
    name: 'TileMap queries',
    module: 'src/core/tileMap.js',
    kernel: { script: 'tests/bench/tileMapMicrobench.mjs', opsKey: 'cases.shipped.opsPerSec' },
    scene: {
      key: 'tilemapStress',
      path: '/tests/bench/stressScenes/tilemapStressScene.js',
      exportName: 'TilemapStressScene',
      headed: false,
      kind: 'stress',
    },
    primary: ['logic0_STEP_MS'],
    load: ['ENTITIES_PROCESSED'],
  },
  {
    id: 'tilemapGid',
    name: 'Tilemap GPU GID pages',
    module: 'src/render/tilemapGid.js',
    // packGidStacksRgba8 is the work per page at load; listGidPages is the cheap index walk.
    kernel: { script: 'tests/bench/tilemapGidMicrobench.mjs', opsKey: 'cases.packGidStacksRgba8.opsPerSec' },
    scene: {
      key: 'tilemapGid',
      path: '/tests/bench/stressScenes/tilemapCullStressScene.js',
      exportName: 'TilemapCullStressScene',
      headed: false,
      kind: 'stress',
    },
    primary: ['pixi_STEP_MS'],
    load: ['ENTITIES_PROCESSED'],
    protocolCeiling: '64×64 GID map never spends 3 ms in pixi; kernel is packGidStacksRgba8',
  },
  {
    id: 'contactDrain',
    name: 'Box2D contact drain',
    module: 'src/workers/logicWorker.js',
    // Real LogicWorker drain + stay; dense = Predator fixture pairs with sensor-like reach.
    kernel: { script: 'tests/bench/contactsMicrobench.mjs', opsKey: 'cases.dense.opsPerSec' },
    scene: {
      key: 'contactDrain',
      path: '/tests/bench/stressScenes/contactDrainStressScene.js',
      exportName: 'ContactDrainStressScene',
      headed: false,
      kind: 'stress',
    },
    primary: ['logic0_STEP_MS'],
    load: ['BODY_COUNT'],
    protocolCeiling: '2048 overlapping contacts: logic0 1.3 ms; 3 ms would saturate physics first',
  },
  {
    id: 'box2dRayJs',
    name: 'Box2D castRayClosest JS service',
    module: 'src/box2d/weedjsPost.js',
    kernel: null,
    scene: {
      key: 'rayVsBox2dBoxBusy',
      path: '/tests/bench/stressScenes/rayVsBox2dStressScene.js',
      exportName: 'RayVsBox2dBoxBusyScene',
      // ?casts: the Box2D rays a frame, which the physics worker services (weedjsPost.js servicePendingRayCast). logic0
      // stayed 0.18 -> 0.74 ms from 3 072 to 49 152 casts on the ASUS (DX-SCORELOAD calibration, 2026-11-21): the cost is
      // the service's, on physics.
      loadKnob: { key: 'casts', base: 3072, max: 49152 },
      headed: false,
      kind: 'stress',
    },
    // The JS service of castRayClosest runs on the physics worker, beside the step; BOX2D_RAYCAST_MS is a detailed-stats
    // subtimer and is 0 with stats off.
    primary: ['physics_STEP_MS'],
    load: ['BODY_COUNT'],
  },
  {
    id: 'queryPublish',
    name: 'QuerySystem publish',
    module: 'src/core/querySystem.js',
    kernel: { script: 'tests/bench/querySystemMicrobench.mjs', opsKey: 'cases.publish.opsPerSec' },
    scene: {
      key: 'queryChurn',
      path: '/tests/bench/stressScenes/queryChurnScene.js',
      exportName: 'QueryChurnScene',
      headed: false,
      kind: 'stress',
    },
    primary: ['logic0_STEP_MS'],
    load: ['ENTITIES_PROCESSED'],
    protocolCeiling: '8192 entities + 48 churn: logic0 1.2 ms; publish never reaches the 3 ms floor',
  },
  {
    id: 'preRender',
    name: 'Pre-render cull',
    module: 'src/workers/preRenderWorker.js',
    // Flag bitpack variant, not the shipped cull; the pre-render product kernels
    // are the gpuQueue / shadowStamp / painterOrder rows.
    kernel: { script: 'tests/bench/srFlagsMicrobench.mjs', opsKey: 'timings.cull.packed.opsPerSec', informational: true },
    scene: {
      key: 'renderQueue',
      path: '/tests/bench/stressScenes/renderQueueStressScene.js',
      exportName: 'RenderQueueStressScene',
      headed: false,
      kind: 'stress',
    },
    primary: ['preRender_STEP_MS'],
    load: ['ENTITIES_PROCESSED', 'VISIBLE_ENTITIES'],
    protocolCeiling:
      'linear cull vs main; ~20k visibles, baseline preRender 2.6 ms stays under the 3 ms floor',
  },
  {
    id: 'compute',
    name: 'WebGPU compute pack',
    module: 'src/render/webgpu/computeLayer.js',
    // Primary is n=512 no-sweep: product-scale pack. results.0 (n=64) was cold-start noise.
    kernel: { script: 'tests/bench/computePackMicrobench.mjs', opsKey: 'results.2.opsPerSec' },
    scene: {
      key: 'computeStress',
      path: '/tests/bench/stressScenes/computeStressScene.js',
      exportName: 'ComputeStressScene',
      headed: true,
      kind: 'stress',
    },
    primary: ['pixi_STEP_MS'],
    load: ['BODY_COUNT'],
    protocolCeiling: '256 boxes, 512²×40 iterate: pixi stays ~0.5 ms (GPU pack is the kernel)',
  },
  {
    id: 'decorations',
    name: 'Decorations spatial',
    module: 'src/core/decorationSpatial.js',
    kernel: { script: 'tests/bench/decorationSpatialMicrobench.mjs', opsKey: 'cases.queryCircle.opsPerSec' },
    scene: {
      key: 'decoQueryCircle',
      path: '/tests/bench/stressScenes/decoQueryCircleStressScene.js',
      exportName: 'DecoQueryCircleStressScene',
      headed: false,
      kind: 'stress',
    },
    primary: ['logic0_STEP_MS'],
    load: ['ACTIVE_DECORATIONS'],
  },
  {
    id: 'bullets',
    name: 'Bullet tick',
    module: 'src/core/bulletPool.js',
    kernel: {
      script: 'tests/bench/bulletTickWasmMicrobench.mjs',
      opsKey: 'cases.storm.opsPerSec',
      informational: true,
    },
    scene: {
      key: 'bulletStress',
      path: '/tests/bench/stressScenes/bulletStressScene.js',
      exportName: 'BulletStressScene',
      loadKnob: { key: 'bullets', base: 40000, max: 65000 },
      headed: false,
      kind: 'stress',
    },
    primary: ['particle_STEP_MS'],
    load: ['ACTIVE_BULLETS'],
  },
  {
    id: 'spawn',
    name: 'Treiber spawn storm',
    module: 'src/util/atomicFreeList.js',
    kernel: { script: 'tests/bench/treiberMicrobench.mjs', opsKey: 'cases.batchPop.opsPerSec' },
    scene: {
      key: 'spawnStorm',
      path: '/tests/bench/stressScenes/spawnStormScene.js',
      exportName: 'SpawnStormScene',
      loadKnob: { key: 'storm', base: 1800, max: 6000 },
      headed: false,
      kind: 'stress',
    },
    primary: ['logic0_STEP_MS'],
    load: ['ENTITIES_PROCESSED'],
  },
  {
    id: 'steadyCombat',
    name: 'Steady combat load',
    module: 'src/workers/particleWorker.js',
    kernel: null,
    scene: {
      key: 'steadyCombat',
      path: '/tests/bench/stressScenes/steadyCombatScene.js',
      exportName: 'SteadyCombatScene',
      headed: true,
      kind: 'gameplay',
    },
    primary: ['particle_STEP_MS', 'spatialMax_STEP_MS', 'logic0_STEP_MS'],
    load: ['BODY_COUNT', 'ACTIVE_PARTICLES'],
  },
  {
    id: 'decalBlit',
    name: 'Decal tile blit',
    module: 'src/workers/pixiWorker.js', // the decal tiles' upload; the kernel times tests/reference/decalBlitPack.mjs
    kernel: {
      script: 'tests/bench/decalBlitPackMicrobench.mjs',
      opsKey: 'packDecalBlit.opsPerSec',
      // INSTANCED_SPRITE_FLOATS 15→16; do not score kernel vs main. Scene pixi is the product.
      informational: true,
    },
    scene: {
      key: 'decalBlit',
      path: '/tests/bench/stressScenes/decalBlitStressScene.js',
      exportName: 'DecalBlitStressScene',
      headed: false,
      kind: 'stress',
    },
    primary: ['pixi_STEP_MS'],
    load: ['DECAL_TILES_UPLOADED'],
  },
  {
    id: 'sceneryCam',
    name: 'Scenery camera',
    module: 'src/render/coverBackground.js', // the kernel times tests/reference/sceneryCamPack.mjs over it
    kernel: { script: 'tests/bench/sceneryCamMicrobench.mjs', opsKey: 'pack.opsPerSec' },
    scene: {
      key: 'sceneryCam',
      path: '/tests/bench/stressScenes/sceneryCamStressScene.js',
      exportName: 'SceneryCamStressScene',
      headed: false,
      kind: 'stress',
    },
    primary: ['pixi_STEP_MS'],
    load: ['SCENERY_COUNT'],
    protocolCeiling: 'Layer.MAX_LAYERS 16 (12 scenery + built-ins); pixi stays ~0.2 ms',
  },
  {
    id: 'meshFillMoving',
    name: 'MESH fill moving pack',
    module: 'src/render/colliderFillBatch.js',
    kernel: { script: 'tests/bench/colliderFillPackMicrobench.mjs', opsKey: 'B.opsPerSec' },
    scene: {
      key: 'meshFillMoving',
      path: '/tests/bench/stressScenes/meshFillMovingScene.js',
      exportName: 'MeshFillMovingScene',
      headed: false,
      kind: 'stress',
    },
    primary: ['pixi_STEP_MS'],
    load: ['BODY_COUNT'],
  },
  {
    id: 'meshFillPan',
    name: 'MESH fill camera pan',
    module: 'src/workers/pixiWorker.js', // the MESH fill RT's camera matrix; the kernel times tests/reference/meshFillCamera.mjs
    kernel: { script: 'tests/bench/meshCameraUniformMicrobench.mjs', opsKey: 'timed.opsPerSec' },
    scene: {
      key: 'meshFillPan',
      path: '/tests/bench/stressScenes/meshFillPanScene.js',
      exportName: 'MeshFillPanScene',
      headed: false,
      kind: 'stress',
    },
    primary: ['pixi_STEP_MS'],
    load: ['BODY_COUNT', 'MESH_FILL_INSTANCES', 'MESH_RT_DRAWS'],
    protocolCeiling: 'static MESH + camera pan skips the pack; pixi stays ≪ 3 ms',
  },
  {
    id: 'meshFillLook',
    name: 'MESH look pan',
    module: 'src/render/meshLookUv.js',
    kernel: null,
    scene: {
      key: 'meshFillLook',
      path: '/tests/bench/stressScenes/meshFillLookPanScene.js',
      exportName: 'MeshFillLookPanScene',
      headed: false,
      kind: 'stress',
    },
    primary: ['pixi_STEP_MS'],
    load: ['BODY_COUNT', 'MESH_FILL_INSTANCES', 'MESH_RT_DRAWS'],
    protocolCeiling: 'MESH look pan skips the pack; pixi stays ≪ 3 ms',
  },
  {
    id: 'audioStorm',
    name: 'Audio play storm',
    module: 'src/core/soundManager.js',
    kernel: { script: 'tests/bench/audioMixerMicrobench.mjs', opsKey: 'cases.scan2048.opsPerSec' },
    scene: {
      key: 'audioStorm',
      path: '/tests/bench/stressScenes/audioStormScene.js',
      exportName: 'AudioStormScene',
      headed: false,
      kind: 'stress',
    },
    primary: ['logic0_STEP_MS'],
    // N-161: the drivers (one for each 100 plays a tick); the scene has no bodies, so BODY_COUNT was 0 on both sides.
    load: ['MARK_ACTIVE'],
  },
  // DX-LIGHT3D's owner scenes (docs/internal/DX_LIGHT3D_PLAN.md §10). Most of what they cost is the GPU's: the scoreboard
  // reads the CPU primaries below, and the GPU's reading is the presented (drawn) frames, `runPredatorAbab --scene <path>
  // --owner presented`. Headed: a GPU-bound scene needs the real GPU, in a visible window.
  {
    id: 'sunShadowMap',
    name: 'Sun shadow map (DX-SHADOW3D)',
    module: 'src/render/sunShadowMap.js',
    kernel: null,
    scene: {
      key: 'sunShadowMap',
      since: '4bf4d21a', // DirectionalSprite (DX-DIRSPRITE): an older base throws on the scene's load
      path: '/tests/bench/stressScenes/sunShadowMapStressScene.js',
      exportName: 'SunShadowMapStressScene',
      headed: true,
      kind: 'stress',
    },
    // Pre-render writes a sun row a caster (with the frame the sun sees of it); Pixi uploads them and runs the map's passes.
    primary: ['preRender_STEP_MS', 'pixi_STEP_MS'],
    // GPU_CASTERS: the sun rows drawn (0 with ?kind=box, whose volumes are meshes).
    load: ['GPU_CASTERS', 'VISIBLE_ENTITIES', 'RENDER_QUEUE_SIZE'],
  },
  {
    id: 'selfShadow',
    name: 'Self-shadow steps (DX-SELFSHADOW)',
    module: 'src/shaders/lightingBasic.frag.glsl',
    kernel: null,
    scene: {
      key: 'selfShadow',
      since: '4bf4d21a', // DirectionalSprite (DX-DIRSPRITE): an older base throws on the scene's load
      path: '/tests/bench/stressScenes/selfShadowStressScene.js',
      exportName: 'SelfShadowStressScene',
      headed: true,
      kind: 'stress',
    },
    // The steps run in the light pass, on the GPU: Pixi's step is the guard, the presented frames the owner.
    primary: ['pixi_STEP_MS'],
    load: ['VISIBLE_ENTITIES', 'RENDER_QUEUE_SIZE'],
  },
  {
    id: 'depthSort',
    name: 'Pixel depth under the painter (DX-DEPTH)',
    module: 'src/render/pixelDepth.js',
    kernel: null,
    scene: {
      key: 'depthSort',
      since: '4bf4d21a', // DirectionalSprite (DX-DIRSPRITE): an older base throws on the scene's load
      path: '/tests/bench/stressScenes/depthSortStressScene.js',
      exportName: 'DepthSortStressScene',
      headed: true,
      kind: 'stress',
    },
    // The depth each pixel writes is fill on the GPU: Pixi's step is the guard, the presented frames the owner.
    primary: ['pixi_STEP_MS'],
    load: ['VISIBLE_ENTITIES', 'RENDER_QUEUE_SIZE'],
  },
  {
    id: 'unshaded',
    name: 'Unshaded sprites (DX-UNSHADED, was DX-EMISSIVE)',
    module: 'src/render/unshadedComposite.js',
    kernel: null,
    scene: {
      key: 'unshaded',
      since: '4bf4d21a', // DirectionalSprite (DX-DIRSPRITE): an older base throws on the scene's load
      path: '/tests/bench/stressScenes/unshadedStressScene.js',
      exportName: 'UnshadedStressScene',
      headed: true,
      kind: 'stress',
    },
    // The second colour every sprite pixel writes, and its composition, are the GPU's: Pixi's step is the guard.
    primary: ['pixi_STEP_MS'],
    load: ['VISIBLE_ENTITIES', 'RENDER_QUEUE_SIZE'],
  },
  // Kernel-only rows: no stress scene reaches their regime; the product gate is
  // Predator ABAB (runPredatorAbab.mjs) on the worker named in `primary`.
  {
    id: 'audioSlots',
    name: 'SoundManager slot claim',
    module: 'src/core/soundManager.js',
    // Predator saturates all 2048 slots; 3 logic workers claim at once.
    kernel: { script: 'tests/bench/audioSlotMicrobench.mjs', opsKey: 'cases.occ100x3.opsPerSec' },
    scene: null,
    primary: ['logic0_STEP_MS'],
    load: [],
  },
  {
    id: 'gameObjectAccess',
    name: 'GameObject component and neighbor access',
    module: 'src/core/gameObject.js',
    kernel: { script: 'tests/bench/gameObjectAccessMicrobench.mjs', opsKey: 'cases.tick.opsPerSec' },
    scene: null,
    primary: ['logic0_STEP_MS'],
    load: [],
  },
  {
    id: 'tweenPool',
    name: 'Tween pool tick (65535 alpha tweens)',
    module: 'src/core/tween.js',
    // tick = tweenStressScene's slot i -> entity i; scattered = the same tweens on shuffled entities (E-275).
    kernel: { script: 'tests/bench/tweenPoolMicrobench.mjs', opsKey: 'cases.tick.opsPerSec' },
    scene: null,
    primary: ['logic0_STEP_MS'],
    load: [],
  },
  {
    id: 'despawnLists',
    name: 'Despawn pass over the shared active lists',
    module: 'src/workers/logicWorker.js',
    // logic0's _processDespawnSoA on a real LogicWorker: 57344 listed entities, batches of 8, 64, 512 (E-344).
    kernel: { script: 'tests/bench/despawnBatchMicrobench.mjs', opsKey: 'cases.d64.opsPerSec' },
    scene: null,
    primary: ['logic0_STEP_MS'],
    load: [],
  },
  // The atlas's kernels run while a scene loads, in no worker's STEP_MS: their whole gate is atlasBuildProbe.mjs.
  {
    id: 'atlasPack',
    name: 'Atlas packer',
    module: 'src/core/atlas/maxRectsPacker.js',
    kernel: { script: 'tests/bench/atlasPackMicrobench.mjs', opsKey: 'packsPerSec' },
    scene: null,
    primary: [],
    load: [],
  },
  {
    id: 'atlasFrameScan',
    name: 'Atlas frame scan',
    module: 'src/core/atlas/frameScan.js',
    kernel: { script: 'tests/bench/atlasFrameScanMicrobench.mjs', opsKey: 'sheetsPerSec' },
    scene: null,
    primary: [],
    load: [],
  },
  // DX-MESSAGES: the entity message inbox, sent and drained through Messages (one script, a row per case). Its scene is
  // messageStormScene (?kind=fast), timed by runPredatorAbab --scene: it is no scoreboard row.
  ...[
    ['messageRing1', 'fast1', 'one number'],
    ['messageRing4', 'fast4', 'four numbers'],
    ['messageRing16', 'fast16', 'sixteen numbers'],
    ['messageRingMixed', 'mixed', 'lengths 1 to 16 interleaved'],
    ['messageRingWriters4', 'writers4', 'four writers at once, four numbers'],
  ].map(([id, kernelCase, what]) => ({
    id,
    name: `Entity message inbox: ${what}`,
    module: 'src/util/messageRing.js',
    kernel: {
      script: 'tests/bench/messageRingMicrobench.mjs',
      opsKey: `cases.${kernelCase}.opsPerSec`,
      touches: ['src/core/messages.js'],
    },
    scene: null,
    primary: ['logic0_STEP_MS'],
    load: [],
  })),
  {
    id: 'shadowStamp',
    name: 'Shadow caster stamp',
    // shadowStamp.wasm only (the JS stamp is tests/reference/shadowStamp.mjs): the kernel's microbench, wasm.
    module: 'src/render/shadowStampClient.js',
    kernel: { script: 'tests/bench/shadowStampWasmMicrobench.mjs', opsKey: 'cases.stamp.opsPerSec' },
    scene: null,
    primary: ['preRender_STEP_MS'],
    load: [],
  },
  {
    id: 'gpuQueuePack',
    name: 'GPU queue instance pack',
    module: 'src/render/gpuQueueLayout.js',
    kernel: { script: 'tests/bench/gpuQueuePackMicrobench.mjs', opsKey: 'cases.sprites.opsPerSec' },
    scene: null,
    primary: ['pixi_STEP_MS'],
    load: [],
  },
  {
    id: 'decalPremultiply',
    name: 'Decal tile premultiply',
    // decalPremultiply.wasm only (the JS one is tests/reference/decalPremultiply.mjs): the kernel's microbench, wasm.
    module: 'src/render/decalPremultiplyClient.js',
    kernel: { script: 'tests/bench/decalPremultiplyWasmMicrobench.mjs', opsKey: 'cases.premultiply.opsPerSec' },
    scene: null,
    primary: ['pixi_STEP_MS'],
    load: [],
  },
  {
    id: 'painterRadix',
    name: 'Painter radix rebuild',
    module: 'src/util/sortIndexByKey.js',
    kernel: { script: 'tests/bench/painterRadixMicrobench.mjs', opsKey: 'cases.mixed.opsPerSec' },
    scene: null,
    primary: ['pixi_STEP_MS'],
    load: [],
  },
  {
    id: 'publishPose',
    name: 'Physics pose publish',
    module: 'src/box2d/weedjsPost.js',
    kernel: {
      script: 'tests/bench/publishPoseMicrobench.mjs',
      opsKey: 'cases.publish.opsPerSec',
      touches: ['src/box2d/box2dWasm.wasm'],
    },
    scene: {
      key: 'freeBodies',
      path: '/tests/bench/stressScenes/freeBodiesStressScene.js',
      exportName: 'FreeBodiesStressScene',
      loadKnob: { key: 'bodies', base: 40000, max: 160000 },
      headed: false,
      kind: 'stress',
    },
    primary: ['physics_STEP_MS'],
    load: [],
  },
  {
    id: 'preRenderWorker',
    name: 'Pre-render emitSpriteQueue',
    module: 'src/workers/preRenderWorker.js',
    // The emit kernel on Predator's mix (preRenderEmitWasmMicrobench's default variant, the shipped wasm).
    kernel: {
      script: 'tests/bench/preRenderEmitWasmMicrobench.mjs',
      opsKey: 'cases.emit.opsPerSec',
      touches: ['wasm/preRenderEmit.c', 'src/workers/preRenderEmitClient.js', 'src/wasm/engine.wasm'],
    },
    scene: null,
    primary: ['preRender_STEP_MS'],
    load: [],
  },
  {
    id: 'swayBuckets',
    name: 'Decoration sway frequency buckets',
    module: 'src/workers/particleWorker.js',
    kernel: { script: 'tests/bench/swayBucketMicrobench.mjs', opsKey: 'cases.n20k.opsPerSec' },
    scene: null,
    primary: ['particle_STEP_MS'],
    load: [],
  },
  {
    id: 'decorationCollect',
    name: 'Pre-render decoration collect',
    module: 'src/workers/preRenderWorker.js',
    // collectVisibleDecorations on a real worker: 40 000 visible, half attached, in no order.
    kernel: { script: 'tests/bench/decorationCollectMicrobench.mjs', opsKey: 'cases.collect.opsPerSec' },
    scene: null,
    primary: ['preRender_STEP_MS'],
    load: [],
  },
  {
    id: 'decorationCollectYSort',
    name: 'Pre-render decoration collect, Y-sorted',
    module: 'src/workers/preRenderWorker.js',
    // The same 40 000 with the entities layer y-sorting: parents with sprites, each one's decorations in a run.
    kernel: { script: 'tests/bench/decorationCollectMicrobench.mjs', opsKey: 'cases.ysort.opsPerSec' },
    scene: null,
    primary: ['preRender_STEP_MS'],
    load: [],
  },
  {
    id: 'decorationCollectFaces',
    name: 'Pre-render decoration collect, world-owned faces',
    module: 'src/workers/preRenderWorker.js',
    // E-520: 40 000 world-owned decorations, y-sorted, each with a sort offset and an innerZ, in spawn order (a barrio's
    // house faces).
    kernel: { script: 'tests/bench/decorationCollectMicrobench.mjs', opsKey: 'cases.faces.opsPerSec' },
    scene: null,
    primary: ['preRender_STEP_MS'],
    load: [],
  },
  {
    id: 'attachedSway',
    name: 'Attached decorations placed and swayed',
    module: 'src/workers/particleWorker.js',
    // resolveAttachedDecorations on a real worker: 40 000 swaying leaves under 400 parents, a third in view.
    kernel: { script: 'tests/bench/attachedSwayMicrobench.mjs', opsKey: 'cases.resolve.opsPerSec' },
    scene: null,
    primary: ['particle_STEP_MS'],
    load: [],
  },
  {
    id: 'attachedWalls',
    name: 'Attached wall pieces placed, half sheared',
    module: 'src/workers/particleWorker.js',
    // DX-DECOSKEW: the same pass over 40 000 still, unturned pieces, every other one sheared (skewY) where the columns
    // exist; a rev without them places the same pieces unsheared.
    kernel: { script: 'tests/bench/attachedSwayMicrobench.mjs', opsKey: 'cases.walls.opsPerSec' },
    scene: null,
    primary: ['particle_STEP_MS'],
    load: [],
  },
  {
    id: 'layerFeedParticles',
    name: 'Particle feed lists, add and remove',
    module: 'src/util/layerFeed.js',
    // E-354: syncParticleFeed churning 6 000 particles out of and into a LiquidFun density layer's feed (8 192 long),
    // a quarter of them also in a compute layer's particle feed.
    kernel: { script: 'tests/bench/layerFeedMicrobench.mjs', opsKey: 'cases.particles.opsPerSec' },
    scene: null,
    primary: ['particle_STEP_MS'],
    load: [],
  },
  {
    id: 'layerFeedBodies',
    name: 'Body feed lists, add and remove',
    module: 'src/util/layerFeed.js',
    // E-354: syncColliderFeed churning 6 000 bodies out of and into a compute layer's body feed (8 192 long), a quarter
    // of them also in a second compute layer's.
    kernel: { script: 'tests/bench/layerFeedMicrobench.mjs', opsKey: 'cases.bodies.opsPerSec' },
    scene: null,
    primary: ['logic0_STEP_MS'],
    load: [],
  },
  {
    id: 'decorationVisibilityGrid',
    name: 'Decoration screen test, Predator view over a grid',
    module: 'src/workers/particleWorker.js',
    // E-335: updateDecorationScreen over Predator's 20 000 grass blades with DecorationSpatial's grid (cell 128) and
    // the list header's counters, a 1920 x 1080 view mid-world (about 4 % on screen), each call a camera move.
    kernel: { script: 'tests/bench/decorationVisibilityGridMicrobench.mjs', opsKey: 'opsPerSec' },
    scene: null,
    primary: ['particle_STEP_MS'],
    load: [],
  },
  {
    id: 'attachedScanNone',
    name: 'Attached-decoration step, none attached',
    module: 'src/workers/particleWorker.js',
    // E-334: refreshActiveDecorationSnapshot and resolveAttachedDecorations over Predator's 20 000 grass decorations,
    // none attached, the list unchanged from frame to frame (the header's counters).
    kernel: { script: 'tests/bench/attachedDecorationScanMicrobench.mjs', opsKey: 'cases.none.opsPerSec' },
    scene: null,
    primary: ['particle_STEP_MS'],
    load: [],
  },
  {
    id: 'attachedScanFew',
    name: 'Attached-decoration step, 64 of 20 000 attached',
    module: 'src/workers/particleWorker.js',
    // E-334: the same step with 64 decorations hung from 16 stand-in parents, half of them swaying on screen.
    kernel: { script: 'tests/bench/attachedDecorationScanMicrobench.mjs', opsKey: 'cases.few.opsPerSec' },
    scene: null,
    primary: ['particle_STEP_MS'],
    load: [],
  },
  {
    id: 'textureUpload',
    name: 'Shared picture upload',
    module: 'src/render/sharedTextureUpload.js',
    kernel: { script: 'tests/bench/textureUploadMicrobench.mjs', opsKey: 'cases.pack.opsPerSec' },
    scene: {
      key: 'textureUpload',
      path: '/tests/bench/stressScenes/textureUploadStressScene.js',
      exportName: 'TextureUploadStressScene',
      headed: false,
      kind: 'stress',
    },
    primary: ['pixi_STEP_MS'],
    load: [],
  },
];

export function getFeature(id) {
  return ENGINE_FEATURES.find((f) => f.id === id) || null;
}

export function filterFeatures(only) {
  if (!only || !only.length) return ENGINE_FEATURES;
  const set = new Set(only);
  return ENGINE_FEATURES.filter((f) => set.has(f.id));
}
